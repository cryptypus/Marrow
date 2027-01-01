import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, type LucideIcon } from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { type How, howOf, select } from "../utils/multiSelect";
import { useScrollMemory } from "../utils/scrollMemory";
import type { Icon } from "../utils/fileIcons";
import { IconButton } from "./IconButton";
import { Menu, type MenuEntry } from "./Menu";

const ROW_HEIGHT = 22;

export interface TreeRow {
  id: string;
  /** Starts at 0. */
  depth: number;
  label: string;
  /** Takes the place of the label, for example to mark what a search found. */
  content?: ReactNode;
  /** Quieter text after the label. */
  detail?: string;
  icon?: Icon | undefined;
  tint?: string | undefined;
  /** Colour class of the label. */
  tone?: string;
  struck?: boolean;
  /** At the right, such as a letter for the kind of change or a count. */
  badge?: string | undefined;
  /** Who is here, before the badge. */
  faces?: ReactNode;
  /** `undefined` when the row has nothing below it. */
  expanded?: boolean | undefined;
  heading?: boolean;
  title?: string;
  /** Buttons that appear while the pointer is on the row. */
  actions?: { label: string; icon: LucideIcon; run: () => void }[];
  /** An input that takes the place of the row. */
  input?: ReactNode;
}

interface TreeProps {
  label: string;
  rows: TreeRow[];
  selected: string[];
  focused: string | undefined;
  onSelect: (ids: string[], focused: string) => void;
  /** `keep` when the row was opened on purpose, with Enter or a double click. */
  onOpen: (row: TreeRow, keep: boolean) => void;
  onToggle: (row: TreeRow) => void;
  /** `row` is undefined for the empty space below the rows. */
  menu: (row: TreeRow | undefined) => MenuEntry[];
  /** Changes when the focused row should be brought into view. */
  reveal?: number;
  onDragStart?: (row: TreeRow, event: DragEvent) => void;
  onDragEnd?: () => void;
  expandOnHover?: (id: string) => void;
  /** Whether something can be dropped on a row, or on the empty space. */
  canDrop?: (row: TreeRow | undefined, event: DragEvent) => boolean;
  onDrop?: (row: TreeRow | undefined, event: DragEvent) => void;
}

export function useTreeSelection() {
  const [selection, setSelection] = useState<{ selected: string[]; focused: string | undefined }>({
    selected: [],
    focused: undefined,
  });
  return {
    ...selection,
    onSelect: (selected: string[], focused: string) => setSelection({ selected, focused }),
  };
}

const elementId = (tree: string, row: string) => `${tree}-${row}`.replaceAll(/\s/g, "-");

