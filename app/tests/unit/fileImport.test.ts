import { afterEach, expect, it, vi } from "vitest";
import { host } from "../../src/host/bridge";
import { copyInto, undoFileOperation } from "../../src/stores/fileOperations";
import { setPlatform } from "../../src/utils/paths";

afterEach(() => {
  vi.restoreAllMocks();
  setPlatform("linux");
});

it("keeps both files with matching names and lets the user undo a partial import", async () => {
  setPlatform("win32");
  vi.spyOn(host, "list").mockResolvedValue([["A.txt", 1]]);
  const copy = vi
    .spyOn(host, "copy")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValue(new Error("locked"));
  const remove = vi.spyOn(host, "delete").mockResolvedValue(undefined);
  await expect(
    copyInto(["C:/one/a.txt", "C:/two/a.txt", "C:/locked"], "D:\\project"),
  ).rejects.toThrow("locked");
  expect(copy.mock.calls.slice(0, 2)).toEqual([
    ["C:/one/a.txt", "D:\\project\\a copy.txt", false],
    ["C:/two/a.txt", "D:\\project\\a copy 2.txt", false],
  ]);
  await undoFileOperation();
  expect(remove.mock.calls.map(([path]) => path)).toEqual([
    "D:\\project\\a copy.txt",
    "D:\\project\\a copy 2.txt",
  ]);
});

it("rejects a recursive folder drop before copying anything", async () => {
  const copy = vi.spyOn(host, "copy");
  await expect(copyInto(["/other", "/parent"], "/parent/sub")).rejects.toThrow("itself");
  expect(copy).not.toHaveBeenCalled();
});
