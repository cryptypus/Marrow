//! What a window can ask of a live project.

use std::{path::PathBuf, sync::atomic::Ordering, time::Duration};

use marrow_host::{
    Result,
    compiler::CompilerVersionInfo,
    live::{
        net::lock,
        project::Differences,
        protocol::{GitPlace, Place, Pointer, Presence, Profile, Role},
        server::{Live, Server},
        session::{self, Audience, OpenText, Rival, Signal, View},
        store::Resolution,
        terminals::{Sharing, TerminalView},
    },
    share::{self, FilterConfig, SharePreview},
    tailscale::TailscaleStatus,
};
use serde::Serialize;
use tauri::{
    AppHandle, State, WebviewWindow,
    ipc::{Channel, Response},
};

use crate::{
    live::{LiveProjects, ToShare, Work},
    session::Sessions,
};

type Projects<'a> = State<'a, LiveProjects>;

#[tauri::command]
pub fn get_profile(app: AppHandle, projects: Projects<'_>) -> Result<Profile> {
    projects.live(&app).profile()
}

#[tauri::command]
pub fn set_profile(app: AppHandle, projects: Projects<'_>, profile: Profile) -> Result<Profile> {
    projects.live(&app).set_profile(profile)
}

fn started(app: &AppHandle, projects: &Projects<'_>) -> std::sync::Arc<Live> {
    std::sync::Arc::clone(projects.live(app))
}

/// Tells this window from now on what happens.
#[tauri::command(async)]
pub fn live_subscribe(
    window: WebviewWindow,
    projects: Projects<'_>,
    signals: Channel<Vec<Signal>>,
) {
    projects.subscribe(window.label(), signals);
}

/// The project whose texts and people this window shows.
#[tauri::command(async)]
pub fn live_show(window: WebviewWindow, projects: Projects<'_>, id: Option<String>) {
    projects.show(window.label(), id);
}

#[tauri::command(async)]
pub fn live_network(app: AppHandle, projects: Projects<'_>, fresh: bool) -> TailscaleStatus {
    let age = if fresh {
        Duration::ZERO
    } else {
        Duration::from_secs(5)
    };
    started(&app, &projects).status(age)
}

/// Starts to look for what others have live, or looks again at once.
#[tauri::command(async)]
pub fn live_look(app: AppHandle, projects: Projects<'_>) {
    let live = started(&app, &projects);
    live.look();
    live.ask_around();
}

#[tauri::command(async)]
pub fn live_servers(app: AppHandle, projects: Projects<'_>) -> Vec<Server> {
    started(&app, &projects).servers()
}

#[tauri::command(async)]
pub fn live_preview(root: PathBuf, filter: FilterConfig) -> SharePreview {
    share::preview(&root, &filter)
}

/// What is remembered about a folder that was live.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Before {
    audience: Audience,
    filter: FilterConfig,
    was_host: bool,
    resumes: bool,
    /// Left out when it went live, and shared now.
    newly_shared: Vec<String>,
}

#[tauri::command(async)]
pub fn live_before(app: AppHandle, projects: Projects<'_>, root: PathBuf) -> Option<Before> {
    let live = started(&app, &projects);
    let card = live.card_at(&root)?;
    Some(Before {
        newly_shared: live.newly_shared(&card),
        audience: card.audience,
        filter: card.about.filter,
        was_host: card.is_host,
        resumes: card.resume,
    })
}

#[tauri::command(async)]
pub fn live_go(
    app: AppHandle,
    projects: Projects<'_>,
    root: PathBuf,
    audience: Option<Audience>,
    filter: Option<FilterConfig>,
) -> Result<View> {
    let live = started(&app, &projects);
    let session = live.go_live(&root, audience, filter)?;
    let view = session.view();
    // Remembered afterwards, because looking through a large folder takes a moment.
    let config = view.filter.clone();
    std::thread::spawn(move || {
        let preview = share::preview(&session.root, &config);
        let left_out = preview.left_out.into_iter().map(|left| left.path);
        let paths: Vec<_> = preview.secrets.into_iter().chain(left_out).collect();
        live.agreed(&session.id, &paths);
    });
    Ok(view)
}

