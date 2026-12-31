/**
 * Shows the others in an editor: their typing cursors, their selections and their mouse pointers.
 *
 * All of it is drawn over the text without taking a click, the focus or any space. Positions
 * belong to the text and not to the screen, so they are right with another size, font or folding.
 */
import { documentOf } from "../documents/documents";
import type { CodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import type { Person, Pointer, Presence } from "../host/bridge";
import { setting, useSettings } from "../stores/settings";
import type { Binding } from "./binding";
import { fromBase64 } from "./bytes";
import { bindingOf, currentProject, onEnter, onLeave, onLive, personOf, useLive } from "./store";

/** Labels show for this long after someone moved, and then make room. */
const LABEL_MS = 2_000;
const IDLE_MS = 8_000;

interface Seen {
  pointer: Pointer | undefined;
  pointerAt: number;
  cursorAt: number;
  /** To notice whether the cursor moved. */
  cursor: string;
}
const seen = new Map<number, Seen>();
const seenOf = (who: number): Seen => {
  const known = seen.get(who);
  if (known) return known;
  const fresh = { pointer: undefined, pointerAt: 0, cursorAt: 0, cursor: "" };
  seen.set(who, fresh);
  return fresh;
};

/** By person, on my own screen only. */
export const isHidden = (login: string, what: "pointer" | "label") =>
  setting(what === "pointer" ? "live.hiddenPointers" : "live.hiddenLabels")[login] === true;

export const colorOf = (person: Pick<Person, "color">) => `var(--peer-${person.color % 12})`;

const layers = new Set<Layer>();
const redraw = () => {
  for (const layer of layers) layer.soon();
};

/** What is drawn over one editor. */
class Layer {
  private readonly root = document.createElement("div");
  private readonly marks: monaco.editor.IEditorDecorationsCollection;
  private readonly parts = new Map<string, HTMLElement>();
  private readonly disposables: monaco.IDisposable[];
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private marked = "";
  private scrolling = false;

  constructor(private readonly editor: CodeEditor) {
    this.root.className = "live-layer";
    this.root.setAttribute("aria-hidden", "true");
    // Monaco makes everything further inside anew for each file.
    editor.getContainerDomNode().append(this.root);
    this.marks = editor.createDecorationsCollection();
    const soon = () => this.soon();
    this.disposables = [
      editor.onDidScrollChange(() => {
        // Whoever scrolls sees everything move at once, not glide behind.
        this.scrolling = true;
        this.soon();
      }),
      editor.onDidLayoutChange(soon),
      editor.onDidChangeModelContent(soon),
      editor.onDidChangeModel(soon),
      editor.onDidChangeConfiguration(soon),
      editor.onDidChangeHiddenAreas(soon),
    ];
    layers.add(this);
    this.soon();
  }

  dispose() {
    layers.delete(this);
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    for (const one of this.disposables) one.dispose();
    this.root.remove();
  }

  soon() {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    const model = this.editor.getModel();
    const shown = model ? documentOf(model) : undefined;
    const binding = shown && bindingOf(shown.id);
    const project = currentProject();
    const used = new Set<string>();
    const marks: monaco.editor.IModelDeltaDecoration[] = [];
    this.root.classList.toggle("live-moving", !this.scrolling);
    this.scrolling = false;
    if (model && binding && project) {
      const { presences } = useLive.getState();
      /** How many labels are on a line already, so that none covers another. */
      const labels = new Map<number, number>();
      const away: { up: Person[]; down: Person[] } = { up: [], down: [] };
      for (const person of project.people) {
        if (person.id === project.me.id || person.isAway) continue;
        const presence = presences[person.id];
        if (presence) {
          this.drawCursors(model, binding, person, presence, used, marks, labels, away);
        }
        this.drawPointer(model, binding, person, used);
      }
      this.drawAway(binding, away, used);
    }
    for (const [key, element] of this.parts) {
      if (used.has(key)) continue;
      element.remove();
      this.parts.delete(key);
    }
    // Setting the same marks again would cost as much as new ones.
    const marked = JSON.stringify(marks);
    if (marked !== this.marked) {
      this.marked = marked;
      this.marks.set(marks);
    }
    this.later();
  }

  /** Draws again when the next label has to shrink. */
  private later() {
    clearTimeout(this.timer);
    const now = Date.now();
    const next = [...seen.values()]
      .flatMap(({ cursorAt, pointerAt }) => [
        cursorAt + LABEL_MS,
        pointerAt + LABEL_MS,
        pointerAt + IDLE_MS,
      ])
      .filter((time) => time > now);
    if (next.length > 0) {
      this.timer = setTimeout(() => this.soon(), Math.min(...next) - now + 20);
    }
  }

  private part(key: string, className: string, used: Set<string>, person: Person): HTMLElement {
    used.add(key);
    let element = this.parts.get(key);
    if (!element) {
      element = document.createElement("div");
      element.append(document.createElement("span"));
      this.parts.set(key, element);
      this.root.append(element);
    }
    if (element.className !== className) element.className = className;
    element.style.setProperty("--who", colorOf(person));
    const label = element.lastElementChild as HTMLElement;
    if (label.textContent !== person.name) label.textContent = person.name;
    return element;
  }

  private spotOf(model: monaco.editor.ITextModel, offset: number) {
    const position = model.getPositionAt(offset);
    const spot = this.editor.getScrolledVisiblePosition(position);
    const { height } = this.editor.getLayoutInfo();
    if (!spot) return { position, spot: undefined, isInView: false };
    return { position, spot, isInView: spot.top + spot.height > 0 && spot.top < height };
  }

  private drawCursors(
    model: monaco.editor.ITextModel,
    binding: Binding,
    person: Person,
    presence: Presence,
    used: Set<string>,
    marks: monaco.editor.IModelDeltaDecoration[],
    labels: Map<number, number>,
    away: { up: Person[]; down: Person[] },
  ) {
    if (presence.place.kind !== "file" || presence.place.file !== binding.file) return;
    const color = person.color % 12;
    const state = seenOf(person.id);
    const isMoving = Date.now() - state.cursorAt < LABEL_MS || presence.isTyping;
    const showsLabel = isMoving && !isHidden(person.login, "label");
    const real = realColor(color);
    for (const [index, { anchor, head }] of presence.cursors.entries()) {
      const at = binding.offsetOf(fromBase64Safe(head));
      const from = binding.offsetOf(fromBase64Safe(anchor));
      if (at === undefined || from === undefined) continue;
      const { position, spot, isInView } = this.spotOf(model, at);
      if (from !== at) {
        const range = monaco.Range.fromPositions(
          model.getPositionAt(Math.min(from, at)),
          model.getPositionAt(Math.max(from, at)),
        );
        marks.push({ range, options: { className: `live-selection live-selection-${color}` } });
      }
      marks.push({
        range: monaco.Range.fromPositions(position),
        options: {
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          overviewRuler: { color: real, position: monaco.editor.OverviewRulerLane.Full },
          minimap: { color: real, position: monaco.editor.MinimapPosition.Inline },
        },
      });
      if (index === 0 && !isInView) {
        const top = this.editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
        (position.lineNumber < top ? away.up : away.down).push(person);
      }
      if (!spot || !isInView) continue;
      const className = [
        "live-caret",
        presence.isIdle ? "live-idle" : "",
        index === 0 && showsLabel ? "live-named" : "",
      ].join(" ");
      const element = this.part(`caret ${person.id} ${index}`, className, used, person);
      element.style.transform = `translate(${spot.left}px, ${spot.top}px)`;
      element.style.height = `${spot.height}px`;
      const above = index === 0 && showsLabel ? (labels.get(position.lineNumber) ?? 0) : 0;
      if (index === 0 && showsLabel) labels.set(position.lineNumber, above + 1);
      // On the first line there is no room above, so labels go below there.
      const isAtTop = spot.top < 16 * (above + 1);
      element.style.setProperty(
        "--label",
        isAtTop ? `${spot.height + above * 16}px` : `${-(above + 1) * 16}px`,
      );
    }
  }

  private drawPointer(
    model: monaco.editor.ITextModel,
    binding: Binding,
    person: Person,
    used: Set<string>,
  ) {
    const { pointer, pointerAt } = seenOf(person.id);
    if (!pointer?.at || pointer.place.kind !== "file" || pointer.place.file !== binding.file)
      return;
    if (isHidden(person.login, "pointer")) return;
    const at = binding.offsetOf(fromBase64Safe(pointer.at));
    if (at === undefined) return;
    const { spot, isInView } = this.spotOf(model, at);
    if (!spot || !isInView) return;
    const { typicalHalfwidthCharacterWidth: letter } = this.editor.getOption(
      monaco.editor.EditorOption.fontInfo,
    );
    const { width, height } = this.editor.getLayoutInfo();
    const x = Math.min(width - 12, Math.max(0, spot.left + pointer.x * letter));
    const y = Math.min(height - 12, Math.max(0, spot.top + pointer.y * spot.height));
    const age = Date.now() - pointerAt;
    const className = [
      "live-pointer",
      age > IDLE_MS ? "live-idle" : "",
      age < LABEL_MS && !isHidden(person.login, "label") ? "live-named" : "",
    ].join(" ");
    const element = this.part(`pointer ${person.id}`, className, used, person);
    element.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** At the edge, who is further up or down. Clicking goes there. */
  private drawAway(binding: Binding, away: { up: Person[]; down: Person[] }, used: Set<string>) {
    for (const [side, people] of Object.entries(away) as ["up" | "down", Person[]][]) {
      for (const [index, person] of people.slice(0, 4).entries()) {
        const key = `edge ${person.id}`;
        const element = this.part(key, `live-edge live-edge-${side}`, used, person);
        element.style.setProperty("--index", String(index));
        const label = element.lastElementChild as HTMLElement;
        label.textContent = `${side === "up" ? "↑" : "↓"} ${person.name}`;
        // Not the mouse button going down, which would take the focus.
        element.onmousedown = (event) => event.preventDefault();
        element.onclick = () => {
          const head = useLive.getState().presences[person.id]?.cursors[0]?.head;
          const model = this.editor.getModel();
          const at = head && binding.offsetOf(fromBase64Safe(head));
          if (model && typeof at === "number") {
            this.editor.revealPositionInCenter(model.getPositionAt(at));
          }
        };
      }
    }
  }
}

/** What comes from others may be anything. */
function fromBase64Safe(text: string): Uint8Array {
  try {
    return fromBase64(text);
  } catch {
    return new Uint8Array();
  }
}

/** The minimap and the scrollbar do not know variables of the page. */
const realColors = new Map<number, string>();
function realColor(color: number): string {
  const known = realColors.get(color);
  if (known) return known;
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--peer-${color}`);
  realColors.set(color, value.trim());
  return value.trim();
}

export function attachLiveLayer(editor: CodeEditor): () => void {
  const layer = new Layer(editor);
  return () => layer.dispose();
}

/** Where someone's mouse is, for the tests. */
export const pointerOf = (who: number) => seen.get(who)?.pointer;

let started = false;
export function startCursors() {
  if (started) return;
  started = true;
  onLive("pointer", ({ who, pointer }) => {
    const state = seenOf(who);
    state.pointer = pointer ?? undefined;
    state.pointerAt = Date.now();
    redraw();
  });
  useLive.subscribe(({ presences, projects, current }, before) => {
    if (presences !== before.presences) {
      for (const [key, presence] of Object.entries(presences)) {
        const who = Number(key);
        const state = seenOf(who);
        const cursor = JSON.stringify([presence.place, presence.cursors]);
        if (cursor !== state.cursor) {
          state.cursor = cursor;
          state.cursorAt = Date.now();
        }
      }
    }
    if (projects !== before.projects || current !== before.current) {
      for (const who of seen.keys()) if (!personOf(who)) seen.delete(who);
    }
    redraw();
  });
  onEnter(redraw);
  onLeave(() => {
    seen.clear();
    redraw();
  });
  useSettings.subscribe(({ values }, before) => {
    if (values === before.values) return;
    realColors.clear();
    redraw();
  });
}
