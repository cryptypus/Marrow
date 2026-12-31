/** Run configurations: reading `launch.json`, filling in its variables, and what each debugger gets. */
import type { DebuggerKind } from "../host/bridge";
import { readJson } from "../settings/file";
import { baseName, extensionOf, isInside, parentOf, relativeTo } from "../utils/paths";
import type { Launch } from "./session";

export interface RunConfig {
  name: string;
  type: string;
  request: "launch" | "attach";
  preLaunchTask?: string;
  [key: string]: unknown;
}

/** Read from a file, or found in the project. */
export interface Choice {
  config: RunConfig;
  from: "file" | "found";
}

/** What VS Code calls them. */
const KINDS: Record<string, DebuggerKind> = {
  lldb: "lldb",
  "lldb-dap": "lldb",
  debugpy: "python",
  python: "python",
  node: "node",
  "pwa-node": "node",
  go: "go",
};
export const kindOf = (type: string): DebuggerKind | undefined => KINDS[type];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What can be used of `launch.json`, and what is wrong with the rest. */
export function readLaunch(text: string): { configs: RunConfig[]; problems: string[] } {
  if (text.trim() === "") return { configs: [], problems: [] };
  const value = readJson(text);
  if (!isObject(value)) return { configs: [], problems: ["launch.json is not valid JSON"] };
  const list = Array.isArray(value["configurations"]) ? value["configurations"] : [];
  const problems: string[] = [];
  const configs = list.flatMap((item: unknown): RunConfig[] => {
    if (!isObject(item) || typeof item["name"] !== "string") {
      problems.push("A configuration without a name is left out");
      return [];
    }
    const { name, type, request } = item;
    if (typeof type !== "string" || !kindOf(type)) {
      problems.push(`${name}: Marrow has no debugger for ${String(type)}`);
      return [];
    }
    if (request !== "launch" && request !== "attach") {
      problems.push(`${name}: “request” must be launch or attach`);
      return [];
    }
    return [item as RunConfig];
  });
  if (Array.isArray(value["compounds"]) && value["compounds"].length > 0) {
    problems.push("Compounds are not supported");
  }
  return { configs, problems };
}

const SYSTEMS = { win32: "windows", darwin: "osx", linux: "linux" } as const;

/** Takes in the part for this system, and drops the others. */
export function forSystem(config: RunConfig, platform: keyof typeof SYSTEMS): RunConfig {
  const { windows, osx, linux, ...rest } = config;
  const own = { windows, osx, linux }[SYSTEMS[platform]];
  return { ...rest, ...(isObject(own) ? own : {}) } as RunConfig;
}

export interface Facts {
  root: string;
  file: string | undefined;
  line: number | undefined;
  selected: string;
  /** Between the parts of a path. */
  separator: string;
}

/** Fills in `${…}` everywhere. Fails with the first one that has no value here. */
export function fillIn<T>(value: T, facts: Facts): T {
  const { root, file, line, selected, separator } = facts;
  const needFile = () => {
    if (file === undefined) throw new Error("Open the file to run first.");
    return file;
  };
  const values: Record<string, () => string> = {
    workspaceFolder: () => root,
    workspaceRoot: () => root,
    workspaceFolderBasename: () => baseName(root),
    cwd: () => root,
    file: needFile,
    fileBasename: () => baseName(needFile()),
    fileBasenameNoExtension: () => baseName(needFile()).replace(/\.[^.]*$/, ""),
    fileDirname: () => parentOf(needFile()),
    fileExtname: () => `.${extensionOf(needFile())}`,
    relativeFile: () => relativeTo(needFile(), root),
    relativeFileDirname: () => relativeTo(parentOf(needFile()), root),
    lineNumber: () => String(line ?? 1),
    selectedText: () => selected,
    pathSeparator: () => separator,
    "/": () => separator,
  };
  const fill = (part: unknown): unknown => {
    if (typeof part === "string") {
      return part.replaceAll(/\$\{([^}]+)\}/g, (_, name: string) => {
        const found = values[name];
        if (!found) throw new Error(`Marrow does not know \${${name}} in a run configuration.`);
        return found();
      });
    }
    if (Array.isArray(part)) return part.map(fill);
    if (isObject(part)) {
      return Object.fromEntries(Object.entries(part).map(([key, inner]) => [key, fill(inner)]));
    }
    return part;
  };
  return fill(value) as T;
}

