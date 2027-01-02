import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect } from "vitest";

import { it } from "./it.ts";
import { launch, type RunningApp } from "./launch.ts";
import { project, removeProjects, run, state, until } from "./steps.ts";

afterAll(removeProjects);

const panes = async (app: RunningApp) =>
  (await state(app)).terminalTabs.map((tab) => tab.panes.length);

it("restores a split terminal and a second tab on project restart", async () => {
  const folder = project({ "a.txt": "hello" });
  const first = await launch([folder]);
  await run(first, "workbench.action.terminal.new");
  await until(() => panes(first), [1]);
  await first.page.getByRole("button", { name: "Split terminal" }).click();
  await until(() => panes(first), [2]);
  await run(first, "workbench.action.terminal.new");
  await until(() => panes(first), [2, 1]);

  const projects = join(first.dataDir, "projects");
  await until(() => {
    if (!existsSync(projects)) return undefined;
    const dir = readdirSync(projects)[0];
    if (!dir) return undefined;
    const stateFile = join(projects, dir, "state.json");
    if (!existsSync(stateFile)) return undefined;
    const saved = JSON.parse(readFileSync(stateFile, "utf8")) as {
      terminals?: { tabs: { panes: number[] }[] };
    };
    return saved.terminals?.tabs.map((tab) => tab.panes.length);
  }, [2, 1]);
  await first.kill();

  const second = await launch([folder], first.dataDir);
  await until(() => panes(second), [2, 1]);
  expect((await state(second)).terminals).toHaveLength(3);
  expect(second.problems).toEqual([]);
});
