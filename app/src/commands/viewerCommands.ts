/** Commands for pictures, PDFs and other files that are not text. */
import { documentState } from "../documents/documents";
import { activeTab, editorId, showAs, splitGroup } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { askText, pick } from "../stores/overlay";
import { activeViewer, type ViewerActions } from "../viewers/active";
import {
  possibleViews,
  renderedView,
  usualView,
  VIEW_NAMES,
  type ViewKind,
} from "../viewers/kinds";
import { registerCommand, registerCommands } from "./registry";

/** The file in the active tab, and how it is shown. */
function activeFile() {
  const input = activeTab(useEditors.getState().layout)?.input;
  if (input?.type !== "file") return undefined;
  const chosen = input.as ?? usualView(input.path);
  const binary = documentState(editorId(input))?.binary === true;
  return { input, binary, shown: chosen === "text" && binary ? "bytes" : chosen };
}

function reopen(as: ViewKind) {
  const { layout, update } = useEditors.getState();
  const tab = activeTab(layout);
  const input = tab?.input;
  if (!tab || input?.type !== "file") return;
  const { path } = input;
  update((current) =>
    showAs(current, current.activeGroup, tab.id, as === usualView(path) ? undefined : as),
  );
}

/** Between the code of a file and what it looks like. */
function toggleRendered() {
  const input = activeFile()?.input;
  const rendered = input && renderedView(input.path);
  if (rendered) reopen(input.as === rendered ? "text" : rendered);
}

function renderBeside() {
  const input = activeFile()?.input;
  const as = input && renderedView(input.path);
  if (!as) return;
  const { path } = input;
  useEditors
    .getState()
    .update((layout) =>
      splitGroup(layout, layout.activeGroup, "right", { type: "file", path, as }),
    );
}

const canRender = () => renderedView(activeFile()?.input.path ?? "") !== undefined;

const can = (name: keyof ViewerActions) => () => activeViewer()?.actions[name] !== undefined;
const act = (name: Exclude<keyof ViewerActions, "goTo">) => ({
  enabled: can(name),
  run: () => activeViewer()?.actions[name]?.(),
});

function goTo(page: number) {
  const viewer = activeViewer();
  viewer?.actions.goTo?.(Math.min(viewer.pages ?? 1, Math.max(1, Math.round(page))));
}

async function askPage() {
  const { page = 1, pages = 1 } = activeViewer() ?? {};
  const answer = await askText({
    title: "Go to page",
    value: String(page),
    action: "Go",
    check: (text) => {
      const number = Number(text);
      const fits = Number.isInteger(number) && number >= 1 && number <= pages;
      return fits ? undefined : `Enter a number from 1 to ${pages}.`;
    },
  });
  if (answer !== undefined) goTo(Number(answer));
}

const when = "viewerFocus";

export function registerViewerCommands() {
  registerCommand("workbench.action.reopenWithEditor", {
    category: "View",
    title: "Reopen Editor With…",
    enabled: () => activeFile() !== undefined,
    run: (options) => {
      const file = activeFile();
      if (options) return reopen(options.as);
      if (!file) return undefined;
      return pick(
        "Show this file as",
        possibleViews(file.input.path)
          .filter((view) => view !== "text" || !file.binary)
          .map((view) => ({
            label: VIEW_NAMES[view],
            ...(view === file.shown ? { hint: "Now" } : {}),
            run: () => reopen(view),
          })),
      );
    },
  });
  registerCommands("Markdown", {
    "markdown.togglePreview": {
      title: "Toggle Preview",
      keys: "mod+shift+v",
      when: "canPreview && (editorFocus || viewerFocus)",
      enabled: canRender,
      run: toggleRendered,
    },
    "markdown.showPreviewToSide": {
      title: "Open Preview to the Side",
      keys: "mod+k v",
      when: "canPreview && !terminalFocus",
      enabled: canRender,
      run: renderBeside,
    },
  });
  registerCommand("marrow.viewer.goTo", {
    category: "Viewer",
    title: "Go to Page…",
    keys: "mod+g",
    mac: "ctrl+g",
    when,
    enabled: can("goTo"),
    run: (options) => (options ? goTo(options.page) : askPage()),
  });
  registerCommands("Viewer", {
    "imagePreview.zoomIn": {
      title: "Zoom In",
      keys: ["mod+=", "mod+shift+=", "mod+numpad_add"],
      when: `${when} && viewerZooms`,
      ...act("zoomIn"),
    },
    "imagePreview.zoomOut": {
      title: "Zoom Out",
      keys: ["mod+-", "mod+shift+-", "mod+numpad_subtract"],
      when: `${when} && viewerZooms`,
      ...act("zoomOut"),
    },
    "marrow.viewer.actualSize": {
      title: "Actual Size",
      keys: ["mod+0", "mod+numpad0"],
      when: `${when} && viewerZooms`,
      ...act("actualSize"),
    },
    "marrow.viewer.fit": { title: "Fit to the Tab", ...act("fit") },
    "marrow.viewer.next": {
      title: "Next Page",
      enabled: can("goTo"),
      run: () => goTo((activeViewer()?.page ?? 1) + 1),
    },
    "marrow.viewer.previous": {
      title: "Previous Page",
      enabled: can("goTo"),
      run: () => goTo((activeViewer()?.page ?? 1) - 1),
    },
    "marrow.viewer.find": {
      title: "Find",
      keys: "mod+f",
      when: `${when} && viewerFinds`,
      ...act("find"),
    },
  });
}
