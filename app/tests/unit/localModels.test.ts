import { expect, it, vi } from "vitest";
import {
  registerLocalModelCommands,
  resumeLocalModel,
  useLocalModels,
} from "../../src/agents/localModels";
import { executeCommand } from "../../src/commands/registry";
import { agentHost } from "../../src/host/agents";
import { ask, pick } from "../../src/stores/overlay";
import { changeSetting, setting, useSettings } from "../../src/stores/settings";

vi.mock("../../src/host/agents", () => ({
  agentHost: {
    downloadLocalModel: vi.fn<typeof agentHost.downloadLocalModel>(),
    startLocalModelServer: vi.fn<typeof agentHost.startLocalModelServer>(),
  },
}));
vi.mock("../../src/stores/overlay", () => ({
  ask: vi.fn<typeof ask>(),
  pick: vi.fn<typeof pick>(),
}));
vi.mock("../../src/stores/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/stores/settings")>()),
  changeSetting: vi.fn<typeof changeSetting>(),
}));

it("connects a downloaded local model and keeps the current chat model when a download fails", async () => {
  useSettings.setState(({ values }) => ({
    values: {
      ...values,
      "ai.enabled": true,
      "ai.model.chat": "Existing",
    },
  }));
  vi.mocked(changeSetting).mockImplementation(async (key, value) => {
    useSettings.setState(({ values }) => ({ values: { ...values, [key]: value } }));
  });
  vi.mocked(ask).mockResolvedValue("download");
  vi.mocked(agentHost.downloadLocalModel)
    .mockImplementationOnce(async (_, report) => {
      report({ status: "pulling", completed: 1, total: 2 });
      expect(setting("ai.model.chat")).toBe("Existing");
      return "qwen2.5-coder:1.5b";
    })
    .mockRejectedValueOnce(new Error("No space available"));
  registerLocalModelCommands();

  await executeCommand("marrow.ai.downloadLocalModel");
  vi.mocked(pick).mock.lastCall?.[1][0]?.run();
  await vi.waitFor(() => expect(setting("ai.model.chat")).toBe("Qwen2.5 Coder 1.5B (Ollama)"));
  expect(setting("ai.models")[setting("ai.model.chat")]).toEqual({
    provider: "openai",
    url: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-coder:1.5b",
  });
  await resumeLocalModel();
  expect(agentHost.startLocalModelServer).toHaveBeenCalledOnce();

  await vi.waitFor(() => expect(useLocalModels.getState().model).toBeUndefined());
  await executeCommand("marrow.ai.downloadLocalModel");
  vi.mocked(pick).mock.lastCall?.[1][1]?.run();
  await vi.waitFor(() => expect(useLocalModels.getState().error).toBe("No space available"));
  expect(setting("ai.model.chat")).toBe("Qwen2.5 Coder 1.5B (Ollama)");
});
