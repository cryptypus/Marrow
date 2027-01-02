import {
  Archive,
  Blocks,
  Bot,
  Bug,
  Files,
  FlaskConical,
  GitBranch,
  type LucideIcon,
  Package,
  Search,
  Settings,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";

import { useEffect } from "react";
import { toReview, useAgents } from "../agents/store";
import { runCommand } from "../commands/registry";
import { useCompilers } from "../compilers/store";
import { useGit } from "../git/store";
import { VIEWS, type ViewId } from "../layout/shell";
import { ProfileAvatar } from "../live/Faces";
import { loadProfile, useProfile } from "../live/profile";
import { useLive } from "../live/store";
import { useShell } from "../stores/shell";
import { testCounts, useTesting } from "../testing/store";
import { Hint } from "./Hint";
import { Menu } from "./Menu";
import { partMenu } from "./parts";

export const VIEW_INFO: Record<ViewId, { title: string; icon: LucideIcon; command: string }> = {
  explorer: { title: "Explorer", icon: Files, command: "workbench.view.explorer" },
  search: { title: "Search", icon: Search, command: "workbench.view.search" },
  git: { title: "Source control", icon: GitBranch, command: "workbench.view.scm" },
  debug: { title: "Run and debug", icon: Bug, command: "workbench.view.debug" },
  testing: { title: "Testing", icon: FlaskConical, command: "workbench.view.testing" },
  workflows: { title: "Workflows", icon: Workflow, command: "marrow.view.workflows" },
  addons: { title: "Addons", icon: Package, command: "marrow.view.addons" },
  plugins: { title: "Plugins", icon: Blocks, command: "workbench.view.extensions" },
  live: { title: "Live", icon: Users, command: "marrow.view.live" },
  agents: { title: "Agents", icon: Bot, command: "marrow.view.agents" },
  backups: { title: "Backups", icon: Archive, command: "marrow.view.backups" },
  compilers: { title: "Toolchains", icon: Wrench, command: "marrow.view.compilers" },
};

export function ActivityBar() {
  const { sidebar } = useShell((state) => state.layout);
  const toggleSidebar = useShell((state) => state.toggleSidebar);
  const changes = useGit((state) => state.status?.changes.length ?? 0);
  /** What waits for me: people at the door, and changes that nobody could put together. */
  const waiting = useLive(({ projects, history }) =>
    Object.values(projects).reduce(
      (sum, { requests }) => sum + requests.length,
      history.filter(({ standing }) => standing === "open").length,
    ),
  );
  const hasAgents = useAgents((state) => state.isOn);
  /** Questions of my agents, and work of theirs that nobody has looked at. */
  const forAgents = useAgents(({ view }) =>
    view ? view.questions.length + toReview(view).length : 0,
  );
  const missingTools = useCompilers((state) => state.report?.installPlan.length ?? 0);
  const failedTests = useTesting((state) => testCounts(state.suites).failed);
  const profile = useProfile((state) => state.profile);
  const profileOpen = useProfile((state) => state.open);
  useEffect(() => {
    void loadProfile();
  }, []);
  const profileLabel = [
    profile.displayName,
    profile.username ? `@${profile.username}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const profileName = profile.displayName || profile.username;
  return (
    <Menu entries={(target) => partMenu(target)}>
      <nav
        aria-label="Views"
        data-region="activity"
        data-part="activity"
        className="flex w-12 flex-none flex-col items-center gap-0.5 py-1"
      >
      {VIEWS.filter((view) => view !== "agents" || hasAgents).map((view) => {
        const active = sidebar.visible && sidebar.view === view;
        const { title, icon: Icon, command } = VIEW_INFO[view];
        return (
          <Hint key={view} text={title} command={command} side="right">
            <button
              type="button"
              aria-label={title}
              data-part={`activity.${view}`}
              aria-pressed={active}
              className={`relative grid h-11 w-full place-items-center ${
                active ? "text-primary" : "text-secondary hover:text-primary"
              }`}
              onClick={() => (active ? toggleSidebar() : runCommand(command))}
            >
              {active && (
                <span aria-hidden className="absolute inset-y-1.5 left-0 w-0.5 bg-accent" />
              )}
              <Icon size={22} strokeWidth={1.5} />
              {view === "git" && changes > 0 && (
                <span
                  aria-hidden
                  data-part="activity.badges"
                  className="absolute right-1.5 bottom-1.5 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-on-accent"
                >
                  {changes > 99 ? "99+" : changes}
                </span>
              )}
              {view === "live" && waiting > 0 && (
                <span
                  aria-hidden
                  data-part="activity.badges"
                  className="absolute right-1.5 bottom-1.5 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-on-accent"
                >
                  {waiting > 99 ? "99+" : waiting}
                </span>
              )}
              {view === "agents" && forAgents > 0 && (
                <span
                  aria-hidden
                  data-part="activity.badges"
                  className="absolute right-1.5 bottom-1.5 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-on-accent"
                >
                  {forAgents > 99 ? "99+" : forAgents}
                </span>
              )}
              {view === "testing" && failedTests > 0 && (
                <span
                  aria-hidden
                  data-part="activity.badges"
                  className="absolute right-1.5 bottom-1.5 min-w-4 rounded-full bg-critical px-1 text-center text-[10px] leading-4 font-semibold text-on-accent"
                >
                  {failedTests > 99 ? "99+" : failedTests}
                </span>
              )}
              {view === "compilers" && missingTools > 0 && (
                <span
                  aria-hidden
                  data-part="activity.badges"
                  className="absolute right-1.5 bottom-1.5 min-w-4 rounded-full bg-medium px-1 text-center text-[10px] leading-4 font-semibold text-background"
                >
                  {missingTools}
                </span>
              )}
            </button>
          </Hint>
        );
      })}
      <Hint
        text={profileLabel ? `Profile (${profileLabel})` : "Profile"}
        command="marrow.profile.open"
        side="right"
      >
        <button
          type="button"
          aria-label="Profile"
          aria-pressed={profileOpen}
          data-part="activity.profile"
          className={`mt-auto grid h-11 w-full place-items-center ${
            profileOpen ? "text-primary" : "text-secondary hover:text-primary"
          }`}
          onClick={() => runCommand("marrow.profile.open")}
        >
          <ProfileAvatar avatar={profile.avatar} name={profileName} size={22} />
        </button>
      </Hint>
      <Hint text="Settings" command="workbench.action.openSettings" side="right">
        <button
          type="button"
          aria-label="Settings"
          data-part="activity.settings"
          className="grid h-11 w-full place-items-center text-secondary hover:text-primary"
          onClick={() => runCommand("workbench.action.openSettings")}
        >
          <Settings size={22} strokeWidth={1.5} />
        </button>
      </Hint>
      </nav>
    </Menu>
  );
}
