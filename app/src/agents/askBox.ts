/** The small box where something was clicked: a question, what goes along, and the answer. */
import { create } from "zustand";

import { agentHost, type SentAlong, type Talk } from "../host/agents";
import { messageOf } from "../host/bridge";
import { newUntitled } from "../stores/files";
import type { About } from "./about";
import { limits, modelNamed, openChat, showTalk, startAgent } from "./chat";
import { nextQuick } from "./inline";
import { onStream, refreshAgents, useAgents } from "./store";

/** What happens with a text that was written. */
export interface Use {
  label: string;
  /** Makes it fit for its use, before it is shown as done. */
  tidy?: (text: string) => string;
  /** Each line can be chosen by itself. */
  isList?: boolean;
  run: (text: string) => unknown;
}

export interface BoxOptions {
  title: string;
  about: About;
  /** `write` gives a text to use, `agent` hands over to an agent. */
  way: "ask" | "agent" | "write";
  hint?: string;
  /** What is sent, made of what the user wrote. */
  wish: (text: string) => string;
  /** Sent at once if the user has nothing to say. */
  isReady: boolean;
  model?: string | undefined;
  use?: Use;
}

interface BoxState extends BoxOptions {
  number: number;
  at: { x: number; y: number };
  text: string;
  /** What the user asked first. */
  said: string;
  talk: Talk | undefined;
  /** An answer on its way, or a text that was written. */
  arriving: string;
  state: "asking" | "busy" | "done";
  problem: string | undefined;
}

export const useAskBox = create<{ box: BoxState | undefined }>()(() => ({ box: undefined }));

let last = 0;
let quick = 0;
let before: Element | null = null;

const current = () => useAskBox.getState().box;
/** Changes the box, unless another one took its place. */
function patch(number: number, change: Partial<BoxState>) {
  const box = current();
  if (box?.number === number) useAskBox.setState({ box: { ...box, ...change } });
}

export function openBox(options: BoxOptions, at: { x: number; y: number }) {
  if (current()) closeBox();
  else before = document.activeElement;
  last += 1;
  const blank = { text: "", said: "", talk: undefined, arriving: "", problem: undefined };
  useAskBox.setState({ box: { ...options, ...blank, number: last, at, state: "asking" } });
  if (options.isReady) void sendBox();
}

export const typeInBox = (text: string) => patch(last, { text });
export const chooseBoxModel = (model: string) => patch(last, { model });

export function dropFromBox(label: string) {
  const box = current();
  if (!box) return;
  const context = box.about.context.filter((one) => one.label !== label);
  patch(box.number, { about: { ...box.about, context } });
}

const isEmpty = (box: BoxState) => box.text.trim() === "" && !(box.isReady && !box.talk);
/** The first message is about what was clicked. The next ones are said as they are. */
const messageOfBox = (box: BoxState) =>
  box.talk ? box.text.trim() : box.wish(box.text.trim()).trim();
const contextOf = (box: BoxState): SentAlong[] => (box.talk ? [] : box.about.context);

export async function sendBox() {
  const box = current();
  if (!box || box.state === "busy" || isEmpty(box)) return;
  const { number, way } = box;
  const model = modelNamed(box.model, way === "agent" ? "agent" : way === "ask" ? "chat" : "edit");
  if (!model) return patch(number, { problem: "Choose a model first." });
  const message = messageOfBox(box);
  patch(number, { state: "busy", arriving: "", problem: undefined });
  try {
    if (way === "agent") {
      closeBox();
      await startAgent(message, box.about.context, box.model);
    } else if (way === "ask") {
      const id = await agentHost.say({
        id: box.talk?.id ?? null,
        way: "ask",
        text: message,
        context: contextOf(box),
        model,
        limits: limits(),
      });
      // Closed in the meantime, so nobody waits for the answer.
      if (current()?.number !== number) return void agentHost.controlTalk(id, "stop");
      patch(number, { text: "", ...(box.talk ? {} : { said: box.text.trim() }) });
      await showInBox(number, id);
      refreshAgents();
    } else await write(box, message, model);
  } catch (error) {
    if (way === "agent") throw error;
    patch(number, { state: "asking", problem: messageOf(error) });
  }
}

