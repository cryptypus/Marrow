import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Globe,
  MessageSquare,
  Minus,
  PanelBottom,
  PanelLeft,
  Search,
  Square,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useUnread } from "../agents/groupChat";
import { useAgents } from "../agents/store";
import { runCommand } from "../commands/registry";
import { useShortcut } from "../commands/shortcuts";
import type { Part } from "../layout/parts";
import { useEditors } from "../stores/editors";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { useShell } from "../stores/shell";
import { baseName } from "../utils/paths";
import { PeopleBar } from "../live/PeopleBar";
import { PluginButtons } from "../plugins/Buttons";
import { Hint } from "./Hint";
import { MenuBar } from "./MenuBar";
import { SnapLayouts } from "./SnapLayouts";

/** Narrower than this, the menus would push the search aside. */
const NARROW = 960;

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(window.innerWidth < NARROW);
  useEffect(() => {
    const update = () => setNarrow(window.innerWidth < NARROW);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return narrow;
}

export function TitleBar() {
  const shortcut = useShortcut("workbench.action.quickOpen");
  const root = useProject((state) => state.root);
  const mac = useProject((state) => state.boot.platform === "darwin");
  const narrow = useNarrow();
  const { sidebar, panel, chat } = useShell((state) => state.layout);
  const hasAgents = useAgents((state) => state.isOn);
  const unread = useUnread();
  const position = useEditors((state) => state.position);
  const history = useEditors((state) => state.history);
  return (
    <header
      data-tauri-drag-region
      data-region="title"
      data-part="title"
      className="row-start-1 grid h-9 grid-cols-[1fr_minmax(0,34rem)_1fr] items-center gap-3"
    >
      <div data-tauri-drag-region className={`flex h-full items-center ${mac ? "pl-20" : "pl-2"}`}>
        {!mac && (
          <>
            <img src="/marrow.svg" alt="" data-part="title.icon" className=" mr-1.5 ml-1 size-4" />
            <div data-part="title.menu">
              <MenuBar narrow={narrow} />
            </div>
          </>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <Hint text="Go back" command="workbench.action.navigateBack">
          <button
            type="button"
            aria-label="Go back"
            data-part="title.history"
            className="icon-button disabled:opacity-35"
            disabled={position <= 0}
            onClick={() => runCommand("workbench.action.navigateBack")}
          >
            <ArrowLeft size={15} />
          </button>
        </Hint>
        <Hint text="Go forward" command="workbench.action.navigateForward">
          <button
            type="button"
            aria-label="Go forward"
            data-part="title.history"
            className="icon-button disabled:opacity-35"
            disabled={position >= history.length - 1}
            onClick={() => runCommand("workbench.action.navigateForward")}
          >
            <ArrowRight size={15} />
          </button>
        </Hint>
        <button
          type="button"
          data-part="title.search"
          className="flex h-6 min-w-0 flex-1 items-center justify-center gap-2 rounded-[3px] bg-hover px-3 text-secondary hover:bg-active hover:text-primary"
          onClick={() => runCommand("workbench.action.quickOpen")}
        >
          <Search size={13} className="flex-none" />
          <span className="truncate">{root === null ? "Go to file" : baseName(root)}</span>
          {shortcut && <span className="opacity-70">{shortcut}</span>}
        </button>
      </div>
      <div data-tauri-drag-region className="flex h-full items-center justify-self-end">
        <PeopleBar />
        <Toggle
          label="Side bar"
          part="title.sidebar"
          command="workbench.action.toggleSidebarVisibility"
          on={sidebar.visible}
        >
          <PanelLeft size={15} />
        </Toggle>
        <Toggle
          part="title.panel"
          label="Panel"
          command="workbench.action.togglePanel"
          on={panel.visible}
        >
          <PanelBottom size={15} />
        </Toggle>
        {hasAgents && (
          <Toggle
            part="title.chat"
            label="Chat"
            command="workbench.action.chat.toggle"
            on={chat.visible}
            badge={unread > 0}
          >
            <MessageSquare size={15} />
          </Toggle>
        )}
        {!narrow && <PluginButtons place="toolbar" />}
        <Hint text="New browser tab" command="marrow.browser.new">
          <button
            type="button"
            aria-label="New browser tab"
            data-part="title.browser"
            className="icon-button"
            onClick={() => runCommand("marrow.browser.new")}
          >
            <Globe size={15} />
          </button>
        </Hint>
        <span className="w-2" />
        {!mac && <WindowControls />}
      </div>
    </header>
  );
}

interface ToggleProps {
  label: string;
  part: Part;
  command: string;
  on: boolean;
  badge?: boolean;
  children: ReactNode;
}

function Toggle({ label, part, command, on, badge = false, children }: ToggleProps) {
  return (
    <Hint text={`${on ? "Hide" : "Show"} ${label.toLowerCase()}`} command={command}>
      <button
        type="button"
        aria-label={label}
        data-part={part}
        aria-pressed={on}
        className={`icon-button relative ${on ? "text-primary" : ""}`}
        onClick={() => runCommand(command)}
      >
        {children}
        {badge && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
          />
        )}
      </button>
    </Hint>
  );
}

const edges = {
  North:
    "inset-x-0 top-0 h-2 cursor-ns-resize border-t-4 border-[var(--control-border)] hover:border-accent",
  South: "inset-x-0 bottom-0 h-1 cursor-ns-resize",
  West: "inset-y-0 left-0 w-1 cursor-ew-resize",
  East: "inset-y-0 right-0 w-1 cursor-ew-resize",
  NorthWest: "top-0 left-0 size-3 cursor-nwse-resize",
  NorthEast: "top-0 right-0 size-3 cursor-nesw-resize",
  SouthWest: "bottom-0 left-0 size-3 cursor-nesw-resize",
  SouthEast: "bottom-0 right-0 size-3 cursor-nwse-resize",
} as const;

function ResizeFrame() {
  return (Object.keys(edges) as (keyof typeof edges)[]).map((direction) => (
    <div
      key={direction}
      aria-hidden="true"
      data-resize={direction}
      className={`fixed z-[1000] ${edges[direction]}`}
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        run(() => getCurrentWindow().startResizeDragging(direction));
      }}
    />
  ));
}

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const update = () =>
      run(async () => {
        const current = getCurrentWindow();
        const [max, full] = await Promise.all([current.isMaximized(), current.isFullscreen()]);
        setMaximized(max);
        setFullscreen(full);
      });
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return (
    <div className="flex h-full">
      {!maximized && !fullscreen && <ResizeFrame />}
      <Control label="Minimize" onClick={() => run(() => getCurrentWindow().minimize())}>
        <Minus size={14} />
      </Control>
      <SnapLayouts disabled={fullscreen}>
        <Control
          label={maximized ? "Restore" : "Maximize"}
          onClick={() => run(() => getCurrentWindow().toggleMaximize())}
        >
          {maximized ? <Copy size={12} className="-scale-x-100" /> : <Square size={12} />}
        </Control>
      </SnapLayouts>
      <Control label="Close" danger onClick={() => runCommand("workbench.action.closeWindow")}>
        <X size={15} />
      </Control>
    </div>
  );
}

interface ControlProps {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}

function Control({ label, danger = false, onClick, children }: ControlProps) {
  return (
    <button
      type="button"
      aria-label={label}
      tabIndex={-1}
      className={`grid h-full w-11 place-items-center text-secondary ${
        danger ? "hover:bg-critical hover:text-editor" : "hover:bg-active hover:text-primary"
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
