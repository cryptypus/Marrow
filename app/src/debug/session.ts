/** One program that is being debugged. It knows nothing of the window, so tests can run it alone. */
import { isInside, samePath } from "../utils/paths";
import { type Breakpoint, inFile, missingFor, type Taken, toProtocol } from "./breakpoints";
import { DebugConnection, type Transport } from "./connection";
import {
  type Capabilities,
  type Output,
  type Scope,
  type SetBreakpoint,
  type StackFrame,
  type Stopped,
  terminalRequest,
  type TerminalRequest,
  type Thread,
  type Variable,
} from "./dap";

export type SessionState = "starting" | "running" | "paused" | "ended";

export interface Launch {
  name: string;
  /** What the debugger calls itself. */
  adapterId: string;
  request: "launch" | "attach";
  args: Record<string, unknown>;
  /** Files below it are the user's own. */
  root: string;
  /** Functions to stop in, such as the one that a panic goes through. */
  functions?: string[];
}

export interface Said {
  kind: "output" | "error" | "note" | "input" | "result";
  text: string;
  path?: string;
  line?: number;
}

interface Hooks {
  breakpoints: () => Breakpoint[];
  /** Something to draw again. */
  changed: () => void;
  said: (said: Said) => void;
  /** It is paused, and this is where. */
  paused: (frame: StackFrame | undefined) => void;
  /** The program starts another one, which is debugged too. */
  child: (session: Session) => void;
  terminal?: (options: TerminalRequest) => Promise<number | null>;
}

const MOST_FRAMES = 200;
/** How long a debugger may take to say hello. */
const START_MS = 20_000;
/** Loading a large program or starting a terminal may take longer than initializing DAP. */
const LAUNCH_MS = 60_000;
/** How long a program may take to end by itself. */
const END_MS = 2_000;

let lastId = 0;

const within = <T>(work: Promise<T>, ms: number, words: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(words)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });

export class Session {
  readonly id = (lastId += 1);
  state: SessionState = "starting";
  can: Capabilities = {};
  threads: Thread[] = [];
  /** The one that is shown. */
  thread: number | undefined;
  frames: StackFrame[] = [];
  frame: StackFrame | undefined;
  /** Why it is paused, for people. */
  why = "";
  /** What became of each breakpoint, by its number here. */
  readonly taken = new Map<number, Taken>();
  /** Counts pauses, because values belong to one. */
  pause = 0;
  exitCode: number | undefined;
  enabledExceptions: readonly string[] = [];
  changingExceptions = false;

  private readonly connection: DebugConnection;
  /** By the numbers of the debugger. */
  private readonly known = new Map<number, number>();
  private isReady: () => void = () => undefined;
  private readonly ready = new Promise<void>((resolve) => (this.isReady = resolve));
  private isStopping = false;
  /** Before this, all breakpoints are sent together anyway. */
  private isConfigured = false;

  constructor(
    readonly launch: Launch,
    private readonly transport: Transport,
    private readonly hooks: Hooks,
    readonly parent?: Session,
  ) {
    this.connection = new DebugConnection(transport, {
      event: (name, body) => this.event(name, body),
      request: (command, args) => this.asked(command, args),
      log: (text) => this.hooks.said({ kind: "note", text }),
      closed: () => this.end(),
    });
  }

  private set(state: SessionState) {
    if (this.state === "ended" || this.state === state) return;
    this.state = state;
    this.hooks.changed();
  }

  async start() {
    try {
      await this.connection.open();
      this.can = await within(
        this.connection.request<Capabilities>("initialize", {
          clientID: "marrow",
          clientName: "Marrow",
          adapterID: this.launch.adapterId,
          pathFormat: "path",
          linesStartAt1: true,
          columnsStartAt1: true,
          supportsVariableType: true,
          supportsRunInTerminalRequest: this.hooks.terminal !== undefined,
          supportsStartDebuggingRequest: true,
          supportsInvalidatedEvent: true,
        }),
        START_MS,
        "The debugger does not answer.",
      );
      // Some answer this only once the breakpoints are set, so it is not waited for here.
      const launched = this.connection.request(this.launch.request, this.launch.args);
      await within(
        Promise.all([launched, this.ready.then(() => this.configure())]),
        LAUNCH_MS,
        "The debugger did not finish starting.",
      );
      if (this.state === "starting") this.set("running");
    } catch (error) {
      await this.connection.close();
      throw error;
    }
  }

  private async configure() {
    this.isConfigured = true;
    const files = this.hooks.breakpoints().map(({ path }) => path);
    const unique = files.filter(
      (path, index) => files.findIndex((o) => samePath(o, path)) === index,
    );
    await Promise.all(unique.map((path) => this.sendBreakpoints(path)));
    if (this.can.supportsFunctionBreakpoints && this.launch.functions) {
      const breakpoints = this.launch.functions.map((name) => ({ name }));
      await this.connection
        .request("setFunctionBreakpoints", { breakpoints })
        .catch(() => undefined);
    }
    const { exceptionBreakpointFilters: filters = [] } = this.can;
    if (filters.length > 0) {
      await this.setExceptions(filters.filter((one) => one.default).map(({ filter }) => filter));
    }
    if (this.can.supportsConfigurationDoneRequest) {
      await this.connection.request("configurationDone");
    }
  }

