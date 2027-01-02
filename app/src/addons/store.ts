import { create } from "zustand";

import { host, messageOf } from "../host/bridge";
import { confirmDone, notify } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { join } from "../utils/paths";
import { BUILTIN_CATALOG, REPO_RAW_BASE, type AddonCatalogEntry } from "./catalog";
import { activateGitLensAddon, deactivateGitLensAddon } from "./gitlens";
import { activatePlatformIoAddon, deactivatePlatformIoAddon } from "./platformio";

export type AddonPermission =
  | "files:project"
  | "files:project:write"
  | "terminal"
  | "process:spawn"
  | "git:read"
  | "git:write"
  | "network"
  | "clipboard"
  | "notifications";

export interface AddonManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  repository: string;
  permissions: AddonPermission[];
  readme?: string | undefined;
}

export interface InstalledAddon {
  manifest: AddonManifest;
  enabled: boolean;
  grantedPermissions: AddonPermission[];
  installedAt: number;
  source: string;
}

interface AddonsState {
  installed: InstalledAddon[];
  catalog: AddonCatalogEntry[];
  installingId: string | null;
}

const STORAGE_KEY = "marrow.addons.v1";

export const useAddons = create<AddonsState>()(() => ({
  installed: [],
  catalog: BUILTIN_CATALOG.addons,
  installingId: null,
}));

const KNOWN_PERMISSIONS = new Set<string>([
  "files:project",
  "files:project:write",
  "terminal",
  "process:spawn",
  "git:read",
  "git:write",
  "network",
  "clipboard",
  "notifications",
]);

export function parseAddonManifest(raw: string): AddonManifest {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Addon manifest must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(obj.id)) {
    throw new Error("Addon manifest has an invalid id.");
  }
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    throw new Error("Addon manifest is missing a name.");
  }
  const rawPerms = Array.isArray(obj.permissions) ? obj.permissions : [];
  const permissions = rawPerms.filter(
    (p): p is AddonPermission => typeof p === "string" && KNOWN_PERMISSIONS.has(p),
  );
  return {
    schemaVersion: 1,
    id: obj.id,
    name: obj.name.trim(),
    version: typeof obj.version === "string" ? obj.version : "1.0.0",
    publisher:
      typeof obj.publisher === "string"
        ? obj.publisher
        : typeof obj.author === "string"
          ? obj.author
          : "Marrow Addons",
    description: typeof obj.description === "string" ? obj.description : "",
    repository:
      typeof obj.repository === "string"
        ? obj.repository
        : "https://github.com/cryptypus/Marrow",
    permissions,
    readme: typeof obj.readme === "string" ? obj.readme : undefined,
  };
}

function saveInstalled(list: InstalledAddon[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable (e.g. non-browser test environment).
  }
}

export function isAddonEnabled(id: string, state = useAddons.getState()): boolean {
  return state.installed.some((item) => item.manifest.id === id && item.enabled);
}

export function syncAddonRuntimes(state = useAddons.getState()) {
  if (isAddonEnabled("platformio", state)) activatePlatformIoAddon();
  else deactivatePlatformIoAddon();

  if (isAddonEnabled("gitlens", state)) activateGitLensAddon();
  else deactivateGitLensAddon();
}

export function restoreInstalledAddons() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      syncAddonRuntimes();
      return;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const valid = parsed.filter(
      (item): item is InstalledAddon =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as InstalledAddon).manifest?.id === "string" &&
        typeof (item as InstalledAddon).enabled === "boolean",
    );
    useAddons.setState({ installed: valid });
    syncAddonRuntimes();
  } catch {
    syncAddonRuntimes();
  }
}

async function fetchManifestRaw(entry: AddonCatalogEntry): Promise<{ raw: string; source: string }> {
  const root = projectRoot();
  if (root) {
    try {
      const bytes = await host.read(join(root, entry.manifestPath));
      return { raw: new TextDecoder().decode(bytes), source: `local:${entry.manifestPath}` };
    } catch {
      // Not in the Marrow repo; fall back to GitHub raw.
    }
  }
  const url = `${REPO_RAW_BASE}/${entry.manifestPath}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not fetch ${entry.name} from ${url} (HTTP ${response.status}).`);
  }
  return { raw: await response.text(), source: url };
}

/** Downloads an addon manifest from the repository, asks the user to approve its permissions, and activates it. */
export async function installAddon(entry: AddonCatalogEntry, skipConfirm = false): Promise<boolean> {
  useAddons.setState({ installingId: entry.id });
  try {
    const { raw, source } = await fetchManifestRaw(entry);
    const manifest = parseAddonManifest(raw);

    if (!skipConfirm) {
      const permText =
        manifest.permissions.length > 0
          ? `Requested permissions:\n• ${manifest.permissions.join("\n• ")}`
          : "No special permissions requested.";
      const choice = await ask(
        `Install addon “${manifest.name}” v${manifest.version}?`,
        `${manifest.description}\n\n${permText}\n\nSource: ${source}`,
        [
          { id: "install", label: "Approve & Install" },
          { id: "cancel", label: "Cancel" },
        ],
      );
      if (choice !== "install") return false;
    }

    const record: InstalledAddon = {
      manifest,
      enabled: true,
      grantedPermissions: [...manifest.permissions],
      installedAt: Date.now(),
      source,
    };
    const next = [
      ...useAddons.getState().installed.filter((a) => a.manifest.id !== manifest.id),
      record,
    ];
    saveInstalled(next);
    useAddons.setState({ installed: next });
    syncAddonRuntimes();
    confirmDone(`Installed addon ${manifest.name}`);
    return true;
  } catch (error) {
    notify(`Could not install ${entry.name}: ${messageOf(error)}`);
    return false;
  } finally {
    useAddons.setState((s) => (s.installingId === entry.id ? { installingId: null } : s));
  }
}

export function setAddonEnabled(id: string, enabled: boolean) {
  const next = useAddons
    .getState()
    .installed.map((item) => (item.manifest.id === id ? { ...item, enabled } : item));
  saveInstalled(next);
  useAddons.setState({ installed: next });
  syncAddonRuntimes();
}

export function uninstallAddon(id: string) {
  const next = useAddons.getState().installed.filter((item) => item.manifest.id !== id);
  saveInstalled(next);
  useAddons.setState({ installed: next });
  syncAddonRuntimes();
  confirmDone(`Removed addon ${id}`);
}
