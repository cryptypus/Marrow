/**
 * What AI can do with the thing that was clicked, as a list. `{it}` in a wish is its name.
 * The user's own actions and changes come from `ai.actions`.
 */
import type { Places } from "../menus/places";

/** What is under the pointer, as a person would say it. */
export const SPOTS = {
  selection: "Selected text",
  symbol: "A name in the text",
  problem: "An error or warning",
  space: "Empty space in the editor",
  file: "A file",
  folder: "A folder",
  terminal: "A terminal",
  failure: "An error in a terminal",
  change: "Changes in Git",
  gitConflict: "A conflict in Git",
  commit: "A commit",
  result: "Search results",
  value: "A value in the debugger",
  paused: "A call in the debugger",
  breakpoint: "A breakpoint",
  conflict: "A conflict in a live project",
  agent: "An agent",
  task: "A task",
  work: "Work to review",
} as const;
export type Spot = keyof typeof SPOTS;

/** A place and what is there. */
export type Clicked = { [P in keyof Places]: { place: P; at: Places[P] } }[keyof Places];

export function spotsOf({ place, at }: Clicked): Spot[] {
  switch (place) {
    case "editor":
      return [
        ...(at.problem ? (["problem"] as const) : []),
        at.hasSelection ? "selection" : at.word === undefined ? "space" : "symbol",
      ];
    case "editor.lines":
      return ["space"];
    case "tab":
      return "path" in at.tab.input ? ["file"] : [];
    case "explorer.file":
      return ["file"];
    case "explorer.many":
      return ["file", "folder"];
    case "explorer.folder":
    case "explorer.empty":
      return ["folder"];
    case "terminal":
      return at.error === undefined ? ["terminal"] : ["failure", "terminal"];
    case "editor.change":
      return ["change"];
    case "git.change":
      return at.changes.some(({ kind }) => kind === "conflict") ? ["gitConflict"] : ["change"];
    case "git.commit":
      return ["commit"];
    case "search.result":
      return ["result"];
    case "debug.variable":
    case "debug.watch":
      return ["value"];
    case "debug.frame":
      return ["paused"];
    case "debug.breakpoint":
      return ["breakpoint"];
    case "problem":
      return ["problem"];
    case "conflict":
      return ["conflict"];
    case "agent":
      return ["agent"];
    case "task":
      return ["task"];
    case "work":
      return ["work"];
    default:
      return [];
  }
}

/**
 * How it is done: an answer in the box, new text over the old one, an agent whose work waits for a
 * review, or a text to use somewhere. `own` has code of its own.
 */
export type Does = "ask" | "edit" | "agent" | "write" | "own";

export interface AiAction {
  id: string;
  label: string;
  on: readonly Spot[];
  does: Does;
  /** Empty if the user says it. */
  wish: string;
  /** Not in the submenu. */
  top?: readonly Spot[];
  /** What the user is asked for in the box, if `wish` is not all. */
  hint?: string;
  /** The model, if not the usual one for this. */
  model?: string;
  isHidden?: boolean;
  isOwn?: boolean;
  /** Put at the top by the user, however much is there. */
  isPinned?: boolean;
  /** Where it stands, from low to high. */
  order?: number;
}

/** What is said to an agent that fixes something, so that it does not hide the error. */
export const CAREFULLY =
  "Find the cause first, and fix that. Do not hide the error by silencing, skipping or weakening a check. Then run the check that showed it, and say plainly whether it is gone. If it is not, or if you could not check, say that.";

const TESTS =
  "Write tests for {it}. Use the test framework and the style that this project has already. Test what it should do, including the edges, and not how it is written. Run them. If one shows a bug, keep the test and tell me about the bug instead of changing the test to pass.";
const REVIEW =
  "Review {it}. Look for bugs, security holes and slow spots, the worst first. Give the file and line of each, how it goes wrong, and how to fix it. Leave out taste. Say so if you find nothing.";

const CODE = ["selection", "symbol"] as const;
const FILES = ["file", "folder"] as const;

/** For whoever has to decide about them, such as in a pull request. */
export const SUMMARY =
  "Summarise these changes for someone who has to review them. One sentence on what they are for, then a short list of what changed, by what it does and not by file. End with what needs care or was not tested, if anything. Say nothing that the changes do not show.";

