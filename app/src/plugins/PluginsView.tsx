import {
  Blocks,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FolderPlus,
  Palette,
  Power,
  PowerOff,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import type { ViewProps } from "../components/Sidebar";
import type { PluginManifest, PluginTreeItem } from "./manifest";
import { PluginWebviewSurface } from "./PluginWebview";
import { pluginCommand, pluginHasAppearance, usePlugins } from "./store";

function matches(manifest: PluginManifest, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    manifest.name.toLowerCase().includes(q) ||
    manifest.id.toLowerCase().includes(q) ||
    (manifest.description?.toLowerCase().includes(q) ?? false) ||
    (manifest.author?.toLowerCase().includes(q) ?? false)
  );
}

function contributionSummary(manifest: PluginManifest): string[] {
  const items: string[] = [];
  if (manifest.commands.length > 0) {
    items.push(
      manifest.commands.length === 1 ? "1 command" : `${manifest.commands.length} commands`,
    );
  }
  if (pluginHasAppearance(manifest)) items.push("Theme");
  if (manifest.settings?.length) {
    items.push(
      manifest.settings.length === 1 ? "1 setting" : `${manifest.settings.length} settings`,
    );
  }
  if (manifest.keybindings?.length) items.push("Shortcuts");
  if (manifest.webviews?.length) items.push("Webviews");
  if (manifest.sidebarViews?.length || manifest.treeViews?.length) items.push("Views");
  if (manifest.snippets?.length) items.push("Snippets");
  if (manifest.codeLens?.length) items.push("CodeLens");
  if (manifest.decorations?.length) items.push("Decorations");
  if (manifest.panels?.length) items.push("Dialogs");
  return items;
}

