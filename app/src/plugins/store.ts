import { create } from "zustand";
import {
  isValidHexColor,
  themeColors,
  type PluginAppearance,
  type PluginManifest,
  type PluginSettingValue,
  type ThemeColor,
} from "./manifest";

export const appearanceKey = "marrow.pluginAppearance";
export const disabledKey = "marrow.plugins.disabled";
export const settingsPrefix = "marrow.plugins.settings.";
export const appearanceOverridePrefix = "marrow.plugins.appearanceOverride.";

export interface PluginState {
  manifests: PluginManifest[];
  disabledIds: string[];
  appearanceId: string | null;
  settings: Record<string, Record<string, PluginSettingValue>>;
  appearanceOverrides: Record<string, PluginAppearance>;
}

export const usePlugins = create<PluginState>()(() => ({
  manifests: [],
  disabledIds: [],
  appearanceId: null,
  settings: {},
  appearanceOverrides: {},
}));

export function isPluginEnabled(id: string, state = usePlugins.getState()): boolean {
  return !state.disabledIds.includes(id);
}

export function enabledManifests(state = usePlugins.getState()): PluginManifest[] {
  return state.manifests.filter(({ id }) => !state.disabledIds.includes(id));
}

export function pluginSettingsValues(
  manifest: PluginManifest,
  state = usePlugins.getState(),
): Record<string, PluginSettingValue> {
  const saved = state.settings[manifest.id] ?? {};
  const resolved: Record<string, PluginSettingValue> = {};
  for (const schema of manifest.settings ?? []) {
    const value = saved[schema.id];
    if (value !== undefined && typeof value === typeof schema.default) resolved[schema.id] = value;
    else resolved[schema.id] = schema.default;
  }
  return resolved;
}

/**
 * Effective appearance of the currently active appearance plugin, merging:
 * 1) manifest.appearance
 * 2) runtime appearance override (from a `setAppearance` script)
 * 3) any `color` settings bound to a `themeColor`
 */
export function pluginAppearance(state = usePlugins.getState()): PluginAppearance | undefined {
  if (!state.appearanceId || state.disabledIds.includes(state.appearanceId)) return undefined;
  const manifest = state.manifests.find(({ id }) => id === state.appearanceId);
  if (!manifest) return undefined;
  const base = manifest.appearance;
  const override = state.appearanceOverrides[manifest.id];
  const colorSettings = (manifest.settings ?? []).filter(
    (setting): setting is typeof setting & { themeColor: ThemeColor } =>
      setting.type === "color" && setting.themeColor !== undefined,
  );
  if (!base && !override && colorSettings.length === 0) return undefined;

  const colors: Partial<Record<ThemeColor, string>> = {
    ...base?.colors,
    ...override?.colors,
  };
  if (colorSettings.length > 0) {
    const values = pluginSettingsValues(manifest, state);
    for (const setting of colorSettings) {
      const value = values[setting.id];
      if (typeof value === "string" && isValidHexColor(value, true)) {
        colors[setting.themeColor] = value;
      }
    }
  }
  return {
    ...base,
    ...override,
    colors,
    syntax: { ...base?.syntax, ...override?.syntax },
  };
}

export function pluginHasAppearance(manifest: PluginManifest): boolean {
  return Boolean(
    manifest.appearance ||
      manifest.settings?.some((s) => s.type === "color" && s.themeColor !== undefined),
  );
}

export function paintPluginAppearance() {
  const appearance = pluginAppearance();
  const style = document.documentElement.style;
  for (const name of themeColors) {
    const color = appearance?.colors?.[name];
    if (color) style.setProperty(`--${name}`, color);
    else style.removeProperty(`--${name}`);
  }
  if (appearance?.uiFont) style.setProperty("--plugin-ui-font", `"${appearance.uiFont}",`);
  else style.removeProperty("--plugin-ui-font");
}

export function pluginCommand(plugin: string, command: string) {
  return `plugin.${plugin}.${command}`;
}
