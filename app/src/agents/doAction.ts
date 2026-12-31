/** Does what an AI action says with the thing that was clicked. */
import { rebuildShortcuts } from "../commands/shortcuts";
import { forgetCommand, registerCommand, runCommand } from "../commands/registry";
import { documentOf, pathOfUri } from "../documents/documents";
import { applyEdits } from "../documents/edits";
import { activeCodeEditor, type CodeEditor } from "../editors/active";
import { renameEdits } from "../editors/internals";
import { monaco } from "../editors/monaco";
import { useMessage } from "../git/message";
import { pathInProject, useGit } from "../git/store";
import { agentHost, type AgentTask } from "../host/agents";
import type { Problem } from "../menus/places";
import { confirmDone, inform } from "../stores/notifications";
import { askText, pick } from "../stores/overlay";
import { newUntitled, openFile } from "../stores/files";
import { useProject } from "../stores/project";
import { setting, useSettings } from "../stores/settings";
import { useShell } from "../stores/shell";
import { focusOrShowTerminal, terminalOf, useTerminals } from "../terminals/terminals";
import { copy } from "../utils/copy";
import { samePath } from "../utils/paths";
import { type About, aboutOf, aboutSimilar } from "./about";
import {
  type AiAction,
  type Clicked,
  mergeActions,
  type Spot,
  SPOTS,
  spotsOf,
  SUMMARY,
  wordsFor,
} from "./actionList";
import { act, messageAgent } from "./actions";
import { changesSince, chooseBase, chooseFiles } from "./codeReview";
import { type BoxOptions, openBox } from "./askBox";
import { modelNamed, sayTo, startAgent, talkOf } from "./chat";
import { watchFix } from "./fixed";
import { thingsHere, watchFocus } from "./here";
import { editWithAi } from "./inline";
import { agentById, isAiOn, refreshAgents, seatOf, useAgents } from "./store";

// Which there are

let merged: { from: unknown; actions: AiAction[] } | undefined;
export function allActions(): AiAction[] {
  const from = setting("ai.actions");
  if (merged?.from !== from) merged = { from, actions: mergeActions(from) };
  return merged.actions;
}

export const isActionsOn = () => isAiOn() && useAgents.getState().isOn;

/** `edit` and `generate` are the two sides of one command with a shortcut. */
export const commandOf = ({ id, isOwn }: AiAction) =>
  id === "edit" || id === "generate"
    ? "inlineChat.start"
    : isOwn
      ? `marrow.ai.own.${id}`
      : `marrow.ai.${id}`;

const agentIn = ({ place, at }: Clicked): string | null =>
  place === "agent" ? at.id : place === "task" ? at.agent : null;

const openTasks = () =>
  (useAgents.getState().view?.tasks ?? []).filter(({ stage }) => stage === "open");
const seatsHere = () => (useAgents.getState().view?.seats ?? []).filter((seat) => seat.isConnected);

/** Whether an action makes sense for the thing just now. */
export function fits({ id, does }: AiAction, clicked: Clicked): boolean {
  if (clicked.place === "editor" && clicked.at.isReadOnly && does === "edit") return false;
  const agent = agentIn(clicked);
  const mood = agentById(agent)?.mood;
  const seat = agent === null ? undefined : seatOf(agent);
  switch (id) {
    case "status":
      return seat !== undefined && mood !== "gone";
    case "instruct":
      return seat !== undefined && mood !== "gone";
    case "pause":
      return seat?.isOwn === true && ["working", "waiting", "asking"].includes(mood ?? "");
    case "resume":
      return seat?.isOwn === true && mood === "paused";
    case "halt":
      return seat !== undefined && seat.stopped === null && mood !== "gone";
    case "assignTask":
      return seat !== undefined && mood !== "gone" && openTasks().length > 0;
    case "startOn":
      return clicked.place === "task" && clicked.at.stage === "open";
    case "handTo":
      return clicked.place === "task" && clicked.at.stage === "open" && seatsHere().length > 0;
    case "rename":
      return clicked.place !== "editor" || clicked.at.knows.has("renameProvider");
    default:
      return true;
  }
}

