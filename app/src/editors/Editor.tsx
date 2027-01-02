import { lazy } from "react";

import { documentId, useDocuments } from "../documents/documents";
import { Welcome } from "../onboarding/Welcome";
import { SetUp } from "../onboarding/SetUp";
import type { EditorInput } from "../layout/editors";
import { SettingsEditor } from "../settings/SettingsEditor";
import { ShortcutsEditor } from "../settings/ShortcutsEditor";
import { usualView } from "../viewers/kinds";
import { Viewer } from "../viewers/Viewer";
import { CodeEditor } from "./CodeEditor";

const DiffEditor = lazy(() => import("./DiffEditor"));
const WorkEditor = lazy(() => import("../agents/WorkEditor"));
const AiEditor = lazy(() => import("../agents/AiEditor"));
const VersionsEditor = lazy(() => import("../live/VersionsEditor"));
const BrowserEditor = lazy(() => import("../browser/BrowserEditor"));
const CallsEditor = lazy(() => import("../architecture/CallsEditor"));
const ImportsEditor = lazy(() => import("../architecture/ImportsEditor"));
const WorkflowEditor = lazy(() => import("../workflows/WorkflowEditor"));
const PluginEditor = lazy(() => import("../plugins/PluginEditor"));
const PluginWebviewEditor = lazy(() => import("../plugins/PluginWebview"));

/** What a tab shows. */
export function Editor({ group, input }: { group: string; input: EditorInput }) {
  switch (input.type) {
    case "file":
      return <FileEditor group={group} input={input} />;
    case "untitled":
      return <CodeEditor group={group} input={input} />;
    case "diff":
      return <DiffEditor path={input.path} against={input.staged ? "commit" : "staged"} />;
    case "compare":
      return <DiffEditor key={documentId(input.path)} path={input.path} against="disk" />;
    case "versions":
      return <VersionsEditor key={input.number} path={input.path} number={input.number} />;
    case "snapshotDiff":
      return (
        <DiffEditor
          key={input.snapshotPath}
          path={input.path}
          against="snapshot"
          snapshotPath={input.snapshotPath}
        />
      );
    case "work":
      return <WorkEditor key={input.id} id={input.id} />;
    case "ai":
      return <AiEditor />;
    case "browser":
      return <BrowserEditor key={input.id} group={group} input={input} />;
    case "calls":
      return (
        <CallsEditor
          key={`${input.target.path}:${input.target.line}:${input.target.column}`}
          target={input.target}
        />
      );
    case "imports":
      return <ImportsEditor key={input.path} path={input.path} />;
    case "atlas":
      return <WorkflowEditor />;
    case "plugin":
      return <PluginEditor key={input.id} id={input.id} />;
    case "pluginWebview":
      return (
        <PluginWebviewEditor
          key={`${input.pluginId}:${input.viewId}`}
          pluginId={input.pluginId}
          viewId={input.viewId}
        />
      );
    case "welcome":
      return <Welcome />;
    case "setup":
      return <SetUp />;
    case "settings":
      return <SettingsEditor />;
    case "shortcuts":
      return <ShortcutsEditor />;
  }
}

type FileInput = Extract<EditorInput, { type: "file" }>;

function FileEditor({ group, input }: { group: string; input: FileInput }) {
  const { path } = input;
  const id = documentId(path);
  const wanted = input.as ?? usualView(path);
  const binary = useDocuments((state) => state.all[id]?.binary === true);
  const kind = (wanted === "text" || wanted === "markdown") && binary ? "bytes" : wanted;
  if (kind === "text") return <CodeEditor group={group} input={input} />;
  return <Viewer key={`${kind} ${id}`} group={group} path={path} kind={kind} />;
}
