import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Columns2,
  CornerDownRight,
  ListTree,
  Plus,
  Radio,
  RotateCw,
  SquareTerminal,
  Trash2,
  Ungroup,
  X,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import {
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { Menu, type MenuEntry } from "../components/Menu";
import { Sash } from "../components/Sash";
import { colorOf } from "../live/cursors";
import { personOf, useCurrentProject, useLive } from "../live/store";
import { askToType } from "../live/terminals";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { useSetting } from "../stores/settings";
import { menuFor } from "../menus/registry";
import type { TerminalSpot } from "../menus/places";
import { isFailure } from "./failures";
import { findLinks } from "./links";
import {
  addTerminalToView,
  attachTerminal,
  lineAt,
  focusOrShowTerminal,
  focusTerminal,
  nestTerminal,
  newSubTerminal,
  newTerminal,
  refitVisibleTerminals,
  removeTerminal,
  resizePanes,
  separateTerminal,
  shellFor,
  toggleTerminalCollapsed,
  toggleTerminalTree,
  type TerminalTab,
  terminalOf,
  useTerminals,
} from "./terminals";
import { buildTerminalTree } from "./tree";

const DRAG_MIME = "application/x-marrow-terminal";

export function TerminalView({ tools }: { tools: HTMLElement | null }) {
  const { all, tabs, active, pane, finding, treePinned } = useTerminals();
  const tab = tabs.find(({ id }) => id === active);
  const started = useRef(false);
  const [dropSide, setDropSide] = useState<"left" | "right" | null>(null);

  useEffect(() => {
    // Showing an empty panel means wanting a terminal.
    if (started.current || useTerminals.getState().tabs.length > 0) return;
    started.current = true;
    newTerminal();
  }, []);

  const totalCount = Object.keys(all).length;
  const showTree = treePinned ?? totalCount > 1;

  const menu = (_: Element, event: ReactMouseEvent): MenuEntry[] =>
    pane === undefined ? [] : menuFor("terminal", spotAt(pane, event.clientX, event.clientY));

  const onDragOverArea = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(DRAG_MIME) || !tab) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const isLeft = event.clientX - rect.left < rect.width / 2;
    setDropSide(isLeft ? "left" : "right");
  };

  const onDropArea = (event: DragEvent<HTMLDivElement>) => {
    const raw = event.dataTransfer.getData(DRAG_MIME);
    const side = dropSide ?? "right";
    setDropSide(null);
    if (!raw || !tab) return;
    event.preventDefault();
    const id = Number(raw);
    if (Number.isFinite(id)) addTerminalToView(id, tab.id, side);
  };

  return (
    <div className="flex min-h-0 flex-1">
      {tools && createPortal(<Tools showTree={showTree} />, tools)}
      <Menu entries={menu} offersCopy={false}>
        <div
          className="relative flex min-h-0 min-w-0 flex-1 pl-3"
          onDragOver={onDragOverArea}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDropSide(null);
            }
          }}
          onDrop={onDropArea}
        >
          {tab && <Panes key={tab.id} tab={tab} activePane={pane} />}
          {!tab && (
            <p className="pt-2 text-secondary">
              No terminal is open.{" "}
              <button
                type="button"
                className="text-primary underline"
                onClick={() => runCommand("workbench.action.terminal.new")}
              >
                Open one
              </button>
            </p>
          )}
          {dropSide && (
            <div
              aria-hidden
              className={`pointer-events-none absolute inset-y-1 z-20 flex w-1/2 items-center justify-center rounded-[3px] border border-accent bg-selection/40 text-xs text-primary ${
                dropSide === "left" ? "left-2" : "right-2"
              }`}
            >
              Add to view ({dropSide})
            </div>
          )}
          {finding && <Find />}
        </div>
      </Menu>
      {showTree && totalCount > 0 && <TerminalTree />}
    </div>
  );
}

