/** Several copies of the app that take each other for different people on one network. */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launch, type RunningApp } from "./launch.ts";

export interface FakePerson {
  ip: string;
  login: string;
  name: string;
  device: string;
  online?: boolean;
}

export interface Network {
  file: string;
  people: FakePerson[];
  /** Writes who is there and how slow it is. The apps read it again by themselves. */
  change(next: { delayMs?: number; jitterMs?: number; offline?: string[] }): void;
}

const NAMES = ["Ana Ruiz", "Ben Okafor", "Chen Li", "Dara Novak", "Emil Berg", "Farah Aziz"];

/** Each test gets addresses of its own, because all of them use the same port. */
let used = 10;

export function network(count: number, delayMs = 0): Network {
  const start = used + (process.pid % 200) * 256;
  used += count;
  const people = Array.from({ length: count }, (_, index) => {
    const name = NAMES[index] ?? `Person ${index + 1}`;
    const first = name.split(" ")[0]!.toLowerCase();
    const number = start + index;
    return {
      ip: `127.${10 + (number >> 16)}.${(number >> 8) & 255}.${number & 255}`,
      login: `${first}@example.com`,
      name,
      device: `${first}-laptop`,
    };
  });
  const file = join(mkdtempSync(join(tmpdir(), "marrow-net-")), "network.json");
  const change: Network["change"] = ({ delayMs: delay = delayMs, jitterMs = 0, offline = [] }) =>
    writeFileSync(
      file,
      JSON.stringify({
        people: people.map((person) => ({ online: !offline.includes(person.name), ...person })),
        delayMs: delay,
        jitterMs,
      }),
    );
  change({});
  return { file, people, change };
}

export interface Someone extends RunningApp {
  me: FakePerson;
  /** Where joined projects go. */
  joined: string;
}

/** Starts the app as one of the people. */
export async function launchAs(
  net: Network,
  index: number,
  words: string[] = [],
  dataDir = mkdtempSync(join(tmpdir(), "marrow-test-")),
  more: object = {},
): Promise<Someone> {
  const me = net.people[index]!;
  // Use the full native path so settings.json and project paths match on Windows 8.3 TEMP dirs.
  const data = realpathSync.native(dataDir);
  const joined = join(data, "joined");
  mkdirSync(joined, { recursive: true });
  const settings = { "live.folder": joined, "marrow.languageServers": {}, ...more };
  writeFileSync(join(data, "settings.json"), JSON.stringify(settings), { flag: "a" });
  writeFileSync(join(data, "settings.json"), JSON.stringify(settings));
  const app = await launch([...words, "--fake-tailnet", net.file, me.ip], data);
  return Object.assign(app, { me, joined });
}
