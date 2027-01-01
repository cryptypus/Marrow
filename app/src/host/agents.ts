/** The requests about agents and models, with their types. A part of `bridge.ts`. */
import { invoke } from "@tauri-apps/api/core";

import { channel } from "./bridge";

export type LocalModelSize = "small" | "large";
export interface LocalModelProgress {
  status: string;
  completed: number | null;
  total: number | null;
}

export type Mood = "working" | "waiting" | "asking" | "paused" | "stopped" | "gone";

export interface AgentInfo {
  id: string;
  name: string;
  /** Login and device of its owner. */
  device: string;
  owner: string;
  /** Marrow's own, and not a program from outside. */
  isOwn: boolean;
  mood: Mood;
  doing: string;
  spot: { path: string; line: number; isEditing: boolean } | null;
  seen: number;
}

export type AgentMode = "read" | "ask" | "free";
export interface Standing {
  mode: AgentMode;
  mayEditLive: boolean;
  mayRunAny: boolean;
}

export interface Usage {
  input: number;
  output: number;
  steps: number;
}

/** How a program that has closed is started again when there is news for it. */
export interface Wake {
  /** Exactly what is run, with `{session}` where its session goes. */
  line: string;
  isAllowed: boolean;
  /** Whether Marrow knows which session is its own. */
  isKnown: boolean;
  isWaking: boolean;
  /** Why it did not work the last time. */
  problem: string | null;
}

/** What only the device of an agent knows about it. */
export interface Seat {
  id: string;
  name: string;
  program: string;
  isOwn: boolean;
  isConnected: boolean;
  standing: Standing | null;
  stopped: string | null;
  usage: Usage;
  recent: string[];
  /** Files in its copy that differ from the project. */
  changed: string[];
  /** Nothing for programs that cannot be woken. */
  wake?: Wake | null;
}

export type Stage = "open" | "taken" | "review" | "done" | "dropped";
export interface AgentTask {
  number: number;
  title: string;
  detail: string;
  paths: string[];
  after: number[];
  stage: Stage;
  agent: string | null;
  by: string;
  notes: string[];
  changed: number;
}

export interface AgentClaim {
  agent: string;
  paths: string[];
  why: string;
}

/** A file that only this agent can change until its work was decided about. */
export interface Hold {
  path: string;
  agent: string;
  wanted: string[];
}

export interface AgentMessage {
  number: number;
  /** Nothing for a person. */
  agent: string | null;
  from: string;
  /** Who the person is, as the host knows them. Empty for agents, for the board, and alone. */
  login?: string;
  to: string | null;
  isNote: boolean;
  text: string;
  at: number;
}

export type Verdict = "waiting" | "accepted" | "partly" | "rejected" | "sentBack" | "undone";
export interface AgentWork {
  id: string;
  agent: string;
  name: string;
  owner: string;
  task: number | null;
  intent: string;
  paths: string[];
  verdict: Verdict;
  at: number;
}

export interface Question {
  number: number;
  agent: string;
  name: string;
  kind: "connect" | "run" | "edit" | "type" | "tool";
  title: string;
  detail: string;
  danger: string | null;
  canLast: boolean;
  at: number;
}

export type Decision =
  | { is: "yes" | "always" | "alwaysAll" }
  | { is: "no"; why: string }
  | { is: "let"; mode: AgentMode; mayEditLive: boolean; mayRunAny: boolean };

export type FactKind = "decision" | "convention";
/** Something worth knowing about the project. Agents are told only what was approved. */
export interface Fact {
  id: number;
  kind: FactKind;
  text: string;
  origin: { agent: string | null; name: string; task: number | null; at: number };
  isApproved: boolean;
  edited: number | null;
}

export type MemoryAct =
  | { do: "add"; kind: FactKind; text: string }
  | { do: "edit"; id: number; kind: FactKind; text: string }
  | { do: "approve" | "delete"; id: number };

export type RoleJob = "plan" | "build" | "test" | "review";
/** One who works in a team, with all that the host needs to know. */
export interface TeamStep {
  job: RoleJob;
  role: { name: string; instructions: string; model: Model; mode: AgentMode };
}
export interface TeamPiece {
  title: string;
  detail: string;
  paths: string[];
  agent: string | null;
  isDone: boolean;
  problem: string | null;
}
export interface Finding {
  path: string;
  line: number;
  text: string;
  isSerious: boolean;
}
/** A task that a team works on, or has worked on. */
export interface TeamRun {
  id: string;
  goal: string;
  stage: "planning" | "building" | "testing" | "reviewing" | "done" | "failed" | "stopped";
  pieces: TeamPiece[];
  findings: Finding[];
  /** Whether the tester was content, and what it said. */
  tested: [boolean, string] | null;
  usage: { input: number; output: number; steps: number };
  began: number;
  ended: number | null;
  problem: string | null;
  /** The result to review. */
  work: string | null;
}

export type JobWhen =
  | { is: "next" | "commit" }
  | { is: "at"; at: number }
  | { is: "every"; minutes: number };
