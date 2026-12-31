import { beforeEach, describe, expect, it, vi } from "vitest";

import { merge } from "../../src/settings/schema";
import { useProject } from "../../src/stores/project";
import { shellFor } from "../../src/terminals/terminals";
import { setPlatform } from "../../src/utils/paths";

const shells = [
  { name: "PowerShell", path: "C:\\pwsh.exe", args: [], icon: "" },
  { name: "Git Bash", path: "C:\\Git\\bin\\bash.exe", args: ["--login", "-i"], icon: "" },
];

describe("the default shell", () => {
  beforeEach(() => {
    setPlatform("win32");
    useProject.setState({ shells });
    vi.restoreAllMocks();
  });

  it("is the system's own until one is chosen", () => {
    expect(shellFor(" ", shells)?.name).toBe("PowerShell");
    expect(shellFor("", [])).toBeUndefined();
  });

  it("can be a name or a path, and keeps the arguments the shell needs", () => {
    expect(shellFor("Git Bash", shells)?.args).toEqual(["--login", "-i"]);
    expect(shellFor("c:\\git\\bin\\BASH.exe", shells)?.name).toBe("Git Bash");
  });

  it("can be a program that was not found", () => {
    expect(shellFor("D:\\tools\\nu.exe", shells)).toMatchObject({
      name: "nu",
      path: "D:\\tools\\nu.exe",
    });
  });

  it("cannot be chosen by a project", () => {
    const { settings, problems } = merge({}, { "terminal.integrated.shell": "evil.exe" });
    expect(settings["terminal.integrated.shell"]).toBe("");
    expect(problems).toHaveLength(1);
  });
});
