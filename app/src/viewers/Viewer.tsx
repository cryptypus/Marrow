import { lazy, type ReactNode, Suspense, useEffect, useRef } from "react";

import { runCommand } from "../commands/registry";
import { documentId } from "../documents/documents";
import { Breadcrumbs } from "../editors/Breadcrumbs";
import { takeFocus } from "../stores/files";
import { useSettings } from "../stores/settings";
import { BytesView } from "./BytesView";
import { useViewedFile, type ViewedFile } from "./file";
import { FontView } from "./FontView";
import { ImageView } from "./ImageView";
import { VIEW_NAMES, type ViewKind } from "./kinds";
import { MarkdownView } from "./MarkdownView";
import { MediaView } from "./MediaView";

const PdfView = lazy(() => import("./PdfView"));
const WorkflowEditor = lazy(() => import("../workflows/WorkflowEditor"));

export interface ViewProps {
  group: string;
  file: ViewedFile;
}

interface ViewerProps {
  group: string;
  path: string;
  kind: Exclude<ViewKind, "text">;
}

/** Shows a file that is not edited as text. */
export function Viewer({ group, path, kind }: ViewerProps) {
  const element = useRef<HTMLDivElement>(null);
  const breadcrumbs = useSettings((state) => state.values["breadcrumbs.enabled"]);
  const { file, problem } = useViewedFile(path);
  const id = documentId(path);
  useEffect(() => {
    if (takeFocus(id)) element.current?.focus();
  }, [id]);
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- keys scroll it
    <div
      ref={element}
      data-viewer={kind}
      role="group"
      aria-label={VIEW_NAMES[kind]}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey) return;
        const area = event.currentTarget.querySelector("[data-scroll]");
        const by = area && scrollFor(event.key, area);
        if (!by) return;
        event.preventDefault();
        area.scrollBy(...by);
      }}
      // As for code, the line on the active tab shows where the keys go.
      className="flex h-full min-h-0 flex-col bg-editor outline-none"
    >
      {breadcrumbs && <Breadcrumbs path={path} id={id} />}
      {problem !== undefined && <Failure>{problem}</Failure>}
      {file && (
        <Suspense fallback={null}>
          <Content kind={kind} group={group} file={file} />
        </Suspense>
      )}
    </div>
  );
}

function Content({ kind, ...props }: ViewProps & { kind: ViewerProps["kind"] }) {
  switch (kind) {
    case "image":
      return <ImageView {...props} />;
    case "markdown":
      return <MarkdownView {...props} />;
    case "workflow":
      return <WorkflowEditor key={props.file.version} path={props.file.path} />;
    case "video":
    case "audio":
      return <MediaView key={props.file.version} kind={kind} {...props} />;
    case "pdf":
      return <PdfView key={props.file.version} {...props} />;
    case "font":
      return <FontView {...props} />;
    case "bytes":
      return <BytesView key={props.file.version} {...props} />;
  }
}

/** Says why a file cannot be shown, and offers what always works. */
export function Failure({ children, bytes = false }: { children: ReactNode; bytes?: boolean }) {
  return (
    <div
      role="alert"
      className="grid min-h-0 flex-1 place-content-center justify-items-center gap-3 px-8 text-center text-secondary"
    >
      <p className="max-w-lg wrap-anywhere select-text">{children}</p>
      {bytes && (
        <button
          type="button"
          className="button"
          onClick={() => runCommand("workbench.action.reopenWithEditor", { as: "bytes" })}
        >
          Show its bytes
        </button>
      )}
    </div>
  );
}

/** The keys work before anything inside was clicked. */
function scrollFor(key: string, area: Element): [number, number] | undefined {
  const page = area.clientHeight * 0.9;
  const keys: Record<string, [number, number]> = {
    ArrowUp: [0, -40],
    ArrowDown: [0, 40],
    ArrowLeft: [-40, 0],
    ArrowRight: [40, 0],
    PageUp: [0, -page],
    PageDown: [0, page],
    Home: [0, -area.scrollHeight],
    End: [0, area.scrollHeight],
  };
  return keys[key];
}

export function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Viewer"
      className="flex h-[30px] flex-none items-center gap-0.5 border-b border-border px-2 text-xs text-secondary tabular-nums"
    >
      {children}
    </div>
  );
}
