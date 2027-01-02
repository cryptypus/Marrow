import {
  ArrowDown,
  ArrowUp,
  CircleX,
  GitBranch,
  LoaderCircle,
  Radio,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { AddonStatusBar } from "../addons/AddonStatusBar";
import { runCommand } from "../commands/registry";
import { useCompilers } from "../compilers/store";
import type { Part } from "../layout/parts";
import { filesOnTheirWay, lineEndsOf, useCurrentProject } from "../live/store";
import { keysLabel } from "../commands/keys";
import { useShortcuts } from "../commands/shortcuts";
import { documentOf, useDocuments } from "../documents/documents";
import { ENCODING_NAMES } from "../documents/encoding";
import { useActiveEditor } from "../editors/active";
import { monaco } from "../editors/monaco";
import { useGit } from "../git/store";
import { useLanguages } from "../languages/status";
import { useProblems } from "../panels/markers";
import { PluginButtons } from "../plugins/Buttons";
import { useEditors } from "../stores/editors";
import { isMac } from "../stores/project";
import { useViewers } from "../viewers/active";
import { menuFor } from "../menus/registry";
import { Menu } from "./Menu";
import { partMenu } from "./parts";
import { Hint } from "./Hint";
import { Confirmation } from "./Notifications";

export function StatusBar() {
  const pending = useShortcuts((state) => state.pending);
  return (
    <Menu entries={(target) => partMenu(target)}>
      <footer
        data-region="status"
        data-part="status"
        className="row-start-3 flex h-6 items-center px-1.5 text-xs text-secondary tabular-nums"
      >
        <Repository />
        <ProblemCount />
        <LiveStatus />
        <CompilerStatus />
        {pending && (
          <span className="px-1.5">
            {keysLabel(pending, isMac())} was pressed. Waiting for the second key.
          </span>
        )}
        <span className="flex-1" />
        <AddonStatusBar />
        <PluginButtons place="statusBar" />
        <Confirmation />
        <ViewerStatus />
        <CodeStatus />
      </footer>
    </Menu>
  );
}

function Repository() {
  const { branch, commit, ahead, behind, upstream, changed, hasStatus, busy } = useGit(
    useShallow(({ status, busy: operation }) => ({
      branch: status?.branch,
      commit: status?.commit,
      ahead: status?.ahead ?? 0,
      behind: status?.behind ?? 0,
      upstream: status?.upstream,
      changed: (status?.changes.length ?? 0) > 0,
      hasStatus: status !== undefined,
      busy: operation,
    })),
  );
  if (busy && !hasStatus) return <Busy label={busy} />;
  if (!hasStatus) return null;
  return (
    <>
      <Menu
        entries={(target) => [
          ...menuFor("git.branch", { branch }),
          "separator",
          { label: "Customize Status Bar", items: partMenu(target) },
        ]}
      >
        <span className="flex h-full">
          <Item part="status.branch" hint="Switch branch" command="git.checkout">
            <GitBranch size={13} />
            {branch ?? commit?.slice(0, 8) ?? "No commit"}
            {changed && "*"}
          </Item>
        </span>
      </Menu>
      {busy ? (
        <Busy label={busy} />
      ) : (
        (ahead > 0 || behind > 0) && (
          <Item part="status.sync" hint={`Pull and push with ${upstream}`} command="git.sync">
            {behind}
            <ArrowDown size={12} />
            {ahead}
            <ArrowUp size={12} />
          </Item>
        )
      )}
    </>
  );
}

const Busy = ({ label }: { label: string }) => {
  const cancel = useGit((state) => state.cancel);
  return (
    <span className="flex items-center gap-1.5 px-1.5">
      <LoaderCircle size={12} className="motion-safe:animate-spin" />
      {label}
      {cancel && (
        <button
          type="button"
          data-part="status.cancel"
          className="underline hover:text-primary"
          onClick={() => runCommand("git.cancel")}
        >
          Cancel
        </button>
      )}
    </span>
  );
};

function ProblemCount() {
  const errors = useProblems((state) => state.errors);
  const warnings = useProblems((state) => state.warnings);
  return (
    <Item
      part="status.problems"
      hint={`${errors} errors, ${warnings} warnings`}
      command="workbench.actions.view.problems"
    >
      <CircleX size={13} />
      {errors}
      <TriangleAlert size={13} />
      {warnings}
    </Item>
  );
}

function LiveStatus() {
  const project = useCurrentProject();
  if (!project) return null;
  const { standing, people } = project;
  const left = filesOnTheirWay(project);
  const isHere = standing.kind === "hosting" || standing.kind === "joined";
  const words = !isHere
    ? "Reconnecting"
    : left > 0
      ? `${left.toLocaleString()} ${left === 1 ? "file" : "files"} on the way`
      : people.length === 1
        ? "Live"
        : `${people.length} here`;
  return (
    <Item part="status.live" hint={`${project.name} is live`} command="marrow.view.live">
      {isHere && left > 0 ? (
        <LoaderCircle size={12} className="motion-safe:animate-spin" />
      ) : (
        <Radio size={12} className={isHere ? "text-added" : "text-medium"} />
      )}
      {words}
    </Item>
  );
}

function CompilerStatus() {
  const missing = useCompilers((state) => state.report?.installPlan.length ?? 0);
  const installing = useCompilers((state) => state.installing);
  if (!installing && missing === 0) return null;
  return (
    <Item
      part="status.tools"
      hint={
        installing
          ? "Installing project toolchains…"
          : `${missing} missing compiler or tool${missing === 1 ? "" : "s"}`
      }
      command="marrow.view.compilers"
    >
      <Wrench size={12} className="text-medium" />
      {installing ? "Setting up tools…" : `${missing} missing tool${missing === 1 ? "" : "s"}`}
    </Item>
  );
}

/** What there is to say about a picture or another file that is not text. */
function ViewerStatus() {
  const group = useEditors((state) => state.layout.activeGroup);
  const facts = useViewers((state) => state[group]?.facts);
  return facts?.map((fact) => (
    <span key={fact} data-part="status.file" className="px-1.5 whitespace-nowrap">
      {fact}
    </span>
  ));
}

function CodeStatus() {
  const { editor, cursor } = useActiveEditor();
  const model = editor?.getModel();
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!model) return;
    const refresh = () => redraw((count) => count + 1);
    const options = model.onDidChangeOptions(refresh);
    const language = model.onDidChangeLanguage(refresh);
    const content = model.onDidChangeContent((event) => {
      if (event.isEolChange) refresh();
    });
    return () => {
      options.dispose();
      language.dispose();
      content.dispose();
    };
  }, [model]);
  const { encoding, lineEnds } = useDocuments(
    useShallow(() => {
      const document = model && documentOf(model);
      return { encoding: document?.encoding, lineEnds: document && lineEndsOf(document.id) };
    }),
  );
  const language = model?.getLanguageId();
  const { progress, lacking } = useLanguages(
    useShallow(({ servers, absent }) => {
      if (!language) return {};
      const own = Object.values(servers).filter(({ languages }) => languages.includes(language));
      return {
        progress: own.find((server) => server.progress)?.progress,
        lacking: own.length === 0 ? absent[language] : undefined,
      };
    }),
  );
  if (!editor || !model || !cursor) return null;
  const { tabSize, indentSize, insertSpaces } = model.getOptions();
  const { line, column, selected, cursors } = cursor;
  return (
    <>
      {progress && <Busy label={progress} />}
      <Item part="status.position" hint="Go to line" command="workbench.action.gotoLine">
        {cursors > 1 ? `${cursors} cursors` : `Ln ${line}, Col ${column}`}
        {selected > 0 && ` (${selected} selected)`}
      </Item>
      <Item part="status.indentation" hint="Change indentation" command="changeEditorIndentation">
        {insertSpaces ? `Spaces: ${indentSize}` : `Tabs: ${tabSize}`}
      </Item>
      {encoding !== undefined && (
        <Item
          part="status.encoding"
          hint="Change encoding"
          command="workbench.action.editor.changeEncoding"
        >
          {ENCODING_NAMES[encoding]}
        </Item>
      )}
      <Item
        part="status.lineEnds"
        hint="Change line ends"
        command="workbench.action.editor.changeEOL"
      >
        {lineEnds ?? (model.getEOL() === "\n" ? "LF" : "CRLF")}
      </Item>
      {lacking && (
        <Item
          part="status.server"
          hint={`${lacking.name} is ${lacking.reason === "not trusted" ? "waiting for your trust" : lacking.reason}, so mistakes are not shown`}
          command="marrow.explainLanguageServer"
        >
          No {lacking.name}
        </Item>
      )}
      <Item part="status.language" hint="Change language" command="marrow.setLanguage">
        {languageName(model)}
      </Item>
    </>
  );
}

export function languageName(model: monaco.editor.ITextModel): string {
  const id = model.getLanguageId();
  const known = monaco.languages.getLanguages().filter((one) => one.id === id);
  return known.flatMap(({ aliases }) => aliases ?? [])[0] ?? id;
}

interface ItemProps {
  part: Part;
  hint: string;
  command: string;
  children: ReactNode;
}

function Item({ part, hint, command, children }: ItemProps) {
  return (
    <Hint text={hint} command={command} side="top">
      <button
        type="button"
        data-part={part}
        className="flex h-full items-center gap-1 px-1.5 whitespace-nowrap hover:bg-hover hover:text-primary"
        onClick={() => runCommand(command)}
      >
        {children}
      </button>
    </Hint>
  );
}
