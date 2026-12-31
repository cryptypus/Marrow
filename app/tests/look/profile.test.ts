/** Profile icon, ProfileDialog (display name, username, pfp), and Face rendering in Edge. */
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let server: ViteDevServer;
let browser: Browser;
let page: Page;

const PORT = 5211;
const BASE = `http://localhost:${PORT}`;

const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

beforeAll(async () => {
  server = await createServer({
    cacheDir: "node_modules/.vite-look-profile",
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
  page = await browser.newPage({ viewport: { width: 720, height: 560 } });
  await page.goto(`${BASE}/tests/look/profile.html`);
  return () => page.close();
});

describe("the profile UI", () => {
  it("opens from the activity bar, validates input, resizes a pfp, and saves", async () => {
    await page.getByRole("button", { name: "Profile" }).click();
    await page.getByRole("heading", { name: "Profile" }).waitFor();

    const displayName = page.getByRole("textbox", { name: "Display name" });
    const username = page.getByRole("textbox", { name: "Username" });

    // Rejects invalid username with spaces.
    await username.fill("bad user");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByRole("alert").waitFor();

    // Sets display name, @username, and uploads a PNG pfp.
    await displayName.fill("Aditya");
    await username.fill("@aditya_dev");
    await page.locator('input[type="file"]').setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: TINY_PNG_BYTES,
    });

    await page.getByRole("button", { name: "Remove" }).waitFor();
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByRole("heading", { name: "Profile" }).waitFor({ state: "hidden" });

    const saved = await page.evaluate(() => window.profileLook.stored());
    expect(saved.displayName).toBe("Aditya");
    expect(saved.username).toBe("aditya_dev");
    expect(saved.avatar.startsWith("data:image/png;base64,")).toBe(true);

    // Both the ActivityBar profile button and peer Face now render the avatar image.
    expect(await page.locator('[data-part="activity.profile"] img').count()).toBe(1);
    expect(await page.locator('[data-testid="peer-face"] img').count()).toBe(1);
    await page.getByText("@aditya_dev").waitFor();
  });
});
