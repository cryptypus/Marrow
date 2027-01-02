//! Agents, for the windows and for programs outside. The work is done by `marrow_host::agents`;
//! this keeps one workshop for each project and tells its window what is new.

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};

use marrow_host::{
    Error, Result,
    agents::{
        background::JobAct,
        board::Act,
        door::{self, Door},
        keys::{Keys, MemoryKeys, SystemKeys},
        log::Entry,
        memory::MemoryAct,
        models::{self, Embedder, Model},
        outside::{Server, Servers},
        quick::{self, Wish},
        review::{Choice, WorkView},
        setup::{self, Homes, Plan},
        talk::{Context, Limits, TalkView, Tools, Way},
        team::Step,
        workshop::{Decision, Event, Standing, Usage, View, Workshop},
    },
    index::{
        keeper::{Embed, Hit, Keeper, Status},
        words::FoundSymbol,
    },
    live::{net::lock, session::Session},
    share,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{State, WebviewWindow, ipc::Channel};

use crate::{arguments::Arguments, live::LiveProjects};

struct Shop {
    workshop: Arc<Workshop>,
    /// Windows with this project where AI is on.
    windows: Vec<String>,
    /// Event channels by window label so multiple windows do not overwrite each other.
    sinks: Arc<Mutex<HashMap<String, Channel<Event>>>>,
}

type Shops = HashMap<PathBuf, Shop>;

pub struct Agents {
    data_dir: PathBuf,
    /// Only if it is not the usual one, for `marrow mcp`.
    own_data_dir: Option<PathBuf>,
    shops: Arc<Mutex<Shops>>,
    indexes: Mutex<HashMap<PathBuf, Weak<Keeper>>>,
    door: Mutex<Option<Door>>,
    keys: Arc<dyn Keys>,
    servers: Arc<Servers>,
    /// What can be cancelled, by the number the window gave it.
    quick: Mutex<HashMap<(String, u64), Arc<AtomicBool>>>,
}

impl Agents {
    pub fn new(data_dir: PathBuf, arguments: &Arguments) -> Self {
        let own_data_dir = arguments.data_dir.clone();
        let keys: Arc<dyn Keys> = if arguments.fake_tailnet.is_some() {
            // A test leaves nothing in the keychain of whoever runs it.
            Arc::new(MemoryKeys::default())
        } else {
            let service = match &own_data_dir {
                None => "Marrow".to_owned(),
                Some(dir) => format!("Marrow in {}", dir.display()),
            };
            Arc::new(SystemKeys { service })
        };
        Self {
            data_dir,
            own_data_dir,
            shops: Arc::default(),
            indexes: Mutex::default(),
            door: Mutex::default(),
            keys,
            servers: Arc::default(),
            quick: Mutex::default(),
        }
    }

    fn enter<'a>(&self, shops: &'a mut Shops, root: &Path) -> &'a mut Shop {
        shops.entry(root.to_owned()).or_insert_with(|| {
            let name = share::digest_hex(root.to_string_lossy().as_bytes());
            let dir = self.data_dir.join("agents").join(&name[..16]);
            Shop {
                workshop: Workshop::open(root, &dir),
                windows: Vec::new(),
                sinks: Arc::default(),
            }
        })
    }

    pub fn project_index(&self, root: &Path, projects: &LiveProjects) -> Arc<Keeper> {
        let mut indexes = lock(&self.indexes);
        if let Some(index) = indexes.get(root).and_then(Weak::upgrade) {
            return index;
        }
        indexes.retain(|_, index| index.strong_count() > 0);
        let name = share::digest_hex(root.to_string_lossy().as_bytes());
        let dir = self.data_dir.join("agents").join(&name[..16]).join("index");
        let index = Arc::new(Keeper::start(
            root,
            &dir,
            projects.index_filter(root.to_owned()),
        ));
        indexes.insert(root.to_owned(), Arc::downgrade(&index));
        index
    }

    fn start(&self, window: &str, root: &Path, events: Channel<Event>) -> Result<Arc<Workshop>> {
        // It showed another folder before.
        let was_elsewhere = lock(&self.shops)
            .iter()
            .any(|(known, shop)| known != root && shop.windows.iter().any(|name| name == window));
        if was_elsewhere {
            self.left(window);
        }
        let (workshop, sinks, install) = {
            let mut shops = lock(&self.shops);
            let shop = self.enter(&mut shops, root);
            if !shop.windows.iter().any(|known| known == window) {
                shop.windows.push(window.to_owned());
            }
            let mut sinks = lock(&shop.sinks);
            let install = sinks.is_empty();
            sinks.insert(window.to_owned(), events);
            drop(sinks);
            (Arc::clone(&shop.workshop), Arc::clone(&shop.sinks), install)
        };
        if install {
            workshop.show_in(Some(Arc::new(move |event| {
                let channels: Vec<Channel<Event>> = lock(&sinks).values().cloned().collect();
                for channel in channels {
                    drop(channel.send(event.clone()));
                }
            })));
        }
        let mut door = lock(&self.door);
        if door.is_none() {
            let shops = Arc::clone(&self.shops);
            *door = Some(Door::open(
                &self.data_dir,
                Arc::new(move |folder| find(&shops, folder)),
            )?);
        }
        Ok(workshop)
    }

    /// Its window is gone, or AI was turned off there.
    pub fn left(&self, window: &str) {
        for ((_, _), stop) in lock(&self.quick)
            .iter()
            .filter(|((asked, _), _)| asked == window)
        {
            stop.store(true, Ordering::Relaxed);
        }
        let mut ended = Vec::new();
        let is_empty = {
            let mut shops = lock(&self.shops);
            shops.retain(|_, shop| {
                let had = shop.windows.len();
                shop.windows.retain(|known| known != window);
                lock(&shop.sinks).remove(window);
                let is_left = had > 0 && shop.windows.is_empty();
                if is_left {
                    ended.push((Arc::clone(&shop.workshop), Arc::clone(&shop.sinks)));
                }
                // The others in a live project go on with its board.
                !is_left || shop.workshop.is_live()
            });
            shops.values().all(|shop| shop.windows.is_empty())
        };
        for (workshop, sinks) in ended {
            if lock(&sinks).is_empty() {
                workshop.show_in(None);
            }
            workshop.stop_index();
            workshop.stop_all();
            if !workshop.is_live() {
                workshop.close();
            }
        }
        if is_empty {
            lock(&self.door).take();
        }
    }

    /// Projects went live or ended. Those that are live need a board, whoever uses it.
    pub fn follow(&self, sessions: &[Arc<Session>]) {
        for index in lock(&self.indexes).values().filter_map(Weak::upgrade) {
            index.look_again();
        }
        let mut shops = lock(&self.shops);
        for (root, shop) in shops.iter() {
            let session = sessions.iter().find(|session| session.root == *root);
            shop.workshop.connect(session.cloned());
        }
        shops.retain(|_, shop| {
            let stays = !shop.windows.is_empty() || shop.workshop.is_live();
            if !stays {
                shop.workshop.close();
            }
            stays
        });
    }

    /// Somebody's agents have something to say in a live project.
    pub fn hear(&self, session: &Arc<Session>) {
        let workshop = {
            let mut shops = lock(&self.shops);
            Arc::clone(&self.enter(&mut shops, &session.root).workshop)
        };
        workshop.connect(Some(Arc::clone(session)));
        workshop.hear();
    }

    pub fn close(&self) {
        lock(&self.door).take();
        for (_, shop) in lock(&self.shops).drain() {
            shop.workshop.stop_all();
            shop.workshop.close();
        }
        self.servers.set(&BTreeMap::new());
    }

    fn of(&self, window: &WebviewWindow) -> Result<Arc<Workshop>> {
        lock(&self.shops)
            .values()
            .find(|shop| shop.windows.iter().any(|known| known == window.label()))
            .map(|shop| Arc::clone(&shop.workshop))
            .ok_or_else(|| Error::unknown("AI is turned off in this window"))
    }

    fn marrow(&self) -> Result<PathBuf> {
        // An AppImage unpacks itself somewhere else each time.
        match std::env::var_os("APPIMAGE") {
            Some(path) => Ok(path.into()),
            None => Ok(std::env::current_exe()?),
        }
    }
}

