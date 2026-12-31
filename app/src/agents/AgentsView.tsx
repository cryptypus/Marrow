import {
  ArrowDown,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  FileCheck2,
  MessageSquare,
  OctagonX,
  Plus,
  Settings2,
  Square,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Menu, More } from "../components/Menu";
import { menuFor } from "../menus/registry";
import { Heading, Note } from "../components/Section";
import type { ViewProps } from "../components/Sidebar";
import type {
  AgentInfo,
  AgentMessage,
  AgentMode,
  AgentTask,
  AgentWork,
  Director,
  Question,
} from "../host/agents";
import { run } from "../stores/notifications";
import {
  continueAgent,
  freeFiles,
  goToAgent,
  MODES,
  stopAgent,
  stopDirecting,
} from "./actions";
import { AgentFace, isThere } from "./AgentFace";
import { projectRoot } from "../stores/project";
import { taskFlow, taskKey, useDismissed, useFolded, workKey } from "./boardView";
import { useUnread } from "./groupChat";
import { Jobs } from "./JobsPart";
import { Suggestions } from "./MemoryPart";
import { Findings } from "./ReviewPart";
import { Runs, StartTeam } from "./RunsPart";
import {
  decide,
  isAsleep,
  type KeptFile,
  keptFiles,
  review,
  toReview,
  useAgents,
} from "./store";

/** Who works here, what they need, what they do, and what they have done. */
export function AgentsView({ tools }: ViewProps) {
  const view = useAgents((state) => state.view);
  const isRunning = view?.seats.some(
    ({ id, stopped }) =>
      stopped === null && view.agents.some((agent) => agent.id === id && isThere(agent)),
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
      {tools &&
        createPortal(
          <>
            <IconButton label="New agent" icon={Plus} command="marrow.agents.new" />
            <IconButton
              label="Stop all my agents"
              icon={OctagonX}
              command="marrow.agents.stopAll"
              disabled={!isRunning}
            />
            <IconButton label="Models and set-up" icon={Settings2} command="marrow.ai.setUp" />
          </>,
          tools,
        )}
      {view && (
        <>
          {view.questions.map((question) => (
            <Ask key={question.number} question={question} />
          ))}
          {view.away && <Note>{view.away}</Note>}
          <Agents agents={view.agents.filter(isThere)} />
          <Directors people={view.directors ?? []} />
          <Kept files={keptFiles(view)} />
          <Runs />
          <Jobs />
          <Works works={toReview(view)} />
          <Findings />
          <Suggestions />
          <Tasks tasks={view.tasks} />
          <Done works={view.works} />
          <Messages />
        </>
      )}
    </div>
  );
}

const small = "button h-6 px-2";

