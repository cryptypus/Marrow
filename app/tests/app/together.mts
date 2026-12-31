/**
 * Everything at once: three people on a slow and jumpy connection, an agent of each, one of
 * Marrow's own with a scripted model, a shared terminal that prints without end, and someone who
 * drops out again and again. Afterwards nothing may be missing and all have the same.
 *
 * Run with `node tests/app/together.mts [seconds] [files] [delay in ms]`.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeModel, Outsider } from "./agents.ts";
import { closeAll, pictures } from "./launch.ts";
import { launchAs, network, type Someone } from "./people.ts";
import { open, run, state, until, joinLive } from "./steps.ts";

const [seconds = 60, count = 2_000, delay = 60] = process.argv.slice(2).map(Number);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const root = join(mkdtempSync(join(tmpdir(), "marrow-project-")), "together");
mkdirSync(join(root, "src"), { recursive: true });
for (let index = 0; index < count; index += 1) {
  const folder = join(root, `part${index % 50}`);
  if (index < 50) mkdirSync(folder);
  writeFileSync(
    join(folder, `file${index}.ts`),
    `export const value${index} = ${index};\n`.repeat(30),
  );
}
const SHARED = ["src/plan.txt", "src/list.txt", "src/notes.txt"];
for (const path of SHARED) writeFileSync(join(root, path), `${path}\n${"-\n".repeat(40)}`);

const agents: Outsider[] = [];
process.once("uncaughtException", async (error) => {
  process.on("uncaughtException", () => undefined);
  console.log(error);
  await pictures("together");
  for (const one of agents) one.kill();
  await closeAll();
  process.exit(1);
});

const net = network(3, delay);
const jumpy = { jitterMs: Math.round(delay / 2) };
net.change(jumpy);
const model = await FakeModel.start();
const settings = { ...model.settings, "files.autoSave": "afterDelay" };
const [ana, ben, chen] = await Promise.all([
  launchAs(net, 0, [root], undefined, settings),
  launchAs(net, 1, [], undefined, settings),
  launchAs(net, 2, [], undefined, settings),
]);
const guests = [ben, chen];
const people = [ana, ...guests];

const live = async (app: Someone) => {
  try {
    return (await state(app)).live;
  } catch {
    return undefined;
  }
};
await run(ana, "marrow.live.go");
await ana.page.getByRole("dialog").getByRole("button", { name: "Go live" }).click();
await until(async () => (await live(ana))?.project?.standing.kind, "hosting");
for (const guest of guests) {
  await run(guest, "marrow.view.live");
  await joinLive(guest);
  await run(ana, "marrow.view.live");
  await ana.page
    .locator('[data-view="live"]')
    .getByRole("button", { name: "Let in", exact: true })
    .first()
    .click();
  await until(async () => (await live(guest))?.project?.standing.kind, "joined");
}
const folders = [
  root,
  ...(await Promise.all(guests.map(async (one) => (await state(one)).folder!))),
];
for (const guest of guests) {
  await until(async () => (await live(guest))?.project?.progress.missing, 0, 120_000);
}
console.log("three people are inside, with all files");

// Everyone looks at a file of their own choice, and the host shares a terminal.
await Promise.all(people.map((one, index) => open(one, join(folders[index]!, "src", "plan.txt"))));
await run(ana, "marrow.terminal.newShared");
await until(async () => (await state(ana)).live.terminals.length, 1);
const loop = "node -e \"let n=0;setInterval(()=>console.log('line',n++,'x'.repeat(60)),5)\"";
await run(ana, "workbench.action.terminal.sendSequence", { text: `${loop}\r` });

for (const [index, name] of ["claude-code", "codex", "cursor"].entries()) {
  const app = people[index]!;
  const outsider = new Outsider(name, folders[index]!, app.dataDir);
  agents.push(outsider);
  await outsider.hello();
  const first = outsider.call("find", { files: "src/*" });
  await run(app, "marrow.view.agents");
  const view = app.page.locator('[data-view="agents"]');
  // The host's agent hands over for review. The others edit the project directly.
  if (index > 0) await view.getByRole("checkbox").check();
  await view.getByRole("button", { name: /^Free/ }).click();
  await first;
}
// Marrow's own agent only talks, but all the time.
model.otherwise = { text: "word ".repeat(200), pauseMs: 10 };
await run(chen, "marrow.agents.new");
const field = chen.page.locator('[data-region="chat"]').getByRole("textbox", { name: "Message" });

const written: string[] = [];
const times: number[] = [];
await ana.page.evaluate(() => {
  const seen: number[] = [];
  Object.assign(window, { seen });
  window.addEventListener(
    "keydown",
    ({ timeStamp }) =>
      requestAnimationFrame(() => setTimeout(() => seen.push(performance.now() - timeStamp))),
    true,
  );
});
const end = Date.now() + seconds * 1000;
const isOn = () => Date.now() < end;

/** The host types and looks at work, but not both at the same time. */
let hand: Promise<unknown> = Promise.resolve();
function withHand<T>(act: () => Promise<T>): Promise<T> {
  const done = hand.then(act);
  hand = done.catch(() => undefined);
  return done;
}

