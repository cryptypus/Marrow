/**
 * Every request the interface can make of the Rust side, with its types. Nothing else in the
 * interface calls Tauri's `invoke`, except `agents.ts` beside it, for agents and models.
 *
 * The other half is `app/src-tauri/src/commands.rs`; the two change together.
 */
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";

/** A file to show, and where in it, counting from one. */
export interface Target {
  path: string;
  line: number | null;
  column: number | null;
}

export interface Boot {
  platform: "win32" | "darwin" | "linux";
  windowsBuild: number | null;
  version: string;
  home: string;
  dataDir: string;
  folder: string | null;
  files: Target[];
}

export interface HostError {
  code: string;
  message: string;
}

export function isHostError(error: unknown): error is HostError {
  return typeof error === "object" && error !== null && "code" in error && "message" in error;
}

/** The words to show someone when a request fails. */
export function messageOf(error: unknown): string {
  if (isHostError(error) || error instanceof Error) return error.message;
  return String(error);
}

export interface Stat {
  type: number;
  mtime: number;
  ctime: number;
  size: number;
  readonly: boolean;
}

export type WatchEvent =
  | { event: "changes"; changes: { path: string; type: number }[] }
  | { event: "lost"; message: string };

export interface SearchScope {
  folder: string;
  includes: string[];
  excludes: string[];
  useIgnoreFiles: boolean;
  followLinks: boolean;
}

export interface TextQuery {
  pattern: string;
  isRegex: boolean;
  wholeWord: boolean;
  matchCase: boolean;
  multiline: boolean;
  maxResults: number;
  maxFileSize: number | null;
}

export interface FileMatches {
  path: string;
  /** Lines and columns count from zero. A range's lines count from `line`. */
  matches: { line: number; text: string; ranges: [number, number, number, number][] }[];
}

export interface Shell {
  name: string;
  path: string;
  args: string[];
  icon: string;
}

export interface TerminalLaunch {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string | null>;
  cols: number;
  rows: number;
}

export type TerminalEvent =
  | { event: "data"; data: string }
  | { event: "exit"; code: number | null };

export type DebuggerKind = "lldb" | "python" | "node" | "go";

/** How to start a debugger. */
export interface Debugger {
  program: string;
  args: string[];
  env: Record<string, string>;
  listens: boolean;
}

export interface RunRequest {
  program: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  input?: string;
  /** Ends it while it runs, through `cancelRun`. */
  id?: number;
}

export interface RunOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ServerEvent =
  | { event: "message"; json: string }
  | { event: "log"; text: string }
  | { event: "exit"; code: number | null };

// Live projects

export type TailscaleState = "notInstalled" | "stopped" | "needsLogin" | "running";

export interface PeerIdentity {
  login: string;
  displayName: string;
  deviceName: string;
  nodeId: string;
}

export interface TailscalePeer {
  id: string;
  login: string;
  displayName: string;
  deviceName: string;
  dnsName: string;
  ips: string[];
  online: boolean;
  os: string;
  isOwnDevice: boolean;
  /** The region everything goes through, while there is no direct connection. */
  relay: string | null;
}

export interface TailscaleStatus {
  state: TailscaleState;
  selfIdentity: PeerIdentity | null;
  selfIps: string[];
  tailnetName: string | null;
  peers: TailscalePeer[];
  nextStep: string | null;
  rawError: string | null;
}

export type Role = "viewer" | "editor";

/** A project that someone else has live. */
export interface LiveServer {
  project: string;
  name: string;
  epoch: number;
  people: string[];
  device: string;
  /** Whether you get in without being asked about. */
  isKnown: boolean;
  host: string;
  login: string;
  address: string;
  isOwnDevice: boolean;
}

export interface Profile {
  username: string;
  displayName: string;
  avatar: string;
}

export interface Person {
  id: number;
  login: string;
  name: string;
  username?: string;
  avatar?: string;
  device: string;
  role: Role;
  isHost: boolean;
  color: number;
  isAway: boolean;
}

