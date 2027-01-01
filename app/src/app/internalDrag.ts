interface Drag {
  source: HTMLElement;
  pointer: number;
  x: number;
  y: number;
  data?: DataTransfer;
  target?: Element;
}

/** Keeps app-only drags inside the page when the webview owns native file drops. */
export function startInternalDrag() {
  let drag: Drag | undefined;
  let suppressClick = false;

  function send(
    target: Element,
    type: string,
    event: PointerEvent,
    dataTransfer: DataTransfer,
    relatedTarget: Element | null = null,
  ) {
    return target.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        relatedTarget,
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      }),
    );
  }

  function finish(event?: PointerEvent, drop = false) {
    if (!drag) return;
    const { source, data, target: previous } = drag;
    drag = undefined;
    if (!data) return;
    const pointer = event ?? new PointerEvent("pointercancel");
    const target = drop ? document.elementFromPoint(pointer.clientX, pointer.clientY) : previous;
    if (previous && previous !== target) send(previous, "dragleave", pointer, data, target ?? null);
    if (drop && target && !send(target, "dragover", pointer, data)) {
      send(target, "drop", pointer, data);
    }
    if (target) send(target, "dragleave", pointer, data);
    send(source, "dragend", pointer, data);
    suppressClick = true;
  }

  document.addEventListener("pointerdown", (event) => {
    suppressClick = false;
    if (
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest("button, input")
    )
      return;
    const source = event.target.closest<HTMLElement>("[data-internal-drag]");
    if (source) drag = { source, pointer: event.pointerId, x: event.clientX, y: event.clientY };
  });

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!drag || event.pointerId !== drag.pointer) return;
      if (event.buttons === 0) {
        finish(event);
        return;
      }
      if (!drag.data) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.data = new DataTransfer();
        if (!send(drag.source, "dragstart", event, drag.data)) {
          drag = undefined;
          return;
        }
      }
      event.preventDefault();
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (drag.target && target !== drag.target)
        send(drag.target, "dragleave", event, drag.data, target);
      if (target) {
        drag.target = target;
        send(target, "dragover", event, drag.data);
      } else delete drag.target;
    },
    { passive: false },
  );

  document.addEventListener("pointerup", (event) => {
    if (event.pointerId === drag?.pointer) finish(event, true);
  });
  document.addEventListener("pointercancel", (event) => {
    if (event.pointerId === drag?.pointer) finish(event);
  });
  document.addEventListener(
    "click",
    (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );
  window.addEventListener("blur", () => finish());
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") finish();
  });
}
