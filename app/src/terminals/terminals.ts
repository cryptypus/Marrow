/** The shells that are running, and how they are laid out in the panel. */
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type IMarker, Terminal as Xterm } from "@xterm/xterm";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";

import { codeFont } from "../editors/options";
import { host, messageOf, nextId, type Shell, type TerminalLaunch } from "../host/bridge";
import { notify, run } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { isMac, projectRoot, useProject } from "../stores/project";
import { changeSetting, setting, useSettings } from "../stores/settings";
import { baseName, samePath } from "../utils/paths";
import { fileLinks } from "./links";
import { sizeTeller, whileChanging } from "./refresh";
import { terminalTheme } from "./theme";
import {
  addSubTerminalToLayout,
  addTerminalTab,
  moveTerminalIntoView,
  removeTerminalFromLayout,
  reparentTerminal,
  separateTerminalFromView,
  splitIntoTab,
  tabContaining,
  type RemoteTerminalInfo,
  type SavedTerminalLayout,
  type TerminalInfo,
  type TerminalLayoutState,
  type TerminalTab,
} from "./tree";

export type { RemoteTerminalInfo, TerminalInfo, TerminalTab };

interface TerminalsState extends TerminalLayoutState {
  /** The field for finding text is open. */
  finding: boolean;
  /** Collapsed parent nodes in the terminal tree view. */
  collapsed: number[];
  /** User explicitly toggled the terminal tree sidebar. */
  treePinned: boolean | undefined;
}

export const useTerminals = create<TerminalsState>()(() => ({
  all: {},
  tabs: [],
  active: undefined,
  pane: undefined,
  finding: false,
  collapsed: [],
  treePinned: undefined,
}));

interface Live {
  xterm: Xterm;
  fit: FitAddon;
  search: SearchAddon;
  /** Moved between places in the page, so that a hidden terminal keeps running. */
  element: HTMLElement;
  opened: boolean;
  /** The font has loaded, so its size is known. No shell starts before. */
  measured?: boolean;
  /** The line at the top while the size changes, or the end. */
  place?: IMarker | "end";
  /** Characters of output that it has drawn. */
  drawn: number;
  cancelStartup?: () => void;
  /** Of a terminal of someone else, whose size counts. */
  size?: { cols: number; rows: number };
}

const live = new Map<number, Live>();
export const terminalOf = (id: number) => live.get(id);

/** Set by the shared terminals, which know where keys for someone else's terminal go. */
let typeRemote: (remote: RemoteTerminalInfo, data: string) => void = () => undefined;
let closeRemote: (remote: RemoteTerminalInfo) => void = () => undefined;
let renamed: (shared: string, title: string) => void = () => undefined;
export function connectRemote(hooks: {
  type: typeof typeRemote;
  close: typeof closeRemote;
  rename: typeof renamed;
}) {
  typeRemote = hooks.type;
  closeRemote = hooks.close;
  renamed = hooks.rename;
}

export const patchTerminal = (id: number, change: Partial<TerminalInfo>) =>
  useTerminals.setState(({ all }) => {
    const info = all[id];
    return info ? { all: { ...all, [id]: { ...info, ...change } } } : {};
  });

/** The shell that a value of the setting means: a name, a path, or nothing for the system's own. */
export function shellFor(value: string, shells: Shell[]): Shell | undefined {
  const wanted = value.trim();
  if (wanted === "") return shells[0];
  const known = shells.find(({ path, name }) => samePath(path, wanted) || name === wanted);
  return (
    known ?? { name: baseName(wanted).replace(/\.exe$/i, ""), path: wanted, args: [], icon: "" }
  );
}

export const defaultShell = () =>
  shellFor(setting("terminal.integrated.shell"), useProject.getState().shells);

/** What new terminals run from now on. Those that are open keep their shell. */
export const setDefaultShell = (value: string) =>
  changeSetting("terminal.integrated.shell", value === "" ? undefined : value);

/** Lets the user find a shell that Marrow did not. */
export async function browseForShell() {
  const path = await openDialog({ title: "Choose a program for new terminals" });
  if (path) await setDefaultShell(path);
}

