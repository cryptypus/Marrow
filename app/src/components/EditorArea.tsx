import {
  Blocks,
  BookOpen,
  Code,
  Columns2,
  FileCheck2,
  FileDiff,
  FolderOpen,
  GitCompareArrows,
  Globe,
  Keyboard,
  type LucideIcon,
  Pin,
  Rocket,
  Settings,
  Settings2,
  Workflow,
  X,
} from "lucide-react";
import {
  createElement,
  type DragEvent,
  Fragment,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";

import { runCommand } from "../commands/registry";
import { useShortcut } from "../commands/shortcuts";
import { useDocuments } from "../documents/documents";
import { Editor } from "../editors/Editor";
import { changeTone, useGit } from "../git/store";
import {
  activate,
  type EditorInput,
  type EditorLayout,
  editorTitle,
  focusGroup,
  keepTab,
  type LayoutNode,
  moveTab,
  resizeSplit,
  type Side,
  splitGroup,
  splitWithTab,
  type Tab,
  togglePin,
} from "../layout/editors";
import { AgentFaces } from "../agents/AgentFace";
import { Faces, useVisitors } from "../live/Faces";
import { menuFor } from "../menus/registry";
import { useEditors } from "../stores/editors";
import { closeTabsAsking, openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { fileIcon } from "../utils/fileIcons";
import { baseName, parentOf, pathKey } from "../utils/paths";
import { renderedView, usualView } from "../viewers/kinds";
import { Fault } from "./Fault";
import { IconButton } from "./IconButton";
import { Menu } from "./Menu";
import { Sash } from "./Sash";

/** Smallest share of a split that one side can be dragged to. */
const MIN_SHARE = 0.1;

/** The tab being dragged. Drag events only expose their data when dropped. */
let dragged: { group: string; tab: string } | undefined;
/** Files dragged from the explorer. */
let draggedFiles: string[] | undefined;
export const setDraggedFiles = (paths: string[] | undefined) => (draggedFiles = paths);

const update = (change: (layout: EditorLayout) => EditorLayout) =>
  useEditors.getState().update(change);

export function EditorArea() {
  const root = useEditors((state) => state.layout.root);
  return (
    <main data-region="editor" className="flex min-h-0 min-w-0 flex-1 bg-editor">
      <Node node={root} path={[]} />
    </main>
  );
}

function Node({ node, path }: { node: LayoutNode; path: number[] }) {
  const container = useRef<HTMLDivElement>(null);
  if ("group" in node) return <GroupView id={node.group} />;

  const { direction, sizes } = node;
  const move = (index: number, delta: number) => {
    const box = container.current;
    if (!box) return;
    const share = delta / (direction === "row" ? box.clientWidth : box.clientHeight);
    // Read again, because several moves can happen before the next render.
    update((layout) => {
      const split = path.reduce<LayoutNode>(
        (current, child) => ("group" in current ? current : (current.children[child] ?? current)),
        layout.root,
      );
      if ("group" in split) return layout;
      const before = (split.sizes[index - 1] ?? 0) + share;
      const after = (split.sizes[index] ?? 0) - share;
      if (before < MIN_SHARE || after < MIN_SHARE) return layout;
      return resizeSplit(layout, path, split.sizes.with(index - 1, before).with(index, after));
    });
  };

  return (
    <div
      ref={container}
      className={`flex min-h-0 min-w-0 flex-1 ${direction === "row" ? "flex-row" : "flex-col"}`}
    >
      {node.children.map((child, index) => (
        <Fragment key={"group" in child ? child.group : `split-${index}`}>
          <div
            className={`relative flex min-h-0 min-w-0 ${
              index === 0
                ? ""
                : direction === "row"
                  ? "border-l border-border"
                  : "border-t border-border"
            }`}
            style={{ flex: `${sizes[index]} 1 0` }}
          >
            {index > 0 && (
              <Sash
                label="Resize editors"
                direction={direction}
                className={direction === "row" ? "-left-0.5" : "-top-0.5"}
                onMove={(delta) => move(index, delta)}
              />
            )}
            <Node node={child} path={[...path, index]} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

/** Files share one editor per group. Everything else gets its own. */
const editorKey = ({ id, input }: Tab) =>
  input.type === "untitled" ||
  (input.type === "file" && (input.as ?? usualView(input.path)) === "text")
    ? "code"
    : id;

/** Goes between the code of an SVG or Markdown file and what it looks like. */
function RenderedButton({ group, input }: { group: string; input: EditorInput }) {
  const rendered = input.type === "file" ? renderedView(input.path) : undefined;
  if (input.type !== "file" || !rendered) return null;
  const isRendered = input.as === rendered;
  return (
    <IconButton
      label={isRendered ? "Show the code" : "Show the preview"}
      icon={isRendered ? Code : BookOpen}
      onClick={() => {
        update((layout) => focusGroup(layout, group));
        runCommand("workbench.action.reopenWithEditor", { as: isRendered ? "text" : rendered });
      }}
    />
  );
}

function GroupView({ id }: { id: string }) {
  const group = useEditors((state) => state.layout.groups[id]);
  const focused = useEditors((state) => state.layout.activeGroup === id);
  const active = group?.tabs.find((tab) => tab.id === group.active);
  if (!group) return null;
  return (
    <section
      aria-label="Editor group"
      data-group={id}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onPointerDownCapture={() => update((layout) => focusGroup(layout, id))}
      onFocusCapture={() => update((layout) => focusGroup(layout, id))}
    >
      {group.tabs.length > 0 && (
        <div data-part="tabs" className="flex h-9 flex-none bg-sidebar">
          <Tabs group={id} tabs={group.tabs} active={group.active} focused={focused} />
          <div data-part="tabs.buttons" className="flex flex-none items-center px-1.5">
            {active && <RenderedButton group={id} input={active.input} />}
            <IconButton
              label="Split editor right"
              icon={Columns2}
              command="workbench.action.splitEditorRight"
              onClick={() => update((layout) => splitGroup(layout, id, "right", active?.input))}
            />
          </div>
        </div>
      )}
      <DropArea group={id}>
        {active ? (
          <Suspense fallback={null}>
            <Fault key={editorKey(active)}>
              <Editor group={id} input={active.input} />
            </Fault>
          </Suspense>
        ) : (
          <NoEditor />
        )}
      </DropArea>
    </section>
  );
}

interface TabsProps {
  group: string;
  tabs: Tab[];
  active: string | null;
  focused: boolean;
}

function Tabs({ group, tabs, active, focused }: TabsProps) {
  /** Where a dragged tab would land, for the marker. */
  const [dropIndex, setDropIndex] = useState<number>();

  /** The position under the pointer: before the first tab whose middle is to its right. */
  const indexAt = (event: DragEvent) => {
    const boxes = Array.from(event.currentTarget.children, (tab) => tab.getBoundingClientRect());
    const index = boxes.findIndex((box) => event.clientX < box.left + box.width / 2);
    return index === -1 ? boxes.length : index;
  };
  const onDragOver = (event: DragEvent) => {
    if (!dragged && !draggedFiles) return;
    event.preventDefault();
    setDropIndex(indexAt(event));
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    if (dragged) {
      const { group: from, tab } = dragged;
      const index = indexAt(event);
      update((layout) => moveTab(layout, from, tab, group, index));
    } else openDropped(group);
    setDropIndex(undefined);
  };

  return (
    <Menu entries={() => menuFor("tabs.empty", { group })}>
      <div
        role="tablist"
        aria-label="Editors"
        className="flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]"
        onDragOver={onDragOver}
        onDragLeave={() => setDropIndex(undefined)}
        onDrop={onDrop}
        onWheel={(event) => event.currentTarget.scrollBy({ left: event.deltaY })}
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) {
            runCommand("workbench.action.files.newUntitledFile");
          }
        }}
      >
        {tabs.map((tab, index) => (
          <TabView
            key={tab.id}
            group={group}
            tab={tab}
            active={tab.id === active}
            focused={focused}
            marker={
              dropIndex === index
                ? "before"
                : dropIndex === tabs.length && index === tabs.length - 1
                  ? "after"
                  : undefined
            }
          />
        ))}
      </div>
    </Menu>
  );
}

interface TabViewProps {
  group: string;
  tab: Tab;
  active: boolean;
  focused: boolean;
  /** Where a dragged tab would land. */
  marker: "before" | "after" | undefined;
}

const ICONS: Partial<Record<EditorInput["type"], LucideIcon>> = {
  diff: FileDiff,
  compare: GitCompareArrows,
  snapshotDiff: GitCompareArrows,
  versions: GitCompareArrows,
  work: FileCheck2,
  ai: Settings2,
  browser: Globe,
  atlas: Workflow,
  plugin: Blocks,
  pluginWebview: Blocks,
  welcome: Rocket,
  setup: Rocket,
  settings: Settings,
  shortcuts: Keyboard,
};

function TabView({ group, tab, active, focused, marker }: TabViewProps) {
  const element = useRef<HTMLDivElement>(null);
  const path = "path" in tab.input ? tab.input.path : undefined;
  const isText = tab.input.type === "file" || tab.input.type === "untitled";
  const dirty = useDocuments((state) => isText && state.all[tab.id]?.dirty === true);
  const missing = useDocuments((state) => isText && state.all[tab.id]?.missing === true);
  const change = useGit((state) => (path ? state.byPath[pathKey(path)] : undefined));
  const visitors = useVisitors(path);
  /** Two open files with the same name need their folder too. */
  const twin = useEditors(
    ({ layout }) =>
      path !== undefined &&
      Object.values(layout.groups).some(({ tabs }) =>
        tabs.some(
          ({ id, input }) =>
            id !== tab.id &&
            input.type === "file" &&
            tab.input.type === "file" &&
            baseName(input.path) === baseName(path),
        ),
      ),
  );
  useEffect(() => {
    if (active) element.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const closeWhere = (test: (other: Tab, index: number) => boolean) =>
    run(() => closeTabsAsking(group, test));
  const close = () => closeWhere(({ id }) => id === tab.id);
  const show = () => update((layout) => activate(layout, group, tab.id));
  const pin = () => update((layout) => togglePin(layout, group, tab.id));

  const title = editorTitle(tab.input);
  const known = isText ? fileIcon(title) : undefined;
  const icon = known ?? ICONS[tab.input.type] ?? Settings;
  return (
    <Menu entries={() => menuFor("tab", { group, tab })}>
      <div
        ref={element}
        role="tab"
        aria-selected={active}
        aria-label={dirty ? `${title}, not saved` : title}
        tabIndex={active ? 0 : -1}
        title={tab.input.type === "browser" ? tab.input.url || title : (path ?? title)}
        data-internal-drag=""
        className={`group relative flex max-w-64 flex-none items-center gap-1.5 border-r border-background pr-1.5 pl-3 ${
          active ? "bg-editor" : "text-secondary hover:text-primary"
        } ${active && !focused ? "text-secondary" : ""}`}
        onPointerDown={(event) => event.button === 0 && show()}
        onDoubleClick={() => update((layout) => keepTab(layout, tab.id))}
        onAuxClick={(event) => event.button === 1 && close()}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") runCommand("workbench.action.nextEditorInGroup");
          else if (event.key === "ArrowLeft") {
            runCommand("workbench.action.previousEditorInGroup");
          } else if (event.key === "Enter" || event.key === " ") show();
        }}
        onDragStart={(event) => {
          dragged = { group, tab: tab.id };
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", title);
        }}
        onDragEnd={() => (dragged = undefined)}
      >
        {active && focused && (
          <span aria-hidden className="absolute inset-x-0 top-0 h-px bg-accent" />
        )}
        {marker && (
          <span
            className={`absolute inset-y-1.5 w-0.5 bg-accent ${marker === "before" ? "left-0" : "right-0"}`}
          />
        )}
        {createElement(icon, { size: 16, className: `flex-none ${known ? "" : "opacity-75"}` })}
        <span
          className={`truncate ${tab.preview ? "italic" : ""} ${missing ? "line-through" : ""} ${changeTone(change)}`}
        >
          {title}
        </span>
        {twin && path && (
          <span className="truncate text-xs text-secondary">{baseName(parentOf(path))}</span>
        )}
        <Faces visitors={visitors} />
        <AgentFaces path={path} />
        <button
          type="button"
          aria-label={tab.pinned ? `Unpin ${title}` : `Close ${title}`}
          tabIndex={-1}
          className={`group/close icon-button size-5 ${
            active || tab.pinned || dirty ? "" : "opacity-0 group-hover:opacity-100"
          }`}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={tab.pinned ? pin : close}
        >
          {dirty && (
            <span aria-hidden className="size-2 rounded-full bg-current group-hover/close:hidden" />
          )}
          <span className={dirty ? "hidden group-hover/close:block" : ""}>
            {tab.pinned ? <Pin size={12} /> : <X size={14} />}
          </span>
        </button>
      </div>
    </Menu>
  );
}

function openDropped(group: string) {
  for (const path of draggedFiles ?? []) openFile(path, { group });
  draggedFiles = undefined;
}

type DropTarget = Side | "center";

/** Dropping a tab near an edge splits the group there; the middle moves it here. */
function DropArea({ group, children }: { group: string; children: ReactNode }) {
  const [target, setTarget] = useState<DropTarget>();
  const onDragOver = (event: DragEvent) => {
    if (!dragged && !draggedFiles) return;
    event.preventDefault();
    setTarget(dropTarget(event));
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    if (dragged) {
      const { group: from, tab } = dragged;
      const side = dropTarget(event);
      update((layout) =>
        side === "center"
          ? moveTab(layout, from, tab, group, Infinity)
          : splitWithTab(layout, from, tab, group, side),
      );
    } else if (draggedFiles) {
      const side = dropTarget(event);
      if (side !== "center") update((layout) => splitGroup(layout, group, side));
      openDropped(side === "center" ? group : useEditors.getState().layout.activeGroup);
    }
    setTarget(undefined);
  };
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a drop target
    <div
      role="tabpanel"
      className="relative min-h-0 flex-1"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) {
          setTarget(undefined);
        }
      }}
      onDrop={onDrop}
    >
      {children}
      {target && (
        <div className={`pointer-events-none absolute bg-accent/15 ${DROP_AREA[target]}`} />
      )}
    </div>
  );
}

