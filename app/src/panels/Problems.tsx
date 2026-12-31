import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";

import { Tree, type TreeRow, useTreeSelection } from "../components/Tree";
import { pathOfUri } from "../documents/documents";
import { monaco } from "../editors/monaco";
import { menuFor } from "../menus/registry";
import { openFile, openInput } from "../stores/files";
import { useProject } from "../stores/project";
import { fileIcon } from "../utils/fileIcons";
import { baseName, parentOf, relativeTo } from "../utils/paths";
import { type Marker, useProblems } from "./markers";

const { MarkerSeverity } = monaco;

const icon = (severity: monaco.MarkerSeverity) =>
  severity === MarkerSeverity.Error
    ? { icon: CircleAlert, tint: "var(--critical)" }
    : severity === MarkerSeverity.Warning
      ? { icon: TriangleAlert, tint: "var(--medium)" }
      : { icon: Info, tint: "var(--low)" };

const codeOf = ({ code }: Marker) => (typeof code === "object" ? code.value : code);

export function Problems() {
  const files = useProblems((state) => state.files);
  const root = useProject((state) => state.root);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const selection = useTreeSelection();
  const { rows, byId } = useMemo(() => {
    const all: TreeRow[] = [];
    const found = new Map<string, Marker>();
    for (const { path, uri, markers } of files) {
      const id = uri.toString();
      const folder = relativeTo(parentOf(path), root);
      all.push({
        id,
        depth: 0,
        label: baseName(path),
        detail: folder === parentOf(path) ? "" : folder,
        icon: fileIcon(path),
        title: path,
        expanded: !closed.has(id),
        badge: String(markers.length),
      });
      if (closed.has(id)) continue;
      markers.forEach((marker, index) => {
        const row = `${id}#${index}`;
        found.set(row, marker);
        const code = codeOf(marker);
        const source = [marker.source, code && `(${code})`].filter(Boolean).join(" ");
        all.push({
          id: row,
          depth: 1,
          label: marker.message,
          detail: `${source} Line ${marker.startLineNumber}, column ${marker.startColumn}`.trim(),
          ...icon(marker.severity),
        });
      });
    }
    return { rows: all, byId: found };
  }, [files, closed, root]);

  if (rows.length === 0) {
    return <p className="px-5 pt-1 text-secondary">No problems are known in this project.</p>;
  }
  return (
    <Tree
      label="Problems"
      rows={rows}
      {...selection}
      onOpen={(row, keep) => {
        const marker = byId.get(row.id);
        if (!marker) return;
        const { resource } = marker;
        const options = { range: marker, preview: !keep, focus: true };
        const number = /^\/Untitled-(\d+)$/.exec(resource.path)?.[1];
        if (resource.scheme === "file") openFile(pathOfUri(resource), options);
        else if (number) openInput({ type: "untitled", number: Number(number) }, options);
      }}
      onToggle={({ id }) =>
        setClosed((old) =>
          old.has(id) ? new Set([...old].filter((one) => one !== id)) : new Set([...old, id]),
        )
      }
      menu={(row) => {
        const marker = row && byId.get(row.id);
        return marker?.resource.scheme === "file"
          ? menuFor("problem", {
              path: pathOfUri(marker.resource),
              line: marker.startLineNumber,
              message: marker.message,
              isError: marker.severity === MarkerSeverity.Error,
            })
          : [];
      }}
    />
  );
}
