import { create } from "zustand";

import { host, isHostError, messageOf } from "../host/bridge";
import { readJson, withEntry } from "../settings/file";
import { DEFAULTS, merge, type SettingKey, type Settings } from "../settings/schema";
import { join, samePath } from "../utils/paths";
import { notify } from "./notifications";

interface SettingsState {
  values: Settings;
  /** What the user's own file sets, so that the page can show what differs. */
  own: Record<string, unknown>;
  problems: string[];
  /** The user's file is damaged. It is never written to until it is repaired. */
  locked: boolean;
}

export const useSettings = create<SettingsState>()(() => ({
  values: DEFAULTS,
  own: {},
  problems: [],
  locked: false,
}));

export const setting = <K extends SettingKey>(key: K): Settings[K] =>
  useSettings.getState().values[key];

export const useSetting = <K extends SettingKey>(key: K): Settings[K] =>
  useSettings((state) => state.values[key]);

let userFile = "";
let projectFile: string | undefined;

export const settingsFile = () => userFile;

/** The text of a file, or nothing if there is none. */
async function textOf(path: string): Promise<string> {
  try {
    return new TextDecoder().decode(await host.read(path));
  } catch (error) {
    if (isHostError(error) && error.code === "EntryNotFound") return "";
    throw error;
  }
}

async function entriesOf(path: string): Promise<Record<string, unknown> | undefined> {
  const text = await textOf(path);
  if (text.trim() === "") return {};
  const value = readJson(text);
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  return isObject ? (value as Record<string, unknown>) : undefined;
}

async function reload() {
  const user = await entriesOf(userFile);
  const project = projectFile === undefined ? {} : await entriesOf(projectFile);
  const { settings, problems } = merge(user ?? {}, project ?? {});
  const messages = problems.map(({ message }) => message);
  if (!user) messages.unshift(`${userFile} is not valid JSON, so the defaults are in use`);
  if (!project) messages.push(`${projectFile} is not valid JSON and is not used`);
  const before = useSettings.getState().problems;
  for (const message of messages) if (!before.includes(message)) notify(message);
  useSettings.setState({
    values: settings,
    own: user ?? {},
    problems: messages,
    locked: user === undefined,
  });
}

/** Resolves to whether this is the first start, when there is no settings file yet. */
export async function loadSettings(dataDir: string, folder: string | null): Promise<boolean> {
  userFile = join(dataDir, "settings.json");
  projectFile = folder === null ? undefined : join(folder, ".vscode/settings.json");
  const isFirst = await host.stat(userFile).then(
    () => false,
    () => true,
  );
  try {
    await reload();
  } catch (error) {
    notify(`Settings could not be read: ${messageOf(error)}`);
  }
  return isFirst;
}

/** Call with files that changed on the disk. */
export function settingsChanged(paths: string[]) {
  const ours = [userFile, projectFile].filter((path) => path !== undefined);
  if (!paths.some((path) => ours.some((file) => samePath(file, path)))) return;
  reload().catch((error: unknown) => notify(messageOf(error)));
}

let writing: Promise<void> = Promise.resolve();

/** Changes the user's file, keeping everything else in it. `undefined` goes back to the default. */
export function changeSetting<K extends SettingKey>(key: K, value: Settings[K] | undefined) {
  const change = async () => {
    const text = await textOf(userFile);
    if (text.trim() !== "" && readJson(text) === undefined) {
      throw new Error("The settings file is damaged. Repair it before changing settings here.");
    }
    const next = new TextEncoder().encode(withEntry(text, key, value));
    await host.write(userFile, next, { create: true, overwrite: true });
    await reload();
  };
  // One at a time, so that quick changes do not undo each other.
  writing = writing.then(change).catch((error: unknown) => notify(messageOf(error)));
  return writing;
}
