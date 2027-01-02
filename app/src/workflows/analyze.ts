/**
 * 100% generic static project analyzer that builds a top-down WorkflowDocument
 * (layers, modules, dependency links, IPC commands, symbols, and traced flows)
 * for any open Marrow project using `host.searchFiles` and `host.read`.
 */
import { host } from "../host/bridge";
import { baseName, extensionOf, join, relativeTo } from "../utils/paths";
import {
  LAYER_COLORS,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowFileRef,
  type WorkflowFlow,
  type WorkflowLayer,
  type WorkflowNode,
  type WorkflowSymbolRef,
} from "./model";

const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs",
  "rs", "py", "go", "c", "cc", "cpp", "h", "hpp",
  "java", "kt", "cs", "rb", "php", "swift", "svelte", "vue",
]);

const ENTRY_FILENAMES = new Set([
  "main.ts", "main.tsx", "main.js", "main.jsx", "main.rs", "main.py", "main.go",
  "index.ts", "index.tsx", "index.js", "app.tsx", "app.ts", "app.py", "server.ts", "server.js",
]);

const TEST_SEGMENTS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e", "examples", "benches", "fixtures"]);

export interface AnalyzedFileInput {
  rel: string;
  content: string;
}

const decoder = new TextDecoder("utf-8", { fatal: false });
let nextSearchId = 900_000;

function isTestPath(rel: string): boolean {
  const parts = rel.toLowerCase().split("/");
  if (parts.some((p) => TEST_SEGMENTS.has(p))) return true;
  const name = parts[parts.length - 1] ?? "";
  return name.includes(".test.") || name.includes(".spec.") || name.endsWith("_test.go") || name.startsWith("test_");
}

