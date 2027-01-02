import { Cpu, GitCommitHorizontal, Hammer, Play, Terminal, Trash2 } from "lucide-react";

import { runCommand } from "../commands/registry";
import { Hint } from "../components/Hint";
import { useGitLensState } from "./gitlens";
import { usePlatformIoState } from "./platformio";
import { isAddonEnabled, useAddons } from "./store";

/** Renders live status bar controls for installed & enabled addons (GitLens blame, PlatformIO controls). */
export function AddonStatusBar() {
  const addons = useAddons();
  const gitLensOn = isAddonEnabled("gitlens", addons);
  const pioOn = isAddonEnabled("platformio", addons);
  const blame = useGitLensState((s) => s.currentBlame);
  const pio = usePlatformIoState();

  return (
    <>
      {pioOn && pio.hasProject && (
        <span className="flex h-full items-center border-l border-border/60 pl-1">
          <Hint text="PlatformIO: Switch Environment" command="addon.platformio.selectEnv">
            <button
              type="button"
              className="flex h-full items-center gap-1 px-1.5 hover:bg-hover hover:text-primary"
              onClick={() => runCommand("addon.platformio.selectEnv")}
            >
              <Cpu size={12} />
              <span>{pio.activeEnv ?? pio.envs[0]?.name ?? "pio"}</span>
            </button>
          </Hint>
          <Hint text="PlatformIO: Build" command="addon.platformio.build">
            <button
              type="button"
              aria-label="PlatformIO Build"
              className="flex h-full items-center px-1 hover:bg-hover hover:text-primary"
              onClick={() => runCommand("addon.platformio.build")}
            >
              <Hammer size={12} />
            </button>
          </Hint>
          <Hint text="PlatformIO: Upload" command="addon.platformio.upload">
            <button
              type="button"
              aria-label="PlatformIO Upload"
              className="flex h-full items-center px-1 hover:bg-hover hover:text-primary"
              onClick={() => runCommand("addon.platformio.upload")}
            >
              <Play size={12} />
            </button>
          </Hint>
          <Hint text="PlatformIO: Clean" command="addon.platformio.clean">
            <button
              type="button"
              aria-label="PlatformIO Clean"
              className="flex h-full items-center px-1 hover:bg-hover hover:text-primary"
              onClick={() => runCommand("addon.platformio.clean")}
            >
              <Trash2 size={12} />
            </button>
          </Hint>
          <Hint text="PlatformIO: Serial Monitor" command="addon.platformio.monitor">
            <button
              type="button"
              aria-label="PlatformIO Serial Monitor"
              className="flex h-full items-center px-1 hover:bg-hover hover:text-primary"
              onClick={() => runCommand("addon.platformio.monitor")}
            >
              <Terminal size={12} />
            </button>
          </Hint>
        </span>
      )}
      {gitLensOn && blame && (
        <Hint
          text={
            blame.uncommitted
              ? "GitLens: Uncommitted changes"
              : `${blame.author} · ${blame.shortCommit} — ${blame.summary}`
          }
          command="addon.gitlens.blameLine"
        >
          <button
            type="button"
            className="flex h-full max-w-56 items-center gap-1 px-1.5 hover:bg-hover hover:text-primary"
            onClick={() => runCommand("addon.gitlens.blameLine")}
          >
            <GitCommitHorizontal size={12} className="flex-none" />
            <span className="truncate">
              {blame.uncommitted ? "Uncommitted" : `${blame.author}, ${blame.shortCommit}`}
            </span>
          </button>
        </Hint>
      )}
    </>
  );
}
