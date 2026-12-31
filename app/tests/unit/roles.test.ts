import { describe, expect, it } from "vitest";

import {
  BUILT_IN_ROLES,
  BUILT_IN_WORKFLOWS,
  mergeRoles,
  roleChange,
  stepsOf,
  workflowProblem,
} from "../../src/agents/roles";
import { progressOf } from "../../src/agents/team";
import type { Model, TeamRun } from "../../src/host/agents";
import { merge, problemWith } from "../../src/settings/schema";

const usual: Model = { name: "Usual", provider: "openai", model: "one" };
const other: Model = { name: "Other", provider: "openai", model: "two" };
const modelOf = (name: string | undefined) => (name === "Other" ? other : usual);

describe("roles", () => {
  it("keeps only what is different, and gives it back", () => {
    const [planner] = mergeRoles({});
    expect(roleChange(planner!)).toBeUndefined();
    const change = roleChange({ ...planner!, model: "Other" });
    expect(change).toEqual({ model: "Other" });
    expect(mergeRoles({ Planner: change! })[0]).toMatchObject({
      model: "Other",
      isChanged: true,
      instructions: BUILT_IN_ROLES["Planner"]!.instructions,
    });
  });

  it("does not let the settings change what a built-in role is for", () => {
    expect(mergeRoles({ Reviewer: { job: "build" } })[3]?.job).toBe("review");
  });

  it("makes a team in the right order, each with its model", () => {
    const roles = mergeRoles({ Tester: { model: "Other" } });
    const steps = stepsOf(["Tester", "Builder", "Planner"], roles, modelOf);
    expect(steps.map(({ job, role }) => [job, role.model.name])).toEqual([
      ["plan", "Usual"],
      ["build", "Usual"],
      ["test", "Other"],
    ]);
    expect(() => stepsOf(["Builder"], roles, () => undefined)).toThrow("Choose a model");
  });

  it("says why a workflow cannot be used", () => {
    const roles = mergeRoles({ Second: { job: "build" } });
    for (const names of Object.values(BUILT_IN_WORKFLOWS)) {
      expect(workflowProblem(names, roles)).toBeUndefined();
    }
    expect(workflowProblem(["Planner"], roles)).toBe("Nobody builds.");
    expect(workflowProblem(["Builder", "Second"], roles)).toBe("Two roles do the same.");
    expect(workflowProblem(["Builder", "Gone"], roles)).toContain("Gone");
  });

  it("are the user's own: a project cannot bring any", () => {
    const { settings, problems } = merge({}, { "ai.roles": { Bad: { job: "build" } } });
    expect(settings["ai.roles"]).toEqual({});
    expect(problems).toHaveLength(1);
    expect(problemWith("ai.roles", { Bad: { mode: "everything" } })).toBeDefined();
    expect(problemWith("ai.roles", { Good: { mode: "read", job: "test" } })).toBeUndefined();
  });
});

describe("a team's progress", () => {
  const piece = (isDone: boolean) => ({
    title: "",
    detail: "",
    paths: [],
    agent: null,
    isDone,
    problem: null,
  });
  const team: TeamRun = {
    id: "1",
    goal: "Go",
    stage: "building",
    pieces: [piece(true), piece(false)],
    findings: [],
    tested: null,
    usage: { input: 0, output: 0, steps: 0 },
    began: 0,
    ended: null,
    problem: null,
    work: null,
  };

  it("does not call it simply done when something is open", () => {
    expect(progressOf(team)).toBe("Building, 1 of 2 parts");
    const finding = { path: "a", line: 1, text: "", isSerious: true };
    expect(progressOf({ ...team, stage: "done", tested: [false, "x"], findings: [finding] })).toBe(
      "Done, but tests fail and 1 finding",
    );
    expect(progressOf({ ...team, stage: "done" })).toBe("Done");
    expect(progressOf({ ...team, stage: "failed", problem: "No key" })).toContain("No key");
  });
});
