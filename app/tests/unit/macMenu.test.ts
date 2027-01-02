import { expect, it, vi } from "vitest";
import { startMacMenu } from "../../src/app/macMenu";

const mocks = vi.hoisted(() => ({
  install: vi.fn<(menu: unknown) => void>(),
  action: vi.fn<(id: string) => void>(),
  subscribe: vi.fn<(listener: unknown) => void>(),
}));
vi.mock("@tauri-apps/api/menu", () => {
  const native = { new: async (options: unknown) => options };
  return {
    CheckMenuItem: native,
    Menu: { new: async (options: unknown) => ({ setAsAppMenu: () => mocks.install(options) }) },
    MenuItem: native,
    PredefinedMenuItem: native,
    Submenu: native,
  };
});
vi.mock("../../src/commands/registry", () => ({
  commandById: (id: string) => ({ title: id }),
  runCommand: mocks.action,
}));
vi.mock("../../src/commands/shortcuts", () => ({
  useShortcuts: { getState: () => ({ rules: [] }), subscribe: mocks.subscribe },
  shortcutFor: (id: string) => (id === "vscode.openFolder" ? "cmd+k cmd+o" : "cmd+o"),
}));
vi.mock("../../src/stores/notifications", () => ({ run: (fn: () => unknown) => fn() }));

it("builds macOS application and editing menus, including native clipboard actions", async () => {
  startMacMenu();
  await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledOnce());
  const { items } = mocks.install.mock.calls[0]![0] as {
    items: {
      text: string;
      items: { text?: string; item?: string; accelerator?: string; action?: () => void }[];
    }[];
  };
  expect(items[0]?.text).toBe("Marrow");
  const entries = items.flatMap((menu) => menu.items);
  expect(entries.filter((entry) => entry.text === "workbench.action.showAboutDialog")).toHaveLength(
    1,
  );
  expect(entries.map((entry) => entry.item)).toEqual(
    expect.arrayContaining(["Cut", "Copy", "Paste", "SelectAll", "Quit"]),
  );
  expect(entries.find((entry) => entry.text === "vscode.openFolder")?.accelerator).toBeUndefined();
  const open = entries.find((entry) => entry.text === "workbench.action.files.openFile");
  expect(open?.accelerator).toBe("Cmd+O");
  open?.action?.();
  expect(mocks.action).toHaveBeenCalledWith("workbench.action.files.openFile");
});
