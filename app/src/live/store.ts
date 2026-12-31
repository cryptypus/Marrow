/**
 * Live projects as this window knows them. The work happens in `marrow_host::live`; this asks it,
 * keeps what it says, and opens shared files through it.
 */
import { create } from "zustand";

import { installedCompilerVersions, useCompilers } from "../compilers/store";
import {
  becameLive,
  documentId,
  documentState,
  type LiveFile,
  liveFileGone,
  modelOf,
  noLongerLive,
  setLiveSource,
  useDocuments,
} from "../documents/documents";
import {
  type Audience,
  type FilterConfig,
  host,
  isHostError,
  type LiveProject,
  type LiveServer,
  type LiveSignal,
  type LiveText,
  messageOf,
  type Person,
  type Presence,
  type Resolution,
  type Role,
  type SharedTerminal,
  type TailscaleStatus,
} from "../host/bridge";
import { closeFolder, openFolder, pointTabsAt } from "../stores/files";
import { confirmDone, inform, notify, run, useNotifications } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { setting, useSettings } from "../stores/settings";
import { useShell } from "../stores/shell";
import { setComing, treeChanged } from "../stores/tree";
import { isInside, join, relativeTo, samePath } from "../utils/paths";
import { Binding } from "./binding";
import { fromBase64, toBase64 } from "./bytes";

export interface Joining {
  id: string;
  name: string;
  host: string;
  /** Opens where the user was, or in a window of its own. */
  here: boolean;
  /** The request is on its way. Before that, nobody can have said no. */
  isAsked: boolean;
}

interface LiveState {
  network: TailscaleStatus | undefined;
  servers: LiveServer[];
  /** Everything that is live on this computer, by project. */
  projects: Record<string, LiveProject>;
  /** The one whose folder this window shows. */
  current: string | undefined;
  /** By person, for the current project. */
  presences: Record<number, Presence>;
  /** When someone last changed a file, by person and file. */
  edited: Record<string, number>;
  /** Where shared files are, by number. */
  paths: Record<string, string>;
  /** Files that are part of the project and not here yet. */
  absent: ReadonlySet<string>;
  history: Resolution[];
  terminals: SharedTerminal[];
  following: number | undefined;
  joining: Joining[];
  /** Going live, or joining, right now. */
  busy: boolean;
}

export const useLive = create<LiveState>()(() => ({
  network: undefined,
  servers: [],
  projects: {},
  current: undefined,
  presences: {},
  edited: {},
  paths: {},
  absent: new Set(),
  history: [],
  terminals: [],
  following: undefined,
  joining: [],
  busy: false,
}));

const get = useLive.getState;

export const currentProject = (): LiveProject | undefined => {
  const { current, projects } = get();
  return current === undefined ? undefined : projects[current];
};
export const useCurrentProject = () =>
  useLive(({ current, projects }) => (current === undefined ? undefined : projects[current]));

export const personOf = (id: number): Person | undefined =>
  currentProject()?.people.find((person) => person.id === id);

/** Files that still have to come, be read or be written. A few are written all the time. */
export const filesOnTheirWay = ({ progress }: LiveProject): number => {
  const { missing, unread, unwritten } = progress;
  return missing + unread + (unwritten > 20 ? unwritten : 0);
};

/** Everyone but me on this device. */
export const others = (project: LiveProject): Person[] =>
  project.people.filter(({ id }) => id !== project.me.id);

/** The path of a file as everyone in the project names it. */
export function sharedPath(path: string, project = currentProject()): string | undefined {
  if (!project || !isInside(path, project.root) || samePath(path, project.root)) return undefined;
  return relativeTo(path, project.root).replaceAll("\\", "/");
}
export const localPath = (shared: string, project = currentProject()): string =>
  project ? join(project.root, ...shared.split("/")) : shared;

// Listening.

type Listener<K extends LiveSignal["signal"]> = (
  signal: Extract<LiveSignal, { signal: K }>,
) => void;
const listeners = new Map<string, Set<(signal: LiveSignal) => void>>();

