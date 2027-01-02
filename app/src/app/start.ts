/** Starts everything in the order it depends on each other. */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { copyInto } from "../stores/fileOperations";

import "../commands/all";

import { startAskBox } from "../agents/askBox";
import { startActions } from "../agents/doAction";
import { registerDebugHover } from "../debug/marks";
import { startDebugger } from "../debug/store";
import { startFixes } from "../agents/fixed";
import { startChat } from "../agents/chat";
import { startCompletions } from "../agents/completions";
import { startFollowingAgents } from "../agents/follow";
import { resumeLocalModel, syncLocalModel } from "../agents/localModels";
import { startAgents } from "../agents/store";
import { startBackupScheduler } from "../backups/store";
import { detectProjectCompilers } from "../compilers/store";
import { applyZoom } from "../commands/all";
import { runCommand } from "../commands/registry";
import { startParts } from "../components/parts";
import { loadShortcuts, rebuildShortcuts, shortcutsChanged } from "../commands/shortcuts";
import { flushBackups } from "../documents/backups";
import { filesChanged, onDidOpen, useDocuments } from "../documents/documents";
import { applyTheme, monaco } from "../editors/monaco";
import { codeFont, watchIndentation } from "../editors/options";
import { onGitFailure } from "../git/actions";
import { refreshGit, refreshGitSoon, useGit } from "../git/store";
import { host, messageOf, nextId, type Target, type WatchEvent } from "../host/bridge";
import { startLanguages, stopServers, tellServers } from "../languages/servers";
import { startLiveProjects } from "../live/start";
import { allTabs } from "../layout/editors";
import { watchProblems } from "../panels/markers";
import { startPluginEditorFeatures } from "../plugins/editorFeatures";
import { paintPluginAppearance, pluginAppearance, usePlugins } from "../plugins/store";
import { useEditors } from "../stores/editors";
import { openFile, setBeforeLeaving, watchDocuments } from "../stores/files";
import { notify, run } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { useProject } from "../stores/project";
import { loadTimeline } from "../sessions/timeline";
import {
  connectTerminalLayout,
  flushSession,
  restorePendingTerminals,
  scheduleSave,
  startSession,
  useSession,
} from "../stores/session";
import { loadSettings, setting, settingsChanged, useSettings } from "../stores/settings";
import { expand, loadTree, treeChanged } from "../stores/tree";
import { restoreTerminalLayout, restyleTerminals, useTerminals } from "../terminals/terminals";
import { serializeTerminalLayout } from "../terminals/tree";
import { startUpdateChecks } from "../updates/store";
import { activePatterns } from "../utils/globs";
import { baseName, isInside, join, parentOf, pathKey, setPlatform } from "../utils/paths";
import { viewedFilesChanged } from "../viewers/file";
import { documentEdited, watchFocus } from "./autosave";
import { startInternalDrag } from "./internalDrag";
import { startMacMenu } from "./macMenu";
import { publishState } from "./state";

const system = window.matchMedia("(prefers-color-scheme: light)");
const systemContrast = window.matchMedia("(prefers-contrast: more)");

function showTheme() {
  const chosen = pluginAppearance()?.base ?? setting("workbench.colorTheme");
  const brightness = system.matches ? "light" : "dark";
  const like = systemContrast.matches ? `high-contrast-${brightness}` : brightness;
  document.documentElement.dataset["theme"] = chosen === "system" ? like : chosen;
  paintPluginAppearance();
  applyTheme();
  restyleTerminals();
}

