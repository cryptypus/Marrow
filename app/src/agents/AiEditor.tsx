/** Models and their keys, programs from outside, other servers, and what agents did. */
import { Check, CircleAlert, KeyRound, LoaderCircle, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { create } from "zustand";

import { runCommand } from "../commands/registry";
import { IconButton } from "../components/IconButton";
import { agentHost, type LogEntry, type Model, type SetUpPlan } from "../host/agents";
import { messageOf } from "../host/bridge";
import type { ModelSetting, SettingKey } from "../settings/schema";
import { confirmDone, run } from "../stores/notifications";
import { ask, askText } from "../stores/overlay";
import { changeSetting, setting, useSetting, useSettings } from "../stores/settings";
import { copy } from "../utils/copy";
import { useScrollMemory } from "../utils/scrollMemory";
import { ActionsPart } from "./ActionsPart";
import { IndexPart } from "./IndexPart";
import { MemoryPart } from "./MemoryPart";
import { RolesPart } from "./RolesPart";
import { PROGRAMS, type ProgramId, startProgram } from "./actions";
import { refreshAgents, useAgents } from "./store";
import { useLocalModels } from "./localModels";

/** Where the page scrolls to when it is opened for something. */
export const useAiPage = create<{ part: string | undefined }>()(() => ({ part: undefined }));

export default function AiEditor() {
  const scroller = useRef<HTMLDivElement>(null);
  useScrollMemory("ai", scroller);
  const part = useAiPage((state) => state.part);
  useEffect(() => {
    if (part === undefined) return;
    document.getElementById(`ai-${part}`)?.scrollIntoView();
    useAiPage.setState({ part: undefined });
  }, [part]);
  return (
    <div ref={scroller} className="h-full overflow-y-auto px-6 pt-5 pb-10">
      <div className="mx-auto max-w-2xl space-y-8">
        <Models />
        <IndexPart />
        <MemoryPart />
        <RolesPart />
        <ActionsPart />
        <Programs />
        <Rules />
        <Servers />
        <Log />
      </div>
    </div>
  );
}

const Part = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section id={`ai-${id}`} aria-label={title}>
    <h2 className="mb-1.5 text-base font-semibold">{title}</h2>
    {children}
  </section>
);

// Models

interface Preset {
  name: string;
  provider: Model["provider"];
  url?: string;
  model: string;
  needsKey: boolean;
}

const PRESETS: Record<string, Preset> = {
  Claude: { name: "Claude", provider: "anthropic", model: "claude-opus-5-6", needsKey: true },
  OpenAI: { name: "OpenAI", provider: "openai", model: "", needsKey: true },
  OpenRouter: {
    name: "OpenRouter",
    provider: "openai",
    url: "https://openrouter.ai/api/v1",
    model: "",
    needsKey: true,
  },
  Ollama: {
    name: "Ollama",
    provider: "openai",
    url: "http://localhost:11434/v1",
    model: "",
    needsKey: false,
  },
  "LM Studio": {
    name: "LM Studio",
    provider: "openai",
    url: "http://localhost:1234/v1",
    model: "",
    needsKey: false,
  },
  "Another address": { name: "", provider: "openai", url: "https://", model: "", needsKey: true },
};

const JOBS: { job: SettingKey & `ai.model.${string}`; label: string; none: string }[] = [
  { job: "ai.model.chat", label: "Chat", none: "None" },
  { job: "ai.model.agent", label: "Agents", none: "Like the chat" },
  { job: "ai.model.edit", label: "Edit with AI", none: "Like the chat" },
  { job: "ai.model.completions", label: "Completions while typing", none: "Off" },
  { job: "ai.model.meaning", label: "Search by meaning", none: "Off" },
];

export const modelNamed = (name: string): Model | undefined => {
  const known = setting("ai.models")[name];
  return known && { ...known, name };
};

