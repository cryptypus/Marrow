import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { describeIndex, describeMeaning } from "../../src/agents/IndexPart";
import { hitItem, projectSymbolItem, useIndexItems } from "../../src/agents/indexSearch";
import * as servers from "../../src/languages/servers";
import { useProject } from "../../src/stores/project";

describe("the project's index", () => {
  it("shows where something is", () => {
    const symbol = projectSymbolItem(
      { name: "open", kind: "function", path: "src/a.rs", line: 7 },
      null,
    );
    expect(symbol).toMatchObject({ label: "open", detail: "src/a.rs:7" });
    const hit = hitItem({ path: "src/a.rs", line: 7, text: "fn open() {}" });
    expect(hit).toMatchObject({ label: "src/a.rs:7", detail: "fn open() {}" });
  });

  it("says how far it is, and never that plain search is by meaning", () => {
    const status = { files: 2, symbols: 5, waiting: 0, meaning: null };
    expect(describeIndex(status)).toBe("2 files, 5 symbols");
    expect(describeIndex({ ...status, waiting: 3 })).toBe("2 files, 5 symbols, 3 files to read");
    expect(describeMeaning(null)).toBe("Search by meaning is off");
    const meaning = { model: "m", pieces: 9, waiting: 0, isFull: false, problem: null };
    expect(describeMeaning(meaning)).toBe("Search by meaning: 9 pieces");
    expect(describeMeaning({ ...meaning, isFull: true })).toContain("more than fits");
    expect(describeMeaning({ ...meaning, problem: "No key" })).toContain("No key");
  });

  it("keeps the latest symbol results when a canceled server answers late", async () => {
    type Result = Awaited<ReturnType<typeof servers.searchWorkspaceSymbols>>;
    const pending = new Map<string, { signal: AbortSignal; finish: (result: Result) => void }>();
    vi.spyOn(servers, "searchWorkspaceSymbols").mockImplementation(
      (_root, query, signal) => new Promise((finish) => pending.set(query, { signal, finish })),
    );
    const { root } = useProject.getState();
    useProject.setState({ root: "/project" });
    const { result, rerender, unmount } = renderHook(
      ({ query }) => useIndexItems("symbols", query, false),
      { initialProps: { query: "old" } },
    );
    const answer = (name: string) => ({
      symbols: [{ name, path: "/project/main.ts", line: 1 }],
      providers: 1,
      failed: 0,
    });
    try {
      await waitFor(() => expect(pending.has("old")).toBe(true));
      rerender({ query: "new" });
      await waitFor(() => expect(pending.has("new")).toBe(true));
      expect(pending.get("old")?.signal.aborted).toBe(true);
      await act(async () => pending.get("new")?.finish(answer("new")));
      expect(result.current.items.map(({ label }) => label)).toEqual(["new"]);
      await act(async () => pending.get("old")?.finish(answer("old")));
      expect(result.current.items.map(({ label }) => label)).toEqual(["new"]);
    } finally {
      unmount();
      useProject.setState({ root });
    }
  });
});
