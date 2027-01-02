/**
 * A debugger for tests, and the language it runs: `name = number`, `name += name`, `say name`,
 * `fail words`, and `call` with the lines up to `end` as a function. So Marrow's side of the
 * protocol is tested without installing anything. `--port` makes it listen.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

const argument = (name) => process.argv[process.argv.indexOf(name) + 1];

function serve(input, output) {
  let seq = 0;
  const send = (message) => {
    seq += 1;
    const body = Buffer.from(JSON.stringify({ seq, ...message }));
    output.write(`Content-Length: ${body.length}\r\n\r\n`);
    output.write(body);
  };
  const event = (name, body = {}) => send({ type: "event", event: name, body });

  const can = {
    supportsConfigurationDoneRequest: true,
    supportsConditionalBreakpoints: true,
    supportsLogPoints: true,
    supportsSetVariable: true,
    supportsEvaluateForHovers: true,
    supportsTerminateRequest: true,
    exceptionBreakpointFilters: [{ filter: "fail", label: "Failures", default: true }],
  };
  let program;
  let lines = [];
  let at = 0;
  let stopsAtFailures = false;
  let isDone = false;
  let isRunning = false;
  let lastBreakpoint = 0;
  const values = {};
  /** Lines to go back to. */
  const calls = [];
  const breakpoints = new Map();

  const isInFunction = () => calls.length > 0;
  const evaluate = (text) => {
    const equal = /^(\w+)\s*==\s*(\w+)$/.exec(text);
    if (equal) return evaluate(equal[1]) === evaluate(equal[2]);
    if (/^-?\d+$/.test(text)) return Number(text);
    if (!(text in values)) throw new Error(`There is no ${text}`);
    return values[text];
  };
  const bodyOf = () => lines.findIndex((line) => line.trim() === "function");
  const isCode = (index) => index < lines.length && /^\s*(\w)/.test(lines[index] ?? "");

  /** Runs one line. Gives `false` at the end of the program. */
  function run() {
    const line = (lines[at] ?? "").trim();
    const set = /^(\w+) = (-?\w+)$/.exec(line);
    const add = /^(\w+) \+= (\w+)$/.exec(line);
    if (line === "end" && isInFunction()) {
      at = calls.pop();
      return true;
    }
    if (line === "function" || at >= lines.length) return false;
    if (set) values[set[1]] = evaluate(set[2]);
    else if (add) values[add[1]] += evaluate(add[2]);
    else if (line.startsWith("say ")) {
      event("output", { category: "stdout", output: `${evaluate(line.slice(4))}\n` });
    } else if (line === "call") {
      calls.push(at + 1);
      at = bodyOf() + 1;
      return true;
    }
    at += 1;
    return true;
  }

  const pause = (reason, more = {}) => {
    isRunning = false;
    event("stopped", { reason, threadId: 1, allThreadsStopped: true, ...more });
  };
  const finish = () => {
    if (isDone) return;
    isDone = true;
    event("exited", { exitCode: 0 });
    event("terminated");
  };

  /** Whether to stop before the line that comes next. */
  function shouldStop() {
    const found = breakpoints.get(at + 1);
    if (!found) return false;
    if (found.condition && !evaluate(found.condition)) return false;
    if (found.logMessage) {
      const text = found.logMessage.replaceAll(/\{(\w+)\}/g, (_, name) => evaluate(name));
      event("output", { category: "console", output: `${text}\n` });
      return false;
    }
    return true;
  }
  function goOn(isFirst) {
    isRunning = true;
    let isNew = isFirst;
    const slice = () => {
      for (let count = 0; count < 100; count += 1) {
        if (!isRunning) return;
        const line = (lines[at] ?? "").trim();
        if (isNew && shouldStop()) return pause("breakpoint");
        isNew = true;
        if (line.startsWith("fail ") && stopsAtFailures) {
          stopsAtFailures = false;
          return pause("exception", { text: line.slice(5) });
        }
        // Runs until somebody pauses it.
        if (line === "forever") break;
        if (!run()) return finish();
      }
      setTimeout(slice, 1);
    };
    slice();
  }
  const step = (isOver) => {
    const depth = calls.length;
    if (!run()) return finish();
    if (isOver) while (calls.length > depth) run();
    if (at >= lines.length || lines[at].trim() === "function") return finish();
    pause("step");
  };

  const answers = {
    initialize: () => {
      setTimeout(() => event("initialized"), 5);
      return can;
    },
    attach: ({ sourcePath }) => answers.launch({ program: sourcePath }),
    launch: (args) => {
      program = args.program;
      lines = readFileSync(program, "utf8").split(/\r?\n/);
    },
    setBreakpoints: ({ breakpoints: wanted }) => {
      breakpoints.clear();
      return {
        breakpoints: wanted.map((one) => {
          const verified = isCode(one.line - 1);
          if (verified) breakpoints.set(one.line, one);
          lastBreakpoint += 1;
          return {
            id: lastBreakpoint,
            verified,
            line: one.line,
            ...(verified ? {} : { message: "No code here" }),
          };
        }),
      };
    },
    setExceptionBreakpoints: ({ filters }) => void (stopsAtFailures = filters.includes("fail")),
    configurationDone: () => void setTimeout(() => goOn(true), 5),
    threads: () => ({ threads: [{ id: 1, name: "main" }] }),
    stackTrace: () => {
      const source = { path: program };
      const outer = calls.map((line, index) => ({
        id: index + 1,
        name: index === 0 ? "main" : "function",
        source,
        line,
        column: 1,
      }));
      const name = isInFunction() ? "function" : "main";
      return {
        stackFrames: [
          { id: calls.length + 1, name, source, line: at + 1, column: 1 },
          ...outer.toReversed(),
        ],
      };
    },
    scopes: () => ({ scopes: [{ name: "Locals", variablesReference: 1 }] }),
    variables: ({ variablesReference }) => ({
      variables:
        variablesReference === 1
          ? Object.entries(values).map(([name, value]) => ({
              name,
              value: String(value),
              type: "number",
              evaluateName: name,
              variablesReference: name === "list" ? 2 : 0,
            }))
          : [{ name: "0", value: "zero", variablesReference: 0 }],
    }),
    setVariable: ({ name, value }) => {
      values[name] = Number(value);
      return { value };
    },
    evaluate: ({ expression }) => ({
      result: String(evaluate(expression)),
      variablesReference: 0,
    }),
    continue: () => void setTimeout(() => goOn(false)),
    next: () => void setTimeout(() => step(true)),
    stepIn: () => void setTimeout(() => step(false)),
    stepOut: () =>
      void setTimeout(() => {
        const depth = calls.length;
        while (calls.length >= depth && calls.length > 0) run();
        pause("step");
      }),
    // Not before it has begun to run.
    pause: () => void setTimeout(() => pause("pause"), 30),
    terminate: () => void setTimeout(finish),
    disconnect: () => {
      isRunning = false;
      setTimeout(() => (process.argv.includes("--port") ? output.end() : process.exit(0)), 20);
    },
  };

  let read = Buffer.alloc(0);
  input.on("data", (chunk) => {
    read = Buffer.concat([read, chunk]);
    for (;;) {
      const head = read.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = Number(/content-length: (\d+)/i.exec(read.subarray(0, head).toString())?.[1]);
      if (read.length < head + 4 + length) return;
      const message = JSON.parse(read.subarray(head + 4, head + 4 + length));
      read = read.subarray(head + 4 + length);
      const { command, arguments: args } = message;
      const answer = { type: "response", request_seq: message.seq, command };
      try {
        if (!answers[command]) throw new Error(`${command} is not known`);
        send({ ...answer, success: true, body: answers[command](args) ?? {} });
      } catch (error) {
        send({ ...answer, success: false, message: error.message });
      }
    }
  });
  input.on("error", () => undefined);
  // Whoever started it is gone.
  if (!process.argv.includes("--port")) input.on("end", () => process.exit(0));
}

if (process.argv.includes("--port")) {
  createServer((socket) => serve(socket, socket)).listen(Number(argument("--port")), "127.0.0.1");
} else serve(process.stdin, process.stdout);
