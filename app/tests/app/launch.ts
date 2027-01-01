/**
 * Starts the real app and connects to its page, on Windows only: WebView2 is the one web view that
 * lets itself be driven this way. Nothing here uses the real mouse or keyboard.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type Browser, type Page, chromium } from "playwright-core";

export const program = join(
  import.meta.dirname,
  "../../../target",
  process.env["MARROW_BUILD"] ?? "release",
  "marrow.exe",
);

export interface RunningApp {
  page: Page;
  browser: Browser;
  dataDir: string;
  pid: number | undefined;
  problems: string[];
  /** Ends the app without warning it, as a crash would. */
  kill(): Promise<void>;
  /** Ends the app and removes its data folder. */
  close(): Promise<void>;
}

/** Give each test app a fresh port, including when reopening a crashed app's profile. */
const issuedPorts = new Set<number>();
async function cdpPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!address || typeof address === "string") throw new Error("Could not assign a WebView2 port.");
  if (issuedPorts.has(address.port)) return cdpPort();
  issuedPorts.add(address.port);
  return address.port;
}

async function connect(port: number, child: ChildProcess): Promise<Browser> {
  const end = Date.now() + 30_000;
  const url = "http://127.0.0.1:" + port;
  let cause: unknown;
  while (Date.now() < end) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        "Marrow exited before WebView2 started (" + (child.exitCode ?? child.signalCode) + ").",
      );
    }
    try {
      return await chromium.connectOverCDP(url, {
        timeout: Math.max(1, Math.min(end - Date.now(), 3000)),
      });
    } catch (error) {
      cause = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const reason = cause instanceof Error ? cause.message : String(cause);
  throw new Error("WebView2 did not accept a CDP connection at " + url + ". " + reason, { cause });
}

/** Puts the window mostly below the corner of the screen, so that tests do not get in the way. */
function placeAside(data: string, folder: string | undefined) {
  const file = join(data, "windows.json");
  if (existsSync(file)) return;
  const words =
    'Add-Type -AssemblyName System.Windows.Forms; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($b.Width) $($b.Height)"';
  const { stdout } = spawnSync("powershell", ["-NoProfile", "-Command", words], {
    encoding: "utf8",
  });
  const [width = 1200, height = 800] = stdout.trim().split(" ").map(Number);
  const place = { x: width - 101, y: height - 51, width: 1280, height: 820, maximized: false };
  writeFileSync(file, JSON.stringify([{ folder: folder ?? null, place }]));
}

/**
 * Removes a temporary folder. WebView2 and shells let go of their files some time after they end,
 * which says nothing about Marrow, so a folder that stays is left to the system.
 */
export const remove = (folder: string) =>
  rm(folder, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }).catch(() =>
    console.warn(`${folder} is still in use and was left there.`),
  );

/** Ends apps whose test failed before it could. */
export const closeAll = () => Promise.all([...running].map((app) => app.close()));
const running = new Set<RunningApp>();

/** The apps that the current test started; several tests run at once. */
const ofTest = new AsyncLocalStorage<RunningApp[]>();
export async function closingAfter(run: () => Promise<void>) {
  const started: RunningApp[] = [];
  try {
    await ofTest.run(started, run);
  } finally {
    await Promise.all(started.filter((app) => running.has(app)).map((app) => app.close()));
  }
}

/** What every running app shows, for whoever looks into a failure. */
export async function pictures(name: string) {
  const folder = process.env["MARROW_SHOTS"];
  if (!folder) return;
  await Promise.all(
    [...running].map(async ({ page, problems }, index) => {
      await page.screenshot({ path: join(folder, `${name}-${index}.png`) }).catch(() => undefined);
      if (problems.length > 0) console.warn(name, index, problems);
    }),
  );
}

async function webViewPid(browser: Browser) {
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pid = processInfo.find(({ type }) => type === "browser")?.id;
    if (!pid) throw new Error("WebView2 did not report its browser process ID.");
    return pid;
  } finally {
    await cdp.detach();
  }
}

/** The test can reuse the profile once its browser process has released it. */
async function webViewEnded(pid: number) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await delay(100);
  }
  throw new Error(`WebView2 (PID ${pid}) still holds the test profile after Marrow exited.`);
}

export async function launch(words: string[] = [], dataDir?: string): Promise<RunningApp> {
  const port = await cdpPort();
  // Use the same full path in the app and WebView2, even when Windows TEMP uses an 8.3 alias.
  const data = realpathSync.native(dataDir ?? mkdtempSync(join(tmpdir(), "marrow-test-")));
  placeAside(data, words[0]);
  const child: ChildProcess = spawn(program, ["--data-dir", data, ...words], {
    stdio: "inherit",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" + port + " --disable-features=CalculateNativeWinOcclusion",
    },
  });
  const ended = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const problems: string[] = [];
  let browserPid: number | undefined;
  const kill = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const terminated = spawnSync("taskkill", ["/f", "/t", "/pid", String(child.pid)], {
        timeout: 5000,
        windowsHide: true,
      });
      if (terminated.status !== 0) child.kill();
    }
    const timer = new AbortController();
    try {
      await Promise.race([
        ended,
        delay(5000, undefined, { signal: timer.signal }).then(() => {
          throw new Error(`The test app (PID ${child.pid}) did not exit after termination.`);
        }),
      ]);
    } finally {
      timer.abort();
    }
    if (browserPid !== undefined) await webViewEnded(browserPid);
    // Give Windows a moment to release single-instance and socket handles before profile reuse.
    if (process.env["CI"]) await delay(500);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    const browser = await connect(port, child);
    browserPid = await webViewPid(browser);
    const context = browser.contexts()[0];
    if (!context) throw new Error("The app has no page");
    const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 30_000 }));
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(`${message.text()} ${message.location().url}`);
    });
    page.on("pageerror", (error) => problems.push(error.stack ?? error.message));
    await page.addInitScript(() => {
      window.browserReloadCount = 0;
    });
    await page.waitForFunction(() => window.marrow && document.querySelector("footer"), undefined, {
      timeout: 30_000,
    });
    const app: RunningApp = {
      page,
      browser,
      dataDir: data,
      pid: child.pid,
      problems,
      kill: async () => {
        running.delete(app);
        await kill();
      },
      close: async () => {
        await app.kill();
        await remove(data);
      },
    };
    running.add(app);
    ofTest.getStore()?.push(app);
    return app;
  } catch (error) {
    let cleanup: unknown;
    try {
      await kill();
      if (!dataDir) await remove(data);
    } catch (failure) {
      cleanup = failure;
    }
    if (!cleanup && !problems.length) throw error;
    const details = [error, ...problems, ...(cleanup ? [cleanup] : [])].map(String).join("\n");
    throw new Error(details, { cause: error });
  }
}
