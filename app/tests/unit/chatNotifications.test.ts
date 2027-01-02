import { describe, expect, it } from "vitest";

import {
  type ChatNotificationPrefs,
  mentionsMe,
  planNotifications,
  snippetOf,
} from "../../src/agents/chatNotifications";
import type { AgentMessage, AgentsState, AgentTask, AgentWork, Seat } from "../../src/host/agents";

const me = { name: "Arpit", login: "arpit@here" };
const defaultPrefs: ChatNotificationPrefs = {
  mentions: true,
  messages: false,
  tasks: true,
  work: true,
  style: "toast",
};

const msg = (number: number, more: Partial<AgentMessage> = {}): AgentMessage => ({
  number,
  agent: null,
  from: "Ben",
  login: "ben@here",
  to: null,
  isNote: false,
  text: `message ${number}`,
  at: number * 1000,
  ...more,
});

const task = (number: number, stage: AgentTask["stage"], title = `Task ${number}`): AgentTask => ({
  number,
  title,
  detail: "",
  paths: [],
  after: [],
  stage,
  agent: null,
  by: "Ben",
  notes: [],
  changed: number,
});

const seat = (id: string): Seat =>
  ({
    id,
    name: "Codex",
    program: "codex",
    isOwn: false,
    isConnected: true,
    standing: null,
    stopped: null,
    usage: { input: 0, output: 0, steps: 0 },
    recent: [],
    changed: [],
  }) as Seat;

const work = (id: string, agent: string, verdict: AgentWork["verdict"] = "waiting"): AgentWork => ({
  id,
  agent,
  name: "Codex",
  owner: "Arpit",
  task: 1,
  intent: "Fix bug",
  paths: ["a.ts"],
  verdict,
  at: 1000,
});

const state = (partial: Partial<AgentsState> = {}): AgentsState => ({
  agents: [],
  seats: [seat("codex-1")],
  tasks: [],
  claims: [],
  holds: [],
  messages: [],
  works: [],
  runs: [],
  jobs: [],
  questions: [],
  memory: [],
  away: null,
  check: null,
  allowed: [],
  ...partial,
});

describe("mentionsMe", () => {
  it("matches user name and owned agent ids case-insensitively with word boundaries", () => {
    expect(mentionsMe(msg(1, { text: "hey @arpit look" }), me, ["codex-1"])).toBe(true);
    expect(mentionsMe(msg(2, { text: "@CODEX-1 please check" }), me, ["codex-1"])).toBe(true);
    expect(mentionsMe(msg(3, { text: "@codex-12 nope" }), me, ["codex-1"])).toBe(false);
    expect(mentionsMe(msg(4, { text: "email me@arpit.dev" }), me, ["codex-1"])).toBe(false);
  });

  it("matches direct messages to owned agents and ignores code blocks", () => {
    expect(mentionsMe(msg(1, { to: "codex-1", text: "status?" }), me, ["codex-1"])).toBe(true);
    expect(mentionsMe(msg(2, { to: "other-agent", text: "status?" }), me, ["codex-1"])).toBe(false);
    expect(mentionsMe(msg(3, { text: "run `@arpit` or ```\n@codex-1\n```" }), me, ["codex-1"])).toBe(
      false,
    );
  });

  it("ignores own messages and board system messages", () => {
    expect(mentionsMe(msg(1, { from: "Arpit", login: "arpit@here", text: "@arpit" }), me, [])).toBe(
      false,
    );
    expect(mentionsMe(msg(2, { from: "Arpit", login: "", text: "@arpit" }), me, [])).toBe(false);
  });
});

describe("snippetOf", () => {
  it("collapses whitespace and truncates long text", () => {
    expect(snippetOf("  hello\n  world  ")).toBe("hello world");
    expect(snippetOf("a".repeat(200)).length).toBe(120);
    expect(snippetOf("a".repeat(200)).endsWith("…")).toBe(true);
  });
});

describe("planNotifications", () => {
  const opts = { me, prefs: defaultPrefs, seesAgents: false, seesGroupChat: false };

  it("emits nothing on the initial snapshot or when style is off", () => {
    expect(planNotifications(state({ messages: [msg(1, { text: "@Arpit" })] }), undefined, opts)).toEqual(
      [],
    );
    expect(
      planNotifications(
        state({ messages: [msg(1, { text: "@Arpit" })] }),
        state(),
        { ...opts, prefs: { ...defaultPrefs, style: "off" } },
      ),
    ).toEqual([]);
  });

  it("notifies on mentions without duplicating when all messages are enabled", () => {
    const before = state({ messages: [msg(1)] });
    const after = state({
      messages: [
        msg(1),
        msg(2, { text: "hey @Arpit" }),
        msg(3, { text: "general update" }),
      ],
    });
    const mentionOnly = planNotifications(after, before, opts);
    expect(mentionOnly.map(({ kind }) => kind)).toEqual(["mention"]);
    const both = planNotifications(after, before, {
      ...opts,
      prefs: { ...defaultPrefs, messages: true },
    });
    expect(both.map(({ kind }) => kind)).toEqual(["mention", "message"]);
  });

  it("handles board resets when message numbers start over", () => {
    const before = state({ messages: [msg(50)] });
    const after = state({ messages: [msg(1, { text: "hi @Arpit" })] });
    expect(planNotifications(after, before, opts).map(({ kind }) => kind)).toEqual(["mention"]);
  });

  it("notifies when a task transitions to done or owned work waits for review", () => {
    const before = state({ tasks: [task(1, "taken"), task(2, "done")], works: [] });
    const after = state({
      tasks: [task(1, "done", "Add notifications"), task(2, "done")],
      works: [work("w1", "codex-1"), work("w2", "other-agent")],
    });
    const planned = planNotifications(after, before, opts);
    expect(planned.map(({ kind, text }) => [kind, text])).toEqual([
      ["task", "Task #1 completed: Add notifications"],
      ["work", "Codex has finished: Fix bug"],
    ]);
  });

  it("respects visible views and per-event toggles", () => {
    const before = state({ tasks: [task(1, "open")] });
    const after = state({
      messages: [msg(1, { text: "@Arpit" })],
      tasks: [task(1, "done")],
      works: [work("w1", "codex-1")],
    });
    expect(planNotifications(after, before, { ...opts, seesGroupChat: true }).map((n) => n.kind)).toEqual(
      ["task", "work"],
    );
    expect(planNotifications(after, before, { ...opts, seesAgents: true }).map((n) => n.kind)).toEqual([
      "mention",
    ]);
    expect(
      planNotifications(after, before, {
        ...opts,
        prefs: { ...defaultPrefs, mentions: false, tasks: false, work: false },
      }),
    ).toEqual([]);
  });
});