export interface Member {
  login: string;
  name: string;
  role: Role;
  isTrusted: boolean;
}

export type Audience =
  | { kind: "everyone" }
  | { kind: "own" }
  | { kind: "people"; logins: string[] };

export type Standing =
  | { kind: "hosting" | "connecting" | "waiting" | "joined" }
  | { kind: "away" | "ended"; reason: string };

export interface FilterConfig {
  respectGitignore: boolean;
  excludeSecrets: boolean;
  excludeBuildAndDeps: boolean;
  forceInclude: string[];
}

export interface SharePreview {
  files: number;
  bytes: number;
  secrets: string[];
  leftOut: { path: string; reason: string }[];
}

export interface CompilerVersionInfo {
  language: string;
  tool: string;
  version: string;
}

export interface GitPlace {
  branch: string | null;
  commit: string | null;
}

/** Everything a window shows about a live project. */
export interface LiveProject {
  id: string;
  name: string;
  root: string;
  isHost: boolean;
  standing: Standing;
  me: Person;
  people: Person[];
  members: Member[];
  requests: { id: number; login: string; name: string; device: string }[];
  audience: Audience;
  filter: FilterConfig;
  progress: {
    files: number;
    missing: number;
    unwritten: number;
    unread: number;
    isListing: boolean;
  };
  /** Milliseconds there and back, by person. */
  delays: [number, number][];
  isSame: boolean;
  failures: [string, string][];
  problem: string | null;
  offerFrom: number | null;
  git: GitPlace;
  tools: CompilerVersionInfo[];
  /** Files that were in a joined folder before, and that nobody else gets. */
  alone: number;
  /** Nothing is written before the differences were looked at. */
  isHeld: boolean;
}

export interface Differences {
  different: string[];
  onlyMine: string[];
  onlyTheirs: number;
  same: number;
  unknown: number;
}

export type Place =
  | { kind: "nowhere" }
  | { kind: "private" }
  | { kind: "file"; file: string }
  | { kind: "terminal"; terminal: string };

export interface Presence {
  place: Place;
  open: Place[];
  cursors: { anchor: string; head: string }[];
  top: string | null;
  isTyping: boolean;
  isIdle: boolean;
}

export interface Pointer {
  place: Place;
  at: string | null;
  x: number;
  y: number;
}

/** The text of a shared file, as a Yjs document in base64. */
export interface LiveText {
  file: string;
  version: string;
  state: string;
  crlf: boolean;
  bom: boolean;
  mayEdit: boolean;
}

export type ResolutionEvent =
  | "merged"
  | "overlap"
  | "versions"
  | "kept"
  | "deleted"
  | "sameName"
  | "renamed"
  | "replaced";

/** What was resolved automatically, or needs a person. */
export interface Resolution {
  number: number;
  at: number;
  event: ResolutionEvent;
  standing: "open" | "done" | "undone";
  file: string;
  path: string;
  otherPath: string | null;
  mine: string | null;
  theirs: string | null;
  before: string | null;
  by: string;
}

/** One of several versions of a file that is not text. */
export interface Rival {
  version: string;
  by: string;
  size: number;
  bytes: string | null;
}

export type Access = "none" | "watch" | "type";

export interface Sharing {
  everyone: Access;
  people: Record<string, Access>;
  agentsMayType: boolean;
  earlierOutput: boolean;
}

export interface SharedTerminal {
  id: string;
  owner: number;
  title: string;
  shell: string;
  cols: number;
  rows: number;
  isRunning: boolean;
  /** What I may do. */
  access: Access;
  agentsMayType: boolean;
  watchers: number[];
  typing: number | null;
  /** Only for my own. */
  sharing: Sharing | null;
}

