/** The group chat as it is drawn and written in. */
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ChatLook } from "./chat";

let server: ViteDevServer;
let browser: Browser;
let page: Page;

beforeAll(async () => {
  server = await createServer({ server: { port: 5208, strictPort: true }, logLevel: "error" });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const field = () => page.getByRole("combobox", { name: "Message to everyone" });
const log = () => page.getByRole("log", { name: "Group chat" });

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 420, height: 640 } });
  await page.goto("http://localhost:5208/tests/look/chat.html");
  await page.getByRole("button", { name: /^Everyone/ }).click();
  return () => page.close();
});

it("keeps dismissed board items hidden until restored", async () => {
  page.on("pageerror", error => console.error(error.message));
  await page.setViewportSize({ width: 260, height: 640 });
  await page.goto("http://localhost:5208/tests/look/chat.html?board");
  await page.getByText("After #1").waitFor();
  for (const [name, text] of [["Tasks", "Step 2"], ["Finished work", "Update icons"]] as const) {
    const toggle = page.getByRole("button", { name, exact: true });
    await toggle.click();
    await page.getByText(text).waitFor({ state: "hidden" });
    await toggle.click();
    await page.getByText(text).waitFor();
  }
  await page.getByText("1 finished").click();
  await page.getByRole("button", { name: "Dismiss task 3" }).click();
  await page.getByRole("button", { name: "Dismiss Update icons" }).click();
  await page.reload();
  await page.getByText("Step 2").waitFor();
  expect(await page.getByText("1 finished").count()).toBe(0);
  expect(await page.getByText("Update icons").count()).toBe(0);
  await page.evaluate(() => window.chatLook.restore());
  await page.getByText("1 finished").click();
  await page.getByText("Step 3").waitFor();
  await page.getByText("Update icons").waitFor();
  expect(await page.locator('[data-part="agents.tasks"]').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

describe("the group chat", () => {
  it("shows who said what, and who is there", async () => {
    await log().getByText("Yes, I have task 3.").waitFor();
    // Two messages in a row stand under one name.
    expect(await log().getByText("Claude Code of Ann", { exact: true }).count()).toBe(1);
    expect(await log().locator("pre").textContent()).toBe("pnpm test");
    const here = page.getByRole("list", { name: "In this chat" });
    expect(await here.getByRole("listitem").count()).toBe(3);
    await page.getByText("claude-code-265: Editing Login.tsx").waitFor();
    const picture = process.env["LOOK_PICTURE"];
    if (picture) await page.screenshot({ path: picture });
  });

  it("offers names after @, and sends to everyone", async () => {
    await field().pressSequentially("hello @cod");
    await page.getByRole("option", { name: /codex-12/, selected: true }).waitFor();
    await page.keyboard.press("Enter");
    expect(await field().inputValue()).toBe("hello @codex-12 ");
    await page.keyboard.type("go on");
    await page.keyboard.press("Enter");
    await log().getByText("go on").waitFor();
    expect(await field().inputValue()).toBe("");
    const acts: ChatLook["acts"] = await page.evaluate(() => window.chatLook.acts);
    expect(acts).toEqual([
      { do: "say", to: null, isNote: false, text: "hello @codex-12 go on" },
    ]);
  });

  it("goes along with new messages, but not while older ones are read", async () => {
    const hear = (count: number) =>
      page.evaluate((most) => {
        for (let at = 0; at < most; at += 1) window.chatLook.hear(`news ${at}\n\n\nmore`);
      }, count);
    const box = log().locator("..");
    const fromEnd = () =>
      box.evaluate((one) => Math.round(one.scrollHeight - one.scrollTop - one.clientHeight));
    await hear(20);
    await expect.poll(fromEnd).toBeLessThan(2);
    await box.evaluate((one) => (one.scrollTop = 0));
    await page.waitForTimeout(100);
    await hear(3);
    await page.waitForTimeout(200);
    expect(await box.evaluate((one) => one.scrollTop)).toBe(0);
  });
});
