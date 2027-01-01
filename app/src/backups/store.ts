/**
 * Project backups store: automatic scheduled & safety snapshots, folder/Tailscale/Git
 * destinations, off-device encryption, history inspection, file diffing, and restore.
 */
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

import {
  type BackupDestination,
  type BackupTrigger,
  host,
  messageOf,
  type SnapshotDiffEntry,
  type SnapshotMeta,
} from "../host/bridge";
import { useEditors } from "../stores/editors";
import { confirmDone, notify } from "../stores/notifications";
import { ask, askText } from "../stores/overlay";
import { projectRoot } from "../stores/project";
import { setting } from "../stores/settings";
import { loadTree } from "../stores/tree";
import { join } from "../utils/paths";

const ENCRYPTION_KEY_WARNING =
  "Keep a copy of this passphrase somewhere safe. Marrow holds it in memory for this session and cannot recover encrypted copies if you lose it.";

interface BackupsState {
  snapshots: SnapshotMeta[];
  destinations: BackupDestination[];
  selectedId: string | null;
  diffs: SnapshotDiffEntry[];
  loading: boolean;
  busy: boolean;
  lastError: string | null;
  /** Session-only passphrase held in memory (never written to disk). */
  passphrase: string;
}

const DEST_STORAGE_KEY = "marrow.backupDestinations.v1";

function loadSavedDestinations(): BackupDestination[] {
  try {
    const raw = localStorage.getItem(DEST_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BackupDestination[]) : [];
  } catch {
    return [];
  }
}

function saveDestinations(destinations: BackupDestination[]) {
  try {
    localStorage.setItem(DEST_STORAGE_KEY, JSON.stringify(destinations));
  } catch {
    // Ignore storage quota issues.
  }
}

export const useBackups = create<BackupsState>()(() => ({
  snapshots: [],
  destinations: loadSavedDestinations(),
  selectedId: null,
  diffs: [],
  loading: false,
  busy: false,
  lastError: null,
  passphrase: "",
}));

export async function setBackupPassphrase() {
  const passphrase = await askText({
    title: "Set backup passphrase",
    description: ENCRYPTION_KEY_WARNING,
    value: "",
    secret: true,
    action: "Continue",
  });
  if (passphrase === undefined) return;
  const confirm = await askText({
    title: "Confirm backup passphrase",
    value: "",
    secret: true,
    check: (value) => (value === passphrase ? undefined : "Passphrases do not match."),
    action: "Turn on locking",
  });
  if (confirm === passphrase) useBackups.setState({ passphrase });
}

export function forgetBackupPassphrase() {
  useBackups.setState({ passphrase: "" });
}

let scheduleTimer: ReturnType<typeof setInterval> | undefined;

export function startBackupScheduler() {
  if (scheduleTimer) clearInterval(scheduleTimer);
  void refreshSnapshots();
  const minutes = Math.max(5, setting("marrow.backups.intervalMinutes"));
  scheduleTimer = setInterval(() => {
    if (!setting("marrow.backups.enabled")) return;
    const root = projectRoot();
    if (root) void createSnapshotNow("scheduled", "Automatic scheduled snapshot");
  }, minutes * 60_000);
}

export async function refreshSnapshots() {
  const root = projectRoot();
  if (!root) {
    useBackups.setState({ snapshots: [], diffs: [], selectedId: null });
    return;
  }
  useBackups.setState({ loading: true });
  try {
    const snapshots = await host.backupList(root);
    useBackups.setState({ snapshots, lastError: null });
  } catch (error) {
    useBackups.setState({ lastError: messageOf(error) });
  } finally {
    useBackups.setState({ loading: false });
  }
}

export async function createSafetyBackup(folder: string, trigger: BackupTrigger) {
  await host.backupCreate(
    folder,
    {
      trigger,
      note: trigger === "preJoin" ? "Before joining a live project" : "Before incoming sync",
      excludeSecrets: false,
      encrypted: false,
      passphrase: null,
      retention: {
        retentionDays: setting("marrow.backups.retentionDays"),
        maxSpaceMb: setting("marrow.backups.maxSpaceMb"),
      },
    },
    [],
    null,
  );
  if (projectRoot() === folder) await refreshSnapshots();
}

export async function createSnapshotNow(
  trigger: BackupTrigger = "manual",
  note: string | null = null,
) {
  const root = projectRoot();
  if (!root) return;
  const { destinations, passphrase } = useBackups.getState();
  const needsPassphrase = destinations.some(
    (d) =>
      d.kind === "tailscalePeer" || d.kind === "gitRemote" || (d.kind === "folder" && d.encrypted),
  );
  if (needsPassphrase && passphrase.trim() === "") {
    const msg = "Enter an encryption passphrase before backing up to off-device destinations.";
    useBackups.setState({ lastError: msg });
    notify(msg);
    return;
  }

  useBackups.setState({ busy: true, lastError: null });
  try {
    const meta = await host.backupCreate(
      root,
      {
        trigger,
        note,
        excludeSecrets: setting("marrow.backups.excludeSecrets"),
        encrypted: false,
        passphrase: passphrase || null,
        retention: {
          retentionDays: setting("marrow.backups.retentionDays"),
          maxSpaceMb: setting("marrow.backups.maxSpaceMb"),
        },
      },
      destinations,
      passphrase || null,
    );
    const failed = meta.destinations.filter((d) => !d.ok);
    if (failed.length > 0) {
      const summary = failed.map((d) => `${d.label}: ${d.message}`).join("; ");
      useBackups.setState({ lastError: summary });
      notify(`Backup saved locally, but off-device copy failed: ${summary}`);
    } else if (trigger === "manual") {
      confirmDone(`Saved snapshot (${meta.fileCount} files)`);
    }
    await refreshSnapshots();
  } catch (error) {
    const msg = messageOf(error);
    useBackups.setState({ lastError: msg });
    notify(`Backup failed: ${msg}`);
  } finally {
    useBackups.setState({ busy: false });
  }
}

