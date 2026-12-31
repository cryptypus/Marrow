/** Going along with an agent: the editor shows the file and line it is at. */
import { create } from "zustand";

import { documentId, modelOf, openDocument } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import type { AgentInfo } from "../host/agents";
import { activeTab } from "../layout/editors";
import { stopFollowing as stopFollowingPeople } from "../live/people";
import { onEditHere, useLive } from "../live/store";
import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import { inform } from "../stores/notifications";
import { pick } from "../stores/overlay";
import { isThere } from "./AgentFace";
import { agentById, inProject, useAgents } from "./store";

export const useFollowed = create<{ id: string | undefined }>()(() => ({ id: undefined }));

/** What to do when the agents are new: go somewhere, stay, or stop because it has gone. */
export function step(
  before: AgentInfo[] | undefined,
  now: AgentInfo[] | undefined,
  id: string,
): "stop" | "stay" | NonNullable<AgentInfo["spot"]> {
  const agent = now?.find((one) => one.id === id);
  if (!agent || !isThere(agent)) return "stop";
  const { spot } = agent;
  const old = before?.find((one) => one.id === id)?.spot;
  if (!spot || (old && old.path === spot.path && old.line === spot.line)) return "stay";
  return spot;
}

/** Set while I am taken somewhere, so that this does not count as going away myself. */
let moving = 0;
/** Only the newest place counts when the agent is faster than the files open. */
let latest = 0;

async function goAlong({ path, line }: NonNullable<AgentInfo["spot"]>) {
  const mine = ++latest;
  const place = inProject(path);
  moving += 1;
  try {
    // A file that is only in the agent's copy cannot be shown.
    const model = await openDocument({ type: "file", path: place }).catch(() => undefined);
    if (!model || mine !== latest || useFollowed.getState().id === undefined) return;
    const shown = activeTab(useEditors.getState().layout)?.id;
    if (shown !== documentId(place)) openFile(place, { preview: true, focus: false });
    // Drawn once the editor shows the file.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const editor = activeCodeEditor();
    if (mine !== latest || !editor || editor.getModel() !== modelOf(documentId(place))) return;
    const at = Math.min(Math.max(1, line), model.getLineCount());
    editor.revealLineInCenterIfOutsideViewport(at, monaco.editor.ScrollType.Smooth);
  } finally {
    setTimeout(() => {
      moving -= 1;
    });
  }
}

export function followAgent(agent: AgentInfo) {
  stopFollowingPeople();
  useFollowed.setState({ id: agent.id });
  const spot = agentById(agent.id)?.spot;
  if (spot) void goAlong(spot);
  else inform(`Following ${agent.name}. It is not in a file yet.`);
}

export const stopFollowingAgent = () => {
  if (useFollowed.getState().id !== undefined) useFollowed.setState({ id: undefined });
};

export function pickAgentToFollow() {
  const agents = (useAgents.getState().view?.agents ?? []).filter(isThere);
  const [first] = agents;
  if (agents.length === 1 && first) return followAgent(first);
  pick(
    "Follow which agent?",
    agents.map((agent) => ({
      label: agent.name,
      detail: agent.doing,
      run: () => followAgent(agent),
    })),
  );
}

export function startFollowingAgents() {
  useAgents.subscribe(({ view }, before) => {
    const { id } = useFollowed.getState();
    if (id === undefined || view === before.view) return;
    const next = step(before.view?.agents, view?.agents, id);
    if (next === "stop") stopFollowingAgent();
    else if (next !== "stay") void goAlong(next);
  });
  // One at a time.
  useLive.subscribe(({ following }, before) => {
    if (following !== undefined && following !== before.following) stopFollowingAgent();
  });
  // Typing or going somewhere myself ends it at once, as with people.
  onEditHere(stopFollowingAgent);
  const mine = (event: Event) => {
    if (useFollowed.getState().id === undefined || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-follow]")) return;
    if (event.target.closest(".monaco-editor, [data-region='sidebar'], [role='tab']")) {
      stopFollowingAgent();
    }
  };
  for (const name of ["mousedown", "wheel", "keydown"]) {
    window.addEventListener(name, mine, { capture: true, passive: true });
  }
  useEditors.subscribe(({ layout }, before) => {
    if (moving === 0 && activeTab(layout)?.id !== activeTab(before.layout)?.id) {
      stopFollowingAgent();
    }
  });
}
