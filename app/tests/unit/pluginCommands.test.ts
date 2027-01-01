// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { executeCommand, registerCommand } from "../../src/commands/registry";
import { host } from "../../src/host/bridge";
import { registerPluginCommands } from "../../src/plugins/commands";
import { ask } from "../../src/stores/overlay";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn<typeof open>() }));
vi.mock("../../src/host/bridge", () => ({ host: { readPart: vi.fn<typeof host.readPart>() } }));
vi.mock("../../src/stores/overlay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/stores/overlay")>()),
  ask: vi.fn<typeof ask>(),
}));

it("confirms installation, runs the contributed command and removes it", async () => {
  const showBrowser = vi.fn<(options?: { url?: string }) => void>();
  registerCommand("marrow.browser.new", { title: "New Browser Tab", run: showBrowser });
  registerPluginCommands();
  vi.mocked(open).mockResolvedValue("project-tools.json");
  vi.mocked(host.readPart).mockResolvedValue(
    new TextEncoder().encode(
      JSON.stringify({
        apiVersion: 1,
        id: "project-tools",
        name: "Project Tools",
        commands: [
          {
            id: "docs",
            title: "Open Docs",
            actions: [{ type: "openBrowser", url: "https://example.com" }],
          },
        ],
      }),
    ),
  );
  const pluginCommand = "plugin.project-tools.docs";
  vi.mocked(ask).mockResolvedValueOnce("cancel");
  await executeCommand("marrow.plugins.install");
  await expect(executeCommand(pluginCommand)).rejects.toThrow("There is no command");

  vi.mocked(ask).mockResolvedValueOnce("install");
  await executeCommand("marrow.plugins.install");
  await executeCommand(pluginCommand);
  expect(showBrowser).toHaveBeenCalledWith({ url: "https://example.com/" });
  expect(localStorage.getItem("marrow.plugins.v1.project-tools")).toContain("Project Tools");

  vi.mocked(ask).mockResolvedValueOnce("remove");
  await executeCommand("marrow.plugins.remove", { id: "project-tools" });
  await expect(executeCommand(pluginCommand)).rejects.toThrow("There is no command");
  expect(localStorage.getItem("marrow.plugins.v1.project-tools")).toBeNull();
});
