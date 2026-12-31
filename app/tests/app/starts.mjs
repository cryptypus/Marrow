/**
 * Sees that the built app starts on macOS and Linux, where nothing can drive its web view. The app
 * writes the state of a project once its interface runs, so that file is the proof.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const program = join(import.meta.dirname, "../../../target/release/marrow");
const data = mkdtempSync(join(tmpdir(), "marrow-data-"));
const folder = mkdtempSync(join(tmpdir(), "marrow-project-"));
writeFileSync(join(folder, "a.txt"), "one\n");

const words = ["--data-dir", data, folder, join(folder, "a.txt")];
const child =
  process.platform === "linux"
    ? spawn("xvfb-run", ["-a", program, ...words], { stdio: "inherit" })
    : spawn(program, words, { stdio: "inherit" });

const isRunning = () => {
  const projects = join(data, "projects");
  if (!existsSync(projects)) return false;
  return readdirSync(projects).some((name) => existsSync(join(projects, name, "state.json")));
};

const end = Date.now() + 60_000;
while (!isRunning() && Date.now() < end && child.exitCode === null) {
  await new Promise((resolve) => setTimeout(resolve, 250));
}
const works = isRunning();
child.kill();
console.log(works ? "The app started and its interface ran." : "The interface never ran.");
process.exit(works ? 0 : 1);
