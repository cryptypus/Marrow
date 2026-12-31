/** Names and addresses in Markdown. */

/** The name GitHub and VS Code give a heading, so that links to it work. */
export function headingName(text: string, taken: Set<string>): string {
  const base = text
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replaceAll(/\s/g, "-");
  let name = base;
  for (let count = 1; taken.has(name); count += 1) name = `${base}-${count}`;
  taken.add(name);
  return name;
}

export type LinkTarget =
  | { kind: "web"; address: string }
  | { kind: "heading"; name: string }
  /** `path` is as written: from the project if it starts with `/`, else from the file. */
  | { kind: "file"; path: string };

export function linkTarget(address: string): LinkTarget | undefined {
  if (/^(?:https?|mailto):/i.test(address)) return { kind: "web", address };
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(address)) return undefined;
  const plain = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  if (address.startsWith("#")) return { kind: "heading", name: plain(address.slice(1)) };
  const path = plain(address.replace(/[?#].*$/, ""));
  return path === "" ? undefined : { kind: "file", path };
}
