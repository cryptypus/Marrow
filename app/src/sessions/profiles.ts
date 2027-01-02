import { merge, SETTINGS, type Definition, type SettingKey, type Settings } from "../settings/schema";

export interface ProfileBundle {
  schemaVersion: 1;
  name: string;
  exportedAt: string;
  settings: Record<string, unknown>;
}

export interface ExportProfileResult {
  bundle: ProfileBundle;
  excludedKeys: string[];
}

export interface ImportProfileResult {
  name: string;
  accepted: Partial<Settings>;
  rejected: { key: string; reason: string }[];
}

const MACHINE_ONLY_TYPES = new Set<Definition["type"]>(["shell", "models", "tools", "servers"]);
const SECRET_KEY_PATTERN = /(secret|token|password|passwd|api[_-]?key|private[_-]?key|credential)/i;
const SECRET_VALUE_PATTERN =
  /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----)/;

function isPortableSetting(key: string): { ok: true; def: Definition } | { ok: false; reason: string } {
  if (SECRET_KEY_PATTERN.test(key)) {
    return { ok: false, reason: "Excluded: key name looks like a secret" };
  }
  const def = (SETTINGS as Record<string, Definition | undefined>)[key];
  if (!def) {
    return { ok: false, reason: "Unknown setting" };
  }
  if (def.ownOnly || MACHINE_ONLY_TYPES.has(def.type)) {
    return { ok: false, reason: "Excluded: machine-wide or privileged setting" };
  }
  return { ok: true, def };
}

function containsSecretValue(value: unknown): boolean {
  if (typeof value === "string") {
    return SECRET_VALUE_PATTERN.test(value);
  }
  if (Array.isArray(value)) {
    return value.some(containsSecretValue);
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(
      ([k, v]) => SECRET_KEY_PATTERN.test(k) || containsSecretValue(v),
    );
  }
  return false;
}

/**
 * Exports a portable profile containing only validated non-machine-wide settings,
 * excluding secrets and privileged/machine-specific entries.
 */
export function exportProfile(
  name: string,
  sourceSettings: Record<string, unknown>,
): ExportProfileResult {
  const settings: Record<string, unknown> = {};
  const excludedKeys: string[] = [];

  for (const [key, value] of Object.entries(sourceSettings)) {
    const check = isPortableSetting(key);
    if (!check.ok || containsSecretValue(value)) {
      excludedKeys.push(key);
      continue;
    }
    const { problems } = merge({ [key]: value }, {});
    if (problems.length > 0) {
      excludedKeys.push(key);
      continue;
    }
    settings[key] = value;
  }

  return {
    bundle: {
      schemaVersion: 1,
      name: name.trim() || "Marrow Profile",
      exportedAt: new Date().toISOString(),
      settings,
    },
    excludedKeys,
  };
}

/**
 * Validates an imported profile JSON string, accepting only valid portable settings
 * and rejecting unknown, invalid, secret, or machine-wide entries.
 */
export function importProfile(rawJson: string): ImportProfileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Profile is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Profile must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error("Unsupported profile schemaVersion (expected 1).");
  }
  if (typeof obj.settings !== "object" || obj.settings === null || Array.isArray(obj.settings)) {
    throw new Error("Profile must include a settings object.");
  }
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Imported Profile";
  const accepted: Partial<Settings> = {};
  const rejected: { key: string; reason: string }[] = [];

  for (const [key, value] of Object.entries(obj.settings as Record<string, unknown>)) {
    const check = isPortableSetting(key);
    if (!check.ok) {
      rejected.push({ key, reason: check.reason });
      continue;
    }
    if (containsSecretValue(value)) {
      rejected.push({ key, reason: "Excluded: value looks like a secret" });
      continue;
    }
    const { settings, problems } = merge({ [key]: value }, {});
    if (problems.length > 0) {
      rejected.push({ key, reason: problems[0]!.message });
      continue;
    }
    const settingKey = key as SettingKey;
    (accepted as Record<string, unknown>)[settingKey] = settings[settingKey];
  }

  return { name, accepted, rejected };
}
