import { activeCodeEditor } from "../editors/active";
import { stage } from "../git/actions";
import { changeAt, takeBackChange, textBefore } from "../git/gutter";
import { pathInProject, useGit } from "../git/store";
import { useEditors } from "../stores/editors";
import { projectRoot } from "../stores/project";
import { copy } from "../utils/copy";
import { relativeTo, samePath } from "../utils/paths";
import { defineMenu } from "./registry";

const nameOf = (path: string) => relativeTo(path, projectRoot()).replaceAll("\\", "/");

const selectLine = (line: number) => {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model) return;
  const isLast = line >= model.getLineCount();
  editor.setSelection({
    startLineNumber: line,
    startColumn: 1,
    endLineNumber: isLast ? line : line + 1,
    endColumn: isLast ? model.getLineMaxColumn(line) : 1,
  });
  editor.focus();
};

const trigger = (id: string) => activeCodeEditor()?.trigger("menu", id, null);

export function defineEditorMenus() {
  defineMenu(
    "editor",
    [
      {
        command: "editor.action.quickFix",
        when: ({ knows, isReadOnly, problem }) =>
          knows.has("codeActionProvider") && !isReadOnly && problem !== undefined,
      },
      {
        command: "marrow.problem.copy",
        label: "Copy the message",
        when: ({ problem }) => problem !== undefined,
        with: ({ problem }) => problem,
      },
    ],
    [
      {
        command: "editor.action.revealDefinition",
        when: ({ knows, hasSelection }) => knows.has("definitionProvider") && !hasSelection,
      },
      {
        command: "editor.action.goToReferences",
        when: ({ knows, hasSelection }) => knows.has("referenceProvider") && !hasSelection,
      },
      {
        command: "editor.action.goToTypeDefinition",
        submenu: "Go to",
        label: "Type definition",
        when: ({ knows, hasSelection }) => knows.has("typeDefinitionProvider") && !hasSelection,
      },
      {
        command: "editor.action.goToImplementation",
        submenu: "Go to",
        label: "Implementations",
        when: ({ knows, hasSelection }) => knows.has("implementationProvider") && !hasSelection,
      },
      {
        command: "workbench.action.gotoSymbol",
        submenu: "Go to",
        label: "Symbol in this file…",
        when: ({ knows }) => knows.size > 0,
      },
    ],
    [
      {
        command: "editor.action.rename",
        when: ({ knows, isReadOnly }) => knows.has("renameProvider") && !isReadOnly,
      },
      {
        command: "editor.action.selectHighlights",
        when: ({ hasSelection }) => hasSelection,
      },
      {
        command: "editor.action.formatDocument",
        when: ({ knows, isReadOnly, hasSelection }) =>
          knows.has("documentFormattingEditProvider") && !isReadOnly && !hasSelection,
      },
      {
        command: "editor.action.formatSelection",
        when: ({ knows, isReadOnly, hasSelection }) =>
          knows.has("documentRangeFormattingEditProvider") && !isReadOnly && hasSelection,
      },
      { command: "editor.action.commentLine", when: ({ isReadOnly }) => !isReadOnly },
    ],
    [
      {
        command: "editor.action.clipboardCutAction",
        when: ({ isReadOnly, hasSelection }) => !isReadOnly && hasSelection,
      },
      { command: "editor.action.clipboardCopyAction", when: ({ hasSelection }) => hasSelection },
      { command: "editor.action.clipboardPasteAction", when: ({ isReadOnly }) => !isReadOnly },
      { command: "editor.action.selectAll", when: ({ hasSelection }) => !hasSelection },
    ],
    [
      { command: "marrow.live.invite", submenu: "Ask to come here", label: "Everyone" },
      { command: "marrow.live.invitePerson", submenu: "Ask to come here", label: "Choose…" },
    ],
    [
      { command: "git.openChange", when: ({ path }) => path !== undefined },
      {
        command: "workbench.action.findInFiles",
        label: "Find in files",
        when: ({ hasSelection }) => hasSelection,
      },
      { command: "workbench.action.showCommands" },
    ],
  );

  defineMenu(
    "editor.lines",
    [
      {
        command: "marrow.line.select",
        label: "Select line",
        run: ({ line }) => selectLine(line),
      },
      {
        command: "marrow.line.copyPlace",
        label: "Copy path and line",
        when: ({ path }) => path !== undefined,
        run: ({ path, line }) => copy(`${nameOf(path!)}:${line}`, "path and line"),
      },
    ],
    [
      { command: "marrow.line.fold", label: "Fold here", run: () => trigger("editor.fold") },
      { command: "marrow.line.unfold", label: "Unfold here", run: () => trigger("editor.unfold") },
    ],
    [
      {
        command: "editor.action.toggleMinimap",
        submenu: "Show",
        label: "Overview at the right",
      },
      { command: "editor.action.toggleWordWrap", submenu: "Show", label: "Long lines wrapped" },
      { command: "breadcrumbs.toggle", submenu: "Show", label: "Path above the text" },
    ],
  );

  defineMenu(
    "editor.change",
    [
      {
        command: "marrow.change.open",
        label: "Show what changed",
        run: ({ path }) => useEditors.getState().open({ type: "diff", path, staged: false }),
      },
      {
        command: "marrow.change.takeBack",
        label: "Take this change back",
        run: ({ path, line }) => takeBackChange(path, line),
      },
      {
        command: "marrow.change.copyOld",
        label: "Copy what was there",
        when: ({ line }) => {
          const editor = activeCodeEditor();
          const change = editor && changeAt(editor, line);
          return change !== undefined && change.original[1] >= change.original[0];
        },
        run: async ({ path, line }) => {
          const editor = activeCodeEditor();
          const change = editor && changeAt(editor, line);
          if (change) copy(await textBefore(path, change), "what was there");
        },
      },
    ],
    [
      { command: "editor.action.dirtydiff.next", label: "Next change" },
      { command: "editor.action.dirtydiff.previous", label: "Previous change" },
      {
        command: "marrow.change.stageFile",
        label: "Stage this file",
        run: ({ path }) => {
          const { status } = useGit.getState();
          const own = status?.changes.filter((one) => samePath(pathInProject(one), path));
          return stage(own?.filter(({ staged }) => !staged) ?? []);
        },
      },
    ],
  );
}
