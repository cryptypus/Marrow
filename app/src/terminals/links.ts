/** Makes names such as `src/main.rs:12:5` in a terminal open the file there. */
import type { ILinkProvider, Terminal } from "@xterm/xterm";

import { host } from "../host/bridge";
import { openFile } from "../stores/files";
import { projectRoot } from "../stores/project";
import { join } from "../utils/paths";

/** A path with an ending, and maybe a line and column in one of the usual forms. */
const FILE =
  /((?:[a-z]:[\\/]|~?[\\/]|\.{1,2}[\\/])?[\w@.+-]+(?:[\\/][\w@.+-]+)*\.\w+)(?:[:(](\d+)(?:[:,](\d+))?\)?)?/gi;

export interface FileLink {
  text: string;
  path: string;
  line: number | undefined;
  column: number | undefined;
  index: number;
}

export function findLinks(text: string): FileLink[] {
  return [...text.matchAll(FILE)].map(({ 0: whole, 1: path = "", 2: line, 3: column, index }) => ({
    text: whole,
    path,
    line: line === undefined ? undefined : Number(line),
    column: column === undefined ? undefined : Number(column),
    index,
  }));
}

const isAbsolute = (path: string) => /^(?:[a-z]:)?[\\/]/i.test(path);

/** Finds a file that a terminal named, from its folder or from the project. */
export async function locate(path: string, cwd: string): Promise<string | undefined> {
  const root = projectRoot();
  const candidates = isAbsolute(path)
    ? [path]
    : [join(cwd, path), ...(root === null || root === cwd ? [] : [join(root, path)])];
  for (const candidate of candidates) {
    const stat = await host.stat(candidate).catch(() => undefined);
    if (stat && (stat.type & 1) !== 0) return candidate;
  }
  return undefined;
}

export function fileLinks(
  xterm: Terminal,
  cwd: string,
  withKey: (event: MouseEvent) => boolean,
): ILinkProvider {
  return {
    provideLinks: (lineNumber, callback) => {
      const text = xterm.buffer.active.getLine(lineNumber - 1)?.translateToString(true) ?? "";
      const found = findLinks(text).map(async ({ text: words, path, line, column, index }) => {
        const file = await locate(path, cwd);
        if (file === undefined) return [];
        return [
          {
            text: words,
            range: {
              start: { x: index + 1, y: lineNumber },
              end: { x: index + words.length, y: lineNumber },
            },
            activate: (event: MouseEvent) => {
              if (!withKey(event)) return;
              openFile(file, {
                ...(line === undefined ? {} : { line }),
                ...(column === undefined ? {} : { column }),
              });
            },
          },
        ];
      });
      void Promise.all(found).then((links) => callback(links.flat()));
    },
  };
}
