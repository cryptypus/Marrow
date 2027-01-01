import type { ScriptRequest } from "./script";

let sharedWorker: Worker | null = null;
let queue: Promise<void> = Promise.resolve();

function getWorker(): Worker {
  sharedWorker ??= new Worker(new URL("./script.worker.ts", import.meta.url), { type: "module" });
  return sharedWorker;
}

function resetWorker() {
  sharedWorker?.terminate();
  sharedWorker = null;
}

function runOnWorker(request: ScriptRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    const cleanup = () => {
      clearTimeout(timer);
      worker.onmessage = null;
      worker.onerror = null;
    };
    const timer = setTimeout(() => {
      cleanup();
      resetWorker();
      reject(new Error("Plugin script timed out."));
    }, 5000);
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      cleanup();
      if (data && typeof data === "object" && "error" in data && typeof data.error === "string") {
        reject(new Error(data.error));
      } else if (
        data &&
        typeof data === "object" &&
        "value" in data &&
        typeof data.value === "string"
      ) {
        resolve(data.value);
      } else {
        resetWorker();
        reject(new Error("Invalid response from plugin script worker."));
      }
    };
    worker.onerror = () => {
      cleanup();
      resetWorker();
      reject(new Error("The plugin script worker could not run."));
    };
    worker.postMessage(request);
  });
}

/** Runs a plugin script on a warm pooled QuickJS worker, serializing requests to bound memory. */
export function runScript(request: ScriptRequest): Promise<string> {
  const result = queue.then(() => runOnWorker(request));
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