/** Types a word that nobody else types, in a line of their own. */
async function person(app: Someone, index: number) {
  for (let turn = 0; isOn(); turn += 1) {
    const path = join(folders[index]!, "src", SHARED[(turn >> 2) % 3]!.slice(4));
    const word = `<p${index}.${turn}>`;
    const type = async () => {
      await open(app, path, { line: 2 + ((turn * 7 + index * 5) % 38) });
      await app.page.keyboard.press("End");
      await app.page.keyboard.type(` ${word}`, { delay: 30 });
    };
    await (index === 0 ? withHand(type) : type());
    written.push(word);
    await wait(200);
  }
}

let refused = 0;
let accepted = 0;
async function agent(outsider: Outsider, index: number) {
  for (let turn = 0; isOn(); turn += 1) {
    const path = SHARED[(turn + index) % 3]!;
    const { text, isError } = await outsider.call("read", { path });
    if (isError) {
      await wait(500);
      continue;
    }
    const version = /version (\w+)/.exec(text)?.[1];
    const heading = path;
    const word = `<a${index}.${turn}>`;
    const answer = await outsider.call("edit", {
      path,
      version,
      replace: [{ old: `${heading}\n`, new: `${heading}\n${word}\n` }],
    });
    if (answer.isError) refused += 1;
    // What is only in the copy so far is looked for in the copy.
    else written.push(word);
    if (index === 0 && turn % 3 === 2) await handOver(outsider, `Adds lines up to ${word}`);
    await wait(400);
  }
}

let solved = 0;
/** Hands work over. Where others wrote in the same place, both sides are kept, as an agent should. */
async function handOver(outsider: Outsider, intent: string): Promise<boolean> {
  for (let round = 0; round < 10; round += 1) {
    const answer = await outsider.call("submit", { intent });
    if (!answer.isError) return await withHand(accept);
    for (const path of SHARED) {
      const { text } = await outsider.call("read", { path, lines: 5_000 });
      if (!text.includes("<<<<<<< ")) continue;
      solved += 1;
      const [heading = "", ...numbered] = text.trimEnd().split("\n");
      const lines = numbered.map((line) => line.slice(line.indexOf("\t") + 1));
      const version = /version (\w+)/.exec(heading)?.[1];
      const content = `${bothSides(lines).join("\n")}\n`;
      await outsider.call("edit", { path, version, content });
    }
  }
  return false;
}

