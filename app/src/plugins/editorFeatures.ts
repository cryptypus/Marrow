/**
 * Bridges enabled plugin language contributions (snippets, CodeLens, and decorations)
 * into Monaco editors, disposing and re-registering cleanly whenever plugins change.
 */
import { runCommand } from "../commands/registry";
import { monaco } from "../editors/monaco";
import type { PluginDecoration, PluginManifest } from "./manifest";
import { enabledManifests, pluginCommand, usePlugins } from "./store";

const disposables: monaco.IDisposable[] = [];
const decorationCollections = new Map<
  monaco.editor.ICodeEditor,
  monaco.editor.IEditorDecorationsCollection
>();
let styleElement: HTMLStyleElement | null = null;
let started = false;

function matchesLanguage(spec: string, languageId: string): boolean {
  return spec === "*" || spec === languageId;
}

function allLanguages(): string[] {
  return monaco.languages.getLanguages().map(({ id }) => id);
}

function decorationClassName(pluginId: string, decId: string): string {
  return `marrow-plugin-dec-${pluginId}-${decId}`.replaceAll(/[^a-zA-Z0-9_-]/g, "_");
}

function syncDecorationStyles(active: PluginManifest[]) {
  if (typeof document === "undefined") return;
  const rules: string[] = [];
  for (const manifest of active) {
    for (const dec of manifest.decorations ?? []) {
      const cls = decorationClassName(manifest.id, dec.id);
      const decls: string[] = [];
      if (dec.backgroundColor) decls.push(`background-color:${dec.backgroundColor};`);
      if (dec.borderColor) decls.push(`outline:1px solid ${dec.borderColor};border-radius:2px;`);
      if (dec.color) decls.push(`color:${dec.color} !important;`);
      if (decls.length > 0) rules.push(`.${cls}{${decls.join("")}}`);
      if (dec.afterText) {
        rules.push(
          `.${cls}-after::after{content:${JSON.stringify(` ${dec.afterText}`)};color:var(--text-secondary);font-style:italic;opacity:0.85;}`,
        );
      }
    }
  }
  if (rules.length === 0) {
    styleElement?.remove();
    styleElement = null;
    return;
  }
  if (!styleElement) {
    styleElement = document.createElement("style");
    styleElement.dataset["pluginDecorations"] = "";
    document.head.appendChild(styleElement);
  }
  styleElement.textContent = rules.join("\n");
}

function applyDecorationsToEditor(editor: monaco.editor.ICodeEditor, active: PluginManifest[]) {
  const model = editor.getModel();
  let collection = decorationCollections.get(editor);
  if (!model) {
    collection?.clear();
    return;
  }
  const languageId = model.getLanguageId();
  const entries: { pluginId: string; dec: PluginDecoration }[] = [];
  for (const manifest of active) {
    for (const dec of manifest.decorations ?? []) {
      if (matchesLanguage(dec.language, languageId)) {
        entries.push({ pluginId: manifest.id, dec });
      }
    }
  }
  if (entries.length === 0) {
    collection?.clear();
    return;
  }
  if (!collection) {
    collection = editor.createDecorationsCollection([]);
    decorationCollections.set(editor, collection);
  }
  const lineCount = Math.min(model.getLineCount(), 5000);
  const next: monaco.editor.IModelDeltaDecoration[] = [];
  for (const { pluginId, dec } of entries) {
    const cls = decorationClassName(pluginId, dec.id);
    let regex: RegExp;
    try {
      regex = new RegExp(dec.pattern, "g");
    } catch {
      continue;
    }
    for (let line = 1; line <= lineCount && next.length < 500; line += 1) {
      const content = model.getLineContent(line);
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(content)) !== null && next.length < 500) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        const startColumn = match.index + 1;
        const endColumn = startColumn + match[0].length;
        next.push({
          range: new monaco.Range(line, startColumn, line, endColumn),
          options: {
            inlineClassName: cls,
            ...(dec.afterText ? { afterContentClassName: `${cls}-after` } : {}),
          },
        });
      }
    }
  }
  collection.set(next);
}

