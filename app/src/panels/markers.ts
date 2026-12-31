/** Errors and warnings of every file, from whoever finds them. */
import { create } from "zustand";

import { pathOfUri } from "../documents/documents";
import { monaco } from "../editors/monaco";

export type Marker = monaco.editor.IMarker;

interface ProblemsState {
  /** Errors first, then warnings, by file. */
  files: { path: string; uri: monaco.Uri; markers: Marker[] }[];
  errors: number;
  warnings: number;
}

export const useProblems = create<ProblemsState>()(() => ({ files: [], errors: 0, warnings: 0 }));

const { MarkerSeverity } = monaco;

function read() {
  const all = monaco.editor
    .getModelMarkers({})
    .filter(
      ({ severity, resource }) => severity > MarkerSeverity.Hint && resource.scheme !== "git",
    );
  const files = new Map<string, Marker[]>();
  for (const marker of all) {
    const key = marker.resource.toString();
    files.set(key, [...(files.get(key) ?? []), marker]);
  }
  useProblems.setState({
    files: [...files.values()].flatMap((markers) => {
      const [first] = markers;
      if (!first) return [];
      const uri = first.resource;
      const sorted = markers.toSorted(
        (a, b) =>
          b.severity - a.severity ||
          a.startLineNumber - b.startLineNumber ||
          a.startColumn - b.startColumn,
      );
      return [{ path: uri.scheme === "file" ? pathOfUri(uri) : uri.path, uri, markers: sorted }];
    }),
    errors: all.filter(({ severity }) => severity === MarkerSeverity.Error).length,
    warnings: all.filter(({ severity }) => severity === MarkerSeverity.Warning).length,
  });
}

export function watchProblems() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  monaco.editor.onDidChangeMarkers(() => {
    // Servers report file by file, so a whole project comes as a long burst.
    timer ??= setTimeout(() => {
      timer = undefined;
      read();
    }, 100);
  });
}
