import { discard, stage, unstage } from "../git/actions";
import { branchAt, revertCommit, showCommit, undoLast } from "../git/log";
import { openChange } from "../git/openChange";
import { pathInProject } from "../git/store";
import { openFile } from "../stores/files";
import { revealInExplorer } from "../stores/tree";
import { copy } from "../utils/copy";
import { defineMenu } from "./registry";

export function defineGitMenus() {
  defineMenu(
    "git.change",
    [
      {
        command: "marrow.git.openChange",
        label: "Open changes",
        run: ({ changes: [first] }) => first && openChange(first, true),
      },
      {
        command: "marrow.git.openFile",
        label: "Open file",
        when: ({ changes: [first] }) => first?.kind !== "deleted",
        run: ({ changes: [first] }) => first && openFile(pathInProject(first)),
      },
    ],
    [
      {
        command: "marrow.git.stage",
        label: "Stage",
        when: ({ changes }) => changes.some(({ staged }) => !staged),
        run: ({ changes }) => stage(changes.filter(({ staged }) => !staged)),
      },
      {
        command: "marrow.git.unstage",
        label: "Unstage",
        when: ({ changes }) => changes.some(({ staged }) => staged),
        run: ({ changes }) => unstage(changes.filter(({ staged }) => staged)),
      },
      {
        command: "marrow.git.discard",
        label: "Discard changes…",
        when: ({ changes }) => changes.some(({ staged }) => !staged),
        run: ({ changes }) => discard(changes.filter(({ staged }) => !staged)),
      },
    ],
    [
      {
        command: "marrow.files.copyPath",
        label: "Copy path",
        with: ({ changes }) => ({ paths: changes.map(pathInProject) }),
      },
      {
        command: "marrow.git.showInExplorer",
        label: "Show in explorer",
        when: ({ changes: [first] }) => first?.kind !== "deleted",
        run: ({ changes: [first] }) => first && revealInExplorer(pathInProject(first)),
      },
    ],
  );
  defineMenu(
    "git.commit",
    [{ command: "marrow.git.showCommit", label: "Show what it changed", run: showCommit }],
    [
      {
        command: "marrow.git.undoLast",
        label: "Undo it, and keep its changes",
        when: ({ isLast }) => isLast,
        // Others may have it already, and would get it back with the next pull.
        unless: ({ isPushed }) => (isPushed ? "it is pushed" : undefined),
        run: undoLast,
      },
      { command: "marrow.git.revert", label: "Take it back with a new commit…", run: revertCommit },
      { command: "marrow.git.branchAt", label: "New branch here…", run: branchAt },
    ],
    [
      {
        command: "marrow.git.copyHash",
        label: "Copy its number",
        run: ({ hash }) => copy(hash, "number of the commit"),
      },
      {
        command: "marrow.git.copyMessage",
        label: "Copy its message",
        run: ({ title }) => copy(title, "message"),
      },
    ],
  );
  defineMenu(
    "git.branch",
    [
      { command: "git.checkout", label: "Switch branch…" },
      { command: "git.branch", label: "New branch…" },
    ],
    [
      { command: "git.sync", label: "Pull and push" },
      { command: "git.pull" },
      { command: "git.push" },
      { command: "git.fetch" },
    ],
    [
      {
        command: "marrow.git.copyBranch",
        label: "Copy its name",
        when: ({ branch }) => branch !== undefined,
        run: ({ branch }) => copy(branch!, "name"),
      },
    ],
  );
}
