/**
 * Edit with AI: a field over the selection, and the new text beside the old one as it arrives.
 * Nothing in the file changes before it is accepted, so nobody else sees half an answer.
 */
import { documentOf } from "../documents/documents";
import { applyEdits } from "../documents/edits";
import { activeCodeEditor, type CodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { agentHost, type Wish } from "../host/agents";
import { messageOf } from "../host/bridge";
import { notify } from "../stores/notifications";
import { newUntitled } from "../stores/files";
import { projectRoot } from "../stores/project";
import { relativeTo } from "../utils/paths";
import { modelNamed } from "./chat";
import { diffLines } from "./lines";

/** This much around the selection goes along, so that the model knows where it is. */
const AROUND = 20_000;

const MOST_FIELD = 96;

let open: InlineEdit | undefined;
let lastNumber = 0;
export const nextQuick = () => (lastNumber += 1);

interface EditOptions {
  wish?: string;
  /** Else what is selected. */
  range?: monaco.IRange;
  /** The name of a model, if not the usual one. */
  model?: string | undefined;
  /** What the step is called when it is undone. */
  label?: string;
}

/** Opens the field over a piece of the text that is shown. */
export function editWithAi(options: EditOptions = {}) {
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const input = model ? documentOf(model)?.input : undefined;
  if (!editor || !model || !input) return;
  if (editor.getRawOptions().readOnly === true) {
    notify("This text can only be read.");
    return;
  }
  open?.close();
  open = new InlineEdit(editor, model, options);
}

export const isEditingWithAi = () => open !== undefined;
export const acceptAiEdit = () => open?.accept();
export const discardAiEdit = () => open?.close();
/** For the tests. */
export const aiEditText = () => open?.text;

class InlineEdit {
  text = "";
  private readonly field = document.createElement("textarea");
  private readonly box = document.createElement("div");
  private readonly resized = new ResizeObserver(() => this.fit());
  private readonly result = document.createElement("pre");
  private readonly note = document.createElement("span");
  private readonly buttons = document.createElement("span");
  private readonly marks: monaco.editor.IEditorDecorationsCollection;
  private readonly disposables: monaco.IDisposable[] = [];
  private readonly range: monaco.IRange;
  private readonly version: number;
  private readonly piece: string;
  /** Only makes room between the lines. What is in there is hidden from screen readers. */
  private readonly zone: monaco.editor.IViewZone;
  /** Lies over that room. */
  private readonly widget: monaco.editor.IOverlayWidget = {
    getId: () => "marrow.aiEdit",
    getDomNode: () => this.box,
    getPosition: () => null,
  };
  private zoneId = "";
  private quick = 0;
  private state: "asking" | "writing" | "ready" = "asking";
  private frame = 0;

  constructor(
    private readonly editor: CodeEditor,
    private readonly model: monaco.editor.ITextModel,
    private readonly options: EditOptions,
  ) {
    const { wish = "", range } = options;
    const selection = range
      ? new monaco.Selection(
          range.startLineNumber,
          range.startColumn,
          range.endLineNumber,
          range.endColumn,
        )
      : (editor.getSelection() ?? new monaco.Selection(1, 1, 1, 1));
    // Whole lines are easier to write for a model than parts of them.
    const last =
      selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
        ? selection.endLineNumber - 1
        : selection.endLineNumber;
    this.range = selection.isEmpty()
      ? monaco.Range.fromPositions(selection.getPosition())
      : new monaco.Range(selection.startLineNumber, 1, last, model.getLineMaxColumn(last));
    this.piece = model.getValueInRange(this.range);
    this.version = model.getVersionId();
    this.marks = editor.createDecorationsCollection(
      this.piece === ""
        ? []
        : [{ range: this.range, options: { isWholeLine: true, className: "ai-piece" } }],
    );
    this.build(wish);
    this.zone = {
      afterLineNumber: this.range.startLineNumber - 1,
      heightInPx: 40,
      domNode: document.createElement("div"),
      onDomNodeTop: (top) => {
        this.box.style.top = `${top + 4}px`;
      },
    };
    editor.addOverlayWidget(this.widget);
    editor.changeViewZones((zones) => {
      this.zoneId = zones.addZone(this.zone);
    });
    this.disposables.push(
      editor.onDidChangeModel(() => this.close()),
      model.onDidChangeContent(() => this.changed()),
      editor.onDidLayoutChange(() => this.fit()),
    );
    this.fit();
    editor.revealRangeInCenterIfOutsideViewport(this.range);
    // Monaco takes the focus back while it handles the key that opened this.
    setTimeout(() => {
      this.field.focus();
      if (wish !== "") void this.ask();
    });
  }

  private build(wish: string) {
    this.box.className = "ai-edit";
    this.box.setAttribute("role", "group");
    this.box.setAttribute("aria-label", "Edit with AI");
    const row = document.createElement("div");
    row.className = "ai-edit-row";
    this.field.rows = 1;
    this.field.className = "field";
    this.field.value = wish;
    this.field.placeholder = this.piece === "" ? "What to write here" : "What to change";
    this.field.setAttribute("aria-label", "What to do");
    this.field.addEventListener("input", () => this.growField());
    this.field.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
      } else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if ((event.ctrlKey || event.metaKey) && this.state === "ready") void this.accept();
        else void this.ask();
      }
    });
    this.note.className = "ai-edit-note";
    this.buttons.className = "ai-edit-buttons";
    row.append(this.field, this.buttons);
    this.result.className = "ai-edit-result";
    this.box.append(row, this.note, this.result);
    this.resized.observe(this.box);
    // Clicks in it are not for the editor below.
    this.box.addEventListener("mousedown", (event) => event.stopPropagation());
    this.show();
  }

  private button(label: string, run: () => void, isMain = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `button ${isMain ? "button-primary" : ""}`;
    button.textContent = label;
    button.addEventListener("click", run);
    return button;
  }

  private show() {
    const { state } = this;
    this.buttons.replaceChildren(
      ...(state === "asking" ? [this.button("Write", () => void this.ask(), true)] : []),
      ...(state === "writing" ? [this.button("Stop", () => this.stop())] : []),
      ...(state === "ready"
        ? [
            this.button("Accept", () => void this.accept(), true),
            this.button("Again", () => void this.ask()),
          ]
        : []),
      this.button("What is sent", () => void this.showSent()),
      this.button("Close", () => this.close()),
    );
  }

  private request(): Wish {
    const input = documentOf(this.model)?.input;
    const path =
      input?.type === "file"
        ? relativeTo(input.path, projectRoot()).replaceAll("\\", "/")
        : "untitled.txt";
    const whole = this.model.getValue();
    const start = this.model.getOffsetAt(monaco.Range.getStartPosition(this.range));
    const end = this.model.getOffsetAt(monaco.Range.getEndPosition(this.range));
    return {
      is: "rewrite",
      path,
      before: whole.slice(Math.max(0, start - AROUND), start),
      piece: this.piece,
      after: whole.slice(end, end + AROUND),
      wish: this.field.value.trim(),
    };
  }

  private async showSent() {
    try {
      await newUntitled(await agentHost.quickPreview(this.request()), "markdown");
    } catch (error) {
      this.say(messageOf(error), true);
    }
  }

  private async ask() {
    const model = modelNamed(this.options.model, "edit");
    if (!model || this.field.value.trim() === "") return;
    this.stop();
    const quick = nextQuick();
    this.quick = quick;
    this.state = "writing";
    this.text = "";
    this.say(`${model.name} writes`);
    this.show();
    try {
      const { text } = await agentHost.quick(quick, model, this.request(), (more) => {
        if (this.quick !== quick) return;
        this.text += more;
        if (this.frame === 0) this.frame = requestAnimationFrame(() => this.draw());
      });
      if (this.quick !== quick) return;
      this.text = text;
      this.state = "ready";
      this.say(
        text === this.piece ? "It would change nothing" : "Ctrl+Enter accepts, Escape discards",
      );
    } catch (error) {
      if (this.quick !== quick) return;
      this.state = "asking";
      this.say(messageOf(error), true);
    }
    this.quick = 0;
    this.draw();
    this.show();
  }

  private say(text: string, isWrong = false) {
    this.note.textContent = text;
    this.note.classList.toggle("ai-edit-wrong", isWrong);
    this.note.setAttribute("role", isWrong ? "alert" : "status");
  }

  /** The new text, with what is gone. */
  private draw() {
    this.frame = 0;
    const isDone = this.state === "ready";
    this.result.replaceChildren(
      ...diffLines(this.piece, this.text, isDone).map(({ kind, text }) => {
        const line = document.createElement("div");
        line.className = `ai-${kind}`;
        line.textContent = text === "" ? " " : text;
        return line;
      }),
    );
    this.fit();
  }

  /** As high as its text, up to a few lines. */
  private growField() {
    const { field } = this;
    field.style.height = "auto";
    const border = field.offsetHeight - field.clientHeight;
    field.style.height = `${Math.min(MOST_FIELD, field.scrollHeight + border)}px`;
  }

  private fit() {
    const { contentLeft, contentWidth, verticalScrollbarWidth, minimap } =
      this.editor.getLayoutInfo();
    const font = this.editor.getOption(monaco.editor.EditorOption.fontInfo);
    this.box.style.left = `${contentLeft}px`;
    this.box.style.width = `${contentWidth - verticalScrollbarWidth - minimap.minimapWidth - 16}px`;
    this.box.style.setProperty("--code-size", `${font.fontSize}px`);
    this.box.style.setProperty("--code-height", `${font.lineHeight}px`);
    this.box.style.setProperty("--code-font", font.fontFamily);
    this.growField();
    const half = Math.max(120, this.editor.getLayoutInfo().height * 0.6);
    this.result.style.maxHeight = `${half}px`;
    const height = this.box.offsetHeight + 10;
    // Not drawn yet.
    if (this.box.offsetHeight === 0 || height === this.zone.heightInPx) return;
    this.zone.heightInPx = height;
    this.editor.changeViewZones((zones) => zones.layoutZone(this.zoneId));
  }

  /** Somebody typed. What was asked for no longer fits. */
  private changed() {
    if (this.state === "asking" || this.model.getVersionId() === this.version) return;
    if (this.model.getValueInRange(this.range) === this.piece) return;
    this.stop();
    this.state = "asking";
    this.say("The text was changed in the meantime. Ask again.", true);
    this.show();
  }

  private stop() {
    if (this.quick === 0) return;
    void agentHost.cancelQuick(this.quick);
    this.quick = 0;
    this.state = "asking";
    this.say("Stopped");
    this.show();
  }

  async accept() {
    if (this.state !== "ready") return;
    const input = documentOf(this.model)?.input;
    const name = modelNamed(this.options.model, "edit")?.name ?? "AI";
    const { range, text, model, editor } = this;
    if (model.getValueInRange(range) !== this.piece) return this.changed();
    this.close();
    if (input?.type === "file") {
      await applyEdits(`agent:${name}`, [{ path: input.path, range, text }], {
        label: this.options.label ?? this.field.value.trim(),
      }).catch((error: unknown) => notify(messageOf(error)));
    } else {
      model.pushStackElement();
      model.pushEditOperations(null, [{ range, text }], () => null);
      model.pushStackElement();
    }
    editor.focus();
  }

  close() {
    if (open === this) open = undefined;
    this.stop();
    cancelAnimationFrame(this.frame);
    this.resized.disconnect();
    for (const one of this.disposables) one.dispose();
    this.marks.clear();
    this.editor.removeOverlayWidget(this.widget);
    this.editor.changeViewZones((zones) => zones.removeZone(this.zoneId));
    this.editor.focus();
  }
}
