/** The real chat bar with pretended people and agents, for a browser without a window. */
import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "../../src/themes/theme.css";

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { Tooltip } from "radix-ui";
import { createRoot } from "react-dom/client";

import { AgentsView } from "../../src/agents/AgentsView";
import { useProject } from "../../src/stores/project";
import { executeCommand } from "../../src/commands/registry";
import { ChatBar } from "../../src/agents/ChatBar";
import { useAgents } from "../../src/agents/store";
import "../../src/commands/all";
import type { AgentInfo, AgentMessage, AgentsState, BoardAct } from "../../src/host/agents";
import { useSettings } from "../../src/stores/settings";
import { useShell } from "../../src/stores/shell";

const acts: BoardAct[] = [];
const agent = (id: string, name: string, owner: string, more: Partial<AgentInfo>): AgentInfo => ({
  id,
  name,
  owner,
  device: "",
  isOwn: false,
  mood: "waiting",
  doing: "",
  spot: null,
  seen: 0,
  ...more,
});
const start = new Date(2026, 11, 31, 14, 2).getTime();
let messages: AgentMessage[] = [];
const say = (agentId: string | null, from: string, text: string, to: string | null = null) => {
  const number = messages.length + 1;
  const at = start + number * 40_000;
  messages = [...messages, { number, agent: agentId, from, to, isNote: false, text, at }];
};
say(null, "you", "Can you two split the login page?");
say("claude-code-265", "Claude Code of Ann", "I take `Login.tsx`. @codex-12 can you do the tests?");
say("claude-code-265", "Claude Code of Ann", "They run with:\n```sh\npnpm test\n```");
say("codex-12", "Codex of Ben", "Yes, I have task 3.", "claude-code-265");

const show = () =>
  useAgents.setState({
    isOn: true,
    view: {
      agents: [
        agent("claude-code-265", "Claude Code", "Ann", { mood: "working", doing: "Editing Login.tsx" }),
        agent("codex-12", "Codex", "Ben", {}),
        agent("antigravity-7", "Antigravity", "Ben", {}),
        agent("cursor-3", "Cursor", "Ben", { mood: "gone" }),
      ],
      seats: [],
      messages,
      works: [],
      questions: [],
    } as unknown as AgentsState,
  });

mockWindows("main");
mockIPC((command, args) => {
  if (command !== "agents_act") return null;
  const { act } = args as { act: BoardAct };
  acts.push(act);
  if (act.do === "say") say(null, "you", act.text, act.to);
  show();
  return [];
});

const { values } = useSettings.getState();
useSettings.setState({ values: { ...values, "ai.enabled": true } });
const { layout } = useShell.getState();
useShell.setState({ layout: { ...layout, chat: { visible: true, width: 380 } } });
show();

const board = location.search === "?board";
if (board) {
  useProject.setState({ root: "/test" });
  useAgents.setState({
    view: {
      agents: [], seats: [], claims: [], holds: [], messages: [], runs: [], jobs: [],
      questions: [], memory: [], away: null, check: null, allowed: [],
      tasks: [1, 2, 3].map(number => ({
        number, title: "Step " + number, stage: number === 3 ? "done" : "open",
        after: number === 2 ? [1] : [], notes: [], paths: [], agent: null,
        by: "you", detail: "", changed: 1,
      })),
      works: [{
        id: "one", agent: "a", name: "A", owner: "you", task: 3,
        intent: "Update icons", paths: ["icons.ts"], verdict: "accepted", at: 1,
      }],
    },
  });
}

const look = {
  restore: () => executeCommand("marrow.agents.restoreFinished"),
  acts,
  hear: (text: string) => {
    say("codex-12", "Codex of Ben", text);
    show();
  },
};
export type ChatLook = typeof look;
declare global {
  interface Window {
    chatLook: ChatLook;
  }
}
window.chatLook = look;

createRoot(document.querySelector("#root")!).render(
  <Tooltip.Provider>
    <div className="flex h-screen justify-end">
      {board ? <AgentsView tools={null} /> : <ChatBar />}
    </div>
  </Tooltip.Provider>,
);
