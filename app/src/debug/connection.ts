/** Requests, answers and events between Marrow and a debugger. */
import type { ServerEvent } from "../host/bridge";
import type { Message } from "./dap";

/** How messages travel. Tests have their own. */
export interface Transport {
  open: (listen: (event: ServerEvent) => void) => Promise<void>;
  send: (json: string) => Promise<void>;
  close: () => Promise<void>;
  /** One more connection to the same debugger, for a program that starts another. */
  again?: () => Transport;
}

interface Handlers {
  event: (name: string, body: unknown) => void;
  /** Answers what the debugger asks for. */
  request: (command: string, args: unknown) => Promise<unknown>;
  log: (text: string) => void;
  closed: (code: number | null) => void;
}

interface Waiting {
  resolve: (body: unknown) => void;
  reject: (error: Error) => void;
}

interface ErrorBody {
  error?: { format?: string; variables?: Record<string, string> };
}

/** The words of an error have places for values. */
function reasonOf(message: string | undefined, body: unknown): string {
  const { format, variables = {} } = (body as ErrorBody | undefined)?.error ?? {};
  const filled = format?.replaceAll(/\{([^}]+)\}/g, (all, name: string) => variables[name] ?? all);
  return filled ?? message ?? "The debugger refused without a reason.";
}

export class DebugConnection {
  private readonly waiting = new Map<number, Waiting>();
  private last = 0;
  private isClosed = false;
  /** Messages have to arrive in the order they were sent. */
  private sending: Promise<void> = Promise.resolve();

  constructor(
    readonly transport: Transport,
    private readonly handlers: Handlers,
  ) {}

  open(): Promise<void> {
    return this.transport.open((event) => {
      if (event.event === "log") this.handlers.log(event.text);
      else if (event.event === "exit") this.ended(event.code);
      else this.receive(JSON.parse(event.json) as Message);
    });
  }

  private receive(message: Message) {
    if (message.type === "event") this.handlers.event(message.event, message.body ?? {});
    else if (message.type === "response") {
      const waiting = this.waiting.get(message.request_seq);
      this.waiting.delete(message.request_seq);
      if (message.success) waiting?.resolve(message.body ?? {});
      else waiting?.reject(new Error(reasonOf(message.message, message.body)));
    } else {
      const { seq, command } = message;
      const answer = { type: "response", request_seq: seq, command } as const;
      this.handlers.request(command, message.arguments).then(
        (body) => this.send({ ...answer, success: true, body: body ?? {} }),
        (error: unknown) => this.send({ ...answer, success: false, message: String(error) }),
      );
    }
  }

  private send(message: object): number {
    this.last += 1;
    const seq = this.last;
    if (this.isClosed) return seq;
    const json = JSON.stringify({ seq, ...message });
    this.sending = this.sending
      .then(() => this.transport.send(json))
      .catch((error: unknown) => this.handlers.log(String(error)));
    return seq;
  }

  request<T = object>(command: string, args?: object): Promise<T> {
    if (this.isClosed) return Promise.reject(new Error("The debugger has ended."));
    const seq = this.send({ type: "request", command, ...(args ? { arguments: args } : {}) });
    return new Promise<unknown>((resolve, reject) => {
      this.waiting.set(seq, { resolve, reject });
    }) as Promise<T>;
  }

  private ended(code: number | null) {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const { reject } of this.waiting.values()) reject(new Error("The debugger has ended."));
    this.waiting.clear();
    this.handlers.closed(code);
  }

  async close() {
    await this.transport.close().catch(() => undefined);
    this.ended(null);
  }
}