export async function inspectSnapshot(snapshotId: string) {
  const root = projectRoot();
  if (!root) return;
  useBackups.setState({ selectedId: snapshotId, diffs: [], lastError: null });
  try {
    const diffs = await host.backupDiff(root, snapshotId, useBackups.getState().passphrase || null);
    useBackups.setState({ diffs });
  } catch (error) {
    const msg = messageOf(error);
    useBackups.setState({ lastError: msg });
    notify(`Could not inspect snapshot: ${msg}`);
  }
}

/** Opens a side-by-side Monaco comparison between a file in the snapshot and the live workspace. */
export async function compareSnapshotFile(snapshotId: string, relPath: string) {
  const root = projectRoot();
  if (!root) return;
  const oldText = await host.backupReadFile(
    root,
    snapshotId,
    relPath,
    useBackups.getState().passphrase || null,
  );
  const absPath = join(root, relPath);
  const { boot } = (await import("../stores/project")).useProject.getState();
  const previewPath = join(boot.dataDir, "snapshot-preview", snapshotId, relPath);
  await host.write(previewPath, new TextEncoder().encode(oldText), {
    create: true,
    overwrite: true,
  });
  useEditors.getState().open({
    type: "snapshotDiff",
    path: absPath,
    snapshotPath: previewPath,
  });
}

export async function restoreOneFile(snapshotId: string, relPath: string) {
  const root = projectRoot();
  if (!root) return;
  const choice = await ask(
    `Restore “${relPath}”?`,
    "Marrow will take an automatic safety snapshot first, then replace the file with the snapshot's version.",
    [{ id: "restore", label: `Restore ${relPath}`, primary: true }],
  );
  if (choice !== "restore") return;
  await host.backupRestoreFile(root, snapshotId, relPath, useBackups.getState().passphrase || null);
  confirmDone(`Restored ${relPath}`);
  await Promise.all([refreshSnapshots(), inspectSnapshot(snapshotId), loadTree()]);
}

export async function restoreWholeProject(snapshotId: string) {
  const root = projectRoot();
  if (!root) return;
  const choice = await ask(
    "Restore entire project from this snapshot?",
    "Marrow will take an automatic safety snapshot of your current files first, then restore every tracked file to this snapshot's state. Your .git folder is never modified.",
    [{ id: "restore", label: "Restore whole project", primary: true }],
  );
  if (choice !== "restore") return;
  await host.backupRestoreProject(root, snapshotId, useBackups.getState().passphrase || null);
  confirmDone("Project restored (safety snapshot saved)");
  await Promise.all([refreshSnapshots(), inspectSnapshot(snapshotId), loadTree()]);
}

export async function addFolderDestination(encrypted: boolean) {
  const chosen = await openDialog({
    directory: true,
    title: "Choose folder or drive for backups",
  });
  if (!chosen || Array.isArray(chosen)) return;
  const dest: BackupDestination = {
    kind: "folder",
    id: `dest-${Date.now()}`,
    label: chosen,
    path: chosen,
    encrypted,
  };
  const destinations = [...useBackups.getState().destinations, dest];
  saveDestinations(destinations);
  useBackups.setState({ destinations });
}

export function addTailscaleDestination(deviceName: string, address: string, port = 47319) {
  const dest: BackupDestination = {
    kind: "tailscalePeer",
    id: `dest-${Date.now()}`,
    label: `Tailscale: ${deviceName}`,
    address,
    port,
    deviceName,
  };
  const destinations = [...useBackups.getState().destinations, dest];
  saveDestinations(destinations);
  useBackups.setState({ destinations });
}

export function addGitRemoteDestination(remoteUrl: string, branch: string) {
  const dest: BackupDestination = {
    kind: "gitRemote",
    id: `dest-${Date.now()}`,
    label: `Git: ${branch}`,
    remoteUrl: remoteUrl.trim(),
    branch: branch.trim() || "marrow-backups",
  };
  const destinations = [...useBackups.getState().destinations, dest];
  saveDestinations(destinations);
  useBackups.setState({ destinations });
}

export function removeDestination(id: string) {
  const destinations = useBackups.getState().destinations.filter((d) => d.id !== id);
  saveDestinations(destinations);
  useBackups.setState({ destinations });
}
