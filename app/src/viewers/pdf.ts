/** Mozilla's PDF.js. Loaded only once a PDF is opened. */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
// oxlint-disable-next-line import/default -- Vite makes the address
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/legacy/web/pdf_viewer.css";

import { host } from "../host/bridge";
import { askText } from "../stores/overlay";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
// The ready-made viewer looks for the library here.
Object.assign(globalThis, { pdfjsLib: pdfjs });

/** The user would not give the password. */
export class PasswordRefused extends Error {}

export async function openPdf(path: string, name: string) {
  const [bytes, parts] = await Promise.all([
    host.read(path),
    import("pdfjs-dist/legacy/web/pdf_viewer.mjs"),
  ]);
  const base = new URL("/pdf/", window.location.href).href;
  const task = pdfjs.getDocument({
    data: bytes,
    // Put there by vite.config.ts: fonts and tables that some files need.
    cMapUrl: `${base}cmaps/`,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  });
  let refused = false;
  task.onPassword = (answer: (password: string) => void, reason: number) => {
    const wrong = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
    void askText({
      title: wrong ? "That password is wrong. Try again" : `Password for ${name}`,
      value: "",
      secret: true,
      action: "Open",
    }).then((password) => {
      if (password !== undefined) return answer(password);
      refused = true;
      return void task.destroy();
    });
  };
  try {
    return { task, parts, document: await task.promise };
  } catch (error) {
    if (refused)
      throw new PasswordRefused("This PDF needs its password. Open it again to enter it.");
    throw error;
  }
}
