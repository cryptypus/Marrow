import { ChevronsDownUp, FilePlus, FolderPlus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { setDraggedFiles } from "../components/EditorArea";
import { IconButton } from "../components/IconButton";
import type { MenuEntry } from "../components/Menu";
import type { ViewProps } from "../components/Sidebar";
import { Tree, type TreeRow } from "../components/Tree";
import { changeTone, LETTERS, useGit } from "../git/store";
import { createFile, createFolder, problemWithName, rename } from "../stores/fileOperations";
import { AgentRow, isThere } from "../agents/AgentFace";
import { useAgents } from "../agents/store";
import type { AgentInfo } from "../host/agents";
import { Faces } from "../live/Faces";
import { visitors as findVisitors, type Visitor } from "../live/people";
import { comingByFolder, useLive } from "../live/store";
import { openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { isMac, useProject } from "../stores/project";
import { useSession } from "../stores/session";
import { collapse, type Entry, expand, inOrder, isExpanded, useTree } from "../stores/tree";
import { fileIcon } from "../utils/fileIcons";
import { baseName, isInside, join, parentOf, pathKey, relativeTo, samePath } from "../utils/paths";
import { menuFor } from "../menus/registry";

const explorerDrag = "application/x-marrow-explorer";
const copying = (event: { altKey: boolean; ctrlKey: boolean }) =>
  isMac() ? event.altKey : event.ctrlKey;

export function ExplorerView({ tools }: ViewProps) {
  const root = useProject((state) => state.root);
  if (root === null) return <NoFolder />;
  return (
    <>
      {tools &&
        createPortal(
          <>
            <IconButton label="New file" icon={FilePlus} command="explorer.newFile" />
            <IconButton label="New folder" icon={FolderPlus} command="explorer.newFolder" />
            <IconButton
              label="Collapse folders"
              icon={ChevronsDownUp}
              command="workbench.files.action.collapseExplorerFolders"
            />
          </>,
          tools,
        )}
      <Files root={root} />
    </>
  );
}

function NoFolder() {
  return (
    <div className="flex flex-col gap-2 px-5 pt-1">
      <p className="mb-1 text-secondary">No folder is open.</p>
      <button
        type="button"
        data-autofocus
        className="button button-primary"
        onClick={() => runCommand("vscode.openFolder")}
      >
        Open folder
      </button>
      <button type="button" className="button" onClick={() => runCommand("git.clone")}>
        Clone a repository
      </button>
    </div>
  );
}

/** Who is in each file. In a folder that is closed, everyone in anything below it. */
function useInside(root: string, expanded: string[]): Map<string, Visitor[]> {
  const presences = useLive((state) => state.presences);
  const paths = useLive((state) => state.paths);
  const edited = useLive((state) => state.edited);
  const projects = useLive((state) => state.projects);
  const current = useLive((state) => state.current);
  return useMemo(() => {
    const open = new Set(expanded.map(pathKey));
    const found = new Map<string, Visitor[]>();
    for (const [shared, people] of findVisitors({ presences, paths, edited, projects, current })) {
      const shown = shownPath(root, shared, open);
      found.set(shown, [...(found.get(shown) ?? []), ...people]);
    }
    return found;
  }, [presences, paths, edited, projects, current, expanded, root]);
}

function useAgentsInside(root: string, expanded: string[]): Map<string, AgentInfo[]> {
  const agents = useAgents((state) => state.view?.agents);
  return useMemo(() => {
    const open = new Set(expanded.map(pathKey));
    const found = new Map<string, AgentInfo[]>();
    for (const agent of agents ?? []) {
      if (!agent.spot || !isThere(agent)) continue;
      const shown = shownPath(root, agent.spot.path, open);
      found.set(shown, [...(found.get(shown) ?? []), agent]);
    }
    return found;
  }, [agents, expanded, root]);
}

/** The row that stands for a file: itself, or the folder it is hidden in. */
function shownPath(root: string, shared: string, open: Set<string>): string {
  const names = shared.split("/");
  for (let depth = 1; depth < names.length; depth += 1) {
    const folder = pathKey(join(root, names.slice(0, depth).join("/")));
    if (!open.has(folder)) return folder;
  }
  return pathKey(join(root, shared));
}

function Files({ root }: { root: string }) {
  const dragged = useRef<string[] | undefined>(undefined);
  const { folders, selected, focused, editing, reveal } = useTree();
  const expanded = useSession((state) => state.expanded);
  const byPath = useGit((state) => state.byPath);
  const changedFolders = useGit((state) => state.folders);
  const inside = useInside(root, expanded);
  const agentsInside = useAgentsInside(root, expanded);
  const absent = useLive((state) => state.absent);
  const coming = useMemo(() => comingByFolder(absent), [absent]);

  const { rows, entries } = useMemo(() => {
    const open = new Set(expanded.map(pathKey));
    const all: TreeRow[] = [];
    const found = new Map<string, Entry>();
    const newRow = (folder: string, depth: number) => {
      if (!editing || editing.kind === "rename" || !samePath(editing.folder, folder)) return;
      const isFolder = editing.kind === "newFolder";
      all.push({
        id: "new",
        depth,
        label: "",
        ...(isFolder ? { expanded: false } : {}),
        input: <NameInput folder={folder} isFolder={isFolder} />,
      });
    };
    const missing = new Set<string>();
    /** What is there, and what is part of the live project and still on its way. */
    const withComing = (folder: string): Entry[] => {
      const there = folders[pathKey(folder)] ?? [];
      const names = coming.get(samePath(folder, root) ? "" : relativeTo(folder, root));
      if (!names) return there;
      const known = new Set(there.map(({ path }) => pathKey(path)));
      const added = [...names].flatMap(([name, isFolder]) => {
        const path = join(folder, name);
        if (known.has(pathKey(path))) return [];
        missing.add(path);
        return [{ path, name, isFolder, isLink: false }];
      });
      return added.length === 0 ? there : [...there, ...added].toSorted(inOrder);
    };
    const add = (folder: string, depth: number) => {
      newRow(folder, depth);
      for (const entry of withComing(folder)) {
        const { path, name, isFolder } = entry;
        const key = pathKey(path);
        found.set(path, entry);
        const change = isFolder ? changedFolders[key] : byPath[key];
        const icon = isFolder ? undefined : fileIcon(path);
        const isOpen = isFolder && open.has(key);
        const naming = editing?.kind === "rename" && samePath(editing.path, path);
        const here = inside.get(key);
        const agents = agentsInside.get(key);
        all.push({
          id: path,
          depth,
          label: name,
          icon,
          title: missing.has(path) ? `${path}\nOn its way` : path,
          tone: missing.has(path) ? "opacity-55" : changeTone(change),
          badge: change && (isFolder ? "•" : LETTERS[change]),
          ...(here || agents
            ? {
                faces: (
                  <>
                    {here && <Faces visitors={here} />}
                    {agents && <AgentRow agents={agents} />}
                  </>
                ),
              }
            : {}),
          expanded: isFolder ? isOpen : undefined,
          input: naming ? (
            <NameInput folder={parentOf(path)} isFolder={isFolder} path={path} />
          ) : undefined,
        });
        if (isOpen) add(path, depth + 1);
      }
    };
    add(root, 0);
    return { rows: all, entries: found };
  }, [root, folders, expanded, byPath, changedFolders, editing, inside, agentsInside, coming]);

  const folderOf = (row: TreeRow | undefined) =>
    row ? (entries.get(row.id)?.isFolder ? row.id : parentOf(row.id)) : root;

  const menu = (row: TreeRow | undefined): MenuEntry[] => {
    if (!row) {
      // The empty space means the project's own folder.
      useTree.setState({ selected: [], focused: undefined });
      return menuFor("explorer.empty", { paths: [root] });
    }
    const { selected: now } = useTree.getState();
    if (now.length > 1 && now.includes(row.id)) return menuFor("explorer.many", { paths: now });
    const isFolder = entries.get(row.id)?.isFolder === true;
    return menuFor(isFolder ? "explorer.folder" : "explorer.file", { paths: [row.id] });
  };

  return (
    <Tree
      label="Files"
      rows={rows}
      selected={selected}
      focused={focused}
      reveal={reveal}
      onSelect={(ids, id) => useTree.setState({ selected: ids, focused: id })}
      onOpen={(row, keep) => {
        if (entries.has(row.id)) openFile(row.id, { preview: !keep, focus: keep });
      }}
      onToggle={(row) => (isExpanded(row.id) ? collapse(row.id) : void expand(row.id))}
      menu={menu}
      onDragStart={(row, event) => {
        const paths = selected.includes(row.id) ? selected : [row.id];
        dragged.current = paths;
        const files = paths.filter((path) => entries.get(path)?.isFolder === false);
        setDraggedFiles(files.length ? files : undefined);
        event.dataTransfer.effectAllowed = "copyMove";
        event.dataTransfer.setData(explorerDrag, "1");
        event.dataTransfer.setData("text/plain", paths.join("\n"));
      }}
      onDragEnd={() => {
        dragged.current = undefined;
        setDraggedFiles(undefined);
      }}
      expandOnHover={expand}
      canDrop={(row, event) => {
        const paths = dragged.current;
        if (!paths || row?.input || !event.dataTransfer.types.includes(explorerDrag)) return false;
        const target = folderOf(row);
        if (paths.some((path) => isInside(target, path))) return false;
        const copy = copying(event);
        if (!copy && paths.every((path) => samePath(parentOf(path), target))) return false;
        event.dataTransfer.dropEffect = copy ? "copy" : "move";
        return true;
      }}
      onDrop={(row, event) => {
        const paths = dragged.current;
        dragged.current = undefined;
        setDraggedFiles(undefined);
        if (paths) {
          runCommand("explorer.drop", { paths, folder: folderOf(row), copy: copying(event) });
        }
      }}
    />
  );
}

interface NameInputProps {
  folder: string;
  isFolder: boolean;
  /** The file being renamed, or nothing for a new one. */
  path?: string;
}

/** Names a file in its place in the tree. */
function NameInput({ folder, isFolder, path }: NameInputProps): ReactNode {
  const old = path === undefined ? "" : baseName(path);
  const [name, setName] = useState(old);
  const done = useRef(false);
  const taken = (useTree((state) => state.folders[pathKey(folder)]) ?? [])
    .map((entry) => entry.name)
    .filter((other) => other !== old);
  const problem = name === old || name === "" ? undefined : problemWithName(name, taken);

  const stop = () => {
    done.current = true;
    useTree.setState({ editing: undefined });
    // The tree takes the focus back, so that the keyboard goes on there.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-view="explorer"] [role="tree"]')?.focus(),
    );
  };
  const finish = () => {
    if (done.current) return;
    stop();
    if (name === old || name.trim() === "" || problem) return;
    run(async () => {
      if (path !== undefined) await rename(path, name);
      else if (isFolder) await createFolder(folder, name);
      else openFile(await createFile(folder, name));
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") stop();
    else if (event.key === "Enter" && !problem) finish();
  };
  return (
    <span className="relative flex min-w-0 flex-1">
      <input
        ref={(element) => {
          if (!element || element === document.activeElement || done.current) return;
          element.focus();
          // Only the name, because the ending mostly stays.
          const dot = old.lastIndexOf(".");
          element.setSelectionRange(0, !isFolder && dot > 0 ? dot : old.length);
        }}
        aria-label={isFolder ? "Folder name" : "File name"}
        aria-invalid={problem !== undefined}
        spellCheck={false}
        className={`h-5 w-full border bg-editor px-1 outline-none select-text ${
          problem ? "border-critical" : "border-accent"
        }`}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={finish}
      />
      {problem && (
        <span
          role="alert"
          className="overlay absolute inset-x-0 top-full z-20 px-2 py-1 whitespace-normal text-critical"
        >
          {problem}
        </span>
      )}
    </span>
  );
}
