import { Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../components/IconButton";
import { useOutput } from "../stores/output";

export function Output({ tools }: { tools: HTMLElement | null }) {
  const { channels, shown } = useOutput();
  const lines = channels[shown];
  const scroller = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const element = scroller.current;
    // Whoever scrolled up is reading, and should not lose the place.
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- new lines move the end
  }, [lines]);
  return (
    <>
      {tools &&
        createPortal(
          <div className="flex items-center gap-1">
            <select
              aria-label="Whose output"
              className="field h-6"
              value={shown}
              onChange={(event) => useOutput.setState({ shown: event.target.value })}
            >
              {Object.keys(channels).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <IconButton
              label="Clear"
              icon={Trash2}
              onClick={() => useOutput.setState({ channels: { ...channels, [shown]: [] } })}
            />
          </div>,
          tools,
        )}
      <pre
        ref={scroller}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- to scroll with keys
        tabIndex={0}
        className="data min-h-0 flex-1 overflow-y-auto px-5 pb-2 leading-5 whitespace-pre-wrap outline-none wrap-anywhere select-text"
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          atEnd.current = scrollHeight - scrollTop - clientHeight < 20;
        }}
      >
        {lines?.length ? lines.join("\n") : "No output"}
      </pre>
    </>
  );
}
