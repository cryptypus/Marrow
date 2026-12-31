import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** PDF.js asks for these by name while it reads a file, so they keep their names below `/pdf/`. */
export function pdfFiles(): Plugin {
  const source = join(import.meta.dirname, "node_modules/pdfjs-dist");
  const files = ["cmaps", "standard_fonts", "wasm", "iccs"].flatMap((folder) =>
    readdirSync(join(source, folder)).map((name) => `${folder}/${name}`),
  );
  return {
    name: "pdf-files",
    configureServer(server) {
      server.middlewares.use("/pdf/", (request, response, next) => {
        const name = decodeURI(request.url ?? "").replaceAll(/^\/|\?.*$/g, "");
        if (!files.includes(name)) return next();
        if (name.endsWith(".wasm")) response.setHeader("content-type", "application/wasm");
        response.end(readFileSync(join(source, name)));
      });
    },
    generateBundle() {
      const licence = readFileSync(join(source, "LICENSE"));
      this.emitFile({ type: "asset", fileName: "pdf/LICENSE", source: licence });
      for (const name of files) {
        const content = readFileSync(join(source, name));
        this.emitFile({ type: "asset", fileName: `pdf/${name}`, source: content });
      }
    },
  };
}