#[tauri::command(async)]
pub fn live_join(
    app: AppHandle,
    projects: Projects<'_>,
    address: String,
    project: String,
    root: PathBuf,
) -> Result<View> {
    let live = started(&app, &projects);
    Ok(live.join(&address, &project, &root)?.view())
}

/// Where a project of someone else goes by itself, in `parent`.
#[tauri::command(async)]
pub fn live_folder(
    app: AppHandle,
    projects: Projects<'_>,
    project: String,
    name: String,
    parent: PathBuf,
) -> PathBuf {
    started(&app, &projects).folder_for(&project, &name, &parent)
}

/// Goes on with a folder that was live when Marrow ended, or gives what is live there.
#[tauri::command(async)]
pub fn live_resume(app: AppHandle, projects: Projects<'_>, root: PathBuf) -> Result<Option<View>> {
    let live = started(&app, &projects);
    Ok(live.resume(&root)?.map(|session| session.view()))
}

/// Everything that is live on this computer.
#[tauri::command(async)]
pub fn live_views(projects: Projects<'_>) -> Vec<View> {
    projects.if_started().map_or_else(Vec::new, |live| {
        live.sessions()
            .iter()
            .map(|session| session.view())
            .collect()
    })
}

/// Removes a copy that was joined without saving it. See `Live::discard`.
#[tauri::command(async)]
pub fn live_discard(app: AppHandle, projects: Projects<'_>, root: PathBuf) -> Result<()> {
    started(&app, &projects).discard(&root)
}

#[tauri::command(async)]
pub fn live_leave(projects: Projects<'_>, id: String) -> Result<()> {
    projects.session(&id)?.leave();
    Ok(())
}

/// Whether projects stay live when the last window closes.
#[tauri::command(async)]
pub fn live_keep_running(projects: Projects<'_>, keep: bool) {
    projects.keeps_running.store(keep, Ordering::Relaxed);
}

#[tauri::command(async)]
pub fn live_differences(projects: Projects<'_>, id: String) -> Result<Differences> {
    Ok(projects.session(&id)?.differences())
}

#[tauri::command(async)]
pub fn live_begin(projects: Projects<'_>, id: String, mine: Vec<String>) -> Result<()> {
    projects.session(&id)?.release_hold(&mine)
}

#[tauri::command(async)]
pub fn live_share_all(projects: Projects<'_>, id: String) -> Result<()> {
    projects.session(&id)?.share_all();
    Ok(())
}

#[tauri::command(async)]
pub fn live_git(root: PathBuf) -> GitPlace {
    session::git_place(&root)
}

#[tauri::command(async)]
pub fn live_tools(
    projects: Projects<'_>,
    id: String,
    tools: Vec<CompilerVersionInfo>,
) -> Result<()> {
    projects.session(&id)?.set_tools(tools);
    Ok(())
}

// People.

/// Lets someone in with a role, or not.
#[tauri::command(async)]
pub fn live_answer(
    projects: Projects<'_>,
    id: String,
    request: u32,
    role: Option<Role>,
    trust: bool,
) -> Result<()> {
    projects.session(&id)?.answer(request, role, trust)
}

#[tauri::command(async)]
pub fn live_role(projects: Projects<'_>, id: String, login: String, role: Role) -> Result<()> {
    projects.session(&id)?.set_role(&login, role)
}

#[tauri::command(async)]
pub fn live_trust(projects: Projects<'_>, id: String, login: String, trusted: bool) -> Result<()> {
    projects.session(&id)?.trust(&login, trusted)
}

#[tauri::command(async)]
pub fn live_remove(projects: Projects<'_>, id: String, login: String) -> Result<()> {
    projects.session(&id)?.remove(&login)
}

