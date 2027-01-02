//! The requests the interface can make. Each one hands over to `marrow-host`.

use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use marrow_host::{
    Error, ErrorCode, Result,
    backup::{self, BackupDestination, BackupOptions, SnapshotDiffEntry, SnapshotMeta},
    compiler::{self, InstallItem, InstallProgress, ProjectToolchainReport},
    debuggers::{self, Debugger, Kind},
    files::{self, Stat},
    index::imports,
    live::net::lock,
    platform::{self, family::Families},
    process::{self, Output, Run},
    search::{self, Cancel, FileMatches, Scope, TextQuery},
    server::{Program, Server, ServerEvent},
    shells::{self, Shell},
    terminal::{Launch, Terminal, TerminalEvent},
    updates::{self, UpdateCheck},
    watch::{Watch, WatchEvent},
};
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, State, WebviewWindow, Wry,
    ipc::{Channel, Invoke, InvokeBody, Request, Response},
};

use crate::{
    agents,
    arguments::Target,
    live::{LiveProjects, Tail},
    live_commands,
    session::Sessions,
    windows::{self, Windows},
};

#[tauri::command]
fn clipboard_files() -> std::result::Result<Vec<String>, String> {
    #[cfg(windows)]
    if clipboard_win::is_format_avail(clipboard_win::formats::CF_HDROP) {
        return clipboard_win::get_clipboard(clipboard_win::formats::FileList)
            .map_err(|error| format!("Cannot read clipboard files: {error}"));
    }
    Ok(Vec::new())
}

