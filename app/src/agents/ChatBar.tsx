import {
  ArrowUp,
  Bell,
  BellOff,
  ChevronRight,
  Eye,
  History,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Sash } from "../components/Sash";
import { useEnd } from "../components/useEnd";
import { useActiveEditor } from "../editors/active";
import { agentHost, type SentAlong, type TalkItem, type Way } from "../host/agents";
import { useProblems } from "../panels/markers";
import { newUntitled } from "../stores/files";
import { run } from "../stores/notifications";
import { pick } from "../stores/overlay";
import { changeSetting, useSetting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { controlTalk, deleteTalk, newTalk, say, showTalk, useChat } from "./chat";
import { type ContextKind, currentContext } from "./context";
import { GroupChat } from "./EveryoneChat";
import { useUnread } from "./groupChat";
import { review, toReview, useAgents } from "./store";
import { Words } from "./Words";

export function ChatBar() {
  const width = useShell((state) => state.layout.chat.width);
  const resize = useShell((state) => state.resizeChat);
  const toggle = useShell((state) => state.toggleChat);
  const talk = useChat((state) => state.talk);
  const tab = useChat((state) => state.tab);
  const unread = useUnread();
  const notificationStyle = useSetting("ai.notifications.style");
  const tabClass = (isShown: boolean) =>
    `flex h-full items-center gap-1.5 border-b text-xs ${isShown ? "border-accent text-primary" : "border-transparent text-secondary hover:text-primary"}`;
  return (
    <aside
      data-region="chat"
      aria-label="Chat"
      className="relative flex min-h-0 flex-none flex-col bg-sidebar"
      style={{ width, maxWidth: "60%" }}
    >
      <Sash
        label="Resize chat"
        direction="row"
        className="-left-0.5"
        onMove={(delta) => resize(useShell.getState().layout.chat.width - delta)}
      />
      <div className="flex h-9 flex-none items-center gap-0.5 pr-2 pl-4">
        <div className="flex h-full min-w-0 flex-1 gap-4">
          <button
            type="button"
            aria-pressed={tab === "model"}
            className={`min-w-0 ${tabClass(tab === "model")}`}
            onClick={() => useChat.setState({ tab: "model" })}
          >
            <span className="truncate">{talk?.title || "Chat"}</span>
          </button>
          <button
            type="button"
            aria-pressed={tab === "everyone"}
            className={`flex-none ${tabClass(tab === "everyone")}`}
            onClick={() => runCommand("marrow.agents.chat")}
          >
            Everyone
            {unread > 0 && (
              <span className="min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-on-accent">
                {unread > 99 ? "99+" : unread}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </button>
        </div>
        {tab === "everyone" && (
          <IconButton
            label="Notification preferences"
            icon={notificationStyle === "off" ? BellOff : Bell}
            onClick={() => runCommand("marrow.agents.notifications")}
          />
        )}
        {tab === "model" && (
          <>
            <IconButton label="New conversation" icon={Plus} onClick={() => newTalk()} />
            <IconButton label="Earlier conversations" icon={History} onClick={() => run(earlier)} />
          </>
        )}
        <IconButton label="Close chat" icon={X} onClick={toggle} />
      </div>
      {tab === "everyone" ? (
        <GroupChat />
      ) : (
        <>
          <Items />
          <Composer />
        </>
      )}
    </aside>
  );
}

async function earlier() {
  const talks = await agentHost.talks();
  pick(
    talks.length === 0 ? "No conversations" : "Open a conversation",
    talks.map(({ id, title, way, at, isBusy }) => ({
      label: title,
      detail: `${way === "agent" ? "Agent, " : ""}${new Date(at).toLocaleString()}`,
      ...(isBusy ? { hint: "Working" } : {}),
      run: () => run(() => showTalk(id)),
    })),
  );
}

function Items() {
  const talk = useChat((state) => state.talk);
  const arriving = useChat((state) => state.arriving);
  const output = useChat((state) => state.output);
  const works = toReview(useAgents((state) => state.view)).filter(
    ({ agent }) => agent === talk?.agent,
  );
  const box = useRef<HTMLDivElement>(null);
  useEnd(box);
  const items = talk?.items ?? [];
  const last = items.at(-1);
  const isInTool = last?.is === "tool" && last.outcome === null;
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-y-auto">
      <div className="space-y-3 px-4 py-2" role="log" aria-label="Conversation">
        {items.length === 0 && <Beginning />}
        {items.map((item, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- items are only added
          <Item key={index} item={item} />
        ))}
        {isInTool && output !== "" && (
          <pre className="max-h-40 overflow-hidden font-mono text-xs whitespace-pre-wrap text-secondary wrap-anywhere">
            {output.slice(-3000)}
          </pre>
        )}
        {arriving !== "" && <Words text={arriving} />}
        {talk?.isBusy && (
          <p className="flex items-center gap-2 text-xs text-secondary" role="status">
            <LoaderCircle size={12} className="motion-safe:animate-spin" />
            {talk.isPaused ? "Paused" : "Working"}
          </p>
        )}
        {works.map((work) => (
          <div key={work.id} className="flex items-center gap-2 border-y border-border py-2">
            <span className="min-w-0 flex-1 wrap-anywhere">{work.intent}</span>
            <button type="button" className="button button-primary" onClick={() => review(work)}>
              Review
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function Beginning() {
  const chat = useSetting("ai.model.chat");
  const way = useChat((state) => state.way);
  if (chat === "") {
    return (
      <div className="space-y-2 pt-2">
        <p className="text-secondary">No model set up</p>
        <button
          type="button"
          className="button button-primary"
          onClick={() => runCommand("marrow.ai.setUp")}
        >
          Set up a model
        </button>
      </div>
    );
  }
  return (
    <p className="pt-2 text-secondary">
      {way === "ask" ? "Read only" : "Changes wait for your review"}
    </p>
  );
}

const Item = memo(function Item({ item }: { item: TalkItem }) {
  switch (item.is) {
    case "user":
      return (
        <div className="rounded-[3px] bg-active px-2.5 py-1.5">
          <p className="whitespace-pre-wrap select-text wrap-anywhere">{item.text}</p>
          {item.context.length > 0 && (
            <p className="mt-0.5 text-xs text-secondary wrap-anywhere">
              With {item.context.join(", ")}
            </p>
          )}
        </div>
      );
    case "text":
      return <Words text={item.text} />;
    case "tool":
      return <Tool item={item} />;
    case "notice":
      return (
        <p
          className={`text-xs whitespace-pre-wrap select-text wrap-anywhere ${item.isError ? "text-critical" : "text-secondary"}`}
          role={item.isError ? "alert" : undefined}
        >
          {item.text}
        </p>
      );
  }
});

function Tool({ item }: { item: Extract<TalkItem, { is: "tool" }> }) {
  const [isOpen, setOpen] = useState(false);
  const { brief, detail, outcome, isError } = item;
  return (
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={isOpen}
        className="flex max-w-full items-center gap-1 text-left text-secondary hover:text-primary"
        onClick={() => setOpen(!isOpen)}
      >
        <ChevronRight size={12} className={`flex-none ${isOpen ? "rotate-90" : ""}`} />
        <span className="truncate">{brief}</span>
        {isError && <span className="flex-none text-critical">did not work</span>}
      </button>
      {isOpen && (
        <pre className="mt-1 ml-4 max-h-72 overflow-auto font-mono whitespace-pre-wrap select-text wrap-anywhere">
          {detail}
          {outcome !== null && (
            <span className="mt-1.5 block border-t border-border pt-1.5 text-secondary">
              {outcome}
            </span>
          )}
        </pre>
      )}
    </div>
  );
}

const KINDS: { kind: ContextKind; name: string }[] = [
  { kind: "selection", name: "Selection" },
  { kind: "file", name: "Open file" },
  { kind: "problems", name: "Problems in this file" },
  { kind: "terminal", name: "Terminal output" },
];

/** What goes along unless it is taken away: what is selected, or else the open file. */
function useUsual(): SentAlong[] {
  useActiveEditor();
  useProblems((state) => state.files);
  const selection = currentContext("selection");
  const file = selection ? undefined : currentContext("file");
  return [selection, file].filter((one) => one !== undefined);
}

function Composer() {
  const { talk, way, text, added } = useChat();
  const models = useSetting("ai.models");
  const job = way === "agent" ? "ai.model.agent" : "ai.model.chat";
  const own = useSetting(job);
  const usualModel = useSetting("ai.model.chat");
  /** Left out by hand, by name, until the message is sent. */
  const [without, setWithout] = useState<string[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const usual = useUsual();
  const context = [
    ...usual.filter(({ label }) => !added.some((one) => one.label === label)),
    ...added,
  ].filter(({ label }) => !without.includes(label));
  const isBusy = talk?.isBusy === true;
  const model = models[own || usualModel] ? own || usualModel : "";

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(240, element.scrollHeight)}px`;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- measured for each text
  }, [text]);

  const send = () => {
    if (text.trim() === "" || model === "") return;
    run(() => say(text.trim(), context).then(() => setWithout([])));
  };
  const add = () =>
    pick(
      "Send along",
      KINDS.map(({ kind, name }) => {
        const found = currentContext(kind);
        return {
          label: name,
          detail: found?.label ?? "There is none now",
          run: () => {
            if (!found) return;
            setWithout((now) => now.filter((one) => one !== found.label));
            useChat.setState((state) => ({
              added: [...state.added.filter(({ label }) => label !== found.label), found],
            }));
          },
        };
      }),
    );
  const drop = (label: string) => {
    setWithout((now) => [...now, label]);
    useChat.setState((state) => ({ added: state.added.filter((one) => one.label !== label) }));
  };
  const showSent = () =>
    run(async () => {
      const whole = await agentHost.preview(talk?.id ?? null, way, text, context);
      await newUntitled(whole, "markdown");
    });
  return (
    <div className="flex-none space-y-1.5 px-3 pt-1 pb-3">
      <div className="flex flex-wrap items-center gap-1">
        {context.map(({ label }) => (
          <span
            key={label}
            className="flex h-5 max-w-full items-center gap-1 rounded-[3px] border border-border pr-0.5 pl-1.5 text-xs text-secondary"
          >
            <span className="truncate" title={label}>
              {label}
            </span>
            <button
              type="button"
              aria-label={`Do not send ${label}`}
              className="hover:text-primary"
              onClick={() => drop(label)}
            >
              <X size={11} />
            </button>
          </span>
        ))}
        <IconButton label="Send something along" icon={Plus} size={12} onClick={add} />
        <span className="ml-auto">
          <IconButton label="What is sent" icon={Eye} size={13} onClick={showSent} />
        </span>
      </div>
      <div className="rounded-[3px] border border-border focus-within:border-control">
        <textarea
          ref={field}
          rows={2}
          aria-label="Message"
          placeholder={
            isBusy ? "Tell it something while it works" : way === "ask" ? "Ask" : "What to do"
          }
          className="block max-h-60 w-full resize-none bg-transparent px-2.5 py-1.5 outline-none select-text placeholder:text-secondary"
          value={text}
          onChange={(event) => useChat.setState({ text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          <select
            aria-label="How it works"
            title={
              talk ? "A conversation stays one kind. Begin a new one for the other." : undefined
            }
            className="h-6 rounded-[3px] bg-sidebar px-1 text-xs"
            value={way}
            disabled={talk !== undefined}
            onChange={(event) => useChat.setState({ way: event.target.value as Way })}
          >
            <option value="ask">Ask</option>
            <option value="agent">Agent</option>
          </select>
          <select
            aria-label="Model"
            className="h-6 min-w-0 flex-1 rounded-[3px] bg-sidebar px-1 text-xs"
            value={model}
            onChange={(event) => {
              if (event.target.value === "") runCommand("marrow.ai.setUp");
              else void changeSetting(job, event.target.value);
            }}
          >
            {model === "" && <option value="">No model</option>}
            {Object.keys(models).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          {isBusy && (
            <>
              {way === "agent" && (
                <IconButton
                  label={talk.isPaused ? "Go on" : "Pause before the next step"}
                  icon={talk.isPaused ? Play : Pause}
                  size={13}
                  onClick={() => run(() => controlTalk(talk.isPaused ? "continue" : "pause"))}
                />
              )}
              <IconButton
                label="Force Stop"
                icon={Square}
                size={12}
                command="marrow.agents.forceStopChat"
              />
            </>
          )}
          {!isBusy && talk && (
            <IconButton
              label="Delete this conversation"
              icon={Trash2}
              size={13}
              onClick={() => run(() => deleteTalk(talk.id))}
            />
          )}
          <IconButton
            label={isBusy ? "Tell it" : "Send"}
            icon={ArrowUp}
            disabled={text.trim() === "" || model === ""}
            onClick={send}
          />
        </div>
      </div>
    </div>
  );
}
