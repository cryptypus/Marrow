import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { type Breakpoint, moved, parseBreakpoints } from "../../src/debug/breakpoints";
import type { Message, StackFrame } from "../../src/debug/dap";
import type { Transport } from "../../src/debug/connection";
import { type Said, Session } from "../../src/debug/session";
import { transportTo } from "../programs";

const root = mkdtempSync(join(tmpdir(), "marrow-debug-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PROGRAM = ["a = 1", "b = 2", "call", "a += b", "say a", "function", "b += b", "end"];

function start(lines: string[], breakpoints: Omit<Breakpoint, "id" | "path" | "isOn">[] = []) {
  const path = join(root, `${Math.random().toString(36).slice(2)}.fake`);
  writeFileSync(path, lines.join("\n"));
  const all = breakpoints.map((one, id) => ({ ...one, id, path, isOn: true }));
  const said: Said[] = [];
  const pauses: (StackFrame | undefined)[] = [];
  const session = new Session(
    { name: "Test", adapterId: "fake", request: "launch", args: { program: path }, root },
    transportTo(process.execPath, [join(import.meta.dirname, "../fake-debugger.mjs")]),
    {
      breakpoints: () => all,
      changed: () => undefined,
      said: (one) => said.push(one),
      paused: (frame) => pauses.push(frame),
      child: () => undefined,
    },
  );
  const pausedAt = async (line: number, count: number) => {
    await vi.waitFor(() => expect(pauses.length).toBe(count), 5_000);
    expect(pauses.at(-1)?.line).toBe(line);
  };
  const ended = () => vi.waitFor(() => expect(session.state).toBe("ended"), 5_000);
  return { session, all, said, path, pausedAt, ended };
}

describe("a debug session", { concurrent: true }, () => {
  it("stops, steps, shows values and ends", async () => {
    const { session, said, pausedAt, ended } = start(PROGRAM, [{ line: 3 }]);
    await session.start();
    await pausedAt(3, 1);
    expect(session.state).toBe("paused");
    expect(session.taken.get(0)).toMatchObject({ isVerified: true, line: 3 });
    const [scope] = await session.scopes(session.frame!.id);
    const values = await session.variables(scope!.variablesReference);
    expect(values.map(({ name, value }) => `${name}=${value}`)).toEqual(["a=1", "b=2"]);

    await session.stepInto();
    await pausedAt(7, 2);
    expect(session.frames.map(({ name }) => name)).toEqual(["function", "main"]);
    await session.stepOut();
    await pausedAt(4, 3);
    expect((await session.evaluate("b", "watch")).result).toBe("4");
    await expect(session.evaluate("nothing", "watch")).rejects.toThrow("There is no nothing");
    await session.setVariable(scope!.variablesReference, "a", "10");
    await session.stepOver();
    await pausedAt(5, 4);
    await session.continue();
    await ended();
    expect(said.filter(({ kind }) => kind === "output").map(({ text }) => text)).toEqual(["14\n"]);
    expect(session.exitCode).toBe(0);
  });

  it("keeps conditions, logs without stopping, and stops at a failure", async () => {
    const { session, said, pausedAt, ended } = start(
      ["a = 1", "a += a", "a += a", "say a", "fail it broke", "say a"],
      [
        { line: 2, condition: "a == 5" },
        { line: 3, log: "a is {a}" },
        { line: 4, condition: "a == 4" },
      ],
    );
    await session.start();
    await pausedAt(4, 1);
    expect(said.map(({ text }) => text)).toEqual(["a is 2\n"]);
    await session.continue();
    await pausedAt(5, 2);
    expect(session.why).toBe("exception: it broke");
    await session.continue();
    await ended();
  });

  it("says when a breakpoint cannot be there, and never asks for what is not known", async () => {
    const { session, all, path, pausedAt } = start(
      ["a = 1", "", "say a"],
      [{ line: 2 }, { line: 1, hits: "3" }, { line: 3 }],
    );
    await session.start();
    await pausedAt(3, 1);
    expect(session.taken.get(0)).toEqual({ isVerified: false, line: 2, why: "No code here" });
    // It would stop each time instead.
    expect(session.taken.get(1)?.why).toContain("does not count");
    all.length = 0;
    await session.breakpointsChanged(path);
    await session.stop();
    expect(session.state).toBe("ended");
  });

  it("can be paused and stopped while it runs, and values of before are thrown away", async () => {
    const { session, pausedAt } = start(["a = 1", "forever"]);
    await session.start();
    expect(session.state).toBe("running");
    await session.interrupt();
    await pausedAt(2, 1);
    const asked = session.scopes(1);
    void session.continue();
    await expect(asked).rejects.toThrow("went on");
    await session.stop();
    expect(session.state).toBe("ended");
    await expect(session.evaluate("a", "repl")).rejects.toThrow("has ended");
  });

  it("says so when the program cannot be started", async () => {
    const { session, path } = start(["a = 1"]);
    rmSync(path);
    await expect(session.start()).rejects.toThrow("no such file");
    expect(session.state).toBe("ended");
  });

  it("can turn off the adapter's default exception breakpoint", async () => {
    const { session, pausedAt, ended } = start(["a = 1", "fail skipped"], [{ line: 1 }]);
    await session.start();
    await pausedAt(1, 1);
    expect(session.enabledExceptions).toEqual(["fail"]);
    await session.toggleException("fail");
    expect(session.enabledExceptions).toEqual([]);
    await session.continue();
    await ended();
  });
});

it("hands a runInTerminal request to the PTY hook and returns the process ID", async () => {
  let receive: Parameters<Transport["open"]>[0] = () => undefined;
  const messages: Message[] = [];
  const deliver = (message: Message) =>
    receive({ event: "message", json: JSON.stringify(message) });
  const terminal = vi.fn<(options: unknown) => Promise<number>>().mockResolvedValue(321);
  const args = { cwd: root, args: ["python", "a b.py"], env: { OLD: null, NEW: "enabled" } };
  const transport: Transport = {
    open: async (listen) => {
      receive = listen;
    },
    close: async () => undefined,
    send: async (json) => {
      const message = JSON.parse(json) as Message;
      messages.push(message);
      if (message.type !== "request") return;
      deliver({
        seq: 100 + message.seq,
        type: "response",
        request_seq: message.seq,
        command: message.command,
        success: true,
      });
      if (message.command === "initialize") {
        deliver({ seq: 200, type: "event", event: "initialized" });
      } else if (message.command === "launch") {
        deliver({ seq: 201, type: "request", command: "runInTerminal", arguments: args });
      }
    },
  };
  const session = new Session(
    { name: "Interactive", adapterId: "test", request: "launch", args: {}, root },
    transport,
    {
      breakpoints: () => [],
      changed: () => undefined,
      said: () => undefined,
      paused: () => undefined,
      child: () => undefined,
      terminal,
    },
  );
  await session.start();
  await vi.waitFor(() =>
    expect(messages).toContainEqual(
      expect.objectContaining({
        command: "runInTerminal",
        success: true,
        request_seq: 201,
        body: { processId: 321 },
      }),
    ),
  );
  expect(messages[0]).toMatchObject({ arguments: { supportsRunInTerminalRequest: true } });
  expect(terminal).toHaveBeenCalledWith(args);
  await session.stop();
});

describe("breakpoints", () => {
  const at = (id: number, line: number, path = "/p/a.ts") => ({ id, path, line, isOn: true });

  it("move with the text, and become one on one line", () => {
    const all = [at(1, 3), at(2, 5), at(3, 5, "/p/b.ts")];
    expect(moved(all, "/p/a.ts", new Map([[1, 3]]))).toBe(all);
    const lines = new Map([
      [1, 4],
      [2, 4],
    ]);
    expect(moved(all, "/p/a.ts", lines)).toEqual([at(1, 4), at(3, 5, "/p/b.ts")]);
  });

  it("are read back only if they are what was saved", () => {
    expect(
      parseBreakpoints([
        { path: "/a", line: 3, isOn: false, condition: "x" },
        { path: "/a", line: 0 },
        { path: 1, line: 3 },
        { path: "/a", line: 3, log: 5 },
        null,
      ]),
    ).toEqual([{ path: "/a", line: 3, isOn: false, condition: "x" }]);
    expect(parseBreakpoints({})).toEqual([]);
  });
});