#[tauri::command]
fn copy_files_to_clipboard(
    window: WebviewWindow,
    paths: Vec<String>,
) -> std::result::Result<(), String> {
    #[cfg(windows)]
    {
        use clipboard_win::{Clipboard, Setter, formats::FileList};
        let owner = window.hwnd().map_err(|error| error.to_string())?;
        let _clipboard =
            Clipboard::new_attempts_for(owner.0.cast(), 10).map_err(|error| error.to_string())?;
        clipboard_win::empty().map_err(|error| error.to_string())?;
        FileList
            .write_clipboard(&paths)
            .map_err(|error| error.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, paths);
        Err("File clipboard unavailable".into())
    }
}

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        boot,
        open_window,
        crate::browser::open_browser,
        crate::browser::browser_control,
        file_stat,
        file_list,
        file_read,
        file_show,
        file_write,
        file_append,
        file_create_folder,
        file_delete,
        file_rename,
        file_copy,
        clipboard_files,
        copy_files_to_clipboard,
        watch_start,
        watch_stop,
        search_text,
        search_files,
        search_cancel,
        project_imports,
        shells,
        terminal_start,
        terminal_write,
        terminal_resize,
        terminal_acknowledge,
        terminal_kill,
        find_program,
        run,
        run_cancel,
        server_start,
        server_connect,
        debugger_find,
        server_send,
        server_stop,
        live_commands::live_subscribe,
        live_commands::live_show,
        live_commands::get_profile,
        live_commands::set_profile,
        live_commands::live_network,
        live_commands::live_look,
        live_commands::live_servers,
        live_commands::live_preview,
        live_commands::live_before,
        live_commands::live_go,
        live_commands::live_join,
        live_commands::live_resume,
        live_commands::live_views,
        live_commands::live_leave,
        live_commands::live_discard,
        live_commands::live_keep_running,
        live_commands::live_differences,
        live_commands::live_begin,
        live_commands::live_share_all,
        live_commands::live_git,
        live_commands::live_tools,
        live_commands::live_answer,
        live_commands::live_role,
        live_commands::live_trust,
        live_commands::live_remove,
        live_commands::live_audience,
        live_commands::live_filter,
        live_commands::live_offer,
        live_commands::live_answer_offer,
        live_commands::live_take_over,
        live_commands::live_present,
        live_commands::live_point,
        live_commands::live_edit,
        live_commands::live_presences,
        live_commands::live_invite,
        live_commands::live_open,
        live_commands::live_file,
        live_commands::live_paths,
        live_commands::live_absent,
        live_commands::live_history,
        live_commands::live_set_line_ends,
        live_commands::live_folder,
        live_commands::live_version,
        live_commands::live_rivals,
        live_commands::live_choose,
        live_commands::live_undo,
        live_commands::live_accept,
        live_commands::live_set_text,
        live_commands::live_terminals,
        live_commands::live_share_terminal,
        live_commands::live_set_sharing,
        live_commands::live_stop_sharing,
        live_commands::live_rename_terminal,
        live_commands::live_watch_terminal,
        live_commands::live_terminal_drawn,
        live_commands::live_type,
        live_commands::live_ask_to_type,
        agents::agents_start,
        agents::agents_stop,
        agents::agents_view,
        agents::agents_answer,
        agents::agents_unsaved,
        agents::agents_decide,
        agents::agents_act,
        agents::agents_standing,
        agents::agents_allow_wake,
        agents::agents_let_direct,
        agents::agents_control,
        agents::agents_stop_all,
        agents::agents_work,
        agents::agents_judge,
        agents::agents_send_back,
        agents::agents_take_back,
        agents::agents_log,
        agents::agents_settings,
        agents::agents_memory,
        agents::agents_jobs,
        agents::agents_team,
        agents::agents_team_stop,
        agents::agents_plan,
        agents::agents_set_up,
        agents::talks_list,
        agents::talk_view,
        agents::talk_say,
        agents::talk_preview,
        agents::talk_control,
        agents::ai_quick,
        agents::ai_cancel,
        agents::ai_allowed,
        agents::ai_quick_preview,
        agents::ai_set_key,
        agents::ai_has_key,
        agents::ai_models,
        agents::ai_local_start,
        agents::ai_local_stop,
        agents::ai_local_download,
        agents::ai_servers,
        agents::index_search,
        agents::index_symbols,
        agents::index_status,
        agents::index_model,
        backup_create,
        backup_list,
        backup_diff,
        backup_read_file,
        backup_restore_file,
        backup_restore_project,
        compiler_detect,
        compiler_install,
        compiler_cancel_install,
        compiler_smoke_test,
        updates_check,
        crate::updates::updates_supported,
        crate::updates::updates_stage,
        crate::updates::updates_restart,
    ]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boot {
    platform: &'static str,
    /// The Windows build, which decides how a terminal's lines are rewrapped.
    windows_build: Option<u32>,
    version: &'static str,
    home: PathBuf,
    data_dir: PathBuf,
    folder: Option<PathBuf>,
    files: Vec<Target>,
}

/// What the interface needs before it can start. Anything the window had running belongs to the
/// page that was there before, so it ends here.
#[tauri::command(async)]
fn boot(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    agents: State<'_, agents::Agents>,
    projects: State<'_, LiveProjects>,
    windows: State<'_, Windows>,
) -> Boot {
    sessions.end(window.label());
    agents.left(window.label());
    projects.closed(window.label());
    let (folder, files) = windows.take(window.label());
    Boot {
        platform: platform::NAME,
        windows_build: platform::windows_build(),
        version: env!("CARGO_PKG_VERSION"),
        home: platform::home(),
        data_dir: windows.data_dir.clone(),
        folder,
        files,
    }
}

#[tauri::command(async)]
fn project_imports(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    agents: State<'_, agents::Agents>,
    projects: State<'_, LiveProjects>,
    windows: State<'_, Windows>,
    path: String,
) -> Result<imports::View> {
    let folder = windows
        .folder(window.label())
        .ok_or_else(|| Error::unknown("Open a project first"))?;
    let path = marrow_host::share::clean_path(&path)?;
    let index = sessions.with(window.label(), |session| {
        Arc::clone(
            session
                .index
                .get_or_insert_with(|| agents.project_index(&folder, &projects)),
        )
    });
    Ok(index.imports(&path))
}

