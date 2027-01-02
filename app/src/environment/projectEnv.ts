export interface ProjectEnvEntry {
  key: string;
  value: string;
  isSecret: boolean;
}

export type DatabasePermission = "readOnly" | "readWrite";

export interface QueryCheckResult {
  allowed: boolean;
  reason?: string | undefined;
}

const SECRET_ENV_KEY = /(secret|token|password|passwd|api[_-]?key|private[_-]?key|auth|credential)/i;

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parses `.env`-style lines into structured entries, flagging likely secret keys. */
export function parseEnvFile(text: string): ProjectEnvEntry[] {
  const entries: ProjectEnvEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (!ENV_KEY_PATTERN.test(key)) continue;
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    entries.push({
      key,
      value,
      isSecret: SECRET_ENV_KEY.test(key),
    });
  }
  return entries;
}

/** Formats a `.env` value, quoting only when needed to preserve whitespace or `#`. */
export function formatEnvValue(value: string): string {
  if (value === "" || (!/\s|#|"|'/.test(value) && value.trim() === value)) {
    return value;
  }
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${escaped}"`;
}

function lineKey(raw: string): { key: string; prefix: string } | undefined {
  const trimmed = raw.trimStart();
  if (!trimmed || trimmed.startsWith("#")) return undefined;
  const match = /^(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
  if (!match?.[2]) return undefined;
  const indent = raw.slice(0, raw.length - trimmed.length);
  return { key: match[2], prefix: `${indent}${match[1] ?? ""}` };
}

/** Updates an existing `.env` key in place or appends a new one, preserving comments and order. */
export function upsertEnvEntry(text: string, key: string, value: string): string {
  const trimmedKey = key.trim();
  if (!ENV_KEY_PATTERN.test(trimmedKey)) {
    throw new Error(`Invalid environment variable name: "${trimmedKey}".`);
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const formatted = formatEnvValue(value);
  const lines = text === "" ? [] : text.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    const info = lineKey(line);
    if (info?.key !== trimmedKey) return line;
    replaced = true;
    return `${info.prefix}${trimmedKey}=${formatted}`;
  });
  while (next.length > 0 && next.at(-1) === "") next.pop();
  if (!replaced) {
    next.push(`${trimmedKey}=${formatted}`);
  }
  return `${next.join(eol)}${eol}`;
}

/** Removes a key from `.env` text while keeping comments and other entries untouched. */
export function removeEnvEntry(text: string, key: string): string {
  const trimmedKey = key.trim();
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/).filter((line) => lineKey(line)?.key !== trimmedKey);
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? "" : `${lines.join(eol)}${eol}`;
}

/** Masks secret environment values for safe display or logging. */
export function displayEnvValue(entry: ProjectEnvEntry): string {
  if (!entry.isSecret) return entry.value;
  return entry.value.length === 0 ? "(empty)" : "••••••••";
}

const READ_ONLY_START = /^(select|with|explain|show|describe|desc)\b/i;
const MUTATING_KEYWORDS =
  /\b(insert|update|delete|drop|alter|truncate|create|replace|grant|revoke|merge|attach|detach|vacuum|reindex|copy|call|exec|execute)\b/i;

/**
 * Enforces read-only database defaults: in `readOnly` mode, only single read-only statements
 * without mutating keywords or writable PRAGMAs are allowed.
 */
export function checkDatabaseQuery(sql: string, permission: DatabasePermission = "readOnly"): QueryCheckResult {
  const cleaned = sql
    .replace(/--[^\r\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .trim();
  if (!cleaned) {
    return { allowed: false, reason: "Query is empty." };
  }
  if (permission === "readWrite") {
    return { allowed: true };
  }
  const withoutTrailingSemi = cleaned.replace(/;+\s*$/, "");
  if (withoutTrailingSemi.includes(";")) {
    return {
      allowed: false,
      reason: "Multiple statements are blocked in read-only mode.",
    };
  }
  if (/^pragma\b/i.test(withoutTrailingSemi)) {
    if (withoutTrailingSemi.includes("=")) {
      return {
        allowed: false,
        reason: "Writable PRAGMA statements are blocked in read-only mode.",
      };
    }
    return { allowed: true };
  }
  if (!READ_ONLY_START.test(withoutTrailingSemi)) {
    return {
      allowed: false,
      reason: "Only read-only queries (SELECT, WITH, EXPLAIN, SHOW, DESCRIBE) are allowed by default.",
    };
  }
  if (MUTATING_KEYWORDS.test(withoutTrailingSemi)) {
    return {
      allowed: false,
      reason: "Mutating SQL keywords are blocked in read-only mode.",
    };
  }
  return { allowed: true };
}
