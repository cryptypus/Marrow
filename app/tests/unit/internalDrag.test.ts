// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { startInternalDrag } from "../../src/app/internalDrag";

it("runs an internal drop with the current modifiers and ends the drag", () => {
  class TestDragEvent extends MouseEvent {
    readonly dataTransfer: DataTransfer | null;
    constructor(type: string, options?: DragEventInit) {
      super(type, options);
      this.dataTransfer = options?.dataTransfer ?? null;
    }
  }
  vi.stubGlobal("DragEvent", TestDragEvent);
  vi.stubGlobal("DataTransfer", Map);
  const source = document.createElement("div");
  const target = document.createElement("div");
  source.dataset["internalDrag"] = "";
  document.body.replaceChildren(source, target);
  Object.defineProperty(document, "elementFromPoint", { value: () => target, configurable: true });

  const received: string[] = [];
  source.addEventListener("dragstart", () => received.push("start"));
  source.addEventListener("dragend", () => received.push("end"));
  target.addEventListener("dragover", (event) => event.preventDefault());
  target.addEventListener("drop", (event) => received.push(event.ctrlKey ? "copy" : "move"));
  startInternalDrag();

  source.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
  target.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerId: 1,
      buttons: 1,
      clientX: 2,
    }),
  );
  expect(received).toEqual([]);
  target.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      pointerId: 1,
      buttons: 1,
      clientX: 20,
    }),
  );
  target.dispatchEvent(
    new PointerEvent("pointerup", { bubbles: true, pointerId: 1, ctrlKey: true }),
  );
  expect(received).toEqual(["start", "copy", "end"]);
  vi.unstubAllGlobals();
});
