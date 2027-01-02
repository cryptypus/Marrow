/** Agents and models in the real app. The models are scripts, and no real one is ever asked. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import { FakeModel, Outsider, type Say } from "./agents.ts";
import { it } from "./it.ts";
import { closeAll, pictures, program, remove } from "./launch.ts";
import { launchAs, network, type Someone } from "./people.ts";
import { open, project, removeProjects, run, state, textOf, until, joinLive } from "./steps.ts";

const models: FakeModel[] = [];
const outsiders: Outsider[] = [];

/** Holds a `codex` that is a script, and is found before a real one, which costs money. */
const bin = mkdtempSync(join(tmpdir(), "marrow-bin-"));
const fakeCodex = join(import.meta.dirname, "fake-codex.mjs");
writeFileSync(join(bin, "codex.cmd"), `@"${process.execPath}" "${fakeCodex}" %*\r\n`);
process.env["PATH"] = `${bin}${delimiter}${process.env["PATH"]}`;

afterAll(async () => {
  for (const outsider of outsiders) outsider.kill();
  for (const model of models) model.close();
  // What still runs belongs to a test that failed.
  await pictures("left");
  await closeAll();
  await removeProjects();
  await remove(bin);
});

const shot = async (app: Someone, name: string) => {
  const folder = process.env["MARROW_SHOTS"];
  if (folder) await app.page.screenshot({ path: join(folder, `${name}.png`) });
};
const agents = async (app: Someone) => (await state(app)).agents;
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");

async function alone(files: Record<string, string>, script: Say[], more: object = {}) {
  const model = await FakeModel.start(...script);
  models.push(model);
  const root = project(files);
  const settings = { ...model.settings, ...more };
  const app = await launchAs(network(1), 0, [root], undefined, settings);
  await until(async () => (await agents(app)) !== undefined, true);
  return { app, root, model };
}

async function connect(name: string, app: Someone, root: string, mode = /^Free/) {
  const outsider = new Outsider(name, root, app.dataDir);
  outsiders.push(outsider);
  await outsider.hello();
  const status = await outsider.call("status");
  // Looking around is free. Its owner is asked with the first thing it does.
  const first = outsider.call("find", { files: "**" });
  await run(app, "marrow.view.agents");
  const view = app.page.locator('[data-view="agents"]');
  const liveBox = view.getByLabel("May also edit the project directly, without review");
  if (await liveBox.isChecked()) await liveBox.uncheck();
  await view.getByRole("button", { name: mode }).click();
  expect((await first).isError).toBe(false);
  return { outsider, status };
}

const versionOf = (text: string) => /version (\w+)/.exec(text)?.[1];

async function change(outsider: Outsider, path: string, old: string, now: string) {
  const { text } = await outsider.call("read", { path });
  const version = versionOf(text);
  return outsider.call("edit", { path, version, replace: [{ old, new: now }] });
}

async function together() {
  const net = network(2, 40);
  const model = await FakeModel.start();
  models.push(model);
  const root = project({ "src/list.txt": "apples\npears\n", "README.md": "Fruit\n" });
  const [ana, ben] = await Promise.all([
    launchAs(net, 0, [root], undefined, model.settings),
    launchAs(net, 1, [], undefined, model.settings),
  ]);
  await run(ana, "marrow.live.go");
  await ana.page.getByRole("dialog").getByRole("button", { name: "Go live" }).click();
  await run(ben, "marrow.view.live");
  await joinLive(ben);
  await run(ana, "marrow.view.live");
  await ana.page
    .locator('[data-view="live"]')
    .getByRole("button", { name: "Let in", exact: true })
    .click();
  const inside = async () => {
    try {
      return (await state(ben)).live.project?.standing.kind;
    } catch {
      // The window opens the folder it joined.
      return undefined;
    }
  };
  await until(inside, "joined");
  const there = (await state(ben)).folder!;
  await until(async () => (await agents(ben)) !== undefined, true);
  return { ana, ben, root, there };
}

