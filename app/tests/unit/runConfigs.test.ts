import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  fillIn,
  forSystem,
  fromCargo,
  fromFile,
  launchFile,
  readLaunch,
  type RunConfig,
  toLaunch,
} from "../../src/debug/configs";
import { readTasks, taskNamed } from "../../src/debug/tasks";
import { setPlatform } from "../../src/utils/paths";

beforeAll(() => setPlatform("linux"));
afterAll(() => setPlatform("linux"));

const facts = { root: "/p", file: "/p/src/a.py", line: 3, selected: "x", separator: "/" };

describe("launch.json", () => {
  it("is read with its comments, and what cannot be used is named", () => {
    const { configs, problems } = readLaunch(`{
      // Mine
      "configurations": [
        { "name": "A", "type": "debugpy", "request": "launch", "program": "\${file}", },
        { "name": "B", "type": "chrome", "request": "launch" },
        { "name": "C", "type": "go", "request": "test" },
        { "type": "go" },
      ],
      "compounds": [{}],
    }`);
    expect(configs.map(({ name }) => name)).toEqual(["A"]);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toContain("no debugger for chrome");
    expect(readLaunch("{ no").problems).toEqual(["launch.json is not valid JSON"]);
    expect(readLaunch("")).toEqual({ configs: [], problems: [] });
  });

  it("has its variables filled in everywhere, or says which one it cannot", () => {
    const value = {
      a: ["${file}", 1],
      b: { c: "${relativeFile}:${lineNumber} $& ${selectedText}" },
    };
    expect(fillIn(value, facts)).toEqual({
      a: ["/p/src/a.py", 1],
      b: { c: "src/a.py:3 $& x" },
    });
    expect(fillIn("${fileBasenameNoExtension}${fileExtname}", facts)).toBe("a.py");
    expect(() => fillIn("${command:pick}", facts)).toThrow("${command:pick}");
    expect(() => fillIn("${file}", { ...facts, file: undefined })).toThrow("Open the file");
  });

  it("takes in the part for one system only", () => {
    const config = { name: "A", type: "lldb", request: "launch", program: "a" } as const;
    const both = { ...config, windows: { program: "a.exe" }, linux: { args: ["x"] } };
    expect(forSystem(both, "win32")).toEqual({ ...config, program: "a.exe" });
    expect(forSystem(both, "darwin")).toEqual(config);
  });
});

describe("what a debugger gets", () => {
  const config: RunConfig = { name: "A", type: "lldb", request: "launch", program: "a", cargo: {} };

  it("leaves out what is for the editor, and names what is lost", () => {
    const { launch, ignored } = toLaunch({ ...config, preLaunchTask: "x" }, "/p", true);
    expect(launch.args).toEqual({ program: "a", cwd: "/p" });
    expect(ignored).toEqual(["cargo"]);
    expect(launch.functions).toEqual(["rust_panic"]);
  });

  it("knows how to run without debugging", () => {
    expect(toLaunch(config, "/p", false).launch.args["noDebug"]).toBe(true);
  });

  it.each(["debugpy", "node"])("keeps an explicit integrated terminal for %s", (type) => {
    const { launch } = toLaunch({ ...config, type, console: "integratedTerminal" }, "/p", true);
    expect(launch.args["console"]).toBe("integratedTerminal");
  });
});

describe("what is found by itself", () => {
  it("offers the programs of a Cargo project, and not its libraries", () => {
    const text = JSON.stringify({
      target_directory: "C:\\p\\target",
      packages: [
        {
          name: "app",
          targets: [
            { name: "app", kind: ["bin"] },
            { name: "app_lib", kind: ["lib"] },
            { name: "check", kind: ["test"] },
          ],
        },
      ],
    });
    const [first, ...more] = fromCargo(text, true);
    expect(more).toEqual([]);
    expect(first).toMatchObject({
      name: "Run app",
      program: "C:\\p\\target\\debug\\app.exe",
      preLaunchTask: "cargo build --package app --bin app",
    });
    expect(readLaunch(launchFile([first!])).configs).toEqual([first]);
  });

  it("offers the open file where it can be run", () => {
    expect(fromFile("/p/a.py", "/p")[0]?.type).toBe("debugpy");
    expect(fromFile("/p/a.ts", "/p")[0]?.type).toBe("node");
    expect(fromFile("/elsewhere/a.py", "/p")).toEqual([]);
    expect(fromFile("/p/a.md", "/p")).toEqual([]);
  });
});

describe("tasks", () => {
  it("come from tasks.json, or are commands by name", () => {
    const tasks = readTasks(`{ "tasks": [
      { "label": "build", "type": "shell", "command": "make all && echo done" },
      { "type": "npm", "script": "dev" },
      { "label": "x", "type": "process", "command": "tool", "args": ["a b"], "options": { "cwd": "sub" } },
      { "label": "nothing" },
    ] }`);
    expect(tasks.map(({ label, isShell }) => [label, isShell])).toEqual([
      ["build", true],
      ["npm: dev", false],
      ["x", false],
    ]);
    expect(tasks[2]?.cwd).toBe("sub");
    expect(taskNamed("cargo build --bin app", tasks)).toMatchObject({
      program: "cargo",
      args: ["build", "--bin", "app"],
    });
    expect(taskNamed("cargo build && curl x", tasks)).toBeUndefined();
    expect(taskNamed("rm -rf /", tasks)).toBeUndefined();
  });
});