export async function start() {
  const boot = await host.boot();
  setPlatform(boot.platform);
  startInternalDrag();
  const root = boot.folder;
  useProject.setState({ boot, root });
  await loadSettings(boot.dataDir, root);
  showTheme();
  usePlugins.subscribe((state, before) => {
    const appearance = pluginAppearance(state);
    if (JSON.stringify(appearance) === JSON.stringify(pluginAppearance(before))) return;
    showTheme();
    const fontFamily = codeFont(useSettings.getState().values);
    const fontSize = appearance?.codeSize ?? setting("editor.fontSize");
    for (const editor of monaco.editor.getEditors()) editor.updateOptions({ fontFamily, fontSize });
  });
  startParts();
  startPluginEditorFeatures();
  system.addEventListener("change", showTheme);
  systemContrast.addEventListener("change", showTheme);
  await loadShortcuts();

  watchIndentation();
  watchDocuments();
  watchProblems();
  watchFocus();
  onDidOpen(({ id }, model) => {
    model.onDidChangeContent(() => documentEdited(id));
  });
  onGitFailure((error) => notify(messageOf(error)));
  useSettings.subscribe(({ values }, before) => {
    if (values === before.values) return;
    showTheme();
    if (values["marrow.keymap"] !== before.values["marrow.keymap"]) rebuildShortcuts();
    if (values["window.zoomLevel"] !== before.values["window.zoomLevel"]) void applyZoom();
    if (values["files.exclude"] !== before.values["files.exclude"]) void loadTree();
    if (values["git.enabled"] !== before.values["git.enabled"]) void refreshGit();
    const chat = values["ai.models"][values["ai.model.chat"]];
    const previousChat = before.values["ai.models"][before.values["ai.model.chat"]];
    if (
      values["ai.enabled"] !== before.values["ai.enabled"] ||
      chat?.model !== previousChat?.model ||
      chat?.url !== previousChat?.url ||
      chat?.provider !== previousChat?.provider
    )
      run(syncLocalModel);
  });

  connectTerminalLayout({
    save: () =>
      setting("terminal.integrated.enablePersistentSessions")
        ? serializeTerminalLayout(useTerminals.getState())
        : undefined,
    restore: (saved) => {
      if (setting("terminal.integrated.enablePersistentSessions")) restoreTerminalLayout(saved);
    },
  });
  // The terminal panel may be open from last time and needs a shell at once.
  const [shells] = await Promise.all([host.shells(), startSession(), watchDisk(refreshGit())]);
  useProject.setState({ shells });
  restorePendingTerminals();
  useTerminals.subscribe((state, before) => {
    if (state.tabs !== before.tabs || state.active !== before.active || state.pane !== before.pane) {
      scheduleSave();
    }
  });
  loadTimeline(root);
  openTargets(boot.files);
  // Files named on the command line, while their folder is already open here.
  void getCurrentWindow().listen<Target[]>("open-files", ({ payload }) => openTargets(payload));
  let highlighted: Element | undefined;
  await getCurrentWindow().onDragDropEvent(({ payload }) => {
    highlighted?.removeAttribute("data-file-drop");
    highlighted = undefined;
    if (payload.type === "leave") return;
    const { x, y } = payload.position;
    const hit = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
    const tree = hit?.closest('[data-view="explorer"] [role="tree"]');
    if (tree && root) {
      if (hit?.closest("input")) return;
      const row = hit?.closest<HTMLElement>("[data-row]");
      if (payload.type !== "drop") {
        highlighted = row ?? tree;
        highlighted.setAttribute("data-file-drop", "copy");
        return;
      }
      const path = row?.dataset.row;
      const folder = path ? (row.hasAttribute("aria-expanded") ? path : parentOf(path)) : root;
      if (payload.paths.length && isInside(folder, root)) {
        run(async () => {
          await copyInto(payload.paths, folder);
          if (folder !== root) await expand(folder);
        });
      }
      return;
    }
    if (payload.type !== "drop") {
      highlighted = document.body;
      highlighted.setAttribute("data-file-drop", "open");
      return;
    }
    const group = hit?.closest<HTMLElement>("[data-group]")?.dataset["group"];
    runCommand("marrow.files.openDropped", { paths: payload.paths, ...(group ? { group } : {}) });
  });
  if (allTabs(useEditors.getState().layout).length === 0 && root === null) {
    const { welcomed } = useSession.getState();
    useEditors.getState().open({ type: welcomed ? "welcome" : "setup" });
  }
  watchClosing();
  void getCurrentWindow().setTitle(root === null ? "Marrow" : `${baseName(root)} - Marrow`);
  if (boot.platform === "darwin") startMacMenu();
  publishState();
}

function openTargets(targets: Target[]) {
  for (const { path, line, column } of targets) {
    openFile(path, { ...(line ? { line } : {}), ...(column ? { column } : {}) });
  }
}

/** What can wait until the window is drawn. */
export async function startLater() {
  run(resumeLocalModel);
  if (setting("window.zoomLevel") !== 0) void applyZoom();
  await loadTree();
  startLanguages();
  void startDebugger();
  registerDebugHover();
  run(startLiveProjects);
  startAgents();
  startFollowingAgents();
  startChat();
  startAskBox();
  startFixes();
  startActions();
  startCompletions();
  startBackupScheduler();
  startUpdateChecks();
  void detectProjectCompilers(true);
}

const activeWatches = new Set<number>();

