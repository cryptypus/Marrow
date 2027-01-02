import { create } from "zustand";
import { forgetCommand, registerCommand } from "../commands/registry";
import { host, messageOf } from "../host/bridge";
import { inform, notify } from "../stores/notifications";
import { askText, pick } from "../stores/overlay";
import { projectRoot, useProject } from "../stores/project";
import { useShell } from "../stores/shell";
import { newTerminal, sendToTerminal } from "../terminals/terminals";
import { join } from "../utils/paths";

export interface PlatformIoEnv {
  name: string;
  platform?: string | undefined;
  board?: string | undefined;
  framework?: string | undefined;
  monitorSpeed?: string | undefined;
  uploadPort?: string | undefined;
  libDeps: string[];
  buildFlags: string[];
}

interface PlatformIoStore {
  hasProject: boolean;
  envs: PlatformIoEnv[];
  activeEnv: string | null;
}

export const usePlatformIoState = create<PlatformIoStore>()(() => ({
  hasProject: false,
  envs: [],
  activeEnv: null,
}));

let registered = false;
let unsubProject: (() => void) | null = null;
let refreshSeq = 0;

const SAFE_ENV_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_LIB_SPEC = /^[A-Za-z0-9._/@^~+-]{1,128}$/;

/** Returns true only for safe PlatformIO environment names (no shell metacharacters). */
export function isSafePlatformIoEnvName(name: string): boolean {
  return SAFE_ENV_NAME.test(name) && !name.startsWith("-");
}

/** Returns true only for safe PlatformIO library specs (no shell metacharacters or leading options). */
export function isSafePlatformIoLibSpec(spec: string): boolean {
  return SAFE_LIB_SPEC.test(spec) && !spec.startsWith("-") && !spec.includes("..");
}

/** Parses `platformio.ini` `[env:*]` sections into structured environment descriptors. */
export function parsePlatformIoIni(text: string): PlatformIoEnv[] {
  const envs: PlatformIoEnv[] = [];
  let current: PlatformIoEnv | null = null;
  let currentListKey: "libDeps" | "buildFlags" | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const section = trimmed.slice(1, -1).trim();
      currentListKey = null;
      if (section.startsWith("env:")) {
        const name = section.slice(4).trim();
        if (isSafePlatformIoEnvName(name)) {
          current = { name, libDeps: [], buildFlags: [] };
          envs.push(current);
          continue;
        }
      }
      current = null;
      continue;
    }

    if (!current) continue;

    // Multiline continuation (indented values for lib_deps / build_flags, e.g. -DDEBUG=1)
    if (/^\s+/.test(rawLine) && currentListKey) {
      current[currentListKey].push(trimmed);
      continue;
    }

    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const value = trimmed.slice(eq + 1).trim();
    currentListKey = null;

    switch (key) {
      case "platform":
        current.platform = value;
        break;
      case "board":
        current.board = value;
        break;
      case "framework":
        current.framework = value;
        break;
      case "monitor_speed":
        current.monitorSpeed = value;
        break;
      case "upload_port":
        current.uploadPort = value;
        break;
      case "lib_deps":
        currentListKey = "libDeps";
        if (value) {
          current.libDeps.push(
            ...value
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean),
          );
        }
        break;
      case "build_flags":
        currentListKey = "buildFlags";
        if (value) current.buildFlags.push(value);
        break;
    }
  }

  return envs;
}

async function readEnvironments(root: string): Promise<PlatformIoEnv[]> {
  try {
    const bytes = await host.read(join(root, "platformio.ini"));
    return parsePlatformIoIni(new TextDecoder().decode(bytes));
  } catch {
    return [];
  }
}

export async function refreshPlatformIoProject() {
  const seq = ++refreshSeq;
  const root = projectRoot();
  if (!root) {
    usePlatformIoState.setState({ hasProject: false, envs: [], activeEnv: null });
    return;
  }
  const envs = await readEnvironments(root);
  if (seq !== refreshSeq || projectRoot() !== root) return;
  const current = usePlatformIoState.getState().activeEnv;
  usePlatformIoState.setState({
    hasProject: envs.length > 0,
    envs,
    activeEnv: current && envs.some((e) => e.name === current) ? current : null,
  });
}

async function runPioInTerminal(args: string[], label: string) {
  const root = projectRoot();
  if (!root) {
    notify("Open a PlatformIO project folder first.");
    return;
  }
  const { activeEnv } = usePlatformIoState.getState();
  if (activeEnv && !isSafePlatformIoEnvName(activeEnv)) {
    notify(`Refusing unsafe PlatformIO environment name: ${activeEnv}`);
    return;
  }
  const fullArgs = activeEnv ? [...args, "-e", activeEnv] : args;
  useShell.getState().showPanel("terminal");
  const id = await newTerminal();
  if (id === undefined) return;
  const cmd = `pio ${fullArgs.join(" ")}\n`;
  sendToTerminal(cmd);
  inform(`PlatformIO: ${label}${activeEnv ? ` (${activeEnv})` : ""}`);
}

