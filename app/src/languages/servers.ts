/** Starts the language server of a file when it is opened, and keeps it running. */
import type { SymbolInformation } from "vscode-languageserver-protocol";
import {
  type DocumentState,
  documentOf,
  onDidOpen,
  pathOfUri,
  useDocuments,
} from "../documents/documents";
import { setFormatter } from "../documents/prepareSave";
import { activeCodeEditor } from "../editors/active";
import { monaco, useBuiltInHelp } from "../editors/monaco";
import { host, messageOf, type WatchEvent } from "../host/bridge";
import type { ServerSetting } from "../settings/schema";
import { openFile } from "../stores/files";
import { inform, notify } from "../stores/notifications";
import { log } from "../stores/output";
import { projectRoot, useProject } from "../stores/project";
import { ignoreServer, isTrusted, rememberTrust, useSession } from "../stores/session";
import { setting } from "../stores/settings";
import { useShell } from "../stores/shell";
import { newTerminal } from "../terminals/terminals";
import { isInside, parentOf, pathKey, samePath } from "../utils/paths";
import { LanguageClient } from "./client";
import { loadCalls, type CallTarget } from "./calls";
import { toTextEdits } from "./convert";
import { KNOWN, type Known, WORTH_ASKING } from "./known";
import { useLanguages } from "./status";
import { projectSymbol, type ProjectSymbol } from "./workspaceSymbols";

interface Wanted {
  key: string;
  name: string;
  languages: string[];
  roots: string[];
  known: Known | undefined;
  custom: Exclude<ServerSetting, false> | undefined;
}

const clients = new Map<string, LanguageClient>();

function filePath(uri: string) {
  try {
    return pathOfUri(monaco.Uri.parse(uri, true));
  } catch {
    return undefined;
  }
}

export function callHierarchyAvailable(path: string, language?: string) {
  return [...clients.values()].some(
    (client) =>
      client.capabilities.callHierarchyProvider &&
      isInside(path, client.root) &&
      (language === undefined || client.languages.includes(language)),
  );
}

export function inspectCalls(root: string, target: CallTarget, signal: AbortSignal) {
  if (!isInside(target.path, root))
    throw new Error("Choose a source location in the current project.");
  const model = monaco.editor.getModel(monaco.Uri.file(target.path));
  const providers = [...clients.values()]
    .filter(
      (client) =>
        client.capabilities.callHierarchyProvider &&
        isInside(target.path, client.root) &&
        (!model || client.languages.includes(model.getLanguageId())),
    )
    .toSorted((a, b) => b.root.length - a.root.length);
  const client = providers[0];
  if (!client)
    throw new Error("No running language server provides a call hierarchy for this file.");
  return loadCalls(
    client.connection,
    filePath,
    root,
    target,
    monaco.Uri.file(target.path).toString(),
    AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  );
}

export async function searchWorkspaceSymbols(root: string, query: string, signal: AbortSignal) {
  const providers = [...clients.values()].filter(
    (client) => client.capabilities.workspaceSymbolProvider && isInside(client.root, root),
  );
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
  const answers = await Promise.allSettled(
    providers.map((client) =>
      client.connection.request<SymbolInformation[] | null>("workspace/symbol", { query }, timeout),
    ),
  );
  const symbols: ProjectSymbol[] = [];
  let failed = 0;
  for (const answer of answers) {
    if (answer.status === "rejected") {
      failed += 1;
      continue;
    }
    for (const entry of (Array.isArray(answer.value) ? answer.value : []).slice(0, 200)) {
      const found = projectSymbol(entry, filePath, root);
      if (found) symbols.push(found);
    }
  }
  return { symbols, providers: providers.length, failed };
}
/** Decided for this window: running, missing, refused or given up. */
const decided = new Set<string>();
const crashes = new Map<string, number[]>();
let stopping = false;

/** The server for a language, from the user's settings or the ones Marrow knows. */
export function serverFor(
  language: string,
  settings: Record<string, ServerSetting>,
): Wanted | undefined {
  for (const [key, custom] of Object.entries(settings)) {
    if (custom && custom.languages.includes(language)) {
      const { languages, roots = KNOWN[key]?.roots ?? [] } = custom;
      return { key, name: KNOWN[key]?.name ?? key, languages, roots, known: undefined, custom };
    }
  }
  for (const [key, known] of Object.entries(KNOWN)) {
    if (!known.languages.includes(language) || settings[key] !== undefined) continue;
    const { name, languages, roots } = known;
    return { key, name, languages, roots, known, custom: undefined };
  }
  return undefined;
}

