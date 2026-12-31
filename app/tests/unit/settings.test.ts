import { describe, expect, it } from "vitest";

import { serverFor } from "../../src/languages/servers";
import { buildRules, shortcutFor } from "../../src/commands/shortcuts";
import { DEFAULTS, merge, problemWith, type SettingKey } from "../../src/settings/schema";
import { copyName, problemWithName } from "../../src/stores/fileOperations";
import { useProject } from "../../src/stores/project";
import { findLinks } from "../../src/terminals/links";

describe("settings", () => {
  it("have defaults that pass their own check", () => {
    for (const [key, value] of Object.entries(DEFAULTS)) {
      expect([key, problemWith(key as SettingKey, value)]).toEqual([key, undefined]);
    }
  });

  it("let the project win over the user, and a wrong value count as absent", () => {
    const { settings, problems } = merge(
      { "editor.tabSize": 2, "editor.fontSize": "big" },
      { "editor.tabSize": 8 },
    );
    expect(settings["editor.tabSize"]).toBe(8);
    expect(settings["editor.fontSize"]).toBe(DEFAULTS["editor.fontSize"]);
    expect(problems.map(({ key }) => key)).toEqual(["editor.fontSize"]);
  });

  it("do not let a project choose programs to run", () => {
    const evil = { "marrow.languageServers": { rust: { command: "evil", languages: ["rust"] } } };
    expect(merge({}, evil).settings["marrow.languageServers"]).toEqual({});
    expect(merge({}, evil).problems).toHaveLength(1);
  });
});

describe("shortcuts", () => {
  const rule = (
    command: string,
    key: string,
    source: "default" | "editor" | "user" = "default",
  ) => ({
    command,
    key,
    source,
  });

  it("show the last one, but the first of Monaco's own", () => {
    const rules = buildRules([rule("a", "f12", "editor"), rule("a", "ctrl+f12", "editor")]);
    expect(shortcutFor("a", rules)).toBe("f12");
    expect(shortcutFor("a", [...rules, rule("a", "ctrl+g", "user")])).toBe("ctrl+g");
  });

  it("go away with a minus in front", () => {
    const rules = buildRules([rule("a", "f1"), rule("a", "f2"), rule("-a", "f1", "user")]);
    expect(rules.map(({ key }) => key)).toEqual(["f2"]);
  });
});

describe("language servers", () => {
  it("come from the user's settings first, and can be turned off", () => {
    expect(serverFor("rust", {})?.name).toBe("rust-analyzer");
    expect(serverFor("rust", { rust: false })).toBeUndefined();
    const own = serverFor("zig", { zig: { command: "zls", languages: ["zig"] } });
    expect(own?.custom?.command).toBe("zls");
    expect(serverFor("plaintext", {})).toBeUndefined();
  });
});

describe("file names", () => {
  const on = (platform: "win32" | "linux") =>
    useProject.setState(({ boot }) => ({ boot: { ...boot, platform } }));

  it("follow the rules of the system", () => {
    on("win32");
    expect(problemWithName("a:b", [])).toBeDefined();
    expect(problemWithName("nul.txt", [])).toBeDefined();
    expect(problemWithName("README.MD", ["readme.md"])).toBeDefined();
    on("linux");
    expect(problemWithName("a:b", [])).toBeUndefined();
    expect(problemWithName("README.MD", ["readme.md"])).toBeUndefined();
    expect(problemWithName("..", [])).toBeDefined();
  });

  it("of copies are never taken", () => {
    expect(copyName("a.txt", ["a.txt"])).toBe("a copy.txt");
    expect(copyName("a.txt", ["a.txt", "A Copy.txt"])).toBe("a copy 2.txt");
    expect(copyName(".env", [".env"])).toBe(".env copy");
  });
});

it("finds files with their line in terminal output", () => {
  const [rust] = findLinks("  --> src\\main.rs:12:5");
  expect(rust).toMatchObject({ path: "src\\main.rs", line: 12, column: 5 });
  expect(findLinks("src/a.ts(3,7): error")[0]).toMatchObject({ line: 3, column: 7 });
  expect(findLinks("C:\\work\\b.py")[0]?.path).toBe("C:\\work\\b.py");
});
