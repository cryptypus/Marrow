/** Opening, saving and closing files the way a user does, with questions where text is at stake. */
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

import {
  closeDocument,
  type DocumentInput,
  type DocumentState,
  documentId,
  documentState,
  modelOf,
  onDidBecomeDirty,
  openDocument,
  revertDocument,
  SaveConflict,
  saveDocument,
  useDocuments,
} from "../documents/documents";
import { encode } from "../documents/encoding";
import { prepareSave } from "../documents/prepareSave";
import { editorOfGroup } from "../editors/active";
import { monaco } from "../editors/monaco";
import { host, messageOf } from "../host/bridge";
import {
  activate,
  activeTab,
  allTabs,
  closeTabs,
  editorId,
  editorTitle,
  groupOf,
  groupOrder,
  keepTab,
  openEditor,
  replaceInputs,
  type Tab,
} from "../layout/editors";
import { baseName, join, pathKey } from "../utils/paths";
import { useEditors } from "./editors";
import { notify, run } from "./notifications";
import { ask } from "./overlay";
import { projectRoot, useProject } from "./project";

export interface OpenFileOptions {
  /** Counted from one. */
  line?: number;
  column?: number;
  range?: monaco.IRange;
  /** Only looked at, so the next file may take its tab. */
  preview?: boolean;
  /** Moves the focus into the editor, which is usual. */
  focus?: boolean;
  group?: string;
}

interface Reveal {
  range?: monaco.IRange;
  focus: boolean;
}

/** What to do with a file once its editor shows it. */
const reveals = new Map<string, Reveal>();

/** Called by the editor of a group when it shows a file. */
export function applyReveal(editor: monaco.editor.IStandaloneCodeEditor, id: string) {
  const reveal = reveals.get(id);
  if (!reveal) return;
  reveals.delete(id);
  if (reveal.range) {
    editor.setSelection(reveal.range);
    editor.revealRangeInCenterIfOutsideViewport(reveal.range, monaco.editor.ScrollType.Immediate);
  }
  if (reveal.focus) editor.focus();
}

/** Whether a file that is now shown should get the focus. For what is not a code editor. */
export function takeFocus(id: string): boolean {
  const reveal = reveals.get(id);
  reveals.delete(id);
  return reveal?.focus === true;
}

export function openInput(input: DocumentInput, options: OpenFileOptions = {}) {
  const { line, column = 1, preview = false, focus = true, group } = options;
  const id = editorId(input);
  const at = line === undefined ? undefined : new monaco.Range(line, column, line, column);
  const range = options.range ?? at;
  reveals.set(id, { ...(range ? { range } : {}), focus });
  useEditors.getState().open(input, { preview, ...(group ? { group } : {}) });
  const { layout } = useEditors.getState();
  const editor = editorOfGroup(layout.activeGroup);
  // Already shown, so nothing else would notice.
  if (editor && editor.getModel() === modelOf(id)) applyReveal(editor, id);
}

export const openFile = (path: string, options?: OpenFileOptions) =>
  openInput({ type: "file", path }, options);

/** Confirm before loading project settings or starting any project tools. */
export async function openDropped(paths: string[], group?: string) {
  const unique = [...new Map(paths.map((path) => [pathKey(path), path])).values()];
  const entries = await Promise.allSettled(unique.map((path) => host.stat(path)));
  for (const [index, path] of unique.entries()) {
    const entry = entries[index];
    if (!entry) continue;
    try {
      if (entry.status === "rejected") throw entry.reason;
      if (entry.value.type & 2) {
        const root = projectRoot();
        if (root && pathKey(path) === pathKey(root)) continue;
        const occupied =
          root !== null ||
          allTabs(useEditors.getState().layout).some(
            ({ input }) => input.type !== "welcome" && input.type !== "setup",
          );
        const multiple = unique.length > 1;
        const choice = await ask(
          "Do you trust this folder?",
          path +
            "\n\nProject settings and tools can run code on your computer. Open only folders from sources you trust.",
          multiple
            ? [{ id: "new", label: "Trust and open in new window" }]
            : occupied
              ? [
                  { id: "here", label: "Trust and open here" },
                  { id: "new", label: "Trust and open in new window" },
                ]
              : [{ id: "here", label: "Trust and open" }],
        );
        if (choice) await openFolder(path, choice === "new");
      } else if (entry.value.type & 1) {
        openFile(path, group && useEditors.getState().layout.groups[group] ? { group } : undefined);
      } else throw new Error("Only files and folders can be opened.");
    } catch (error) {
      notify(`Could not open ${baseName(path)}. ${messageOf(error)}`);
    }
  }
}

