import { normalizeBrowserUrl } from "./url";

export const engines = {
  DuckDuckGo: "https://duckduckgo.com/?q=",
  Google: "https://www.google.com/search?q=",
  Bing: "https://www.bing.com/search?q=",
};

export function destination(input: string, engine: keyof typeof engines) {
  const raw = input.trim();
  const url = normalizeBrowserUrl(raw);
  if (url) {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? undefined : url;
  }
  if (!raw || /^[a-z][\w+.-]*:/i.test(raw) || raw.startsWith("/")) return undefined;
  return engines[engine] + encodeURIComponent(raw);
}