/** The outermost folder of the project with one of the marks, so that workspaces stay whole. */
async function rootOf(path: string, marks: string[]): Promise<string> {
  const project = projectRoot();
  const top = project !== null && isInside(path, project) ? project : undefined;
  let found: string | undefined;
  for (let folder = parentOf(path); ; folder = parentOf(folder)) {
    const names = await host.list(folder).then(
      (entries) => entries.map(([name]) => name),
      (): string[] => [],
    );
    if (marks.some((mark) => names.includes(mark))) {
      found = folder;
      // Outside of a project the nearest mark is all there is to go by.
      if (!top) break;
    }
    if ((top && samePath(folder, top)) || samePath(folder, parentOf(folder))) break;
  }
  return found ?? top ?? parentOf(path);
}

async function programFor({ known, custom }: Wanted) {
  if (custom) {
    const program = await host.findProgram(custom.command);
    return program === null ? undefined : { program, args: custom.args ?? [] };
  }
  for (const { command, args, atLeast = 0, mustAnswer } of known?.commands ?? []) {
    const program = await host.findProgram(command);
    if (program === null) continue;
    if (atLeast > 0 || mustAnswer) {
      const cwd = useProject.getState().boot.home;
      const answer = await host.run({ program, args: ["--version"], cwd }).catch(() => undefined);
      const version = Number(/(\d+)\./.exec(answer?.stdout ?? "")?.[1]);
      if (answer?.code !== 0 || (atLeast > 0 && !(version >= atLeast))) continue;
    }
    return { program, args };
  }
  return undefined;
}

async function ensure({ input }: DocumentState, model: monaco.editor.ITextModel) {
  if (stopping || input.type !== "file") return;
  const wanted = serverFor(model.getLanguageId(), setting("marrow.languageServers"));
  if (!wanted) return;
  // Asked before anything is read, so that many files of a kind start one server.
  const root = await rootOf(input.path, wanted.roots);
  const id = `${wanted.key}:${pathKey(root)}`;
  if (decided.has(id) || model.isDisposed()) return;
  decided.add(id);
  const program = await programFor(wanted);
  if (!program) {
    decided.delete(id);
    markAbsent(wanted, "missing");
    offerInstall(wanted);
    return;
  }
  if (!isTrusted(root)) {
    markAbsent(wanted, "not trusted");
    askTrust(wanted.name, root, () => void run(id, wanted, root, program));
    return;
  }
  await run(id, wanted, root, program);
}

const asked = new Set<string>();

function markAbsent({ name, languages }: Wanted, reason: "missing" | "not trusted" | "stopped") {
  const added = Object.fromEntries(languages.map((language) => [language, { name, reason }]));
  useLanguages.setState(({ absent }) => ({ absent: { ...absent, ...added } }));
}

function clearAbsent(languages: string[]) {
  useLanguages.setState(({ absent }) => ({
    absent: Object.fromEntries(
      Object.entries(absent).filter(([language]) => !languages.includes(language)),
    ),
  }));
}

/** Says again what the active file's language lacks, for whoever closed the message. */
export function explainAbsentServer() {
  const model = activeCodeEditor()?.getModel();
  const document = model && documentOf(model);
  const wanted = model && serverFor(model.getLanguageId(), setting("marrow.languageServers"));
  if (!model || !document || !wanted) return;
  asked.clear();
  waitingForTrust.length = 0;
  for (const id of decided) if (!clients.has(id)) decided.delete(id);
  crashes.clear();
  insists = true;
  void ensure(document, model).finally(() => (insists = false));
}
/** The user asked, so even what is not worth an unasked message is said. */
let insists = false;

/** Servers run build scripts and plugins of a project, so opening one must not be enough. */
function askTrust(name: string, root: string, start: () => void) {
  const folder = projectRoot() ?? root;
  waitingForTrust.push(start);
  if (asked.has(folder)) return;
  asked.add(folder);
  inform(
    `Do you trust the code in this folder? ${name} can run parts of it, such as build scripts, to understand it.`,
    {
      actions: [
        {
          label: "Trust this folder",
          run: () => {
            void rememberTrust(folder);
            for (const waiting of waitingForTrust.splice(0)) waiting();
          },
        },
      ],
    },
  );
}
const waitingForTrust: (() => void)[] = [];

