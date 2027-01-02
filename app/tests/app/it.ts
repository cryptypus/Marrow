/** `it`, for tests that start the app. What a test started ends with it, so that few run at once. */
import { it as plain } from "vitest";

import { closingAfter } from "./launch.ts";

export const it = (name: string, run: () => Promise<void>, timeout?: number) =>
  // oxlint-disable-next-line vitest/expect-expect, vitest/valid-title -- both come from the caller
  plain(name, timeout === undefined ? {} : { timeout }, () => closingAfter(run));
