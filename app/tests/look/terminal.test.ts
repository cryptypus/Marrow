/** Scrolling and resizing of a terminal as it is drawn, with a pretended shell. */
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Look } from "./terminal";

let server: ViteDevServer;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  server = await createServer({ server: { port: 5207, strictPort: true }, logLevel: "error" });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const terminal = (): Promise<ReturnType<Look["terminal"]>> =>
  page.evaluate(() => window.look.terminal());
/** Longer than anything here takes to come to rest. */
const rest = () => page.waitForTimeout(450);
const wheel = async (notches: number) => {
  for (let at = 0; at < Math.abs(notches); at += 1) {
    await page.mouse.wheel(0, 100 * Math.sign(notches));
    await page.waitForTimeout(20);
  }
  await rest();
};
const heights = async (...all: number[]) => {
  for (const height of all) {
    await page.evaluate((to) => window.look.height(to), height);
    await page.waitForTimeout(30);
  }
  await rest();
};

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  await page.goto("http://localhost:5207/tests/look/index.html");
  await page.waitForFunction(() =>
    window.look?.sent.some(({ command }) => command === "terminal_start"),
  );
  await page.evaluate(() => {
    const lines = Array.from({ length: 300 }, (_, at) => `line ${at + 1}\r\n`);
    window.look.print(`\r\n${lines.join("")}> `);
  });
  await rest();
  await page.mouse.move(400, 400);
  return () => page.close();
});

describe("a terminal", () => {
  it("starts its shell with the size it keeps", async () => {
    const { rows } = await terminal();
    const sent = await page.evaluate(() =>
      window.look.sent.filter(({ command }) => /start|resize/.test(command)),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.rows).toBe(rows);
  });

  it("keeps the lines that are read, over resizing and refreshing", async () => {
    await wheel(-10);
    const { first } = await terminal();
    await heights(380, 300, 220, 300, 420);
    expect((await terminal()).first).toBe(first);
    await page.setViewportSize({ width: 700, height: 600 });
    await rest();
    expect((await terminal()).first).toBe(first);
    await page.evaluate(() => window.look.refresh());
    await rest();
    expect((await terminal()).first).toBe(first);
  });

  it("scrolls as far as before after a resize, and down to the end", async () => {
    await wheel(-3);
    const start = (await terminal()).top;
    await wheel(-1);
    const notch = start - (await terminal()).top;
    expect(notch).toBeGreaterThan(0);
    await heights(300, 420);
    const { top } = await terminal();
    await wheel(-1);
    // Smooth scrolling may round to a line more or less.
    expect(Math.abs(top - (await terminal()).top - notch)).toBeLessThanOrEqual(1);
    await wheel(30);
    const now = await terminal();
    expect(now.top).toBe(now.end);
  });

  it("stays at the end while it is resized and written to", async () => {
    await heights(300);
    await page.evaluate(() => window.look.print("\r\nmore\r\n> "));
    await heights(420, 350);
    const { top, end } = await terminal();
    expect(top).toBe(end);
  });
});
