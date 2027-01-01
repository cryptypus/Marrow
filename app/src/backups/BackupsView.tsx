import {
  AlertCircle,
  Archive,
  CheckCircle2,
  FolderOutput,
  GitBranch,
  History,
  LoaderCircle,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  LockOpen,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import type { BackupTrigger } from "../host/bridge";
import { IconButton } from "../components/IconButton";
import { runCommand } from "../commands/registry";
import type { ViewProps } from "../components/Sidebar";
import { useLive } from "../live/store";
import { run } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { useSetting, useSettings } from "../stores/settings";
import { menuFor } from "../menus/registry";
import { Menu } from "../components/Menu";
import {
  addFolderDestination,
  addGitRemoteDestination,
  addTailscaleDestination,
  compareSnapshotFile,
  createSnapshotNow,
  inspectSnapshot,
  refreshSnapshots,
  removeDestination,
  restoreOneFile,
  restoreWholeProject,
  useBackups,
} from "./store";

/** Why a snapshot was made. */
const REASONS: Record<BackupTrigger, string> = {
  manual: "made by you",
  scheduled: "automatic",
  preJoin: "before joining",
  preSync: "before syncing",
  preRestore: "before restoring",
};

export function BackupsView({ tools }: ViewProps) {
  const { snapshots, destinations, selectedId, diffs, busy, lastError, passphrase } = useBackups();
  const automatic = useSetting("marrow.backups.enabled");
  const settingsLocked = useSettings((state) => state.locked);
  const locking = passphrase !== "";
  const tailscalePeers = useLive((state) => state.network?.peers);
  const ownPeers = useMemo(
    () => (tailscalePeers ?? []).filter((p) => p.isOwnDevice && p.ips.length > 0),
    [tailscalePeers],
  );
  const [addingGit, setAddingGit] = useState(false);
  const [gitUrl, setGitUrl] = useState("");
  const [gitBranch, setGitBranch] = useState("marrow-backups");
  const [restoringTarget, setRestoringTarget] = useState<string | null>(null);
  const [inspectingId, setInspectingId] = useState<string | null>(null);

  const root = projectRoot();

  useEffect(() => {
    if (root) void refreshSnapshots();
  }, [root]);

  if (!root) {
    return (
      <p className="px-4 pt-2 text-xs text-secondary">
        Open a project folder to manage snapshots and encrypted backups.
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4">
      {tools &&
        createPortal(
          <>
            <IconButton
              label="Create snapshot now"
              icon={Plus}
              disabled={busy}
              onClick={() => run(() => createSnapshotNow("manual", "Manual snapshot"))}
            />
            <IconButton
              label="Refresh snapshots"
              icon={RefreshCw}
              onClick={() => run(refreshSnapshots)}
            />
          </>,
          tools,
        )}

      {lastError && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-1.5 rounded-[3px] border border-critical/60 p-2 text-xs text-critical"
        >
          <AlertCircle size={13} className="mt-0.5 flex-none" />
          <span className="min-w-0 flex-1 break-words">{lastError}</span>
        </div>
      )}

      <button
        type="button"
        disabled={busy}
        className="button button-primary mb-3 flex w-full items-center justify-center gap-1.5"
        onClick={() => run(() => createSnapshotNow("manual", "Manual snapshot"))}
      >
        {busy ? (
          <LoaderCircle size={13} className="motion-safe:animate-spin" />
        ) : (
          <Archive size={13} />
        )}
        {busy ? "Creating snapshot…" : "Create snapshot now"}
      </button>

      <section
        aria-label="Backup controls"
        className="mb-3 divide-y divide-border rounded-[3px] border border-border text-xs"
      >
        <div className="flex items-center justify-between gap-2 p-2.5">
          <span className="font-semibold">Automatic backups</span>
          <button
            type="button"
            role="switch"
            aria-label="Automatic backups"
            aria-checked={automatic}
            disabled={settingsLocked}
            className="button min-w-11"
            onClick={() => runCommand("marrow.backups.toggleAutomatic")}
          >
            {automatic ? "On" : "Off"}
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 p-2.5">
          <div>
            <div className="font-semibold">Off-device encryption</div>
            <p role="status" className={locking ? "text-added" : "text-secondary"}>
              {locking ? "Locking on for this session" : "Passphrase needed"}
            </p>
          </div>
          <IconButton
            label={locking ? "Change backup passphrase" : "Set backup passphrase"}
            icon={locking ? Lock : LockOpen}
            disabled={busy}
            onClick={() => runCommand("marrow.backups.setPassphrase")}
          />
        </div>
        {locking && (
          <button
            type="button"
            className="button m-2"
            disabled={busy}
            onClick={() => runCommand("marrow.backups.forgetPassphrase")}
          >
            Forget passphrase
          </button>
        )}
      </section>

      {/* Extra Backup Destinations */}
      <section className="mb-3 space-y-1.5">
        <div className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
          Extra destinations
        </div>
        {destinations.map((dest) => (
          <div
            key={dest.id}
            className="flex items-center justify-between gap-1.5 rounded-[3px] border border-border px-2 py-1 text-xs"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {dest.kind === "folder" ? (
                <FolderOutput size={12} className="flex-none text-secondary" />
              ) : dest.kind === "tailscalePeer" ? (
                <Monitor size={12} className="flex-none text-added" />
              ) : (
                <GitBranch size={12} className="flex-none text-modified" />
              )}
              <span className="truncate">{dest.label}</span>
            </div>
            <IconButton
              label={`Remove ${dest.label}`}
              icon={Trash2}
              size={12}
              onClick={() => removeDestination(dest.id)}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className="button h-6 px-2 text-[11px]"
            onClick={() => run(() => addFolderDestination(true))}
          >
            + Folder / drive
          </button>
          <button
            type="button"
            className="button h-6 px-2 text-[11px]"
            onClick={() => setAddingGit((v) => !v)}
          >
            + Git remote
          </button>
          {ownPeers.map((peer) => (
            <button
              key={peer.id}
              type="button"
              className="button h-6 px-2 text-[11px]"
              onClick={() => peer.ips[0] && addTailscaleDestination(peer.deviceName, peer.ips[0])}
            >
              + {peer.deviceName}
            </button>
          ))}
        </div>
        {addingGit && (
          <div className="space-y-1.5 rounded-[3px] border border-border p-2 text-xs">
            <p className="text-[11px] text-secondary">
              Uses an isolated backup repository so your own Git branches are never modified.
            </p>
            <input
              className="field w-full text-xs"
              placeholder="Git remote URL or bare repo path"
              value={gitUrl}
              onChange={(e) => setGitUrl(e.target.value)}
            />
            <input
              className="field w-full text-xs"
              placeholder="Backup branch (e.g. marrow-backups)"
              value={gitBranch}
              onChange={(e) => setGitBranch(e.target.value)}
            />
            <div className="flex gap-1">
              <button
                type="button"
                className="button button-primary h-6 px-2 text-[11px]"
                disabled={!gitUrl.trim()}
                onClick={() => {
                  addGitRemoteDestination(gitUrl, gitBranch);
                  setGitUrl("");
                  setAddingGit(false);
                }}
              >
                Add remote
              </button>
              <button
                type="button"
                className="button h-6 px-2 text-[11px]"
                onClick={() => setAddingGit(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Snapshot History */}
      <section className="space-y-1.5">
        <div className="flex items-center gap-1 text-[11px] font-semibold tracking-wide text-secondary uppercase">
          <History size={11} />
          History ({snapshots.length})
        </div>
        {snapshots.length === 0 ? (
          <p className="text-xs text-secondary">No snapshots</p>
        ) : (
          snapshots.map((snap) => {
            const selected = snap.id === selectedId;
            const date = new Date(snap.createdAt * 1000).toLocaleString();
            return (
              <Menu key={snap.id} entries={() => menuFor("backup", snap)}>
                <div className="rounded-[3px] border border-border">
                  <button
                    type="button"
                    className={`flex w-full flex-col gap-0.5 px-2.5 py-2 text-left text-xs ${
                      selected ? "bg-active" : "hover:bg-hover"
                    }`}
                    onClick={() => {
                      if (selected) {
                        useBackups.setState({ selectedId: null, diffs: [] });
                        return;
                      }
                      setInspectingId(snap.id);
                      run(async () => {
                        try {
                          await inspectSnapshot(snap.id);
                        } finally {
                          setInspectingId((cur) => (cur === snap.id ? null : cur));
                        }
                      });
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{date}</span>
                      <span className="rounded-[3px] bg-hover px-1.5 text-[10px] text-secondary">
                        {REASONS[snap.trigger]}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-secondary">
                      <span>{snap.fileCount} files</span>
                      <span>·</span>
                      <span>{(snap.archiveBytes / 1024).toFixed(1)} KB</span>
                      {snap.encrypted && <Lock size={10} className="text-accent" />}
                    </div>
                    {snap.destinations.length > 0 && (
                      <div className="mt-1 space-y-0.5">
                        {snap.destinations.map((d) => (
                          <div
                            key={d.destinationId}
                            className={`flex items-center gap-1 text-[10px] ${
                              d.ok ? "text-added" : "text-critical"
                            }`}
                          >
                            {d.ok ? <CheckCircle2 size={10} /> : <AlertCircle size={10} />}
                            <span className="truncate">
                              {d.label}: {d.message}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </button>

                  {selected && (
                    <div className="space-y-1.5 border-t border-border p-2 text-xs">
                      <button
                        type="button"
                        disabled={restoringTarget !== null}
                        className="button flex w-full items-center justify-center gap-1 text-xs"
                        onClick={() => {
                          setRestoringTarget(snap.id);
                          run(async () => {
                            try {
                              await restoreWholeProject(snap.id);
                            } finally {
                              setRestoringTarget(null);
                            }
                          });
                        }}
                      >
                        {restoringTarget === snap.id ? (
                          <LoaderCircle size={12} className="motion-safe:animate-spin" />
                        ) : (
                          <RotateCcw size={12} />
                        )}
                        {restoringTarget === snap.id ? "Restoring…" : "Restore whole project"}
                      </button>
                      {inspectingId === snap.id ? (
                        <p className="flex items-center gap-1.5 py-1 text-[11px] text-secondary">
                          <LoaderCircle size={11} className="motion-safe:animate-spin" />
                          Loading snapshot files…
                        </p>
                      ) : (
                        <div className="max-h-52 space-y-0.5 overflow-y-auto">
                          {diffs.map((entry) => {
                            const fileKey = `${snap.id}:${entry.path}`;
                            return (
                              <div
                                key={entry.path}
                                className="flex items-center justify-between gap-1 rounded-[3px] px-1 py-0.5 hover:bg-hover"
                              >
                                <button
                                  type="button"
                                  className="data min-w-0 flex-1 truncate text-left text-[11px]"
                                  title={`Compare ${entry.path} (${entry.status})`}
                                  disabled={entry.status === "onlyInProject"}
                                  onClick={() =>
                                    run(() => compareSnapshotFile(snap.id, entry.path))
                                  }
                                >
                                  {entry.path}
                                </button>
                                <span
                                  className={`text-[10px] ${
                                    entry.status === "modified"
                                      ? "text-modified"
                                      : entry.status === "onlyInSnapshot"
                                        ? "text-added"
                                        : entry.status === "onlyInProject"
                                          ? "text-critical"
                                          : "text-secondary"
                                  }`}
                                >
                                  {entry.status === "onlyInSnapshot"
                                    ? "deleted"
                                    : entry.status === "onlyInProject"
                                      ? "new"
                                      : entry.status}
                                </span>
                                {entry.status !== "onlyInProject" && (
                                  <IconButton
                                    label={
                                      restoringTarget === fileKey
                                        ? `Restoring ${entry.path}…`
                                        : `Restore ${entry.path}`
                                    }
                                    icon={restoringTarget === fileKey ? LoaderCircle : RotateCcw}
                                    disabled={restoringTarget !== null}
                                    size={11}
                                    onClick={() => {
                                      setRestoringTarget(fileKey);
                                      run(async () => {
                                        try {
                                          await restoreOneFile(snap.id, entry.path);
                                        } finally {
                                          setRestoringTarget(null);
                                        }
                                      });
                                    }}
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Menu>
            );
          })
        )}
      </section>
    </div>
  );
}
