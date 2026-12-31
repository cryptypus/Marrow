/** Tasks that come before a program starts: from `tasks.json`, or a command of Cargo and the like. */
import { readJson } from "../settings/file";

export interface Task {
  label: string;
  program: string;
  args: string[];
  /** The whole line is for a shell. */
  isShell: boolean;
  cwd?: string;
  env?: Record<string, string>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const areTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

export function readTasks(text: string): Task[] {
  const value = text.trim() === "" ? {} : readJson(text);
  const list = isObject(value) && Array.isArray(value["tasks"]) ? value["tasks"] : [];
  return list.flatMap((item: unknown): Task[] => {
    if (!isObject(item)) return [];
    const { label, taskName, type, command, script, args, options } = item;
    const { cwd, env } = isObject(options) ? options : {};
    const more = {
      ...(typeof cwd === "string" ? { cwd } : {}),
      ...(isObject(env) ? { env: env as Record<string, string> } : {}),
    };
    const own = areTexts(args) ? args : [];
    const name = label ?? taskName;
    if (type === "npm" && typeof script === "string") {
      const called = typeof name === "string" ? name : `npm: ${script}`;
      return [{ label: called, program: "npm", args: ["run", script], isShell: false, ...more }];
    }
    if (type === "cargo" && typeof command === "string") {
      const called = typeof name === "string" ? name : `cargo ${command}`;
      return [
        { label: called, program: "cargo", args: [command, ...own], isShell: false, ...more },
      ];
    }
    if (typeof name !== "string" || typeof command !== "string") return [];
    return [{ label: name, program: command, args: own, isShell: type !== "process", ...more }];
  });
}

/** Commands that are tasks by their own name. */
const KNOWN = /^(?:cargo|npm|pnpm|yarn|go|make|cmake) [\w\s./:=@-]+$/;

export function taskNamed(label: string, tasks: Task[]): Task | undefined {
  const own = tasks.find((task) => task.label === label);
  if (own || !KNOWN.test(label)) return own;
  const [program = "", ...args] = label.split(/\s+/);
  return { label, program, args, isShell: false };
}
