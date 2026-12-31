import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { Plugin } from "vite";

const MODULE = "virtual:file-icons";
const PLACE = "/file-icons/";
/** Logos of Microsoft's products stay out of the app. */
const LEFT_OUT = /^(visualstudio|vscode|azure|copilot)/;

type Names = Record<string, string>;
interface Theme {
  iconDefinitions: Record<string, { iconPath: string }>;
  fileExtensions: Names;
  fileNames: Names;
  light: { fileExtensions: Names; fileNames: Names };
}

/** Makes the icons of `material-icon-theme` part of the app, each its own file, loaded when shown. */
export function fileIcons(): Plugin {
  const list = createRequire(import.meta.url).resolve(
    "material-icon-theme/dist/material-icons.json",
  );
  const folder = join(dirname(list), "../icons");
  const theme = JSON.parse(readFileSync(list, "utf8")) as Theme;
  // Some pictures are called otherwise than their icon.
  const file = (icon: string) => basename(theme.iconDefinitions[icon]?.iconPath ?? icon, ".svg");
  const pick = (names: Names) =>
    Object.fromEntries(
      Object.entries(names)
        .filter(([name, icon]) => !name.includes("/") && !LEFT_OUT.test(icon))
        .map(([name, icon]) => [name.toLowerCase(), file(icon)]),
    );
  const extensions: Names = {
    ...pick(theme.fileExtensions),
    // Missing there, or shown as video though it is mostly sound.
    apng: "image",
    oga: "audio",
    ogg: "audio",
  };
  const names = pick(theme.fileNames);
  const light: Names = {};
  for (const [usual, other] of [
    [extensions, pick(theme.light.fileExtensions)],
    [names, pick(theme.light.fileNames)],
  ] as const) {
    for (const [name, icon] of Object.entries(other)) {
      if (usual[name]) light[usual[name]] = icon;
    }
  }
  const icons = new Set([extensions, names, light].flatMap((group) => Object.values(group)));
  return {
    name: "marrow-file-icons",
    resolveId: (id) => (id === MODULE ? `\0${MODULE}` : undefined),
    load: (id) =>
      id === `\0${MODULE}`
        ? Object.entries({ extensions, names, light })
            .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
            .join("\n")
        : undefined,
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const icon = /^\/file-icons\/([\w.-]+)\.svg$/.exec(request.url ?? "")?.[1];
        if (!icon || !icons.has(icon)) return next();
        response.setHeader("Content-Type", "image/svg+xml");
        response.end(readFileSync(join(folder, `${icon}.svg`)));
      });
    },
    generateBundle() {
      const add = (name: string, path: string) =>
        this.emitFile({
          type: "asset",
          fileName: PLACE.slice(1) + name,
          source: readFileSync(path),
        });
      for (const icon of icons) add(`${icon}.svg`, join(folder, `${icon}.svg`));
      add("LICENSE.txt", join(folder, "../LICENSE"));
    },
  };
}