export function PluginsView({ tools }: ViewProps) {
  const manifests = usePlugins((state) => state.manifests);
  const disabledIds = usePlugins((state) => state.disabledIds);
  const appearanceId = usePlugins((state) => state.appearanceId);
  const [query, setQuery] = useState("");
  const [enabledOpen, setEnabledOpen] = useState(true);
  const [disabledOpen, setDisabledOpen] = useState(true);

  const filtered = useMemo(
    () => manifests.filter((manifest) => matches(manifest, query)),
    [manifests, query],
  );
  const enabled = useMemo(
    () => filtered.filter((manifest) => !disabledIds.includes(manifest.id)),
    [filtered, disabledIds],
  );
  const disabled = useMemo(
    () => filtered.filter((manifest) => disabledIds.includes(manifest.id)),
    [filtered, disabledIds],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tools &&
        createPortal(
          <>
            <IconButton
              icon={FolderPlus}
              label="Install plugin from file"
              command="marrow.plugins.install"
              onClick={() => runCommand("marrow.plugins.install")}
            />
            <IconButton
              icon={FilePlus2}
              label="Create new plugin"
              command="marrow.plugins.create"
              onClick={() => runCommand("marrow.plugins.create")}
            />
            <IconButton
              icon={Palette}
              label="Choose plugin appearance"
              command="marrow.plugins.appearance"
              onClick={() => runCommand("marrow.plugins.appearance")}
            />
          </>,
          tools,
        )}

      <div className="flex-none px-3 pb-2">
        <input
          type="search"
          aria-label="Search installed plugins"
          placeholder="Search installed plugins"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="field h-7 w-full text-xs"
        />
      </div>

      {manifests.length === 0 ? (
        <div className="flex flex-1 flex-col gap-2.5 px-4 pt-2 text-xs text-secondary">
          <p>
            No plugins installed. Install a local JSON manifest to add commands, shortcuts,
            settings, or themes.
          </p>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              className="button button-primary w-full justify-center"
              onClick={() => runCommand("marrow.plugins.install")}
            >
              Install from File…
            </button>
            <button
              type="button"
              className="button w-full justify-center"
              onClick={() => runCommand("marrow.plugins.create")}
            >
              Create New Plugin…
            </button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <p className="px-4 pt-2 text-xs text-secondary">No installed plugins match “{query}”.</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Section
            title="Enabled"
            count={enabled.length}
            open={enabledOpen}
            onToggle={() => setEnabledOpen((was) => !was)}
          >
            {enabled.map((manifest) => (
              <PluginRow
                key={manifest.id}
                manifest={manifest}
                enabled
                isActiveTheme={appearanceId === manifest.id}
              />
            ))}
          </Section>
          {disabled.length > 0 && (
            <Section
              title="Disabled"
              count={disabled.length}
              open={disabledOpen}
              onToggle={() => setDisabledOpen((was) => !was)}
            >
              {disabled.map((manifest) => (
                <PluginRow
                  key={manifest.id}
                  manifest={manifest}
                  enabled={false}
                  isActiveTheme={false}
                />
              ))}
            </Section>
          )}
          {enabled.flatMap((manifest) => [
            ...(manifest.treeViews ?? []).map((tree) => (
              <PluginTreeSection
                key={`tree:${manifest.id}:${tree.id}`}
                pluginId={manifest.id}
                title={tree.title}
                items={tree.items}
              />
            )),
            ...(manifest.sidebarViews ?? []).map((view) => (
              <PluginSidebarWebviewSection
                key={`view:${manifest.id}:${view.id}`}
                pluginId={manifest.id}
                view={view}
              />
            )),
          ])}
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-border first:border-t-0">
      <button
        type="button"
        aria-expanded={open}
        className="flex h-7 w-full items-center gap-1 px-2 text-xs font-semibold text-secondary hover:bg-hover hover:text-primary"
        onClick={onToggle}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{title}</span>
        <span className="ml-auto rounded-full bg-hover px-1.5 text-[11px] font-normal">
          {count}
        </span>
      </button>
      {open && <div className="flex flex-col">{children}</div>}
    </div>
  );
}

function PluginRow({
  manifest,
  enabled,
  isActiveTheme,
}: {
  manifest: PluginManifest;
  enabled: boolean;
  isActiveTheme: boolean;
}) {
  const summary = contributionSummary(manifest);
  const hasTheme = pluginHasAppearance(manifest);
  return (
    <div
      data-row
      className={`group flex items-start gap-2 px-3 py-2 hover:bg-hover ${enabled ? "" : "opacity-65"}`}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-start gap-2 text-left"
        onClick={() => runCommand("marrow.plugins.open", { id: manifest.id })}
      >
        <Blocks size={16} strokeWidth={1.5} className="mt-0.5 flex-none text-secondary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-semibold text-primary">{manifest.name}</span>
            {manifest.version && (
              <span className="flex-none text-[11px] text-secondary">{manifest.version}</span>
            )}
            {isActiveTheme && (
              <span className="flex-none rounded-[3px] bg-accent px-1 text-[10px] leading-4 text-on-accent">
                Active theme
              </span>
            )}
          </div>
          {manifest.description && (
            <p className="truncate text-xs text-secondary">{manifest.description}</p>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-secondary">
            {manifest.author && <span className="truncate">{manifest.author}</span>}
            {summary.length > 0 && <span className="truncate">{summary.join(" · ")}</span>}
          </div>
        </div>
      </button>
      <div className="flex flex-none items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        {enabled && hasTheme && (
          <IconButton
            icon={Palette}
            size={13}
            label={isActiveTheme ? "Restore Marrow theme" : `Apply ${manifest.name} theme`}
            onClick={() =>
              runCommand("marrow.plugins.applyAppearance", {
                id: isActiveTheme ? null : manifest.id,
              })
            }
          />
        )}
        <IconButton
          icon={enabled ? PowerOff : Power}
          size={13}
          label={enabled ? `Disable ${manifest.name}` : `Enable ${manifest.name}`}
          onClick={() =>
            runCommand(enabled ? "marrow.plugins.disable" : "marrow.plugins.enable", {
              id: manifest.id,
            })
          }
        />
        <IconButton
          icon={Trash2}
          size={13}
          label={`Remove ${manifest.name}`}
          onClick={() => runCommand("marrow.plugins.remove", { id: manifest.id })}
        />
      </div>
    </div>
  );
}

function PluginTreeSection({
  pluginId,
  title,
  items,
}: {
  pluginId: string;
  title: string;
  items: PluginTreeItem[];
}) {
  const [open, setOpen] = useState(true);
  return (
    <Section title={title} count={items.length} open={open} onToggle={() => setOpen((was) => !was)}>
      <div className="py-1">
        {items.map((item) => (
          <TreeNode key={item.id} pluginId={pluginId} item={item} depth={0} />
        ))}
      </div>
    </Section>
  );
}

function TreeNode({
  pluginId,
  item,
  depth,
}: {
  pluginId: string;
  item: PluginTreeItem;
  depth: number;
}) {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = (item.children?.length ?? 0) > 0;
  return (
    <div>
      <button
        type="button"
        className="flex h-6 w-full items-center gap-1.5 pr-3 text-left text-xs text-primary hover:bg-hover"
        style={{ paddingLeft: 12 + depth * 12 }}
        onClick={() => {
          if (hasChildren) setExpanded((was) => !was);
          if (item.command) runCommand(pluginCommand(pluginId, item.command));
        }}
      >
        {hasChildren ? (
          expanded ? (
            <ChevronDown size={13} className="flex-none text-secondary" />
          ) : (
            <ChevronRight size={13} className="flex-none text-secondary" />
          )
        ) : (
          <span className="w-[13px] flex-none" />
        )}
        <span className="truncate">{item.label}</span>
        {item.description && (
          <span className="ml-auto truncate text-[11px] text-secondary">{item.description}</span>
        )}
      </button>
      {hasChildren &&
        expanded &&
        item.children?.map((child) => (
          <TreeNode key={child.id} pluginId={pluginId} item={child} depth={depth + 1} />
        ))}
    </div>
  );
}

function PluginSidebarWebviewSection({
  pluginId,
  view,
}: {
  pluginId: string;
  view: { id: string; title: string; html: string };
}) {
  const [open, setOpen] = useState(true);
  return (
    <Section title={view.title} count={1} open={open} onToggle={() => setOpen((was) => !was)}>
      <div className="h-56 w-full border-t border-border bg-editor">
        <PluginWebviewSurface pluginId={pluginId} view={view} passive />
      </div>
    </Section>
  );
}