fn find(shops: &Mutex<Shops>, folder: &Path) -> std::result::Result<Arc<Workshop>, String> {
    let shops = lock(shops);
    let open: Vec<PathBuf> = shops
        .iter()
        .filter(|(_, shop)| !shop.windows.is_empty())
        .map(|(root, _)| root.clone())
        .collect();
    door::closest(&open, folder)
        .and_then(|root| shops.get(root))
        .map(|shop| Arc::clone(&shop.workshop))
        .ok_or_else(|| {
            let known: Vec<String> = open
                .iter()
                .map(|root| root.to_string_lossy().into_owned())
                .collect();
            format!(
                "Marrow does not have the project {} open. Open: {}. Ask your user to open it there.",
                folder.display(),
                if known.is_empty() { "none".to_owned() } else { known.join(", ") }
            )
        })
}

type All<'a> = State<'a, Agents>;

/// AI is on in this window. The answers come through `events` from now on.
#[tauri::command(async)]
pub fn agents_start(
    window: WebviewWindow,
    all: All<'_>,
    projects: State<'_, LiveProjects>,
    root: PathBuf,
    trusts: bool,
    events: Channel<Event>,
) -> Result<()> {
    let workshop = all.start(window.label(), &root, events)?;
    let (keys, servers) = (Arc::clone(&all.keys), Arc::clone(&all.servers));
    workshop.equip(Tools { keys, servers }, trusts);
    workshop.use_project_index(all.project_index(&root, &projects));
    if let Some(live) = projects.if_started() {
        all.follow(&live.sessions());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn agents_stop(window: WebviewWindow, all: All<'_>) {
    all.left(window.label());
}

#[tauri::command(async)]
pub fn agents_view(window: WebviewWindow, all: All<'_>) -> Result<View> {
    Ok(all.of(&window)?.view())
}

/// The window answers something it was asked.
#[tauri::command(async)]
pub fn agents_answer(
    window: WebviewWindow,
    all: All<'_>,
    number: u64,
    answer: Value,
) -> Result<()> {
    all.of(&window)?.answered(number, answer);
    Ok(())
}

#[tauri::command(async)]
pub fn agents_unsaved(window: WebviewWindow, all: All<'_>, paths: Vec<String>) -> Result<()> {
    all.of(&window)?.set_unsaved(paths);
    Ok(())
}

#[tauri::command(async)]
pub fn agents_decide(
    window: WebviewWindow,
    all: All<'_>,
    number: u64,
    decision: Decision,
) -> Result<()> {
    all.of(&window)?.decide(number, decision)
}

/// The person uses the board: a task, a message.
#[tauri::command(async)]
pub fn agents_act(window: WebviewWindow, all: All<'_>, act: Act) -> Result<Vec<String>> {
    let answer = all.of(&window)?.act(None, act).map_err(Error::unknown)?;
    Ok(answer.warnings)
}

#[tauri::command(async)]
pub fn agents_standing(
    window: WebviewWindow,
    all: All<'_>,
    agent: String,
    standing: Standing,
) -> Result<()> {
    all.of(&window)?.set_standing(&agent, standing)
}

/// `line` is what was shown, to allow it, or nothing, to forbid it.
#[tauri::command(async)]
pub fn agents_allow_wake(
    window: WebviewWindow,
    all: All<'_>,
    agent: String,
    line: Option<String>,
) -> Result<()> {
    all.of(&window)?.allow_wake(&agent, line.as_deref())
}

/// Lets a person direct the programs of the user, or no longer.
#[tauri::command(async)]
pub fn agents_let_direct(
    window: WebviewWindow,
    all: All<'_>,
    login: String,
    is_allowed: bool,
) -> Result<()> {
    all.of(&window)?.let_direct(&login, is_allowed)
}

/// `what` is `stop`, `continue` or `dismiss`.
#[tauri::command(async)]
pub fn agents_control(
    window: WebviewWindow,
    all: All<'_>,
    agent: String,
    what: String,
) -> Result<()> {
    let workshop = all.of(&window)?;
    match what.as_str() {
        "stop" => {
            workshop.stop(&agent, "Stopped by its owner")?;
            workshop.wait_talk_idle(&agent);
            Ok(())
        }
        "continue" => workshop.go_on(&agent),
        "dismiss" => workshop.dismiss(&agent),
        _ => Err(Error::unknown("Unknown request")),
    }
}

#[tauri::command(async)]
pub fn agents_stop_all(window: WebviewWindow, all: All<'_>) -> Result<()> {
    for ((_, _), stop) in lock(&all.quick)
        .iter()
        .filter(|((asked, _), _)| asked == window.label())
    {
        stop.store(true, Ordering::SeqCst);
    }
    all.of(&window)?.stop_all();
    Ok(())
}

#[tauri::command(async)]
pub fn agents_work(window: WebviewWindow, all: All<'_>, id: String) -> Result<WorkView> {
    all.of(&window)?.look_at(&id)
}

#[tauri::command(async)]
pub fn agents_judge(
    window: WebviewWindow,
    all: All<'_>,
    id: String,
    choices: Vec<Choice>,
    why: String,
) -> Result<()> {
    all.of(&window)?.judge(&id, &choices, &why)
}

#[tauri::command(async)]
pub fn agents_send_back(
    window: WebviewWindow,
    all: All<'_>,
    id: String,
    why: String,
) -> Result<()> {
    all.of(&window)?.send_back(&id, &why)
}

/// Gives back the files that others changed since, which stay.
#[tauri::command(async)]
pub fn agents_take_back(window: WebviewWindow, all: All<'_>, id: String) -> Result<Vec<String>> {
    all.of(&window)?.take_back(&id)
}

#[tauri::command(async)]
pub fn agents_log(window: WebviewWindow, all: All<'_>, words: String) -> Result<Vec<Entry>> {
    Ok(all.of(&window)?.find_in_log(&words))
}

#[tauri::command(async)]
pub fn agents_team(
    window: WebviewWindow,
    all: All<'_>,
    goal: String,
    steps: Vec<Step>,
    limits: Limits,
) -> Result<String> {
    all.of(&window)?.start_team(&goal, steps, limits)
}

#[tauri::command(async)]
pub fn agents_team_stop(window: WebviewWindow, all: All<'_>, id: String) -> Result<()> {
    all.of(&window)?.stop_team(&id)
}

#[tauri::command(async)]
pub fn agents_jobs(window: WebviewWindow, all: All<'_>, act: JobAct) -> Result<()> {
    all.of(&window)?.act_on_jobs(act)
}

#[tauri::command(async)]
pub fn agents_memory(window: WebviewWindow, all: All<'_>, act: MemoryAct) -> Result<()> {
    all.of(&window)?.change_memory(act)
}

/// The command that is run before work is handed over, and what is allowed for good.
#[tauri::command(async)]
pub fn agents_settings(
    window: WebviewWindow,
    all: All<'_>,
    check: Option<String>,
    allowed: Vec<String>,
) -> Result<()> {
    all.of(&window)?.change_settings(|settings| {
        settings.check = check.filter(|check| !check.trim().is_empty());
        settings.allowed = allowed;
    })
}

#[tauri::command(async)]
pub fn agents_plan(all: All<'_>, program: String) -> Result<Plan> {
    let marrow = all.marrow()?;
    setup::plan(
        &program,
        &marrow,
        all.own_data_dir.as_deref(),
        &Homes::of_user()?,
    )
}

#[tauri::command(async)]
pub fn agents_set_up(all: All<'_>, program: String, seen: String) -> Result<()> {
    let marrow = all.marrow()?;
    let homes = Homes::of_user()?;
    setup::apply(
        &program,
        &seen,
        &marrow,
        all.own_data_dir.as_deref(),
        &homes,
    )
}

#[tauri::command(async)]
pub fn talks_list(window: WebviewWindow, all: All<'_>) -> Result<Vec<TalkView>> {
    Ok(all.of(&window)?.list_talks())
}

#[tauri::command(async)]
pub fn talk_view(window: WebviewWindow, all: All<'_>, id: String) -> Result<TalkView> {
    all.of(&window)?.talk(&id)
}

/// Says something, in a new conversation if there is no `id`, and gives back which it is.
#[tauri::command(async)]
#[expect(
    clippy::too_many_arguments,
    reason = "one for each part of the request"
)]
pub fn talk_say(
    window: WebviewWindow,
    all: All<'_>,
    id: Option<String>,
    way: Way,
    text: String,
    context: Vec<Context>,
    model: Model,
    limits: Limits,
) -> Result<String> {
    let workshop = all.of(&window)?;
    let id = match id {
        Some(id) => id,
        None => workshop.begin_talk(way, model.clone(), limits)?,
    };
    workshop.say_in_talk(&id, &text, context, model, limits)?;
    Ok(id)
}

