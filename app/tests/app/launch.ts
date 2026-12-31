/**
 * Starts the real app and connects to its page, on Windows only: WebView2 is the one web view that
 * lets itself be driven this way. Nothing here uses the real mouse or keyboard.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function connect(port: number): Promise<Browser> {
  const end = Date.now() + 30_000;
  for (;;) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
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

/** A web view that is still ending would refuse the next one with the same data. */
async function webViewEnded(data: string) {
  for (let count = 0; count < 100; count += 1) {
    try {
      rmSync(join(data, "webview/EBWebView/lockfile"));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export async function launch(words: string[] = [], dataDir?: string): Promise<RunningApp> {
  const data = dataDir ?? mkdtempSync(join(tmpdir(), "marrow-test-"));
  placeAside(data, words[0]);
  const port = await freePort();
  const child: ChildProcess = spawn(program, ["--data-dir", data, ...words], {
    stdio: "inherit",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-features=CalculateNativeWinOcclusion`,
    },
  });
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const browser = await connect(port);
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app has no page");
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`${message.text()} ${message.location().url}`);
  });
  page.on("pageerror", (error) => problems.push(error.stack ?? error.message));
  await page.waitForFunction(() => window.marrow && document.querySelector("footer"));
  const kill = async () => {
    // With its web view, which would otherwise hold on to the data folder.
    spawnSync("taskkill", ["/f", "/t", "/pid", String(child.pid)]);
    await ended;
    await webViewEnded(data);
  };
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
}
