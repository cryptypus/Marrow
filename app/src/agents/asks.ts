/** Answers what the Rust side needs from the window for an agent. */
import { documentId, documentState, modelOf, saveDocument } from "../documents/documents";
import { applyEdits, type TextChange } from "../documents/edits";
import { difference } from "../documents/change";
import type { AgentAsk } from "../host/agents";
import { monaco } from "../editors/monaco";
import { useProblems } from "../panels/markers";
import { projectRoot } from "../stores/project";
import { terminalText, useTerminals } from "../terminals/terminals";
import { join, relativeTo } from "../utils/paths";

const full = (path: string) => join(projectRoot() ?? "", path);
const plain = (text: string) => text.replaceAll("\r\n", "\n");

export async function answerAgents(ask: AgentAsk): Promise<unknown> {
  switch (ask.is) {
    case "text": {
      const text = modelOf(documentId(full(ask.path)))?.getValue();
      return text === undefined ? {} : { text };
    }
    case "apply":
      return { done: await apply(ask) };
    case "problems":
      return { lines: problems(ask.path) };
    case "terminal":
      return { text: ask.terminal === "" ? terminals() : outputOf(ask.terminal) };
  }
}

/** Changes the files that are open, as one step that says who did it. The others are written. */
async function apply({ agent, label, files }: Extract<AgentAsk, { is: "apply" }>) {
  const changes: TextChange[] = [];
  const versions: Record<string, number> = {};
  const clean: string[] = [];
  const done: string[] = [];
  for (const { path, before, after } of files) {
    const place = full(path);
    const id = documentId(place);
    const model = modelOf(id);
    if (!model) continue;
    if (plain(model.getValue()) !== plain(before)) {
      throw new Error(`${path} was changed in the editor in the meantime. Read it again.`);
    }
    done.push(path);
    if (documentState(id)?.dirty === false) clean.push(id);
    const wanted = plain(after).replaceAll("\n", model.getEOL());
    const change = difference(model.getValue(), wanted);
    if (!change) continue;
    versions[place] = model.getVersionId();
    changes.push({
      path: place,
      range: monaco.Range.fromPositions(
        model.getPositionAt(change.start),
        model.getPositionAt(change.end),
      ),
      text: change.text,
    });
  }
  if (changes.length > 0) await applyEdits(`agent:${agent}`, changes, { label, versions });
  // What was saved before stays so. Text that somebody was writing stays unsaved.
  await Promise.all(clean.map((id) => saveDocument(id)));
  return done;
}

const SEVERITY: Record<number, string> = { 8: "error", 4: "warning", 2: "info", 1: "hint" };

function problems(wanted: string | null): string[] {
  const root = projectRoot();
  return useProblems.getState().files.flatMap(({ path, markers }) => {
    const name = relativeTo(path, root).replaceAll("\\", "/");
    if (wanted && name !== wanted && !name.startsWith(`${wanted.replace(/\/$/, "")}/`)) return [];
    return markers.map(
      ({ severity, message, startLineNumber, source }) =>
        `${name}:${startLineNumber}: ${SEVERITY[severity] ?? "info"}: ${message}${source ? ` (${source})` : ""}`,
    );
  });
}

/** Only terminals that are shared are for agents. */
const shared = () =>
  Object.values(useTerminals.getState().all).flatMap((info) => {
    const name = info.remote?.id ?? info.shared;
    return name === undefined ? [] : [{ ...info, name }];
  });

const terminals = () =>
  shared()
    .map(({ name, title }) => `${name}: ${title}`)
    .join("\n") || "No terminal is shared.";

function one(name: string) {
  const found = shared().find((info) => info.name === name);
  if (!found) throw new Error(`There is no shared terminal ${name}.`);
  return found;
}

const outputOf = (name: string) => terminalText(one(name).id, 200);
