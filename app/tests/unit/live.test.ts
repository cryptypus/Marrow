import * as Y from "yjs";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Binding as LiveBinding } from "../../src/live/binding";
import { originOf } from "../../src/live/history";
import { initialsOf } from "../../src/live/people";

type Monaco = typeof import("../../src/editors/monaco");
let monaco: Monaco["monaco"];
let Binding: typeof LiveBinding;

beforeAll(async () => {
  // What Monaco needs of a browser that jsdom does not have.
  window.matchMedia ??= () =>
    ({ matches: false, addEventListener() {}, removeEventListener() {} }) as never;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  ({ monaco } = await import("../../src/editors/monaco"));
  ({ Binding } = await import("../../src/live/binding"));
}, 60_000);

/** Numbers that only look random, so that a failure can be run again. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7f_ff_ff_ff;
    return (state >> 8) % below;
  };
}

function shared(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  doc.getText("content").insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

/** People with the same file, and what each has still to hear from the others. */
function people(count: number, text: string) {
  const state = shared(text);
  const all = Array.from({ length: count }, () => {
    const waiting: Uint8Array[] = [];
    const model = monaco.editor.createModel(text, "plaintext");
    const binding = new Binding("1", "1", state, (update) => {
      for (const other of all) if (other.binding !== binding) other.waiting.push(update);
    });
    return { binding, model, waiting };
  });
  for (const { binding, model } of all) binding.bind(model, true);
  return all;
}
const hear = ({ binding, waiting }: ReturnType<typeof people>[number], count = waiting.length) => {
  for (const update of waiting.splice(0, count)) binding.receive(update);
};

describe("shared text", () => {
  it("is the same for everyone after any order of edits", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = numbers(seed);
      const all = people(4, "one\ntwo\n\nthree 🌱\nfour\n");
      for (let step = 0; step < 60; step += 1) {
        const one = all[next(all.length)]!;
        const length = one.model.getValueLength();
        const kind = next(10);
        if (kind < 5) {
          const [from, size] = [next(length + 1), next(4)];
          const range = monaco.Range.fromPositions(
            one.model.getPositionAt(from),
            one.model.getPositionAt(from + size),
          );
          const added = ["a", "bc", "\n", "", "é\r\nf"][next(5)]!;
          one.model.pushEditOperations(null, [{ range, text: added }], () => null);
        } else if (kind === 5) void one.model.undo();
        else if (kind === 6) void one.model.redo();
        else hear(one, next(one.waiting.length + 1));
        expect(one.model.getValue()).toBe(one.binding.text.toString());
      }
      for (const one of all) hear(one);
      const texts = new Set(all.map(({ model }) => model.getValue()));
      expect(texts.size, `seed ${seed}`).toBe(1);
      for (const { binding, model } of all) {
        binding.destroy();
        model.dispose();
      }
    }
  });

  it("keeps the cursors of five people at the same letters for everyone", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = numbers(seed);
      // Every letter is there only once, so each can be found again.
      let letter = 0x4e_00;
      const fresh = () => String.fromCodePoint((letter += 1));
      const all = people(5, `${Array.from({ length: 30 }, fresh).join("")}\n`);
      const cursors: { position: Uint8Array; after: string }[] = [];
      for (let step = 0; step < 80; step += 1) {
        const one = all[next(all.length)]!;
        const length = one.model.getValueLength() - 1;
        const from = next(length);
        const kind = next(8);
        if (kind < 4) {
          const range = monaco.Range.fromPositions(
            one.model.getPositionAt(from),
            one.model.getPositionAt(Math.min(from + next(3), length)),
          );
          one.model.pushEditOperations(null, [{ range, text: fresh() }], () => null);
        } else if (kind < 6) {
          const position = one.binding.position(from);
          cursors.push({ position, after: one.model.getValue()[from]! });
        } else hear(one, next(one.waiting.length + 1));
        // Nobody sees a cursor at another letter than its owner did, however late edits come.
        for (const { position, after } of cursors) {
          const there = one.model.getValue().indexOf(after);
          const seen = there === -1 ? there : one.binding.offsetOf(position);
          expect(seen, `seed ${seed}`).toBe(there);
        }
      }
      for (const one of all) hear(one);
      for (const { position } of cursors) {
        const places = new Set(all.map(({ binding }) => binding.offsetOf(position)));
        expect(places.size, `seed ${seed}`).toBe(1);
      }
      for (const { binding, model } of all) {
        binding.destroy();
        model.dispose();
      }
    }
  });

  it("takes back only what was typed here", () => {
    const [ana, ben] = people(2, "one two\n") as [never, never] as ReturnType<typeof people>;
    const type = (who: typeof ana, column: number, text: string) =>
      who!.model.pushEditOperations(
        null,
        [{ range: new monaco.Range(1, column, 1, column), text }],
        () => null,
      );
    type(ana, 1, "ana ");
    hear(ben!);
    type(ben, 12, " ben");
    hear(ana!);
    expect(ana!.model.getValue()).toBe("ana one two ben\n");
    void ana!.model.undo();
    hear(ben!);
    expect(ben!.model.getValue()).toBe("one two ben\n");
    void ana!.model.redo();
    expect(ana!.model.getValue()).toBe("ana one two ben\n");
  });

  it("leaves my cursor and selections at their text when others type before them", () => {
    const [ana, ben] = people(2, "one\ntwo\nthree\n");
    const element = document.createElement("div");
    document.body.append(element);
    const editor = monaco.editor.create(element, {
      model: ana!.model,
      dimension: { width: 400, height: 300 },
    });
    editor.setSelection(new monaco.Selection(2, 1, 2, 4));
    const insert = (line: number, text: string) =>
      ben!.model.pushEditOperations(
        null,
        [{ range: new monaco.Range(line, 1, line, 1), text }],
        () => null,
      );
    insert(1, "new\n");
    insert(1, "a");
    insert(5, "b\n");
    hear(ana!);
    const selection = editor.getSelection()!;
    expect(ana!.model.getValueInRange(selection)).toBe("two");
    expect(selection.startLineNumber).toBe(3);
    const place = ana!.binding.position(ana!.model.getOffsetAt({ lineNumber: 3, column: 2 }));
    insert(1, "again\n");
    hear(ana!);
    expect(ana!.model.getPositionAt(ana!.binding.offsetOf(place)!)).toMatchObject({
      lineNumber: 4,
      column: 2,
    });
    // It came over the network and may be anything.
    expect(ana!.binding.offsetOf(new Uint8Array([9, 9, 9]))).toBeUndefined();
    editor.dispose();
  });
});

describe("people", () => {
  it("get letters from any name", () => {
    expect(initialsOf("Ana Ruiz")).toBe("AR");
    expect(initialsOf("ben")).toBe("BE");
    expect(initialsOf("sam-chen.dev")).toBe("SC");
    expect(initialsOf("🌱 x")).toBe("🌱X");
    expect(initialsOf("")).toBe("?");
  });
});

describe("an error after a merge", () => {
  it("is put down to whoever wrote its line", () => {
    const [mine, theirs] = ["a\nnew one\nb\n", "a\r\nb\r\ntheir line\r\n"];
    expect(originOf("new one", mine, theirs)).toBe("mine");
    expect(originOf("their line", mine, theirs)).toBe("theirs");
    expect(originOf("a", mine, theirs)).toBeUndefined();
    expect(originOf("new one", undefined, theirs)).toBeUndefined();
  });
});