export const BUILT_IN: readonly AiAction[] = [
  {
    id: "fix",
    label: "Fix with AI",
    on: ["problem", "failure"],
    top: ["problem", "failure"],
    does: "agent",
    wish: `Fix this: {it}\n\n${CAREFULLY}`,
  },
  {
    id: "why",
    label: "Explain why",
    on: ["value", "paused", "breakpoint"],
    top: ["value", "paused", "breakpoint"],
    does: "ask",
    wish: "Explain {it}. Use the code, the calls and the values that are here, and go back step by step to where it comes from. Say what they show and what you only suppose, and what to look at next to be sure.",
  },
  {
    id: "fixPaused",
    label: "Fix with AI",
    on: ["value", "paused", "breakpoint"],
    does: "agent",
    wish: `A program was stopped in the debugger, and something is wrong there: {it}\n\n${CAREFULLY}`,
  },
  {
    id: "edit",
    label: "Edit with AI…",
    on: ["selection"],
    top: ["selection"],
    does: "edit",
    wish: "",
  },
  {
    id: "generate",
    label: "Write code here…",
    on: ["space"],
    top: ["space"],
    does: "edit",
    wish: "",
  },
  {
    id: "resolve",
    label: "Suggest a resolution",
    on: ["gitConflict"],
    top: ["gitConflict"],
    does: "own",
    wish: "Resolve the conflicts in this piece. Keep what both sides wanted to do, and leave no conflict marks. Where both cannot be kept, prefer what still works with the code around it.",
  },
  {
    id: "explain",
    label: "Explain",
    on: [
      ...CODE,
      ...FILES,
      "problem",
      "space",
      "failure",
      "change",
      "gitConflict",
      "commit",
      "result",
      "conflict",
      "work",
    ],
    top: [...CODE, ...FILES, "change", "commit", "result", "conflict"],
    does: "ask",
    wish: "Explain {it}. Begin with what it is for or what it means, in a sentence or two, and then what matters about it.",
  },
  {
    id: "commitMessage",
    label: "Write a commit message",
    on: ["change"],
    top: ["change"],
    does: "own",
    wish: "Write the message for a commit with these changes. The first line says what it does, in the imperative, at most 72 characters. Add a body only if the reason is not clear from that.",
  },
  {
    id: "summary",
    label: "Summarise the changes",
    on: ["change", "commit"],
    does: "own",
    wish: SUMMARY,
  },
  {
    id: "changeAll",
    label: "Change all of these…",
    on: ["result"],
    top: ["result"],
    does: "agent",
    wish: "",
    hint: "What to do with each",
  },
  {
    id: "suggestCommand",
    label: "Suggest a command…",
    on: ["terminal"],
    top: ["terminal"],
    does: "own",
    wish: "",
    hint: "What the command should do",
  },
  {
    id: "assign",
    label: "Let an agent work here…",
    on: FILES,
    does: "agent",
    wish: "",
    hint: "What it should do here",
  },
  {
    id: "fixAll",
    label: "Fix all like this",
    on: ["problem"],
    does: "agent",
    wish: `Fix all of these problems, which are of one kind: {it}\n\n${CAREFULLY}`,
  },
  {
    id: "repair",
    label: "Fix",
    on: ["selection"],
    does: "edit",
    wish: "Fix what is wrong in this piece. Change only what is needed for that. If nothing is wrong, leave it exactly as it is.",
  },
  {
    id: "improve",
    label: "Improve",
    on: ["selection"],
    does: "edit",
    wish: "Improve this piece: clearer names, safer handling of what can go wrong, less work where that is easy. It must keep doing the same.",
  },
  {
    id: "simplify",
    label: "Simplify",
    on: CODE,
    does: "edit",
    wish: "Make this piece simpler and shorter. It must keep doing exactly the same.",
  },
  {
    id: "comments",
    label: "Add comments",
    on: ["selection"],
    does: "edit",
    wish: "Add short comments where the reason is not clear from the code. Change no code.",
  },
  {
    id: "document",
    label: "Document",
    on: ["symbol"],
    does: "edit",
    wish: "Add a doc comment to this, in the form that is usual for the language and this file. Say what it is for, and what is not clear from its signature. Change no code.",
  },
  {
    id: "findProblems",
    label: "Find problems",
    on: ["symbol"],
    does: "ask",
    wish: REVIEW,
  },
  {
    id: "rename",
    label: "Suggest a better name",
    on: ["symbol"],
    does: "own",
    wish: "Suggest up to five better names for {it}, the best first, in the style of this file. One name on each line and nothing else.",
  },
  { id: "tests", label: "Write tests", on: [...CODE, ...FILES], does: "agent", wish: TESTS },
  {
    id: "convert",
    label: "Convert to another language…",
    on: ["selection"],
    does: "own",
    wish: "Write this piece in {language}, the way it is usual there. Name in a comment what has no equal in it.",
  },
  {
    id: "explainFile",
    label: "Explain this file",
    on: ["space"],
    does: "ask",
    wish: "Explain the file {it}: what it is for, how it is built, and what one should know before changing it.",
  },
  { id: "reviewFile", label: "Review this file", on: ["space"], does: "ask", wish: REVIEW },
  {
    id: "review",
    label: "Review",
    on: [...FILES, "change", "commit", "work"],
    does: "ask",
    wish: REVIEW,
  },
  {
    id: "findBugs",
    label: "Find bugs",
    on: FILES,
    does: "ask",
    wish: "Look for real bugs in {it}. For each, name the file and line and a case in which it goes wrong. Leave out what you are not sure of, or say so. Say so if you find none.",
  },
  {
    id: "status",
    label: "Ask for a status",
    on: ["agent", "task"],
    top: ["agent"],
    does: "own",
    wish: "How far are you, what is left, and does anything hold you up?",
  },
  {
    id: "instruct",
    label: "Give new instructions…",
    on: ["agent"],
    does: "own",
    wish: "",
  },
  { id: "assignTask", label: "Give it a task…", on: ["agent"], does: "own", wish: "" },
  {
    id: "startOn",
    label: "Let an agent do it",
    on: ["task"],
    top: ["task"],
    does: "own",
    wish: "",
  },
  { id: "handTo", label: "Give it to…", on: ["task"], does: "own", wish: "" },
  { id: "pause", label: "Pause", on: ["agent", "task"], does: "own", wish: "" },
  { id: "resume", label: "Go on", on: ["agent", "task"], does: "own", wish: "" },
  { id: "halt", label: "Stop", on: ["task"], does: "own", wish: "" },
];

