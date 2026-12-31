/**
 * Prints how fast the release build is with many files and with someone else inside.
 * Run with `node tests/app/measure-live.mts [folder] [delay in ms]`. Without a folder a project
 * with 20,000 files is made. It fails if something is clearly slower than it should be.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeAll, pictures, remove } from "./launch.ts";
import { joinLive } from "./steps.ts";
import { launchAs, network, type Someone } from "./people.ts";

const [given, delay = "0"] = process.argv.slice(2);

function makeProject(count: number): string {
  const root = join(mkdtempSync(join(realpathSync.native(tmpdir()), "marrow-project-")), "large");
  for (let index = 0; index < count; index += 1) {
    const folder = join(root, `part${index % 100}`, `area${index % 7}`);
    if (index < 700) mkdirSync(folder, { recursive: true });
    const text = `export const value${index} = ${index};\n`.repeat(20 + (index % 60));
    writeFileSync(join(folder, `file${index}.ts`), text);
  }
  return root;
}

const root = given ?? makeProject(20_000);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const results: Record<string, unknown> = {};
/**
 * What the first number of a result may be at most, in ms. Twice the target or more, so that only
 * something that clearly got slower fails and not a busy moment of the computer.
 */
const LIMITS: Record<string, number> = {
  "start until usable": 2_500,
  "key to screen, alone": 16,
  "command palette": 100,
  "quick open": 100,
  "side bar view": 60,
  panel: 60,
  "go live": 1_000,
  "let in until the host's file is shown": 2_000 + 10 * Number(delay),
  "key to screen of the host, while everything is sent": 20,
  "key to screen of the guest, while everything arrives": 20,
  "key of one until the other's screen has it": 60 + Number(delay),
  "cursor of one until the other sees it": 80 + Number(delay),
  "mouse of one until the other sees it": 80 + Number(delay),
};
const slow: string[] = [];
const say = (name: string, value: unknown) => {
  results[name] = value;
  const words = typeof value === "string" ? value : JSON.stringify(value);
  const limit = LIMITS[name];
  const isSlow = limit !== undefined && Number(/[\d.]+/.exec(words)?.[0]) > limit;
  if (isSlow) slow.push(`${name}: ${words}, and at most ${limit} ms are allowed`);
  console.log(`${name}: ${words}${isSlow ? "  TOO SLOW" : ""}`);
};
const summary = (times: number[]) => {
  if (times.length === 0) return "nothing was seen, 1000000 ms";
  const sorted = times.toSorted((a, b) => a - b);
  const at = (part: number) =>
    Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0) * 10) /
    10;
  return `median ${at(0.5)} ms, 95 % ${at(0.95)} ms, worst ${at(1)} ms`;
};

/** Until something is true, looked at every frame in the page itself. */
async function until(app: Someone, test: (words: string) => boolean, words = "", ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      await app.page.waitForFunction(test, words, { timeout: ms, polling: "raf" });
      return;
    } catch (error) {
      // Its window is opening another folder.
      if (Date.now() > end || !/context|navigat/i.test(String(error))) {
        await pictures("measure");
        console.log(JSON.stringify(await app.page.evaluate(() => window.marrow.state().live)));
        throw error;
      }
    }
  }
}

/** What kept the page busy for longer than a few frames. */
const pauses = (app: Someone) =>
  app.page.evaluate(() => {
    const found: string[] = [];
    Object.assign(window, { found });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const { scripts = [] } = entry as unknown as {
          scripts?: { invoker: string; duration: number; sourceFunctionName: string }[];
        };
        const why = scripts.map(
          (one) => `${one.invoker} ${one.sourceFunctionName} ${Math.round(one.duration)}`,
        );
        found.push(`${Math.round(entry.duration)} ms: ${why.join(", ")}`);
      }
    }).observe({ type: "long-animation-frame" });
  });

/** From a key until the frame after it is drawn. */
async function keys(app: Someone, count: number) {
  await app.page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    const heard = ({ timeStamp }: KeyboardEvent) =>
      requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - timeStamp)));
    window.addEventListener("keydown", heard, true);
    setTimeout(() => window.removeEventListener("keydown", heard, true), 60_000);
  });
  for (let index = 0; index < count; index += 1) await app.page.keyboard.type("x", { delay: 25 });
  await wait(50);
  const times = await app.page.evaluate(() => (window as unknown as { times: number[] }).times);
  return summary(times);
}

