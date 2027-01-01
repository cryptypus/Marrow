import { create } from "zustand";
import { themeColors, type PluginManifest } from "./manifest";

export const appearanceKey = "marrow.pluginAppearance";
export const usePlugins = create<{ manifests: PluginManifest[]; appearanceId: string | null }>()(
  () => ({ manifests: [], appearanceId: null }),
);

export function pluginAppearance(state = usePlugins.getState()) {
  return state.manifests.find(({ id }) => id === state.appearanceId)?.appearance;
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