/** For the other parts of live projects, such as cursors and terminals. */
export function onLive<K extends LiveSignal["signal"]>(kind: K, listener: Listener<K>) {
  const known = listeners.get(kind) ?? new Set();
  listeners.set(kind, known);
  known.add(listener as (signal: LiveSignal) => void);
}

function heard(signals: LiveSignal[]) {
  for (const signal of signals) {
    if ("id" in signal && signal.signal !== "changed" && signal.signal !== "notice") {
      if (signal.id !== get().current && signal.signal !== "typingRequest") continue;
    }
    for (const listener of listeners.get(signal.signal) ?? []) listener(signal);
  }
}

/** Reads something again when it changed, once at a time, and once more if it changed meanwhile. */
function reader(read: () => Promise<void>) {
  let running: Promise<void> | undefined;
  let again = false;
  const all = async () => {
    do {
      again = false;
      await read().catch((error: unknown) => console.warn(error));
    } while (again);
    running = undefined;
  };
  /** Done once everything that was true when it was called has been read. */
  return () => {
    if (running) again = true;
    else running = all();
    return running;
  };
}

const readServers = reader(async () => {
  useLive.setState({ servers: await host.liveServers() });
});
const readTerminals = reader(async () => {
  const { current } = get();
  if (current !== undefined) useLive.setState({ terminals: await host.liveTerminals(current) });
});
const readAbsent = reader(async () => {
  const { current } = get();
  const missing = currentProject()?.progress.missing ?? 0;
  const paths = current !== undefined && missing > 0 ? await host.liveAbsent(current) : [];
  if (paths.length > 0 || get().absent.size > 0) useLive.setState({ absent: new Set(paths) });
  // A long list is not read each time one of them arrives.
  if (paths.length > 200) await new Promise((resolve) => setTimeout(resolve, 1_000));
});
const readProjects = reader(async () => {
  const before = get().projects;
  // Only what was asked before the list was read can be missing from it because of a no.
  const asked = get().joining.filter(({ isAsked }) => isAsked);
  const views = await host.liveViews();
  const projects = Object.fromEntries(views.map((view) => [view.id, view]));
  useLive.setState({ projects });
  for (const view of views) noticed(view, before[view.id]);
  await follow();
  for (const { id, name, host: from } of asked) {
    if (projects[id] || !get().joining.some((one) => one.id === id)) continue;
    useLive.setState(({ joining }) => ({ joining: joining.filter((one) => one.id !== id) }));
    inform(`${from} did not let you into ${name}.`);
  }
});
export const refreshLive = () => readProjects();

/** What is said about someone who asks to join, until they are answered anywhere. */
const asking = new Map<number, number>();

const isListShown = () => {
  const { visible, view } = useShell.getState().layout.sidebar;
  return visible && view === "live";
};

/** What a change of a project means to the user. */
function noticed(view: LiveProject, before: LiveProject | undefined) {
  const isNew = (id: number) => !before?.requests.some((request) => request.id === id);
  for (const { id } of before?.requests ?? []) {
    if (view.requests.some((request) => request.id === id)) continue;
    useNotifications.getState().dismiss(asking.get(id) ?? -1);
    asking.delete(id);
  }
  for (const request of view.requests.filter(({ id }) => isNew(id))) {
    // The list of people asks the same question.
    if (view.id === get().current && isListShown()) continue;
    const answer = (role: Role | null, trust: boolean) => () =>
      run(() => host.liveAnswer(view.id, request.id, role, trust));
    const words = `${request.name} (${request.login}, ${request.device}) wants to join ${view.name}.`;
    const shown = inform(words, {
      actions: [
        { label: "Let in", run: answer("editor", false) },
        { label: "Let in to look", run: answer("viewer", false) },
        { label: "Always let in", run: answer("editor", true) },
        { label: "Refuse", run: answer(null, false) },
      ],
    });
    asking.set(request.id, shown);
  }
  if (view.offerFrom !== null && view.offerFrom !== before?.offerFrom) {
    const from = view.people.find(({ id }) => id === view.offerFrom)?.name ?? "The host";
    const answer = (yes: boolean) => () => run(() => host.liveAnswerOffer(view.id, yes));
    inform(`${from} asks you to host ${view.name} from now on.`, {
      actions: [
        { label: "Host it", run: answer(true) },
        { label: "No", run: answer(false) },
      ],
    });
  }
  const mine = get().joining.find(({ id }) => id === view.id);
  if (mine && view.standing.kind === "joined") {
    useLive.setState(({ joining }) => ({ joining: joining.filter(({ id }) => id !== view.id) }));
    run(() => openFolder(view.root, !mine.here));
  }
}

