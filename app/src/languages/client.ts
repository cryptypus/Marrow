/** One running language server: keeps it informed about open files, and offers what it knows. */
import type * as lsp from "vscode-languageserver-protocol";

import {
  documentId,
  type DocumentState,
  modelOf,
  onDidOpen,
  onDidSave,
  onWillClose,
  openDocument,
  useDocuments,
} from "../documents/documents";
import { applyEdits } from "../documents/edits";
import { setMarkers } from "../editors/internals";
import { monaco } from "../editors/monaco";
import { messageOf, type WatchEvent } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { log } from "../stores/output";
import { useProject } from "../stores/project";
import { baseName, relativeTo } from "../utils/paths";
import { globToRegExp } from "../utils/globs";
import { Connection, isStale, type Program } from "./connection";
import { pathOf, toChanges, toMarker, toRange, toUri } from "./convert";
import { registerFeatures } from "./features";
import { useLanguages } from "./status";

type Model = monaco.editor.ITextModel;

export interface ClientOptions {
  /** Names the server, and tells it from the same one for another folder. */
  id: string;
  name: string;
  languages: string[];
  root: string;
  program: Program;
  options?: unknown;
  onExit: (code: number | null) => void;
}

/** Marrow's names for languages that servers call something else. */
const languageOf = (model: Model) => {
  const language = model.getLanguageId();
  const isReact = /\.[jt]sx$/i.test(model.uri.path);
  if (isReact && (language === "typescript" || language === "javascript"))
    return `${language}react`;
  return language === "shell" ? "shellscript" : language;
};

interface Progress {
  token: string | number;
  value: {
    kind: "begin" | "report" | "end";
    title?: string;
    message?: string;
    percentage?: number;
  };
}

/** How long a server may take for something the user waits for. */
const START_MS = 60_000;
/** How long typing has to pause before problems are asked for. */
const ASK_MS = 200;

const CAPABILITIES: lsp.ClientCapabilities = {
  general: { positionEncodings: ["utf-16"] },
  window: { workDoneProgress: true, showMessage: {} },
  workspace: {
    applyEdit: true,
    configuration: true,
    workspaceFolders: true,
    didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
    workspaceEdit: { documentChanges: true },
    executeCommand: {},
    diagnostics: { refreshSupport: true },
    symbol: {},
  },
  textDocument: {
    synchronization: { didSave: true },
    publishDiagnostics: {
      relatedInformation: true,
      versionSupport: true,
      codeDescriptionSupport: true,
      tagSupport: { valueSet: [1, 2] },
    },
    diagnostic: { relatedDocumentSupport: false },
    completion: {
      contextSupport: true,
      insertTextMode: 1,
      completionItem: {
        snippetSupport: true,
        commitCharactersSupport: true,
        documentationFormat: ["markdown", "plaintext"],
        deprecatedSupport: true,
        preselectSupport: true,
        insertReplaceSupport: true,
        labelDetailsSupport: true,
        tagSupport: { valueSet: [1] },
        resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] },
      },
      completionList: { itemDefaults: ["commitCharacters", "editRange", "insertTextFormat"] },
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    signatureHelp: {
      contextSupport: true,
      signatureInformation: {
        documentationFormat: ["markdown", "plaintext"],
        parameterInformation: { labelOffsetSupport: true },
        activeParameterSupport: true,
      },
    },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    callHierarchy: { dynamicRegistration: false },
    documentHighlight: {},
    foldingRange: { lineFoldingOnly: true },
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: { valueSet: ["", "quickfix", "refactor", "source"] },
      },
      isPreferredSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ["edit", "command"] },
    },
    rename: { prepareSupport: true },
    formatting: {},
    rangeFormatting: {},
    onTypeFormatting: {},
    inlayHint: {},
    semanticTokens: {
      requests: { full: true, range: true },
      formats: ["relative"],
      tokenTypes: [
        "namespace",
        "type",
        "class",
        "enum",
        "interface",
        "struct",
        "typeParameter",
        "parameter",
        "variable",
        "property",
        "enumMember",
        "event",
        "function",
        "method",
        "macro",
        "keyword",
        "modifier",
        "comment",
        "string",
        "number",
        "regexp",
        "operator",
        "decorator",
      ],
      tokenModifiers: ["declaration", "definition", "readonly", "static", "deprecated", "async"],
      augmentsSyntaxTokens: true,
    },
  },
};

