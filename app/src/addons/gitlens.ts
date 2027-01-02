import { create } from "zustand";
import { forgetCommand, registerCommand } from "../commands/registry";
import { activeCodeEditor, useActiveEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { host, messageOf } from "../host/bridge";
import { activePath } from "../stores/editors";
import { newUntitled } from "../stores/files";
import { inform, notify } from "../stores/notifications";
import { askText, pick } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { copy } from "../utils/copy";
import { isInside, relativeTo } from "../utils/paths";

export interface BlameInfo {
  commit: string;
  shortCommit: string;
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
  line: number;
  uncommitted: boolean;
}

export const useGitLensState = create<{ currentBlame: BlameInfo | null }>()(() => ({
  currentBlame: null,
}));

export function formatRelativeTime(epochSeconds: number, nowMs = Date.now()): string {
  if (!epochSeconds) return "";
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - epochSeconds);
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

export interface CommitEntry {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface ContributorEntry {
  commits: number;
  name: string;
  email: string;
}

export interface StashEntry {
  ref: string;
  message: string;
}

let registered = false;
let stopBlameWatcher: (() => void) | null = null;

function startInlineBlame(): () => void {
  let activeEditor: monaco.editor.IStandaloneCodeEditor | null = null;
  let decorations: monaco.editor.IEditorDecorationsCollection | null = null;
  let cursorDisposable: monaco.IDisposable | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let requestSeq = 0;

  const clearDecorations = () => {
    decorations?.clear();
    useGitLensState.setState({ currentBlame: null });
  };

  const paintLineBlame = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const seq = ++requestSeq;
      const editor = activeEditor;
      const root = projectRoot();
      const path = activePath();
      const line = editor?.getPosition()?.lineNumber;
      if (!editor || !root || !path || line === undefined || !isInside(path, root)) {
        clearDecorations();
        return;
      }
      try {
        const rel = relativeTo(path, root);
        const stdout = await runGit(root, [
          "blame",
          "--line-porcelain",
          "-L",
          `${line},${line}`,
          "--",
          rel,
        ]);
        if (seq !== requestSeq || activeEditor !== editor) return;
        const info = parseGitBlamePorcelain(stdout, line);
        if (!info) {
          clearDecorations();
          return;
        }
        useGitLensState.setState({ currentBlame: info });
        const model = editor.getModel();
        if (!model || line > model.getLineCount()) return;
        const endCol = model.getLineMaxColumn(line);
        const ghost = info.uncommitted
          ? "   You, Uncommitted changes"
          : `   ${info.author}, ${formatRelativeTime(info.authorTime)} • ${info.summary.slice(0, 60)}`;
        if (!decorations) decorations = editor.createDecorationsCollection();
        decorations.set([
          {
            range: new monaco.Range(line, endCol, line, endCol),
            options: {
              after: {
                content: ghost,
                inlineClassName: "marrow-gitlens-blame",
              },
            },
          },
        ]);
      } catch {
        if (seq === requestSeq) clearDecorations();
      }
    }, 180);
  };

  const attachEditor = (editor: monaco.editor.IStandaloneCodeEditor | undefined) => {
    cursorDisposable?.dispose();
    cursorDisposable = null;
    decorations?.clear();
    decorations = null;
    activeEditor = editor ?? null;
    if (!activeEditor) {
      useGitLensState.setState({ currentBlame: null });
      return;
    }
    cursorDisposable = activeEditor.onDidChangeCursorPosition(() => paintLineBlame());
    paintLineBlame();
  };

  attachEditor(activeCodeEditor());
  const unsub = useActiveEditor.subscribe(() => attachEditor(activeCodeEditor()));

  return () => {
    if (timer) clearTimeout(timer);
    unsub();
    cursorDisposable?.dispose();
    decorations?.clear();
    useGitLensState.setState({ currentBlame: null });
  };
}

