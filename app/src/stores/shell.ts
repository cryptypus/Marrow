import { create } from "zustand";

import {
  CHAT_WIDTH,
  clamp,
  DEFAULT_SHELL,
  PANEL_HEIGHT,
  type PanelId,
  type ShellLayout,
  SIDEBAR_WIDTH,
  type ViewId,
} from "../layout/shell";

interface ShellState {
  layout: ShellLayout;
  load: (layout: ShellLayout) => void;
  toggleSidebar: () => void;
  showView: (view: ViewId) => void;
  resizeSidebar: (width: number) => void;
  togglePanel: () => void;
  showPanel: (view: PanelId) => void;
  resizePanel: (height: number) => void;
  togglePanelMaximized: () => void;
  toggleChat: () => void;
  resizeChat: (width: number) => void;
}

export const useShell = create<ShellState>()((set) => {
  const change = (update: (layout: ShellLayout) => Partial<ShellLayout>) =>
    set(({ layout }) => ({ layout: { ...layout, ...update(layout) } }));
  return {
    layout: DEFAULT_SHELL,
    load: (layout) => set({ layout }),
    toggleSidebar: () =>
      change(({ sidebar }) => ({ sidebar: { ...sidebar, visible: !sidebar.visible } })),
    showView: (view) => change(({ sidebar }) => ({ sidebar: { ...sidebar, view, visible: true } })),
    resizeSidebar: (width) =>
      change(({ sidebar }) => ({ sidebar: { ...sidebar, width: clamp(width, SIDEBAR_WIDTH) } })),
    togglePanel: () =>
      change(({ panel }) => ({ panel: { ...panel, visible: !panel.visible, maximized: false } })),
    showPanel: (view) => change(({ panel }) => ({ panel: { ...panel, view, visible: true } })),
    resizePanel: (height) =>
      change(({ panel }) => ({
        panel: { ...panel, height: clamp(height, PANEL_HEIGHT), maximized: false },
      })),
    togglePanelMaximized: () =>
      change(({ panel }) => ({ panel: { ...panel, visible: true, maximized: !panel.maximized } })),
    toggleChat: () => change(({ chat }) => ({ chat: { ...chat, visible: !chat.visible } })),
    resizeChat: (width) =>
      change(({ chat }) => ({ chat: { ...chat, width: clamp(width, CHAT_WIDTH) } })),
  };
});
