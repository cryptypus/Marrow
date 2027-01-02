import { type ComponentType, useState } from "react";

import { AddonsView } from "../addons/AddonsView";
import { AgentsView } from "../agents/AgentsView";
import { BackupsView } from "../backups/BackupsView";
import { CompilersView } from "../compilers/CompilersView";
import { DebugView } from "../debug/DebugView";
import { GitView } from "../git/GitView";
import type { ViewId } from "../layout/shell";
import { LiveView } from "../live/LiveView";
import { PluginsView } from "../plugins/PluginsView";
import { useShell } from "../stores/shell";
import { TestingView } from "../testing/TestingView";
import { ExplorerView } from "../views/ExplorerView";
import { SearchView } from "../views/SearchView";
import { WorkflowsView } from "../workflows/WorkflowsView";
import { VIEW_INFO } from "./ActivityBar";
import { Fault } from "./Fault";
import { Sash } from "./Sash";

export interface ViewProps {
  /** Where the view puts its own buttons, beside the title. */
  tools: HTMLElement | null;
}

const CONTENT: Record<ViewId, ComponentType<ViewProps>> = {
  explorer: ExplorerView,
  search: SearchView,
  git: GitView,
  debug: DebugView,
  testing: TestingView,
  workflows: WorkflowsView,
  addons: AddonsView,
  plugins: PluginsView,
  live: LiveView,
  agents: AgentsView,
  backups: BackupsView,
  compilers: CompilersView,
};

export function Sidebar() {
  const { view, width } = useShell((state) => state.layout.sidebar);
  const resize = useShell((state) => state.resizeSidebar);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const Content = CONTENT[view];
  return (
    <aside
      data-region="sidebar"
      aria-label={VIEW_INFO[view].title}
      className="relative flex min-h-0 flex-none flex-col bg-sidebar"
      style={{ width, maxWidth: "70%" }}
    >
      <div data-part="sidebar" className="group/title flex h-9 flex-none items-center pr-2 pl-5">
        <h2 className="truncate text-xs text-secondary">{VIEW_INFO[view].title}</h2>
        <div ref={setTools} className="ml-auto flex items-center gap-0.5" />
      </div>
      <div data-view={view} className="flex min-h-0 flex-1 flex-col">
        <Fault key={view}>
          <Content tools={tools} />
        </Fault>
      </div>
      <Sash
        label="Resize side bar"
        direction="row"
        className="-right-0.5"
        onMove={(delta) => resize(useShell.getState().layout.sidebar.width + delta)}
      />
    </aside>
  );
}
