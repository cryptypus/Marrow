/**
 * How agents show among people: a square instead of a round sign, with the icon of their program,
 * and always with their owner.
 */
import { useMemo } from "react";

import type { AgentInfo } from "../host/agents";
import { initialsOf } from "../live/people";
import { useProject } from "../stores/project";
import { pathKey, relativeTo } from "../utils/paths";
import { PROGRAM_ICONS, programOf } from "./programs";
import { useAgents } from "./store";

const COLORS = 12;

function wished(id: string): number {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.codePointAt(0)!) % 100_003;
  return sum % COLORS;
}

/**
 * The same for everyone, because it comes from the names that all of them see. No two have the same
 * while there are enough colours.
 */
export function agentColor(id: string, all = agentIds()): number {
  const taken = new Set<number>();
  for (const other of all) {
    let color = wished(other);
    while (taken.has(color) && taken.size < COLORS) color = (color + 1) % COLORS;
    if (other === id) return color;
    taken.add(color);
  }
  return wished(id);
}

const agentIds = () =>
  (useAgents.getState().view?.agents ?? [])
    .map(({ id }) => id)
    .toSorted((a, b) => (a < b ? -1 : 1));

export const colorOfAgent = (id: string) => `var(--peer-${agentColor(id)})`;

export const isThere = ({ mood }: AgentInfo) => mood !== "gone";

export function AgentFace({ agent, size = 16 }: { agent: AgentInfo; size?: number }) {
  const color = colorOfAgent(agent.id);
  const isFilled = agent.spot?.isEditing === true || agent.mood === "working";
  const Icon = PROGRAM_ICONS[programOf(agent.id)];
  return (
    <span
      aria-hidden
      className={`grid flex-none place-items-center rounded-[3px] font-semibold ${isThere(agent) ? "" : "opacity-45"}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(8, Math.round(size * 0.5)),
        lineHeight: 1,
        ...(isFilled
          ? { background: color, color: "var(--background)" }
          : { color, boxShadow: `inset 0 0 0 1.5px ${color}` }),
      }}
    >
      {Icon ? <Icon size={Math.round(size * 0.7)} /> : initialsOf(agent.name)}
    </span>
  );
}

/** By the shared path of the file they are in. */
export function agentsByPath(agents: AgentInfo[] | undefined): Map<string, AgentInfo[]> {
  const found = new Map<string, AgentInfo[]>();
  for (const agent of agents ?? []) {
    if (!agent.spot || !isThere(agent)) continue;
    const key = pathKey(agent.spot.path);
    found.set(key, [...(found.get(key) ?? []), agent]);
  }
  return found;
}

const MOST = 2;

/** The agents in one file, for a tab or a row of the explorer. */
export function AgentFaces({ path }: { path: string | undefined }) {
  const agents = useAgents((state) => state.view?.agents);
  const root = useProject((state) => state.root);
  const here = useMemo(() => {
    if (path === undefined || !agents || agents.length === 0) return [];
    const own = relativeTo(path, root).replaceAll("\\", "/");
    return agentsByPath(agents).get(pathKey(own)) ?? [];
  }, [path, agents, root]);
  return here.length === 0 ? null : <AgentRow agents={here} />;
}

export function AgentRow({ agents: here }: { agents: AgentInfo[] }) {
  const words = here
    .map(
      ({ name, owner, spot }) =>
        `${name}, ${owner}'s agent, ${spot?.isEditing ? "edits" : "reads"} this`,
    )
    .join("\n");
  return (
    <span title={words} aria-label={words} role="img" className="flex flex-none gap-0.5">
      {here.slice(0, MOST).map((agent) => (
        <AgentFace key={agent.id} agent={agent} size={14} />
      ))}
      {here.length > MOST && (
        <span className="text-[10px] text-secondary">+{here.length - MOST}</span>
      )}
    </span>
  );
}
