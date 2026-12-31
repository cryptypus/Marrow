/**
 * Shared terminals. A terminal is private until its owner shares it, and each key that someone
 * else types is checked on the owner's computer, not here.
 */
import { create } from "zustand";

import { type Access, host, type Sharing, type SharedTerminal } from "../host/bridge";
import { confirmDone, inform, notify, run } from "../stores/notifications";
import { ask } from "../stores/overlay";
import { useShell } from "../stores/shell";
import {
  connectRemote,
  drawRemote,
  newTerminal,
  noteInTerminal,
  openRemoteTerminal,
  patchTerminal,
  remotePane,
  snapshotTerminal,
  useTerminals,
} from "../terminals/terminals";
import { fromBase64 } from "./bytes";
import { colorOf } from "./cursors";
import { currentProject, onLeave, onLive, personOf, useLive } from "./store";

export const USUAL_SHARING: Sharing = {
  everyone: "watch",
  people: {},
  agentsMayType: false,
  earlierOutput: false,
};

const nameOf = (id: number) => personOf(id)?.name ?? "Someone";
/** Windows shells call themselves by the path of their program, which says less than their name. */
export const titleOf = ({ title, shell }: SharedTerminal) =>
  title === "" || /[\\/][^\\/]+\.exe$/i.test(title) ? shell : title;

/** What a terminal of mine is called for the others, or nothing while it is private. */
export const sharedOf = (id: number) => {
  const shared = useTerminals.getState().all[id]?.shared;
  return shared === undefined
    ? undefined
    : useLive.getState().terminals.find((terminal) => terminal.id === shared);
};
const paneOf = (shared: string) =>
  Object.values(useTerminals.getState().all).find((info) => info.shared === shared)?.id;

/** Which terminal's sharing is being changed. */
export const useSharing = create<{ terminal: string | undefined }>()(() => ({
  terminal: undefined,
}));

/** Shares a terminal to watch, which can be changed at once in the list it then shows. */
export async function shareTerminal(id = useTerminals.getState().pane) {
  const project = currentProject();
  if (!project) {
    notify("Terminals are shared in a live project. Go live or join one first.");
    return;
  }
  const info = id === undefined ? undefined : useTerminals.getState().all[id];
  if (id === undefined || !info || info.remote || info.shared !== undefined) return;
  const now = await snapshotTerminal(id, false);
  if (!now) return;
  const shared = await host.liveShareTerminal(project.id, id, {
    title: info.title,
    shell: info.name,
    sharing: USUAL_SHARING,
    ...now,
  });
  patchTerminal(id, { shared });
  confirmDone(`Everyone in ${project.name} can watch this terminal`);
}

/** Opens a terminal that is shared from its first line on. */
export async function newSharedTerminal() {
  if (!currentProject()) {
    notify("Terminals are shared in a live project. Go live or join one first.");
    return;
  }
  useShell.getState().showPanel("terminal");
  const id = newTerminal();
  if (id === undefined) return;
  // Its shell starts once the panel shows it.
  const isRunning = () => useTerminals.getState().all[id] !== undefined;
  for (let tries = 0; tries < 50 && isRunning(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 60));
    try {
      await shareTerminal(id);
      return;
    } catch (error) {
      if (tries === 49) throw error;
    }
  }
}

export async function stopSharing(shared: string) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  await host.liveStopSharing(current, shared);
  const id = paneOf(shared);
  if (id !== undefined) patchTerminal(id, { shared: undefined });
}

/** Whoever may type can do anything on this computer that I can, so that is said first. */
async function mayLetType(who: string): Promise<boolean> {
  const choice = await ask(
    `Let ${who} type?`,
    `What they type runs on this computer, as you. They can read, change and delete your files, not only those of the project. You can take it back at any time.`,
    [{ id: "allow", label: "Let them type", primary: true }],
  );
  return choice !== undefined;
}

export async function changeSharing(terminal: SharedTerminal, change: Partial<Sharing>) {
  const { current } = useLive.getState();
  if (current === undefined || !terminal.sharing) return;
  const next = { ...terminal.sharing, ...change };
  if (next.everyone === "type" && terminal.sharing.everyone !== "type") {
    if (!(await mayLetType("everyone in the project"))) return;
  }
  if (next.agentsMayType && !terminal.sharing.agentsMayType) {
    if (!(await mayLetType("agents of others"))) return;
  }
  await host.liveSetSharing(current, terminal.id, next);
}

