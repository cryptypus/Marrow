/** `it`, for tests that start the app. What a test started ends with it, so that few run at once. */
import { it as plain } from "vitest";

import { closingAfter } from "./launch.ts";

// oxlint-disable-next-line vitest/expect-expect, vitest/valid-title -- both come from the caller
export const it = (name: string, run: () => Promise<void>) => plain(name, () => closingAfter(run));
