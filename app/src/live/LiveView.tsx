import { History, LoaderCircle, Radio, RefreshCw, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";

import { LiveAgents } from "../agents/LiveAgents";
import { runCommand } from "../commands/registry";
import { installedCompilerVersions, useCompilers } from "../compilers/store";
import { IconButton } from "../components/IconButton";
import { Menu, More } from "../components/Menu";
import type { ViewProps } from "../components/Sidebar";
import {
  type GitPlace,
  host,
  type LiveProject,
  type LiveServer,
  type Person,
  type Resolution,
} from "../host/bridge";
import { useGit } from "../git/store";
import { menuFor } from "../menus/registry";
import { run } from "../stores/notifications";
import { useProject } from "../stores/project";
import { useSettings } from "../stores/settings";
import { Face } from "./Faces";
import { canCompare, compareVersions, inWords } from "./history";
import { jumpTo, whereIs } from "./people";
import { useDifferences } from "./Sheets";
import {
  askToJoin,
  cancelJoining,
  discardCopy,
  filesOnTheirWay,
  isUnsaved,
  lookForServers,
  others,
  refreshLive,
  refreshNetwork,
  showProject,
  stopLive,
  useCurrentProject,
  useLive,
} from "./store";

export function LiveView({ tools }: ViewProps) {
  const project = useCurrentProject();
  const [isLooking, setLooking] = useState(false);
  const look = () => {
    setLooking(true);
    run(() => lookForServers().finally(() => setLooking(false)));
  };
  useEffect(() => {
    run(refreshNetwork);
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
      {tools &&
        createPortal(
          <IconButton
            label="Look for servers"
            icon={RefreshCw}
            disabled={isLooking}
            onClick={look}
          />,
          tools,
        )}
      <Network />
      {project ? <Project project={project} /> : <NotLive />}
      {project && <Resolutions />}
      <Servers isLooking={isLooking} />
      <Elsewhere />
    </div>
  );
}

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="mb-1 text-xs font-semibold text-secondary">{children}</h3>
);

const Note = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex items-start gap-2 text-xs">
    <TriangleAlert size={13} className="mt-0.5 flex-none text-medium" />
    <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
      <p>{children}</p>
      {action}
    </div>
  </div>
);

/** The exact next step when Tailscale is missing, stopped or signed out. */
function Network() {
  const network = useLive((state) => state.network);
  if (!network || network.state === "running") return null;
  return (
    <section className="space-y-2">
      <Note>
        {network.nextStep ?? "Tailscale is not running."} Everything else in Marrow works without
        it.
      </Note>
      <div className="flex gap-2">
        {network.state === "notInstalled" && (
          <button
            type="button"
            className="button button-primary"
            onClick={() => run(() => openUrl("https://tailscale.com/download"))}
          >
            Get Tailscale
          </button>
        )}
        <button type="button" className="button" onClick={() => run(refreshNetwork)}>
          Check again
        </button>
      </div>
    </section>
  );
}

function NotLive() {
  const root = useProject((state) => state.root);
  const busy = useLive((state) => state.busy);
  if (root === null) return null;
  return (
    <section className="space-y-2">
      <button
        type="button"
        className="button button-primary flex w-full items-center justify-center gap-2"
        disabled={busy}
        onClick={() => runCommand("marrow.live.go")}
      >
        {busy ? (
          <LoaderCircle size={14} className="motion-safe:animate-spin" />
        ) : (
          <Radio size={14} />
        )}
        Go live
      </button>
      {isUnsaved(root) && (
        <Note
          action={
            <button
              type="button"
              className="button h-6 px-2"
              onClick={() => run(() => discardCopy(root))}
            >
              Remove files
            </button>
          }
        >
          This copy is not saved in a folder of yours.
        </Note>
      )}
    </section>
  );
}

function standingOf(project: LiveProject): string {
  const from = project.people.find(({ isHost }) => isHost)?.name ?? "the host";
  switch (project.standing.kind) {
    case "hosting":
      return "Hosting";
    case "joined":
      return `Hosted by ${from}`;
    case "connecting":
      return "Connecting";
    case "waiting":
      return `Waiting for ${from} to let you in`;
    case "away":
      return `${project.standing.reason}. You keep working on your copy, and it is merged once the host is back.`;
    case "ended":
      return project.standing.reason || "Not live any more";
  }
}

