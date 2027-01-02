import { open } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

import { documentOf } from "../documents/documents";
import type { CodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { host } from "../host/bridge";
import { projectRoot } from "../stores/project";
import { pathKey } from "../utils/paths";
import { type CoverageSummary, coverageKey, parseLcov } from "./coverage";

interface Report {
  summary: CoverageSummary;
  missing: Map<string, Set<number>>;
}

export const useCoverage = create<{ report: Report | null }>(() => ({ report: null }));

export async function loadCoverage() {
  const root = projectRoot();
  if (!root) return;
  const path = await open({ title: "Open LCOV Report", defaultPath: root });
  if (!path) return;
  const summary = parseLcov(new TextDecoder().decode(await host.read(path)));
  if (!summary.linesFound) throw new Error("No executable lines found in this LCOV report.");
  const missing = new Map<string, Set<number>>();
  for (const file of summary.files) {
    const key = coverageKey(root, file.file);
    const lines = missing.get(key) ?? new Set<number>();
    for (const n of file.uncoveredLines) lines.add(n);
    missing.set(key, lines);
  }
  if (projectRoot() === root) useCoverage.setState({ report: { summary, missing } });
}

export function attachCoverage(editor: CodeEditor) {
  const marks = editor.createDecorationsCollection();
  const draw = () => {
    const model = editor.getModel();
    const input = model && documentOf(model)?.input;
    const lines =
      input?.type === "file" && useCoverage.getState().report?.missing.get(pathKey(input.path));
    if (!model || !lines) return marks.clear();
    marks.set(
      [...lines]
        .filter((n) => n <= model.getLineCount())
        .map((n) => ({
          range: new monaco.Range(n, 1, n, 1),
          options: { linesDecorationsClassName: "coverage-missed", description: "Uncovered line" },
        })),
    );
  };
  const unsubscribe = useCoverage.subscribe(draw);
  const models = editor.onDidChangeModel(draw);
  draw();
  return () => {
    models.dispose();
    unsubscribe();
    marks.clear();
  };
}