/** One entry of `ai.actions`: a change to an action that is there, or an action of the user. */
export interface ActionSetting {
  name?: string;
  wish?: string;
  on?: string[];
  does?: "ask" | "edit" | "agent";
  model?: string;
  isHidden?: boolean;
  isTop?: boolean;
  /** Where it stands in the list. */
  order?: number;
}

export const isSpot = (name: string): name is Spot => name in SPOTS;

/** New text can only stand over text. */
export const canEdit = (spot: Spot) => ["selection", "symbol", "space", "problem"].includes(spot);

export function mergeActions(changes: Record<string, ActionSetting>): AiAction[] {
  const usual = BUILT_IN.map((action) => {
    const change = changes[action.id];
    if (!change) return action;
    const { model, isHidden, isTop, wish } = change;
    const top = isTop === undefined ? action.top : isTop ? action.on : [];
    return {
      ...action,
      ...(top ? { top } : {}),
      ...(isTop ? { isPinned: true } : {}),
      ...(model ? { model } : {}),
      ...(isHidden ? { isHidden } : {}),
      // An empty one asks the user, which is not a change of the words.
      ...(wish && action.wish !== "" ? { wish } : {}),
    };
  });
  const known = new Set(BUILT_IN.map(({ id }) => id));
  const own = Object.entries(changes).flatMap(([id, change]): AiAction[] => {
    const { name, wish = "", on = [], does = "ask", model, isHidden, isTop } = change;
    if (known.has(id) || !name) return [];
    const spots = on.filter(isSpot).filter((spot) => does !== "edit" || canEdit(spot));
    return [
      {
        id,
        label: name,
        on: spots,
        does,
        wish,
        isOwn: true,
        ...(wish === "" ? { hint: "What to do" } : {}),
        ...(isTop ? { top: spots, isPinned: true } : {}),
        ...(model ? { model } : {}),
        ...(isHidden ? { isHidden } : {}),
      },
    ];
  });
  return [...usual, ...own]
    .map((action, index) => ({ ...action, order: changes[action.id]?.order ?? index }))
    .toSorted((a, b) => a.order - b.order);
}

/** At most this many stand beside "Ask AI…". */
const MOST_ON_TOP = 2;

/** Which actions a menu shows for what was clicked, and where. */
export function arrange(actions: AiAction[], spots: Spot[]) {
  const fitting = actions.filter(
    ({ on, isHidden }) => !isHidden && on.some((spot) => spots.includes(spot)),
  );
  const isBroken = spots.some((spot) => spot === "problem" || spot === "failure");
  // Before everything else, because it is what one wants when something is broken.
  const first = isBroken ? fitting.filter(({ id }) => id === "fix") : [];
  const rest = fitting.filter((action) => !first.includes(action));
  let room = MOST_ON_TOP - first.length;
  const top = rest.filter((action) => {
    if (!action.top?.some((spot) => spots.includes(spot))) return false;
    if (action.isPinned) return true;
    room -= 1;
    return room >= 0;
  });
  return { first, top, more: rest.filter((action) => !top.includes(action)) };
}

export const wordsFor = (wish: string, it: string) => wish.replaceAll("{it}", () => it);
