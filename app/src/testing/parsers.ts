import { join } from "../utils/paths";
import type { TestCase, TestStatus } from "./types";

interface VitestAssertion {
  fullName?: string;
  title?: string;
  status?: string;
  duration?: number;
  failureMessages?: string[];
  location?: { line?: number; column?: number };
}

interface VitestFileResult {
  name?: string;
  assertionResults?: VitestAssertion[];
}

interface VitestJsonReport {
  testResults?: VitestFileResult[];
}

function mapStatus(raw: string | undefined): TestStatus {
  switch (raw?.toLowerCase()) {
    case "passed":
    case "pass":
    case "ok":
      return "passed";
    case "failed":
    case "fail":
      return "failed";
    case "pending":
    case "skipped":
    case "skip":
    case "todo":
    case "ignored":
      return "skipped";
    default:
      return "idle";
  }
}

/** Parses `vitest run --reporter=json` output, tolerating leading/trailing non-JSON log lines. */
export function parseVitestJson(stdout: string, cwd: string): TestCase[] {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return [];
  let report: VitestJsonReport;
  try {
    report = JSON.parse(stdout.slice(start, end + 1)) as VitestJsonReport;
  } catch {
    return [];
  }
  const cases: TestCase[] = [];
  for (const file of report.testResults ?? []) {
    const filePath = file.name
      ? file.name.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file.name)
        ? file.name
        : join(cwd, file.name)
      : undefined;
    for (const item of file.assertionResults ?? []) {
      const name = item.fullName?.trim() || item.title?.trim() || "Unnamed test";
      const message = item.failureMessages?.filter(Boolean).join("\n\n").trim();
      cases.push({
        id: `vitest:${filePath ?? ""}:${name}`,
        name,
        file: filePath,
        line: item.location?.line,
        status: mapStatus(item.status),
        durationMs: typeof item.duration === "number" ? Math.round(item.duration) : undefined,
        message: message || undefined,
      });
    }
  }
  return cases;
}

/** Parses `cargo test` stdout/stderr including failure messages and panic source locations. */
export function parseCargoTestOutput(stdout: string, stderr: string, cwd: string): TestCase[] {
  const cases: TestCase[] = [];
  const byName = new Map<string, TestCase>();
  const linePattern = /^test\s+(\S+)\s+\.\.\.\s+(ok|FAILED|ignored)(?:\s|$)/;

  for (const raw of stdout.split(/\r?\n/)) {
    const match = linePattern.exec(raw.trim());
    if (!match) continue;
    const name = match[1]!;
    const status = mapStatus(match[2]);
    const entry: TestCase = {
      id: `cargo:${name}`,
      name,
      status,
    };
    cases.push(entry);
    byName.set(name, entry);
  }

  // Extract failure blocks: `---- <name> stdout ----`
  const blockPattern = /^----\s+(\S+)\s+stdout\s+----$/gm;
  const matches = [...stdout.matchAll(blockPattern)];
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i]!;
    const name = current[1]!;
    const bodyStart = (current.index ?? 0) + current[0].length;
    const bodyEnd =
      i + 1 < matches.length
        ? (matches[i + 1]!.index ?? stdout.length)
        : stdout.indexOf("\nfailures:", bodyStart);
    const body = stdout
      .slice(bodyStart, bodyEnd === -1 ? stdout.length : bodyEnd)
      .trim();
    const target = byName.get(name);
    if (target && body) {
      target.message = body;
      const panicLoc = /panicked at ([^:\r\n]+):(\d+):(\d+)/.exec(body);
      if (panicLoc) {
        const rel = panicLoc[1]!.replace(/\\/g, "/");
        target.file =
          rel.startsWith("/") || /^[A-Za-z]:\//.test(rel) ? rel : join(cwd, rel);
        target.line = Number(panicLoc[2]);
      }
    }
  }

  if (cases.length === 0 && stderr.includes("error[")) {
    cases.push({
      id: "cargo:compile-error",
      name: "Compilation failed",
      status: "failed",
      message: stderr.trim(),
    });
  }
  return cases;
}

/** Parses `pytest -v --tb=short` output. */
export function parsePytestOutput(stdout: string, stderr: string, cwd: string): TestCase[] {
  const cases: TestCase[] = [];
  const linePattern = /^(.+?)::(.+?)\s+(PASSED|FAILED|SKIPPED|XFAIL|XPASS)(?:\s|$)/;

  for (const raw of stdout.split(/\r?\n/)) {
    const match = linePattern.exec(raw.trim());
    if (!match) continue;
    const relFile = match[1]!.trim();
    const testName = match[2]!.trim();
    const rawStatus = match[3]!;
    const status: TestStatus =
      rawStatus === "PASSED" || rawStatus === "XPASS"
        ? "passed"
        : rawStatus === "FAILED"
          ? "failed"
          : "skipped";
    const file =
      relFile.startsWith("/") || /^[A-Za-z]:[\\/]/.test(relFile)
        ? relFile
        : join(cwd, relFile);
    cases.push({
      id: `pytest:${relFile}::${testName}`,
      name: `${relFile}::${testName}`,
      file,
      status,
    });
  }

  if (cases.length === 0 && stderr.trim()) {
    cases.push({
      id: "pytest:error",
      name: "pytest error",
      status: "failed",
      message: stderr.trim(),
    });
  }
  return cases;
}

interface GoTestEvent {
  Action?: string;
  Package?: string;
  Test?: string;
  Elapsed?: number;
  Output?: string;
}

/** Parses `go test -json ./...` NDJSON events. */
export function parseGoTestJson(stdout: string): TestCase[] {
  const byId = new Map<string, { entry: TestCase; logs: string[] }>();

  for (const raw of stdout.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) continue;
    let ev: GoTestEvent;
    try {
      ev = JSON.parse(trimmed) as GoTestEvent;
    } catch {
      continue;
    }
    if (!ev.Test) continue;
    const id = `go:${ev.Package ?? ""}:${ev.Test}`;
    let record = byId.get(id);
    if (!record) {
      record = {
        entry: {
          id,
          name: ev.Package ? `${ev.Package}/${ev.Test}` : ev.Test,
          status: "running",
        },
        logs: [],
      };
      byId.set(id, record);
    }
    if (ev.Action === "output" && ev.Output) {
      record.logs.push(ev.Output);
    } else if (ev.Action === "pass" || ev.Action === "fail" || ev.Action === "skip") {
      record.entry.status = mapStatus(ev.Action);
      if (typeof ev.Elapsed === "number") {
        record.entry.durationMs = Math.round(ev.Elapsed * 1000);
      }
      if (ev.Action === "fail" && record.logs.length > 0) {
        record.entry.message = record.logs.join("").trim();
      }
    }
  }

  return [...byId.values()].map((r) => r.entry);
}
