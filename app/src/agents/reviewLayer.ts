/** Shows findings of a review under their lines, with what can be done about them. */
import { documentOf } from "../documents/documents";
import type { CodeEditor } from "../editors/active";
import type { monaco } from "../editors/monaco";
import { nameOf } from "./about";
import { run } from "../stores/notifications";
import { dismissFinding, fixFinding, useReview } from "./codeReview";
import { type Finding, lineOf } from "./findings";

interface Shown {
  zone: string;
  widget: monaco.editor.IOverlayWidget;
  resized: ResizeObserver;
}

function button(label: string, act: () => Promise<unknown>, isPrimary = false) {
  const element = document.createElement("button");
  element.type = "button";
  element.className = `button h-6 px-2${isPrimary ? " button-primary" : ""}`;
  element.textContent = label;
  element.addEventListener("click", () => run(act));
  return element;
}

function boxOf(finding: Finding) {
  const box = document.createElement("div");
  box.className = "ai-edit";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Finding");
  box.dataset["finding"] = String(finding.id);
  const inner = document.createElement("div");
  inner.className = `my-1 border-l-2 pl-2 ${finding.isSerious ? "border-critical" : "border-medium"}`;
  const text = document.createElement("p");
  text.className = "max-w-[720px] whitespace-pre-wrap select-text wrap-anywhere";
  text.textContent = finding.text;
  const row = document.createElement("div");
  row.className = "ai-edit-buttons mt-1";
  row.append(
    button(finding.fix ? "Fix" : "Fix with an agent", () => fixFinding(finding), true),
    button("Dismiss", async () => dismissFinding(finding)),
  );
  inner.append(text, row);
  box.append(inner);
  return box;
}

export function attachReviewLayer(editor: CodeEditor): () => void {
  const shown = new Map<number, Shown>();
  let of: string | undefined;

  const remove = (id: number) => {
    const one = shown.get(id);
    if (!one) return;
    shown.delete(id);
    one.resized.disconnect();
    editor.removeOverlayWidget(one.widget);
    editor.changeViewZones((zones) => zones.removeZone(one.zone));
  };
  const add = (finding: Finding, text: string) => {
    const box = boxOf(finding);
    const widget: monaco.editor.IOverlayWidget = {
      getId: () => `marrow.finding.${finding.id}`,
      getDomNode: () => box,
      getPosition: () => null,
    };
    const { contentLeft, contentWidth } = editor.getLayoutInfo();
    box.style.left = `${contentLeft}px`;
    box.style.width = `${contentWidth - 20}px`;
    const zone: monaco.editor.IViewZone = {
      afterLineNumber: lineOf(finding, text),
      heightInPx: 60,
      domNode: document.createElement("div"),
      onDomNodeTop: (top) => {
        box.style.top = `${top}px`;
      },
    };
    editor.addOverlayWidget(widget);
    let id = "";
    editor.changeViewZones((zones) => {
      id = zones.addZone(zone);
    });
    const resized = new ResizeObserver(() => {
      if (box.offsetHeight === 0 || box.offsetHeight === zone.heightInPx) return;
      zone.heightInPx = box.offsetHeight;
      editor.changeViewZones((zones) => zones.layoutZone(id));
    });
    resized.observe(box);
    shown.set(finding.id, { zone: id, widget, resized });
  };
  const draw = () => {
    const model = editor.getModel();
    const input = model ? documentOf(model)?.input : undefined;
    const path = input?.type === "file" ? nameOf(input.path) : undefined;
    if (path !== of) for (const id of shown.keys()) remove(id);
    of = path;
    const { findings } = useReview.getState();
    const here = path === undefined ? [] : findings.filter((one) => one.path === path);
    for (const id of shown.keys()) if (!here.some((one) => one.id === id)) remove(id);
    if (!model) return;
    for (const one of here) if (!shown.has(one.id)) add(one, model.getValue());
  };
  const place = () => {
    const { contentLeft, contentWidth } = editor.getLayoutInfo();
    for (const { widget } of shown.values()) {
      widget.getDomNode().style.left = `${contentLeft}px`;
      widget.getDomNode().style.width = `${contentWidth - 20}px`;
    }
  };
  const stops = [
    useReview.subscribe(draw),
    ...[editor.onDidChangeModel(draw), editor.onDidLayoutChange(place)].map(
      (one) => () => one.dispose(),
    ),
  ];
  draw();
  return () => {
    for (const stop of stops) stop();
    for (const id of shown.keys()) remove(id);
  };
}
