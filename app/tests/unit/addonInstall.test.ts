import { afterEach, expect, it, vi } from "vitest";

import { BUILTIN_CATALOG } from "../../src/addons/catalog";
import { installAddon, useAddons } from "../../src/addons/store";
import { ask } from "../../src/stores/overlay";

vi.mock("../../src/stores/overlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/stores/overlay")>()),
  ask: vi.fn<typeof ask>(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("allows only one approval at a time and unlocks after cancellation", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.mocked(ask).mockResolvedValue("cancel");
  const first = BUILTIN_CATALOG.addons[0]!;
  const pending = installAddon(first);
  expect(useAddons.getState().installingId).toBe(first.id);
  await expect(installAddon(BUILTIN_CATALOG.addons[1]!)).resolves.toBe(false);
  await expect(pending).resolves.toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith(
    expect.any(String),
    expect.stringContaining("Bundled with Marrow"),
    expect.any(Array),
  );
  expect(useAddons.getState().installingId).toBeNull();
  expect(useAddons.getState().installed).toEqual([]);
});
