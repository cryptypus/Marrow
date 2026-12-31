import { ArrowDownUp, Check, Ellipsis, Minus, Plus, Power, RotateCcw } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { keysLabel } from "../commands/keys";
import { IconButton } from "../components/IconButton";
import type { MenuEntry } from "../components/Menu";
import type { ViewProps } from "../components/Sidebar";
import { Tree, type TreeRow, useTreeSelection } from "../components/Tree";
import { run } from "../stores/notifications";
import { pick } from "../stores/overlay";
import { isMac } from "../stores/project";
import { useSetting } from "../stores/settings";
import { fileIcon } from "../utils/fileIcons";
import { baseName } from "../utils/paths";
import { menuFor } from "../menus/registry";
import { commit, discard, stage, unstage } from "./actions";
import type { Change } from "./parse";
import { useMessage } from "./message";
import { openChange } from "./openChange";
import { Commits } from "./Commits";
import { changeTone, LETTERS, useGit } from "./store";

export function commitMessage(amend = false) {
  run(async () => {
    if (await commit(useMessage.getState().message, { amend })) {
      useMessage.setState({ message: "" });
    }
  });
}

/** Changes of the project, and what to do with them. */
export function GitView({ tools }: ViewProps) {
  const ready = useGit(({ availability, status }) => availability === "ready" && Boolean(status));
  const on = useSetting("git.enabled");
  return (
    <>
      {tools &&
        createPortal(
          <>
            {ready && (
              <>
                <IconButton label="Commit" icon={Check} onClick={() => commitMessage()} />
                <IconButton label="Pull and push" icon={ArrowDownUp} command="git.sync" />
                <IconButton label="More" icon={Ellipsis} onClick={more} />
              </>
            )}
            <IconButton
              label={on ? "Turn source control off" : "Turn source control on"}
              icon={Power}
              command="marrow.git.toggle"
            />
          </>,
          tools,
        )}
      <Content />
    </>
  );
}

function Content() {
  const { availability, status } = useGit();
  if (availability === "unknown") return null;
  if (availability === "off") {
    return (
      <Note>
        <p>Source control is off.</p>
        <button
          type="button"
          data-autofocus
          className="button button-primary w-full text-primary"
          onClick={() => runCommand("marrow.git.toggle")}
        >
          Turn on
        </button>
      </Note>
    );
  }
  if (availability === "missing") {
    return (
      <Note>
        <p>Git is not installed, or not where programs are looked for.</p>
        <p>Get it from git-scm.com, then restart Marrow.</p>
      </Note>
    );
  }
  if (availability === "noRepository" || !status) return <NoRepository />;
  return (
    <>
      <Commit />
      <Changes changes={status.changes} />
      <Commits />
    </>
  );
}

const MORE = [
  ["Pull", "git.pull"],
  ["Push", "git.push"],
  ["Fetch", "git.fetch"],
  ["Switch branch", "git.checkout"],
  ["New branch", "git.branch"],
  ["Change the last commit", "git.commitAmend"],
  ["Stage all changes", "git.stageAll"],
  ["Unstage all changes", "git.unstageAll"],
  ["Discard all changes", "git.cleanAll"],
] as const;

const more = () =>
  pick(
    "What to do",
    MORE.map(([label, id]) => ({ label, run: () => runCommand(id) })),
  );

const Note = ({ children }: { children: ReactNode }) => (
  <div className="space-y-2 px-5 pt-1 text-secondary">{children}</div>
);

function NoRepository() {
  return (
    <Note>
      <p>This folder is not in a Git repository.</p>
      <button
        type="button"
        data-autofocus
        className="button button-primary w-full text-primary"
        onClick={() => runCommand("git.init")}
      >
        Make a repository
      </button>
      <button
        type="button"
        className="button w-full text-primary"
        onClick={() => runCommand("git.clone")}
      >
        Clone a repository
      </button>
    </Note>
  );
}