/** A virtualized tree with keyboard navigation, several selected rows and context menus. */
export function Tree(props: TreeProps) {
  const { label, rows, selected, focused, onSelect, onOpen, onToggle, menu, reveal = 0 } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const anchor = useRef<string>(undefined);
  const typed = useRef({ text: "", at: 0 });
  const [dropRow, setDropRow] = useState<string>();
  const { expandOnHover } = props;
  const hovered =
    dropRow && rows.find((row) => row.id === dropRow)?.expanded === false ? dropRow : undefined;
  useEffect(() => {
    if (!hovered || !expandOnHover) return;
    const timer = window.setTimeout(() => expandOnHover(hovered), 600);
    return () => window.clearTimeout(timer);
  }, [hovered, expandOnHover]);
  const remembered = useScrollMemory(`tree:${label}`, scroller);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.id ?? index,
    initialOffset: remembered,
    overscan: 10,
  });

  const focusedIndex = rows.findIndex((row) => row.id === focused);
  const editingIndex = rows.findIndex((row) => row.input != null);
  useEffect(() => {
    if (editingIndex >= 0) virtualizer.scrollToIndex(editingIndex);
  }, [editingIndex, virtualizer]);
  useEffect(() => {
    if (reveal > 0 && focusedIndex >= 0) virtualizer.scrollToIndex(focusedIndex);
    // oxlint-disable-next-line react/exhaustive-deps -- only when asked, not when rows move
  }, [reveal, focusedIndex >= 0]);

  /** Without anything to expand, the column for arrows would be empty space. */
  const flat = rows.every((row) => row.expanded === undefined);
  const marks = new Set(selected);

  const choose = (row: TreeRow, how: How = "only") => {
    const order = rows.map(({ id }) => id);
    const next = select({ ids: marks, anchor: anchor.current ?? focused }, order, row.id, how);
    anchor.current = next.anchor;
    onSelect([...next.ids], row.id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as Element).closest("input")) return;
    const index = focusedIndex;
    const row = rows[index];
    const go = (target: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, target))];
      if (!next) return;
      choose(next, event.shiftKey ? "range" : "only");
      virtualizer.scrollToIndex(rows.indexOf(next));
    };
    const page = Math.floor((scroller.current?.clientHeight ?? 0) / ROW_HEIGHT) - 1;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    switch (event.key) {
      case "ArrowDown":
        go(index + 1);
        break;
      case "ArrowUp":
        go(index - 1);
        break;
      case "PageDown":
        go(index + page);
        break;
      case "PageUp":
        go(index - page);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "ArrowRight":
        if (row?.expanded === false) onToggle(row);
        else go(index + 1);
        break;
      case "ArrowLeft":
        if (row?.expanded) onToggle(row);
        else if (row) {
          const parent = rows.findLastIndex((r, i) => i < index && r.depth < row.depth);
          if (parent >= 0) go(parent);
        }
        break;
      case "Enter":
      case " ":
        if (!plain || !row) return;
        if (row.expanded === undefined) onOpen(row, event.key === "Enter");
        else onToggle(row);
        break;
      case "a":
        if (!event.ctrlKey && !event.metaKey) return find(event);
        if (focused)
          onSelect(
            rows.map(({ id }) => id),
            focused,
          );
        break;
      default:
        return find(event);
    }
    event.preventDefault();
  };

  /** Typing goes to the next row that starts with it. */
  const find = (event: KeyboardEvent) => {
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    const now = Date.now();
    const { text, at } = typed.current;
    typed.current = { text: (now - at < 800 ? text : "") + event.key.toLowerCase(), at: now };
    const start = Math.max(0, focusedIndex + (typed.current.text.length === 1 ? 1 : 0));
    const wanted = typed.current.text;
    const matches = (row: TreeRow) => row.label.toLowerCase().startsWith(wanted);
    const next = rows.slice(start).find(matches) ?? rows.find(matches);
    if (!next) return;
    choose(next);
    virtualizer.scrollToIndex(rows.indexOf(next));
    event.preventDefault();
  };

  const rowOf = (target: EventTarget) => {
    const id = (target as Element).closest<HTMLElement>("[data-row]")?.dataset["row"];
    return rows.find((candidate) => candidate.id === id);
  };

  const entries = (target: Element) => {
    // The keyboard's menu key targets the tree itself, which means the focused row.
    const byKeyboard = target === scroller.current && document.activeElement === target;
    const row = rowOf(target) ?? (byKeyboard ? rows[focusedIndex] : undefined);
    if (row && !marks.has(row.id)) choose(row);
    return menu(row);
  };

  const { canDrop, onDrop } = props;
  return (
    <Menu entries={entries}>
      <div
        ref={scroller}
        role="tree"
        aria-label={label}
        aria-multiselectable
        aria-activedescendant={focused && elementId(label, focused)}
        tabIndex={0}
        data-autofocus
        className="group/tree min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (event.target !== event.currentTarget) return;
          const [first] = rows;
          if (!focused && first) onSelect([], first.id);
        }}
        onDragOver={(event) => {
          const row = rowOf(event.target);
          if (!canDrop?.(row, event)) return setDropRow(undefined);
          event.preventDefault();
          setDropRow(row?.id ?? "");
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDropRow(undefined);
          }
        }}
        onDragEnd={() => setDropRow(undefined)}
        onDrop={(event) => {
          event.preventDefault();
          setDropRow(undefined);
          const row = rowOf(event.target);
          if (canDrop?.(row, event)) onDrop?.(row, event);
        }}
      >
        <div
          className={`relative min-h-full ${dropRow === "" ? "bg-active" : ""}`}
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <Row
                key={row.id}
                id={elementId(label, row.id)}
                row={row}
                top={item.start}
                selected={marks.has(row.id)}
                focused={row.id === focused}
                dropping={row.id === dropRow}
                flat={flat}
                onClick={(event) => {
                  const how = howOf(event);
                  choose(row, how);
                  // Selecting several is about them, not about opening one.
                  if (how !== "only") return;
                  if (row.expanded === undefined) onOpen(row, event.detail > 1);
                  else if (event.detail === 1 || row.heading) onToggle(row);
                }}
                {...(props.onDragStart
                  ? {
                      onDragStart: (event: DragEvent) => {
                        if (!marks.has(row.id)) choose(row);
                        props.onDragStart?.(row, event);
                      },
                    }
                  : {})}
                {...(props.onDragEnd ? { onDragEnd: props.onDragEnd } : {})}
              />
            );
          })}
        </div>
      </div>
    </Menu>
  );
}

