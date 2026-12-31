/** Prints how fast the release build is. Run with `node tests/app/measure.mts`. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeAll, launch, remove } from "./launch.ts";

const folder = mkdtempSync(join(tmpdir(), "marrow-project-"));
const line = (index: number) =>
  `12:00:0${index % 10} INFO request ${index} took ${index % 97} ms\n`;
const large = join(folder, "large.log");
writeFileSync(large, Array.from({ length: 2_600_000 }, (_, index) => line(index)).join(""));
writeFileSync(join(folder, "small.rs"), "fn main() {}\n".repeat(500));

// The first start makes the web view's profile, which later starts find ready.
const first = await launch([folder]);
await first.kill();
const begin = performance.now();
const app = await launch([folder], first.dataDir);
console.log(`start until usable: ${Math.round(performance.now() - begin)} ms`);

for (const name of ["small.rs", "large.log"]) {
  const path = join(folder, name);
  const opened = await app.page.evaluate(async (file) => {
    const start = performance.now();
    await window.marrow.run("vscode.open", { path: file });
    while (
      window.marrow.state().documents.find(({ id }) => id.endsWith(file.toLowerCase()))?.status !==
      "ready"
    ) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return performance.now() - start;
  }, path);
  await app.page.waitForFunction(() => document.activeElement?.closest(".monaco-editor"));
  // From the key until the frame after it is drawn, in the page's own time.
  await app.page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    window.addEventListener(
      "keydown",
      ({ timeStamp }) =>
        requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - timeStamp))),
      true,
    );
  });
  for (let count = 0; count < 40; count += 1) await app.page.keyboard.type("x", { delay: 30 });
  const times = await app.page.evaluate(() => (window as unknown as { times: number[] }).times);
  const sorted = times.toSorted((a, b) => a - b);
  const at = (part: number) => Math.round(sorted[Math.floor(sorted.length * part)] ?? 0);
  console.log(
    `${name}: opened in ${Math.round(opened)} ms, key to screen ${at(0.5)} ms, slowest ${at(0.99)} ms`,
  );
}
await closeAll();
await remove(folder);