async function write(
  box: BoxState,
  wish: string,
  model: NonNullable<ReturnType<typeof modelNamed>>,
) {
  const { number, about, use } = box;
  const own = nextQuick();
  quick = own;
  let text = "";
  let frame = 0;
  const { text: whole } = await agentHost
    .quick(own, model, { is: "write", context: about.context, wish }, (more) => {
      text += more;
      // With the next frame, however quickly it comes.
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        if (quick === own) patch(number, { arriving: text });
      });
    })
    .catch((error: unknown) => {
      // Stopped, and maybe asked again since.
      if (quick !== own) return { text: "" };
      quick = 0;
      throw error;
    })
    .finally(() => cancelAnimationFrame(frame));
  if (quick !== own) return;
  quick = 0;
  const done = use?.tidy?.(whole) ?? whole.trim();
  patch(number, {
    arriving: done,
    state: "done",
    problem: done === "" ? "The answer was empty." : undefined,
  });
}

async function showInBox(number: number, id: string) {
  const talk = await agentHost.talk(id);
  const box = current();
  if (box?.number !== number) return;
  const isMore = (talk.items?.length ?? 0) !== (box.talk?.items?.length ?? 0);
  patch(number, {
    talk,
    state: talk.isBusy ? "busy" : "done",
    ...(isMore || !talk.isBusy ? { arriving: "" } : {}),
  });
}

export function stopBox() {
  const box = current();
  if (!box || box.state !== "busy") return;
  if (quick !== 0) {
    void agentHost.cancelQuick(quick);
    quick = 0;
    patch(box.number, { state: "asking", problem: "Stopped" });
  } else if (box.talk) void agentHost.controlTalk(box.talk.id, "stop");
}

export function closeBox() {
  stopBox();
  useAskBox.setState({ box: undefined });
  if (before instanceof HTMLElement && before.isConnected) before.focus();
  before = null;
}

/** The conversation goes on in the bar at the right. */
export async function continueInChat() {
  const talk = current()?.talk;
  if (!talk) return;
  useAskBox.setState({ box: undefined });
  await showTalk(talk.id);
  openChat();
}

export function applyText(text: string) {
  const box = current();
  if (!box?.use) return undefined;
  const { use } = box;
  closeBox();
  return use.run(text);
}

/** Word for word. */
export async function showSentByBox() {
  const box = current();
  if (!box) return;
  const text = messageOfBox(box);
  const context = contextOf(box);
  const whole =
    box.way === "write"
      ? await agentHost.quickPreview({ is: "write", context, wish: text })
      : await agentHost.preview(box.talk?.id ?? null, box.way, text, context);
  await newUntitled(whole, "markdown");
}

export function startAskBox() {
  useAgents.subscribe(({ isOn, view }, old) => {
    if (!isOn && old.isOn) closeBox();
    const box = current();
    // It may have ended before its first words were known here.
    if (view !== old.view && box?.talk && box.state === "busy") {
      void showInBox(box.number, box.talk.id).catch(() => undefined);
    }
  });
  let arrived = "";
  let frame = 0;
  onStream((agent, piece) => {
    const box = current();
    if (!box?.talk || box.talk.agent !== agent) return;
    if (piece.is === "text") {
      arrived += piece.text;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const more = arrived;
        arrived = "";
        const now = current();
        if (now?.number === box.number) patch(now.number, { arriving: now.arriving + more });
      });
    } else if (piece.is !== "output") {
      cancelAnimationFrame(frame);
      frame = 0;
      arrived = "";
      showInBox(box.number, box.talk.id).catch((error: unknown) =>
        patch(box.number, { state: "asking", problem: messageOf(error) }),
      );
    }
  });
}