/** Parses `git blame --line-porcelain -L <line>,<line>` output (including uncommitted lines). */
export function parseGitBlamePorcelain(stdout: string, line: number): BlameInfo | null {
  const lines = stdout.split(/\r?\n/);
  const header = lines[0]?.trim();
  if (!header) return null;
  const commit = header.split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{7,40}$/i.test(commit)) return null;

  const uncommitted = /^0+$/.test(commit);
  let author = uncommitted ? "Not Committed Yet" : "Unknown";
  let authorMail = "";
  let authorTime = 0;
  let summary = uncommitted ? "Uncommitted changes" : "";

  for (const raw of lines.slice(1)) {
    if (raw.startsWith("author ")) author = raw.slice(7).trim();
    else if (raw.startsWith("author-mail "))
      authorMail = raw.slice(12).trim().replace(/^<|>$/g, "");
    else if (raw.startsWith("author-time ")) authorTime = Number(raw.slice(12).trim()) || 0;
    else if (raw.startsWith("summary ")) summary = raw.slice(8).trim();
  }

  return {
    commit,
    shortCommit: commit.slice(0, 8),
    author,
    authorMail,
    authorTime,
    summary,
    line,
    uncommitted,
  };
}

/** Parses `git log --format=%H%x1f%h%x1f%an%x1f%cs%x1f%s` output. */
export function parseGitLog(stdout: string): CommitEntry[] {
  const entries: CommitEntry[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const [hash, shortHash, author, date, subject] = raw.split("\x1f");
    if (!hash || !shortHash) continue;
    entries.push({
      hash,
      shortHash,
      author: author ?? "",
      date: date ?? "",
      subject: subject ?? "",
    });
  }
  return entries;
}

/** Parses `git shortlog -sne HEAD` output. */
export function parseGitContributors(stdout: string): ContributorEntry[] {
  const list: ContributorEntry[] = [];
  const pattern = /^\s*(\d+)\s+(.+?)\s+<([^>]+)>$/;
  for (const raw of stdout.split(/\r?\n/)) {
    const m = pattern.exec(raw);
    if (!m) continue;
    list.push({
      commits: Number(m[1]),
      name: m[2]!.trim(),
      email: m[3]!.trim(),
    });
  }
  return list;
}

/** Parses `git stash list` output. */
export function parseGitStashes(stdout: string): StashEntry[] {
  const list: StashEntry[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const idx = raw.indexOf(":");
    if (idx <= 0) continue;
    list.push({
      ref: raw.slice(0, idx).trim(),
      message: raw.slice(idx + 1).trim(),
    });
  }
  return list;
}

const SAFE_GIT_ENV: Record<string, string> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
};

const SAFE_GIT_PREFIX = [
  "--no-pager",
  "--literal-pathspecs",
  "-c",
  "color.ui=false",
  "-c",
  "core.fsmonitor=false",
];

const SAFE_GIT_RANGE = /^[A-Za-z0-9._/~^:@{}-]{1,256}$/;
const SAFE_STASH_REF = /^stash@\{\d+\}$/;

/** Returns true only for safe Git ref/range strings (no options or whitespace). */
export function isSafeGitRange(range: string): boolean {
  return SAFE_GIT_RANGE.test(range) && !range.startsWith("-");
}

/** Returns true only for canonical `stash@{N}` references. */
export function isSafeStashRef(ref: string): boolean {
  return SAFE_STASH_REF.test(ref);
}

