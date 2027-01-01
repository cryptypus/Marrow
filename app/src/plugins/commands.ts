import { open } from "@tauri-apps/plugin-dialog";
import { executeCommand, forgetCommand, registerCommand, runCommand } from "../commands/registry";
import { host, messageOf } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { ask, askText, pick, showPluginPanel } from "../stores/overlay";
import { captureSelection, replaceSelection } from "./editor";
import { maxManifestBytes, parseManifest, type PluginManifest } from "./manifest";
import { runScript } from "./runScript";
import { appearanceKey, pluginCommand, usePlugins } from "./store";

const prefix = "marrow.plugins.v1.";
const installed = new Map<string, PluginManifest>();

async function openPanel(manifest: PluginManifest, id: string) {
  const panel = manifest.panels?.find((entry) => entry.id === id);
  if (!panel) throw new Error("Plugin panel is unavailable.");
  const next = await showPluginPanel(
    panel.title,
    panel.text,
    panel.buttons.map(({ label }) => label),
  );
  const button = next === undefined ? undefined : panel.buttons[next];
  if (button) await executeCommand(pluginCommand(manifest.id, button.command));
}

function panelCommand(plugin: string, panel: string) {
  return `plugin.${plugin}.panel.${panel}`;
}

function refresh(key: string) {
  const id = key.slice(prefix.length);
  const raw = localStorage.getItem(key);
  const manifest = raw === null ? undefined : parseManifest(raw);
  if (manifest && manifest.id !== id)
    throw new Error("Stored plugin ID does not match its manifest.");

  const previous = installed.get(id);
  for (const command of previous?.commands ?? []) {
    forgetCommand(pluginCommand(id, command.id));
  }
  for (const panel of previous?.panels ?? []) forgetCommand(panelCommand(id, panel.id));
  installed.delete(id);
  if (manifest) registerContributions(manifest);
  usePlugins.setState({ manifests: [...installed.values()] });
}

function registerContributions(manifest: PluginManifest) {
  const { id } = manifest;
  for (const panel of manifest.panels ?? []) {
    registerCommand(panelCommand(id, panel.id), {
      category: manifest.name,
      title: panel.title,
      run: () => openPanel(manifest, panel.id),
    });
  }
  for (const command of manifest.commands) {
    registerCommand(pluginCommand(id, command.id), {
      category: manifest.name,
      title: command.title,
      run: async () => {
        for (const action of command.actions) {
          if (installed.get(id) !== manifest)
            throw new Error("The plugin changed while the command was running.");
          switch (action.type) {
            case "openBrowser":
              await executeCommand(
                "marrow.browser.new",
                action.url ? { url: action.url } : undefined,
              );
              break;
            case "findInFiles":
              await executeCommand("workbench.action.findInFiles", { query: action.query });
              break;
            case "openSettings":
              await executeCommand(
                "workbench.action.openSettings",
                action.search ? { search: action.search } : undefined,
              );
              break;
            case "toggleSidebar":
              await executeCommand("workbench.action.toggleSidebarVisibility");
              break;
            case "openPanel":
              await openPanel(manifest, action.panel);
              break;
            case "insertText":
              await replaceSelection(captureSelection(true), id, command.title, action.text);
              break;
            case "script": {
              const writable = action.output === "replaceSelection";
              const target =
                writable || action.input === "selection" ? captureSelection(writable) : undefined;
              const input =
                action.input === "prompt"
                  ? await askText({ title: command.title, value: "", action: "Run" })
                  : action.input === "selection" && target
                    ? target.model.getValueInRange(target.range)
                    : "";
              if (input === undefined) return;
              const output = await runScript({
                source: action.source,
                input,
                language: target?.model.getLanguageId() ?? "",
              });
              if (writable && target) {
                if (installed.get(id) !== manifest)
                  throw new Error("The plugin changed while its script was running.");
                await replaceSelection(target, id, command.title, output);
              } else if (output) inform(output.slice(0, 4000));
              break;
            }
          }
        }
      },
    });
  }
  installed.set(id, manifest);
}

function restore(key: string) {
  try {
    refresh(key);
  } catch (error) {
    notify(`Could not load plugin ${key.slice(prefix.length)}. ${messageOf(error)}`);
  }
}

