/** What an agent wants to change, by file and by change. Nothing counts before it is accepted. */
import { Check, CircleX, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { documentId, modelOf } from "../documents/documents";
import { monaco } from "../editors/monaco";
import { editorOptions } from "../editors/options";
import { agentHost, type WorkChoice, type WorkFile, type WorkView } from "../host/agents";
import { openFile } from "../stores/files";
import { confirmDone, run } from "../stores/notifications";
import { useSettings } from "../stores/settings";
import { askText } from "../stores/overlay";
import { isSolved, named, settle } from "./marks";
import { takeBack } from "./actions";
import { inProject, refreshAgents, useAgents } from "./store";

/** What the person decided about a file so far. */
interface Choice {
  /** Changes that are left out, by their place in the list. */
  without: number[];
  /** For a clash, the result as the person wrote it. */
  text?: string;
}

const keyOf = ({ path, seen }: WorkFile) => `${path} ${seen}`;

export default function WorkEditor({ id }: { id: string }) {
  const [work, setWork] = useState<WorkView>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  /** By what was seen of a file, so that a choice about older text does not count. */
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  /** A file of the project that changed since makes other pieces, so it is looked at again. */
  const stamp = useAgents((state) => {
    const known = state.view?.works.find((one) => one.id === id);
    return known && `${known.verdict} ${known.at}`;
  });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    agentHost.work(id).then(
      (found) => {
        if (!isCurrent) return;
        setWork(found);
        setProblem(undefined);
        setChosen((now) => now ?? (found.files.find(({ clash }) => clash) ?? found.files[0])?.path);
      },
      (error: { message?: string }) =>
        isCurrent && setProblem(error.message ?? "This work is not here any more."),
    );
    return () => {
      isCurrent = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- decided means looked at again
  }, [id, stamp, round]);

  if (problem !== undefined) {
    return (
      <p className="grid h-full place-content-center px-8 text-center text-secondary">{problem}</p>
    );
  }
  if (!work) return null;
  const file = work.files.find(({ path }) => path === chosen);
  const open = work.files.filter(({ isOpen }) => isOpen);
  const clashes = open.filter(
    (one) => one.clash !== null && !isSolved(choices[keyOf(one)]?.text ?? one.after ?? ""),
  );
  const change = (key: string, next: Partial<Choice>) =>
    setChoices((now) => ({ ...now, [key]: { without: [], ...now[key], ...next } }));
  const decide = (action: () => Promise<void>) =>
    run(async () => {
      setBusy(true);
      try {
        await action();
      } finally {
        setBusy(false);
        refreshAgents();
        setRound((now) => now + 1);
      }
    });
  const judge = (files: WorkFile[], take: boolean) =>
    decide(async () => {
      await agentHost.judge(
        work.id,
        files.map((one) => decided(one, choices[keyOf(one)], take)),
        "",
      );
      if (files.length === open.length) confirmDone(take ? "Accepted" : "Rejected");
    });
  const giveBack = (why: string) =>
    decide(async () => {
      await agentHost.sendBack(work.id, why);
      confirmDone(`Sent back to ${work.name}`);
    });
  const [first] = open;
  const without = first && open.length === 1 ? choices[keyOf(first)]?.without.length : 0;
  const all = first?.hunks.length ?? 0;
  const nothing = Boolean(without) && without === all;
  const acceptLabel =
    open.length > 1
      ? `Accept all ${open.length}`
      : without
        ? `Accept ${all - without} of ${all}`
        : "Accept";
  const sendBack = () =>
    run(async () => {
      const why = await askText({
        title: `What should ${work.name} do differently?`,
        value: "",
        action: "Send back",
      });
      if (why?.trim()) giveBack(why.trim());
    });
  return (
    <div className="flex h-full min-h-0 flex-col" data-work={work.id}>
      <div className="flex-none space-y-1.5 px-3.5 py-2">
        <div className="flex flex-wrap items-start gap-1.5">
          <p className="min-w-60 flex-1 wrap-anywhere">
            <span className="font-semibold">{work.name}</span>
            {work.task !== null && <span className="text-secondary"> on task {work.task}</span>}
            {": "}
            {work.intent}
          </p>
          {open.length > 0 ? (
            <>
              <button
                type="button"
                className="button button-primary"
                disabled={busy || clashes.length > 0 || nothing}
                title={
                  clashes.length > 0 ? "Settle the clash first, or reject that file" : undefined
                }
                onClick={() => judge(open, true)}
              >
                {acceptLabel}
              </button>
              <button type="button" className="button" disabled={busy} onClick={sendBack}>
                Send back…
              </button>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => judge(open, false)}
              >
                {open.length === 1 ? "Reject" : "Reject all"}
              </button>
            </>
          ) : (
            work.canUndo && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => run(() => takeBack(work).then(() => setRound((now) => now + 1)))}
              >
                Undo what it did
              </button>
            )
          )}
        </div>
        {work.check && <CheckResult check={work.check} />}
      </div>
      <div className="flex min-h-0 flex-1 border-t border-border">
        <ul
          aria-label="Files"
          className="w-60 flex-none overflow-y-auto border-r border-border py-1"
        >
          {work.files.map((one) => (
            <li key={one.path}>
              <button
                type="button"
                aria-current={one.path === chosen}
                className={`flex h-7 w-full items-center gap-2 px-3 text-left ${one.path === chosen ? "bg-active" : "hover:bg-hover"}`}
                title={one.path}
                onClick={() => setChosen(one.path)}
              >
                <span className="min-w-0 flex-1 truncate [direction:rtl] [text-align:left]">
                  <bdi>{one.path}</bdi>
                </span>
                <Sign file={one} isClash={clashes.includes(one)} />
              </button>
            </li>
          ))}
        </ul>
        {file && (
          <FileChanges
            key={`${file.path} ${file.seen}`}
            file={file}
            name={work.name}
            choice={choices[keyOf(file)] ?? { without: [] }}
            isBusy={busy}
            isOnly={work.files.length === 1}
            change={(next) => change(keyOf(file), next)}
            judge={(take) => judge([file], take)}
            solve={() => giveBack(SOLVE)}
          />
        )}
      </div>
    </div>
  );
}

