/** Steps that the tests of the app share. */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspect, isDeepStrictEqual } from "node:util";

import { pictures, remove, type RunningApp } from "./launch.ts";

const folders: string[] = [];

export function project(files: Record<string, string>): string {
  // Windows TEMP can use an 8.3 alias. Open files under the same full path as the app.
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), "marrow-project-"));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  return folder;
}

export const state = ({ page }: RunningApp) => page.evaluate(() => window.marrow.state());
export const run = ({ page }: RunningApp, id: string, args?: unknown) =>
  page.evaluate(([name, words]) => void window.marrow.run(name as never, words as never), [
    id,
    args,
  ] as const);
export const textOf = async (app: RunningApp, path: string) => {
  const { documents } = await state(app);
  const found = documents.find(({ input }) => input.type === "file" && input.path.endsWith(path));
  return app.page.evaluate((id) => window.marrow.text(id), found?.id ?? "");
};
export const open = async (
  app: RunningApp,
  path: string,
  place: { line?: number; column?: number } = {},
) => {
  await run(app, "vscode.open", { path, ...place });
  await until(async () => (await state(app)).activeFile, path);
  await app.page.waitForFunction(() => document.activeElement?.closest(".monaco-editor"));
};

/** Reads again and again until the value is right. `expect.poll` cannot run in several tests at once. */
export async function until<T>(read: () => T | Promise<T>, wanted: T | RegExp, ms = 15_000) {
  const isRight = (value: T) =>
    wanted instanceof RegExp ? wanted.test(String(value)) : isDeepStrictEqual(value, wanted);
  const end = Date.now() + ms;
  let value = await read();
  while (!isRight(value) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  if (!isRight(value)) {
    await pictures(`failed-${process.uptime().toFixed(0)}`);
    throw new Error(`${inspect(value)} is not ${inspect(wanted)}`);
  }
}

/** Joins the project that the list shows, and keeps it in the folder that is offered. */
export async function joinLive(app: RunningApp) {
  await app.page
    .locator('[data-view="live"]')
    .getByRole("button", { name: "Join", exact: true })
    .click();
  await app.page.getByRole("dialog").getByRole("button", { name: "Join", exact: true }).click();
}

export const removeProjects = () => Promise.all(folders.map(remove));