function Tools({ showTree }: { showTree: boolean }) {
  const shells = useProject((state) => state.shells);
  const live = useCurrentProject() !== undefined;
  const usual = shellFor(useSetting("terminal.integrated.shell"), shells);
  return (
    <div className="flex items-center">
      <IconButton label="New terminal" icon={Plus} command="workbench.action.terminal.new" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger aria-label="Choose a shell" className="icon-button w-4">
          <ChevronDown size={13} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" className="overlay z-50 min-w-44 p-1">
            {shells.map(({ name, path }) => (
              <DropdownMenu.Item
                key={path + name}
                className="flex h-7 items-center rounded-[3px] px-2.5 outline-none data-highlighted:bg-active"
                onSelect={() => runCommand("workbench.action.terminal.new", { shell: name })}
              >
                {name}
                {path === usual?.path && (
                  <span className="ml-auto pl-6 text-secondary">Default</span>
                )}
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Separator className="mx-2 my-1 h-px bg-border" />
            <DropdownMenu.Item
              className="flex h-7 items-center rounded-[3px] px-2.5 outline-none data-highlighted:bg-active"
              onSelect={() => runCommand("workbench.action.terminal.selectDefaultShell")}
            >
              Default shell…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <IconButton
        label="Split terminal"
        icon={Columns2}
        command="workbench.action.terminal.split"
      />
      <IconButton
        label="New sub-terminal"
        icon={CornerDownRight}
        command="marrow.terminal.newSubTerminal"
      />
      <IconButton
        label="Show terminal tree"
        icon={ListTree}
        pressed={showTree}
        onClick={toggleTerminalTree}
      />
      <IconButton label="Refresh terminal" icon={RotateCw} command="marrow.terminal.refresh" />
      {live && <IconButton label="Share terminal" icon={Radio} command="marrow.terminal.share" />}
      <IconButton label="End terminal" icon={Trash2} command="workbench.action.terminal.kill" />
    </div>
  );
}

function Panes({ tab, activePane }: { tab: TerminalTab; activePane: number | undefined }) {
  const container = useRef<HTMLDivElement>(null);
  const paneCount = tab.panes.length;

  const panesKey = tab.panes.join(",");
  useEffect(() => {
    if (!panesKey) return;
    const frame = requestAnimationFrame(refitVisibleTerminals);
    return () => cancelAnimationFrame(frame);
  }, [panesKey]);

  return (
    <div ref={container} className="flex h-full min-h-0 min-w-0 flex-1">
      {tab.panes.map((id, index) => (
        <Fragment key={id}>
          <div
            data-terminal-pane={id}
            className={`relative h-full min-h-0 min-w-0 ${
              index > 0 ? "border-l border-border pl-2" : ""
            } ${paneCount > 1 && activePane === id ? "border-t border-t-accent" : ""}`}
            style={{ flexGrow: tab.sizes[index] ?? 1 / paneCount, flexShrink: 1, flexBasis: 0 }}
          >
            {index > 0 && (
              <Sash
                label="Resize terminals"
                direction="row"
                className="-left-0.5"
                onMove={(delta) =>
                  resizePanes(tab.id, index, delta / (container.current?.clientWidth || 1))
                }
              />
            )}
            <Shared id={id} />
            <Pane id={id} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Pane({ id }: { id: number }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const detach = attachTerminal(id, container.current);
    if (useTerminals.getState().pane === id) focusTerminal(id);
    return detach;
  }, [id]);
  const isShared = useTerminals(({ all }) => all[id]?.shared ?? all[id]?.remote);
  return (
    <div
      ref={container}
      className={`absolute inset-0 overflow-hidden pl-[inherit] ${isShared ? "top-7" : ""}`}
    />
  );
}

/** Says above a shared terminal that it is shared, whose it is and who types. */
function Shared({ id }: { id: number }) {
  const info = useTerminals(({ all }) => all[id]);
  const shared = info?.shared ?? info?.remote?.id;
  const terminal = useLive(({ terminals }) => terminals.find((one) => one.id === shared));
  useCurrentProject();
  if (!info || shared === undefined) return null;
  const typing = terminal?.typing == null ? undefined : personOf(terminal.typing);
  const owner = info.remote && personOf(info.remote.owner);
  const who = terminal?.sharing
    ? Object.values(terminal.sharing.people).includes("type") ||
      terminal.sharing.everyone === "type"
    : false;
  const count = terminal?.watchers.length ?? 0;
  const words = info.remote
    ? `${owner?.name ?? "Someone"}'s terminal${terminal ? "" : ", no longer shared"}. ${
        terminal?.access === "type" ? "What you type runs on their computer." : "You may watch."
      }`
    : `Shared. ${count === 0 ? "No viewers" : count === 1 ? "1 watches" : `${count} watch`}${
        who ? ", and others may type" : ""
      }.`;
  return (
    <div className="flex h-7 items-center gap-2 pr-3 text-xs text-secondary">
      <Radio
        size={12}
        className={who || terminal?.access === "type" ? "text-medium" : "text-added"}
      />
      <span className="truncate">{words}</span>
      {typing && (
        <span className="truncate" style={{ color: colorOf(typing) }}>
          {typing.name} is typing
        </span>
      )}
      <span className="flex-1" />
      {info.remote && terminal?.access === "watch" && (
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => run(() => askToType(terminal))}
        >
          Request to type
        </button>
      )}
      {info.shared !== undefined && (
        <>
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => runCommand("marrow.panel.sharedTerminals")}
          >
            Change
          </button>
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => runCommand("marrow.terminal.stopSharing")}
          >
            Stop sharing
          </button>
        </>
      )}
    </div>
  );
}

const ADDRESS = /https?:\/\/[^\s"'<>]+[^\s"'<>.,;:)\]]/g;
/** What is under the pointer in a terminal. */
function spotAt(terminal: number, x: number, y: number): TerminalSpot {
  const selected = terminalOf(terminal)?.xterm.getSelection() ?? "";
  const at = lineAt(terminal, x, y);
  const text = at?.text ?? "";
  const isUnder = ({ index, length }: { index: number; length: number }) =>
    at !== undefined && index <= at.column && at.column < index + length;
  const address = [...text.matchAll(ADDRESS)].find(({ index, 0: { length } }) =>
    isUnder({ index, length }),
  )?.[0];
  const file = address
    ? undefined
    : findLinks(text).find(({ index, text: { length } }) => isUnder({ index, length }));
  const error = [selected, text].find(isFailure);
  return {
    terminal,
    selected,
    ...(file ? { file: { path: file.path, line: file.line, column: file.column } } : {}),
    ...(address ? { address } : {}),
    ...(error ? { error } : {}),
  };
}

function TerminalTree() {
  const all = useTerminals((state) => state.all);
  const tabs = useTerminals((state) => state.tabs);
  const active = useTerminals((state) => state.active);
  const pane = useTerminals((state) => state.pane);
  const collapsedList = useTerminals((state) => state.collapsed);
  const [dragOverId, setDragOverId] = useState<number | "separate" | null>(null);

  const rows = useMemo(
    () => buildTerminalTree({ all, tabs, active, pane }, new Set(collapsedList)),
    [all, tabs, active, pane, collapsedList],
  );

  const rowMenu = (id: number, isInSplit: boolean): MenuEntry[] =>
    menuFor("terminal.tab", {
      terminal: id,
      isInSplit,
      isShown: rows.find((row) => row.id === id)?.inActiveView === true,
    });

  return (
    <div
      role="tree"
      aria-label="Terminals"
      className="flex w-52 flex-none flex-col overflow-y-auto border-l border-border py-1 select-none"
    >
      <div className="flex-1">
        {rows.map((row) => {
          const info = all[row.id];
          if (!info) return null;
          const isFocused = row.id === pane;
          const label = info.title || info.name;
          const isDragOver = dragOverId === row.id;

          return (
            <Menu key={row.id} entries={() => rowMenu(row.id, row.paneCount > 1)}>
              <div
                role="treeitem"
                aria-selected={isFocused}
                aria-expanded={row.hasChildren ? !row.collapsed : undefined}
                tabIndex={isFocused ? 0 : -1}
                data-internal-drag=""
                title={`${info.name}${info.title ? ` — ${info.title}` : ""}\nDrag into the terminal area to show side-by-side`}
                style={{ paddingLeft: 6 + row.depth * 14 }}
                className={`group relative flex h-[24px] cursor-grab items-center gap-1 pr-1 ${
                  isFocused
                    ? "bg-active text-primary"
                    : row.inActiveView
                      ? "bg-hover/60 text-primary hover:bg-hover"
                      : "text-secondary hover:bg-hover hover:text-primary"
                } ${isDragOver ? "outline outline-1 -outline-offset-1 outline-accent" : ""}`}
                onClick={() => focusOrShowTerminal(row.id)}
                onAuxClick={(event) => event.button === 1 && removeTerminal(row.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    focusOrShowTerminal(row.id);
                  } else if (event.key === "ArrowLeft" && row.hasChildren && !row.collapsed) {
                    toggleTerminalCollapsed(row.id);
                  } else if (event.key === "ArrowRight" && row.hasChildren && row.collapsed) {
                    toggleTerminalCollapsed(row.id);
                  }
                }}
                onDragStart={(event) => {
                  event.dataTransfer.setData(DRAG_MIME, String(row.id));
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDragOverId(row.id);
                }}
                onDragLeave={() => {
                  if (dragOverId === row.id) setDragOverId(null);
                }}
                onDrop={(event) => {
                  const raw = event.dataTransfer.getData(DRAG_MIME);
                  setDragOverId(null);
                  if (!raw) return;
                  event.preventDefault();
                  const draggedId = Number(raw);
                  if (!Number.isFinite(draggedId) || draggedId === row.id) return;
                  if (event.shiftKey) {
                    nestTerminal(draggedId, row.id);
                  } else {
                    addTerminalToView(draggedId, row.tabId, "right");
                  }
                }}
              >
                {row.depth > 0 && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-0 bottom-0 border-l border-border"
                    style={{ left: 10 + (row.depth - 1) * 14 }}
                  />
                )}
                {row.hasChildren ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={row.collapsed ? "Expand" : "Collapse"}
                    className="grid size-4 flex-none place-items-center text-secondary hover:text-primary"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleTerminalCollapsed(row.id);
                    }}
                  >
                    {row.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  </button>
                ) : (
                  <span className="w-4 flex-none" />
                )}
                {info.remote || info.shared ? (
                  <Radio size={13} className="flex-none text-added" />
                ) : (
                  <SquareTerminal
                    size={13}
                    className={`flex-none ${info.ended ? "text-critical" : ""}`}
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
                {row.inActiveView && row.paneCount > 1 && (
                  <span
                    aria-hidden
                    className="size-1.5 flex-none rounded-full bg-accent group-hover:hidden"
                    title="Visible in current view"
                  />
                )}
                <div className="hidden items-center group-hover:flex">
                  {!row.inActiveView && active !== undefined && (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Add ${label} to current view`}
                      title="Add to current view"
                      className="icon-button size-5"
                      onClick={(event) => {
                        event.stopPropagation();
                        addTerminalToView(row.id, active, "right");
                      }}
                    >
                      <Columns2 size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`New sub-terminal under ${label}`}
                    title="New sub-terminal"
                    className="icon-button size-5"
                    onClick={(event) => {
                      event.stopPropagation();
                      newSubTerminal(row.id);
                    }}
                  >
                    <CornerDownRight size={12} />
                  </button>
                  {row.paneCount > 1 && (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Separate ${label}`}
                      title="Separate into own view"
                      className="icon-button size-5"
                      onClick={(event) => {
                        event.stopPropagation();
                        separateTerminal(row.id);
                      }}
                    >
                      <Ungroup size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`End ${label}`}
                    title="End terminal"
                    className="icon-button size-5"
                    onClick={(event) => {
                      event.stopPropagation();
                      removeTerminal(row.id);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            </Menu>
          );
        })}
      </div>
      <div
        className={`mx-1.5 mt-1 rounded-[3px] border border-dashed px-2 py-1 text-center text-[11px] text-secondary ${
          dragOverId === "separate"
            ? "border-accent bg-selection/30 text-primary"
            : "border-transparent"
        }`}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOverId("separate");
        }}
        onDragLeave={() => {
          if (dragOverId === "separate") setDragOverId(null);
        }}
        onDrop={(event) => {
          const raw = event.dataTransfer.getData(DRAG_MIME);
          setDragOverId(null);
          if (!raw) return;
          event.preventDefault();
          const id = Number(raw);
          if (Number.isFinite(id)) separateTerminal(id);
        }}
      >
        Drop here to separate
      </div>
    </div>
  );
}

function Find() {
  const [text, setText] = useState("");
  const pane = useTerminals((state) => state.pane);
  const search = pane === undefined ? undefined : terminalOf(pane)?.search;
  const close = () => {
    search?.clearDecorations();
    useTerminals.setState({ finding: false });
    focusTerminal();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && event.shiftKey) search?.findNext(text);
    else if (event.key === "Enter") search?.findPrevious(text);
  };
  return (
    <div className="overlay absolute top-1 right-4 z-20 flex items-center gap-1 p-1">
      <input
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by a shortcut to type in
        autoFocus
        aria-label="Find in the terminal"
        placeholder="Find"
        spellCheck={false}
        className="field w-48"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          search?.findPrevious(event.target.value, { incremental: true });
        }}
        onKeyDown={onKeyDown}
      />
      <IconButton label="Previous" icon={ArrowUp} onClick={() => search?.findPrevious(text)} />
      <IconButton label="Next" icon={ArrowDown} onClick={() => search?.findNext(text)} />
      <IconButton label="Close" icon={X} onClick={close} />
    </div>
  );
}
