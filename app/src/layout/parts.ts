/**
 * Everything around the text that can be hidden. An element names its part with `data-part`, and
 * one style sheet hides what the user does not want, so nothing else has to know.
 */
export const PARTS = {
  title: {
    title: "Title bar",
    parts: {
      "title.icon": "Icon",
      "title.menu": "Menus",
      "title.history": "Back and forward",
      "title.search": "Search",
      "title.live": "Live",
      "title.people": "People",
      "title.sidebar": "Side bar button",
      "title.panel": "Panel button",
      "title.chat": "Chat button",
      "title.browser": "Browser button",
    },
  },
  activity: {
    title: "Activity bar",
    parts: {
      "activity.explorer": "Explorer",
      "activity.search": "Search",
      "activity.git": "Source control",
      "activity.debug": "Run and debug",
      "activity.testing": "Testing",
      "activity.addons": "Addons",
      "activity.plugins": "Plugins",
      "activity.live": "Live",
      "activity.agents": "Agents",
      "activity.backups": "Backups",
      "activity.compilers": "Toolchains",
      "activity.profile": "Profile",
      "activity.settings": "Settings",
      "activity.badges": "Numbers",
    },
  },
  sidebar: { title: "Side bar title", parts: {} },
  live: {
    title: "Live view",
    parts: {
      "live.people": "People",
      "live.audience": "Visible to",
      "live.git": "Git differences",
      "live.tools": "Compiler differences",
      "live.history": "Resolved automatically",
      "live.servers": "Servers",
      "live.elsewhere": "Also live on this computer",
    },
  },
  agents: {
    title: "Agents view",
    parts: {
      "agents.tasks": "Tasks",
      "agents.finished": "Finished work",
      "agents.messages": "Messages",
    },
  },
  git: { title: "Commits in source control", parts: {} },
  tabs: {
    title: "Tabs",
    parts: { "tabs.faces": "People on tabs", "tabs.buttons": "Buttons beside tabs" },
  },
  panel: {
    title: "Panel tabs",
    parts: {
      "panel.problems": "Problems",
      "panel.output": "Output",
      "panel.console": "Debug console",
      "panel.terminal": "Terminal",
      "panel.shared": "Shared terminals",
      "panel.buttons": "Maximize and close",
    },
  },
  status: {
    title: "Status bar",
    parts: {
      "status.branch": "Branch",
      "status.sync": "Pull and push",
      "status.problems": "Problems",
      "status.live": "Live",
      "status.tools": "Missing tools",
      "status.file": "Facts about a picture",
      "status.position": "Line and column",
      "status.indentation": "Indentation",
      "status.encoding": "Encoding",
      "status.lineEnds": "Line ends",
      "status.server": "Missing language server",
      "status.language": "Language",
    },
  },
} as const satisfies Record<string, { title: string; parts: Record<string, string> }>;

type Bars = typeof PARTS;
export type Bar = keyof Bars;
export type Part = Bar | { [B in Bar]: keyof Bars[B]["parts"] & string }[Bar];

/** Every part by name, the bars themselves too. */
export const PART_NAMES = Object.fromEntries(
  Object.entries(PARTS).flatMap(([bar, { title, parts }]) => [
    [bar, title],
    ...Object.entries(parts),
  ]),
) as Record<Part, string>;

export const isPart = (name: string): name is Part => Object.hasOwn(PART_NAMES, name);

export const barOf = (part: Part) => part.split(".")[0] as Bar;

/** The parts of a bar, itself first. */
export const partsOf = (bar: Bar): Part[] => [bar, ...(Object.keys(PARTS[bar].parts) as Part[])];

/** The rule that hides what is hidden. Names nobody knows are left out. */
export function hidingRule(hidden: Record<string, boolean>): string {
  const names = Object.keys(hidden).filter((name) => hidden[name] === true && isPart(name));
  if (names.length === 0) return "";
  return `${names.map((name) => `[data-part="${name}"]`).join(",")}{display:none!important}`;
}

/** The setting after one part was shown or hidden. */
export function withPart(hidden: Record<string, boolean>, part: Part): Record<string, boolean> {
  const { [part]: was, ...rest } = hidden;
  return was === true ? rest : { ...rest, [part]: true };
}
