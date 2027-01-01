/** Web address normalisation and tab titles for the built-in browser. */
const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const LOCAL_HOST =
  /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[^/]+\.local)(?::\d+)?(?:\/|$)/i;
const PORT_ONLY = /^:\d+(?:\/.*)?$/;
const HOST_PORT = /^[a-z\d.-]+:\d+(?:\/|$)/i;
const INTERNAL_HOSTS = new Set(["tauri.localhost", "asset.localhost", "ipc.localhost"]);

/**
 * Normalises a web address typed by a person. Only `http:` and `https:` are allowed, so scripts,
 * local files, embedded credentials and Tauri internals cannot be loaded in the frame.
 */
export function normalizeBrowserUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || /\s/.test(trimmed)) return undefined;

  let candidate: string;
  if (PORT_ONLY.test(trimmed)) {
    candidate = `http://localhost${trimmed}`;
  } else if (LOCAL_HOST.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else if (SCHEME.test(trimmed) && !HOST_PORT.test(trimmed)) {
    candidate = trimmed;
  } else if (HOST_PORT.test(trimmed)) {
    const scheme = trimmed.split(":")[0]?.toLowerCase();
    // Reject malformed `http:80` / `https:443` without `//` so `new URL` cannot parse `80` as a host.
    if (scheme === "http" || scheme === "https") return undefined;
    candidate = `http://${trimmed}`;
  } else if (trimmed.includes(".")) {
    candidate = `https://${trimmed}`;
  } else {
    return undefined;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.hostname === "") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
    if (INTERNAL_HOSTS.has(host)) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

/** Short tab label for a browser tab. */
export function browserTitle(url: string): string {
  if (url === "") return "Browser";
  try {
    const parsed = new URL(url);
    return parsed.host || "Browser";
  } catch {
    return "Browser";
  }
}
