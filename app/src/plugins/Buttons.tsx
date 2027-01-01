import { Ellipsis } from "lucide-react";
import { runCommand } from "../commands/registry";
import { Hint } from "../components/Hint";
import { enabledManifests, pluginCommand, usePlugins } from "./store";

export function PluginButtons({ place }: { place: "toolbar" | "statusBar" }) {
  const manifests = usePlugins((state) => state.manifests);
  const disabledIds = usePlugins((state) => state.disabledIds);
  const active = enabledManifests({
    manifests,
    disabledIds,
    appearanceId: null,
    settings: {},
    appearanceOverrides: {},
  });
  const buttons = active.flatMap((manifest) =>
    (manifest[place] ?? []).map((button) => ({
      ...button,
      id: pluginCommand(manifest.id, button.command),
      name: manifest.name,
    })),
  );
  return (
    <>
      {buttons.slice(0, 2).map(({ label, id, name }, index) => (
        <Hint key={`${id}:${index}`} text={`${name}: ${label}`} command={id}>
          <button
            type="button"
            className="max-w-24 truncate rounded-sm px-1.5 text-xs text-secondary hover:bg-hover hover:text-primary"
            onClick={() => runCommand(id)}
          >
            {label}
          </button>
        </Hint>
      ))}
      {buttons.length > 2 && (
        <Hint text="More plugin buttons">
          <button
            type="button"
            aria-label="More plugin buttons"
            className="icon-button"
            onClick={() => runCommand("marrow.plugins.buttons", { place })}
          >
            <Ellipsis size={15} />
          </button>
        </Hint>
      )}
    </>
  );
}
