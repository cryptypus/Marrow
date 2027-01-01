import { useEffect, useId, useMemo, useRef } from "react";

import { normalizeBrowserUrl } from "../browser/url";
import { executeCommand, runCommand } from "../commands/registry";
import { activeCodeEditor } from "../editors/active";
import { documentOf } from "../documents/documents";
import { confirmDone, inform, notify } from "../stores/notifications";
import { setPluginAppearanceOverride, setPluginSetting } from "./commands";
import { captureSelection, replaceSelection } from "./editor";
import { parseAppearance, themeColors, type PluginWebview as WebviewSpec } from "./manifest";
import { isPluginEnabled, pluginCommand, pluginSettingsValues, usePlugins } from "./store";

function currentThemeColors(): Record<string, string> {
  const computed = getComputedStyle(document.documentElement);
  const colors: Record<string, string> = {};
  for (const name of themeColors) {
    const val = computed.getPropertyValue(`--${name}`).trim();
    if (val) colors[name] = val;
  }
  return colors;
}

function sanitizeCssValue(value: string): string {
  return value.replaceAll(/[;<>{}\r\n]/g, "");
}

function buildSrcDoc(html: string, channel: string, colors: Record<string, string>): string {
  const cssVars = Object.entries(colors)
    .map(([k, v]) => `--${k}:${sanitizeCssValue(v)};`)
    .join("");
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;">`;
  const bootstrap = `${csp}<style>
:root{${cssVars}color-scheme:dark light;}
*{box-sizing:border-box;}
body{margin:0;background:var(--editor,#10141c);color:var(--text-primary,#e6e1cf);font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.5;}
</style>
<script>
(() => {
  const channel = ${JSON.stringify(channel)};
  const listeners = new Set();
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.channel !== channel) return;
    if (data.type === "themeChanged" && data.colors) {
      for (const [k, v] of Object.entries(data.colors)) {
        document.documentElement.style.setProperty("--" + k, String(v));
      }
    }
    for (const fn of listeners) { try { fn(data); } catch {} }
  });
  const api = {
    postMessage(message) {
      window.parent.postMessage({ channel, payload: message }, "*");
    },
    onMessage(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  window.acquireMarrowApi = () => api;
  window.acquireVsCodeApi = () => api;
})();
</script>`;
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, (_match, attrs: string) => `<head${attrs}>${bootstrap}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${bootstrap}</head><body>${html}</body></html>`;
}

