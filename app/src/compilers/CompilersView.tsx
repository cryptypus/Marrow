import {
  CheckCircle2,
  Download,
  LoaderCircle,
  Play,
  RefreshCw,
  Square,
  Wrench,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../components/IconButton";
import type { ViewProps } from "../components/Sidebar";
import { run } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import {
  approveAndInstallToolchains,
  cancelToolchainInstall,
  detectProjectCompilers,
  runSmokeTestForLanguage,
  toggleInstallSelection,
  useCompilers,
} from "./store";

export function CompilersView({ tools }: ViewProps) {
  const { report, detecting, selectedIds, installing, steps, smokeResults, lastSummary } =
    useCompilers();
  const [testingLang, setTestingLang] = useState<string | null>(null);
  const root = projectRoot();

  useEffect(() => {
    if (root && !report) void detectProjectCompilers(false);
  }, [root, report]);

  if (!root) {
    return (
      <p className="px-4 pt-2 text-xs text-secondary">
        Open a project folder to detect required compilers, language servers, and formatters.
      </p>
    );
  }

  const chosenItems = (report?.installPlan ?? []).filter((item) => selectedIds.includes(item.id));
  const chosenMb = chosenItems.reduce((sum, item) => sum + item.estimatedSizeMb, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4">
      {tools &&
        createPortal(
          <IconButton
            label="Re-scan project toolchains"
            icon={RefreshCw}
            disabled={detecting || installing}
            onClick={() => run(() => detectProjectCompilers(false))}
          />,
          tools,
        )}

      {detecting && <p className="text-xs text-secondary">Inspecting project files…</p>}

      {report && report.detected.length === 0 && (
        <p className="text-xs text-secondary">No known languages found</p>
      )}

      {/* Detected Languages */}
      {report && report.detected.length > 0 && (
        <section className="mb-3 space-y-2">
          <h3 className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
            Detected in project
          </h3>
          {report.detected.map((lang) => {
            const smoke = smokeResults.find((s) => s.language === lang.id);
            return (
              <div
                key={lang.id}
                className="space-y-1.5 rounded-[3px] border border-border p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Wrench size={12} className="text-accent" />
                    <span>{lang.name}</span>
                  </div>
                  <button
                    type="button"
                    disabled={testingLang === lang.id}
                    className="button flex h-6 items-center gap-1 px-2 text-[11px]"
                    onClick={() => {
                      setTestingLang(lang.id);
                      run(async () => {
                        try {
                          await runSmokeTestForLanguage(lang.id);
                        } finally {
                          setTestingLang((cur) => (cur === lang.id ? null : cur));
                        }
                      });
                    }}
                  >
                    {testingLang === lang.id ? (
                      <LoaderCircle size={11} className="motion-safe:animate-spin" />
                    ) : (
                      <Play size={11} />
                    )}
                    {testingLang === lang.id ? "Testing…" : "Test"}
                  </button>
                </div>
                <div className="text-[11px] text-secondary">
                  From <code className="data">{lang.markerFile}</code>
                  {lang.wantedVersion && (
                    <>
                      {" "}
                      · wants <code className="data">{lang.wantedVersion}</code>
                      {lang.versionSource ? ` (${lang.versionSource})` : ""}
                    </>
                  )}
                </div>
                <div className="space-y-0.5 text-[11px]">
                  {[
                    lang.compiler,
                    lang.languageServer,
                    lang.formatter,
                    ...(lang.debugger ? [lang.debugger] : []),
                  ].map((tool) => (
                    <div key={`${lang.id}-${tool.role}`} className="flex items-center gap-1.5">
                      {tool.installed ? (
                        <CheckCircle2 size={11} className="flex-none text-added" />
                      ) : (
                        <XCircle size={11} className="flex-none text-medium" />
                      )}
                      <span className="text-secondary">
                        {tool.role === "compiler"
                          ? "Compiler"
                          : tool.role === "languageServer"
                            ? "LSP"
                            : tool.role === "debugger"
                              ? "Debugger"
                              : "Formatter"}
                        :
                      </span>
                      <span className="truncate font-medium">{tool.name}</span>
                      {tool.installedVersion && (
                        <span className="data ml-auto text-[10px] text-secondary">
                          {tool.installedVersion}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
                {smoke && (
                  <div
                    className={`rounded-[3px] border px-2 py-1 text-[11px] ${
                      smoke.passed
                        ? "border-added/50 text-added"
                        : "border-critical/50 text-critical"
                    }`}
                  >
                    Smoke test {smoke.passed ? "passed" : "failed"}: {smoke.output}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* Single-Approval Installation Plan */}
      {report && report.installPlan.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
            Missing tools ({report.installPlan.length})
          </h3>
          <p className="text-[11px] text-secondary">Installed for your user only.</p>
          <div className="space-y-1.5">
            {report.installPlan.map((item) => {
              const checked = selectedIds.includes(item.id);
              const progress = steps[item.id];
              return (
                <label
                  key={item.id}
                  className="block space-y-1 rounded-[3px] border border-border p-2 text-xs"
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      disabled={installing}
                      checked={checked}
                      onChange={() => toggleInstallSelection(item.id)}
                    />
                    <span className="font-semibold">{item.tool}</span>
                    <span className="data text-[11px] text-secondary">{item.version}</span>
                    <span className="ml-auto text-[11px] text-secondary">
                      ~{item.estimatedSizeMb} MB
                    </span>
                  </div>
                  <div className="text-[11px] text-secondary">Source: {item.sourceLabel}</div>
                  <div className="data truncate text-[10px] text-secondary" title={item.installDir}>
                    Location: {item.installDir}
                  </div>
                  {progress && (
                    <div className="space-y-0.5 pt-1">
                      <div className="h-1 w-full overflow-hidden rounded-full bg-hover">
                        <div
                          className={`h-full ${
                            progress.stage === "failed"
                              ? "bg-critical"
                              : progress.stage === "done"
                                ? "bg-added"
                                : "bg-accent"
                          }`}
                          style={{ width: `${progress.percent}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-secondary">{progress.detail}</div>
                    </div>
                  )}
                </label>
              );
            })}
          </div>
          {!installing ? (
            <button
              type="button"
              disabled={chosenItems.length === 0}
              className="button button-primary flex w-full items-center justify-center gap-1.5"
              onClick={() => run(approveAndInstallToolchains)}
            >
              <Download size={13} />
              Approve and install ({chosenItems.length}, ~{chosenMb} MB)
            </button>
          ) : (
            <button
              type="button"
              className="button flex w-full items-center justify-center gap-1.5 text-critical"
              onClick={cancelToolchainInstall}
            >
              <Square size={12} />
              Cancel installation
            </button>
          )}
        </section>
      )}

      {lastSummary && (
        <p className="mt-3 rounded-[3px] border border-border p-2 text-xs text-secondary">
          {lastSummary}
        </p>
      )}
    </div>
  );
}
