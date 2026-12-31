/** Between the protocol's words for things and Monaco's. Positions count from 0 there, 1 here. */
import type * as lsp from "vscode-languageserver-protocol";

import { documentId, modelOf, pathOfUri } from "../documents/documents";
import type { TextChange } from "../documents/edits";
import { monaco } from "../editors/monaco";

export const toRange = ({ start, end }: lsp.Range): monaco.IRange => ({
  startLineNumber: start.line + 1,
  startColumn: start.character + 1,
  endLineNumber: end.line + 1,
  endColumn: end.character + 1,
});

export const fromPosition = ({ lineNumber, column }: monaco.IPosition): lsp.Position => ({
  line: lineNumber - 1,
  character: column - 1,
});

export const fromRange = (range: monaco.IRange): lsp.Range => ({
  start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
  end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
});

/** The file's address as Monaco has it, however the server writes it. */
export function toUri(uri: string): monaco.Uri {
  const parsed = monaco.Uri.parse(uri);
  if (parsed.scheme !== "file") return parsed;
  const path = pathOfUri(parsed);
  return modelOf(documentId(path))?.uri ?? monaco.Uri.file(path);
}

export const pathOf = (uri: string) => pathOfUri(monaco.Uri.parse(uri));

const { MarkerSeverity } = monaco;
const SEVERITIES = [
  MarkerSeverity.Error,
  MarkerSeverity.Error,
  MarkerSeverity.Warning,
  MarkerSeverity.Info,
  MarkerSeverity.Hint,
];

export function toMarker(diagnostic: lsp.Diagnostic): monaco.editor.IMarkerData {
  const {
    severity = 1,
    message,
    source,
    code,
    codeDescription,
    tags,
    relatedInformation,
  } = diagnostic;
  const words = typeof message === "string" ? message : (message as { value: string }).value;
  return {
    ...toRange(diagnostic.range),
    severity: SEVERITIES[severity] ?? MarkerSeverity.Error,
    message: words,
    ...(source ? { source } : {}),
    ...(code === undefined
      ? {}
      : {
          code: codeDescription
            ? { value: String(code), target: monaco.Uri.parse(codeDescription.href) }
            : String(code),
        }),
    ...(tags ? { tags: tags as unknown as monaco.MarkerTag[] } : {}),
    ...(relatedInformation
      ? {
          relatedInformation: relatedInformation.map(({ location, message: related }) => ({
            ...toRange(location.range),
            resource: toUri(location.uri),
            message: related,
          })),
        }
      : {}),
  };
}

type Markup = lsp.MarkupContent | lsp.MarkedString | lsp.MarkedString[] | undefined;

/** Never trusted: a server can pass on text from anywhere. */
export function toMarkdown(content: Markup): monaco.IMarkdownString[] {
  if (content === undefined) return [];
  if (Array.isArray(content)) return content.flatMap(toMarkdown);
  if (typeof content === "string") return content === "" ? [] : [{ value: content }];
  if ("language" in content) {
    return [{ value: `\`\`\`${content.language}\n${content.value}\n\`\`\`` }];
  }
  if (content.value.trim() === "") return [];
  return content.kind === "markdown"
    ? [{ value: content.value }]
    : [{ value: `\`\`\`plaintext\n${content.value}\n\`\`\`` }];
}

const { CompletionItemKind: Kind, CompletionItemInsertTextRule } = monaco.languages;
const COMPLETION_KINDS = [
  Kind.Text,
  Kind.Text,
  Kind.Method,
  Kind.Function,
  Kind.Constructor,
  Kind.Field,
  Kind.Variable,
  Kind.Class,
  Kind.Interface,
  Kind.Module,
  Kind.Property,
  Kind.Unit,
  Kind.Value,
  Kind.Enum,
  Kind.Keyword,
  Kind.Snippet,
  Kind.Color,
  Kind.File,
  Kind.Reference,
  Kind.Folder,
  Kind.EnumMember,
  Kind.Constant,
  Kind.Struct,
  Kind.Event,
  Kind.Operator,
  Kind.TypeParameter,
];

type EditRange = lsp.Range | { insert: lsp.Range; replace: lsp.Range };
const toEditRange = (range: EditRange) =>
  "insert" in range
    ? { insert: toRange(range.insert), replace: toRange(range.replace) }
    : toRange(range);

