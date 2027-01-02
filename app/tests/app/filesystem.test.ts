import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { it } from "./it";
import { launch, type RunningApp } from "./launch";
import { open, project, run, state, textOf, until } from "./steps";

async function drop(app: RunningApp, path: string, selector?: string) {
  await app.page.evaluate(
    async ({ dropped, center }) => {
      const target = center ? document.querySelector(center) : null;
      if (center && !target) throw new Error("Missing project drop target");
      const rect = target?.getBoundingClientRect();
      const position = rect
        ? {
            x: Math.round((rect.left + rect.width / 2) * window.devicePixelRatio),
            y: Math.round((rect.top + rect.height / 2) * window.devicePixelRatio),
          }
        : { x: 0, y: 0 };
      const { invoke } = Reflect.get(window, "__TAURI_INTERNALS__") as {
        invoke: (command: string, args: unknown) => Promise<unknown>;
      };
      await invoke("plugin:event|emit", {
        event: "tauri://drag-drop",
        payload: { paths: [dropped], position },
      });
    },
    { dropped: path, center: selector },
  );
}

it("opens a dropped project in the same window and shows directional resize handles", async () => {
  const folder = project({ "local.txt": "inside" });
  const source = project({ "nested/dropped.txt": "outside" });
  const app = await launch([folder]);
  const frame = app.page.locator("[data-resize=North]");
  await frame.waitFor();
  expect(await frame.evaluate((el) => getComputedStyle(el).cursor)).toBe("ns-resize");
  expect(await frame.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("4px");
  expect(await app.page.locator("[data-resize]").count()).toBe(8);
  await drop(app, source, "[data-project-drop]");
  const dialog = app.page.getByRole("dialog");
  await dialog.getByText("Do you trust this folder?").waitFor();
  expect(await dialog.innerText()).toContain(source);
  expect(await dialog.getByText("Trust and open in new window").count()).toBe(1);
  await dialog.getByText("Cancel").click();
  expect((await state(app)).folder).toBe(folder);
  await drop(app, source, "[data-project-drop]");
  await dialog.getByText("Trust and open here").click();
  await app.page.waitForFunction((path) => window.marrow?.state().folder === path, source);
  expect((await state(app)).folder).toBe(source);
});

it("trusts a folder in an empty window and keeps that project when opening another", async () => {
  const app = await launch([]);
  const first = project({ "first.txt": "one" });
  const second = project({ "second.txt": "two" });
  await drop(app, first);
  await app.page.getByRole("button", { name: "Trust and open", exact: true }).click();
  await app.page.waitForFunction((path) => window.marrow?.state().folder === path, first);
  await drop(app, second);
  const next = app.page.context().waitForEvent("page");
  await app.page.getByText("Trust and open in new window").click();
  const page = await next;
  await page.waitForFunction((path) => window.marrow?.state().folder === path, second);
  expect((await state(app)).folder).toBe(first);
});

it("shows About details and sizes the window from the maximize menu", async () => {
  const app = await launch([project({ "local.txt": "inside" })]);
  await run(app, "workbench.action.showAboutDialog");
  const dialog = app.page.getByRole("dialog");
  await dialog.getByText("View on GitHub").waitFor();
  expect(await dialog.innerText()).toContain("https://github.com/cryptypus/Marrow");
  await dialog.getByText("Cancel").click();
  const before = await app.page.evaluate(() => window.innerWidth);
  await app.page.getByRole("button", { name: "Maximize", exact: true }).hover();
  const picker = app.page.getByRole("group", { name: "Snap layouts" });
  await picker.getByRole("button", { name: "Middle third" }).click();
  await app.page.waitForFunction((width) => window.innerWidth !== width, before);
  expect(await picker.count()).toBe(0);
});

it("copies a file dropped onto an Explorer folder without opening it", async () => {
  const folder = project({ "dest/existing.txt": "keep" });
  const source = project({ "dropped.txt": "outside" });
  const app = await launch([folder]);
  await run(app, "workbench.view.explorer");
  const row = '[data-view="explorer"] [data-row][aria-expanded]';
  await app.page.locator(row).first().waitFor();
  const path = join(source, "dropped.txt");
  await drop(app, path, row);
  const copy = join(folder, "dest", "dropped.txt");
  await until(() => existsSync(copy), true);
  expect(readFileSync(copy, "utf8")).toBe("outside");
  expect(readFileSync(path, "utf8")).toBe("outside");
  expect((await state(app)).activeFile).not.toBe(path);
});

it("opens files from a native drop without copying or moving them", async () => {
  const folder = project({ "local.txt": "inside" });
  const source = project({ "dropped.txt": "outside" });
  const path = join(source, "dropped.txt");
  const app = await launch([folder]);
  await drop(app, path);
  await until(() => textOf(app, "dropped.txt"), "outside");
  expect(readFileSync(path, "utf8")).toBe("outside");
  expect((await state(app)).folder).toBe(folder);
});

it("reloads clean files and preserves unsaved text when a file changes outside Marrow", async () => {
  const folder = project({ "note.txt": "before" });
  const path = join(folder, "note.txt");
  const app = await launch([folder]);
  await open(app, path);
  writeFileSync(path, "after");
  await until(() => textOf(app, "note.txt"), "after");
  await app.page.keyboard.press("End");
  await app.page.keyboard.type(" unsaved");
  await until(() => textOf(app, "note.txt"), "after unsaved");
  writeFileSync(path, "another program");
  await until(async () => (await state(app)).documents.some(({ conflict }) => conflict), true);
  expect(await textOf(app, "note.txt")).toBe("after unsaved");
});