function Project({ project }: { project: LiveProject }) {
  const { standing, isHost, problem } = project;
  /** Read again after switching branches here. */
  const branch = useGit((state) => state.status?.branch);
  const isAway = standing.kind === "away";
  return (
    <section className="space-y-3">
      <div>
        <div className="flex items-center gap-2">
          <Radio
            size={14}
            className={isAway || standing.kind === "connecting" ? "text-medium" : "text-added"}
          />
          <span className="min-w-0 flex-1 truncate font-semibold">{project.name}</span>
          <button
            type="button"
            className="button h-6 px-2"
            onClick={() => runCommand("marrow.live.stop")}
          >
            {isHost ? "Stop" : "Leave"}
          </button>
        </div>
        <p className="mt-1 text-xs text-secondary">{standingOf(project)}</p>
      </div>
      {isAway && project.me.role === "editor" && (
        <button
          type="button"
          className="button"
          onClick={() => run(() => host.liveTakeOver(project.id))}
        >
          Host it from here
        </button>
      )}
      <Progress project={project} />
      {project.isHeld && <Held project={project} />}
      {problem && <Note>{problem}</Note>}
      {project.failures.slice(0, 5).map(([path, why]) => (
        <Note key={path}>
          {path} could not be written: {why}. It is tried again.
        </Note>
      ))}
      <Requests project={project} />
      <People project={project} />
      {isHost && <WhoSees project={project} />}
      {project.alone > 0 && !project.isHeld && (
        <Note
          action={
            <button
              type="button"
              className="button h-6 px-2"
              onClick={() => run(() => host.liveShareAll(project.id))}
            >
              Share them too
            </button>
          }
        >
          {project.alone === 1 ? "1 file is" : `${project.alone} files are`} only in your folder.
        </Note>
      )}
      <div data-part="live.git" className="empty:hidden">
        <GitNote key={`${project.git.commit} ${branch}`} project={project} />
      </div>
      <div data-part="live.tools" className="empty:hidden">
        <ToolsNote project={project} />
      </div>
    </section>
  );
}

