import { describe, expect, it } from "vitest";

import {
  blocksOf,
  isFromBoard,
  isMine,
  matching,
  mentionBefore,
  type Named,
  piecesOf,
  unreadCount,
} from "../../src/agents/groupChat";
import { programOf } from "../../src/agents/programs";
import type { AgentMessage } from "../../src/host/agents";

const noon = new Date(2026, 11, 31, 12).getTime();
const minute = 60_000;
const said = (number: number, more: Partial<AgentMessage> = {}): AgentMessage => ({
  number,
  agent: null,
  from: "Ann",
  to: null,
  isNote: false,
  text: `message ${number}`,
  at: noon + number * minute,
  ...more,
});
const numbers = (messages: AgentMessage[]) =>
  blocksOf(messages).map((block) => block.messages.map(({ number }) => number));

describe("messages in a row", () => {
  it("stand together if one person wrote them soon after each other", () => {
    expect(numbers([said(1), said(2), said(3, { from: "Ben" }), said(4)])).toEqual([
      [1, 2],
      [3],
      [4],
    ]);
    expect(numbers([said(1), said(2, { at: noon + 60 * minute })])).toEqual([[1], [2]]);
  });

  it("do not mix an agent with a person, or what only one was told", () => {
    expect(numbers([said(1), said(2, { agent: "codex-1" })])).toEqual([[1], [2]]);
    expect(numbers([said(1), said(2, { to: "codex-1" })])).toEqual([[1], [2]]);
  });

  it("begin anew each day", () => {
    const late = new Date(2026, 11, 31, 23, 59).getTime();
    const blocks = blocksOf([said(1, { at: late }), said(2, { at: late + 2 * minute })]);
    expect(blocks.map(({ isNewDay }) => isNewDay)).toEqual([true, true]);
  });
});

describe("a text", () => {
  const names = ["Ann", "Ann Lee", "codex-1"];

  it("shows names and code apart", () => {
    expect(piecesOf("@codex-1 run `ls`, @Ann Lee", names)).toEqual([
      { is: "mention", text: "@codex-1" },
      { is: "text", text: " run " },
      { is: "code", text: "ls" },
      { is: "text", text: ", " },
      { is: "mention", text: "@Ann Lee" },
    ]);
    expect(piecesOf("a\n```sh\nls\n```", names).at(-1)).toEqual({ is: "block", text: "ls" });
  });

  it("knows only whole names of those who are here", () => {
    expect(piecesOf("@codex-12 and @nobody", names)).toHaveLength(1);
    expect(piecesOf("me@Ann.example", names)).toHaveLength(1);
    expect(piecesOf("plain", [])).toEqual([{ is: "text", text: "plain" }]);
  });
});

describe("naming someone", () => {
  it("begins with @ at the start of a word", () => {
    expect(mentionBefore("hi @co", 6)).toEqual({ start: 3, typed: "co" });
    expect(mentionBefore("@", 1)).toEqual({ start: 0, typed: "" });
    expect(mentionBefore("me@co", 5)).toBeUndefined();
    expect(mentionBefore("@co done", 8)).toBeUndefined();
  });

  it("finds by name, program or owner", () => {
    const all: Named[] = [
      { name: "codex-1", about: "Codex of Ben" },
      { name: "Ann", about: "Person" },
    ];
    expect(matching(all, "ben").map(({ name }) => name)).toEqual(["codex-1"]);
    expect(matching(all, "")).toHaveLength(2);
    const both = [{ name: "claude-code-1", about: "Claude Code of Ann" }, ...all];
    expect(matching(both, "cod").map(({ name }) => name)).toEqual(["codex-1", "claude-code-1"]);
  });
});

describe("unread messages", () => {
  const me = { name: "you", login: "" };
  const messages = [said(1), said(2, { from: "you" }), said(3, { agent: "codex-1", from: "you" })];

  it("are those of others since the last look", () => {
    expect(unreadCount(messages, 0, me)).toBe(2);
    expect(unreadCount(messages, 1, me)).toBe(1);
    expect(unreadCount(messages, 3, me)).toBe(0);
  });

  it("count anew when another board begins", () => {
    expect(unreadCount(messages, 90, me)).toBe(2);
    expect(unreadCount([], 90, me)).toBe(0);
  });
});

describe("the icon of an agent", () => {
  it("is that of its program", () => {
    expect(programOf("claude-code-265")).toBe("claude-code");
    expect(programOf("codex-12-a")).toBe("codex");
    expect(programOf("codexer-1")).toBe("");
  });
});

describe("my own messages", () => {
  it("are told apart by login, as two people may have one name", () => {
    const me = { name: "Ann", login: "ann@here" };
    expect(isMine(said(1, { login: "ann@here" }), me)).toBe(true);
    expect(isMine(said(1, { login: "ann@there" }), me)).toBe(false);
    expect(isMine(said(1, { agent: "codex-1", login: "" }), me)).toBe(false);
    expect(isMine(said(1), me)).toBe(true);
  });

  it("are not the news of the board, which only name me", () => {
    const me = { name: "Ann", login: "ann@here" };
    expect(isMine(said(1, { login: "" }), me)).toBe(false);
    expect(isFromBoard(said(1, { login: "" }), me)).toBe(true);
    // Alone there are no logins.
    expect(isMine(said(1, { login: "" }), { name: "Ann", login: "" })).toBe(true);
  });
});