  private async setExceptions(filters: string[]) {
    await this.connection.request("setExceptionBreakpoints", { filters });
    this.enabledExceptions = filters;
    this.hooks.changed();
  }

  async toggleException(filter: string) {
    if (
      this.changingExceptions ||
      (this.state !== "running" && this.state !== "paused") ||
      !this.can.exceptionBreakpointFilters?.some((one) => one.filter === filter)
    )
      return;
    const filters = new Set(this.enabledExceptions);
    if (!filters.delete(filter)) filters.add(filter);
    this.changingExceptions = true;
    this.hooks.changed();
    try {
      await this.setExceptions([...filters]);
    } finally {
      this.changingExceptions = false;
      this.hooks.changed();
    }
  }

  /** Call it when the breakpoints of a file have changed. */
  async breakpointsChanged(path: string) {
    if (this.isConfigured && this.state !== "ended") await this.sendBreakpoints(path);
  }

  /** Tells the debugger about one file, whole, as the protocol wants it. */
  private async sendBreakpoints(path: string) {
    const all = inFile(this.hooks.breakpoints(), path);
    const wanted: Breakpoint[] = [];
    for (const one of all) {
      const why = one.isOn ? missingFor(one, this.can) : undefined;
      this.taken.delete(one.id);
      if (why !== undefined) this.taken.set(one.id, { isVerified: false, why });
      else if (one.isOn) wanted.push(one);
    }
    const { breakpoints } = await this.connection.request<{ breakpoints: SetBreakpoint[] }>(
      "setBreakpoints",
      {
        source: { path },
        breakpoints: wanted.map(toProtocol),
        sourceModified: false,
      },
    );
    wanted.forEach((one, index) => {
      const answer = breakpoints[index];
      if (!answer) return;
      if (answer.id !== undefined) this.known.set(answer.id, one.id);
      this.take(one.id, answer);
    });
    this.hooks.changed();
  }

  private take(id: number, { verified, line, message }: SetBreakpoint) {
    this.taken.set(id, {
      isVerified: verified,
      ...(line === undefined ? {} : { line }),
      ...(message === undefined ? {} : { why: message }),
    });
  }

  private event(name: string, body: unknown) {
    switch (name) {
      case "initialized":
        this.isReady();
        break;
      case "stopped":
        void this.stopped(body as Stopped).catch((error: unknown) => this.note(error));
        break;
      case "continued":
        this.goesOn();
        break;
      case "output":
        this.output(body as Output);
        break;
      case "breakpoint": {
        const { breakpoint } = body as { breakpoint: SetBreakpoint };
        const own = breakpoint.id === undefined ? undefined : this.known.get(breakpoint.id);
        if (own !== undefined && this.taken.has(own)) this.take(own, breakpoint);
        this.hooks.changed();
        break;
      }
      case "capabilities":
        this.can = { ...this.can, ...(body as { capabilities: Capabilities }).capabilities };
        this.hooks.changed();
        break;
      case "invalidated":
        this.pause += 1;
        this.hooks.changed();
        break;
      case "exited":
        this.exitCode = (body as { exitCode: number }).exitCode;
        break;
      case "terminated":
        void this.leave();
        break;
    }
  }

  private note(error: unknown) {
    this.hooks.said({
      kind: "error",
      text: error instanceof Error ? error.message : String(error),
    });
  }

  private output({ category = "console", output, source, line }: Output) {
    // Counts and the like, for whoever made the debugger.
    if (category === "telemetry") return;
    this.hooks.said({
      kind: category === "stderr" ? "error" : category === "stdout" ? "output" : "note",
      text: output,
      ...(source?.path === undefined ? {} : { path: source.path }),
      ...(line === undefined ? {} : { line }),
    });
  }

  private async asked(command: string, args: unknown): Promise<unknown> {
    if (command === "runInTerminal" && this.hooks.terminal) {
      if (this.isStopping || this.state === "ended")
        throw new Error("The debug session is ending.");
      const pid = await this.hooks.terminal(terminalRequest(args));
      return pid === null ? {} : { processId: pid };
    }
    if (command !== "startDebugging" || !this.transport.again) {
      throw new Error(`Marrow does not know ${command}.`);
    }
    const { configuration, request } = args as {
      configuration: Record<string, unknown>;
      request: Launch["request"];
    };
    const { name } = configuration;
    const launch: Launch = {
      ...this.launch,
      name: typeof name === "string" ? name : this.launch.name,
      request,
      args: configuration,
    };
    const child = new Session(launch, this.transport.again(), this.hooks, this);
    this.hooks.child(child);
    child.start().catch((error: unknown) => this.note(error));
    return {};
  }

