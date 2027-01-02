import { ArrowUp } from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "../components/IconButton";
import { Menu, More } from "../components/Menu";
import { useEnd } from "../components/useEnd";
import type { AgentInfo, AgentMessage } from "../host/agents";
import type { Person } from "../host/bridge";
import { Face } from "../live/Faces";
import { initialsOf } from "../live/people";
import { useCurrentProject } from "../live/store";
import { menuFor } from "../menus/registry";
import { run } from "../stores/notifications";
import { AgentFace, isThere } from "./AgentFace";
import {
  type Block,
  blocksOf,
  isFromBoard,
  isMine,
  markRead,
  matching,
  mentionBefore,
  type Named,
  namedHere,
  piecesOf,
  sendToAll,
  useGroupChat,
  whoAmI,
} from "./groupChat";
import { PROGRAM_ICONS, programOf } from "./programs";
import { mentionsMe } from "./chatNotifications";
import { isAsleep, useAgents } from "./store";

const NO_MESSAGES: AgentMessage[] = [];
const NO_AGENTS: AgentInfo[] = [];
const NO_PEOPLE: Person[] = [];

const useAll = () => {
  const messages = useAgents((state) => state.view?.messages) ?? NO_MESSAGES;
  const agents = useAgents((state) => state.view?.agents) ?? NO_AGENTS;
  const seats = useAgents((state) => state.view?.seats);
  const project = useCurrentProject();
  return {
    messages,
    agents,
    seatIds: useMemo(() => seats?.map(({ id }) => id) ?? [], [seats]),
    people: project?.people ?? NO_PEOPLE,
    me: whoAmI(project),
  };
};

/** All people and agents of the project, in one conversation. */
export function GroupChat() {
  const { messages, agents, seatIds, people, me } = useAll();
  const box = useRef<HTMLDivElement>(null);
  useEnd(box);
  useEffect(() => {
    const read = () => document.hasFocus() && markRead();
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each new message is read
  }, [messages]);
  const blocks = useMemo(() => blocksOf(messages), [messages]);
  const names = useMemo(
    () => [...people.map(({ name }) => name), ...agents.map(({ id }) => id)],
    [people, agents],
  );
  return (
    <>
      <Here agents={agents} people={people} />
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-3 px-4 py-2" role="log" aria-label="Group chat">
          {blocks.length === 0 && (
            <p className="text-secondary">No messages. Everyone in the project reads this.</p>
          )}
          {blocks.map((block) => (
            <Fragment key={block.first.number}>
              {block.isNewDay && <Day at={block.first.at} />}
              <Said
                block={block}
                isOwn={isMine(block.first, me)}
                isNews={isFromBoard(block.first, me)}
                agents={agents}
                people={people}
                names={names}
                me={me}
                seatIds={seatIds}
              />
            </Fragment>
          ))}
        </div>
      </div>
      <Working agents={agents} />
      <Writer all={namedHere(agents, people, me)} />
    </>
  );
}

/** Who reads this. */
function Here({ agents, people }: { agents: AgentInfo[]; people: Person[] }) {
  const reachable = agents.filter(isThere);
  if (reachable.length + people.length === 0) return null;
  return (
    <ul
      aria-label="In this chat"
      className="flex flex-none flex-wrap items-center gap-1 border-b border-border px-4 py-2"
    >
      {people.map((person) => (
        <li key={person.id}>
          <Face person={person} size={20} />
        </li>
      ))}
      {reachable.map((agent) => (
        <Menu key={agent.id} entries={() => menuFor("agent", agent)}>
          <li title={`${agent.id}\n${agent.name} of ${agent.owner}`}>
            <span className="sr-only">{agent.id}</span>
            <AgentFace agent={agent} size={20} />
          </li>
        </Menu>
      ))}
    </ul>
  );
}

function Day({ at }: { at: number }) {
  const day = new Date(at);
  return (
    <p className="flex items-center gap-2 text-xs text-secondary before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      {day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}
    </p>
  );
}

