/** Right-click menus in the real app: exactly what was clicked, and by keyboard too. */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { afterAll, describe, expect } from "vitest";

import { it } from "./it.ts";
import { closeAll, pictures } from "./launch.ts";
import { launchAs, network, type Someone } from "./people.ts";
import { open, project, removeProjects, run, state, textOf, until } from "./steps.ts";

afterAll(async () => {
  // What still runs belongs to a test that failed.
  await pictures("left");
  await closeAll();
  await removeProjects();
});

const shot = async (app: Someone, name: string) => {
  const folder = process.env["MARROW_SHOTS"];
  if (folder) await app.page.screenshot({ path: join(folder, `${name}.png`) });
};

/** Opens the menu of something, and gives the words in it. */
async function menuOf(app: Someone, what: Locator, position?: { x: number; y: number }) {
  await what.click({ button: "right", ...(position ? { position } : {}) });
  const menu = app.page.getByRole("menu").first();
  await menu.waitFor();
  return (await menu.getByRole("menuitem").allInnerTexts()).map((words) =>
    words.split("\n")[0]!.trim(),
  );
}
const choose = (app: Someone, name: string) =>
  app.page.getByRole("menuitem", { name, exact: false }).first().click();
const close = async (app: Someone) => {
  await app.page.keyboard.press("Escape");
  await app.page.getByRole("menu").first().waitFor({ state: "detached" });
};
const git = (cwd: string, ...args: string[]) => {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  const { status, stderr } = spawnSync("git", [...who, ...args], { cwd, encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
};

describe("right-click menus", { concurrent: true, timeout: 90_000 }, () => {
  it("creates files from the Explorer context menu", async () => {
    const root = project({ "src/old.txt": "old" });
    const app = await launchAs(network(1), 0, [root]);
    const tree = app.page.getByRole("tree", { name: "Files" });
    const create = async (folder: string, name: string) => {
      await choose(app, "New file");
      const input = tree.getByRole("textbox", { name: "File name" });
      await input.waitFor({ timeout: 3000 });
      await app.page.keyboard.type(name);
      await app.page.keyboard.press("Enter");
      await until(async () => existsSync(join(folder, name)), true);
    };
    await menuOf(app, tree.locator("[data-row]", { hasText: "src" }));
    await create(join(root, "src"), "child.txt");
    await menuOf(app, tree, { x: 20, y: 150 });
    await create(root, "root.txt");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("offers only commands that exist, and nothing of AI while it is off", async () => {
    const root = project({ "a.ts": "const one = 1;\nconst two = 2;\n", "b/c.txt": "x\n" });
    const app = await launchAs(network(1), 0, [root]);
    const missing = await app.page.evaluate(() => {
      const known = new Set(window.marrow.commands().map(({ id }) => id));
      return window.marrow
        .menus()
        .flatMap(({ place, commands }) =>
          commands.filter((id) => !known.has(id)).map((id) => `${place}: ${id}`),
        );
    });
    expect(missing).toEqual([]);

    // The Windows clipboard is shared with other tests and can still contain files.
    await app.page.evaluate(() => navigator.clipboard.writeText(""));
    const files = app.page.locator('[data-view="explorer"]');
    const file = await menuOf(app, files.locator("[data-row]", { hasText: "a.ts" }));
    expect(file[0]).toBe("Open to the side");
    expect(file).toContain("Rename…");
    expect(file.join()).not.toMatch(/chat|AI/);
    // Nothing was copied, so pasting is grey and says why.
    const paste = app.page.getByRole("menuitem", { name: "Paste" });
    expect(await paste.getAttribute("aria-disabled")).toBe("true");
    expect(await paste.innerText()).toContain("nothing was copied");
    await shot(app, "menu-file");
    await choose(app, "Copy relative path");
    const folder = await menuOf(app, files.locator("[data-row]", { hasText: "b" }).last());
    expect(folder[0]).toBe("New file…");
    await close(app);

    await open(app, join(root, "a.ts"));
    const text = app.page.locator(".view-line", { hasText: "two" });
    const inText = await menuOf(app, text);
    expect(inText).toContain("Paste");
    expect(inText).not.toContain("Cut");
    await shot(app, "menu-text");
    await close(app);
    const number = app.page.locator(".line-numbers", { hasText: /^2$/ });
    expect(await menuOf(app, number)).toContain("Copy path and line");
    await choose(app, "Select line");
    await until(async () => (await state(app)).selections[0]?.text, "const two = 2;\n");
    // With something selected there is more to do.
    await app.page.keyboard.press("Shift+F10");
    await app.page.getByRole("menuitem", { name: "Cut" }).waitFor();
    await app.page.keyboard.press("ArrowDown");
    await close(app);

    const tab = app.page.getByRole("tab", { name: "a.ts" });
    expect(await menuOf(app, tab)).toContain("Close others");
    await choose(app, "Pin");
    await until(async () => await tab.count(), 1);
    await menuOf(app, tab);
    await app.page.getByRole("menuitem", { name: "Unpin" }).waitFor();
    await close(app);

    // A native file list enables Paste even without an internal clipboard entry.
    await menuOf(app, files.locator("[data-row]", { hasText: "a.ts" }));
    await choose(app, "Copy");
    await app.page.waitForFunction(
      async (path) => {
        const { invoke } = Reflect.get(window, "__TAURI_INTERNALS__") as {
          invoke: (command: string) => Promise<string[]>;
        };
        return (await invoke("clipboard_files")).includes(path);
      },
      join(root, "a.ts"),
    );
    await menuOf(app, files.locator("[data-row]", { hasText: "b" }).last());
    expect(await paste.getAttribute("aria-disabled")).toBe("false");
    await choose(app, "Paste");
    await until(() => existsSync(join(root, "b", "a.ts")), true);

    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("leaves out and adds what the user wants", async () => {
    const root = project({ "a.txt": "x\n" });
    const app = await launchAs(network(1), 0, [root], undefined, {
      "menus.hidden": { "filesExplorer.cut": true },
      "menus.extra": {
        "explorer.file": ["workbench.action.toggleSidebarVisibility", "not.a.command"],
      },
    });
    const file = app.page.locator('[data-view="explorer"] [data-row]', { hasText: "a.txt" });
    const words = await menuOf(app, file);
    expect(words).not.toContain("Cut");
    expect(words).toContain("Copy");
    expect(words.at(-1)).toBe("Show or Hide Side Bar");
    await app.close();
  });

  it("works with changes, marks beside the text, and commits", async () => {
    const root = project({ "a.txt": "one\ntwo\nthree\n" });
    git(root, "init", "-q", "-b", "main");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "First");
    git(root, "commit", "-q", "--allow-empty", "-m", "Second");
    writeFileSync(join(root, "a.txt"), "one\nTWO\nthree\n");
    const app = await launchAs(network(1), 0, [root]);
    await open(app, join(root, "a.txt"));
    const mark = app.page.locator(".git-mark");
    await mark.waitFor();
    expect((await menuOf(app, mark, { x: 1, y: 8 }))[0]).toBe("Show what changed");
    await shot(app, "menu-mark");
    await choose(app, "Take this change back");
    await until(() => textOf(app, "a.txt"), "one\ntwo\nthree\n");

    await run(app, "workbench.view.scm");
    const view = app.page.locator('[data-view="git"]');
    await view.getByRole("button", { name: "Commits" }).click();
    const last = view.locator("[data-row]", { hasText: "Second" });
    expect(await menuOf(app, last)).toContain("Undo it, and keep its changes");
    await shot(app, "menu-commit");
    await choose(app, "Undo it");
    await last.waitFor({ state: "detached" });
    await view.locator("[data-row]", { hasText: "First" }).waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("knows files, links and errors in a terminal", async () => {
    const root = project({ "src/main.rs": "fn main() {}\n", "say.txt": "" });
    const words = "error: src/main.rs:1 is wrong, see https://example.com/help";
    writeFileSync(join(root, "say.txt"), `${words}\n`);
    const app = await launchAs(network(1), 0, [root]);
    await run(app, "workbench.action.terminal.new", { run: "cat say.txt" });
    const screen = app.page.locator(".xterm-screen").first();
    const terminal = async () => {
      const { terminals } = await state(app);
      const id = terminals[0]?.id ?? 0;
      return app.page.evaluate((one) => window.marrow.terminal(one), id);
    };
    await until(
      terminal,
      /error: src\/main\.rs:1 is wrong, see https:\/\/example\.com\/help\r?\n/,
      30_000,
    );
    const lines = (await terminal()).split("\n");
    const row = lines.findIndex((line) => line.startsWith("error:"));
    const box = (await screen.boundingBox())!;
    const { cols, rows } = (await app.page.evaluate(
      (one) => window.marrow.terminalSize(one),
      (await state(app)).terminals[0]!.id,
    ))!;
    const at = (column: number) => ({
      x: ((column + 0.5) * box.width) / cols,
      y: ((row + 0.5) * box.height) / rows,
    });
    const menu = await menuOf(app, screen, at(10));
    expect(menu[0]).toBe("Open src/main.rs:1");
    expect(menu).toContain("Paste");
    await shot(app, "menu-terminal");
    await choose(app, "Open src/main.rs");
    await until(async () => (await state(app)).activeFile, join(root, "src", "main.rs"));
    expect(app.problems).toEqual([]);
    await app.close();
  });
});