function Models() {
  const models = useSetting("ai.models");
  const [isAdding, setAdding] = useState(false);
  const names = Object.keys(models);
  return (
    <Part id="models" title="Models">
      <LocalModels />
      <p className="mb-2 text-secondary">Keys are stored in your system keychain.</p>
      <ul className="divide-y divide-border border-y border-border">
        {names.map((name) => (
          <ModelRow key={name} model={{ ...models[name]!, name }} />
        ))}
      </ul>
      {isAdding || names.length === 0 ? (
        <AddModel
          {...(names.length > 0 ? { cancel: () => setAdding(false) } : {})}
          done={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="button mt-2" onClick={() => setAdding(true)}>
          Add a model
        </button>
      )}
      {names.length > 0 && (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)_13rem] items-center gap-x-4 gap-y-1.5">
          {JOBS.map((job) => (
            <Job key={job.job} {...job} names={names} />
          ))}
        </div>
      )}
    </Part>
  );
}

function LocalModels() {
  const { model, progress, error } = useLocalModels();
  const locked = useSettings((state) => state.locked);
  const percent =
    progress?.total && progress.completed !== null
      ? Math.min(100, Math.floor((100 * progress.completed) / progress.total))
      : undefined;
  return (
    <section aria-label="Local models" className="mb-4 space-y-2 rounded border border-border p-3">
      <h3 className="font-semibold">Local models</h3>
      <p className="text-secondary">
        Download a free coding model and use it in chat. Requires Ollama.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="button button-primary"
          disabled={model !== undefined || locked}
          onClick={() => runCommand("marrow.ai.downloadLocalModel")}
        >
          Download local model
        </button>
        <button type="button" className="button" onClick={() => runCommand("marrow.ai.getOllama")}>
          Get Ollama
        </button>
      </div>
      {model && (
        <p role="status" className="flex items-center gap-2 text-secondary">
          <LoaderCircle size={14} className="motion-safe:animate-spin" />
          <span>
            {model}. {progress?.status ?? "Preparing download"}
            {percent === undefined ? "" : ` (${percent}% of current file)`}
          </span>
        </p>
      )}
      {error && (
        <p role="alert" className="text-critical">
          {error}
        </p>
      )}
    </section>
  );
}

function Job({ job, label, none, names }: (typeof JOBS)[number] & { names: string[] }) {
  const id = useId();
  const value = useSetting(job);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="field"
        value={value}
        onChange={(event) => void changeSetting(job, event.target.value || undefined)}
      >
        <option value="">{none}</option>
        {names.map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
    </>
  );
}

const isLocal = (url: string | undefined) =>
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])/.test(url ?? "");