async function runPioCommand(args: string[], label: string) {
  const root = projectRoot();
  if (!root) {
    notify("Open a PlatformIO project folder first.");
    return;
  }
  const { activeEnv } = usePlatformIoState.getState();
  if (activeEnv && !isSafePlatformIoEnvName(activeEnv)) {
    notify(`Refusing unsafe PlatformIO environment name: ${activeEnv}`);
    return;
  }
  const fullArgs = activeEnv ? [...args, "-e", activeEnv] : args;
  try {
    const out = await host.run({ program: "pio", args: fullArgs, cwd: root });
    if (out.code !== 0) {
      notify(`PlatformIO ${label} failed: ${out.stderr.trim() || out.stdout.trim()}`);
      return;
    }
    inform(`PlatformIO ${label} succeeded${activeEnv ? ` (${activeEnv})` : ""}.`);
  } catch (error) {
    notify(`PlatformIO ${label} failed: ${messageOf(error)}`);
  }
}

const COMMAND_IDS = [
  "addon.platformio.build",
  "addon.platformio.upload",
  "addon.platformio.clean",
  "addon.platformio.test",
  "addon.platformio.monitor",
  "addon.platformio.selectEnv",
  "addon.platformio.devices",
  "addon.platformio.installLib",
] as const;

export function activatePlatformIoAddon() {
  if (registered) return;
  registered = true;
  const hasProject = () => projectRoot() !== null;

  registerCommand("addon.platformio.build", {
    category: "PlatformIO",
    title: "Build Project",
    enabled: hasProject,
    run: () => runPioInTerminal(["run"], "Building"),
  });
  registerCommand("addon.platformio.upload", {
    category: "PlatformIO",
    title: "Upload Firmware",
    enabled: hasProject,
    run: () => runPioInTerminal(["run", "-t", "upload"], "Uploading"),
  });
  registerCommand("addon.platformio.clean", {
    category: "PlatformIO",
    title: "Clean Build",
    enabled: hasProject,
    run: () => runPioCommand(["run", "-t", "clean"], "clean"),
  });
  registerCommand("addon.platformio.test", {
    category: "PlatformIO",
    title: "Run Tests",
    enabled: hasProject,
    run: () => runPioInTerminal(["test"], "Testing"),
  });
  registerCommand("addon.platformio.monitor", {
    category: "PlatformIO",
    title: "Open Serial Monitor",
    enabled: hasProject,
    run: () => runPioInTerminal(["device", "monitor"], "Serial Monitor"),
  });
  registerCommand("addon.platformio.selectEnv", {
    category: "PlatformIO",
    title: "Switch Project Environment…",
    enabled: hasProject,
    run: async () => {
      const root = projectRoot();
      if (!root) return;
      const envs = await readEnvironments(root);
      if (projectRoot() !== root) return;
      if (envs.length === 0) {
        inform("No [env:*] sections found in platformio.ini.");
        return;
      }
      const { activeEnv } = usePlatformIoState.getState();
      pick("Select PlatformIO environment", [
        {
          label: "Default (all environments)",
          detail: activeEnv === null ? "Active" : "",
          run: () => {
            usePlatformIoState.setState({ activeEnv: null });
            inform("PlatformIO environment reset to default.");
          },
        },
        ...envs.map((env) => ({
          label: env.name,
          detail: [env.board, env.platform, env.framework, env.name === activeEnv ? "Active" : ""]
            .filter(Boolean)
            .join(" · "),
          run: () => {
            usePlatformIoState.setState({ activeEnv: env.name });
            inform(`Active PlatformIO environment: ${env.name}`);
          },
        })),
      ]);
    },
  });
  registerCommand("addon.platformio.devices", {
    category: "PlatformIO",
    title: "List Connected Devices",
    enabled: hasProject,
    run: () => runPioInTerminal(["device", "list"], "Listing devices"),
  });
  registerCommand("addon.platformio.installLib", {
    category: "PlatformIO",
    title: "Install Library…",
    enabled: hasProject,
    run: async () => {
      const lib = await askText({
        title: "PlatformIO library name or owner/name",
        value: "",
        placeholder: "bblanchon/ArduinoJson",
        action: "Install",
      });
      if (!lib?.trim()) return;
      const spec = lib.trim();
      if (!isSafePlatformIoLibSpec(spec)) {
        notify("Invalid library specifier: must not start with '-' or contain unsafe characters.");
        return;
      }
      await runPioInTerminal(["pkg", "install", "-l", spec], `Installing ${spec}`);
    },
  });
  void refreshPlatformIoProject();
  unsubProject = useProject.subscribe(() => void refreshPlatformIoProject());
}

export function deactivatePlatformIoAddon() {
  if (!registered) return;
  registered = false;
  refreshSeq++;
  unsubProject?.();
  unsubProject = null;
  usePlatformIoState.setState({ hasProject: false, envs: [], activeEnv: null });
  for (const id of COMMAND_IDS) forgetCommand(id);
}