interface RowProps {
  id: string;
  row: TreeRow;
  top: number;
  selected: boolean;
  focused: boolean;
  dropping: boolean;
  flat: boolean;
  onClick: (event: MouseEvent) => void;
  onDragStart?: (event: DragEvent) => void;
  onDragEnd?: () => void;
}

function Row({ id, row, top, selected, focused, dropping, flat, ...events }: RowProps) {
  const RowIcon = row.icon;
  const place = { transform: `translateY(${top}px)`, paddingLeft: flat ? 20 : 6 + row.depth * 10 };
  const { onClick, onDragStart, onDragEnd } = events;
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={selected}
      aria-expanded={row.expanded}
      tabIndex={-1}
      data-row={row.id}
      data-internal-drag={onDragStart !== undefined && !row.input ? "" : undefined}
      className={`group/row absolute inset-x-0 flex h-[22px] items-center gap-1.5 pr-2.5 whitespace-nowrap ${
        dropping ? "bg-active" : selected ? "bg-hover group-focus/tree:bg-active" : "hover:bg-hover"
      } ${focused ? "group-focus-visible/tree:outline group-focus-visible/tree:-outline-offset-1 group-focus-visible/tree:outline-accent" : ""} ${
        row.heading ? "font-semibold" : ""
      }`}
      title={row.title ?? row.label}
      style={place}
      onClick={row.input ? undefined : onClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      {!flat &&
        Array.from({ length: row.depth }, (_, level) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- a line is its level
            key={level}
            aria-hidden
            className="absolute inset-y-0 w-px bg-border opacity-0 group-hover/tree:opacity-100 group-focus/tree:opacity-100"
            style={{ left: 14 + level * 10 }}
          />
        ))}
      {!flat && (
        <span className="grid size-4 flex-none place-items-center text-secondary">
          {row.expanded !== undefined && (
            <ChevronRight
              size={14}
              className={`transition-transform duration-100 ${row.expanded ? "rotate-90" : ""}`}
            />
          )}
        </span>
      )}
      {RowIcon && (
        <RowIcon
          size={16}
          className={`flex-none ${row.tint ? "" : "text-secondary"}`}
          {...(row.tint ? { style: { color: row.tint } } : {})}
        />
      )}
      {row.input ?? (
        <>
          <span
            className={`truncate ${row.detail ? "flex-none max-w-[75%]" : ""} ${row.tone ?? ""} ${row.struck ? "line-through" : ""}`}
          >
            {row.content ?? row.label}
          </span>
          {row.detail && (
            <span className="min-w-0 truncate text-xs text-secondary">{row.detail}</span>
          )}
          <span className="ml-auto flex flex-none items-center gap-0.5 pl-1">
            {row.actions && (
              // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- only keeps clicks
              <span
                className="hidden items-center group-hover/row:flex"
                onClick={(event) => event.stopPropagation()}
              >
                {row.actions.map(({ label, icon, run }) => (
                  <IconButton key={label} label={label} icon={icon} onClick={run} size={14} />
                ))}
              </span>
            )}
            {row.faces}
            {row.badge && (
              <span className={`min-w-3 text-center text-xs ${row.tone ?? "text-secondary"}`}>
                {row.badge}
              </span>
            )}
          </span>
        </>
      )}
    </div>
  );
}