/** A task for later. */
export interface Job {
  id: number;
  goal: string;
  when: JobWhen;
  isOn: boolean;
  run: string | null;
  problem: string | null;
}
export type JobAct =
  | { do: "add"; goal: string; steps: TeamStep[]; limits: Limits; when: JobWhen }
  | { do: "turn"; id: number; isOn: boolean }
  | { do: "delete"; id: number };

export interface Director {
  login: string;
  name: string;
}

export interface AgentsState {
  agents: AgentInfo[];
  seats: Seat[];
  tasks: AgentTask[];
  claims: AgentClaim[];
  holds: Hold[];
  messages: AgentMessage[];
  works: AgentWork[];
  runs: TeamRun[];
  jobs: Job[];
  questions: Question[];
  memory: Fact[];
  /** Whose messages my agents follow like mine, within what I allowed them. */
  directors?: Director[];
  /** Why the board cannot be changed now. */
  away: string | null;
  check: string | null;
  allowed: string[];
}

export type AgentEvent =
  | { event: "changed" }
  | { event: "ask"; number: number; what: AgentAsk }
  | { event: "stream"; agent: string; what: StreamPiece };

/** What the Rust side needs from the window. */
export type AgentAsk =
  | { is: "text"; path: string }
  | {
      is: "apply";
      agent: string;
      label: string;
      files: { path: string; before: string; after: string }[];
    }
  | { is: "problems"; path: string | null }
  | { is: "terminal"; terminal: string };

export type StreamPiece =
  | { is: "text" | "output"; text: string }
  /** A tool began or ended, or the whole turn. */
  | { is: "tool" | "end" };

export interface Hunk {
  /** Where it starts in the project, counting from one. */
  line: number;
  before: string;
  after: string;
}

export interface WorkFile {
  path: string;
  before: string | null;
  after: string | null;
  isBinary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  /** What clashes, if the project has changed in the same place since. `after` has both sides then. */
  clash: string | null;
  isOpen: boolean;
  /** Decided, and at least a part of it is in the project. */
  isTaken: boolean;
  hunks: Hunk[];
  seen: string;
}

export interface WorkView {
  id: string;
  agent: string;
  name: string;
  task: number | null;
  intent: string;
  at: number;
  check: {
    command: string;
    code: number | null;
    output: string;
    millis: number;
    isTimedOut: boolean;
  } | null;
  files: WorkFile[];
  canUndo: boolean;
}

/** `hunks` left out means the whole file, and an empty list none of it. */
export interface WorkChoice {
  path: string;
  seen: string;
  hunks?: number[];
  text?: string;
}

export type BoardAct =
  | { do: "create"; title: string; detail: string; paths: string[]; after: number[] }
  | { do: "note"; task: number; text: string }
  | { do: "drop"; task: number }
  /** Lets other agents change these files again. */
  | { do: "free"; paths: string[] }
  | { do: "say"; to: string | null; isNote: boolean; text: string };

export interface LogEntry {
  at: number;
  agent: string;
  what: string;
  detail: string;
  outcome: string;
}

export interface SetUpPlan {
  program: string;
  name: string;
  isFound: boolean;
  isDone: boolean;
  step:
    | { is: "run"; command: string[] }
    | { is: "write"; file: string; before: string | null; after: string }
    | null;
  text: string;
  problem: string | null;
  seen: string;
}

export interface Model {
  name: string;
  provider: "anthropic" | "openai";
  url?: string;
  model: string;
  effort?: string;
  maxTokens?: number;
  context?: number;
}

export interface Limits {
  steps: number;
  minutes: number;
  tokens: number;
}

export type Way = "ask" | "agent";

/** Something sent along with a message, shown as a chip. */
export interface SentAlong {
  label: string;
  path: string | null;
  text: string;
}

export type TalkItem =
  | { is: "user"; text: string; context: string[]; at: number }
  | { is: "text"; text: string }
  | { is: "tool"; brief: string; detail: string; outcome: string | null; isError: boolean }
  | { is: "notice"; text: string; isError: boolean };

export interface Talk {
  id: string;
  title: string;
  way: Way;
  model: string;
  at: number;
  isBusy: boolean;
  isPaused: boolean;
  agent: string;
  usage: Usage;
  items: TalkItem[] | null;
}

export type Wish =
  | { is: "complete"; path: string; before: string; after: string }
  | {
      is: "rewrite";
      path: string;
      before: string;
      piece: string;
      after: string;
      wish: string;
    }
  | { is: "write"; context: SentAlong[]; wish: string };

export type ToolServer = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
};

export interface IndexHit {
  path: string;
  line: number;
  text: string;
}

export interface IndexSymbol {
  name: string;
  kind: "function" | "type" | "module" | "constant" | "heading";
  path: string;
  line: number;
}

export interface IndexStatus {
  files: number;
  symbols: number;
  waiting: number;
  /** Nothing while no model for it is chosen. */
  meaning: {
    model: string;
    pieces: number;
    waiting: number;
    isFull: boolean;
    problem: string | null;
  } | null;
}

