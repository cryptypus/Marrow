import { open } from "@tauri-apps/plugin-dialog";
import { executeCommand, forgetCommand, registerCommand, runCommand } from "../commands/registry";
import { rebuildShortcuts } from "../commands/shortcuts";
import { host, messageOf } from "../host/bridge";
import { setPluginMenuGroup } from "../menus/registry";
import { useEditors } from "../stores/editors";
import { newUntitled } from "../stores/files";
import { confirmDone, inform, notify } from "../stores/notifications";
import { ask, askText, pick, showPluginPanel } from "../stores/overlay";
import { captureSelection, replaceSelection } from "./editor";
import {
  maxManifestBytes,
  parseAppearance,
  parseManifest,
  type PluginAppearance,
  type PluginManifest,
  type PluginSettingValue,
} from "./manifest";
import { runScript } from "./runScript";
import {
  appearanceKey,
  appearanceOverridePrefix,
  disabledKey,
  enabledManifests,
  pluginCommand,
  pluginHasAppearance,
  pluginSettingsValues,
  settingsPrefix,
  usePlugins,
} from "./store";

const prefix = "marrow.plugins.v1.";
const installed = new Map<string, PluginManifest>();

const STARTER_PLUGIN = `{
  "apiVersion": 2,
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "Custom commands, settings, and theme overrides for Marrow.",
  "author": "You",
  "commands": [
    {
      "id": "greet",
      "title": "Greet",
      "actions": [
        {
          "type": "script",
          "input": "prompt",
          "output": "message",
          "source": "(text, _lang, ctx) => (ctx.settings.greeting || 'Hello') + ', ' + (text || 'world')"
        }
      ]
    }
  ],
  "keybindings": [
    { "command": "greet", "key": "ctrl+alt+g", "mac": "cmd+alt+g" }
  ],
  "settings": [
    {
      "id": "greeting",
      "title": "Greeting prefix",
      "description": "Word shown before the entered name.",
      "type": "string",
      "default": "Hello"
    }
  ],
  "statusBar": [
    { "label": "Greet", "command": "greet" }
  ]
}
`;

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

function webviewCommand(plugin: string, view: string) {
  return `plugin.${plugin}.webview.${view}`;
}

function openWebviewTab(manifest: PluginManifest, viewId: string) {
  const view = manifest.webviews?.find((entry) => entry.id === viewId);
  if (!view) throw new Error("Plugin webview is unavailable.");
  useEditors.getState().open({
    type: "pluginWebview",
    pluginId: manifest.id,
    viewId: view.id,
    title: view.title,
  });
}

