/** Notifications for AI group chat mentions, messages, completed tasks, and submitted work. */
import { runCommand } from "../commands/registry";
import type { AgentMessage, AgentsState, AgentWork } from "../host/agents";
import { confirmDone, inform } from "../stores/notifications";
import { pick } from "../stores/overlay";
import { changeSetting, setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { useChat } from "./chat";
import { isFromBoard, isMine, type Me, openGroupChat, whoAmI } from "./groupChat";
import { review } from "./store";

export type NotificationStyle = "toast" | "quiet" | "off";

export interface ChatNotificationPrefs {
  mentions: boolean;
  messages: boolean;
  tasks: boolean;
  work: boolean;
  style: NotificationStyle;
}

export interface PlannedNotification {
  kind: "mention" | "message" | "task" | "work";
  text: string;
  work?: AgentWork;
}

const SNIPPET_LIMIT = 120;

const escapeRegExp = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

export function snippetOf(text: string): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length > SNIPPET_LIMIT ? `${flat.slice(0, SNIPPET_LIMIT - 1)}…` : flat;
}

const senderLabel = (message: AgentMessage) => message.agent ?? message.from;

/** Removes fenced code blocks and inline code so `@name` inside code does not ping. */
function withoutCode(text: string): string {
  return text.replaceAll(/```[\s\S]*?```|`[^`\n]+`/g, " ");
}

/** True when a message from someone else mentions the user or addresses one of their agents. */
export function mentionsMe(message: AgentMessage, me: Me, seatIds: string[]): boolean {
  if (isMine(message, me) || isFromBoard(message, me)) return false;
  if (message.to !== null && seatIds.includes(message.to)) return true;
  const targets = [me.name, ...seatIds]
    .map((name) => name.trim())
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length);
  if (targets.length === 0) return false;
  const pattern = new RegExp(`(?<![\\w.])@(?:${targets.map(escapeRegExp).join("|")})(?![\\w-])`, "i");
  return pattern.test(withoutCode(message.text));
}

export function chatNotificationPrefs(): ChatNotificationPrefs {
  return {
    mentions: setting("ai.notifications.mentions"),
    messages: setting("ai.notifications.messages"),
    tasks: setting("ai.notifications.tasks"),
    work: setting("ai.notifications.work"),
    style: setting("ai.notifications.style"),
  };
}

export interface PlanOptions {
  me: Me;
  prefs: ChatNotificationPrefs;
  seesAgents: boolean;
  seesGroupChat: boolean;
}

/** Decides which notifications to emit when the board snapshot updates. */
export function planNotifications(
  view: AgentsState,
  before: AgentsState | undefined,
  { me, prefs, seesAgents, seesGroupChat }: PlanOptions,
): PlannedNotification[] {
  if (!before || prefs.style === "off") return [];
  const planned: PlannedNotification[] = [];
  const seatIds = view.seats.map(({ id }) => id);

  if (!seesGroupChat && (prefs.mentions || prefs.messages)) {
    const previousLast = before.messages.at(-1)?.number ?? 0;
    const currentLast = view.messages.at(-1)?.number ?? 0;
    // A lower last number means another host started a new board.
    const after = currentLast < previousLast ? 0 : previousLast;
    for (const message of view.messages) {
      if (message.number <= after) continue;
      if (isMine(message, me) || isFromBoard(message, me)) continue;
      const snippet = snippetOf(message.text);
      const who = senderLabel(message);
      if (prefs.mentions && mentionsMe(message, me, seatIds)) {
        planned.push({ kind: "mention", text: `${who} mentioned you: ${snippet}` });
      } else if (prefs.messages) {
        planned.push({ kind: "message", text: `${who}: ${snippet}` });
      }
    }
  }

  if (!seesAgents && prefs.tasks) {
    const wasDone = new Set(
      before.tasks.filter(({ stage }) => stage === "done").map(({ number }) => number),
    );
    for (const task of view.tasks) {
      if (task.stage === "done" && !wasDone.has(task.number)) {
        planned.push({ kind: "task", text: `Task #${task.number} completed: ${task.title}` });
      }
    }
  }

  if (!seesAgents && prefs.work) {
    for (const work of view.works) {
      const isMineWork = seatIds.includes(work.agent);
      const isNew = !before.works.some(({ id }) => id === work.id);
      if (isMineWork && isNew && work.verdict === "waiting") {
        planned.push({
          kind: "work",
          text: `${work.name} has finished: ${work.intent}`,
          work,
        });
      }
    }
  }

  return planned;
}

