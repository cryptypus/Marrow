/** Working with the system's own paths. `setPlatform` is called once, before anything else. */
let windows = false;
let ignoresCase = false;

export function setPlatform(platform: string) {
  windows = platform === "win32";
  ignoresCase = platform !== "linux";
}

const separator = () => (windows ? "\\" : "/");
/** On Linux and macOS `\` is an ordinary letter in a name. */
const parts = () => (windows ? /[\\/]/ : /\//);

export function baseName(path: string): string {
  return path.split(parts()).findLast((part) => part !== "") ?? path;
}

export function parentOf(path: string): string {
  const pieces = path.split(parts());
  pieces.pop();
  const parent = pieces.join(separator());
  // The top of a disk keeps its separator.
  return parent === "" || /^[a-z]:$/i.test(parent) ? parent + separator() : parent;
}

export function join(folder: string, ...names: string[]): string {
  const native = names.map((name) => (windows ? name.replaceAll("/", "\\") : name));
  const base = folder.endsWith(separator()) ? folder.slice(0, -1) : folder;
  return [base, ...native].join(separator());
}

/** The same for every way of writing one path, for use as a key. */
export function pathKey(path: string): string {
  const native = windows ? path.replaceAll("/", "\\") : path;
  return ignoresCase ? native.toLowerCase() : native;
}

export const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);

export function isInside(path: string, folder: string): boolean {
  const [inner, outer] = [pathKey(path), pathKey(folder)];
  return (
    inner === outer || inner.startsWith(outer.endsWith(separator()) ? outer : outer + separator())
  );
}

/** The path below `folder`, with `/`. A path elsewhere comes back whole. */
export function relativeTo(path: string, folder: string | null): string {
  if (folder === null || !isInside(path, folder) || samePath(path, folder)) return path;
  const rest = path.slice(folder.length).replace(windows ? /^[\\/]/ : /^\//, "");
  return windows ? rest.replaceAll("\\", "/") : rest;
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
