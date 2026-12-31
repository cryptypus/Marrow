/** What was resolved automatically, in words, and what a person can still do about it. */
import { decode } from "../documents/encoding";
import { documentId, modelOf } from "../documents/documents";
import { monaco } from "../editors/monaco";
import { host, messageOf, type Resolution } from "../host/bridge";
import { useEditors } from "../stores/editors";
import { inform, notify } from "../stores/notifications";
import { baseName } from "../utils/paths";
import { localPath, onLive, refreshHistory, useLive } from "./store";

export function inWords(entry: Resolution): string {
  const by = entry.by || "Someone";
  if (entry.standing === "undone") {
    return entry.event === "overlap" || entry.event === "merged"
      ? "One version was chosen instead of both"
      : "Taken back";
  }
  switch (entry.event) {
    case "merged":
      return `Your changes and ${by}'s were put together`;
    case "overlap":
      return `You and ${by} changed the same lines`;
    case "versions":
      return `${by} and someone else changed it at the same time`;
    case "kept":
      return `Deleted by one and edited by another, so it was kept`;
    case "deleted":
      return `Deleted by ${by}`;
    case "sameName":
      return `Another file has the name ${baseName(entry.otherPath ?? entry.path)}, so this one got a new name`;
    case "renamed":
      return `Renamed by two people. The other name was ${entry.otherPath ?? "not kept"}`;
    case "replaced":
      return entry.by ? `Replaced by ${entry.by}` : "Replaced by the project's version";
  }
}

/** What taking it back does, if it can be taken back. */
export function undoLabel(entry: Resolution): string | undefined {
  if (entry.standing === "undone") return undefined;
  switch (entry.event) {
    case "merged":
    case "overlap":
    case "replaced":
      return entry.mine ? "Bring back the version before" : undefined;
    case "kept":
      return "Delete it after all";
    case "deleted":
      return "Restore it";
    case "sameName":
    case "renamed":
      return entry.otherPath ? `Rename it to ${baseName(entry.otherPath)}` : undefined;
    case "versions":
      return undefined;
  }
}

/** Whether there are versions to look at beside each other. */
export const canCompare = (entry: Resolution) =>
  entry.event === "versions" || entry.mine !== null || entry.theirs !== null;

export async function undoResolution(entry: Resolution) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  await host.liveUndo(current, entry.number, null);
  await refreshHistory();
}

/** One of the versions, instead of what came out. */
export async function takeVersion(entry: Resolution, key: string) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  await host.liveUndo(current, entry.number, key);
  await refreshHistory();
}

export async function acceptResolution(entry: Resolution) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  await host.liveAccept(current, entry.number);
  await refreshHistory();
}

export async function textOfVersion(key: string | null): Promise<string | undefined> {
  const { current } = useLive.getState();
  if (current === undefined || key === null) return undefined;
  return decode(await host.liveVersion(current, key))?.text;
}

export function compareVersions(entry: Resolution) {
  const path = localPath(entry.path);
  useEditors.getState().open({ type: "versions", path, number: entry.number });
}

/** How long a language server may need to look at the result of a merge. */
const CHECK_MS = 4_000;

const errorsIn = (path: string) =>
  monaco.editor
    .getModelMarkers({ resource: monaco.Uri.file(path) })
    .filter(({ severity }) => severity === monaco.MarkerSeverity.Error);

/** Whose change a line of the result came with, if only one side had it. */
export function originOf(line: string, mine: string | undefined, theirs: string | undefined) {
  if (mine === undefined || theirs === undefined || line.trim() === "") return undefined;
  const has = (text: string) => text.split(/\r?\n/).includes(line);
  const [isMine, isTheirs] = [has(mine), has(theirs)];
  if (isMine === isTheirs) return undefined;
  return isMine ? "mine" : "theirs";
}

/** Says so when putting changes together broke something that worked on both sides. */
async function checkMerge(entry: Resolution) {
  const path = localPath(entry.path);
  if (!modelOf(documentId(path))) return;
  const before = new Set(errorsIn(path).map(({ message }) => message));
  await new Promise((resolve) => setTimeout(resolve, CHECK_MS));
  const fresh = errorsIn(path).filter(({ message }) => !before.has(message));
  const [first] = fresh;
  if (!first) return;
  const count = fresh.length === 1 ? "a new error" : `${fresh.length} new errors`;
  const [mine, theirs] = await Promise.all([entry.mine, entry.theirs].map(textOfVersion));
  const line = modelOf(documentId(path))?.getLineContent(first.startLineNumber) ?? "";
  const origin = originOf(line, mine, theirs);
  const from =
    origin === undefined
      ? "where both changes meet"
      : `from ${origin === "mine" ? "your" : `${entry.by || "the other"}'s`} change`;
  inform(
    `Putting changes together in ${entry.path} left ${count}: ${first.message} (line ${first.startLineNumber}, ${from})`,
    { actions: [{ label: "Compare", run: () => compareVersions(entry) }] },
  );
}

export function startHistory() {
  onLive("resolved", ({ entry }) => {
    if (entry.event === "overlap" || entry.event === "versions") {
      inform(`${entry.path}: ${inWords(entry)}. Both versions are kept.`, {
        actions: [{ label: "Compare", run: () => compareVersions(entry) }],
      });
    }
    if (entry.event === "merged" || entry.event === "overlap") {
      checkMerge(entry).catch((error: unknown) => notify(messageOf(error)));
    }
  });
}
