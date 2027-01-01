import { Tooltip } from "radix-ui";
import { type ReactNode, useEffect } from "react";

import { AskPanel } from "../agents/AskPanel";
import { ChatBar } from "../agents/ChatBar";
import { useAgents } from "../agents/store";
import { useGlobalShortcuts } from "../commands/shortcuts";
import { ActivityBar } from "../components/ActivityBar";
import { BottomPanel } from "../components/BottomPanel";
import { EditorArea } from "../components/EditorArea";
import { Menu, type MenuEntry } from "../components/Menu";
import { Notifications } from "../components/Notifications";
import { partMenu } from "../components/parts";
import { Overlays } from "../components/Overlays";
import { Sidebar } from "../components/Sidebar";
import { StatusBar } from "../components/StatusBar";
import { TitleBar } from "../components/TitleBar";
import { DebugBar } from "../debug/DebugBar";
import { ProfileDialog } from "../live/ProfileDialog";
import { LiveSheets } from "../live/Sheets";
import { run } from "../stores/notifications";
import { useShell } from "../stores/shell";
import { startLater } from "./start";

let started = false;

export function App() {
  const { sidebar, panel, chat } = useShell((state) => state.layout);
  const hasAgents = useAgents((state) => state.isOn);
  useGlobalShortcuts();
  useEffect(() => {
    if (started) return;
    started = true;
    run(startLater);
  }, []);
  return (
    <Tooltip.Provider delayDuration={500}>
      <PageMenu>
        <div className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto]">
          <TitleBar />
          <div className="row-start-2 flex min-h-0">
            <ActivityBar />
            {sidebar.visible && <Sidebar />}
            <div className="relative flex min-w-0 flex-1 flex-col">
              <DebugBar />
              {!(panel.visible && panel.maximized) && <EditorArea />}
              {panel.visible && <BottomPanel />}
            </div>
            {chat.visible && hasAgents && <ChatBar />}
          </div>
          <StatusBar />
          {hasAgents && <AskPanel />}
          <Overlays />
          <LiveSheets />
          <ProfileDialog />
          <Notifications />
        </div>
      </PageMenu>
    </Tooltip.Provider>
  );
}

/** Cut, copy and paste for fields, in place of the web view's own menu. */
function fieldMenu(target: Element): MenuEntry[] {
  const field = target.closest<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([type=checkbox]), textarea",
  );
  if (!field || target.closest(".monaco-editor, [data-terminal]")) return [];
  const { selectionStart, selectionEnd, readOnly } = field;
  const [start, end] = [selectionStart ?? 0, selectionEnd ?? 0];
  const act = (action: () => unknown) => () => {
    setTimeout(() => {
      field.focus();
      field.setSelectionRange(start, end);
      run(() => Promise.resolve(action()));
    });
  };
  // `execCommand` preserves native Ctrl+Z undo; fall back to `setRangeText` if unsupported.
  const insert = (text: string) => {
    if (!document.execCommand("insertText", false, text)) {
      field.setRangeText(text, field.selectionStart ?? start, field.selectionEnd ?? end, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };
  const chosen = field.value.slice(start, end);
  return [
    ...(chosen
      ? [
          ...(readOnly ? [] : [{ label: "Cut", run: act(() => document.execCommand("cut")) }]),
          { label: "Copy", run: act(() => navigator.clipboard.writeText(chosen)) },
        ]
      : []),
    ...(readOnly
      ? []
      : [
          {
            label: "Paste",
            run: act(async () => insert(await navigator.clipboard.readText())),
          },
        ]),
    ...(field.value ? [{ label: "Select all", run: act(() => field.select()) }] : []),
  ];
}

/** Takes the place of the web view's own menu, whose actions such as Reload make no sense here. */
function PageMenu({ children }: { children: ReactNode }) {
  return (
    <Menu
      entries={(target) => {
        const field = fieldMenu(target);
        return field.length > 0 ? field : partMenu(target);
      }}
    >
      <div className="h-full">{children}</div>
    </Menu>
  );
}
