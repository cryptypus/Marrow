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
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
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
