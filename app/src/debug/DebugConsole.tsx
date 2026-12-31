import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, Trash2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../components/IconButton";
import { openFile } from "../stores/files";
import { baseName } from "../utils/paths";
import { clearConsole, type ConsoleLine, evaluateLine, useDebug } from "./store";

const TONES: Record<ConsoleLine["kind"], string> = {
  output: "",
  error: "text-critical",
  note: "text-secondary",
  input: "text-low",
  result: "",
};

/** What was asked before, the newest last. It outlives the panel. */
const asked: string[] = [];

export function DebugConsole({ tools }: { tools: HTMLElement | null }) {
  const lines = useDebug((state) => state.lines);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [text, setText] = useState("");
  const [back, setBack] = useState(0);
  // Only what can be seen is drawn, so a program that prints a lot does not hold up typing.
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 20,
    getItemKey: (index) => lines[index]?.number ?? index,
    overscan: 10,
  });
  useEffect(() => {
    // Whoever scrolled up is reading, and should not lose the place.
    if (atEnd.current && lines.length > 0) {
      virtualizer.scrollToIndex(lines.length - 1, { align: "end" });
    }
  }, [lines, virtualizer]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (step !== 0) {
      event.preventDefault();
      const next = Math.min(asked.length, Math.max(0, back + step));
      setBack(next);
      setText(asked.at(-next) !== undefined && next > 0 ? asked.at(-next)! : "");
    } else if (event.key === "Enter" && text.trim() !== "") {
      asked.push(text);
      setText("");
      setBack(0);
      atEnd.current = true;
      void evaluateLine(text);
    }
  };

  return (
    <>
      {tools &&
        createPortal(<IconButton label="Clear" icon={Trash2} onClick={clearConsole} />, tools)}
      <div
        ref={scroller}
        role="log"
        aria-label="Debug console"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- to scroll with keys
        tabIndex={0}
        className="data min-h-0 flex-1 overflow-y-auto px-5 leading-5 outline-none select-text"
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          atEnd.current = scrollHeight - scrollTop - clientHeight < 20;
        }}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, key, start }) => {
            const line = lines[index];
            if (!line) return null;
            const { path } = line;
            return (
              <div
                key={key}
                ref={virtualizer.measureElement}
                data-index={index}
                className={`absolute inset-x-0 flex min-h-5 gap-3 ${TONES[line.kind]}`}
                style={{ transform: `translateY(${start}px)` }}
              >
                <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
                  {line.kind === "input" ? "> " : ""}
                  {line.text.replace(/\n$/, "")}
                </span>
                {path !== undefined && (
                  <button
                    type="button"
                    className="flex-none text-secondary hover:underline"
                    onClick={() => openFile(path, line.line ? { line: line.line } : {})}
                  >
                    {baseName(path)}
                    {line.line ? `:${line.line}` : ""}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <label className="flex h-7 flex-none items-center gap-1 border-t border-border pr-2 pl-4">
        <ChevronRight size={14} className="flex-none text-secondary" />
        <input
          aria-label="Evaluate"
          data-debug-input
          className="data min-w-0 flex-1 bg-transparent outline-none"
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </label>
    </>
  );
}