/**
 * Makes the window show what is live in its folder, or stop doing so. Only ever one at a time:
 * the last thing the window says it shows must be what it shows.
 */
const follow = reader(async () => {
  const root = projectRoot();
  const view = Object.values(get().projects).find(
    (one) => root !== null && samePath(one.root, root),
  );
  const { current } = get();
  if (view && view.id !== current) await enter(view);
  else if (!view && current !== undefined) await leaveCurrent();
});

type Entered = (project: LiveProject) => void;
const enterListeners = new Set<Entered>();
const leaveListeners = new Set<() => void>();
export const onEnter = (listener: Entered) => enterListeners.add(listener);
export const onLeave = (listener: () => void) => leaveListeners.add(listener);

/** Done once this window hears what happens. Before that, what it reads would soon be old. */
let hears: () => void;
const listening = new Promise<void>((resolve) => {
  hears = resolve;
});

async function enter(view: LiveProject) {
  await listening;
  await host.liveShow(view.id);
  useLive.setState({ current: view.id });
  const [presences, history] = await Promise.all([
    host.livePresences(view.id),
    host.liveHistory(view.id),
  ]);
  useLive.setState({
    presences: Object.fromEntries(presences.filter(([who]) => who !== view.me.id)),
    history,
  });
  void readTerminals();
  void readAbsent();
  void readPaths();
  tellTools();
  await Promise.all(
    Object.values(useDocuments.getState().all).map(({ id, input, status, live }) =>
      input.type === "file" && status === "ready" && !live ? attach(id, input.path) : undefined,
    ),
  );
  for (const listener of enterListeners) listener(view);
}

async function leaveCurrent() {
  await host.liveShow(null);
  useLive.setState({
    current: undefined,
    presences: {},
    edited: {},
    paths: {},
    absent: new Set(),
    history: [],
    terminals: [],
    following: undefined,
  });
  for (const listener of leaveListeners) listener();
  await Promise.all([...open.keys()].map((id) => detach(id)));
}

/** Everyone sees which compilers the host has, because other versions may build differently. */
function tellTools() {
  const project = currentProject();
  if (project?.isHost)
    void host.liveTools(project.id, installedCompilerVersions()).catch(console.warn);
}
useCompilers.subscribe(({ report }, before) => {
  if (report !== before.report) tellTools();
});

// Shared texts.

interface Open {
  binding: Binding;
  crlf: boolean;
  path: string;
}
/** By document. */
const open = new Map<string, Open>();

export const bindingOf = (id: string): Binding | undefined => open.get(id)?.binding;
export const bindingOfFile = (file: string): [string, Binding] | undefined => {
  for (const [id, { binding }] of open) if (binding.file === file) return [id, binding];
  return undefined;
};
export const lineEndsOf = (id: string): "CRLF" | "LF" | undefined => {
  const known = open.get(id);
  return known && (known.crlf ? "CRLF" : "LF");
};

/** Waiting for a file that is on its way. */
const waiting = new Set<() => void>();

