/** What Git, language servers and Marrow itself have to say, for the Output panel. */
import { create } from "zustand";

const LIMIT = 2_000;

interface OutputState {
  channels: Record<string, string[]>;
  shown: string;
}

export const useOutput = create<OutputState>()(() => ({
  channels: { Marrow: [] },
  shown: "Marrow",
}));

export function log(channel: string, text: string) {
  const lines = text.trimEnd().split("\n");
  useOutput.setState(({ channels }) => ({
    channels: { ...channels, [channel]: [...(channels[channel] ?? []), ...lines].slice(-LIMIT) },
  }));
}
