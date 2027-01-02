import { afterEach, expect, it, vi } from "vitest";

import gitlens from "../../../addons/gitlens/addon.json?raw";
import { fetchAddonManifest, loadAddonCatalog } from "../../src/addons/catalog";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("uses bundled metadata on catalog mismatch and rejects changed manifests", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("{}"));
  vi.stubGlobal("fetch", request);
  const catalog = await loadAddonCatalog();
  const entry = catalog.addons.find((item) => item.id === "gitlens")!;
  await expect(fetchAddonManifest({ ...entry, manifestPath: "../other" })).rejects.toThrow(
    "Unknown",
  );
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(new Response(gitlens.replace("GitLens", "Changed")));
  await expect(fetchAddonManifest(entry)).rejects.toThrow("differs");
  request.mockResolvedValueOnce(new Response(gitlens));
  await expect(fetchAddonManifest(entry)).resolves.toBe(gitlens);
});

it("aborts slow repository requests and falls back only for catalog metadata", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(
      (_, options) =>
        new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ),
  );
  const catalog = loadAddonCatalog();
  await vi.advanceTimersByTimeAsync(15_000);
  const entry = (await catalog).addons[0]!;
  await Promise.all([
    expect(fetchAddonManifest(entry)).rejects.toThrow("timed out"),
    vi.advanceTimersByTimeAsync(15_000),
  ]);
  expect(vi.getTimerCount()).toBe(0);
});
