/** How far the project's index is, on the page for models. */
import { useEffect, useState } from "react";

import { agentHost, type IndexStatus } from "../host/agents";
import { useAgents } from "./store";

const REFRESH_MS = 2000;

export function describeIndex({ files, symbols, waiting }: IndexStatus): string {
  const read = `${files.toLocaleString()} files, ${symbols.toLocaleString()} symbols`;
  return waiting > 0 ? `${read}, ${waiting.toLocaleString()} files to read` : read;
}

export function describeMeaning(meaning: IndexStatus["meaning"]): string {
  if (!meaning) return "Search by meaning is off";
  if (meaning.problem) return `Search by meaning: ${meaning.problem}`;
  const read = `Search by meaning: ${meaning.pieces.toLocaleString()} pieces`;
  if (meaning.isFull) return `${read}. The project has more than fits`;
  return meaning.waiting > 0 ? `${read}, ${meaning.waiting.toLocaleString()} files to read` : read;
}

export function IndexPart() {
  const isOn = useAgents((state) => state.isOn);
  const [status, setStatus] = useState<IndexStatus>();
  useEffect(() => {
    if (!isOn) return;
    let isCurrent = true;
    const look = () =>
      void agentHost.indexStatus().then(
        (now) => isCurrent && setStatus(now),
        () => isCurrent && setStatus(undefined),
      );
    look();
    const again = setInterval(look, REFRESH_MS);
    return () => {
      isCurrent = false;
      clearInterval(again);
    };
  }, [isOn]);
  if (!isOn || !status) return null;
  return (
    <section id="ai-index" aria-label="Index">
      <h2 className="mb-1.5 text-base font-semibold">Index</h2>
      <p className="tabular-nums">{describeIndex(status)}</p>
      <p className={status.meaning?.problem ? "text-critical" : "text-secondary"}>
        {describeMeaning(status.meaning)}
      </p>
    </section>
  );
}