/** Truncates text to at most `maxBytes` UTF-8 bytes without splitting characters or surrogate pairs. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
  if (text.length * 3 <= maxBytes) return { text, truncated: false };
  const buffer = new Uint8Array(maxBytes);
  const { read } = new TextEncoder().encodeInto(text, buffer);
  if (read >= text.length) return { text, truncated: false };
  return { text: text.slice(0, read), truncated: true };
}

const inFlight = new Map<string, Promise<string>>();

/** Runs a read-only Git query with GitInsight's lock-free env, output cap, and in-flight dedup. */
async function runGit(root: string, args: string[], maxBytes = 65_536): Promise<string> {
  const key = `${root}\0${maxBytes}\0${args.join("\0")}`;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = (async () => {
    const out = await host.run({
      program: "git",
      args: [...SAFE_GIT_PREFIX, ...args],
      cwd: root,
      env: SAFE_GIT_ENV,
    });
    if (out.code !== 0) {
      throw new Error(out.stderr.trim() || `git ${args[0]} failed`);
    }
    const capped = truncateUtf8(out.stdout, maxBytes);
    if (capped.truncated) {
      return `${capped.text}\n\n… (output truncated at ${Math.round(maxBytes / 1024)} KiB)`;
    }
    return capped.text;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

const COMMAND_IDS = [
  "addon.gitlens.blameLine",
  "addon.gitlens.fileHistory",
  "addon.gitlens.lineHistory",
  "addon.gitlens.fileDiff",
  "addon.gitlens.commitGraph",
  "addon.gitlens.contributors",
  "addon.gitlens.compareBranches",
  "addon.gitlens.stashes",
] as const;

export function activateGitLensAddon() {
  if (registered) return;
  registered = true;
  const hasProject = () => projectRoot() !== null;

  registerCommand("addon.gitlens.blameLine", {
    category: "GitLens",
    title: "Blame Current Line",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      const path = activePath();
      const line = activeCodeEditor()?.getPosition()?.lineNumber;
      if (!root || !path || line === undefined || !isInside(path, root)) {
        inform("Open a file in the project and place the cursor on a line first.");
        return;
      }
      try {
        const rel = relativeTo(path, root);
        const stdout = await runGit(root, [
          "blame",
          "--line-porcelain",
          "-L",
          `${line},${line}`,
          "--",
          rel,
        ]);
        const info = parseGitBlamePorcelain(stdout, line);
        if (!info) {
          inform("No blame information available for this line.");
          return;
        }
        if (info.uncommitted) {
          inform(`Line ${line}: Uncommitted changes`);
          return;
        }
        const date = info.authorTime ? new Date(info.authorTime * 1000).toLocaleDateString() : "";
        inform(
          `Line ${line}: ${info.author}${date ? ` (${date})` : ""} · ${info.shortCommit} — ${info.summary}`,
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.fileDiff", {
    category: "GitLens",
    title: "Show File Diff vs HEAD",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      const path = activePath();
      if (!root || !path || !isInside(path, root)) {
        inform("Open a saved file in the project first.");
        return;
      }
      try {
        const rel = relativeTo(path, root);
        const diff = await runGit(
          root,
          ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", rel],
          262_144,
        );
        if (!diff.trim()) {
          inform(`No uncommitted diff against HEAD for ${rel}.`);
          return;
        }
        newUntitled(diff, "diff");
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.commitGraph", {
    category: "GitLens",
    title: "Show Commit Graph",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      if (!root) return;
      try {
        const graph = await runGit(root, ["log", "--graph", "-80", "--format=%h %d %s (%an)"]);
        if (!graph.trim()) {
          inform("No commits found in this repository.");
          return;
        }
        newUntitled(graph, "plaintext");
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.fileHistory", {
    category: "GitLens",
    title: "Show File History…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      const path = activePath();
      if (!root || !path || !isInside(path, root)) {
        inform("Open a file in the project first.");
        return;
      }
      try {
        const rel = relativeTo(path, root);
        const stdout = await runGit(root, [
          "log",
          "--follow",
          "-n",
          "50",
          "--format=%H%x1f%h%x1f%an%x1f%cs%x1f%s",
          "--",
          rel,
        ]);
        const commits = parseGitLog(stdout);
        if (commits.length === 0) {
          inform("No commit history found for this file.");
          return;
        }
        pick(
          `File history: ${rel}`,
          commits.map((c) => ({
            label: `${c.shortHash} ${c.subject}`,
            detail: `${c.author} · ${c.date}`,
            run: () => void copy(c.hash, "commit SHA"),
          })),
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.lineHistory", {
    category: "GitLens",
    title: "Show Line History…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      const path = activePath();
      const line = activeCodeEditor()?.getPosition()?.lineNumber;
      if (!root || !path || line === undefined || !isInside(path, root)) {
        inform("Open a file in the project and place the cursor on a line first.");
        return;
      }
      try {
        const rel = relativeTo(path, root);
        const stdout = await runGit(root, [
          "log",
          "-n",
          "25",
          "-s",
          "--format=%H%x1f%h%x1f%an%x1f%cs%x1f%s",
          `-L${line},${line}:${rel}`,
        ]);
        const commits = parseGitLog(stdout);
        if (commits.length === 0) {
          inform("No history found for this line.");
          return;
        }
        pick(
          `Line ${line} history: ${rel}`,
          commits.map((c) => ({
            label: `${c.shortHash} ${c.subject}`,
            detail: `${c.author} · ${c.date}`,
            run: () => void copy(c.hash, "commit SHA"),
          })),
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.contributors", {
    category: "GitLens",
    title: "Show Repository Contributors…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      if (!root) return;
      try {
        const stdout = await runGit(root, ["shortlog", "-sne", "HEAD"]);
        const contributors = parseGitContributors(stdout);
        if (contributors.length === 0) {
          inform("No contributors found.");
          return;
        }
        pick(
          "Repository contributors",
          contributors.map((c) => ({
            label: `${c.name} (${c.commits} commit${c.commits === 1 ? "" : "s"})`,
            detail: c.email,
            run: () => void copy(`${c.name} <${c.email}>`, "contributor"),
          })),
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.compareBranches", {
    category: "GitLens",
    title: "Compare References / Branches…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      if (!root) return;
      const range = await askText({
        title: "Compare Git range (base..head)",
        value: "main..HEAD",
        placeholder: "main..HEAD",
        action: "Compare",
      });
      const trimmed = range?.trim();
      if (!trimmed) return;
      if (!isSafeGitRange(trimmed)) {
        notify("Invalid Git range: must not start with '-' or contain unsafe characters.");
        return;
      }
      try {
        const stdout = await runGit(root, [
          "log",
          "-n",
          "50",
          "--format=%H%x1f%h%x1f%an%x1f%cs%x1f%s",
          trimmed,
          "--",
        ]);
        const commits = parseGitLog(stdout);
        if (commits.length === 0) {
          inform(`No commits in range ${trimmed}.`);
          return;
        }
        pick(
          `Commits in ${trimmed}`,
          commits.map((c) => ({
            label: `${c.shortHash} ${c.subject}`,
            detail: `${c.author} · ${c.date}`,
            run: () => void copy(c.hash, "commit SHA"),
          })),
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });

  registerCommand("addon.gitlens.stashes", {
    category: "GitLens",
    title: "Inspect Stashes…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      if (!root) return;
      try {
        const stdout = await runGit(root, ["stash", "list"]);
        const stashes = parseGitStashes(stdout);
        if (stashes.length === 0) {
          inform("No stashes found.");
          return;
        }
        pick(
          "Select a stash to apply",
          stashes.map((s) => ({
            label: s.ref,
            detail: s.message,
            run: async () => {
              if (!isSafeStashRef(s.ref)) {
                notify(`Refusing unsafe stash reference: ${s.ref}`);
                return;
              }
              try {
                await runGit(root, ["stash", "apply", s.ref]);
                inform(`Applied ${s.ref}.`);
              } catch (error) {
                notify(messageOf(error));
              }
            },
          })),
        );
      } catch (error) {
        notify(messageOf(error));
      }
    },
  });
  if (typeof window !== "undefined") {
    stopBlameWatcher = startInlineBlame();
  }
}

export function deactivateGitLensAddon() {
  if (!registered) return;
  registered = false;
  stopBlameWatcher?.();
  stopBlameWatcher = null;
  for (const id of COMMAND_IDS) forgetCommand(id);
}
