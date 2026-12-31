/** Reading and changing JSON with comments without losing the comments. */
import { applyEdits, modify, type ParseError, parse } from "jsonc-parser";

const OPTIONS = { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true };
const FORMAT = { insertSpaces: true, tabSize: 2, eol: "\n" };

/** The value in the file, or `undefined` if it cannot be read. */
export function readJson(text: string): unknown {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, OPTIONS);
  return errors.length > 0 ? undefined : value;
}

/** Sets one entry of the top object. `undefined` removes it. */
export function withEntry(text: string, key: string, value: unknown): string {
  const start = text.trim() === "" ? "{}\n" : text;
  return applyEdits(start, modify(start, [key], value, { formattingOptions: FORMAT }));
}