#[tauri::command(async)]
pub fn talk_preview(
    window: WebviewWindow,
    all: All<'_>,
    id: Option<String>,
    way: Way,
    text: String,
    context: Vec<Context>,
) -> Result<String> {
    all.of(&window)?
        .preview_talk(id.as_deref(), way, &text, &context)
}

/// `what` is `stop`, `pause`, `continue` or `delete`.
#[tauri::command(async)]
pub fn talk_control(window: WebviewWindow, all: All<'_>, id: String, what: String) -> Result<()> {
    let workshop = all.of(&window)?;
    match what.as_str() {
        "stop" => workshop.stop_talk(&id),
        "pause" => workshop.pause_talk(&id, true),
        "continue" => workshop.pause_talk(&id, false),
        "delete" => workshop.delete_talk(&id),
        _ => Err(Error::unknown("Unknown request")),
    }
}

#[derive(Serialize)]
pub struct Answer {
    text: String,
    usage: Usage,
}

/// A completion or a changed piece of text. `heard` gets the text as it comes.
#[tauri::command(async)]
pub fn ai_quick(
    window: WebviewWindow,
    all: All<'_>,
    number: u64,
    model: Model,
    wish: Wish,
    heard: Channel<String>,
) -> Result<Answer> {
    let workshop = all.of(&window)?;
    for path in wish.paths() {
        workshop.may_send(path)?;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let key = (window.label().to_owned(), number);
    lock(&all.quick).insert(key.clone(), Arc::clone(&stop));
    let answer = quick::ask(&model, &*all.keys, &wish, &stop, &|text| {
        heard.send(text.to_owned()).ok();
    });
    lock(&all.quick).remove(&key);
    let (text, usage) = answer?;
    Ok(Answer { text, usage })
}

/// What `ai_quick` would send.
#[tauri::command(async)]
pub fn ai_quick_preview(window: WebviewWindow, all: All<'_>, wish: Wish) -> Result<String> {
    let workshop = all.of(&window)?;
    for path in wish.paths() {
        workshop.may_send(path)?;
    }
    Ok(quick::preview(&wish))
}

/// Which of these files a model may see something of.
#[tauri::command(async)]
pub fn ai_allowed(window: WebviewWindow, all: All<'_>, paths: Vec<String>) -> Result<Vec<String>> {
    let workshop = all.of(&window)?;
    let mut paths = paths;
    paths.retain(|path| workshop.may_send(path).is_ok());
    Ok(paths)
}

#[tauri::command(async)]
pub fn ai_cancel(window: WebviewWindow, all: All<'_>, number: u64) {
    if let Some(stop) = lock(&all.quick).get(&(window.label().to_owned(), number)) {
        stop.store(true, Ordering::Relaxed);
    }
}

/// Keeps a key in the system's keychain, or takes it away. Nothing gives it back.
#[tauri::command(async)]
pub fn ai_set_key(all: All<'_>, model: Model, key: Option<String>) -> Result<()> {
    let key = key.map(|key| key.trim().to_owned());
    all.keys.write(
        &model.key_name(),
        key.as_deref().filter(|key| !key.is_empty()),
    )
}

#[tauri::command(async)]
pub fn ai_has_key(all: All<'_>, model: Model) -> Result<bool> {
    Ok(all.keys.read(&model.key_name())?.is_some())
}

/// The models at an address.
#[tauri::command(async)]
pub fn ai_models(all: All<'_>, model: Model) -> Result<Vec<String>> {
    models::known(&model, &*all.keys)
}

#[tauri::command]
pub async fn ai_local_start(
    local: State<'_, marrow_host::local_models::LocalModels>,
) -> Result<()> {
    local.start().await
}

#[tauri::command(async)]
pub fn ai_local_stop(local: State<'_, marrow_host::local_models::LocalModels>) {
    local.stop();
}

#[tauri::command]
pub async fn ai_local_download(
    local: State<'_, marrow_host::local_models::LocalModels>,
    size: marrow_host::local_models::Size,
    events: Channel<marrow_host::local_models::Progress>,
) -> Result<String> {
    local
        .download(size, |update| {
            let _ = events.send(update);
        })
        .await
        .map(str::to_owned)
}

/// `by` is `words` or `meaning`.
#[tauri::command(async)]
pub fn index_search(
    window: WebviewWindow,
    all: All<'_>,
    by: String,
    query: String,
) -> Result<Vec<Hit>> {
    let index = all.of(&window)?.index()?;
    match by.as_str() {
        "meaning" => index.by_meaning(&query, 50, &AtomicBool::new(false)),
        _ => Ok(index.search(&query, 50)),
    }
}

#[tauri::command(async)]
pub fn index_symbols(
    window: WebviewWindow,
    all: All<'_>,
    query: String,
) -> Result<Vec<FoundSymbol>> {
    Ok(all.of(&window)?.index()?.symbols(&query, 100))
}

#[tauri::command(async)]
pub fn index_status(window: WebviewWindow, all: All<'_>) -> Result<Status> {
    Ok(all.of(&window)?.index()?.status())
}

/// Which model reads the project for search by meaning. None ends it.
#[tauri::command(async)]
pub fn index_model(window: WebviewWindow, all: All<'_>, model: Option<Model>) -> Result<()> {
    let keys = Arc::clone(&all.keys);
    let embed = model.map(|model| Arc::new(Embedder { model, keys }) as Arc<dyn Embed>);
    all.of(&window)?.index()?.use_model(embed);
    Ok(())
}

type States = BTreeMap<String, std::result::Result<Vec<String>, String>>;

#[tauri::command(async)]
pub fn ai_servers(all: All<'_>, servers: BTreeMap<String, Server>) -> States {
    all.servers.set(&servers);
    all.servers.states()
}