function registerProviders(active: PluginManifest[]) {
  while (disposables.length > 0) disposables.pop()?.dispose();
  syncDecorationStyles(active);

  // 1. Snippets
  const hasSnippets = active.some((m) => (m.snippets?.length ?? 0) > 0);
  if (hasSnippets) {
    const languages = new Set<string>();
    for (const manifest of active) {
      for (const snippet of manifest.snippets ?? []) {
        if (snippet.language === "*") {
          for (const lang of allLanguages()) languages.add(lang);
        } else {
          languages.add(snippet.language);
        }
      }
    }
    for (const language of languages) {
      disposables.push(
        monaco.languages.registerCompletionItemProvider(language, {
          provideCompletionItems(model, position) {
            const word = model.getWordUntilPosition(position);
            const range = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endColumn: word.endColumn,
            };
            const suggestions: monaco.languages.CompletionItem[] = [];
            for (const manifest of active) {
              for (const snippet of manifest.snippets ?? []) {
                if (!matchesLanguage(snippet.language, model.getLanguageId())) continue;
                suggestions.push({
                  label: snippet.prefix,
                  kind: monaco.languages.CompletionItemKind.Snippet,
                  insertText: snippet.body,
                  insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                  documentation: snippet.description
                    ? `${snippet.description} (${manifest.name})`
                    : manifest.name,
                  detail: manifest.name,
                  range,
                });
              }
            }
            return { suggestions };
          },
        }),
      );
    }
  }

  // 2. CodeLens
  const hasCodeLens = active.some((m) => (m.codeLens?.length ?? 0) > 0);
  if (hasCodeLens) {
    const languages = new Set<string>();
    for (const manifest of active) {
      for (const lens of manifest.codeLens ?? []) {
        if (lens.language === "*") {
          for (const lang of allLanguages()) languages.add(lang);
        } else {
          languages.add(lens.language);
        }
      }
    }
    const runnerId = "marrow.plugins.runCodeLens";
    disposables.push(
      monaco.editor.registerCommand(runnerId, (_accessor, fullCommandId: unknown) => {
        if (typeof fullCommandId === "string") runCommand(fullCommandId);
      }),
    );
    for (const language of languages) {
      disposables.push(
        monaco.languages.registerCodeLensProvider(language, {
          provideCodeLenses(model) {
            const lenses: monaco.languages.CodeLens[] = [];
            const lineCount = Math.min(model.getLineCount(), 5000);
            for (const manifest of active) {
              for (const spec of manifest.codeLens ?? []) {
                if (!matchesLanguage(spec.language, model.getLanguageId())) continue;
                let regex: RegExp;
                try {
                  regex = new RegExp(spec.pattern);
                } catch {
                  continue;
                }
                const fullCmd = pluginCommand(manifest.id, spec.command);
                for (let line = 1; line <= lineCount && lenses.length < 200; line += 1) {
                  if (regex.test(model.getLineContent(line))) {
                    lenses.push({
                      range: {
                        startLineNumber: line,
                        startColumn: 1,
                        endLineNumber: line,
                        endColumn: 1,
                      },
                      command: {
                        id: runnerId,
                        title: spec.title,
                        arguments: [fullCmd],
                      },
                    });
                  }
                }
              }
            }
            return { lenses, dispose: () => undefined };
          },
        }),
      );
    }
  }

  // 3. Decorations on existing & newly created editors
  const refreshAllEditors = () => {
    for (const editor of monaco.editor.getEditors()) {
      applyDecorationsToEditor(editor, active);
    }
  };
  refreshAllEditors();

  const attachEditor = (editor: monaco.editor.ICodeEditor) => {
    applyDecorationsToEditor(editor, active);
    let debounceTimer: number | undefined;
    const schedule = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => applyDecorationsToEditor(editor, active), 150);
    };
    disposables.push(editor.onDidChangeModel(() => applyDecorationsToEditor(editor, active)));
    disposables.push(editor.onDidChangeModelContent(schedule));
    disposables.push(
      editor.onDidDispose(() => {
        window.clearTimeout(debounceTimer);
        decorationCollections.delete(editor);
      }),
    );
  };
  for (const editor of monaco.editor.getEditors()) attachEditor(editor);
  disposables.push(monaco.editor.onDidCreateEditor(attachEditor));
}

export function startPluginEditorFeatures() {
  if (started || typeof window === "undefined") return;
  started = true;
  registerProviders(enabledManifests());
  usePlugins.subscribe((state, before) => {
    if (state.manifests === before.manifests && state.disabledIds === before.disabledIds) return;
    registerProviders(enabledManifests(state));
  });
}
