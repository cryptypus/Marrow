/** A small comparison of two pieces of text by lines, for text that is still being written. */
export interface Line {
  kind: "same" | "gone" | "new";
  text: string;
}

/** Longer pieces are shown without what stayed the same. */
const MOST = 400;

/** `isWhole` says that `after` is complete. Otherwise what is not there yet is not called gone. */
export function diffLines(before: string, after: string, isWhole: boolean): Line[] {
  const old = before === "" ? [] : before.split(/\r?\n/);
  const now = after === "" ? [] : after.split(/\r?\n/);
  if (!isWhole || old.length > MOST || now.length > MOST) {
    return now.map((text) => ({ kind: "new" as const, text }));
  }
  // How many lines two rests have in common, from the end.
  const width = now.length + 1;
  const common = new Uint16Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) {
      common[i * width + j] =
        old[i] === now[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const lines: Line[] = [];
  let [i, j] = [0, 0];
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      lines.push({ kind: "same", text: old[i]! });
      i += 1;
      j += 1;
    } else if (
      i < old.length &&
      (j === now.length || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)
    ) {
      lines.push({ kind: "gone", text: old[i]! });
      i += 1;
    } else {
      lines.push({ kind: "new", text: now[j]! });
      j += 1;
    }
  }
  return lines;
}