/** What a completion adds beyond its name comes later, when the item is looked at. */
export function completionDetails(
  item: lsp.CompletionItem,
): Pick<monaco.languages.CompletionItem, "detail" | "documentation" | "additionalTextEdits"> {
  const [documentation] = toMarkdown(item.documentation);
  return {
    ...(item.detail ? { detail: item.detail } : {}),
    ...(documentation ? { documentation } : {}),
    ...(item.additionalTextEdits
      ? {
          additionalTextEdits: item.additionalTextEdits.map(({ range, newText }) => ({
            range: toRange(range),
            text: newText,
          })),
        }
      : {}),
  };
}

export function toCompletion(
  item: lsp.CompletionItem,
  word: monaco.IRange,
  defaults: lsp.CompletionList["itemDefaults"],
): monaco.languages.CompletionItem {
  const { textEdit, labelDetails, label } = item;
  const edit = textEdit && ("range" in textEdit ? textEdit.range : textEdit);
  const range = edit ?? defaults?.editRange;
  const isSnippet = (item.insertTextFormat ?? defaults?.insertTextFormat) === 2;
  const characters = item.commitCharacters ?? defaults?.commitCharacters;
  return {
    label: labelDetails ? { label, ...labelDetails } : label,
    kind: COMPLETION_KINDS[item.kind ?? 1] ?? Kind.Text,
    insertText:
      textEdit?.newText ??
      (defaults?.editRange ? item.textEditText : undefined) ??
      item.insertText ??
      label,
    range: range ? toEditRange(range) : word,
    ...(isSnippet ? { insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet } : {}),
    ...(item.sortText ? { sortText: item.sortText } : {}),
    ...(item.filterText ? { filterText: item.filterText } : {}),
    ...(item.preselect ? { preselect: true } : {}),
    ...(characters ? { commitCharacters: characters } : {}),
    ...(item.deprecated || item.tags?.includes(1)
      ? { tags: [monaco.languages.CompletionItemTag.Deprecated] }
      : {}),
    // The only commands that make sense here ask for more help.
    ...(item.command && /trigger(?:Suggest|ParameterHints)$/.test(item.command.command)
      ? { command: { id: item.command.command, title: "" } }
      : {}),
    ...completionDetails(item),
  };
}

export function toSymbol(
  symbol: lsp.DocumentSymbol | lsp.SymbolInformation,
): monaco.languages.DocumentSymbol {
  const base = {
    name: symbol.name,
    // Monaco counts the kinds from 0.
    kind: symbol.kind - 1,
    tags: (symbol.tags ?? []) as unknown as monaco.languages.SymbolTag[],
  };
  if ("location" in symbol) {
    const range = toRange(symbol.location.range);
    return { ...base, detail: "", range, selectionRange: range };
  }
  return {
    ...base,
    detail: symbol.detail ?? "",
    range: toRange(symbol.range),
    selectionRange: toRange(symbol.selectionRange),
    children: (symbol.children ?? []).map(toSymbol),
  };
}

/** The changes of an edit, and the versions of the files they were made for. */
export function toChanges(edit: lsp.WorkspaceEdit) {
  const changes: TextChange[] = [];
  const versions: Record<string, number> = {};
  const add = (uri: string, edits: { range: lsp.Range; newText?: string }[]) => {
    const path = pathOfUri(toUri(uri));
    for (const { range, newText = "" } of edits) {
      changes.push({ path, range: toRange(range), text: newText });
    }
    return path;
  };
  if (edit.documentChanges) {
    for (const change of edit.documentChanges) {
      // Marrow tells servers that it cannot create or rename files for them.
      if (!("textDocument" in change)) throw new Error("This change needs more than text edits.");
      const { uri, version } = change.textDocument;
      const path = add(uri, change.edits as { range: lsp.Range; newText?: string }[]);
      if (typeof version === "number") versions[path] = version;
    }
  } else for (const [uri, edits] of Object.entries(edit.changes ?? {})) add(uri, edits);
  return { changes, versions };
}

export const toTextEdits = (edits: lsp.TextEdit[] | null) =>
  (edits ?? []).map(({ range, newText }) => ({ range: toRange(range), text: newText }));
