/** The function or block a line belongs to, by its indentation, where no language server says it. */
const indentOf = (line: string) => line.length - line.trimStart().length;
const isBlank = (line: string | undefined) => line === undefined || line.trim() === "";
const isEnd = (line: string) => /^\s*(?:[)\]}]|end\b|fi\b|done\b|esac\b)/.test(line);

/** First and last line, counting from one. */
export function blockAt(lines: string[], line: number): [number, number] {
  const next = (index: number) => {
    let at = index + 1;
    while (at < lines.length && isBlank(lines[at])) at += 1;
    return at;
  };
  let head = Math.min(Math.max(line - 1, 0), lines.length - 1);
  if (isBlank(lines[head])) return [head + 1, head + 1];
  const deep = indentOf(lines[head]!);
  const isHead = !isEnd(lines[head]!) && indentOf(lines[next(head)] ?? "") > deep;
  if (!isHead) {
    // Inside one, or at its end.
    const wanted = isEnd(lines[head]!) ? deep + 1 : deep;
    let above = head - 1;
    while (above >= 0 && (isBlank(lines[above]) || indentOf(lines[above]!) >= wanted)) above -= 1;
    if (above < 0) return [head + 1, head + 1];
    head = above;
  }
  const own = indentOf(lines[head]!);
  let last = head;
  for (let at = next(head); at < lines.length; at = next(at)) {
    const indent = indentOf(lines[at]!);
    if (indent < own || (indent === own && !isEnd(lines[at]!))) break;
    last = at;
    if (indent === own) {
      // `} else {` goes on.
      if (indentOf(lines[next(at)] ?? "") <= own) break;
    }
  }
  return [head + 1, last + 1];
}
