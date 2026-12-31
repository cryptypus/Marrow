import { afterAll, describe, expect, it } from "vitest";

import {
  baseName,
  extensionOf,
  isInside,
  join,
  parentOf,
  pathKey,
  relativeTo,
  samePath,
  setPlatform,
} from "../../src/utils/paths";

afterAll(() => setPlatform("win32"));

describe("on Windows", () => {
  it("reads both separators and writes its own", () => {
    setPlatform("win32");
    expect(baseName("C:\\work/app\\main.rs")).toBe("main.rs");
    expect(join("C:\\work", "src/main.rs")).toBe("C:\\work\\src\\main.rs");
    expect(relativeTo("C:\\Work\\src\\a.rs", "c:\\work")).toBe("src/a.rs");
  });

  it("keeps the separator at the top of a disk", () => {
    setPlatform("win32");
    expect(parentOf("C:\\work")).toBe("C:\\");
    expect(join("C:\\", "work")).toBe("C:\\work");
    expect(isInside("C:\\work", "C:\\")).toBe(true);
  });

  it("ignores the case of names", () => {
    setPlatform("win32");
    expect(samePath("C:\\Work\\A.ts", "c:/work/a.TS")).toBe(true);
  });
});

describe("on Linux", () => {
  it("treats a backslash and the case as parts of a name", () => {
    setPlatform("linux");
    expect(baseName("/work/odd\\name")).toBe("odd\\name");
    expect(samePath("/work/A", "/work/a")).toBe(false);
    expect(pathKey("/work/A")).toBe("/work/A");
    expect(parentOf("/work")).toBe("/");
  });
});

it("does not take a folder with a longer name for one inside", () => {
  setPlatform("linux");
  expect(isInside("/work/app-old/x", "/work/app")).toBe(false);
  expect(relativeTo("/other/x", "/work")).toBe("/other/x");
});

it("finds the ending of a name", () => {
  expect(extensionOf("/a/archive.tar.GZ")).toBe("gz");
  expect(extensionOf("/a/.gitignore")).toBe("");
});
