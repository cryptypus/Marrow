import { expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { it } from "./it";
import { launch } from "./launch";
import { project, run, until } from "./steps";

it("pauses automatic backups and encrypts a folder copy with the session passphrase", async () => {
  const folder = project({ "note.txt": "example" });
  const app = await launch([folder]);
  const destination = join(app.dataDir, "encrypted-test-backups");
  await app.page.evaluate((path) => {
    localStorage.setItem(
      "marrow.backupDestinations.v1",
      JSON.stringify([
        { kind: "folder", id: "test-folder", label: "Test folder", path, encrypted: true },
      ]),
    );
  }, destination);
  await app.page.reload();
  await app.page.waitForFunction(() => Boolean(window.marrow));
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

  await run(app, "marrow.backups.createSnapshot");
  const output = join(destination, basename(folder));
  await until(() => {
    if (!existsSync(output)) return null;
    const archive = readdirSync(output).find((name) => name.endsWith(".marrowenc"));
    return archive ? readFileSync(join(output, archive)).subarray(0, 8).toString() : null;
  }, "MRBKENC1");

  await app.page.getByRole("button", { name: "Forget passphrase" }).click();
  await app.page.getByText("Passphrase needed").waitFor();
});