function extractLeadingDoc(content: string, ext: string): string {
  const lines = content.split(/\r?\n/).slice(0, 25);
  const docLines: string[] = [];
  if (ext === "rs") {
    for (const line of lines) {
      const t = line.trim();
      if (t.startsWith("//!")) docLines.push(t.replace(/^\/\/!\s?/, ""));
      else if (docLines.length > 0 && t === "") break;
      else if (docLines.length === 0 && t.startsWith("//")) docLines.push(t.replace(/^\/\/\s?/, ""));
      else if (t && !t.startsWith("#!")) break;
    }
  } else if (ext === "py") {
    const m = content.match(/^\s*(?:"""|''')([\s\S]{10,220}?)(?:"""|''')/);
    if (m?.[1]) return m[1].replace(/\s+/g, " ").trim();
  } else {
    let inBlock = false;
    for (const line of lines) {
      const t = line.trim();
      if (!inBlock && t.startsWith("/**")) {
        inBlock = true;
        const rest = t.replace(/^\/\*\*\s?/, "").replace(/\*\/$/, "").trim();
        if (rest) docLines.push(rest);
        if (t.endsWith("*/")) break;
      } else if (inBlock) {
        if (t.endsWith("*/")) {
          const rest = t.replace(/^\*\s?/, "").replace(/\*\/$/, "").trim();
          if (rest) docLines.push(rest);
          break;
        }
        docLines.push(t.replace(/^\*\s?/, ""));
      } else if (t.startsWith("//")) {
        docLines.push(t.replace(/^\/\/\s?/, ""));
      } else if (t) {
        break;
      }
    }
  }
  return docLines.join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function extractExports(content: string, ext: string, rel: string): WorkflowSymbolRef[] {
  const out: WorkflowSymbolRef[] = [];
  const seen = new Set<string>();
  let re: RegExp | null = null;
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs"].includes(ext)) {
    re = /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class|interface|type|enum)\s+([A-Za-z0-9_]+)/g;
  } else if (ext === "rs") {
    re = /pub(?:\(crate\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|mod)\s+([A-Za-z0-9_]+)/g;
  } else if (ext === "py") {
    re = /^(?:async\s+)?(?:def|class)\s+([A-Za-z][A-Za-z0-9_]+)/gm;
  } else if (ext === "go") {
    re = /^(?:func|type)\s+([A-Z][A-Za-z0-9_]+)/gm;
  }
  if (!re) return out;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const name = m[1];
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const line = content.slice(0, m.index).split(/\r?\n/).length;
    out.push({ name, file: rel, line });
    if (out.length >= 16) break;
  }
  return out;
}

function extractImports(content: string, ext: string): string[] {
  const out: string[] = [];
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte"].includes(ext)) {
    const re = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) if (m[1]) out.push(m[1]);
  } else if (ext === "rs") {
    const re = /\b(?:use\s+)?(crate|[a-z][a-z0-9_]*)::([a-z0-9_]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) if (m[1] && m[2]) out.push(`${m[1]}::${m[2]}`);
  } else if (ext === "py") {
    const re = /^(?:from\s+([.\w]+)\s+import|import\s+([\w.]+))/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const target = m[1] || m[2];
      if (target) out.push(target);
    }
  } else if (["c", "cc", "cpp", "h", "hpp"].includes(ext)) {
    const re = /^\s*#include\s+"([^"]+)"/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) if (m[1]) out.push(m[1]);
  }
  return out;
}

function extractIpcInvokes(content: string): string[] {
  const out = new Set<string>();
  const re = /\binvoke(?:<[^>]*>)?\(\s*["']([a-z0-9_]+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) if (m[1]) out.add(m[1]);
  return [...out];
}

function extractIpcHandlers(content: string, rel: string): WorkflowSymbolRef[] {
  const out: WorkflowSymbolRef[] = [];
  const re = /#\[tauri::command[^\]]*\][\s\S]{0,160}?(?:pub\s+)?(?:async\s+)?fn\s+([a-z0-9_]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (!m[1]) continue;
    const line = content.slice(0, m.index).split(/\r?\n/).length;
    out.push({ name: m[1], file: rel, line });
  }
  return out;
}

function normalizePosix(p: string): string {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function deriveModuleInfo(rel: string): { pkgRoot: string; nodeId: string; label: string; dir: string } {
  const parts = rel.split("/");
  if (parts.length === 1) return { pkgRoot: "root", nodeId: "mod:root", label: "Root", dir: "." };
  const srcIdx = parts.indexOf("src");
  if (srcIdx !== -1) {
    const pkgParts = parts.slice(0, srcIdx);
    const pkgRoot = pkgParts.length ? pkgParts.join("/") : "src";
    const afterSrc = parts.slice(srcIdx + 1);
    const shortPkg = pkgParts[pkgParts.length - 1] ?? "src";
    if (afterSrc.length <= 1) {
      return {
        pkgRoot,
        nodeId: `mod:${pkgRoot}/src`,
        label: prettifyLabel(shortPkg),
        dir: pkgRoot === "src" ? "src" : `${pkgRoot}/src`,
      };
    }
    const sub = afterSrc[0]!;
    const rawLabel = pkgParts.length > 1 || (pkgParts.length === 1 && pkgParts[0] !== "app") ? `${shortPkg} / ${sub}` : sub;
    const dir = pkgRoot === "src" ? `src/${sub}` : `${pkgRoot}/src/${sub}`;
    return { pkgRoot, nodeId: `mod:${dir}`, label: prettifyLabel(rawLabel), dir };
  }
  const dir = parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0]!;
  return { pkgRoot: parts[0]!, nodeId: `mod:${dir}`, label: prettifyLabel(dir.replaceAll("/", " / ")), dir };
}

function prettifyLabel(raw: string): string {
  return raw
    .split(" / ")
    .map((seg) => seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(" / ");
}

/** Pure graph builder from in-memory files — easy to unit test without Tauri. */
export function buildProjectWorkflow(
  projectName: string,
  files: AnalyzedFileInput[],
  readmeText = "",
  analysisMs = 0,
): WorkflowDocument {
  interface InternalNode extends WorkflowNode {
    pkgRoot: string;
    hasEntryPoint: boolean;
    summaries: string[];
    files: WorkflowFileRef[];
    exports: WorkflowSymbolRef[];
    ipcCommands: WorkflowSymbolRef[];
    bucket: number;
  }

  const nodesMap = new Map<string, InternalNode>();
  const fileIndex = new Map<string, { nodeId: string; pkgRoot: string; ext: string; name: string; rawImports: string[]; invokes: string[] }>();
  const ipcHandlerToNode = new Map<string, string>();
  const rustDirToNode = new Map<string, string>();
  const workspaceRustCrates = new Map<string, string>();
  const stack = new Set<string>();
  let totalLines = 0;

  // First pass: detect workspace crates & manifest stack
  for (const f of files) {
    const lower = f.rel.toLowerCase();
    if (lower.endsWith("cargo.toml")) {
      const name = f.content.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
      if (name) {
        const dir = f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : "";
        workspaceRustCrates.set(name.replaceAll("-", "_"), dir);
      }
    } else if (lower.endsWith("package.json")) {
      try {
        const pkg = JSON.parse(f.content) as { dependencies?: Record<string, string> };
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
          if (!dep.startsWith("@types/")) stack.add(dep.replace(/^@[^/]+\//, ""));
        }
      } catch {
        // ignore invalid json
      }
    }
  }

  for (const f of files) {
    const ext = extensionOf(f.rel);
    if (!CODE_EXTS.has(ext) || isTestPath(f.rel)) continue;
    const name = baseName(f.rel);
    const info = deriveModuleInfo(f.rel);
    const lines = f.content ? f.content.split(/\r?\n/).length : 0;
    totalLines += lines;

    let node = nodesMap.get(info.nodeId);
    if (!node) {
      node = {
        id: info.nodeId,
        pkgRoot: info.pkgRoot,
        layerId: "",
        label: info.label,
        description: "",
        dir: info.dir,
        hasEntryPoint: false,
        summaries: [],
        fileCount: 0,
        lineCount: 0,
        files: [],
        exports: [],
        ipcCommands: [],
        bucket: 0,
      };
      nodesMap.set(info.nodeId, node);
    }

    if (ENTRY_FILENAMES.has(name.toLowerCase())) node.hasEntryPoint = true;
    const doc = extractLeadingDoc(f.content, ext);
    if (doc && node.summaries.length < 3) node.summaries.push(doc);

    const exps = extractExports(f.content, ext, f.rel);
    for (const sym of exps) {
      if (node.exports.length < 16 && !node.exports.some((x) => x.name === sym.name)) {
        node.exports.push(sym);
      }
    }

    if (ext === "rs") {
      for (const cmd of extractIpcHandlers(f.content, f.rel)) {
        ipcHandlerToNode.set(cmd.name, info.nodeId);
        node.ipcCommands.push(cmd);
      }
      const base = name.replace(/\.rs$/i, "");
      const lastSeg = info.dir.split("/").pop();
      rustDirToNode.set(`${info.pkgRoot}::${base}`, info.nodeId);
      if (lastSeg && lastSeg !== "src") rustDirToNode.set(`${info.pkgRoot}::${lastSeg}`, info.nodeId);
    }

    node.files.push({ rel: f.rel, name, lines });
    node.fileCount = (node.fileCount ?? 0) + 1;
    node.lineCount = (node.lineCount ?? 0) + lines;

    fileIndex.set(f.rel, {
      nodeId: info.nodeId,
      pkgRoot: info.pkgRoot,
      ext,
      name,
      rawImports: extractImports(f.content, ext),
      invokes: ["ts", "tsx", "js", "jsx"].includes(ext) ? extractIpcInvokes(f.content) : [],
    });
  }

  // Resolve edges
  const edgeMap = new Map<string, WorkflowEdge>();
  function addEdge(from: string, to: string, kind: WorkflowEdge["kind"], sample?: string) {
    if (!from || !to || from === to || !nodesMap.has(from) || !nodesMap.has(to)) return;
    const key = `${from}->${to}`;
    let e = edgeMap.get(key);
    if (!e) {
      e = { from, to, weight: 0, kind, samples: [] };
      edgeMap.set(key, e);
    }
    e.weight++;
    if (kind === "ipc") e.kind = "ipc";
    if (sample && e.samples && e.samples.length < 5 && !e.samples.includes(sample)) {
      e.samples.push(sample);
    }
  }

  function resolveRelative(fromRel: string, spec: string): string | null {
    if (!spec.startsWith(".")) return null;
    const slash = fromRel.lastIndexOf("/");
    const baseDir = slash >= 0 ? fromRel.slice(0, slash) : "";
    const joined = normalizePosix(`${baseDir}/${spec.split("?")[0]}`);
    for (const suffix of ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".h", ".hpp", "/index.ts", "/index.tsx", "/index.js", "/__init__.py"]) {
      const hit = fileIndex.get(`${joined}${suffix}`);
      if (hit) return hit.nodeId;
    }
    return null;
  }

  for (const [rel, f] of fileIndex.entries()) {
    if (f.ext === "rs") {
      for (const imp of f.rawImports) {
        const [prefix, modName] = imp.split("::");
        if (prefix === "crate" && modName) {
          const target = rustDirToNode.get(`${f.pkgRoot}::${modName}`);
          if (target) addEdge(f.nodeId, target, "rust-mod", `${f.name} -> crate::${modName}`);
        } else if (prefix && modName && workspaceRustCrates.has(prefix)) {
          const targetPkg = workspaceRustCrates.get(prefix)!;
          const target =
            rustDirToNode.get(`${targetPkg}::${modName}`) ??
            (nodesMap.has(`mod:${targetPkg}/src`) ? `mod:${targetPkg}/src` : undefined);
          if (target) addEdge(f.nodeId, target, "rust-call", `${f.name} -> ${prefix}::${modName}`);
        }
      }
    } else if (f.ext === "py") {
      for (const spec of f.rawImports) {
        const relSpec = spec.startsWith(".") ? spec.replace(/^\.+/, "./").replaceAll(".", "/") : `./${spec.replaceAll(".", "/")}`;
        const target = resolveRelative(rel, relSpec);
        if (target) addEdge(f.nodeId, target, "import", `${f.name} -> ${spec}`);
      }
    } else {
      for (const spec of f.rawImports) {
        const target = resolveRelative(rel, spec);
        if (target) addEdge(f.nodeId, target, "import", `${f.name} -> ${spec}`);
      }
      for (const cmd of f.invokes) {
        const target = ipcHandlerToNode.get(cmd);
        if (target) addEdge(f.nodeId, target, "ipc", `invoke("${cmd}")`);
      }
    }
  }

  const nodes = [...nodesMap.values()];
  const edges = [...edgeMap.values()].sort((a, b) => b.weight - a.weight);

  // Algorithmic top-down layering
  const inDeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const outDeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const outAdj = new Map<string, WorkflowEdge[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    outAdj.get(e.from)?.push(e);
  }

  const pkgRoots = [...new Set(nodes.map((n) => n.pkgRoot))];
  const pkgEdges = new Map<string, Map<string, number>>(pkgRoots.map((p) => [p, new Map()]));
  for (const e of edges) {
    const a = nodesMap.get(e.from)?.pkgRoot;
    const b = nodesMap.get(e.to)?.pkgRoot;
    if (a && b && a !== b) {
      const m = pkgEdges.get(a)!;
      m.set(b, (m.get(b) ?? 0) + e.weight + (e.kind === "ipc" ? 100 : 0));
    }
  }
  const pkgDepth = new Map<string, number>(pkgRoots.map((p) => [p, 0]));
  for (let i = 0; i < pkgRoots.length; i++) {
    for (const [fromPkg, targets] of pkgEdges.entries()) {
      for (const [toPkg, fwd] of targets.entries()) {
        const rev = pkgEdges.get(toPkg)?.get(fromPkg) ?? 0;
        if (fwd > rev) pkgDepth.set(toPkg, Math.max(pkgDepth.get(toPkg) ?? 0, (pkgDepth.get(fromPkg) ?? 0) + 1));
      }
    }
  }

  for (const n of nodes) {
    n.files.sort((a, b) => b.lines - a.lines);
    n.file = n.files[0]?.rel;
    n.line = 1;
    n.description =
      n.summaries[0] ??
      `Contains ${n.fileCount ?? 0} files (${(n.lineCount ?? 0).toLocaleString()} lines), led by ${n.files
        .slice(0, 3)
        .map((x) => x.name)
        .join(", ")}.`;

    const ind = inDeg.get(n.id) ?? 0;
    const outd = outDeg.get(n.id) ?? 0;
    const pDepth = pkgDepth.get(n.pkgRoot) ?? 0;
    if (ind === 0 && outd === 0) {
      n.bucket = 999;
      continue;
    }
    const callsIpc = (outAdj.get(n.id) ?? []).some((e) => e.kind === "ipc");
    let subRank = 1;
    if (n.hasEntryPoint || (ind <= 1 && outd >= 1)) subRank = 0;
    else if (callsIpc && ind >= 3) subRank = 3;
    else if (outd === 0 || (ind >= 4 && ind >= outd * 1.4)) subRank = 2;
    n.bucket = pDepth * 10 + subRank;
  }

  const sortedBuckets = [...new Set(nodes.map((n) => n.bucket))].sort((a, b) => a - b);
  const layers: WorkflowLayer[] = [];
  sortedBuckets.forEach((bKey, idx) => {
    const group = nodes.filter((n) => n.bucket === bKey);
    const layerId = `layer_${idx}`;
    for (const n of group) n.layerId = layerId;

    const avgIn = group.reduce((s, n) => s + (inDeg.get(n.id) ?? 0), 0) / group.length;
    const avgOut = group.reduce((s, n) => s + (outDeg.get(n.id) ?? 0), 0) / group.length;
    const hasIpcOut = group.some((n) => (outAdj.get(n.id) ?? []).some((e) => e.kind === "ipc"));
    const hasIpcIn = group.some((n) => n.ipcCommands.length > 0);
    const topPkgs = [...new Set(group.map((n) => n.pkgRoot))].slice(0, 2).join(", ");
    const sample = [...group].sort((a, b) => (b.lineCount ?? 0) - (a.lineCount ?? 0)).slice(0, 4).map((n) => n.label).join(", ");

    let roleName: string;
    if (bKey === 999) roleName = "Standalone Modules";
    else if (hasIpcOut && group.length <= 3) roleName = "Cross-Boundary Bridge";
    else if (hasIpcIn) roleName = `Boundary Receivers (${topPkgs})`;
    else if (idx === 0) roleName = "Entry Points & Top-Level Modules";
    else if (avgOut < 1.5 && avgIn > 0) roleName = `Core & Leaf Services (${topPkgs})`;
    else if (avgIn > avgOut * 1.3) roleName = "Shared Foundations & State";
    else roleName = `Modules (${topPkgs})`;

    layers.push({
      id: layerId,
      title: `${idx + 1}. ${roleName}`,
      subtitle: `${group.length} ${group.length === 1 ? "module" : "modules"} · ${sample}`,
      color: LAYER_COLORS[idx % LAYER_COLORS.length]!,
    });
  });

  // Auto-trace top flows
  const layerOrder = new Map(layers.map((l, i) => [l.id, i]));
  const starters = nodes
    .filter((n) => (layerOrder.get(n.layerId) ?? 99) <= 1 && (outAdj.get(n.id)?.length ?? 0) >= 2)
    .sort((a, b) => (outDeg.get(b.id) ?? 0) * 100 + (b.lineCount ?? 0) / 100 - ((outDeg.get(a.id) ?? 0) * 100 + (a.lineCount ?? 0) / 100));

  const flows: WorkflowFlow[] = [];
  const usedSecond = new Set<string>();
  for (const start of starters) {
    if (flows.length >= 6) break;
    const pathNodes = [start.id];
    const pathEdges: WorkflowEdge[] = [];
    const visited = new Set([start.id]);
    let cur = start.id;
    for (let step = 0; step < 5; step++) {
      const curRank = layerOrder.get(nodesMap.get(cur)!.layerId) ?? 0;
      const candidates = (outAdj.get(cur) ?? []).filter((e) => !visited.has(e.to));
      if (!candidates.length) break;
      candidates.sort((a, b) => {
        const fA = (layerOrder.get(nodesMap.get(a.to)!.layerId) ?? 0) > curRank ? 1 : 0;
        const fB = (layerOrder.get(nodesMap.get(b.to)!.layerId) ?? 0) > curRank ? 1 : 0;
        if (fA !== fB) return fB - fA;
        const iA = a.kind === "ipc" ? 1 : 0;
        const iB = b.kind === "ipc" ? 1 : 0;
        if (iA !== iB) return iB - iA;
        const nA = step === 0 && !usedSecond.has(a.to) ? 1 : 0;
        const nB = step === 0 && !usedSecond.has(b.to) ? 1 : 0;
        if (nA !== nB) return nB - nA;
        return b.weight - a.weight;
      });
      const best = candidates[0]!;
      if ((layerOrder.get(nodesMap.get(best.to)!.layerId) ?? 0) < curRank && pathNodes.length >= 3) break;
      if (step === 0) usedSecond.add(best.to);
      visited.add(best.to);
      pathNodes.push(best.to);
      pathEdges.push(best);
      cur = best.to;
    }
    if (pathNodes.length >= 3) {
      flows.push({
        id: `flow:${start.id}`,
        name: start.label,
        tagline: `Auto-traced: ${pathNodes.map((id) => nodesMap.get(id)!.label).join(" → ")}`,
        steps: pathNodes.map((nid, idx) => {
          const edgeOut = pathEdges[idx];
          const n = nodesMap.get(nid)!;
          const note = edgeOut
            ? `${edgeOut.kind === "ipc" ? "Calls IPC" : "Imports"} → ${nodesMap.get(edgeOut.to)!.label} (${edgeOut.weight} refs)`
            : n.description;
          return { nodeId: nid, note };
        }),
      });
    }
  }

  let readmeIntro = "";
  if (readmeText) {
    for (const block of readmeText.split(/\r?\n\s*\r?\n/)) {
      let text = block
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
      let prev: string;
      do {
        prev = text;
        text = text.replace(/<[^>]*>/g, "");
      } while (text !== prev);
      const clean = text.replace(/[<>`*_#]/g, "").replace(/\s+/g, " ").trim();
      if (clean.length >= 45 && !clean.startsWith("|")) {
        readmeIntro = clean.slice(0, 260);
        break;
      }
    }
  }

  const totalIpc = nodes.reduce((s, n) => s + n.ipcCommands.length, 0);
  const cleanNodes: WorkflowNode[] = nodes.map(
    ({ pkgRoot: _p, hasEntryPoint: _h, summaries: _s, bucket: _b, ...rest }) => rest,
  );

  return {
    schemaVersion: 1,
    kind: "atlas",
    name: `${projectName} Atlas`,
    description:
      readmeIntro ||
      `Automatically mapped ${fileIndex.size} files into ${cleanNodes.length} modules across ${layers.length} layers (${edges.length} links).`,
    generatedAt: new Date().toISOString(),
    stack: [...stack].slice(0, 10),
    stats: {
      sourceFiles: fileIndex.size,
      totalLines,
      ipcCommands: totalIpc,
      analysisMs,
    },
    layers,
    nodes: cleanNodes,
    edges,
    flows,
  };
}

/** Scans the currently open project folder via Marrow's Rust host. */
export async function analyzeOpenProject(root: string): Promise<WorkflowDocument> {
  const started = Date.now();
  const [rawPaths] = await host.searchFiles(
    ++nextSearchId,
    {
      folder: root,
      includes: [],
      excludes: ["**/node_modules/**", "**/target/**", "**/dist/**", "**/.git/**", "**/build/**"],
      useIgnoreFiles: true,
      followLinks: false,
    },
    "",
    1200,
  );

  const interesting = rawPaths.filter((abs) => {
    const rel = relativeTo(abs, root).replaceAll("\\", "/");
    const lower = rel.toLowerCase();
    if (lower === "readme.md" || lower.endsWith("package.json") || lower.endsWith("cargo.toml")) return true;
    const ext = extensionOf(rel);
    return CODE_EXTS.has(ext) && !isTestPath(rel);
  });

  const limited = interesting.slice(0, 600);
  const inputs: AnalyzedFileInput[] = [];
  let readmeText = "";

  const BATCH = 24;
  for (let i = 0; i < limited.length; i += BATCH) {
    const chunk = limited.slice(i, i + BATCH);
    const results = await Promise.all(
      chunk.map(async (abs) => {
        try {
          const bytes = await host.read(abs);
          if (bytes.byteLength > 256 * 1024) return null; // skip huge generated files
          const rel = relativeTo(abs, root).replaceAll("\\", "/");
          return { rel, content: decoder.decode(bytes) };
        } catch {
          return null;
        }
      }),
    );
    for (const item of results) {
      if (!item) continue;
      if (item.rel.toLowerCase() === "readme.md") readmeText = item.content;
      else inputs.push(item);
    }
  }

  return buildProjectWorkflow(baseName(root), inputs, readmeText, Date.now() - started);
}

/** Finds all `*.workflow.json` files inside the open project. */
export async function findWorkflowFiles(root: string): Promise<string[]> {
  const [paths] = await host.searchFiles(
    ++nextSearchId,
    {
      folder: root,
      includes: ["**/*.workflow.json"],
      excludes: ["**/node_modules/**", "**/target/**", "**/dist/**", "**/.git/**"],
      useIgnoreFiles: true,
      followLinks: false,
    },
    "workflow.json",
    200,
  );
  return paths.filter((p) => p.toLowerCase().endsWith(".workflow.json")).sort();
}

export async function saveWorkflowFile(absPath: string, doc: WorkflowDocument): Promise<void> {
  const bytes = new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`);
  await host.write(absPath, bytes, { create: true, overwrite: true });
}

export function resolveProjectFile(root: string, relOrAbs: string): string {
  if (/^[A-Za-z]:[\\/]/.test(relOrAbs) || relOrAbs.startsWith("/")) return relOrAbs;
  return join(root, relOrAbs);
}
