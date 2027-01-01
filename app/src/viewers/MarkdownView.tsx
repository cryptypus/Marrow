import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";

import { documentId, modelOf, openDocument, pathOfUri, useDocuments } from "../documents/documents";
import { renderMarkdown } from "../editors/internals";
import { monaco } from "../editors/monaco";
import { host } from "../host/bridge";
import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { projectRoot } from "../stores/project";
import { isInside, join, parentOf } from "../utils/paths";
import { useViewer } from "./active";
import { sizeLabel } from "./file";
import { renderedView } from "./kinds";
import { headingName, linkTarget } from "./markdown";
import { Failure, type ViewProps } from "./Viewer";

/** Longer code stays without colours. */
const COLOURED = 50_000;
const PAUSE = 80;

/** What a Markdown file looks like, with what is typed but not saved. */
export function MarkdownView({ group, file }: ViewProps) {
  const { path } = file;
  const id = documentId(path);
  const page = useRef<HTMLDivElement>(null);
  const status = useDocuments((state) => state.all[id]?.status);
  const [problem, setProblem] = useState<string>();
  useViewer(group, [sizeLabel(file.size)]);

  useEffect(() => {
    if (!status) run(() => openDocument({ type: "file", path }));
  }, [path, status]);

  useEffect(() => {
    const model = status === "ready" ? modelOf(id) : undefined;
    if (!model) return;
    let latest = 0;
    let timer: number | undefined;
    const draw = async () => {
      latest += 1;
      const own = latest;
      const content = await render(model.getValue(), path);
      if (own === latest) page.current?.replaceChildren(content);
    };
    const show = () =>
      draw().then(
        () => setProblem(undefined),
        (error: unknown) => setProblem(String(error)),
      );
    void show();
    const listener = model.onDidChangeContent(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void show(), PAUSE);
    });
    return () => {
      latest = -1;
      window.clearTimeout(timer);
      listener.dispose();
    };
  }, [id, path, status]);

  useEffect(() => {
    const element = page.current;
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link) return;
      // It would otherwise take the whole window to another page.
      event.preventDefault();
      const target = linkTarget(link.getAttribute("href") ?? "");
      if (target?.kind === "web") run(() => openUrl(target.address));
      else if (target?.kind === "heading") {
        element.querySelector(`[data-heading="${CSS.escape(target.name)}"]`)?.scrollIntoView();
      } else if (target) {
        const targetFile = resolve(target.path, path);
        const boundary = projectRoot() ?? parentOf(path);
        if (isInside(targetFile, boundary)) openLinked(targetFile);
      }
    };
    element.addEventListener("click", onClick);
    element.addEventListener("auxclick", onClick);
    return () => {
      element.removeEventListener("click", onClick);
      element.removeEventListener("auxclick", onClick);
    };
  }, [path]);

  if (problem !== undefined) return <Failure>{problem}</Failure>;
  return (
    <div data-scroll className="min-h-0 flex-1 overflow-auto px-8 py-6">
      <div ref={page} className="markdown select-text" />
    </div>
  );
}

function resolve(written: string, from: string): string {
  const root = written.startsWith("/") ? projectRoot() : null;
  const folder = monaco.Uri.file(root ?? parentOf(from));
  return pathOfUri(monaco.Uri.joinPath(folder, written));
}

/** One Markdown file leads to the next without leaving the preview. */
function openLinked(path: string) {
  if (renderedView(path) !== "markdown") openFile(path);
  else useEditors.getState().open({ type: "file", path, as: "markdown" });
}

/** Text that belongs to no file, such as an answer of a model. */
export const renderText = (text: string) => render(text, join(projectRoot() ?? "/", "text.md"));

async function render(text: string, path: string): Promise<DocumentFragment> {
  const content = renderMarkdown(text);
  const taken = new Set<string>();
  for (const heading of content.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")) {
    heading.dataset["heading"] = headingName(heading.textContent, taken);
  }
  for (const box of content.querySelectorAll("input")) box.disabled = true;
  await Promise.all([
    ...Array.from(content.querySelectorAll("img"), (image) => loadImage(image, path)),
    ...Array.from(content.querySelectorAll<HTMLElement>("pre > code"), colour),
  ]);
  return content;
}

async function loadImage(image: HTMLImageElement, path: string) {
  const target = linkTarget(image.getAttribute("src") ?? "");
  image.removeAttribute("src");
  if (target?.kind === "file") {
    const file = resolve(target.path, path);
    const boundary = projectRoot() ?? parentOf(path);
    if (isInside(file, boundary)) {
      const stat = await host.stat(file).catch(() => undefined);
      if (stat) {
        image.src = await host.addressOf(file, `${stat.mtime}-${stat.size}`);
        return;
      }
    }
  }
  // Marrow loads nothing from the web by itself, so the picture's words stand for it.
  image.replaceWith(
    image.alt || (target?.kind === "web" ? "[picture from the web]" : "[picture not found]"),
  );
}

async function colour(code: HTMLElement) {
  const name = code.dataset["language"]?.toLowerCase();
  const text = code.textContent.trimEnd();
  const language = monaco.languages
    .getLanguages()
    .find(
      ({ id, aliases, extensions }) =>
        id === name ||
        aliases?.some((alias) => alias.toLowerCase() === name) ||
        extensions?.includes(`.${name}`),
    );
  if (!language || text.length > COLOURED) return;
  // Monaco escapes the text itself.
  code.innerHTML = await monaco.editor.colorize(text, language.id, {});
}
