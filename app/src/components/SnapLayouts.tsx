import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";

// The preview and the physical work area use the same 12-column, 2-row grid.
type Zone = [string, number, number, number, number];
const layouts: Zone[][] = [
  [
    ["Left half", 0, 0, 6, 2],
    ["Right half", 6, 0, 6, 2],
  ],
  [
    ["Left two thirds", 0, 0, 8, 2],
    ["Right third", 8, 0, 4, 2],
  ],
  [
    ["Left third", 0, 0, 4, 2],
    ["Middle third", 4, 0, 4, 2],
    ["Right third", 8, 0, 4, 2],
  ],
  [
    ["Left half", 0, 0, 6, 2],
    ["Top right", 6, 0, 6, 1],
    ["Bottom right", 6, 1, 6, 1],
  ],
  [
    ["Top left", 0, 0, 6, 1],
    ["Top right", 6, 0, 6, 1],
    ["Bottom left", 0, 1, 6, 1],
    ["Bottom right", 6, 1, 6, 1],
  ],
  [
    ["Left quarter", 0, 0, 3, 2],
    ["Center half", 3, 0, 6, 2],
    ["Right quarter", 9, 0, 3, 2],
  ],
];

async function snap([, x, y, w, h]: Zone) {
  const monitor = await currentMonitor();
  if (!monitor) throw new Error("Could not locate the current display.");
  const { position, size } = monitor.workArea;
  const left = (col: number) => Math.round((size.width * col) / 12);
  const top = (row: number) => Math.round((size.height * row) / 2);
  const width = Math.max(left(x + w) - left(x), Math.ceil(400 * monitor.scaleFactor));
  const height = Math.max(top(y + h) - top(y), Math.ceil(270 * monitor.scaleFactor));
  const win = getCurrentWindow();
  if (await win.isMaximized()) await win.unmaximize();
  await win.setSize(new PhysicalSize(width, height));
  await win.setPosition(
    new PhysicalPosition(
      position.x + Math.max(0, Math.min(left(x), size.width - width)),
      position.y + Math.max(0, Math.min(top(y), size.height - height)),
    ),
  );
}

export function SnapLayouts({ children, disabled }: { children: ReactNode; disabled: boolean }) {
  const windows = useProject((state) => state.boot.platform === "win32");
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", escape);
    };
  }, [close]);
  if (!windows || disabled) return children;
  return (
    // The hover region spans the maximize button and its popup. Only buttons perform actions.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="group"
      className="relative h-full"
      onMouseEnter={() => {
        timer.current = window.setTimeout(() => setOpen(true), 450);
      }}
      onMouseLeave={close}
    >
      {children}
      {open && (
        <div
          role="group"
          aria-label="Snap layouts"
          className="overlay absolute top-full -right-10 z-50 grid w-[17.25rem] grid-cols-2 gap-4 rounded-xl p-4"
        >
          {layouts.map((layout, index) => (
            <div key={index} className="grid h-16 w-28 grid-cols-12 grid-rows-2 gap-y-1">
              {layout.map((zone) => (
                <button
                  type="button"
                  key={zone[0]}
                  aria-label={zone[0]}
                  className="mx-px rounded border border-[var(--control-border)] bg-active hover:border-accent hover:bg-accent focus-visible:bg-accent"
                  style={{
                    gridColumn: `${zone[1] + 1} / span ${zone[3]}`,
                    gridRow: `${zone[2] + 1} / span ${zone[4]}`,
                  }}
                  onClick={() => {
                    close();
                    run(() => snap(zone));
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