/** A new file that is not saved anywhere yet, with a text if one is given. */
export async function newUntitled(text?: string, language?: string) {
  const used = Object.values(useDocuments.getState().all).flatMap(({ input }) =>
    input.type === "untitled" ? [input.number] : [],
  );
  let number = 1;
  while (used.includes(number)) number += 1;
  const input = { type: "untitled", number } as const;
  if (text !== undefined) await openDocument(input, undefined, { text, language });
  openInput(input);
}

export async function chooseFiles() {
  const root = projectRoot();
  const chosen = await openDialog({ multiple: true, ...(root ? { defaultPath: root } : {}) });
  for (const path of chosen ?? []) openFile(path);
}

/** Resolves to whether the document is saved now. */
export async function save(id: string): Promise<boolean> {
  const state = documentState(id);
  if (!state) return true;
  if (state.input.type === "untitled") return saveAs(id);
  await prepareSave(id);
  try {
    await saveDocument(id);
    return true;
  } catch (error) {
    if (!(error instanceof SaveConflict)) throw error;
    const choice = await ask("Changed on the disk", `${error.message} Whose text should stay?`, [
      { id: "compare", label: "Compare" },
      { id: "theirs", label: "Use the disk's" },
      { id: "mine", label: "Overwrite", primary: true },
    ]);
    if (choice === "mine") await saveDocument(id, { force: true });
    else if (choice === "theirs") await revertDocument(id);
    else if (choice === "compare") {
      useEditors.getState().open({ type: "compare", path: state.input.path });
    }
    return choice === "mine" || choice === "theirs";
  }
}

export async function saveAs(id: string): Promise<boolean> {
  const state = documentState(id);
  const model = modelOf(id);
  if (!state || !model) return false;
  const { boot } = useProject.getState();
  const folder = projectRoot() ?? boot.home;
  const language = monaco.languages.getLanguages().find((one) => one.id === model.getLanguageId());
  const extension = state.language === "plaintext" ? ".txt" : (language?.extensions?.[0] ?? "");
  const suggested =
    state.input.type === "file"
      ? state.input.path
      : join(folder, `${editorTitle(state.input)}${extension}`);
  // The dialog asks before it gives the name of a file that exists.
  const path = await saveDialog({ defaultPath: suggested });
  if (path === null) return false;
  if (documentId(path) === id) {
    await saveDocument(id, { force: true });
    return true;
  }
  // Written before anything is let go, so that a failure leaves all as it was.
  const bytes = encode(model.getValue(), state.encoding);
  await host.write(path, bytes, { create: true, overwrite: true });
  await openDocument({ type: "file", path });
  await revertDocument(documentId(path));
  pointTabsAt(id, path);
  closeDocument(id);
  return true;
}

/** Makes the tabs of a document show another file. */
export function pointTabsAt(id: string, path: string) {
  useEditors.getState().update((layout) =>
    replaceInputs(layout, (one) => {
      if (editorId(one) !== id) return undefined;
      return one.type === "file" ? { ...one, path } : { type: "file", path };
    }),
  );
}

export async function saveAll() {
  const dirty = Object.values(useDocuments.getState().all).filter((one) => one.dirty);
  // One after another, because each may ask where to save.
  for (const { id } of dirty) if (!(await save(id))) return;
}

/** The document in the active tab. */
export function activeDocument(): DocumentState | undefined {
  const tab = activeTab(useEditors.getState().layout);
  if (!tab) return undefined;
  const { input } = tab;
  return documentState("path" in input ? documentId(input.path) : tab.id);
}

/** Tabs that are the only place where some unsaved text can be seen. */
function atStake(group: string, closing: Tab[]): DocumentState[] {
  const { layout } = useEditors.getState();
  const others = groupOrder(layout.root).flatMap((name) =>
    groupOf(layout, name).tabs.filter((tab) => name !== group || !closing.includes(tab)),
  );
  return closing.flatMap(({ id }) => {
    const state = documentState(id);
    return state?.dirty && !others.some((tab) => tab.id === id) ? [state] : [];
  });
}

