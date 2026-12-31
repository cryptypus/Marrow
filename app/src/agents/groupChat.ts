/** The conversation of all people and agents of a project: its data, without how it is drawn. */
import { create } from "zustand";

import type { AgentInfo, AgentMessage } from "../host/agents";
import type { Person } from "../host/bridge";
import { currentProject } from "../live/store";
import { useSession } from "../stores/session";
import { useShell } from "../stores/shell";
import { act } from "./actions";
import { useChat } from "./chat";
import { isThere } from "./AgentFace";
import { useAgents } from "./store";

/** What I write, kept while the chat is closed. */
export const useGroupChat = create<{ text: string }>()(() => ({ text: "" }));

/** As the board calls whoever sits here. Alone nobody has a name. */
export const whoAmI = (project = currentProject()): Me =>
  project ? { name: project.me.name, login: project.me.login } : { name: "you", login: "" };

export interface Me {
  name: string;
  login: string;
}

/** News such as "Free now: …" names whoever caused it, who did not write it. */
export const isFromBoard = ({ agent, login }: AgentMessage, me: Me) =>
  agent === null && login === "" && me.login !== "";

/** Two people may have the same name, but not the same login. */
export const isMine = (message: AgentMessage, me: Me) =>
  message.agent === null &&
  !isFromBoard(message, me) &&
  (message.login ? message.login === me.login : message.from === me.name);

// Messages that belong together

const TOGETHER_MS = 5 * 60_000;

export interface Block {
  first: AgentMessage;
  messages: AgentMessage[];
  /** The first one of its day. */
  isNewDay: boolean;
}

const dayOf = (at: number) => new Date(at).toDateString();

/** What one says in a row stands under one name. */
export function blocksOf(messages: AgentMessage[]): Block[] {
  const blocks: Block[] = [];
  let last: AgentMessage | undefined;
  for (const message of messages) {
    const isNewDay = !last || dayOf(last.at) !== dayOf(message.at);
    const goesOn =
      last !== undefined &&
      !isNewDay &&
      last.agent === message.agent &&
      last.from === message.from &&
      last.login === message.login &&
      last.to === message.to &&
      last.isNote === message.isNote &&
      message.at - last.at < TOGETHER_MS;
    if (goesOn) blocks.at(-1)!.messages.push(message);
    else blocks.push({ first: message, messages: [message], isNewDay });
    last = message;
  }
  return blocks;
}

// Names in a text

export interface Piece {
  is: "text" | "mention" | "code" | "block";
  text: string;
}

const plain = (name: string) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** Parts of a message that are drawn in their own way. The rest is shown as it was written. */
export function piecesOf(text: string, names: string[]): Piece[] {
  // The longest first, or "@Ann" would be found in "@Ann Lee".
  const known = names.filter(Boolean).toSorted((a, b) => b.length - a.length);
  const mention = known.length > 0 ? `|(?<![\\w.])@(?:${known.map(plain).join("|")})(?![\\w-])` : "";
  const special = new RegExp(`\`\`\`[\\s\\S]*?\`\`\`|\`[^\`\\n]+\`${mention}`, "g");
  const pieces: Piece[] = [];
  let end = 0;
  for (const { 0: found, index } of text.matchAll(special)) {
    if (index > end) pieces.push({ is: "text", text: text.slice(end, index) });
    if (found.startsWith("```")) {
      const inner = found.slice(3, -3).replace(/^[\w+-]*\n/, "");
      pieces.push({ is: "block", text: inner.replace(/\n$/, "") });
    } else if (found.startsWith("`")) pieces.push({ is: "code", text: found.slice(1, -1) });
    else pieces.push({ is: "mention", text: found });
    end = index + found.length;
  }
  if (end < text.length) pieces.push({ is: "text", text: text.slice(end) });
  return pieces;
}

/** Someone who can be named with `@`. */
export interface Named {
  /** What stands after the `@`. */
  name: string;
  about: string;
  agent?: AgentInfo;
  person?: Person;
}

export function namedHere(agents: AgentInfo[], people: Person[], me: Me): Named[] {
  return [
    ...people
      .filter(({ login, isAway }) => login !== me.login && !isAway)
      .map((person) => ({ name: person.name, about: "Person", person })),
    ...agents
      .filter(isThere)
      .map((agent) => ({ name: agent.id, about: `${agent.name} of ${agent.owner}`, agent })),
  ];
}

/** The `@` and what follows it, if one is being written before the cursor. */
export function mentionBefore(text: string, cursor: number) {
  const found = /(?:^|\s)@([\w.-]*)$/.exec(text.slice(0, cursor));
  return found ? { start: cursor - found[1]!.length - 1, typed: found[1]! } : undefined;
}

/** Those whose name begins with it come first. */
export function matching(all: Named[], typed: string): Named[] {
  const wanted = typed.toLowerCase();
  const begins = ({ name }: Named) => name.toLowerCase().startsWith(wanted);
  return all
    .filter(({ name, about }) => `${name} ${about}`.toLowerCase().includes(wanted))
    .toSorted((a, b) => Number(begins(b)) - Number(begins(a)));
}

// What was read

/** Messages of others after the last one that was read. */
export function unreadCount(messages: AgentMessage[], read: number, me: Me): number {
  // The board of another host counts anew.
  const from = (messages.at(-1)?.number ?? 0) < read ? 0 : read;
  return messages.filter((message) => message.number > from && !isMine(message, me)).length;
}

export function markRead() {
  const last = useAgents.getState().view?.messages.at(-1)?.number;
  if (last !== undefined && useSession.getState().chatRead !== last) {
    useSession.setState({ chatRead: last });
  }
}

export const useUnread = () => {
  const read = useSession((state) => state.chatRead);
  return useAgents(({ view }) => unreadCount(view?.messages ?? [], read, whoAmI()));
};

// Doing

export function openGroupChat() {
  useChat.setState({ tab: "everyone" });
  if (!useShell.getState().layout.chat.visible) useShell.getState().toggleChat();
}

/** Writes to someone in front of everyone. */
export function answerTo(name: string) {
  useGroupChat.setState(({ text }) => ({ text: `@${name} ${text}` }));
  openGroupChat();
}

export async function sendToAll() {
  const text = useGroupChat.getState().text.trim();
  if (text === "") return;
  await act({ do: "say", to: null, isNote: false, text });
  // Whatever was written meanwhile stays.
  useGroupChat.setState((now) => (now.text.trim() === text ? { text: "" } : now));
}