export interface NewTerminal {
  cwd?: string;
  /** The name or path of a shell. */
  shell?: string;
  /** Typed into the shell once it is ready. */
  run?: string;
  /** Parent terminal id if created as a sub-terminal. */
  parentId?: number;
}

/** How long a shell may stay silent before what was typed is sent anyway. */
const READY_MS = 1_500;
/** How long its first output must have paused. The prompt is there by then. */
const QUIET_MS = 120;
/** How much output is confirmed at once. */
const ACKNOWLEDGE = 20_000;

function resolveShell(requested?: string): Shell | undefined {
  const { shells } = useProject.getState();
  const usual = defaultShell();
  if (!requested) return usual;
  const known = [...shells, ...(usual ? [usual] : [])].find(
    ({ name, path }) => name === requested || samePath(path, requested),
  );
  return known ?? usual;
}

function createXterm(cwd: string): {
  xterm: Xterm;
  fit: FitAddon;
  search: SearchAddon;
  element: HTMLElement;
} {
  const { boot } = useProject.getState();
  const { values } = useSettings.getState();
  const xterm = new Xterm({
    allowProposedApi: true,
    fontFamily: codeFont(values),
    fontSize: values["terminal.integrated.fontSize"],
    scrollback: values["terminal.integrated.scrollback"],
    lineHeight: 1.15,
    cursorBlink: true,
    // Wide icons of prompts stay in their place, and `clear` keeps what can be scrolled back to.
    rescaleOverlappingGlyphs: true,
    scrollOnEraseInDisplay: true,
    macOptionIsMeta: false,
    drawBoldTextInBrightColors: true,
    minimumContrastRatio: 4.5,
    theme: terminalTheme(),
    ...(boot.windowsBuild
      ? { windowsPty: { backend: "conpty" as const, buildNumber: boot.windowsBuild } }
      : {}),
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  xterm.loadAddon(fit);
  xterm.loadAddon(search);
  xterm.loadAddon(new Unicode11Addon());
  xterm.unicode.activeVersion = "11";
  const withKey = (event: MouseEvent) => (isMac() ? event.metaKey : event.ctrlKey);
  xterm.loadAddon(
    new WebLinksAddon((event, address) => {
      if (withKey(event)) run(() => openUrl(address));
    }),
  );
  xterm.registerLinkProvider(fileLinks(xterm, cwd, withKey));
  const element = document.createElement("div");
  element.className = "h-full w-full";
  return { xterm, fit, search, element };
}

function launchTerminal(options: NewTerminal): TerminalInfo | undefined {
  const { boot } = useProject.getState();
  const shell = resolveShell(options.shell);
  if (!shell) {
    notify("No shell was found on this computer.");
    return undefined;
  }
  const cwd = options.cwd ?? projectRoot() ?? boot.home;
  const info = prepareTerminal(shell.name, cwd);
  const begin = start(
    info.id,
    {
      program: shell.path,
      args: shell.args,
      cwd,
      env: { TERM_PROGRAM: "Marrow", COLORTERM: "truecolor" },
    },
    options.run,
  );
  starts.set(info.id, () => {
    starts.delete(info.id);
    begin().catch((error: unknown) => startFailed(info, error));
  });
  return {
    ...info,
    shellPath: shell.path,
    ...(options.parentId !== undefined ? { parentId: options.parentId } : {}),
  };
}

function prepareTerminal(name: string, cwd: string): TerminalInfo {
  const id = nextId();
  const { xterm, fit, search, element } = createXterm(cwd);
  element.dataset["terminal"] = String(id);
  live.set(id, { xterm, fit, search, element, opened: false, drawn: 0 });
  xterm.onTitleChange((title) => {
    patchTerminal(id, { title });
    const shared = useTerminals.getState().all[id]?.shared;
    if (shared) renamed(shared, title);
  });
  xterm.attachCustomKeyEventHandler((event) => handleKey(xterm, event));
  return { id, name, title: "", ended: undefined, cwd };
}

function startFailed({ id, name }: TerminalInfo, error: unknown) {
  live.get(id)?.cancelStartup?.();
  patchTerminal(id, { ended: messageOf(error) });
  live.get(id)?.xterm.write(`\r\n${name} could not be started: ${messageOf(error)}\r\n`);
}

type TerminalProgram = Omit<TerminalLaunch, "cols" | "rows">;

/** Starts an adapter's command directly in a PTY, keeping every argument separate. */
export async function startDebugTerminal(name: string, program: TerminalProgram) {
  const info = prepareTerminal(name, program.cwd);
  useTerminals.setState((state) => ({ ...state, ...addTerminalTab(state, info) }));
  requestAnimationFrame(() => {
    if (useTerminals.getState().pane === info.id) focusTerminal(info.id);
  });
  try {
    return await start(info.id, program)();
  } catch (error) {
    startFailed(info, error);
    throw error;
  }
}

/** Shows a terminal of someone else, in a tab of its own. */
export function openRemoteTerminal(name: string, remote: RemoteTerminalInfo): number {
  const existing = remotePane(remote.id);
  if (existing) {
    focusOrShowTerminal(existing.id);
    return existing.id;
  }
  const id = nextId();
  const cwd = projectRoot() ?? useProject.getState().boot.home;
  const { xterm, fit, search, element } = createXterm(cwd);
  // Its owner's system wraps the lines, not this one.
  xterm.options.windowsPty = {};
  element.dataset["terminal"] = String(id);
  element.classList.add("overflow-auto");
  const size = { cols: xterm.cols, rows: xterm.rows };
  live.set(id, { xterm, fit, search, element, opened: false, drawn: 0, size });
  xterm.attachCustomKeyEventHandler((event) => handleKey(xterm, event));
  xterm.onData((data) => typeRemote(remote, data));
  const info: TerminalInfo = { id, name, title: "", ended: undefined, remote };
  useTerminals.setState((state) => ({ ...state, ...addTerminalTab(state, info) }));
  return id;
}

export const remotePane = (remote: string): TerminalInfo | undefined =>
  Object.values(useTerminals.getState().all).find((info) => info.remote?.id === remote);

/** Draws output of someone else's terminal. With a size it is a whole screen. */
export function drawRemote(
  id: number,
  bytes: Uint8Array,
  size: [number, number] | null,
  drawn: () => void,
) {
  const terminal = live.get(id);
  if (!terminal) return;
  if (size) {
    terminal.xterm.reset();
    resizeRemote(id, ...size);
  }
  if (bytes.length > 0) terminal.xterm.write(bytes, drawn);
  else drawn();
}

export function resizeRemote(id: number, cols: number, rows: number) {
  const terminal = live.get(id);
  if (!terminal?.size) return;
  terminal.size = { cols, rows };
  terminal.xterm.resize(Math.max(2, cols), Math.max(1, rows));
  fitTerminal(terminal);
}

/** Smaller letters are better than broken lines, down to where they can still be read. */
const SMALLEST_LETTERS = 8;

/** Fills its place. Someone else's terminal keeps its size, and gets smaller letters instead. */
function fitTerminal({ xterm, fit, size, element }: Live) {
  if (!size) {
    fit.fit();
    return;
  }
  const usual = setting("terminal.integrated.fontSize");
  xterm.options.fontSize = usual;
  const place = fit.proposeDimensions();
  if (place && place.cols < size.cols) {
    const fits = Math.floor((usual * place.cols * 10) / size.cols) / 10;
    xterm.options.fontSize = Math.max(SMALLEST_LETTERS, fits);
  }
  element.scrollTop = element.scrollHeight;
}

/** What draws the screen of a terminal as it is now, and how much output that was. */
export function snapshotTerminal(id: number, earlier: boolean) {
  const terminal = live.get(id);
  if (!terminal) return Promise.resolve(undefined);
  const { xterm } = terminal;
  return new Promise<{ screen: string; drawn: number; cols: number; rows: number }>((resolve) => {
    // After all output that is still waiting to be drawn.
    xterm.write("", () => {
      const serialize = new SerializeAddon();
      xterm.loadAddon(serialize);
      const screen = serialize.serialize({ scrollback: earlier ? 1_000 : 0 });
      serialize.dispose();
      resolve({ screen, drawn: terminal.drawn, cols: xterm.cols, rows: xterm.rows });
    });
  });
}

/** Writes at the right of the current line, for example who started a command. */
export function noteInTerminal(id: number, text: string, color: string) {
  const xterm = live.get(id)?.xterm;
  const marker = xterm?.registerMarker(0);
  if (!xterm || !marker) return;
  const width = Math.min(xterm.cols, text.length + 2);
  const decoration = xterm.registerDecoration({ marker, anchor: "right", x: 1, width });
  decoration?.onRender((element) => {
    if (element.textContent === text) return;
    element.textContent = text;
    element.className += " live-ran";
    element.style.setProperty("--who", color);
  });
}

/** Starts the shell once the terminal has a size, so that its first lines are not broken. */
function start(id: number, program: TerminalProgram, first?: string) {
  const terminal = live.get(id);
  if (!terminal) throw new Error("The terminal was closed before it started.");
  const { xterm } = terminal;
  /** Typed before the shell was ready. A shell throws away what comes too early. */
  let waiting: string[] | undefined = first ? [`${first}\r`] : [];
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const send = (data: string) => run(() => host.writeTerminal(id, data));
  const cancel = () => {
    clearTimeout(quiet);
    clearTimeout(deadline);
    waiting = undefined;
  };
  terminal.cancelStartup = cancel;
  const release = () => {
    const early = waiting?.join("");
    cancel();
    if (early) send(early);
  };
  xterm.onData((data) => {
    if (waiting) waiting.push(data);
    else if (useTerminals.getState().all[id]?.ended === undefined) send(data);
  });
  let unconfirmed = 0;
  const confirm = (count: number) => {
    unconfirmed += count;
    if (unconfirmed < ACKNOWLEDGE) return;
    void host.acknowledgeTerminal(id, unconfirmed).catch(() => undefined);
    unconfirmed = 0;
  };
  return async () => {
    const launch = {
      ...program,
      cols: Math.max(2, xterm.cols),
      rows: Math.max(1, xterm.rows),
    };
    const tell = sizeTeller(
      launch,
      () => xterm,
      ({ cols, rows }) => host.resizeTerminal(id, cols, rows),
    );
    const resized = () => {
      if (useTerminals.getState().all[id]?.ended === undefined) run(tell);
    };
    const pid = await host.startTerminal(id, launch, (event) => {
      if (live.get(id) !== terminal) return;
      if (event.event === "exit") {
        cancel();
        ended(id, event.code);
        return;
      }
      if (waiting) {
        clearTimeout(quiet);
        quiet = setTimeout(release, QUIET_MS);
      }
      xterm.write(event.data, () => {
        terminal.drawn += event.data.length;
        confirm(event.data.length);
      });
    });
    if (live.get(id) !== terminal) {
      // Closing can race with the host registering the newly started process.
      void host.killTerminal(id).catch(() => undefined);
      return pid;
    }
    if (waiting) deadline = setTimeout(release, READY_MS);
    xterm.onResize(resized);
    // It may have changed while the shell was starting.
    resized();
    return pid;
  };
}

const starts = new Map<number, () => void>();

function ended(id: number, code: number | null) {
  if (!live.has(id)) return;
  // `exit` is how people close a shell. Anything else deserves to be read.
  if (code === 0) removeTerminal(id);
  else {
    const words = code === null ? "The shell ended" : `The shell ended with code ${code}`;
    patchTerminal(id, { ended: words });
    live.get(id)?.xterm.write(`\r\n\u001B[2m${words}\u001B[0m\r\n`);
  }
}

/** Puts a terminal into the page. Returns what takes it out again. */
export function attachTerminal(id: number, container: HTMLElement): () => void {
  const terminal = live.get(id);
  if (!terminal) return () => undefined;
  const { xterm, element } = terminal;
  container.append(element);
  if (!terminal.opened) {
    terminal.opened = true;
    xterm.open(element);
    xterm.textarea?.addEventListener("focus", () => {
      const tab = tabContaining(useTerminals.getState().tabs, id);
      useTerminals.setState({ pane: id, ...(tab ? { active: tab.id } : {}) });
    });
    // WebView2 limits active WebGL contexts (~8–16); fall back gracefully if unavailable.
    if (live.size <= 6) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          // What draws instead has letters of another size.
          refitVisibleTerminals();
        });
        xterm.loadAddon(webgl);
      } catch {
        // Canvas/DOM renderer continues seamlessly.
      }
    }
  }
  const resize = () => {
    if (!element.isConnected || element.clientWidth === 0 || element.clientHeight === 0) return;
    fitTerminal(terminal);
    if (terminal.measured) starts.get(id)?.();
  };
  watchScreen();
  const observer = new ResizeObserver(refitVisibleTerminals);
  observer.observe(container);
  // Trigger both immediately after layout and once the monospace font finishes loading.
  const frame = requestAnimationFrame(resize);
  void document.fonts
    .load(`${xterm.options.fontSize}px "JetBrains Mono Variable"`)
    .catch(() => undefined)
    .then(() => {
      if (live.get(id) !== terminal) return;
      if (!terminal.measured) measure(terminal);
      terminal.measured = true;
      resize();
      refitVisibleTerminals();
    });
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    element.remove();
  };
}