/** Only here an agent gets its answer. */
function Ask({ question }: { question: Question }) {
  const [mayEditLive, setEditLive] = useState(false);
  const [mayRunAny, setRunAny] = useState(false);
  const { kind, title, detail, danger, canLast } = question;
  const answer = (decision: Parameters<typeof decide>[1]) => () => decide(question, decision);
  const allow = (mode: AgentMode) => answer({ is: "let", mode, mayEditLive, mayRunAny });
  return (
    <section
      aria-label={title}
      className="space-y-2 rounded-[3px] border border-control p-2.5"
      data-question={question.number}
    >
      <p className="font-semibold wrap-anywhere">{title}</p>
      {detail !== "" &&
        (kind === "connect" ? (
          <p className="text-xs wrap-anywhere text-secondary">{detail}</p>
        ) : (
          <pre className="max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
            {detail}
          </pre>
        ))}
      {danger && <Note>{danger}</Note>}
      {kind === "connect" ? (
        <>
          <div className="flex flex-col gap-1">
            {(Object.keys(MODES) as AgentMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className="rounded-[3px] border border-border px-2 py-1 text-left hover:border-control"
                onClick={allow(mode)}
              >
                {MODES[mode].label}
                <span className="block text-xs text-secondary">{MODES[mode].about}</span>
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="accent-accent"
              checked={mayEditLive}
              onChange={(event) => setEditLive(event.target.checked)}
            />
            May also edit the project directly, without review
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="accent-accent"
              checked={mayRunAny}
              onChange={(event) => setRunAny(event.target.checked)}
            />
            May also run any command without asking
          </label>
          <button type="button" className={small} onClick={answer({ is: "no", why: "" })}>
            Not here
          </button>
        </>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className="button button-primary h-6 px-2"
            onClick={answer({ is: "yes" })}
          >
            Allow
          </button>
          {canLast && (
            <button
              type="button"
              className={small}
              title="Exactly this one, from now on"
              onClick={answer({ is: "always" })}
            >
              Always allow this
            </button>
          )}
          {kind === "run" && (
            <button
              type="button"
              className={small}
              title="Let this agent run any command without asking"
              onClick={answer({ is: "alwaysAll" })}
            >
              Allow any command
            </button>
          )}
          <button type="button" className={small} onClick={answer({ is: "no", why: "" })}>
            Refuse
          </button>
        </div>
      )}
    </section>
  );
}

function Agents({ agents }: { agents: AgentInfo[] }) {
  return (
    <BoardSection part="agents.agents" title="Agents">
      {agents.length === 0 ? (
        <div className="space-y-2">
          <p className="text-secondary">No agents</p>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="button button-primary"
              onClick={() => runCommand("marrow.agents.new")}
            >
              New agent
            </button>
            <button
              type="button"
              className="button"
              onClick={() => runCommand("marrow.agents.connect")}
            >
              Connect an agent…
            </button>
            <StartTeam />
          </div>
        </div>
      ) : (
        <ul className="-mx-2">
          {agents.map((agent) => (
            <Row key={agent.id} agent={agent} />
          ))}
        </ul>
      )}
    </BoardSection>
  );
}

/** Also those who are not here now, so that it can always be taken back. */
function Directors({ people }: { people: Director[] }) {
  if (people.length === 0) return null;
  return (
    <BoardSection part="agents.directors" title="May direct my agents">
      <ul>
        {people.map((person) => (
          <li key={person.login} className="flex items-center gap-2 py-1">
            <span className="min-w-0 flex-1 truncate" title={person.login}>
              {person.name}
            </span>
            <button
              type="button"
              className={small}
              aria-label={`Do not let ${person.name} direct my agents`}
              onClick={() => run(() => stopDirecting(person))}
            >
              End
            </button>
          </li>
        ))}
      </ul>
    </BoardSection>
  );
}

/** Files of agents that are gone. Nobody else can change them until a person frees them. */
function Kept({ files }: { files: KeptFile[] }) {
  if (files.length === 0) return null;
  return (
    <BoardSection part="agents.kept" title="Kept files">
      <ul className="-mx-2">
        {files.map(({ path, agent }) => (
          <Menu key={path} entries={() => menuFor("agent", agent)}>
            <li className="group flex items-center gap-2 rounded-[3px] px-2 py-1 hover:bg-hover">
              <span className="min-w-0 flex-1" title={path}>
                <span className="block truncate leading-4">{path}</span>
                <span className="block truncate text-xs leading-4 text-secondary">
                  {agent.name}, {agent.owner}
                </span>
              </span>
              <button type="button" className={small} onClick={() => run(() => freeFiles(agent))}>
                Free…
              </button>
              <More entries={() => menuFor("agent", agent)} label={`More for ${path}`} />
            </li>
          </Menu>
        ))}
      </ul>
    </BoardSection>
  );
}

const MOODS: Record<AgentInfo["mood"], string> = {
  working: "Working",
  waiting: "Waiting",
  asking: "Waits for its owner",
  paused: "Paused",
  stopped: "Stopped",
  gone: "Gone",
};

const count = (amount: number) =>
  amount >= 10_000 ? `${Math.round(amount / 1000).toLocaleString()}k` : amount.toLocaleString();

function Row({ agent }: { agent: AgentInfo }) {
  const [isOpen, setOpen] = useState(false);
  const view = useAgents((state) => state.view);
  const seat = view?.seats.find(({ id }) => id === agent.id);
  const task = view?.tasks.find((one) => one.agent === agent.id && one.stage === "taken");
  const claims = view?.claims.filter((claim) => claim.agent === agent.id) ?? [];
  const held = view?.holds.filter((hold) => hold.agent === agent.id) ?? [];
  const wake = seat?.wake;
  // Before its last deed, which the board remembers for a while.
  const rest =
    wake?.isWaking && !seat?.isConnected
      ? "Is being woken"
      : seat && isAsleep(seat)
        ? "Closed, wakes for news"
        : undefined;
  const doing =
    seat?.stopped ??
    rest ??
    (agent.mood === "working" && agent.doing ? agent.doing : MOODS[agent.mood]);
  const { input = 0, output = 0, steps = 0 } = seat?.usage ?? {};
  return (
    <Menu entries={() => menuFor("agent", agent)}>
      <li className="group rounded-[3px] px-2 py-1 hover:bg-hover" data-agent={agent.id}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={isOpen}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            title={`${agent.id}\n${agent.owner}, ${agent.device}`}
            onClick={() => setOpen(!isOpen)}
            onDoubleClick={() => goToAgent(agent)}
          >
            <AgentFace agent={agent} size={22} />
            <span className="min-w-0 flex-1">
              <span className="block truncate leading-4">
                {agent.name}
                <span className="text-secondary">, {seat ? "yours" : agent.owner}</span>
              </span>
              <span className="block truncate text-xs leading-4 text-secondary">{doing}</span>
            </span>
            {isOpen ? (
              <ChevronDown size={13} className="flex-none text-secondary" />
            ) : (
              <ChevronRight size={13} className="flex-none text-secondary" />
            )}
          </button>
          {seat &&
            (seat.stopped === null ? (
              <IconButton
                label={`Stop ${agent.name}`}
                icon={Square}
                size={12}
                onClick={() => stopAgent(agent.id)}
              />
            ) : (
              <IconButton
                label={`Let ${agent.name} go on`}
                icon={CirclePlay}
                size={14}
                onClick={() => continueAgent(agent.id)}
              />
            ))}
          <More entries={() => menuFor("agent", agent)} label={`More for ${agent.name}`} />
        </div>
        {isOpen && (
          <dl className="mt-1.5 mb-1 ml-[30px] grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs [&_dt]:text-secondary">
            {seat?.standing && (
              <>
                <dt>May</dt>
                <dd>
                  {MODES[seat.standing.mode].label}
                  {seat.standing.mayEditLive ? ", edits the project directly" : ""}
                  {seat.standing.mayRunAny && seat.standing.mode !== "read"
                    ? ", runs any command"
                    : ""}
                </dd>
              </>
            )}
            {wake?.isAllowed && (
              <>
                <dt>Woken by</dt>
                <dd className="wrap-anywhere">
                  {wake.line}
                  {!wake.isKnown && <p>Not yet: Marrow does not know its session.</p>}
                  {wake.problem && <p className="text-critical">{wake.problem}</p>}
                </dd>
              </>
            )}
            {task && (
              <>
                <dt>Task</dt>
                <dd className="wrap-anywhere">
                  {task.number}. {task.title}
                </dd>
              </>
            )}
            {claims.length > 0 && (
              <>
                <dt>Works on</dt>
                <dd className="wrap-anywhere">{claims.flatMap(({ paths }) => paths).join(", ")}</dd>
              </>
            )}
            {agent.spot && (
              <>
                <dt>Is in</dt>
                <dd className="wrap-anywhere">
                  {agent.spot.path}:{agent.spot.line}
                </dd>
              </>
            )}
            {held.length > 0 && (
              <>
                <dt>Only it edits</dt>
                <dd className="wrap-anywhere">{held.map(({ path }) => path).join(", ")}</dd>
              </>
            )}
            {steps > 0 && (
              <>
                <dt>Used</dt>
                <dd className="tabular-nums">
                  {input + output > 0 && `${count(input)} tokens in, ${count(output)} out, `}
                  {steps} {steps === 1 ? "step" : "steps"}
                </dd>
              </>
            )}
            {seat && seat.recent.length > 0 && (
              <>
                <dt>Lately</dt>
                <dd className="space-y-0.5 wrap-anywhere">
                  {seat.recent.slice(-6).map((line, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- the same line may repeat
                    <p key={index}>{line}</p>
                  ))}
                </dd>
              </>
            )}
          </dl>
        )}
      </li>
    </Menu>
  );
}

const files = (paths: string[]) => (paths.length === 1 ? paths[0]! : `${paths.length} files`);

function Works({ works }: { works: AgentWork[] }) {
  if (works.length === 0) return null;
  return (
    <BoardSection part="agents.review" title="To review">
      <ul className="-mx-2">
        {works.map((work) => (
          <Menu key={work.id} entries={() => menuFor("work", work)}>
            <li>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-[3px] px-2 py-1 text-left hover:bg-hover"
                onClick={() => review(work)}
              >
                <FileCheck2 size={16} className="flex-none text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate leading-4">{work.intent}</span>
                  <span className="block truncate text-xs leading-4 text-secondary">
                    {work.name}, {files(work.paths)}
                  </span>
                </span>
              </button>
            </li>
          </Menu>
        ))}
      </ul>
    </BoardSection>
  );
}

function BoardSection({ part, title, tools, children }: {
  part: string;
  title: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const folded = useFolded(state => state[part]);
  const Arrow = folded ? ChevronRight : ChevronDown;
  return (
    <section data-part={part}>
      <Heading tools={tools}>
        <button
          type="button"
          className="flex w-full items-center gap-1 hover:text-primary"
          aria-expanded={!folded}
          onClick={() => runCommand("marrow.toggle." + part)}
        >
          <Arrow size={14} />
          {title}
        </button>
      </Heading>
      {!folded && children}
    </section>
  );
}

const STAGES: Record<AgentTask["stage"], string> = {
  open: "Free",
  taken: "In work",
  review: "To review",
  done: "Done",
  dropped: "Dropped",
};

function Tasks({ tasks }: { tasks: AgentTask[] }) {
  const [showsAll, setShowsAll] = useState(false);
  const agents = useAgents((state) => state.view?.agents);
  const dismissed = useDismissed(projectRoot());
  const open = tasks.filter(({ stage }) => stage !== "done" && stage !== "dropped");
  const active = new Set(open.map(t => t.number));
  const visible = tasks.filter(t => active.has(t.number) || !dismissed.has(taskKey(t)));
  const closed = visible.length - open.length;
  const shown = taskFlow(showsAll ? visible : open);
  return (
    <BoardSection part="agents.tasks" title="Tasks" tools={<IconButton label="New task" icon={Plus} size={13} command="marrow.agents.newTask" />}>
      {!shown.length && <p className="text-secondary">No open tasks</p>}
      <ul className="space-y-1">
        {shown.map(({task, parents}) => {
          const holder = agents?.find(({ id }) => id === task.agent);
          const finished = !active.has(task.number);
          return (
            <Menu key={task.number} entries={() => menuFor("task", task)}>
              <li
                className="group"
                title={[task.detail, ...task.notes].filter(Boolean).join("\n\n")}
              >
                {parents.length > 0 && (
                  <div className="flex items-center gap-1 px-2 py-0.5 text-xs text-secondary">
                    <ArrowDown size={13} className="shrink-0" />
                    <span className="wrap-anywhere">After {parents.map(n => "#" + n).join(", ")}</span>
                  </div>
                )}
                <div className="flex items-start gap-2 rounded border border-border px-2 py-1 hover:bg-hover">
                <span className="text-xs leading-5 text-secondary tabular-nums">#{task.number}</span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`block leading-5 wrap-anywhere ${task.stage === "dropped" ? "text-secondary line-through" : ""}`}
                  >
                    {task.title}
                  </span>
                  <span className="block truncate text-xs leading-4 text-secondary">
                    {STAGES[task.stage]}
                    {task.agent && ` · ${holder?.name ?? task.agent}`}
                  </span>
                </span>
                {finished && <Dismiss item={taskKey(task)} name={`task ${task.number}`} />}
                <More
                  entries={() => menuFor("task", task)}
                  label={`More for task ${task.number}`}
                />
                </div>
              </li>
            </Menu>
          );
        })}
      </ul>
      {closed > 0 && (
        <button
          type="button"
          className="mt-1 text-xs text-secondary hover:text-primary hover:underline"
          onClick={() => setShowsAll(!showsAll)}
        >
          {showsAll ? "Only what is left" : `${closed} finished`}
        </button>
      )}
    </BoardSection>
  );
}

const VERDICTS: Record<AgentWork["verdict"], string> = {
  waiting: "waits for its owner",
  accepted: "accepted",
  partly: "accepted in part",
  rejected: "rejected",
  sentBack: "sent back",
  undone: "undone",
};

function Dismiss({ item, name }: { item: string; name: string }) {
  return <IconButton icon={X} size={13} label={`Dismiss ${name}`} onClick={() => runCommand("marrow.agents.dismiss", item)} />;
}

const LATEST = 5;

function Done({ works }: { works: AgentWork[] }) {
  const waiting = new Set(toReview(useAgents((state) => state.view)).map(({ id }) => id));
  const dismissed = useDismissed(projectRoot());
  const rest = works
    .filter(work => !waiting.has(work.id) && (work.verdict === "waiting" || !dismissed.has(workKey(work))))
    .toSorted((a, b) => b.at - a.at)
    .slice(0, LATEST);
  if (rest.length === 0) return null;
  return (
    <BoardSection part="agents.finished" title="Finished work">
      <ul className="-mx-2">
        {rest.map((work) => (
          <Menu key={work.id} entries={() => menuFor("work", work)}>
            <li className="group flex items-center gap-1 border-b border-border px-2 py-1.5 last:border-0 hover:bg-hover">
              {work.verdict === "accepted" && <Check size={14} className="shrink-0 text-secondary" />}
              <span className="min-w-0 flex-1" title={[work.intent, ...work.paths].join("\n")}>
                <span className="block truncate leading-4">{work.intent}</span>
                <span className="block truncate text-xs leading-4 text-secondary">
                  {work.name} · {VERDICTS[work.verdict]}
                </span>
              </span>
              {work.verdict !== "waiting" && <Dismiss item={workKey(work)} name={work.intent} />}
              <More entries={() => menuFor("work", work)} label={`More for ${work.intent}`} />
            </li>
          </Menu>
        ))}
      </ul>
    </BoardSection>
  );
}

const NO_MESSAGES: AgentMessage[] = [];
const NO_AGENTS: AgentInfo[] = [];

function Messages() {
  const messages = useAgents((state) => state.view?.messages) ?? NO_MESSAGES;
  const agents = useAgents((state) => state.view?.agents) ?? NO_AGENTS;
  const unread = useUnread();
  if (messages.length === 0 && !agents.some(isThere)) return null;
  return (
    <BoardSection part="agents.messages" title={unread ? `Messages, ${unread} unread` : "Messages"} tools={<IconButton label="Open the group chat" icon={MessageSquare} size={13} command="marrow.agents.chat" />}>
      <button
        type="button"
        className="-mx-2 block w-[calc(100%+16px)] space-y-1 rounded-[3px] px-2 py-1 text-left text-xs hover:bg-hover"
        onClick={() => runCommand("marrow.agents.chat")}
      >
        {messages.length === 0 && <span className="text-secondary">Write to everyone</span>}
        {messages.slice(-3).map(({ number, from, text }) => (
          <span key={number} className="block truncate">
            <span className="text-secondary">{from}</span> {text}
          </span>
        ))}
      </button>
    </BoardSection>
  );
}