function offerInstall({ key, name, known, custom }: Wanted) {
  if (asked.has(key)) return;
  if (!insists && useSession.getState().ignoredServers.includes(key)) return;
  asked.add(key);
  if (custom) {
    notify(`${custom.command} from your settings was not found, so ${name} is not running.`);
    return;
  }
  if (!known || (!insists && !WORTH_ASKING.has(key))) {
    log("Marrow", `${name} is not installed. It would help with these files.`);
    return;
  }
  const command = known.install[useProject.getState().boot.platform];
  inform(`${name} is not installed. With it, Marrow shows errors, completions and definitions.`, {
    code: command,
    actions: [
      {
        label: "Run this in a terminal",
        run: () => {
          useShell.getState().showPanel("terminal");
          newTerminal({ run: command });
          inform(`When it is done, restart Marrow or its language servers.`, {
            actions: [{ label: "Restart language servers", run: () => void restartServers() }],
          });
        },
      },
      {
        label: "Don't ask again",
        run: () => void ignoreServer(key),
      },
    ],
  });
}

/** Before a server that crashed starts again. */
const PAUSES_MS = [1_000, 5_000, 30_000];
const restarts = new Set<ReturnType<typeof setTimeout>>();

async function run(
  id: string,
  wanted: Wanted,
  root: string,
  program: { program: string; args: string[] },
) {
  const { key, name, languages } = wanted;
  const options = OPTIONS[key];
  const client = new LanguageClient({
    id,
    name,
    languages,
    root,
    program: { ...program, cwd: root },
    ...(options ? { options } : {}),
    onExit: (code) => {
      clients.delete(id);
      for (const language of languages) useBuiltInHelp(language, true);
      const now = Date.now();
      const recent = [...(crashes.get(id) ?? []).filter((at) => now - at < 180_000), now];
      crashes.set(id, recent);
      const pause = PAUSES_MS[recent.length - 1];
      if (pause !== undefined) {
        restarts.add(setTimeout(() => void run(id, wanted, root, program), pause));
      } else {
        markAbsent(wanted, "stopped");
        notify(
          `${name} keeps stopping (code ${code ?? "unknown"}). What it said is in the output.`,
          [{ label: "Try again", run: () => void restartServers() }],
        );
      }
    },
  });
  clients.set(id, client);
  clearAbsent(languages);
  try {
    await client.start();
    for (const language of languages) useBuiltInHelp(language, false);
  } catch (error) {
    if (clients.get(id) !== client) return;
    clients.delete(id);
    await client.stop();
    markAbsent(wanted, "stopped");
    notify(`${name} could not be started: ${messageOf(error)}`);
  }
}

/** What servers need to be told besides the project. */
const OPTIONS: Record<string, unknown> = {
  rust: { check: { command: "check" }, "rust-analyzer": { check: { command: "check" } } },
};

export function startLanguages() {
  onDidOpen((document, model) => {
    void ensure(document, model);
    model.onDidChangeLanguage(() => void ensure(document, model));
  });
  openAll();
  setFormatter(async (model) => {
    const client = [...clients.values()].find(({ languages }) =>
      languages.includes(model.getLanguageId()),
    );
    if (!client?.capabilities.documentFormattingProvider) return undefined;
    const { insertSpaces, indentSize: tabSize } = model.getOptions();
    const params = {
      textDocument: { uri: model.uri.toString() },
      options: { insertSpaces, tabSize },
    };
    type Edits = Parameters<typeof toTextEdits>[0];
    const timeout = AbortSignal.timeout(3_000);
    return toTextEdits(
      await Promise.race([
        client.connection.request<Edits>("textDocument/formatting", params, timeout),
        new Promise<never>((_, reject) => {
          timeout.addEventListener("abort", () => reject(new Error("Formatting took too long.")));
        }),
      ]),
    );
  });
  // Definitions in other files open in Marrow's own tabs.
  monaco.editor.registerEditorOpener({
    openCodeEditor: (_, resource, place) => {
      if (resource.scheme !== "file") return false;
      const range =
        place && "startLineNumber" in place ? place : place && monaco.Range.fromPositions(place);
      openFile(pathOfUri(resource), range ? { range } : {});
      return true;
    },
  });
}

function openAll() {
  for (const model of monaco.editor.getModels()) {
    const document = documentOf(model);
    if (document) void ensure(document, model);
  }
}

export function tellServers(changes: Extract<WatchEvent, { event: "changes" }>["changes"]) {
  for (const client of clients.values()) client.filesChanged(changes);
  if (changes.length > 0) {
    useLanguages.setState(({ workspaceRevision }) => ({
      workspaceRevision: workspaceRevision + 1,
    }));
  }
}

export async function stopServers() {
  stopping = true;
  for (const timer of restarts) clearTimeout(timer);
  restarts.clear();
  const all = [...clients.values()];
  clients.clear();
  await Promise.all(all.map((client) => client.stop()));
}

export async function restartServers() {
  await stopServers();
  stopping = false;
  decided.clear();
  crashes.clear();
  asked.clear();
  useLanguages.setState({ absent: {} });
  if (Object.keys(useDocuments.getState().all).length > 0) openAll();
}
