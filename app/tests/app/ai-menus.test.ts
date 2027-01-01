/** AI in the right-click menus of the real app. The models are scripts. */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { afterAll, describe, expect } from "vitest";

import { FakeModel, Outsider, type Say } from "./agents.ts";
import { it } from "./it.ts";
import { closeAll, pictures } from "./launch.ts";
import { launchAs, network, type Someone } from "./people.ts";
import { open, project, removeProjects, run, state, textOf, until } from "./steps.ts";

const models: FakeModel[] = [];
const outsiders: Outsider[] = [];

afterAll(async () => {
  for (const outsider of outsiders) outsider.kill();
  for (const model of models) model.close();
  await pictures("left");
  await closeAll();
  await removeProjects();
});

const FILES = {
  "sum.ts": "export function sum(a: number, b: number) {\n  return a + b;\n}\n\n\n",
  "sum.py": "def total(a, b):\n    return a + b\n\n\n",
  "sum.rs": "fn plus(a: i32, b: i32) -> i32 {\n    a + b\n}\n\n\n",
  ".env": "TOKEN=very-secret\n",
};

async function start(script: Say[], more: object = {}, prepare?: (root: string) => void) {
  const model = await FakeModel.start(...script);
  models.push(model);
  const root = project(FILES);
  prepare?.(root);
  const app = await launchAs(network(1), 0, [root], undefined, { ...model.settings, ...more });
  await until(async () => (await state(app)).agents !== undefined, true);
  return { app, root, model };
}

const menuOf = async (app: Someone, what: Locator) => {
  await what.click({ button: "right" });
  await app.page.getByRole("menu").first().waitFor();
};
const choose = (app: Someone, name: string) =>
  app.page.getByRole("menuitem", { name, exact: true }).click();
const chooseMore = async (app: Someone, name: string) => {
  await app.page.getByRole("menuitem", { name: "AI", exact: true }).click();
  await choose(app, name);
};
const shot = async (app: Someone, name: string) => {
  const folder = process.env["MARROW_SHOTS"];
  if (folder) await app.page.screenshot({ path: join(folder, `${name}.png`) });
};
const boxOf = (app: Someone, name: string) => app.page.getByRole("dialog", { name });
const rowOf = (app: Someone, name: string) =>
  app.page.locator('[data-view="explorer"] [data-row]', { hasText: name });
const gitAsTest = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });
const git = (cwd: string, ...args: string[]) => {
  const { status, stderr } = gitAsTest(cwd, ...args);
  if (status !== 0) throw new Error(stderr);
};