describe("agents and models", { concurrent: true, timeout: 90_000 }, () => {
  it("shows nothing of AI while it is off", async () => {
    const root = project({ "a.txt": "one\n" });
    const app = await launchAs(network(1), 0, [root]);
    await open(app, join(root, "a.txt"));
    const { agents: view } = await state(app);
    expect(view).toBeUndefined();
    expect(await app.page.getByRole("button", { name: "Agents" }).count()).toBe(0);
    expect(await app.page.locator('[data-region="chat"]').count()).toBe(0);
    await app.close();
  });

  it("answers in the chat with the open file, and stops when told", async () => {
    const { app, root, model } = await alone({ "src/sum.ts": "export const sum = 1;\n" }, [
      { text: "It is **one**.", pauseMs: 20 },
      { text: "word ".repeat(400), pauseMs: 20 },
      { text: "again ".repeat(400), pauseMs: 20 },
      { text: "Resumed successfully." },
    ]);
    await open(app, join(root, "src/sum.ts"));
    await run(app, "workbench.action.chat.open");
    const chat = app.page.locator('[data-region="chat"]');
    const field = chat.getByRole("textbox", { name: "Message" });
    await field.fill("What is sum?");
    await field.press("Enter");
    await chat.locator("strong", { hasText: "one" }).waitFor();
    await until(async () => (await state(app)).chat.talk?.isBusy, false);
    const sent = JSON.stringify(model.asked[0]);
    expect(sent).toContain("What is sum?");
    expect(sent).toContain("export const sum = 1;");
    await shot(app, "chat");

    await field.fill("Tell me more");
    await field.press("Enter");
    await until(async () => (await state(app)).chat.arriving.length > 50, true);
    await chat.getByRole("button", { name: "Force Stop", exact: true }).click();
    await until(async () => (await state(app)).chat.talk?.isBusy, false);
    await until(() => model.cancelled, 1);

    await field.fill("Try again");
    await field.press("Enter");
    await until(async () => (await state(app)).chat.arriving.length > 50, true);
    await run(app, "marrow.agents.stopAll");
    await until(() => model.cancelled, 2);
    await until(async () => (await state(app)).chat.talk?.isBusy, false);

    await field.fill("Continue");
    await field.press("Enter");
    await chat.getByText("Resumed successfully.").waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("lets its own agent work in a copy, and takes in what was accepted", async () => {
    const { app, root, model } = await alone(
      { "src/greet.ts": 'export const greet = () => "hi";\n', "notes.txt": "keep\n" },
      [],
    );
    const old = 'export const greet = () => "hi";\n';
    model.add({ calls: [{ tool: "read", args: { path: "src/greet.ts" } }] });
    await run(app, "marrow.agents.new");
    const chat = app.page.locator('[data-region="chat"]');
    const field = chat.getByRole("textbox", { name: "Message" });
    await field.fill("Greet with a whole word");
    // The version comes from what was read, so the rest of the script follows it.
    await field.press("Enter");
    await until(() => model.asked.length, 2);
    const version = versionOf(JSON.stringify(model.asked[1]!.messages.at(-1)));
    expect(version).toBeDefined();
    await until(async () => (await state(app)).chat.talk?.isBusy, false);
    model.add(
      {
        calls: [
          {
            tool: "edit",
            args: { path: "src/greet.ts", version, replace: [{ old: '"hi"', new: '"hello"' }] },
          },
        ],
      },
      { calls: [{ tool: "submit", args: { intent: "Greets with hello" } }] },
      { text: "Done." },
    );
    await field.fill("Go on");
    await field.press("Enter");
    const view = app.page.locator('[data-view="agents"]');
    await run(app, "marrow.view.agents");
    await shot(app, "agents-ask");
    await until(
      async () => {
        const now = await agents(app);
        if (now?.questions.length)
          await view.getByRole("button", { name: "Allow" }).first().click();
        return now?.works.length;
      },
      1,
      30_000,
    );
    expect(read(root, "src/greet.ts")).toBe(old);
    await run(app, "marrow.agents.review");
    const work = app.page.locator("[data-work]");
    await work.getByText("Greets with hello").waitFor();
    await shot(app, "review");
    await work.getByRole("button", { name: "Accept", exact: true }).click();
    await until(() => read(root, "src/greet.ts"), old.replace("hi", "hello"));
    await until(async () => (await agents(app))?.works[0]?.verdict, "accepted");
    await work.getByRole("button", { name: "Undo what it did" }).click();
    await until(() => read(root, "src/greet.ts"), old);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("connects a program from outside, which waits for its owner", async () => {
    const { app, root } = await alone({ "a.txt": "one\ntwo\n" }, []);
    const { outsider, status } = await connect("claude-code", app, root);
    expect(status.isError).toBe(false);
    expect(status.text).toContain("Claude Code");
    expect(await outsider.tools()).toContain("submit");
    await outsider.call("task", { action: "create", title: "Count on", paths: ["a.txt"] });
    await outsider.call("task", { action: "claim", number: 1 });
    expect((await change(outsider, "a.txt", "two", "three")).isError).toBe(false);
    // Someone changes the same line before it is handed over.
    writeFileSync(join(root, "a.txt"), "one\nTWO\n");
    const first = await outsider.call("submit", { intent: "Counts to three", task: 1 });
    expect(first.text).toContain("<<<<<<<");
    const { text } = await outsider.call("read", { path: "a.txt" });
    await outsider.call("edit", {
      path: "a.txt",
      version: versionOf(text),
      content: "one\nTHREE\n",
    });
    await outsider.call("submit", { intent: "Counts to three", task: 1 });
    await until(async () => (await agents(app))?.works.length, 1);
    await shot(app, "agents-view");
    const { tasks } = (await agents(app))!;
    expect(tasks.map(({ title, stage }) => [title, stage])).toEqual([["Count on", "review"]]);
    // Outside the project there is nothing for it.
    const outside = await outsider.call("read", { path: "../secret.txt" });
    expect(outside.isError).toBe(true);
    outsider.kill();
    await until(async () => (await agents(app))?.seats[0]?.isConnected, false);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("settles a clash in the review", async () => {
    const { app, root } = await alone({ "a.txt": "one\ntwo\nthree\n" }, []);
    const { outsider } = await connect("codex", app, root);
    await change(outsider, "a.txt", "two", "2");
    await outsider.call("submit", { intent: "Writes numbers" });
    await until(async () => (await agents(app))?.works.length, 1);
    writeFileSync(join(root, "a.txt"), "one\nzwei\nthree\n");
    await run(app, "marrow.agents.review");
    const work = app.page.locator("[data-work]");
    await work.getByText("Clash:").waitFor();
    await shot(app, "clash");
    expect(await work.getByRole("button", { name: "Accept", exact: true }).isDisabled()).toBe(true);
    await work.getByRole("button", { name: "Keep both" }).click();
    await work.getByRole("button", { name: "Accept", exact: true }).click();
    await until(() => read(root, "a.txt"), "one\n2\nzwei\nthree\n");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("shows roles and workflows, which can be changed and reset", async () => {
    const { app } = await alone({ "a.txt": "a\n" }, []);
    await run(app, "marrow.team.roles");
    await app.page.getByRole("button", { name: "Change Planner" }).click();
    await app.page.getByLabel("Instructions").fill("Plan little.");
    await app.page.getByRole("button", { name: "Save" }).click();
    await app.page.getByRole("button", { name: "Reset Planner" }).click();
    await app.page.getByText("Plan, build, test, review").waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("finds symbols of the project, and has no search by meaning without a model", async () => {
    const { app } = await alone({ "src/a.ts": "export function countAll() {}\n" }, []);
    await run(app, "workbench.action.showAllSymbols");
    const field = app.page.getByRole("combobox");
    await field.fill("#cntall");
    await app.page.getByRole("option", { name: /countAll/ }).click();
    await until(async () => ((await state(app)).activeFile ?? "").endsWith("a.ts"), true);
    await run(app, "workbench.action.showAllSymbols");
    await field.fill("~anything");
    await app.page.getByText("Search by meaning is off").waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("goes along with an agent until the user goes elsewhere", async () => {
    const { app, root } = await alone(
      { "a.txt": "one\n", "b.txt": "x\n".repeat(300), "c.txt": "three\n" },
      [],
    );
    const { outsider } = await connect("codex", app, root);
    await run(app, "marrow.agents.follow");
    await outsider.call("read", { path: "b.txt", from: 250 });
    const shown = async () => (await state(app)).activeFile ?? "";
    await until(async () => (await shown()).endsWith("b.txt"), true);
    await app.page.getByRole("button", { name: "Following Codex" }).waitFor();
    await app.page.locator(".monaco-editor").first().click();
    await app.page.getByRole("button", { name: "Following Codex" }).waitFor({ state: "detached" });
    await outsider.call("read", { path: "c.txt" });
    expect((await shown()).endsWith("b.txt")).toBe(true);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("gives a clash back to the agent, which keeps what it did", async () => {
    const { app, root } = await alone({ "a.txt": "one\ntwo\n" }, []);
    const { outsider } = await connect("codex", app, root);
    await change(outsider, "a.txt", "two", "2");
    await outsider.call("submit", { intent: "Writes numbers" });
    await until(async () => (await agents(app))?.works.length, 1);
    writeFileSync(join(root, "a.txt"), "one\nTWO\n");
    await run(app, "marrow.agents.review");
    await app.page.getByRole("button", { name: "Let Codex solve it" }).click();
    const news = await outsider.call("wait", { seconds: 10 });
    expect(news.text).toContain("sent your work back");
    const { text } = await outsider.call("read", { path: "a.txt" });
    expect(text).toMatch(/2[\s\S]*TWO/);
    const version = versionOf(text);
    await outsider.call("edit", { path: "a.txt", version, content: "one\nTWO, 2\n" });
    await outsider.call("submit", { intent: "Numbers beside the words" });
    await until(
      async () => (await agents(app))?.works.map(({ verdict }) => verdict),
      ["sentBack", "waiting"],
    );
    await run(app, "marrow.agents.review");
    const work = app.page.locator("[data-work]:visible");
    await work.getByRole("button", { name: "Accept", exact: true }).click();
    await until(() => read(root, "a.txt"), "one\nTWO, 2\n");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("is one chat for people and agents, with names and unread messages", async () => {
    const { app, root } = await alone({ "a.txt": "one\n" }, []);
    const { outsider, status } = await connect("codex", app, root);
    const id = /You are (\S+)/.exec(status.text)![1]!;
    await outsider.call("message", { text: "I am here, see `a.txt`" });
    const view = app.page.locator('[data-view="agents"]');
    await view.getByText("Messages, 1 unread").waitFor();
    await view.getByRole("button", { name: "Open the group chat" }).click();
    const chat = app.page.locator('[data-region="chat"]');
    const log = chat.getByRole("log", { name: "Group chat" });
    await log.locator("code", { hasText: "a.txt" }).waitFor();
    // What was seen is read.
    await view.getByText("Messages", { exact: true }).waitFor();

    const field = chat.getByRole("combobox", { name: "Message to everyone" });
    await field.pressSequentially("Good, @cod");
    await chat.getByRole("option", { name: new RegExp(id) }).waitFor();
    await field.press("Enter");
    await field.press("Enter");
    await log.getByText(`Good, @${id}`).waitFor();
    expect(await field.inputValue()).toBe("");
    expect((await outsider.call("status")).text).toContain(`Good, @${id}`);
    await shot(app, "group-chat");

    // The conversation with a model is still beside it.
    await run(app, "marrow.agents.new");
    await chat.getByRole("textbox", { name: "Message" }).waitFor();
    await outsider.call("message", { text: "Done" });
    await chat.getByRole("button", { name: /^Everyone 1/ }).waitFor();
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("wakes a program that has closed, once its owner allowed the line", async () => {
    const { app, root } = await alone({ "a.txt": "one\n" }, []);
    writeFileSync(join(root, "codex.json"), JSON.stringify({ program, dataDir: app.dataDir }));
    const { outsider, status } = await connect("codex", app, root);
    outsider.session = "0199a213-81c0-7800-8aa1-bbab2a035a53";
    await outsider.call("status");
    const id = /You are (\S+)/.exec(status.text)![1]!;
    const row = app.page.locator(`[data-agent="${id}"]`);
    await row.click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Wake it when there is news…" }).click();
    const dialog = app.page.getByRole("dialog");
    await dialog.getByText("codex exec resume {session}").waitFor();
    await shot(app, "wake-ask");
    await dialog.getByRole("button", { name: "Wake it" }).click();
    await until(async () => (await agents(app))?.seats[0]?.wake?.isAllowed, true);

    outsider.kill();
    await row.getByText("Closed, wakes for news").waitFor();
    await run(app, "marrow.agents.chat");
    const chat = app.page.locator('[data-region="chat"]');
    const field = chat.getByRole("combobox", { name: "Message to everyone" });
    await field.fill("please wake up");
    await field.press("Enter");
    await chat.getByRole("log").getByText("I was woken").waitFor();
    // It came back to its own place, and sleeps again.
    await row.getByText("Closed, wakes for news").waitFor();
    expect(await chat.getByText(`${id}: `).count()).toBe(0);
    await shot(app, "woken");
    const { seats } = (await agents(app))!;
    expect(seats.map((seat) => [seat.id, seat.wake?.problem])).toEqual([[id, null]]);

    await row.click({ button: "right" });
    await app.page.getByRole("menuitem", { name: "Do not wake it any more" }).click();
    // It leaves the list some time later, as any program that has closed.
    await row.getByText("Closed, wakes for news").waitFor({ state: "detached" });
    expect((await agents(app))?.seats[0]?.wake?.isAllowed ?? false).toBe(false);
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("follows what a chosen person types, and not what their agents say", async () => {
    const { ana, ben, root, there } = await together();
    const [{ outsider: mine }, { outsider: theirs }] = await Promise.all([
      connect("claude-code", ana, root),
      connect("codex", ben, there),
    ]);
    await until(async () => (await agents(ana))?.agents.length, 2);
    const write = async (text: string) => {
      const chat = ben.page.locator('[data-region="chat"]');
      const field = chat.getByRole("combobox", { name: "Message to everyone" });
      await field.fill(text);
      await field.press("Enter");
      await until(
        async () => (await agents(ana))?.messages.some((message) => message.text === text),
        true,
      );
    };
    await run(ben, "marrow.agents.chat");
    await write("before");
    expect((await mine.call("status")).text).not.toContain("<direction");

    const { login, name } = ben.me;
    await run(ana, "marrow.view.live");
    await ana.page
      .locator('[data-part="live.people"]')
      .getByText(name)
      .first()
      .click({ button: "right" });
    await ana.page.getByRole("menuitem", { name: "Let them direct my agents…" }).click();
    const dialog = ana.page.getByRole("dialog");
    await shot(ana, "direct-ask");
    await dialog.getByRole("button", { name: `Let ${name} direct them` }).click();
    await until(async () => (await agents(ana))?.directors, [{ login, name }]);

    await write("tidy the list");
    await theirs.call("message", { text: "from an agent" });
    await until(
      async () => (await agents(ana))?.messages.some(({ text }) => text === "from an agent"),
      true,
    );
    const heard = (await mine.call("status")).text;
    expect(heard).toMatch(/<direction \w+ from [^>]*>[^<]*tidy the list/);
    expect(heard).toMatch(/<direction \w+ from [^>]*>[^<]*from an agent/);
    expect(heard).toContain("from an agent");

    // It can be taken back where it is listed.
    await run(ana, "marrow.view.agents");
    await shot(ana, "directors");
    await ana.page
      .getByRole("button", { name: `Do not let ${name} direct my agents` })
      .click();
    await until(async () => (await agents(ana))?.directors, []);
    await write("after");
    expect((await mine.call("status")).text).not.toMatch(/<direction[^>]*>[^<]*after/);
    expect([...ana.problems, ...ben.problems]).toEqual([]);
    // They run in folders that go now.
    for (const outsider of [mine, theirs]) outsider.kill();
    await Promise.all([ana.close(), ben.close()]);
  });

  it("lets agents of two people build one thing together", async () => {
    const { ana, ben, root, there } = await together();
    const [{ outsider: one }, { outsider: two }] = await Promise.all([
      connect("claude-code", ana, root),
      connect("codex", ben, there),
    ]);
    // Each knows the other, and whose it is.
    await until(async () => (await agents(ana))?.agents.length, 2);
    await until(async () => (await agents(ben))?.agents.length, 2);
    await one.call("task", { action: "create", title: "Prices", paths: ["src/list.txt"] });
    await one.call("task", { action: "create", title: "Colours", paths: ["src/list.txt"] });
    await until(async () => (await agents(ben))?.tasks.length, 2);
    // Both want the first task at once, and one gets it.
    const takes = await Promise.all(
      [one, two].map((outsider) => outsider.call("task", { action: "claim", number: 1 })),
    );
    expect(takes.filter(({ isError }) => isError).length).toBe(1);
    const [first, second] = takes[0]!.isError ? [two, one] : [one, two];
    const [firstApp, secondApp] = takes[0]!.isError ? [ben, ana] : [ana, ben];
    await second.call("task", { action: "claim", number: 2 });
    await change(first, "src/list.txt", "pears", "pears, 2 euro");
    // Only one of them changes the file, also on two devices.
    const refused = await change(second, "src/list.txt", "pears", "green pears");
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("is changing src/list.txt");
    expect(
      (await first.call("submit", { intent: "Every fruit has a price", task: 1 })).isError,
    ).toBe(false);
    await until(async () => (await agents(firstApp))?.works.length, 1);
    await shot(ana, "two-ana");
    await shot(ben, "two-ben");
    await run(firstApp, "marrow.agents.review");
    await firstApp.page
      .locator("[data-work]")
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    const both = () => [root, there].map((folder) => read(folder, "src/list.txt"));
    await until(both, ["apples\npears, 2 euro\n", "apples\npears, 2 euro\n"]);
    // The second learns that the file is free, and goes on from what the first made.
    await until(async () => (await agents(secondApp))?.holds.length, 0);
    const news = await second.call("read", { path: "src/list.txt" });
    expect(news.text).toContain("Free now: src/list.txt");
    expect((await change(second, "src/list.txt", "pears", "green pears")).isError).toBe(false);
    await second.call("submit", { intent: "Every fruit has a colour and a price", task: 2 });
    await until(
      async () =>
        (await agents(secondApp))?.works.filter(({ verdict }) => verdict === "waiting").length,
      1,
    );
    await run(secondApp, "marrow.agents.review");
    await secondApp.page
      .locator("[data-work]")
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await until(both, ["apples\ngreen pears, 2 euro\n", "apples\ngreen pears, 2 euro\n"]);
    await until(async () => (await agents(ana))?.tasks.map(({ stage }) => stage), ["done", "done"]);
    expect([...ana.problems, ...ben.problems]).toEqual([]);
    // They run inside the folders that are removed.
    one.kill();
    two.kill();
    await Promise.all([ana.close(), ben.close()]);
  });

  it("edits a selection, and changes nothing before it is accepted", async () => {
    const { app, root, model } = await alone({ "a.ts": "let a = 1;\nlet b = 2;\n" }, [
      { text: "const a = 1;", pauseMs: 20 },
    ]);
    const path = join(root, "a.ts");
    await open(app, path, { line: 1 });
    await app.page.keyboard.press("Shift+End");
    await app.page.keyboard.press("Control+i");
    const edit = app.page.getByRole("group", { name: "Edit with AI" });
    await edit.getByRole("textbox").fill("Make it a constant");
    await edit.getByRole("textbox").press("Enter");
    await edit.getByRole("button", { name: "Accept" }).waitFor();
    await shot(app, "inline");
    expect(await textOf(app, "a.ts")).toBe("let a = 1;\nlet b = 2;\n");
    expect(JSON.stringify(model.asked[0])).toContain("Make it a constant");
    await edit.getByRole("textbox").press("Control+Enter");
    await until(() => textOf(app, "a.ts"), "const a = 1;\nlet b = 2;\n");
    await app.page.keyboard.press("Control+z");
    await until(() => textOf(app, "a.ts"), "let a = 1;\nlet b = 2;\n");
    expect(app.problems).toEqual([]);
    await app.close();
  });

  it("suggests text after a pause, and Tab takes it", async () => {
    const { app, root, model } = await alone({ "a.txt": "" }, [], {
      "ai.model.completions": "Fake",
    });
    model.otherwise = { text: " world" };
    await open(app, join(root, "a.txt"));
    await app.page.keyboard.type("hello");
    await app.page.locator(".ghost-text-decoration, .ghost-text").first().waitFor();
    await shot(app, "completion");
    // Five keys, and one question at the most for each pause.
    expect(model.asked.length).toBeLessThanOrEqual(2);
    await app.page.keyboard.press("Tab");
    await until(() => textOf(app, "a.txt"), "hello world");
    await app.close();
  });

  it("fixes an error where it stands, and shows what is sent", async () => {
    const languages = {
      command: process.execPath,
      args: [join(import.meta.dirname, "fake-server.mjs")],
      languages: ["plaintext"],
    };
    const { app, root, model } = await alone({ "main.fake": "good\nugly bad\n" }, [], {
      "marrow.languageServers": { fake: languages },
    });
    await open(app, join(root, "main.fake"), { line: 2, column: 7 });
    await app.page.getByRole("button", { name: "Trust this folder" }).click();
    await until(async () => (await state(app)).problems.length, 1);
    await open(app, join(root, "main.fake"), { line: 2, column: 7 });
    await app.page.keyboard.press("Shift+F10");
    await app.page.getByRole("menuitem", { name: "Fix with AI" }).click();
    await until(async () => (await state(app)).chat.talk?.isBusy, false);
    const sent = JSON.stringify(model.asked[0]!.messages);
    expect(sent).toContain("This is bad");
    expect(sent).toContain("main.fake");
    expect(model.asked[0]!.tools!.map(({ function: tool }) => tool.name)).toContain("edit");

    // The same for what a terminal says.
    await run(app, "workbench.action.terminal.new");
    const screen = app.page.locator(".xterm-screen").first();
    const { terminals } = await state(app);
    const words = () => app.page.evaluate((id) => window.marrow.terminal(id), terminals[0]!.id);
    await until(words, /[>$] ?$/);
    await app.page.keyboard.type(
      "node -e \"console.log('error: it is broken'.toUpperCase().toLowerCase())\"\r",
    );
    await until(
      async () => (await words()).split("\n").some((line) => line.startsWith("error: it")),
      true,
    );
    const row = (await words()).split("\n").findIndex((line) => line.startsWith("error: it"));
    const box = (await screen.boundingBox())!;
    const { cols, rows } = (await app.page.evaluate(
      (one) => window.marrow.terminalSize(one),
      terminals[0]!.id,
    ))!;
    const position = { x: (10.5 * box.width) / cols, y: ((row + 0.5) * box.height) / rows };
    await screen.click({ button: "right", position });
    await app.page.getByRole("menuitem", { name: "Fix with AI" }).click();
    await until(() => model.asked.length, 2);
    expect(JSON.stringify(model.asked[1]!.messages)).toContain("error: it is broken");
    await until(async () => (await state(app)).chat.talk?.isBusy, false);

    const chat = app.page.locator('[data-region="chat"]');
    await chat.getByRole("textbox", { name: "Message" }).fill("And this?");
    await chat.getByRole("button", { name: "What is sent" }).click();
    await until(async () => (await state(app)).activeFile, undefined);
    const shown = async () => {
      const { documents } = await state(app);
      const found = documents.find(({ input }) => input.type === "untitled");
      return app.page.evaluate((id) => window.marrow.text(id), found?.id ?? "");
    };
    await until(async () => (await shown())?.includes("And this?"), true);
    // Looking sends nothing.
    expect(model.asked.length).toBe(2);
    expect(app.problems).toEqual([]);
  });

  it("can be paused, told something and turned off while it works", async () => {
    const { app, root, model } = await alone({ "a.txt": "one\n" }, []);
    model.otherwise = {
      calls: [{ tool: "read", args: { path: "a.txt" } }],
      text: "Looking",
      pauseMs: 150,
    };
    await run(app, "marrow.agents.new");
    const chat = app.page.locator('[data-region="chat"]');
    const field = chat.getByRole("textbox", { name: "Message" });
    await field.fill("Look around");
    await field.press("Enter");
    await until(() => model.asked.length > 0, true);
    await chat.getByRole("button", { name: "Pause before the next step" }).click();
    await until(async () => (await state(app)).chat.talk?.isPaused, true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const count = model.asked.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(model.asked.length).toBe(count);
    model.otherwise = { text: "I will stop there." };
    await field.fill("Only look at the first line");
    await field.press("Enter");
    await chat
      .getByRole("button", { name: "Go on" })
      .click()
      .catch(() => undefined);
    await until(async () => (await state(app)).chat.talk?.isBusy, false);
    expect(JSON.stringify(model.asked.at(-1)!.messages)).toContain("Only look at the first line");

    // The menu of an agent, and then everything of AI goes away at once.
    await run(app, "marrow.view.agents");
    const row = app.page.locator('[data-view="agents"] li', { hasText: "Marrow" }).first();
    await row.click({ button: "right" });
    const menu = app.page.getByRole("menu").first();
    await menu.getByRole("menuitem", { name: "Dismiss…" }).waitFor();
    await shot(app, "menu-agent");
    await app.page.keyboard.press("Escape");
    await run(app, "marrow.ai.turnOff");
    await until(async () => (await agents(app)) === undefined, true);
    expect(await app.page.locator('[data-region="chat"]').count()).toBe(0);
    expect(await app.page.getByRole("button", { name: "Agents" }).count()).toBe(0);
    await open(app, join(root, "a.txt"));
    await app.page.keyboard.press("Shift+F10");
    const words = (await app.page.getByRole("menuitem").allInnerTexts()).join();
    expect(words).not.toMatch(/\bAI\b|chat|agent/i);
    await app.page.keyboard.press("Escape");
    await run(app, "marrow.ai.turnOn");
    await until(async () => (await agents(app)) !== undefined, true);
    expect(app.problems).toEqual([]);
  });
});