const visible = () =>
  [...live].filter(
    ([, { element }]) => element.isConnected && element.clientWidth > 0 && element.clientHeight > 0,
  );

/** Has xterm.js measure the letters, which it does only when the name of the font changes. */
function measure({ xterm }: Live) {
  const font = xterm.options.fontFamily ?? "monospace";
  xterm.options.fontFamily = `${font}, monospace`;
  xterm.options.fontFamily = font;
}

/** Remembers what is read, because xterm.js shows other lines after a change of size. */
function keepPlace(terminal: Live) {
  const { active } = terminal.xterm.buffer;
  if (terminal.place || active.type === "alternate") return;
  const isAtEnd = active.viewportY >= active.baseY;
  const fromCursor = active.viewportY - active.baseY - active.cursorY;
  terminal.place = isAtEnd ? "end" : (terminal.xterm.registerMarker(fromCursor) ?? "end");
}

/** Shows it again, once xterm.js has drawn with the new size. */
function returnToPlace(terminal: Live, isOver: boolean) {
  requestAnimationFrame(() => {
    const { xterm, place } = terminal;
    if (!place) return;
    // Its scrollbar still has the position from before. A step up and down makes the two agree;
    // without that the next turn of the wheel would jump.
    xterm.scrollLines(-1);
    xterm.scrollLines(1);
    if (place === "end" || place.line < 0) xterm.scrollToBottom();
    else xterm.scrollToLine(place.line);
    if (!isOver) return;
    if (place !== "end") place.dispose();
    delete terminal.place;
  });
}