// A model

let asked = 0;
/** Opens the set-up if there is no model yet, and goes on when there is one. */
function whenReady(name: string | undefined, job: "chat" | "agent" | "edit"): Promise<boolean> {
  if (modelNamed(name, job)) return Promise.resolve(true);
  asked += 1;
  const own = asked;
  runCommand("marrow.ai.setUp");
  inform("Set up a model to go on.");
  return new Promise((resolve) => {
    const stop = useSettings.subscribe(() => {
      const isStale = own !== asked || !isAiOn();
      if (!isStale && !modelNamed(name, job)) return;
      stop();
      resolve(!isStale);
    });
  });
}

// Where the box opens

let pointer = { x: 0, y: 0 };

function boxPlace(wasClicked: boolean) {
  if (wasClicked) return pointer;
  const editor = activeCodeEditor();
  const at = editor?.getPosition();
  const seen = at && editor?.getScrolledVisiblePosition(at);
  const frame = editor?.getDomNode()?.getBoundingClientRect();
  if (seen && frame && editor?.hasTextFocus()) {
    return { x: frame.left + seen.left, y: frame.top + seen.top + seen.height };
  }
  return { x: window.innerWidth / 2 - 210, y: 120 };
}

// The text

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

/** The editor of a file, which is opened if something else is shown by now. */
async function editorOf(path: string | undefined): Promise<CodeEditor | undefined> {
  const isShown = () => {
    const model = activeCodeEditor()?.getModel();
    const input = model ? documentOf(model)?.input : undefined;
    if (path === undefined) return input?.type === "untitled";
    return input?.type === "file" && samePath(input.path, path);
  };
  if (!isShown() && path !== undefined) openFile(path, { focus: true });
  for (let turn = 0; turn < 60 && !isShown(); turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- waits for the editor
    await pause(50);
  }
  return isShown() ? activeCodeEditor() : undefined;
}

async function edit(action: AiAction, { target, it }: About) {
  const editor = target && (await editorOf(target.path));
  if (!editor) throw new Error("The text is not open any more.");
  editWithAi({
    wish: wordsFor(action.wish, it),
    range: target.range,
    model: action.model,
    ...(action.wish === "" ? {} : { label: action.label }),
  });
}

const CONFLICT = /^(?:<{7}|>{7})(?: |$)/;

async function solve(action: AiAction, clicked: Clicked) {
  if (clicked.place !== "git.change") return;
  const change = clicked.at.changes.find(({ kind }) => kind === "conflict");
  if (!change) return;
  const editor = await editorOf(pathInProject(change));
  const model = editor?.getModel();
  const marks = (model?.getLinesContent() ?? []).flatMap((line, index) =>
    CONFLICT.test(line) ? [index + 1] : [],
  );
  const [first, last] = [marks[0], marks.at(-1)];
  if (!model || first === undefined || last === undefined) {
    inform("There are no conflict marks in this file.");
    return;
  }
  const range = new monaco.Range(first, 1, last, model.getLineMaxColumn(last));
  editWithAi({ wish: action.wish, range, model: action.model, label: action.label });
}

// Texts to use

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("```")) ?? "";
/** Nothing in it may press Enter, or steer the terminal. */
// oxlint-disable-next-line no-control-regex -- those are what is taken out
const oneCommand = (text: string) => firstLine(text).replaceAll(/[\u0000-\u001f\u007f]/g, "");

async function renameTo(path: string | undefined, at: monaco.IPosition, name: string) {
  const model = (await editorOf(path))?.getModel();
  if (!model) return;
  const edits = await renameEdits(model, at, name);
  const changes = edits.map(({ resource, textEdit }) => ({
    path: pathOfUri(resource),
    range: textEdit.range,
    text: textEdit.text,
  }));
  if (changes.length > 0) await applyEdits("user", changes, { label: `Rename to ${name}` });
}

