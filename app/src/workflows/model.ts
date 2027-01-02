/**
 * Data model, validation, and pure editing helpers for `.workflow.json` files
 * and auto-generated Project Atlas flowcharts.
 */

export interface WorkflowSymbolRef {
  name: string;
  file: string;
  line: number;
}

export interface WorkflowFileRef {
  rel: string;
  name: string;
  lines: number;
}

export interface WorkflowLayer {
  id: string;
  title: string;
  subtitle: string;
  color: string;
  tagColor?: string | undefined;
}

export interface WorkflowNode {
  id: string;
  layerId: string;
  label: string;
  description: string;
  color?: string | undefined;
  dir?: string | undefined;
  file?: string | undefined;
  line?: number | undefined;
  fileCount?: number | undefined;
  lineCount?: number | undefined;
  files?: WorkflowFileRef[] | undefined;
  exports?: WorkflowSymbolRef[] | undefined;
  ipcCommands?: WorkflowSymbolRef[] | undefined;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  weight: number;
  kind: "import" | "ipc" | "rust-mod" | "rust-call" | "custom";
  label?: string | undefined;
  samples?: string[] | undefined;
}

export interface WorkflowFlowStep {
  nodeId: string;
  note: string;
}

export interface WorkflowFlow {
  id: string;
  name: string;
  tagline: string;
  steps: WorkflowFlowStep[];
}

export interface WorkflowDocument {
  schemaVersion: 1;
  kind: "atlas" | "custom";
  name: string;
  description: string;
  generatedAt?: string | undefined;
  stack?: string[] | undefined;
  stats?: {
    sourceFiles: number;
    totalLines: number;
    ipcCommands: number;
    analysisMs: number;
  } | undefined;
  layers: WorkflowLayer[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  flows: WorkflowFlow[];
}

export const LAYER_COLORS = [
  "#59c2ff",
  "#e6b450",
  "#d2a6ff",
  "#ff8f40",
  "#f07178",
  "#aad94c",
  "#95e6cb",
] as const;

export function isWorkflowFile(path: string): boolean {
  return path.toLowerCase().endsWith(".workflow.json");
}

export function createEmptyWorkflow(name: string): WorkflowDocument {
  const layer1 = "layer_1";
  const layer2 = "layer_2";
  return {
    schemaVersion: 1,
    kind: "custom",
    name: name.trim() || "Untitled Workflow",
    description: "Custom project workflow diagram.",
    layers: [
      { id: layer1, title: "1. Input & Entry", subtitle: "Starting steps or entry modules", color: LAYER_COLORS[0] },
      { id: layer2, title: "2. Processing & Output", subtitle: "Core logic and outputs", color: LAYER_COLORS[1] },
    ],
    nodes: [
      {
        id: "node_1",
        layerId: layer1,
        label: "Start",
        description: "Click Edit to rename this card, link a file and line, or connect it to other cards.",
      },
      {
        id: "node_2",
        layerId: layer2,
        label: "Next Step",
        description: "Add more cards and layers from the toolbar above.",
      },
    ],
    edges: [{ from: "node_1", to: "node_2", weight: 1, kind: "custom", label: "flows to" }],
    flows: [],
  };
}

export function parseWorkflowDocument(raw: string): WorkflowDocument {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Workflow file must be a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error("Unsupported workflow schemaVersion (expected 1).");
  }
  if (!Array.isArray(obj.layers) || !Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) {
    throw new Error("Workflow file is missing layers, nodes, or edges arrays.");
  }

  const layers: WorkflowLayer[] = obj.layers.map((item, idx) => {
    const l = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    return {
      id: typeof l.id === "string" && l.id ? l.id : `layer_${idx}`,
      title: typeof l.title === "string" && l.title ? l.title : `Layer ${idx + 1}`,
      subtitle: typeof l.subtitle === "string" ? l.subtitle : "",
      color: typeof l.color === "string" && l.color ? l.color : LAYER_COLORS[idx % LAYER_COLORS.length]!,
      tagColor: typeof l.tagColor === "string" && l.tagColor ? l.tagColor : undefined,
    };
  });

  const fallbackLayerId = layers[0]?.id ?? "layer_0";
  if (layers.length === 0) {
    layers.push({ id: fallbackLayerId, title: "1. Stage", subtitle: "", color: LAYER_COLORS[0] });
  }