/** Closes tabs of a group, after asking about unsaved text. Resolves to whether it did. */
export async function closeTabsAsking(
  group: string,
  shouldClose: (tab: Tab, index: number) => boolean,
): Promise<boolean> {
  const closing = groupOf(useEditors.getState().layout, group).tabs.filter(shouldClose);
  const unsaved = atStake(group, closing);
  if (unsaved.length > 0) {
    const [first] = unsaved;
    const title =
      unsaved.length === 1 && first
        ? `Save changes to ${editorTitle(first.input)}?`
        : `Save changes to ${unsaved.length} files?`;
    const names = unsaved.map(({ input }) => editorTitle(input)).join(", ");
    const message =
      unsaved.length === 1 ? "Otherwise they are lost." : `Otherwise they are lost: ${names}`;
    const choice = await ask(title, message, [
      { id: "discard", label: "Don't save" },
      { id: "save", label: unsaved.length === 1 ? "Save" : "Save all", primary: true },
    ]);
    if (!choice) return false;
    if (choice === "save") {
      for (const { id } of unsaved) if (!(await save(id))) return false;
    }
    if (choice === "discard") for (const { id } of unsaved) discarded.add(id);
  }
  const ids = new Set(closing.map(({ id }) => id));
  useEditors.getState().update((layout) => {
    // Saving an untitled file gives its tab another name.
    const still = groupOf(layout, group).tabs.some(({ id }) => ids.has(id));
    return still ? closeTabs(layout, group, ({ id }) => ids.has(id)) : layout;
  });
  return true;
}

export async function closeActiveTab() {
  const { layout } = useEditors.getState();
  const tab = activeTab(layout);
  if (tab) await closeTabsAsking(layout.activeGroup, (other) => other.id === tab.id);
}

/** Files whose unsaved text the user gave up. */
const discarded = new Set<string>();

/** Files loaded without a tab, for example to show where something is used. */
const KEPT_WITHOUT_TAB = 60;

/** Closes documents without a tab, and gives a tab to those with unsaved text. */
export function watchDocuments() {
  onDidBecomeDirty(({ id, input }) => {
    useEditors.getState().update((layout) => {
      if (allTabs(layout).some((tab) => tab.id === id)) return keepTab(layout, id);
      const { activeGroup } = layout;
      const active = groupOf(layout, activeGroup).active;
      const opened = openEditor(layout, input);
      return active ? activate(opened, activeGroup, active) : opened;
    });
  });
  return useEditors.subscribe(({ layout }, before) => {
    if (layout === before.layout) return;
    const shown = new Set(allTabs(layout).map(({ id }) => id));
    const hadTab = new Set(allTabs(before.layout).map(({ id }) => id));
    const without = Object.values(useDocuments.getState().all).filter(({ id }) => !shown.has(id));
    const extra = without.filter(({ dirty }) => !dirty).slice(0, -KEPT_WITHOUT_TAB);
    for (const { id, dirty } of without) {
      const gaveUp = discarded.delete(id);
      if (gaveUp || (!dirty && (hadTab.has(id) || extra.some((one) => one.id === id)))) {
        // Later, because an editor may still be showing it.
        setTimeout(() => {
          const tabs = allTabs(useEditors.getState().layout);
          if (!tabs.some((tab) => tab.id === id)) closeDocument(id);
        });
      }
    }
  });
}

/** Opens a folder in this window or a new one. */
export async function openFolder(path?: string, newWindow?: boolean) {
  let chosen = path;
  if (chosen === undefined) {
    const answer = await openDialog({ directory: true, title: "Open Folder" });
    if (answer === null) return;
    chosen = answer;
  }
  const stat = await host.stat(chosen);
  if ((stat.type & 2) === 0) throw new Error(`${baseName(chosen)} is not a folder.`);
  await switchWindow(chosen, newWindow ?? projectRoot() !== null);
}

export async function closeFolder() {
  await switchWindow(null, false);
}

let beforeLeaving: () => Promise<boolean> = () => Promise.resolve(true);
/** Set by the window: makes sure that nothing is lost, and resolves to whether it may go. */
export function setBeforeLeaving(check: () => Promise<boolean>) {
  beforeLeaving = check;
}

async function switchWindow(folder: string | null, newWindow: boolean) {
  if (!newWindow && !(await beforeLeaving())) return;
  await host.openWindow(folder, !newWindow);
  // This window starts afresh with the other folder.
  if (!newWindow) window.location.reload();
}

export function revert(id: string) {
  run(async () => {
    const state = documentState(id);
    if (!state?.dirty) return;
    const name = editorTitle(state.input);
    const choice = await ask(`Discard changes to ${name}?`, "The saved text comes back.", [
      { id: "discard", label: "Discard", primary: true },
    ]);
    if (choice) await revertDocument(id);
  });
}
