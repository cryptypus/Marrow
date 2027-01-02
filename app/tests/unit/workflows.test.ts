import { describe, expect, it } from "vitest";

import { usualView } from "../../src/viewers/kinds";
import { buildProjectWorkflow } from "../../src/workflows/analyze";
import {
  addWorkflowEdge,
  addWorkflowLayer,
  addWorkflowNode,
  createEmptyWorkflow,
  isWorkflowFile,
  parseWorkflowDocument,
  removeWorkflowEdge,
  removeWorkflowLayer,
  removeWorkflowNode,
  serializeWorkflowDocument,
  updateWorkflowLayer,
  updateWorkflowNode,
} from "../../src/workflows/model";

describe("Workflow files (.workflow.json)", () => {
  it("recognizes .workflow.json files and opens them in the workflow viewer", () => {
    expect(isWorkflowFile("project.workflow.json")).toBe(true);
    expect(isWorkflowFile("docs/FLOW.WORKFLOW.JSON")).toBe(true);
    expect(isWorkflowFile("package.json")).toBe(false);
    expect(usualView("C:/repo/architecture.workflow.json")).toBe("workflow");
    expect(usualView("C:/repo/package.json")).toBe("text");
  });

  it("creates, edits, serializes, and parses custom workflow documents", () => {
    let doc = createEmptyWorkflow("Release Flow");
    doc = addWorkflowLayer(doc, "3. Deploy");
    const added = addWorkflowNode(doc, {
      layerId: doc.layers[2]!.id,
      label: "Publish",
      description: "Publishes release artifacts",
      file: "scripts/release.ts",
      line: 42,
    });
    doc = added.doc;
    doc = updateWorkflowNode(doc, added.id, { label: "Publish Release", color: "var(--peer-0)" });
    doc = updateWorkflowLayer(doc, doc.layers[2]!.id, { tagColor: "var(--peer-1)" });
    doc = addWorkflowEdge(doc, "node_2", added.id, "triggers");
    expect(doc.edges.some((e) => e.from === "node_2" && e.to === added.id)).toBe(true);

    const roundTrip = parseWorkflowDocument(serializeWorkflowDocument(doc));
    expect(roundTrip.name).toBe("Release Flow");
    expect(roundTrip.layers).toHaveLength(3);
    expect(roundTrip.layers[2]?.tagColor).toBe("var(--peer-1)");
    expect(roundTrip.nodes.find((n) => n.id === added.id)?.color).toBe("var(--peer-0)");
    expect(roundTrip.nodes.find((n) => n.id === added.id)?.file).toBe("scripts/release.ts");
    expect(roundTrip.nodes.find((n) => n.id === added.id)?.line).toBe(42);

    const mergedLayer = removeWorkflowLayer(roundTrip, roundTrip.layers[2]!.id);
    expect(mergedLayer.layers).toHaveLength(2);
    expect(mergedLayer.nodes.find((n) => n.id === added.id)?.layerId).toBe(mergedLayer.layers[0]!.id);

    const unlinked = removeWorkflowEdge(roundTrip, "node_2", added.id);
    expect(unlinked.edges.some((e) => e.to === added.id)).toBe(false);

    const trimmed = removeWorkflowNode(unlinked, added.id);
    expect(trimmed.nodes.find((n) => n.id === added.id)).toBeUndefined();
  });

  it("rejects invalid workflow json", () => {
    expect(() => parseWorkflowDocument("{}")).toThrow("schemaVersion");
    expect(() => parseWorkflowDocument('{"schemaVersion":1}')).toThrow("missing");
  });
});

describe("Automatic Project Atlas analyzer", () => {
  it("extracts modules, imports, IPC commands, symbols, and layers generically", () => {
    const doc = buildProjectWorkflow(
      "DemoApp",
      [
        {
          rel: "app/src/main.tsx",
          content: 'import { App } from "./ui/App";\nexport function boot() { return App; }\n',
        },
        {
          rel: "app/src/ui/App.tsx",
          content: '/** Main UI view */\nimport { fetchItems } from "../bridge/api";\nexport function App() { return fetchItems(); }\n',
        },
        {
          rel: "app/src/bridge/api.ts",
          content: 'import { invoke } from "@tauri-apps/api/core";\nexport function fetchItems() { return invoke("get_items"); }\n',
        },
        {
          rel: "app/src-tauri/src/commands.rs",
          content: '#[tauri::command]\npub fn get_items() -> Vec<String> { vec![] }\n',
        },
      ],
      "# DemoApp\n\nA fast desktop demo app built with React and Rust for testing.",
      12,
    );

    expect(doc.kind).toBe("atlas");
    expect(doc.name).toBe("DemoApp Atlas");
    expect(doc.layers.length).toBeGreaterThanOrEqual(2);
    expect(doc.nodes.length).toBe(4);
    expect(doc.edges.some((e) => e.kind === "ipc")).toBe(true);
    expect(doc.stats?.ipcCommands).toBe(1);
    const uiNode = doc.nodes.find((n) => n.dir === "app/src/ui");
    expect(uiNode?.exports?.some((s) => s.name === "App" && s.line === 3)).toBe(true);
  });
});
