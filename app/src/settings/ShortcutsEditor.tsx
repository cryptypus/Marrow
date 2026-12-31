import { useVirtualizer } from "@tanstack/react-virtual";
import { FileJson } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { keysLabel, parseKeys, pressOf } from "../commands/keys";
import { allCommands } from "../commands/registry";
import { changeShortcut, setRecording, shortcutFor, useShortcuts } from "../commands/shortcuts";
import { IconButton } from "../components/IconButton";
import { useActiveEditor } from "../editors/active";
import { isMac } from "../stores/project";

interface Row {
  id: string;
  title: string;
  keys: string | undefined;
  own: boolean;
}

const ROW = 30;

/** All commands with their shortcuts, and `keybindings.json` behind them. */
export function ShortcutsEditor() {
  const { rules, user, locked } = useShortcuts();
  const editor = useActiveEditor((state) => state.editor);
  const [filter, setFilter] = useState("");
  const [recording, setRecordingFor] = useState<string>();
  const scroller = useRef<HTMLDivElement>(null);
  const mac = isMac();

  const rows = useMemo<Row[]>(() => {
    const own = allCommands()
      .filter(({ hidden }) => !hidden)
      .map(({ id, title, category }) => ({
        id,
        title: category ? `${category}: ${title}` : title,
      }));
    const known = new Set(own.map(({ id }) => id));
    const more = (editor?.getSupportedActions() ?? [])
      .filter(({ id, label }) => !known.has(id) && label !== "")
      .map(({ id, label }) => ({ id, title: label }));
    return [...own, ...more]
      .map((row) => ({
        ...row,
        keys: shortcutFor(row.id, rules),
        own: user.some(({ command }) => command === row.id || command === `-${row.id}`),
      }))
      .toSorted((a, b) => a.title.localeCompare(b.title));
  }, [rules, user, editor]);

  const wanted = filter.trim().toLowerCase();
  const pressed = parseKeys(wanted.replaceAll(/\s*\+\s*/g, "+"), mac);
  const words = wanted.split(/\s+/);
  const shown = rows.filter(({ title, keys, id }) => {
    const text = `${title} ${keys ? keysLabel(keys, mac) : ""} ${id}`.toLowerCase();
    return words.every((word) => text.includes(word)) || (pressed && keys === pressed);
  });
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 10,
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-none items-center gap-2 px-6 pt-4 pb-3">
        <input
          type="search"
          data-autofocus
          aria-label="Search shortcuts"
          placeholder="Search by command or keys"
          className="field w-full max-w-xl"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <IconButton
          label="Open keybindings.json"
          icon={FileJson}
          command="workbench.action.openGlobalKeybindingsFile"
        />
      </div>
      {locked && (
        <p role="alert" className="px-6 pb-2 text-medium">
          keybindings.json is damaged, so shortcuts can only be changed there.
        </p>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4">
        <ul className="relative max-w-3xl" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index, start }) => {
            const row = shown[index];
            if (!row) return null;
            return (
              <li
                key={row.id}
                title={row.id}
                className="group absolute inset-x-0 flex items-center gap-3 rounded-[3px] px-2 hover:bg-hover"
                style={{ height: ROW, transform: `translateY(${start}px)` }}
              >
                <span className="min-w-0 flex-1 truncate">{row.title}</span>
                {recording === row.id ? (
                  <Recorder row={row} rows={rows} stop={() => setRecordingFor(undefined)} />
                ) : (
                  <>
                    {!locked && (
                      <span className="flex w-0 gap-3 overflow-hidden text-secondary group-focus-within:w-auto group-hover:w-auto">
                        <Action row={row} label="Change" run={() => setRecordingFor(row.id)} />
                        {row.keys && (
                          <Action
                            row={row}
                            label="Remove"
                            run={() => void changeShortcut(row.id, "")}
                          />
                        )}
                        {row.own && (
                          <Action
                            row={row}
                            label="Reset"
                            run={() => void changeShortcut(row.id, undefined)}
                          />
                        )}
                      </span>
                    )}
                    <span className="w-44 flex-none text-right">
                      {row.keys && keysLabel(row.keys, mac)}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {shown.length === 0 && <p className="px-2 text-secondary">No command matches</p>}
      </div>
    </div>
  );
}

/** Takes the next one or two key presses as the new shortcut. */
function Recorder({ row, rows, stop }: { row: Row; rows: Row[]; stop: () => void }) {
  const [keys, setKeys] = useState("");
  const mac = isMac();
  useEffect(() => {
    setRecording(true);
    return () => setRecording(false);
  }, []);
  const others = rows.filter((other) => other.id !== row.id && other.keys === keys);
  const onKeyDown = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const press = pressOf(event.nativeEvent);
    if (press === "escape") return stop();
    if (press === "enter" && keys !== "") {
      void changeShortcut(row.id, keys);
      return stop();
    }
    // Plain letters are for typing.
    if (!press || (!/^(?:ctrl|alt|cmd|shift\+f?\d)/.test(press) && !/^f\d+$/.test(press))) return;
    setKeys((old) => (old === "" || old.includes(" ") ? press : `${old} ${press}`));
  };
  return (
    <button
      type="button"
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- takes the place of the button clicked
      autoFocus
      className="text-accent outline-none"
      onKeyDown={onKeyDown}
      onBlur={stop}
    >
      {keys === ""
        ? "Press the keys, or Esc"
        : `${keysLabel(keys, mac)}, Enter keeps it${
            others[0] ? `. Also used by “${others[0].title}”` : ""
          }`}
    </button>
  );
}

function Action({ row, label, run }: { row: Row; label: string; run: () => void }) {
  return (
    <button
      type="button"
      aria-label={`${label} shortcut of ${row.title}`}
      className="hover:text-primary"
      onClick={run}
    >
      {label}
    </button>
  );
}
