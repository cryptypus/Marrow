/** Checks GitHub Releases for newer versions of Marrow when enabled or requested. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";

import { host, messageOf, type UpdateCheck } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { setting, useSettings } from "../stores/settings";

export type UpdateStatus = "idle" | "checking" | "upToDate" | "available" | "error";

interface UpdatesState {
  status: UpdateStatus;
  result?: UpdateCheck | undefined;
  error?: string | undefined;
}

export const useUpdates = create<UpdatesState>()(() => ({
  status: "idle",
}));

const STARTUP_DELAY_MS = 4_000;
const PERIODIC_INTERVAL_MS = 6 * 60 * 60 * 1_000;

let startupTimer: ReturnType<typeof setTimeout> | undefined;
let periodicTimer: ReturnType<typeof setInterval> | undefined;
let started = false;

export async function checkForUpdates(options?: {
  silent?: boolean;
}): Promise<UpdateCheck | undefined> {
  if (useUpdates.getState().status === "checking") return useUpdates.getState().result;
  useUpdates.setState({ status: "checking", error: undefined });
  try {
    const result = await host.updatesCheck();
    useUpdates.setState({
      status: result.updateAvailable ? "available" : "upToDate",
      result,
      error: undefined,
    });
    if (result.updateAvailable) {
      const targetUrl = result.assetUrl ?? result.releaseUrl;
      const mode = setting("marrow.updates.mode");
      const label =
        mode === "auto" && result.assetUrl ? "Download installer" : "View release";
      inform(`Marrow ${result.latestVersion} is available (you have ${result.currentVersion}).`, {
        actions: [
          {
            label,
            run: () => void openUrl(targetUrl),
          },
          ...(result.assetUrl && result.assetUrl !== result.releaseUrl
            ? [{ label: "Release notes", run: () => void openUrl(result.releaseUrl) }]
            : []),
        ],
      });
    } else if (!options?.silent) {
      inform(`Marrow ${result.currentVersion} is up to date.`);
    }
    return result;
  } catch (error) {
    const message = messageOf(error);
    useUpdates.setState({ status: "error", error: message });
    if (!options?.silent) notify(`Update check failed: ${message}`);
    return undefined;
  }
}

function syncSchedule() {
  clearTimeout(startupTimer);
  clearInterval(periodicTimer);
  startupTimer = undefined;
  periodicTimer = undefined;
  const mode = setting("marrow.updates.mode");
  if (mode === "manual") return;
  periodicTimer = setInterval(() => {
    if (setting("marrow.updates.mode") !== "manual") {
      void checkForUpdates({ silent: true });
    }
  }, PERIODIC_INTERVAL_MS);
}

/** Starts background update checks according to the user's own settings. */
export function startUpdateChecks() {
  if (started) return;
  started = true;
  syncSchedule();
  if (setting("marrow.updates.mode") !== "manual" && setting("marrow.updates.checkOnStartup")) {
    startupTimer = setTimeout(() => {
      if (setting("marrow.updates.mode") !== "manual") {
        void checkForUpdates({ silent: true });
      }
    }, STARTUP_DELAY_MS);
  }
  useSettings.subscribe(({ values }, before) => {
    if (values["marrow.updates.mode"] !== before.values["marrow.updates.mode"]) {
      syncSchedule();
    }
  });
}