async function readShared(project: LiveProject, path: string, waits?: (from: string) => void) {
  for (;;) {
    try {
      return await host.liveOpen(project.id, path);
    } catch (error) {
      if (!isHostError(error) || error.code !== "Unavailable") throw error;
      waits?.(project.people.find(({ isHost }) => isHost)?.name ?? "the host");
      await new Promise<void>((resolve) => {
        waiting.add(resolve);
        setTimeout(resolve, 1_000);
      });
    }
    if (get().current !== project.id) return null;
  }
}

function makeBinding(project: LiveProject, text: LiveText): Binding {
  return new Binding(text.file, text.version, fromBase64(text.state), (update) => {
    if (get().current !== project.id) return;
    changedHere(text.file);
    host
      .liveEdit(project.id, text.file, text.version, toBase64(update))
      .catch((error: unknown) => notify(messageOf(error)));
  });
}

const editListeners = new Set<(file: string) => void>();
/** Told each time something is typed into a shared file here. */
export const onEditHere = (listener: (file: string) => void) => editListeners.add(listener);
const changedHere = (file: string) => {
  for (const listener of editListeners) listener(file);
};

function asLiveFile(id: string, path: string, text: LiveText, binding: Binding): LiveFile {
  return {
    text: binding.text.toString(),
    encoding: text.bom ? "utf8bom" : "utf8",
    readonly: !text.mayEdit,
    bind: (model) => {
      open.get(id)?.binding.destroy();
      open.set(id, { binding, crlf: text.crlf, path });
      useLive.setState(({ paths }) => ({
        paths: { ...paths, [text.file]: sharedPath(path) ?? path },
      }));
      binding.bind(model, text.mayEdit);
    },
  };
}

/** An open file is shared from now on, or shows another version than before. */
async function attach(id: string, path: string) {
  const project = currentProject();
  const shared = sharedPath(path, project);
  if (!project || shared === undefined) return;
  const model = modelOf(id);
  const typed = model?.getVersionId();
  const text = await readShared(project, shared).catch((error: unknown) => {
    notify(`${shared} could not be shared: ${messageOf(error)}`);
    return null;
  });
  const state = documentState(id);
  if (!text || !state || !model || modelOf(id) !== model) return;
  const known = open.get(id);
  if (known?.binding.file === text.file && known.binding.version === text.version) {
    known.binding.receive(fromBase64(text.state));
    return;
  }
  const binding = makeBinding(project, text);
  // Unsaved text of someone who may only look stays theirs, on this computer.
  if (state.dirty && !text.mayEdit) {
    binding.destroy();
    return;
  }
  const isUntouched = !state.dirty && model.getVersionId() === typed;
  if (known || isUntouched) {
    // Nothing here that the project does not have, so what it has counts.
    binding.adopt(model);
  }
  becameLive(id, asLiveFile(id, path, text, binding));
}

async function detach(id: string) {
  const known = open.get(id);
  if (!known) return;
  open.delete(id);
  await noLongerLive(id, known.crlf);
}

function closeText(id: string) {
  open.get(id)?.binding.destroy();
  open.delete(id);
}
useDocuments.subscribe(({ all }) => {
  for (const id of open.keys()) if (!all[id]) closeText(id);
});

/** Files are opened through the project while it is live. */
function startTexts() {
  setLiveSource({
    open: (path, waits) => {
      const project = currentProject();
      const shared = sharedPath(path, project);
      if (!project || shared === undefined) return undefined;
      return readShared(project, shared, waits).then((text) => {
        if (!text) return undefined;
        const id = documentId(path);
        const moved = [...open].find(([, one]) => one.binding.file === text.file);
        // The same file under another name keeps its undo.
        if (moved && moved[0] !== id && moved[1].binding.version === text.version) {
          open.delete(moved[0]);
          return asLiveFile(id, path, text, moved[1].binding);
        }
        return asLiveFile(id, path, text, makeBinding(project, text));
      });
    },
  });
}

async function fileMoved(from: string, to: string) {
  const id = documentId(localPath(from));
  const next = localPath(to);
  const state = documentState(id);
  if (!state || documentId(next) === id) {
    if (state) pointTabsAt(id, next);
    return;
  }
  const { openMoved, closeDocument } = await import("../documents/documents");
  await openMoved(id, next);
  pointTabsAt(id, next);
  closeDocument(id);
}

