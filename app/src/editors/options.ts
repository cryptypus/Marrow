/** How code editors look and behave, from the settings. */
import { onDidOpen } from "../documents/documents";
import { pluginAppearance } from "../plugins/store";
import { setting, useSettings } from "../stores/settings";
import type { Settings } from "../settings/schema";
import type { monaco } from "./monaco";

export const CODE_FONT = '"JetBrains Mono Variable", "Cascadia Code", Menlo, Consolas, monospace';

export const codeFont = (settings: Settings) => {
  const plugin = pluginAppearance()?.codeFont;
  if (plugin) return `"${plugin}", ${CODE_FONT}`;
  const own = settings["editor.fontFamily"].trim();
  return own === "" ? CODE_FONT : `${own}, ${CODE_FONT}`;
};

export function editorOptions(settings: Settings): monaco.editor.IEditorOptions {
  return {
    fontFamily: codeFont(settings),
    fontSize: pluginAppearance()?.codeSize ?? settings["editor.fontSize"],
    lineHeight: settings["editor.lineHeight"],
    fontLigatures: settings["editor.fontLigatures"],
    wordWrap: settings["editor.wordWrap"],
    lineNumbers: settings["editor.lineNumbers"],
    minimap: { enabled: settings["editor.minimap.enabled"] },
    stickyScroll: { enabled: settings["editor.stickyScroll.enabled"] },
    renderWhitespace: settings["editor.renderWhitespace"],
    bracketPairColorization: { enabled: true },
    guides: { indentation: true, bracketPairs: "active" },
    smoothScrolling: false,
    scrollBeyondLastLine: true,
    glyphMargin: true,
    renderLineHighlight: "all",
    linkedEditing: true,
    formatOnPaste: false,
    padding: { top: 4 },
    fixedOverflowWidgets: true,
    // Marrow shows its own menu.
    contextmenu: false,
    // Everything Monaco can switch off to stay quick in files of many megabytes.
    largeFileOptimizations: true,
    maxTokenizationLineLength: 20_000,
    occurrencesHighlight: "singleFile",
  } as monaco.editor.IEditorOptions;
}

function indent(model: monaco.editor.ITextModel) {
  const insertSpaces = setting("editor.insertSpaces");
  const tabSize = setting("editor.tabSize");
  if (setting("editor.detectIndentation")) model.detectIndentation(insertSpaces, tabSize);
  else model.updateOptions({ insertSpaces, tabSize, indentSize: tabSize });
}

export function watchIndentation() {
  onDidOpen((_, model) => indent(model));
}

export const useEditorOptions = () => editorOptions(useSettings((state) => state.values));
