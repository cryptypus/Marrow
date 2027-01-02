import { create } from "zustand";

import { executeCommand } from "../commands/registry";
import { activePath } from "../stores/editors";
import { inform, notify } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { isInside } from "../utils/paths";
import { detectTestSuites, executeTestSuite } from "./adapters";
import type { TestCase, TestSuite } from "./types";

interface TestingState {
  suites: TestSuite[];
  discovering: boolean;
  running: boolean;
  selectedCaseId: string | null;
  lastRunAt: number | null;
}

export const useTesting = create<TestingState>()(() => ({
  suites: [],
  discovering: false,
  running: false,
  selectedCaseId: null,
  lastRunAt: null,
}));

export async function discoverTests(): Promise<TestSuite[]> {
  const root = projectRoot();
  if (!root) {
    useTesting.setState({ suites: [], selectedCaseId: null });
    return [];
  }
  useTesting.setState({ discovering: true });
  try {
    const discovered = await detectTestSuites(root);
    const prevById = new Map(useTesting.getState().suites.map((s) => [s.id, s]));
    const merged = discovered.map((suite) => {
      const prev = prevById.get(suite.id);
      return prev
        ? {
            ...suite,
            cases: prev.cases,
            status: prev.status,
            durationMs: prev.durationMs,
            output: prev.output,
            error: prev.error,
          }
        : suite;
    });
    useTesting.setState({ suites: merged });
    return merged;
  } finally {
    useTesting.setState({ discovering: false });
  }
}

export async function runSuite(suiteId: string, filterFile?: string): Promise<void> {
  const suite = useTesting.getState().suites.find((s) => s.id === suiteId);
  if (!suite) return;
  useTesting.setState((state) => ({
    running: true,
    suites: state.suites.map((s) =>
      s.id === suiteId ? { ...s, status: "running", error: undefined } : s,
    ),
  }));
  try {
    const outcome = await executeTestSuite(suite, filterFile);
    useTesting.setState((state) => ({
      lastRunAt: Date.now(),
      suites: state.suites.map((s) =>
        s.id === suiteId
          ? {
              ...s,
              cases: outcome.cases,
              status: outcome.status,
              durationMs: outcome.durationMs,
              output: outcome.output,
              error: outcome.error,
            }
          : s,
      ),
    }));
  } finally {
    const stillRunning = useTesting.getState().suites.some((s) => s.status === "running");
    useTesting.setState({ running: stillRunning });
  }
}

export async function runAllTests(): Promise<void> {
  let { suites } = useTesting.getState();
  if (suites.length === 0) {
    suites = await discoverTests();
  }
  if (suites.length === 0) {
    inform("No supported test frameworks found in this project.");
    return;
  }
  for (const suite of suites) {
    await runSuite(suite.id);
  }
}

export async function runCurrentFileTests(): Promise<void> {
  const path = activePath();
  if (!path) {
    notify("Open a test file first.");
    return;
  }
  let { suites } = useTesting.getState();
  if (suites.length === 0) {
    suites = await discoverTests();
  }
  const matching = suites.find(
    (s) =>
      isInside(path, s.cwd) &&
      ((s.framework === "vitest" && /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) ||
        (s.framework === "pytest" && /\.py$/.test(path)) ||
        (s.framework === "cargo" && /\.rs$/.test(path)) ||
        (s.framework === "go" && /_test\.go$/.test(path))),
  );
  if (!matching) {
    notify("No matching test suite found for the current file.");
    return;
  }
  await runSuite(matching.id, path);
}

export async function rerunFailedTests(): Promise<void> {
  const failedSuites = useTesting
    .getState()
    .suites.filter((s) => s.status === "failed" || s.cases.some((c) => c.status === "failed"));
  if (failedSuites.length === 0) {
    inform("No failed tests to rerun.");
    return;
  }
  for (const suite of failedSuites) {
    await runSuite(suite.id);
  }
}

export function clearTestResults(): void {
  useTesting.setState((state) => ({
    selectedCaseId: null,
    lastRunAt: null,
    suites: state.suites.map((s) => ({
      ...s,
      status: "idle",
      cases: [],
      durationMs: undefined,
      output: "",
      error: undefined,
    })),
  }));
}

export function selectTestCase(id: string | null): void {
  useTesting.setState({ selectedCaseId: id });
}

export function openTestSource(testCase: TestCase): void {
  if (!testCase.file) return;
  void executeCommand(
    "vscode.open",
    testCase.line !== undefined
      ? { path: testCase.file, line: testCase.line }
      : { path: testCase.file },
  );
}

export function testCounts(suites: TestSuite[]) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const suite of suites) {
    for (const c of suite.cases) {
      if (c.status === "passed") passed++;
      else if (c.status === "failed") failed++;
      else if (c.status === "skipped") skipped++;
    }
  }
  return { passed, failed, skipped, total: passed + failed + skipped };
}
