import { registerCommands } from "../commands/registry";
import { host, messageOf } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { ask, askText, pick } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { samePath } from "../utils/paths";
import { addWorktree, listWorktrees, removeWorktree } from "./worktrees";

const hasProject = () => projectRoot() !== null;

export function registerEnvironmentCommands() {
  registerCommands("Git", {
    "marrow.git.worktrees": {
      title: "Switch or Open Worktree…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        try {
          const worktrees = await listWorktrees(root);
          if (worktrees.length === 0) {
            inform("No Git worktrees found.");
            return;
          }
          pick(
            "Select a Git worktree to open in a new window",
            worktrees.map((wt) => ({
              id: wt.path,
              label: wt.branch ?? (wt.isDetached ? `Detached (${wt.head.slice(0, 8)})` : wt.path),
              detail: `${wt.path}${samePath(wt.path, root) ? " (current)" : ""}${
                wt.isLocked ? " · locked" : ""
              }`,
              run: () => {
                if (samePath(wt.path, root)) {
                  inform("Already open in this window.");
                  return;
                }
                void host.openWindow(wt.path, false);
              },
            })),
          );
        } catch (error) {
          notify(messageOf(error));
        }
      },
    },
    "marrow.git.addWorktree": {
      title: "Create Worktree…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        const targetPath = await askText({
          title: "Folder path for the new worktree",
          value: "",
          placeholder: "../my-feature-worktree",
          action: "Next",
        });
        if (!targetPath?.trim()) return;
        const branch = await askText({
          title: "Branch name for the worktree",
          value: "",
          placeholder: "feat/my-branch",
          action: "Create",
        });
        if (!branch?.trim()) return;
        try {
          await addWorktree(root, targetPath.trim(), branch.trim(), true);
          inform(`Created worktree for ${branch.trim()} at ${targetPath.trim()}.`);
        } catch (error) {
          notify(messageOf(error));
        }
      },
    },
    "marrow.git.removeWorktree": {
      title: "Remove Worktree…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        try {
          const worktrees = (await listWorktrees(root)).filter((wt) => !samePath(wt.path, root));
          if (worktrees.length === 0) {
            inform("No secondary worktrees to remove.");
            return;
          }
          pick(
            "Select a Git worktree to remove",
            worktrees.map((wt) => ({
              id: wt.path,
              label: wt.branch ?? wt.path,
              detail: wt.path,
              run: async () => {
                const choice = await ask(
                  `Remove worktree “${wt.branch ?? wt.path}”?`,
                  wt.path,
                  [
                    { id: "remove", label: "Remove" },
                    { id: "cancel", label: "Cancel" },
                  ],
                );
                if (choice !== "remove") return;
                try {
                  await removeWorktree(root, wt.path, false);
                  inform(`Removed worktree ${wt.path}.`);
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
    },
  });
}
