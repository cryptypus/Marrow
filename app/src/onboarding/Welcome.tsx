import { FolderOpen, GitBranch, FilePlus, File, type LucideIcon, X } from "lucide-react";

import { runCommand } from "../commands/registry";
import { useShortcut } from "../commands/shortcuts";
import { IconButton } from "../components/IconButton";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { forgetProject, useSession } from "../stores/session";
import { baseName, parentOf } from "../utils/paths";

/** Shown when no project is open: ways to start, and the projects opened lately. */
export function Welcome() {
  const recent = useSession((state) => state.recent);
  const home = useProject((state) => state.boot.home);
  const place = (path: string) => {
    const parent = parentOf(path);
    return parent.startsWith(home) ? `~${parent.slice(home.length)}` : parent;
  };
  return (
    <div className="@container h-full overflow-y-auto">
      <div className="mx-auto grid max-w-4xl gap-x-16 gap-y-8 px-10 pt-[12vh] pb-10 @2xl:grid-cols-[14rem_1fr]">
        <section aria-label="Start">
          <h1 className="pb-3 text-lg font-semibold">Start</h1>
          <Start icon={FolderOpen} label="Open folder" command="vscode.openFolder" />
          <Start icon={GitBranch} label="Clone a repository" command="git.clone" />
          <Start icon={File} label="Open file" command="workbench.action.files.openFile" />
          <Start
            icon={FilePlus}
            label="New file"
            command="workbench.action.files.newUntitledFile"
          />
          <button
            type="button"
            className="mt-6 text-secondary hover:text-primary"
            onClick={() => runCommand("marrow.setUp")}
          >
            Theme, font and shortcuts
          </button>
        </section>
        <section aria-label="Recent" className="min-w-0">
          <h2 className="pb-3 text-lg font-semibold">Recent</h2>
          {recent.length === 0 && (
            <p className="text-secondary">Projects that you open are listed here.</p>
          )}
          <ul className="-mx-2">
            {recent.map((path) => (
              <li key={path} className="group flex items-center rounded-[3px] pr-1 hover:bg-hover">
                <button
                  type="button"
                  title={path}
                  className="flex h-8 min-w-0 flex-1 items-baseline gap-3 px-2 text-left leading-8"
                  onClick={() => runCommand("vscode.openFolder", { path })}
                >
                  <span className="flex-none">{baseName(path)}</span>
                  <span className="truncate text-xs text-secondary">{place(path)}</span>
                </button>
                <span className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  <IconButton
                    label="Remove from this list"
                    icon={X}
                    onClick={() => run(() => forgetProject(path))}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

interface StartProps {
  icon: LucideIcon;
  label: string;
  command: string;
}

function Start({ icon: Icon, label, command }: StartProps) {
  const shortcut = useShortcut(command);
  return (
    <button
      type="button"
      className="-mx-2 flex h-8 w-[calc(100%+1rem)] items-center gap-2.5 rounded-[3px] px-2 hover:bg-hover"
      onClick={() => runCommand(command)}
    >
      <Icon size={16} className="flex-none text-secondary" />
      {label}
      {shortcut && <span className="ml-auto text-xs text-secondary">{shortcut}</span>}
    </button>
  );
}
