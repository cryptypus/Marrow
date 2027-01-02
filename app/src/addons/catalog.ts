import bundledCatalog from "../../../addons/catalog.json?raw";
import gitlens from "../../../addons/gitlens/addon.json?raw";
import platformio from "../../../addons/platformio/addon.json?raw";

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

// The repository may change independently of the native runtimes in this build.
const manifests = new Map([
  ["gitlens", gitlens],
  ["platformio", platformio],
]);

// Desktop CSP blocks remote requests. These files ship with the matching native runtimes.
export function usesBundledAddons(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function verifiedText(path: string, expected: string): Promise<string> {
  if (usesBundledAddons()) return expected;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${REPO_RAW_BASE}/${path}`, {
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
    });
    if (!response.ok) throw new Error(`Addon download failed (HTTP ${response.status}).`);
    const raw = await response.text();
    if (raw.replaceAll("\r\n", "\n") !== expected.replaceAll("\r\n", "\n")) {
      throw new Error("Repository metadata differs from this Marrow build. Check for updates.");
    }
    return raw;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Addon download timed out.", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadAddonCatalog(): Promise<AddonCatalog> {
  try {
    return parseAddonCatalog(await verifiedText("addons/catalog.json", bundledCatalog));
  } catch {
    return parseAddonCatalog(bundledCatalog);
  }
}

export async function fetchAddonManifest(entry: AddonCatalogEntry): Promise<string> {
  const known = parseAddonCatalog(bundledCatalog).addons.find((item) => item.id === entry.id);
  const expected = manifests.get(entry.id);
  if (
    !known ||
    !expected ||
    known.manifestPath !== entry.manifestPath ||
    known.version !== entry.version
  ) {
    throw new Error("Unknown addon or version.");
  }
  return verifiedText(known.manifestPath, expected);
}
