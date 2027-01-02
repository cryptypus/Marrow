/**
 * The state of the app in one place, for whoever has to read it. The tests see the
 * app this way.
 */
import { useChat } from "../agents/chat";
import { useAgents } from "../agents/store";
import { useBackups } from "../backups/store";
import { allCommands, executeCommand } from "../commands/registry";
import { useCompilers } from "../compilers/store";
import { currentSession, debugState, useDebug } from "../debug/store";
import { useValues } from "../debug/values";
import { modelOf, useDocuments } from "../documents/documents";
import { applyEdits, undoEdit, useEdits } from "../documents/edits";
import { activeCodeEditor } from "../editors/active";
import { useGit } from "../git/store";
import { activeTab, allTabs } from "../layout/editors";
import { currentProject, useLive } from "../live/store";
import { allMenus } from "../menus/registry";
import { useProblems } from "../panels/markers";
import { activePath, useEditors } from "../stores/editors";
import { projectRoot } from "../stores/project";
import { activeViewer } from "../viewers/active";
import { testCounts, useTesting } from "../testing/store";
import { terminalSize, terminalText, useTerminals } from "../terminals/terminals";

export function readState() {
  const { layout } = useEditors.getState();
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const { status } = useGit.getState();
  return {
    folder: projectRoot(),
    activeFile: activePath(),
    activeTab: activeTab(layout)?.input,
    tabs: allTabs(layout).map(({ input }) => input),
    selections: (editor?.getSelections() ?? []).map((range) => ({
      ...range,
      text: model?.getValueInRange(range) ?? "",
    })),
    documents: Object.values(useDocuments.getState().all).map((document) => ({
      ...document,
      version: modelOf(document.id)?.getVersionId(),
    })),
    /** What the viewer in the active tab says about a picture, video or other file. */
    viewer: activeViewer()?.facts,
    problems: useProblems.getState().files.flatMap(({ path, markers }) =>
      markers.map(({ message, severity, startLineNumber, startColumn, source }) => ({
        path,
        message,
        severity,
        line: startLineNumber,
        column: startColumn,
        source,
      })),
    ),
    git: status && { branch: status.branch, changes: status.changes },
    terminals: Object.values(useTerminals.getState().all),
    terminalTabs: useTerminals.getState().tabs,
    live: readLive(),
    backups: {
      snapshotCount: useBackups.getState().snapshots.length,
      destinationCount: useBackups.getState().destinations.length,
      lastError: useBackups.getState().lastError,
    },
    debug: readDebugger(),
    agents: useAgents.getState().view,
    chat: { talk: useChat.getState().talk, arriving: useChat.getState().arriving },
    compilers: useCompilers.getState().report,
    tests: {
      suites: useTesting.getState().suites.map((suite) => ({
        id: suite.id,
        framework: suite.framework,
        label: suite.label,
        status: suite.status,
        count: suite.cases.length,
      })),
      counts: testCounts(useTesting.getState().suites),
      running: useTesting.getState().running,
    },
    edits: useEdits.getState().history,
  };
}

function readDebugger() {
  const { breakpoints, watches, choices, chosen, lines, busy } = useDebug.getState();
  const session = currentSession();
  const { inside, watched } = useValues.getState();
  return {
    state: debugState(),
    why: session?.why,
    frame: session?.frame,
    frames: session?.frames ?? [],
    threads: session?.threads ?? [],
    breakpoints: breakpoints.map((one) => ({ ...one, taken: session?.taken.get(one.id) })),
    watches: watches.map((one) => ({ ...one, ...watched[one.id] })),
    /** What is shown of the values. */
    values: Object.values(inside).flatMap((one) => (typeof one === "string" ? [] : one)),
    choices: choices.map(({ config }) => config.name),
    chosen,
    busy,
    console: lines,
  };
}

function readLive() {
  const live = useLive.getState();
  return {
    network: live.network?.state ?? null,
    project: currentProject(),
    others: Object.values(live.projects).filter(({ id }) => id !== live.current),
    servers: live.servers,
    presences: live.presences,
    terminals: live.terminals,
    history: live.history,
    following: live.following,
  };
}

/** The text of an open file, saved or not. */
export const readText = (id: string): string | undefined => modelOf(id)?.getValue();

const api = {
  state: readState,
  text: readText,
  terminal: terminalText,
  terminalSize,
  commands: () => allCommands().map(({ id, title, category }) => ({ id, title, category })),
  run: executeCommand as (id: string, args?: unknown) => Promise<unknown>,
  edit: applyEdits,
  undo: undoEdit,
  menus: allMenus,
};
export type MarrowApi = typeof api;

declare global {
  interface Window {
    marrow: MarrowApi;
  }
}

/** Only this window's own code can reach it. */
export function publishState() {
  window.marrow = api;
}
