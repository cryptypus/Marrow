import { afterEach, describe, expect, it, vi } from "vitest";

import { host } from "../../src/host/bridge";
import {
  isSafePlatformIoLibSpec,
  refreshPlatformIoProject,
  usePlatformIoState,
} from "../../src/addons/platformio";
import { useProject } from "../../src/stores/project";

afterEach(() => {
  vi.restoreAllMocks();
  useProject.setState({ root: null });
  usePlatformIoState.setState({ hasProject: false, envs: [], activeEnv: null });
});

describe("PlatformIO safety and refresh guards", () => {
  it("accepts valid library specs and rejects options, traversal, or shell metacharacters", () => {
    expect(isSafePlatformIoLibSpec("bblanchon/ArduinoJson@^7.0.0")).toBe(true);
    expect(isSafePlatformIoLibSpec("knolleary/PubSubClient")).toBe(true);
    expect(isSafePlatformIoLibSpec("AsyncTCP@1.1.1")).toBe(true);

    expect(isSafePlatformIoLibSpec("-l")).toBe(false);
    expect(isSafePlatformIoLibSpec("--storage-dir=/tmp/x")).toBe(false);
    expect(isSafePlatformIoLibSpec("foo/../bar")).toBe(false);
    expect(isSafePlatformIoLibSpec("foo; rm -rf /")).toBe(false);
    expect(isSafePlatformIoLibSpec("foo && whoami")).toBe(false);
    expect(isSafePlatformIoLibSpec("")).toBe(false);
  });

  it("ignores stale platformio.ini reads after a project switch", async () => {
    let resolveFirst!: (value: Uint8Array<ArrayBuffer>) => void;
    let resolveSecond!: (value: Uint8Array<ArrayBuffer>) => void;
    const readSpy = vi
      .spyOn(host, "read")
      .mockImplementationOnce(
        () =>
          new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const enc = new TextEncoder();
    useProject.setState({ root: "/projects/first" });
    const first = refreshPlatformIoProject();

    useProject.setState({ root: "/projects/second" });
    const second = refreshPlatformIoProject();

    resolveSecond(enc.encode("[env:second]\nboard = uno\n"));
    await second;
    expect(usePlatformIoState.getState().envs.map((e) => e.name)).toEqual(["second"]);

    resolveFirst(enc.encode("[env:first]\nboard = esp32dev\n"));
    await first;
    expect(readSpy).toHaveBeenCalledTimes(2);
    expect(usePlatformIoState.getState().envs.map((e) => e.name)).toEqual(["second"]);
    expect(usePlatformIoState.getState().hasProject).toBe(true);
  });
});
