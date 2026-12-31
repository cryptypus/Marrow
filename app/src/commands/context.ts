/** What is true right now, for the conditions of shortcuts. */
import { isEditingWithAi } from "../agents/inline";
import { activeCodeEditor } from "../editors/active";
import { debugState } from "../debug/store";
import { activeTab, allTabs } from "../layout/editors";
import { activePath, useEditors } from "../stores/editors";
import { isMac, projectRoot, useProject } from "../stores/project";
import { useShell } from "../stores/shell";
import { activeViewer } from "../viewers/active";
import { renderedView } from "../viewers/kinds";

const focusIn = (selector: string) => document.activeElement?.closest(selector) != null;

const CONTEXT: Record<string, () => string | boolean> = {
  editorTextFocus: () => focusIn(".monaco-editor .inputarea, .monaco-editor .native-edit-context"),
  editorFocus: () => focusIn(".monaco-editor"),
  textInputFocus: () => focusIn(".monaco-editor, input, textarea"),
  inputFocus: () => focusIn("input, textarea, [contenteditable]"),
  viewerFocus: () => focusIn("[data-viewer]"),
  canPreview: () => renderedView(activePath() ?? "") !== undefined,
  viewerZooms: () => activeViewer()?.actions.zoomIn !== undefined,
  viewerFinds: () => activeViewer()?.actions.find !== undefined,
  editorHasSelection: () => activeCodeEditor()?.getSelection()?.isEmpty() === false,
  editorReadonly: () => activeCodeEditor()?.getRawOptions().readOnly === true,
  editorLangId: () => activeCodeEditor()?.getModel()?.getLanguageId() ?? "",
  editorIsOpen: () => activeTab(useEditors.getState().layout) !== undefined,
  resourceLangId: () => activeCodeEditor()?.getModel()?.getLanguageId() ?? "",
  multipleEditorGroups: () => Object.keys(useEditors.getState().layout.groups).length > 1,
  editorCount: () => String(allTabs(useEditors.getState().layout).length),
  aiEditOpen: isEditingWithAi,
  inDebugMode: () => debugState() !== "inactive",
  debugState,
  terminalFocus: () => focusIn("[data-terminal]"),
  filesExplorerFocus: () => focusIn('[data-view="explorer"] [role="tree"]'),
  explorerViewletFocus: () => focusIn('[data-view="explorer"]'),
  searchViewletFocus: () => focusIn('[data-view="search"]'),
  scmFocus: () => focusIn('[data-view="git"]'),
  listFocus: () => focusIn('[role="tree"], [role="listbox"]'),
  sideBarFocus: () => focusIn('[data-region="sidebar"]'),
  panelFocus: () => focusIn('[data-region="panel"]'),
  sideBarVisible: () => useShell.getState().layout.sidebar.visible,
  panelVisible: () => useShell.getState().layout.panel.visible,
  activeViewlet: () => useShell.getState().layout.sidebar.view,
  activePanel: () => useShell.getState().layout.panel.view,
  workspaceFolderCount: () => (projectRoot() === null ? "0" : "1"),
  isMac,
  isWindows: () => useProject.getState().boot.platform === "win32",
  isLinux: () => useProject.getState().boot.platform === "linux",
};

/** Names Marrow does not know are false, as in VS Code. */
export const context = (name: string): string | boolean => CONTEXT[name]?.() ?? false;