/** Notices what other programs do to files. */
async function watchDisk(gitReady: Promise<void>) {
  const { boot, root } = useProject.getState();
  const excludes = activePatterns(setting("files.watcherExclude"));
  let recovering = false;
  let needsRefresh = false;
  const recover = async () => {
    needsRefresh = true;
    if (recovering) return;
    recovering = true;
    try {
      while (needsRefresh) {
        needsRefresh = false;
        const paths = allTabs(useEditors.getState().layout).flatMap(({ input }) =>
          input.type === "file" ? [input.path] : [],
        );
        const documents = Object.values(useDocuments.getState().all).flatMap(({ input }) =>
          input.type === "file" ? [input.path] : [],
        );
        const checked = filesChanged(documents);
        viewedFilesChanged(paths);
        await Promise.all([
          checked,
          loadTree(),
          loadSettings(boot.dataDir, root),
          loadShortcuts(),
          refreshGit(),
        ]);
      }
    } finally {
      recovering = false;
    }
  };
  const listen = (event: WatchEvent) => {
    if (event.event === "lost") {
      run(recover);
      return;
    }
    const paths = event.changes.map(({ path }) => path);
    void filesChanged(paths);
    viewedFilesChanged(paths);
    settingsChanged(paths);
    shortcutsChanged(paths);
    tellServers(event.changes);
    const { top } = useGit.getState();
    const git = top === undefined ? undefined : join(top, ".git");
    // Git writes to its own folder all the time. Only these files change what is shown.
    const matters = (path: string) =>
      git === undefined || !isInside(path, git) || /(?:HEAD|index|refs|packed-refs)/.test(path);
    if (paths.some(matters)) refreshGitSoon();
    // 0 is a change of the text, which the tree does not show.
    const moved = event.changes.flatMap(({ path, type }) => (type === 0 ? [] : [path]));
    if (moved.length > 0) treeChanged(moved);
  };
  const watch = (path: string, recursive: boolean) => {
    const id = nextId();
    activeWatches.add(id);
    return host
      .watch(id, path, { recursive, excludes: recursive ? excludes : [] }, listen)
      .catch((error: unknown) => {
        activeWatches.delete(id);
        notify(
          `Changes in ${baseName(path)} by other programs are not noticed: ${messageOf(error)}`,
        );
      });
  };
  await Promise.all([watch(boot.dataDir, false), root === null ? undefined : watch(root, true)]);
  // Git can be slow to discover a repository above the project folder.
  void gitReady.then(() => {
    const { top } = useGit.getState();
    if (top !== undefined && root !== null && !isInside(top, root) && activeWatches.size > 0)
      return watch(join(top, ".git"), false);
  });

  // Files from elsewhere are watched through their folders while they are open.
  const outside = new Map<string, number>();
  const follow = () => {
    const wanted = new Map(
      Object.values(useDocuments.getState().all).flatMap(({ input }) => {
        if (input.type !== "file" || (root !== null && isInside(input.path, root))) return [];
        const folder = parentOf(input.path);
        return [[pathKey(folder), folder] as const];
      }),
    );
    for (const [key, id] of outside) {
      if (wanted.has(key)) continue;
      outside.delete(key);
      activeWatches.delete(id);
      void host.unwatch(id);
    }
    for (const [key, folder] of wanted) {
      if (outside.has(key) || key === pathKey(boot.dataDir)) continue;
      const id = nextId();
      outside.set(key, id);
      activeWatches.add(id);
      host.watch(id, folder, { recursive: false, excludes: [] }, listen).catch((err) => {
        outside.delete(key);
        activeWatches.delete(id);
        console.warn(err);
      });
    }
  };
  follow();
  let lastDocKeys = Object.keys(useDocuments.getState().all).sort().join("\0");
  useDocuments.subscribe(({ all }) => {
    const nextDocKeys = Object.keys(all).sort().join("\0");
    if (nextDocKeys !== lastDocKeys) {
      lastDocKeys = nextDocKeys;
      follow();
    }
  });
}

let leaving = false;

async function mayLeave(): Promise<boolean> {
  // Only one caller can act on the answer, even if close and folder switch overlap.
  if (leaving) return false;
  leaving = true;
  try {
    return await prepareToLeave();
  } finally {
    leaving = false;
  }
}

async function prepareToLeave(): Promise<boolean> {
  const isSafe = await flushBackups();
  if (!isSafe) {
    const message = "Unsaved text could not be backed up. Closing now loses it.";
    const choice = await ask("Close anyway?", message, [
      { id: "close", label: "Close and lose it" },
    ]);
    if (!choice) return false;
  }
  await flushSession();
  const watches = [...activeWatches];
  activeWatches.clear();
  await Promise.allSettled(watches.map((id) => host.unwatch(id)));
  await Promise.race([stopServers(), new Promise((resolve) => setTimeout(resolve, 1_000))]);
  return true;
}

function watchClosing() {
  setBeforeLeaving(mayLeave);
  void getCurrentWindow().onCloseRequested(async (event) => {
    event.preventDefault();
    if (await mayLeave()) await getCurrentWindow().destroy();
  });
}
