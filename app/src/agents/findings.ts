/** What a reviewing model found, read from its answer and found again in the text. */
export interface Finding {
  id: number;
  /** In the project, with `/`. */
  path: string;
  line: number;
  /** The whole line it is about, to find it after the text has moved. */
  code: string;
  text: string;
  isSerious: boolean;
  /** What to put in place of what, if it is a small thing. */
  fix: { old: string; new: string } | undefined;
}

export const ANSWER = `Answer with a JSON array and nothing else, the most serious first, and [] if all is well. Each item: {"path": string, "line": number in the new file, "code": the exact text of that line, "text": what is wrong and when it matters, in one or two sentences, "serious": true if it is wrong or dangerous, "old": exact text of the file to replace, "new": what replaces it}. Give "old" and "new" only if that alone repairs it. Name only lines that were changed or that break because of the change.`;

const MOST = 50;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** Reads the answer. Entries about files that were not asked about are left out. */
export function parseFindings(answer: string, paths: string[]): Omit<Finding, "id">[] {
  const [from, to] = [answer.indexOf("["), answer.lastIndexOf("]")];
  let read: unknown;
  try {
    read = JSON.parse(answer.slice(from, to + 1));
  } catch {
    read = undefined;
  }
  if (from < 0 || !Array.isArray(read)) throw new Error("The model's answer was not a review.");
  return (read as unknown[]).slice(0, MOST).flatMap((value) => {
    if (typeof value !== "object" || value === null) return [];
    const { path, line, code, text, serious, old, new: next } = value as Record<string, unknown>;
    if (!isText(path) || !paths.includes(path) || !isText(text)) return [];
    const hasFix = isText(old) && typeof next === "string" && old !== next;
    return [
      {
        path,
        line: typeof line === "number" && line >= 1 ? Math.floor(line) : 1,
        code: isText(code) ? code : "",
        text,
        isSerious: serious === true,
        fix: hasFix ? { old, new: next } : undefined,
      },
    ];
  });
}

/** The line it is about now: the nearest with the same text, or the one that was named. */
export function lineOf({ line, code }: Pick<Finding, "line" | "code">, text: string): number {
  const lines = text.split(/\r?\n/);
  const wanted = code.trim();
  let best: number | undefined;
  if (wanted !== "") {
    for (const [at, one] of lines.entries()) {
      if (one.trim() !== wanted) continue;
      if (best === undefined || Math.abs(at + 1 - line) < Math.abs(best - line)) best = at + 1;
    }
  }
  return best ?? Math.min(line, lines.length);
}

/** Where the text to replace is, if there is no doubt about it. */
export function placeOf(old: string, text: string): number | undefined {
  const at = text.indexOf(old);
  return at >= 0 && !text.includes(old, at + 1) ? at : undefined;
}
