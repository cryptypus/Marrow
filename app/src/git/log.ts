/** The last commits, and what can be done with one. */
import { create } from "zustand";

import { newUntitled } from "../stores/files";
import { ask, askText } from "../stores/overlay";
import { confirmDone } from "../stores/notifications";
import { type Commit, FIELD, parseLog } from "./parse";
import { git, gitOk, refreshGit, useGit } from "./store";

export const useCommits = create<{ commits: Commit[] }>()(() => ({ commits: [] }));

const MOST = 50;

export async function readCommits() {
  if (!useGit.getState().status?.commit) {
    useCommits.setState({ commits: [] });
    return;
  }
  const format = ["%H", "%an", "%at", "%D", "%s"].join("%x1f");
  const [log, waiting] = await Promise.all([
    gitOk(["log", `--max-count=${MOST}`, `--format=${format}`]),
    // Fails without a branch to push to, and then nothing is pushed.
    git(["rev-list", `--max-count=${MOST}`, "@{upstream}..HEAD"]),
  ]);
  const hashes = waiting.code === 0 ? waiting.stdout.split("\n") : undefined;
  const all = hashes ?? log.split("\n").map((line) => line.split(FIELD)[0] ?? "");
  useCommits.setState({ commits: parseLog(log, new Set(all)) });
}

export async function showCommit({ hash }: Commit) {
  await newUntitled(await gitOk(["show", "--stat", "--patch", hash]), "diff");
}

export async function branchAt({ hash, title }: Commit) {
  const name = await askText({ title: `New branch at “${title}”`, value: "", action: "Make" });
  if (!name?.trim()) return;
  await gitOk(["switch", "--create", name.trim(), hash]);
  await refreshGit();
}

/** Takes the last commit apart. Its changes stay in the files. */
export async function undoLast({ hash }: Commit) {
  if (useGit.getState().status?.commit !== hash) return;
  await gitOk(["reset", "--soft", "HEAD~1"]);
  await refreshGit();
  confirmDone("The commit is undone. Its changes are staged.");
}

/** A new commit that does the opposite, so nothing is lost for others. */
export async function revertCommit({ hash, title }: Commit) {
  const choice = await ask(
    `Make a commit that takes “${title}” back?`,
    "The commit itself stays in the history.",
    [{ id: "revert", label: "Take back", primary: true }],
  );
  if (!choice) return;
  try {
    await gitOk(["revert", "--no-edit", hash]);
  } finally {
    await refreshGit();
  }
}