/** How long commands take until what they show is there. */
async function shows(app: Someone, command: string, selector: string, close?: string) {
  const times: number[] = [];
  for (let index = 0; index < 8; index += 1) {
    times.push(
      await app.page.evaluate(
        async ([id, wanted]) => {
          const start = performance.now();
          void window.marrow.run(id!);
          while (!document.querySelector(wanted!)) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
          return performance.now() - start;
        },
        [command, selector],
      ),
    );
    if (close) await app.page.evaluate((id) => void window.marrow.run(id), close);
    else await app.page.keyboard.press("Escape");
    await wait(120);
  }
  return summary(times);
}

const memory = (app: Someone) => {
  const words = `$all = Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime; $ids = @(${app.pid}); do { $n = $ids.Count; $ids = @($all | ? { $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId } | % ProcessId) } while ($ids.Count -ne $n); $mine = $all | ? { $ids -contains $_.ProcessId }; $own = $mine | ? ProcessId -eq ${app.pid}; "$(($mine | Measure WorkingSetSize -Sum).Sum / 1MB) $($own.WorkingSetSize / 1MB) $((($mine | Measure KernelModeTime -Sum).Sum + ($mine | Measure UserModeTime -Sum).Sum) / 1e4)"`;
  const { stdout } = spawnSync("powershell", ["-NoProfile", "-Command", words], {
    encoding: "utf8",
  });
  const [all = 0, own = 0, cpu = 0] = stdout.trim().split(" ").map(Number);
  return { all: Math.round(all), own: Math.round(own), cpu };
};

const net = network(2, Number(delay));
const folder = readdirSync(root, { withFileTypes: true }).find((one) => one.isDirectory())!.name;
const inner = readdirSync(join(root, folder), { withFileTypes: true })[0]!.name;
const name = `${folder}/${inner}/${readdirSync(join(root, folder, inner))[0]!}`;

const warm = await launchAs(net, 0, []);
await warm.kill();
let start = performance.now();
const ana = await launchAs(net, 0, [root], warm.dataDir);
say("start until usable", `${Math.round(performance.now() - start)} ms`);
const ben = await launchAs(net, 1);
await wait(1_500);

await ana.page.evaluate(
  (path) => void window.marrow.run("vscode.open", { path }),
  join(root, name),
);
await until(ana, () => document.activeElement?.closest(".monaco-editor") !== null);
await until(ana, () => window.marrow.state().activeFile !== undefined);
say("key to screen, alone", await keys(ana, 60));
say(
  "command palette",
  await shows(ana, "workbench.action.showCommands", "[cmdk-root], [role=dialog]"),
);
say("quick open", await shows(ana, "workbench.action.quickOpen", "[cmdk-root], [role=dialog]"));
say(
  "side bar view",
  await shows(ana, "workbench.view.search", '[data-view="search"]', "workbench.view.explorer"),
);
say(
  "panel",
  await shows(
    ana,
    "workbench.actions.view.problems",
    '[data-region="panel"]',
    "workbench.action.togglePanel",
  ),
);

await ana.page.evaluate(() => void window.marrow.run("marrow.live.go"));
start = performance.now();
await ana.page.getByRole("dialog").getByText("shared,").waitFor({ timeout: 120_000 });
say("sheet says what is shared", `${Math.round(performance.now() - start)} ms`);
await ana.page.evaluate(() => {
  const button = [...document.querySelectorAll("[role=dialog] button")].find(
    (one) => one.textContent === "Go live",
  ) as HTMLButtonElement;
  const from = performance.now();
  button.click();
  const look = () => {
    if (window.marrow.state().live.project?.standing.kind === "hosting") {
      Object.assign(window, { took: performance.now() - from });
    } else requestAnimationFrame(look);
  };
  look();
});
await until(ana, () => "took" in window);
say(
  "go live",
  `${Math.round(await ana.page.evaluate(() => (window as unknown as { took: number }).took))} ms`,
);

await ben.page.evaluate(() => void window.marrow.run("marrow.view.live"));
await joinLive(ben);
await ana.page.evaluate(() => void window.marrow.run("marrow.view.live"));
start = performance.now();
await ana.page
  .locator('[data-view="live"]')
  .getByRole("button", { name: "Let in", exact: true })
  .click();
await until(
  ben,
  (file) => {
    const found = window.marrow?.state().documents.find(({ id }) => id.endsWith(file));
    return found !== undefined && (window.marrow.text(found.id)?.length ?? 0) > 0;
  },
  name.split("/").at(-1)!.toLowerCase(),
);
say("let in until the host's file is shown", `${Math.round(performance.now() - start)} ms`);

