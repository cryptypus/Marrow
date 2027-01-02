import {
  ChartNoAxesColumn,
  CheckCircle2,
  X,
  ChevronDown,
  ChevronRight,
  Circle,
  Eraser,
  LoaderCircle,
  MinusCircle,
  Play,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { useCoverage } from "./coverageView";
import { IconButton } from "../components/IconButton";
import type { ViewProps } from "../components/Sidebar";
import { run } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import {
  clearTestResults,
  discoverTests,
  openTestSource,
  rerunFailedTests,
  runAllTests,
  runSuite,
  selectTestCase,
  testCounts,
  useTesting,
} from "./store";
import type { TestStatus } from "./types";

function StatusIcon({ status }: { status: TestStatus }) {
  switch (status) {
    case "passed":
      return <CheckCircle2 size={13} className="flex-none text-added" aria-label="Passed" />;
    case "failed":
      return <XCircle size={13} className="flex-none text-critical" aria-label="Failed" />;
    case "skipped":
      return <MinusCircle size={13} className="flex-none text-medium" aria-label="Skipped" />;
    case "running":
      return (
        <LoaderCircle
          size={13}
          className="flex-none text-accent motion-safe:animate-spin"
          aria-label="Running"
        />
      );
    default:
      return <Circle size={13} className="flex-none text-secondary" aria-label="Not run" />;
  }
}

export function TestingView({ tools }: ViewProps) {
  const { suites, discovering, running, selectedCaseId } = useTesting();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const root = projectRoot();
  const coverage = useCoverage((s) => s.report?.summary);

  useEffect(() => {
    const current = useTesting.getState();
    if (root && !current.suites.length && !current.discovering) void discoverTests();
  }, [root]);

  if (!root) {
    return (
      <p className="px-4 pt-2 text-xs text-secondary">
        Open a project folder to discover and run tests.
      </p>
    );
  }

  const counts = testCounts(suites);
  const selectedCase = suites.flatMap((s) => s.cases).find((c) => c.id === selectedCaseId);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {tools &&
        createPortal(
          <>
            <IconButton
              label="Run all tests"
              icon={Play}
              disabled={running || suites.length === 0}
              onClick={() => run(() => runAllTests())}
            />
            <IconButton
              label="Rerun failed tests"
              icon={RotateCcw}
              disabled={running || counts.failed === 0}
              onClick={() => run(() => rerunFailedTests())}
            />
            <IconButton
              label="Refresh tests"
              icon={RefreshCw}
              disabled={discovering || running}
              onClick={() => run(() => discoverTests())}
            />
            <IconButton
              label="Open LCOV Report"
              icon={ChartNoAxesColumn}
              onClick={() => runCommand("testing.loadCoverage")}
            />
            <IconButton
              label="Clear test results"
              icon={Eraser}
              disabled={running || counts.total === 0}
              onClick={() => clearTestResults()}
            />
          </>,
          tools,
        )}

      {coverage && (
        <div className="flex items-center gap-2 border-b border-border px-3 py-1 text-xs">
          <span className="flex-1">
            Lines {coverage.linesHit}/{coverage.linesFound} ({coverage.linePercent}%)
            {coverage.branchesFound > 0 && ` · Branches ${coverage.branchPercent}%`}
          </span>
          <IconButton
            label="Clear Test Coverage"
            icon={X}
            onClick={() => runCommand("testing.clearCoverage")}
          />
        </div>
      )}
      {counts.total > 0 && (
        <div className="flex flex-none items-center gap-3 border-b border-border px-3 py-1.5 text-[11px] text-secondary">
          <span className="text-added">{counts.passed} passed</span>
          <span className={counts.failed > 0 ? "font-semibold text-critical" : ""}>
            {counts.failed} failed
          </span>
          {counts.skipped > 0 && <span className="text-medium">{counts.skipped} skipped</span>}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {discovering && <p className="px-2 text-xs text-secondary">Looking for test suites…</p>}

        {!discovering && suites.length === 0 && (
          <p className="px-2 text-xs text-secondary">
            No supported test suites found (Vitest, Cargo, pytest, or Go).
          </p>
        )}

        <div className="space-y-1.5">
          {suites.map((suite) => {
            const isCollapsed = collapsed[suite.id] ?? false;
            return (
              <div key={suite.id} className="rounded-[3px] border border-border">
                <div className="flex items-center gap-1 px-2 py-1 text-xs">
                  <button
                    type="button"
                    aria-label={isCollapsed ? `Expand ${suite.label}` : `Collapse ${suite.label}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    onClick={() => setCollapsed((cur) => ({ ...cur, [suite.id]: !isCollapsed }))}
                  >
                    {isCollapsed ? (
                      <ChevronRight size={13} className="flex-none text-secondary" />
                    ) : (
                      <ChevronDown size={13} className="flex-none text-secondary" />
                    )}
                    <StatusIcon status={suite.status} />
                    <span className="truncate font-semibold">{suite.label}</span>
                    {suite.durationMs !== undefined && (
                      <span className="data ml-auto flex-none text-[10px] text-secondary">
                        {suite.durationMs} ms
                      </span>
                    )}
                  </button>
                  <IconButton
                    label={`Run ${suite.label}`}
                    icon={Play}
                    disabled={suite.status === "running"}
                    onClick={() => run(() => runSuite(suite.id))}
                  />
                </div>

                {!isCollapsed && (
                  <div className="border-t border-border px-1 py-1">
                    {suite.error && (
                      <p className="px-2 py-1 text-[11px] text-critical">{suite.error}</p>
                    )}
                    {suite.cases.length === 0 && !suite.error && (
                      <p className="px-2 py-1 text-[11px] text-secondary">
                        {suite.status === "running"
                          ? "Running tests…"
                          : "Run this suite to view test cases."}
                      </p>
                    )}
                    {suite.cases.map((testCase) => {
                      const selected = testCase.id === selectedCaseId;
                      return (
                        <button
                          key={testCase.id}
                          type="button"
                          className={`flex w-full items-center gap-1.5 rounded-[3px] px-2 py-0.5 text-left text-xs ${
                            selected ? "bg-active text-primary" : "hover:bg-hover"
                          }`}
                          onClick={() => {
                            selectTestCase(testCase.id);
                            if (testCase.file) openTestSource(testCase);
                          }}
                        >
                          <StatusIcon status={testCase.status} />
                          <span className="min-w-0 flex-1 truncate">{testCase.name}</span>
                          {testCase.durationMs !== undefined && (
                            <span className="data flex-none text-[10px] text-secondary">
                              {testCase.durationMs}ms
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {selectedCase?.message && (
        <div className="max-h-44 flex-none overflow-auto border-t border-border bg-panel p-2">
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold">
            <span className="truncate">{selectedCase.name}</span>
            {selectedCase.file && (
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => openTestSource(selectedCase)}
              >
                Open source
              </button>
            )}
          </div>
          <pre className="data whitespace-pre-wrap text-[11px] text-critical">
            {selectedCase.message}
          </pre>
        </div>
      )}
    </div>
  );
}
