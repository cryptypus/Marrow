/** Agents among the people of a live project. */
import { Eye, X } from "lucide-react";

import { Hint } from "../components/Hint";
import { Menu } from "../components/Menu";
import type { AgentInfo } from "../host/agents";
import { menuFor } from "../menus/registry";
import { goToAgent } from "./actions";
import { AgentFace, colorOfAgent, isThere } from "./AgentFace";
import { followAgent, stopFollowingAgent, useFollowed } from "./follow";
import { useAgents } from "./store";

const NOBODY: AgentInfo[] = [];
const useHere = () => (useAgents((state) => state.view?.agents) ?? NOBODY).filter(isThere);

const whereIs = ({ spot, doing }: AgentInfo) => (spot ? `${spot.path}:${spot.line}` : doing);

export function LiveAgents() {
  return useHere().map((agent) => (
    <Menu key={agent.id} entries={() => menuFor("agent", agent)}>
      <li className="rounded-[3px] px-2 py-1 hover:bg-hover">
        <button
          type="button"
          className="flex w-full items-center gap-2 text-left"
          title={agent.device}
          onClick={() => goToAgent(agent)}
        >
          <AgentFace agent={agent} size={22} />
          <span className="min-w-0 flex-1">
            <span className="block truncate leading-4">
              {agent.name}
              <span className="text-secondary">, {agent.owner}'s agent</span>
            </span>
            <span className="block truncate text-xs leading-4 text-secondary">
              {whereIs(agent) || "Inside"}
            </span>
          </span>
        </button>
      </li>
    </Menu>
  ));
}

/** Says whom the editor goes along with, and ends it. */
export function FollowedAgent() {
  const id = useFollowed((state) => state.id);
  const agent = useHere().find((one) => one.id === id);
  if (!agent) return null;
  return (
    <button
      type="button"
      className="flex h-6 items-center gap-1.5 rounded-[3px] bg-active px-2 text-xs"
      title="Stop following"
      onClick={stopFollowingAgent}
    >
      <Eye size={12} style={{ color: colorOfAgent(agent.id) }} />
      Following {agent.name}
      <X size={11} className="text-secondary" />
    </button>
  );
}

const MOST = 4;

/** In the title bar, after the people. */
export function AgentsHere() {
  const agents = useHere();
  const followed = useFollowed((state) => state.id);
  return (
    <>
      {agents.slice(0, MOST).map((agent) => (
        <Menu key={agent.id} entries={() => menuFor("agent", agent)}>
          <span>
            <Hint text={`${agent.name}, ${agent.owner}'s agent. ${whereIs(agent)}`}>
              <button
                type="button"
                aria-label={`Go to ${agent.name}`}
                className={`rounded-[3px] ${agent.id === followed ? "outline-2 outline-offset-1 outline-primary" : ""}`}
                onClick={() => goToAgent(agent)}
                onDoubleClick={() => followAgent(agent)}
              >
                <AgentFace agent={agent} size={22} />
              </button>
            </Hint>
          </span>
        </Menu>
      ))}
      {agents.length > MOST && (
        <span className="text-xs text-secondary">+{agents.length - MOST}</span>
      )}
    </>
  );
}
