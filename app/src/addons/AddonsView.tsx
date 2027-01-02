import {
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Package,
  Power,
  PowerOff,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { IconButton } from "../components/IconButton";
import type { ViewProps } from "../components/Sidebar";
import { loadAddonCatalog } from "./catalog";
import { installAddon, setAddonEnabled, uninstallAddon, useAddons } from "./store";

export function AddonsView({ tools }: ViewProps) {
  const { installed, catalog, installingId } = useAddons();
  const [query, setQuery] = useState("");
  const [installedOpen, setInstalledOpen] = useState(true);
  const [availableOpen, setAvailableOpen] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const refreshCatalog = async () => {
    setRefreshing(true);
    try {
      const latest = await loadAddonCatalog();
      useAddons.setState({ catalog: latest.addons });
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    let active = true;
    void loadAddonCatalog().then((latest) => {
      if (active) useAddons.setState({ catalog: latest.addons });
    });
    return () => {
      active = false;
    };
  }, []);

  const installedIds = useMemo(() => new Set(installed.map((a) => a.manifest.id)), [installed]);
  const q = query.trim().toLowerCase();

  const filteredInstalled = useMemo(
    () =>
      q
        ? installed.filter(
            (a) =>
              a.manifest.name.toLowerCase().includes(q) ||
              a.manifest.id.toLowerCase().includes(q) ||
              a.manifest.description.toLowerCase().includes(q),
          )
        : installed,
    [installed, q],
  );

  const filteredCatalog = useMemo(
    () =>
      q
        ? catalog.filter(
            (a) =>
              a.name.toLowerCase().includes(q) ||
              a.id.toLowerCase().includes(q) ||
              a.description.toLowerCase().includes(q) ||
              a.tags.some((t) => t.toLowerCase().includes(q)),
          )
        : catalog,
    [catalog, q],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tools &&
        createPortal(
          <IconButton
            icon={RefreshCw}
            label="Refresh addon catalog"
            disabled={refreshing}
            onClick={() => void refreshCatalog()}
          />,
          tools,
        )}

      <div className="flex-none px-3 pb-2">
        <input
          type="search"
          aria-label="Search addons"
          placeholder="Search addons (PlatformIO, GitLens…)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="field h-7 w-full text-xs"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-t border-border first:border-t-0">
          <button
            type="button"
            aria-expanded={installedOpen}
            className="flex h-7 w-full items-center gap-1 px-2 text-xs font-semibold text-secondary hover:bg-hover hover:text-primary"
            onClick={() => setInstalledOpen((v) => !v)}
          >
            {installedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>Installed</span>
            <span className="ml-auto rounded-full bg-hover px-1.5 text-[11px] font-normal">
              {filteredInstalled.length}
            </span>
          </button>
          {installedOpen && (
            <div className="px-2 pb-2">
              {filteredInstalled.length === 0 ? (
                <p className="px-2 py-1 text-xs text-secondary">
                  {installed.length === 0
                    ? "No addons installed. Install PlatformIO or GitLens from the repository below."
                    : `No installed addons match “${query}”.`}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {filteredInstalled.map((item) => (
                    <div
                      key={item.manifest.id}
                      className="rounded-[3px] border border-border bg-panel p-2 text-xs"
                    >
                      <div className="flex items-center gap-1.5">
                        <Package size={14} className="flex-none text-accent" />
                        <span className="truncate font-semibold text-primary">
                          {item.manifest.name}
                        </span>
                        <span className="data text-[10px] text-secondary">
                          v{item.manifest.version}
                        </span>
                        <div className="ml-auto flex items-center gap-0.5">
                          <IconButton
                            icon={item.enabled ? PowerOff : Power}
                            label={
                              item.enabled
                                ? `Disable ${item.manifest.name}`
                                : `Enable ${item.manifest.name}`
                            }
                            onClick={() => setAddonEnabled(item.manifest.id, !item.enabled)}
                          />
                          <IconButton
                            icon={Trash2}
                            label={`Uninstall ${item.manifest.name}`}
                            onClick={() => uninstallAddon(item.manifest.id)}
                          />
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-secondary">{item.manifest.description}</p>
                      {item.grantedPermissions.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-secondary">
                          <ShieldCheck size={11} className="text-added" />
                          {item.grantedPermissions.map((perm) => (
                            <span
                              key={perm}
                              className="data rounded bg-hover px-1 py-0.5 text-[10px]"
                            >
                              {perm}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="border-t border-border">
          <button
            type="button"
            aria-expanded={availableOpen}
            className="flex h-7 w-full items-center gap-1 px-2 text-xs font-semibold text-secondary hover:bg-hover hover:text-primary"
            onClick={() => setAvailableOpen((v) => !v)}
          >
            {availableOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span>Repository Addons</span>
            <span className="ml-auto rounded-full bg-hover px-1.5 text-[11px] font-normal">
              {filteredCatalog.length}
            </span>
          </button>
          {availableOpen && (
            <div className="space-y-1.5 px-2 pb-3">
              {filteredCatalog.map((entry) => {
                const isInstalled = installedIds.has(entry.id);
                const busy = installingId === entry.id;
                return (
                  <div
                    key={entry.id}
                    className="rounded-[3px] border border-border bg-panel p-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-primary">{entry.name}</span>
                        <span className="data ml-1.5 text-[10px] text-secondary">
                          v{entry.version}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={isInstalled ? `Update ${entry.name}` : `Install ${entry.name}`}
                        className={`button h-6 px-2 text-[11px] ${
                          isInstalled ? "" : "button-primary"
                        }`}
                        onClick={() => void installAddon(entry)}
                      >
                        {busy ? (
                          <LoaderCircle size={11} className="motion-safe:animate-spin" />
                        ) : isInstalled ? (
                          "Installed"
                        ) : (
                          "Install"
                        )}
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-secondary">{entry.description}</p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
