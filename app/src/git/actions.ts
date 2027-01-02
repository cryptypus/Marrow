/** What a user can do with a repository. Every one fails with Git's own words. */
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { host, nextId } from "../host/bridge";
import { openFolder, saveAll } from "../stores/files";
import { confirmDone, notify } from "../stores/notifications";
import { ask, askText, pick } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { join } from "../utils/paths";
import { discardQuestion } from "./discard";
import { BRANCH_FORMAT, type Change, parseBranches } from "./parse";
import { busy, git, GitError, gitOk, pathInProject, refreshGit, useGit } from "./store";

const paths = (changes: Change[]) =>
  changes.flatMap(({ path, from }) => (from === undefined ? [path] : [path, from]));

/** Through the input, because a command line has room for only so many names. */
const FROM_INPUT = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const listed = (changes: Change[]) => paths(changes).join("\0");

export async function stage(changes: Change[]) {
  if (changes.length === 0) return;
  await gitOk(["add", "--all", ...FROM_INPUT], listed(changes));
  await refreshGit();
}

export async function unstage(changes: Change[]) {
  if (changes.length === 0) return;
  // Before the first commit there is nothing to go back to.
  const args = useGit.getState().status?.commit
    ? ["reset", "--quiet", ...FROM_INPUT]
    : ["rm", "--cached", "--quiet", "-r", ...FROM_INPUT];
  await gitOk(args, listed(changes));
  await refreshGit();
}

/** Throws changes away after asking. New files go to the bin, and only if the user says so. */
export async function discard(changes: Change[]) {
  const question = discardQuestion(changes, useGit.getState().status?.commit !== undefined);
  if (!question) return;
  if ("refusal" in question) throw new GitError(question.refusal);
  const choice = await ask(question.title, question.message, question.choices);
  if (!choice) return;
  const untracked = changes.filter(({ kind }) => kind === "untracked");
  const tracked = changes.filter(({ kind }) => kind !== "untracked");
  if (tracked.length > 0) {
    await gitOk(["checkout", "--quiet", ...FROM_INPUT], listed(tracked));
  }
  if (choice === "delete") {
    for (const change of untracked) {
      await host.delete(pathInProject(change), { recursive: true, toBin: true });
    }
  }
  await refreshGit();
}

/** Resolves to whether something was committed. */
export async function commit(message: string, { amend = false } = {}): Promise<boolean> {
  const { status } = useGit.getState();
  if (!status) return false;
  if (message.trim() === "" && !amend) throw new GitError("Write a message first.");
  if (status.changes.some(({ kind }) => kind === "conflict")) {
    throw new GitError("Solve the conflicts and stage those files first.");
  }
  const staged = status.changes.some((change) => change.staged);
  if (!staged && !amend) {
    if (status.changes.length === 0) throw new GitError("There is nothing to commit.");
    const choice = await ask("Nothing is staged", "Commit all changes?", [
      { id: "all", label: "Commit all", primary: true },
    ]);
    if (!choice) return false;
    await saveAll();
    await stage(useGit.getState().status?.changes ?? []);
  }
  const words = message.trim() === "" ? ["--no-edit"] : ["--file=-"];
  await busy("Committing", () =>
    gitOk(["commit", "--quiet", ...(amend ? ["--amend"] : []), ...words], message),
  );
  confirmDone(amend ? "Changed the last commit" : "Committed");
  return true;
}

export async function push() {
  const { status } = useGit.getState();
  if (!status?.branch) throw new GitError("Switch to a branch first.");
  const { branch } = status;
  if (status.upstream) {
    await busy("Pushing", () => gitOk(["push"]));
  } else {
    const remotes = (await gitOk(["remote"])).split("\n").filter((name) => name !== "");
    const [remote] = remotes;
    if (!remote) {
      throw new GitError(
        "This repository has no remote. Add one with git remote add in a terminal.",
      );
    }
    const choice = await ask(
      `Publish ${branch}?`,
      `It is not on ${remote} yet. Others with access will see it.`,
      [{ id: "publish", label: "Publish", primary: true }],
    );
    if (!choice) return;
    await busy("Pushing", () => gitOk(["push", "--set-upstream", remote, branch]));
  }
  confirmDone("Pushed");
}

