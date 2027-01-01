import { expect, it, vi } from "vitest";
import { forgetBackupPassphrase, setBackupPassphrase, useBackups } from "../../src/backups/store";
import { askText } from "../../src/stores/overlay";

vi.mock("../../src/stores/editors", () => ({ useEditors: {} }));
vi.mock("../../src/stores/tree", () => ({ loadTree: vi.fn<() => Promise<void>>() }));
vi.mock("../../src/stores/overlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/stores/overlay")>()),
  askText: vi.fn<typeof askText>(),
}));

it("only changes the session passphrase after confirmation and can forget it", async () => {
  const prompt = vi.mocked(askText);
  prompt.mockResolvedValueOnce("new passphrase").mockResolvedValueOnce(undefined);
  await setBackupPassphrase();
  expect(useBackups.getState().passphrase).toBe("");
  expect(prompt.mock.calls[1]?.[0].check?.("wrong")).toBe("Passphrases do not match.");

  prompt.mockResolvedValueOnce("new passphrase").mockResolvedValueOnce("new passphrase");
  await setBackupPassphrase();
  expect(useBackups.getState().passphrase).toBe("new passphrase");
  expect(prompt.mock.calls[2]?.[0].secret).toBe(true);
  forgetBackupPassphrase();
  expect(useBackups.getState().passphrase).toBe("");
});
