/** In the title bar: going live with one click, and who is here. */
import { Eye, LoaderCircle, Radio, X } from "lucide-react";

import { AgentsHere, FollowedAgent } from "../agents/LiveAgents";
import { runCommand } from "../commands/registry";
import { Hint } from "../components/Hint";
import { Menu } from "../components/Menu";
import { menuFor } from "../menus/registry";
import { useProject } from "../stores/project";
import { colorOf } from "./cursors";
import { Face } from "./Faces";
import { follow, jumpTo, stopFollowing, whereIs } from "./people";
import { others, useCurrentProject, useLive } from "./store";

const MOST = 6;

export function PeopleBar() {
  const project = useCurrentProject();
  const root = useProject((state) => state.root);
  const busy = useLive((state) => state.busy);
  const following = useLive((state) => state.following);
  useLive((state) => state.presences);
  if (!project) {
    if (root === null) return null;
    return (
      <div className="mr-2 flex items-center gap-1.5" data-follow>
        <FollowedAgent />
        <AgentsHere />
        <Hint
          text="Share this folder with people on your Tailscale network"
          command="marrow.live.go"
        >
          <button
            type="button"
            disabled={busy}
            data-part="title.live"
            className="flex h-6 items-center gap-1.5 rounded-[3px] px-2 text-xs text-secondary hover:bg-hover hover:text-primary"
            onClick={() => runCommand("marrow.live.go")}
          >
            {busy ? (
              <LoaderCircle size={12} className="motion-safe:animate-spin" />
            ) : (
              <Radio size={12} />
            )}
            Go live
          </button>
        </Hint>
      </div>
    );
  }
  const people = others(project);
  const followed = people.find(({ id }) => id === following);
  const isHere = project.standing.kind === "hosting" || project.standing.kind === "joined";
  return (
    <div className="mr-2 flex items-center gap-1.5" data-follow>
      {followed && (
        <button
          type="button"
          className="flex h-6 items-center gap-1.5 rounded-[3px] bg-active px-2 text-xs"
          title="Stop following"
          onClick={stopFollowing}
        >
          <Eye size={12} style={{ color: colorOf(followed) }} />
          Following {followed.name}
          <X size={11} className="text-secondary" />
        </button>
      )}
      <FollowedAgent />
      <Hint text={isHere ? `${project.name} is live` : "Not connected"} command="marrow.view.live">
        <button
          type="button"
          data-part="title.live"
          className={`flex h-6 items-center gap-1 rounded-[3px] px-1.5 text-xs hover:bg-hover ${isHere ? "text-added" : "text-medium"}`}
          onClick={() => runCommand("marrow.view.live")}
        >
          <Radio size={12} />
          {isHere ? "Live" : "Away"}
        </button>
      </Hint>
      <div data-part="title.people" className="flex items-center gap-1.5">
        {people.slice(0, MOST).map((person) => (
          <Menu key={person.id} entries={() => menuFor("person", { person, project })}>
            <span>
              <Hint
                text={`${person.name}${person.username ? ` (@${person.username})` : ""}, ${person.role === "editor" ? "may edit" : "may look"}. ${whereIs(person)}`}
              >
                <button
                  type="button"
                  aria-label={`Go to ${person.name}`}
                  className={`rounded-full ${person.id === following ? "outline-2 outline-offset-1 outline-primary" : ""}`}
                  onClick={() => jumpTo(person)}
                  onDoubleClick={() => follow(person)}
                >
                  <Face person={person} size={22} title="" />
                </button>
              </Hint>
            </span>
          </Menu>
        ))}
        <AgentsHere />
        {people.length > MOST && (
          <span className="text-xs text-secondary">+{people.length - MOST}</span>
        )}
      </div>
    </div>
  );
}