const COPY = { label: "Copy it", run: (text: string) => copy(text, "summary") };

type Written = Pick<BoxOptions, "wish" | "isReady" | "use">;

/** What the actions of their own write, and what happens with it. */
function written(action: AiAction, about: About, clicked: Clicked): Written | undefined {
  switch (action.id) {
    case "commitMessage":
      return {
        wish: () => action.wish,
        isReady: true,
        use: {
          label: "Use it",
          run: (message) => {
            useMessage.setState({ message });
            useShell.getState().showView("git");
          },
        },
      };
    case "summary":
      return {
        wish: (text) => (text === "" ? action.wish : `${action.wish}\n\n${text}`),
        isReady: true,
        use: COPY,
      };
    case "suggestCommand": {
      if (clicked.place !== "terminal") return undefined;
      const { terminal } = clicked.at;
      const { name = "", cwd = "" } = useTerminals.getState().all[terminal] ?? {};
      const { platform } = useProject.getState().boot;
      return {
        wish: (text) =>
          `One command, on one line, for the shell ${name} on ${platform}${cwd ? ` in the folder ${cwd}` : ""}, that does this: ${text}`,
        isReady: false,
        use: {
          label: "Put it in the terminal",
          tidy: oneCommand,
          // Typed, not run.
          run: (command) => {
            focusOrShowTerminal(terminal);
            terminalOf(terminal)?.xterm.input(command);
          },
        },
      };
    }
    case "rename": {
      const at = about.cursor;
      if (!at) return undefined;
      return {
        wish: () => wordsFor(action.wish, about.it),
        isReady: true,
        use: {
          label: "Rename",
          isList: true,
          tidy: (text) =>
            (text.match(/[\p{L}_$][\p{L}\p{N}_$]*/gmu) ?? [])
              .filter((name, index, all) => all.indexOf(name) === index)
              .slice(0, 5)
              .join("\n"),
          run: (name) => renameTo(about.target?.path, at, name),
        },
      };
    }
    default:
      return undefined;
  }
}

function convert(action: AiAction, about: About, at: { x: number; y: number }) {
  const known = monaco.languages
    .getLanguages()
    .flatMap(({ id, aliases }) => (aliases?.[0] ? [{ id, name: aliases[0] }] : []));
  pick(
    "To which language?",
    known
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map(({ id, name }) => ({
        label: name,
        run: () =>
          openBox(
            {
              title: `In ${name}`,
              about,
              way: "write",
              wish: () => action.wish.replaceAll("{language}", () => name),
              isReady: true,
              model: action.model,
              use: { label: "Open as a new file", run: (text) => newUntitled(text, id) },
            },
            at,
          ),
      })),
  );
}

// Agents and tasks

const inWords = ({ number, title, detail }: AgentTask) =>
  `Take task ${number} from the board and do it: ${title}${detail ? `\n\n${detail}` : ""}`;

/** To Marrow's own agents in their conversation, and to others over the board. */
async function tell(agent: string, text: string) {
  if (seatOf(agent)?.isOwn) return sayTo(agent, text);
  await act({ do: "say", to: agent, isNote: false, text });
  confirmDone("Sent");
}

const ON_BOARD: Record<string, (action: AiAction, clicked: Clicked) => unknown> = {
  status: ({ wish }, clicked) => {
    const agent = agentIn(clicked);
    return agent === null ? undefined : tell(agent, wish);
  },
  instruct: async (_, clicked) => {
    if (clicked.place !== "agent") return;
    if (!seatOf(clicked.at.id)?.isOwn) return messageAgent(clicked.at);
    const text = await askText({
      title: `Instructions for ${clicked.at.name}`,
      value: "",
      action: "Send",
    });
    if (text?.trim()) await sayTo(clicked.at.id, text.trim());
  },
  assignTask: (_, clicked) => {
    if (clicked.place !== "agent") return;
    pick(
      "Which task?",
      openTasks().map((task) => ({
        label: `${task.number} ${task.title}`,
        run: () => tell(clicked.at.id, inWords(task)),
      })),
    );
  },
  handTo: (_, clicked) => {
    if (clicked.place !== "task") return;
    const task = clicked.at;
    pick(
      "To which agent?",
      seatsHere().map(({ id, name }) => ({
        label: name,
        run: () => tell(id, inWords(task)),
      })),
    );
  },
  startOn: async ({ model }, clicked) => {
    if (clicked.place !== "task" || !(await whenReady(model, "agent"))) return;
    await startAgent(inWords(clicked.at), [], model);
  },
  pause: (_, clicked) => control(agentIn(clicked), "pause"),
  resume: (_, clicked) => control(agentIn(clicked), "continue"),
  halt: (_, clicked) => control(agentIn(clicked), "stop"),
};

