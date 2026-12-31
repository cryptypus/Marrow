import { useEffect } from "react";

import { host } from "../host/bridge";
import { useViewer } from "./active";
import { sizeLabel, useLoaded, type ViewedFile } from "./file";
import { Failure, type ViewProps } from "./Viewer";

const SAMPLE = "The quick brown fox jumps over the lazy dog";
const SETS = [
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789",
  "ÄÅÆÇÉÑÖØÜß àáâãäåæçèéêëìíîïñòóôõöøùúûü",
  "!?&@#%$€£ .,:; “” ‘’ «» ()[]{} +−×÷=<> /\\|_-–—",
];

async function load(file: ViewedFile): Promise<FontFace> {
  const bytes = await host.read(file.path);
  const face = new FontFace(`viewed ${file.path} ${file.version}`, bytes.slice().buffer);
  return face.load().catch(() => {
    throw new Error("This font is damaged or in an unknown format.");
  });
}

/** A font, as a sentence in several sizes and its most used characters. */
export function FontView({ group, file }: ViewProps) {
  const { value: face, problem } = useLoaded(file, load);
  useEffect(() => {
    if (!face) return;
    document.fonts.add(face);
    return () => void document.fonts.delete(face);
  }, [face]);
  useViewer(group, [sizeLabel(file.size)]);
  if (problem !== undefined) return <Failure bytes>{problem}</Failure>;
  if (!face) return null;
  return (
    <div
      data-scroll
      className="min-h-0 flex-1 space-y-5 overflow-auto p-6 select-text"
      style={{ fontFamily: JSON.stringify(face.family.replaceAll(/^["']|["']$/g, "")) }}
    >
      {[48, 32, 24, 18, 14].map((size) => (
        <p key={size} style={{ fontSize: size, lineHeight: 1.3 }}>
          {SAMPLE}
        </p>
      ))}
      <div className="space-y-2 border-t border-border pt-5 text-2xl">
        {SETS.map((set) => (
          <p key={set} className="wrap-anywhere">
            {set}
          </p>
        ))}
      </div>
    </div>
  );
}
