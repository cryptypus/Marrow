import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { project, run, until } from "./steps";

it("pauses automatic backups and confirms a session passphrase", async () => {
  const app = await launch([project({ "note.txt": "example" })]);
  await run(app, "marrow.view.backups");
  const automatic = app.page.getByRole("switch", { name: "Automatic backups" });
  await until(() => automatic.getAttribute("aria-checked"), "true");
  await automatic.click();
  await until(() => automatic.getAttribute("aria-checked"), "false");
  await automatic.click();
  await until(() => automatic.getAttribute("aria-checked"), "true");

  await app.page.getByRole("button", { name: "Set backup passphrase" }).click();
  const passphrase = app.page.getByRole("dialog").getByLabel("Set backup passphrase", { exact: true });
  expect(await passphrase.getAttribute("type")).toBe("password");
  await passphrase.fill("test passphrase");
  await app.page.getByRole("button", { name: "Continue" }).click();
  const confirm = app.page
    .getByRole("dialog")
    .getByLabel("Confirm backup passphrase", { exact: true });
  await confirm.fill("different passphrase");
  const turnOn = app.page.getByRole("button", { name: "Turn on locking" });
  expect(await turnOn.isDisabled()).toBe(true);
  await confirm.fill("test passphrase");
  await turnOn.click();
  await app.page.getByText("Locking on for this session").waitFor();
  await app.page.getByRole("button", { name: "Forget passphrase" }).click();
  await app.page.getByText("Passphrase needed").waitFor();
});
