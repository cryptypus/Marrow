/** The file behind a viewer: its size, and an address that is new whenever the file is. */
import { useEffect, useState } from "react";

import { host, messageOf } from "../host/bridge";
import { isInside } from "../utils/paths";

export interface ViewedFile {
  path: string;
  size: number;
  /** Differs once the file has changed. */
  version: string;
}

const listeners = new Set<(paths: string[]) => void>();

/** Call with files that changed on the disk. */
export function viewedFilesChanged(paths: string[]) {
  for (const listener of listeners) listener(paths);
}

export function useViewedFile(path: string): { file?: ViewedFile; problem?: string } {
  const [state, setState] = useState<{ file?: ViewedFile; problem?: string }>({});
  useEffect(() => {
    let current = true;
    const read = async () => {
      try {
        const { size, mtime } = await host.stat(path);
        const version = `${mtime}-${size}`;
        if (!current) return;
        setState((before) =>
          before.file?.path === path && before.file.version === version
            ? before
            : { file: { path, size, version } },
        );
      } catch (error) {
        if (current) setState({ problem: messageOf(error) });
      }
    };
    const listener = (paths: string[]) => {
      if (paths.some((changed) => isInside(path, changed))) void read();
    };
    listeners.add(listener);
    void read();
    return () => {
      current = false;
      listeners.delete(listener);
    };
  }, [path]);
  return state;
}

/** Loads something from a file, again whenever the file changes. */
export function useLoaded<T>(
  file: ViewedFile,
  load: (file: ViewedFile) => Promise<T>,
): { value?: T; problem?: string } {
  const [state, setState] = useState<{ value?: T; problem?: string }>({});
  useEffect(() => {
    let current = true;
    load(file).then(
      (value) => current && setState({ value }),
      (error: unknown) => current && setState({ problem: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [file, load]);
  return state;
}

export const addressOf = ({ path, version }: ViewedFile) => host.addressOf(path, version);

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1023.95 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unit]}`;
}

/** `1:05`, or `1:01:05` from an hour on. */
export function timeLabel(seconds: number): string {
  const whole = Math.round(seconds);
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(whole % 60)}`
    : `${minutes}:${two(whole % 60)}`;
}
