/** The part of the Debug Adapter Protocol that Marrow uses. */

export interface Capabilities {
  supportsConfigurationDoneRequest?: boolean;
  supportsConditionalBreakpoints?: boolean;
  supportsHitConditionalBreakpoints?: boolean;
  supportsLogPoints?: boolean;
  supportsFunctionBreakpoints?: boolean;
  supportsSetVariable?: boolean;
  supportsEvaluateForHovers?: boolean;
  supportsTerminateRequest?: boolean;
  supportTerminateDebuggee?: boolean;
  exceptionBreakpointFilters?: { filter: string; label: string; default?: boolean }[];
}

export interface Source {
  name?: string;
  path?: string;
  sourceReference?: number;
  presentationHint?: "normal" | "emphasize" | "deemphasize";
}

export interface Thread {
  id: number;
  name: string;
}

export interface StackFrame {
  id: number;
  name: string;
  source?: Source;
  line: number;
  column: number;
  presentationHint?: "normal" | "label" | "subtle";
}

export interface Scope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  /** What an expression has to say to mean this one. */
  evaluateName?: string;
  /** More to ask for, unless it is 0. */
  variablesReference: number;
}

export interface SetBreakpoint {
  id?: number;
  verified: boolean;
  message?: string;
  line?: number;
}

export interface Stopped {
  reason: string;
  description?: string;
  text?: string;
  threadId?: number;
  allThreadsStopped?: boolean;
}

export interface Output {
  category?: string;
  output: string;
  source?: Source;
  line?: number;
}

export type Message =
  | { seq: number; type: "request"; command: string; arguments?: unknown }
  | {
      seq: number;
      type: "response";
      request_seq: number;
      success: boolean;
      command: string;
      message?: string;
      body?: unknown;
    }
  | { seq: number; type: "event"; event: string; body?: unknown };