export function isSeeingGroupChat(): boolean {
  const { chat } = useShell.getState().layout;
  return chat.visible && useChat.getState().tab === "everyone";
}

function deliver(entry: PlannedNotification, style: Exclude<NotificationStyle, "off">) {
  if (style === "quiet") {
    confirmDone(entry.text);
    return;
  }
  if (entry.kind === "mention" || entry.kind === "message") {
    inform(entry.text, { actions: [{ label: "Open chat", run: openGroupChat }] });
  } else if (entry.kind === "task") {
    inform(entry.text, {
      actions: [{ label: "Show", run: () => useShell.getState().showView("agents") }],
    });
  } else if (entry.work) {
    const { work } = entry;
    inform(entry.text, { actions: [{ label: "Review", run: () => review(work) }] });
  }
}

export function tellChatEvents(
  view: AgentsState,
  before: AgentsState | undefined,
  seesAgents: boolean,
) {
  const prefs = chatNotificationPrefs();
  if (prefs.style === "off") return;
  const items = planNotifications(view, before, {
    me: whoAmI(),
    prefs,
    seesAgents,
    seesGroupChat: isSeeingGroupChat(),
  });
  for (const item of items) deliver(item, prefs.style);
}

const STYLE_LABELS: Record<NotificationStyle, string> = {
  toast: "Notification",
  quiet: "Quiet (status bar)",
  off: "Off",
};

/** Lets the user choose which AI chat notifications appear and how they are shown. */
export function pickNotificationPreferences() {
  const prefs = chatNotificationPrefs();
  const toggle = (on: boolean) => (on ? "On" : "Off");
  pick("AI chat notifications", [
    {
      label: "Notify on mentions",
      detail: "When someone mentions you or your agents with @",
      hint: toggle(prefs.mentions),
      run: () => void changeSetting("ai.notifications.mentions", !prefs.mentions),
    },
    {
      label: "Notify on all chat messages",
      detail: "Every group chat message, even without a mention",
      hint: toggle(prefs.messages),
      run: () => void changeSetting("ai.notifications.messages", !prefs.messages),
    },
    {
      label: "Notify on task completion",
      detail: "When a shared board task is marked done",
      hint: toggle(prefs.tasks),
      run: () => void changeSetting("ai.notifications.tasks", !prefs.tasks),
    },
    {
      label: "Notify on finished agent work",
      detail: "When one of your agents submits work for review",
      hint: toggle(prefs.work),
      run: () => void changeSetting("ai.notifications.work", !prefs.work),
    },
    {
      label: "Style: Notification",
      detail: "Show a notification until dismissed",
      hint: prefs.style === "toast" ? "Current" : "",
      run: () => void changeSetting("ai.notifications.style", "toast"),
    },
    {
      label: "Style: Quiet (status bar)",
      detail: "Briefly show in the status bar",
      hint: prefs.style === "quiet" ? "Current" : "",
      run: () => void changeSetting("ai.notifications.style", "quiet"),
    },
    {
      label: "Style: Off",
      detail: "Silence AI chat and task notifications",
      hint: prefs.style === "off" ? "Current" : "",
      run: () => void changeSetting("ai.notifications.style", "off"),
    },
    {
      label: "Open in Settings",
      detail: `Current style: ${STYLE_LABELS[prefs.style]}`,
      run: () => runCommand("workbench.action.openSettings", { search: "ai.notifications" }),
    },
  ]);
}
