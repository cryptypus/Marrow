/** Has a model review what changed, and does what the user says about each finding. */
import { create } from "zustand";

import { openDocument } from "../documents/documents";
import { applyEdits, undoEdit } from "../documents/edits";
import { monaco } from "../editors/monaco";
import { BRANCH_FORMAT, parseBranches } from "../git/parse";
import { git, gitOk, pathInProject, useGit } from "../git/store";
import { agentHost, type SentAlong } from "../host/agents";
import { openFile } from "../stores/files";
import { inform, run } from "../stores/notifications";
import { pick } from "../stores/overlay";
import { setting } from "../stores/settings";
import { nameOf } from "./about";
import { modelNamed, startAgent } from "./chat";
import { ANSWER, type Finding, lineOf, parseFindings, placeOf } from "./findings";
import { mergeRoles } from "./roles";
import { inProject, useAgents } from "./store";

interface ReviewState {
  /** What is being reviewed now, or was last. */
  of: string | undefined;
  isBusy: boolean;
  /** Not looked at: too much, or secret. */
  left: string[];
  findings: Finding[];
}

export const useReview = create<ReviewState>()(() => ({
  of: undefined,
  isBusy: false,
  left: [],
  findings: [],
}));

const MOST_FILES = 60;
const LONGEST_FILE = 60_000;
const LONGEST = 300_000;
/** Not used by the box for AI, whose numbers count up from one. */
const NUMBER = 1_000_000_001;
let lastId = 0;

/** What changed since a commit in each file, with what is not committed. */
export async function changesSince(base: string): Promise<SentAlong[]> {
  const changed = await gitOk(["diff", "--name-only", "-z", base]);
  const added = await gitOk(["ls-files", "--others", "--exclude-standard", "-z"]);
  const newFiles = new Set(added.split("\0").filter(Boolean));
  const paths = [...new Set([...changed.split("\0").filter(Boolean), ...newFiles])];
  const files: SentAlong[] = [];
  // One after the other: starting many programs at once is slow on Windows.
  for (const path of paths.slice(0, MOST_FILES)) {
    const args = ["diff", "--no-ext-diff", "--unified=8"];
    const { stdout } = await git(
      newFiles.has(path)
        ? [...args, "--no-index", "--", "/dev/null", path]
        : [...args, base, "--", path],
    );
    const name = nameOf(pathInProject({ path }));
    files.push({ label: name, path: name, text: stdout });
  }
  return [
    ...files,
    ...paths.slice(MOST_FILES).map((path) => ({
      label: path,
      path: nameOf(pathInProject({ path })),
      text: "",
    })),
  ];
}

/** Those that may be sent and fit, and the names of the others. */
export function chooseFiles(files: SentAlong[], allowed: string[]) {
  const context: SentAlong[] = [];
  const left: string[] = [];
  let length = 0;
  for (const file of files) {
    const { path, text } = file;
    const fits = text !== "" && text.length <= LONGEST_FILE && length + text.length <= LONGEST;
    if (path !== null && allowed.includes(path) && fits) {
      context.push(file);
      length += text.length;
    } else left.push(file.label);
  }
  return { context, left };
}

async function review(of: string, base: string) {
  if (useReview.getState().isBusy) throw new Error("A review is running already.");
  const role = mergeRoles(setting("ai.roles")).find(({ name }) => name === "Reviewer")!;
  const model = modelNamed(role.model, "agent");
  if (!model) throw new Error("Choose a model for agents first.");
  useReview.setState({ of, isBusy: true, left: [], findings: [] });
  try {
    const files = await changesSince(base);
    if (files.length === 0) {
      inform("Nothing has changed.");
      useReview.setState({ of: undefined });
      return;
    }
    const names = files.flatMap(({ path }) => (path === null ? [] : [path]));
    const { context, left } = chooseFiles(files, await agentHost.allowed(names));
    if (context.length === 0) throw new Error("Nothing that changed may be sent to a model.");
    const wish = `Review these changes, which are given as differences of each file. ${role.instructions}\n\n${ANSWER}`;
    const { text } = await agentHost.quick(
      NUMBER,
      model,
      { is: "write", context, wish },
      () => undefined,
    );
    const found = parseFindings(
      text,
      context.flatMap(({ path }) => (path === null ? [] : [path])),
    );
    const findings = found.map((one) => ({ ...one, id: (lastId += 1) }));
    useReview.setState({ left, findings });
    const [first] = findings;
    if (first) showFinding(first);
    else inform(left.length === 0 ? "Nothing was found." : "Nothing was found in what was read.");
  } catch (error) {
    // An earlier review must not look like the result of this one.
    useReview.setState({ of: undefined, findings: [] });
    throw error;
  } finally {
    useReview.setState({ isBusy: false });
  }
}

export const stopReview = () => agentHost.cancelQuick(NUMBER);

export async function reviewUncommitted() {
  const hasCommit = useGit.getState().status?.commit !== undefined;
  // The tree without any files, for a repository without a commit.
  const empty = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  await review("Uncommitted changes", hasCommit ? "HEAD" : empty);
}

/** Asks which branch to compare with, and gives the commit where this one left it. */
export async function chooseBase(then: (base: string, name: string) => Promise<unknown>) {
  const branches = parseBranches(
    await gitOk(["for-each-ref", `--format=${BRANCH_FORMAT}`, "refs/heads", "refs/remotes"]),
  );
  pick(
    "Compared with which branch?",
    branches
      .filter(({ current }) => !current)
      .map(({ name }) => ({
        label: name,
        run: () => run(async () => then((await gitOk(["merge-base", name, "HEAD"])).trim(), name)),
      })),
  );
}

/** Everything since the branch left another one, with what is not committed. */
export const reviewBranch = () => chooseBase((base, name) => review(`Changes since ${name}`, base));

export function showFinding({ path, line }: Finding) {
  openFile(inProject(path), { line, preview: true });
}

export const dismissFinding = ({ id }: Finding) =>
  useReview.setState(({ findings }) => ({ findings: findings.filter((one) => one.id !== id) }));

export const closeReview = () => useReview.setState({ of: undefined, left: [], findings: [] });

// Nothing of it stays when AI is turned off or another folder is opened.
useAgents.subscribe(({ isOn }) => {
  if (isOn || useReview.getState().of === undefined) return;
  closeReview();
});

/** Changes the text as proposed. What cannot be placed for certain goes to an agent. */
export async function fixFinding(finding: Finding) {
  const { path, text, fix } = finding;
  const file = inProject(path);
  const model = fix && (await openDocument({ type: "file", path: file }));
  const old = fix?.old.replaceAll(/\r?\n/g, model?.getEOL() ?? "\n");
  const at = model && old ? placeOf(old, model.getValue()) : undefined;
  if (!fix || !model || !old || at === undefined) {
    const line = model ? lineOf(finding, model.getValue()) : finding.line;
    await startAgent(
      `A review found this in ${path}, line ${line}. See whether it is true, and mend it if so:\n\n${text}`,
      [],
    );
    dismissFinding(finding);
    return;
  }
  const range = monaco.Range.fromPositions(
    model.getPositionAt(at),
    model.getPositionAt(at + old.length),
  );
  const edit = await applyEdits("agent:review", [{ path: file, range, text: fix.new }], {
    label: "Fix from the review",
  });
  dismissFinding(finding);
  openFile(file, { line: range.startLineNumber, preview: true });
  inform("Fixed.", {
    actions: [
      {
        label: "Undo",
        run: () =>
          run(async () => {
            await undoEdit(edit);
            useReview.setState(({ findings }) => ({ findings: [...findings, finding] }));
          }),
      },
    ],
  });
}
