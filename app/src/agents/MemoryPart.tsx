/** The project's memory: on the page for models, and what waits for approval in the Agents view. */
import { Check, Pencil, Plus, Trash2 } from "lucide-react";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Menu } from "../components/Menu";
import { Heading } from "../components/Section";
import type { Fact } from "../host/agents";
import { menuFor } from "../menus/registry";
import { run } from "../stores/notifications";
import { approveFact, deleteFact, editFact, KIND_NAMES, originOf, sortFacts } from "./memory";
import { useAgents } from "./store";

const NONE: Fact[] = [];
const useFacts = () => sortFacts(useAgents((state) => state.view?.memory) ?? NONE);

function Row({ fact }: { fact: Fact }) {
  return (
    <Menu entries={() => menuFor("memory", fact)}>
      <li className="group flex items-start gap-1 rounded-[3px] px-2 py-1 hover:bg-hover">
        <span className="min-w-0 flex-1">
          <span className="block whitespace-pre-wrap select-text wrap-anywhere">{fact.text}</span>
          <span className="block text-xs text-secondary">
            {KIND_NAMES[fact.kind]}. {originOf(fact)}
          </span>
        </span>
        {!fact.isApproved && (
          <IconButton
            label="Approve"
            icon={Check}
            size={14}
            onClick={() => run(() => approveFact(fact))}
          />
        )}
        <IconButton
          label="Change"
          icon={Pencil}
          size={13}
          onClick={() => run(() => editFact(fact))}
        />
        <IconButton
          label="Delete"
          icon={Trash2}
          size={13}
          onClick={() => run(() => deleteFact(fact))}
        />
      </li>
    </Menu>
  );
}

/** Nothing of these counts yet. */
export function Suggestions() {
  const { suggested } = useFacts();
  if (suggested.length === 0) return null;
  return (
    <section data-part="agents.suggested">
      <Heading>To remember?</Heading>
      <ul className="-mx-2">
        {suggested.map((fact) => (
          <Row key={fact.id} fact={fact} />
        ))}
      </ul>
    </section>
  );
}

export function MemoryPart() {
  const isOn = useAgents((state) => state.isOn);
  const { suggested, approved } = useFacts();
  if (!isOn) return null;
  return (
    <section id="ai-memory" aria-label="Memory">
      <h2 className="mb-1.5 text-base font-semibold">Memory</h2>
      <p className="mb-2 text-secondary">What agents are told about this project.</p>
      {suggested.length > 0 && (
        <>
          <p className="text-xs text-secondary">Suggested, not used yet</p>
          <ul className="-mx-2 mb-2">
            {suggested.map((fact) => (
              <Row key={fact.id} fact={fact} />
            ))}
          </ul>
        </>
      )}
      <ul className="-mx-2">
        {approved.map((fact) => (
          <Row key={fact.id} fact={fact} />
        ))}
      </ul>
      <button
        type="button"
        className="button mt-2 flex items-center gap-1.5"
        onClick={() => runCommand("marrow.memory.add")}
      >
        <Plus size={13} />
        Add
      </button>
    </section>
  );
}
