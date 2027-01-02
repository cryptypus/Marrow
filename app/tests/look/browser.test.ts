/** The built-in side browser as drawn and navigated in Edge. */
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let server: ViteDevServer;
let browser: Browser;
let page: Page;

const PORT = 5210;
const BASE = `http://localhost:${PORT}`;

beforeAll(async () => {
  server = await createServer({
    cacheDir: "node_modules/.vite-look-browser",
    server: { host: "127.0.0.1", port: PORT, strictPort: true },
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
  await page.goto(`${BASE}/tests/look/browser.html`);
  return () => page.close();
});

describe("the side browser", () => {
  it("resizes the same page for phone and tablet and returns to desktop", async () => {
    await page.evaluate(
      (port) =>
        window.browserLook.openSide("http://127.0.0.1:" + port + "/tests/look/browser-page.html"),
      PORT,
    );

    expect(await page.locator("iframe").getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    const viewport = page.getByRole("combobox", { name: "Browser viewport" });
    const frame = page.frameLocator("iframe");
    await frame.locator("#heading").waitFor();
    const document = frame.locator("html");
    await document.evaluate((root) => {
      root.dataset["testState"] = "kept";
    });
    const size = () => document.evaluate(() => [window.innerWidth, window.innerHeight]);
    const desktop = await size();

    await viewport.selectOption("phone");
    await expect.poll(size).toEqual([390, 844]);

    await viewport.selectOption("tablet");
    await expect.poll(size).toEqual([768, 1024]);

    await viewport.selectOption("desktop");
    await expect.poll(size).toEqual(desktop);
    expect(await document.getAttribute("data-test-state")).toBe("kept");
  });

  it("opens beside the active editor, loads local pages, and supports back/forward/reload", async () => {
    await page.evaluate(() => window.browserLook.openSide());
    expect(await page.locator("[data-group]").count()).toBe(2);

    const address = page.getByRole("textbox", { name: "Address" });
    await address.waitFor();

    // Rejects unsafe schemes clearly without navigating.
    await address.fill("javascript:alert(1)");
    await address.press("Enter");
    await page.getByRole("alert").waitFor();

    // Loads a local page using host:port shorthand without http://.
    await address.fill(`127.0.0.1:${PORT}/tests/look/browser-page.html?first`);
    await address.press("Enter");
    const frame = page.frameLocator("iframe");
    await frame.locator("#heading").waitFor();
    expect(await frame.locator("#query").textContent()).toBe("?first");

    // Navigates to a second page, then goes back and forward.
    await address.fill(`127.0.0.1:${PORT}/tests/look/browser-page.html?second`);
    await address.press("Enter");
    await expect.poll(() => frame.locator("#query").textContent()).toBe("?second");

    await page.getByRole("button", { name: "Back" }).click();
    await expect.poll(() => frame.locator("#query").textContent()).toBe("?first");

    await page.getByRole("button", { name: "Forward" }).click();
    await expect.poll(() => frame.locator("#query").textContent()).toBe("?second");

    await page.getByRole("button", { name: "Reload" }).click();
    await expect.poll(() => frame.locator("#query").textContent()).toBe("?second");
  });
});
