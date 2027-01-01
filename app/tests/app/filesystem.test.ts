import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { open, project, state, textOf, until } from "./steps";

it("opens files from a native drop without copying or moving them", async () => {
  const folder = project({ "local.txt": "inside" });
  const source = project({ "dropped.txt": "outside" });
  const path = join(source, "dropped.txt");
  const app = await launch([folder]);
  await app.page.evaluate(async (dropped) => {
    const { invoke } = Reflect.get(window, "__TAURI_INTERNALS__") as {
      invoke: (command: string, args: unknown) => Promise<unknown>;
    };
    await invoke("plugin:event|emit", {
      event: "tauri://drag-drop",
      payload: { paths: [dropped], position: { x: 0, y: 0 } },
    });
  }, path);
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
