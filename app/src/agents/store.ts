/** Agents in this window: what the Rust side knows about them, and what it asks of the window. */
import { create } from "zustand";

import { useDocuments } from "../documents/documents";
import {
  type AgentInfo,
  type AgentsState,
  type AgentWork,
  agentHost,
  type Decision,
  type Question,
  type Seat,
  type StreamPiece,
} from "../host/agents";
import { messageOf } from "../host/bridge";
import { allTabs } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { inform, notify, run, useNotifications } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { isTrusted } from "../stores/session";
import { setting, useSettings } from "../stores/settings";
import { useShell } from "../stores/shell";
import { join, relativeTo } from "../utils/paths";
import { answerAgents } from "./asks";
import { chooseIndexModel } from "./indexSearch";

interface AgentsStore {
  isOn: boolean;
  view: AgentsState | undefined;
}

export const useAgents = create<AgentsStore>()(() => ({ isOn: false, view: undefined }));

export const isAiOn = () => setting("ai.enabled");
export const useAiOn = () => useSettings((state) => state.values["ai.enabled"]);

export const agentById = (id: string | null): AgentInfo | undefined =>
  useAgents.getState().view?.agents.find((agent) => agent.id === id);
/** An agent of this device. Others can only be looked at. */
export const seatOf = (id: string): Seat | undefined =>
  useAgents.getState().view?.seats.find((seat) => seat.id === id);

/** Whether it has closed, and news starts it again. Others see it as waiting. */
export const isAsleep = ({ isConnected, stopped, wake }: Seat) =>
  !isConnected && stopped === null && wake?.isAllowed === true && wake.isKnown && !wake.isWaking;

/** The path of a file as an agent knows it, in full. */
export const inProject = (path: string) => join(projectRoot() ?? "", path);

// News

const streams = new Set<(agent: string, piece: StreamPiece) => void>();
/** Hears the answers of models and the output of commands as they come. */
export function onStream(listener: (agent: string, piece: StreamPiece) => void) {
  streams.add(listener);
  return () => void streams.delete(listener);
}

const REFRESH_MS = 80;
let refreshing: ReturnType<typeof setTimeout> | undefined;
let isBusy = false;
let isStale = false;

/** Looks again soon, and not once for each of many changes. */
export function refreshAgents() {
  if (isBusy) {
    isStale = true;
    return;
  }
  refreshing ??= setTimeout(() => {
    refreshing = undefined;
    isBusy = true;
    agentHost
      .view()
      .then(show, () => undefined)
      .finally(() => {
        isBusy = false;
        if (isStale) refreshAgents();
        isStale = false;
      });
  }, REFRESH_MS);
}

function show(view: AgentsState) {
  if (!useAgents.getState().isOn) return;
  const before = useAgents.getState().view;
  useAgents.setState({ view });
  tellQuestions(view.questions, before?.questions ?? []);
  tellWorks(view, before?.works);
}

/** Where a question was shown, so that it goes when it was answered somewhere else. */
const shown = new Map<number, number>();

const seesAgents = () => {
  const { sidebar } = useShell.getState().layout;
  return sidebar.visible && sidebar.view === "agents";
};

function tellQuestions(now: Question[], before: Question[]) {
  for (const [number, notification] of shown) {
    if (now.some((question) => question.number === number)) continue;
    shown.delete(number);
    useNotifications.getState().dismiss(notification);
  }
  if (seesAgents()) return;
  for (const question of now) {
    if (before.some(({ number }) => number === question.number)) continue;
    const isShort = question.kind !== "connect" && question.danger === null;
    const id = inform(question.title, {
      ...(question.kind === "connect" ? {} : { code: question.detail }),
      actions: [
        ...(isShort
          ? [
              { label: "Allow", run: () => decide(question, { is: "yes" }) },
              { label: "Refuse", run: () => decide(question, { is: "no", why: "" }) },
            ]
          : []),
        { label: isShort ? "Show" : "Decide", run: () => useShell.getState().showView("agents") },
      ],
    });
    shown.set(question.number, id);
  }
}

function tellWorks({ works, seats }: AgentsState, before: AgentWork[] | undefined) {
  if (!before || seesAgents()) return;
  for (const work of works) {
    const isMine = seats.some(({ id }) => id === work.agent);
    const isNew = !before.some(({ id }) => id === work.id);
    if (!isMine || !isNew || work.verdict !== "waiting") continue;
    inform(`${work.name} has finished: ${work.intent}`, {
      actions: [{ label: "Review", run: () => review(work) }],
    });
  }
}

