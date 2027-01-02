import { expect, it } from "vitest";
import type { CallHierarchyItem } from "vscode-languageserver-protocol";
import { loadCalls } from "../../src/languages/calls";

const range = { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } };
const item: CallHierarchyItem = {
  name: "handle",
  uri: "file:///project/handler.ts",
  kind: 12,
  range,
  selectionRange: range,
};

it("preserves the server item and distinguishes a failed direction from an empty one", async () => {
  const methods: string[] = [];
  const graph = await loadCalls(
    {
      request: <T>(method: string, params: unknown): Promise<T> => {
        methods.push(method);
        if (method === "textDocument/prepareCallHierarchy") return Promise.resolve([item] as T);
        expect(params).toEqual({ item });
        if (method === "callHierarchy/incomingCalls")
          return Promise.reject(new Error("not available"));
        return Promise.resolve([] as T);
      },
    },
    (uri) => new URL(uri).pathname,
    "/project",
    { path: "/project/handler.ts", line: 5, column: 3 },
    item.uri,
    new AbortController().signal,
  );
  expect(methods).toEqual([
    "textDocument/prepareCallHierarchy",
    "callHierarchy/incomingCalls",
    "callHierarchy/outgoingCalls",
  ]);
  expect(graph).toMatchObject({
    center: { name: "handle", line: 5, column: 3 },
    incoming: undefined,
    outgoing: [],
  });
});

it("opens incoming and outgoing sites in their caller files", async () => {
  const neighbor = { ...item, name: "neighbor", uri: "file:///project/neighbor.ts" };
  const second = { start: { line: 8, character: 6 }, end: { line: 8, character: 10 } };
  const graph = await loadCalls(
    {
      request: <T>(method: string): Promise<T> => {
        if (method === "textDocument/prepareCallHierarchy") return Promise.resolve([item] as T);
        if (method === "callHierarchy/incomingCalls") {
          return Promise.resolve([
            { from: neighbor, fromRanges: [second, range] },
            { from: neighbor, fromRanges: [range] },
          ] as T);
        }
        return Promise.resolve([{ to: neighbor, fromRanges: [range] }] as T);
      },
    },
    (uri) => new URL(uri).pathname,
    "/project",
    { path: "/project/handler.ts", line: 5, column: 3 },
    item.uri,
    new AbortController().signal,
  );
  expect(graph.incoming?.[0]?.sites).toEqual([
    { path: "/project/neighbor.ts", line: 5, column: 3 },
    { path: "/project/neighbor.ts", line: 9, column: 7 },
  ]);
  expect(graph.outgoing?.[0]?.sites).toEqual([{ path: "/project/handler.ts", line: 5, column: 3 }]);
});