/** Measures again and draws everything, without what was kept of earlier drawing. */
function redraw(terminal: Live) {
  const { xterm } = terminal;
  keepPlace(terminal);
  measure(terminal);
  fitTerminal(terminal);
  xterm.clearTextureAtlas();
  xterm.refresh(0, xterm.rows - 1);
  returnToPlace(terminal, true);
}

const redrawVisible = () => visible().forEach(([, terminal]) => redraw(terminal));

/** Fits all visible terminals after any change of size, and draws them anew when it is over. */
export const refitVisibleTerminals = whileChanging(() => {
  for (const [id, terminal] of visible()) {
    keepPlace(terminal);
    fitTerminal(terminal);
    returnToPlace(terminal, false);
    if (terminal.measured) starts.get(id)?.();
  }
}, redrawVisible);

let isWatching = false;
/** What was drawn can be broken after sleep, and on a screen or at a zoom of another sharpness. */
function watchScreen() {
  if (isWatching) return;
  isWatching = true;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refitVisibleTerminals();
  });
  const watchSharpness = () =>
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
      "change",
      () => {
        refitVisibleTerminals();
        watchSharpness();
      },
      { once: true },
    );
  watchSharpness();
}

/** Long enough for a program to notice that its size has changed. */
const NUDGE_MS = 120;

