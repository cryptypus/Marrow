import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";

import { host, messageOf } from "../host/bridge";
import { useViewer } from "./active";
import { byteRow, PART, partCount, ROW } from "./bytes";
import { sizeLabel } from "./file";
import { Pages } from "./Pages";
import { Failure, Toolbar, type ViewProps } from "./Viewer";

const CHUNK = 64 * 1024;
const KEPT = 32;

/** Any file at all, byte by byte. Only what can be seen is read. */
export function BytesView({ group, file }: ViewProps) {
  const area = useRef<HTMLDivElement>(null);
  const [part, setPart] = useState(0);
  const [chunks, setChunks] = useState<ReadonlyMap<number, Uint8Array>>(new Map());
  const [problem, setProblem] = useState<string>();
  const asked = useRef(new Set<number>());
  const parts = partCount(file.size);
  const start = part * PART;
  const length = Math.min(PART, file.size - start);
  const rows = useVirtualizer({
    count: Math.ceil(length / ROW),
    getScrollElement: () => area.current,
    estimateSize: () => 20,
    overscan: 10,
  });
  const visible = rows.getVirtualItems();
  const first = Math.floor((start + (visible[0]?.index ?? 0) * ROW) / CHUNK);
  const last = Math.floor((start + (visible.at(-1)?.index ?? 0) * ROW) / CHUNK);

  useEffect(() => {
    if (file.size === 0) return;
    for (let chunk = first; chunk <= last; chunk += 1) {
      if (asked.current.has(chunk)) continue;
      asked.current.add(chunk);
      host.readPart(file.path, chunk * CHUNK, CHUNK).then(
        (bytes) =>
          setChunks((before) => {
            const kept = [...before].slice(-KEPT);
            const next = new Map([...kept, [chunk, bytes] as const]);
            asked.current = new Set([...next.keys(), ...pending(asked.current, before)]);
            return next;
          }),
        (error: unknown) => setProblem(messageOf(error)),
      );
    }
  }, [file, first, last]);

  const goTo = (page: number) => {
    setPart(page - 1);
    area.current?.scrollTo({ top: 0 });
  };
  useViewer(
    group,
    [sizeLabel(file.size)],
    parts > 1 ? { goTo } : {},
    parts > 1 ? { page: part + 1, pages: parts } : undefined,
  );

  if (problem !== undefined) return <Failure>{problem}</Failure>;
  if (file.size === 0) return <Failure>This file is empty.</Failure>;
  const digits = Math.max(8, file.size.toString(16).length);
  return (
    <>
      {parts > 1 && (
        <Toolbar>
          <Pages page={part + 1} pages={parts} name="part" />
        </Toolbar>
      )}
      <div ref={area} data-scroll className="min-h-0 flex-1 overflow-auto py-2">
        <div
          className="data relative w-max min-w-full whitespace-pre select-text"
          style={{ height: rows.getTotalSize() }}
        >
          {visible.map(({ index, start: top }) => {
            const position = start + index * ROW;
            const chunk = chunks.get(Math.floor(position / CHUNK));
            const from = position % CHUNK;
            const row = byteRow(
              chunk?.subarray(from, from + ROW) ?? new Uint8Array(),
              position,
              digits,
            );
            return (
              <div
                key={index}
                className="absolute top-0 left-0 flex h-5 items-center gap-6 px-6"
                style={{ transform: `translateY(${top}px)` }}
              >
                <span className="text-secondary select-none">{row.address}</span>
                <span>{row.bytes}</span>
                <span className="text-secondary">{row.text}</span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** Chunks that were asked for and have not arrived. */
const pending = (asked: Set<number>, arrived: ReadonlyMap<number, unknown>) =>
  [...asked].filter((chunk) => !arrived.has(chunk));
