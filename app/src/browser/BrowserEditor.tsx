import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, PanelsTopLeft, RotateCw } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { editorId } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { run } from "../stores/notifications";
import { type BrowserInput, setBrowserUrl } from "./layout";
import { browserTitle, normalizeBrowserUrl } from "./url";

const SANDBOX = "allow-scripts allow-forms allow-same-origin allow-popups allow-modals";

function openExternally(url: string) {
  if ("__TAURI_INTERNALS__" in window) run(() => openUrl(url));
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** A built-in browser tab for viewing local dev servers and web pages beside code. */
export default function BrowserEditor({ group, input }: { group: string; input: BrowserInput }) {
  const [history, setHistory] = useState<string[]>(() => (input.url ? [input.url] : []));
  const [index, setIndex] = useState(() => (input.url ? 0 : -1));
  const [draft, setDraft] = useState(input.url);
  const [error, setError] = useState<string>();
  const [reloadKey, setReloadKey] = useState(0);
  const [isLoading, setIsLoading] = useState(input.url !== "");
  const [lastPropUrl, setLastPropUrl] = useState(input.url);
  const addressRef = useRef<HTMLInputElement>(null);
  const inputFocused = useRef(false);

  const currentUrl = index >= 0 ? (history[index] ?? "") : "";
  const tabId = editorId(input);

  // Sync when a command navigates this tab to a new URL from outside.
  if (input.url !== lastPropUrl) {
    setLastPropUrl(input.url);
    if (input.url !== currentUrl) {
      setDraft(input.url);
      setError(undefined);
      if (input.url === "") {
        setHistory([]);
        setIndex(-1);
        setIsLoading(false);
      } else {
        setHistory((prev) => [...prev.slice(0, index + 1), input.url]);
        setIndex((prev) => prev + 1);
        setIsLoading(true);
      }
    }
  }

  useEffect(() => {
    if (currentUrl === "") addressRef.current?.focus();
  }, [currentUrl]);

  const persistUrl = (url: string) => {
    setLastPropUrl(url);
    useEditors.getState().update((layout) => setBrowserUrl(layout, group, tabId, url));
  };

  const navigate = (raw: string) => {
    const url = normalizeBrowserUrl(raw);
    if (!url) {
      setError("Enter an http or https address, such as localhost:3000.");
      addressRef.current?.focus();
      return;
    }
    try {
      if (new URL(url).origin === window.location.origin) {
        setError("Marrow cannot embed its own interface.");
        addressRef.current?.focus();
        return;
      }
    } catch {
      // normalizeBrowserUrl already validated URL syntax
    }
    setError(undefined);
    setDraft(url);
    setIsLoading(true);
    if (url === currentUrl) {
      setReloadKey((count) => count + 1);
    } else {
      const next = [...history.slice(0, index + 1), url];
      setHistory(next);
      setIndex(next.length - 1);
    }
    persistUrl(url);
  };

  const go = (step: -1 | 1) => {
    const target = history[index + step];
    if (!target) return;
    setIndex(index + step);
    setDraft(target);
    setError(undefined);
    setIsLoading(true);
    persistUrl(target);
  };

  const reload = () => {
    if (!currentUrl) return;
    setIsLoading(true);
    setReloadKey((count) => count + 1);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    navigate(draft);
  };

  const onBrowserKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      inputFocused.current ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) return;
    if (event.key.toLowerCase() === "r") {
      event.preventDefault();
      reload();
    }
  };

  const canBack = index > 0;
  const canForward = index >= 0 && index < history.length - 1;

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor" data-browser={tabId}
      onKeyDownCapture={onBrowserKeyDown}
      onAuxClickCapture={(event) => {
        if (event.button === 3 && canBack) {
          event.preventDefault();
          go(-1);
        } else if (event.button === 4 && canForward) {
          event.preventDefault();
          go(1);
        }
      }}>
      <div
        role="toolbar"
        aria-label="Browser controls"
        className="flex h-9 flex-none items-center gap-1 border-b border-border bg-sidebar px-2"
      >
        <IconButton label="Back" icon={ArrowLeft} size={15} disabled={!canBack} onClick={() => go(-1)} />
        <IconButton
          label="Forward"
          icon={ArrowRight}
          size={15}
          disabled={!canForward}
          onClick={() => go(1)}
        />
        <IconButton
          label="Reload"
          icon={RotateCw}
          size={14}
          disabled={!currentUrl}
          onClick={reload}
        />
        <form className="flex min-w-0 flex-1 items-center" onSubmit={onSubmit}>
          <input
            ref={addressRef}
            type="text"
            aria-label="Address"
            value={draft}
            placeholder="localhost:5193 or https://…"
            spellCheck={false}
            autoComplete="off"
            onFocus={() => { inputFocused.current = true; }}
            onBlur={() => { inputFocused.current = false; }}
            className="field data h-6 min-w-0 flex-1 text-xs"
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) setError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setDraft(currentUrl);
                setError(undefined);
              }
            }}
          />
        </form>
        <IconButton
          label="Open in Marrow browser window"
          icon={PanelsTopLeft}
          size={14}
          onClick={() => runCommand("marrow.browser.open", currentUrl ? { url: currentUrl } : {})}
        />
        <IconButton
          label="Open in external browser"
          icon={ExternalLink}
          size={14}
          disabled={!currentUrl}
          onClick={() => currentUrl && openExternally(currentUrl)}
        />
      </div>

      {error && (
        <p role="alert" className="border-b border-border bg-sidebar px-3 py-1 text-xs text-critical">
          {error}
        </p>
      )}

      {currentUrl ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {isLoading && (
            <div
              role="status"
              aria-label="Loading page"
              className="h-0.5 w-full flex-none bg-accent"
            />
          )}
          <iframe
            key={`${currentUrl}#${reloadKey}`}
            title={browserTitle(currentUrl)}
            src={currentUrl}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            className="min-h-0 w-full flex-1 border-0"
            onLoad={() => setIsLoading(false)}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <Globe size={20} className="text-secondary" />
          <p className="text-secondary">
            Enter a web address above to open a page beside your code.
          </p>
          <p className="max-w-sm text-xs text-secondary">
            Local addresses such as <span className="data">localhost:5193</span> work without{" "}
            <span className="data">http://</span>. Sites that block embedding can be opened in your
            system browser from the toolbar.
          </p>
        </div>
      )}
    </div>
  );
}