export type LiveSignal =
  | { signal: "servers" }
  | { signal: "changed" | "files" | "terminals" | "agents"; id: string }
  | {
      signal: "text";
      id: string;
      file: string;
      version: string;
      update: string;
      by: string;
    }
  | { signal: "reload"; id: string; file: string; path: string | null }
  | { signal: "moved"; id: string; from: string; to: string }
  | { signal: "removed"; id: string; path: string; by: string }
  | { signal: "resolved"; id: string; entry: Resolution }
  | { signal: "presence"; id: string; who: number; presence: Presence | null }
  | { signal: "pointer"; id: string; who: number; pointer: Pointer | null }
  | { signal: "invite"; id: string; from: number; place: Place; at: string | null }
  | {
      signal: "output";
      id: string;
      terminal: string;
      size: [number, number] | null;
      bytes: string;
    }
  | { signal: "typingRequest"; id: string; terminal: string; from: number }
  | { signal: "ran"; id: string; terminal: string; who: number; agent: string | null }
  | { signal: "notice"; id: string; text: string };

// Backups

export type BackupTrigger = "manual" | "scheduled" | "preJoin" | "preSync" | "preRestore";

export type BackupDestination =
  | { kind: "folder"; id: string; label: string; path: string; encrypted: boolean }
  | {
      kind: "tailscalePeer";
      id: string;
      label: string;
      address: string;
      port: number;
      deviceName: string;
    }
  | { kind: "gitRemote"; id: string; label: string; remoteUrl: string; branch: string };

export interface DestinationStatus {
  destinationId: string;
  label: string;
  ok: boolean;
  message: string;
}

export interface SnapshotMeta {
  id: string;
  projectName: string;
  createdAt: number;
  trigger: BackupTrigger;
  note: string | null;
  fileCount: number;
  totalBytes: number;
  archiveBytes: number;
  archiveSha256: string;
  encrypted: boolean;
  excludedSecrets: number;
  archiveFile: string;
  destinations: DestinationStatus[];
}

export interface SnapshotDiffEntry {
  path: string;
  status: "same" | "modified" | "onlyInSnapshot" | "onlyInProject";
  snapshotSize: number | null;
  currentSize: number | null;
}

export interface BackupOptions {
  trigger: BackupTrigger;
  note: string | null;
  excludeSecrets: boolean;
  encrypted: boolean;
  passphrase: string | null;
  retention: { retentionDays: number; maxSpaceMb: number };
}

// Compiler setup

export interface ToolStatus {
  role: "compiler" | "languageServer" | "formatter" | "debugger";
  name: string;
  installed: boolean;
  installedVersion: string | null;
  installedPath: string | null;
}

export type InstallStrategy =
  | {
      kind: "archive";
      url: string;
      sha256: string | null;
      format: string;
      stripComponents: number;
    }
  | { kind: "command"; program: string; args: string[] }
  | { kind: "manualNote"; command: string };

export interface InstallItem {
  id: string;
  language: string;
  role: string;
  tool: string;
  version: string;
  sourceLabel: string;
  sourceUrl: string;
  estimatedSizeMb: number;
  installDir: string;
  requiresAdmin: boolean;
  strategy: InstallStrategy;
}

export interface DetectedLanguage {
  id: string;
  name: string;
  markerFile: string;
  wantedVersion: string | null;
  versionSource: string | null;
  compiler: ToolStatus;
  languageServer: ToolStatus;
  formatter: ToolStatus;
  /** Only for languages that Marrow can debug. */
  debugger: ToolStatus | null;
  missingItems: InstallItem[];
}

export interface ProjectToolchainReport {
  projectRoot: string;
  detected: DetectedLanguage[];
  installPlan: InstallItem[];
  totalEstimatedMb: number;
}

export type InstallProgress =
  | { event: "started"; totalItems: number }
  | {
      event: "step";
      itemId: string;
      tool: string;
      stage: string;
      percent: number;
      detail: string;
    }
  | { event: "smokeTest"; language: string; passed: boolean; output: string }
  | { event: "completed"; installed: string[]; failed: string[]; cancelled: boolean };

