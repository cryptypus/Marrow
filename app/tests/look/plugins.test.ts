/** Plugin editor buttons: icons sit beside their labels, and a plugin command runs. */
import { type Browser, chromium, type Locator, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let server: ViteDevServer;
let browser: Browser;
let page: Page;

const PORT = 5212;

/** Measures a button's icon and label to see they sit side by side inside the button. */
async function buttonLayout(button: Locator) {
  return button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const icon = element.querySelector("svg")?.getBoundingClientRect();
    const textNode = [...element.childNodes].find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    );
    const range = document.createRange();
    if (textNode) range.selectNodeContents(textNode);
    const text = range.getBoundingClientRect();
    return {
      display: getComputedStyle(element).display,
      inside: icon !== undefined && icon.left >= box.left && icon.right <= box.right && icon.top >= box.top && icon.bottom <= box.bottom,
      beside: icon !== undefined && text.left >= icon.right && Math.abs((icon.top + icon.bottom) / 2 - (text.top + text.bottom) / 2) < 2,
      gap: icon !== undefined ? text.left - icon.right : 0,
    };
  });
}

beforeAll(async () => {
  server = await createServer({
    cacheDir: "node_modules/.vite-look-plugins",
    server: { port: PORT, strictPort: true },
    logLevel: "error",
  });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  await page.goto(`http://localhost:${PORT}/tests/look/plugins.html`);
  await page.getByRole("heading", { name: "Custom Background" }).waitFor();
  return () => page.close();
});

describe("the plugin editor", () => {
  it("puts each icon beside its label inside the header buttons", async () => {
    for (const name of ["Disable", "Apply Theme", "View JSON", "Uninstall"]) {
      const layout = await buttonLayout(page.getByRole("button", { name }));
      expect({ name, ...layout }).toMatchObject({ name, inside: true, beside: true });
      expect(layout.display).toMatch(/^(inline-)?flex$/);
    }
  });

  it("runs a Custom Background command from its Run button", async () => {
    await page.getByRole("tab", { name: "Feature Contributions" }).click();
    const row = page.locator("div").filter({ hasText: "Open Background Studio" }).filter({ has: page.getByRole("button", { name: "Run" }) }).last();
    const run = row.getByRole("button", { name: "Run" });
    const layout = await buttonLayout(run);
    expect(layout).toMatchObject({ inside: true, beside: true });
    expect(layout.display).toMatch(/^(inline-)?flex$/);
    await run.click();
    await expect.poll(() => page.evaluate(() => window.pluginsLook.openEditors())).toContain("pluginWebview:custom-background:studio");
  });
});
