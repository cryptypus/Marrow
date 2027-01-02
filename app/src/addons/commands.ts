import { registerCommands } from "../commands/registry";
import { pick } from "../stores/overlay";
import { loadAddonCatalog } from "./catalog";
import { installAddon, restoreInstalledAddons, useAddons } from "./store";

export function registerAddonCommands(showView: (view: "addons") => void) {
  registerCommands("Addons", {
    "marrow.view.addons": {
      title: "Show Addons",
      run: () => showView("addons"),
    },
    "marrow.addons.install": {
      title: "Install Addon from Repository…",
      run: async () => {
        const catalog = await loadAddonCatalog();
        const installedIds = new Set(useAddons.getState().installed.map((a) => a.manifest.id));
        pick(
          "Select an addon from the Marrow repository",
          catalog.addons.map((entry) => ({
            label: `${entry.name} v${entry.version}${installedIds.has(entry.id) ? " · Installed" : ""}`,
            detail: entry.description,
            run: () => void installAddon(entry),
          })),
        );
      },
    },
  });
  restoreInstalledAddons();
}