const SOLVE = "Solve the clash so that both sides keep what they are for.";

function decided(file: WorkFile, choice: Choice | undefined, take: boolean): WorkChoice {
  const { path, seen } = file;
  if (!take) return { path, seen, hunks: [] };
  if (choice?.text !== undefined) return { path, seen, text: choice.text };
  if (!choice || choice.without.length === 0) return { path, seen };
  const hunks = file.hunks.map((_, index) => index).filter((one) => !choice.without.includes(one));
  return { path, seen, hunks };
}

function Sign({ file, isClash }: { file: WorkFile; isClash: boolean }) {
  if (!file.isOpen) {
    return file.isTaken ? (
      <Check size={13} className="flex-none text-secondary" aria-label="In the project" />
    ) : (
      <X size={13} className="flex-none text-secondary" aria-label="Not taken" />
    );
  }
  if (isClash)
    return <TriangleAlert size={13} className="flex-none text-medium" aria-label="Clash" />;
  const [letter, color] = file.isNew
    ? ["A", "text-added"]
    : file.isDeleted
      ? ["D", "text-critical"]
      : ["M", "text-modified"];
  return <span className={`flex-none text-xs ${color}`}>{letter}</span>;
}

function CheckResult({ check }: { check: NonNullable<WorkView["check"]> }) {
  const [isOpen, setOpen] = useState(false);
  const isGood = check.code === 0;
  return (
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={isOpen}
        className="flex items-center gap-1.5 text-secondary hover:text-primary"
        onClick={() => setOpen(!isOpen)}
      >
        {isGood ? (
          <Check size={13} className="text-added" />
        ) : (
          <CircleX size={13} className="text-critical" />
        )}
        <span className="font-mono">{check.command}</span>
        {isGood
          ? "passed"
          : check.isTimedOut
            ? "took too long"
            : `failed${check.code === null ? "" : ` with ${check.code}`}`}
        {` in ${(check.millis / 1000).toFixed(1)} s`}
      </button>
      {isOpen && (
        <pre className="mt-1 max-h-60 overflow-auto font-mono whitespace-pre-wrap select-text">
          {check.output || "It printed nothing."}
        </pre>
      )}
    </div>
  );
}

