import {
  Code2,
  ExternalLink,
  Layers,
  Link2,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Save,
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
  removeWorkflowNode,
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
  color: string;
}

interface LayerBox {
  layer: WorkflowLayer;
  nodes: WorkflowNode[];
  x: number;
  y: number;
  w: number;
  h: number;
}

function computeDiagramLayout(doc: WorkflowDocument): {
  layerBoxes: LayerBox[];
  positions: Map<string, NodePos>;
  totalWidth: number;
  totalHeight: number;
} {
  const positions = new Map<string, NodePos>();
  const NODE_W = 208;
  const NODE_H = 54;
  const GAP_X = 12;
  const GAP_Y = 12;
  const BAND_PAD_X = 18;
  const BAND_TOP = 44;
  const BAND_BOTTOM = 16;
  const LAYER_GAP = 30;
  const MAX_COLS = 6;

  const deg = new Map<string, number>();
  for (const e of doc.edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }

  let curY = 16;
  let maxW = 1120;
  const layerBoxes: LayerBox[] = [];

  for (const layer of doc.layers) {
    const nodes = doc.nodes
      .filter((n) => n.layerId === layer.id)
      .sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0));
    const cols = Math.min(MAX_COLS, Math.max(1, nodes.length));
    const rows = Math.max(1, Math.ceil(nodes.length / cols));
    const bandW = Math.max(1080, cols * NODE_W + (cols - 1) * GAP_X + BAND_PAD_X * 2);
    maxW = Math.max(maxW, bandW);
    const bandH = BAND_TOP + rows * NODE_H + (rows - 1) * GAP_Y + BAND_BOTTOM;
    layerBoxes.push({ layer, nodes, x: 16, y: curY, w: bandW, h: bandH });
    curY += bandH + LAYER_GAP;
  }

  for (const box of layerBoxes) {
    box.w = maxW;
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
        color: box.layer.color,
      });
    });
  }

  return { layerBoxes, positions, totalWidth: maxW + 32, totalHeight: curY + 16 };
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
  const [showAllLinks, setShowAllLinks] = useState(false);
  const [editing, setEditing] = useState(Boolean(path));
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null);

  const [transform, setTransform] = useState({ x: 16, y: 16, scale: 0.78 });
  const dragging = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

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

  const reload = useCallback(() => {
    setLoading(true);
    useWorkflowRefresh.setState((s) => ({ revision: s.revision + 1 }));
  }, []);

  const layout = useMemo(() => (doc ? computeDiagramLayout(doc) : null), [doc]);

  const fitView = useCallback(() => {
    if (!layout || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scale = Math.max(
      0.32,
      Math.min(1, Math.min((rect.width - 24) / layout.totalWidth, (rect.height - 24) / layout.totalHeight)),
    );
    setTransform({
      scale,
      x: Math.max(12, (rect.width - layout.totalWidth * scale) / 2),
      y: 12,
    });
  }, [layout]);

  useEffect(() => {
    if (layout) fitView();
  }, [layout, fitView]);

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
    const title = await askText({
      title: "Add workflow layer",
      value: `${doc.layers.length + 1}. New Stage`,
      action: "Add",
    });
    if (!title?.trim()) return;
    mutate((d) => addWorkflowLayer(d, title.trim()));
  }, [doc, mutate]);

  const handleAddNode = useCallback(() => {
    if (!doc || doc.layers.length === 0) return;
    const selectedLayer = doc.nodes.find((n) => n.id === selectedId)?.layerId ?? doc.layers[0]!.id;
    const result = addWorkflowNode(doc, {
      layerId: selectedLayer,
      label: "New Card",
      description: "Describe what this step or module does.",
    });
    setDoc(result.doc);
    setDirty(true);
    setSelectedId(result.id);
    setEditing(true);
  }, [doc, selectedId]);

  const jumpToCode = useCallback(
    (relOrAbs: string, line = 1) => {
      if (!relOrAbs) return;
      const target = root ? resolveProjectFile(root, relOrAbs) : relOrAbs;
      openFile(target, { line, column: 1 });
    },
    [root],
  );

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
        (n.files?.some((f) => f.name.toLowerCase().includes(q)) ?? false)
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor text-primary select-none">
      {/* Top Toolbar */}
      <div className="flex h-9 flex-none items-center gap-2 border-b border-border bg-panel px-3">
        <span className="truncate font-semibold text-primary">
          {doc.name}
          {dirty && <span className="ml-1 text-accent">●</span>}
        </span>
        {doc.stats && (
          <span className="data hidden text-secondary md:inline">
            {doc.nodes.length} modules · {doc.edges.length} links · {doc.stats.sourceFiles} files
            {doc.stats.ipcCommands > 0 ? ` · ${doc.stats.ipcCommands} IPC` : ""}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter cards or files…"
            className="field h-6 w-40 px-2 text-xs"
          />
          <label className="flex cursor-pointer items-center gap-1 px-1 text-xs text-secondary hover:text-primary">
            <input
              type="checkbox"
              checked={showAllLinks}
              onChange={(e) => setShowAllLinks(e.target.checked)}
              className="accent-accent"
            />
            All links
          </label>
          <button type="button" className="icon-button h-6 px-2 text-xs" onClick={handleAddNode} title="Add card">
            <Plus size={13} /> Card
          </button>
          <button type="button" className="icon-button h-6 px-2 text-xs" onClick={() => void handleAddLayer()} title="Add layer">
            <Layers size={13} /> Layer
          </button>
          <button
            type="button"
            className={`icon-button h-6 px-2 text-xs ${editing ? "bg-active text-accent" : ""}`}
            onClick={() => {
              setEditing((v) => !v);
              setLinkingFromId(null);
            }}
            title="Toggle edit mode"
          >
            <Pencil size={13} /> Edit
          </button>
          <button
            type="button"
            className={`icon-button h-6 px-2 text-xs ${dirty || !path ? "text-accent" : ""}`}
            onClick={() => void handleSave()}
            title={path ? "Save .workflow.json" : "Save as .workflow.json"}
          >
            <Save size={13} /> {path ? "Save" : "Save .workflow.json"}
          </button>
          {!path && (
            <button type="button" className="icon-button h-6 px-1.5" onClick={reload} title="Re-scan project">
              <RefreshCw size={13} />
            </button>
          )}
          {path && (
            <button
              type="button"
              className="icon-button h-6 px-2 text-xs"
              onClick={() => runCommand("workbench.action.reopenWithEditor", { as: "text" })}
              title="Open raw JSON in text editor"
            >
              <Code2 size={13} /> JSON
            </button>
          )}
        </div>
      </div>

      {/* Trace Flow Strip (when auto-traced flows exist) */}
      {doc.flows.length > 0 && (
        <div className="flex h-7 flex-none items-center gap-1 overflow-x-auto border-b border-border bg-sidebar px-3">
          <span className="mr-1 text-[11px] text-secondary">Trace:</span>
          <button
            type="button"
            className={`rounded-[3px] px-2 py-0.5 text-xs ${
              activeFlowId === null ? "bg-active text-accent" : "text-secondary hover:bg-hover hover:text-primary"
            }`}
            onClick={() => setActiveFlowId(null)}
          >
            All layers
          </button>
          {doc.flows.map((flow) => (
            <button
              key={flow.id}
              type="button"
              className={`rounded-[3px] px-2 py-0.5 text-xs whitespace-nowrap ${
                activeFlowId === flow.id ? "bg-active text-accent" : "text-secondary hover:bg-hover hover:text-primary"
              }`}
              onClick={() => setActiveFlowId((cur) => (cur === flow.id ? null : flow.id))}
            >
              {flow.name}
            </button>
          ))}
        </div>
      )}

      {/* Linking Banner */}
      {linkingFromId && (
        <div className="flex items-center justify-between border-b border-border bg-active px-3 py-1 text-xs text-accent">
          <span>
            Click any target card to connect from <strong>{nodeById.get(linkingFromId)?.label}</strong>
          </span>
          <button type="button" className="icon-button h-5 px-1.5 text-xs" onClick={() => setLinkingFromId(null)}>
            Cancel
          </button>
        </div>
      )}

      {/* Main Split: Flowchart Canvas + Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* SVG Canvas */}
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- interactive pan/zoom diagram canvas */}
        <div
          ref={canvasRef}
          className="relative min-w-0 flex-1 cursor-grab overflow-hidden bg-editor active:cursor-grabbing"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest("[data-node-card]") || (e.target as HTMLElement).closest("[data-zoom]")) {
              return;
            }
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
            setTransform((t) => ({ ...t, x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) }));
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
            if (linkingFromId) setLinkingFromId(null);
            else if (selectedId) setSelectedId(null);
          }}
        >
          <svg className="block h-full w-full">
            <defs>
              <marker id="wf-dim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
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
              {/* Layer Bands */}
              {layout.layerBoxes.map((box) => (
                <g key={box.layer.id}>
                  <rect
                    x={box.x}
                    y={box.y}
                    width={box.w}
                    height={box.h}
                    rx={3}
                    fill="var(--background)"
                    stroke="var(--border)"
                    strokeWidth={1}
                  />
                  <rect x={box.x} y={box.y + 8} width={3} height={22} fill={box.layer.color} />
                  <text
                    x={box.x + 12}
                    y={box.y + 20}
                    fill={box.layer.color}
                    fontSize={11}
                    fontWeight={600}
                    style={{ textTransform: "uppercase", letterSpacing: "0.4px" }}
                  >
                    {box.layer.title}
                  </text>
                  {box.layer.subtitle && (
                    <text x={box.x + 12} y={box.y + 34} fill="var(--text-secondary)" fontSize={11}>
                      {box.layer.subtitle}
                    </text>
                  )}
                </g>
              ))}

              {/* Edges */}
              {doc.edges.map((edge) => {
                const a = layout.positions.get(edge.from);
                const b = layout.positions.get(edge.to);
                if (!a || !b) return null;

                let stroke = "var(--control-border)";
                let opacity = 0;
                let width = 1;
                let marker: string | undefined;

                if (focusId) {
                  if (edge.from === focusId) {
                    const isIpc = edge.kind === "ipc";
                    stroke = isIpc ? "var(--high)" : "var(--accent)";
                    width = Math.min(2.4, 1.2 + Math.log2(edge.weight + 1) * 0.35);
                    opacity = 0.95;
                    marker = isIpc ? "url(#wf-ipc)" : "url(#wf-out)";
                  } else if (edge.to === focusId) {
                    stroke = "var(--low)";
                    width = Math.min(2.4, 1.2 + Math.log2(edge.weight + 1) * 0.35);
                    opacity = 0.95;
                    marker = "url(#wf-in)";
                  }
                } else if (!activeFlow) {
                  const show = showAllLinks || edge.kind === "ipc" || edge.kind === "custom" || edge.weight >= 9;
                  if (show) {
                    stroke = edge.kind === "ipc" ? "var(--high)" : edge.kind === "custom" ? "var(--accent)" : "var(--control-border)";
                    width = edge.kind === "ipc" || edge.kind === "custom" ? 1.3 : 1;
                    opacity = edge.kind === "custom" ? 0.65 : edge.kind === "ipc" ? 0.45 : 0.22;
                    marker = edge.kind === "ipc" ? "url(#wf-ipc)" : edge.kind === "custom" ? "url(#wf-out)" : "url(#wf-dim)";
                  }
                }

                if (opacity === 0) return null;

                let d: string;
                if (Math.abs(a.cy - b.cy) < 10) {
                  d = `M ${a.cx} ${a.y} Q ${(a.cx + b.cx) / 2} ${a.y - 22} ${b.cx} ${b.y}`;
                } else if (a.cy < b.cy) {
                  const sy = a.y + a.h;
                  const ty = b.y;
                  const dy = Math.max(28, (ty - sy) * 0.48);
                  d = `M ${a.cx} ${sy} C ${a.cx} ${sy + dy}, ${b.cx} ${ty - dy}, ${b.cx} ${ty}`;
                } else {
                  const sy = a.y;
                  const ty = b.y + b.h;
                  const dy = Math.max(28, (sy - ty) * 0.48);
                  d = `M ${a.cx} ${sy} C ${a.cx} ${sy - dy}, ${b.cx} ${ty + dy}, ${b.cx} ${ty}`;
                }

                return (
                  <path
                    key={`${edge.from}->${edge.to}`}
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={width}
                    opacity={opacity}
                    markerEnd={marker}
                    style={{ pointerEvents: "none" }}
                  />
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
                  const dy = Math.max(32, Math.abs(ty - sy) * 0.48);
                  const d = `M ${a.cx} ${sy} C ${a.cx} ${a.cy <= b.cy ? sy + dy : sy - dy}, ${b.cx} ${a.cy <= b.cy ? ty - dy : ty + dy}, ${b.cx} ${ty}`;
                  return (
                    <path
                      key={`flow-${step.nodeId}-${next.nodeId}`}
                      d={d}
                      fill="none"
                      stroke="var(--low)"
                      strokeWidth={2}
                      markerEnd="url(#wf-in)"
                      style={{ pointerEvents: "none" }}
                    />
                  );
                })}

              {/* Node Cards */}
              {doc.nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const isSelected = node.id === selectedId;
                const stepNum = flowStepMap.get(node.id);
                const dimmed =
                  (searchMatches !== null && !searchMatches.has(node.id)) ||
                  (focusId !== null && !connectedSet.has(node.id)) ||
                  (focusId === null && activeFlow !== null && stepNum === undefined);

                const linksCount = doc.edges.filter((e) => e.from === node.id || e.to === node.id).length;
                const metaText =
                  node.fileCount !== undefined
                    ? `${node.fileCount}f · ${((node.lineCount ?? 0) / 1000).toFixed(1)}k · ${linksCount} links`
                    : node.file
                      ? `${baseName(node.file)}${node.line ? `:${node.line}` : ""}`
                      : `${linksCount} links`;

                return (
                  <g
                    key={node.id}
                    data-node-card=""
                    transform={`translate(${pos.x}, ${pos.y})`}
                    opacity={dimmed ? 0.22 : 1}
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
                      setSelectedId((cur) => (cur === node.id ? null : node.id));
                    }}
                  >
                    <rect
                      width={pos.w}
                      height={pos.h}
                      rx={3}
                      fill={isSelected ? "var(--active)" : "var(--panel)"}
                      stroke={isSelected ? "var(--accent)" : stepNum ? "var(--low)" : "var(--border)"}
                      strokeWidth={isSelected || stepNum ? 1.5 : 1}
                    />
                    <rect x={0} y={0} width={pos.w} height={2} fill={pos.color} />
                    <text x={10} y={23} fill="var(--text-primary)" fontSize={12.5} fontWeight={600}>
                      {node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label}
                    </text>
                    <text x={10} y={41} fill="var(--text-secondary)" fontSize={11} className="data">
                      {metaText.length > 28 ? `${metaText.slice(0, 27)}…` : metaText}
                    </text>
                    {stepNum !== undefined && (
                      <g>
                        <rect x={pos.w - 22} y={6} width={16} height={16} rx={3} fill="var(--low)" />
                        <text
                          x={pos.w - 14}
                          y={18}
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

          {/* Bottom-left Zoom Controls */}
          <div
            data-zoom=""
            className="absolute bottom-2.5 left-2.5 flex items-center gap-0.5 rounded-[3px] border border-border bg-panel p-0.5"
          >
            <button
              type="button"
              className="icon-button h-6 w-6"
              onClick={() => setTransform((t) => ({ ...t, scale: Math.max(0.25, t.scale * 0.85) }))}
              title="Zoom out"
            >
              <Minus size={12} />
            </button>
            <span className="data px-1.5 text-secondary">{Math.round(transform.scale * 100)}%</span>
            <button
              type="button"
              className="icon-button h-6 w-6"
              onClick={() => setTransform((t) => ({ ...t, scale: Math.min(2.2, t.scale * 1.18) }))}
              title="Zoom in"
            >
              <Plus size={12} />
            </button>
            <button type="button" className="icon-button h-6 px-1.5 text-xs" onClick={fitView} title="Fit view">
              <Maximize2 size={12} />
            </button>
          </div>
        </div>

        {/* Right Inspector & Card Editor */}
        {selectedNode && (
          <aside className="flex w-80 flex-none flex-col border-l border-border bg-sidebar">
            <div className="flex h-9 flex-none items-center justify-between border-b border-border px-3">
              <span className="truncate font-semibold">{selectedNode.label}</span>
              <div className="flex items-center gap-1">
                {selectedNode.file && (
                  <button
                    type="button"
                    className="icon-button h-6 px-1.5 text-xs text-accent"
                    onClick={() => jumpToCode(selectedNode.file!, selectedNode.line ?? 1)}
                    title="Jump to code in editor"
                  >
                    <ExternalLink size={12} /> Code
                  </button>
                )}
                <button type="button" className="icon-button h-6 w-6" onClick={() => setSelectedId(null)} title="Close">
                  <X size={13} />
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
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
                      className="field w-full p-2 text-xs"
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
                      <Link2 size={12} /> Link to card…
                    </button>
                    <button
                      type="button"
                      className="icon-button h-7 px-2 text-xs text-critical"
                      onClick={() => {
                        mutate((d) => removeWorkflowNode(d, selectedNode.id));
                        setSelectedId(null);
                      }}
                      title="Delete card"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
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
                  <div className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
                    Jump to symbol ({selectedNode.exports.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedNode.exports.map((sym) => (
                      <button
                        key={`${sym.file}:${sym.line}:${sym.name}`}
                        type="button"
                        className="data rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px] text-primary hover:border-accent hover:text-accent"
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
                  <div className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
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
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
                    Files ({selectedNode.files.length})
                  </div>
                  <div className="space-y-0.5">
                    {selectedNode.files.slice(0, 20).map((f) => (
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
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold tracking-wide text-secondary uppercase">
                  Connections ({incomingEdges.length + outgoingEdges.length})
                </div>
                <div className="flex flex-wrap gap-1">
                  {incomingEdges.map((e) => (
                    <span
                      key={`in-${e.from}`}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px]"
                    >
                      <button
                        type="button"
                        className="text-low hover:underline"
                        onClick={() => setSelectedId(e.from)}
                      >
                        ← {nodeById.get(e.from)?.label ?? e.from}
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
                  {outgoingEdges.map((e) => (
                    <span
                      key={`out-${e.to}`}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-border bg-panel px-1.5 py-0.5 text-[11px]"
                    >
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() => setSelectedId(e.to)}
                      >
                        → {nodeById.get(e.to)?.label ?? e.to}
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
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
