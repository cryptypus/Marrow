import { getQuickJS, shouldInterruptAfterDeadline } from "quickjs-emscripten";

const maxText = 128 * 1024;
export interface ScriptRequest {
  source: string;
  input: string;
  language: string;
  settings?: Record<string, string | number | boolean>;
  pluginId?: string;
}

export async function evaluateScript({
  source,
  input,
  language,
  settings = {},
  pluginId = "",
}: ScriptRequest): Promise<string> {
  if (input.length > maxText)
    throw new Error("Select at most 128 Ki characters for a plugin script.");
  const quickJS = await getQuickJS();
  const runtime = quickJS.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 200));
  const vm = runtime.newContext();
  try {
    // Functions run in QuickJS. No Marrow, DOM or networking APIs are installed in this context.
    const value = vm.unwrapResult(vm.evalCode(`(${source})`, "plugin.js"));
    try {
      if (vm.typeof(value) !== "function")
        throw new Error("Plugin script source must be a function.");
      const argument = vm.newString(input);
      const lang = vm.newString(language);
      const contextJson = JSON.stringify({ pluginId, settings });
      const contextHandle = vm.unwrapResult(vm.evalCode(`(${contextJson})`, "context.json"));
      try {
        const result = vm.unwrapResult(
          vm.callFunction(value, vm.undefined, argument, lang, contextHandle),
        );
        try {
          if (vm.typeof(result) !== "string")
            throw new Error("Plugin scripts must return a string.");
          const output = vm.getString(result);
          if (output.length > maxText)
            throw new Error("Plugin script output exceeds 128 Ki characters.");
          return output;
        } finally {
          result.dispose();
        }
      } finally {
        contextHandle.dispose();
        argument.dispose();
        lang.dispose();
      }
    } finally {
      value.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}
