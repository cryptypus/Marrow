import { create } from "zustand";

import type { Boot, Shell } from "../host/bridge";
import { baseName, join } from "../utils/paths";

interface ProjectState {
  boot: Boot;
  shells: Shell[];
  /** The open folder. */
  root: string | null;
}

export const useProject = create<ProjectState>()(() => ({
  boot: {
    platform: "linux",
    windowsBuild: null,
    version: "",
    home: "/",
    dataDir: "/",
    folder: null,
    files: [],
  },
  shells: [],
  root: null,
}));

export const projectRoot = () => useProject.getState().root;
export const projectName = () => {
  const root = projectRoot();
  return root === null ? undefined : baseName(root);
};
export const isMac = () => useProject.getState().boot.platform === "darwin";

/** A folder of its own for what Marrow remembers about the open project. */
export function stateFolder(): string {
  const { boot, root } = useProject.getState();
  return join(boot.dataDir, "projects", root === null ? "none" : `${baseName(root)}-${hash(root)}`);
}

/** FNV-1a. Only has to tell a person's projects apart. */
export function hash(text: string): string {
  let value = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    value = BigInt.asUintN(64, (value ^ BigInt(byte)) * 0x100000001b3n);
  }
  return value.toString(16).padStart(16, "0");
}