// Where shared files are, for the icons of people.

const wantedPaths = new Set<string>();
const readPaths = reader(async () => {
  const { current } = get();
  const files = [...new Set([...wantedPaths, ...Object.keys(get().paths)])];
  wantedPaths.clear();
  if (current === undefined || files.length === 0) return;
  const found = await host.livePaths(current, files);
  const paths: Record<string, string> = {};
  for (const [index, file] of files.entries()) {
    const path = found[index];
    if (path) paths[file] = path;
  }
  useLive.setState({ paths });
});
function knowPathsOf(presence: Presence) {
  const { paths } = get();
  for (const place of [presence.place, ...presence.open]) {
    if (place.kind === "file" && paths[place.file] === undefined) wantedPaths.add(place.file);
  }
  if (wantedPaths.size > 0) void readPaths();
}

// Starting, stopping and joining.

/** Whether the network is there. If not, the view says what to do. */
async function isReady(): Promise<boolean> {
  const network = await host.liveNetwork(true);
  useLive.setState({ network });
  if (network.state === "running") return true;
  useShell.getState().showView("live");
  return false;
}

export async function refreshNetwork() {
  useLive.setState({ network: await host.liveNetwork(true) });
}

export async function lookForServers() {
  await refreshNetwork();
  await host.liveLook();
  await readServers();
}

/** What the sheet before going live for the first time shows. */
export interface GoLive {
  root: string;
  audience: Audience;
  filter: FilterConfig;
  /** Left out the last time, and shared now. */
  newlyShared: string[];
}
export const useGoLive = create<{ sheet: GoLive | undefined }>()(() => ({ sheet: undefined }));

export const USUAL_FILTER: FilterConfig = {
  respectGitignore: true,
  excludeSecrets: true,
  excludeBuildAndDeps: true,
  forceInclude: [],
};

/** One click, except the first time and when something would be shared that was not before. */
export async function goLive() {
  const root = projectRoot();
  if (root === null) {
    notify("Open a folder first. Going live shares the open folder.");
    return;
  }
  const project = currentProject();
  if (project) {
    useShell.getState().showView("live");
    return;
  }
  if (!(await isReady())) return;
  const before = await host.liveBefore(root);
  if (before?.wasHost && before.newlyShared.length === 0) {
    await goLiveNow(root, null, null);
    return;
  }
  const sheet = {
    root,
    audience: before?.wasHost ? before.audience : { kind: "everyone" as const },
    filter: before?.wasHost ? before.filter : USUAL_FILTER,
    newlyShared: before?.wasHost ? before.newlyShared : [],
  };
  useGoLive.setState({ sheet });
}

export async function goLiveNow(
  root: string,
  audience: Audience | null,
  filter: FilterConfig | null,
) {
  useLive.setState({ busy: true });
  try {
    const view = await host.liveGo(root, audience, filter);
    await refreshLive();
    confirmDone(`${view.name} is live`);
  } finally {
    useLive.setState({ busy: false });
  }
}

export async function stopLive(project = currentProject()) {
  if (!project) return;
  const inside = others(project).filter(({ isAway }) => !isAway).length;
  if (project.isHost && inside > 0) {
    const people = inside === 1 ? "1 other person is" : `${inside} others are`;
    const choice = await ask(
      `Stop being live?`,
      `${people} inside ${project.name}. They keep their copy, and can go on once it is live again.`,
      [{ id: "stop", label: "Stop", primary: true }],
    );
    if (!choice) return;
  }
  const isGoing = !project.isHost && isUnsaved(project.root);
  if (isGoing) {
    const lost = [
      project.standing.kind === "joined" && project.isSame
        ? ""
        : "Some of your changes may not have reached the host yet.",
      project.alone > 0
        ? `${project.alone} ${project.alone === 1 ? "file is" : "files are"} only here.`
        : "",
    ].filter(Boolean);
    const words = ["Its files are deleted from this computer.", ...lost].join(" ");
    const choice = await ask(`Leave ${project.name}?`, words, [
      { id: "leave", label: "Leave", primary: true },
    ]);
    if (!choice) return;
  }
  await host.liveLeave(project.id);
  await refreshLive();
  if (!isGoing) return;
  await host.liveDiscard(project.root);
  if (samePath(projectRoot() ?? "", project.root)) await closeFolder();
}