export class LanguageClient {
  readonly connection: Connection;
  capabilities: lsp.ServerCapabilities = {};
  get root() {
    return this.options.root;
  }
  private readonly disposables: { dispose: () => void }[] = [];
  /** Listeners of the files this server knows, by document. */
  private readonly open = new Map<string, monaco.IDisposable>();
  private readonly progress = new Map<string | number, string>();
  /** Patterns of files the server wants to hear about. */
  private readonly watched = new Map<string, RegExp[]>();
  private readonly marked = new Map<string, monaco.Uri>();
  private stopped = false;
  private asking: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ClientOptions) {
    this.connection = new Connection({
      request: (method, params) => this.answer(method, params),
      notification: (method, params) => this.hear(method, params),
      log: (text) => log(options.name, text),
      exit: (code) => {
        this.dispose();
        if (!this.stopped) options.onExit(code);
      },
    });
  }

  get languages() {
    return this.options.languages;
  }

  private status(state: "starting" | "running", progress?: string) {
    const { id, name, languages } = this.options;
    useLanguages.setState(({ servers }) => ({
      servers: { ...servers, [id]: { name, languages, state, progress } },
    }));
  }

  async start() {
    const { root, program, options } = this.options;
    this.status("starting", `Starting ${this.options.name}`);
    log(this.options.name, `> ${program.program} ${program.args.join(" ")}\n  in ${root}`);
    await this.connection.start(program);
    const uri = monaco.Uri.file(root).toString();
    const timeout = AbortSignal.timeout(START_MS);
    const result = await Promise.race([
      this.connection.request<lsp.InitializeResult>("initialize", {
        processId: null,
        clientInfo: { name: "Marrow", version: useProject.getState().boot.version },
        rootUri: uri,
        rootPath: root,
        workspaceFolders: [{ uri, name: baseName(root) }],
        capabilities: CAPABILITIES,
        ...(options === undefined ? {} : { initializationOptions: options }),
      }),
      new Promise<never>((_, reject) => {
        timeout.addEventListener("abort", () =>
          reject(new Error("It did not answer in a minute.")),
        );
      }),
    ]);
    this.capabilities = result.capabilities;
    this.connection.notify("initialized", {});
    if (options !== undefined) {
      this.connection.notify("workspace/didChangeConfiguration", { settings: options });
    }
    this.status("running");
    for (const document of Object.values(useDocuments.getState().all)) {
      const model = modelOf(document.id);
      if (model) this.opened(document, model);
    }
    const listeners = [
      onDidOpen((document, model) => this.opened(document, model)),
      onWillClose((document) => this.closed(document.id)),
      onDidSave((document, model) => this.saved(document, model)),
    ];
    this.disposables.push(
      ...listeners.map((dispose) => ({ dispose: () => void dispose() })),
      ...registerFeatures(this),
    );
  }

  private get sync(): lsp.TextDocumentSyncOptions {
    const { textDocumentSync = 1 } = this.capabilities;
    return typeof textDocumentSync === "number"
      ? { openClose: true, change: textDocumentSync, save: { includeText: false } }
      : textDocumentSync;
  }

  private opened({ id, input }: DocumentState, model: Model) {
    // A file whose language was changed comes here again.
    const language = model.onDidChangeLanguage(() => {
      language.dispose();
      this.closed(id);
      this.opened({ id, input } as DocumentState, model);
    });
    if (input.type !== "file" || !this.languages.includes(model.getLanguageId())) {
      this.open.get(id)?.dispose();
      this.open.set(id, language);
      return;
    }
    const uri = model.uri.toString();
    this.connection.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: languageOf(model),
        version: model.getVersionId(),
        text: model.getValue(),
      },
    });
    const change = model.onDidChangeContent((event) => {
      if (this.sync.change === 0) return;
      const contentChanges =
        this.sync.change === 2 && !event.isFlush
          ? event.changes.map(({ range, text }) => ({
              range: {
                start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
                end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
              },
              text,
            }))
          : [{ text: model.getValue() }];
      this.connection.notify("textDocument/didChange", {
        textDocument: { uri, version: event.versionId },
        contentChanges,
      });
      this.askForProblems();
    });
    this.askForProblems();
    this.open.set(id, {
      dispose: () => {
        language.dispose();
        change.dispose();
        this.connection.notify("textDocument/didClose", { textDocument: { uri } });
      },
    });
  }

  private closed(id: string) {
    this.open.get(id)?.dispose();
    this.open.delete(id);
  }

  private saved(document: DocumentState, model: Model) {
    const { save } = this.sync;
    if (!save || !this.languages.includes(document.language)) return;
    this.connection.notify("textDocument/didSave", {
      textDocument: { uri: model.uri.toString() },
      ...(typeof save === "object" && save.includeText ? { text: model.getValue() } : {}),
    });
    this.askForProblems();
  }

  /** Tells the server about files that other programs changed. */
  filesChanged(changes: Extract<WatchEvent, { event: "changes" }>["changes"]) {
    const patterns = [...this.watched.values()].flat();
    if (patterns.length === 0) return;
    const wanted = changes.filter(({ path }) => {
      const relative = relativeTo(path, this.options.root);
      const whole = path.replaceAll("\\", "/");
      return patterns.some((pattern) => pattern.test(relative) || pattern.test(whole));
    });
    if (wanted.length === 0) return;
    // The host counts changed 0, added 1, deleted 2. For the protocol changed is 2, deleted 3.
    const types = [2, 1, 3];
    this.connection.notify("workspace/didChangeWatchedFiles", {
      changes: wanted.map(({ path, type }) => ({
        uri: monaco.Uri.file(path).toString(),
        type: types[type] ?? 2,
      })),
    });
  }

  private async answer(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "workspace/configuration": {
        const { items } = params as lsp.ConfigurationParams;
        return items.map(({ section }) => this.configuration(section));
      }
      case "workspace/workspaceFolders": {
        const uri = monaco.Uri.file(this.options.root).toString();
        return [{ uri, name: baseName(this.options.root) }];
      }
      case "workspace/applyEdit": {
        const { edit, label } = params as lsp.ApplyWorkspaceEditParams;
        try {
          await this.apply(edit, label ?? "Change by the language server");
          return { applied: true };
        } catch (error) {
          return { applied: false, failureReason: messageOf(error) };
        }
      }
      case "client/registerCapability":
        for (const one of (params as lsp.RegistrationParams).registrations) this.register(one);
        return null;
      case "client/unregisterCapability":
        for (const { id } of (params as lsp.UnregistrationParams).unregisterations) {
          this.watched.delete(id);
        }
        return null;
      case "window/showMessageRequest": {
        const { message, actions } = params as lsp.ShowMessageRequestParams;
        return new Promise((resolve) => {
          inform(message, {
            actions: (actions ?? []).map((action) => ({
              label: action.title,
              run: () => resolve(action),
            })),
          });
        });
      }
      case "workspace/diagnostic/refresh":
        this.askForProblems();
        return null;
      default:
        return null;
    }
  }

  /** The part of the server's options that it asks for, by a name such as `rust-analyzer.cargo`. */
  private configuration(section: string | undefined): unknown {
    const { options } = this.options;
    if (!section) return options ?? null;
    let value: unknown = options;
    for (const part of section.split(".")) {
      value = typeof value === "object" && value !== null ? (value as never)[part] : undefined;
    }
    return value ?? null;
  }

  private register({ id, method, registerOptions }: lsp.Registration) {
    if (method !== "workspace/didChangeWatchedFiles") return;
    const { watchers } = registerOptions as lsp.DidChangeWatchedFilesRegistrationOptions;
    this.watched.set(
      id,
      watchers.map(({ globPattern }) =>
        globToRegExp(
          (typeof globPattern === "string" ? globPattern : globPattern.pattern).replaceAll(
            "\\",
            "/",
          ),
        ),
      ),
    );
  }

  /**
   * Some servers only tell problems when they are asked. All open files are asked about, because
   * a change in one can break another.
   */
  private askForProblems() {
    const provider = this.capabilities.diagnosticProvider;
    if (!provider) return;
    clearTimeout(this.asking);
    this.asking = setTimeout(() => {
      for (const model of monaco.editor.getModels()) {
        const isOurs = this.languages.includes(model.getLanguageId());
        if (isOurs && model.uri.scheme === "file") void this.askAbout(model, provider.identifier);
      }
    }, ASK_MS);
  }

  private async askAbout(model: Model, identifier: string | undefined) {
    const version = model.getVersionId();
    try {
      const report = await this.connection.request<lsp.DocumentDiagnosticReport>(
        "textDocument/diagnostic",
        {
          textDocument: { uri: model.uri.toString() },
          ...(identifier ? { identifier } : {}),
        },
      );
      // An answer about an older text would mark the wrong places. Another question is on its way.
      if (this.stopped || model.isDisposed() || model.getVersionId() !== version) return;
      if (report.kind === "full") this.mark(model.uri, report.items);
    } catch (error) {
      if (!isStale(error)) console.debug("diagnostic", error);
    }
  }

  private mark(resource: monaco.Uri, diagnostics: lsp.Diagnostic[]) {
    setMarkers(this.options.id, resource, diagnostics.map(toMarker));
    if (diagnostics.length > 0) this.marked.set(resource.toString(), resource);
    else this.marked.delete(resource.toString());
  }

  private hear(method: string, params: unknown) {
    switch (method) {
      case "textDocument/publishDiagnostics": {
        const { uri, diagnostics } = params as lsp.PublishDiagnosticsParams;
        this.mark(toUri(uri), diagnostics);
        break;
      }
      case "window/logMessage":
        log(this.options.name, (params as lsp.LogMessageParams).message);
        break;
      case "window/showMessage": {
        const { type, message } = params as lsp.ShowMessageParams;
        log(this.options.name, message);
        if (type === 1) notify(`${this.options.name}: ${message}`);
        break;
      }
      case "$/progress":
        this.showProgress(params as Progress);
        break;
    }
  }

  private showProgress({ token, value }: Progress) {
    if (value.kind === "end") this.progress.delete(token);
    else {
      const title = value.kind === "begin" ? value.title : this.progress.get(token)?.split(":")[0];
      const part = value.percentage === undefined ? value.message : `${value.percentage}%`;
      this.progress.set(token, [title, part].filter(Boolean).join(": "));
    }
    this.status("running", [...this.progress.values()].at(-1));
  }

  /** Changes files as the server asks, as one step that can be undone. */
  async apply(edit: lsp.WorkspaceEdit, label: string) {
    const { changes, versions } = toChanges(edit);
    if (changes.length > 0) await applyEdits("language-server", changes, { label, versions });
  }

  /** Loads files that Monaco wants to show parts of. */
  async load(uris: string[]) {
    const paths = [...new Set(uris.map(pathOf))].slice(0, 50);
    await Promise.all(
      paths.map((path) =>
        modelOf(documentId(path)) ? undefined : openDocument({ type: "file", path }),
      ),
    );
  }

  async locations(
    result: lsp.Location | (lsp.Location | lsp.LocationLink)[] | null,
  ): Promise<monaco.languages.LocationLink[]> {
    const found = (result === null ? [] : [result].flat()).map((one) =>
      "targetUri" in one
        ? {
            uri: one.targetUri,
            range: one.targetRange,
            selection: one.targetSelectionRange,
            origin: one.originSelectionRange,
          }
        : { uri: one.uri, range: one.range, selection: one.range, origin: undefined },
    );
    await this.load(found.map(({ uri }) => uri));
    return found.map(({ uri, range, selection, origin }) => ({
      uri: toUri(uri),
      range: toRange(range),
      targetSelectionRange: toRange(selection),
      ...(origin ? { originSelectionRange: toRange(origin) } : {}),
    }));
  }

  private dispose() {
    clearTimeout(this.asking);
    for (const one of this.disposables.splice(0)) one.dispose();
    for (const one of this.open.values()) one.dispose();
    this.open.clear();
    for (const uri of this.marked.values()) setMarkers(this.options.id, uri, []);
    this.marked.clear();
    const { id } = this.options;
    useLanguages.setState(({ servers: { [id]: _gone, ...servers } }) => ({ servers }));
  }

  async stop() {
    this.stopped = true;
    this.dispose();
    await this.connection.stop();
  }
}
