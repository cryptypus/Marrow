import { Expand, Scan, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { IconButton } from "../components/IconButton";
import { useViewer } from "./active";
import { addressOf, sizeLabel, useLoaded } from "./file";
import { Failure, Toolbar, type ViewProps } from "./Viewer";
import { nextZoom } from "./zoom";

interface Size {
  width: number;
  height: number;
}

/** A picture. It fits the tab at first; clicking and Ctrl with the wheel zoom, as in VS Code. */
export function ImageView({ group, file }: ViewProps) {
  const { value: address, problem } = useLoaded(file, addressOf);
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>();
  const [broken, setBroken] = useState<string>();
  /** `undefined` fits the picture into the tab. */
  const [zoom, setZoom] = useState<number>();
  const [room, setRoom] = useState<Size>();
  /** The point of the picture that stays where it is while zooming, as parts of its size. */
  const hold = useRef<{ x: number; y: number; left: number; top: number }>(undefined);

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setRoom({ width: element.offsetWidth - 48, height: element.offsetHeight - 48 }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitting =
    size && room
      ? Math.max(0.01, Math.min(1, room.width / size.width, room.height / size.height))
      : 1;
  const scale = zoom ?? fitting;

  const change = useCallback(
    (step: 1 | -1, at?: { clientX: number; clientY: number }) => {
      const element = area.current;
      const picture = element?.querySelector("img");
      if (!element || !picture) return;
      const outer = element.getBoundingClientRect();
      const inner = picture.getBoundingClientRect();
      const left = at ? at.clientX - outer.left : outer.width / 2;
      const top = at ? at.clientY - outer.top : outer.height / 2;
      hold.current = {
        left,
        top,
        x: (left + outer.left - inner.left) / inner.width,
        y: (top + outer.top - inner.top) / inner.height,
      };
      setZoom(nextZoom(scale, step));
    },
    [scale],
  );

  useLayoutEffect(() => {
    const element = area.current;
    const picture = element?.querySelector("img");
    const held = hold.current;
    hold.current = undefined;
    if (!element || !picture || !held) return;
    const outer = element.getBoundingClientRect();
    const inner = picture.getBoundingClientRect();
    element.scrollBy(
      inner.left - outer.left + held.x * inner.width - held.left,
      inner.top - outer.top + held.y * inner.height - held.top,
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- measured after each new size
  }, [scale]);

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    // React listens passively, which could not stop the window from zooming.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      change(event.deltaY < 0 ? 1 : -1, event);
    };
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof HTMLImageElement) {
        change(event.ctrlKey || event.altKey ? -1 : 1, event);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("click", onClick);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("click", onClick);
    };
  }, [change]);

  useViewer(
    group,
    [size && `${size.width} × ${size.height}`, size && percent(scale), sizeLabel(file.size)],
    {
      zoomIn: () => change(1),
      zoomOut: () => change(-1),
      actualSize: () => setZoom(1),
      fit: () => setZoom(undefined),
    },
  );

  const failed = problem !== undefined || (address !== undefined && broken === address);
  return (
    <>
      <Toolbar>
        <IconButton label="Zoom out" icon={ZoomOut} command="imagePreview.zoomOut" />
        <span className="w-12 text-center">{percent(scale)}</span>
        <IconButton label="Zoom in" icon={ZoomIn} command="imagePreview.zoomIn" />
        <IconButton label="Actual size" icon={Scan} command="marrow.viewer.actualSize" />
        <IconButton label="Fit to the tab" icon={Expand} command="marrow.viewer.fit" />
      </Toolbar>
      <div
        ref={area}
        data-scroll
        className={`grid min-h-0 flex-1 overflow-auto ${failed ? "hidden" : ""}`}
      >
        {address !== undefined && !failed && (
          <img
            src={address}
            alt={file.path}
            draggable={false}
            className={`checkered m-6 max-w-none place-self-center ${scale > 2 ? "[image-rendering:pixelated]" : ""}`}
            style={size && { width: size.width * scale, height: size.height * scale }}
            onLoad={({ currentTarget }) => {
              // A drawing without a size of its own gets the usual one of web pages.
              const { naturalWidth, naturalHeight } = currentTarget;
              setSize({ width: naturalWidth || 300, height: naturalHeight || 150 });
            }}
            onError={() => setBroken(address)}
          />
        )}
      </div>
      {failed && (
        <Failure bytes>{problem ?? "This picture is damaged or in an unknown format."}</Failure>
      )}
    </>
  );
}

const percent = (scale: number) => `${Math.round(scale * 100)}%`;
