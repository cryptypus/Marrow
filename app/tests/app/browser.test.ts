import { createServer } from "node:http";
import { join } from "node:path";
import { expect } from "vitest";
import { it } from "./it";
import { launch } from "./launch";
import { project, run, state, until } from "./steps";

declare global {
  interface Window {
    browserReloadCount?: number;
  }
}

it("opens a fresh in-editor browser tab on each globe click", async () => {
  const folder = project({ "notes.txt": "Keep this open." });
  const app = await launch([folder, join(folder, "notes.txt")]);
  const globe = app.page.getByRole("button", { name: "New browser tab" });
  const count = async () => (await state(app)).tabs.filter((tab) => tab.type === "browser").length;
  await globe.click();
  await until(count, 1);
  await globe.click();
  await until(count, 2);
  expect((await state(app)).tabs.some((tab) => tab.type === "file")).toBe(true);
  await app.page.waitForFunction(() => document.querySelectorAll("[data-group]").length === 2);
  expect(app.page.context().pages()).toHaveLength(1);
});

it("uses the back and forward mouse buttons and reloads only from the browser surface", async () => {
  const app = await launch();
  await run(app, "marrow.browser.new");
  const address = app.page.getByRole("textbox", { name: "Address" });
  await address.fill("https://example.com/one");
  await address.press("Enter");
  await until(async () => (await state(app)).activeTab?.type, "browser");
  const tab = app.page.locator("[data-browser]").first();
  await tab.dispatchEvent("mousedown", { button: 3, buttons: 8 });
  await tab.dispatchEvent("mouseup", { button: 3, buttons: 0 });
  expect(await address.inputValue()).toBe("https://example.com/one");
  await address.fill("https://example.com/two");
  await address.press("Enter");
  await until(() => address.inputValue(), "https://example.com/two");
  await tab.dispatchEvent("auxclick", { button: 3 });
  await until(() => address.inputValue(), "https://example.com/one");
  await tab.dispatchEvent("auxclick", { button: 4 });
  await until(() => address.inputValue(), "https://example.com/two");
  await app.page.locator("[data-browser] iframe").evaluate((frame) => {
    frame.addEventListener("load", () => {
      window.browserReloadCount = (window.browserReloadCount ?? 0) + 1;
    });
  });
  await tab.focus();
  await app.page.keyboard.press("r");
  await app.page.waitForFunction(() => window.browserReloadCount === 1);
  const editorCount = await app.page.evaluate(() => window.browserReloadCount);
  await app.page.locator("[data-browser] input").focus();
  await app.page.keyboard.press("r");
  await expect.poll(() => app.page.evaluate(() => window.browserReloadCount)).toBe(editorCount);
});

it("runs a plugin command from the app profile", async () => {
  const app = await launch();
  await app.page.evaluate(() => {
    localStorage.setItem(
      "marrow.plugins.v1.browser-tools",
      JSON.stringify({
        apiVersion: 1,
        id: "browser-tools",
        name: "Browser Tools",
        commands: [{ id: "blank", title: "Blank Tab", actions: [{ type: "openBrowser" }] }],
      }),
    );
  });
  await app.page.reload();
  await app.page.waitForFunction(
    () =>
      document.querySelector("footer") &&
      window.marrow?.commands().some(({ id }) => id === "plugin.browser-tools.blank"),
  );
  await run(app, "plugin.browser-tools.blank");
  await until(async () => (await state(app)).activeTab?.type, "browser");
});

it("loads a non-embeddable site in a separate browser and keeps its test cookie", async () => {
  const app = await launch();
  let loaded = false;
  const server = createServer((request, response) => {
    if (request.url === "/loaded") {
      loaded = request.headers.cookie === "test=ok";
      response.writeHead(204).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html",
      "X-Frame-Options": "DENY",
      "Set-Cookie": "test=ok; Path=/; HttpOnly",
    });
    response.end('<title>Browser test</title><script>fetch("/loaded")</script>');
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    await run(app, "marrow.browser.open", { url: `http://127.0.0.1:${address.port}/` });
    await expect.poll(() => loaded, { timeout: 15000 }).toBe(true);
  } finally {
    server.close();
    await app.close();
  }
});
