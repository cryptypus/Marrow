import { useCallback, useEffect, useRef, useState } from "react";

import { runCommand } from "../commands/registry";
import { codeFont } from "../editors/options";
import { SETTINGS, type Settings } from "../settings/schema";
import { useEditors } from "../stores/editors";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { finishWelcome } from "../stores/session";
import { changeSetting, useSetting, useSettings } from "../stores/settings";
import { AYU } from "../themes/ayu";
import { useUpdates } from "../updates/store";
import { Terrain, type TerrainHandle } from "./Terrain";
import "./onboarding.css";

const FONTS = [
  "",
  "Cascadia Code",
  "Consolas",
  "Menlo",
  "SF Mono",
  "Fira Code",
  "DejaVu Sans Mono",
];

/** Fonts that are installed. A font that is not would silently look like another. */
function installed(name: string): boolean {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return false;
  const width = (font: string) => {
    canvas.font = `40px ${font}`;
    return canvas.measureText("mmmmiiiiWW0Oil").width;
  };
  return ["monospace", "serif"].every((other) => width(`"${name}", ${other}`) !== width(other));
}

interface SyntaxColors {
  keyword: string;
  func: string;
  string: string;
  operator: string;
  comment: string;
}

function syntaxForTheme(theme: Settings["workbench.colorTheme"]): SyntaxColors {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark"
      : theme;
  if (resolved === "dark" || resolved === "mirage" || resolved === "light") {
    return AYU[resolved].syntax;
  }
  if (resolved === "high-contrast-light") {
    return {
      keyword: "#0000ff",
      func: "#795e26",
      string: "#a31515",
      operator: "#000000",
      comment: "#008000",
    };
  }
  return {
    keyword: "#569cd6",
    func: "#dcdcaa",
    string: "#ce9178",
    operator: "#d4d4d4",
    comment: "#7ca668",
  };
}

function MarrowMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="3" y="2" width="10" height="12" fill="#f2ebe6" />
      <rect x="2" y="3" width="12" height="10" fill="#f2ebe6" />
      <rect x="5" y="4" width="6" height="8" fill="#592f40" />
      <rect x="4" y="5" width="8" height="6" fill="#592f40" />
      <rect x="6" y="6" width="4" height="4" fill="#f29a82" />
    </svg>
  );
}

const LAST_STEP = 2;

