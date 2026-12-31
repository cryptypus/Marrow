/**
 * Apples-to-apples benchmark comparing the Marrow release build against VS Code (clean profile,
 * extensions disabled) on the same machine, workspace, and files.
 *
 * Run from `app/` on Windows: `node tests/app/measure-vs-vscode.mts`
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type Page, chromium } from "playwright-core";

const repoRoot = join(import.meta.dirname, "../../..");
const marrowExe = join(repoRoot, "target/release/marrow.exe");
const vscodeCandidates = [
  join(process.env["LOCALAPPDATA"] ?? "", "Programs/Microsoft VS Code/Code.exe"),
  "C:/Program Files/Microsoft VS Code/Code.exe",
];
const vscodeExe = process.env["VSCODE_EXE"] ?? vscodeCandidates.find((p) => existsSync(p));

if (!existsSync(marrowExe)) {
  throw new Error(`Marrow release binary not found at ${marrowExe}. Run 'pnpm tauri build' first.`);
}
if (!vscodeExe || !existsSync(vscodeExe)) {
  throw new Error("VS Code executable not found. Set VSCODE_EXE to the path of Code.exe.");
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function connect(port: number, timeoutMs = 45_000): Promise<Browser> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch (error) {
      if (Date.now() > end) throw error;
      await wait(50);
    }
  }
}

interface TreeStats {
  privateRamMb: number;
  processes: number;
  cpuMs: number;
}

function processTreeStats(rootPid: number): TreeStats {
  const ps = `$all = Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,KernelModeTime,UserModeTime; $ids = @(${rootPid}); do { $n = $ids.Count; $ids = @($all | ? { $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId } | % ProcessId) } while ($ids.Count -ne $n); $mine = @($all | ? { $ids -contains $_.ProcessId }); $perf = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | ? { $ids -contains $_.IDProcess }); $ram = ($perf | Measure WorkingSetPrivate -Sum).Sum / 1MB; $cpu = (($mine | Measure KernelModeTime -Sum).Sum + ($mine | Measure UserModeTime -Sum).Sum) / 1e4; "$([math]::Round($ram, 1)) $($mine.Count) $([math]::Round($cpu, 1))"`;
  const { stdout } = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
  const [privateRamMb = 0, processes = 0, cpuMs = 0] = stdout.trim().split(/\s+/).map(Number);
  return { privateRamMb, processes, cpuMs };
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  spawnSync("taskkill", ["/f", "/t", "/pid", String(pid)], { stdio: "ignore" });
}

/** Wait until WebView2 or Electron releases its profile lockfile before relaunching. */
async function waitForLockRelease(lockPath: string) {
  for (let i = 0; i < 100; i += 1) {
    try {
      rmSync(lockPath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      await wait(100);
    }
  }
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function percentile(values: number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx] ?? 0;
}

async function measureKeyLatency(page: Page, count = 40): Promise<{ medianMs: number; p95Ms: number }> {
  await page.locator(".monaco-editor .view-lines").first().click({ position: { x: 40, y: 20 } });
  await wait(200);
  await page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { __benchTimes: times });
    const handler = ({ timeStamp }: KeyboardEvent) => {
      requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - timeStamp)));
    };
    window.addEventListener("keydown", handler, true);
    setTimeout(() => window.removeEventListener("keydown", handler, true), 30_000);
  });
  for (let i = 0; i < count; i += 1) {
    await page.keyboard.type("x", { delay: 30 });
  }
  await wait(150);
  const times = await page.evaluate(
    () => (window as unknown as { __benchTimes: number[] }).__benchTimes ?? [],
  );
  return {
    medianMs: Math.round(median(times) * 10) / 10,
    p95Ms: Math.round(percentile(times, 0.95) * 10) / 10,
  };
}

interface Handle {
  child: ChildProcess;
  browser: Browser;
  page: Page;
  readyMs: number;
  close(): Promise<void>;
}

