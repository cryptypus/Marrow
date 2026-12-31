/** Where a right click can happen, and what is known about the thing under the pointer. */
import type { Resolution, SharedTerminal, SnapshotMeta } from "../host/bridge";
import type { AgentInfo, AgentMessage, AgentTask, AgentWork, Fact, Job, TeamRun } from "../host/agents";
import type { Finding } from "../agents/findings";
import type { Breakpoint } from "../debug/breakpoints";
import type { StackFrame, Variable } from "../debug/dap";
import type { Watch } from "../debug/store";
import type { Change, Commit } from "../git/parse";
import type { LiveProject, LiveServer, Person } from "../host/bridge";
import type { Tab } from "../layout/editors";

export interface Problem {
  path: string;
  line: number;
  message: string;
  isError: boolean;
}

/** Something in a line of a terminal. */
export interface TerminalSpot {
  terminal: number;
  selected: string;
  /** The words under the pointer, if they are the name of a file or an address. */
  file?: { path: string; line: number | undefined; column: number | undefined };
  address?: string;
  /** The line, if it looks like an error. */
  error?: string;
}

export interface Places {
  editor: {
    path: string | undefined;
    line: number;
    hasSelection: boolean;
    /** The name under the pointer. */
    word: string | undefined;
    isReadOnly: boolean;
    problem: Problem | undefined;
    /** What the language of the file knows. */
    knows: ReadonlySet<string>;
  };
  "editor.lines": { path: string | undefined; line: number };
  "editor.change": { path: string; line: number };
  tab: { group: string; tab: Tab };
  "tabs.empty": { group: string };
  "explorer.file": { paths: string[] };
  "explorer.folder": { paths: string[] };
  "explorer.many": { paths: string[] };
  "explorer.empty": { paths: string[] };
  terminal: TerminalSpot;
  "terminal.tab": { terminal: number; isInSplit: boolean; isShown: boolean };
  "terminal.shared": SharedTerminal;
  "git.change": { changes: Change[] };
  "git.commit": Commit;
  "git.branch": { branch: string | undefined };
  "search.result": { path: string; text: string; line: number | undefined };
  problem: Problem;
  "debug.variable": { variable: Variable; /** What holds it. */ parent: number };
  "debug.watch": Watch;
  "debug.frame": StackFrame;
  "debug.breakpoint": Breakpoint;
  person: { person: Person; project: LiveProject };
  server: LiveServer;
  conflict: Resolution;
  backup: SnapshotMeta;
  agent: AgentInfo;
  task: AgentTask;
  message: AgentMessage;
  work: AgentWork;
  memory: Fact;
  team: TeamRun;
  job: Job;
  finding: Finding;
}