/** Fields that are for the editor and not for the debugger. */
const FOR_US = ["name", "type", "request", "preLaunchTask", "postDebugTask", "presentation"];
const PLAIN = ["internalConsoleOptions", "debugServer", "serverReadyAction"];
/** What other debuggers of the same name can do. Leaving it out in silence would be a surprise. */
const UNKNOWN: Partial<Record<DebuggerKind, string[]>> = {
  lldb: ["cargo", "terminal", "sourceLanguages", "targetCreateCommands", "processCreateCommands"],
};

export function toLaunch(
  config: RunConfig,
  root: string,
  isDebugging: boolean,
): { launch: Launch; ignored: string[] } {
  const kind = kindOf(config.type);
  if (!kind) throw new Error(`Marrow has no debugger for ${config.type}.`);
  const unknown = [...(UNKNOWN[kind] ?? []), "postDebugTask", ...PLAIN];
  const ignored = Object.keys(config).filter((key) => unknown.includes(key));
  const args = Object.fromEntries(
    Object.entries(config).filter(([key]) => !FOR_US.includes(key) && !ignored.includes(key)),
  );
  const cwd = args["cwd"] ?? root;
  const common = { ...args, cwd, ...(isDebugging ? {} : { noDebug: true }) };
  const base = { name: config.name, request: config.request, root };
  switch (kind) {
    case "lldb":
      // A panic goes through this function, and nobody sees where it came from otherwise.
      return {
        launch: { ...base, adapterId: "lldb-dap", args: common, functions: ["rust_panic"] },
        ignored,
      };
    case "python":
      return {
        launch: {
          ...base,
          adapterId: "debugpy",
          args: { justMyCode: true, ...common, type: "python", console: "internalConsole" },
        },
        ignored,
      };
    case "node":
      return {
        launch: {
          ...base,
          adapterId: "pwa-node",
          args: {
            ...common,
            name: config.name,
            type: "pwa-node",
            request: config.request,
            console: "internalConsole",
            __workspaceFolder: root,
          },
        },
        ignored,
      };
    case "go":
      return {
        launch: {
          ...base,
          adapterId: "go",
          args: { mode: "debug", ...common, outputMode: "remote" },
        },
        ignored,
      };
  }
}

// What is found without a file

interface CargoTarget {
  name: string;
  kind: string[];
}
interface CargoMetadata {
  target_directory: string;
  packages: { name: string; targets: CargoTarget[] }[];
}

/** The programs of a Cargo project, from what `cargo metadata` says. */
export function fromCargo(text: string, isWindows: boolean): RunConfig[] {
  const { packages, target_directory: folder } = JSON.parse(text) as CargoMetadata;
  return packages.flatMap(({ name: owner, targets }) =>
    targets
      .filter(({ kind }) => kind.includes("bin"))
      .map(({ name }) => ({
        name: `Run ${name}`,
        type: "lldb",
        request: "launch" as const,
        program: `${folder}${isWindows ? "\\" : "/"}debug${isWindows ? "\\" : "/"}${name}${isWindows ? ".exe" : ""}`,
        args: [],
        cwd: "${workspaceFolder}",
        preLaunchTask: `cargo build --package ${owner} --bin ${name}`,
      })),
  );
}

/** What can be started with the file that is open. */
export function fromFile(file: string | undefined, root: string): RunConfig[] {
  if (file === undefined || !isInside(file, root)) return [];
  const base = { request: "launch" as const, cwd: "${workspaceFolder}" };
  switch (extensionOf(file)) {
    case "py":
      return [{ ...base, name: "Python: this file", type: "debugpy", program: "${file}" }];
    case "js":
    case "mjs":
    case "cjs":
    // Node runs these by leaving the types out.
    // fallthrough
    case "ts":
    case "mts":
      return [{ ...base, name: "Node: this file", type: "node", program: "${file}" }];
    case "go":
      return [{ ...base, name: "Go: this folder", type: "go", program: "${fileDirname}" }];
    default:
      return [];
  }
}

/** The text of a `launch.json` with these in it. */
export const launchFile = (configs: RunConfig[]) =>
  `${JSON.stringify({ version: "0.2.0", configurations: configs }, null, 2)}\n`;
