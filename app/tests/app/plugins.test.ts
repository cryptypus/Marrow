import { join } from "node:path";
import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { open, project, run, state, textOf, until } from "./steps";

it("renders plugin contributions and applies and undoes a script edit", async () => {
  const folder = project({ "notes.txt": "hello" });
  const app = await launch([folder]);
  await app.page.evaluate(() => {
    const key = "marrow.plugins.v1.test-tools";
    localStorage.setItem(
      key,
      JSON.stringify({
        apiVersion: 1,
        id: "test-tools",
        name: "Test Tools",
        commands: [
          {
            id: "uppercase",
            title: "Uppercase selection",
            actions: [
              {
                type: "script",
                input: "selection",
                output: "replaceSelection",
                source: "(text) => text.toUpperCase()",
              },
            ],
          },
        ],
        toolbar: [{ label: "Uppercase", command: "uppercase" }],
        statusBar: [{ label: "Uppercase text", command: "uppercase" }],
        panels: [{ id: "tools", title: "Text Tools", text: "Change selected text." }],
        appearance: {
          base: "light",
          colors: { accent: "#aa5511" },
          uiFont: "Arial",
          codeFont: "Courier New",
        },
      }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  const statusButton = app.page.getByRole("button", { name: "Uppercase text", exact: true });
  await statusButton.waitFor();
  await run(app, "plugin.test-tools.panel.tools");
  await app.page
    .getByRole("dialog", { name: "Text Tools" })
    .getByRole("button", { name: "Close" })
    .click();
  await open(app, join(folder, "notes.txt"));
  const editorFont = () =>
    app.page
      .locator(".monaco-editor .view-lines")
      .first()
      .evaluate((node) => getComputedStyle(node).fontFamily);
  await run(app, "marrow.plugins.applyAppearance", { id: "test-tools" });
  await until(
    () => app.page.evaluate(() => document.documentElement.style.getPropertyValue("--accent")),
    "#aa5511",
  );
  await until(editorFont, /^"?Courier New"?\s*,/);
  await run(app, "marrow.plugins.applyAppearance", { id: null });
  await until(
    () => app.page.evaluate(() => document.documentElement.style.getPropertyValue("--accent")),
    "",
  );
  await app.page.keyboard.press("Control+a");
  await until(async () => (await state(app)).selections[0]?.text, "hello");
  await statusButton.click();
  await until(() => textOf(app, "notes.txt"), "HELLO");
  await app.page.locator(".monaco-editor").first().click();
  await app.page.keyboard.press("Control+z");
  await until(() => textOf(app, "notes.txt"), "hello");
  expect(app.problems).toEqual([]);
});