interface SaidProps {
  block: Block;
  isOwn: boolean;
  /** Written by the board, and by nobody here. */
  isNews: boolean;
  agents: AgentInfo[];
  people: Person[];
  names: string[];
  me: ReturnType<typeof whoAmI>;
  seatIds: string[];
}

function Said({
  block: { first, messages },
  isOwn,
  isNews,
  agents,
  people,
  names,
  me,
  seatIds,
}: SaidProps) {
  const { to, isNote, at } = first;
  const [id, from] = isNews ? ["marrow", "Marrow"] : [first.agent, first.from];
  const time = new Date(at);
  const receiver = to === null ? undefined : (agents.find((one) => one.id === to)?.id ?? to);
  return (
    <div className={`flex gap-2 ${isOwn ? "justify-end pl-8" : ""}`}>
      {!isOwn && <Sign id={id} from={from} agents={agents} people={people} />}
      <div className={`min-w-0 space-y-1 ${isOwn ? "" : "flex-1"}`}>
        <p className={`flex items-baseline gap-1.5 text-xs ${isOwn ? "justify-end" : ""}`}>
          {!isOwn && (
            <span className="max-w-[70%] flex-none truncate font-semibold" title={id ?? from}>
              {from}
            </span>
          )}
          {receiver && <span className="min-w-0 truncate text-secondary">to {receiver}</span>}
          {isNote && <span className="flex-none text-secondary">Note</span>}
          <time
            className="flex-none text-secondary"
            dateTime={time.toISOString()}
            title={time.toLocaleString()}
          >
            {time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </time>
        </p>
        {messages.map((message) => {
          const isMention = !isOwn && !isNews && mentionsMe(message, me, seatIds);
          return (
            <Menu key={message.number} entries={() => menuFor("message", message)}>
              <div
                className={`group flex items-start ${isOwn ? "rounded-[3px] bg-active px-2.5 py-1.5" : isMention ? "border-l-2 border-accent pl-2" : ""}`}
              >
                <Text text={message.text} names={names} />
                {!isOwn && (
                  <More
                    entries={() => menuFor("message", message)}
                    label="More for this message"
                  />
                )}
              </div>
            </Menu>
          );
        })}
      </div>
    </div>
  );
}

/** The face of whoever wrote, also when they are no longer known. */
function Sign({
  id,
  from,
  agents,
  people,
}: { id: string | null; from: string } & Pick<SaidProps, "agents" | "people">) {
  const agent = id === null ? undefined : agents.find((one) => one.id === id);
  if (agent) return <AgentFace agent={agent} size={24} />;
  const person = id === null ? people.find(({ name }) => name === from) : undefined;
  if (person) return <Face person={person} size={24} />;
  const Icon = PROGRAM_ICONS[programOf(id ?? "")];
  return (
    <span
      aria-hidden
      className={`grid size-6 flex-none place-items-center border border-border text-xs font-semibold text-secondary ${id === null ? "rounded-full" : "rounded-[3px]"}`}
    >
      {Icon ? <Icon size={14} /> : initialsOf(from)}
    </span>
  );
}

const Text = memo(function Text({ text, names }: { text: string; names: string[] }) {
  return (
    <div className="min-w-0 flex-1 whitespace-pre-wrap select-text wrap-anywhere">
      {piecesOf(text, names).map((piece, index) => {
        switch (piece.is) {
          case "text":
            return piece.text;
          case "mention":
            return (
              // oxlint-disable-next-line react/no-array-index-key -- the text does not change
              <span key={index} className="font-semibold text-accent">
                {piece.text}
              </span>
            );
          case "code":
            return (
              // oxlint-disable-next-line react/no-array-index-key -- the text does not change
              <code key={index} className="rounded-[3px] bg-editor px-1 font-mono text-xs">
                {piece.text}
              </code>
            );
          case "block":
            return (
              <pre
                // oxlint-disable-next-line react/no-array-index-key -- the text does not change
                key={index}
                className="my-1 overflow-x-auto rounded-[3px] bg-editor p-2 font-mono text-xs whitespace-pre"
              >
                {piece.text}
              </pre>
            );
        }
      })}
    </div>
  );
});

const MOST_WORKING = 3;

/** What the others are at, where a usual chat says who is writing. */
function Working({ agents }: { agents: AgentInfo[] }) {
  const seats = useAgents((state) => state.view?.seats);
  const hasClosed = (id: string) => seats?.some((seat) => seat.id === id && isAsleep(seat));
  const busy = agents.filter(({ id, mood }) => mood === "working" && !hasClosed(id));
  if (busy.length === 0) return null;
  return (
    <div className="flex-none space-y-0.5 px-4 pt-1 text-xs text-secondary">
      {busy.slice(0, MOST_WORKING).map(({ id, doing }) => (
        <p key={id} className="truncate">
          {id}: {doing || "Working"}
        </p>
      ))}
      {busy.length > MOST_WORKING && <p>{busy.length - MOST_WORKING} more are working</p>}
    </div>
  );
}

const MOST_NAMES = 6;

function Writer({ all }: { all: Named[] }) {
  const text = useGroupChat((state) => state.text);
  const [cursor, setCursor] = useState(0);
  const [chosen, setChosen] = useState(0);
  /** Where names were waved away with Escape. */
  const [closed, setClosed] = useState<number>();
  const field = useRef<HTMLTextAreaElement>(null);
  const mention = mentionBefore(text, cursor);
  const offered =
    mention && mention.start !== closed ? matching(all, mention.typed).slice(0, MOST_NAMES) : [];
  const at = Math.min(chosen, offered.length - 1);

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(240, element.scrollHeight)}px`;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- measured for each text
  }, [text]);
  useEffect(() => field.current?.focus(), []);

  const put = (name: string) => {
    if (!mention) return;
    const before = `${text.slice(0, mention.start)}@${name} `;
    useGroupChat.setState({ text: before + text.slice(cursor).trimStart() });
    setCursor(before.length);
    setChosen(0);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(before.length, before.length);
    });
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (offered.length > 0) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        setChosen((at + step + offered.length) % offered.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        put(offered[at]!.name);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setClosed(mention?.start);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    run(sendToAll);
  };
  return (
    <div className="relative flex-none px-3 pt-1.5 pb-3">
      {offered.length > 0 && (
        <div
          id="group-chat-names"
          role="listbox"
          aria-label="Names"
          className="overlay absolute inset-x-3 bottom-full py-1"
        >
          {offered.map(({ name, about, agent, person }, index) => (
            <div
              key={agent ? agent.id : `person ${person?.id}`}
              id={`group-chat-name-${index}`}
              role="option"
              aria-selected={index === at}
              className={`flex items-center gap-2 px-2 py-1 ${index === at ? "bg-active" : "hover:bg-hover"}`}
              // The field keeps its focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => put(name)}
            >
              {agent && <AgentFace agent={agent} size={18} />}
              {person && <Face person={person} size={18} />}
              <span className="truncate">{name}</span>
              <span className="min-w-0 flex-1 truncate text-right text-xs text-secondary">
                {about}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-end rounded-[3px] border border-border focus-within:border-control">
        <textarea
          ref={field}
          rows={1}
          role="combobox"
          aria-label="Message to everyone"
          aria-expanded={offered.length > 0}
          aria-controls="group-chat-names"
          aria-activedescendant={offered.length > 0 ? `group-chat-name-${at}` : undefined}
          placeholder="Write to everyone, or @name"
          className="block max-h-60 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-1.5 outline-none select-text placeholder:text-secondary"
          value={text}
          onChange={(event) => {
            useGroupChat.setState({ text: event.target.value });
            setCursor(event.target.selectionStart);
            setChosen(0);
            setClosed(undefined);
          }}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
        <span className="p-1">
          <IconButton
            label="Send"
            icon={ArrowUp}
            disabled={text.trim() === ""}
            onClick={() => run(sendToAll)}
          />
        </span>
      </div>
    </div>
  );
}
