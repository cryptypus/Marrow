/** Which language servers run, for the interface. */
import { create } from "zustand";

export interface ServerStatus {
  name: string;
  languages: string[];
  state: "starting" | "running";
  /** What the server says it is doing, such as indexing. */
  progress: string | undefined;
}

interface LanguagesState {
  workspaceRevision: number;
  servers: Record<string, ServerStatus>;
  /** Why a language has no server although Marrow knows one, by language. */
  absent: Record<string, { name: string; reason: "missing" | "not trusted" | "stopped" }>;
}

export const useLanguages = create<LanguagesState>()(() => ({
  workspaceRevision: 0,
  servers: {},
  absent: {},
}));