async function startMarrow(dataDir: string, args: string[], expectedText?: string): Promise<Handle> {
  const port = await freePort();
  const begin = performance.now();
  const child = spawn(marrowExe, ["--data-dir", dataDir, ...args], {
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-features=CalculateNativeWinOcclusion`,
    },
  });
  let browser: Browser;
  try {
    browser = await connect(port);
  } catch (error) {
    killTree(child.pid);
    throw error;
  }
  const context = browser.contexts()[0];
  if (!context) throw new Error("Marrow has no browser context");
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  try {
    await page.waitForFunction(
      (needle) => {
        const editor = document.querySelector(".monaco-editor .view-lines");
        if (!editor) return false;
        return !needle || (editor.textContent?.includes(needle) ?? false);
      },
      expectedText ?? "",
      { timeout: 60_000, polling: "raf" },
    );
  } catch (error) {
    await browser.close().catch(() => undefined);
    killTree(child.pid);
    throw error;
  }
  const readyMs = Math.round(performance.now() - begin);
  return {
    child,
    browser,
    page,
    readyMs,
    async close() {
      await browser.close().catch(() => undefined);
      killTree(child.pid);
      await waitForLockRelease(join(dataDir, "webview/EBWebView/lockfile"));
      await wait(300);
    },
  };
}

async function startVsCode(
  userDataDir: string,
  extDir: string,
  args: string[],
  expectedText?: string,
): Promise<Handle> {
  const port = await freePort();
  const begin = performance.now();
  const child = spawn(
    vscodeExe!,
    [
      "--new-window",
      `--user-data-dir=${userDataDir}`,
      `--extensions-dir=${extDir}`,
      "--disable-extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--disable-telemetry",
      "--disable-updates",
      `--remote-debugging-port=${port}`,
      ...args,
    ],
    { stdio: "ignore" },
  );
  let browser: Browser;
  try {
    browser = await connect(port);
  } catch (error) {
    killTree(child.pid);
    throw error;
  }
  const context = browser.contexts()[0];
  if (!context) throw new Error("VS Code has no browser context");
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  try {
    await page.waitForFunction(
      (needle) => {
        const editor = document.querySelector(".monaco-editor .view-lines");
        if (!editor) return false;
        return !needle || (editor.textContent?.includes(needle) ?? false);
      },
      expectedText ?? "",
      { timeout: 60_000, polling: "raf" },
    );
  } catch (error) {
    await browser.close().catch(() => undefined);
    killTree(child.pid);
    throw error;
  }
  const readyMs = Math.round(performance.now() - begin);
  return {
    child,
    browser,
    page,
    readyMs,
    async close() {
      await browser.close().catch(() => undefined);
      killTree(child.pid);
      await waitForLockRelease(join(userDataDir, "lockfile"));
      await wait(500);
    },
  };
}

function makeWorkspace() {
  const folder = mkdtempSync(join(tmpdir(), "marrow-bench-ws-"));
  const smallFile = join(folder, "small.rs");
  const largeFile = join(folder, "large.log");
  writeFileSync(
    smallFile,
    Array.from(
      { length: 500 },
      (_, i) => `fn compute_${i}(x: usize) -> usize { x.wrapping_mul(${i + 1}) }\n`,
    ).join(""),
  );
  const line = (i: number) => `12:00:0${i % 10} INFO request ${i} took ${i % 97} ms\n`;
  writeFileSync(largeFile, Array.from({ length: 2_600_000 }, (_, i) => line(i)).join(""));
  const largeMb = Math.round((statSync(largeFile).size / (1024 * 1024)) * 10) / 10;
  return { folder, smallFile, largeFile, largeMb };
}

async function benchApp(
  name: string,
  starter: (args: string[], expectedText?: string) => Promise<Handle>,
  ws: ReturnType<typeof makeWorkspace>,
) {
  console.log(`\n=== Benchmarking ${name} ===`);
  // Warm up profile once so both start from an initialized user-data dir
  const warm = await starter([ws.folder, ws.smallFile], "compute_0");
  await warm.close();

  // 3 warm-start runs with small.rs open
  const startTimes: number[] = [];
  let smallKey = { medianMs: 0, p95Ms: 0 };
  let idleRamMb = 0;
  let idleProcesses = 0;
  let idleCpuPct = 0;

  for (let run = 0; run < 3; run += 1) {
    const app = await starter([ws.folder, ws.smallFile], "compute_0");
    startTimes.push(app.readyMs);
    console.log(`  run ${run + 1} start+small.rs: ${app.readyMs} ms`);
    if (run === 2) {
      await wait(3000);
      smallKey = await measureKeyLatency(app.page, 40);
      // Settle cleanly after typing before measuring idle RAM + 5s idle CPU
      await wait(5000);
      const before = processTreeStats(app.child.pid!);
      await wait(5000);
      const after = processTreeStats(app.child.pid!);
      idleRamMb = after.privateRamMb;
      idleProcesses = after.processes;
      idleCpuPct = Math.round(((after.cpuMs - before.cpuMs) / 5000) * 100 * 10) / 10;
    }
    await app.close();
  }

  // Large 100 MB log file test (fresh window opening large.log directly)
  const largeApp = await starter([ws.folder, ws.largeFile], "request");
  const largeOpenMs = largeApp.readyMs;
  await wait(1500);
  const largeKey = await measureKeyLatency(largeApp.page, 40);
  await wait(1500);
  const largeRamMb = processTreeStats(largeApp.child.pid!).privateRamMb;
  await largeApp.close();

  const summary = {
    name,
    warmStartMedianMs: median(startTimes),
    warmStartRunsMs: startTimes,
    smallKeyMedianMs: smallKey.medianMs,
    smallKeyP95Ms: smallKey.p95Ms,
    idleRamMb,
    idleProcesses,
    idleCpuPct,
    largeFileOpenMs: largeOpenMs,
    largeKeyMedianMs: largeKey.medianMs,
    largeKeyP95Ms: largeKey.p95Ms,
    largeRamMb,
  };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const ws = makeWorkspace();
  const marrowData = mkdtempSync(join(tmpdir(), "marrow-bench-mdata-"));
  const vscodeData = mkdtempSync(join(tmpdir(), "marrow-bench-vdata-"));
  const vscodeExt = mkdtempSync(join(tmpdir(), "marrow-bench-vext-"));

  // Pre-seed VS Code settings to keep notifications/telemetry/startup editor quiet
  mkdirSync(join(vscodeData, "User"), { recursive: true });
  writeFileSync(
    join(vscodeData, "User/settings.json"),
    JSON.stringify(
      {
        "workbench.startupEditor": "none",
        "telemetry.telemetryLevel": "off",
        "update.mode": "none",
        "security.workspace.trust.enabled": false,
      },
      null,
      2,
    ),
  );

  // Pre-seed Marrow window placement identically
  writeFileSync(
    join(marrowData, "windows.json"),
    JSON.stringify([
      { folder: ws.folder, place: { x: 80, y: 60, width: 1280, height: 820, maximized: false } },
    ]),
  );

  try {
    console.log(`Workspace ready: small.rs (500 lines), large.log (${ws.largeMb} MB)`);
    const marrow = await benchApp("Marrow", (args, txt) => startMarrow(marrowData, args, txt), ws);
    const vscode = await benchApp(
      "VS Code",
      (args, txt) => startVsCode(vscodeData, vscodeExt, args, txt),
      ws,
    );

    const out = { largeMb: ws.largeMb, marrow, vscode };
    console.log("\n=== FINAL COMPARISON ===");
    console.log(JSON.stringify(out, null, 2));
    if (process.env["BENCH_OUT"]) {
      writeFileSync(process.env["BENCH_OUT"], JSON.stringify(out, null, 2));
    }
  } finally {
    for (const dir of [ws.folder, marrowData, vscodeData, vscodeExt]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows WebView2/Electron occasionally holds a lock briefly after kill
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