// Updates

export interface UpdateCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
  assetUrl: string | null;
  assetName: string | null;
}

export function channel<T>(listen: (event: T) => void): Channel<T> {
  const events = new Channel<T>();
  events.onmessage = listen;
  return events;
}

let lastId = 0;
/** A number no other watch, search, terminal or server in this window has. */
export function nextId(): number {
  return ++lastId;
}

export type BrowserAction =
  | { kind: "go"; url: string; private: boolean }
  | { kind: "status" | "resize" | "reload" | "back" | "forward" }
  | { kind: "zoom"; scale: number }
  | { kind: "cookies"; origin: string; clear: boolean };

export interface ImportEdge {
  request: { specifier: string | null; line: number; column: number; reexport: boolean };
  destination: { local: string } | "bare" | "unresolved" | "ambiguous" | "omitted";
}

export interface IncomingImportEdge {
  source: string;
  request: { specifier: string | null; line: number; column: number; reexport: boolean };
}

export interface DependencySummary {
  indexedFiles: number;
  totalLocalEdges: number;
  cycleCount: number;
}

export type ImportView =
  | { state: "indexing" | "unsupported" | "unavailable" }
  | {
      state: "ready";
      edges: ImportEdge[];
      incoming: IncomingImportEdge[];
      cycles: string[][];
      summary: DependencySummary;
      incomplete: boolean;
      truncated: boolean;
    };