/** What both have in a clash is kept once, also where someone has written more in a line since. */
function bothSides(lines: string[]): string[] {
  let side = "same";
  const parted = lines.flatMap((line) => {
    if (line.startsWith("<<<<<<< ")) side = "mine";
    else if (line === "=======") side = "theirs";
    else if (line.startsWith(">>>>>>> ")) side = "same";
    else return [{ line, side }];
    return [];
  });
  const words = parted
    .filter((one) => one.side === "theirs")
    .flatMap(({ line }) => line.split(" "));
  const theirs = new Set(words);
  return parted.flatMap((one) => {
    if (one.side !== "mine") return [one.line];
    const rest = one.line.split(" ").filter((word) => !theirs.has(word));
    return rest.length > 0 ? [rest.join(" ")] : [];
  });
}

async function accept(): Promise<boolean> {
  const waiting = () =>
    state(ana).then(
      ({ agents: view }) => view?.works.filter(({ verdict }) => verdict === "waiting").length,
    );
  if (!(await waiting())) return false;
  // The host goes on typing, so the click has to come from the page itself.
  await run(ana, "marrow.agents.review");
  const button = ana.page
    .locator("[data-work]")
    .getByRole("button", { name: /^Accept( all \d+)?$/ });
  await button.click({ timeout: 3_000 }).catch(() => undefined);
  const last = Date.now() + 2_000;
  while ((await waiting()) !== 0 && Date.now() < last) await wait(100);
  const isDone = (await waiting()) === 0;
  accepted += Number(isDone);
  return isDone;
}

async function dropOut() {
  while (isOn()) {
    await wait(6_000);
    net.change({ ...jumpy, offline: ["Chen Li"] });
    await wait(4_000);
    net.change(jumpy);
  }
}

async function chat() {
  while (isOn()) {
    const { talk } = (await state(chen)).chat;
    if (talk?.isBusy !== true) {
      await chen.page.evaluate(() => undefined);
      await field.fill("Go on").catch(() => undefined);
      await field.press("Enter").catch(() => undefined);
    }
    await wait(1_500);
  }
}

await Promise.all([
  person(ana, 0),
  person(ben, 1),
  ...agents.map((one, index) => agent(one, index)),
  dropOut(),
  chat(),
]);
times.push(...(await ana.page.evaluate(() => (window as unknown as { seen: number[] }).seen)));
net.change({ jitterMs: 0 });
console.log(
  `${written.length} words written, ${refused} edits refused because the file had changed`,
);
console.log(`${solved} clashes solved by the agent, ${accepted} works accepted`);

// The last work of the host's agent.
for (let round = 0; round < 5; round += 1) if (await handOver(agents[0]!, "The rest")) break;
await wait(1_000);

const onDisk = () =>
  folders.map((folder) =>
    SHARED.map((path) => readFileSync(join(folder, path), "utf8")).join("\n"),
  );
let isSame = false;
const last = Date.now() + 60_000;
while (!isSame && Date.now() < last) {
  await wait(500);
  const [first, ...rest] = onDisk();
  isSame = rest.every((text) => text === first);
}
const [whole = ""] = onDisk();
const lost = written.filter((word) => !whole.includes(word));
const twice = written.filter((word) => whole.split(word).length > 2);
const history = (await state(ana)).live.history.length;
const sorted = times.toSorted((a, b) => a - b);
const at = (part: number) => (sorted[Math.floor(sorted.length * part)] ?? 0).toFixed(1);
console.log(
  `key to screen of the host meanwhile: median ${at(0.5)} ms, 95 % ${at(0.95)} ms, worst ${sorted.at(-1)?.toFixed(1)} ms`,
);
console.log(`the model was asked ${model.asked.length} times, ${history} conflicts in the history`);
console.log(isSame ? "everyone has the same" : "NOT THE SAME");
if (lost.length > 0) console.log("LOST", lost.join(" "));
if (twice.length > 0) console.log("TWICE", twice.join(" "));
const problems = people.flatMap(({ problems: all }) => all);
if (problems.length > 0) console.log("PROBLEMS", problems);
await pictures("together");
for (const one of agents) one.kill();
model.close();
await closeAll();
process.exit(isSame && lost.length === 0 && twice.length === 0 ? 0 : 1);
