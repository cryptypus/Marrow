/**
 * Finds a planted bug with the debuggers that are installed here. Not part of `pnpm test`, because
 * what is there differs from one computer to the next: `pnpm test:real`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { StackFrame } from "../../src/debug/dap";
import { type Launch, type Said, Session } from "../../src/debug/session";
import type { Transport } from "../../src/debug/connection";
import { setPlatform } from "../../src/utils/paths";
import { transportTo } from "../programs";

setPlatform(process.platform);
const root = mkdtempSync(join(tmpdir(), "marrow-real-"));
// Windows holds on to a program for a moment after it has ended.
afterAll(() => vi.waitFor(() => rmSync(root, { recursive: true, force: true }), 20_000), 25_000);

const LLDB = [process.env["MARROW_LLDB"], "C:/Program Files/LLVM/bin/lldb-dap.exe"].find(
  (path) => path && existsSync(path),
);
/** A folder that holds the package `debugpy`. */
const DEBUGPY = process.env["MARROW_DEBUGPY"];

async function find(
  launch: Omit<Launch, "root">,
  transport: Transport,
  path: string,
  line: number,
) {
  const said: Said[] = [];
  const pauses: (StackFrame | undefined)[] = [];
  const session = new Session({ ...launch, root }, transport, {
    breakpoints: () => [{ id: 1, path, line, isOn: true, condition: "i == 3" }],
    changed: () => undefined,
    said: (one) => said.push(one),
    paused: (frame) => pauses.push(frame),
    child: () => undefined,
  });
  const paused = (count: number) =>
    vi.waitFor(() => expect(pauses.length).toBe(count), {
      timeout: 25_000,
      interval: 50,
    });
  await session.start();
  await paused(1);
  expect(pauses[0]?.line).toBe(line);
  const values = async () => {
    const scopes = await session.scopes(session.frame!.id);
    const all = await Promise.all(
      scopes
        .filter((one) => !one.expensive)
        .map((one) => session.variables(one.variablesReference)),
    );
    return Object.fromEntries(all.flat().map(({ name, value }) => [name, value]));
  };
  const before = await values();
  await session.stepOver();
  await paused(2);
  const after = await values();
  const watched = await session.evaluate("total + 1", "watch");
  await session.continue();
  await vi.waitFor(() => expect(session.state).toBe("ended"), 15_000);
  return { before, after, watched: watched.result, said, session };
}

describe("real debuggers", { timeout: 60_000, concurrent: true }, () => {
  /** If the window closes or crashes, the debugger is killed, and the program must not stay. */
  async function isGoneWithItsDebugger(launch: Omit<Launch, "root">, transport: Transport) {
    const file = join(root, `${launch.name}.pid`);
    const session = new Session({ ...launch, root }, transport, {
      breakpoints: () => [],
      changed: () => undefined,
      said: () => undefined,
      paused: () => undefined,
      child: () => undefined,
    });
    await session.start();
    await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, "utf8")).toMatch(/\d/), {
      timeout: 20_000,
    });
    const pid = Number(readFileSync(file, "utf8"));
    const isThere = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    expect(isThere()).toBe(true);
    await transport.close();
    await vi.waitFor(() => expect(isThere()).toBe(false), 15_000);
    return !isThere();
  }

  it.runIf(LLDB)("leaves no Rust program behind when it is killed", async () => {
    const path = join(root, "waits.rs");
    const lines = [
      "fn main() {",
      `    std::fs::write("waits.pid", std::process::id().to_string()).unwrap();`,
      "    std::thread::sleep(std::time::Duration::from_secs(60));",
      "}",
    ];
    writeFileSync(path, lines.join("\n"));
    const program = join(root, process.platform === "win32" ? "waits.exe" : "waits");
    spawnSync("rustc", ["-g", path, "-o", program], { cwd: root });
    const isGone = await isGoneWithItsDebugger(
      { name: "waits", adapterId: "lldb-dap", request: "launch", args: { program, cwd: root } },
      transportTo(LLDB!, []),
    );
    expect(isGone).toBe(true);
  });

  it.runIf(DEBUGPY)("leaves no Python program behind when it is killed", async () => {
    const program = join(root, "waits.py");
    const lines = [
      "import os, time",
      `open("sleeps.pid", "w").write(str(os.getpid()))`,
      "time.sleep(60)",
    ];
    writeFileSync(program, lines.join("\n"));
    const args = { program, cwd: root, console: "internalConsole" };
    const isGone = await isGoneWithItsDebugger(
      { name: "sleeps", adapterId: "debugpy", request: "launch", args },
      transportTo("python", ["-m", "debugpy.adapter"], { PYTHONPATH: DEBUGPY! }),
    );
    expect(isGone).toBe(true);
  });

  it.runIf(LLDB)("Rust, with lldb-dap", async () => {
    const path = join(root, "sum.rs");
    writeFileSync(
      path,
      [
        "fn main() {",
        "    let mut total = 0;",
        "    for i in 1..5 {",
        // The planted bug: it should add.
        "        total = i;",
        "    }",
        '    println!("total {total}");',
        "}",
      ].join("\n"),
    );
    const program = join(root, process.platform === "win32" ? "sum.exe" : "sum");
    const built = spawnSync("rustc", ["-g", path, "-o", program], { cwd: root, encoding: "utf8" });
    expect(built.stderr).not.toContain("error");
    const launch = {
      name: "sum",
      adapterId: "lldb-dap",
      request: "launch" as const,
      args: { program, cwd: root },
    };
    const found = await find(launch, transportTo(LLDB!, []), path, 4);
    expect(found.before).toMatchObject({ i: "3", total: "2" });
    // 5 would be right.
    expect(found.after["total"]).toBe("3");
    expect(found.watched).toBe("4");
    expect(found.said.map(({ text }) => text).join("")).toContain("total 4");
  });

  it.runIf(DEBUGPY)("Python, with debugpy", async () => {
    const path = join(root, "sum.py");
    writeFileSync(
      path,
      ["total = 0", "for i in range(1, 5):", "    total = i", 'print("total", total)', ""].join(
        "\n",
      ),
    );
    const launch = {
      name: "sum",
      adapterId: "debugpy",
      request: "launch" as const,
      args: { program: path, cwd: root, console: "internalConsole", justMyCode: true },
    };
    const transport = transportTo("python", ["-m", "debugpy.adapter"], { PYTHONPATH: DEBUGPY! });
    const found = await find(launch, transport, path, 3);
    expect(found.before).toMatchObject({ i: "3", total: "2" });
    expect(found.after["total"]).toBe("3");
    expect(found.watched).toBe("4");
    expect(found.said.map(({ text }) => text).join("")).toContain("total 4");
  });
});
