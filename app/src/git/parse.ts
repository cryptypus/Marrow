/** Reading what Git prints. */

export type ChangeKind =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked"
  | "ignored"
  | "conflict";

export interface Change {
  /** Below the top of the repository, with `/`. */
  path: string;
  /** The name before a rename. */
  from?: string;
  kind: ChangeKind;
  staged: boolean;
}

export interface Status {
  /** `undefined` when no branch is checked out. */
  branch: string | undefined;
  /** `undefined` before the first commit. */
  commit: string | undefined;
  upstream: string | undefined;
  ahead: number;
  behind: number;
  changes: Change[];
}

const KINDS: Record<string, ChangeKind> = {
  A: "added",
  M: "modified",
  T: "modified",
  D: "deleted",
  R: "renamed",
  C: "added",
};

/** Reads `git status --porcelain=v2 --branch -z`. */
export function parseStatus(output: string): Status {
  const status: Status = {
    branch: undefined,
    commit: undefined,
    upstream: undefined,
    ahead: 0,
    behind: 0,
    changes: [],
  };
  const entries = output.split("\0");
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? "";
    const add = (path: string, letters: string, from?: string) => {
      const [staged = ".", unstaged = "."] = letters;
      const more = from === undefined ? {} : { from };
      const [first, second] = [KINDS[staged], KINDS[unstaged]];
      if (first) status.changes.push({ path, kind: first, staged: true, ...more });
      if (second) status.changes.push({ path, kind: second, staged: false });
    };
    switch (entry.charAt(0)) {
      case "#":
        readHeader(status, entry);
        break;
      case "1":
        add(entry.split(" ").slice(8).join(" "), entry.slice(2, 4));
        break;
      case "2":
        // The old name follows as an entry of its own.
        index += 1;
        add(entry.split(" ").slice(9).join(" "), entry.slice(2, 4), entries[index] ?? "");
        break;
      case "u":
        status.changes.push({
          path: entry.split(" ").slice(10).join(" "),
          kind: "conflict",
          staged: false,
        });
        break;
      case "?":
        status.changes.push({ path: entry.slice(2), kind: "untracked", staged: false });
        break;
    }
  }
  return status;
}

function readHeader(status: Status, entry: string) {
  const [, name, ...words] = entry.split(" ");
  const value = words.join(" ");
  if (name === "branch.head" && value !== "(detached)") status.branch = value;
  else if (name === "branch.oid" && value !== "(initial)") status.commit = value;
  else if (name === "branch.upstream") status.upstream = value;
  else if (name === "branch.ab") {
    status.ahead = Math.abs(Number(words[0]));
    status.behind = Math.abs(Number(words[1]));
  }
}

export interface Branch {
  name: string;
  current: boolean;
  remote: boolean;
  /** When its last commit was made, in words. */
  when: string;
}

export const BRANCH_FORMAT = "%(HEAD)%00%(refname)%00%(committerdate:relative)%00%(symref)";

/** Reads `git for-each-ref` with the format above. */
export function parseBranches(output: string): Branch[] {
  return output.split("\n").flatMap((line) => {
    const [head, ref = "", when = "", symref] = line.split("\0");
    // `origin/HEAD` only points at another branch.
    if (ref === "" || symref) return [];
    const remote = ref.startsWith("refs/remotes/");
    const name = ref.replace(/^refs\/(?:heads|remotes)\//, "");
    return [{ name, when, remote, current: head === "*" }];
  });
}

export interface Commit {
  hash: string;
  author: string;
  at: number;
  title: string;
  /** Branches and tags that point to it. */
  refs: string[];
  /** The last one of the current branch. */
  isLast: boolean;
  /** Already where the branch is pushed to. */
  isPushed: boolean;
}

/** Between the fields of a commit. */
export const FIELD = "\u001f";

/** Reads what `git log` prints with a line for each commit. */
export function parseLog(text: string, waiting: ReadonlySet<string>): Commit[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line, index) => {
      const [hash = "", author = "", at = "0", refs = "", title = ""] = line.split(FIELD);
      return {
        hash,
        author,
        at: Number(at) * 1000,
        title,
        refs: refs === "" ? [] : refs.split(", ").map((ref) => ref.replace(/^HEAD -> /, "")),
        isLast: index === 0,
        isPushed: !waiting.has(hash),
      };
    });
}
