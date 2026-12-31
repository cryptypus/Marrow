/** Tasks that a team does later: in their turn, at a time, or after a commit. */
import { agentHost, type Job, type JobWhen } from "../host/agents";
import { askText, pick } from "../stores/overlay";
import { run } from "../stores/notifications";
import { limits } from "./chat";
import { refreshAgents } from "./store";
import { chooseTeam } from "./team";

/** The next time a clock shows this, or nothing if it is no time. */
export function nextTime(text: string, now: Date): number | undefined {
  const found = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  const [hours, minutes] = [Number(found?.[1]), Number(found?.[2])];
  if (!found || hours > 23 || minutes > 59) return undefined;
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

export function whenWords(when: JobWhen): string {
  switch (when.is) {
    case "next":
      return "In its turn";
    case "at":
      return new Date(when.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    case "every":
      return when.minutes === 60
        ? "Every hour"
        : when.minutes === 1440
          ? "Every day"
          : `Every ${when.minutes} minutes`;
    case "commit":
      return "After each commit";
  }
}

const act = (what: Parameters<typeof agentHost.actOnJobs>[0]) =>
  agentHost.actOnJobs(what).finally(refreshAgents);

async function askTime(): Promise<JobWhen | undefined> {
  const text = await askText({
    title: "At what time?",
    value: "",
    placeholder: "Such as 18:30",
    action: "Set",
  });
  if (text === undefined) return undefined;
  const at = nextTime(text, new Date());
  if (at === undefined) throw new Error("Write a time such as 18:30.");
  return { is: "at", at };
}

const CHOICES: [string, () => Promise<JobWhen | undefined>][] = [
  ["In its turn", async () => ({ is: "next" })],
  ["At a time…", askTime],
  ["Every hour", async () => ({ is: "every", minutes: 60 })],
  ["Every day", async () => ({ is: "every", minutes: 1440 })],
  ["After each commit", async () => ({ is: "commit" })],
];

export function addJob() {
  chooseTeam(async (steps) => {
    const goal = await askText({
      title: "Task for later",
      value: "",
      placeholder: "What should be done",
      action: "Next",
    });
    if (!goal?.trim()) return;
    pick(
      "When? Marrow has to be open with this project.",
      CHOICES.map(([label, choose]) => ({
        label,
        run: () =>
          run(async () => {
            const when = await choose();
            if (when) await act({ do: "add", goal: goal.trim(), steps, limits: limits(), when });
          }),
      })),
    );
  });
}

export const turnJob = ({ id, isOn }: Job) => act({ do: "turn", id, isOn: !isOn });
export const deleteJob = ({ id }: Job) => act({ do: "delete", id });
