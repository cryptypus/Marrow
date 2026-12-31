import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef } from "react";

import { openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { linkTarget } from "../viewers/markdown";
import { renderText } from "../viewers/MarkdownView";
import { inProject } from "./store";

const REDRAW_MS = 60;

/** An answer, drawn as Markdown while it comes. */
export function Words({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const newest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    newest.current = text;
    // Not for each word: a long answer would be drawn again and again.
    timer.current ??= setTimeout(
      () => {
        timer.current = undefined;
        const drawn = newest.current;
        void renderText(drawn).then((content) => {
          if (drawn === newest.current || box.current?.childElementCount === 0) {
            box.current?.replaceChildren(content);
          }
        });
      },
      box.current?.childElementCount ? REDRAW_MS : 0,
    );
  }, [text]);
  useEffect(() => {
    const element = box.current;
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link) return;
      event.preventDefault();
      openLink(link.getAttribute("href") ?? "");
    };
    element?.addEventListener("click", onClick);
    element?.addEventListener("auxclick", onClick);
    return () => {
      clearTimeout(timer.current);
      element?.removeEventListener("click", onClick);
      element?.removeEventListener("auxclick", onClick);
    };
  }, []);
  return <div ref={box} className="markdown chat-words select-text" />;
}

function openLink(address: string) {
  const target = linkTarget(address);
  if (target?.kind === "web") run(() => openUrl(target.address));
  if (target?.kind !== "file") return;
  const [, path = "", line] = /^(.*?)(?::(\d+))?$/.exec(target.path) ?? [];
  openFile(inProject(path), line ? { line: Number(line) } : {});
}