function Progress({ project }: { project: LiveProject }) {
  const { files, missing, unwritten, isListing } = project.progress;
  const left = filesOnTheirWay(project);
  if (left === 0) return null;
  const share = files === 0 ? 0 : Math.max(0, Math.min(1, (files - left) / files));
  const what = missing > 0 ? "arriving" : unwritten > 20 ? "being written" : "being read";
  return (
    <div className="space-y-1 text-xs text-secondary tabular-nums">
      <p>
        {left.toLocaleString()} of {files.toLocaleString()}
        {isListing ? " or more" : ""} files {what}
      </p>
      <div
        role="progressbar"
        aria-label="Files"
        aria-valuenow={Math.round(share * 100)}
        className="h-1 overflow-hidden rounded-full bg-hover"
      >
        <div className="h-full bg-accent" style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

function Held({ project }: { project: LiveProject }) {
  return (
    <Note
      action={
        <button
          type="button"
          className="button button-primary h-6 px-2"
          onClick={() => useDifferences.setState({ project: project.id })}
        >
          See the differences
        </button>
      }
    >
      This folder already has files. Review the differences to start syncing.
    </Note>
  );
}

function Requests({ project }: { project: LiveProject }) {
  return project.requests.map((request) => {
    const answer =
      (role: "editor" | "viewer" | null, trust = false) =>
      () =>
        run(() => host.liveAnswer(project.id, request.id, role, trust));
    return (
      <div key={request.id} className="space-y-1.5 rounded-[3px] border border-control p-2.5">
        <p className="wrap-anywhere">
          <span className="font-semibold">{request.name}</span> wants to join.
        </p>
        <p className="text-xs wrap-anywhere text-secondary">
          {request.login} on {request.device}, as Tailscale knows them
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className="button button-primary h-6 px-2"
            onClick={answer("editor")}
          >
            Let in
          </button>
          <button type="button" className="button h-6 px-2" onClick={answer("viewer")}>
            Only to look
          </button>
          <button type="button" className="button h-6 px-2" onClick={answer("editor", true)}>
            Always let in
          </button>
          <button type="button" className="button h-6 px-2" onClick={answer(null)}>
            Refuse
          </button>
        </div>
      </div>
    );
  });
}

function People({ project }: { project: LiveProject }) {
  useLive((state) => state.presences);
  useLive((state) => state.paths);
  useSettings((state) => state.values);
  const inside = [project.me, ...others(project)];
  const here = new Set(inside.map(({ login }) => login));
  const absent = project.members.filter(({ login }) => !here.has(login));
  const { isHost, id } = project;
  return (
    <div data-part="live.people">
      <Heading>People</Heading>
      <ul className="-mx-2">
        {inside.map((person) => (
          <PersonRow key={person.id} person={person} project={project} />
        ))}
        <LiveAgents />
        {isHost &&
          absent.map((member) => (
            <li key={member.login} className="flex h-7 items-center gap-2 px-2 text-secondary">
              <span className="min-w-0 flex-1 truncate" title={member.login}>
                {member.name}, {member.isTrusted ? "always let in" : "not here"}
              </span>
              <button
                type="button"
                className="text-xs hover:text-primary hover:underline"
                onClick={() => run(() => host.liveRemove(id, member.login))}
              >
                {member.isTrusted ? "Take back" : "Forget"}
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}

function PersonRow({ person, project }: { person: Person; project: LiveProject }) {
  const isMe = person.id === project.me.id;
  const menu = () => menuFor("person", { person, project });
  const delay = project.delays.find(([id]) => id === person.id)?.[1];
  const relay = useLive(
    (state) => state.network?.peers.find(({ deviceName }) => deviceName === person.device)?.relay,
  );
  const facts = [
    person.isHost ? "host" : person.role === "viewer" ? "may look" : "",
    isMe ? "" : whereIs(person),
  ].filter(Boolean);
  const speed =
    delay === undefined ? undefined : `${delay} ms${relay ? `, relayed through ${relay}` : ""}`;
  return (
    <Menu entries={menu}>
      <li className="group flex items-center gap-2 rounded-[3px] px-2 py-1 hover:bg-hover">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          title={`${person.username ? `@${person.username} · ` : ""}${person.login} on ${person.device}${speed ? `\n${speed}` : ""}`}
          onClick={() => (isMe ? runCommand("marrow.profile.open") : jumpTo(person))}
        >
          <Face person={person} size={22} title="" />
          <span className="min-w-0 flex-1">
            <span className="block truncate leading-4">
              {person.name}
              {person.username && <span className="text-secondary"> @{person.username}</span>}
              {isMe && <span className="text-secondary"> (you)</span>}
            </span>
            <span className="block truncate text-xs leading-4 text-secondary">
              {facts.join(", ") || person.device}
            </span>
          </span>
        </button>
        {relay && (
          <span className="flex-none text-xs text-medium" title={speed}>
            relayed
          </span>
        )}
        {!isMe && <More entries={menu} label={`More for ${person.name}`} />}
      </li>
    </Menu>
  );
}

const EMPTY_PEERS: readonly never[] = [];

function WhoSees({ project }: { project: LiveProject }) {
  const peers = useLive((state) => state.network?.peers ?? EMPTY_PEERS);
  const { audience, id, me } = project;
  const people = new Map(
    peers
      .filter(({ login }) => login.includes("@") && login !== me.login)
      .map(({ login, displayName }) => [login, displayName || login]),
  );
  const chosen = audience.kind === "people" ? audience.logins : [];
  return (
    <div data-part="live.audience" className="space-y-1">
      <label className="flex items-center gap-2 text-xs">
        <span className="flex-1 text-secondary">Visible to</span>
        <select
          className="field h-6 max-w-40"
          value={audience.kind}
          onChange={(event) => {
            const kind = event.target.value as typeof audience.kind;
            const next = kind === "people" ? { kind, logins: chosen } : { kind };
            run(() => host.liveAudience(id, next));
          }}
        >
          <option value="everyone">Everyone on the network</option>
          <option value="people">Chosen people</option>
          <option value="own">Only my devices</option>
        </select>
      </label>
      {audience.kind === "people" &&
        (people.size === 0 ? (
          <p className="text-xs text-secondary">No one found</p>
        ) : (
          [...people].map(([login, name]) => (
            <label key={login} className="flex items-center gap-2 text-xs" title={login}>
              <input
                type="checkbox"
                checked={chosen.includes(login)}
                onChange={(event) => {
                  const logins = event.target.checked
                    ? [...chosen, login]
                    : chosen.filter((one) => one !== login);
                  run(() => host.liveAudience(id, { kind: "people", logins }));
                }}
              />
              {name}
            </label>
          ))
        ))}
    </div>
  );
}

/** Files change under two people who work on different commits, so that is said. */
function GitNote({ project }: { project: LiveProject }) {
  const [mine, setMine] = useState<GitPlace>();
  const { root, isHost, git } = project;
  useEffect(() => {
    if (!isHost) void host.liveGit(root).then(setMine, () => undefined);
  }, [root, isHost]);
  if (isHost || !mine?.commit || !git.commit || mine.commit === git.commit) return null;
  const name = (place: GitPlace) =>
    `${place.branch ?? "no branch"} at ${place.commit?.slice(0, 8) ?? "no commit"}`;
  return (
    <Note>
      Git here is on {name(mine)}, and on {name(git)} at the host. The files are the same for
      everyone, so Git shows them as changes here. Switch to the host&apos;s commit to see only what
      is new.
    </Note>
  );
}

function ToolsNote({ project }: { project: LiveProject }) {
  useCompilers((state) => state.report);
  if (project.isHost) return null;
  const mine = new Map(installedCompilerVersions().map((one) => [one.tool, one.version]));
  const other = project.tools.filter(({ tool, version }) => {
    const here = mine.get(tool);
    return here !== undefined && here !== version;
  });
  if (other.length === 0) return null;
  return (
    <Note>
      {other
        .map(({ tool, version }) => `${tool} is ${mine.get(tool)} here and ${version} at the host`)
        .join(". ")}
      . The project may build differently.
    </Note>
  );
}

function Resolutions() {
  const history = useLive((state) => state.history);
  const [showsAll, setShowsAll] = useState(false);
  if (history.length === 0) return null;
  const newest = history.toSorted((a, b) => b.number - a.number);
  const open = newest.filter(({ standing }) => standing === "open");
  const settled = newest.filter(({ standing }) => standing !== "open");
  const shown = settled.slice(0, showsAll ? 300 : 5);
  return (
    <section className="space-y-3">
      {open.length > 0 && (
        <div>
          <Heading>For you to look at</Heading>
          {open.map((entry) => (
            <Entry key={entry.number} entry={entry} />
          ))}
        </div>
      )}
      {settled.length > 0 && (
        <div data-part="live.history">
          <Heading>Resolved automatically</Heading>
          {shown.map((entry) => (
            <Entry key={entry.number} entry={entry} />
          ))}
          {!showsAll && settled.length > shown.length && (
            <button
              type="button"
              className="mt-1 flex items-center gap-1 text-xs text-secondary hover:text-primary"
              onClick={() => setShowsAll(true)}
            >
              <History size={12} /> Show all {settled.length}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const time = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

function Entry({ entry }: { entry: Resolution }) {
  const menu = () => menuFor("conflict", entry);
  return (
    <Menu entries={menu}>
      <div className="group -mx-2 flex items-start gap-1 rounded-[3px] px-2 py-1 hover:bg-hover">
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          title={time.format(entry.at)}
          disabled={!canCompare(entry)}
          onClick={() => compareVersions(entry)}
        >
          <span className="block truncate leading-4">{entry.path}</span>
          <span className="block text-xs leading-4 text-secondary">{inWords(entry)}</span>
        </button>
        <More entries={menu} label={`More for ${entry.path}`} />
      </div>
    </Menu>
  );
}

function Servers({ isLooking }: { isLooking: boolean }) {
  const servers = useLive((state) => state.servers);
  const joining = useLive((state) => state.joining);
  const projects = useLive((state) => state.projects);
  const network = useLive((state) => state.network);
  if (network && network.state !== "running") return null;
  const waits = joining.filter(({ id }) => !servers.some(({ project }) => project === id));
  return (
    <section data-part="live.servers">
      <Heading>Servers</Heading>
      {servers.length === 0 && waits.length === 0 && (
        <p className="text-xs text-secondary">{isLooking ? "Searching…" : "None found"}</p>
      )}
      {servers.map((server) => (
        <ServerRow
          key={`${server.project} ${server.address}`}
          server={server}
          isWaiting={joining.some(({ id }) => id === server.project)}
          isInside={projects[server.project] !== undefined}
        />
      ))}
      {waits.map(({ id, name, host: from }) => (
        <Waiting key={id} id={id} name={name} from={from} />
      ))}
    </section>
  );
}

function Waiting({ id, name, from }: { id: string; name: string; from: string }) {
  return (
    <div className="flex items-center gap-2 py-1">
      <span className="min-w-0 flex-1">
        <span className="block truncate leading-4">{name}</span>
        <span className="block truncate text-xs leading-4 text-secondary">
          Waiting for {from} to let you in
        </span>
      </span>
      <button
        type="button"
        className="button h-6 px-2"
        onClick={() => run(() => cancelJoining(id))}
      >
        Cancel
      </button>
    </div>
  );
}

function ServerRow({
  server,
  isWaiting,
  isInside,
}: {
  server: LiveServer;
  isWaiting: boolean;
  isInside: boolean;
}) {
  const current = useLive((state) => state.current);
  if (isWaiting) return <Waiting id={server.project} name={server.name} from={server.host} />;
  const menu = () => menuFor("server", server);
  const rest = server.people.length - 1;
  const inside = rest <= 0 ? "alone" : rest === 1 ? "with 1 other" : `with ${rest} others`;
  return (
    <Menu entries={menu}>
      <div className="group -mx-2 flex items-center gap-1 rounded-[3px] px-2 py-1 hover:bg-hover">
        <span className="min-w-0 flex-1" title={`${server.login}\n${server.people.join(", ")}`}>
          <span className="block truncate leading-4">{server.name}</span>
          <span className="block truncate text-xs leading-4 text-secondary">
            {server.isOwnDevice ? `Your ${server.device}` : `${server.host} on ${server.device}`},{" "}
            {inside}
          </span>
        </span>
        <More entries={menu} label={`More for ${server.name}`} />
        {current !== server.project && (
          <button
            type="button"
            data-autofocus
            className="button button-primary h-6 px-2"
            onClick={() => run(() => askToJoin(server))}
          >
            {isInside ? "Show" : "Join"}
          </button>
        )}
      </div>
    </Menu>
  );
}

/** Live on this computer, but not in this window. Each has its own people and connection. */
function Elsewhere() {
  const projects = useLive((state) => state.projects);
  const current = useLive((state) => state.current);
  const joining = useLive((state) => state.joining);
  const rest = Object.values(projects).filter(
    ({ id }) => id !== current && !joining.some((one) => one.id === id),
  );
  if (rest.length === 0) return null;
  return (
    <section data-part="live.elsewhere">
      <Heading>Also live on this computer</Heading>
      {rest.map((project) => (
        <div key={project.id} className="flex items-center gap-1.5 py-1">
          <span className="min-w-0 flex-1" title={project.root}>
            <span className="block truncate leading-4">{project.name}</span>
            <span className="block truncate text-xs leading-4 text-secondary">
              {standingOf(project)}
              {project.requests.length > 0 && `, ${project.requests.length} asking to join`}
            </span>
          </span>
          <button
            type="button"
            className="button h-6 px-2"
            onClick={() => run(() => stopLive(project).then(refreshLive))}
          >
            {project.isHost ? "Stop" : "Leave"}
          </button>
          <button
            type="button"
            className="button button-primary h-6 px-2"
            onClick={() => run(() => showProject(project))}
          >
            Show
          </button>
        </div>
      ))}
    </section>
  );
}
