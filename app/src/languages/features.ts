/** Connects what a server can do with the parts of Monaco that show it. */
import type * as lsp from "vscode-languageserver-protocol";

import { monaco } from "../editors/monaco";
import { messageOf } from "../host/bridge";
import { notify } from "../stores/notifications";
import type { LanguageClient } from "./client";
import { isStale } from "./connection";
import {
  completionDetails,
  fromPosition,
  fromRange,
  toCompletion,
  toMarkdown,
  toRange,
  toSymbol,
  toTextEdits,
} from "./convert";

type Model = monaco.editor.ITextModel;
type Position = monaco.Position;
type Token = monaco.CancellationToken;

const { languages } = monaco;

const document = (model: Model) => ({ textDocument: { uri: model.uri.toString() } });
const at = (model: Model, position: Position) => ({
  ...document(model),
  position: fromPosition(position),
});

function signalOf(token: Token): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) controller.abort();
  token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}

/** Code actions that were offered, until others are. */
const offered = new Map<string, () => Promise<void>>();
let lastAction = 0;

monaco.editor.registerCommand("marrow.codeAction", (_, id: string) => {
  offered
    .get(id)?.()
    .catch((error: unknown) => notify(messageOf(error)));
});

export function registerFeatures(client: LanguageClient): monaco.IDisposable[] {
  const { capabilities: can, connection } = client;
  const selector = client.languages;
  const found: monaco.IDisposable[] = [];

  /** An answer that failed or came too late shows nothing, like no answer. */
  const ask = async <T>(method: string, params: unknown, token: Token): Promise<T | null> => {
    try {
      const answer = await connection.request<T | null>(method, params, signalOf(token));
      return token.isCancellationRequested ? null : answer;
    } catch (error) {
      if (!isStale(error)) console.debug(method, error);
      return null;
    }
  };

  if (can.completionProvider) {
    const { triggerCharacters, resolveProvider } = can.completionProvider;
    const sources = new WeakMap<monaco.languages.CompletionItem, lsp.CompletionItem>();
    found.push(
      languages.registerCompletionItemProvider(selector, {
        ...(triggerCharacters ? { triggerCharacters } : {}),
        provideCompletionItems: async (model, position, context, token) => {
          const { triggerKind, triggerCharacter } = context;
          const result = await ask<lsp.CompletionItem[] | lsp.CompletionList>(
            "textDocument/completion",
            {
              ...at(model, position),
              context: {
                triggerKind: triggerKind + 1,
                ...(triggerCharacter ? { triggerCharacter } : {}),
              },
            },
            token,
          );
          if (!result) return undefined;
          const list = Array.isArray(result) ? { items: result, isIncomplete: false } : result;
          const word = model.getWordUntilPosition(position);
          const range = {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn: word.startColumn,
            endColumn: word.endColumn,
          };
          const suggestions = list.items.map((item) => {
            const suggestion = toCompletion(item, range, list.itemDefaults);
            sources.set(suggestion, item);
            return suggestion;
          });
          return { suggestions, incomplete: list.isIncomplete };
        },
        ...(resolveProvider
          ? {
              resolveCompletionItem: async (
                item: monaco.languages.CompletionItem,
                token: Token,
              ) => {
                const source = sources.get(item);
                if (!source) return item;
                const more = await ask<lsp.CompletionItem>("completionItem/resolve", source, token);
                return more ? { ...item, ...completionDetails(more) } : item;
              },
            }
          : {}),
      }),
    );
  }

  if (can.hoverProvider) {
    found.push(
      languages.registerHoverProvider(selector, {
        provideHover: async (model, position, token) => {
          const hover = await ask<lsp.Hover>("textDocument/hover", at(model, position), token);
          if (!hover) return null;
          const contents = toMarkdown(hover.contents);
          return { contents, ...(hover.range ? { range: toRange(hover.range) } : {}) };
        },
      }),
    );
  }

  if (can.signatureHelpProvider) {
    const { triggerCharacters = [], retriggerCharacters = [] } = can.signatureHelpProvider;
    found.push(
      languages.registerSignatureHelpProvider(selector, {
        signatureHelpTriggerCharacters: triggerCharacters,
        signatureHelpRetriggerCharacters: retriggerCharacters,
        provideSignatureHelp: async (model, position, token) => {
          const help = await ask<lsp.SignatureHelp>(
            "textDocument/signatureHelp",
            at(model, position),
            token,
          );
          if (!help) return null;
          const signatures = help.signatures.map((signature) => {
            const [documentation] = toMarkdown(signature.documentation);
            const { activeParameter } = signature;
            return {
              label: signature.label,
              ...(documentation ? { documentation } : {}),
              ...(typeof activeParameter === "number" ? { activeParameter } : {}),
              parameters: (signature.parameters ?? []).map(({ label, documentation: words }) => {
                const [text] = toMarkdown(words);
                return { label, ...(text ? { documentation: text } : {}) };
              }),
            };
          });
          const value = {
            signatures,
            activeSignature: help.activeSignature ?? 0,
            activeParameter: help.activeParameter ?? 0,
          };
          return { value, dispose: () => undefined };
        },
      }),
    );
  }

  const locate = (method: string) => async (model: Model, position: Position, token: Token) => {
    const params = at(model, position);
    const result = await ask<lsp.Location | (lsp.Location | lsp.LocationLink)[]>(
      method,
      params,
      token,
    );
    return client.locations(result);
  };
  if (can.definitionProvider) {
    const provideDefinition = locate("textDocument/definition");
    found.push(languages.registerDefinitionProvider(selector, { provideDefinition }));
  }
  if (can.typeDefinitionProvider) {
    const provideTypeDefinition = locate("textDocument/typeDefinition");
    found.push(languages.registerTypeDefinitionProvider(selector, { provideTypeDefinition }));
  }
  if (can.implementationProvider) {
    const provideImplementation = locate("textDocument/implementation");
    found.push(languages.registerImplementationProvider(selector, { provideImplementation }));
  }
  if (can.referencesProvider) {
    found.push(
      languages.registerReferenceProvider(selector, {
        provideReferences: async (model, position, context, token) => {
          const params = { ...at(model, position), context };
          return client.locations(await ask("textDocument/references", params, token));
        },
      }),
    );
  }
  if (can.documentHighlightProvider) {
    found.push(
      languages.registerDocumentHighlightProvider(selector, {
        provideDocumentHighlights: async (model, position, token) => {
          const params = at(model, position);
          const all = await ask<lsp.DocumentHighlight[]>(
            "textDocument/documentHighlight",
            params,
            token,
          );
          return all?.map(({ range, kind = 1 }) => ({ range: toRange(range), kind: kind - 1 }));
        },
      }),
    );
  }

  if (can.foldingRangeProvider) {
    found.push(
      languages.registerFoldingRangeProvider(selector, {
        provideFoldingRanges: async (model, _, token) => {
          const params = document(model);
          const all = await ask<lsp.FoldingRange[]>("textDocument/foldingRange", params, token);
          return all?.map(({ startLine, endLine, kind }) => ({
            start: startLine + 1,
            end: endLine + 1,
            ...(kind ? { kind: new languages.FoldingRangeKind(kind) } : {}),
          }));
        },
      }),
    );
  }

  if (can.documentSymbolProvider) {
    found.push(
      languages.registerDocumentSymbolProvider(selector, {
        displayName: "server",
        provideDocumentSymbols: async (model, token) => {
          const all = await ask<(lsp.DocumentSymbol | lsp.SymbolInformation)[]>(
            "textDocument/documentSymbol",
            document(model),
            token,
          );
          return all?.map(toSymbol);
        },
      }),
    );
  }

  if (can.renameProvider) {
    const canPrepare = typeof can.renameProvider === "object" && can.renameProvider.prepareProvider;
    found.push(
      languages.registerRenameProvider(selector, {
        provideRenameEdits: async (model, position, newName) => {
          try {
            const params = { ...at(model, position), newName };
            const edit = await connection.request<lsp.WorkspaceEdit | null>(
              "textDocument/rename",
              params,
            );
            // Applied here and not by Monaco, which only knows files that are open.
            if (edit) await client.apply(edit, `Rename to ${newName}`);
            return { edits: [] };
          } catch (error) {
            return { edits: [], rejectReason: messageOf(error) };
          }
        },
        ...(canPrepare
          ? {
              resolveRenameLocation: async (model: Model, position: Position) => {
                type Prepared = lsp.Range | { range: lsp.Range; placeholder: string } | object;
                const word = model.getWordAtPosition(position);
                const own = {
                  range: new monaco.Range(
                    position.lineNumber,
                    word?.startColumn ?? position.column,
                    position.lineNumber,
                    word?.endColumn ?? position.column,
                  ),
                  text: word?.word ?? "",
                };
                try {
                  const result = await connection.request<Prepared | null>(
                    "textDocument/prepareRename",
                    at(model, position),
                  );
                  if (result === null) {
                    return { ...own, rejectReason: "This cannot be renamed." };
                  }
                  if ("placeholder" in result && "range" in result) {
                    const { range, placeholder } = result as {
                      range: lsp.Range;
                      placeholder: string;
                    };
                    return { range: toRange(range), text: placeholder };
                  }
                  if (!("start" in result)) return own;
                  const range = toRange(result as lsp.Range);
                  return { range, text: model.getValueInRange(range) };
                } catch (error) {
                  return { ...own, rejectReason: messageOf(error) };
                }
              },
            }
          : {}),
      }),
    );
  }

  const formatting = (model: Model, options: monaco.languages.FormattingOptions) => ({
    ...document(model),
    options: { ...options },
  });
  if (can.documentFormattingProvider) {
    found.push(
      languages.registerDocumentFormattingEditProvider(selector, {
        displayName: "Language server",
        provideDocumentFormattingEdits: async (model, options, token) =>
          toTextEdits(await ask("textDocument/formatting", formatting(model, options), token)),
      }),
    );
  }
  if (can.documentRangeFormattingProvider) {
    found.push(
      languages.registerDocumentRangeFormattingEditProvider(selector, {
        displayName: "Language server",
        provideDocumentRangeFormattingEdits: async (model, range, options, token) => {
          const params = { ...formatting(model, options), range: fromRange(range) };
          return toTextEdits(await ask("textDocument/rangeFormatting", params, token));
        },
      }),
    );
  }

  if (can.codeActionProvider) {
    const canResolve =
      typeof can.codeActionProvider === "object" && can.codeActionProvider.resolveProvider;
    const perform = async (action: lsp.CodeAction | lsp.Command) => {
      let whole = action;
      if (canResolve && !("edit" in whole && whole.edit) && "data" in whole && whole.data) {
        whole = await connection.request<lsp.CodeAction>("codeAction/resolve", whole);
      }
      if ("edit" in whole && whole.edit) await client.apply(whole.edit, whole.title);
      const command = typeof whole.command === "string" ? (whole as lsp.Command) : whole.command;
      if (!command) return;
      const { command: name, arguments: words } = command as lsp.Command;
      await connection.request("workspace/executeCommand", { command: name, arguments: words });
    };
    found.push(
      languages.registerCodeActionProvider(selector, {
        provideCodeActions: async (model, range, context, token) => {
          const diagnostics = context.markers.map((marker) => ({
            range: fromRange(marker),
            message: marker.message,
            severity: { 8: 1, 4: 2, 2: 3, 1: 4 }[marker.severity] as lsp.DiagnosticSeverity,
            ...(marker.source ? { source: marker.source } : {}),
            ...(marker.code
              ? { code: typeof marker.code === "object" ? marker.code.value : marker.code }
              : {}),
          }));
          const params = {
            ...document(model),
            range: fromRange(range),
            context: {
              diagnostics,
              ...(context.only ? { only: [context.only] } : {}),
              triggerKind: context.trigger,
            },
          };
          const all = await ask<(lsp.CodeAction | lsp.Command)[]>(
            "textDocument/codeAction",
            params,
            token,
          );
          const own: string[] = [];
          const actions = (all ?? []).map((action) => {
            lastAction += 1;
            const id = String(lastAction);
            own.push(id);
            offered.set(id, () => perform(action));
            const { kind, isPreferred, disabled } = action as lsp.CodeAction;
            return {
              title: action.title,
              command: { id: "marrow.codeAction", title: action.title, arguments: [id] },
              ...(kind ? { kind } : {}),
              ...(isPreferred ? { isPreferred } : {}),
              ...(disabled ? { disabled: disabled.reason } : {}),
            };
          });
          return {
            actions,
            // Kept a moment longer, because the list closes before the action runs.
            dispose: () => setTimeout(() => own.forEach((id) => offered.delete(id)), 5_000),
          };
        },
      }),
    );
  }

  if (can.inlayHintProvider) {
    found.push(
      languages.registerInlayHintsProvider(selector, {
        provideInlayHints: async (model, range, token) => {
          const params = { ...document(model), range: fromRange(range) };
          const all = await ask<lsp.InlayHint[]>("textDocument/inlayHint", params, token);
          const hints = (all ?? []).map((hint) => {
            const { label, paddingLeft, paddingRight, kind, position } = hint;
            return {
              label: typeof label === "string" ? label : label.map(({ value }) => value).join(""),
              position: { lineNumber: position.line + 1, column: position.character + 1 },
              ...(kind ? { kind } : {}),
              ...(paddingLeft ? { paddingLeft } : {}),
              ...(paddingRight ? { paddingRight } : {}),
            };
          });
          return { hints, dispose: () => undefined };
        },
      }),
    );
  }

  if (can.semanticTokensProvider) {
    const { legend, full, range } = can.semanticTokensProvider;
    const toTokens = (answer: lsp.SemanticTokens | null) =>
      answer && {
        data: new Uint32Array(answer.data),
        ...(answer.resultId ? { resultId: answer.resultId } : {}),
      };
    if (full) {
      found.push(
        languages.registerDocumentSemanticTokensProvider(selector, {
          getLegend: () => legend,
          provideDocumentSemanticTokens: async (model, _, token) =>
            toTokens(await ask("textDocument/semanticTokens/full", document(model), token)),
          releaseDocumentSemanticTokens: () => undefined,
        }),
      );
    }
    if (range) {
      found.push(
        languages.registerDocumentRangeSemanticTokensProvider(selector, {
          getLegend: () => legend,
          provideDocumentRangeSemanticTokens: async (model, part, token) => {
            const params = { ...document(model), range: fromRange(part) };
            return toTokens(await ask("textDocument/semanticTokens/range", params, token));
          },
        }),
      );
    }
  }
  return found;
}