export async function setAccess(terminal: SharedTerminal, login: string, access: Access | "usual") {
  if (!terminal.sharing) return;
  const { [login]: old, ...people } = terminal.sharing.people;
  if (access === "type" && (old ?? terminal.sharing.everyone) !== "type") {
    const name = currentProject()?.people.find((person) => person.login === login)?.name;
    if (!(await mayLetType(name ?? login))) return;
  }
  await changeSharing(terminal, {
    people: access === "usual" ? people : { ...people, [login]: access },
  });
}

export function watchTerminal(terminal: SharedTerminal) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  const mine = paneOf(terminal.id);
  useShell.getState().showPanel("terminal");
  if (mine !== undefined) {
    useTerminals.setState({ pane: mine });
    return;
  }
  const isNew = remotePane(terminal.id) === undefined;
  openRemoteTerminal(titleOf(terminal), {
    project: current,
    id: terminal.id,
    owner: terminal.owner,
  });
  if (isNew) run(() => host.liveWatchTerminal(current, terminal.id, true));
}

export async function askToType(terminal: SharedTerminal) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  await host.liveAskToType(current, terminal.id);
  confirmDone(`${nameOf(terminal.owner)} was asked`);
}

export function startTerminals() {
  connectRemote({
    type: (remote, data) => {
      const terminal = useLive.getState().terminals.find(({ id }) => id === remote.id);
      // Said once by the tab itself. A sound or message for each key would be noise.
      if (terminal?.access !== "type") return;
      void host.liveType(remote.project, remote.id, data).catch(console.warn);
    },
    close: (remote) => {
      void host.liveWatchTerminal(remote.project, remote.id, false).catch(() => undefined);
    },
    rename: (shared, title) => {
      const { current } = useLive.getState();
      if (current === undefined) return;
      void host.liveRenameTerminal(current, shared, title).catch(() => undefined);
    },
  });
  onLive("output", ({ id, terminal, size, bytes }) => {
    const pane = remotePane(terminal);
    if (!pane) return;
    const data = fromBase64(bytes);
    drawRemote(pane.id, data, size, () => {
      void host.liveTerminalDrawn(id, terminal, data.length).catch(() => undefined);
    });
  });
  onLive("typingRequest", ({ id, terminal, from }) => {
    const shared = useLive.getState().terminals.find((one) => one.id === terminal);
    if (!shared) return;
    const person = useLive.getState().projects[id]?.people.find((one) => one.id === from);
    if (!person) return;
    inform(`${person.name} asks to type in ${titleOf(shared)}, which runs on this computer.`, {
      actions: [
        { label: "Let them type", run: () => run(() => setAccess(shared, person.login, "type")) },
        { label: "No", run: () => undefined },
      ],
    });
  });
  onLive("ran", ({ terminal, who, agent }) => {
    const person = personOf(who);
    const pane = paneOf(terminal);
    if (pane !== undefined && person)
      noteInTerminal(
        pane,
        `${agent === null ? person.name : `${agent}, ${person.name}'s agent,`} ran this`,
        colorOf(person),
      );
  });
  useLive.subscribe(({ terminals, current, projects }, before) => {
    const project = current === undefined ? undefined : projects[current];
    const was = current === undefined ? undefined : before.projects[current];
    const isBack = project?.standing.kind === "joined" && was?.standing.kind === "away";
    if (terminals === before.terminals && !isBack) return;
    for (const info of Object.values(useTerminals.getState().all)) {
      if (info.shared !== undefined && !terminals.some(({ id }) => id === info.shared)) {
        // It was shared a moment ago, and the list does not have it yet.
        if (!before.terminals.some(({ id }) => id === info.shared)) continue;
        patchTerminal(info.id, { shared: undefined });
      }
      if (!info.remote || current === undefined) continue;
      const there = terminals.find(({ id }) => id === info.remote?.id);
      if (!there) {
        if (info.ended === undefined) patchTerminal(info.id, { ended: "No longer shared" });
      } else if (info.ended !== undefined || isBack) {
        patchTerminal(info.id, { ended: undefined });
        void host.liveWatchTerminal(current, there.id, true).catch(() => undefined);
      }
    }
  });
  onLeave(() => {
    for (const info of Object.values(useTerminals.getState().all)) {
      if (info.shared !== undefined) patchTerminal(info.id, { shared: undefined });
      if (info.remote) patchTerminal(info.id, { ended: "No longer shared" });
    }
  });
}
