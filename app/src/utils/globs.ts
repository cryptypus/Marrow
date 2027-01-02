/** Patterns such as `**\/node_modules`, as the settings and the search fields write them. */
import { relativeTo } from "./paths";

const cache = new Map<string, RegExp>();

export function globToRegExp(pattern: string): RegExp {
  const known = cache.get(pattern);
  if (known) return known;
  let text = "";
  let depth = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern.charAt(index);
    if (character === "*" && pattern[index + 1] === "*") {
      const slash = pattern[index + 2] === "/";
      text += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (character === "*") text += "[^/]*";
    else if (character === "?") text += "[^/]";
    else if (character === "{") {
      text += "(?:";
      depth += 1;
    } else if (character === "}" && depth > 0) {
      text += ")";
      depth -= 1;
    } else if (character === "," && depth > 0) text += "|";
    else text += character.replace(/[.+^$()|[\]\\}]/g, "\\$&");
  }
  // What is inside a folder that matches is left out with it.
  const expression = new RegExp(`^${text}(?:/.*)?$`, "i");
  cache.set(pattern, expression);
  return expression;
}

export const activePatterns = (patterns: Record<string, boolean>): string[] =>
  Object.entries(patterns).flatMap(([pattern, on]) => (on ? [pattern] : []));

/** Tells whether a path below `root` is left out by a setting such as `files.exclude`. */
export function excluder(patterns: Record<string, boolean>, root: string) {
  const expressions = activePatterns(patterns).map(globToRegExp);
  return (path: string) => {
    const relative = relativeTo(path, root);
    return expressions.some((expression) => expression.test(relative));
  };
}

/** `src, *.ts` as typed in the search: each part also matches below any folder. */
export function typedPatterns(text: string): string[] {
  return text
    .split(/,(?![^{]*\})/)
    .map((part) => part.trim().replaceAll("\\", "/"))
    .filter((part) => part !== "")
    .flatMap((part) => {
      const pattern = part.replace(/^\.\//, "").replace(/\/$/, "");
      const anywhere =
        part.startsWith("./") || pattern.startsWith("**/") ? pattern : `**/${pattern}`;
      return [anywhere, `${anywhere}/**`];
    });
}
