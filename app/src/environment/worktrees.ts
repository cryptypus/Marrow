import { host } from "../host/bridge";

export interface WorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  isBare: boolean;
  isDetached: boolean;
  isLocked: boolean;
}

/** Parses `git worktree list --porcelain` output into structured worktree entries. */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;

  const flush = () => {
    if (current) {
      entries.push(current);
      current = null;
    }
  };

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      current = {
        path: line.slice("worktree ".length).trim(),
        head: "",
        branch: null,
        isBare: false,
        isDetached: false,
        isLocked: false,
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (line === "bare") {
      current.isBare = true;
    } else if (line === "detached") {
      current.isDetached = true;
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.isLocked = true;
    }
  }
  flush();
  return entries;
}

export async function listWorktrees(root: string): Promise<WorktreeEntry[]> {
  const out = await host.run({
    program: "git",
    args: ["worktree", "list", "--porcelain"],
    cwd: root,
  });
  if (out.code !== 0) {
    throw new Error(out.stderr.trim() || "Could not list Git worktrees.");
  }
  return parseWorktreeList(out.stdout);
}

export async function addWorktree(
  root: string,
  targetPath: string,
  branch: string,
  createBranch: boolean,
): Promise<void> {
  const args = createBranch
    ? ["worktree", "add", "-b", branch, targetPath]
    : ["worktree", "add", targetPath, branch];
  const out = await host.run({ program: "git", args, cwd: root });
  if (out.code !== 0) {
    throw new Error(out.stderr.trim() || "Could not create Git worktree.");
  }
}

export async function removeWorktree(
  root: string,
  targetPath: string,
  force = false,
): Promise<void> {
  const args = force
    ? ["worktree", "remove", "--force", targetPath]
    : ["worktree", "remove", targetPath];
  const out = await host.run({ program: "git", args, cwd: root });
  if (out.code !== 0) {
    throw new Error(out.stderr.trim() || "Could not remove Git worktree.");
  }
}
