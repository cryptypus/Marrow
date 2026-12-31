import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Tree, type TreeRow, useTreeSelection } from "../components/Tree";
import { menuFor } from "../menus/registry";
import { run } from "../stores/notifications";
import { readCommits, showCommit, useCommits } from "./log";
import { useGit } from "./store";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The last commits. They are read only while they are shown. */
export function Commits() {
  const [isOpen, setOpen] = useState(false);
  const commits = useCommits((state) => state.commits);
  const revision = useGit((state) => state.revision);
  const selection = useTreeSelection();
  useEffect(() => {
    if (isOpen) readCommits().catch(() => useCommits.setState({ commits: [] }));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Git has news
  }, [isOpen, revision]);
  const rows = useMemo(
    () =>
      commits.map(({ hash, title, author, at, refs, isPushed }): TreeRow => ({
        id: hash,
        depth: 0,
        label: title,
        detail: refs.join(", "),
        badge: isPushed ? "" : "↑",
        title: `${title}\n${author}, ${day.format(at)}\n${hash.slice(0, 10)}${isPushed ? "" : "\nNot pushed yet"}`,
      })),
    [commits],
  );
  const commitOf = (row: TreeRow | undefined) => commits.find(({ hash }) => hash === row?.id);
  const Icon = isOpen ? ChevronDown : ChevronRight;
  return (
    <section
      data-part="git"
      aria-label="Commits"
      className={`flex flex-none flex-col border-t border-border ${isOpen ? "h-2/5" : ""}`}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        className="flex h-7 flex-none items-center gap-1 px-2 text-left text-secondary hover:text-primary"
        onClick={() => setOpen(!isOpen)}
      >
        <Icon size={14} />
        Commits
      </button>
      {isOpen && commits.length > 0 && (
        <Tree
          label="Commits"
          rows={rows}
          {...selection}
          onOpen={(row, keep) => {
            const commit = commitOf(row);
            if (commit && keep) run(() => showCommit(commit));
          }}
          onToggle={() => undefined}
          menu={(row) => {
            const commit = commitOf(row);
            return commit ? menuFor("git.commit", commit) : [];
          }}
        />
      )}
    </section>
  );
}
