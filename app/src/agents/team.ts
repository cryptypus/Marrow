/** Giving a task to a team of agents, and what a person does with it then. */
import { agentHost, type TeamRun, type TeamStep } from "../host/agents";
import { askText, pick } from "../stores/overlay";
import { setting } from "../stores/settings";
import { inform, run } from "../stores/notifications";
import { limits, modelNamed } from "./chat";
import { mergeRoles, mergeWorkflows, stepsOf } from "./roles";
import { refreshAgents, review } from "./store";

export const STAGE_NAMES: Record<TeamRun["stage"], string> = {
  planning: "Planning",
  building: "Building",
  testing: "Testing",
  reviewing: "Reviewing",
  done: "Done",
  failed: "Not finished",
  stopped: "Stopped",
};

/** Asks which workflow, and gives those who are in it. */
export function chooseTeam(then: (steps: TeamStep[]) => Promise<unknown>) {
  pick(
    "Choose a workflow",
    Object.entries(mergeWorkflows(setting("ai.workflows"))).map(([label, names]) => ({
      label,
      detail: names.join(", "),
      run: () =>
        run(async () => {
          const roles = mergeRoles(setting("ai.roles"));
          await then(stepsOf(names, roles, (name) => modelNamed(name, "agent")));
        }),
    })),
  );
}

/** Asks for the task too, if it is not known. */
export const startTeam = (goal?: string) =>
  chooseTeam(async (steps) => {
    const text =
      goal ??
      (await askText({
        title: "Task for the team",
        value: "",
        placeholder: "What should be done",
        action: "Start",
      }));
    if (!text?.trim()) return;
    await agentHost.startTeam(text.trim(), steps, limits()).finally(refreshAgents);
  });

export const stopTeam = ({ id }: TeamRun) => agentHost.stopTeam(id).finally(refreshAgents);

export function reviewRun({ work, goal }: TeamRun) {
  if (work) review({ id: work, name: goal });
  else inform("It has no result.");
}

export const isAtWork = ({ ended }: TeamRun) => ended === null;

/** Where it is, in a few words. */
export function progressOf({ stage, pieces, problem, tested, findings }: TeamRun): string {
  if (stage === "building" && pieces.length > 1) {
    return `Building, ${pieces.filter(({ isDone }) => isDone).length} of ${pieces.length} parts`;
  }
  if (stage === "failed" && problem) return `${STAGE_NAMES.failed}: ${problem}`;
  if (stage !== "done") return STAGE_NAMES[stage];
  const open = [
    ...(tested && !tested[0] ? ["tests fail"] : []),
    ...(findings.length > 0
      ? [findings.length === 1 ? "1 finding" : `${findings.length} findings`]
      : []),
  ];
  return open.length > 0 ? `Done, but ${open.join(" and ")}` : STAGE_NAMES.done;
}
