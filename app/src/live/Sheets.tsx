/** What is asked before something is shared for the first time, or before a folder is changed. */
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Dialog } from "radix-ui";
import { type ReactNode, useEffect, useState } from "react";
import { create } from "zustand";

import {
  type Differences,
  type FilterConfig,
  host,
  type LiveServer,
  type SharePreview,
} from "../host/bridge";
import { dirtyDocuments } from "../documents/documents";
import { createSafetyBackup } from "../backups/store";
import { run } from "../stores/notifications";
import { changeSetting, setting } from "../stores/settings";
import { baseName, isInside } from "../utils/paths";
import {
  folderFor,
  type GoLive,
  goLiveNow,
  joinServer,
  refreshLive,
  stopLive,
  useGoLive,
  useJoining,
  useLive,
} from "./store";

/** The project whose folder had files before it was joined. */
export const useDifferences = create<{ project: string | undefined }>()(() => ({
  project: undefined,
}));

export function LiveSheets() {
  const { sheet } = useGoLive();
  const { project } = useDifferences();
  const { server } = useJoining();
  const isHeld = useLive((state) => project !== undefined && state.projects[project]?.isHeld);
  const waits = useLive(({ projects, current }) =>
    current !== undefined && projects[current]?.isHeld ? current : undefined,
  );
  // Nothing goes on before it is answered, so nobody should have to look for it.
  useEffect(() => useDifferences.setState({ project: waits }), [waits]);
  if (sheet) return <GoLiveSheet key={sheet.root} sheet={sheet} />;
  if (server) return <JoinSheet key={server.project} server={server} />;
  if (project !== undefined && isHeld) return <DifferencesSheet key={project} project={project} />;
  return null;
}

function Sheet({ children, close }: { children: ReactNode; close: () => void }) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          // Nothing is chosen for whoever only presses a key.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
          className="overlay fixed top-20 left-1/2 z-50 flex max-h-[calc(100vh-8rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-4 overflow-y-auto p-5 outline-none"
        >
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const files = (count: number, one: string, more: string) =>
  `${count.toLocaleString()} ${count === 1 ? `file ${one}` : `files ${more}`}`;

function sizeOf(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000)).toLocaleString()} kB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

const RULES: [keyof Omit<FilterConfig, "forceInclude">, string][] = [
  ["excludeSecrets", "Files that look like secrets, such as .env and keys"],
  ["respectGitignore", "What .gitignore leaves out"],
  ["excludeBuildAndDeps", "Dependencies and build output"],
];

