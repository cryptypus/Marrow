import { ChevronDown, ChevronUp, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";

import { DebugConsole } from "../debug/DebugConsole";
import { PANELS, type PanelId } from "../layout/shell";
import { SharedTerminals } from "../live/SharedTerminals";
import { useLive } from "../live/store";
import { Output } from "../panels/Output";
import { Problems } from "../panels/Problems";
import { useProblems } from "../panels/markers";
import { setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { TerminalView } from "../terminals/TerminalView";
import { Fault } from "./Fault";
import { IconButton } from "./IconButton";
import { Sash } from "./Sash";

const TITLES: Record<PanelId, string> = {
  problems: "Problems",
  output: "Output",
  console: "Debug console",
  terminal: "Terminal",
  shared: "Shared terminals",
};

export function BottomPanel() {
  const { layout, showPanel, resizePanel } = useShell();
  const { view, height, maximized } = layout.panel;
  /** Where the visible panel puts its own controls. */
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const shared = useLive((state) => state.terminals.length);
  const problems = useProblems(({ errors, warnings }) => errors + warnings);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const hidden = setting("workbench.hiddenParts");
    const all = PANELS.filter((one) => one === view || hidden[`panel.${one}`] !== true);
    const next = all[(all.indexOf(view) + step + all.length) % all.length];
    if (step === 0 || !next) return;
    showPanel(next);
    document.getElementById(`panel-tab-${next}`)?.focus();
  };

  return (
    <section
      aria-label="Panel"
      data-region="panel"
      className={`relative flex min-h-0 flex-col border-t border-border bg-editor ${maximized ? "flex-1" : "flex-none"}`}
      style={maximized ? undefined : { height, maxHeight: "80%" }}
    >
      {!maximized && (
        <Sash
          label="Resize panel"
          direction="column"
          className="-top-0.5"
          onMove={(delta) => resizePanel(useShell.getState().layout.panel.height - delta)}
        />
      )}
      <div data-part="panel" className="flex h-[34px] flex-none items-center gap-5 pr-2 pl-4">
        <div role="tablist" aria-label="Panels" className="flex h-full gap-5" onKeyDown={onKeyDown}>
          {PANELS.map((panel) => (
            <button
              key={panel}
              id={`panel-tab-${panel}`}
              type="button"
              role="tab"
              data-part={`panel.${panel}`}
              aria-selected={panel === view}
              tabIndex={panel === view ? 0 : -1}
              className={`relative ${panel === view ? "" : "text-secondary hover:text-primary"}`}
              onClick={() => showPanel(panel)}
            >
              {TITLES[panel]}
              {panel === "problems" && problems > 0 && (
                <span className="ml-1.5 rounded-full bg-active px-1.5 text-xs">{problems}</span>
              )}
              {panel === "shared" && shared > 0 && (
                <span className="ml-1.5 rounded-full bg-active px-1.5 text-xs">{shared}</span>
              )}
              {panel === view && (
                <span aria-hidden className="absolute inset-x-0 bottom-1 h-px bg-accent" />
              )}
            </button>
          ))}
        </div>
        <div ref={setTools} className="ml-auto flex items-center gap-2" />
        <div data-part="panel.buttons" className="flex">
          <IconButton
            label={maximized ? "Restore panel" : "Maximize panel"}
            icon={maximized ? ChevronDown : ChevronUp}
            command="workbench.action.toggleMaximizedPanel"
            size={16}
          />
          <IconButton label="Hide panel" icon={X} command="workbench.action.togglePanel" />
        </div>
      </div>
      <div role="tabpanel" aria-label={TITLES[view]} className="flex min-h-0 flex-1 flex-col">
        <Fault key={view}>
          {view === "terminal" && <TerminalView tools={tools} />}
          {view === "shared" && <SharedTerminals tools={tools} />}
          {view === "console" && <DebugConsole tools={tools} />}
          {view === "output" && <Output tools={tools} />}
          {view === "problems" && <Problems />}
        </Fault>
      </div>
    </section>
  );
}
