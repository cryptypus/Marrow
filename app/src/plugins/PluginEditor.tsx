import {
  Blocks,
  Code2,
  Palette,
  Play,
  Power,
  PowerOff,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { runCommand } from "../commands/registry";
import { renderMarkdown } from "../editors/internals";
import { isValidHexColor, type PluginManifest, type PluginSettingSchema } from "./manifest";
import { setPluginSetting } from "./commands";
import {
  isPluginEnabled,
  pluginCommand,
  pluginHasAppearance,
  pluginSettingsValues,
  usePlugins,
} from "./store";

type TabId = "details" | "contributions" | "settings";

export default function PluginEditor({ id }: { id: string }) {
  const manifests = usePlugins((state) => state.manifests);
  const disabledIds = usePlugins((state) => state.disabledIds);
  const appearanceId = usePlugins((state) => state.appearanceId);
  const allSettings = usePlugins((state) => state.settings);
  const manifest = manifests.find((entry) => entry.id === id);

  const [tab, setTab] = useState<TabId>(() =>
    manifest?.settings?.length ? "settings" : "details",
  );

  if (!manifest) {
    return (
      <div className="flex h-full flex-col items-start justify-center gap-3 p-8 text-secondary">
        <p>Plugin “{id}” is no longer installed.</p>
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

  const enabled = isPluginEnabled(manifest.id, {
    manifests,
    disabledIds,
    appearanceId,
    settings: allSettings,
    appearanceOverrides: {},
  });
  const hasTheme = pluginHasAppearance(manifest);
  const isActiveTheme = enabled && appearanceId === manifest.id;
  const hasSettings = (manifest.settings?.length ?? 0) > 0;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-editor">
      <header className="flex flex-none flex-wrap items-start gap-4 border-b border-border px-6 py-5">
        <div className="grid h-12 w-12 flex-none place-items-center rounded-[5px] border border-border bg-sidebar text-secondary">
          <Blocks size={26} strokeWidth={1.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[18px] font-semibold text-primary">{manifest.name}</h1>
            {manifest.version && (
              <span className="rounded-[3px] border border-border px-1.5 py-0.5 text-xs text-secondary">
                v{manifest.version}
              </span>
            )}
            <span className="data text-xs text-secondary">{manifest.id}</span>
            {!enabled && (
              <span className="rounded-[3px] border border-border px-1.5 py-0.5 text-xs text-secondary">
                Disabled
              </span>
            )}
            {isActiveTheme && (
              <span className="rounded-[3px] bg-accent px-1.5 py-0.5 text-xs text-on-accent">
                Active theme
              </span>
            )}
          </div>
          {manifest.author && (
            <p className="mt-0.5 text-xs text-secondary">By {manifest.author}</p>
          )}
          {manifest.description && (
            <p className="mt-1.5 max-w-2xl text-sm text-primary">{manifest.description}</p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="button"
              onClick={() =>
                runCommand(enabled ? "marrow.plugins.disable" : "marrow.plugins.enable", {
                  id: manifest.id,
                })
              }
            >
              {enabled ? <PowerOff size={14} /> : <Power size={14} />}
              {enabled ? "Disable" : "Enable"}
            </button>
            {enabled && hasTheme && (
              <button
                type="button"
                className={isActiveTheme ? "button" : "button button-primary"}
                onClick={() =>
                  runCommand("marrow.plugins.applyAppearance", {
                    id: isActiveTheme ? null : manifest.id,
                  })
                }
              >
                <Palette size={14} />
                {isActiveTheme ? "Use Marrow settings" : "Apply Theme"}
              </button>
            )}
            <button
              type="button"
              className="button"
              onClick={() => runCommand("marrow.plugins.editSource", { id: manifest.id })}
            >
              <Code2 size={14} />
              View JSON
            </button>
            <button
              type="button"
              className="button"
              onClick={() => runCommand("marrow.plugins.remove", { id: manifest.id })}
            >
              <Trash2 size={14} />
              Uninstall
            </button>
          </div>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Plugin sections"
        className="flex flex-none gap-5 border-b border-border px-6"
      >
        {(
          [
            ["details", "Details"],
            ["contributions", "Feature Contributions"],
            ...(hasSettings ? ([["settings", "Settings"]] as const) : []),
          ] as const
        ).map(([idTab, label]) => (
          <button
            key={idTab}
            type="button"
            role="tab"
            aria-selected={tab === idTab}
            className={`relative py-2 text-xs font-semibold ${
              tab === idTab ? "text-primary" : "text-secondary hover:text-primary"
            }`}
            onClick={() => setTab(idTab)}
          >
            {label}
            {tab === idTab && (
              <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" />
            )}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 px-6 py-5">
        {tab === "details" && <DetailsTab manifest={manifest} />}
        {tab === "contributions" && <ContributionsTab manifest={manifest} enabled={enabled} />}
        {tab === "settings" && <SettingsTab manifest={manifest} enabled={enabled} />}
      </div>
    </div>
  );
}

function DetailsTab({ manifest }: { manifest: PluginManifest }) {
  const readmeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = readmeRef.current;
    if (!node || !manifest.readme) return;
    const fragment = renderMarkdown(manifest.readme);
    // Strip images so untrusted plugin READMEs cannot make remote network requests.
    for (const img of fragment.querySelectorAll("img")) {
      img.replaceWith(img.alt || "[image omitted]");
    }
    node.replaceChildren(fragment);
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href)) {
        runCommand("marrow.browser.new", { url: href });
      }
    };
    node.addEventListener("click", onClick);
    node.addEventListener("auxclick", onClick);
    return () => {
      node.removeEventListener("click", onClick);
      node.removeEventListener("auxclick", onClick);
    };
  }, [manifest.readme]);

  if (manifest.readme) {
    return (
      <div
        ref={readmeRef}
        className="prose max-w-3xl space-y-3 text-sm text-primary [&_code]:font-mono [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_ul]:list-disc [&_ul]:pl-5"
      />
    );
  }
  return (
    <div className="max-w-2xl space-y-3 text-sm text-secondary">
      <p>{manifest.description ?? "Local Marrow plugin installed from a JSON manifest."}</p>
      <dl className="grid grid-cols-[120px_1fr] gap-y-1.5 text-xs">
        <dt className="text-secondary">Plugin ID</dt>
        <dd className="data text-primary">{manifest.id}</dd>
        <dt className="text-secondary">API version</dt>
        <dd className="text-primary">{manifest.apiVersion}</dd>
        <dt className="text-secondary">Commands</dt>
        <dd className="text-primary">{manifest.commands.length}</dd>
        <dt className="text-secondary">Settings</dt>
        <dd className="text-primary">{manifest.settings?.length ?? 0}</dd>
        <dt className="text-secondary">Appearance</dt>
        <dd className="text-primary">{pluginHasAppearance(manifest) ? "Yes" : "No"}</dd>
      </dl>
    </div>
  );
}

function ContributionsTab({ manifest, enabled }: { manifest: PluginManifest; enabled: boolean }) {
  const appearance = manifest.appearance;
  return (
    <div className="max-w-3xl space-y-6">
      {manifest.commands.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            Commands ({manifest.commands.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.commands.map((command) => {
              const fullId = pluginCommand(manifest.id, command.id);
              const kb = manifest.keybindings?.find((entry) => entry.command === command.id);
              return (
                <div key={command.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-primary">{command.title}</div>
                    <div className="data text-secondary">{fullId}</div>
                  </div>
                  {kb && (
                    <kbd className="data rounded-[3px] border border-border bg-sidebar px-1.5 py-0.5 text-[11px] text-secondary">
                      {kb.key}
                    </kbd>
                  )}
                  <button
                    type="button"
                    className="button"
                    disabled={!enabled}
                    onClick={() => runCommand(fullId)}
                  >
                    <Play size={12} />
                    Run
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {manifest.webviews && manifest.webviews.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            Webview Tabs ({manifest.webviews.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.webviews.map((view) => (
              <div key={view.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-primary">{view.title}</div>
                  <div className="data text-secondary">
                    plugin.{manifest.id}.webview.{view.id}
                  </div>
                </div>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={!enabled}
                  onClick={() => runCommand(`plugin.${manifest.id}.webview.${view.id}`)}
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {manifest.panels && manifest.panels.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            Dialogs ({manifest.panels.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.panels.map((panel) => (
              <div key={panel.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-primary">{panel.title}</div>
                  <div className="truncate text-secondary">{panel.text}</div>
                </div>
                <button
                  type="button"
                  className="button"
                  disabled={!enabled}
                  onClick={() => runCommand(`plugin.${manifest.id}.panel.${panel.id}`)}
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {appearance?.colors && Object.keys(appearance.colors).length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">Theme Colors</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {Object.entries(appearance.colors).map(([name, hex]) => (
              <div
                key={name}
                className="flex items-center gap-2 rounded-[3px] border border-border bg-sidebar px-2.5 py-1.5 text-xs"
              >
                <span
                  aria-hidden
                  className="h-4 w-4 flex-none rounded-[2px] border border-border"
                  style={{ backgroundColor: hex }}
                />
                <span className="min-w-0 flex-1 truncate text-primary">{name}</span>
                <span className="data text-[11px] text-secondary">{hex}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {manifest.snippets && manifest.snippets.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            Snippets ({manifest.snippets.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.snippets.map((snippet, index) => (
              <div
                key={`${snippet.language}:${snippet.prefix}:${index}`}
                className="flex items-center gap-3 px-3 py-2 text-xs"
              >
                <span className="data font-semibold text-primary">{snippet.prefix}</span>
                <span className="rounded-[3px] border border-border bg-sidebar px-1.5 py-0.5 text-[11px] text-secondary">
                  {snippet.language}
                </span>
                {snippet.description && (
                  <span className="truncate text-secondary">{snippet.description}</span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {manifest.codeLens && manifest.codeLens.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            CodeLens ({manifest.codeLens.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.codeLens.map((lens, index) => (
              <div
                key={`${lens.language}:${lens.command}:${index}`}
                className="flex items-center gap-3 px-3 py-2 text-xs"
              >
                <span className="font-semibold text-primary">{lens.title}</span>
                <span className="data text-secondary">/{lens.pattern}/</span>
                <span className="ml-auto rounded-[3px] border border-border bg-sidebar px-1.5 py-0.5 text-[11px] text-secondary">
                  {lens.language}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {manifest.decorations && manifest.decorations.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold text-secondary">
            Decorations ({manifest.decorations.length})
          </h2>
          <div className="divide-y divide-border rounded-[3px] border border-border">
            {manifest.decorations.map((dec) => (
              <div key={dec.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                <span className="font-semibold text-primary">{dec.id}</span>
                <span className="data text-secondary">/{dec.pattern}/</span>
                <span className="ml-auto rounded-[3px] border border-border bg-sidebar px-1.5 py-0.5 text-[11px] text-secondary">
                  {dec.language}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function SettingsTab({ manifest, enabled }: { manifest: PluginManifest; enabled: boolean }) {
  const state = usePlugins();
  const values = pluginSettingsValues(manifest, state);
  const hasThemeColor = manifest.settings?.some((s) => s.themeColor !== undefined);
  const isActiveTheme = enabled && state.appearanceId === manifest.id;

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-secondary">
          Changes save automatically on this device.
          {hasThemeColor && !isActiveTheme
            ? " Apply this plugin's theme to preview color changes live."
            : ""}
        </p>
        <button
          type="button"
          className="button"
          onClick={() => runCommand("marrow.plugins.resetSettings", { id: manifest.id })}
        >
          <RotateCcw size={13} />
          Reset to Defaults
        </button>
      </div>

      <div className="divide-y divide-border rounded-[3px] border border-border">
        {(manifest.settings ?? []).map((schema) => (
          <SettingRow
            key={schema.id}
            pluginId={manifest.id}
            schema={schema}
            value={values[schema.id] ?? schema.default}
            autoActivateTheme={enabled && schema.themeColor !== undefined && !isActiveTheme}
          />
        ))}
      </div>
    </div>
  );
}

function SettingRow({
  pluginId,
  schema,
  value,
  autoActivateTheme,
}: {
  pluginId: string;
  schema: PluginSettingSchema;
  value: string | number | boolean;
  autoActivateTheme: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(String(value));
  }

  const apply = (next: string | number | boolean) => {
    setPluginSetting(pluginId, schema.id, next);
    if (autoActivateTheme) {
      runCommand("marrow.plugins.applyAppearance", { id: pluginId });
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs font-semibold text-primary">
          <span>{schema.title}</span>
          {schema.themeColor && (
            <span className="data rounded-[3px] border border-border bg-sidebar px-1 py-0.5 text-[10px] font-normal text-secondary">
              --{schema.themeColor}
            </span>
          )}
        </div>
        {schema.description && (
          <p className="mt-0.5 text-xs text-secondary">{schema.description}</p>
        )}
      </div>

      <div className="flex flex-none items-center gap-2">
        {schema.type === "boolean" && (
          <input
            type="checkbox"
            aria-label={schema.title}
            checked={Boolean(value)}
            onChange={(event) => apply(event.target.checked)}
            className="h-4 w-4 accent-accent"
          />
        )}

        {schema.type === "color" && (
          <>
            <input
              type="color"
              aria-label={`${schema.title} color picker`}
              value={isValidHexColor(String(value), false) ? String(value) : String(value).slice(0, 7)}
              onChange={(event) => apply(event.target.value)}
              className="h-7 w-9 cursor-pointer rounded-[3px] border border-border bg-sidebar p-0.5"
            />
            <input
              type="text"
              aria-label={schema.title}
              value={draft}
              spellCheck={false}
              onChange={(event) => {
                const next = event.target.value;
                setDraft(next);
                if (isValidHexColor(next.trim(), true)) apply(next.trim());
              }}
              className="field data h-7 w-24 text-xs"
            />
          </>
        )}

        {schema.type === "string" && (
          <input
            type="text"
            aria-label={schema.title}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              apply(event.target.value);
            }}
            className="field h-7 w-52 text-xs"
          />
        )}

        {schema.type === "number" && (
          <input
            type="number"
            aria-label={schema.title}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              const parsed = Number(event.target.value);
              if (Number.isFinite(parsed)) apply(parsed);
            }}
            className="field data h-7 w-24 text-xs"
          />
        )}

        {schema.type === "select" && (
          <select
            aria-label={schema.title}
            value={String(value)}
            onChange={(event) => apply(event.target.value)}
            className="field h-7 min-w-36 text-xs"
          >
            {(schema.options ?? []).map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
