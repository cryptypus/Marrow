/** Looks whether an error is really gone once the fix for it was taken, and says so. */
import { useProblems } from "../panels/markers";
import type { Problem } from "../menus/places";
import { confirmDone, inform } from "../stores/notifications";
import { samePath } from "../utils/paths";
import { useAgents } from "./store";

/** How long a language server may need to look at the file again. */
const WAIT_MS = 12_000;
const LOOK_MS = 500;

/** Agents that fix something, and what. */
const fixing = new Map<string, Problem>();
export const watchFix = (agent: string, problem: Problem) => void fixing.set(agent, problem);

const isThere = ({ path, message }: Problem) =>
  useProblems
    .getState()
    .files.some(
      (file) => samePath(file.path, path) && file.markers.some((one) => one.message === message),
    );

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

async function look(problem: Problem) {
  for (let waited = 0; waited < WAIT_MS; waited += LOOK_MS) {
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await pause(LOOK_MS);
    if (isThere(problem)) continue;
    // A server may clear its list only to fill it again.
    // oxlint-disable-next-line no-await-in-loop -- the same
    await pause(3 * LOOK_MS);
    if (!isThere(problem)) return confirmDone("The error is gone");
  }
  inform(`The error is still there: ${problem.message}`);
}

export function startFixes() {
  useAgents.subscribe(({ view }) => {
    if (fixing.size === 0) return;
    for (const { agent, verdict } of view?.works ?? []) {
      const problem = fixing.get(agent);
      if (!problem || (verdict !== "accepted" && verdict !== "partly")) continue;
      fixing.delete(agent);
      void look(problem);
    }
  });
}