export const decide = (question: Question, decision: Decision) =>
  run(() => agentHost.decide(question.number, decision).finally(refreshAgents));

export const review = (work: Pick<AgentWork, "id" | "name">) =>
  useEditors.getState().open({ type: "work", id: work.id, name: work.name });

/** Works that wait for a decision on this device. */
export const toReview = (view: AgentsState | undefined): AgentWork[] =>
  view?.works.filter(
    ({ agent, verdict }) => verdict === "waiting" && view.seats.some(({ id }) => id === agent),
  ) ?? [];

export interface KeptFile {
  path: string;
  agent: AgentInfo;
}

/** Files that agents which are gone still keep from others, but for those in finished work. */
export function keptFiles(view: AgentsState): KeptFile[] {
  const inWork = new Set(
    view.works
      .filter(({ verdict }) => verdict === "waiting")
      .flatMap(({ agent, paths }) => paths.map((path) => `${agent}/${path}`)),
  );
  return view.holds.flatMap(({ path, agent: id }) => {
    const agent = view.agents.find((one) => one.id === id);
    return agent?.mood === "gone" && !inWork.has(`${id}/${path}`) ? [{ path, agent }] : [];
  });
}

// Unsaved text, which agents read from the window

let sentUnsaved = "";
function tellUnsaved() {
  if (!useAgents.getState().isOn) return;
  const root = projectRoot();
  const paths = Object.values(useDocuments.getState().all).flatMap(({ input, dirty, live }) => {
    if (input.type !== "file" || !(dirty || live)) return [];
    const path = relativeTo(input.path, root);
    return path === input.path ? [] : [path.replaceAll("\\", "/")];
  });
  const text = JSON.stringify(paths);
  if (text === sentUnsaved) return;
  sentUnsaved = text;
  void agentHost.unsaved(paths).catch(() => undefined);
}

// On and off

let started: string | undefined;

async function turnOn(root: string) {
  if (started === root) return;
  started = root;
  try {
    await agentHost.start(root, isTrusted(root), (event) => {
      if (event.event === "changed") refreshAgents();
      else if (event.event === "stream") {
        for (const listener of streams) listener(event.agent, event.what);
      } else {
        void answerAgents(event.what)
          .catch((error: unknown) => ({ error: messageOf(error) }))
          .then((answer) => agentHost.answer(event.number, answer))
          .catch(() => undefined);
      }
    });
    useAgents.setState({ isOn: true });
    sentUnsaved = "";
    tellUnsaved();
    refreshAgents();
    await chooseIndexModel();
    const servers = setting("ai.servers");
    if (Object.keys(servers).length > 0) await agentHost.servers(servers);
  } catch (error) {
    started = undefined;
    notify(`Agents could not start: ${messageOf(error)}`);
  }
}

async function turnOff() {
  if (started === undefined) return;
  started = undefined;
  useAgents.setState({ isOn: false, view: undefined });
  const { layout } = useShell.getState();
  if (layout.sidebar.view === "agents") useShell.getState().showView("explorer");
  if (layout.chat.visible) useShell.getState().toggleChat();
  const tabs = allTabs(useEditors.getState().layout);
  const ours = tabs.filter(({ input }) => input.type === "work" || input.type === "ai");
  useEditors.getState().closeAll(ours.map(({ id }) => id));
  await agentHost.stop();
}

function follow() {
  const root = projectRoot();
  if (root === null) return;
  run(isAiOn() ? () => turnOn(root) : turnOff);
}

let isWatching = false;
export function startAgents() {
  if (isWatching) return;
  isWatching = true;
  follow();
  useSettings.subscribe(({ values }, before) => {
    if (values["ai.enabled"] !== before.values["ai.enabled"]) follow();
    else if (values["ai.servers"] !== before.values["ai.servers"] && isAiOn()) {
      run(() => agentHost.servers(setting("ai.servers")));
    } else if (
      isAiOn() &&
      useAgents.getState().isOn &&
      (values["ai.model.meaning"] !== before.values["ai.model.meaning"] ||
        values["ai.models"] !== before.values["ai.models"])
    ) {
      run(chooseIndexModel);
    }
  });
  useDocuments.subscribe(tellUnsaved);
}

/** The user trusts the project now, so its instructions count. */
export async function trustChanged() {
  const root = started;
  if (root === undefined) return;
  started = undefined;
  await turnOn(root);
}