function ModelRow({ model }: { model: Model }) {
  const [hasKey, setHasKey] = useState<boolean>();
  const [state, setState] = useState<{ isBusy: boolean; text?: string; isGood?: boolean }>({
    isBusy: false,
  });
  const { name, provider, url } = model;
  useEffect(() => {
    let isCurrent = true;
    agentHost.hasKey({ name, provider, model: "", ...(url ? { url } : {}) }).then(
      (has) => isCurrent && setHasKey(has),
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [name, provider, url]);
  const giveKey = async () => {
    const key = await askText({
      title: `Key for ${name}`,
      value: "",
      secret: true,
      placeholder: "It goes into the keychain of your system",
      action: "Save",
    });
    if (key === undefined || key.trim() === "") return;
    await agentHost.setKey(model, key);
    setHasKey(true);
    setState({ isBusy: false });
  };
  const test = async () => {
    setState({ isBusy: true });
    try {
      const names = await agentHost.models(model);
      const isThere = names.includes(model.model);
      setState({
        isBusy: false,
        isGood: isThere || names.length === 0,
        text: isThere
          ? "It answers"
          : names.length === 0
            ? "It answers, but does not say which models it has"
            : `It answers, but has no model ${model.model}`,
      });
    } catch (error) {
      setState({ isBusy: false, isGood: false, text: messageOf(error) });
    }
  };
  const remove = async () => {
    const others = Object.entries(setting("ai.models")).filter(([other]) => other !== name);
    const sharesKey = others.some(([, one]) => one.provider === provider && one.url === url);
    if (hasKey && !sharesKey) await agentHost.setKey(model, null);
    for (const { job } of JOBS) if (setting(job) === name) await changeSetting(job, undefined);
    await changeSetting("ai.models", Object.fromEntries(others));
  };
  return (
    <li className="space-y-1 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate">{name}</p>
          <p className="truncate text-xs text-secondary">
            {model.model}
            {url ? `, ${url}` : ""}
            {hasKey === false && !isLocal(url) ? ", no key yet" : ""}
          </p>
        </div>
        {state.isBusy && <LoaderCircle size={14} className="motion-safe:animate-spin" />}
        <button type="button" className="button" disabled={state.isBusy} onClick={() => run(test)}>
          Test
        </button>
        <IconButton
          label={hasKey ? `Replace the key for ${name}` : `Give a key for ${name}`}
          icon={KeyRound}
          onClick={() => run(giveKey)}
        />
        <IconButton label={`Remove ${name}`} icon={Trash2} onClick={() => run(remove)} />
      </div>
      {state.text && <Result isGood={state.isGood === true}>{state.text}</Result>}
    </li>
  );
}

const Result = ({ isGood, children }: { isGood: boolean; children: ReactNode }) => (
  <p role="status" className="flex items-start gap-1.5 text-xs select-text wrap-anywhere">
    {isGood ? (
      <Check size={13} className="mt-0.5 flex-none text-added" />
    ) : (
      <CircleAlert size={13} className="mt-0.5 flex-none text-critical" />
    )}
    {children}
  </p>
);

function AddModel({ done, cancel }: { done: () => void; cancel?: () => void }) {
  const [kind, setKind] = useState("Claude");
  const preset = PRESETS[kind]!;
  const [name, setName] = useState(preset.name);
  const [url, setUrl] = useState(preset.url ?? "");
  const [model, setModel] = useState(preset.model);
  const [key, setKey] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [problem, setProblem] = useState<string>();
  const list = useId();
  const choose = (next: string) => {
    const { name: called, url: at = "", model: usual } = PRESETS[next]!;
    setKind(next);
    setName(called);
    setUrl(at);
    setModel(usual);
    setKnown([]);
    setProblem(undefined);
  };
  const entry = (): Model => ({
    name: name.trim(),
    provider: preset.provider,
    model: model.trim(),
    ...(preset.url === undefined ? {} : { url: url.trim().replace(/\/+$/, "") }),
  });
  const saveKey = async () => {
    if (key.trim() !== "") await agentHost.setKey(entry(), key);
  };
  const look = async () => {
    setProblem(undefined);
    try {
      await saveKey();
      const names = await agentHost.models(entry());
      setKnown(names);
      if (names.length === 0) setProblem("It does not say which models it has");
      else if (!names.includes(model)) setModel(names[0]!);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const isTaken = name.trim() in setting("ai.models");
  const isReady = name.trim() !== "" && !isTaken && model.trim() !== "";
  const add = async () => {
    await saveKey();
    const { name: called, ...rest } = entry();
    const models: Record<string, ModelSetting> = { ...setting("ai.models"), [called]: rest };
    await changeSetting("ai.models", models);
    if (setting("ai.model.chat") === "") await changeSetting("ai.model.chat", called);
    done();
  };
  const row = "contents [&>label]:text-secondary";
  return (
    <form
      className="mt-3 grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady) run(add);
      }}
    >
      <div className={row}>
        <label htmlFor={`${list}-kind`}>From</label>
        <select
          id={`${list}-kind`}
          className="field"
          value={kind}
          onChange={(event) => choose(event.target.value)}
        >
          {Object.keys(PRESETS).map((one) => (
            <option key={one}>{one}</option>
          ))}
        </select>
      </div>
      {preset.url !== undefined && (
        <div className={row}>
          <label htmlFor={`${list}-url`}>Address</label>
          <input
            id={`${list}-url`}
            className="field"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
      )}
      {preset.needsKey && (
        <div className={row}>
          <label htmlFor={`${list}-key`}>Key</label>
          <input
            id={`${list}-key`}
            type="password"
            autoComplete="off"
            className="field"
            placeholder="It goes into the keychain of your system"
            value={key}
            onChange={(event) => setKey(event.target.value)}
          />
        </div>
      )}
      <div className={row}>
        <label htmlFor={`${list}-model`}>Model</label>
        <span className="flex gap-1.5">
          <input
            id={`${list}-model`}
            className="field min-w-0 flex-1"
            list={`${list}-known`}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
          <datalist id={`${list}-known`}>
            {known.map((one) => (
              <option key={one}>{one}</option>
            ))}
          </datalist>
          <button type="button" className="button" onClick={() => run(look)}>
            Look what there is
          </button>
        </span>
      </div>
      <div className={row}>
        <label htmlFor={`${list}-name`}>Call it</label>
        <input
          id={`${list}-name`}
          className="field"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="col-start-2 space-y-1.5">
        {known.length > 0 && !problem && (
          <Result isGood>{`${known.length} models found. Choose one in the field.`}</Result>
        )}
        {problem && <Result isGood={false}>{problem}</Result>}
        {isTaken && <Result isGood={false}>There is a model with this name already</Result>}
        <button type="submit" className="button button-primary" disabled={!isReady}>
          Add
        </button>
        {cancel && (
          <button type="button" className="button ml-1.5" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

// Programs from outside

const OUTSIDE = ["claude-code", "codex", "cursor", "antigravity", ""];

function Programs() {
  return (
    <Part id="programs" title="Connect an agent you use already">
      <p className="mb-2 text-secondary">
        Each agent asks for permission the first time it opens a project.
      </p>
      <div className="mb-3 flex items-center gap-2">
        <button
          type="button"
          className="button"
          onClick={() => runCommand("marrow.agents.copyPrompt")}
        >
          Copy a prompt
        </button>
        <p className="min-w-0 flex-1 text-xs text-secondary">
          Paste it into an AI on this computer, and it connects itself.
        </p>
      </div>
      <ul className="divide-y divide-border border-y border-border">
        {OUTSIDE.map((program) => (
          <Program key={program} program={program} />
        ))}
      </ul>
    </Part>
  );
}

function Program({ program }: { program: string }) {
  const [plan, setPlan] = useState<SetUpPlan>();
  const [isOpen, setOpen] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    agentHost.plan(program).then(
      (found) => isCurrent && setPlan(found),
      (error: unknown) => isCurrent && setProblem(messageOf(error)),
    );
    return () => {
      isCurrent = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- set up means looked at again
  }, [program, round]);
  if (!plan) return problem ? <li className="py-2 text-xs text-critical">{problem}</li> : null;
  const { name, isFound, isDone, step, text } = plan;
  const setUp = async () => {
    setProblem(undefined);
    try {
      await agentHost.setUp(program, plan.seen);
      confirmDone(`${name} knows Marrow now. It takes effect when it starts the next time.`);
    } catch (error) {
      setProblem(messageOf(error));
    }
    setRound((now) => now + 1);
  };
  const canStart = program in PROGRAMS && isFound && isDone;
  return (
    <li className="space-y-2 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p>{name}</p>
          <p className="text-xs text-secondary">
            {program === ""
              ? "Anything that speaks MCP over its input and output"
              : isDone
                ? "Connected"
                : isFound
                  ? "Not connected"
                  : "Not found on this computer"}
          </p>
        </div>
        {canStart && (
          <button
            type="button"
            className="button"
            onClick={() => startProgram(program as ProgramId)}
          >
            Start it here
          </button>
        )}
        <button
          type="button"
          aria-expanded={isOpen}
          className="button"
          onClick={() => setOpen(!isOpen)}
        >
          {isOpen ? "Close" : isDone || program === "" ? "Show" : "Connect…"}
        </button>
      </div>
      {isOpen && (
        <div className="space-y-2">
          {step?.is === "run" && (
            <p className="text-xs">{isDone ? "This was run:" : "This command will be run:"}</p>
          )}
          {step?.is === "write" && (
            <p className="text-xs wrap-anywhere">
              {isDone
                ? "This is in"
                : step.before === null
                  ? "This file will be made:"
                  : "This will be added to"}{" "}
              <span className="select-text">{step.file}</span>
            </p>
          )}
          {program === "" && <p className="text-xs">Put this into its settings:</p>}
          <pre className="overflow-x-auto rounded-[3px] bg-editor p-2.5 font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
            {text}
          </pre>
          {plan.problem && <Result isGood={false}>{plan.problem}</Result>}
          {problem && <Result isGood={false}>{problem}</Result>}
          <div className="flex gap-1.5">
            {step && !isDone && (
              <button type="button" className="button button-primary" onClick={() => run(setUp)}>
                {step.is === "run" ? "Run it" : "Add it"}
              </button>
            )}
            <button type="button" className="button" onClick={() => copy(text, "it")}>
              Copy
            </button>
          </div>
          {program === "antigravity" && <AntigravityAllow />}
        </div>
      )}
    </li>
  );
}

/** Optional Antigravity CLI rule in `settings.json` so Marrow MCP tool calls run without prompts. */
function AntigravityAllow() {
  const [allowPlan, setAllowPlan] = useState<SetUpPlan>();
  const [removePlan, setRemovePlan] = useState<SetUpPlan>();
  const [problem, setProblem] = useState<string>();
  const [round, setRound] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    Promise.all([agentHost.plan("antigravity-allow"), agentHost.plan("antigravity-disallow")]).then(
      ([allow, remove]) => {
        if (!isCurrent) return;
        setAllowPlan(allow);
        setRemovePlan(remove);
      },
      (error: unknown) => isCurrent && setProblem(messageOf(error)),
    );
    return () => {
      isCurrent = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- re-reads settings after toggle
  }, [round]);

  if (!allowPlan) return problem ? <Result isGood={false}>{problem}</Result> : null;

  const toggle = async (enable: boolean) => {
    const target = enable ? allowPlan : removePlan;
    if (!target) return;
    setProblem(undefined);
    try {
      await agentHost.setUp(enable ? "antigravity-allow" : "antigravity-disallow", target.seen);
      confirmDone(
        enable
          ? "Marrow MCP tools are allowed in Antigravity CLI."
          : "Removed the Marrow MCP allow rule from Antigravity CLI.",
      );
    } catch (error) {
      setProblem(messageOf(error));
    }
    setRound((now) => now + 1);
  };

  const file = allowPlan.step?.is === "write" ? allowPlan.step.file : undefined;
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <p className="font-semibold">Allow all Marrow MCP tool calls (Antigravity CLI)</p>
      <p className="text-xs text-secondary wrap-anywhere">
        {allowPlan.isDone ? "Marrow tools are allowed without prompts in" : "Adds mcp(marrow/*) to"}{" "}
        {file && <span className="data select-text">{file}</span>}. Other MCP servers stay
        unchanged. In Antigravity desktop, set this under Settings → Permissions → MCP tools.
      </p>
      <pre className="overflow-x-auto rounded-[3px] bg-editor p-2.5 font-mono text-xs whitespace-pre-wrap select-text wrap-anywhere">
        {allowPlan.text}
      </pre>
      {allowPlan.problem && <Result isGood={false}>{allowPlan.problem}</Result>}
      {problem && <Result isGood={false}>{problem}</Result>}
      <div className="flex gap-1.5">
        {!allowPlan.isDone && allowPlan.step && (
          <button
            type="button"
            className="button button-primary"
            onClick={() => run(() => toggle(true))}
          >
            Allow Marrow tools
          </button>
        )}
        {allowPlan.isDone && removePlan?.step && (
          <button type="button" className="button" onClick={() => run(() => toggle(false))}>
            Remove allow rule
          </button>
        )}
        <button type="button" className="button" onClick={() => copy(allowPlan.text, "it")}>
          Copy
        </button>
      </div>
    </div>
  );
}

// Rules in this project

function Rules() {
  const view = useAgents((state) => state.view);
  const id = useId();
  if (!view) return null;
  const save = (check: string | null, allowed: string[]) =>
    run(() => agentHost.settings(check, allowed).finally(refreshAgents));
  return (
    <Part id="rules" title="In this project">
      <label htmlFor={id}>Check before work is handed over</label>
      <p className="mb-1 text-xs text-secondary">Command to run before each review. Optional.</p>
      <input
        key={view.check}
        id={id}
        className="field w-full font-mono text-xs"
        placeholder="pnpm test"
        defaultValue={view.check ?? ""}
        onBlur={(event) => {
          const next = event.target.value.trim();
          if (next !== (view.check ?? "")) save(next === "" ? null : next, view.allowed);
        }}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      />
      {view.allowed.length > 0 && (
        <>
          <p className="mt-3">Allowed without asking</p>
          <ul className="mt-1">
            {view.allowed.map((line) => (
              <li key={line} className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs" title={line}>
                  {line}
                </code>
                <IconButton
                  label="Ask again"
                  icon={Trash2}
                  onClick={() =>
                    save(
                      view.check,
                      view.allowed.filter((one) => one !== line),
                    )
                  }
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </Part>
  );
}

// Servers with more tools

function Servers() {
  const servers = useSetting("ai.servers");
  const [states, setStates] = useState<Awaited<ReturnType<typeof agentHost.servers>>>({});
  useEffect(() => {
    let isCurrent = true;
    agentHost.servers(servers).then(
      (found) => isCurrent && setStates(found),
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [servers]);
  const remove = async (name: string) => {
    const choice = await ask(`Remove ${name}?`, "Agents can no longer use its tools.", [
      { id: "yes", label: "Remove" },
    ]);
    if (choice) {
      const rest = Object.entries(servers).filter(([one]) => one !== name);
      await changeSetting("ai.servers", Object.fromEntries(rest));
    }
  };
  const add = async () => {
    const name = await askText({
      title: "Name of the server",
      value: "",
      action: "Next",
      check: (text) => (text.trim() in servers ? "There is one with this name" : undefined),
    });
    if (!name?.trim()) return;
    const line = await askText({
      title: "Its command, or its address",
      value: "",
      placeholder: "npx -y some-server, or https://example.com/mcp",
      action: "Add",
    });
    if (!line?.trim()) return;
    const isAddress = /^https?:\/\//.test(line.trim());
    const [command = "", ...args] = line.trim().match(/"[^"]*"|\S+/g) ?? [];
    const plain = (word: string) => word.replace(/^"(.*)"$/, "$1");
    await changeSetting("ai.servers", {
      ...servers,
      [name.trim()]: isAddress
        ? { url: line.trim() }
        : { command: plain(command), args: args.map(plain) },
    });
  };
  return (
    <Part id="servers" title="Other MCP servers">
      <p className="mb-2 text-secondary">
        Tools for Marrow's own agents. Each asks before its first use.
      </p>
      <ul className="divide-y divide-border">
        {Object.entries(servers).map(([name, server]) => {
          const state = states[name];
          return (
            <li key={name} className="flex items-center gap-2 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate">{name}</p>
                <p className="text-xs wrap-anywhere text-secondary">
                  {!state
                    ? "Starting"
                    : "Ok" in state
                      ? `${state.Ok.length} tools: ${state.Ok.join(", ")}`
                      : `${server.url ?? server.command}: ${state.Err}`}
                </p>
              </div>
              <IconButton
                label={`Remove ${name}`}
                icon={Trash2}
                onClick={() => run(() => remove(name))}
              />
            </li>
          );
        })}
      </ul>
      <button type="button" className="button mt-1" onClick={() => run(add)}>
        Add a server…
      </button>
      <button
        type="button"
        className="button mt-1 ml-1.5"
        onClick={() => runCommand("workbench.action.openSettingsJson")}
      >
        Edit in settings.json
      </button>
    </Part>
  );
}

// What happened

const time = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });

function Log() {
  const [words, setWords] = useState("");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const view = useAgents((state) => state.view);
  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(() => {
      agentHost.log(words).then(
        (found) => isCurrent && setEntries(found),
        () => undefined,
      );
    }, 150);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- agents did more
  }, [words, view]);
  return (
    <Part id="log" title="What agents did">
      <input
        type="search"
        aria-label="Search the log"
        placeholder="Search actions, questions and answers"
        className="field mb-2 w-full"
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      {entries.length === 0 && <p className="text-secondary">Nothing found</p>}
      <ul className="space-y-1 text-xs">
        {entries.slice(0, 200).map(({ at, agent, what, detail, outcome }, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- entries never change
          <li key={`${at} ${index}`} className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-x-3">
            <time className="text-secondary tabular-nums">{time.format(at)}</time>
            <p className="line-clamp-3 select-text wrap-anywhere">
              {agent} {what}
              {detail && `: ${detail}`}
              {outcome && <span className="text-secondary"> → {outcome}</span>}
            </p>
          </li>
        ))}
      </ul>
    </Part>
  );
}
