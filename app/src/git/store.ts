/** The state of the project's repository, kept fresh while files change. */
import { create } from "zustand";

import { host, messageOf, type RunOutput } from "../host/bridge";
import { projectRoot } from "../stores/project";
import { log } from "../stores/output";
import { setting } from "../stores/settings";
import { isInside, join, pathKey } from "../utils/paths";
import { type Change, type ChangeKind, parseStatus, type Status } from "./parse";

interface GitState {
  /** Whether Git can be used at all. */
  availability: "unknown" | "off" | "missing" | "noRepository" | "ready";
  /** The top folder of the repository, which can be above the open folder. */
  top: string | undefined;
  status: Status | undefined;
  /** The most telling change of each file, by path key. Folders are not in here. */
  byPath: Record<string, ChangeKind>;
  /** Folders with changes inside, by path key. */
  folders: Record<string, ChangeKind>;
  /** What is being done that takes a while, such as pushing. */
  busy: string | undefined;
  /** Ends what is running, when it can be ended, such as a clone. */
  cancel: (() => Promise<void>) | undefined;
  /** Counts refreshes, for those who read more than the status. */
  revision: number;
}

export const useGit = create<GitState>()(() => ({
  availability: "unknown",
  top: undefined,
  status: undefined,
  byPath: {},
  folders: {},
  busy: undefined,
  cancel: undefined,
  revision: 0,
}));

export class GitError extends Error {}

/** Runs Git without letting it ask anything, because nobody could answer. */
export async function git(
  args: string[],
  input?: string,
  cwd?: string,
  id?: number,
): Promise<RunOutput> {
  const folder = cwd ?? useGit.getState().top ?? projectRoot();
  if (folder === null) throw new GitError("No folder is open.");
  const env = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C.UTF-8" };
  return host.run({
    program: "git",
    args: [
      "-c",
      "core.quotepath=false",
      "-c",
      "color.ui=false",
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    cwd: folder,
    env,
    ...(input === undefined ? {} : { input }),
    ...(id === undefined ? {} : { id }),
  });
}

/** Runs Git and fails with its own words if it does. */
export async function gitOk(
  args: string[],
  input?: string,
  cwd?: string,
  id?: number,
): Promise<string> {
  const { code, stdout, stderr } = await git(args, input, cwd, id);
  log("Git", `> git ${args.join(" ")}\n${stderr}`);
  if (code === 0) return stdout;
  const words = (stderr || stdout).trim().replaceAll(/^(?:error|fatal): /gm, "");
  throw new GitError(words || `git ${args[0]} failed`);
}

export const pathInProject = ({ path }: Pick<Change, "path">) =>
  join(useGit.getState().top ?? "", path);

/** Which kind a file with several changes is shown as. */
const WEIGHT: ChangeKind[] = [
  "ignored",
  "renamed",
  "modified",
  "added",
  "untracked",
  "deleted",
  "conflict",
];
const stronger = (a: ChangeKind | undefined, b: ChangeKind) =>
  a && WEIGHT.indexOf(a) > WEIGHT.indexOf(b) ? a : b;

function byPath(top: string, status: Status) {
  const files: Record<string, ChangeKind> = {};
  const folders: Record<string, ChangeKind> = {};
  for (const { path, kind } of status.changes) {
    const key = pathKey(join(top, path));
    files[key] = stronger(files[key], kind);
    // A deleted file has no row, so its folder says only that something changed.
    const mark = kind === "conflict" ? kind : kind === "deleted" ? "modified" : kind;
    const parts = path.split("/").slice(0, -1);
    for (let length = 1; length <= parts.length; length += 1) {
      const folder = pathKey(join(top, parts.slice(0, length).join("/")));
      folders[folder] = stronger(folders[folder], mark);
    }
  }
  return { byPath: files, folders };
}

let running: Promise<void> | undefined;
let again = false;

/** Reads the state again. Calls during a refresh lead to one more after it. */
export function refreshGit(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = read()
    .catch((error: unknown) => log("Git", messageOf(error)))
    .finally(() => {
      running = undefined;
      if (again) {
        again = false;
        void refreshGit();
      }
    });
  return running;
}

async function read() {
  const root = projectRoot();
  const nothing = { top: undefined, status: undefined, byPath: {}, folders: {} };
  if (!setting("git.enabled")) {
    useGit.setState({ availability: "off", ...nothing });
    return;
  }
  if (root === null) {
    useGit.setState({ availability: "noRepository", ...nothing });
    return;
  }
  if ((await host.findProgram("git")) === null) {
    useGit.setState({ availability: "missing", ...nothing });
    return;
  }
  const found = await git(["rev-parse", "--show-toplevel"], undefined, root);
  if (found.code !== 0) {
    useGit.setState({ availability: "noRepository", ...nothing });
    return;
  }
  // Written with the system's separators, like every other path here.
  const reported = join(found.stdout.trim());
  const top = isInside(reported, root) && isInside(root, reported) ? root : reported;
  const args = ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"];
  const { code, stdout, stderr } = await git(args, undefined, top);
  if (code !== 0) throw new GitError(stderr);
  const status = parseStatus(stdout);
  useGit.setState(({ revision }) => ({
    availability: "ready",
    top,
    status,
    ...byPath(top, status),
    revision: revision + 1,
  }));
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** For changes on the disk, which come in bursts. */
export function refreshGitSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => void refreshGit(), 300);
}

/** Shows what is being done while it runs, and refreshes after it. */
export async function busy<T>(label: string, action: () => Promise<T>): Promise<T> {
  useGit.setState({ busy: label });
  try {
    return await action();
  } finally {
    useGit.setState({ busy: undefined });
    await refreshGit();
  }
}

export const LETTERS: Record<ChangeKind, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  ignored: "",
  conflict: "!",
};

/** The colour of a file's name. The letter beside it says the same without colour. */
export function changeTone(kind: ChangeKind | undefined): string {
  switch (kind) {
    case "added":
    case "untracked":
      return "text-added";
    case "modified":
    case "renamed":
      return "text-modified";
    case "deleted":
      return "text-critical";
    case "conflict":
      return "text-high";
    default:
      return "";
  }
}