await ana.page.locator(".view-lines").first().click();
await pauses(ana);
say("key to screen of the host, while everything is sent", await keys(ana, 60));
const kept = await ana.page.evaluate(() => (window as unknown as { found: string[] }).found);
if (kept.length > 0) say("pauses of the host", kept);
await ben.page.locator(".view-lines").first().click();
say("key to screen of the guest, while everything arrives", await keys(ben, 60));
await until(ben, () => {
  const { progress } = window.marrow.state().live.project!;
  return progress.missing === 0 && progress.unwritten === 0 && !progress.isListing;
});
say("everything written", `${((performance.now() - start) / 1000).toFixed(1)} s`);

/**
 * From something here until it is seen there, by the same clock. Both pages only take notes while
 * it goes on: WebView2 sometimes crashes when it is asked things just as a key arrives.
 */
async function across(
  from: Someone,
  to: Someone,
  act: (index: number) => Promise<unknown>,
  what: string,
) {
  await from.page.evaluate(() => {
    const began: number[] = [];
    Object.assign(window, { began });
    const heard = (event: Event) => began.push(performance.timeOrigin + event.timeStamp);
    window.addEventListener("keydown", heard, true);
    window.addEventListener("mousemove", heard, true);
  });
  await to.page.evaluate((seen) => {
    const arrived: number[] = [];
    Object.assign(window, { arrived });
    const read = () => {
      if (seen !== "text") return document.querySelector<HTMLElement>(seen)?.style.transform;
      const [open] = window.marrow.state().documents;
      return window.marrow.text(open?.id ?? "")?.length;
    };
    let old = read();
    const look = () => {
      if ((window as unknown as { arrived: number[] }).arrived !== arrived) return;
      const now = read();
      if (now !== old) arrived.push(performance.timeOrigin + performance.now());
      old = now;
      requestAnimationFrame(look);
    };
    look();
  }, what);
  await wait(200);
  for (let index = 0; index < 30; index += 1) {
    await act(index);
    await wait(120);
  }
  const began = await from.page.evaluate(() => (window as unknown as { began: number[] }).began);
  const arrived = await to.page.evaluate(
    () => (window as unknown as { arrived: number[] }).arrived,
  );
  await to.page.evaluate(() => Object.assign(window, { arrived: undefined }));
  // The first thing that arrived after each.
  return summary(
    began.flatMap((time) => {
      const next = arrived.find((one) => one >= time);
      return next === undefined || next - time > 1_000 ? [] : [next - time];
    }),
  );
}
say(
  "key of one until the other's screen has it",
  await across(ben, ana, () => ben.page.keyboard.type("y"), "text"),
);
say(
  "cursor of one until the other sees it",
  await across(
    ben,
    ana,
    (index) => ben.page.keyboard.press(index % 2 ? "ArrowLeft" : "ArrowRight"),
    ".live-caret",
  ),
);
// Both at the top, so that one sees where the other's mouse is.
for (const app of [ana, ben]) {
  await app.page.locator(".view-lines").first().click();
  await app.page.keyboard.press("Control+Home");
}
await wait(300);
const box = (await ben.page.locator(".view-lines").first().boundingBox())!;
await ben.page.mouse.move(box.x + 50, box.y + 30);
say(
  "mouse of one until the other sees it",
  await across(
    ben,
    ana,
    (index) => ben.page.mouse.move(box.x + 60 + index * 9, box.y + 40),
    ".live-pointer",
  ),
);

const before = [memory(ana), memory(ben)];
await wait(10_000);
const after = [memory(ana), memory(ben)];
for (const [index, who] of ["host", "guest"].entries()) {
  const used = (after[index]!.cpu - before[index]!.cpu) / 10_000;
  say(
    `idle ${who}`,
    `${after[index]!.all} MB with its web view, ${after[index]!.own} MB itself, ${(used * 100).toFixed(1)} % of one core`,
  );
}
say("problems", [...ana.problems, ...ben.problems]);
if (process.env["MARROW_RESULTS"]) {
  writeFileSync(process.env["MARROW_RESULTS"], JSON.stringify(results, null, 2));
}
await closeAll();
if (!given) await remove(root);
for (const words of slow) console.error(words);
process.exit(slow.length > 0 ? 1 : 0);
