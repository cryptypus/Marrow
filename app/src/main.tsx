import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/jetbrains-mono";
import "@xterm/xterm/css/xterm.css";
import "./themes/theme.css";

import { createRoot } from "react-dom/client";

import { App } from "./app/App";
import { start } from "./app/start";
import { messageOf } from "./host/bridge";

const element = document.getElementById("root");
if (!element) throw new Error("index.html has no #root element");
const root = createRoot(element);
try {
  if (location.search === "?browser") {
    const { BrowserWindow } = await import("./browser/BrowserWindow");
    root.render(<BrowserWindow />);
  } else {
    await start();
    root.render(<App />);
  }
} catch (error) {
  root.render(
    <section role="alert" className="max-w-2xl px-7 py-6" data-tauri-drag-region>
      <h1 className="text-lg font-semibold">Marrow could not start</h1>
      <p className="data mt-2 wrap-anywhere text-critical select-text">{messageOf(error)}</p>
    </section>,
  );
}
