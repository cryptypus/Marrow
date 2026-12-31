import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tooltip } from "radix-ui";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { DebugBar } from "../../src/debug/DebugBar";
import { DebugConsole } from "../../src/debug/DebugConsole";
import { DebugView } from "../../src/debug/DebugView";
import type { Transport } from "../../src/debug/connection";
import {
  addBreakpoint,
  currentSession,
  debugState,
  evaluateLine,
  readChoices,
  removeAllBreakpoints,
  start,
  startDebugger,
  stop,
  toggleBreakpoint,
  useDebug,
  watch,
} from "../../src/debug/store";
import { below, refreshValues, scopePath, toggleValue, useValues } from "../../src/debug/values";
import { host } from "../../src/host/bridge";
import { useOverlay } from "../../src/stores/overlay";
import { useProject } from "../../src/stores/project";
import { transportTo } from "../programs";

const root = mkdtempSync(join(tmpdir(), "marrow-store-"));
const program = join(root, "main.fake");
const state = () => useDebug.getState();
const values = () => useValues.getState();
const until = (check: () => void) => vi.waitFor(check, 5_000);
const isAt = (line: number) =>
  until(() => {
    expect(debugState()).toBe("stopped");
    expect(currentSession()?.frame?.line).toBe(line);
  });

beforeAll(() => {
  writeFileSync(program, ["list = 1", "a = 2", "a += a", "say a"].join("\n"));
  const configurations = [{ name: "Fake", type: "lldb", request: "launch", program }];
  mkdirSync(join(root, ".vscode"));
  writeFileSync(join(root, ".vscode", "launch.json"), JSON.stringify({ configurations }));
  useProject.setState({ root });
});

// The Rust side is not there, so the real files and programs are used directly.
beforeEach(() => {
  const transports = new Map<number, Transport>();
  vi.spyOn(host, "read").mockImplementation(async (path) => new Uint8Array(readFileSync(path)));
  vi.spyOn(host, "write").mockResolvedValue(undefined as never);
  vi.spyOn(host, "findDebugger").mockResolvedValue({
    program: process.execPath,
    args: [join(import.meta.dirname, "../fake-debugger.mjs")],
    env: {},
    listens: false,
  });
  vi.spyOn(host, "startServer").mockImplementation(async (id, server, listen) => {
    const transport = transportTo(server.program, server.args);
    transports.set(id, transport);
    await transport.open(listen);
    return null;
  });
  vi.spyOn(host, "sendToServer").mockImplementation(async (id, json) =>
    transports.get(id)?.send(json),
  );
  vi.spyOn(host, "stopServer").mockImplementation(async (id) => transports.get(id)?.close());
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

it("asks before it runs the code of a folder, and runs nothing after a no", async () => {
  writeFileSync(join(root, "Cargo.toml"), "[package]");
  const ran = vi.spyOn(host, "run").mockRejectedValue(new Error("not here"));
  // The view shows these before anybody is asked.
  expect((await readChoices()).map(({ config }) => config.name)).toEqual(["Fake"]);
  const starting = start(true);
  await until(() => expect(useOverlay.getState().overlay?.kind).toBe("ask"));
  useOverlay.getState().close();
  await starting;
  expect(host.startServer).not.toHaveBeenCalled();
  expect(host.findDebugger).not.toHaveBeenCalled();
  expect(ran).not.toHaveBeenCalled();
  rmSync(join(root, "Cargo.toml"));
  expect(state().sessions).toEqual([]);
});

it("debugs from launch.json to the end, with values, watches and the console", async () => {
  await startDebugger();
  addBreakpoint(program, 3);
  watch("a");
  watch("missing");
  const starting = start(true);
  await until(() => expect(useOverlay.getState().overlay?.kind).toBe("ask"));
  const { overlay } = useOverlay.getState();
  if (overlay?.kind === "ask") overlay.done("yes");
  useOverlay.setState({ overlay: undefined });
  await starting;
  await isAt(3);

  await refreshValues();
  const scope = scopePath("Locals");
  expect(values().inside[scope]).toMatchObject([
    { name: "list", value: "1" },
    { name: "a", value: "2" },
  ]);
  const [good, bad] = state().watches;
  expect(values().watched[good!.id]?.value).toBe("2");
  expect(values().watched[bad!.id]?.error).toContain("no missing");
  toggleValue(below(scope, "list"), 2);
  await until(() =>
    expect(values().inside[below(scope, "list")]).toMatchObject([{ value: "zero" }]),
  );

  await currentSession()?.stepOver();
  await isAt(4);
  await refreshValues();
  expect(values().watched[good!.id]?.value).toBe("4");
  // What was open is still open, and was read again.
  expect(values().inside[below(scope, "list")]).toHaveLength(1);

  await evaluateLine("a");
  await evaluateLine("nothing");
  await until(() =>
    expect(state().lines.map(({ kind, text }) => `${kind} ${text.trim()}`)).toEqual([
      "input a",
      "result 4",
      "input nothing",
      "error There is no nothing",
    ]),
  );
  await currentSession()?.continue();
  await until(() => expect(state().sessions).toEqual([]));
  expect(debugState()).toBe("inactive");
  await until(() => expect(state().lines.at(-1)).toMatchObject({ kind: "output", text: "4\n" }));
});

it("tells the program about breakpoints that come and go, and can be stopped", async () => {
  removeAllBreakpoints();
  toggleBreakpoint(program, 2);
  await start(true);
  await isAt(2);
  toggleBreakpoint(program, 4);
  await until(() => {
    const [, added] = state().breakpoints;
    expect(currentSession()?.taken.get(added!.id)?.isVerified).toBe(true);
  });
  await currentSession()?.continue();
  await isAt(4);
  await stop();
  expect(state().sessions).toEqual([]);
});

it("draws the view, the toolbar and the console of a paused program", async () => {
  // Nothing has a size here, and the lists draw only what can be seen.
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  Element.prototype.scrollTo = () => undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  removeAllBreakpoints();
  addBreakpoint(program, 3, { condition: "a == 2" });
  await start(true);
  await isAt(3);
  await refreshValues();
  const place = document.body.appendChild(document.createElement("div"));
  const drawn = createRoot(place);
  await act(async () =>
    drawn.render(
      createElement(
        Tooltip.Provider,
        null,
        createElement(DebugBar),
        createElement(DebugView, { tools: null }),
        createElement(DebugConsole, { tools: null }),
      ),
    ),
  );
  const rows = [...place.querySelectorAll("[data-row]")].map((row) => row.textContent);
  const wanted = ["Variables", "Locals", "a: 2", "Watch", "Call stack", "main", "Breakpoints"];
  expect(wanted.filter((words) => !rows.some((row) => row?.includes(words)))).toEqual([]);
  expect(rows.at(-1)).toContain("main.fake:3");
  expect(rows.at(-1)).toContain("a == 2");
  expect(place.querySelector('[role="toolbar"] [aria-label="Continue"]')).not.toBeNull();

  await act(async () => evaluateLine("a"));
  await act(async () => until(() => expect(state().lines.at(-1)?.kind).toBe("result")));
  expect(place.querySelector('[role="log"]')?.textContent).toContain("> a");
  await act(async () => stop());
  expect(place.querySelector('[role="toolbar"]')).toBeNull();
  await act(async () => drawn.unmount());
  place.remove();
});

it("runs without stopping when it does not debug", async () => {
  await start(false);
  await until(() => expect(state().sessions).toEqual([]));
  expect(state().lines.some(({ text }) => text === "4\n")).toBe(true);
});
