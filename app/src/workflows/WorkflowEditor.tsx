import {
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  GitBranch,
  Layers,
  Link2,
  Map as MapIcon,
  Maximize2,
  Minus,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";

import { runCommand } from "../commands/registry";
import { host, messageOf } from "../host/bridge";
import { openFile } from "../stores/files";
import { confirmDone, notify } from "../stores/notifications";
import { askText } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { baseName, join } from "../utils/paths";
import { analyzeOpenProject, resolveProjectFile, saveWorkflowFile } from "./analyze";
import {
  addWorkflowEdge,
  addWorkflowLayer,
  addWorkflowNode,
  parseWorkflowDocument,
  removeWorkflowEdge,
  removeWorkflowLayer,
  removeWorkflowNode,
  updateWorkflowLayer,
  updateWorkflowNode,
  type WorkflowDocument,
  type WorkflowLayer,
  type WorkflowNode,
} from "./model";

export const useWorkflowRefresh = create<{ revision: number }>()(() => ({ revision: 0 }));

interface NodePos {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

interface LayerBox {
  layer: WorkflowLayer;
  index: number;
  nodes: WorkflowNode[];
  collapsed: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

const TOOLBAR_BTN =
  "inline-flex h-6 flex-none items-center gap-1.5 rounded-[3px] px-2 text-xs whitespace-nowrap text-secondary hover:bg-hover hover:text-primary";

type ColorMode = "none" | "layer" | "role" | "custom";

const COLOR_SWATCHES = [
  { id: "gold", label: "Gold", value: "var(--peer-0)" },
  { id: "sky", label: "Sky", value: "var(--peer-1)" },
  { id: "sage", label: "Sage", value: "var(--peer-2)" },
  { id: "lavender", label: "Lavender", value: "var(--peer-3)" },
  { id: "amber", label: "Amber", value: "var(--peer-4)" },
  { id: "mint", label: "Mint", value: "var(--peer-5)" },
  { id: "rose", label: "Rose", value: "var(--peer-6)" },
  { id: "slate", label: "Slate", value: "var(--control-border)" },
] as const;

const LAYER_TOKEN_PALETTE = [
  "var(--peer-1)",
  "var(--peer-0)",
  "var(--peer-3)",
  "var(--peer-4)",
  "var(--peer-6)",
  "var(--peer-2)",
  "var(--peer-5)",
] as const;

function resolveLayerAccent(layer: WorkflowLayer, index: number): string {
  if (layer.color && layer.color.startsWith("var(")) return layer.color;
  return LAYER_TOKEN_PALETTE[index % LAYER_TOKEN_PALETTE.length]!;
}

function formatLines(lines: number): string {
  if (lines >= 1000) return `${(lines / 1000).toFixed(1)}k`;
  return String(lines);
}

function truncateText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function cleanLayerTitle(title: string): string {
  return title.replace(/^\d+\.\s*/, "");
}

function computeDiagramLayout(
  doc: WorkflowDocument,
  collapsedLayers: ReadonlySet<string>,
): {
  layerBoxes: LayerBox[];
  positions: Map<string, NodePos>;
  totalWidth: number;
  totalHeight: number;
} {
  const positions = new Map<string, NodePos>();
  const NODE_W = 216;
  const NODE_H = 56;
  const GAP_X = 16;
  const GAP_Y = 16;
  const BAND_PAD_X = 24;
  const BAND_TOP = 38;
  const BAND_BOTTOM = 20;
  const COLLAPSED_H = 34;
  const LAYER_GAP = 16;
  const MAX_COLS = 5;

  const deg = new Map<string, number>();
  for (const e of doc.edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }

  let curY = 20;
  let maxW = 1140;
  const layerBoxes: LayerBox[] = [];

  doc.layers.forEach((layer, index) => {
    const collapsed = collapsedLayers.has(layer.id);
    const nodes = doc.nodes
      .filter((n) => n.layerId === layer.id)
      .sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0));
    const cols = Math.min(MAX_COLS, Math.max(1, nodes.length));
    const rows = Math.max(1, Math.ceil(nodes.length / cols));
    const bandW = Math.max(1100, cols * NODE_W + (cols - 1) * GAP_X + BAND_PAD_X * 2);
    maxW = Math.max(maxW, bandW);
    const bandH = collapsed ? COLLAPSED_H : BAND_TOP + rows * NODE_H + (rows - 1) * GAP_Y + BAND_BOTTOM;
    layerBoxes.push({ layer, index, nodes, collapsed, x: 24, y: curY, w: bandW, h: bandH });
    curY += bandH + LAYER_GAP;
  });

  for (const box of layerBoxes) {
    box.w = maxW;
    if (box.collapsed) continue;
    const cols = Math.min(MAX_COLS, Math.max(1, box.nodes.length));
    box.nodes.forEach((node, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      const inRow = Math.min(cols, box.nodes.length - row * cols);
      const rowW = inRow * NODE_W + (inRow - 1) * GAP_X;
      const startX = box.x + (box.w - rowW) / 2;
      const x = startX + col * (NODE_W + GAP_X);
      const y = box.y + BAND_TOP + row * (NODE_H + GAP_Y);
      positions.set(node.id, {
        x,
        y,
        w: NODE_W,
        h: NODE_H,
        cx: x + NODE_W / 2,
        cy: y + NODE_H / 2,
      });
    });
  }

  return { layerBoxes, positions, totalWidth: maxW + 48, totalHeight: curY + 24 };
}

export interface WorkflowEditorProps {
  /** When set, edits and saves this `.workflow.json` file; when omitted, auto-generates the Project Atlas. */
  path?: string | undefined;
}

const decoder = new TextDecoder("utf-8");

export default function WorkflowEditor({ path }: WorkflowEditorProps) {
  const root = useProject((s) => s.root);
  const revision = useWorkflowRefresh((s) => s.revision);

  const [doc, setDoc] = useState<WorkflowDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [activeFlowId, setActiveFlowId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const [colorMode, setColorMode] = useState<ColorMode>("none");
  const [coloringLayerId, setColoringLayerId] = useState<string | null>(null);
  const [editing, setEditing] = useState(Boolean(path));
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);
  const [collapsedLayers, setCollapsedLayers] = useState<Set<string>>(() => new Set());
  const [canvasSize, setCanvasSize] = useState({ w: 0, h: 0 });

  const [transform, setTransform] = useState({ x: 24, y: 20, scale: 0.82 });
  const dragging = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const didPan = useRef(false);
  const [canvasEl, setCanvasEl] = useState<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const attachCanvasRef = useCallback((el: HTMLDivElement | null) => {
    canvasRef.current = el;
    setCanvasEl(el);
  }, []);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const didInitialFit = useRef(false);

  const selectNode = useCallback((nextId: string | null) => {
    setSelectedId(nextId);
    setFileFilter("");
  }, []);

  useEffect(() => {
    if (revision < 0) return;
    let cancelled = false;
    async function run() {
      try {
        if (path) {
          const bytes = await host.read(path);
          const parsed = parseWorkflowDocument(decoder.decode(bytes));
          if (!cancelled) {
            setDoc(parsed);
            setError(null);
            setDirty(false);
            setLoading(false);
            didInitialFit.current = false;
          }
          return;
        }
        if (!root) {
          if (!cancelled) {
            setError("Open a project folder to generate its Project Atlas.");
            setDoc(null);
            setLoading(false);
          }
          return;
        }
        const generated = await analyzeOpenProject(root);
        if (!cancelled) {
          setDoc(generated);
          setError(null);
          setDirty(false);
          setLoading(false);
          didInitialFit.current = false;
        }
      } catch (err) {
        if (!cancelled) {
          setError(messageOf(err));
          setDoc(null);
          setLoading(false);
        }
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [path, root, revision]);

  useEffect(() => {
    if (!canvasEl || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setCanvasSize({ w: rect.width, h: rect.height });
    });
    obs.observe(canvasEl);
    return () => obs.disconnect();
  }, [canvasEl]);

  const reload = useCallback(() => {
    setLoading(true);
    useWorkflowRefresh.setState((s) => ({ revision: s.revision + 1 }));
  }, []);

  const layout = useMemo(
    () => (doc ? computeDiagramLayout(doc, collapsedLayers) : null),
    [doc, collapsedLayers],
  );

  const fitView = useCallback(() => {
    if (!layout || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scale = Math.max(
      0.32,
      Math.min(1, Math.min((rect.width - 32) / layout.totalWidth, (rect.height - 32) / layout.totalHeight)),
    );
    setTransform({
      scale,
      x: Math.max(16, (rect.width - layout.totalWidth * scale) / 2),
      y: 16,
    });
  }, [layout]);

  const fitWidth = useCallback(() => {
    if (!layout || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const widthScale = (rect.width - 36) / layout.totalWidth;
    const scale = Math.max(0.72, Math.min(0.96, widthScale));
    setTransform({
      scale,
      x: Math.max(18, (rect.width - layout.totalWidth * scale) / 2),
      y: 18,
    });
  }, [layout]);

  useEffect(() => {
    if (layout && !didInitialFit.current && canvasRef.current) {
      didInitialFit.current = true;
      fitWidth();
    }
  }, [layout, fitWidth]);

  const centerOnNode = useCallback(
    (nodeId: string) => {
      if (!layout || !canvasRef.current) return;
      const pos = layout.positions.get(nodeId);
      if (!pos) return;
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      setTransform((t) => {
        const nextScale = Math.max(t.scale, 0.8);
        return {
          scale: nextScale,
          x: rect.width / 2 - pos.cx * nextScale,
          y: rect.height / 2 - pos.cy * nextScale,
        };
      });
    },
    [layout],
  );

  const mutate = useCallback((fn: (current: WorkflowDocument) => WorkflowDocument) => {
    setDoc((prev) => (prev ? fn(prev) : prev));
    setDirty(true);
  }, []);

  const handleSave = useCallback(async () => {
    if (!doc) return;
    try {
      if (path) {
        await saveWorkflowFile(path, doc);
        setDirty(false);
        confirmDone(`Saved ${baseName(path)}`);
        return;
      }
      const folder = projectRoot();
      if (!folder) {
        notify("Open a project folder before saving a workflow.");
        return;
      }
      const rawName = await askText({
        title: "Save workflow as .workflow.json",
        value: "project.workflow.json",
        description: "File name inside the project folder",
        action: "Save",
      });
      if (!rawName?.trim()) return;
      const clean = rawName.trim().endsWith(".workflow.json")
        ? rawName.trim()
        : `${rawName.trim().replace(/\.json$/i, "")}.workflow.json`;
      const target = join(folder, clean);
      await saveWorkflowFile(target, doc);
      setDirty(false);
      confirmDone(`Saved ${clean}`);
      openFile(target);
    } catch (err) {
      notify(`Could not save workflow: ${messageOf(err)}`);
    }
  }, [doc, path]);

  const handleAddLayer = useCallback(async () => {
    if (!doc) return;
    const defaultTitle = `${doc.layers.length + 1}. New Stage`;
    const title = await askText({
      title: "Add workflow layer",
      value: defaultTitle,
      action: "Add",
    });
    if (!title?.trim()) return;
    mutate((d) => addWorkflowLayer(d, title.trim()));
  }, [doc, mutate]);

  const handleRenameLayer = useCallback(
    async (layer: WorkflowLayer) => {
      const title = await askText({
        title: "Rename layer",
        value: layer.title,
        action: "Rename",
      });
      if (!title?.trim()) return;
      mutate((d) => updateWorkflowLayer(d, layer.id, { title: title.trim() }));
    },
    [mutate],
  );

  const handleAddNode = useCallback(
    (targetLayerId?: string) => {
      if (!doc || doc.layers.length === 0) return;
      const layerId =
        targetLayerId ?? doc.nodes.find((n) => n.id === selectedId)?.layerId ?? doc.layers[0]!.id;
      setCollapsedLayers((prev) => {
        if (!prev.has(layerId)) return prev;
        const next = new Set(prev);
        next.delete(layerId);
        return next;
      });
      const result = addWorkflowNode(doc, {
        layerId,
        label: "New Card",
        description: "Describe what this step or module does.",
      });
      setDoc(result.doc);
      setDirty(true);
      selectNode(result.id);
      setEditing(true);
    },
    [doc, selectedId, selectNode],
  );

  const toggleLayerCollapse = useCallback((layerId: string) => {
    setCollapsedLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layerId)) next.delete(layerId);
      else next.add(layerId);
      return next;
    });
  }, []);

  const jumpToCode = useCallback(
    (relOrAbs: string, line = 1) => {
      if (!relOrAbs) return;
      const target = root ? resolveProjectFile(root, relOrAbs) : relOrAbs;
      openFile(target, { line, column: 1 });
    },
    [root],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        if (linkingFromId) {
          setLinkingFromId(null);
        } else if (search && inInput) {
          setSearch("");
          (e.target as HTMLElement).blur();
        } else if (selectedId) {
          selectNode(null);
        } else if (activeFlowId) {
          setActiveFlowId(null);
        }
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "0") {
        e.preventDefault();
        fitView();
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setTransform((t) => ({ ...t, scale: Math.min(2.2, t.scale * 1.15) }));
      } else if (e.key === "-") {
        e.preventDefault();
        setTransform((t) => ({ ...t, scale: Math.max(0.25, t.scale * 0.87) }));
      } else if ((e.key === "Delete" || e.key === "Backspace") && editing && selectedId) {
        e.preventDefault();
        mutate((d) => removeWorkflowNode(d, selectedId));
        selectNode(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [linkingFromId, search, selectedId, activeFlowId, fitView, editing, mutate, selectNode]);

  // Derived focus/highlight sets
  const focusId = hoveredId ?? selectedId;
  const activeFlow = useMemo(
    () => doc?.flows.find((f) => f.id === activeFlowId) ?? null,
    [doc, activeFlowId],
  );
  const flowStepMap = useMemo(() => {
    const map = new Map<string, number>();
    activeFlow?.steps.forEach((s, i) => map.set(s.nodeId, i + 1));
    return map;
  }, [activeFlow]);

  const connectedSet = useMemo(() => {
    const set = new Set<string>();
    if (!doc || !focusId) return set;
    set.add(focusId);
    for (const e of doc.edges) {
      if (e.from === focusId) set.add(e.to);
      if (e.to === focusId) set.add(e.from);
    }
    return set;
  }, [doc, focusId]);

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!doc || !q) return null;
    const set = new Set<string>();
    for (const n of doc.nodes) {
      if (
        n.label.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        (n.dir?.toLowerCase().includes(q) ?? false) ||
        (n.file?.toLowerCase().includes(q) ?? false) ||
        (n.files?.some((f) => f.name.toLowerCase().includes(q)) ?? false) ||
        (n.exports?.some((s) => s.name.toLowerCase().includes(q)) ?? false)
      ) {
        set.add(n.id);
      }
    }
    return set;
  }, [doc, search]);

  const selectedNode = useMemo(
    () => doc?.nodes.find((n) => n.id === selectedId) ?? null,
    [doc, selectedId],
  );
  const nodeById = useMemo(() => new Map(doc?.nodes.map((n) => [n.id, n]) ?? []), [doc]);

  const degreeMap = useMemo(() => {
    const map = new Map<string, { in: number; out: number }>();
    if (!doc) return map;
    for (const n of doc.nodes) map.set(n.id, { in: 0, out: 0 });
    for (const e of doc.edges) {
      const f = map.get(e.from);
      const t = map.get(e.to);
      if (f) f.out += 1;
      if (t) t.in += 1;
    }
    return map;
  }, [doc]);

  const layerIndexMap = useMemo(() => {
    const map = new Map<string, { layer: WorkflowLayer; index: number }>();
    doc?.layers.forEach((layer, index) => map.set(layer.id, { layer, index }));
    return map;
  }, [doc]);

  const resolveNodeColor = useCallback(
    (node: WorkflowNode): string | undefined => {
      if (node.color) return node.color;
      const entry = layerIndexMap.get(node.layerId);
      if (entry?.layer.tagColor) return entry.layer.tagColor;
      if (colorMode === "none" || colorMode === "custom") return undefined;
      if (colorMode === "layer") {
        return entry ? resolveLayerAccent(entry.layer, entry.index) : undefined;
      }
      // role mode
      if ((node.ipcCommands?.length ?? 0) > 0) return "var(--high)";
      const deg = degreeMap.get(node.id) ?? { in: 0, out: 0 };
      if (deg.in === 0 && deg.out === 0) return "var(--control-border)";
      if (deg.in <= 1 && deg.out >= 2) return "var(--peer-0)"; // entry
      if (deg.in + deg.out >= 10) return "var(--peer-1)"; // hub
      if (deg.out === 0) return "var(--peer-2)"; // leaf
      return "var(--peer-5)"; // internal module
    },
    [colorMode, layerIndexMap, degreeMap],
  );

  if (loading) {
    return (
      <div className="grid h-full place-items-center bg-editor text-secondary">
        <span>{path ? `Loading ${baseName(path)}…` : "Analyzing project structure…"}</span>
      </div>
    );
  }

  if (error || !doc || !layout) {
    return (
      <div className="grid h-full place-content-center justify-items-center gap-3 bg-editor px-8 text-center text-secondary">
        <p className="max-w-md">{error ?? "Could not load workflow."}</p>
        <div className="flex gap-2">
          <button type="button" className="button" onClick={reload}>
            Retry
          </button>
          {path && (
            <button
              type="button"
              className="button"
              onClick={() => runCommand("workbench.action.reopenWithEditor", { as: "text" })}
            >
              Open as JSON
            </button>
          )}
        </div>
      </div>
    );
  }

  const incomingEdges = selectedNode ? doc.edges.filter((e) => e.to === selectedNode.id) : [];
  const outgoingEdges = selectedNode ? doc.edges.filter((e) => e.from === selectedNode.id) : [];
  const selectedLayer = selectedNode ? doc.layers.find((l) => l.id === selectedNode.layerId) ?? null : null;
  const coloringLayer = coloringLayerId ? doc.layers.find((l) => l.id === coloringLayerId) ?? null : null;
  const filteredFiles =
    selectedNode?.files?.filter((f) =>
      fileFilter.trim() ? f.name.toLowerCase().includes(fileFilter.trim().toLowerCase()) : true,
    ) ?? [];

  // Minimap geometry
  const MINI_W = 164;
  const MINI_H = 104;
  const miniScale = Math.min(
    (MINI_W - 12) / Math.max(1, layout.totalWidth),
    (MINI_H - 12) / Math.max(1, layout.totalHeight),
  );
  const miniOffsetX = (MINI_W - layout.totalWidth * miniScale) / 2;
  const miniOffsetY = (MINI_H - layout.totalHeight * miniScale) / 2;
  const viewRectX = (-transform.x / transform.scale) * miniScale + miniOffsetX;
  const viewRectY = (-transform.y / transform.scale) * miniScale + miniOffsetY;
  const viewRectW = (canvasSize.w / transform.scale) * miniScale;
  const viewRectH = (canvasSize.h / transform.scale) * miniScale;

  const panFromMinimap = (e: React.MouseEvent<SVGSVGElement>) => {
    const svgRect = e.currentTarget.getBoundingClientRect();
    const mx = (e.clientX - svgRect.left - miniOffsetX) / miniScale;
    const my = (e.clientY - svgRect.top - miniOffsetY) / miniScale;
    const cRect = canvasRef.current?.getBoundingClientRect();
    if (!cRect) return;
    setTransform((t) => ({
      ...t,
      x: cRect.width / 2 - mx * t.scale,
      y: cRect.height / 2 - my * t.scale,
    }));
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor text-primary select-none">
      {/* Top Toolbar */}
      <div className="flex h-10 flex-none items-center gap-3 overflow-x-auto border-b border-border bg-panel px-3">
        <span className="min-w-0 shrink truncate font-semibold text-primary">
          {doc.name}
          {dirty && <span className="ml-1 text-accent">●</span>}
        </span>

        <div className="ml-auto flex flex-none items-center gap-1.5">
          {/* Search input with clear & match count */}
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2 text-secondary" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter…"
              className="field h-6 w-40 pr-11 pl-6 text-xs"
            />
            {searchMatches !== null && (
              <span className="data pointer-events-none absolute right-5 text-[10px] text-secondary">
                {searchMatches.size}/{doc.nodes.length}
              </span>
            )}
            {search && (
              <button
                type="button"
                className="absolute right-1 grid h-4 w-4 place-items-center rounded-[2px] text-secondary hover:bg-hover hover:text-primary"
                onClick={() => setSearch("")}
                title="Clear filter"
              >
                <X size={11} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`${TOOLBAR_BTN} ${showAllLinks ? "bg-active text-primary" : ""}`}
            onClick={() => setShowAllLinks((v) => !v)}
            title="Show all dependency edges"
          >
            <GitBranch size={13} className="flex-none" />
            <span>Links</span>
          </button>

          <label
            className="inline-flex h-6 flex-none items-center gap-1 rounded-[3px] px-1.5 text-xs text-secondary hover:bg-hover hover:text-primary"
            title="Colour coding mode"
          >
            <Palette size={13} className="flex-none" />
            <select
              value={colorMode}
              onChange={(e) => setColorMode(e.target.value as ColorMode)}
              className="cursor-pointer bg-transparent text-xs text-primary outline-none"
              aria-label="Colour coding"
            >
              <option value="none" className="bg-overlay text-primary">Mono</option>
              <option value="layer" className="bg-overlay text-primary">By layer</option>
              <option value="role" className="bg-overlay text-primary">By role</option>
              <option value="custom" className="bg-overlay text-primary">Custom only</option>
            </select>
          </label>

          <div className="h-4 w-px flex-none bg-border" />

          <button
            type="button"
            className={TOOLBAR_BTN}
            onClick={() => handleAddNode()}
            title="Add card"
          >
            <Plus size={13} className="flex-none" />
            <span>Card</span>
          </button>

          <button
            type="button"
            className={TOOLBAR_BTN}
            onClick={() => void handleAddLayer()}
            title="Add layer"
          >
            <Layers size={13} className="flex-none" />
            <span>Layer</span>
          </button>

          <button
            type="button"
            className={`${TOOLBAR_BTN} ${editing ? "bg-active text-accent" : ""}`}
            onClick={() => {
              setEditing((v) => !v);
              setLinkingFromId(null);
            }}
            title="Toggle edit mode"
          >
            <Pencil size={13} className="flex-none" />
            <span>Edit</span>
          </button>

          <button
            type="button"
            className={`${TOOLBAR_BTN} border border-border ${dirty || !path ? "text-primary hover:border-control" : ""}`}
            onClick={() => void handleSave()}
            title={path ? "Save .workflow.json" : "Save as .workflow.json"}
          >
            <Save size={13} className="flex-none" />
            <span>{path ? "Save" : "Save .workflow.json"}</span>
          </button>

          {!path && (
            <button
              type="button"
              className="icon-button"
              onClick={reload}
              title="Re-scan project"
            >
              <RefreshCw size={13} />
            </button>
          )}

          {path && (
            <button
              type="button"
              className={TOOLBAR_BTN}
              onClick={() => runCommand("workbench.action.reopenWithEditor", { as: "text" })}
              title="Open raw JSON in text editor"
            >
              <Code2 size={13} className="flex-none" />
              <span>JSON</span>
            </button>
          )}
        </div>
      </div>

      {/* Trace Flow Strip & Project Stats */}
      {(doc.flows.length > 0 || doc.stats) && (
        <div className="flex h-8 flex-none items-center gap-1.5 overflow-x-auto border-b border-border bg-sidebar px-3">
          {doc.flows.length > 0 && (
            <>
              <span className="mr-0.5 flex-none text-[11px] text-secondary">Trace</span>
              <button
                type="button"
                className={`flex-none rounded-[3px] px-2 py-0.5 text-xs whitespace-nowrap ${
                  activeFlowId === null ? "bg-active text-primary" : "text-secondary hover:bg-hover hover:text-primary"
                }`}
                onClick={() => setActiveFlowId(null)}
              >
                All
              </button>
              {doc.flows.map((flow) => (
                <button
                  key={flow.id}
                  type="button"
                  className={`flex-none rounded-[3px] px-2 py-0.5 text-xs whitespace-nowrap ${
                    activeFlowId === flow.id ? "bg-active text-accent" : "text-secondary hover:bg-hover hover:text-primary"
                  }`}
                  onClick={() => setActiveFlowId((cur) => (cur === flow.id ? null : flow.id))}
                >
                  {flow.name}
                </button>
              ))}
            </>
          )}
          {doc.stats && (
            <span className="data ml-auto hidden flex-none text-[11px] text-secondary lg:inline">
              {doc.nodes.length} modules · {doc.edges.length} links · {doc.stats.sourceFiles} files
              {doc.stats.ipcCommands > 0 ? ` · ${doc.stats.ipcCommands} IPC` : ""}
            </span>
          )}
        </div>
      )}

      {/* Active Trace Stepper Bar */}
      {activeFlow && (
        <div className="flex flex-none items-center gap-1.5 overflow-x-auto border-b border-border bg-panel px-3 py-1.5 text-xs">
          {activeFlow.steps.map((step, idx) => {
            const target = nodeById.get(step.nodeId);
            const isCurrent = selectedId === step.nodeId;
            return (
              <div key={`${activeFlow.id}-${step.nodeId}`} className="flex flex-none items-center gap-1.5">
                <button
                  type="button"
                  className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2 py-0.5 text-xs whitespace-nowrap ${
                    isCurrent
                      ? "border-accent bg-active text-primary"
                      : "border-border bg-editor text-primary hover:border-control"
                  }`}
                  onClick={() => {
                    selectNode(step.nodeId);
                    centerOnNode(step.nodeId);
                  }}
                  title={step.note}
                >
                  <span className="data text-[10px] text-secondary">{idx + 1}</span>
                  <span>{target?.label ?? step.nodeId}</span>
                </button>
                {idx < activeFlow.steps.length - 1 && <span className="text-secondary">→</span>}
              </div>
            );
          })}
          <button
            type="button"
            className="ml-auto inline-flex h-5 flex-none items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
            onClick={() => setActiveFlowId(null)}
          >
            <X size={11} />
            <span>Exit trace</span>
          </button>
        </div>
      )}

      {/* Section Colour Picker Bar (opened by clicking a section's colour dot) */}
      {coloringLayer && (
        <div className="flex flex-none items-center justify-between gap-3 border-b border-border bg-panel px-3 py-1.5 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="text-secondary">
              Section colour: <strong className="text-primary">{cleanLayerTitle(coloringLayer.title)}</strong>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={`grid h-4 w-4 place-items-center rounded-full border text-[9px] text-secondary ${
                  !coloringLayer.tagColor ? "border-accent text-primary" : "border-border hover:border-control"
                }`}
                onClick={() => mutate((d) => updateWorkflowLayer(d, coloringLayer.id, { tagColor: undefined }))}
                title="Clear section colour"
              >
                ×
              </button>
              {COLOR_SWATCHES.map((swatch) => {
                const active = coloringLayer.tagColor === swatch.value;
                return (
                  <button
                    key={`sec-bar-${swatch.id}`}
                    type="button"
                    className={`h-3.5 w-3.5 rounded-full transition-transform ${
                      active ? "scale-110 ring-1 ring-primary ring-offset-1 ring-offset-panel" : "opacity-80 hover:opacity-100"
                    }`}
                    style={{ background: swatch.value }}
                    onClick={() =>
                      mutate((d) =>
                        updateWorkflowLayer(d, coloringLayer.id, {
                          tagColor: active ? undefined : swatch.value,
                        }),
                      )
                    }
                    title={swatch.label}
                    aria-label={`Set section colour to ${swatch.label}`}
                  />
                );
              })}
            </div>
          </div>
          <button
            type="button"
            className="inline-flex h-5 items-center gap-1 rounded-[3px] px-2 text-xs text-secondary hover:bg-hover hover:text-primary"
            onClick={() => setColoringLayerId(null)}
          >
            <X size={11} />
            <span>Done</span>
          </button>
        </div>
      )}

      {/* Linking Banner */}
      {linkingFromId && (
        <div className="flex flex-none items-center justify-between border-b border-border bg-active px-3 py-1 text-xs text-primary">
          <span>
            Select a card to connect from <strong>{nodeById.get(linkingFromId)?.label}</strong>
          </span>
          <button
            type="button"
            className="inline-flex h-5 items-center gap-1 rounded-[3px] px-2 text-xs text-secondary hover:bg-hover hover:text-primary"
            onClick={() => setLinkingFromId(null)}
          >
            <X size={11} />
            <span>Cancel</span>
          </button>
        </div>
      )}

      {/* Main Split: Flowchart Canvas + Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* SVG Canvas */}
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- interactive pan/zoom diagram canvas */}
        <div
          ref={attachCanvasRef}
          className="relative min-w-0 flex-1 cursor-grab overflow-hidden bg-editor active:cursor-grabbing"
          onMouseDown={(e) => {
            if (
              (e.target as HTMLElement).closest("[data-node-card]") ||
              (e.target as HTMLElement).closest("[data-layer-action]") ||
              (e.target as HTMLElement).closest("[data-hud]")
            ) {
              return;
            }
            didPan.current = false;
            dragging.current = {
              startX: e.clientX,
              startY: e.clientY,
              origX: transform.x,
              origY: transform.y,
            };
          }}
          onMouseMove={(e) => {
            if (!dragging.current) return;
            const d = dragging.current;
            const dx = e.clientX - d.startX;
            const dy = e.clientY - d.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didPan.current = true;
            setTransform((t) => ({ ...t, x: d.origX + dx, y: d.origY + dy }));
          }}
          onMouseUp={() => {
            dragging.current = null;
          }}
          onMouseLeave={() => {
            dragging.current = null;
          }}
          onWheel={(e) => {
            const rect = canvasRef.current?.getBoundingClientRect();
            if (!rect) return;
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const factor = e.deltaY < 0 ? 1.12 : 0.89;
            setTransform((t) => {
              const next = Math.max(0.25, Math.min(2.2, t.scale * factor));
              return {
                scale: next,
                x: mx - ((mx - t.x) / t.scale) * next,
                y: my - ((my - t.y) / t.scale) * next,
              };
            });
          }}
          onClick={() => {
            if (didPan.current) {
              didPan.current = false;
              return;
            }
            if (linkingFromId) setLinkingFromId(null);
            else if (selectedId) selectNode(null);
          }}
        >
          <svg className="block h-full w-full">
            <defs>
              <marker id="wf-dim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--control-border)" />
              </marker>
              <marker id="wf-out" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
              </marker>
              <marker id="wf-in" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--low)" />
              </marker>
              <marker id="wf-ipc" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--high)" />
              </marker>
            </defs>

            <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
              {/* Architectural Swimlanes */}
              {layout.layerBoxes.map((box) => {
                const sectionDotColor =
                  box.layer.tagColor ?? (colorMode === "layer" ? resolveLayerAccent(box.layer, box.index) : undefined);
                const isPickingThis = coloringLayerId === box.layer.id;
                return (
                <g key={box.layer.id}>
                  {/* Subtle top hairline separating swimlanes */}
                  <line
                    x1={box.x}
                    y1={box.y}
                    x2={box.x + box.w}
                    y2={box.y}
                    stroke={box.layer.tagColor ?? "var(--border)"}
                    strokeWidth={box.layer.tagColor ? 1.2 : 1}
                    opacity={box.layer.tagColor ? 0.55 : 1}
                  />

                  {/* Clickable section colour dot */}
                  <g
                    data-layer-action=""
                    style={{ cursor: "pointer" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setColoringLayerId((cur) => (cur === box.layer.id ? null : box.layer.id));
                    }}
                  >
                    <title>Colour-code this section</title>
                    <rect x={box.x + 17} y={box.y + 7} width={16} height={18} fill="transparent" />
                    <circle
                      cx={box.x + 25}
                      cy={box.y + 16.5}
                      r={4}
                      fill={sectionDotColor ?? "transparent"}
                      stroke={isPickingThis ? "var(--accent)" : (sectionDotColor ?? "var(--control-border)")}
                      strokeWidth={isPickingThis ? 1.6 : 1.1}
                    />
                  </g>

                  {/* Collapsible layer header */}
                  <g
                    data-layer-action=""
                    style={{ cursor: "pointer" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLayerCollapse(box.layer.id);
                    }}
                  >
                    <rect x={box.x} y={box.y + 2} width={17} height={28} fill="transparent" />
                    <rect x={box.x + 34} y={box.y + 2} width={box.w - 144} height={28} fill="transparent" />
                    <g transform={`translate(${box.x + 2}, ${box.y + 10})`} color="var(--text-secondary)">
                      {box.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    </g>
                    <text
                      x={box.x + 37}
                      y={box.y + 20}
                      fill="var(--text-secondary)"
                      fontSize={11}
                      className="data"
                    >
                      {String(box.index + 1).padStart(2, "0")}
                    </text>
                    <text
                      x={box.x + 59}
                      y={box.y + 20}
                      fill="var(--text-primary)"
                      fontSize={11.5}
                      fontWeight={600}
                    >
                      {cleanLayerTitle(box.layer.title)}
                    </text>
                    <text
                      x={box.x + 65 + cleanLayerTitle(box.layer.title).length * 6.4}
                      y={box.y + 20}
                      fill="var(--text-secondary)"
                      fontSize={11}
                      className="data"
                    >
                      {box.collapsed ? `· ${box.nodes.length} hidden` : `· ${box.nodes.length}`}
                    </text>
                  </g>

                  {/* Edit-mode per-layer controls */}
                  {editing && (
                    <g data-layer-action="">
                      <g
                        style={{ cursor: "pointer" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAddNode(box.layer.id);
                        }}
                      >
                        <title>Add card to this layer</title>
                        <rect
                          x={box.x + box.w - 50}
                          y={box.y + 6}
                          width={22}
                          height={20}
                          rx={3}
                          fill="var(--panel)"
                          stroke="var(--border)"
                        />
                        <text
                          x={box.x + box.w - 39}
                          y={box.y + 20}
                          textAnchor="middle"
                          fill="var(--text-primary)"
                          fontSize={13}
                        >
                          +
                        </text>
                      </g>
                      {doc.layers.length > 1 && (
                        <g
                          style={{ cursor: "pointer" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            mutate((d) => removeWorkflowLayer(d, box.layer.id));
                          }}
                        >
                          <title>Remove layer (moves cards to first layer)</title>
                          <rect
                            x={box.x + box.w - 24}
                            y={box.y + 6}
                            width={22}
                            height={20}
                            rx={3}
                            fill="var(--panel)"
                            stroke="var(--border)"
                          />
                          <text
                            x={box.x + box.w - 13}
                            y={box.y + 20}
                            textAnchor="middle"
                            fill="var(--text-secondary)"
                            fontSize={12}
                          >
                            ×
                          </text>
                        </g>
                      )}
                    </g>
                  )}
                </g>
                );
              })}

              {/* Edges */}
              {doc.edges.map((edge) => {
                const a = layout.positions.get(edge.from);
                const b = layout.positions.get(edge.to);
                if (!a || !b) return null;

                let stroke = "var(--control-border)";
                let opacity = 0;
                let width = 1;
                let marker: string | undefined;
                let showBadge = false;

                if (focusId) {
                  if (edge.from === focusId) {
                    const isIpc = edge.kind === "ipc";
                    stroke = isIpc ? "var(--high)" : "var(--accent)";
                    width = Math.min(2.2, 1.2 + Math.log2(edge.weight + 1) * 0.3);
                    opacity = 0.92;
                    marker = isIpc ? "url(#wf-ipc)" : "url(#wf-out)";
                    showBadge = true;
                  } else if (edge.to === focusId) {
                    stroke = "var(--low)";
                    width = Math.min(2.2, 1.2 + Math.log2(edge.weight + 1) * 0.3);
                    opacity = 0.92;
                    marker = "url(#wf-in)";
                    showBadge = true;
                  }
                } else if (!activeFlow) {
                  const show = showAllLinks || edge.kind === "ipc" || edge.kind === "custom" || edge.weight >= 9;
                  if (show) {
                    stroke = edge.kind === "ipc" ? "var(--high)" : "var(--control-border)";
                    width = edge.kind === "ipc" || edge.kind === "custom" ? 1.2 : 1;
                    opacity = edge.kind === "custom" ? 0.6 : edge.kind === "ipc" ? 0.42 : 0.22;
                    marker = edge.kind === "ipc" ? "url(#wf-ipc)" : "url(#wf-dim)";
                  }
                }

                if (opacity === 0) return null;

                let d: string;
                let midX: number;
                let midY: number;
                if (Math.abs(a.cy - b.cy) < 10) {
                  midX = (a.cx + b.cx) / 2;
                  midY = a.y - 16;
                  d = `M ${a.cx} ${a.y} Q ${midX} ${a.y - 26} ${b.cx} ${b.y}`;
                } else if (a.cy < b.cy) {
                  const sy = a.y + a.h;
                  const ty = b.y;
                  const dy = Math.max(26, (ty - sy) * 0.48);
                  midX = (a.cx + b.cx) / 2;
                  midY = (sy + ty) / 2;
                  d = `M ${a.cx} ${sy} C ${a.cx} ${sy + dy}, ${b.cx} ${ty - dy}, ${b.cx} ${ty}`;
                } else {
                  const sy = a.y;
                  const ty = b.y + b.h;
                  const dy = Math.max(26, (sy - ty) * 0.48);
                  midX = (a.cx + b.cx) / 2;
                  midY = (sy + ty) / 2;
                  d = `M ${a.cx} ${sy} C ${a.cx} ${sy - dy}, ${b.cx} ${ty + dy}, ${b.cx} ${ty}`;
                }

                const dashArray =
                  edge.kind === "ipc" ? "5 3" : edge.kind === "custom" ? "2 2" : undefined;
                const badgeLabel =
                  edge.label ?? (edge.kind === "ipc" ? `IPC (${edge.weight})` : edge.weight > 1 ? `${edge.weight}` : "");

                return (
                  <g key={`${edge.from}->${edge.to}`} style={{ pointerEvents: "none" }}>
                    <path
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={width}
                      strokeDasharray={dashArray}
                      opacity={opacity}
                      markerEnd={marker}
                    />
                    {showBadge && badgeLabel && (
                      <g transform={`translate(${midX}, ${midY})`}>
                        <rect
                          x={-(badgeLabel.length * 3.4 + 6)}
                          y={-8}
                          width={badgeLabel.length * 6.8 + 12}
                          height={16}
                          rx={3}
                          fill="var(--overlay)"
                          stroke="var(--border)"
                          strokeWidth={1}
                        />
                        <text
                          x={0}
                          y={3.5}
                          textAnchor="middle"
                          fill="var(--text-primary)"
                          fontSize={9.5}
                          className="data"
                        >
                          {badgeLabel}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Active Trace Flow Path */}
              {activeFlow &&
                !focusId &&
                activeFlow.steps.slice(0, -1).map((step, idx) => {
                  const next = activeFlow.steps[idx + 1]!;
                  const a = layout.positions.get(step.nodeId);
                  const b = layout.positions.get(next.nodeId);
                  if (!a || !b) return null;
                  const sy = a.cy <= b.cy ? a.y + a.h : a.y;
                  const ty = a.cy <= b.cy ? b.y : b.y + b.h;
                  const dy = Math.max(30, Math.abs(ty - sy) * 0.48);
                  const d = `M ${a.cx} ${sy} C ${a.cx} ${a.cy <= b.cy ? sy + dy : sy - dy}, ${b.cx} ${a.cy <= b.cy ? ty - dy : ty + dy}, ${b.cx} ${ty}`;
                  return (
                    <path
                      key={`flow-${step.nodeId}-${next.nodeId}`}
                      d={d}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth={1.8}
                      markerEnd="url(#wf-out)"
                      style={{ pointerEvents: "none" }}
                    />
                  );
                })}

              {/* Node Cards (clean monochrome blueprint nodes with subtle connection ports) */}
              {doc.nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const isSelected = node.id === selectedId;
                const isHovered = node.id === hoveredId;
                const isLinkSource = node.id === linkingFromId;
                const stepNum = flowStepMap.get(node.id);
                const dimmed =
                  (searchMatches !== null && !searchMatches.has(node.id)) ||
                  (focusId !== null && !connectedSet.has(node.id)) ||
                  (focusId === null && activeFlow !== null && stepNum === undefined);

                const hasIpc = (node.ipcCommands?.length ?? 0) > 0;
                const subtitle =
                  node.dir ??
                  (node.file ? `${baseName(node.file)}${node.line ? `:${node.line}` : ""}` : node.description);
                const rightMeta =
                  node.fileCount !== undefined
                    ? `${node.fileCount}f`
                    : "";

                const nodeColor = resolveNodeColor(node);
                const borderStroke = isSelected || isLinkSource
                  ? "var(--accent)"
                  : stepNum !== undefined
                    ? "var(--accent)"
                    : isHovered
                      ? "var(--control-border)"
                      : "var(--border)";

                const cardFill = isSelected
                  ? "var(--active)"
                  : nodeColor
                    ? `color-mix(in srgb, ${nodeColor} 7%, var(--panel))`
                    : "var(--panel)";

                const portFill = isSelected || isHovered ? "var(--accent)" : (nodeColor ?? "var(--control-border)");

                return (
                  <g
                    key={node.id}
                    data-node-card=""
                    transform={`translate(${pos.x}, ${pos.y})`}
                    opacity={dimmed ? 0.2 : 1}
                    style={{ cursor: "pointer" }}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (linkingFromId) {
                        if (linkingFromId !== node.id) {
                          mutate((d) => addWorkflowEdge(d, linkingFromId, node.id));
                        }
                        setLinkingFromId(null);
                        return;
                      }
                      selectNode(selectedId === node.id ? null : node.id);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (node.file && !editing) {
                        jumpToCode(node.file, node.line ?? 1);
                      }
                    }}
                  >
                    <rect
                      width={pos.w}
                      height={pos.h}
                      rx={3}
                      fill={cardFill}
                      stroke={borderStroke}
                      strokeWidth={isSelected || isLinkSource || stepNum !== undefined ? 1.5 : 1}
                      strokeDasharray={linkingFromId && !isLinkSource ? "4 2" : undefined}
                    />

                    {/* Tasteful left colour-coding accent strip when enabled or custom-tagged */}
                    {nodeColor && (
                      <rect x={0.5} y={0.5} width={3} height={pos.h - 1} rx={1.5} fill={nodeColor} />
                    )}

                    {/* Subtle top & bottom port anchors */}
                    <circle cx={pos.w / 2} cy={0} r={2.2} fill={portFill} opacity={isSelected || isHovered ? 1 : 0.45} />
                    <circle cx={pos.w / 2} cy={pos.h} r={2.2} fill={portFill} opacity={isSelected || isHovered ? 1 : 0.45} />

                    {/* Node title */}
                    <text x={12} y={23} fill="var(--text-primary)" fontSize={12.5} fontWeight={600}>
                      {truncateText(node.label, hasIpc || stepNum !== undefined ? 19 : 22)}
                    </text>

                    {/* Quiet right-aligned file count (when no badge occupies the corner) */}
                    {rightMeta && !hasIpc && stepNum === undefined && (
                      <text
                        x={pos.w - 12}
                        y={23}
                        textAnchor="end"
                        fill="var(--text-secondary)"
                        fontSize={10.5}
                        className="data"
                      >
                        {rightMeta}
                      </text>
                    )}

                    {/* Subtitle / directory path */}
                    <text x={12} y={42} fill="var(--text-secondary)" fontSize={10.5} className="data">
                      {truncateText(subtitle, 28)}
                    </text>

                    {/* IPC indicator */}
                    {hasIpc && stepNum === undefined && (
                      <g>
                        <rect
                          x={pos.w - 36}
                          y={11}
                          width={26}
                          height={15}
                          rx={3}
                          fill="var(--background)"
                          stroke="var(--high)"
                          strokeWidth={1}
                        />
                        <text
                          x={pos.w - 23}
                          y={22}
                          textAnchor="middle"
                          fill="var(--high)"
                          fontSize={9}
                          fontWeight={600}
                          className="data"
                        >
                          IPC
                        </text>
                      </g>
                    )}

                    {/* Trace step badge */}
                    {stepNum !== undefined && (
                      <g>
                        <rect x={pos.w - 26} y={10} width={16} height={16} rx={3} fill="var(--accent)" />
                        <text
                          x={pos.w - 18}
                          y={22}
                          textAnchor="middle"
                          fill="var(--background)"
                          fontSize={10.5}
                          fontWeight={600}
                        >
                          {stepNum}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Bottom-left Zoom & Minimap Controls */}
          <div
            data-hud=""
            className="absolute bottom-2.5 left-2.5 flex items-center gap-0.5 rounded-[3px] border border-border bg-panel p-0.5"
          >
            <button
              type="button"
              className="icon-button"
              onClick={() => setTransform((t) => ({ ...t, scale: Math.max(0.25, t.scale * 0.85) }))}
              title="Zoom out (-)"
            >
              <Minus size={12} />
            </button>
            <span className="data min-w-[42px] text-center text-secondary">
              {Math.round(transform.scale * 100)}%
            </span>
            <button
              type="button"
              className="icon-button"
              onClick={() => setTransform((t) => ({ ...t, scale: Math.min(2.2, t.scale * 1.18) }))}
              title="Zoom in (+)"
            >
              <Plus size={12} />
            </button>
            <div className="mx-0.5 h-4 w-px bg-border" />
            <button
              type="button"
              className="icon-button"
              onClick={fitView}
              title="Fit all (0)"
            >
              <Maximize2 size={12} />
            </button>
            <button
              type="button"
              className={`icon-button ${showMinimap ? "bg-active text-primary" : ""}`}
              onClick={() => setShowMinimap((v) => !v)}
              title="Toggle minimap"
            >
              <MapIcon size={12} />
            </button>
          </div>

          {/* Bottom-right Interactive Minimap & Legend */}
          <div data-hud="" className="absolute right-2.5 bottom-2.5 flex flex-col items-end gap-1.5">
            {showMinimap && (
              <div className="overflow-hidden rounded-[3px] border border-border bg-panel p-1">
                {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- interactive diagram minimap */}
                <svg
                  width={MINI_W}
                  height={MINI_H}
                  className="block cursor-crosshair"
                  onClick={panFromMinimap}
                >
                  {doc.nodes.map((n) => {
                    const pos = layout.positions.get(n.id);
                    if (!pos) return null;
                    const isSel = n.id === selectedId;
                    const nc = resolveNodeColor(n);
                    return (
                      <rect
                        key={`mini-node-${n.id}`}
                        x={pos.x * miniScale + miniOffsetX}
                        y={pos.y * miniScale + miniOffsetY}
                        width={Math.max(2, pos.w * miniScale)}
                        height={Math.max(1.5, pos.h * miniScale)}
                        fill={isSel ? "var(--accent)" : (nc ?? "var(--control-border)")}
                        opacity={isSel ? 1 : nc ? 0.8 : 0.6}
                      />
                    );
                  })}
                  {canvasSize.w > 0 && canvasSize.h > 0 && (
                    <rect
                      x={Math.max(0, Math.min(MINI_W - 8, viewRectX))}
                      y={Math.max(0, Math.min(MINI_H - 8, viewRectY))}
                      width={Math.min(MINI_W, Math.max(10, viewRectW))}
                      height={Math.min(MINI_H, Math.max(8, viewRectH))}
                      fill="var(--selection)"
                      stroke="var(--accent)"
                      strokeWidth={1}
                    />
                  )}
                </svg>
              </div>
            )}

            <div className="flex items-center gap-3 rounded-[3px] border border-border bg-panel px-2.5 py-1 text-[11px] text-secondary">
              {colorMode === "role" ? (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--peer-0)" }} /> Entry
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--peer-1)" }} /> Hub
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--peer-2)" }} /> Leaf
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: "var(--high)" }} /> IPC
                  </span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-0.5 w-3 bg-accent" /> Out
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-0.5 w-3 bg-low" /> In
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-0 w-3 border-t border-dashed border-high" /> IPC
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right Inspector & Card Editor */}
        {selectedNode && (
          <aside className="flex w-80 flex-none flex-col border-l border-border bg-sidebar">
            <div className="flex h-10 flex-none items-center justify-between gap-2 border-b border-border px-3">
              <span className="min-w-0 truncate font-semibold text-primary">{selectedNode.label}</span>
              <div className="flex flex-none items-center gap-2">
                {selectedNode.file && (
                  <button
                    type="button"
                    className="inline-flex h-6 flex-none items-center gap-1.5 rounded-[3px] border border-border px-2 text-xs whitespace-nowrap text-primary hover:border-control hover:bg-hover"
                    onClick={() => jumpToCode(selectedNode.file!, selectedNode.line ?? 1)}
                    title="Jump to code in editor"
                  >
                    <ExternalLink size={12} className="flex-none text-secondary" />
                    <span>Code</span>
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => selectNode(null)}
                  title="Close inspector (Esc)"
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
              {/* Calm monochrome metrics strip */}
              <div className="grid grid-cols-4 divide-x divide-border rounded-[3px] border border-border bg-panel py-1.5 text-center">
                <div>
                  <div className="data font-semibold text-primary">{selectedNode.fileCount ?? (selectedNode.file ? 1 : 0)}</div>
                  <div className="text-[10px] text-secondary">Files</div>
                </div>
                <div>
                  <div className="data font-semibold text-primary">
                    {selectedNode.lineCount !== undefined ? formatLines(selectedNode.lineCount) : "—"}
                  </div>
                  <div className="text-[10px] text-secondary">Lines</div>
                </div>
                <div>
                  <div className="data font-semibold text-primary">{incomingEdges.length}</div>
                  <div className="text-[10px] text-secondary">In</div>
                </div>
                <div>
                  <div className="data font-semibold text-primary">{outgoingEdges.length}</div>
                  <div className="text-[10px] text-secondary">Out</div>
                </div>
              </div>

              {/* Per-card & per-section colour tag pickers */}
              <div className="space-y-1.5 rounded-[3px] border border-border bg-panel px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-secondary">Card</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className={`grid h-4 w-4 place-items-center rounded-full border text-[9px] text-secondary ${
                        !selectedNode.color ? "border-accent text-primary" : "border-border hover:border-control"
                      }`}
                      onClick={() => mutate((d) => updateWorkflowNode(d, selectedNode.id, { color: undefined }))}
                      title="No custom card colour"
                    >
                      ×
                    </button>
                    {COLOR_SWATCHES.map((swatch) => {
                      const active = selectedNode.color === swatch.value;
                      return (
                        <button
                          key={swatch.id}
                          type="button"
                          className={`h-3.5 w-3.5 rounded-full transition-transform ${
                            active ? "scale-110 ring-1 ring-primary ring-offset-1 ring-offset-panel" : "opacity-80 hover:opacity-100"
                          }`}
                          style={{ background: swatch.value }}
                          onClick={() =>
                            mutate((d) =>
                              updateWorkflowNode(d, selectedNode.id, {
                                color: active ? undefined : swatch.value,
                              }),
                            )
                          }
                          title={swatch.label}
                          aria-label={`Set card colour to ${swatch.label}`}
                        />
                      );
                    })}
                  </div>
                </div>
                {selectedLayer && (
                  <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5">
                    <span className="text-[11px] text-secondary">Section</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        className={`grid h-4 w-4 place-items-center rounded-full border text-[9px] text-secondary ${
                          !selectedLayer.tagColor ? "border-accent text-primary" : "border-border hover:border-control"
                        }`}
                        onClick={() => mutate((d) => updateWorkflowLayer(d, selectedLayer.id, { tagColor: undefined }))}
                        title="No custom section colour"
                      >
                        ×
                      </button>
                      {COLOR_SWATCHES.map((swatch) => {
                        const active = selectedLayer.tagColor === swatch.value;
                        return (
                          <button
                            key={`sec-${swatch.id}`}
                            type="button"
                            className={`h-3.5 w-3.5 rounded-full transition-transform ${
                              active ? "scale-110 ring-1 ring-primary ring-offset-1 ring-offset-panel" : "opacity-80 hover:opacity-100"
                            }`}
                            style={{ background: swatch.value }}
                            onClick={() =>
                              mutate((d) =>
                                updateWorkflowLayer(d, selectedLayer.id, {
                                  tagColor: active ? undefined : swatch.value,
                                }),
                              )
                            }
                            title={`Section: ${swatch.label}`}
                            aria-label={`Set section colour to ${swatch.label}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {editing ? (
                <div className="space-y-2 border-b border-border pb-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-secondary">Title</span>
                    <input
                      type="text"
                      value={selectedNode.label}
                      onChange={(e) => mutate((d) => updateWorkflowNode(d, selectedNode.id, { label: e.target.value }))}
                      className="field h-7 w-full px-2 text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-secondary">Layer</span>
                    <select
                      value={selectedNode.layerId}
                      onChange={(e) => mutate((d) => updateWorkflowNode(d, selectedNode.id, { layerId: e.target.value }))}
                      className="field h-7 w-full px-2 text-xs"
                    >
                      {doc.layers.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-secondary">Description</span>
                    <textarea
                      rows={3}
                      value={selectedNode.description}
                      onChange={(e) =>
                        mutate((d) => updateWorkflowNode(d, selectedNode.id, { description: e.target.value }))
                      }
                      className="field h-auto w-full p-2 text-xs"
                    />
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    <label className="col-span-2 block space-y-1">
                      <span className="text-[11px] text-secondary">Linked file</span>
                      <input
                        type="text"
                        value={selectedNode.file ?? ""}
                        placeholder="src/main.ts"
                        onChange={(e) =>
                          mutate((d) =>
                            updateWorkflowNode(d, selectedNode.id, { file: e.target.value || undefined }),
                          )
                        }
                        className="field data h-7 w-full px-2"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-secondary">Line</span>
                      <input
                        type="number"
                        min={1}
                        value={selectedNode.line ?? 1}
                        onChange={(e) =>
                          mutate((d) =>
                            updateWorkflowNode(d, selectedNode.id, { line: Math.max(1, Number(e.target.value) || 1) }),
                          )
                        }
                        className="field data h-7 w-full px-2"
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      className="button h-7 flex-1 text-xs"
                      onClick={() => setLinkingFromId(selectedNode.id)}
                    >
                      <Link2 size={12} className="flex-none" />
                      <span>Link to card…</span>
                    </button>
                    <button
                      type="button"
                      className="icon-button h-7 w-7 border border-border text-critical hover:border-control"
                      onClick={() => {
                        mutate((d) => removeWorkflowNode(d, selectedNode.id));
                        selectNode(null);
                      }}
                      title="Delete card"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="button h-7 w-full text-xs text-secondary"
                    onClick={() => {
                      const layer = doc.layers.find((l) => l.id === selectedNode.layerId);
                      if (layer) void handleRenameLayer(layer);
                    }}
                  >
                    <Layers size={12} className="flex-none" />
                    <span>Rename layer…</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5 border-b border-border pb-3">
                  {selectedNode.dir && <div className="data text-secondary">{selectedNode.dir}</div>}
                  <p className="leading-relaxed text-primary">{selectedNode.description}</p>
                </div>
              )}

              {/* Jump to Exported Symbols */}
              {selectedNode.exports && selectedNode.exports.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-secondary">
                    Symbols ({selectedNode.exports.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedNode.exports.map((sym) => (
                      <button
                        key={`${sym.file}:${sym.line}:${sym.name}`}
                        type="button"
                        className="data rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px] text-primary hover:border-control"
                        onClick={() => jumpToCode(sym.file, sym.line)}
                        title={`${sym.file}:${sym.line}`}
                      >
                        {sym.name}:{sym.line}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Jump to IPC Commands */}
              {selectedNode.ipcCommands && selectedNode.ipcCommands.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-secondary">
                    IPC commands ({selectedNode.ipcCommands.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedNode.ipcCommands.slice(0, 16).map((cmd) => (
                      <button
                        key={`${cmd.file}:${cmd.line}:${cmd.name}`}
                        type="button"
                        className="data rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px] text-high hover:border-high"
                        onClick={() => jumpToCode(cmd.file, cmd.line)}
                        title={`${cmd.file}:${cmd.line}`}
                      >
                        {cmd.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Files in Module */}
              {selectedNode.files && selectedNode.files.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-secondary">
                      Files ({selectedNode.files.length})
                    </span>
                    {selectedNode.files.length > 6 && (
                      <input
                        type="text"
                        value={fileFilter}
                        onChange={(e) => setFileFilter(e.target.value)}
                        placeholder="Filter…"
                        className="field h-5 w-28 px-1.5 text-[11px]"
                      />
                    )}
                  </div>
                  <div className="space-y-0.5">
                    {filteredFiles.slice(0, 24).map((f) => (
                      <button
                        key={f.rel}
                        type="button"
                        className="flex w-full items-center justify-between rounded-[3px] px-1.5 py-1 text-left hover:bg-hover"
                        onClick={() => jumpToCode(f.rel, 1)}
                        title={f.rel}
                      >
                        <span className="data truncate text-primary">{f.name}</span>
                        <span className="data ml-2 flex-none text-[11px] text-secondary">{f.lines} L</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Connections */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-secondary">
                  Connections ({incomingEdges.length + outgoingEdges.length})
                </div>

                {incomingEdges.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] text-secondary">Incoming ({incomingEdges.length})</div>
                    <div className="flex flex-wrap gap-1">
                      {incomingEdges.map((e) => (
                        <span
                          key={`in-${e.from}`}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px]"
                          title={e.samples?.join("\n") || `${e.kind} (${e.weight})`}
                        >
                          <button
                            type="button"
                            className="text-primary hover:text-low"
                            onClick={() => {
                              selectNode(e.from);
                              centerOnNode(e.from);
                            }}
                          >
                            ← {nodeById.get(e.from)?.label ?? e.from}
                            {e.weight > 1 ? ` (${e.weight})` : ""}
                          </button>
                          {editing && (
                            <button
                              type="button"
                              className="text-secondary hover:text-critical"
                              onClick={() => mutate((d) => removeWorkflowEdge(d, e.from, e.to))}
                              title="Remove link"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {outgoingEdges.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] text-secondary">Outgoing ({outgoingEdges.length})</div>
                    <div className="flex flex-wrap gap-1">
                      {outgoingEdges.map((e) => (
                        <span
                          key={`out-${e.to}`}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px]"
                          title={e.samples?.join("\n") || `${e.kind} (${e.weight})`}
                        >
                          <button
                            type="button"
                            className={e.kind === "ipc" ? "text-high hover:underline" : "text-primary hover:text-accent"}
                            onClick={() => {
                              selectNode(e.to);
                              centerOnNode(e.to);
                            }}
                          >
                            → {nodeById.get(e.to)?.label ?? e.to}
                            {e.kind === "ipc" ? " [IPC]" : e.weight > 1 ? ` (${e.weight})` : ""}
                          </button>
                          {editing && (
                            <button
                              type="button"
                              className="text-secondary hover:text-critical"
                              onClick={() => mutate((d) => removeWorkflowEdge(d, e.from, e.to))}
                              title="Remove link"
                            >
                              ×
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {incomingEdges.length === 0 && outgoingEdges.length === 0 && (
                  <p className="text-secondary">No connections yet.</p>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
