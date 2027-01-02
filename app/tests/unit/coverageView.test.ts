import { expect, it, vi } from "vitest";

import type { CodeEditor } from "../../src/editors/active";
import { attachCoverage, loadCoverage, useCoverage } from "../../src/testing/coverageView";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "/work/lcov.info" }));
vi.mock("../../src/stores/project", () => ({ projectRoot: () => "/work" }));
vi.mock("../../src/host/bridge", () => ({
  host: {
    read: async () => new TextEncoder().encode("SF:src/a.ts\nDA:1,1\nDA:2,0\nDA:99,0"),
  },
}));
vi.mock("../../src/documents/documents", () => ({
  documentOf: (model: unknown) => model,
}));
vi.mock("../../src/editors/monaco", () => ({
  monaco: {
    Range: class {
      constructor(public startLineNumber: number) {}
    },
  },
}));

it("marks only missed lines in the current file and clears on switch and removal", async () => {
  const marks = { set: vi.fn<(items: unknown[]) => void>(), clear: vi.fn<() => void>() };
  const model = { input: { type: "file", path: "/work/src/a.ts" }, getLineCount: () => 4 };
  let redraw = () => {};
  const detach = attachCoverage({
    createDecorationsCollection: () => marks,
    getModel: () => model,
    onDidChangeModel: (draw: () => void) => {
      redraw = draw;
      return { dispose: vi.fn<() => void>() };
    },
  } as unknown as CodeEditor);
  await loadCoverage();
  expect(marks.set).toHaveBeenCalledWith([
    expect.objectContaining({ range: expect.objectContaining({ startLineNumber: 2 }) }),
  ]);
  marks.clear.mockClear();
  model.input.path = "/work/src/b.ts";
  redraw();
  expect(marks.clear).toHaveBeenCalledOnce();
  model.input.path = "/work/src/a.ts";
  redraw();
  useCoverage.setState({ report: null });
  expect(marks.clear).toHaveBeenCalledTimes(2);
  detach();
});
