import { ArrowLeft, ArrowRight, Globe, House, RotateCw, Settings2, Shield } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { host, messageOf, type BrowserAction } from "../host/bridge";
import { destination, engines } from "./destination";
import { normalizeBrowserUrl } from "./url";

const initial = location.hash.slice(1);
const inputStyle = "rounded border border-control-border bg-editor px-2 py-1 text-primary";
const button = "rounded px-2 py-1 hover:bg-hover disabled:opacity-40";

function send(action: BrowserAction) {
  const height = document.querySelector("header")?.offsetHeight ?? 48;
  return host.browserControl(action, Math.ceil(height * devicePixelRatio));
}

export function BrowserWindow() {
  const bar = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(initial);
  const [url, setUrl] = useState("");
  const [settings, setSettings] = useState(false);
  const [privateMode, setPrivate] = useState(false);
  const [error, setError] = useState("");
  const [engine, setEngine] = useState<keyof typeof engines>(() => {
    const saved = localStorage.getItem("browser.engine");
    return saved === "Google" || saved === "Bing" ? saved : "DuckDuckGo";
  });
  const [home, setHome] = useState(localStorage.getItem("browser.home") ?? "");
  const [zoom, setZoom] = useState(100);
  const [cookies, setCookies] = useState<string[]>();
  const [confirm, setConfirm] = useState(false);
  const active = Boolean(url);
  const origin = active ? new URL(url).origin : "";


  async function execute(action: BrowserAction) {
    setError("");
    try {
      const result = await send(action);
      if (action.kind === "go") {
        resetCookies();
        setAddress(action.url);
        setUrl(action.url);
        setSettings(false);
        field.current?.blur();
      } else if (action.kind === "cookies") {
        setConfirm(false);
        setCookies(action.clear ? undefined : result);
      } else if (action.kind === "zoom") setZoom(Math.round(action.scale * 100));
    } catch (e) {
      setError(messageOf(e));
    }
  }

  function go(raw: string) {
    const target = destination(raw, engine);
    if (!target) return setError("Enter a web address or search terms.");
    void execute({ kind: "go", url: target, private: privateMode });
  }

  const openInitial = useEffectEvent(() => go(initial));
  useEffect(() => {
    if (initial) queueMicrotask(openInitial);
    else field.current?.focus();
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        field.current?.select();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function resetCookies() {
    setCookies(undefined);
    setConfirm(false);
  }

  useEffect(() => {
    if (!active || !bar.current) return;
    const observer = new ResizeObserver(() => {
      void send({ kind: "resize" }).catch((e: unknown) => setError(messageOf(e)));
    });
    observer.observe(bar.current);
    observer.observe(document.documentElement);
    let stopped = false;
    let pending = false;
    const timer = window.setInterval(async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const [next] = await send({ kind: "status" });
        if (!stopped && next && /^https?:/.test(next)) {
          if (next !== url) { setCookies(undefined); setConfirm(false); }
          setUrl(next);
          if (document.activeElement !== field.current) setAddress(next);
        }
      } catch (e) {
        if (!stopped) setError(messageOf(e));
      } finally {
        pending = false;
      }
    }, 600);
    return () => {
      stopped = true;
      observer.disconnect();
      clearInterval(timer);
    };
  }, [active, url]);

  return (
    <main className="flex h-screen flex-col bg-background text-sm text-primary">
      <header ref={bar} className="border-b border-border bg-panel">
        <form className="flex items-center gap-1 p-2" onSubmit={(e) => { e.preventDefault(); go(address); }}>
          {([["back", ArrowLeft], ["forward", ArrowRight], ["reload", RotateCw]] as const).map(([kind, Icon]) => (
            <button type="button" key={kind} className={button} title={kind} aria-label={kind}
              disabled={!active} onClick={() => void execute({ kind })}><Icon size={16} /></button>
          ))}
          <button type="button" className={button} aria-label="Home" title="Home" disabled={!normalizeBrowserUrl(home)}
            onClick={() => go(home)}><House size={16} /></button>
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-border bg-editor px-3 py-1.5 focus-within:border-accent">
            {privateMode ? <Shield size={15} className="text-accent" /> : <Globe size={15} />}
            <input className="min-w-0 flex-1 bg-transparent outline-none" ref={field} aria-label="Address"
              placeholder={`Search ${engine} or enter an address`} value={address}
              spellCheck={false} autoComplete="off" onFocus={e => e.target.select()}
              onChange={e => setAddress(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") { setAddress(url); e.currentTarget.blur(); } }} />
            <button aria-label="Go" className="text-accent"><ArrowRight size={15} /></button>
          </label>
          <button type="button" className={button} title="Browser settings" aria-label="Browser settings"
            aria-expanded={settings} onClick={() => { resetCookies(); setSettings(!settings); }}><Settings2 size={17} /></button>
        </form>
        {settings && <section className="max-h-[55vh] space-y-3 overflow-auto border-t border-border p-4">
          <div className="flex flex-wrap items-center gap-3">
            <label>Search <select className={inputStyle} value={engine} onChange={e => {
              setEngine(e.target.value as keyof typeof engines);
              localStorage.setItem("browser.engine", e.target.value);
            }}>{Object.keys(engines).map(name => <option key={name}>{name}</option>)}</select></label>
            <label>Zoom <select className={inputStyle} value={zoom} disabled={!active}
              onChange={e => void execute({ kind: "zoom", scale: Number(e.target.value) / 100 })}>
              {[50,75,90,100,110,125,150,175,200].map(n => <option key={n} value={n}>{n}%</option>)}
            </select></label>
            <label><input type="checkbox" disabled={active} checked={privateMode}
              onChange={e => setPrivate(e.target.checked)} /> Private window</label>
          </div>
          <label className="flex items-center gap-2">Home page
            <input className={inputStyle + " flex-1"} value={home} placeholder="example.com"
              onChange={e => setHome(e.target.value)} onBlur={() => {
                const valid = normalizeBrowserUrl(home);
                if (home && (!valid || !destination(home, engine))) {
                  setError("Enter a valid home page.");
                  return;
                }
                localStorage.setItem("browser.home", valid ?? "");
                setError("");
              }} />
          </label>
          {active && <div className="space-y-2 border-t border-border pt-2">
            <div className="flex items-center gap-2"><span className="truncate">{origin}</span>
              <button className={button} onClick={() => void execute({kind:"cookies",origin,clear:false})}>Show cookies</button>
            </div>
            {cookies && <p className="break-all select-text">{cookies.join(", ") || "No cookies for this address."}</p>}
            {!!cookies?.length && (confirm ? <div>Removing matching cookies may sign you out on related sites.
              <button className={button + " text-critical"} onClick={() => void execute({kind:"cookies",origin,clear:true})}>Remove cookies</button>
              <button className={button} onClick={() => setConfirm(false)}>Cancel</button>
            </div> : <button className={button} onClick={() => setConfirm(true)}>Clear cookies…</button>)}
          </div>}
        </section>}
        {error && <p role="alert" className="px-4 pb-2 text-critical">{error}</p>}
      </header>
      {!active && <section className="flex flex-1 flex-col items-center justify-center gap-3">
        <Globe className="text-accent" size={36} strokeWidth={1.4} />
        <h1 className="text-xl">Marrow Browser</h1>
        <p>Enter an address above or search with {engine}.</p>
        <button className={button} aria-pressed={privateMode} onClick={() => setPrivate(!privateMode)}>
          {privateMode ? "Private browsing on · Switch to regular" : "Browse privately"}
        </button>
      </section>}
    </main>
  );
}
