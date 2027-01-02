/** Several copies of the app as different people, on a network that is only pretended. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";

import { it } from "./it.ts";
import { closeAll } from "./launch.ts";
import { launchAs, network, type Network, type Someone } from "./people.ts";
import { open, project, removeProjects, run, state, textOf, until, joinLive } from "./steps.ts";

afterAll(async () => {
  await closeAll();
  await removeProjects();
});

const live = async (app: Someone) => {
  try {
    return (await state(app)).live;
  } catch {
    // Its window is opening the folder it joined.
    return undefined;
  }
};
const standing = async (app: Someone) => (await live(app))?.project?.standing.kind;
const shot = async (app: Someone, name: string) => {
  const folder = process.env["MARROW_SHOTS"];
  if (folder) await app.page.screenshot({ path: join(folder, `${name}.png`) });
};

async function goLive(app: Someone) {
  await run(app, "marrow.live.go");
  await app.page.getByRole("dialog").getByRole("button", { name: "Go live" }).click();
  await until(() => standing(app), "hosting");
}

/** Clicks once, as the one who joins, and once as the host. */
async function enter(guest: Someone, leader: Someone, answer = "Let in") {
  await run(guest, "marrow.view.live");
  await joinLive(guest);
  await run(leader, "marrow.view.live");
  await leader.page
    .locator('[data-view="live"]')
    .getByRole("button", { name: answer, exact: true })
    .click();
  await until(() => standing(guest), "joined");
}

const folderOf = async (app: Someone) => (await state(app)).folder!;
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join("");

async function twoPeople(files: Record<string, string>, answer?: string) {
  const net: Network = network(2);
  const root = project(files);
  const [ana, ben] = await Promise.all([launchAs(net, 0, [root]), launchAs(net, 1)]);
  await goLive(ana);
  await enter(ben, ana, answer);
  const there = await folderOf(ben);
  return { net, root, there, ana, ben };
}

