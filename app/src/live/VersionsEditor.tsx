/** Two versions of a file beside each other, with what came out of them below. */
import { useEffect, useRef, useState } from "react";

import { documentId, openDocument } from "../documents/documents";
import { monaco } from "../editors/monaco";
import { editorOptions } from "../editors/options";
import { host, messageOf, type Resolution, type Rival } from "../host/bridge";
import { openFile } from "../stores/files";
import { run } from "../stores/notifications";
import { useSettings } from "../stores/settings";
import { acceptResolution, inWords, takeVersion, textOfVersion } from "./history";
import { localPath, refreshHistory, useCurrentProject, useLive } from "./store";

let count = 0;

export default function VersionsEditor({ number }: { path: string; number: number }) {
  const entry = useLive((state) => state.history.find((one) => one.number === number));
  const project = useCurrentProject();
  if (!project || !entry) {
    return <Message>This is only there while the project is live.</Message>;
  }
  if (entry.event === "versions")
    return <Rivals key={entry.standing} entry={entry} project={project.id} />;
  return <Texts key={entry.number} entry={entry} />;
}

const Message = ({ children }: { children: string }) => (
  <p className="grid h-full place-content-center px-8 text-center text-secondary">{children}</p>
);

function Texts({ entry }: { entry: Resolution }) {
  const above = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string>();
  const [versions, setVersions] = useState<{ mine?: string; theirs?: string }>({});
  const path = localPath(entry.path);
  const by = entry.by || "The other";

  useEffect(() => {
    if (!above.current || !below.current) return;
    const options = {
      ...editorOptions(useSettings.getState().values),
      automaticLayout: true,
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
    };
    const comparison = monaco.editor.createDiffEditor(above.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
    } as monaco.editor.IStandaloneDiffEditorConstructionOptions);
    // The file itself, so that the result can be changed right here.
    const result = monaco.editor.create(below.current, { ...options, model: null });
    let current = true;
    const load = async () => {
      const [mine, theirs, file] = await Promise.all([
        textOfVersion(entry.mine),
        textOfVersion(entry.theirs ?? entry.before),
        openDocument({ type: "file", path }).catch(() => undefined),
      ]);
      if (!current) return;
      setVersions({
        ...(mine === undefined ? {} : { mine }),
        ...(theirs === undefined ? {} : { theirs }),
      });
      const language = file?.getLanguageId() ?? "plaintext";
      const make = (text: string) => {
        const uri = monaco.Uri.file(path).with({ scheme: "git", query: `v${(count += 1)}` });
        return monaco.editor.createModel(text, language, uri);
      };
      comparison.setModel({
        original: make(mine ?? ""),
        modified: make(theirs ?? file?.getValue() ?? ""),
      });
      result.setModel(file ?? null);
    };
    load().catch((error: unknown) => setProblem(messageOf(error)));
    return () => {
      current = false;
      const model = comparison.getModel();
      comparison.dispose();
      result.dispose();
      model?.original.dispose();
      model?.modified.dispose();
    };
  }, [entry.mine, entry.theirs, entry.before, path]);

  const both = async () => {
    const { mine, theirs } = versions;
    if (mine === undefined || theirs === undefined) return;
    const { current } = useLive.getState();
    if (current === undefined) return;
    await host.liveSetText(current, entry.path, `${mine.replace(/\n?$/, "\n")}${theirs}`);
    await acceptResolution(entry);
    openFile(path);
  };
  const isOpen = entry.standing === "open";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-1.5 px-3.5 py-1.5">
        <span className="min-w-40 flex-1 text-secondary">{inWords(entry)}</span>
        <button
          type="button"
          className="button button-primary"
          onClick={() => run(() => acceptResolution(entry))}
          disabled={!isOpen}
        >
          {isOpen ? "Keep the result" : "Settled"}
        </button>
        <button
          type="button"
          className="button"
          disabled={!entry.mine}
          onClick={() => run(() => takeVersion(entry, entry.mine!))}
        >
          Keep mine
        </button>
        <button
          type="button"
          className="button"
          disabled={!entry.theirs}
          onClick={() => run(() => takeVersion(entry, entry.theirs!))}
        >
          Keep {entry.by ? `${entry.by}'s` : "theirs"}
        </button>
        <button
          type="button"
          className="button"
          disabled={versions.mine === undefined || versions.theirs === undefined}
          onClick={() => run(both)}
        >
          Keep both
        </button>
      </div>
      {problem && (
        <p role="alert" className="px-3.5 text-critical wrap-anywhere">
          {problem}
        </p>
      )}
      <div className="flex h-6 flex-none items-center border-t border-border text-xs text-secondary">
        <span className="w-1/2 px-3.5">Mine</span>
        <span className="w-1/2 px-3.5">{by}</span>
      </div>
      <div ref={above} className="min-h-0 flex-1" />
      <div className="flex h-6 flex-none items-center border-t border-border px-3.5 text-xs text-secondary">
        Result, as it is in the file. You can edit it here.
      </div>
      <div ref={below} data-result={documentId(path)} className="min-h-0 flex-1" />
    </div>
  );
}

/** Files that are not text cannot be put together, so all versions are there to choose from. */
function Rivals({ entry, project }: { entry: Resolution; project: string }) {
  const [rivals, setRivals] = useState<Rival[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    run(async () => {
      const found = await host.liveRivals(project, entry.file);
      if (!current) return;
      setRivals(found);
      setChosen(found.slice(0, 1).map(({ version }) => version));
    });
    return () => {
      current = false;
    };
  }, [project, entry.file]);
  if (!rivals) return null;
  if (rivals.length < 2) return <Message>This is settled. One version is left.</Message>;
  const toggle = (version: string) =>
    setChosen((now) =>
      now.includes(version) ? now.filter((one) => one !== version) : [...now, version],
    );
  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col gap-3 overflow-y-auto p-5">
      <p>
        {entry.path} was changed by {rivals.length} people at the same time. Choose what to keep. If
        you keep more than one, the others get a name of their own beside it.
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] gap-3">
        {rivals.map((rival) => (
          <label
            key={rival.version}
            className={`flex flex-col gap-2 rounded-[3px] border p-2.5 ${chosen.includes(rival.version) ? "border-accent" : "border-border"}`}
          >
            <span className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(rival.version)}
                onChange={() => toggle(rival.version)}
              />
              {rival.by}
              <span className="ml-auto text-secondary tabular-nums">
                {rival.size.toLocaleString()} bytes
              </span>
            </span>
            <Preview path={entry.path} rival={rival} />
          </label>
        ))}
      </div>
      <button
        type="button"
        className="button button-primary self-start"
        disabled={chosen.length === 0}
        onClick={() =>
          run(async () => {
            await host.liveChoose(project, entry.file, chosen);
            await refreshHistory();
          })
        }
      >
        {chosen.length > 1 ? "Keep these" : "Keep this one"}
      </button>
    </div>
  );
}

const PICTURE = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif)$/i;

function Preview({ path, rival }: { path: string; rival: Rival }) {
  if (rival.bytes === null) return <span className="text-secondary">Still on its way</span>;
  if (!PICTURE.test(path)) return null;
  return (
    <img
      src={`data:image/*;base64,${rival.bytes}`}
      alt={`Version by ${rival.by}`}
      className="max-h-60 object-contain"
    />
  );
}