#[tauri::command(async)]
pub fn live_audience(projects: Projects<'_>, id: String, audience: Audience) -> Result<()> {
    projects.session(&id)?.set_audience(audience);
    Ok(())
}

#[tauri::command(async)]
pub fn live_filter(projects: Projects<'_>, id: String, filter: FilterConfig) -> Result<()> {
    projects.session(&id)?.set_filter(&filter);
    Ok(())
}

/// Asks someone to be the host.
#[tauri::command(async)]
pub fn live_offer(projects: Projects<'_>, id: String, to: u32) -> Result<()> {
    projects.session(&id)?.offer(to)
}

#[tauri::command(async)]
pub fn live_answer_offer(projects: Projects<'_>, id: String, yes: bool) -> Result<()> {
    projects.session(&id)?.answer_offer(yes);
    Ok(())
}

#[tauri::command(async)]
pub fn live_take_over(projects: Projects<'_>, id: String) -> Result<()> {
    projects.session(&id)?.take_over()
}

// Presence and edits run on the main thread, so that they are queued in the order they were made.
// The work itself happens elsewhere.

#[tauri::command]
pub fn live_present(app: AppHandle, projects: Projects<'_>, id: String, presence: Presence) {
    projects.work(&app, Work::Present(id, Box::new(presence)));
}

#[tauri::command]
pub fn live_point(app: AppHandle, projects: Projects<'_>, id: String, pointer: Option<Pointer>) {
    projects.work(&app, Work::Point(id, pointer));
}

#[tauri::command]
pub fn live_edit(
    app: AppHandle,
    projects: Projects<'_>,
    id: String,
    file: String,
    version: String,
    update: String,
) {
    let edit = Work::Edit {
        id,
        file,
        version,
        update,
    };
    projects.work(&app, edit);
}

#[tauri::command(async)]
pub fn live_presences(projects: Projects<'_>, id: String) -> Result<Vec<(u32, Presence)>> {
    Ok(projects.session(&id)?.everyones_presence())
}

#[tauri::command(async)]
pub fn live_invite(
    projects: Projects<'_>,
    id: String,
    place: Place,
    at: Option<String>,
    to: Option<u32>,
) -> Result<()> {
    projects.session(&id)?.invite(place, at, to);
    Ok(())
}

// Files.

#[tauri::command(async)]
pub fn live_open(projects: Projects<'_>, id: String, path: String) -> Result<Option<OpenText>> {
    projects.session(&id)?.open_text(&path)
}

/// The number of a shared file, which stays the same when it is renamed.
#[tauri::command(async)]
pub fn live_file(projects: Projects<'_>, id: String, path: String) -> Result<Option<String>> {
    Ok(projects.session(&id)?.file_of(&path))
}

/// Where files are now, by number.
#[tauri::command(async)]
pub fn live_paths(
    projects: Projects<'_>,
    id: String,
    files: Vec<String>,
) -> Result<Vec<Option<String>>> {
    let session = projects.session(&id)?;
    Ok(files.iter().map(|file| session.path_of(file)).collect())
}

/// Files that are part of the project, and not on this disk yet.
#[tauri::command(async)]
pub fn live_absent(projects: Projects<'_>, id: String) -> Result<Vec<String>> {
    Ok(projects.session(&id)?.absent())
}

#[tauri::command(async)]
pub fn live_set_line_ends(
    projects: Projects<'_>,
    id: String,
    path: String,
    crlf: bool,
) -> Result<()> {
    projects.session(&id)?.set_line_ends(&path, crlf)
}

#[tauri::command(async)]
pub fn live_history(projects: Projects<'_>, id: String) -> Result<Vec<Resolution>> {
    Ok(projects.session(&id)?.history())
}

/// A version kept in the history.
#[tauri::command(async)]
pub fn live_version(projects: Projects<'_>, id: String, key: String) -> Result<Response> {
    let bytes = projects.session(&id)?.old_version(&key);
    bytes
        .map(Response::new)
        .ok_or_else(|| marrow_host::Error::unknown("This version is no longer kept"))
}