/** Draws the visible terminals anew, and has their programs do the same. Nothing is lost. */
export function refreshTerminals() {
  redrawVisible();
  for (const [id, { xterm, size }] of visible()) {
    // Someone else's terminal has the size of its owner.
    const isRunning = useTerminals.getState().all[id]?.ended === undefined && !starts.has(id);
    if (size || !isRunning || xterm.rows < 3) continue;
    // Programs draw everything only when their size changes, so it does for a moment.
    xterm.resize(xterm.cols, xterm.rows - 1);
  }
  setTimeout(refitVisibleTerminals, NUDGE_MS);
}

export function newTerminal(options: NewTerminal = {}): number | undefined {
  const info = launchTerminal(options);
  if (!info) return undefined;
  useTerminals.setState((state) => ({ ...state, ...addTerminalTab(state, info) }));
  return info.id;
}

/** Reopens saved terminal tabs and split panes as fresh shells in their previous directories. */
export function restoreTerminalLayout(saved: SavedTerminalLayout | undefined): number {
  if (!saved || useTerminals.getState().tabs.length > 0) return 0;
  const byKey = new Map(saved.entries.map((entry) => [entry.key, entry]));
  const created = new Map<number, TerminalInfo>();
  const all: Record<number, TerminalInfo> = {};

  for (const tab of saved.tabs) {
    for (const key of tab.panes) {
      const entry = byKey.get(key);
      if (!entry || created.has(key)) continue;
      const shell = entry.shell ?? entry.name;
      const info = launchTerminal({
        ...(shell !== undefined ? { shell } : {}),
        ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
      });
      if (!info) continue;
      created.set(key, info);
      all[info.id] = info;
    }
  }

  for (const [key, info] of created) {
    const parentKey = byKey.get(key)?.parentKey;
    const parent = parentKey !== undefined ? created.get(parentKey) : undefined;
    if (parent) all[info.id] = { ...info, parentId: parent.id };
  }

  const tabs: TerminalTab[] = [];
  let active: number | undefined;
  for (let i = 0; i < saved.tabs.length; i++) {
    const tab = saved.tabs[i]!;
    const panes: number[] = [];
    const sizes: number[] = [];
    tab.panes.forEach((key, index) => {
      const info = created.get(key);
      if (!info) return;
      panes.push(info.id);
      sizes.push(tab.sizes[index] ?? 1);
    });
    if (panes.length === 0) continue;
    const sum = sizes.reduce((total, value) => total + value, 0);
    const tabId = panes[0]!;
    tabs.push({
      id: tabId,
      panes,
      sizes: sum > 0 ? sizes.map((value) => value / sum) : panes.map(() => 1 / panes.length),
    });
    if (i === saved.activeTab) active = tabId;
  }

  if (tabs.length === 0) return 0;
  const activeTab = active ?? tabs[0]!.id;
  const restoredPane =
    saved.activePane !== undefined ? created.get(saved.activePane)?.id : undefined;
  useTerminals.setState({
    all,
    tabs,
    active: activeTab,
    pane: restoredPane ?? tabs.find((tab) => tab.id === activeTab)?.panes[0],
  });
  return created.size;
}