async function control(agent: string | null, what: "pause" | "continue" | "stop") {
  if (agent === null) return;
  const talk = seatOf(agent)?.isOwn ? await talkOf(agent) : undefined;
  if (talk) await agentHost.controlTalk(talk.id, what);
  else if (what !== "pause") await agentHost.control(agent, what);
  refreshAgents();
}

// All of it

const problemOf = ({ place, at }: Clicked): Problem | undefined =>
  place === "problem" ? at : place === "editor" ? at.problem : undefined;

/** Finds the thing an action is about, and which of its sides. */
function find(action: AiAction, given: Clicked | undefined): [Clicked, Spot] | undefined {
  for (const clicked of given ? [given] : thingsHere()) {
    const spot = spotsOf(clicked).find((one) => action.on.includes(one));
    if (spot && fits(action, clicked)) return [clicked, spot];
  }
  return undefined;
}

/** The field at the cursor or over the selection, as its shortcut opens it. */
export async function editHere() {
  const { model } =
    allActions().find(({ id }) => id === (hasSelection() ? "edit" : "generate")) ?? {};
  const shown = activeCodeEditor()?.getModel();
  const path = shown ? documentOf(shown)?.input : undefined;
  if (!path || !(await whenReady(model, "edit"))) return;
  if (await editorOf(path.type === "file" ? path.path : undefined)) editWithAi({ model });
}

const hasSelection = () => activeCodeEditor()?.getSelection()?.isEmpty() === false;

/** A commit takes what is staged, or everything if nothing is. */
function toCommit(clicked: Clicked): Clicked {
  const changes = useGit.getState().status?.changes ?? [];
  const staged = changes.filter((change) => change.staged);
  const now = staged.length > 0 ? staged : changes;
  return now.length > 0 ? { place: "git.change", at: { changes: now } } : clicked;
}

export async function doAction(id: string, given?: Clicked) {
  const action = allActions().find((one) => one.id === id);
  if (!action || !isActionsOn()) return;
  const found = find(action, given);
  if (!found) {
    const names = action.on.map((spot) => SPOTS[spot].toLowerCase());
    inform(`${action.label.replace("…", "")} needs: ${names.join(", or ")}`);
    return;
  }
  const [clicked, spot] = found;
  const at = boxPlace(given !== undefined);
  const onBoard = ON_BOARD[id];
  if (onBoard) return onBoard(action, clicked);
  // Read before anything else opens, because it is about what is selected now.
  const problem = problemOf(clicked);
  const about = await (id === "fixAll" && problem
    ? aboutSimilar(problem)
    : aboutOf(id === "commitMessage" ? toCommit(clicked) : clicked, spot));
  const job = action.does === "agent" ? "agent" : action.does === "ask" ? "chat" : "edit";
  if (!(await whenReady(action.model, job))) return;
  if (id === "resolve") return solve(action, clicked);
  if (id === "convert") return convert(action, about, at);
  if (action.does === "edit") return edit(action, about);
  const words = wordsFor(action.wish, about.it);
  if (action.does === "agent" && action.wish !== "") {
    const talk = await startAgent(words, about.context, action.model);
    if (talk && problem && id === "fix") watchFix(talk.agent, problem);
    return;
  }
  const own = written(action, about, clicked);
  if (action.does === "own" && !own) return;
  openBox(
    {
      title: action.label.replace("…", ""),
      about,
      way: action.does === "agent" ? "agent" : action.does === "ask" ? "ask" : "write",
      wish: (text) =>
        words === "" ? aboutIt(id, about.it, text) : text === "" ? words : `${words}\n\n${text}`,
      isReady: action.wish !== "",
      model: action.model,
      ...(action.hint ? { hint: action.hint } : {}),
      ...own,
    },
    at,
  );
}

