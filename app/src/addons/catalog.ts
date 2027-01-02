import { host, messageOf } from "../host/bridge";
import { parseManifest } from "../plugins/manifest";
import { enabledManifests, usePlugins } from "../plugins/store";
import { projectRoot } from "../stores/project";
import { join } from "../utils/paths";
import { activateGitLensAddon, deactivateGitLensAddon } from "./gitlens";
import { activatePlatformIoAddon, deactivatePlatformIoAddon } from "./platformio";

export interface AddonCatalogEntry {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  manifestPath: string;
  tags: string[];
}

export interface AddonCatalog {
  schemaVersion: 1;
  repository: string;
  addons: AddonCatalogEntry[];
}

export const REPO_RAW_BASE = "https://raw.githubusercontent.com/cryptypus/Marrow/main";

export const BUILTIN_CATALOG: AddonCatalog = {
  schemaVersion: 1,
  repository: "https://github.com/cryptypus/Marrow",
  addons: [
    {
      id: "platformio",
      name: "PlatformIO",
      version: "1.0.0",
      author: "Marrow Addons",
      description:
        "Embedded development for ESP32, Arduino, STM32, RP2040 and more: platformio.ini environments, Build, Upload, Clean, Test, Serial Monitor, Device List, and Library Manager.",
      manifestPath: "addons/platformio/addon.json",
      tags: ["embedded", "iot", "microcontroller", "arduino", "esp32", "platformio"],
    },
    {
      id: "gitlens",
      name: "GitLens",
      version: "1.0.0",
      author: "Marrow Addons",
      description:
        "Git supercharged: current-line blame, file and line history, commit details, branch comparison, repository contributors, and stash inspector.",
      manifestPath: "addons/gitlens/addon.json",
      tags: ["git", "blame", "history", "commits", "contributors", "stashes"],
    },
  ],
};

/** Parses and validates an `addons/catalog.json` document. */
export function parseAddonCatalog(raw: string): AddonCatalog {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Addon catalog must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.addons)) {
    throw new Error("Unsupported addon catalog format.");
  }
  const addons: AddonCatalogEntry[] = obj.addons.map((item) => {
    if (typeof item !== "object" || item === null) {
      throw new Error("Invalid addon catalog entry.");
    }
    const e = item as Record<string, unknown>;
    if (
      typeof e.id !== "string" ||
      typeof e.name !== "string" ||
      typeof e.manifestPath !== "string" ||
      e.manifestPath.includes("..")
    ) {
      throw new Error("Addon catalog entry is missing required fields.");
    }
    return {
      id: e.id,
      name: e.name,
      version: typeof e.version === "string" ? e.version : "1.0.0",
      author: typeof e.author === "string" ? e.author : "Marrow Addons",
      description: typeof e.description === "string" ? e.description : "",
      manifestPath: e.manifestPath,
      tags: Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === "string") : [],
    };
  });
  return {
    schemaVersion: 1,
    repository: typeof obj.repository === "string" ? obj.repository : BUILTIN_CATALOG.repository,
    addons,
  };
}

async function readLocalText(relPath: string): Promise<string | null> {
  const root = projectRoot();
  if (!root) return null;
  try {
    const bytes = await host.read(join(root, relPath));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Loads the addon catalog from the local repo if open, then GitHub raw, falling back to the built-in index. */
export async function loadAddonCatalog(): Promise<AddonCatalog> {
  const local = await readLocalText("addons/catalog.json");
  if (local) {
    try {
      return parseAddonCatalog(local);
    } catch {
      // Fall through to remote/built-in catalog.
    }
  }
  try {
    const response = await fetch(`${REPO_RAW_BASE}/addons/catalog.json`);
    if (response.ok) {
      return parseAddonCatalog(await response.text());
    }
  } catch {
    // Offline or blocked; use built-in catalog metadata.
  }
  return BUILTIN_CATALOG;
}

/** Fetches the standalone addon manifest JSON from the local repo or GitHub raw. */
export async function fetchAddonManifest(entry: AddonCatalogEntry): Promise<string> {
  const local = await readLocalText(entry.manifestPath);
  if (local) {
    parseManifest(local);
    return local;
  }
  const url = `${REPO_RAW_BASE}/${entry.manifestPath}`;
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(`Could not download ${entry.name} from ${url}: ${messageOf(error)}`, {
      cause: error,
    });
  }
  if (!response.ok) {
    throw new Error(`Could not download ${entry.name} (HTTP ${response.status}).`);
  }
  const text = await response.text();
  parseManifest(text);
  return text;
}

/** Activates or deactivates repo addon runtime modules based on currently enabled plugins. */
export function syncActiveAddons(state = usePlugins.getState()) {
  const enabledIds = new Set(enabledManifests(state).map((m) => m.id));
  if (enabledIds.has("platformio")) activatePlatformIoAddon();
  else deactivatePlatformIoAddon();

  if (enabledIds.has("gitlens")) activateGitLensAddon();
  else deactivateGitLensAddon();
}