/** The project whose place on this computer is being chosen. */
export const useJoining = create<{ server: LiveServer | undefined }>()(() => ({
  server: undefined,
}));

const unsavedFolder = () => join(useProject.getState().boot.dataDir, "live-unsaved");

/** Whether a folder is a copy that goes when the user leaves. */
export const isUnsaved = (root: string) => isInside(root, unsavedFolder());

/** Where a project would go, in a folder or as a copy that is not kept. */
export function folderFor(server: LiveServer, parent?: string | null): Promise<string> {
  const chosen = setting("live.folder");
  const usual = chosen === "" ? join(useProject.getState().boot.home, "Marrow") : chosen;
  const inside = parent === null ? unsavedFolder() : (parent ?? usual);
  return host.liveFolder(server.project, server.name, inside);
}

const isRunning = (server: LiveServer) => {
  const running = get().projects[server.project];
  return running && running.standing.kind !== "ended" ? running : undefined;
};

/** Asks where to save a project, or shows it if it is live here. */
export async function askToJoin(server: LiveServer) {
  if (!(await isReady())) return;
  const running = isRunning(server);
  if (!running) useJoining.setState({ server });
  else if (get().current !== running.id) await showProject(running);
}

/** Removes a copy that is not kept, once the user agrees. */
export async function discardCopy(root: string) {
  const choice = await ask("Remove this copy?", "Its files are deleted from this computer.", [
    { id: "remove", label: "Remove", primary: true },
  ]);
  if (!choice) return;
  await host.liveDiscard(root);
  if (samePath(projectRoot() ?? "", root)) await closeFolder();
}

/** Joins, in a folder of its own unless one is given. */
export async function joinServer(server: LiveServer, folder?: string) {
  if (!(await isReady())) return;
  const running = isRunning(server);
  if (running) {
    if (get().current !== running.id) await showProject(running);
    return;
  }
  const root = folder ?? (await folderFor(server));
  const here = projectRoot() === null || samePath(projectRoot() ?? "", root);
  const joining = {
    id: server.project,
    name: server.name,
    host: server.host,
    here,
    isAsked: false,
  };
  useLive.setState((state) => ({
    joining: [...state.joining.filter(({ id }) => id !== joining.id), joining],
  }));
  try {
    await host.liveJoin(server.address, server.project, root);
    useLive.setState((state) => ({
      joining: state.joining.map((one) =>
        one.id === joining.id ? { ...one, isAsked: true } : one,
      ),
    }));
  } catch (error) {
    useLive.setState((state) => ({
      joining: state.joining.filter(({ id }) => id !== joining.id),
    }));
    throw error;
  }
  await refreshLive();
}

export async function cancelJoining(id: string) {
  useLive.setState(({ joining }) => ({ joining: joining.filter((one) => one.id !== id) }));
  await host.liveLeave(id);
  await refreshLive();
}

/** Shows a live project in this window or the one that already has it. */
export const showProject = (project: LiveProject) =>
  openFolder(project.root, projectRoot() !== null);