function readDisabled(): string[] {
  try {
    const raw = localStorage.getItem(disabledKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeDisabled(ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) localStorage.removeItem(disabledKey);
  else localStorage.setItem(disabledKey, JSON.stringify(unique));
  usePlugins.setState({ disabledIds: unique });
}

function readPluginSettings(id: string): Record<string, PluginSettingValue> {
  try {
    const raw = localStorage.getItem(settingsPrefix + id);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const result: Record<string, PluginSettingValue> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") result[k] = v;
    }
    return result;
  } catch {
    return {};
  }
}

function readAppearanceOverride(id: string): PluginAppearance | undefined {
  try {
    const raw = localStorage.getItem(appearanceOverridePrefix + id);
    if (!raw) return undefined;
    return parseAppearance(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function unregisterContributions(manifest: PluginManifest) {
  for (const command of manifest.commands) {
    forgetCommand(pluginCommand(manifest.id, command.id));
  }
  for (const panel of manifest.panels ?? []) {
    forgetCommand(panelCommand(manifest.id, panel.id));
  }
  for (const view of manifest.webviews ?? []) {
    forgetCommand(webviewCommand(manifest.id, view.id));
  }
}

function refresh(key: string) {
  const id = key.slice(prefix.length);
  const raw = localStorage.getItem(key);
  const manifest = raw === null ? undefined : parseManifest(raw);
  if (manifest && manifest.id !== id)
    throw new Error("Stored plugin ID does not match its manifest.");

  const previous = installed.get(id);
  if (previous) unregisterContributions(previous);
  installed.delete(id);

  const disabled = readDisabled();
  if (manifest) {
    installed.set(id, manifest);
    if (!disabled.includes(id)) registerContributions(manifest);
  }
  syncStore();
  rebuildShortcuts();
}

function syncStore() {
  const manifests = [...installed.values()].toSorted((a, b) => a.name.localeCompare(b.name));
  const settings: Record<string, Record<string, PluginSettingValue>> = {};
  const appearanceOverrides: Record<string, PluginAppearance> = {};
  for (const manifest of manifests) {
    settings[manifest.id] = readPluginSettings(manifest.id);
    const override = readAppearanceOverride(manifest.id);
    if (override) appearanceOverrides[manifest.id] = override;
  }
  usePlugins.setState({
    manifests,
    disabledIds: readDisabled(),
    settings,
    appearanceOverrides,
  });
}

function registerContributions(manifest: PluginManifest) {
  const { id } = manifest;
  const bindingsByCommand = new Map<
    string,
    { keys: string[]; mac: string[]; when: string | undefined }
  >();
  for (const kb of manifest.keybindings ?? []) {
    const entry = bindingsByCommand.get(kb.command) ?? { keys: [], mac: [], when: kb.when };
    entry.keys.push(kb.key);
    if (kb.mac) entry.mac.push(kb.mac);
    if (kb.when && !entry.when) entry.when = kb.when;
    bindingsByCommand.set(kb.command, entry);
  }

  for (const panel of manifest.panels ?? []) {
    registerCommand(panelCommand(id, panel.id), {
      category: manifest.name,
      title: panel.title,
      run: () => openPanel(manifest, panel.id),
    });
  }
  for (const view of manifest.webviews ?? []) {
    registerCommand(webviewCommand(id, view.id), {
      category: manifest.name,
      title: view.title,
      run: () => openWebviewTab(manifest, view.id),
    });
  }
  for (const command of manifest.commands) {
    const binding = bindingsByCommand.get(command.id);
    registerCommand(pluginCommand(id, command.id), {
      category: manifest.name,
      title: command.title,
      ...(binding?.keys.length ? { keys: binding.keys } : {}),
      ...(binding?.mac.length ? { mac: binding.mac } : {}),
      ...(binding?.when ? { when: binding.when } : {}),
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
            case "openWebview":
              openWebviewTab(manifest, action.webview);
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
                settings: pluginSettingsValues(manifest),
                pluginId: id,
              });
              if (writable && target) {
                if (installed.get(id) !== manifest)
                  throw new Error("The plugin changed while its script was running.");
                await replaceSelection(target, id, command.title, output);
              } else if (action.output === "setAppearance") {
                const parsed = parseAppearance(JSON.parse(output));
                localStorage.setItem(appearanceOverridePrefix + id, JSON.stringify(parsed));
                syncStore();
                selectAppearance(id);
                confirmDone(`Updated appearance for ${manifest.name}`);
              } else if (output) {
                inform(output.slice(0, 4000));
              }
              break;
            }
          }
        }
      },
    });
  }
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
  if (data.length > maxManifestBytes) throw new Error("A plugin manifest can be at most 256 KiB.");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const manifest = parseManifest(source);
  const key = prefix + manifest.id;
  const verb = localStorage.getItem(key) === null ? "Install" : "Replace";
  const hasCode =
    manifest.commands.some(({ actions }) =>
      actions.some(({ type }) => type === "script" || type === "insertText"),
    ) ||
    (manifest.webviews?.length ?? 0) > 0 ||
    (manifest.sidebarViews?.length ?? 0) > 0;
  if (
    (await ask(
      `${verb} ${manifest.name}?`,
      `${manifest.id} contributes ${manifest.commands.length} commands and ${manifest.panels?.length ?? 0} panels.${
        hasCode ? " It can run sandboxed JavaScript, render custom HTML views, or edit selected text." : ""
      }`,
      [
        { id: "install", label: verb, primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    )) !== "install"
  )
    return;
  localStorage.setItem(key, source);
  // Installing or replacing a plugin enables it automatically.
  const disabled = readDisabled().filter((entry) => entry !== manifest.id);
  writeDisabled(disabled);
  refresh(key);
  notify(`Installed ${manifest.name}.`);
}

async function remove(id: string) {
  const manifest = installed.get(id);
  if (!manifest) return;
  if (
    (await ask(
      `Remove ${manifest.name}?`,
      "Its commands and settings will be removed from Marrow.",
      [
        { id: "remove", label: "Remove", primary: true },
        { id: "cancel", label: "Cancel" },
      ],
    )) !== "remove"
  )
    return;
  localStorage.removeItem(prefix + id);
  localStorage.removeItem(settingsPrefix + id);
  localStorage.removeItem(appearanceOverridePrefix + id);
  writeDisabled(readDisabled().filter((entry) => entry !== id));
  refresh(prefix + id);
  if (usePlugins.getState().appearanceId === id) selectAppearance(null);
  notify(`Removed ${manifest.name}.`);
}

function setEnabled(id: string, enabled: boolean) {
  const manifest = installed.get(id);
  if (!manifest) return;
  const current = readDisabled();
  const isDisabled = current.includes(id);
  if (enabled && !isDisabled) return;
  if (!enabled && isDisabled) return;
  if (enabled) {
    writeDisabled(current.filter((entry) => entry !== id));
    registerContributions(manifest);
    confirmDone(`Enabled ${manifest.name}`);
  } else {
    writeDisabled([...current, id]);
    unregisterContributions(manifest);
    confirmDone(`Disabled ${manifest.name}`);
  }
  rebuildShortcuts();
}

export function setPluginSetting(id: string, key: string, value: PluginSettingValue) {
  const manifest = installed.get(id);
  if (!manifest) return;
  const schema = manifest.settings?.find((entry) => entry.id === key);
  if (!schema) return;
  if (typeof value !== typeof schema.default) return;
  if (typeof value === "number" && !Number.isFinite(value)) return;
  if (typeof value === "string" && value.length > 4096) return;
  if (schema.type === "select" && (!schema.options || !schema.options.includes(String(value)))) {
    return;
  }
  if (schema.type === "color" && (typeof value !== "string" || !/^#[\da-f]{3,8}$/i.test(value))) {
    return;
  }
  const current = readPluginSettings(id);
  current[key] = value;
  localStorage.setItem(settingsPrefix + id, JSON.stringify(current));
  syncStore();
}

export function setPluginAppearanceOverride(id: string, appearance: PluginAppearance) {
  if (!installed.has(id)) return;
  localStorage.setItem(appearanceOverridePrefix + id, JSON.stringify(appearance));
  syncStore();
  selectAppearance(id);
}

export function resetPluginSettings(id: string) {
  const manifest = installed.get(id);
  if (!manifest) return;
  localStorage.removeItem(settingsPrefix + id);
  localStorage.removeItem(appearanceOverridePrefix + id);
  syncStore();
  confirmDone(`Reset settings for ${manifest.name}`);
}

export function pluginManifestSource(id: string): string | null {
  return localStorage.getItem(prefix + id);
}

function selectAppearance(id: string | null) {
  if (id === null) localStorage.removeItem(appearanceKey);
  else {
    const manifest = installed.get(id);
    if (!manifest || !pluginHasAppearance(manifest))
      throw new Error("This plugin appearance is unavailable.");
    if (readDisabled().includes(id)) throw new Error("Enable this plugin before using its theme.");
    localStorage.setItem(appearanceKey, id);
  }
  usePlugins.setState({ appearanceId: id });
}

export function registerPluginCommands() {
  registerCommand("marrow.plugins.install", {
    category: "Plugins",
    title: "Install from File…",
    run: install,
  });
  registerCommand("marrow.plugins.create", {
    category: "Plugins",
    title: "Create New Plugin…",
    run: () => newUntitled(STARTER_PLUGIN, "json"),
  });
  registerCommand("marrow.plugins.open", {
    category: "Plugins",
    title: "Open Plugin Details",
    hidden: true,
    run: ({ id }) => {
      if (!installed.has(id)) return;
      useEditors.getState().open({ type: "plugin", id });
    },
  });
  registerCommand("marrow.plugins.enable", {
    category: "Plugins",
    title: "Enable Plugin",
    hidden: true,
    run: ({ id }) => setEnabled(id, true),
  });
  registerCommand("marrow.plugins.disable", {
    category: "Plugins",
    title: "Disable Plugin",
    hidden: true,
    run: ({ id }) => setEnabled(id, false),
  });
  registerCommand("marrow.plugins.editSource", {
    category: "Plugins",
    title: "Open Plugin Manifest JSON",
    hidden: true,
    run: ({ id }) => {
      const source = pluginManifestSource(id);
      if (source !== null) newUntitled(source, "json");
    },
  });
  registerCommand("marrow.plugins.resetSettings", {
    category: "Plugins",
    title: "Reset Plugin Settings",
    hidden: true,
    run: ({ id }) => resetPluginSettings(id),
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
        ...enabledManifests()
          .filter(pluginHasAppearance)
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
        enabledManifests().flatMap((manifest) =>
          (manifest[place] ?? []).map(({ label, command }) => ({
            label,
            detail: manifest.name,
            run: () => runCommand(pluginCommand(manifest.id, command)),
          })),
        ),
      ),
  });
  setPluginMenuGroup((place) => {
    if (place !== "editor") return [];
    return enabledManifests().flatMap((manifest) =>
      (manifest.menus?.editor ?? []).map((entry) => ({
        command: pluginCommand(manifest.id, entry.command),
        ...(entry.label ? { label: entry.label } : {}),
        submenu: manifest.name,
      })),
    );
  });
  if (typeof window === "undefined") return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) restore(key);
    }
    usePlugins.setState({
      appearanceId: localStorage.getItem(appearanceKey),
      disabledIds: readDisabled(),
    });
  } catch (error) {
    notify(`Could not read installed plugins. ${messageOf(error)}`);
  }
  window.addEventListener("storage", (event) => {
    if (event.key?.startsWith(prefix)) restore(event.key);
    if (
      event.key === disabledKey ||
      event.key?.startsWith(settingsPrefix) ||
      event.key?.startsWith(appearanceOverridePrefix)
    ) {
      for (const id of installed.keys()) restore(prefix + id);
    }
    if (event.key === appearanceKey || event.key === null) {
      usePlugins.setState({ appearanceId: localStorage.getItem(appearanceKey) });
    }
    if (event.key === null) {
      for (const id of installed.keys()) restore(prefix + id);
    }
  });
}
