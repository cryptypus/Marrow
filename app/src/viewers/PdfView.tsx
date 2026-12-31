import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown, ChevronUp, MoveHorizontal, Search, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { IconButton } from "../components/IconButton";
import { messageOf } from "../host/bridge";
import { run } from "../stores/notifications";
import { baseName, pathKey } from "../utils/paths";
import { useViewer } from "./active";
import { sizeLabel } from "./file";
import { Pages } from "./Pages";
import { openPdf, PasswordRefused } from "./pdf";
import { Failure, Toolbar, type ViewProps } from "./Viewer";

type Parts = Awaited<ReturnType<typeof openPdf>>["parts"];
interface Shown {
  pages: InstanceType<Parts["PDFViewer"]>;
  events: InstanceType<Parts["EventBus"]>;
}

/** Where a PDF was left, for when its tab is shown again or the file changes. */
const places = new Map<string, { page: number; scale: string }>();

export default function PdfView({ group, file }: ViewProps) {
  const area = useRef<HTMLDivElement>(null);
  const shown = useRef<Shown>(undefined);
  const [place, setPlace] = useState<{ page: number; pages: number }>();
  const [scale, setScale] = useState(1);
  const [problem, setProblem] = useState<string>();
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<{ current: number; total: number }>();

  useEffect(() => {
    const container = area.current;
    if (!container) return;
    const { path } = file;
    let current = true;
    let release = () => {};
    const show = async () => {
      const { task, parts, document } = await openPdf(path, baseName(path));
      if (!current) return void task.destroy();
      const events = new parts.EventBus();
      const linkService = new parts.PDFLinkService({ eventBus: events });
      const findController = new parts.PDFFindController({ linkService, eventBus: events });
      const pages = new parts.PDFViewer({
        container,
        eventBus: events,
        linkService,
        findController,
        // Links work and forms can be read, but nothing is filled in, because it could not be saved.
        annotationMode: 1,
        annotationEditorMode: -1,
      });
      linkService.setViewer(pages);
      shown.current = { pages, events };
      const before = places.get(pathKey(path));
      events.on("pagesinit", () => {
        pages.currentScaleValue = before?.scale ?? "auto";
        if (before) pages.currentPageNumber = Math.min(before.page, document.numPages);
      });
      events.on("pagechanging", ({ pageNumber }: { pageNumber: number }) =>
        setPlace({ page: pageNumber, pages: document.numPages }),
      );
      events.on("scalechanging", (change: { scale: number }) => setScale(change.scale));
      const counted = ({ matchesCount }: { matchesCount: { current: number; total: number } }) =>
        setFound({ ...matchesCount });
      events.on("updatefindmatchescount", counted);
      events.on("updatefindcontrolstate", counted);
      pages.setDocument(document);
      linkService.setDocument(document);
      setPlace({ page: pages.currentPageNumber, pages: document.numPages });
      const observer = new ResizeObserver(() => {
        const value = pages.currentScaleValue;
        // Named sizes, such as the width of the page, follow the tab.
        if (value && Number.isNaN(Number(value))) pages.currentScaleValue = value;
        pages.update();
      });
      observer.observe(container);
      release = () => {
        places.set(pathKey(path), {
          page: pages.currentPageNumber,
          scale: pages.currentScaleValue ?? "auto",
        });
        observer.disconnect();
        shown.current = undefined;
        void task.destroy();
      };
    };
    show().catch((error: unknown) => {
      if (!current) return;
      setProblem(
        error instanceof PasswordRefused
          ? error.message
          : `This PDF cannot be shown: ${messageOf(error)}`,
      );
    });
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1 : -1);
    };
    const zoom = (step: 1 | -1) =>
      step === 1 ? shown.current?.pages.increaseScale() : shown.current?.pages.decreaseScale();
    // A link would otherwise take the whole window to its page.
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      const address = link?.getAttribute("href") ?? "";
      if (link && !address.startsWith("#")) event.preventDefault();
      if (/^(?:https?|mailto):/i.test(address)) run(() => openUrl(address));
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("click", onClick, { capture: true });
    return () => {
      current = false;
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("click", onClick, { capture: true });
      release();
    };
  }, [file]);

  const setSize = (value: string) => {
    if (shown.current) shown.current.pages.currentScaleValue = value;
  };
  useViewer(
    group,
    [sizeLabel(file.size)],
    problem === undefined
      ? {
          zoomIn: () => shown.current?.pages.increaseScale(),
          zoomOut: () => shown.current?.pages.decreaseScale(),
          actualSize: () => setSize("page-actual"),
          fit: () => setSize("page-width"),
          goTo: (page) => {
            if (shown.current) shown.current.pages.currentPageNumber = page;
          },
          find: () => setFinding(true),
        }
      : {},
    place,
  );

  if (problem !== undefined) return <Failure bytes>{problem}</Failure>;
  return (
    <>
      <Toolbar>
        {place && <Pages {...place} name="page" />}
        <span className="flex-1" />
        <IconButton label="Zoom out" icon={ZoomOut} command="imagePreview.zoomOut" />
        <span className="w-12 text-center">{Math.round(scale * 100)}%</span>
        <IconButton label="Zoom in" icon={ZoomIn} command="imagePreview.zoomIn" />
        <IconButton label="Fit the width" icon={MoveHorizontal} command="marrow.viewer.fit" />
        <IconButton label="Find" icon={Search} command="marrow.viewer.find" />
      </Toolbar>
      <div className="relative min-h-0 flex-1">
        {finding && (
          <FindBar
            found={found}
            find={(query, again, backwards) =>
              shown.current?.events.dispatch("find", {
                source: window,
                type: again ? "again" : "",
                query,
                caseSensitive: false,
                entireWord: false,
                highlightAll: true,
                findPrevious: backwards,
                matchDiacritics: false,
              })
            }
            close={() => {
              shown.current?.events.dispatch("findbarclose", { source: window });
              setFinding(false);
              area.current?.closest<HTMLElement>("[data-viewer]")?.focus();
            }}
          />
        )}
        <div ref={area} data-scroll className="absolute inset-0 overflow-auto bg-active">
          <div className="pdfViewer select-text" />
        </div>
      </div>
    </>
  );
}

interface FindBarProps {
  found: { current: number; total: number } | undefined;
  find: (query: string, again: boolean, backwards: boolean) => void;
  close: () => void;
}

function FindBar({ found, find, close }: FindBarProps) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const next = (backwards: boolean) => find(query, true, backwards);
  return (
    <div className="overlay absolute top-2 right-4 z-10 flex items-center gap-1 p-1">
      <input
        ref={input}
        aria-label="Find in the PDF"
        placeholder="Find"
        spellCheck={false}
        className="field w-52"
        value={query}
        onChange={({ target }) => {
          setQuery(target.value);
          find(target.value, false, false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") next(event.shiftKey);
          if (event.key === "Escape") close();
        }}
      />
      <span role="status" className="min-w-20 px-1 text-center text-xs text-secondary">
        {query === "" || !found
          ? ""
          : found.total === 0
            ? "No results"
            : `${found.current} of ${found.total}`}
      </span>
      <IconButton label="Previous match" icon={ChevronUp} onClick={() => next(true)} />
      <IconButton label="Next match" icon={ChevronDown} onClick={() => next(false)} />
      <IconButton label="Close" icon={X} onClick={close} />
    </div>
  );
}