/** Another shell side-by-side in the active view (2, 3, ... at the same time). */
export function splitTerminal(targetId?: number): number | undefined {
  const state = useTerminals.getState();
  const focusId = targetId ?? state.pane ?? state.tabs.find((t) => t.id === state.active)?.panes[0];
  const source = focusId !== undefined ? state.all[focusId] : undefined;
  const info = launchTerminal({
    ...(source?.shellPath
      ? { shell: source.shellPath }
      : source?.name
        ? { shell: source.name }
        : {}),
    ...(source?.cwd ? { cwd: source.cwd } : {}),
    ...(focusId !== undefined ? { parentId: focusId } : {}),
  });
  if (!info) return undefined;
  useTerminals.setState((current) => ({ ...current, ...splitIntoTab(current, info, focusId) }));
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(info.id);
  });
  return info.id;
}

/** Creates a nested sub-terminal under `parentId` (defaults to the focused terminal). */
export function newSubTerminal(
  parentId?: number,
  options: { intoView?: boolean } = {},
): number | undefined {
  const state = useTerminals.getState();
  const resolvedParent =
    parentId ?? state.pane ?? state.tabs.find((t) => t.id === state.active)?.panes[0];
  if (resolvedParent === undefined || !state.all[resolvedParent]) {
    return newTerminal();
  }
  const parent = state.all[resolvedParent];
  const info = launchTerminal({
    ...(parent?.shellPath
      ? { shell: parent.shellPath }
      : parent?.name
        ? { shell: parent.name }
        : {}),
    ...(parent?.cwd ? { cwd: parent.cwd } : {}),
    parentId: resolvedParent,
  });
  if (!info) return undefined;
  useTerminals.setState((current) => ({
    ...current,
    collapsed: current.collapsed.filter((id) => id !== resolvedParent),
    ...addSubTerminalToLayout(current, info, resolvedParent, options.intoView === true),
  }));
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(info.id);
  });
  return info.id;
}

