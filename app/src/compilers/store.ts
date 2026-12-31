/**
 * Automatic compiler, language server, and formatter detection and single-approval installation.
 */
import { create } from "zustand";

import {
  type CompilerVersionInfo,
  host,
  type InstallItem,
  type InstallProgress,
  messageOf,
  nextId,
  type ProjectToolchainReport,
} from "../host/bridge";
import { restartServers } from "../languages/servers";
import { inform, notify } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { useShell } from "../stores/shell";

export interface StepProgress {
  tool: string;
  stage: string;
  percent: number;
  detail: string;
}

export interface SmokeResult {
  language: string;
  passed: boolean;
  output: string;
}

interface CompilersState {
  report: ProjectToolchainReport | null;
  detecting: boolean;
  selectedIds: string[];
  installing: boolean;
  installRunId: number | null;
  steps: Record<string, StepProgress>;
  smokeResults: SmokeResult[];
  lastSummary: string | null;
}

export const useCompilers = create<CompilersState>()(() => ({
  report: null,
  detecting: false,
  selectedIds: [],
  installing: false,
  installRunId: null,
  steps: {},
  smokeResults: [],
  lastSummary: null,
}));

/** Inspects the currently open project and offers one-click setup if required tools are missing. */
export async function detectProjectCompilers(notifyIfMissing = false) {
  const root = projectRoot();
  if (!root) {
    useCompilers.setState({ report: null, selectedIds: [] });
    return null;
  }
  useCompilers.setState({ detecting: true });
  try {
    const report = await host.compilerDetect(root);
    useCompilers.setState({
      report,
      selectedIds: report.installPlan.map((item) => item.id),
    });
    if (notifyIfMissing && report.installPlan.length > 0) {
      const langs = report.detected
        .filter((d) => d.missingItems.length > 0)
        .map((d) => d.name)
        .join(", ");
      inform(
        `Missing tools for ${langs} (${report.installPlan.length} item${report.installPlan.length === 1 ? "" : "s"}, ~${report.totalEstimatedMb}  MB).`,
        {
          actions: [
            {
              label: "Review setup",
              run: () => useShell.getState().showView("compilers"),
            },
          ],
        },
      );
    }
    return report;
  } catch (error) {
    notify(`Toolchain detection failed: ${messageOf(error)}`);
    return null;
  } finally {
    useCompilers.setState({ detecting: false });
  }
}

export function installedCompilerVersions(): CompilerVersionInfo[] {
  const { report } = useCompilers.getState();
  if (!report) return [];
  return report.detected
    .filter((d) => d.compiler.installed && d.compiler.installedVersion !== null)
    .map((d) => ({
      language: d.id,
      tool: d.compiler.name,
      version: d.compiler.installedVersion ?? "unknown",
    }));
}

export function toggleInstallSelection(id: string) {
  useCompilers.setState(({ selectedIds }) => ({
    selectedIds: selectedIds.includes(id)
      ? selectedIds.filter((item) => item !== id)
      : [...selectedIds, id],
  }));
}

/** Installs all approved items from a single user click, with progress, cancellation & smoke test. */
export async function approveAndInstallToolchains() {
  const { report, selectedIds, installing } = useCompilers.getState();
  if (!report || installing) return;
  const items: InstallItem[] = report.installPlan.filter((item) => selectedIds.includes(item.id));
  if (items.length === 0) return;

  const runId = nextId();
  useCompilers.setState({
    installing: true,
    installRunId: runId,
    steps: {},
    smokeResults: [],
    lastSummary: null,
  });

  const onProgress = (ev: InstallProgress) => {
    switch (ev.event) {
      case "step":
        useCompilers.setState((state) => ({
          steps: {
            ...state.steps,
            [ev.itemId]: {
              tool: ev.tool,
              stage: ev.stage,
              percent: ev.percent,
              detail: ev.detail,
            },
          },
        }));
        break;
      case "smokeTest":
        useCompilers.setState((state) => ({
          smokeResults: [
            ...state.smokeResults,
            { language: ev.language, passed: ev.passed, output: ev.output },
          ],
        }));
        break;
      case "completed": {
        const msg = ev.cancelled
          ? "Installation cancelled. Partial files were cleaned up."
          : ev.failed.length > 0
            ? `Installed ${ev.installed.length}, failed ${ev.failed.length}: ${ev.failed.join("; ")}`
            : `Installed ${ev.installed.length} tool${ev.installed.length === 1 ? "" : "s"}.`;
        useCompilers.setState({
          installing: false,
          installRunId: null,
          lastSummary: msg,
        });
        if (ev.failed.length > 0) notify(msg);
        else inform(msg);
        void detectProjectCompilers(false);
        if (ev.installed.length > 0) void restartServers();
        break;
      }
      case "started":
        break;
    }
  };

  try {
    await host.compilerInstall(runId, items, onProgress);
  } catch (error) {
    useCompilers.setState({ installing: false, installRunId: null });
    notify(`Installation failed: ${messageOf(error)}`);
  }
}

export function cancelToolchainInstall() {
  const { installRunId } = useCompilers.getState();
  if (installRunId !== null) {
    void host.compilerCancelInstall(installRunId);
  }
}

export async function runSmokeTestForLanguage(language: string) {
  const [passed, output] = await host.compilerSmokeTest(language);
  useCompilers.setState((state) => ({
    smokeResults: [
      ...state.smokeResults.filter((s) => s.language !== language),
      { language, passed, output },
    ],
  }));
}
