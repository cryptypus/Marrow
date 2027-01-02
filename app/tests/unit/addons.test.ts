import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { parseAddonCatalog } from "../../src/addons/catalog";
import {
  formatRelativeTime,
  isSafeGitRange,
  isSafeStashRef,
  parseGitBlamePorcelain,
  parseGitContributors,
  parseGitLog,
  parseGitStashes,
  truncateUtf8,
} from "../../src/addons/gitlens";
import { parsePlatformIoIni } from "../../src/addons/platformio";
import { parseAddonManifest } from "../../src/addons/store";

const REPO_ROOT = resolve(__dirname, "../../..");

describe("Repo-installable Addons catalog & manifests", () => {
  it("validates addons/catalog.json and every listed addon manifest", () => {
    const rawCatalog = readFileSync(resolve(REPO_ROOT, "addons/catalog.json"), "utf8");
    const catalog = parseAddonCatalog(rawCatalog);
    expect(catalog.addons.map((a) => a.id)).toEqual(["platformio", "gitlens"]);

    for (const entry of catalog.addons) {
      const rawManifest = readFileSync(resolve(REPO_ROOT, entry.manifestPath), "utf8");
      const manifest = parseAddonManifest(rawManifest);
      expect(manifest.id).toBe(entry.id);
      expect(manifest.name).toBe(entry.name);
      expect(manifest.permissions.length).toBeGreaterThan(0);
    }
    expect(formatRelativeTime(1_000_000, 1_000_120 * 1000)).toBe("2m ago");
  });
});

describe("PlatformIO addon parser", () => {
  it("parses platformio.ini environments, flags, and multiline lib_deps", () => {
    const ini = `
[platformio]
default_envs = esp32dev

[env:esp32dev]
platform = espressif32
board = esp32dev
framework = arduino
monitor_speed = 115200
upload_port = COM5
lib_deps =
  bblanchon/ArduinoJson@^7.0.0
  knolleary/PubSubClient
build_flags =
  -DDEBUG=1
  -O2

[env:uno]
platform = atmelavr
board = uno
framework = arduino
`;
    const envs = parsePlatformIoIni(ini);
    expect(envs).toHaveLength(2);
    expect(envs[0]).toEqual({
      name: "esp32dev",
      platform: "espressif32",
      board: "esp32dev",
      framework: "arduino",
      monitorSpeed: "115200",
      uploadPort: "COM5",
      libDeps: ["bblanchon/ArduinoJson@^7.0.0", "knolleary/PubSubClient"],
      buildFlags: ["-DDEBUG=1", "-O2"],
    });
    expect(envs[1]?.name).toBe("uno");
    expect(envs[1]?.board).toBe("uno");

    // Unsafe environment names with shell metacharacters are rejected (F-02).
    const malicious = parsePlatformIoIni(
      "[env:esp32; calc.exe]\nboard = esp32dev\n[env:bad && whoami]\nboard = uno\n[env:-flag]\nboard = uno\n",
    );
    expect(malicious).toEqual([]);
  });
});

describe("GitLens addon parsers", () => {
  it("parses git blame --porcelain output", () => {
    const porcelain = [
      "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678 12 12 1",
      "author Ada Lovelace",
      "author-mail <ada@example.com>",
      "author-time 1700000000",
      "summary Add analytical engine loop",
      "\treturn result;",
    ].join("\n");
    const blame = parseGitBlamePorcelain(porcelain, 12);
    expect(blame).toEqual({
      commit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      shortCommit: "a1b2c3d4",
      author: "Ada Lovelace",
      authorMail: "ada@example.com",
      authorTime: 1700000000,
      summary: "Add analytical engine loop",
      line: 12,
      uncommitted: false,
    });

    const uncommitted = parseGitBlamePorcelain(
      "0000000000000000000000000000000000000000 5 5 1\nauthor Not Committed Yet\n",
      5,
    );
    expect(uncommitted?.uncommitted).toBe(true);
  });

  it("parses git log, contributors, and stashes", () => {
    const log = "111111111111\x1f1111111\x1fAda\x1f2027-01-02\x1fInitial commit\n";
    expect(parseGitLog(log)).toEqual([
      {
        hash: "111111111111",
        shortHash: "1111111",
        author: "Ada",
        date: "2027-01-02",
        subject: "Initial commit",
      },
    ]);

    const shortlog =
      "    42\tAda Lovelace <ada@example.com>\n     7\tAlan Turing <alan@example.com>\n";
    expect(parseGitContributors(shortlog)).toEqual([
      { commits: 42, name: "Ada Lovelace", email: "ada@example.com" },
      { commits: 7, name: "Alan Turing", email: "alan@example.com" },
    ]);

    const stashes = "stash@{0}: WIP on main: abc1234 Work in progress\n";
    expect(parseGitStashes(stashes)).toEqual([
      { ref: "stash@{0}", message: "WIP on main: abc1234 Work in progress" },
    ]);
  });

  it("validates git ranges, stash refs, and truncates UTF-8 by byte budget", () => {
    expect(isSafeGitRange("main..HEAD")).toBe(true);
    expect(isSafeGitRange("v1.0.0...origin/main")).toBe(true);
    expect(isSafeGitRange("HEAD~3..HEAD")).toBe(true);
    expect(isSafeGitRange("--output=/tmp/x")).toBe(false);
    expect(isSafeGitRange("-n")).toBe(false);
    expect(isSafeGitRange("main HEAD")).toBe(false);
    expect(isSafeGitRange("")).toBe(false);

    expect(isSafeStashRef("stash@{0}")).toBe(true);
    expect(isSafeStashRef("stash@{12}")).toBe(true);
    expect(isSafeStashRef("stash@{0}; rm")).toBe(false);
    expect(isSafeStashRef("--force")).toBe(false);
    expect(isSafeStashRef("HEAD")).toBe(false);

    expect(truncateUtf8("hello", 10)).toEqual({ text: "hello", truncated: false });
    expect(truncateUtf8("éé", 4)).toEqual({ text: "éé", truncated: false });
    expect(truncateUtf8("éé", 3)).toEqual({ text: "é", truncated: true });
    expect(truncateUtf8("a😀b", 4)).toEqual({ text: "a", truncated: true });
    expect(truncateUtf8("a😀b", 5)).toEqual({ text: "a😀", truncated: true });
    expect(truncateUtf8("abc", 0)).toEqual({ text: "", truncated: true });
  });
});
