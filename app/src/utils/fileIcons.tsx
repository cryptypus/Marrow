import { File, FileCode, Workflow } from "lucide-react";
import type { ComponentType, CSSProperties } from "react";
import { extensions, light, names } from "virtual:file-icons";

import { baseName } from "./paths";

/** What lists can draw before a name: Lucide's icons and those of files. */
export type Icon = ComponentType<{
  size?: string | number;
  className?: string;
  style?: CSSProperties;
}>;

/** Code whose own logo is Microsoft's. */
const PLAIN_CODE = /\.(vb|vbs|vba|bas|csproj|vbproj|vcxproj)$/;

const made = new Map<string, Icon>();

/** One component per icon, so that React keeps the picture when a list is drawn again. */
function picture(name: string): Icon {
  const known = made.get(name);
  if (known) return known;
  const onLight = light[name];
  const draw = (icon: string, size: string | number, className: string, style?: CSSProperties) => (
    <img
      src={`/file-icons/${icon}.svg`}
      alt=""
      draggable={false}
      width={size}
      height={size}
      className={className}
      style={style}
    />
  );
  const Picture: Icon = ({ size = 16, className = "", style }) =>
    onLight ? (
      <>
        {draw(name, size, `${className} [:root[data-theme$=light]_&]:hidden`, style)}
        {draw(onLight, size, `${className} not-[:root[data-theme$=light]_*]:hidden`, style)}
      </>
    ) : (
      draw(name, size, className, style)
    );
  made.set(name, Picture);
  return Picture;
}

/** The name of a file's icon: by its whole name, else by its longest known ending. */
export function iconName(path: string): string | undefined {
  const name = baseName(path).toLowerCase();
  if (Object.hasOwn(names, name)) return names[name];
  for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const ending = name.slice(dot + 1);
    if (Object.hasOwn(extensions, ending)) return extensions[ending];
  }
  return undefined;
}

const WorkflowFileIcon: Icon = ({ size = 16, className = "", style }) => (
  <Workflow size={size} className={`text-accent ${className}`.trim()} style={style} />
);

export function fileIcon(path: string): Icon {
  if (path.toLowerCase().endsWith(".workflow.json")) return WorkflowFileIcon;
  const name = iconName(path);
  if (name) return picture(name);
  return PLAIN_CODE.test(path.toLowerCase()) ? FileCode : File;
}