describe("AI in the menus", { concurrent: true, timeout: 120_000 }, () => {
  it("explains, simplifies and documents code in three languages", async () => {
    const { app, root, model } = await start([]);
    const cases = [
      { file: "sum.ts", name: "sum", old: "  return a + b;", now: "  return b + a;" },
      { file: "sum.py", name: "total", old: "    return a + b", now: "    return b + a" },
      { file: "sum.rs", name: "plus", old: "    a + b", now: "    b + a" },
    ];
    for (const { file, name, old, now } of cases) {
      const path = join(root, file);
      await open(app, path);
      const before = model.asked.length;
      model.add({ text: `It adds, in **${name}**.`, pauseMs: 10 });
      await menuOf(app, app.page.getByText(name, { exact: true }).first());
      await choose(app, "Explain");
      const box = boxOf(app, "Explain");
      await box.locator("strong", { hasText: name }).waitFor();
      if (file === "sum.rs") await shot(app, "ai-box");
      const sent = JSON.stringify(model.asked[before]);
      expect(sent).toContain(`${name} in ${file}:1`);
      expect(sent).toContain(old.trim());
      await app.page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });

      // An edit shows what it would do, and is one step to undo.
      const text = await textOf(app, file);
      await open(app, path, { line: 2 });
      await app.page.keyboard.press("Shift+End");
      model.add({ text: now });
      await app.page.keyboard.press("Shift+F10");
      await chooseMore(app, "Simplify");
      const edit = app.page.getByRole("group", { name: "Edit with AI" });
      await edit.getByRole("button", { name: "Accept" }).waitFor();
      expect(await textOf(app, file)).toBe(text);
      // The whole instruction can be read (or grew to its cap on narrow displays).
      const isCut = (field: HTMLElement) =>
        field.clientHeight < 90 && field.scrollHeight > field.clientHeight + 2;
      await until(() => edit.getByRole("textbox").evaluate(isCut), false);
      if (file === "sum.rs") await shot(app, "ai-edit");
      await edit.getByRole("button", { name: "Accept" }).click();
      await until(() => textOf(app, file), text!.replace(old, now));
      await app.page.keyboard.press("Control+z");
      await until(() => textOf(app, file), text!);
    }
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("answers a question where it was asked, and goes on in the chat", async () => {
    const { app, model } = await start([
      { text: "Three files." },
      { text: "word ".repeat(300), pauseMs: 20 },
    ]);
    await menuOf(app, rowOf(app, "sum.py"));
    await choose(app, "Ask AI…");
    const box = boxOf(app, "Ask AI");
    const field = box.getByRole("textbox", { name: "Message" });
    await until(() => field.evaluate((one) => one === document.activeElement), true);
    await field.fill("What is this?");
    await field.press("Enter");
    await box.getByText("Three files.").waitFor();
    expect(JSON.stringify(model.asked[0])).toContain("def total");
    await field.fill("Tell me more");
    await field.press("Enter");
    await until(() => model.asked.length, 2);
    await box.getByRole("button", { name: "Stop" }).click();
    await until(() => model.cancelled, 1);
    await box.getByRole("button", { name: "Go on in the chat" }).click();
    await app.page.locator('[data-region="chat"]').getByText("Three files.").waitFor();
    await app.close();
  });

  it("never sends a secret file", async () => {
    const { app, root, model } = await start([{ text: "ok" }]);
    await menuOf(app, rowOf(app, ".env"));
    await choose(app, "Explain");
    const warning = app.page.getByText("Models may not see .env.");
    await warning.waitFor();
    await app.page.getByRole("button", { name: "Dismiss" }).click();
    await warning.waitFor({ state: "detached" });
    await open(app, join(root, ".env"));
    await app.page.keyboard.press("Shift+F10");
    await choose(app, "Ask AI…");
    await warning.waitFor();
    expect(await app.page.getByRole("dialog").count()).toBe(0);
    expect(model.asked).toEqual([]);
    await app.close();
  });

  it("writes a message for what is staged, and leaves the secret out", async () => {
    const { app, model } = await start([{ text: "Swap the numbers" }], {}, (root) => {
      git(root, "init", "-q");
      git(root, "add", ".");
      git(root, "commit", "-qm", "First");
      writeFileSync(join(root, "sum.ts"), FILES["sum.ts"].replace("a + b", "b + a"));
      writeFileSync(join(root, ".env"), "TOKEN=another-secret\n");
      git(root, "add", ".");
      // Not staged, so the commit is not about it.
      writeFileSync(join(root, "sum.py"), FILES["sum.py"].replace("a + b", "a - b"));
    });
    await until(async () => (await state(app)).git?.changes.length, 3);
    await run(app, "marrow.ai.commitMessage");
    const box = boxOf(app, "Write a commit message");
    await box.getByText("Not sent: .env").waitFor();
    await box.getByRole("button", { name: "Use it" }).waitFor();
    await shot(app, "ai-message");
    await box.getByRole("button", { name: "Use it" }).click();
    const message = app.page.locator('[data-view="git"] textarea');
    await until(() => message.inputValue(), "Swap the numbers");
    const sent = JSON.stringify(model.asked[0]);
    expect(sent).toContain("return b + a");
    expect(sent).not.toContain("secret");
    expect(sent).not.toContain("a - b");
    await app.close();
  });

  it("puts a command into the terminal and does not run it", async () => {
    const { app, model } = await start([{ text: "```\necho it-ran\n```" }]);
    await run(app, "workbench.action.terminal.new");
    const { terminals } = await state(app);
    const words = () => app.page.evaluate((id) => window.marrow.terminal(id), terminals[0]!.id);
    await until(words, /[>$] ?$/);
    await run(app, "marrow.ai.suggestCommand");
    const box = boxOf(app, "Suggest a command");
    await box.getByRole("textbox", { name: "Message" }).fill("say that it ran");
    await box.getByRole("textbox", { name: "Message" }).press("Enter");
    await box.getByRole("button", { name: "Put it in the terminal" }).click();
    await until(words, /echo it-ran\s*$/);
    expect(JSON.stringify(model.asked[0])).toContain("say that it ran");
    await app.close();
  });

  it("opens the set-up without a model, and goes on when there is one", async () => {
    const none = { "ai.models": {}, "ai.model.chat": "" };
    const { app, root, model } = await start([{ text: "All good" }], none);
    await open(app, join(root, "sum.ts"));
    await menuOf(app, app.page.getByText("sum", { exact: true }).first());
    await choose(app, "Explain");
    const page = app.page.getByRole("region", { name: "Models" });
    await page.getByLabel("From").selectOption("Ollama");
    await page.getByLabel("Address").fill(model.settings["ai.models"].Fake.url);
    await page.getByLabel("Model", { exact: true }).fill("fake-1");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await boxOf(app, "Explain").getByText("All good").waitFor();
    expect(JSON.stringify(model.asked[0])).toContain("return a + b");
    await app.close();
  });

  it("has the user's own actions, with a shortcut, and hides what they hide", async () => {
    const { app, root, model } = await start([], {
      "ai.actions": {
        "my-shout": { name: "Shout", wish: "Shout about {it}", does: "ask", on: ["symbol"] },
        document: { isHidden: true },
      },
    });
    model.otherwise = { text: "LOUD" };
    writeFileSync(
      join(app.dataDir, "keybindings.json"),
      JSON.stringify([{ key: "ctrl+alt+9", command: "marrow.ai.own.my-shout" }]),
    );
    await open(app, join(root, "sum.ts"));
    await menuOf(app, app.page.getByText("sum", { exact: true }).first());
    await app.page.getByRole("menuitem", { name: "AI", exact: true }).click();
    await app.page.getByRole("menuitem", { name: /^Shout/ }).waitFor();
    await shot(app, "ai-menu");
    expect(await app.page.getByRole("menuitem", { name: "Document" }).count()).toBe(0);
    await app.page.keyboard.press("Escape");
    await app.page.keyboard.press("Escape");
    await until(async () => {
      await app.page.keyboard.press("Control+Alt+9");
      return boxOf(app, "Shout").count();
    }, 1);
    await boxOf(app, "Shout").getByText("LOUD").first().waitFor();
    expect(JSON.stringify(model.asked[0])).toContain("Shout about sum in sum.ts:1");
    await app.close();
  });

  /** The words of an agent's first question, and what was opened for it. */
  const askedLast = (model: FakeModel) => JSON.stringify(model.asked.at(-1)!.messages);
  const isIdle = (app: Someone) =>
    until(async () => (await state(app)).chat.talk?.isBusy ?? false, false);

  it("fixes an error, and says honestly whether it is gone", async () => {
    const languages = {
      command: process.execPath,
      args: [join(import.meta.dirname, "fake-server.mjs")],
      languages: ["plaintext"],
    };
    const { app, root, model } = await start(
      [],
      {
        "marrow.languageServers": {
          fake: languages,
          typescript: false,
          python: false,
          rust: false,
        },
      },
      (folder) => {
        writeFileSync(join(folder, "main.fake"), "good\nis bad\n");
        writeFileSync(join(folder, "more.fake"), "also bad\n");
      },
    );
    await open(app, join(root, "more.fake"));
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await open(app, join(root, "main.fake"), { line: 2, column: 5 });
    await until(async () => (await state(app)).problems.length, 2);

    /** One round: ask for the fix, hand something in, take it. */
    const fix = async (now: string) => {
      const count = model.asked.length;
      model.add({ calls: [{ tool: "read", args: { path: "main.fake" } }] });
      model.otherwise = { text: "One moment." };
      await app.page.locator(".view-line", { hasText: "bad" }).click();
      await app.page.keyboard.press("Shift+F10");
      expect(await app.page.getByRole("menuitem").first().innerText()).toBe("Fix with AI");
      await choose(app, "Fix with AI");
      await until(() => model.asked.length, count + 2);
      await isIdle(app);
      const version = /version (\w+)/.exec(askedLast(model))?.[1];
      model.add(
        { calls: [{ tool: "edit", args: { path: "main.fake", version, content: now } }] },
        { calls: [{ tool: "submit", args: { intent: "Fixes it" } }] },
        { text: "Done." },
      );
      const chat = app.page.locator('[data-region="chat"]');
      await chat.getByRole("textbox", { name: "Message" }).fill("Go on");
      await chat.getByRole("textbox", { name: "Message" }).press("Enter");
      const waiting = async () =>
        (await state(app)).agents?.works.filter(({ verdict }) => verdict === "waiting").length;
      await until(waiting, 1, 30_000);
      await isIdle(app);
      await run(app, "marrow.agents.review");
      await app.page
        .locator("[data-work]")
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      await until(waiting, 0);
      await open(app, join(root, "main.fake"));
      return JSON.stringify(model.asked[count]!.messages);
    };
    // It says it is done, and it is not.
    const sent = await fix("good\nis still bad\n");
    expect(sent).toContain("main.fake:2: This is bad");
    expect(sent).toContain("Find the cause first");
    await app.page.getByText("The error is still there: This is bad").waitFor({ timeout: 25_000 });
    await fix("good\nis fine\n");
    await app.page.getByText("The error is gone").waitFor({ timeout: 25_000 });

    // All of one kind, from the list of problems.
    await run(app, "workbench.actions.view.problems");
    const count = model.asked.length;
    await menuOf(app, app.page.locator('[data-region="panel"] [data-row]', { hasText: "is bad" }));
    await chooseMore(app, "Fix all like this");
    await until(() => model.asked.length > count, true);
    expect(JSON.stringify(model.asked[count]!.messages)).toContain("more.fake:1: This is bad");
    await isIdle(app);
    expect(app.problems).toEqual([]);
  });

  it("changes, converts and tests code in three languages", async () => {
    const { app, root, model } = await start([]);
    const cases = [
      { file: "sum.ts", old: "  return a + b;" },
      { file: "sum.py", old: "    return a + b" },
      { file: "sum.rs", old: "    a + b" },
    ];
    const edit = app.page.getByRole("group", { name: "Edit with AI" });
    for (const { file, old } of cases) {
      const text = (await textOf(app, file)) ?? FILES[file as keyof typeof FILES];
      for (const [name, wish] of [
        ["Fix", "Fix what is wrong"],
        ["Improve", "Improve this piece"],
        ["Add comments", "Add short comments"],
      ] as const) {
        await open(app, join(root, file), { line: 2 });
        await app.page.keyboard.press("Home");
        await app.page.keyboard.press("Home");
        await app.page.keyboard.press("Shift+End");
        model.add({ text: `${old} // ${name}` });
        await app.page.keyboard.press("Shift+F10");
        await chooseMore(app, name);
        await edit.getByRole("button", { name: "Accept" }).waitFor();
        expect(askedLast(model)).toContain(wish);
        // Discarding leaves nothing behind.
        await app.page.keyboard.press("Escape");
        await edit.waitFor({ state: "detached" });
        expect(await textOf(app, file)).toBe(text);
      }

      const { documents } = await state(app);
      model.add({ text: "```\n(converted)\n```" });
      await app.page.keyboard.press("Shift+F10");
      await chooseMore(app, "Convert to another language…");
      await app.page.keyboard.type("Go");
      await app.page.getByRole("option", { name: "Go", exact: true }).click();
      await boxOf(app, "In Go").getByRole("button", { name: "Open as a new file" }).click();
      await until(async () => (await state(app)).documents.length, documents.length + 1);
      expect(askedLast(model)).toContain("Write this piece in Go");

      const count = model.asked.length;
      model.add({ text: "Tests are not needed." });
      await open(app, join(root, file), { line: 2 });
      await app.page.keyboard.press("Shift+End");
      await app.page.keyboard.press("Shift+F10");
      await chooseMore(app, "Write tests");
      await until(() => model.asked.length > count, true);
      await isIdle(app);
      const sent = JSON.stringify(model.asked[count]);
      expect(sent).toContain(`Write tests for ${file}:2`);
      expect(sent).toContain('"submit"');
    }
    expect(app.problems).toEqual([]);
  });

  it("documents, checks and renames a name", async () => {
    const languages = {
      command: process.execPath,
      args: [join(import.meta.dirname, "fake-server.mjs")],
      languages: ["plaintext"],
    };
    const { app, root, model } = await start(
      [],
      {
        "marrow.languageServers": {
          fake: languages,
          typescript: false,
          python: false,
          rust: false,
        },
      },
      (folder) => {
        writeFileSync(join(folder, "main.fake"), "thing one\n");
        writeFileSync(join(folder, "other.fake"), "first\nthing\n");
      },
    );
    await open(app, join(root, "main.fake"), { line: 1, column: 2 });
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await open(app, join(root, "main.fake"), { line: 1, column: 2 });
    await until(async () => {
      await app.page.keyboard.press("Shift+F10");
      await app.page.getByRole("menu").first().waitFor();
      const count = await app.page.getByRole("menuitem", { name: "Rename Symbol" }).count();
      if (count === 0) await app.page.keyboard.press("Escape");
      return count;
    }, 1);
    model.add({ text: "1. better\n2. best" });
    await chooseMore(app, "Suggest a better name");
    await boxOf(app, "Suggest a better name").getByRole("button", { name: "best" }).click();
    await until(() => textOf(app, "main.fake"), "best one\n");
    await until(() => textOf(app, "other.fake"), "first\nbest\n");

    for (const { file, name } of [
      { file: "sum.ts", name: "sum" },
      { file: "sum.py", name: "total" },
      { file: "sum.rs", name: "plus" },
    ]) {
      await open(app, join(root, file));
      model.add({ text: "No bugs here." });
      await menuOf(app, app.page.getByText(name, { exact: true }).first());
      await chooseMore(app, "Find problems");
      await boxOf(app, "Find problems").getByText("No bugs here.").waitFor();
      expect(askedLast(model)).toContain(`Review ${name} in ${file}:1`);
      await app.page.keyboard.press("Escape");
      model.add({ text: "documented" });
      await menuOf(app, app.page.getByText(name, { exact: true }).first());
      await chooseMore(app, "Document");
      const edit = app.page.getByRole("group", { name: "Edit with AI" });
      await edit.getByRole("button", { name: "Accept" }).waitFor();
      // The whole function, and not only its first line.
      expect(askedLast(model)).toMatch(/<piece>[^<]*a \+ b[^<]*<\/piece>/);
      await app.page.keyboard.press("Escape");
      await edit.waitFor({ state: "detached" });
    }
  });

  it("works on files, folders and what a search found", async () => {
    const { app, model } = await start([], {}, (root) =>
      mkdirSync(join(root, "deep"), { recursive: true }),
    );
    for (const [name, wish] of [
      ["Review", "Review sum.rs"],
      ["Find bugs", "Look for real bugs in sum.rs"],
    ] as const) {
      model.add({ text: "Nothing found." });
      await menuOf(app, rowOf(app, "sum.rs"));
      await chooseMore(app, name);
      await boxOf(app, name).getByText("Nothing found.").waitFor();
      expect(askedLast(model)).toContain(wish);
      await app.page.keyboard.press("Escape");
    }
    model.add({ text: "I am here." });
    await menuOf(app, rowOf(app, "deep"));
    await chooseMore(app, "Let an agent work here…");
    const box = boxOf(app, "Let an agent work here");
    await box.getByRole("textbox", { name: "Message" }).fill("Add a readme");
    await box.getByRole("textbox", { name: "Message" }).press("Enter");
    await app.page.locator('[data-region="chat"]').getByText("I am here.").waitFor();
    expect(askedLast(model)).toContain("This is about deep.");

    await run(app, "workbench.action.findInFiles", { query: "a + b" });
    const found = app.page.locator('[data-view="search"] [data-row]', { hasText: "a + b" });
    await until(() => found.count(), 3);
    model.add({ text: "All three." });
    await menuOf(app, found.first());
    await choose(app, "Change all of these…");
    const all = boxOf(app, "Change all of these");
    await all.getByRole("textbox", { name: "Message" }).fill("Swap them");
    await all.getByRole("textbox", { name: "Message" }).press("Enter");
    await app.page.locator('[data-region="chat"]').getByText("All three.").waitFor();
    for (const file of ["sum.ts:2", "sum.py:2", "sum.rs:2"]) {
      expect(askedLast(model)).toContain(file);
    }
    expect(app.problems).toEqual([]);
  });

  it("suggests how to solve a conflict, and explains a commit", async () => {
    const { app, root, model } = await start([], {}, (folder) => {
      git(folder, "init", "-q", "-b", "main");
      git(folder, "config", "core.autocrlf", "false");
      git(folder, "add", "sum.py");
      git(folder, "commit", "-qm", "First");
      git(folder, "switch", "-qc", "other");
      writeFileSync(join(folder, "sum.py"), FILES["sum.py"].replace("a + b", "b + a"));
      git(folder, "commit", "-qam", "Theirs");
      git(folder, "switch", "-q", "main");
      writeFileSync(join(folder, "sum.py"), FILES["sum.py"].replace("a + b", "a - b"));
      git(folder, "commit", "-qam", "Mine");
      // It stops at the conflict, as it should.
      const merge = gitAsTest(folder, "merge", "-q", "other");
      if (merge.status !== 1)
        throw new Error(merge.stderr || merge.stdout || "Expected a conflict");
    });
    await run(app, "workbench.view.scm");
    const view = app.page.locator('[data-view="git"]');
    model.add({ text: "    return b - a" });
    await menuOf(app, view.locator("[data-row]", { hasText: "sum.py" }).first());
    await choose(app, "Suggest a resolution");
    const edit = app.page.getByRole("group", { name: "Edit with AI" });
    await edit.getByRole("button", { name: "Accept" }).waitFor();
    expect(await textOf(app, "sum.py")).toContain("<<<<<<<");
    await edit.getByRole("button", { name: "Accept" }).click();
    await until(() => textOf(app, "sum.py"), "def total(a, b):\n    return b - a\n\n\n");
    expect(root).toBeTruthy();

    await view.getByRole("button", { name: "Commits" }).click();
    model.add({ text: "It subtracts now." });
    await menuOf(app, view.locator("[data-row]", { hasText: "Mine" }));
    await choose(app, "Explain");
    await boxOf(app, "Explain").getByText("It subtracts now.").waitFor();
    expect(askedLast(model)).toContain("a - b");
    expect(app.problems).toEqual([]);
  });

  it("asks agents, pauses them, and gives them tasks", async () => {
    const { app, root, model } = await start([]);
    const outsider = new Outsider("claude-code", root, app.dataDir);
    outsiders.push(outsider);
    await outsider.hello();
    const first = outsider.call("find", { files: "**" });
    await run(app, "marrow.view.agents");
    const view = app.page.locator('[data-view="agents"]');
    await view.getByRole("button", { name: /^Free/ }).click();
    await first;
    await outsider.call("task", { action: "create", title: "Count on", paths: ["sum.ts"] });
    const agent = view.locator("li", { hasText: "Claude Code" }).first();
    await menuOf(app, agent);
    await choose(app, "Ask for a status");
    await until(async () => (await outsider.call("status")).text, /How far are you/);

    const task = view.locator("li", { hasText: "Count on" }).last();
    await menuOf(app, task);
    await chooseMore(app, "Give it to…");
    await app.page.getByRole("option", { name: "Claude Code" }).click();
    await until(async () => (await outsider.call("status")).text, /Take task 1/);

    // One of Marrow's own, which can be paused.
    model.otherwise = {
      calls: [{ tool: "read", args: { path: "sum.ts" } }],
      text: "Looking",
      pauseMs: 150,
    };
    await menuOf(app, task);
    await choose(app, "Let an agent do it");
    await until(() => model.asked.length > 0, true);
    expect(JSON.stringify(model.asked[0]!.messages)).toContain("Count on");
    await run(app, "marrow.view.agents");
    const own = view.locator("li", { hasText: "Marrow" }).first();
    await menuOf(app, own);
    await chooseMore(app, "Pause");
    await until(async () => (await state(app)).chat.talk?.isPaused, true);
    model.otherwise = { text: "I am done." };
    await until(async () => {
      await menuOf(app, own);
      await app.page.getByRole("menuitem", { name: "AI", exact: true }).click();
      const count = await app.page.getByRole("menuitem", { name: "Go on", exact: true }).count();
      if (count === 0) {
        await app.page.keyboard.press("Escape");
        await app.page.keyboard.press("Escape");
      }
      return count;
    }, 1);
    await choose(app, "Go on");
    await isIdle(app);
    outsider.kill();
    expect(app.problems).toEqual([]);
  });
});