export function PluginWebviewSurface({
  pluginId,
  view,
  className = "h-full w-full border-0",
  passive = false,
}: {
  pluginId: string;
  view: WebviewSpec;
  className?: string;
  /** Auto-mounted sidebar views cannot silently mutate editor text, theme, or open browser tabs without focus. */
  passive?: boolean;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const channel = useId();
  const manifests = usePlugins((state) => state.manifests);
  const disabledIds = usePlugins((state) => state.disabledIds);
  const allSettings = usePlugins((state) => state.settings);
  const appearanceId = usePlugins((state) => state.appearanceId);
  const overrides = usePlugins((state) => state.appearanceOverrides);

  const manifest = manifests.find((m) => m.id === pluginId);
  const srcDoc = useMemo(
    () => buildSrcDoc(view.html, channel, currentThemeColors()),
    [view.html, channel],
  );

  // Sync settings and theme into the sandboxed iframe when they change.
  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !manifest) return;
    const settings = pluginSettingsValues(manifest, {
      manifests,
      disabledIds,
      appearanceId,
      settings: allSettings,
      appearanceOverrides: overrides,
    });
    win.postMessage({ channel, type: "themeChanged", colors: currentThemeColors() }, "*");
    win.postMessage({ channel, type: "settingsChanged", settings }, "*");
  }, [channel, manifest, manifests, disabledIds, allSettings, appearanceId, overrides]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const envelope = event.data as { channel?: unknown; payload?: unknown } | null;
      if (!envelope || envelope.channel !== channel) return;
      const payload = envelope.payload as Record<string, unknown> | undefined;
      if (!payload || typeof payload !== "object" || typeof payload.type !== "string") return;

      const state = usePlugins.getState();
      const current = state.manifests.find((m) => m.id === pluginId);
      if (!current || !isPluginEnabled(pluginId, state)) return;

      switch (payload.type) {
        case "getState": {
          const editor = activeCodeEditor();
          const model = editor?.getModel();
          const doc = model ? documentOf(model) : undefined;
          iframe.contentWindow?.postMessage(
            {
              channel,
              type: "state",
              pluginId,
              settings: pluginSettingsValues(current, state),
              colors: currentThemeColors(),
              activeFile: doc?.input.type === "file" ? doc.input.path : null,
              language: model?.getLanguageId() ?? "",
            },
            "*",
          );
          break;
        }
        case "runCommand": {
          if (typeof payload.command !== "string") return;
          if (!current.commands.some((c) => c.id === payload.command)) return;
          runCommand(pluginCommand(pluginId, payload.command));
          break;
        }
        case "setSetting": {
          if (typeof payload.id !== "string") return;
          const val = payload.value;
          if (typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean") return;
          setPluginSetting(pluginId, payload.id, val);
          break;
        }
        case "setAppearance": {
          if (passive && document.activeElement !== iframe) return;
          try {
            const parsed = parseAppearance(payload.appearance);
            setPluginAppearanceOverride(pluginId, parsed);
            confirmDone(`Applied appearance from ${current.name}`);
          } catch (error) {
            notify(error instanceof Error ? error.message : String(error));
          }
          break;
        }
        case "resetAppearance": {
          if (passive && document.activeElement !== iframe) return;
          runCommand("marrow.plugins.applyAppearance", { id: null });
          break;
        }
        case "insertText": {
          if (passive && document.activeElement !== iframe) return;
          if (typeof payload.text !== "string" || payload.text.length > 16000) return;
          void replaceSelection(captureSelection(true), pluginId, view.title, payload.text).catch(
            (error: unknown) => notify(error instanceof Error ? error.message : String(error)),
          );
          break;
        }
        case "notify": {
          if (typeof payload.message === "string" && payload.message.trim()) {
            inform(payload.message.slice(0, 500));
          }
          break;
        }
        case "openBrowser": {
          if (passive && document.activeElement !== iframe) return;
          if (typeof payload.url !== "string") return;
          const url = normalizeBrowserUrl(payload.url);
          if (url && /^https?:\/\//i.test(payload.url)) {
            void executeCommand("marrow.browser.new", { url });
          }
          break;
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [channel, passive, pluginId, view.title]);

  return (
    <iframe
      ref={iframeRef}
      title={view.title}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      className={className}
    />
  );
}

/** Editor tab wrapper for `{ type: "pluginWebview", pluginId, viewId }`. */
export default function PluginWebviewEditor({
  pluginId,
  viewId,
}: {
  pluginId: string;
  viewId: string;
}) {
  const manifests = usePlugins((state) => state.manifests);
  const disabledIds = usePlugins((state) => state.disabledIds);
  const manifest = manifests.find((m) => m.id === pluginId);
  const view = manifest?.webviews?.find((v) => v.id === viewId);
  const enabled = manifest !== undefined && !disabledIds.includes(pluginId);

  if (!manifest || !view || !enabled) {
    return (
      <div className="flex h-full flex-col items-start justify-center gap-3 p-8 text-secondary">
        <p>This plugin view is unavailable or its plugin is disabled.</p>
        <button
          type="button"
          className="button"
          onClick={() => runCommand("workbench.view.extensions")}
        >
          Open Plugins
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor" data-plugin-webview={`${pluginId}:${viewId}`}>
      <PluginWebviewSurface pluginId={pluginId} view={view} />
    </div>
  );
}