export const host = {
  projectImports: (path: string) => invoke<ImportView>("project_imports", { path }),
  openBrowser: (url?: string) => invoke<void>("open_browser", { url }),
  browserControl: (action: BrowserAction, top: number) =>
    invoke<string[]>("browser_control", { action, top }),
  boot: () => invoke<Boot>("boot"),
  clipboardFiles: () => invoke<string[]>("clipboard_files"),
  copyFilesToClipboard: (paths: string[]) => invoke<void>("copy_files_to_clipboard", { paths }),
  openWindow: (folder: string | null, here: boolean) =>
    invoke<void>("open_window", { folder, here }),

  stat: (path: string) => invoke<Stat>("file_stat", { path }),
  list: (path: string) => invoke<[string, number][]>("file_list", { path }),
  read: async (path: string) => new Uint8Array(await invoke<ArrayBuffer>("file_read", { path })),
  /** At most `length` bytes, from `position`. */
  readPart: async (path: string, position: number, length: number) =>
    new Uint8Array(await invoke<ArrayBuffer>("file_read", { path, position, length })),
  /** Gives an address that pictures and media can load. It ends in `version`, so that a changed file is read again. */
  addressOf: async (path: string, version: string) => {
    await invoke<void>("file_show", { path });
    return `${convertFileSrc(path)}?v=${encodeURIComponent(version)}`;
  },
  write: (path: string, bytes: Uint8Array, options: { create: boolean; overwrite: boolean }) =>
    invoke<void>("file_write", bytes, {
      headers: { details: encodeURIComponent(JSON.stringify({ path, ...options })) },
    }),
  append: (path: string, text: string) => invoke<void>("file_append", { path, text }),
  createFolder: (path: string) => invoke<void>("file_create_folder", { path }),
  delete: (path: string, options: { recursive: boolean; toBin: boolean }) =>
    invoke<void>("file_delete", { path, ...options }),
  rename: (from: string, to: string, overwrite: boolean) =>
    invoke<void>("file_rename", { from, to, overwrite }),
  copy: (from: string, to: string, overwrite: boolean) =>
    invoke<void>("file_copy", { from, to, overwrite }),

  watch: (
    id: number,
    path: string,
    options: { recursive: boolean; excludes: string[] },
    listen: (event: WatchEvent) => void,
  ) => invoke<void>("watch_start", { id, path, ...options, events: channel(listen) }),
  unwatch: (id: number) => invoke<void>("watch_stop", { id }),

  /** Resolves to whether the search stopped at the limit. */
  searchText: (
    id: number,
    scope: SearchScope,
    query: TextQuery,
    listen: (file: FileMatches) => void,
  ) => invoke<boolean>("search_text", { id, scope, query, found: channel(listen) }),
  /** Resolves to the paths, and whether there were more. */
  searchFiles: (id: number, scope: SearchScope, pattern: string, maxResults: number) =>
    invoke<[string[], boolean]>("search_files", { id, scope, pattern, maxResults }),
  cancelSearch: (id: number) => invoke<void>("search_cancel", { id }),

  shells: () => invoke<Shell[]>("shells"),
  /** Resolves to the shell's process number. */
  startTerminal: (id: number, launch: TerminalLaunch, listen: (event: TerminalEvent) => void) =>
    invoke<number | null>("terminal_start", { id, launch, events: channel(listen) }),
  writeTerminal: (id: number, data: string) => invoke<void>("terminal_write", { id, data }),
  resizeTerminal: (id: number, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { id, cols, rows }),
  acknowledgeTerminal: (id: number, characters: number) =>
    invoke<void>("terminal_acknowledge", { id, characters }),
  killTerminal: (id: number) => invoke<void>("terminal_kill", { id }),

  findProgram: (name: string) => invoke<string | null>("find_program", { name }),
  run: ({ id, ...run }: RunRequest) => invoke<RunOutput>("run", { run, id: id ?? null }),
  cancelRun: (id: number) => invoke<void>("run_cancel", { id }),

  startServer: (
    id: number,
    server: {
      program: string;
      args: string[];
      cwd: string;
      env?: Record<string, string>;
      /** It is connected to instead, at the port that takes the place of `{port}`. */
      listens?: boolean;
    },
    listen: (event: ServerEvent) => void,
  ) => {
    const { listens = false, ...program } = server;
    const events = channel(listen);
    return invoke<number | null>("server_start", { id, server: program, listens, events });
  },
  findDebugger: (kind: DebuggerKind, project: string, own: string | null) =>
    invoke<Debugger | null>("debugger_find", { kind, project, own }),
  connectToServer: (id: number, port: number, listen: (event: ServerEvent) => void) =>
    invoke<void>("server_connect", { id, port, events: channel(listen) }),
  sendToServer: (id: number, json: string) => invoke<void>("server_send", { id, json }),
  stopServer: (id: number) => invoke<void>("server_stop", { id }),

  // Live projects. `id` is the project's, and paths are relative with `/`.
  getProfile: () => invoke<Profile>("get_profile"),
  setProfile: (profile: Profile) => invoke<Profile>("set_profile", { profile }),
  liveSubscribe: (listen: (signals: LiveSignal[]) => void) =>
    invoke<void>("live_subscribe", { signals: channel(listen) }),
  liveShow: (id: string | null) => invoke<void>("live_show", { id }),
  liveNetwork: (fresh: boolean) => invoke<TailscaleStatus>("live_network", { fresh }),
  liveLook: () => invoke<void>("live_look"),
  liveServers: () => invoke<LiveServer[]>("live_servers"),
  livePreview: (root: string, filter: FilterConfig) =>
    invoke<SharePreview>("live_preview", { root, filter }),
  /** What is remembered about a folder that was live. */
  liveBefore: (root: string) =>
    invoke<{
      audience: Audience;
      filter: FilterConfig;
      wasHost: boolean;
      resumes: boolean;
      newlyShared: string[];
    } | null>("live_before", { root }),
  liveGo: (root: string, audience: Audience | null, filter: FilterConfig | null) =>
    invoke<LiveProject>("live_go", { root, audience, filter }),
  liveJoin: (address: string, project: string, root: string) =>
    invoke<LiveProject>("live_join", { address, project, root }),
  /** Where a project of someone else goes by itself, in `parent`. */
  liveFolder: (project: string, name: string, parent: string) =>
    invoke<string>("live_folder", { project, name, parent }),
  liveResume: (root: string) => invoke<LiveProject | null>("live_resume", { root }),
  liveViews: () => invoke<LiveProject[]>("live_views"),
  /** Removes a copy that was joined without saving it. */
  liveDiscard: (root: string) => invoke<void>("live_discard", { root }),
  liveLeave: (id: string) => invoke<void>("live_leave", { id }),
  liveKeepRunning: (keep: boolean) => invoke<void>("live_keep_running", { keep }),
  liveDifferences: (id: string) => invoke<Differences>("live_differences", { id }),
  /** Starts to write into a folder that had files. Of `mine`, the version here is taken. */
  liveBegin: (id: string, mine: string[]) => invoke<void>("live_begin", { id, mine }),
  liveShareAll: (id: string) => invoke<void>("live_share_all", { id }),
  liveGit: (root: string) => invoke<GitPlace>("live_git", { root }),
  liveTools: (id: string, tools: CompilerVersionInfo[]) =>
    invoke<void>("live_tools", { id, tools }),
  liveAnswer: (id: string, request: number, role: Role | null, trust: boolean) =>
    invoke<void>("live_answer", { id, request, role, trust }),
  liveRole: (id: string, login: string, role: Role) =>
    invoke<void>("live_role", { id, login, role }),
  liveTrust: (id: string, login: string, trusted: boolean) =>
    invoke<void>("live_trust", { id, login, trusted }),
  liveRemove: (id: string, login: string) => invoke<void>("live_remove", { id, login }),
  liveAudience: (id: string, audience: Audience) => invoke<void>("live_audience", { id, audience }),
  liveFilter: (id: string, filter: FilterConfig) => invoke<void>("live_filter", { id, filter }),
  liveOffer: (id: string, to: number) => invoke<void>("live_offer", { id, to }),
  liveAnswerOffer: (id: string, yes: boolean) => invoke<void>("live_answer_offer", { id, yes }),
  liveTakeOver: (id: string) => invoke<void>("live_take_over", { id }),
  livePresent: (id: string, presence: Presence) => invoke<void>("live_present", { id, presence }),
  livePoint: (id: string, pointer: Pointer | null) => invoke<void>("live_point", { id, pointer }),
  liveEdit: (id: string, file: string, version: string, update: string) =>
    invoke<void>("live_edit", { id, file, version, update }),
  livePresences: (id: string) => invoke<[number, Presence][]>("live_presences", { id }),
  liveInvite: (id: string, place: Place, at: string | null, to: number | null) =>
    invoke<void>("live_invite", { id, place, at, to }),
  /** `null` if the file is not text or not shared. Fails while it is still on its way. */
  liveOpen: (id: string, path: string) => invoke<LiveText | null>("live_open", { id, path }),
  /** The number of a shared file, which stays the same when it is renamed. */
  liveFile: (id: string, path: string) => invoke<string | null>("live_file", { id, path }),
  livePaths: (id: string, files: string[]) =>
    invoke<(string | null)[]>("live_paths", { id, files }),
  liveAbsent: (id: string) => invoke<string[]>("live_absent", { id }),
  liveSetLineEnds: (id: string, path: string, crlf: boolean) =>
    invoke<void>("live_set_line_ends", { id, path, crlf }),
  liveHistory: (id: string) => invoke<Resolution[]>("live_history", { id }),
  liveVersion: async (id: string, key: string) =>
    new Uint8Array(await invoke<ArrayBuffer>("live_version", { id, key })),
  liveRivals: (id: string, file: string) => invoke<Rival[]>("live_rivals", { id, file }),
  liveChoose: (id: string, file: string, keep: string[]) =>
    invoke<void>("live_choose", { id, file, keep }),
  liveUndo: (id: string, number: number, version: string | null) =>
    invoke<void>("live_undo", { id, number, version }),
  liveAccept: (id: string, number: number) => invoke<void>("live_accept", { id, number }),
  liveSetText: (id: string, path: string, text: string) =>
    invoke<void>("live_set_text", { id, path, text }),
  liveTerminals: (id: string) => invoke<SharedTerminal[]>("live_terminals", { id }),
  /** `screen` draws what the terminal shows after it drew `drawn` characters in all. */
  liveShareTerminal: (
    id: string,
    terminal: number,
    what: {
      title: string;
      shell: string;
      cols: number;
      rows: number;
      sharing: Sharing;
      screen: string;
      drawn: number;
    },
  ) => invoke<string>("live_share_terminal", { id, terminal, what }),
  liveSetSharing: (id: string, terminal: string, sharing: Sharing) =>
    invoke<void>("live_set_sharing", { id, terminal, sharing }),
  liveStopSharing: (id: string, terminal: string) =>
    invoke<void>("live_stop_sharing", { id, terminal }),
  liveRenameTerminal: (id: string, terminal: string, title: string) =>
    invoke<void>("live_rename_terminal", { id, terminal, title }),
  liveWatchTerminal: (id: string, terminal: string, on: boolean) =>
    invoke<void>("live_watch_terminal", { id, terminal, on }),
  liveTerminalDrawn: (id: string, terminal: string, bytes: number) =>
    invoke<void>("live_terminal_drawn", { id, terminal, bytes }),
  liveType: (id: string, terminal: string, data: string) =>
    invoke<void>("live_type", { id, terminal, data }),
  liveAskToType: (id: string, terminal: string) =>
    invoke<void>("live_ask_to_type", { id, terminal }),

  // Backups
  backupCreate: (
    projectRoot: string,
    options: BackupOptions,
    destinations: BackupDestination[],
    passphrase?: string | null,
  ) => invoke<SnapshotMeta>("backup_create", { projectRoot, options, destinations, passphrase }),
  backupList: (projectRoot: string) => invoke<SnapshotMeta[]>("backup_list", { projectRoot }),
  backupDiff: (projectRoot: string, snapshotId: string, passphrase?: string | null) =>
    invoke<SnapshotDiffEntry[]>("backup_diff", { projectRoot, snapshotId, passphrase }),
  backupReadFile: (
    projectRoot: string,
    snapshotId: string,
    relPath: string,
    passphrase?: string | null,
  ) => invoke<string>("backup_read_file", { projectRoot, snapshotId, relPath, passphrase }),
  backupRestoreFile: (
    projectRoot: string,
    snapshotId: string,
    relPath: string,
    passphrase?: string | null,
  ) =>
    invoke<SnapshotMeta>("backup_restore_file", { projectRoot, snapshotId, relPath, passphrase }),
  backupRestoreProject: (projectRoot: string, snapshotId: string, passphrase?: string | null) =>
    invoke<SnapshotMeta>("backup_restore_project", { projectRoot, snapshotId, passphrase }),

  // Compiler Setup
  compilerDetect: (projectRoot: string) =>
    invoke<ProjectToolchainReport>("compiler_detect", { projectRoot }),
  compilerInstall: (id: number, items: InstallItem[], listen: (event: InstallProgress) => void) =>
    invoke<void>("compiler_install", { id, items, progress: channel(listen) }),
  compilerCancelInstall: (id: number) => invoke<void>("compiler_cancel_install", { id }),
  compilerSmokeTest: (language: string) =>
    invoke<[boolean, string]>("compiler_smoke_test", { language }),

  // Updates
  updatesCheck: () => invoke<UpdateCheck>("updates_check"),
  updatesSupported: () => invoke<boolean | null>("updates_supported"),
  updatesStage: () => invoke<string | null>("updates_stage"),
  updatesRestart: () => invoke<void>("updates_restart"),
};
