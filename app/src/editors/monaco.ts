/** Loads Monaco with its languages, and gives it the window's colours. */
import * as monaco from "monaco-editor/editor/editor.api";
// oxlint-disable import/default, import/no-named-as-default -- Vite makes the default exports
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker?worker";
// oxlint-enable import/default, import/no-named-as-default
import "./features";
import "monaco-editor/languages/definitions/register.all";
import { css, html, json, typescript } from "monaco-editor/languages/register.all";

import { ayuPalette, codeRules } from "../themes/ayu";
import { pluginAppearance } from "../plugins/store";
import { addLanguages } from "./moreLanguages";
import { settingsSchema } from "../settings/jsonSchema";

const WORKERS: Record<string, new () => Worker> = {
  css: CssWorker,
  scss: CssWorker,
  less: CssWorker,
  html: HtmlWorker,
  handlebars: HtmlWorker,
  razor: HtmlWorker,
  json: JsonWorker,
  typescript: TypeScriptWorker,
  javascript: TypeScriptWorker,
};

self.MonacoEnvironment = { getWorker: (_id, label) => new (WORKERS[label] ?? EditorWorker)() };

addLanguages(monaco);

// Letters measured before the code font has arrived are those of another font, and the cursor then
// stands beside where it should. Parts of a font can also arrive later. Tests have no fonts.
(document.fonts as FontFaceSet | undefined)?.addEventListener("loadingdone", () =>
  monaco.editor.remeasureFonts(),
);

json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: true,
  trailingCommas: "ignore",
  schemas: [
    { uri: "marrow://settings", fileMatch: ["**/settings.json"], schema: settingsSchema() },
  ],
});

// Monaco sees single files, so it would call every import an error. A language server knows the
// project; without one, only mistakes in the syntax are certain.
for (const defaults of [typescript.typescriptDefaults, typescript.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
  defaults.setCompilerOptions({
    allowNonTsExtensions: true,
    allowJs: true,
    target: typescript.ScriptTarget.ESNext,
    jsx: typescript.JsxEmit.Preserve,
  });
}

/** Turns Monaco's own help for a language off while a language server gives better help. */
export function useBuiltInHelp(language: string, on: boolean) {
  const isTypeScript = language === "typescript";
  if (isTypeScript || language === "javascript") {
    const { typescriptDefaults, javascriptDefaults } = typescript;
    (isTypeScript ? typescriptDefaults : javascriptDefaults).setModeConfiguration({
      completionItems: on,
      hovers: on,
      documentSymbols: on,
      definitions: on,
      references: on,
      documentHighlights: on,
      rename: on,
      diagnostics: on,
      documentRangeFormattingEdits: on,
      signatureHelp: on,
      onTypeFormattingEdits: on,
      codeActions: on,
      inlayHints: false,
    });
    return;
  }
  const others = { css: css.cssDefaults, scss: css.scssDefaults, less: css.lessDefaults };
  const defaults =
    others[language as keyof typeof others] ??
    { html: html.htmlDefaults, json: json.jsonDefaults }[language];
  if (!defaults) return;
  const all = Object.keys(defaults.modeConfiguration).map((key) => [key, on] as const);
  defaults.setModeConfiguration(Object.fromEntries(all));
}

/** Takes the colours of the current theme. */
export function applyTheme() {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => {
    const value = style.getPropertyValue(name).trim();
    // The build shortens colours, but Monaco only accepts the long form.
    return value.length === 4 || value.length === 5 ? value.replaceAll(/[\da-f]/gi, "$&$&") : value;
  };
  const theme = document.documentElement.dataset.theme ?? "dark";
  const light = theme.endsWith("light");
  const contrast = theme.startsWith("high-contrast");
  const colors: Record<string, string> = {
    "editor.background": color("--editor"),
    "editor.foreground": color("--text-primary"),
    "editor.selectionBackground": color("--selection"),
    "editor.lineHighlightBackground": color("--line-active"),
    "editor.lineHighlightBorder": "#00000000",
    "editorLineNumber.foreground": color("--line-number"),
    "editorLineNumber.activeForeground": color("--text-primary"),
    "editorCursor.foreground": color("--accent"),
    "editorWidget.background": color("--overlay"),
    "editorWidget.border": color("--border"),
    "editorHoverWidget.background": color("--overlay"),
    "editorHoverWidget.border": color("--border"),
    "editorSuggestWidget.background": color("--overlay"),
    "editorSuggestWidget.border": color("--border"),
    "editorStickyScroll.background": color("--editor"),
    "editorGutter.background": color("--editor"),
    "minimap.background": color("--editor"),
    "input.background": color("--editor"),
    "input.border": color("--border"),
    "menu.background": color("--overlay"),
    "menu.foreground": color("--text-primary"),
    "menu.border": color("--border"),
    "widget.shadow": "#00000040",
    focusBorder: color("--accent"),
    "peekViewEditor.background": color("--panel"),
    "peekViewResult.background": color("--panel"),
    "peekViewTitle.background": color("--panel"),
    "peekView.border": color("--control-border"),
  };
  const palette = ayuPalette();
  if (palette) {
    const { syntax, find } = palette;
    Object.assign(colors, {
      "editor.findMatchBackground": find.active,
      "editor.findMatchHighlightBackground": find.others,
      "editorBracketHighlight.foreground1": syntax.func,
      "editorBracketHighlight.foreground2": syntax.constant,
      "editorBracketHighlight.foreground3": syntax.entity,
      "editorError.foreground": color("--critical"),
      "editorWarning.foreground": color("--medium"),
      "editorInfo.foreground": color("--low"),
    });
  }
  const rules = new Map((palette ? codeRules(palette) : []).map((rule) => [rule.token, rule]));
  if (!contrast) {
    for (const [token, foreground] of Object.entries(pluginAppearance()?.syntax ?? {})) {
      rules.set(token, { token, foreground: foreground.slice(1) });
    }
  }
  monaco.editor.defineTheme("marrow", {
    base: contrast ? (light ? "hc-light" : "hc-black") : light ? "vs" : "vs-dark",
    inherit: true,
    rules: [...rules.values()],
    colors: contrast ? { "editorCursor.foreground": color("--accent") } : colors,
  });
  monaco.editor.setTheme("marrow");
}

export { monaco };
