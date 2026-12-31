/** What a person does with agents, tasks and finished work. */
import {
  type AgentInfo,
  type AgentMode,
  type AgentTask,
  type AgentWork,
  agentHost,
  type BoardAct,
  type Director,
  type Standing,
} from "../host/agents";
import { openFile } from "../stores/files";
import { confirmDone, inform, run } from "../stores/notifications";
import { ask, askText } from "../stores/overlay";
import { newTerminal } from "../terminals/terminals";
import { useShell } from "../stores/shell";
import { inProject, refreshAgents, seatOf, useAgents } from "./store";

export const MODES: Record<AgentMode, { label: string; about: string }> = {
  read: { label: "Read only", about: "Reads what is shared. Changes and runs nothing." },
  ask: { label: "Ask first", about: "Works in its own copy. Each command asks you." },
  free: {
    label: "Free",
    about: "Works in its own copy and runs harmless commands. Anything else asks you.",
  },
};

const after = (work: Promise<unknown>) => work.finally(refreshAgents);

export async function act(what: BoardAct) {
  const warnings = await after(agentHost.act(what));
  for (const warning of warnings as string[]) inform(warning);
}

export const stopAgent = (id: string) => run(() => after(agentHost.control(id, "stop")));
export const continueAgent = (id: string) => run(() => after(agentHost.control(id, "continue")));
export const stopAllAgents = () => after(agentHost.stopAll());

export async function dismissAgent(agent: AgentInfo) {
  const changed = seatOf(agent.id)?.changed.length ?? 0;
  if (changed > 0) {
    const choice = await ask(
      `Dismiss ${agent.name}?`,
      `It has changed ${changed === 1 ? "a file" : `${changed} files`} in its copy and not handed ${changed === 1 ? "it" : "them"} over. Dismissing throws this away.`,
      [{ id: "yes", label: "Throw it away" }],
    );
    if (!choice) return;
  }
  await after(agentHost.control(agent.id, "dismiss"));
}

export const heldBy = (id: string) =>
  (useAgents.getState().view?.holds ?? []).filter(({ agent }) => agent === id);

/** For an agent that does not come back. Its changes stay in its copy. */
export async function freeFiles(agent: AgentInfo) {
  const paths = heldBy(agent.id).map(({ path }) => path);
  const choice = await ask(
    `Free the files of ${agent.name}?`,
    `Other agents can change them then: ${paths.join(", ")}. ${agent.name} keeps its changes, which may clash with theirs later.`,
    [{ id: "yes", label: "Free them" }],
  );
  if (choice) await act({ do: "free", paths });
}

export const setStanding = (id: string, standing: Standing) =>
  run(() => after(agentHost.setStanding(id, standing)));

/** Shows what will be run, and only that is allowed. */
export async function allowWaking({ id, name }: AgentInfo) {
  const wake = seatOf(id)?.wake;
  if (!wake) return;
  const choice = await ask(
    `Wake ${name} when there is news?`,
    `This counts for this project only. ${name} works without a window then, and uses your plan or tokens. When it has closed and there is news for it, Marrow runs: ${wake.line}`,
    [{ id: "yes", label: "Wake it", primary: true }],
  );
  if (choice) await after(agentHost.allowWake(id, wake.line));
}

export const stopWaking = ({ id }: AgentInfo) => after(agentHost.allowWake(id, null));

/** Whether this Marrow can have others direct my agents, and lets this person. */
export const mayDirect = (login: string): boolean | undefined =>
  useAgents.getState().view?.directors?.some((one) => one.login === login);

/** Within what each agent may do anyway. That is not changed here. */
export async function letDirect({ login, name }: Director) {
  const choice = await ask(
    `Let ${name} direct your agents?`,
    `Your agents then do what ${name} writes in the group chat without asking you first. This counts for this project, and uses your plan or tokens. What Marrow asks you now, it goes on asking you. Marrow cannot see what a program does with its own terminal and files: there only its own settings count, so do not choose this for a program that runs everything without asking.`,
    [{ id: "yes", label: `Let ${name} direct them` }],
  );
  if (choice) await after(agentHost.letDirect(login, true));
}

export const stopDirecting = ({ login }: Director) => after(agentHost.letDirect(login, false));

/** Where it is now. */
export function goToAgent({ name, spot }: AgentInfo) {
  if (!spot) {
    inform(`${name} is not in a file now.`);
    return;
  }
  openFile(inProject(spot.path), { line: spot.line, preview: true });
}

export async function messageAgent(agent: AgentInfo) {
  const text = await askText({
    title: `Message to ${agent.name}`,
    value: "",
    placeholder: "They read it with their next step",
    action: "Send",
  });
  if (!text?.trim()) return;
  await act({ do: "say", to: agent.id, isNote: false, text });
  confirmDone("Sent");
}

export async function newTask() {
  const title = await askText({
    title: "New task",
    value: "",
    placeholder: "What should be done",
    action: "Add",
  });
  if (!title?.trim()) return;
  await act({ do: "create", title: title.trim(), detail: "", paths: [], after: [] });
}

export async function noteOnTask({ number }: AgentTask) {
  const text = await askText({ title: `Note on task ${number}`, value: "", action: "Add" });
  if (text?.trim()) await act({ do: "note", task: number, text });
}

export const dropTask = ({ number }: AgentTask) => run(() => act({ do: "drop", task: number }));

export async function takeBack(work: AgentWork | { id: string; name: string }) {
  const stuck = await after(agentHost.takeBack(work.id));
  const files = stuck as string[];
  if (files.length === 0) confirmDone(`What ${work.name} did is undone`);
  else {
    inform(
      `Undone, except in ${files.join(", ")}, which others changed since. Those files stay as they are.`,
    );
  }
}

/** Programs that can be started in a terminal here. They reach Marrow through `marrow mcp`. */
export const PROGRAMS = {
  "claude-code": { name: "Claude Code", start: "claude", resume: "claude --continue" },
  codex: { name: "Codex", start: "codex", resume: "codex resume --last" },
} as const;
export type ProgramId = keyof typeof PROGRAMS;

export function startProgram(id: ProgramId, isAgain = false) {
  useShell.getState().showPanel("terminal");
  newTerminal({ run: isAgain ? PROGRAMS[id].resume : PROGRAMS[id].start });
}
