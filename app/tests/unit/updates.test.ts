import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { flushBackups } from "../../src/documents/backups";
import { host } from "../../src/host/bridge";
import { DEFAULTS, merge, problemWith } from "../../src/settings/schema";
import { useNotifications } from "../../src/stores/notifications";
import type { flushSession } from "../../src/stores/session";
import { useSettings } from "../../src/stores/settings";
import {
  checkForUpdates,
  downloadUpdate,
  restartForUpdate,
  startUpdateChecks,
  useUpdates,
} from "../../src/updates/store";

vi.mock("../../src/host/bridge", async (original) => {
  const bridge = await original<typeof import("../../src/host/bridge")>();
  return {
    ...bridge,
    host: {
      ...bridge.host,
      updatesSupported: vi.fn<typeof host.updatesSupported>(),
      updatesCheck: vi.fn<typeof host.updatesCheck>(),
      updatesStage: vi.fn<typeof host.updatesStage>(),
      updatesRestart: vi.fn<typeof host.updatesRestart>(),
    },
  };
});
vi.mock("../../src/documents/backups", () => ({ flushBackups: vi.fn<typeof flushBackups>() }));
vi.mock("../../src/stores/session", () => ({ flushSession: vi.fn<typeof flushSession>() }));

describe("update settings", () => {
  it("defaults to automatic updates with checkOnStartup enabled", () => {
    expect(DEFAULTS["marrow.updates.mode"]).toBe("auto");
    expect(DEFAULTS["marrow.updates.checkOnStartup"]).toBe(true);
  });

  it("validates update mode values", () => {
    expect(problemWith("marrow.updates.mode", "auto")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "notify")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "manual")).toBeUndefined();
    expect(problemWith("marrow.updates.mode", "always")).toContain("must be one of");
  });

  it("ignores project-level overrides for update settings (ownOnly)", () => {
    const merged = merge(
      { "marrow.updates.mode": "manual", "marrow.updates.checkOnStartup": false },
      { "marrow.updates.mode": "auto", "marrow.updates.checkOnStartup": true },
    );
    expect(merged.settings["marrow.updates.mode"]).toBe("manual");
    expect(merged.settings["marrow.updates.checkOnStartup"]).toBe(false);
    expect(merged.problems).toHaveLength(2);
  });
});

describe("in-app updates", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSettings.setState({ values: DEFAULTS });
    useUpdates.setState({ status: "idle", canDownload: false });
    useNotifications.setState({ items: [] });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("prepares the signed update and offers a restart without restarting", async () => {
    vi.mocked(host.updatesSupported).mockResolvedValue(true);
    vi.mocked(host.updatesStage).mockResolvedValue("1.2.3");
    await checkForUpdates({ silent: true });
    expect(host.updatesStage).toHaveBeenCalledOnce();
    expect(host.updatesRestart).not.toHaveBeenCalled();
    expect(useUpdates.getState().status).toBe("ready");
    expect(useNotifications.getState().items[0]?.actions?.[0]?.label).toBe("Restart Marrow");
  });

  it("keeps an isolated instance from checking in the background", async () => {
    vi.mocked(host.updatesSupported).mockResolvedValue(null);
    await checkForUpdates({ silent: true });
    expect(host.updatesStage).not.toHaveBeenCalled();
    expect(host.updatesCheck).not.toHaveBeenCalled();
  });

  it("retains the ready update when unsaved text could not be backed up", async () => {
    const body = { inert: false };
    vi.stubGlobal("document", { body });
    useUpdates.setState({ status: "ready", version: "1.2.3" });
    vi.mocked(flushBackups).mockResolvedValue(false);
    await expect(restartForUpdate()).rejects.toThrow("could not be backed up");
    expect(host.updatesRestart).not.toHaveBeenCalled();
    expect(useUpdates.getState().status).toBe("ready");
    expect(body.inert).toBe(false);
  });

  it("does not notify on silent background staging errors", async () => {
    vi.mocked(host.updatesSupported).mockResolvedValue(true);
    vi.mocked(host.updatesStage).mockRejectedValue(new Error("offline"));
    await checkForUpdates({ silent: true });
    expect(useUpdates.getState().status).toBe("error");
    expect(useNotifications.getState().items).toHaveLength(0);
  });

  it("downloads an available update in notify mode and prompts to restart", async () => {
    useSettings.setState({ values: { ...DEFAULTS, "marrow.updates.mode": "notify" } });
    vi.mocked(host.updatesSupported).mockResolvedValue(true);
    vi.mocked(host.updatesCheck).mockResolvedValue({
      currentVersion: "0.1.6",
      latestVersion: "0.1.7",
      updateAvailable: true,
      releaseUrl: "https://example.com/release",
      releaseName: null,
      publishedAt: null,
      assetUrl: null,
      assetName: null,
    });
    vi.mocked(host.updatesStage).mockResolvedValue("0.1.7");

    await checkForUpdates({ silent: true });
    expect(useUpdates.getState().canDownload).toBe(true);
    expect(useNotifications.getState().items[0]?.actions?.[0]?.label).toBe("Download Update");

    vi.useFakeTimers();
    try {
      startUpdateChecks();
      const pending = downloadUpdate();
      useSettings.setState({ values: DEFAULTS });
      await pending;
      expect(host.updatesStage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    expect(useUpdates.getState().status).toBe("ready");
    expect(useUpdates.getState().version).toBe("0.1.7");
    expect(useNotifications.getState().items.at(-1)?.actions?.[0]?.label).toBe("Restart Marrow");
  });
});
