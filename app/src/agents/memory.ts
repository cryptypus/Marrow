/** What the project's memory holds, and what the user does with it. */
import { agentHost, type Fact, type FactKind } from "../host/agents";
import { confirmDone } from "../stores/notifications";
import { ask, askText } from "../stores/overlay";
import { refreshAgents } from "./store";

export const KIND_NAMES: Record<FactKind, string> = {
  decision: "Decision",
  convention: "Convention",
};

const change = (act: Parameters<typeof agentHost.changeMemory>[0]) =>
  agentHost.changeMemory(act).finally(refreshAgents);

/** Suggestions, and what counts, the newest first. */
export function sortFacts(facts: Fact[]) {
  const sorted = facts.toSorted((a, b) => b.origin.at - a.origin.at);
  return {
    suggested: sorted.filter(({ isApproved }) => !isApproved),
    approved: sorted.filter(({ isApproved }) => isApproved),
  };
}

export function originOf({ origin, edited }: Fact): string {
  const day = new Date(origin.at).toLocaleDateString();
  const task = origin.task === null ? "" : `, task ${origin.task}`;
  return `${origin.name}${task}, ${day}${edited === null ? "" : ", changed by you"}`;
}

export async function addFact() {
  const kind = await ask("Remember for this project", "Agents read it when they begin.", [
    { id: "decision", label: "A decision" },
    { id: "convention", label: "A convention", primary: true },
  ]);
  if (!kind) return;
  const text = await askText({
    title: `New ${kind}`,
    value: "",
    placeholder: "In a sentence or two",
    action: "Add",
  });
  if (text?.trim()) await change({ do: "add", kind, text });
}

export async function editFact({ id, kind, text }: Fact) {
  const now = await askText({ title: `Change this ${kind}`, value: text, action: "Save" });
  if (now?.trim()) await change({ do: "edit", id, kind, text: now });
}

export const switchKind = ({ id, kind, text }: Fact) =>
  change({ do: "edit", id, kind: kind === "decision" ? "convention" : "decision", text });

export async function approveFact({ id }: Fact) {
  await change({ do: "approve", id });
  confirmDone("Agents know this now");
}

export const deleteFact = ({ id }: Fact) => change({ do: "delete", id });