#[tauri::command(async)]
pub fn live_rivals(projects: Projects<'_>, id: String, file: String) -> Result<Vec<Rival>> {
    projects.session(&id)?.rivals(&file)
}

#[tauri::command(async)]
pub fn live_choose(
    projects: Projects<'_>,
    id: String,
    file: String,
    keep: Vec<String>,
) -> Result<()> {
    projects.session(&id)?.choose(&file, &keep)
}

#[tauri::command(async)]
pub fn live_undo(
    projects: Projects<'_>,
    id: String,
    number: u64,
    version: Option<String>,
) -> Result<()> {
    projects.session(&id)?.undo(number, version.as_deref())
}

#[tauri::command(async)]
pub fn live_accept(projects: Projects<'_>, id: String, number: u64) -> Result<()> {
    projects.session(&id)?.accept(number);
    Ok(())
}

/// Sets a whole text, as when a merge was edited by hand.
#[tauri::command(async)]
pub fn live_set_text(projects: Projects<'_>, id: String, path: String, text: String) -> Result<()> {
    let session = projects.session(&id)?;
    let me = session.view().me.name;
    session.set_text(&path, &text, &me)
}

// Terminals.

#[tauri::command(async)]
pub fn live_terminals(projects: Projects<'_>, id: String) -> Result<Vec<TerminalView>> {
    Ok(projects.session(&id)?.terminals())
}

/// Shares a terminal of this window. Gives back what everyone calls it.
#[tauri::command(async)]
pub fn live_share_terminal(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    projects: Projects<'_>,
    id: String,
    terminal: u32,
    what: ToShare,
) -> Result<String> {
    let session = projects.session(&id)?;
    let running = sessions.terminal(window.label(), terminal)?;
    let tail = sessions.tail(window.label(), terminal)?;
    let what = ToShare {
        number: sessions.next_shared(),
        ..what
    };
    let id = lock(&tail).share(&session, &running, what);
    Ok(id)
}

#[tauri::command(async)]
pub fn live_set_sharing(
    projects: Projects<'_>,
    id: String,
    terminal: String,
    sharing: Sharing,
) -> Result<()> {
    projects.session(&id)?.set_sharing(&terminal, sharing)
}

#[tauri::command(async)]
pub fn live_stop_sharing(
    window: WebviewWindow,
    sessions: State<'_, Sessions>,
    projects: Projects<'_>,
    id: String,
    terminal: String,
) -> Result<()> {
    projects.session(&id)?.stop_sharing(&terminal);
    sessions.forget_shared(window.label(), &terminal);
    Ok(())
}

#[tauri::command(async)]
pub fn live_rename_terminal(
    projects: Projects<'_>,
    id: String,
    terminal: String,
    title: String,
) -> Result<()> {
    projects.session(&id)?.terminal_renamed(&terminal, &title);
    Ok(())
}

#[tauri::command(async)]
pub fn live_watch_terminal(
    projects: Projects<'_>,
    id: String,
    terminal: String,
    on: bool,
) -> Result<()> {
    projects.session(&id)?.watch_terminal(&terminal, on)
}

#[tauri::command(async)]
pub fn live_terminal_drawn(projects: Projects<'_>, id: String, terminal: String, bytes: u32) {
    if let Ok(session) = projects.session(&id) {
        session.terminal_drawn(&terminal, bytes);
    }
}

/// On the main thread, so that keys arrive in order.
#[tauri::command]
pub fn live_type(projects: Projects<'_>, id: String, terminal: String, data: String) -> Result<()> {
    projects.session(&id)?.type_in(&terminal, data.into_bytes())
}

#[tauri::command(async)]
pub fn live_ask_to_type(projects: Projects<'_>, id: String, terminal: String) -> Result<()> {
    projects.session(&id)?.ask_to_type(&terminal)
}
