import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { state } from "./steps";

it("connects to the packaged Windows app and reaches the workbench", async () => {
  const app = await launch();
  expect((await state(app)).folder).toBeNull();
  expect(app.problems).toEqual([]);
  await app.kill();
  const reopened = await launch([], app.dataDir);
  expect((await state(reopened)).folder).toBeNull();
  expect(reopened.problems).toEqual([]);
});
