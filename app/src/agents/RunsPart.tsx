/** Teams at work, and what came out of them, in the Agents view. */
import { Check, Circle, CircleDashed, FileCheck2, Square, X } from "lucide-react";
import { useState } from "react";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Menu, More } from "../components/Menu";
import { Heading } from "../components/Section";
import type { TeamPiece, TeamRun } from "../host/agents";
import { menuFor } from "../menus/registry";
import { run as runNow } from "../stores/notifications";
import { useAgents } from "./store";
import { isAtWork, progressOf, reviewRun, stopTeam } from "./team";

const LATEST = 3;

const markOf = ({ isDone, problem, agent }: TeamPiece) => {
  if (isDone) return { Icon: Check, words: "Done" };
  if (problem !== null) return { Icon: X, words: problem };
  return agent === null
    ? { Icon: Circle, words: "Not begun" }
    : { Icon: CircleDashed, words: "In work" };
};

function Row({ run }: { run: TeamRun }) {
  const [isOpen, setOpen] = useState(isAtWork(run));
  const waits = useAgents((state) =>
    state.view?.works.some(({ id, verdict }) => id === run.work && verdict === "waiting"),
  );
  return (
    <Menu entries={() => menuFor("team", run)}>
      <li className="group rounded-[3px] px-2 py-1 hover:bg-hover" data-run={run.id}>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-expanded={isOpen}
            className="min-w-0 flex-1 text-left"
            title={run.goal}
            onClick={() => setOpen(!isOpen)}
          >
            <span className="block truncate leading-5">{run.goal}</span>
            <span className="block truncate text-xs leading-4 text-secondary">
              {progressOf(run)}
            </span>
          </button>
          {isAtWork(run) ? (
            <IconButton
              label="Stop the team"
              icon={Square}
              size={12}
              onClick={() => runNow(() => stopTeam(run))}
            />
          ) : (
            waits && (
              <IconButton
                label="Review the result"
                icon={FileCheck2}
                size={14}
                onClick={() => reviewRun(run)}
              />
            )
          )}
          <More entries={() => menuFor("team", run)} label="More for this team" />
        </div>
        {isOpen && (
          <ul className="mt-1 space-y-0.5 text-xs">
            {run.pieces.map((piece, at) => {
              const { Icon, words } = markOf(piece);
              return (
                <li key={at} className="flex items-start gap-1.5" title={words}>
                  <Icon size={12} aria-label={words} className="mt-0.5 flex-none text-secondary" />
                  <span className="min-w-0 wrap-anywhere">{piece.title}</span>
                </li>
              );
            })}
            {run.tested && <li className="text-secondary">Tests: {run.tested[1]}</li>}
            {run.findings.map((finding, at) => (
              <li key={`finding-${at}`} className="wrap-anywhere text-secondary">
                {finding.path}
                {finding.line > 0 && `:${finding.line}`}: {finding.text}
              </li>
            ))}
            <li className="text-secondary tabular-nums">
              {(run.usage.input + run.usage.output).toLocaleString()} tokens
            </li>
          </ul>
        )}
      </li>
    </Menu>
  );
}

export function Runs() {
  const runs = useAgents((state) => state.view?.runs);
  const [showsAll, setShowsAll] = useState(false);
  if (!runs || runs.length === 0) return null;
  const shown = showsAll ? runs : runs.filter((run, at) => isAtWork(run) || at < LATEST);
  return (
    <section data-part="agents.teams">
      <Heading>Teams</Heading>
      <ul className="-mx-2">
        {shown.map((run) => (
          <Row key={run.id} run={run} />
        ))}
      </ul>
      {(showsAll || shown.length < runs.length) && (
        <button
          type="button"
          className="mt-1 text-xs text-secondary hover:text-primary hover:underline"
          onClick={() => setShowsAll(!showsAll)}
        >
          {showsAll ? "Only the latest" : `${runs.length - shown.length} earlier`}
        </button>
      )}
    </section>
  );
}

export const StartTeam = () => (
  <button type="button" className="button" onClick={() => runCommand("marrow.team.start")}>
    Start a team…
  </button>
);