/** Where a project goes on this computer. */
function JoinSheet({ server }: { server: LiveServer }) {
  const [saves, setSaves] = useState(setting("live.saveCopies"));
  const [folder, setFolder] = useState("");
  const close = () => useJoining.setState({ server: undefined });
  useEffect(() => {
    let current = true;
    run(async () => {
      const usual = await folderFor(server);
      if (current) setFolder((now) => now || usual);
    });
    return () => {
      current = false;
    };
  }, [server]);
  const browse = () =>
    run(async () => {
      const parent = await openDialog({ directory: true, title: `Save ${server.name} in` });
      if (parent !== null) setFolder(await folderFor(server, parent));
    });
  const go = () => {
    close();
    run(async () => {
      if (saves !== setting("live.saveCopies")) await changeSetting("live.saveCopies", saves);
      await joinServer(server, saves ? folder.trim() : await folderFor(server, null));
    });
  };
  return (
    <Sheet close={close}>
      <Dialog.Title className="font-semibold">Join {server.name}</Dialog.Title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <fieldset className="space-y-2">
          <label className="flex items-center gap-2">
            <input type="radio" name="keep" checked={saves} onChange={() => setSaves(true)} />
            Save to a folder
          </label>
          <div className="flex gap-2 pl-6">
            <input
              className="field min-w-0 flex-1"
              aria-label="Folder"
              spellCheck={false}
              value={folder}
              disabled={!saves}
              onChange={(event) => setFolder(event.target.value)}
            />
            <button type="button" className="button" disabled={!saves} onClick={browse}>
              Browse…
            </button>
          </div>
          <label className="flex items-center gap-2">
            <input type="radio" name="keep" checked={!saves} onChange={() => setSaves(false)} />
            Do not save
          </label>
          {!saves && (
            <p className="pl-6 text-secondary">
              A temporary copy is used while you are inside, and deleted when you leave.
            </p>
          )}
        </fieldset>
        <div className="flex justify-end gap-2">
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className="button button-primary"
            disabled={saves && folder.trim() === ""}
          >
            Join
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function GoLiveSheet({ sheet }: { sheet: GoLive }) {
  const [filter, setFilter] = useState(sheet.filter);
  const [kind, setKind] = useState(sheet.audience.kind);
  const [found, setFound] = useState<{ filter: FilterConfig; preview: SharePreview }>();
  // Of another choice it would say something wrong.
  const preview = found?.filter === filter ? found.preview : undefined;
  const close = () => useGoLive.setState({ sheet: undefined });
  useEffect(() => {
    let current = true;
    run(async () => {
      const next = await host.livePreview(sheet.root, filter);
      if (current) setFound({ filter, preview: next });
    });
    return () => {
      current = false;
    };
  }, [sheet.root, filter]);
  const go = () => {
    close();
    const audience = kind === sheet.audience.kind ? sheet.audience : { kind };
    run(() =>
      goLiveNow(
        sheet.root,
        audience.kind === "people" ? sheet.audience : (audience as never),
        filter,
      ),
    );
  };
  const unsaved = dirtyDocuments().filter(
    ({ input }) => input.type === "file" && isInside(input.path, sheet.root),
  ).length;
  const leftOut = preview ? [...preview.secrets, ...preview.leftOut.map(({ path }) => path)] : [];
  return (
    <Sheet close={close}>
      <Dialog.Title className="font-semibold">Go live with {baseName(sheet.root)}</Dialog.Title>
      {sheet.newlyShared.length > 0 && (
        <div className="space-y-1">
          <p>These were left out the last time, and would be shared now:</p>
          <Paths paths={sheet.newlyShared} />
        </div>
      )}
      <p>
        {preview
          ? `${files(preview.files, "is", "are")} shared, ${sizeOf(preview.bytes)} in all. `
          : "Looking at the files. "}
        People you let in get a copy, and what anyone changes is changed for everyone.
      </p>
      <div className="space-y-1.5">
        <p className="text-secondary">Left out</p>
        {RULES.map(([rule, words]) => (
          <label key={rule} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={filter[rule]}
              onChange={(event) => setFilter({ ...filter, [rule]: event.target.checked })}
            />
            {words}
          </label>
        ))}
        {leftOut.length > 0 && <Paths paths={leftOut} />}
      </div>
      <label className="flex items-center gap-2">
        <span className="flex-1 text-secondary">Visible to</span>
        <select
          className="field"
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          <option value="everyone">Everyone on my Tailscale network</option>
          <option value="own">Only my own devices</option>
          {sheet.audience.kind === "people" && <option value="people">The people I chose</option>}
        </select>
      </label>
      <p className="text-secondary">
        Others need your approval to join.
        {unsaved > 0 && " Unsaved files will be saved."}
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="button button-primary" onClick={go}>
          Go live
        </button>
      </div>
    </Sheet>
  );
}

const Paths = ({ paths }: { paths: string[] }) => (
  <ul className="max-h-32 overflow-y-auto rounded-[3px] border border-border px-2 py-1 font-mono text-xs select-text">
    {paths.map((path) => (
      <li key={path} className="truncate" title={path}>
        {path}
      </li>
    ))}
  </ul>
);

function DifferencesSheet({ project }: { project: string }) {
  const [found, setFound] = useState<Differences>();
  const [mine, setMine] = useState<ReadonlySet<string>>(new Set());
  const view = useLive((state) => state.projects[project]);
  const mayEdit = view?.me.role === "editor";
  const isListing = view?.progress.isListing === true || (found?.unknown ?? 1) > 0;
  const close = () => useDifferences.setState({ project: undefined });
  useEffect(() => {
    let current = true;
    const read = () =>
      run(async () => {
        const next = await host.liveDifferences(project);
        if (current) setFound(next);
      });
    read();
    const timer = isListing ? setInterval(read, 700) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [project, isListing]);
  const toggle = (path: string) => {
    const next = new Set(mine);
    if (!next.delete(path)) next.add(path);
    setMine(next);
  };
  const begin = () => {
    close();
    run(async () => {
      // The history keeps what is replaced too. This also has what nobody thought of.
      if (view && setting("marrow.backups.enabled")) await createSafetyBackup(view.root, "preJoin");
      await host.liveBegin(project, [...mine]);
      await refreshLive();
    });
  };
  const leave = () => {
    close();
    run(() => stopLive(view));
  };
  if (!view) return null;
  return (
    <Sheet close={close}>
      <Dialog.Title className="font-semibold">{baseName(view.root)} has files already</Dialog.Title>
      {!found || isListing ? (
        <p className="text-secondary">Comparing…</p>
      ) : (
        <>
          <p>
            {found.same.toLocaleString()} files are the same, and{" "}
            {found.onlyTheirs.toLocaleString()} are new here.
            {found.onlyMine.length > 0 &&
              ` ${files(found.onlyMine.length, "is", "are")}  only in your folder and will not be shared.`}
          </p>
          {found.different.length > 0 && (
            <div className="space-y-1.5">
              <p>
                {files(found.different.length, "is", "are")} different. The project&apos;s version
                is put in place, and yours stays in the history.
                {mayEdit && " Mark those where yours should count, for everyone."}
              </p>
              <ul className="max-h-60 overflow-y-auto rounded-[3px] border border-border px-2 py-1">
                {found.different.map((path) => (
                  <li key={path}>
                    <label className="flex items-center gap-2" title={path}>
                      {mayEdit && (
                        <input
                          type="checkbox"
                          checked={mine.has(path)}
                          onChange={() => toggle(path)}
                        />
                      )}
                      <span className="truncate">{path}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="button" onClick={leave}>
          Leave the project
        </button>
        <button
          type="button"
          className="button button-primary"
          disabled={!found || isListing}
          onClick={begin}
        >
          Go on
        </button>
      </div>
    </Sheet>
  );
}
