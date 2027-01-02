import { executeCommand, registerCommands } from "../commands/registry";
import { host, isHostError, messageOf } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { ask, askText, pick } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { copy } from "../utils/copy";
import { join, samePath } from "../utils/paths";
import {
  checkDatabaseQuery,
  displayEnvValue,
  parseEnvFile,
  removeEnvEntry,
  upsertEnvEntry,
} from "./projectEnv";
import { addWorktree, listWorktrees, removeWorktree } from "./worktrees";

const hasProject = () => projectRoot() !== null;

async function readEnvText(path: string): Promise<string> {
  try {
    return new TextDecoder().decode(await host.read(path));
  } catch (error) {
    if (isHostError(error) && error.code === "EntryNotFound") return "";
    throw error;
  }
}

async function writeEnvText(path: string, text: string): Promise<void> {
  await host.write(path, new TextEncoder().encode(text), { create: true, overwrite: true });
}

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

  registerCommands("Environment", {
    "marrow.env.inspect": {
      title: "Inspect Project .env…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        const envPath = join(root, ".env");
        try {
          const text = await readEnvText(envPath);
          const entries = parseEnvFile(text);
          if (entries.length === 0) {
            inform("No variables found in .env.");
            return;
          }
          pick(
            "Project .env (secrets masked)",
            entries.map((entry) => ({
              label: entry.key,
              detail: `${displayEnvValue(entry)}${entry.isSecret ? " · secret" : ""}`,
              run: () => {
                pick(entry.key, [
                  {
                    label: "Copy value",
                    detail: entry.isSecret ? "Confirms before copying a secret" : entry.value,
                    run: async () => {
                      if (entry.isSecret) {
                        const ok = await ask(
                          `Copy secret “${entry.key}” to the clipboard?`,
                          "Anyone with clipboard access can read it.",
                          [
                            { id: "copy", label: "Copy" },
                            { id: "cancel", label: "Cancel" },
                          ],
                        );
                        if (ok !== "copy") return;
                      }
                      await copy(entry.value, entry.key);
                      inform(`Copied ${entry.key}.`);
                    },
                  },
                  {
                    label: "Edit value…",
                    run: async () => {
                      const nextValue = await askText({
                        title: `New value for ${entry.key}`,
                        value: entry.isSecret ? "" : entry.value,
                        secret: entry.isSecret,
                        placeholder: entry.isSecret ? "Enter new secret value" : "Value",
                        action: "Save",
                      });
                      if (nextValue === undefined) return;
                      try {
                        const latest = await readEnvText(envPath);
                        await writeEnvText(envPath, upsertEnvEntry(latest, entry.key, nextValue));
                        inform(`Updated ${entry.key} in .env.`);
                      } catch (error) {
                        notify(messageOf(error));
                      }
                    },
                  },
                  {
                    label: "Remove key",
                    run: async () => {
                      const ok = await ask(
                        `Remove “${entry.key}” from .env?`,
                        "Other variables and comments stay untouched.",
                        [
                          { id: "remove", label: "Remove" },
                          { id: "cancel", label: "Cancel" },
                        ],
                      );
                      if (ok !== "remove") return;
                      try {
                        const latest = await readEnvText(envPath);
                        await writeEnvText(envPath, removeEnvEntry(latest, entry.key));
                        inform(`Removed ${entry.key} from .env.`);
                      } catch (error) {
                        notify(messageOf(error));
                      }
                    },
                  },
                  {
                    label: "Open .env",
                    run: () => void executeCommand("vscode.open", { path: envPath }),
                  },
                ]);
              },
            })),
          );
        } catch (error) {
          notify(messageOf(error));
        }
      },
    },
    "marrow.env.set": {
      title: "Set Project .env Variable…",
      enabled: hasProject,
      run: async () => {
        const root = projectRoot();
        if (!root) return;
        const key = await askText({
          title: "Environment variable name",
          value: "",
          placeholder: "API_URL",
          action: "Next",
        });
        if (!key?.trim()) return;
        const value = await askText({
          title: `Value for ${key.trim()}`,
          value: "",
          placeholder: "Value",
          action: "Save",
        });
        if (value === undefined) return;
        try {
          const envPath = join(root, ".env");
          const current = await readEnvText(envPath);
          await writeEnvText(envPath, upsertEnvEntry(current, key.trim(), value));
          inform(`Saved ${key.trim()} in .env.`);
        } catch (error) {
          notify(messageOf(error));
        }
      },
    },
    "marrow.database.checkQuery": {
      title: "Check SQL Query (Read-Only Guard)…",
      run: async () => {
        const sql = await askText({
          title: "SQL query to check",
          value: "",
          placeholder: "SELECT * FROM users LIMIT 10",
          action: "Check",
        });
        if (!sql?.trim()) return;
        const readOnly = checkDatabaseQuery(sql, "readOnly");
        if (readOnly.allowed) {
          inform("Read-only SQL query allowed.");
          return;
        }
        const choice = await ask(
          "Blocked in read-only mode",
          readOnly.reason ?? "Query may modify data.",
          [
            { id: "allow", label: "Allow write mode" },
            { id: "cancel", label: "Cancel" },
          ],
        );
        if (choice !== "allow") return;
        const writeCheck = checkDatabaseQuery(sql, "readWrite");
        if (writeCheck.allowed) inform("SQL query allowed with explicit write mode.");
        else notify(writeCheck.reason ?? "Query is not valid.");
      },
    },
  });
}