/** Goes on with a folder that was live when Marrow ended. Waits for Tailscale if need be. */
async function resume() {
  const root = projectRoot();
  if (root === null) return;
  for (;;) {
    try {
      const view = await host.liveResume(root);
      if (view) await refreshLive();
      return;
    } catch {
      useLive.setState({ network: await host.liveNetwork(true) });
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}

export async function startLive() {
  startTexts();
  onLive("servers", () => void readServers());
  onLive("changed", () => {
    void readProjects().then(readAbsent);
  });
  onLive("files", () => {
    void readPaths();
    void readAbsent();
  });
  onLive("terminals", () => void readTerminals());
  onLive("text", ({ file, version, update }) => {
    const binding = bindingOfFile(file)?.[1];
    if (binding?.version === version) binding.receive(fromBase64(update));
  });
  onLive("reload", ({ file, path }) => {
    for (const resolve of waiting) resolve();
    waiting.clear();
    const known = bindingOfFile(file);
    const here = known?.[0] ?? (path === null ? undefined : documentId(localPath(path)));
    const state = here === undefined ? undefined : documentState(here);
    if (state?.status === "ready" && state.input.type === "file") {
      void attach(state.id, state.input.path);
    }
  });
  onLive("moved", ({ from, to }) => {
    run(() => fileMoved(from, to));
    treeChanged([localPath(from), localPath(to)]);
  });
  onLive("removed", ({ path, by }) => {
    const id = documentId(localPath(path));
    treeChanged([localPath(path)]);
    if (!open.has(id)) return;
    closeText(id);
    liveFileGone(id);
    inform(`${by || "Someone"} deleted ${path}. Its text is still open here.`);
  });
  onLive("presence", ({ who, presence }) => {
    useLive.setState(({ presences: { [who]: _old, ...rest } }) => ({
      presences: presence ? { ...rest, [who]: presence } : rest,
    }));
    if (!presence) return;
    knowPathsOf(presence);
    if (presence.isTyping && presence.place.kind === "file") {
      const key = `${who} ${presence.place.file}`;
      useLive.setState(({ edited }) => ({ edited: { ...edited, [key]: Date.now() } }));
    }
  });
  let reading: ReturnType<typeof setTimeout> | undefined;
  onLive("resolved", ({ entry }) => {
    // A deleted folder brings one for each file, so they are read together.
    if (entry.event === "deleted") {
      reading ??= setTimeout(() => {
        reading = undefined;
        void refreshHistory();
      }, 200);
      return;
    }
    useLive.setState(({ history }) => ({
      history: [...history.filter(({ number }) => number !== entry.number), entry],
    }));
  });
  onLive("notice", ({ text }) => inform(text));
  await host.liveSubscribe(heard);
  hears();
  await host.liveKeepRunning(setting("live.keepRunning"));
  useSettings.subscribe(({ values }, before) => {
    if (values["live.keepRunning"] !== before.values["live.keepRunning"]) {
      void host.liveKeepRunning(values["live.keepRunning"]);
    }
    if (values["live.discovery"] && !before.values["live.discovery"]) void lookForServers();
  });
  setComing((folder) => {
    const shared = sharedPath(folder);
    if (shared === undefined) return false;
    return [...get().absent].some((path) => path.startsWith(`${shared}/`));
  });
  void resume();
  await refreshLive();
  // Asks Tailscale who is there, and them what they have live. Nothing else leaves the computer.
  if (setting("live.discovery")) await lookForServers();
}

/** Reads the history again, after something in it was undone or chosen. */
export async function refreshHistory() {
  const { current } = get();
  if (current !== undefined) useLive.setState({ history: await host.liveHistory(current) });
}

/** What is part of the project and not on this disk yet, by the folder it belongs in. */
export function comingByFolder(absent: ReadonlySet<string>): Map<string, Map<string, boolean>> {
  /** Names in each folder, and whether each is a folder itself. */
  const found = new Map<string, Map<string, boolean>>();
  const add = (path: string, isFolder: boolean) => {
    const cut = path.lastIndexOf("/");
    const folder = cut === -1 ? "" : path.slice(0, cut);
    const names = found.get(folder);
    const name = path.slice(cut + 1);
    if (names?.has(name)) return;
    if (names) names.set(name, isFolder);
    else {
      found.set(folder, new Map([[name, isFolder]]));
      if (folder !== "") add(folder, true);
    }
  };
  for (const path of absent) add(path, false);
  return found;
}
