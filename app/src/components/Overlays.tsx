import { Dialog } from "radix-ui";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { type Overlay, type PickItem, useOverlay } from "../stores/overlay";
import { fuzzyFilter } from "../utils/fuzzy";
import { usePalette } from "./palette";

type OverlayOf<K extends Overlay["kind"]> = Extract<Overlay, { kind: K }>;

/** What had the focus before a dialog, because commands act on it. */
let before: Element | null = null;
useOverlay.subscribe(({ overlay }, previous) => {
  if (overlay && !previous.overlay) before = document.activeElement;
});
function returnFocus() {
  if (before instanceof HTMLElement && before.isConnected) before.focus();
}

export function Overlays() {
  const { overlay, close } = useOverlay();
  if (!overlay) return null;
  const picker = overlay.kind === "palette" || overlay.kind === "pick";
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 z-40 ${picker ? "" : "bg-black/40"}`} />
        <Dialog.Content
          {...(overlay.kind === "text" && overlay.description
            ? {}
            : { "aria-describedby": undefined })}
          onOpenAutoFocus={(event) => {
            const field = (event.currentTarget as Element).querySelector("input");
            if (!field) return;
            event.preventDefault();
            field.focus();
            // By default all text is selected, so typing would replace the leading `>`.
            if (picker) field.setSelectionRange(field.value.length, field.value.length);
            else field.select();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!useOverlay.getState().overlay) returnFocus();
          }}
          className={`overlay fixed left-1/2 z-50 w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 outline-none ${
            picker ? "top-1.5 overflow-hidden" : "top-28 max-w-md p-5"
          }`}
        >
          {overlay.kind === "palette" && <Palette key={overlay.text} initial={overlay.text} />}
          {overlay.kind === "pick" && <Pick overlay={overlay} />}
          {overlay.kind === "text" && <TextForm key={overlay.title} overlay={overlay} />}
          {overlay.kind === "ask" && <Question overlay={overlay} />}
          {overlay.kind === "plugin" && <PluginPanel overlay={overlay} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PluginPanel({ overlay }: { overlay: OverlayOf<"plugin"> }) {
  return (
    <div className="max-h-[65vh] space-y-4 overflow-auto">
      <Dialog.Title className="font-semibold wrap-anywhere">{overlay.title}</Dialog.Title>
      <p className="wrap-anywhere whitespace-pre-wrap">{overlay.text}</p>
      <Buttons>
        <button type="button" className="button" onClick={() => overlay.done(undefined)}>
          Close
        </button>
        {overlay.buttons.map((label, index) => (
          <button type="button" className="button" key={index} onClick={() => overlay.done(index)}>
            {label}
          </button>
        ))}
      </Buttons>
    </div>
  );
}

function Palette({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const { items, empty } = usePalette(text);
  return (
    <Picker
      text={text}
      setText={setText}
      placeholder="File name, > command, @ file symbol, # project symbol, : line"
      items={items}
      empty={empty}
    />
  );
}

const PICK_LIMIT = 200;

function Pick({ overlay }: { overlay: OverlayOf<"pick"> }) {
  const [text, setText] = useState("");
  const words = ({ label, detail = "" }: PickItem) => `${label} ${detail}`;
  return (
    <Picker
      text={text}
      setText={setText}
      placeholder={overlay.placeholder}
      items={fuzzyFilter(text, overlay.items, words).slice(0, PICK_LIMIT)}
      empty="No results"
    />
  );
}

interface PickerProps {
  text: string;
  setText: (text: string) => void;
  placeholder: string;
  items: PickItem[];
  empty: string;
}

function Picker({ text, setText, placeholder, items, empty }: PickerProps) {
  const close = useOverlay((state) => state.close);
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, items.length - 1);

  useEffect(() => {
    document.getElementById(`pick-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const choose = (item: PickItem | undefined) => {
    if (!item) return;
    // Closed first, because the action may open another dialog or needs the editor's focus.
    flushSync(close);
    returnFocus();
    item.run();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const count = Math.max(items.length, 1);
    if (event.key === "ArrowDown") setIndex((selected + 1) % count);
    else if (event.key === "ArrowUp") setIndex((selected - 1 + count) % count);
    else if (event.key === "PageDown") setIndex(Math.min(selected + 10, count - 1));
    else if (event.key === "PageUp") setIndex(Math.max(selected - 10, 0));
    else if (event.key === "Enter" && !event.nativeEvent.isComposing) choose(items[selected]);
    else return;
    event.preventDefault();
  };

  return (
    <>
      <Dialog.Title className="sr-only">{placeholder}</Dialog.Title>
      <input
        role="combobox"
        aria-expanded
        aria-controls="pick-list"
        aria-activedescendant={items.length > 0 ? `pick-${selected}` : undefined}
        aria-label={placeholder}
        placeholder={placeholder}
        spellCheck={false}
        className="h-10 w-full bg-transparent px-3.5 outline-none placeholder:text-secondary"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setIndex(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div id="pick-list" role="listbox" className="max-h-96 overflow-y-auto px-1 pb-1">
        {items.map((item, position) => {
          const Icon = item.icon;
          return (
            <div
              // oxlint-disable-next-line react/no-array-index-key -- two files can look the same
              key={position}
              id={`pick-${position}`}
              role="option"
              aria-selected={position === selected}
              tabIndex={-1}
              className={`flex h-[26px] items-center gap-2 rounded-[3px] px-2.5 whitespace-nowrap ${
                position === selected ? "bg-active" : "hover:bg-hover"
              }`}
              onClick={() => choose(item)}
            >
              {Icon && <Icon size={15} className="flex-none text-secondary" />}
              <span className="flex-none">{item.label}</span>
              {item.detail && (
                <span className="min-w-0 truncate text-xs text-secondary">{item.detail}</span>
              )}
              {item.hint && <span className="ml-auto pl-4 text-secondary">{item.hint}</span>}
            </div>
          );
        })}
        {items.length === 0 && <p className="px-2.5 py-1 text-secondary">{empty}</p>}
      </div>
    </>
  );
}

function TextForm({ overlay }: { overlay: OverlayOf<"text"> }) {
  const { title, value, secret, description, placeholder, action, check, done } = overlay;
  const [text, setText] = useState(value);
  const close = useOverlay((state) => state.close);
  const problem = text === "" ? undefined : check?.(text);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() !== "" && !problem) done(text);
  };
  return (
    <form className="space-y-4" onSubmit={submit}>
      <Dialog.Title className="font-semibold">{title}</Dialog.Title>
      {description && (
        <Dialog.Description className="text-secondary">{description}</Dialog.Description>
      )}
      <input
        aria-label={title}
        type={secret ? "password" : "text"}
        autoComplete={secret ? "off" : undefined}
        placeholder={placeholder}
        spellCheck={false}
        className="field w-full"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {problem && (
        <p role="alert" className="text-critical">
          {problem}
        </p>
      )}
      <Buttons>
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        <button
          type="submit"
          className="button button-primary"
          disabled={text.trim() === "" || problem !== undefined}
        >
          {action}
        </button>
      </Buttons>
    </form>
  );
}

function Question({ overlay }: { overlay: OverlayOf<"ask"> }) {
  const { title, message, choices, done } = overlay;
  const close = useOverlay((state) => state.close);
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => primary.current?.focus(), []);
  return (
    <div className="space-y-4">
      <Dialog.Title className="font-semibold wrap-anywhere">{title}</Dialog.Title>
      <p className="wrap-anywhere whitespace-pre-wrap">{message}</p>
      <Buttons>
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        {choices.map(({ id, label, primary: main }) => (
          <button
            key={id}
            ref={main ? primary : undefined}
            type="button"
            className={`button ${main ? "button-primary" : ""}`}
            onClick={() => done(id)}
          >
            {label}
          </button>
        ))}
      </Buttons>
    </div>
  );
}

const Buttons = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap justify-end gap-2">{children}</div>
);
