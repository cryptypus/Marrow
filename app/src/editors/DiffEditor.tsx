import { AlignJustify, ArrowDown, ArrowUp, Columns2, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { IconButton } from "../components/IconButton";
import { decode } from "../documents/encoding";
import { openDocument, useDocuments, documentId } from "../documents/documents";
import { textInGit } from "../git/actions";
import { useGit } from "../git/store";
import { host, messageOf } from "../host/bridge";
import { useLive } from "../live/store";
import { openFile } from "../stores/files";
import type { Settings } from "../settings/schema";
import { useSettings } from "../stores/settings";
import { pathKey, relativeTo } from "../utils/paths";
import { activeCodeEditor, setActiveEditor } from "./active";
import { EditorMenu } from "./EditorMenu";
import { monaco } from "./monaco";
import { editorOptions } from "./options";

/** Beside each other or one text, for all comparisons. */
const useLook = create<{ inline: boolean }>()(() => ({ inline: false }));

interface DiffEditorProps {
  path: string;
  /** What the file is compared with: the last commit, the staged text, the file on disk, or a backup snapshot. */
  against: "commit" | "staged" | "disk" | "snapshot";
  snapshotPath?: string;
}

const NAMES: Record<DiffEditorProps["against"], [string, string]> = {
  commit: ["Last commit", "Staged"],
  staged: ["Staged", "File"],
  disk: ["On the disk", "Here, not saved"],
  snapshot: ["Backup snapshot", "Current file"],
};

/** Hints would only take room from the two texts. */
const diffOptions = (settings: Settings) =>
  ({
    ...editorOptions(settings),
    inlayHints: { enabled: "off" },
    stickyScroll: { enabled: false },
  }) as monaco.editor.IDiffEditorOptions;

let count = 0;

export default function DiffEditor({ path, against, snapshotPath }: DiffEditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);
  const [problem, setProblem] = useState<string>();
  const inline = useLook((state) => state.inline);
  const settings = useSettings((state) => state.values);
  const comparesGit = against === "commit" || against === "staged";
  const revision = useGit((state) => (comparesGit ? state.revision : undefined));
  const top = useGit((state) => (comparesGit ? state.top : undefined));
  const id = documentId(path);
  const encoding = useDocuments((state) => state.all[id]?.encoding);
  const onDiskReadOnly = useDocuments((state) => state.all[id]?.readonly === true);
  const shared = useDocuments((state) => state.all[id]?.live === true);
  const mayOnlyLook = useLive(
    ({ current, projects }) =>
      shared && current !== undefined && projects[current]?.me.role === "viewer",
  );
  const readOnly = against === "commit" || onDiskReadOnly || mayOnlyLook;

  useEffect(() => {
    if (!container.current) return;
    const created = monaco.editor.createDiffEditor(container.current, {
      ...diffOptions(useSettings.getState().values),
      automaticLayout: true,
      originalEditable: false,
      // Staged text is Git's. It is changed by staging again.
      readOnly: against === "commit",
      renderSideBySide: !useLook.getState().inline,
      useInlineViewWhenSpaceIsLimited: true,
      ignoreTrimWhitespace: false,
      hideUnchangedRegions: { enabled: false },
    } as monaco.editor.IStandaloneDiffEditorConstructionOptions);
    editor.current = created;
    created.getModifiedEditor().onDidFocusEditorWidget(() => {
      setActiveEditor(created.getModifiedEditor());
    });
    return () => {
      const model = created.getModel();
      if (activeCodeEditor() === created.getModifiedEditor()) setActiveEditor(undefined);
      created.dispose();
      model?.original.dispose();
      if (model?.modified.uri.scheme === "git") model.modified.dispose();
      editor.current = null;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another file, another editor
  }, [against, path]);

  useEffect(() => {
    let current = true;
    const load = async () => {
      // Source control was turned off: what is shown stays.
      if (against !== "disk" && against !== "snapshot" && !top && editor.current?.getModel())
        return;
      const inGit = relativeTo(path, top ?? null);
      const original =
        against === "snapshot"
          ? snapshotPath
            ? (decode(await host.read(snapshotPath))?.text ?? "")
            : ""
          : against === "disk"
            ? (decode(await host.read(path))?.text ?? "")
            : await textInGit(inGit, against);
      // The open file itself, so that it can be edited here.
      const file = against === "commit" ? undefined : await openDocument({ type: "file", path });
      const staged = against === "commit" ? await textInGit(inGit, "staged") : "";
      const shown = editor.current;
      if (!current || !shown) return;
      const before = shown.getModel();
      const language = file?.getLanguageId();
      const make = (text: string) => {
        const uri = monaco.Uri.file(path).with({ scheme: "git", query: String((count += 1)) });
        return monaco.editor.createModel(text, language, uri);
      };
      if (before) {
        // Only the texts changed, so the place in the file stays.
        if (before.original.getValue() !== original) before.original.setValue(original);
        if (!file && before.modified.getValue() !== staged) before.modified.setValue(staged);
        return;
      }
      if (against !== "commit" && !file) throw new Error("The file can no longer be shown.");
      shown.setModel({ original: make(original), modified: file ?? make(staged) });
      const reveal = shown.onDidUpdateDiff(() => {
        reveal.dispose();
        shown.revealFirstDiff();
      });
      setProblem(undefined);
    };
    load().catch((error: unknown) => current && setProblem(messageOf(error)));
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Git's texts may be new
  }, [path, against, snapshotPath, revision, top, encoding]);

  useEffect(() => {
    editor.current?.updateOptions({
      ...diffOptions(settings),
      renderSideBySide: !inline,
      readOnly,
      readOnlyMessage: {
        value: mayOnlyLook ? "The host lets you look, and not change anything." : "The file is read-only.",
      },
    });
    // A new editor needs these options even when their values stayed the same.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [settings, inline, readOnly, mayOnlyLook, against, path]);

  const [left, right] = NAMES[against];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 flex-none items-center gap-1 pr-2 pl-3.5 text-xs text-secondary">
        <span className="truncate">
          {left} and {right.charAt(0).toLowerCase() + right.slice(1)}
        </span>
        <span className="flex-1" />
        <IconButton
          label="Previous change"
          icon={ArrowUp}
          onClick={() => editor.current?.goToDiff("previous")}
        />
        <IconButton
          label="Next change"
          icon={ArrowDown}
          onClick={() => editor.current?.goToDiff("next")}
        />
        <IconButton
          label={inline ? "Show beside each other" : "Show as one text"}
          icon={inline ? Columns2 : AlignJustify}
          onClick={() => useLook.setState({ inline: !inline })}
        />
        <IconButton label="Open file" icon={FileText} onClick={() => openFile(path)} />
      </div>
      {problem && (
        <p role="alert" className="px-3.5 text-critical wrap-anywhere">
          {problem}
        </p>
      )}
      <EditorMenu>
        <div ref={container} data-diff={pathKey(path)} className="min-h-0 flex-1" />
      </EditorMenu>
    </div>
  );
}