/** Drags or adds an existing terminal into a tab view side-by-side (2, 3, ... at once). */
export function addTerminalToView(
  terminalId: number,
  targetTabId?: number,
  position: "left" | "right" | number = "right",
) {
  const state = useTerminals.getState();
  const tabId = targetTabId ?? state.active ?? state.tabs[0]?.id;
  if (tabId === undefined) return;
  useTerminals.setState((current) => ({
    ...current,
    ...moveTerminalIntoView(current, terminalId, tabId, position),
  }));
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(terminalId);
  });
}

/** Separates a terminal out of a split view into its own standalone tab. */
export function separateTerminal(terminalId: number) {
  useTerminals.setState((current) => ({
    ...current,
    ...separateTerminalFromView(current, terminalId),
  }));
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(terminalId);
  });
}

/** Nests an existing terminal under `parentId` as a sub-terminal in the tree. */
export function nestTerminal(terminalId: number, parentId: number | undefined) {
  useTerminals.setState((current) => ({
    ...current,
    collapsed:
      parentId !== undefined
        ? current.collapsed.filter((id) => id !== parentId)
        : current.collapsed,
    ...reparentTerminal(current, terminalId, parentId),
  }));
}

export function toggleTerminalCollapsed(id: number) {
  useTerminals.setState(({ collapsed }) => ({
    collapsed: collapsed.includes(id) ? collapsed.filter((one) => one !== id) : [...collapsed, id],
  }));
}

export function toggleTerminalTree() {
  useTerminals.setState((state) => {
    const currentlyShown = state.treePinned ?? Object.keys(state.all).length > 1;
    return { treePinned: !currentlyShown };
  });
}

export function resizePanes(tab: number, index: number, share: number) {
  useTerminals.setState(({ tabs }) => ({
    tabs: tabs.map((one) => {
      if (one.id !== tab) return one;
      const before = (one.sizes[index - 1] ?? 0) + share;
      const after = (one.sizes[index] ?? 0) - share;
      if (before < 0.1 || after < 0.1) return one;
      return { ...one, sizes: one.sizes.with(index - 1, before).with(index, after) };
    }),
  }));
  requestAnimationFrame(refitVisibleTerminals);
}

/** Ends a shell and takes its place away. */
export function removeTerminal(id: number) {
  const terminal = live.get(id);
  if (!terminal) return;
  const info = useTerminals.getState().all[id];
  live.delete(id);
  starts.delete(id);
  terminal.cancelStartup?.();
  if (info?.remote) closeRemote(info.remote);
  else void host.killTerminal(id).catch(() => undefined);
  useTerminals.setState((state) => ({
    ...state,
    collapsed: state.collapsed.filter((one) => one !== id),
    ...removeTerminalFromLayout(state, id),
  }));
  terminal.element.remove();
  terminal.xterm.dispose();
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    const { pane } = useTerminals.getState();
    if (pane !== undefined) focusTerminal(pane);
  });
}

/** Closes a tab and every pane visible in it. */
export function closeTerminalTab(id: number) {
  const tab = useTerminals.getState().tabs.find((one) => one.id === id);
  for (const pane of [...(tab?.panes ?? [])]) removeTerminal(pane);
}

export function showTerminalTab(id: number) {
  const tab = useTerminals.getState().tabs.find((one) => one.id === id);
  const [first] = tab?.panes ?? [];
  if (first === undefined) return;
  useTerminals.setState({ active: id, pane: first });
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(first);
  });
}

/** Focuses a specific terminal pane, switching to its tab if needed. */
export function focusOrShowTerminal(id: number) {
  const tab = tabContaining(useTerminals.getState().tabs, id);
  if (!tab) return;
  useTerminals.setState({ active: tab.id, pane: id });
  requestAnimationFrame(() => {
    refitVisibleTerminals();
    focusTerminal(id);
  });
}

export function focusTerminal(id = useTerminals.getState().pane) {
  if (id !== undefined) live.get(id)?.xterm.focus();
}

