/** Conversations with models, as the bar on the right shows them. */
import { create } from "zustand";

import {
  agentHost,
  type Limits,
  type Model,
  type SentAlong,
  type Talk,
  type TalkItem,
  type Way,
} from "../host/agents";
import { messageOf } from "../host/bridge";
import { notify } from "../stores/notifications";
import { setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { onStream, refreshAgents, useAgents } from "./store";

interface ChatState {
  /** A conversation with a model, or the one of all people and agents. */
  tab: "model" | "everyone";
  /** The conversation that is shown, or nothing for a new one. */
  talk: Talk | undefined;
  way: Way;
  /** What the user writes, kept while the bar is closed. */
  text: string;
  /** Chosen by hand. What fits by itself is looked up when it is shown and when it is sent. */
  added: SentAlong[];
  /** An answer or output on its way, after the last item. */
  arriving: string;
  output: string;
}

export const useChat = create<ChatState>()(() => ({
  tab: "model",
  talk: undefined,
  way: "ask",
  text: "",
  added: [],
  arriving: "",
  output: "",
}));

/** The model for a job, or for the chat if none was chosen. */
export function modelFor(
  job: "chat" | "agent" | "edit" | "completions" | "meaning",
): Model | undefined {
  const models = setting("ai.models");
  const own = setting(`ai.model.${job}`);
  const name =
    own === "" && job !== "completions" && job !== "meaning" ? setting("ai.model.chat") : own;
  const known = models[name];
  return known && { ...known, name };
}

/** A model by its name, or else the usual one for the job. */
export function modelNamed(name: string | undefined, job: "chat" | "agent" | "edit") {
  const known = name === undefined ? undefined : setting("ai.models")[name];
  return known && name !== undefined ? { ...known, name } : modelFor(job);
}

export const limits = (): Limits => ({
  steps: setting("ai.limits.steps"),
  minutes: setting("ai.limits.minutes"),
  tokens: setting("ai.limits.tokens"),
});

const wanted = { id: "" };

export async function showTalk(id: string) {
  wanted.id = id;
  const talk = await agentHost.talk(id);
  if (wanted.id !== id) return;
  const { talk: before } = useChat.getState();
  const isMore = before?.id !== id || (talk.items?.length ?? 0) !== (before.items?.length ?? 0);
  // What arrived is part of the items now.
  useChat.setState({
    talk,
    way: talk.way,
    ...(isMore || !talk.isBusy ? { arriving: "", output: "" } : {}),
  });
}

export function newTalk(way: Way = useChat.getState().way) {
  wanted.id = "";
  useChat.setState({ talk: undefined, way, arriving: "", output: "" });
}

export function openChat() {
  const { layout, toggleChat } = useShell.getState();
  useChat.setState({ tab: "model" });
  if (!layout.chat.visible) toggleChat();
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>('[data-region="chat"] textarea')?.focus(),
  );
}

/** Sends a message. While an agent works, it hears it with its next step. */
export async function say(text: string, context: SentAlong[], name?: string) {
  const { talk, way } = useChat.getState();
  const model = modelNamed(name, way === "agent" ? "agent" : "chat");
  if (!model) throw new Error("Choose a model first.");
  const id = await agentHost.say({
    id: talk?.id ?? null,
    way,
    text,
    context,
    model,
    limits: limits(),
  });
  // What the user is writing may be something else.
  if (useChat.getState().text.trim() === text) useChat.setState({ text: "", added: [] });
  await showTalk(id);
  refreshAgents();
}

/** Gives a new agent something to do, and shows it. */
export async function startAgent(text: string, context: SentAlong[], name?: string) {
  newTalk("agent");
  openChat();
  await say(text, context, name);
  return useChat.getState().talk;
}

/** Says something to one of Marrow's own agents, in its conversation. */
export async function sayTo(agent: string, text: string) {
  const talk = await talkOf(agent);
  if (!talk) throw new Error("Its conversation is gone.");
  await showTalk(talk.id);
  openChat();
  await say(text, []);
}

export const talkOf = async (agent: string) =>
  (await agentHost.talks()).find((talk) => talk.agent === agent);

export async function controlTalk(what: "stop" | "pause" | "continue") {
  const { talk } = useChat.getState();
  if (!talk) return;
  await agentHost.controlTalk(talk.id, what);
  if (wanted.id === talk.id) await showTalk(talk.id);
  refreshAgents();
}

export async function deleteTalk(id: string) {
  await agentHost.controlTalk(id, "delete");
  if (useChat.getState().talk?.id === id) newTalk();
}

/** Two items in one: a call of a tool, or words. */
export const isSame = (a: TalkItem | undefined, b: TalkItem | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

let isStarted = false;
export function startChat() {
  if (isStarted) return;
  isStarted = true;
  let frame = 0;
  let arrived = "";
  let printed = "";
  const flush = () => {
    frame = 0;
    const [text, output] = [arrived, printed];
    arrived = "";
    printed = "";
    useChat.setState((state) => ({
      arriving: state.arriving + text,
      output: (state.output + output).slice(-20_000),
    }));
  };
  onStream((agent, piece) => {
    const { talk } = useChat.getState();
    if (!talk || talk.agent !== agent) return;
    if (piece.is === "text") arrived += piece.text;
    else if (piece.is === "output") printed += piece.text;
    else {
      cancelAnimationFrame(frame);
      flush();
      showTalk(talk.id).catch((error: unknown) => notify(messageOf(error)));
      return;
    }
    // Drawn with the next frame, however quickly the words come.
    if (frame === 0) frame = requestAnimationFrame(flush);
  });
  useAgents.subscribe(({ isOn, view }, before) => {
    if (!isOn && before.isOn) newTalk();
    const { talk } = useChat.getState();
    if (view !== before.view && talk?.isBusy) void showTalk(talk.id).catch(() => undefined);
  });
}
