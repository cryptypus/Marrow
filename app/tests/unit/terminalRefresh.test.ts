import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Size, sizeTeller, whileChanging } from "../../src/terminals/refresh";

describe("refreshing a terminal", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("measures now and again during a drag, and draws anew once after it", () => {
    const [step, settled] = [vi.fn<() => void>(), vi.fn<() => void>()];
    const changed = whileChanging(step, settled);
    changed();
    expect(step).toHaveBeenCalledTimes(1);
    for (let at = 0; at < 40; at += 1) {
      vi.advanceTimersByTime(10);
      changed();
    }
    expect(step.mock.calls.length).toBeGreaterThan(3);
    expect(step.mock.calls.length).toBeLessThan(8);
    expect(settled).not.toHaveBeenCalled();
    const before = step.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(step).toHaveBeenCalledTimes(before + 1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("tells the shell the last size, and none that has passed", async () => {
    let size: Size = { cols: 80, rows: 24 };
    const sent: Size[] = [];
    const tell = sizeTeller(
      size,
      () => size,
      async (one) => {
        sent.push(one);
        await Promise.resolve();
      },
    );
    await tell();
    expect(sent).toEqual([]);
    size = { cols: 81, rows: 24 };
    const first = tell();
    size = { cols: 82, rows: 24 };
    void tell();
    size = { cols: 90, rows: 30 };
    void tell();
    await first;
    expect(sent).toEqual([
      { cols: 81, rows: 24 },
      { cols: 90, rows: 30 },
    ]);
  });

  it("can tell a size again after one could not be told", async () => {
    let size: Size = { cols: 80, rows: 24 };
    const send = vi.fn<() => Promise<void>>(() => Promise.reject(new Error("no")));
    const tell = sizeTeller(size, () => size, send);
    size = { cols: 81, rows: 24 };
    await expect(tell()).rejects.toThrow("no");
    size = { cols: 82, rows: 24 };
    await expect(tell()).rejects.toThrow("no");
    expect(send).toHaveBeenCalledTimes(2);
  });
});
