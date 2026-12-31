/** Tells the others where I am: the file, my cursors, what is in view, and my mouse. */
import { documentId, documentOf, useDocuments } from "../documents/documents";
import { activeCodeEditor, type CodeEditor, useActiveEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { host, type Place, type Pointer, type Presence } from "../host/bridge";
import { activeTab, allTabs, type EditorInput } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { useTerminals } from "../terminals/terminals";
import { toBase64 } from "./bytes";
import { bindingOf, onEditHere, onEnter, sharedPath, useLive } from "./store";

/** About as often as a screen that is not very fast draws. */
const EVERY_MS = 33;
const TYPING_MS = 1_500;
const IDLE_MS = 60_000;

let typedAt = 0;
let activeAt = Date.now();
let sent = "";
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSent = 0;

const PRIVATE: Place = { kind: "private" };

/** Never says the name of what is not shared. */
function placeOf(input: EditorInput | undefined): Place {
  if (!input) return { kind: "nowhere" };
  if (!("path" in input)) return PRIVATE;
  const binding = bindingOf(documentId(input.path));
  if (binding) return { kind: "file", file: binding.file };
  const shared = sharedPath(input.path);
  if (shared === undefined) return PRIVATE;
  const { paths } = useLive.getState();
  const file = Object.keys(paths).find((one) => paths[one] === shared);
  if (file !== undefined) return { kind: "file", file };
  void learnFile(shared);
  return PRIVATE;
}

/** Pictures and the like have no text, but others may still see who looks at them. */
const asked = new Set<string>();
async function learnFile(shared: string) {
  const { current } = useLive.getState();
  if (current === undefined || asked.has(shared)) return;
  asked.add(shared);
  const file = await host.liveFile(current, shared).catch(() => null);
  if (file === null) return;
  useLive.setState(({ paths }) => ({ paths: { ...paths, [file]: shared } }));
  tell();
}

function terminalPlace(): Place | undefined {
  if (!document.activeElement?.closest("[data-terminal]")) return undefined;
  const { pane, all } = useTerminals.getState();
  const info = pane === undefined ? undefined : all[pane];
  const id = info?.remote?.id ?? info?.shared;
  return id === undefined ? PRIVATE : { kind: "terminal", terminal: id };
}

function describe(): Presence {
  const { layout } = useEditors.getState();
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const shown = model ? documentOf(model) : undefined;
  const binding = shown && bindingOf(shown.id);
  const place = terminalPlace() ?? placeOf(shown?.input ?? activeTab(layout)?.input);
  const at = (offset: number) => (binding ? toBase64(binding.position(offset)) : "");
  const selections = binding && place.kind === "file" ? (editor?.getSelections() ?? []) : [];
  const top = binding && editor?.getVisibleRanges()[0]?.startLineNumber;
  return {
    place,
    open: allTabs(layout)
      .map(({ input }) => placeOf(input))
      .filter(({ kind }) => kind === "file")
      .slice(0, 100),
    cursors: selections.slice(0, 200).map((one) => ({
      anchor: at(
        model!.getOffsetAt({
          lineNumber: one.selectionStartLineNumber,
          column: one.selectionStartColumn,
        }),
      ),
      head: at(model!.getOffsetAt(one.getPosition())),
    })),
    top: top ? at(model!.getOffsetAt({ lineNumber: top, column: 1 })) : null,
    isTyping: Date.now() - typedAt < TYPING_MS,
    isIdle: document.hidden || Date.now() - activeAt > IDLE_MS,
  };
}

/** Sends where I am, soon and not too often. What did not change is not sent. */
export function tell() {
  if (timer !== undefined || useLive.getState().current === undefined) return;
  const wait = Math.max(0, lastSent + EVERY_MS - performance.now());
  timer = setTimeout(() => {
    timer = undefined;
    const { current } = useLive.getState();
    if (current === undefined) return;
    const presence = describe();
    const text = JSON.stringify(presence);
    if (text === sent) return;
    sent = text;
    lastSent = performance.now();
    void host.livePresent(current, presence).catch(() => undefined);
  }, wait);
}

// The mouse.

let pointer: Pointer | undefined;
let pointerFrame = 0;
let pointerAt = 0;

function pointAt(event: MouseEvent) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  const next = pointerIn(event);
  // Outside of everything shared it stays where it was last.
  if (!next) return;
  pointer = next;
  if (pointerFrame !== 0) return;
  const send = () => {
    pointerFrame = 0;
    // Only the newest position counts, so nothing waits in a queue.
    if (performance.now() - pointerAt < EVERY_MS) {
      pointerFrame = requestAnimationFrame(send);
      return;
    }
    pointerAt = performance.now();
    const project = useLive.getState().current;
    if (project !== undefined && pointer) {
      void host.livePoint(project, pointer).catch(() => undefined);
    }
  };
  pointerFrame = requestAnimationFrame(send);
}

const editorAt = (target: Element): CodeEditor | undefined => {
  const element = target.closest(".monaco-editor");
  return monaco.editor.getEditors().find((one) => one.getDomNode() === element) as
    | CodeEditor
    | undefined;
};

/** Where the mouse is in the text under it, in letters and lines, so that it fits any size. */
function pointerIn(event: MouseEvent): Pointer | undefined {
  if (!(event.target instanceof Element)) return undefined;
  const editor = editorAt(event.target);
  const model = editor?.getModel();
  if (!editor || !model) return undefined;
  const shown = documentOf(model);
  const binding = shown && bindingOf(shown.id);
  const position = editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position;
  if (!binding || !position) return undefined;
  const frame = editor.getDomNode()?.getBoundingClientRect();
  const spot = editor.getScrolledVisiblePosition(position);
  if (!frame || !spot) return undefined;
  const { typicalHalfwidthCharacterWidth: letter } = editor.getOption(
    monaco.editor.EditorOption.fontInfo,
  );
  return {
    place: { kind: "file", file: binding.file },
    at: toBase64(binding.position(model.getOffsetAt(position))),
    x: (event.clientX - frame.left - spot.left) / letter,
    y: (event.clientY - frame.top - spot.top) / spot.height,
  };
}

let started = false;

export function startPresence() {
  if (started) return;
  started = true;
  const wake = () => {
    const wasIdle = Date.now() - activeAt > IDLE_MS;
    activeAt = Date.now();
    if (wasIdle) tell();
  };
  window.addEventListener(
    "mousemove",
    (event) => {
      wake();
      pointAt(event);
    },
    { passive: true },
  );
  window.addEventListener("keydown", wake, { passive: true });
  document.addEventListener("focusin", tell);
  document.addEventListener("visibilitychange", tell);
  onEnter(() => {
    sent = "";
    asked.clear();
    tell();
  });
  onEditHere(() => {
    const wasTyping = Date.now() - typedAt < TYPING_MS;
    typedAt = Date.now();
    activeAt = typedAt;
    if (!wasTyping) tell();
    clearTimeout(typingEnds);
    typingEnds = setTimeout(tell, TYPING_MS + 50);
  });
  useActiveEditor.subscribe(tell);
  useEditors.subscribe(tell);
  useDocuments.subscribe(tell);
  useTerminals.subscribe(tell);
  setInterval(tell, 10_000);
}
let typingEnds: ReturnType<typeof setTimeout> | undefined;