  const nodes: WorkflowNode[] = obj.nodes.map((item, idx) => {
    const n = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    return {
      id: typeof n.id === "string" && n.id ? n.id : `node_${idx}`,
      layerId: typeof n.layerId === "string" && n.layerId ? n.layerId : fallbackLayerId,
      label: typeof n.label === "string" && n.label ? n.label : `Node ${idx + 1}`,
      description: typeof n.description === "string" ? n.description : "",
      color: typeof n.color === "string" && n.color ? n.color : undefined,
      dir: typeof n.dir === "string" ? n.dir : undefined,
      file: typeof n.file === "string" ? n.file : undefined,
      line: typeof n.line === "number" && Number.isFinite(n.line) ? n.line : undefined,
      fileCount: typeof n.fileCount === "number" ? n.fileCount : undefined,
      lineCount: typeof n.lineCount === "number" ? n.lineCount : undefined,
      files: Array.isArray(n.files) ? (n.files as WorkflowFileRef[]) : undefined,
      exports: Array.isArray(n.exports) ? (n.exports as WorkflowSymbolRef[]) : undefined,
      ipcCommands: Array.isArray(n.ipcCommands) ? (n.ipcCommands as WorkflowSymbolRef[]) : undefined,
    };
  });

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: WorkflowEdge[] = obj.edges
    .map((item) => {
      const e = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const kind =
        e.kind === "ipc" || e.kind === "rust-mod" || e.kind === "rust-call" || e.kind === "custom"
          ? e.kind
          : "import";
      return {
        from: typeof e.from === "string" ? e.from : "",
        to: typeof e.to === "string" ? e.to : "",
        weight: typeof e.weight === "number" && e.weight > 0 ? e.weight : 1,
        kind,
        label: typeof e.label === "string" ? e.label : undefined,
        samples: Array.isArray(e.samples) ? e.samples.filter((s): s is string => typeof s === "string") : undefined,
      } satisfies WorkflowEdge;
    })
    .filter((e) => e.from && e.to && e.from !== e.to && nodeIds.has(e.from) && nodeIds.has(e.to));

  const flows: WorkflowFlow[] = Array.isArray(obj.flows)
    ? (obj.flows as WorkflowFlow[]).filter((f) => f && typeof f.id === "string" && Array.isArray(f.steps))
    : [];

  return {
    schemaVersion: 1,
    kind: obj.kind === "atlas" ? "atlas" : "custom",
    name: typeof obj.name === "string" && obj.name ? obj.name : "Workflow",
    description: typeof obj.description === "string" ? obj.description : "",
    generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : undefined,
    stack: Array.isArray(obj.stack) ? obj.stack.filter((s): s is string => typeof s === "string") : undefined,
    stats:
      typeof obj.stats === "object" && obj.stats !== null
        ? (obj.stats as WorkflowDocument["stats"])
        : undefined,
    layers,
    nodes,
    edges,
    flows,
  };
}

export function serializeWorkflowDocument(doc: WorkflowDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function addWorkflowLayer(doc: WorkflowDocument, title: string, subtitle = ""): WorkflowDocument {
  const idx = doc.layers.length;
  const id = `layer_${Date.now().toString(36)}_${idx}`;
  return {
    ...doc,
    layers: [
      ...doc.layers,
      {
        id,
        title: title.trim() || `${idx + 1}. New Layer`,
        subtitle: subtitle.trim(),
        color: LAYER_COLORS[idx % LAYER_COLORS.length]!,
      },
    ],
  };
}

export function addWorkflowNode(
  doc: WorkflowDocument,
  node: Omit<WorkflowNode, "id">,
): { doc: WorkflowDocument; id: string } {
  const id = `node_${Date.now().toString(36)}_${doc.nodes.length}`;
  return {
    id,
    doc: {
      ...doc,
      nodes: [...doc.nodes, { ...node, id }],
    },
  };
}

export function updateWorkflowNode(
  doc: WorkflowDocument,
  id: string,
  patch: Partial<Omit<WorkflowNode, "id">>,
): WorkflowDocument {
  return {
    ...doc,
    nodes: doc.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
  };
}

export function removeWorkflowNode(doc: WorkflowDocument, id: string): WorkflowDocument {
  return {
    ...doc,
    nodes: doc.nodes.filter((n) => n.id !== id),
    edges: doc.edges.filter((e) => e.from !== id && e.to !== id),
    flows: doc.flows.map((f) => ({ ...f, steps: f.steps.filter((s) => s.nodeId !== id) })),
  };
}

export function addWorkflowEdge(
  doc: WorkflowDocument,
  from: string,
  to: string,
  label?: string,
): WorkflowDocument {
  if (!from || !to || from === to) return doc;
  if (doc.edges.some((e) => e.from === from && e.to === to)) return doc;
  return {
    ...doc,
    edges: [...doc.edges, { from, to, weight: 1, kind: "custom", ...(label ? { label } : {}) }],
  };
}

export function removeWorkflowEdge(doc: WorkflowDocument, from: string, to: string): WorkflowDocument {
  return {
    ...doc,
    edges: doc.edges.filter((e) => !(e.from === from && e.to === to)),
  };
}

export function updateWorkflowEdge(
  doc: WorkflowDocument,
  from: string,
  to: string,
  patch: Partial<Pick<WorkflowEdge, "label" | "kind">>,
): WorkflowDocument {
  return {
    ...doc,
    edges: doc.edges.map((e) => (e.from === from && e.to === to ? { ...e, ...patch } : e)),
  };
}

export function updateWorkflowLayer(
  doc: WorkflowDocument,
  id: string,
  patch: Partial<Omit<WorkflowLayer, "id">>,
): WorkflowDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)),
  };
}

export function removeWorkflowLayer(doc: WorkflowDocument, id: string): WorkflowDocument {
  if (doc.layers.length <= 1) return doc;
  const remaining = doc.layers.filter((l) => l.id !== id);
  const fallbackId = remaining[0]!.id;
  return {
    ...doc,
    layers: remaining,
    nodes: doc.nodes.map((n) => (n.layerId === id ? { ...n, layerId: fallbackId } : n)),
  };
}
