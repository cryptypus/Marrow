/** Checks for releases and manages in-app updates. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";

import { runCommand } from "../commands/registry";
import { flushBackups } from "../documents/backups";
import { host, messageOf, type UpdateCheck } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { flushSession } from "../stores/session";
import { setting, useSettings } from "../stores/settings";

type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "restarting"
  | "error";

interface UpdatesState {
  status: UpdateStatus;
  result?: UpdateCheck | undefined;
  error?: string | undefined;
  version?: string | undefined;
  canDownload: boolean;
}

export const useUpdates = create<UpdatesState>()(() => ({
  status: "idle",
  canDownload: false,
}));

const STARTUP_DELAY_MS = 4_000;
const PERIODIC_INTERVAL_MS = 6 * 60 * 60 * 1_000;

let startupTimer: ReturnType<typeof setTimeout> | undefined;
let periodicTimer: ReturnType<typeof setInterval> | undefined;
let started = false;

function promptRestart(version: string) {
  inform(`Marrow ${version} is ready. Restart to finish updating.`, {
    actions: [{ label: "Restart Marrow", run: () => runCommand("marrow.updates.restart") }],
  });
}

async function stageUpdate(silent: boolean) {
  useUpdates.setState({ status: "downloading" });
  try {
    const version = await host.updatesStage();
    if (version) {
      useUpdates.setState({ status: "ready", version, canDownload: false });
      promptRestart(version);
    } else {
      useUpdates.setState({ status: "upToDate", canDownload: false });
      if (!silent) inform("Marrow is up to date.");
    }
  } catch (error) {
    const message = messageOf(error);
    useUpdates.setState({ status: "error", error: message });
    if (!silent) notify(`Update failed: ${message}`);
  }
}

export async function downloadUpdate() {
  const { status, canDownload } = useUpdates.getState();
  if (!canDownload || ["checking", "downloading", "ready", "restarting"].includes(status)) return;
  await stageUpdate(false);
}

export async function restartForUpdate() {
  if (useUpdates.getState().status !== "ready") return;
  useUpdates.setState({ status: "restarting" });
  // End input before taking the final backup so a keystroke cannot race the restart.
  const previousInert = document.body.inert;
  document.body.inert = true;
  try {
    await flushSession();
    if (!(await flushBackups())) {
      throw new Error("Unsaved text could not be backed up. Save your work and try again.");
    }
    await host.updatesRestart();
  } catch (error) {
    useUpdates.setState({ status: "ready" });
    throw error;
  } finally {
    document.body.inert = previousInert;
  }
}

export async function checkForUpdates(options?: { silent?: boolean }) {
  const { status, version } = useUpdates.getState();
  if (["checking", "downloading", "restarting"].includes(status)) return;
  if (status === "ready" && version) {
    if (!options?.silent) promptRestart(version);
    return;
  }
  useUpdates.setState({ status: "checking", error: undefined, canDownload: false });
  try {
    const support = await host.updatesSupported();
    if (support === null && options?.silent) {
      useUpdates.setState({ status: "idle" });
      return;
    }
    const supported = support === true;
    const mode = setting("marrow.updates.mode");
    if (supported && mode === "auto") {
      await stageUpdate(options?.silent ?? false);
      return;
    }
    const result = await host.updatesCheck();
    useUpdates.setState({
      status: result.updateAvailable ? "available" : "upToDate",
      result,
      canDownload: supported && result.updateAvailable,
    });
    if (result.updateAvailable) {
      const actions = supported
        ? [{ label: "Download Update", run: () => runCommand("marrow.updates.download") }]
        : [];
      inform(`Marrow ${result.latestVersion} is available (you have ${result.currentVersion}).`, {
        actions: [
          ...actions,
          { label: "View release", run: () => void openUrl(result.releaseUrl) },
        ],
      });
    } else if (!options?.silent) {
      inform(`Marrow ${result.currentVersion} is up to date.`);
    }
  } catch (error) {
    const message = messageOf(error);
    useUpdates.setState({ status: "error", error: message });
    if (!options?.silent) notify(`Update check failed: ${message}`);
  }
}

function syncSchedule() {
  clearTimeout(startupTimer);
  clearInterval(periodicTimer);
  const mode = setting("marrow.updates.mode");
  if (mode === "manual") return;
  const { status, canDownload } = useUpdates.getState();
  if (mode === "auto" && canDownload && status !== "downloading") {
    void stageUpdate(true);
  }
  periodicTimer = setInterval(() => {
    void checkForUpdates({ silent: true });
  }, PERIODIC_INTERVAL_MS);
  if (setting("marrow.updates.checkOnStartup")) {
    startupTimer = setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, STARTUP_DELAY_MS);
  }
}

export function startUpdateChecks() {
  if (started) return;
  started = true;
  syncSchedule();
  useSettings.subscribe(({ values }, before) => {
    if (
      values["marrow.updates.mode"] !== before.values["marrow.updates.mode"] ||
      values["marrow.updates.checkOnStartup"] !== before.values["marrow.updates.checkOnStartup"]
    ) {
      syncSchedule();
    }
  });
}
