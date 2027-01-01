import type { ScriptRequest } from "./script";

export function runScript(request: ScriptRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./script.worker.ts", import.meta.url), { type: "module" });
    const stop = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error("Plugin script timed out."));
    }, 5000);
    worker.onmessage = ({ data }: MessageEvent<{ value: string } | { error: string }>) => {
      stop();
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.value);
    };
    worker.onerror = () => {
      stop();
      reject(new Error("The plugin script worker could not run."));
    };
    worker.postMessage(request);
  });
}