function Commit() {
  const message = useMessage((state) => state.message);
  const working = useGit((state) => state.busy);
  const keys = keysLabel(isMac() ? "cmd+enter" : "ctrl+enter", isMac());
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    commitMessage();
  };
  return (
    <div className="flex-none space-y-1.5 px-3 pb-2">
      <textarea
        aria-label="Commit message"
        data-autofocus
        placeholder={`Message (${keys} to commit)`}
        rows={Math.min(8, Math.max(1, message.split("\n").length))}
        className="field block h-auto min-h-7 w-full resize-none bg-editor py-[3px]"
        value={message}
        onChange={(event) => useMessage.setState({ message: event.target.value })}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="button button-primary w-full"
        disabled={working !== undefined}
        onClick={() => commitMessage()}
      >
        {working ? `${working}…` : "Commit"}
      </button>
    </div>
  );
}

const SECTIONS = [
  { id: "conflicts", title: "Conflicts", holds: ({ kind }: Change) => kind === "conflict" },
  { id: "staged", title: "Staged changes", holds: ({ staged }: Change) => staged },
  {
    id: "changes",
    title: "Changes",
    holds: ({ staged, kind }: Change) => !staged && kind !== "conflict",
  },
] as const;

function Changes({ changes }: { changes: Change[] }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const selection = useTreeSelection();
  const { rows, byId } = useMemo(() => {
    const all: TreeRow[] = [];
    const found = new Map<string, Change[]>();
    for (const { id, title, holds } of SECTIONS) {
      const inside = changes.filter(holds);
      if (inside.length === 0 && id !== "changes") continue;
      const staged = id === "staged";
      found.set(id, inside);
      all.push({
        id,
        depth: 0,
        label: title,
        heading: true,
        expanded: !closed.has(id),
        badge: String(inside.length),
        actions: staged
          ? [{ label: "Unstage all", icon: Minus, run: () => run(() => unstage(inside)) }]
          : [
              { label: "Discard all", icon: RotateCcw, run: () => run(() => discard(inside)) },
              { label: "Stage all", icon: Plus, run: () => run(() => stage(inside)) },
            ],
      });
      if (closed.has(id)) continue;
      for (const change of inside.toSorted((a, b) => a.path.localeCompare(b.path))) {
        const { path, kind } = change;
        const row = `${id}:${path}`;
        const icon = fileIcon(path);
        found.set(row, [change]);
        all.push({
          id: row,
          depth: 1,
          label: baseName(path),
          detail: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
          icon,
          tone: changeTone(kind),
          struck: kind === "deleted",
          badge: LETTERS[kind],
          title: `${path}, ${kind}`,
          actions: staged
            ? [{ label: "Unstage", icon: Minus, run: () => run(() => unstage([change])) }]
            : [
                { label: "Discard", icon: RotateCcw, run: () => run(() => discard([change])) },
                { label: "Stage", icon: Plus, run: () => run(() => stage([change])) },
              ],
        });
      }
    }
    return { rows: all, byId: found };
  }, [changes, closed]);

  const toggle = ({ id }: TreeRow) =>
    setClosed((old) =>
      old.has(id) ? new Set([...old].filter((one) => one !== id)) : new Set([...old, id]),
    );

  const menu = (row: TreeRow | undefined): MenuEntry[] => {
    if (!row) return [];
    const chosen = selection.selected.includes(row.id) ? selection.selected : [row.id];
    const marked = [...new Set(chosen.flatMap((id) => byId.get(id) ?? []))];
    return marked.length === 0 ? [] : menuFor("git.change", { changes: marked });
  };

  if (changes.length === 0) return <p className="px-5 text-secondary">No changes</p>;
  return (
    <Tree
      label="Changes"
      rows={rows}
      {...selection}
      onOpen={(row, keep) => {
        const [change] = byId.get(row.id) ?? [];
        if (change) openChange(change, keep);
      }}
      onToggle={toggle}
      menu={menu}
    />
  );
}