interface FileProps {
  file: WorkFile;
  name: string;
  choice: Choice;
  isBusy: boolean;
  /** The buttons for all files are enough then. */
  isOnly: boolean;
  change: (next: Partial<Choice>) => void;
  judge: (take: boolean) => void;
  /** Gives the clash back to the agent. */
  solve: () => void;
}

let made = 0;

function FileChanges({ file, name, choice, isBusy, isOnly, change, judge, solve }: FileProps) {
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(undefined);
  const { path, before, after, isBinary, isDeleted, clash, isOpen, hunks } = file;
  const lines = useMemo(() => hunks.map(({ line }) => line), [hunks]);

  useEffect(() => {
    if (!box.current || isBinary) return;
    const place = inProject(path);
    const language =
      modelOf(documentId(place))?.getLanguageId() ??
      monaco.editor.createModel("", undefined, probe(place)).getLanguageId();
    monaco.editor.getModel(probe(place))?.dispose();
    const model = (text: string) => {
      made += 1;
      const uri = monaco.Uri.file(place).with({ scheme: "agent", query: `w${made}` });
      return monaco.editor.createModel(text, language, uri);
    };
    const options = editorOptions(useSettings.getState().values);
    const both = monaco.editor.createDiffEditor(box.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      minimap: { enabled: false },
      renderSideBySide: true,
      renderSideBySideInlineBreakpoint: 700,
      hideUnchangedRegions: { enabled: true },
      renderOverviewRuler: false,
    } as monaco.editor.IStandaloneDiffEditorConstructionOptions);
    both.setModel({
      original: model(before ?? ""),
      modified: model(clash === null ? (after ?? "") : settle(after ?? "", "agent")),
    });
    editor.current = both;
    return () => {
      const models = both.getModel();
      both.dispose();
      models?.original.dispose();
      models?.modified.dispose();
      editor.current = undefined;
    };
  }, [path, before, after, clash, isBinary]);

  const show = (line: number) => editor.current?.getOriginalEditor().revealLineInCenter(line);
  const toggle = (index: number) =>
    change({
      without: choice.without.includes(index)
        ? choice.without.filter((one) => one !== index)
        : [...choice.without, index],
    });
  const solved = clash === null || isSolved(choice.text ?? after ?? "");
  const taken = hunks.length - choice.without.length;
  return (
    <div className="@container flex min-w-0 flex-1 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-1.5 px-3 py-1.5">
        <span className="min-w-32 flex-1 truncate text-xs text-secondary">
          {clash !== null
            ? isBinary
              ? `Clash: ${clash}`
              : "Clash: the project was changed in the same place since."
            : isDeleted
              ? "Deletes this file"
              : isBinary
                ? "Not a text"
                : `${hunks.length === 1 ? "One change" : `${hunks.length} changes`}`}
        </span>
        <button
          type="button"
          className="button h-6 px-2"
          onClick={() => openFile(inProject(path))}
          disabled={before === null && !isBinary}
        >
          Open the file
        </button>
        {isOpen && !isOnly && (
          <>
            <button
              type="button"
              className="button h-6 px-2"
              disabled={isBusy || !solved || (hunks.length > 0 && taken === 0)}
              onClick={() => judge(true)}
            >
              {taken < hunks.length ? `Accept ${taken} of ${hunks.length}` : "Accept this file"}
            </button>
            <button
              type="button"
              className="button h-6 px-2"
              disabled={isBusy}
              onClick={() => judge(false)}
            >
              Reject this file
            </button>
          </>
        )}
      </div>
      {isOpen && clash === null && hunks.length > 1 && (
        <ul
          aria-label="Changes"
          className="flex max-h-20 flex-none flex-wrap gap-x-3 overflow-y-auto px-3 pb-1.5 text-xs"
        >
          {lines.map((line, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- its place is what it is
            <li key={index} className="flex items-center gap-1">
              <input
                type="checkbox"
                aria-label={`Take the change at line ${line}`}
                className="accent-accent"
                checked={!choice.without.includes(index)}
                onChange={() => toggle(index)}
              />
              <button
                type="button"
                className="text-secondary hover:text-primary hover:underline"
                onClick={() => show(line)}
              >
                Line {line}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="hidden h-6 flex-none items-center border-t border-border text-xs text-secondary @min-[700px]:flex">
        <span className="w-1/2 px-3">{isOpen ? "In the project now" : "Before"}</span>
        <span className="w-1/2 px-3">{name}</span>
      </div>
      {isBinary ? (
        <p className="grid flex-1 place-content-center text-secondary">
          Binary file. Accept or reject it as a whole.
        </p>
      ) : (
        <div ref={box} className="min-h-0 flex-1" />
      )}
      {clash !== null && isOpen && !isBinary && (
        <Clash
          file={file}
          name={name}
          text={choice.text ?? named(after ?? "", name)}
          change={change}
          solve={solve}
        />
      )}
    </div>
  );
}

/** Only to ask Monaco which language a file name has. */
const probe = (place: string) => monaco.Uri.file(place).with({ scheme: "agent", query: "probe" });

/** The result, with both sides where they clash. The person writes what counts. */
function Clash({
  file,
  name,
  text,
  change,
  solve,
}: {
  file: WorkFile;
  name: string;
  text: string;
  change: FileProps["change"];
  solve: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(undefined);
  const start = useRef(text);
  const write = useRef(change);
  useEffect(() => {
    write.current = change;
  });
  useEffect(() => {
    if (!box.current) return;
    const place = inProject(file.path);
    const language = modelOf(documentId(place))?.getLanguageId();
    const model = monaco.editor.createModel(start.current, language);
    const result = monaco.editor.create(box.current, {
      ...editorOptions(useSettings.getState().values),
      automaticLayout: true,
      minimap: { enabled: false },
      model,
    } as monaco.editor.IStandaloneEditorConstructionOptions);
    const listener = model.onDidChangeContent(() => write.current({ text: model.getValue() }));
    editor.current = result;
    const at = model.findNextMatch("^<{7}", { lineNumber: 1, column: 1 }, true, true, null, false);
    if (at) result.revealLineInCenter(at.range.startLineNumber);
    return () => {
      listener.dispose();
      result.dispose();
      model.dispose();
    };
  }, [file.path]);
  const take = (side: "project" | "agent" | "both") =>
    editor.current?.getModel()?.setValue(settle(start.current, side));
  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-t border-border px-3 py-1">
        <span className="min-w-32 flex-1 text-xs text-secondary">
          {isSolved(text) ? "Result, editable" : "Resolve the marked lines"}
        </span>
        <button type="button" className="button h-6 px-2" onClick={() => take("project")}>
          Keep the project's
        </button>
        <button type="button" className="button h-6 px-2" onClick={() => take("agent")}>
          Take {name}'s
        </button>
        <button type="button" className="button h-6 px-2" onClick={() => take("both")}>
          Keep both
        </button>
        <button
          type="button"
          className="button h-6 px-2"
          title="It takes in both sides and hands its work over again"
          onClick={solve}
        >
          Let {name} solve it
        </button>
      </div>
      <div ref={box} data-clash={file.path} className="min-h-0 flex-1" />
    </>
  );
}
