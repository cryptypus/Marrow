import { existsSync } from "node:fs";
import { extensions, light, names } from "virtual:file-icons";
import { describe, expect, it } from "vitest";

import { iconName } from "../../src/utils/fileIcons";

describe("icons of files", () => {
  it.each([
    ["src/main.rs", "rust"],
    ["a.ts", "typescript"],
    ["a.tsx", "react_ts"],
    ["a.js", "javascript"],
    ["a.py", "python"],
    ["a.go", "go"],
    ["A.JAVA", "java"],
    ["a.cpp", "cpp"],
    ["a.cs", "csharp"],
    ["a.rb", "ruby"],
    ["a.min.php", "php"],
    ["package.json", "nodejs"],
    ["a.apng", "image"],
    ["a.mp4", "video"],
    ["a.ogg", "audio"],
    ["a.pdf", "pdf"],
  ])("%s", (path, icon) => expect(iconName(path)).toBe(icon));

  it("knows the longest ending first", () => {
    expect(iconName("a.d.ts")).toBe("typescript-def");
  });

  it("leaves other files alone", () => {
    expect(iconName("constructor")).toBeUndefined();
    expect(iconName("a.vb")).toBeUndefined();
  });

  it("has a picture for every name", () => {
    const all = [extensions, names, light].flatMap((group) => Object.values(group));
    const missing = all.filter(
      (icon) => !existsSync(`node_modules/material-icon-theme/icons/${icon}.svg`),
    );
    expect(missing).toEqual([]);
  });
});
