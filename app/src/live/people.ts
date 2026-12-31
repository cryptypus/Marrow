/** Where people are, going there, and following them. */
import { documentId, modelOf, openDocument } from "../documents/documents";
import { activeCodeEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { host, type Person, type Place } from "../host/bridge";
import { activeTab } from "../layout/editors";
import { useEditors } from "../stores/editors";
import { openFile } from "../stores/files";
import { inform, run } from "../stores/notifications";
import { useSettings, changeSetting } from "../stores/settings";
import { fromBase64, toBase64 } from "./bytes";
import {
  bindingOf,
  currentProject,
  localPath,
  onEditHere,
  onEnter,
  onLive,
  others,
  personOf,
  useLive,
} from "./store";
import { titleOf, watchTerminal } from "./terminals";

/** How long someone counts as editing a file after they last typed in it. */
const EDITING_MS = 30_000;

export function initialsOf(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const [first = "?", second] = words;
  const letters = second ? [...first][0]! + [...second][0]! : [...first].slice(0, 2).join("");
  return letters.toUpperCase();
}

export interface Visitor {
  person: Person;
  /** They typed there a moment ago, and are not only looking. */
  isEditing: boolean;
  /** It is what they look at, not only one of their tabs. */
  isHere: boolean;
}

/** Everyone by the shared path of the file they are in. */
export function visitors(
  state: Pick<
    ReturnType<typeof useLive.getState>,
    "presences" | "paths" | "edited" | "projects" | "current"
  >,
): Map<string, Visitor[]> {
  const found = new Map<string, Visitor[]>();
  const project = state.current === undefined ? undefined : state.projects[state.current];
  if (!project) return found;
  for (const person of project.people) {
    const presence = state.presences[person.id];
    if (!presence || person.id === project.me.id || person.isAway) continue;
    const { place } = presence;
    if (place.kind !== "file") continue;
    const path = state.paths[place.file];
    if (path === undefined) continue;
    const typed = state.edited[`${person.id} ${place.file}`] ?? 0;
    const isEditing = Date.now() - typed < EDITING_MS;
    found.set(path, [...(found.get(path) ?? []), { person, isEditing, isHere: true }]);
  }
  return found;
}

/** Where someone is, in words. What is not shared is not named. */
export function whereIs(person: Person): string {
  const { presences, paths, terminals } = useLive.getState();
  if (person.isAway) return "Connection lost";
  const presence = presences[person.id];
  if (!presence) return "Inside";
  const { place } = presence;
  switch (place.kind) {
    case "file":
      return paths[place.file] ?? "A file";
    case "terminal": {
      const terminal = terminals.find(({ id }) => id === place.terminal);
      return terminal ? `Terminal ${titleOf(terminal)}` : "In a private area";
    }
    case "private":
      return "In a private area";
    case "nowhere":
      return "Inside";
  }
}

/** Set while I am taken somewhere, so that this does not count as going away myself. */
let moving = 0;

async function goTo(place: Place, at: string | null | undefined, focus: boolean) {
  const { paths, terminals } = useLive.getState();
  if (place.kind === "terminal") {
    const terminal = terminals.find(({ id }) => id === place.terminal);
    if (terminal) watchTerminal(terminal);
    return;
  }
  if (place.kind !== "file") return;
  const shared = paths[place.file];
  if (shared === undefined) return;
  const path = localPath(shared);
  moving += 1;
  try {
    const model = await openDocument({ type: "file", path });
    const shown = activeTab(useEditors.getState().layout)?.id;
    if (shown !== documentId(path)) openFile(path, { preview: true, focus });
    if (!model || !at) return;
    // Drawn once the editor shows the file.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const editor = activeCodeEditor();
    const offset = bindingOf(documentId(path))?.offsetOf(fromBase64(at));
    if (offset === undefined || !editor || editor.getModel() !== modelOf(documentId(path))) return;
    const position = model.getPositionAt(offset);
    if (focus) {
      editor.setPosition(position);
      editor.revealPositionInCenter(position);
    } else {
      const top = editor.getTopForLineNumber(position.lineNumber);
      editor.setScrollTop(top, monaco.editor.ScrollType.Smooth);
    }
  } finally {
    setTimeout(() => {
      moving -= 1;
    });
  }
}

export function jumpTo(person: Person) {
  const presence = useLive.getState().presences[person.id];
  if (!presence || presence.place.kind === "private" || presence.place.kind === "nowhere") {
    inform(`${person.name} is not in anything that is shared.`);
    return;
  }
  run(() => goTo(presence.place, presence.cursors[0]?.head ?? presence.top, true));
}

export function follow(person: Person) {
  useLive.setState({ following: person.id });
  goAlong(person.id);
}

export const stopFollowing = () => {
  if (useLive.getState().following !== undefined) useLive.setState({ following: undefined });
};

function goAlong(who: number) {
  const presence = useLive.getState().presences[who];
  if (!presence || presence.place.kind === "private" || presence.place.kind === "nowhere") return;
  void goTo(presence.place, presence.top, false).catch(console.warn);
}

/** Whether anyone could come now. */
export const hasCompany = () => {
  const { projects, current } = useLive.getState();
  const project = current === undefined ? undefined : projects[current];
  return project !== undefined && others(project).some(({ isAway }) => !isAway);
};

/** Asks one person, or everyone, to come to the cursor. */
export async function invite(person?: Person) {
  const { current } = useLive.getState();
  if (current === undefined) return;
  const editor = activeCodeEditor();
  const model = editor?.getModel();
  const tab = activeTab(useEditors.getState().layout);
  const binding = tab && "path" in tab.input ? bindingOf(documentId(tab.input.path)) : undefined;
  const position = editor?.getPosition();
  if (!binding || !model || !position) {
    inform("Open a shared file first");
    return;
  }
  const at = toBase64(binding.position(model.getOffsetAt(position)));
  await host.liveInvite(current, { kind: "file", file: binding.file }, at, person?.id ?? null);
  inform(`Asked ${person?.name ?? "everyone"} to come here`);
}

/** Only on this screen. */
export async function toggleHidden(person: Person, what: "pointer" | "label") {
  const name = what === "pointer" ? "live.hiddenPointers" : "live.hiddenLabels";
  const { [person.login]: hidden, ...rest } = useSettings.getState().values[name];
  await changeSetting(name, hidden === true ? rest : { ...rest, [person.login]: true });
}

export function startPeople() {
  useLive.subscribe(({ presences, following, paths }, before) => {
    if (following === undefined) return;
    // The name of a file may come after the news that someone is in it.
    if (presences[following] !== before.presences[following] || paths !== before.paths) {
      if (personOf(following)) goAlong(following);
      else stopFollowing();
    }
  });
  // Typing or going somewhere myself ends it at once.
  onEditHere(stopFollowing);
  const mine = (event: Event) => {
    if (useLive.getState().following === undefined || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-follow]")) return;
    if (event.target.closest(".monaco-editor, [data-region='sidebar'], [role='tab']")) {
      stopFollowing();
    }
  };
  window.addEventListener("mousedown", mine, { capture: true, passive: true });
  window.addEventListener("wheel", mine, { capture: true, passive: true });
  window.addEventListener("keydown", mine, { capture: true, passive: true });
  useEditors.subscribe(({ layout }, before) => {
    if (moving === 0 && activeTab(layout)?.id !== activeTab(before.layout)?.id) stopFollowing();
  });
  onLive("invite", ({ from, place, at }) => {
    const person = personOf(from);
    if (!person) return;
    inform(`${person.name} asks you to come to where they are.`, {
      actions: [{ label: "Go there", run: () => run(() => goTo(place, at, true)) }],
    });
  });
  // Whoever joins with nothing open sees what the host is looking at.
  onEnter((project) => {
    if (project.isHost) return;
    arrivedAt = Date.now();
    void showHostsFile();
  });
  useLive.subscribe(({ presences }, before) => {
    if (presences !== before.presences && arrivedAt !== 0) void showHostsFile();
  });
}

/** When a project was joined whose host's file is not open here yet. */
let arrivedAt = 0;
const SOON_MS = 15_000;

async function showHostsFile() {
  const project = currentProject();
  const isLate = Date.now() - arrivedAt > SOON_MS;
  if (!project || isLate || activeTab(useEditors.getState().layout)) {
    arrivedAt = 0;
    return;
  }
  const leader = project.people.find(({ isHost }) => isHost);
  const presence = leader && useLive.getState().presences[leader.id];
  if (presence?.place.kind !== "file") return;
  const { file } = presence.place;
  // The list of files may still be on its way.
  const [path] = await host.livePaths(project.id, [file]).catch(() => [null]);
  if (!path) {
    setTimeout(() => arrivedAt !== 0 && void showHostsFile(), 50);
    return;
  }
  if (arrivedAt === 0 || currentProject()?.id !== project.id) return;
  arrivedAt = 0;
  useLive.setState(({ paths }) => ({ paths: { ...paths, [file]: path } }));
  await goTo(presence.place, presence.top, false).catch(console.warn);
}