/// Opens a folder in another window, or makes this window show it after it reloads.
#[tauri::command(async)]
async fn open_window(
    app: AppHandle,
    window: WebviewWindow,
    windows: State<'_, Windows>,
    folder: Option<PathBuf>,
    here: bool,
) -> Result<()> {
    let folder = folder.as_deref().map(windows::tidy);
    if here {
        windows.show(window.label(), folder);
        return Ok(());
    }
    windows::open(&app, folder, Vec::new()).map_err(Error::unknown)
}

#[tauri::command(async)]
fn file_stat(path: PathBuf) -> Result<Stat> {
    files::stat(&path)
}

#[tauri::command(async)]
fn file_list(path: PathBuf) -> Result<Vec<(String, u32)>> {
    files::read_dir(&path)
}

#[tauri::command(async)]
fn file_read(path: PathBuf, position: Option<u64>, length: Option<u64>) -> Result<Response> {
    let bytes = match (position, length) {
        (Some(position), Some(length)) => files::read_part(&path, position, length)?,
        _ => files::read(&path)?,
    };
    Ok(Response::new(bytes))
}

/// Lets the page load one file by its address, as pictures and video need. They then arrive in
/// pieces, so a long video is never in memory as a whole.
#[tauri::command(async)]
fn file_show(app: AppHandle, path: PathBuf) -> Result<()> {
    let canonical = std::fs::canonicalize(&path)?;
    if !canonical.is_file() {
        return Err(Error::new(
            ErrorCode::IsADirectory,
            "Only regular files can be shown",
        ));
    }
    app.asset_protocol_scope()
        .allow_file(&canonical)
        .map_err(Error::unknown)
}

#[derive(Deserialize)]
struct Write {
    path: PathBuf,
    create: bool,
    overwrite: bool,
}

/// The file's bytes are the body, so they are never turned into text on the way.
#[tauri::command(async)]
fn file_write(projects: State<'_, LiveProjects>, request: Request<'_>) -> Result<()> {
    let bad = |message: &str| Error::new(ErrorCode::Unknown, message);
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(bad("The file had no bytes"));
    };
    let details = request
        .headers()
        .get("details")
        .ok_or_else(|| bad("No file was named"))?;
    let details = percent_decode(details.as_bytes());
    let write: Write = serde_json::from_slice(&details).map_err(Error::unknown)?;
    files::write(&write.path, bytes, write.create, write.overwrite)?;
    projects.touched(&write.path);
    Ok(())
}