const aboutIt = (id: string, it: string, text: string) =>
  id === "changeAll"
    ? `Do this with each place that is listed, in all of the files: ${text}\n\nThey are ${it}. Leave out the places where it does not fit, and say which. Then run the project's check.`
    : `This is about ${it}.\n\n${text}`;

/** What this branch changed since it left another one, in words to be used elsewhere. */
export function summariseBranch() {
  return chooseBase(async (base, name) => {
    const files = await changesSince(base);
    if (files.length === 0) return inform("Nothing has changed.");
    const names = files.flatMap(({ path }) => (path === null ? [] : [path]));
    const { context, left } = chooseFiles(files, await agentHost.allowed(names));
    if (!(await whenReady(undefined, "edit"))) return;
    const wish = left.length === 0 ? SUMMARY : `${SUMMARY}\n\nNot shown: ${left.join(", ")}`;
    openBox(
      {
        title: "Summarise this branch",
        about: { it: `the changes since ${name}`, context, left },
        way: "write",
        wish: (text) => (text === "" ? wish : `${wish}\n\n${text}`),
        isReady: true,
        use: COPY,
      },
      boxPlace(false),
    );
  });
}

/** A question about anything that was clicked. */
export async function askAi(given?: Clicked) {
  if (!isActionsOn()) return;
  const [clicked] = given ? [given] : thingsHere();
  if (!clicked) return;
  const [spot] = spotsOf(clicked);
  if (!spot) return;
  const at = boxPlace(given !== undefined);
  const about = await aboutOf(clicked, spot);
  if (!(await whenReady(undefined, "chat"))) return;
  openBox(
    {
      title: "Ask AI",
      about,
      way: "ask",
      hint: `About ${about.it}`,
      wish: (text) => aboutIt("ask", about.it, text),
      isReady: false,
    },
    at,
  );
}

// Commands

const own = new Map<string, string>();

/** The user's own actions are commands too, so they can have shortcuts. */
function registerOwn() {
  const now = new Map(
    allActions().flatMap((action) => (action.isOwn ? [[commandOf(action), action] as const] : [])),
  );
  let isChanged = false;
  for (const [command, label] of own) {
    if (now.get(command)?.label === label) continue;
    forgetCommand(command);
    own.delete(command);
    isChanged = true;
  }
  for (const [command, { id, label }] of now) {
    if (own.has(command)) continue;
    own.set(command, label);
    register(command, label, id);
    isChanged = true;
  }
  if (isChanged) rebuildShortcuts();
}

function register(command: string, label: string, id: string) {
  registerCommand(command, {
    category: "AI",
    title: label,
    enabled: isActionsOn,
    run: ((clicked?: Clicked) => doAction(id, clicked)) as () => unknown,
  });
}

export function registerActions() {
  registerCommand("marrow.ai.ask", {
    category: "AI",
    title: "Ask AI…",
    enabled: isActionsOn,
    run: askAi as () => unknown,
  });
  for (const action of allActions()) {
    const command = commandOf(action);
    if (!action.isOwn && command !== "inlineChat.start") {
      register(command, action.label, action.id);
    }
  }
}

export function startActions() {
  watchFocus();
  document.addEventListener(
    "contextmenu",
    ({ clientX, clientY }) => (pointer = { x: clientX, y: clientY }),
    true,
  );
  registerOwn();
  let known = setting("ai.actions");
  useSettings.subscribe(() => {
    if (setting("ai.actions") === known) return;
    known = setting("ai.actions");
    registerOwn();
  });
}
