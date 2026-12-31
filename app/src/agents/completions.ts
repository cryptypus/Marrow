/** Suggests text while the user types. Off until a model for it is chosen. */
import { documentOf } from "../documents/documents";
import { monaco } from "../editors/monaco";
import { agentHost } from "../host/agents";
import { projectRoot } from "../stores/project";
import { setting, useSettings } from "../stores/settings";
import { isInside, relativeTo } from "../utils/paths";
import { modelFor } from "./chat";
import { nextQuick } from "./inline";
import { useAgents } from "./store";

/** Typing goes on. Only a pause asks a model. */
const PAUSE_MS = 250;
const BEFORE = 8_000;
const AFTER = 2_000;
/** After failures it is quiet for a while, instead of asking with each key. */
const QUIET_MS = 30_000;

let quietUntil = 0;
/** The last answer, which still holds while the user types what it says. */
let last: { uri: string; before: string; text: string } | undefined;

const isWanted = () => useAgents.getState().isOn && setting("ai.model.completions") !== "";

async function suggest(
  model: monaco.editor.ITextModel,
  position: monaco.Position,
  token: monaco.CancellationToken,
): Promise<string | undefined> {
  const input = documentOf(model)?.input;
  const root = projectRoot();
  if (input?.type !== "file" || root === null || !isInside(input.path, root)) return undefined;
  const offset = model.getOffsetAt(position);
  const start = model.getPositionAt(Math.max(0, offset - BEFORE));
  const before = model.getValueInRange(monaco.Range.fromPositions(start, position));
  const uri = model.uri.toString();
  if (last?.uri === uri) {
    // The window over the text moves along, so only its end is compared.
    const typed = overlap(last.before, before);
    if (typed !== undefined && last.text.startsWith(typed) && last.text !== typed) {
      return last.text.slice(typed.length);
    }
  }
  if (Date.now() < quietUntil) return undefined;
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  const chosen = modelFor("completions");
  if (token.isCancellationRequested || !chosen) return undefined;
  const end = model.getPositionAt(offset + AFTER);
  const after = model.getValueInRange(monaco.Range.fromPositions(position, end));
  const quick = nextQuick();
  const cancel = token.onCancellationRequested(() => void agentHost.cancelQuick(quick));
  try {
    const path = relativeTo(input.path, root).replaceAll("\\", "/");
    const { text } = await agentHost.quick(
      quick,
      chosen,
      { is: "complete", path, before, after },
      () => undefined,
    );
    if (text.trim() === "") return undefined;
    last = { uri, before, text };
    return text;
  } catch {
    if (!token.isCancellationRequested) quietUntil = Date.now() + QUIET_MS;
    return undefined;
  } finally {
    cancel.dispose();
  }
}

const TAIL = 200;
/** What was typed since, or nothing if something else changed. */
function overlap(then: string, now: string): string | undefined {
  const tail = then.slice(-TAIL);
  const at = now.lastIndexOf(tail);
  return tail === "" || at < 0 ? undefined : now.slice(at + tail.length);
}

let registration: monaco.IDisposable | undefined;

/** Monaco loads its part for this when it has nothing else to do, which can be after the first keys. */
const wake = (editor: monaco.editor.ICodeEditor) => {
  if (isWanted()) editor.getContribution("editor.contrib.inlineCompletionsController");
};

export function startCompletions() {
  for (const editor of monaco.editor.getEditors()) editor.onDidFocusEditorText(() => wake(editor));
  monaco.editor.onDidCreateEditor((editor) => {
    editor.onDidFocusEditorText(() => wake(editor));
  });
  const follow = () => {
    if (!isWanted()) {
      registration?.dispose();
      registration = undefined;
      return;
    }
    registration ??= monaco.languages.registerInlineCompletionsProvider(
      { pattern: "**" },
      {
        provideInlineCompletions: async (model, position, _, token) => {
          const text = await suggest(model, position, token);
          if (text === undefined || token.isCancellationRequested) return { items: [] };
          return { items: [{ insertText: text, range: monaco.Range.fromPositions(position) }] };
        },
        disposeInlineCompletions: () => undefined,
      },
    );
  };
  follow();
  useSettings.subscribe(follow);
  useAgents.subscribe(({ isOn }, before) => {
    if (isOn !== before.isOn) follow();
  });
}