/// Headers carry only plain characters, so the interface writes the others as `%XX`.
fn percent_decode(text: &[u8]) -> Vec<u8> {
    let mut decoded = Vec::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let code = text
            .get(at + 1..at + 3)
            .filter(|_| text[at] == b'%')
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| u8::from_str_radix(digits, 16).ok());
        decoded.push(code.unwrap_or(text[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    decoded
}

#[tauri::command(async)]
fn file_append(path: PathBuf, text: String) -> Result<()> {
    files::append(&path, text.as_bytes())
}

#[tauri::command(async)]
fn file_create_folder(projects: State<'_, LiveProjects>, path: PathBuf) -> Result<()> {
    files::create_dir(&path)?;
    projects.touched(&path);
    Ok(())
}

#[tauri::command(async)]
fn file_delete(
    projects: State<'_, LiveProjects>,
    path: PathBuf,
    recursive: bool,
    to_bin: bool,
) -> Result<()> {
    files::delete(&path, recursive, to_bin)?;
    projects.touched(&path);
    Ok(())
}

#[tauri::command(async)]
fn file_rename(
    projects: State<'_, LiveProjects>,
    from: PathBuf,
    to: PathBuf,
    overwrite: bool,
) -> Result<()> {
    files::rename(&from, &to, overwrite)?;
    projects.moved(&from, &to);
    Ok(())
}

#[tauri::command(async)]
fn file_copy(
    projects: State<'_, LiveProjects>,
    from: PathBuf,
    to: PathBuf,
    overwrite: bool,
) -> Result<()> {
    files::copy(&from, &to, overwrite)?;
    projects.touched(&to);
    Ok(())
}

#[tauri::command(async)]
fn watch_start(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    path: PathBuf,
    recursive: bool,
    excludes: Vec<String>,
    events: Channel<WatchEvent>,
) -> Result<()> {
    let watch = Watch::start(&path, recursive, &excludes, move |event| {
        drop(events.send(event))
    })?;
    sessions.with(window.label(), |session| session.watches.insert(id, watch));
    Ok(())
}

#[tauri::command(async)]
fn watch_stop(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    let watch = sessions.with(window.label(), |session| session.watches.remove(&id));
    drop(watch);
}

fn begin_search(sessions: &Sessions, window: &str, id: u32) -> Cancel {
    let cancel = Cancel::default();
    sessions.with(window, |session| {
        session.searches.insert(id, Arc::clone(&cancel))
    });
    cancel
}

fn finish_search(sessions: &Sessions, window: &str, id: u32) {
    sessions.with(window, |session| session.searches.remove(&id));
}

#[tauri::command(async)]
fn search_text(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    scope: Scope,
    query: TextQuery,
    found: Channel<FileMatches>,
) -> Result<bool> {
    let cancel = begin_search(&sessions, window.label(), id);
    let result = search::text(&scope, &query, &cancel, |file| drop(found.send(file)));
    finish_search(&sessions, window.label(), id);
    result
}

#[tauri::command(async)]
fn search_files(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    scope: Scope,
    pattern: String,
    max_results: usize,
) -> Result<(Vec<String>, bool)> {
    let cancel = begin_search(&sessions, window.label(), id);
    let result = search::files(&scope, &pattern, max_results, &cancel);
    finish_search(&sessions, window.label(), id);
    result
}

#[tauri::command(async)]
fn search_cancel(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    if let Some(cancel) = sessions.with(window.label(), |session| session.searches.remove(&id)) {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
fn shells() -> Vec<Shell> {
    shells::all()
}

#[tauri::command(async)]
fn terminal_start(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    launch: Launch,
    events: Channel<TerminalEvent>,
) -> Result<Option<u32>> {
    let tail = Arc::new(Mutex::new(Tail::default()));
    let printed = Arc::clone(&tail);
    let terminal = Terminal::start(&launch, move |event| {
        match &event {
            TerminalEvent::Data { data } => lock(&printed).printed(data),
            TerminalEvent::Exit { .. } => {
                lock(&printed).with(|session, id| session.terminal_exited(id));
            }
        }
        events.send(event).ok();
    })?;
    let pid = terminal.pid;
    sessions.with(window.label(), |session| {
        session.tails.insert(id, tail);
        session.terminals.insert(id, Arc::new(terminal))
    });
    Ok(pid)
}

/// Runs on the main thread, in order, so quick typing never arrives jumbled.
#[tauri::command]
fn terminal_write(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    data: String,
) -> Result<()> {
    sessions
        .terminal(window.label(), id)?
        .write(data.as_bytes())?;
    if let Ok(tail) = sessions.tail(window.label(), id) {
        lock(&tail).with(|session, id| session.typed_in_mine(id));
    }
    Ok(())
}

#[tauri::command(async)]
fn terminal_resize(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<()> {
    sessions.terminal(window.label(), id)?.resize(cols, rows)?;
    if let Ok(tail) = sessions.tail(window.label(), id) {
        lock(&tail).with(|session, id| session.terminal_resized(id, cols, rows));
    }
    Ok(())
}

#[tauri::command(async)]
fn terminal_acknowledge(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    characters: usize,
) {
    if let Ok(terminal) = sessions.terminal(window.label(), id) {
        terminal.acknowledge(characters);
    }
    if let Ok(tail) = sessions.tail(window.label(), id) {
        lock(&tail).drawn(characters);
    }
}

#[tauri::command(async)]
fn terminal_kill(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    let ended = sessions.with(window.label(), |session| {
        (session.terminals.remove(&id), session.tails.remove(&id))
    });
    if let Some(tail) = &ended.1 {
        lock(tail).stop();
    }
}

#[tauri::command(async)]
fn find_program(name: String) -> Option<PathBuf> {
    platform::find_program(&name)
}

#[tauri::command(async)]
fn run(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    projects: State<'_, LiveProjects>,
    run: Run,
    id: Option<u32>,
) -> Result<Output> {
    const REPLACES: [&str; 6] = ["checkout", "switch", "pull", "revert", "merge", "stash"];
    if run.program == "git" && run.args.iter().any(|arg| REPLACES.contains(&arg.as_str())) {
        projects.goes_back(&run.cwd);
    }
    if run.program == "git" {
        let Some(id) = id else {
            // Ending it halfway could leave the repository locked.
            return process::run(&run);
        };
        // A clone can be cancelled, and then its partial folder is removed by the window.
        let family = Arc::new(Families::default());
        sessions.with(window.label(), |session| {
            session.runs_to_cancel.insert(id, Arc::clone(&family));
        });
        let result = process::run_among(&run, Some(&family));
        sessions.with(window.label(), |session| {
            session.runs_to_cancel.remove(&id);
        });
        return result;
    }
    let runs = sessions.with(window.label(), |session| Arc::clone(&session.runs));
    process::run_among(&run, Some(&runs))
}

#[tauri::command(async)]
fn run_cancel(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    let family = sessions.with(window.label(), |session| session.runs_to_cancel.remove(&id));
    if let Some(family) = family {
        family.end();
    }
}

#[tauri::command(async)]
fn server_start(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    server: Program,
    listens: bool,
    events: Channel<ServerEvent>,
) -> Result<Option<u16>> {
    let notify = move |event| drop(events.send(event));
    let (server, port) = if listens {
        let (server, port) = Server::start_listening(&server, notify)?;
        (server, Some(port))
    } else {
        (Server::start(&server, notify)?, None)
    };
    sessions.with(window.label(), |session| {
        session.servers.insert(id, Arc::new(server))
    });
    Ok(port)
}

/// One more connection to a debugger that listens on this computer.
#[tauri::command(async)]
fn server_connect(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    port: u16,
    events: Channel<ServerEvent>,
) -> Result<()> {
    let server = Server::connect(port, move |event| drop(events.send(event)))?;
    sessions.with(window.label(), |session| {
        session.servers.insert(id, Arc::new(server))
    });
    Ok(())
}

/// Runs on the main thread for the same reason as `terminal_write`: a server must be told about
/// edits in the order they were made.
#[tauri::command]
fn server_send(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    json: String,
) -> Result<()> {
    sessions.server(window.label(), id)?.send(&json)
}

#[tauri::command(async)]
fn server_stop(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    let server = sessions.with(window.label(), |session| session.servers.remove(&id));
    drop(server);
}

/// The debugger for a kind of language, if there is one here.
#[tauri::command(async)]
fn debugger_find(kind: Kind, project: PathBuf, own: Option<String>) -> Option<Debugger> {
    debuggers::find(kind, &project, own.as_deref())
}

// Backups

#[tauri::command(async)]
fn backup_create(
    app: AppHandle,
    projects: State<'_, LiveProjects>,
    windows: State<'_, Windows>,
    project_root: PathBuf,
    options: BackupOptions,
    destinations: Vec<BackupDestination>,
    passphrase: Option<String>,
) -> Result<SnapshotMeta> {
    let mut meta = backup::create_snapshot(&windows.data_dir, &project_root, &options)?;
    if !destinations.is_empty() {
        let live = Arc::clone(projects.live(&app));
        for dest in &destinations {
            backup::replicate_to_destination(
                &windows.data_dir,
                &project_root,
                &mut meta,
                dest,
                passphrase.as_deref(),
                |to, project, archive| live.send_backup(to, project, archive),
            );
        }
    }
    Ok(meta)
}

#[tauri::command(async)]
fn backup_list(windows: State<'_, Windows>, project_root: PathBuf) -> Result<Vec<SnapshotMeta>> {
    backup::list_snapshots(&windows.data_dir, &project_root)
}

#[tauri::command(async)]
fn backup_diff(
    windows: State<'_, Windows>,
    project_root: PathBuf,
    snapshot_id: String,
    passphrase: Option<String>,
) -> Result<Vec<SnapshotDiffEntry>> {
    backup::diff_snapshot(
        &windows.data_dir,
        &project_root,
        &snapshot_id,
        passphrase.as_deref(),
    )
}

#[tauri::command(async)]
fn backup_read_file(
    windows: State<'_, Windows>,
    project_root: PathBuf,
    snapshot_id: String,
    rel_path: String,
    passphrase: Option<String>,
) -> Result<String> {
    let bytes = backup::read_snapshot_file(
        &windows.data_dir,
        &project_root,
        &snapshot_id,
        &rel_path,
        passphrase.as_deref(),
    )?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command(async)]
fn backup_restore_file(
    windows: State<'_, Windows>,
    projects: State<'_, LiveProjects>,
    project_root: PathBuf,
    snapshot_id: String,
    rel_path: String,
    passphrase: Option<String>,
) -> Result<SnapshotMeta> {
    projects.goes_back(&project_root);
    backup::restore_single_file(
        &windows.data_dir,
        &project_root,
        &snapshot_id,
        &rel_path,
        passphrase.as_deref(),
    )
}

#[tauri::command(async)]
fn backup_restore_project(
    windows: State<'_, Windows>,
    projects: State<'_, LiveProjects>,
    project_root: PathBuf,
    snapshot_id: String,
    passphrase: Option<String>,
) -> Result<SnapshotMeta> {
    projects.goes_back(&project_root);
    backup::restore_whole_project(
        &windows.data_dir,
        &project_root,
        &snapshot_id,
        passphrase.as_deref(),
    )
}

// Phase 2: Automatic Compiler Setup

#[tauri::command(async)]
fn compiler_detect(project_root: PathBuf) -> Result<ProjectToolchainReport> {
    compiler::detect_project_toolchains(&project_root)
}

#[tauri::command(async)]
fn compiler_install(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    id: u32,
    items: Vec<InstallItem>,
    progress: Channel<InstallProgress>,
) -> Result<()> {
    let cancel = Arc::new(AtomicBool::new(false));
    sessions.with(window.label(), |session| {
        session.installs.insert(id, Arc::clone(&cancel))
    });
    let result = compiler::execute_install_plan(&items, &cancel, |ev| drop(progress.send(ev)));
    sessions.with(window.label(), |session| session.installs.remove(&id));
    result
}

#[tauri::command(async)]
fn compiler_cancel_install(window: WebviewWindow, sessions: State<'_, Sessions>, id: u32) {
    if let Some(cancel) = sessions.with(window.label(), |session| session.installs.remove(&id)) {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[tauri::command(async)]
fn compiler_smoke_test(language: String) -> (bool, String) {
    compiler::run_smoke_test(&language)
}

#[tauri::command]
async fn updates_check() -> Result<UpdateCheck> {
    updates::check_latest(env!("CARGO_PKG_VERSION")).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn any_file_name_survives_the_trip() {
        assert_eq!(
            super::percent_decode(b"a%20%E2%98%83%"),
            "a \u{2603}%".as_bytes()
        );
    }
}