describe.concurrent("live projects", () => {
  it("shows people, their cursors and their mouse, and leaves nothing behind", async () => {
    const files = { "src/a.txt": lines(200), "b.txt": "b\n", ".env": "KEY=1\n" };
    const { root, there, ana, ben } = await twoPeople(files);
    await until(() => existsSync(join(there, "b.txt")), true);
    expect(existsSync(join(there, ".env"))).toBe(false);

    await open(ana, join(root, "src/a.txt"), { line: 5, column: 3 });
    await open(ben, join(there, "src/a.txt"), { line: 1 });
    const caret = ben.page.locator(".live-caret");
    await until(() => caret.count(), 1);
    // A cursor belongs to its text, also when someone types above it.
    const before = (await caret.boundingBox())!.y;
    await ben.page.keyboard.type("new\n");
    await until(async () => Math.round((await caret.boundingBox())!.y - before) > 10, true);
    await until(() => textOf(ana, "a.txt"), /^new\nline 1\n/);
    expect((await state(ana)).selections[0]?.startLineNumber).toBe(6);

    // The mouse is something else than the cursor, and selections are shown too.
    const text = ana.page.locator(".view-lines").first();
    const box = (await text.boundingBox())!;
    await ana.page.mouse.move(box.x + 200, box.y + 150);
    await ana.page.mouse.move(box.x + 210, box.y + 160);
    await until(() => ben.page.locator(".live-pointer").count(), 1);
    await run(ana, "editor.action.selectAll");
    await until(async () => (await ben.page.locator(".live-selection").count()) > 5, true);
    await shot(ben, "presence");
    // Selecting all moved Ana to the end, out of Ben's view.
    await until(() => ben.page.locator(".live-edge-down").count(), 1);
    // Nothing of it takes a click or the focus.
    const place = (await ben.page.locator(".live-pointer").boundingBox())!;
    await ben.page.mouse.click(place.x + 2, place.y + 2);
    await ben.page.keyboard.type("!");
    await until(() => textOf(ana, "a.txt"), /!/);

    // Following goes where the other goes, until something is done here.
    await ben.page.getByRole("button", { name: "Go to Ana Ruiz" }).first().dblclick();
    await until(async () => (await live(ben))?.following !== undefined, true);
    await open(ana, join(root, "b.txt"));
    await until(async () => (await state(ben)).activeFile, join(there, "b.txt"));
    await ben.page.locator(".view-lines").first().click();
    await until(async () => (await live(ben))?.following, undefined);

    // What is not shared is not named.
    await run(ana, "workbench.action.openSettings");
    await until(async () => Object.values((await live(ben))!.presences)[0]?.place.kind, "private");
    await run(ana, "marrow.live.stop");
    await ana.page.getByRole("button", { name: "Stop", exact: true }).last().click();
    await until(() => ben.page.locator(".live-caret, .live-pointer, .live-edge").count(), 0);
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  });

  it("goes on by itself after a lost connection, and puts both sides together", async () => {
    const { net, root, there, ana, ben } = await twoPeople({ "a.txt": lines(20) });
    await open(ana, join(root, "a.txt"), { line: 1 });
    await open(ben, join(there, "a.txt"), { line: 20 });
    net.change({ offline: ["Ben Okafor"] });
    await until(() => standing(ben), "away");
    await ana.page.keyboard.type("ana ");
    await ben.page.keyboard.type("ben ");
    net.change({});
    await until(() => standing(ben), "joined");
    await until(() => textOf(ana, "a.txt"), /^ana line 1\n[^]*\nben line 20\n$/);
    await until(() => textOf(ben, "a.txt"), /^ana line 1\n[^]*\nben line 20\n$/);

    // The host's computer goes away without a word, and comes back.
    await ana.kill();
    await until(() => standing(ben), "away");
    await ben.page.keyboard.type("alone ");
    const again = await launchAs(net, 0, [root], ana.dataDir);
    await until(() => standing(again), "hosting");
    await until(() => standing(ben), "joined");
    await until(() => textOf(again, "a.txt"), /ben alone line 20/);
    await until(() => readFileSync(join(root, "a.txt"), "utf8"), /ben alone line 20/);
    expect(ben.problems).toEqual([]);
  });

  it("shares terminals to watch, and to type only when their owner allows it", async () => {
    const { ana, ben } = await twoPeople({ "a.txt": "a\n" });
    await run(ben, "workbench.action.terminal.new");
    const typed = async (app: Someone, wanted: RegExp) => {
      const { terminals } = await state(app);
      const id = terminals.at(-1)!.id;
      await until(() => app.page.evaluate((one) => window.marrow.terminal(one), id), wanted);
    };
    await typed(ben, /[>$] ?$/);
    await ben.page.keyboard.type("echo before-sharing\r");
    await typed(ben, /\nbefore-sharing/);
    await run(ben, "marrow.terminal.share");
    await until(async () => (await live(ana))?.terminals.length, 1);
    await run(ana, "marrow.panel.sharedTerminals");
    await ana.page.getByRole("tabpanel").getByText("Ben Okafor").waitFor();
    await shot(ana, "terminals");
    await ana.page.getByRole("tabpanel").locator("li button").first().click();
    await ben.page.keyboard.type("echo while-watching\r");
    await typed(ana, /\nwhile-watching/);

    // Typing without being allowed does nothing at all.
    await ana.page.locator("[data-terminal]").first().click();
    await ana.page.keyboard.type("echo not-allowed\r");
    await ana.page.getByRole("button", { name: "Request to type" }).first().click();
    await ben.page.getByRole("button", { name: "Let them type" }).click();
    await ben.page.getByRole("dialog").getByRole("button", { name: "Let them type" }).click();
    await until(async () => (await live(ana))?.terminals[0]?.access, "type");
    await ana.page.locator("[data-terminal]").first().click();
    await ana.page.keyboard.type("echo now-allowed\r");
    await typed(ben, /\nnow-allowed/);
    await shot(ben, "terminal-owner");
    await shot(ana, "terminal-guest");
    const { terminals } = await state(ben);
    const all = await ben.page.evaluate((id) => window.marrow.terminal(id), terminals[0]!.id);
    expect(all).not.toContain("not-allowed");

    // The program goes on after sharing ends, and what is typed by then reaches it no more.
    const typing = ana.page.keyboard.type("x".repeat(200), { delay: 5 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await run(ben, "marrow.terminal.stopSharing");
    await typing;
    await until(async () => (await live(ana))?.terminals.length, 0);
    await ana.page.keyboard.type("echo too-late\r");
    await ben.page.locator("[data-terminal]").first().click();
    await ben.page.keyboard.press("Control+C");
    await ben.page.keyboard.type("echo still-here\r");
    await typed(ben, /\nstill-here/);
    const after = await ben.page.evaluate((id) => window.marrow.terminal(id), terminals[0]!.id);
    expect(after).not.toContain("too-late");
    const arrived = after!.match(/x+/g)?.join("").length ?? 0;
    expect(arrived).toBeGreaterThan(0);
    expect(arrived).toBeLessThan(200);
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  });

  it("shows full-screen programs and very fast output to whoever watches", async () => {
    const draw = [
      "const e = '\\x1b['",
      "process.stdout.write(e + '?1049h' + e + '2J' + e + '3;5H' + e + '31mFULL SCREEN ' + process.stdout.columns)",
      "process.stdin.setRawMode(true)",
      "process.stdin.once('data', () => { process.stdout.write(e + '?1049l'); process.exit() })",
    ].join(";");
    const flood = "for (let i = 0; i < 150000; i++) console.log('row ' + i + ' ' + 'x'.repeat(60))";
    const { ana, ben } = await twoPeople({ "draw.cjs": draw, "flood.cjs": flood });
    const text = async (app: Someone) => {
      const { terminals } = await state(app);
      return app.page.evaluate((id) => window.marrow.terminal(id), terminals.at(-1)!.id);
    };
    await run(ben, "workbench.action.terminal.new");
    await until(() => text(ben), /[>$] ?$/);
    await ben.page.keyboard.type("node draw.cjs\r");
    await until(() => text(ben), /FULL SCREEN \d+/);
    await run(ben, "marrow.terminal.share");
    await until(async () => (await live(ana))?.terminals.length, 1);
    await run(ana, "marrow.panel.sharedTerminals");
    // Whoever comes later sees what is there now, as wide as at its owner.
    await ana.page.getByRole("tabpanel").locator("li button").first().click();
    await until(() => text(ana), /FULL SCREEN \d+/);
    expect((await text(ana)).trim()).toBe((await text(ben)).trim());
    await ben.page.locator("[data-terminal]").first().click();
    await ben.page.keyboard.press("q");
    await until(async () => (await text(ana)).includes("FULL SCREEN"), false);
    await until(() => text(ben), /[>$] ?$/);
    // Poll inside each webview so the stress test does not transfer the entire
    // workbench state and 200 terminal lines over CDP every 100 ms.
    const waitForLastRow = async (app: Someone, timeout: number) => {
      const id = (await state(app)).terminals.at(-1)!.id;
      await app.page.waitForFunction(
        (terminal) => /row 149999 /.test(window.marrow.terminal(terminal)),
        id,
        { polling: 500, timeout },
      );
    };
    const start = Date.now();
    await ben.page.keyboard.type("node flood.cjs\r");
    // Windows CI reached about 146k rows in 100 s. Keep the viewer's
    // catch-up deadline separate from the time spent producing the output.
    await waitForLastRow(ben, 130_000);
    const own = Date.now() - start;
    await waitForLastRow(ana, 30_000);
    console.log(
      `fast output: ${own} ms at its owner, ${Date.now() - start} ms where it is watched`,
    );
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  }, 200_000);

  it("keeps both versions of the same lines, and lets one be chosen", async () => {
    const { net, root, there, ana, ben } = await twoPeople({ "a.txt": "one\ntwo\nthree\n" });
    await open(ana, join(root, "a.txt"), { line: 2 });
    await open(ben, join(there, "a.txt"), { line: 2 });
    net.change({ offline: ["Ben Okafor"] });
    await until(() => standing(ben), "away");
    for (const [app, word] of [
      [ana, "from ana"],
      [ben, "from ben"],
    ] as const) {
      await app.page.keyboard.press("Shift+End");
      await app.page.keyboard.type(word);
    }
    net.change({});
    await until(async () => (await live(ben))?.history.map(({ event }) => event), ["overlap"]);
    const merged = await textOf(ben, "a.txt");
    expect(merged).toContain("from ana");
    expect(merged).toContain("from ben");
    await until(() => textOf(ana, "a.txt"), merged);
    await run(ben, "marrow.view.live");
    await ben.page
      .locator('[data-view="live"]')
      .getByText("You and Ana Ruiz changed the same lines")
      .click();
    await ben.page.getByRole("button", { name: "Keep mine" }).click();
    await until(() => textOf(ana, "a.txt"), "one\nfrom ben\nthree\n");
    await shot(ben, "versions");
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  });

  it("keeps both versions of a picture until someone chooses", async () => {
    const { net, root, there, ben } = await twoPeople({ "a.bin": "\0one" });
    await until(() => existsSync(join(there, "a.bin")), true);
    net.change({ offline: ["Ben Okafor"] });
    await until(() => standing(ben), "away");
    writeFileSync(join(root, "a.bin"), "\0from ana");
    writeFileSync(join(there, "a.bin"), "\0from ben, longer");
    await new Promise((resolve) => setTimeout(resolve, 600));
    net.change({});
    await until(async () => (await live(ben))?.history.map(({ event }) => event), ["versions"]);
    await run(ben, "marrow.view.live");
    await ben.page.locator('[data-view="live"]').getByText("a.bin").first().click();
    await until(() => ben.page.getByRole("checkbox").count(), 2);
    await shot(ben, "rivals");
    // Both, so that nothing is thrown away.
    for (const box of await ben.page.getByRole("checkbox").all()) await box.check();
    await ben.page.getByRole("button", { name: /^Keep/ }).click();
    const both = (folder: string) => () =>
      readdirSync(folder)
        .map((name) => readFileSync(join(folder, name), "utf8"))
        .toSorted();
    await until(both(root), ["\0from ana", "\0from ben, longer"]);
    await until(both(there), ["\0from ana", "\0from ben, longer"]);
    expect(ben.problems).toEqual([]);
  });

  it("is hosted by someone else when asked, or when the host is gone", async () => {
    const { net, root, there, ana, ben } = await twoPeople({ "a.txt": "one\n" });
    await until(() => existsSync(join(there, "a.txt")), true);
    await run(ana, "marrow.view.live");
    await ana.page.getByRole("button", { name: "More for Ben Okafor" }).click();
    await ana.page.getByRole("menuitem", { name: "Ask them to host" }).click();
    await ben.page.getByRole("button", { name: "Host it" }).click();
    await until(() => standing(ben), "hosting");
    await until(() => standing(ana), "joined");
    await open(ana, join(root, "a.txt"), { line: 1 });
    await ana.page.keyboard.type("ana ");
    await until(() => readFileSync(join(there, "a.txt"), "utf8"), "ana one\n");

    // The one who hosts now vanishes, and the other goes on by themself.
    await ben.kill();
    await until(() => standing(ana), "away");
    await ana.page.keyboard.type("alone ");
    await ana.page.getByRole("button", { name: "Host it from here" }).click();
    await until(() => standing(ana), "hosting");
    const again = await launchAs(net, 1, [there], ben.dataDir);
    try {
      await until(() => standing(again), "joined", 60_000);
    } catch (error) {
      const [anaState, againState] = await Promise.all([live(ana), live(again)]);
      throw new Error(
        [
          "Ben did not rejoin Ana:",
          `again=${JSON.stringify(againState?.project?.standing ?? null)}`,
          `(isHost=${againState?.project?.isHost ?? null}, problems=${JSON.stringify(again.problems)})`,
          `ana=${JSON.stringify(anaState?.project?.standing ?? null)}`,
          `(isHost=${anaState?.project?.isHost ?? null}, problems=${JSON.stringify(ana.problems)})`,
        ].join(" "),
        { cause: error },
      );
    }
    await until(() => readFileSync(join(there, "a.txt"), "utf8"), "ana alone one\n");
    expect(ana.problems).toEqual([]);
    expect(again.problems).toEqual([]);
  });

  it("brings back a backup, for everyone inside", async () => {
    const { root, there, ana, ben } = await twoPeople({ "a.txt": "first\n", "b.txt": "keep\n" });
    await until(() => existsSync(join(there, "b.txt")), true);
    await run(ana, "marrow.view.backups");
    const view = ana.page.locator('[data-view="backups"]');
    await view.getByRole("button", { name: "Create snapshot now" }).last().click();
    await view.getByText("made by you").waitFor();
    await open(ben, join(there, "a.txt"), { line: 1 });
    await ben.page.keyboard.type("broken ");
    await open(ana, join(root, "a.txt"));
    await until(() => readFileSync(join(root, "a.txt"), "utf8"), "broken first\n");
    rmSync(join(root, "b.txt"));
    await until(() => existsSync(join(there, "b.txt")), false);

    await view.getByText("made by you").click();
    await view.getByRole("button", { name: "Restore whole project" }).click();
    await ana.page
      .getByRole("dialog")
      .getByRole("button", { name: "Restore whole project" })
      .click();
    for (const folder of [root, there]) {
      const files = () =>
        ["a.txt", "b.txt"].map((name) =>
          existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : undefined,
        );
      await until(files, ["first\n", "keep\n"]);
    }
    await until(() => textOf(ben, "a.txt"), "first\n");
    await until(() => textOf(ana, "a.txt"), "first\n");
    // What was there just before can be brought back as well.
    await view.getByText("before restoring").waitFor();
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  });

  it("changes nothing in a folder that had files before the differences were seen", async () => {
    const net = network(2);
    const root = project({ "same.txt": "same\n", "other.txt": "ana\n", "kept.txt": "ana\n" });
    const [ana, ben] = await Promise.all([launchAs(net, 0, [root]), launchAs(net, 1)]);
    await goLive(ana);
    const { project: mine } = (await live(ana))!;
    const there = join(ben.joined, mine!.name);
    mkdirSync(there);
    for (const [name, text] of [
      ["same.txt", "same\n"],
      ["other.txt", "ben\n"],
      ["kept.txt", "ben\n"],
      ["own.txt", "ben\n"],
    ]) {
      writeFileSync(join(there, name!), text!);
    }
    await run(ben, "marrow.live.join", { project: mine!.id, folder: there });
    await run(ana, "marrow.view.live");
    await ana.page.getByRole("button", { name: "Let in", exact: true }).click();
    await until(async () => (await live(ben))?.project?.isHeld, true);
    await ben.page.getByText("2 files are different").waitFor();
    await shot(ben, "differences");
    expect(readFileSync(join(there, "other.txt"), "utf8")).toBe("ben\n");
    await ben.page.getByRole("dialog").getByLabel("kept.txt").check();
    await ben.page.getByRole("button", { name: "Go on" }).click();
    await until(() => readFileSync(join(there, "other.txt"), "utf8"), "ana\n");
    await until(() => readFileSync(join(root, "kept.txt"), "utf8"), "ben\n");
    expect(readFileSync(join(there, "own.txt"), "utf8")).toBe("ben\n");
    expect(existsSync(join(root, "own.txt"))).toBe(false);
    expect(ben.problems).toEqual([]);
  });

  it("shows files before they have arrived, and opens them first", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 3_000 }, (_, index) => [
        `part${index % 30}/file${index}.txt`,
        `${index}\n`.repeat(200),
      ]),
    );
    const { there, ana, ben } = await twoPeople(files);
    await run(ben, "workbench.view.explorer");
    await ben.page.getByRole("treeitem", { name: "part0", exact: true }).waitFor();
    await open(ben, join(there, "part29/file2999.txt"));
    await until(() => textOf(ben, "file2999.txt"), files["part29/file2999.txt"]);
    await until(async () => (await live(ben))?.project?.progress.missing, 0);
    await until(
      () =>
        existsSync(join(there, "part7/file7.txt"))
          ? readFileSync(join(there, "part7/file7.txt"), "utf8")
          : "",
      files["part7/file7.txt"],
    );
    expect(ana.problems).toEqual([]);
    expect(ben.problems).toEqual([]);
  });

  it("hosts one project and joins another at the same time", async () => {
    const net = network(2);
    const [first, second] = [project({ "a.txt": "a\n" }), project({ "b.txt": "b\n" })];
    const [ana, ben] = await Promise.all([launchAs(net, 0, [first]), launchAs(net, 1, [second])]);
    await Promise.all([goLive(ana), goLive(ben)]);
    // The project joined gets a window of its own, because this one is in use.
    const opened = ben.page.context().waitForEvent("page");
    await run(ben, "marrow.view.live");
    await joinLive(ben);
    await run(ana, "marrow.view.live");
    await ana.page
      .locator('[data-view="live"]')
      .getByRole("button", { name: "Let in", exact: true })
      .click();
    const page = await opened;
    await page.waitForFunction(
      () => window.marrow?.state().live.project?.standing.kind === "joined",
    );
    expect(await standing(ben)).toBe("hosting");
    const both = await live(ben);
    expect(both?.others.map(({ root }) => root).length).toBe(1);
    // One that ends says nothing about the other.
    await run(ana, "marrow.live.stop");
    await ana.page.getByRole("button", { name: "Stop", exact: true }).last().click();
    await page.waitForFunction(
      () => window.marrow.state().live.project?.standing.kind !== "joined",
    );
    expect(await standing(ben)).toBe("hosting");
    expect(ben.problems).toEqual([]);
  });

  it("lets someone look and not change anything", async () => {
    const { root, there, ana, ben } = await twoPeople({ "a.txt": "a\n" }, "Only to look");
    await open(ben, join(there, "a.txt"));
    await ben.page.keyboard.type("x");
    await open(ana, join(root, "a.txt"));
    await ana.page.keyboard.type("ana ");
    await until(() => textOf(ben, "a.txt"), "ana a\n");
    // Also not by another program.
    writeFileSync(join(there, "a.txt"), "ben\n");
    await until(() => readFileSync(join(there, "a.txt"), "utf8"), "ana a\n");
    await until(() => readFileSync(join(root, "a.txt"), "utf8"), "ana a\n");
    expect(await textOf(ana, "a.txt")).toBe("ana a\n");
  });
});
