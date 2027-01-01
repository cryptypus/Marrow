// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const completionProviders: { language: string; provider: { provideCompletionItems: Function } }[] = [];
const codeLensProviders: { language: string; provider: { provideCodeLenses: Function } }[] = [];
const decorationSets: unknown[][] = [];

const fakeModel = {
  getLanguageId: () => "typescript",
  getWordUntilPosition: () => ({ startColumn: 1, endColumn: 3 }),
  getLineCount: () => 2,
  getLineContent: (line: number) => (line === 1 ? "// TODO: refactor" : "const x = 1;"),
};

const fakeEditor = {
  getModel: () => fakeModel,
  createDecorationsCollection: () => ({
    set: (items: unknown[]) => decorationSets.push(items),
    clear: () => decorationSets.push([]),
  }),
  onDidChangeModel: () => ({ dispose: () => undefined }),
  onDidChangeModelContent: () => ({ dispose: () => undefined }),
  onDidDispose: () => ({ dispose: () => undefined }),
};

vi.mock("../../src/editors/monaco", () => ({
  monaco: {
    Range: class {
      constructor(
        public startLineNumber: number,
        public startColumn: number,
        public endLineNumber: number,
        public endColumn: number,
      ) {}
    },
    languages: {
      getLanguages: () => [{ id: "typescript" }, { id: "rust" }],
      CompletionItemKind: { Snippet: 27 },
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      registerCompletionItemProvider: (language: string, provider: { provideCompletionItems: Function }) => {
        const entry = { language, provider };
        completionProviders.push(entry);
        return {
          dispose: () => {
            const idx = completionProviders.indexOf(entry);
            if (idx >= 0) completionProviders.splice(idx, 1);
          },
        };
      },
      registerCodeLensProvider: (language: string, provider: { provideCodeLenses: Function }) => {
        const entry = { language, provider };
        codeLensProviders.push(entry);
        return {
          dispose: () => {
            const idx = codeLensProviders.indexOf(entry);
            if (idx >= 0) codeLensProviders.splice(idx, 1);
          },
        };
      },
    },
    editor: {
      registerCommand: () => ({ dispose: () => undefined }),
      getEditors: () => [fakeEditor],
      onDidCreateEditor: () => ({ dispose: () => undefined }),
    },
  },
}));

import { startPluginEditorFeatures } from "../../src/plugins/editorFeatures";
import { usePlugins } from "../../src/plugins/store";

describe("plugin Monaco editor features", () => {
  it("registers snippets, CodeLens, and decorations for enabled plugins and cleans up when disabled", () => {
    startPluginEditorFeatures();

    usePlugins.setState({
      manifests: [
        {
          apiVersion: 2,
          id: "todo-tools",
          name: "TODO Tools",
          commands: [{ id: "inspect", title: "Inspect", actions: [{ type: "toggleSidebar" }] }],
          snippets: [
            {
              language: "typescript",
              prefix: "todo",
              body: "// TODO: $1",
              description: "Insert a TODO comment",
            },
          ],
          codeLens: [
            { language: "*", pattern: "TODO", title: "Inspect TODO", command: "inspect" },
          ],
          decorations: [
            {
              id: "todo-highlight",
              language: "*",
              pattern: "TODO",
              backgroundColor: "#332200",
              afterText: "pending",
            },
          ],
        },
      ],
      disabledIds: [],
    });

    // Snippets registered for typescript.
    const tsSnippets = completionProviders.find((p) => p.language === "typescript");
    expect(tsSnippets).toBeDefined();
    const completionResult = tsSnippets!.provider.provideCompletionItems(fakeModel, {
      lineNumber: 2,
      column: 3,
    }) as { suggestions: { label: string; insertText: string }[] };
    expect(completionResult.suggestions).toHaveLength(1);
    expect(completionResult.suggestions[0]?.label).toBe("todo");
    expect(completionResult.suggestions[0]?.insertText).toBe("// TODO: $1");

    // CodeLens registered and matches line 1.
    const tsLens = codeLensProviders.find((p) => p.language === "typescript");
    expect(tsLens).toBeDefined();
    const lensResult = tsLens!.provider.provideCodeLenses(fakeModel) as {
      lenses: { range: { startLineNumber: number }; command: { title: string; arguments: string[] } }[];
    };
    expect(lensResult.lenses).toHaveLength(1);
    expect(lensResult.lenses[0]?.range.startLineNumber).toBe(1);
    expect(lensResult.lenses[0]?.command.title).toBe("Inspect TODO");
    expect(lensResult.lenses[0]?.command.arguments).toEqual(["plugin.todo-tools.inspect"]);

    // Decorations applied to line 1 and style element injected.
    const lastDecs = decorationSets.at(-1) as { range: { startLineNumber: number } }[];
    expect(lastDecs).toHaveLength(1);
    expect(lastDecs[0]?.range.startLineNumber).toBe(1);
    expect(document.querySelector("style[data-plugin-decorations]")?.textContent).toContain(
      "background-color:#332200",
    );

    // Disabling the plugin disposes all providers, clears decorations, and removes style element.
    usePlugins.setState({ disabledIds: ["todo-tools"] });
    expect(completionProviders).toHaveLength(0);
    expect(codeLensProviders).toHaveLength(0);
    expect(decorationSets.at(-1)).toEqual([]);
    expect(document.querySelector("style[data-plugin-decorations]")).toBeNull();
  });
});