const DROP_AREA: Record<DropTarget, string> = {
  center: "inset-0",
  left: "inset-y-0 left-0 w-1/2",
  right: "inset-y-0 right-0 w-1/2",
  top: "inset-x-0 top-0 h-1/2",
  bottom: "inset-x-0 bottom-0 h-1/2",
};

function dropTarget(event: DragEvent): DropTarget {
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  const edges: [Side, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  const [side, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
  return distance < 0.25 ? side : "center";
}

function NoEditor() {
  const root = useProject((state) => state.root);
  return (
    <div className="grid h-full place-content-center">
      <button
        type="button"
        data-project-drop=""
        className="mb-6 flex items-center justify-center gap-3 rounded-lg border border-dashed border-[var(--control-border)] px-6 py-5 text-secondary hover:border-accent hover:text-primary"
        onClick={() => runCommand("vscode.openFolder")}
      >
        <FolderOpen size={20} />
        Drop a project folder here
      </button>
      <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-2 text-secondary">
        <Suggestion command="workbench.action.showCommands" text="All commands" />
        {root === null ? (
          <Suggestion command="vscode.openFolder" text="Open folder" />
        ) : (
          <>
            <Suggestion command="workbench.action.quickOpen" text="Go to file" />
            <Suggestion command="workbench.action.findInFiles" text="Find in files" />
          </>
        )}
        <Suggestion command="workbench.action.terminal.toggleTerminal" text="Terminal" />
      </dl>
    </div>
  );
}

function Suggestion({ command, text }: { command: string; text: string }) {
  const shortcut = useShortcut(command);
  return (
    <>
      <dt>
        <button type="button" className="hover:text-primary" onClick={() => runCommand(command)}>
          {text}
        </button>
      </dt>
      <dd>{shortcut}</dd>
    </>
  );
}