  private async stopped({ reason, description, text, threadId }: Stopped) {
    this.pause += 1;
    const { pause } = this;
    const { threads } = await this.connection.request<{ threads: Thread[] }>("threads");
    if (pause !== this.pause) return;
    this.threads = threads;
    this.why = [description ?? reason, text].filter(Boolean).join(": ");
    await this.show(threadId ?? this.thread ?? threads[0]?.id);
    if (pause !== this.pause) return;
    this.set("paused");
    this.hooks.changed();
    this.hooks.paused(this.frame);
  }

  /** Shows the stack of a thread, at the first place that is the user's own. */
  private async show(thread: number | undefined) {
    if (thread === undefined) return;
    const { pause } = this;
    const { stackFrames } = await this.connection.request<{ stackFrames: StackFrame[] }>(
      "stackTrace",
      { threadId: thread, startFrame: 0, levels: MOST_FRAMES },
    );
    if (pause !== this.pause) return;
    this.thread = thread;
    this.frames = stackFrames;
    this.frame =
      stackFrames.find(({ source }) => source?.path && isInside(source.path, this.launch.root)) ??
      stackFrames.find(({ source }) => source?.path) ??
      stackFrames[0];
  }

  async selectThread(thread: number) {
    await this.show(thread);
    this.hooks.changed();
    this.hooks.paused(this.frame);
  }

  selectFrame(id: number) {
    const frame = this.frames.find((one) => one.id === id);
    if (!frame) return;
    this.frame = frame;
    // What is watched has other values there.
    this.hooks.changed();
    this.hooks.paused(frame);
  }

  private readonly hasEnded = () => this.state === "ended";

  private goesOn() {
    if (this.state !== "paused") return;
    this.pause += 1;
    this.frames = [];
    this.frame = undefined;
    this.why = "";
    this.set("running");
  }

  /** Goes on in one of the ways there are. */
  private async step(command: string) {
    if (this.state !== "paused" || this.thread === undefined) return;
    const { thread } = this;
    const { why } = this;
    this.goesOn();
    try {
      await this.connection.request(command, { threadId: thread });
    } catch (error) {
      // It did not go on, so it is still where it was.
      if (!this.hasEnded()) await this.stopped({ reason: why, threadId: thread });
      throw error;
    }
  }
  continue = () => this.step("continue");
  stepOver = () => this.step("next");
  stepInto = () => this.step("stepIn");
  stepOut = () => this.step("stepOut");

  async interrupt() {
    if (this.state !== "running") return;
    const { threads } = await this.connection.request<{ threads: Thread[] }>("threads");
    const thread = this.thread ?? threads[0]?.id;
    if (thread !== undefined) await this.connection.request("pause", { threadId: thread });
  }

  /** Fails if the program went on meanwhile, because the values are of another moment then. */
  private async ofThisPause<T>(work: () => Promise<T>): Promise<T> {
    const { pause } = this;
    const result = await work();
    if (pause !== this.pause) throw new Error("The program went on.");
    return result;
  }

  scopes = (frameId: number) =>
    this.ofThisPause(async () => {
      const { scopes } = await this.connection.request<{ scopes: Scope[] }>("scopes", { frameId });
      return scopes;
    });

  variables = (variablesReference: number) =>
    this.ofThisPause(async () => {
      const { variables } = await this.connection.request<{ variables: Variable[] }>("variables", {
        variablesReference,
      });
      return variables;
    });

  evaluate = (expression: string, context: "watch" | "repl" | "hover") =>
    this.ofThisPause(() =>
      this.connection.request<{ result: string; type?: string; variablesReference: number }>(
        "evaluate",
        { expression, context, ...(this.frame ? { frameId: this.frame.id } : {}) },
      ),
    );

  async setVariable(variablesReference: number, name: string, value: string) {
    await this.ofThisPause(() =>
      this.connection.request("setVariable", { variablesReference, name, value }),
    );
    // Others may have changed with it.
    this.touch();
  }

  /** Values may be others now, though the program is still where it was. */
  touch() {
    this.pause += 1;
    this.hooks.changed();
  }

  /** Lets the program end, and ends it if it does not. */
  async stop() {
    if (this.state === "ended" || this.isStopping) return;
    this.isStopping = true;
    if (this.can.supportsTerminateRequest && this.launch.request === "launch") {
      const ended = new Promise<void>((resolve) => (this.whenEnded = resolve));
      const asked = this.connection.request("terminate").then(() => ended);
      await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, END_MS))]).catch(
        () => undefined,
      );
    }
    await this.leave();
  }
  private whenEnded: () => void = () => undefined;

  private async leave() {
    if (this.state === "ended") return;
    const asked = this.connection.request("disconnect", {
      restart: false,
      ...(this.can.supportTerminateDebuggee
        ? { terminateDebuggee: this.launch.request === "launch" }
        : {}),
    });
    await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, END_MS))]).catch(
      () => undefined,
    );
    await this.connection.close();
  }

  private end() {
    if (this.state === "ended") return;
    this.frames = [];
    this.frame = undefined;
    this.pause += 1;
    this.taken.clear();
    this.set("ended");
    this.whenEnded();
    this.isReady();
  }
}
