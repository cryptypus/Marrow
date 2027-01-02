import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect } from "vitest";
import { it } from "./it";
import { launch, type RunningApp } from "./launch";
import { project, removeProjects, state, textOf, until } from "./steps";

afterAll(removeProjects);

it("uses Windows Open and Save As to round-trip a file with spaces", async () => {
  const folder = project({ "sample one.txt": "round trip" });
  const app = await launch([folder]);
  async function choose(command: string, name: string) {
    if (!app.pid) throw new Error("No test process");
    const result = app.page.evaluate((id) => window.marrow.run(id), command);
    const dialog = promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        join(import.meta.dirname, "windows-dialog.ps1"),
        String(app.pid),
        join(folder, name),
      ],
      { windowsHide: true, timeout: 25000 },
    );
    const [value] = await Promise.all([result, dialog]);
    if (command.endsWith("saveAs")) expect(value).toBe(true);
  }
  await choose("workbench.action.files.openFile", "sample one.txt");
  await until(() => textOf(app, "sample one.txt"), "round trip");
  await app.page.waitForFunction(() => document.activeElement?.closest(".monaco-editor"));
  await choose("workbench.action.files.saveAs", "sample two.txt");
  const output = join(folder, "sample two.txt");
  await until(() => existsSync(output), true);
  expect(readFileSync(output, "utf8")).toBe("round trip");
});

it("toggles and restores individual activity and status bar items", async () => {
  const app = await launch([project({ "file.txt": "test" })]);
  for (const [part, other, name] of [
    ["activity.search", "activity.explorer", "Activity bar"],
    ["status.problems", "status", "Status bar"],
  ] as const) {
    const item = app.page.locator(`[data-part="${part}"]`).first();
    await item.click({ button: "right" });
    await app.page
      .getByRole("menuitem", { name: /^Hide “/ })
      .first()
      .click();
    await item.waitFor({ state: "hidden" });
    await app.page.locator(`[data-part="${other}"]`).first().click({ button: "right" });
    await app.page.getByRole("menuitem", { name: `Reset ${name} items` }).click();
    await item.waitFor({ state: "visible" });
  }
});

it("rejects invalid external arguments before opening a file", async () => {
  const app: RunningApp = await launch([project({ "file.txt": "test" })]);
  const before = (await state(app)).activeFile;
  await expect(
    app.page.evaluate(() => window.marrow.run("vscode.open", { path: 42 })),
  ).rejects.toThrow("Invalid arguments");
  expect((await state(app)).activeFile).toBe(before);
});