async function install() {
  const path = await open({
    multiple: false,
    filters: [{ name: "Plugin manifest", extensions: ["json"] }],
  });
  if (!path) return;
  const data = await host.readPart(path, 0, maxManifestBytes + 1);
  if (data.length > maxManifestBytes) throw new Error("A plugin manifest can be at most 64 KiB.");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const manifest = parseManifest(source);
  const key = prefix + manifest.id;
  const verb = localStorage.getItem(key) === null ? "Install" : "Replace";
  if (
    (await ask(
      `${verb} ${manifest.name}?`,
      `${manifest.id} contributes ${manifest.commands.length} commands and ${manifest.panels?.length ?? 0} panels.${
        manifest.commands.some(({ actions }) =>
          actions.some(({ type }) => type === "script" || type === "insertText"),
        )
          ? " Its commands can run sandboxed JavaScript or edit selected text."
          : ""
      }`,
      [
        { id: "install", label: verb, primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    )) !== "install"
  )
    return;
  localStorage.setItem(key, source);
  refresh(key);
  notify(`Installed ${manifest.name}.`);
}

async function remove(id: string) {
  const manifest = installed.get(id);
  if (!manifest) return;
  if (
    (await ask(
      `Remove ${manifest.name}?`,
      "Its commands will be removed from the Command Palette.",
      [
        { id: "remove", label: "Remove", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    )) !== "remove"
  )
    return;
  localStorage.removeItem(prefix + id);
  refresh(prefix + id);
  if (usePlugins.getState().appearanceId === id) selectAppearance(null);
  notify(`Removed ${manifest.name}.`);
}

function selectAppearance(id: string | null) {
  if (id === null) localStorage.removeItem(appearanceKey);
  else {
    if (!installed.get(id)?.appearance) throw new Error("This plugin appearance is unavailable.");
    localStorage.setItem(appearanceKey, id);
  }
  usePlugins.setState({ appearanceId: id });
}

export function registerPluginCommands() {
  registerCommand("marrow.plugins.install", {
    category: "Plugins",
    title: "Install from File",
    run: install,
  });
  registerCommand("marrow.plugins.remove", {
    category: "Plugins",
    title: "Remove Plugin",
    hidden: true,
    run: ({ id }) => remove(id),
  });
  registerCommand("marrow.plugins.manage", {
    category: "Plugins",
    title: "Manage Installed Plugins",
    run: () => {
      if (!installed.size) {
        notify("No plugins installed.");
        return;
      }
      pick(
        "Select a plugin to remove",
        [...installed.values()].map(({ id, name }) => ({
          label: name,
          detail: id,
          run: () => runCommand("marrow.plugins.remove", { id }),
        })),
      );
    },
  });
  registerCommand("marrow.plugins.applyAppearance", {
    title: "Apply Plugin Appearance",
    hidden: true,
    run: ({ id }) => selectAppearance(id),
  });
  registerCommand("marrow.plugins.appearance", {
    category: "Plugins",
    title: "Choose Appearance",
    run: () =>
      pick("Choose an appearance", [
        {
          label: "Use Marrow settings",
          run: () => runCommand("marrow.plugins.applyAppearance", { id: null }),
        },
        ...[...installed.values()]
          .filter(({ appearance }) => appearance)
          .map(({ id, name }) => ({
            label: name,
            detail: id,
            run: () => runCommand("marrow.plugins.applyAppearance", { id }),
          })),
      ]),
  });
  registerCommand("marrow.plugins.buttons", {
    title: "Show Plugin Buttons",
    hidden: true,
    run: ({ place }) =>
      pick(
        "Choose a plugin button",
        [...installed.values()].flatMap((manifest) =>
          (manifest[place] ?? []).map(({ label, command }) => ({
            label,
            detail: manifest.name,
            run: () => runCommand(pluginCommand(manifest.id, command)),
          })),
        ),
      ),
  });
  if (typeof window === "undefined") return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) restore(key);
    }
    usePlugins.setState({ appearanceId: localStorage.getItem(appearanceKey) });
  } catch (error) {
    notify(`Could not read installed plugins. ${messageOf(error)}`);
  }
  window.addEventListener("storage", (event) => {
    if (event.key?.startsWith(prefix)) restore(event.key);
    if (event.key === appearanceKey || event.key === null) {
      usePlugins.setState({ appearanceId: localStorage.getItem(appearanceKey) });
    }
    if (event.key === null) {
      for (const id of installed.keys()) restore(prefix + id);
    }
  });
}
