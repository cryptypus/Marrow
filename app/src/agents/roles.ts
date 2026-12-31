/** Roles that agents can have, and the workflows that chain them. What the user changed is kept. */
import type { AgentMode, RoleJob, Model, TeamStep } from "../host/agents";

/** What the settings keep of a role. Of a built-in one, only what is different. */
export interface RoleSetting {
  job?: RoleJob;
  instructions?: string;
  /** The name of a model, or the usual one for agents. */
  model?: string;
  mode?: AgentMode;
}

export interface Role {
  name: string;
  job: RoleJob;
  instructions: string;
  model: string | undefined;
  mode: AgentMode;
  isOwn: boolean;
  isChanged: boolean;
}

/** In the order in which a team works. */
export const JOBS: Record<RoleJob, string> = {
  plan: "Plans",
  build: "Builds",
  test: "Tests",
  review: "Reviews",
};
export const ORDER = Object.keys(JOBS) as RoleJob[];

export const BUILT_IN_ROLES: Record<string, Required<Omit<RoleSetting, "model">>> = {
  Planner: {
    job: "plan",
    mode: "read",
    instructions:
      "Read what matters before you plan. Cut the task into as few parts as possible, each with its own files. Say in each part what has to be true when it is done.",
  },
  Builder: {
    job: "build",
    mode: "ask",
    instructions:
      "Follow the style of the code around. Change only what your part needs, and add a test where the project has tests.",
  },
  Tester: {
    job: "test",
    mode: "ask",
    instructions:
      "Try to break it: empty, wrong and very large input, and what happens when something fails. Never weaken a test to make it pass.",
  },
  Reviewer: {
    job: "review",
    mode: "read",
    instructions:
      "Look for wrong behaviour, lost data, holes in security and missing cases, in this order. Say only what you have checked in the code. Leave out matters of taste.",
  },
};

export const BUILT_IN_WORKFLOWS: Record<string, string[]> = {
  "Plan, build, test, review": ["Planner", "Builder", "Tester", "Reviewer"],
  "Build and review": ["Builder", "Reviewer"],
};

export function mergeRoles(changes: Record<string, RoleSetting>): Role[] {
  const names = [...new Set([...Object.keys(BUILT_IN_ROLES), ...Object.keys(changes)])];
  return names.map((name) => {
    const [known, change] = [BUILT_IN_ROLES[name], changes[name]];
    return {
      name,
      // What a built-in role is for stays: its tools depend on it.
      job: known?.job ?? change?.job ?? "build",
      instructions: change?.instructions ?? known?.instructions ?? "",
      model: change?.model,
      mode: change?.mode ?? known?.mode ?? "read",
      isOwn: known === undefined,
      isChanged: change !== undefined,
    };
  });
}

/** What the settings keep, or nothing if it is as it was. */
export function roleChange(role: Omit<Role, "isOwn" | "isChanged">): RoleSetting | undefined {
  const known = BUILT_IN_ROLES[role.name];
  const kept: RoleSetting = {
    ...(known ? {} : { job: role.job }),
    ...(role.instructions === known?.instructions ? {} : { instructions: role.instructions }),
    ...(role.model ? { model: role.model } : {}),
    ...(role.mode === known?.mode ? {} : { mode: role.mode }),
  };
  return Object.keys(kept).length > 0 ? kept : undefined;
}

export const mergeWorkflows = (own: Record<string, string[]>) => ({
  ...BUILT_IN_WORKFLOWS,
  ...own,
});

/** Why a workflow cannot be used, or nothing. */
export function workflowProblem(names: string[], roles: Role[]): string | undefined {
  const found = names.map((name) => roles.find((role) => role.name === name));
  const missing = names.find((_, at) => !found[at]);
  if (missing !== undefined) return `The role “${missing}” is gone.`;
  const jobs = found.map((role) => role!.job);
  if (!jobs.includes("build")) return "Nobody builds.";
  if (new Set(jobs).size < jobs.length) return "Two roles do the same.";
  return undefined;
}

/** The team for a workflow, each with a model. */
export function stepsOf(
  names: string[],
  roles: Role[],
  modelOf: (name: string | undefined) => Model | undefined,
): TeamStep[] {
  const problem = workflowProblem(names, roles);
  if (problem) throw new Error(problem);
  const chosen = roles.filter(({ name }) => names.includes(name));
  return chosen
    .toSorted((a, b) => ORDER.indexOf(a.job) - ORDER.indexOf(b.job))
    .map(({ name, job, instructions, model, mode }) => {
      const known = modelOf(model);
      if (!known) throw new Error("Choose a model for agents first.");
      return { job, role: { name, instructions, model: known, mode } };
    });
}