/** Goes to the next pane, over the borders of tabs. */
export function cycleTerminal(step: 1 | -1) {
  const { tabs, pane } = useTerminals.getState();
  const all = tabs.flatMap((tab) => tab.panes.map((one) => ({ tab: tab.id, pane: one })));
  const at = all.findIndex((one) => one.pane === pane);
  const next = all[(at + step + all.length) % all.length];
  if (!next) return;
  useTerminals.setState({ active: next.tab, pane: next.pane });
  requestAnimationFrame(() => focusTerminal(next.pane));
}

export const activeTerminal = () => {
  const { pane } = useTerminals.getState();
  return pane === undefined ? undefined : live.get(pane)?.xterm;
};

/** Text sent to the shell as if it was typed. */
export function sendToTerminal(text: string) {
  const { pane } = useTerminals.getState();
  if (pane !== undefined) activeTerminal()?.input(text);
}

/** Copying needs a selection. Otherwise Ctrl+C belongs to the shell. */
function handleKey(xterm: Xterm, event: KeyboardEvent): boolean {
  if (event.type !== "keydown") return true;
  const mac = isMac();
  const main = mac ? event.metaKey : event.ctrlKey;
  const key = event.key.toLowerCase();
  const others = event.altKey || (mac ? event.ctrlKey : event.metaKey);
  if (!main || others) return true;
  if (key === "c" && (event.shiftKey || xterm.hasSelection())) {
    if (mac && event.shiftKey) return true;
    copySelection(xterm);
    event.preventDefault();
    return false;
  }
  if (key === "v" && (mac || !event.shiftKey || event.ctrlKey)) {
    // The web view pastes by itself, which xterm.js turns into input.
    return false;
  }
  return true;
}

export function copySelection(xterm = activeTerminal()) {
  const text = xterm?.getSelection();
  if (!text) return;
  run(() => navigator.clipboard.writeText(text));
  xterm?.clearSelection();
}

export async function pasteIntoTerminal() {
  activeTerminal()?.paste(await navigator.clipboard.readText());
}

export async function confirmKillAll(): Promise<boolean> {
  const count = Object.keys(useTerminals.getState().all).length;
  if (count < 2) return true;
  const choice = await ask(`End ${count} terminals?`, "What runs in them stops.", [
    { id: "end", label: "End them", primary: true },
  ]);
  return choice === "end";
}

/** Applies settings and colours to terminals that are already open. */
export function restyleTerminals() {
  const { values } = useSettings.getState();
  const theme = terminalTheme();
  for (const terminal of live.values()) {
    const { xterm, element } = terminal;
    xterm.options.fontFamily = codeFont(values);
    xterm.options.fontSize = values["terminal.integrated.fontSize"];
    xterm.options.scrollback = values["terminal.integrated.scrollback"];
    xterm.options.theme = theme;
    if (element.isConnected && element.clientWidth > 0) fitTerminal(terminal);
  }
}

/** How many letters fit, for whoever reads the state of the app. */
export function terminalSize(id: number) {
  const xterm = live.get(id)?.xterm;
  return xterm && { cols: xterm.cols, rows: xterm.rows };
}

/** The line of a terminal under the pointer, and which letter of it. */
export function lineAt(id: number, x: number, y: number) {
  const terminal = live.get(id);
  const screen = terminal?.element.querySelector(".xterm-screen")?.getBoundingClientRect();
  if (!terminal || !screen || screen.width === 0) return undefined;
  const { xterm } = terminal;
  const row = Math.floor(((y - screen.top) / screen.height) * xterm.rows);
  const column = Math.floor(((x - screen.left) / screen.width) * xterm.cols);
  const { active } = xterm.buffer;
  const text = active.getLine(active.viewportY + row)?.translateToString(true) ?? "";
  return { text, column };
}

/** The last lines of a terminal, for whoever reads the state of the app. */
export function terminalText(id: number, lines = 200): string {
  const buffer = live.get(id)?.xterm.buffer.active;
  if (!buffer) return "";
  const end = buffer.baseY + buffer.cursorY + 1;
  const first = Math.max(0, end - lines);
  return Array.from({ length: end - first }, (_, index) =>
    buffer.getLine(first + index)?.translateToString(true),
  ).join("\n");
}