export async function pull() {
  await busy("Pulling", () => gitOk(["pull"]));
  confirmDone("Pulled");
}

export async function fetch() {
  await busy("Fetching", () => gitOk(["fetch", "--all", "--prune"]));
  confirmDone("Fetched");
}

/** Pulls, then pushes what is left. */
export async function sync() {
  if (!useGit.getState().status?.upstream) return push();
  await pull();
  if ((useGit.getState().status?.ahead ?? 0) > 0) await push();
}

const switchTo = async (args: string[], name: string) => {
  await busy("Switching", () => gitOk(["switch", ...args]));
  confirmDone(`Switched to ${name}`);
};

export async function createBranch() {
  const name = await askText({
    title: "New branch",
    value: "",
    placeholder: "Name",
    action: "Create",
    check: (text) =>
      /[\s~^:?*[\\]|\.\.|^[-/]|\/$|\.lock$/.test(text)
        ? "Git does not allow this name."
        : undefined,
  });
  if (name) await switchTo(["--create", name.trim()], name.trim());
}

export async function chooseBranch() {
  const refs = ["--sort=-committerdate", `--format=${BRANCH_FORMAT}`, "refs/heads", "refs/remotes"];
  const branches = parseBranches(await gitOk(["for-each-ref", ...refs]));
  const local = new Set(branches.filter(({ remote }) => !remote).map(({ name }) => name));
  const run = (action: () => Promise<void>) => () => {
    action().catch(reportFailure);
  };
  pick("Branch to switch to", [
    { label: "New branch…", run: run(createBranch) },
    ...branches
      .filter(({ name, remote }) => !remote || !local.has(name.replace(/^[^/]+\//, "")))
      .map(({ name, remote, current, when }) => ({
        label: name,
        detail: remote ? "remote" : current ? "current" : "",
        hint: when,
        run: run(async () => {
          if (current) return;
          const own = name.replace(/^[^/]+\//, "");
          await switchTo(remote ? ["--track", name] : [name], remote ? own : name);
        }),
      })),
  ]);
}

let reportFailure: (error: unknown) => void = console.error;
export function onGitFailure(report: (error: unknown) => void) {
  reportFailure = report;
}

export async function initialize() {
  const root = projectRoot();
  if (root === null) return;
  await gitOk(["init"], undefined, root);
  await refreshGit();
  confirmDone("Made a repository");
}

export async function clone(address?: string) {
  if ((await host.findProgram("git")) === null) {
    throw new GitError("Git is not installed. Get it from git-scm.com, then try again.");
  }
  const url =
    address ??
    (await askText({
      title: "Clone a repository",
      value: "",
      placeholder: "https://github.com/owner/name.git",
      action: "Choose folder",
      check: (text) =>
        text.trim().startsWith("-") ? "This is not an address of a repository." : undefined,
    }));
  if (!url) return;
  const { boot } = useProject.getState();
  const parent = await openDialog({
    directory: true,
    title: "Clone into",
    defaultPath: boot.home,
  });
  if (parent === null) return;
  const name = /([^/:\\]+?)(?:\.git)?[/\\]*$/.exec(url.trim())?.[1] ?? "repository";
  const target = join(parent, name);
  const id = nextId();
  let cancelled = false;
  useGit.setState({
    busy: `Cloning ${name}`,
    cancel: async () => {
      cancelled = true;
      await host.cancelRun(id);
    },
  });
  try {
    await gitOk(["clone", "--", url.trim(), target], undefined, parent, id);
  } catch (error) {
    if (!cancelled) throw error;
    // What the clone wrote is only a part of the repository, so it goes.
    await host.delete(target, { recursive: true, toBin: true }).catch(() => undefined);
    notify(`Cancelled cloning ${name}`);
    return;
  } finally {
    useGit.setState({ busy: undefined, cancel: undefined });
  }
  await openFolder(target);
}

/** The text of a file in the last commit or in the staged state. Empty if it is not there. */
export async function textInGit(path: string, from: "commit" | "staged"): Promise<string> {
  const spec = from === "commit" ? `HEAD:${path}` : `:${path}`;
  const { code, stdout } = await git(["show", spec]);
  return code === 0 ? stdout : "";
}
