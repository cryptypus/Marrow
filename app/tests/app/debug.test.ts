/** The debugger in the real app, with a scripted one behind it: by mouse, by key and in the view. */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import { it } from "./it.ts";
import { closeAll, pictures } from "./launch.ts";
import { launchAs, network } from "./people.ts";
import { open, project, removeProjects, run, state, textOf, until } from "./steps.ts";

afterAll(async () => {
  await pictures("left");
  await closeAll();
  await removeProjects();
});

const PROGRAM = ["a = 1", "b = 2", "call", "a += b", "say a", "function", "b += b", "end"];
const script = join(import.meta.dirname, "../fake-debugger.mjs");

/** A folder to debug in, and the debugger as a program, as it would be installed. */
function prepare(request: "launch" | "attach" = "launch") {
  const root = project({
    "main.fake": PROGRAM.join("\n"),
    ".vscode/launch.json": `{
      // As VS Code writes it
      "configurations": [
        { "name": "Main", "type": "lldb", "request": "${request}", "${request === "attach" ? "sourcePath" : "program"}": "\${workspaceFolder}/main.fake" },
      ],
    }`,
  });
  const isWindows = process.platform === "win32";
  const debuggers = join(root, isWindows ? "fake.cmd" : "fake.sh");
  const line = `"${process.execPath}" "${script}"`;
  writeFileSync(debuggers, isWindows ? `@${line}\r\n` : `#!/bin/sh\nexec ${line}\n`);
  chmodSync(debuggers, 0o755);
  return { root, settings: { "marrow.debuggers": { lldb: debuggers } } };
}

describe("the debugger", { concurrent: true, timeout: 90_000 }, () => {
  it("attaches to the scripted target and pauses at a breakpoint", async () => {
    const { root, settings } = prepare("attach");
    const app = await launchAs(network(1), 0, [root], undefined, settings);
    await open(app, join(root, "main.fake"));
    await app.page.locator(".view-line", { hasText: "a += b" }).click();
    await app.page.keyboard.press("F9");
    await until(async () => (await state(app)).debug.breakpoints[0]?.line, 4);
    await run(app, "workbench.action.debug.start");
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await until(async () => (await state(app)).debug.frame?.line, 4);
    await run(app, "workbench.action.debug.stop");
    await until(async () => (await state(app)).debug.state, "inactive");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("stops where it was asked to, steps, shows values, and ends", async () => {
    const { root, settings } = prepare();
    const app = await launchAs(network(1), 0, [root], undefined, settings);
    const debug = async () => (await state(app)).debug;
    const at = async () => (await debug()).frame?.line;
    await open(app, join(root, "main.fake"));

    // A click beside the number sets one, and F9 another.
    const number = app.page.locator(".line-numbers", { hasText: /^3$/ });
    const box = (await number.boundingBox())!;
    await app.page.mouse.click(box.x - 8, box.y + box.height / 2);
    await until(async () => (await debug()).breakpoints.map(({ line }) => line), [3]);
    await app.page.locator(".view-line", { hasText: "say a" }).click();
    await app.page.keyboard.press("F9");
    await until(async () => (await debug()).breakpoints.length, 2);

    await app.page.keyboard.press("F5");
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await until(at, 3);
    await app.page.locator(".paused-line").waitFor();
    await run(app, "workbench.view.debug");
    const view = app.page.locator('[data-view="debug"]');
    await view.locator("[data-row]", { hasText: "b: 2" }).waitFor();
    const failures = view.locator("[data-row]", { hasText: "Failures" });
    await failures.getByText("On", { exact: true }).waitFor();
    await failures.click();
    await failures.getByText("Off", { exact: true }).waitFor();

    // F11 goes into the function here, and does not make the window fill the screen.
    await app.page.keyboard.press("F11");
    await until(at, 7);
    expect((await debug()).frames).toHaveLength(2);
    await app.page.keyboard.press("Shift+F11");
    await until(at, 4);
    await view.locator("[data-row]", { hasText: "b: 4" }).waitFor();

    await run(app, "workbench.debug.action.toggleRepl");
    await app.page.getByRole("textbox", { name: "Evaluate" }).fill("b");
    await app.page.keyboard.press("Enter");
    await until(async () => (await debug()).console.at(-1)?.text, "4\n");

    await app.page.keyboard.press("F5");
    await until(at, 5);
    const bar = app.page.getByRole("toolbar", { name: "Debug" });
    await bar.getByRole("button", { name: "Continue" }).click();
    await until(async () => (await debug()).state, "inactive");
    await until(async () => (await debug()).console.at(-1)?.text, "5\n");
    await bar.waitFor({ state: "detached" });
    await run(app, "workbench.action.output.toggleOutput");
    const channel = app.page.getByRole("combobox", { name: "Whose output" });
    await channel.selectOption("Debug: lldb-dap");
    await app.page.getByText("Starting Main", { exact: true }).waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("keeps breakpoints with the text, lets typing go on while paused, and can be stopped", async () => {
    const { root, settings } = prepare();
    const app = await launchAs(network(1), 0, [root], undefined, settings);
    const debug = async () => (await state(app)).debug;
    await open(app, join(root, "main.fake"));
    await app.page.locator(".view-line", { hasText: "a += b" }).click();
    await app.page.keyboard.press("F9");
    await until(async () => (await debug()).breakpoints[0]?.line, 4);
    await app.page.locator(".view-line", { hasText: "a = 1" }).click();
    await app.page.keyboard.press("Home");
    await app.page.keyboard.type("c = 1\n");
    await until(async () => (await debug()).breakpoints[0]?.line, 5);

    await run(app, "workbench.action.debug.start");
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    // The file was saved before it started, or it would stop somewhere else.
    await until(async () => (await debug()).frame?.line, 5);
    await app.page.locator(".view-line", { hasText: "c = 1" }).click();
    await app.page.keyboard.press("End");
    await app.page.keyboard.type("23");
    await until(async () => (await textOf(app, "main.fake"))?.split("\n")[0], "c = 123");
    await run(app, "workbench.action.debug.stop");
    await until(async () => (await debug()).state, "inactive");
    expect(app.problems).toEqual([]);
    await app.close();
  });
});