/** Animated first-run onboarding: theme & font, shortcuts & AI, and update checks. */
export function SetUp() {
  const settings = useSettings((state) => state.values);
  const version = useProject((state) => state.boot?.version ?? "");
  const theme = useSetting("workbench.colorTheme");
  const font = useSetting("editor.fontFamily");
  const size = useSetting("editor.fontSize");
  const keymap = useSetting("marrow.keymap");
  const aiEnabled = useSetting("ai.enabled");
  const updateMode = useSetting("marrow.updates.mode");
  const checkOnStartup = useSetting("marrow.updates.checkOnStartup");
  const updates = useUpdates();

  const [fonts] = useState(() => FONTS.filter((f) => f === "" || installed(f)));
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [introState, setIntroState] = useState<"showing" | "leaving" | "gone">(() =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "gone" : "showing",
  );
  const [exiting, setExiting] = useState(false);
  const [done, setDone] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const terrainRef = useRef<TerrainHandle>(null);

  const dismissIntro = useCallback(() => {
    setIntroState((current) => (current === "showing" ? "leaving" : current));
  }, []);

  useEffect(() => {
    if (introState === "showing") {
      const id = setTimeout(dismissIntro, 1550);
      return () => clearTimeout(id);
    }
    if (introState === "leaving") {
      const id = setTimeout(() => setIntroState("gone"), 340);
      return () => clearTimeout(id);
    }
  }, [introState, dismissIntro]);

  const go = useCallback((next: number) => {
    setStep((prev) => {
      const clamped = Math.max(0, Math.min(LAST_STEP, next));
      setDirection(clamped < prev ? "back" : "forward");
      return clamped;
    });
  }, []);

  const finish = useCallback(() => {
    if (exiting) return;
    setExiting(true);
    const complete = () =>
      run(async () => {
        await finishWelcome();
        const editors = useEditors.getState();
        editors.open({ type: "welcome" });
        editors.close({ type: "setup" });
      });
    const terrain = terrainRef.current;
    if (!terrain) {
      complete();
      return;
    }
    terrain.startExit(
      () => {
        setDone(true);
        void finishWelcome();
        useEditors.getState().open({ type: "welcome" });
      },
      () => {
        useEditors.getState().close({ type: "setup" });
      },
    );
  }, [exiting]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (exiting) return;
      const target = event.target as HTMLElement | null;
      const inField =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (inField) return;
      // Only handle keys when focus is inside the onboarding view or on the document body.
      const inside = target === document.body || (target !== null && rootRef.current?.contains(target));
      if (!inside) return;
      if (introState !== "gone") {
        if (event.key === "Enter" || event.key === " " || event.key === "Escape") {
          event.preventDefault();
          dismissIntro();
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (step === LAST_STEP) finish();
        else go(step + 1);
      } else if (event.key === "Escape" && step > 0) {
        event.preventDefault();
        go(step - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exiting, introState, step, dismissIntro, finish, go]);

  const syntax = syntaxForTheme(theme);

  const updateStatusText = (() => {
    if (updates.status === "checking") return "Checking…";
    if (updates.status === "downloading") return "Preparing update…";
    if (updates.status === "ready") return "Restart to update";
    if (updates.status === "restarting") return "Restarting…";
    if (updates.status === "available" && updates.result) {
      return `v${updates.result.latestVersion} available`;
    }
    if (updates.status === "upToDate") return "Up to date";
    if (updates.status === "error") return updates.error ?? "Check failed";
    return version ? `v${version}` : "Ready";
  })();

  const dotClass =
    updates.status === "checking" || updates.status === "downloading"
      ? "bg-accent marrow-ob-pulse"
      : updates.status === "upToDate" || updates.status === "available" || updates.status === "ready"
        ? "bg-added"
        : updates.status === "error"
          ? "bg-critical"
          : "bg-secondary";

  return (
    <div ref={rootRef} className={`marrow-onboarding${done ? " done" : ""}`}>
      <Terrain ref={terrainRef} zooming={exiting} />

      {introState !== "gone" && (
        // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- keyboard handled at window level
        <div
          className={`marrow-intro${introState === "leaving" ? " leaving" : ""}`}
          onClick={dismissIntro}
          title="Click to continue"
        >
          <MarrowMark className="marrow-intro-mark" />
          <h2 className="marrow-intro-title">Welcome to Marrow</h2>
        </div>
      )}

      <main className="marrow-ob-stage">
        <section
          aria-label="Set up Marrow"
          className={`marrow-ob-card${introState === "gone" && !exiting ? " visible" : ""}${exiting ? " exiting" : ""}`}
        >
          <header className="flex h-11 items-center justify-between border-b border-border px-4">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold">
              <MarrowMark className="size-4" />
              <span>Marrow</span>
            </div>
            <div className="flex gap-1.5" role="tablist" aria-label="Setup steps">
              {[0, 1, 2].map((index) => (
                <button
                  key={index}
                  type="button"
                  role="tab"
                  aria-selected={step === index}
                  aria-label={
                    index === 0 ? "Appearance" : index === 1 ? "Shortcuts and AI" : "Updates"
                  }
                  onClick={() => go(index)}
                  className={`h-[3px] cursor-pointer rounded-[1px] border-0 p-0 transition-all duration-200 ${
                    step === index
                      ? "w-7 bg-accent"
                      : index < step
                        ? "w-4 bg-accent/50"
                        : "w-4 bg-border"
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={finish}
              className="rounded-[3px] px-1.5 py-0.5 text-xs text-secondary hover:bg-hover hover:text-primary"
            >
              Skip
            </button>
          </header>

          <div className="flex min-h-[296px] flex-col px-[18px] pt-5 pb-[18px]">
            {step === 0 && (
              <div
                key="step-0"
                className={`marrow-ob-panel${direction === "back" ? " back" : ""}`}
              >
                <h1 className="m-0 text-[16.5px] font-semibold tracking-[-0.015em]">
                  Choose your theme and editor font.
                </h1>
                <div>
                  <div className="mb-1.5 text-xs font-semibold text-secondary">Theme</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Object.entries(SETTINGS["workbench.colorTheme"].options).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={theme === id}
                        onClick={() =>
                          void changeSetting(
                            "workbench.colorTheme",
                            id as Settings["workbench.colorTheme"],
                          )
                        }
                        className={`inline-flex h-[27px] items-center rounded-[3px] border px-2.5 text-[12.5px] transition-colors ${
                          theme === id
                            ? "border-accent bg-accent font-semibold text-on-accent"
                            : "border-border bg-panel text-primary hover:bg-hover"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-semibold text-secondary">Code font</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {fonts.map((name) => {
                      const value = name && `"${name}"`;
                      const active = font === value;
                      return (
                        <button
                          key={name || "default"}
                          type="button"
                          aria-pressed={active}
                          onClick={() => void changeSetting("editor.fontFamily", value)}
                          className={`inline-flex h-[27px] items-center rounded-[3px] border px-2.5 text-[12.5px] transition-colors ${
                            active
                              ? "border-accent bg-accent font-semibold text-on-accent"
                              : "border-border bg-panel text-primary hover:bg-hover"
                          }`}
                        >
                          {name || "JetBrains Mono"}
                        </button>
                      );
                    })}
                    <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-secondary">
                      Size
                      <input
                        type="number"
                        min={8}
                        max={32}
                        value={size}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (next >= 6 && next <= 60) void changeSetting("editor.fontSize", next);
                        }}
                        className="h-[27px] w-[54px] rounded-[3px] border border-border bg-panel px-2 font-mono text-xs text-primary"
                      />
                    </label>
                  </div>
                </div>
                <pre
                  className="m-0 overflow-hidden rounded-[3px] border border-border bg-editor px-3 py-2.5 leading-normal text-primary transition-colors"
                  style={{ fontFamily: codeFont(settings), fontSize: size }}
                >
                  <span style={{ color: syntax.keyword }}>fn</span>{" "}
                  <span style={{ color: syntax.func }}>main</span>
                  <span style={{ color: syntax.operator }}>()</span>{" "}
                  <span style={{ color: syntax.operator }}>{"{"}</span>
                  {"\n    "}
                  <span style={{ color: syntax.keyword }}>let</span> words{" "}
                  <span style={{ color: syntax.operator }}>=</span>{" "}
                  <span style={{ color: syntax.operator }}>[</span>
                  <span style={{ color: syntax.string }}>&quot;bone&quot;</span>
                  <span style={{ color: syntax.operator }}>,</span>{" "}
                  <span style={{ color: syntax.string }}>&quot;marrow&quot;</span>
                  <span style={{ color: syntax.operator }}>];</span>
                  {"\n    "}
                  <span style={{ color: syntax.keyword }}>for</span>{" "}
                  <span style={{ color: syntax.operator }}>(</span>i
                  <span style={{ color: syntax.operator }}>,</span> w
                  <span style={{ color: syntax.operator }}>)</span>{" "}
                  <span style={{ color: syntax.keyword }}>in</span> words
                  <span style={{ color: syntax.operator }}>.</span>
                  <span style={{ color: syntax.func }}>iter</span>
                  <span style={{ color: syntax.operator }}>().</span>
                  <span style={{ color: syntax.func }}>enumerate</span>
                  <span style={{ color: syntax.operator }}>()</span>{" "}
                  <span style={{ color: syntax.operator }}>{"{"}</span>
                  {"\n        "}
                  <span style={{ color: syntax.func }}>println!</span>
                  <span style={{ color: syntax.operator }}>(</span>
                  <span style={{ color: syntax.string }}>&quot;{"{i}: {w}"}&quot;</span>
                  <span style={{ color: syntax.operator }}>);</span>{" "}
                  <span style={{ color: syntax.comment }}>{"// 0O 1lI => !="}</span>
                  {"\n    "}
                  <span style={{ color: syntax.operator }}>{"}"}</span>
                  {"\n"}
                  <span style={{ color: syntax.operator }}>{"}"}</span>
                </pre>
              </div>
            )}

            {step === 1 && (
              <div
                key="step-1"
                className={`marrow-ob-panel${direction === "back" ? " back" : ""}`}
              >
                <h1 className="m-0 text-[16.5px] font-semibold tracking-[-0.015em]">
                  Pick your shortcuts and AI preference.
                </h1>
                <div>
                  <div className="mb-1.5 text-xs font-semibold text-secondary">Shortcuts</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Object.entries(SETTINGS["marrow.keymap"].options).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={keymap === id}
                        onClick={() =>
                          void changeSetting("marrow.keymap", id as Settings["marrow.keymap"])
                        }
                        className={`inline-flex h-[27px] items-center rounded-[3px] border px-2.5 text-[12.5px] transition-colors ${
                          keymap === id
                            ? "border-accent bg-accent font-semibold text-on-accent"
                            : "border-border bg-panel text-primary hover:bg-hover"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-semibold text-secondary">AI</div>
                  <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="AI">
                    <RadioChoice
                      checked={!aiEnabled}
                      label="Off"
                      description="No AI views or network calls."
                      onSelect={() => void changeSetting("ai.enabled", false)}
                    />
                    <RadioChoice
                      checked={aiEnabled}
                      label="On"
                      description="Chat, inline edits, local models and MCP agents."
                      onSelect={() => void changeSetting("ai.enabled", true)}
                    />
                  </div>
                </div>
              </div>
            )}

            {step === 2 && (
              <div
                key="step-2"
                className={`marrow-ob-panel${direction === "back" ? " back" : ""}`}
              >
                <h1 className="m-0 text-[16.5px] font-semibold tracking-[-0.015em]">
                  How should Marrow handle updates?
                </h1>
                <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Updates">
                  <RadioChoice
                    checked={updateMode === "auto"}
                    label="Automatic"
                    description="Download updates in the background and ask when it’s time to restart."
                    onSelect={() => void changeSetting("marrow.updates.mode", "auto")}
                  />
                  <RadioChoice
                    checked={updateMode === "notify"}
                    label="Notify"
                    description="Check in the background, ask before downloading."
                    onSelect={() => void changeSetting("marrow.updates.mode", "notify")}
                  />
                  <RadioChoice
                    checked={updateMode === "manual"}
                    label="Manual"
                    description="Only check when you ask."
                    onSelect={() => void changeSetting("marrow.updates.mode", "manual")}
                  />
                </div>
                <div
                  className={`flex items-center justify-between gap-3 rounded-[3px] border border-border bg-panel px-2.5 py-2 text-[12.5px] ${
                    updateMode === "manual" ? "pointer-events-none opacity-45" : ""
                  }`}
                >
                  <span>Check on startup</span>
                  <button
                    type="button"
                    role="switch"
                    aria-label="Check on startup"
                    aria-checked={updateMode !== "manual" && checkOnStartup}
                    onClick={() =>
                      void changeSetting("marrow.updates.checkOnStartup", !checkOnStartup)
                    }
                    className="marrow-ob-switch"
                  />
                </div>
                <div className="flex items-center justify-between gap-2.5 pt-0.5 text-xs text-secondary">
                  <span className="flex items-center gap-1.5 font-mono text-[11.5px]">
                    <span className={`size-1.5 rounded-full ${dotClass}`} />
                    {updateStatusText}
                  </span>
                  <button
                    type="button"
                    disabled={["checking", "downloading", "restarting"].includes(updates.status)}
                    onClick={() =>
                      runCommand(
                        updates.status === "ready"
                          ? "marrow.updates.restart"
                          : updates.canDownload
                            ? "marrow.updates.download"
                            : "marrow.updates.check",
                      )
                    }
                    className="inline-flex h-6 items-center rounded-[3px] border border-border bg-panel px-2.5 text-xs text-primary hover:border-accent hover:bg-hover disabled:opacity-50"
                  >
                    {updates.status === "ready"
                      ? "Restart Marrow"
                      : updates.canDownload
                        ? "Download update"
                        : "Check now"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <footer className="flex items-center justify-between border-t border-border bg-panel/60 px-4 py-3">
            <button
              type="button"
              onClick={() => go(step - 1)}
              style={{ visibility: step === 0 ? "hidden" : "visible" }}
              className="button"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => (step === LAST_STEP ? finish() : go(step + 1))}
              className="button button-primary"
            >
              {step === LAST_STEP ? "Start Marrow" : "Next"}
            </button>
          </footer>
        </section>
      </main>
    </div>
  );
}

interface RadioChoiceProps {
  checked: boolean;
  label: string;
  description: string;
  onSelect: () => void;
}

function RadioChoice({ checked, label, description, onSelect }: RadioChoiceProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-label={label}
      aria-checked={checked}
      onClick={onSelect}
      className={`marrow-ob-choice flex w-full items-start gap-2.5 rounded-[3px] border px-3 py-2 text-left transition-colors ${
        checked
          ? "border-accent bg-active text-primary"
          : "border-border bg-panel text-primary hover:bg-hover"
      }`}
    >
      <span className="marrow-ob-radio" />
      <div>
        <div className="text-[13px] font-semibold">{label}</div>
        <div className="mt-0.5 text-xs text-secondary">{description}</div>
      </div>
    </button>
  );
}
