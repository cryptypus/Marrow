/** When a terminal is measured and drawn again, apart from xterm.js so that it can be tested. */

/** How often it is measured while someone drags. */
const STEP_MS = 80;
/** How long nothing may have changed before all of it is drawn anew. */
const SETTLED_MS = 150;

/** Runs `step` at once and then now and again while it is called, and `settled` when that ends. */
export function whileChanging(step: () => void, settled: () => void): () => void {
  let next: ReturnType<typeof setTimeout> | undefined;
  let end: ReturnType<typeof setTimeout> | undefined;
  let isDue = false;
  const go = () => {
    isDue = false;
    next = setTimeout(() => {
      next = undefined;
      if (isDue) go();
    }, STEP_MS);
    step();
  };
  return () => {
    if (next === undefined) go();
    else isDue = true;
    clearTimeout(end);
    end = setTimeout(settled, SETTLED_MS);
  };
}

export interface Size {
  cols: number;
  rows: number;
}

/**
 * Tells a shell its size, one after the other. Sizes that came and went while it was being told
 * are left out, so the last one always wins.
 */
export function sizeTeller(told: Size, now: () => Size, send: (size: Size) => Promise<void>) {
  let last = told;
  let isBusy = false;
  return async () => {
    if (isBusy) return;
    isBusy = true;
    try {
      for (let size = now(); size.cols !== last.cols || size.rows !== last.rows; size = now()) {
        last = { cols: size.cols, rows: size.rows };
        await send(last);
      }
    } finally {
      isBusy = false;
    }
  };
}