export const agentHost = {
  start: (root: string, trusts: boolean, listen: (event: AgentEvent) => void) =>
    invoke<void>("agents_start", { root, trusts, events: channel(listen) }),
  stop: () => invoke<void>("agents_stop"),
  view: () => invoke<AgentsState>("agents_view"),
  answer: (number: number, answer: unknown) => invoke<void>("agents_answer", { number, answer }),
  unsaved: (paths: string[]) => invoke<void>("agents_unsaved", { paths }),
  decide: (number: number, decision: Decision) =>
    invoke<void>("agents_decide", { number, decision }),
  /** Resolves to what the person should know, such as that others work on the same. */
  act: (act: BoardAct) => invoke<string[]>("agents_act", { act }),
  setStanding: (agent: string, standing: Standing) =>
    invoke<void>("agents_standing", { agent, standing }),
  control: (agent: string, what: "stop" | "continue" | "dismiss") =>
    invoke<void>("agents_control", { agent, what }),
  /** The line that was shown allows it for this program in this project. None ends that. */
  allowWake: (agent: string, line: string | null) =>
    invoke<void>("agents_allow_wake", { agent, line }),
  letDirect: (login: string, isAllowed: boolean) =>
    invoke<void>("agents_let_direct", { login, isAllowed }),
  stopAll: () => invoke<void>("agents_stop_all"),
  work: (id: string) => invoke<WorkView>("agents_work", { id }),
  judge: (id: string, choices: WorkChoice[], why: string) =>
    invoke<void>("agents_judge", { id, choices, why }),
  /** The agent keeps its changes, and learns what clashes with what. */
  sendBack: (id: string, why: string) => invoke<void>("agents_send_back", { id, why }),
  /** Resolves to the files that others changed since, which stay. */
  takeBack: (id: string) => invoke<string[]>("agents_take_back", { id }),
  log: (words: string) => invoke<LogEntry[]>("agents_log", { words }),
  settings: (check: string | null, allowed: string[]) =>
    invoke<void>("agents_settings", { check, allowed }),
  startTeam: (goal: string, steps: TeamStep[], limits: Limits) =>
    invoke<string>("agents_team", { goal, steps, limits }),
  stopTeam: (id: string) => invoke<void>("agents_team_stop", { id }),
  actOnJobs: (act: JobAct) => invoke<void>("agents_jobs", { act }),
  changeMemory: (act: MemoryAct) => invoke<void>("agents_memory", { act }),
  plan: (program: string) => invoke<SetUpPlan>("agents_plan", { program }),
  setUp: (program: string, seen: string) => invoke<void>("agents_set_up", { program, seen }),

  talks: () => invoke<Talk[]>("talks_list"),
  talk: (id: string) => invoke<Talk>("talk_view", { id }),
  say: (what: {
    id: string | null;
    way: Way;
    text: string;
    context: SentAlong[];
    model: Model;
    limits: Limits;
  }) => invoke<string>("talk_say", what),
  preview: (id: string | null, way: Way, text: string, context: SentAlong[]) =>
    invoke<string>("talk_preview", { id, way, text, context }),
  controlTalk: (id: string, what: "stop" | "pause" | "continue" | "delete") =>
    invoke<void>("talk_control", { id, what }),

  /** Those of the files that a model may see something of. */
  allowed: (paths: string[]) => invoke<string[]>("ai_allowed", { paths }),
  quickPreview: (wish: Wish) => invoke<string>("ai_quick_preview", { wish }),
  quick: (number: number, model: Model, wish: Wish, listen: (text: string) => void) =>
    invoke<{ text: string; usage: Usage }>("ai_quick", {
      number,
      model,
      wish,
      heard: channel(listen),
    }),
  cancelQuick: (number: number) => invoke<void>("ai_cancel", { number }),
  /** Into the system's keychain. Nothing gives it back. */
  setKey: (model: Model, key: string | null) => invoke<void>("ai_set_key", { model, key }),
  hasKey: (model: Model) => invoke<boolean>("ai_has_key", { model }),
  searchIndex: (by: "words" | "meaning", query: string) =>
    invoke<IndexHit[]>("index_search", { by, query }),
  symbols: (query: string) => invoke<IndexSymbol[]>("index_symbols", { query }),
  indexStatus: () => invoke<IndexStatus>("index_status"),
  /** Which model reads the project for search by meaning. None ends it. */
  indexModel: (model: Model | null) => invoke<void>("index_model", { model }),
  models: (model: Model) => invoke<string[]>("ai_models", { model }),
  startLocalModelServer: () => invoke<void>("ai_local_start"),
  stopLocalModelServer: () => invoke<void>("ai_local_stop"),
  downloadLocalModel: (size: LocalModelSize, listen: (progress: LocalModelProgress) => void) =>
    invoke<string>("ai_local_download", { size, events: channel(listen) }),
  /** Starts the servers in the list and ends others. Resolves to the tools of each, or why not. */
  servers: (servers: Record<string, ToolServer>) =>
    invoke<Record<string, { Ok: string[] } | { Err: string }>>("ai_servers", { servers }),
};
