/** Which way of showing a file fits it. Plain data, because the saved layout uses it too. */
import { extensionOf } from "../utils/paths";

export const VIEW_KINDS = [
  "text",
  "markdown",
  "workflow",
  "image",
  "video",
  "audio",
  "pdf",
  "font",
  "bytes",
] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export const VIEW_NAMES: Record<ViewKind, string> = {
  text: "Text",
  markdown: "Preview",
  workflow: "Workflow",
  image: "Picture",
  video: "Video",
  audio: "Sound",
  pdf: "PDF",
  font: "Font",
  bytes: "Bytes",
};

/** What the web views can show. Other formats, such as TIFF, are shown as bytes. */
const EXTENSIONS: Partial<Record<ViewKind, string[]>> = {
  image: ["png", "apng", "jpg", "jpeg", "jfif", "gif", "webp", "avif", "bmp", "ico", "cur"],
  video: ["mp4", "m4v", "mov", "webm", "mkv", "ogv"],
  audio: ["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba"],
  pdf: ["pdf"],
  font: ["ttf", "otf", "woff", "woff2"],
};

/** How a file is shown at first. What turns out not to be text is then shown as bytes. */
export function usualView(path: string): ViewKind {
  if (path.toLowerCase().endsWith(".workflow.json")) return "workflow";
  const extension = extensionOf(path);
  const found = VIEW_KINDS.find((kind) => EXTENSIONS[kind]?.includes(extension));
  return found ?? "text";
}

/** What a text turns into, for an SVG or Markdown. */
export function renderedView(path: string): ViewKind | undefined {
  const extension = extensionOf(path);
  if (extension === "svg") return "image";
  return ["md", "markdown", "mdown", "mkd"].includes(extension) ? "markdown" : undefined;
}

/** Every way that makes sense for a file, the usual one first. */
export function possibleViews(path: string): ViewKind[] {
  const rendered = renderedView(path);
  const all: ViewKind[] = [usualView(path), ...(rendered ? [rendered] : []), "text", "bytes"];
  return [...new Set(all)];
}
