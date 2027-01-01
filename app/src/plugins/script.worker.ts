import { evaluateScript, type ScriptRequest } from "./script";

self.onmessage = async ({ data }: MessageEvent<ScriptRequest>) => {
  try {
    self.postMessage({ value: await evaluateScript(data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
