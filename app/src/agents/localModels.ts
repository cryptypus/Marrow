import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";
import { registerCommand } from "../commands/registry";
import { agentHost, type LocalModelProgress, type LocalModelSize } from "../host/agents";
import { messageOf } from "../host/bridge";
import { confirmDone } from "../stores/notifications";
import { ask, pick } from "../stores/overlay";
import { changeSetting, setting, useSettings } from "../stores/settings";

const endpoint = "http://127.0.0.1:11434/v1";
const models = [
  { size: "small", name: "Qwen2.5 Coder 1.5B", download: "986 MB", tag: "qwen2.5-coder:1.5b" },
  { size: "large", name: "Qwen2.5 Coder 7B", download: "4.7 GB", tag: "qwen2.5-coder:7b" },
] as const;

export const useLocalModels = create<{
  model: string | undefined;
  progress: LocalModelProgress | undefined;
  error: string | undefined;
}>()(() => ({ model: undefined, progress: undefined, error: undefined }));

const canDownload = () =>
  setting("ai.enabled") &&
  !useSettings.getState().locked &&
  useLocalModels.getState().model === undefined;

async function download(size: LocalModelSize) {
  const offer = models.find((model) => model.size === size);
  if (!offer || !canDownload()) return;
  const choice = await ask(
    `Download ${offer.name}?`,
    `Ollama will download up to ${offer.download} to this computer. Once the model loads, Marrow will select it for chat.`,
    [{ id: "download", label: "Download and use", primary: true }],
  );
  if (choice !== "download" || !canDownload()) return;

  useLocalModels.setState({ model: offer.name, progress: undefined, error: undefined });
  try {
    const tag = await agentHost.downloadLocalModel(size, (progress) => {
      useLocalModels.setState({ progress });
    });
    if (!setting("ai.enabled")) return;
    const known = setting("ai.models");
    const equivalent = Object.entries(known).find(
      ([, model]) => model.provider === "openai" && model.url === endpoint && model.model === tag,
    );
    let name = equivalent?.[0] ?? `${offer.name} (Ollama)`;
    if (!equivalent) {
      const base = name;
      for (let suffix = 2; Object.hasOwn(known, name); suffix += 1) name = `${base} ${suffix}`;
      await changeSetting("ai.models", {
        ...known,
        [name]: { provider: "openai", url: endpoint, model: tag },
      });
      if (setting("ai.models")[name]?.model !== tag) {
        throw new Error("The model loaded, but Marrow could not save its connection.");
      }
    }
    await changeSetting("ai.model.chat", name);
    if (setting("ai.model.chat") !== name) {
      throw new Error("The model loaded, but Marrow could not select it for chat.");
    }
    confirmDone(`${offer.name} is ready for chat.`);
  } catch (error) {
    useLocalModels.setState({ error: messageOf(error) });
  } finally {
    useLocalModels.setState({ model: undefined, progress: undefined });
  }
}

export function registerLocalModelCommands() {
  registerCommand("marrow.ai.downloadLocalModel", {
    category: "AI",
    title: "Download Local Model",
    enabled: canDownload,
    run: () =>
      pick(
        "Choose a model to download",
        models.map(({ size, name, download: bytes }) => ({
          label: name,
          detail: bytes,
          run: () => void download(size),
        })),
      ),
  });
  registerCommand("marrow.ai.getOllama", {
    category: "AI",
    title: "Get Ollama",
    enabled: () => setting("ai.enabled"),
    run: () => openUrl("https://ollama.com/download"),
  });
}

/** Starts an existing chat model on reopening Marrow without pulling a model in the background. */
export async function resumeLocalModel() {
  if (!setting("ai.enabled")) return;
  const chosen = setting("ai.models")[setting("ai.model.chat")];
  if (
    chosen?.provider === "openai" &&
    chosen.url === endpoint &&
    models.some(({ tag }) => tag === chosen.model)
  ) {
    await agentHost.startLocalModelServer();
    if (!setting("ai.enabled")) await agentHost.stopLocalModelServer();
  }
}

export async function syncLocalModel() {
  if (setting("ai.enabled")) await resumeLocalModel();
  else await agentHost.stopLocalModelServer();
}
