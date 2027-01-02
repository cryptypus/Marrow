import { type ReactNode, useEffect, useRef } from "react";

import { attachAgentLayer } from "../agents/cursors";
import { attachReviewLayer } from "../agents/reviewLayer";
import { type DocumentInput, modelOf, openDocument, useDocuments } from "../documents/documents";
import { editorId, focusGroup } from "../layout/editors";
import { attachCoverage } from "../testing/coverageView";
import { attachDebugLayer } from "../debug/marks";
import { markChanges } from "../git/gutter";
import { attachLiveLayer } from "../live/cursors";
import { useCurrentProject } from "../live/store";
import { useEditors } from "../stores/editors";
import { applyReveal, save } from "../stores/files";
import { run } from "../stores/notifications";
import { setting, useSettings } from "../stores/settings";
import { registerEditor, setActiveEditor, updateCursor } from "./active";
import { Breadcrumbs } from "./Breadcrumbs";
import { ConflictBar } from "./ConflictBar";
import { EditorMenu } from "./EditorMenu";
import { monaco } from "./monaco";
import { editorOptions } from "./options";
import { rememberViewState, viewStateOf } from "./viewStates";

/** The text of a file. One Monaco editor serves all files of a group, because making one is slow. */
export function CodeEditor({ group, input }: { group: string; input: DocumentInput }) {
  const id = editorId(input);
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const shown = useRef<string>(undefined);
  const document = useDocuments((state) => state.all[id]);
  const settings = useSettings((state) => state.values);
  const breadcrumbs = settings["breadcrumbs.enabled"];

  useEffect(() => {
    if (!container.current) return;
    const created = monaco.editor.create(container.current, {
      ...editorOptions(useSettings.getState().values),
      model: null,
      automaticLayout: true,
      ariaLabel: "Editor",
    });
    editor.current = created;
    const unregister = registerEditor(group, created);
    const detachLive = attachLiveLayer(created);
    const detachAgents = attachAgentLayer(created);
    const detachReview = attachReviewLayer(created);
    markChanges(created);
    const detachCoverage = attachCoverage(created);
    const detachDebug = attachDebugLayer(created);
    created.onDidFocusEditorWidget(() => {
      setActiveEditor(created);
      useEditors.getState().update((layout) => focusGroup(layout, group));
    });
    created.onDidBlurEditorWidget(() => {
      const current = shown.current;
      const dirty = current && useDocuments.getState().all[current]?.dirty;
      const autosaves = setting("files.autoSave") === "onFocusChange";
      if (current && dirty && autosaves && !current.startsWith("untitled:")) {
        run(() => save(current));
      }
    });
    created.onDidChangeCursorSelection(updateCursor);
    created.onMouseDown(({ event, target }) => {
      const { position } = target;
      if (!event.rightButton || !position) return;
      const isSelected = created
        .getSelections()
        ?.some((selection) => !selection.isEmpty() && selection.containsPosition(position));
      if (!isSelected) created.setPosition(position);
      created.focus();
    });
    return () => {
      if (shown.current) rememberViewState(group, shown.current, created.saveViewState());
      shown.current = undefined;
      detachLive();
      detachAgents();
      detachReview();
      detachCoverage();
      detachDebug();
      unregister();
      created.dispose();
      editor.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the refs never change
  }, [group]);

  const wanted = document?.status;
  useEffect(() => {
    if (!wanted) run(() => openDocument(input));
  }, [input, wanted]);

  useEffect(() => {
    const current = editor.current;
    if (!current) return;
    const model = wanted === "ready" ? modelOf(id) : undefined;
    if (current.getModel() === (model ?? null)) return;
    if (shown.current) rememberViewState(group, shown.current, current.saveViewState());
    shown.current = model ? id : undefined;
    current.setModel(model ?? null);
    if (!model) return;
    current.restoreViewState(viewStateOf(group, id) ?? null);
    if (useEditors.getState().layout.activeGroup === group) setActiveEditor(current);
    applyReveal(current, id);
  }, [group, id, wanted]);

  useEffect(() => editor.current?.updateOptions(editorOptions(settings)), [settings]);

  const project = useCurrentProject();
  const mayOnlyLook = document?.live === true && project?.me.role === "viewer";
  const readOnly = document?.readonly === true || mayOnlyLook;
  useEffect(() => {
    editor.current?.updateOptions({
      readOnly,
      readOnlyMessage: {
        value: mayOnlyLook
          ? "The host lets you look, and not change anything."
          : "The file is read-only.",
      },
    });
  }, [readOnly, mayOnlyLook]);

  const failed = document?.status === "failed";
  return (
    <div className="flex h-full min-h-0 flex-col">
      {breadcrumbs && input.type === "file" && <Breadcrumbs path={input.path} id={id} />}
      {document && (document.conflict || document.missing) && <ConflictBar document={document} />}
      <div className="relative min-h-0 flex-1">
        <EditorMenu>
          <div ref={container} className={`absolute inset-0 ${failed ? "invisible" : ""}`} />
        </EditorMenu>
        {failed && <Failure>{document.problem}</Failure>}
        {document?.status === "loading" && document.waitsFor !== undefined && (
          <Failure>{`On its way from ${document.waitsFor}`}</Failure>
        )}
      </div>
    </div>
  );
}

function Failure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="grid h-full place-content-center px-8 text-center text-secondary">
      <p className="max-w-lg wrap-anywhere select-text">{children}</p>
    </div>
  );
}
