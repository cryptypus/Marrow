/** Places where a program should stop, or say something. */
import { samePath } from "../utils/paths";
import type { Capabilities } from "./dap";

export interface Breakpoint {
  id: number;
  path: string;
  line: number;
  isOn: boolean;
  /** Stops only if this is true. */
  condition?: string;
  /** Stops only after so many times, in the words of the debugger. */
  hits?: string;
  /** Written to the console instead of stopping. `{}` holds expressions. */
  log?: string;
}

/** What a debugger made of one. */
export interface Taken {
  isVerified: boolean;
  /** Where it really is. */
  line?: number;
  why?: string;
}

/** Why a debugger cannot do what a breakpoint asks for. */
export function missingFor(
  { condition, hits, log }: Breakpoint,
  can: Capabilities,
): string | undefined {
  if (log !== undefined && !can.supportsLogPoints) return "This debugger cannot log messages.";
  if (condition !== undefined && !can.supportsConditionalBreakpoints) {
    return "This debugger has no conditions.";
  }
  if (hits !== undefined && !can.supportsHitConditionalBreakpoints) {
    return "This debugger does not count.";
  }
  return undefined;
}

export const toProtocol = ({ line, condition, hits, log }: Breakpoint) => ({
  line,
  ...(condition === undefined ? {} : { condition }),
  ...(hits === undefined ? {} : { hitCondition: hits }),
  ...(log === undefined ? {} : { logMessage: log }),
});

const isText = (value: unknown) => value === undefined || typeof value === "string";

/** Reads saved ones back, trusting none of it. */
export function parseBreakpoints(value: unknown): Omit<Breakpoint, "id">[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const { path, line, isOn, condition, hits, log } = item as Record<string, unknown>;
    if (typeof path !== "string" || !Number.isInteger(line) || (line as number) < 1) return [];
    if (![condition, hits, log].every(isText)) return [];
    return [
      {
        path,
        line: line as number,
        isOn: isOn !== false,
        ...(condition === undefined ? {} : { condition: condition as string }),
        ...(hits === undefined ? {} : { hits: hits as string }),
        ...(log === undefined ? {} : { log: log as string }),
      },
    ];
  });
}

export const inFile = (all: Breakpoint[], path: string) =>
  all.filter((one) => samePath(one.path, path));

/** After the text moved. Two that end up on one line become one. */
export function moved(all: Breakpoint[], path: string, lines: Map<number, number>): Breakpoint[] {
  const taken = new Set<number>();
  let isSame = true;
  const next = all.filter((one) => {
    if (!samePath(one.path, path)) return true;
    const line = lines.get(one.id) ?? one.line;
    if (line !== one.line) isSame = false;
    if (taken.has(line)) {
      isSame = false;
      return false;
    }
    taken.add(line);
    return true;
  });
  if (isSame) return all;
  return next.map((one) =>
    samePath(one.path, path) ? { ...one, line: lines.get(one.id) ?? one.line } : one,
  );
}
