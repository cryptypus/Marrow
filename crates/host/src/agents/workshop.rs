//! The agents of one project on this device: their places, copies and permissions, what they
//! handed over, and the way to the board that all devices share.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    background::{Job, Jobs},
    board::{
        Act, Agent, Answer, Board, Claim, Delta, Hold, Message, Mood, Sender, Spot, Task, Work,
    },
    command::Outcome,
    copy::{Copy, Source},
    log::{Entry as LogEntry, Log},
    memory::{Fact, Memory, MemoryAct},
    talk::Talks,
    team::{Run, Teams},
    wake::{Rest, Wake},
};
use crate::{
    Error, Result, files,
    index::keeper::Keeper,
    live::{net::lock, protocol::Role, session::Session, text},
    platform::family::Families,
    share::{self, FilterConfig},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Read,
    Ask,
    Free,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event")]
pub enum Event {
    /// Something in the view is new.
    Changed,
    /// The window is to answer with [`Workshop::answered`].
    Ask { number: u64, what: Value },
    /// Part of an answer of a model, or of output.
    Stream { agent: String, what: Value },
}

pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// May it work here at all?
    Connect,
    Run,
    Edit,
    Type,
    Tool,
}

/// Something only the owner of an agent can decide.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub number: u64,
    pub agent: String,
    pub name: String,
    pub kind: Kind,
    pub title: String,
    /// The whole command or change.
    pub detail: String,
    /// What it does that cannot be taken back.
    pub danger: Option<String>,
    /// Whether yes can be for good.
    pub can_last: bool,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub enum Decision {
    Yes,
    Always,
    /// For [`Kind::Run`]: allow any command for this agent without asking.
    AlwaysAll,
    No {
        why: String,
    },
    /// For [`Kind::Connect`].
    #[serde(rename_all = "camelCase")]
    Let {
        mode: Mode,
        may_edit_live: bool,
        #[serde(default)]
        may_run_any: bool,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// What each program may do, by its name.
    pub programs: BTreeMap<String, Standing>,
    /// The line that wakes a program, by its name, if the owner allowed it.
    pub wakes: BTreeMap<String, String>,
    /// Who else may direct the programs of the owner, with their names, by login.
    pub directors: BTreeMap<String, String>,
    /// Commands and tools the owner allowed for good, exactly as written.
    pub allowed: Vec<String>,
    /// Run before work is handed over.
    pub check: Option<String>,
    /// At the end of the names of agents here, which tells them from those of others.
    pub tag: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub mode: Mode,
    pub may_edit_live: bool,
    #[serde(default)]
    pub may_run_any: bool,
}

/// A file an agent wants to be different. Nothing means that there is no file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub path: String,
    #[serde(with = "serde_bytes")]
    pub before: Option<Vec<u8>>,
    #[serde(with = "serde_bytes")]
    pub after: Option<Vec<u8>>,
}

/// Work of an agent of this device.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handed {
    pub id: String,
    pub agent: String,
    pub name: String,
    pub task: Option<u32>,
    pub intent: String,
    pub at: u64,
    /// From what the agent began with to what it made.
    pub changes: Vec<Change>,
    pub check: Option<Outcome>,
    /// What went into the project, as it was before and after, for taking it back.
    pub applied: Vec<Change>,
    /// Files nobody decided about yet.
    pub open: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct Guard {
    last: VecDeque<u64>,
}

impl Guard {
    /// How often the same thing was done with the same result lately.
    pub(super) fn count(&mut self, what: u64) -> usize {
        self.last.push_back(what);
        if self.last.len() > 24 {
            self.last.pop_front();
        }
        self.last.iter().filter(|known| **known == what).count()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub steps: u64,
}

#[derive(Default)]
pub(super) struct SeatState {
    pub standing: Option<Standing>,
    /// Programs that use this seat now.
    pub connections: usize,
    pub left: Option<Instant>,
    pub mood: Option<Mood>,
    pub doing: String,
    pub spot: Option<Spot>,
    /// Told the board last.
    pub told: Option<Instant>,
    /// Messages up to here were read.
    pub cursor: u64,
    /// Results that came later, and answers of the owner.
    pub inbox: Vec<String>,
    /// Calls that are not done yet.
    pub pending: Vec<String>,
    pub stopped: Option<String>,
    pub guard: Guard,
    pub usage: Usage,
    pub recent: VecDeque<String>,
    pub task: Option<u32>,
    /// What it was told last about what each other agent does.
    pub heard: HashMap<String, String>,
    /// When its last call began or ended.
    pub called: Option<Instant>,
    pub rest: Rest,
    /// Stands in directions, so that no file or message can pretend to be one.
    pub code: String,
}

/// An agent of this device.
pub struct Seat {
    pub id: String,
    pub name: String,
    pub program: String,
    pub is_own: bool,
    /// Only answers its user, so nobody else hears of it.
    is_quiet: bool,
    /// Whoever gathers what it makes, if it works in a team.
    pub(super) team: Option<Arc<Seat>>,
    /// The most it may do, by its role.
    pub(super) most: Option<Mode>,
    pub(super) state: Mutex<SeatState>,
    pub(super) copy: Mutex<Copy>,
    /// Texts it has read, by path and version, to say what changed since.
    pub(super) known: Mutex<VecDeque<(String, String, Arc<str>)>>,
    pub(super) stop: Arc<AtomicBool>,
    /// One command at a time.
    pub(super) running: Mutex<()>,
    /// What its commands started, some of it still there after the command.
    pub(super) families: Families,
}

/// Between devices, about the board.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
enum Note {
    Ask {
        number: u64,
        agent: Option<String>,
        act: Act,
    },
    Answer {
        number: u64,
        result: std::result::Result<Answer, String>,
    },
    Changes {
        delta: Delta,
    },
    /// I missed something, or am new.
    Everything,
}

type Pending<T> = Mutex<HashMap<u64, mpsc::Sender<T>>>;

pub struct Workshop {
    pub root: PathBuf,
    pub(super) dir: PathBuf,
    me: Weak<Self>,
    board: Mutex<Board>,
    live: Mutex<Option<Arc<Session>>>,
    /// The version of the board that everyone has. Nothing if this device does not keep it.
    sent: Mutex<Option<u64>>,
    pending: Pending<std::result::Result<Answer, String>>,
    pub(super) seats: Mutex<BTreeMap<String, Arc<Seat>>>,
    questions: Mutex<Vec<(Question, mpsc::Sender<Decision>)>>,
    pub(super) works: Mutex<BTreeMap<String, Handed>>,
    /// Counts up with everything that may be of interest to someone who waits.
    news: (Mutex<u64>, Condvar),
    window: Mutex<Option<Sink>>,
    asks: Pending<Value>,
    unsaved: Mutex<Vec<String>>,
    settings: Mutex<Settings>,
    numbers: AtomicU64,
    pub(super) log: Log,
    is_over: AtomicBool,
    /// Another board counts now, which may not know what agents here are changing.
    must_hold: AtomicBool,
    pub(super) talks: Talks,
    pub(super) teams: Teams,
    pub(super) jobs: Jobs,
    clock: Clock,
    /// Only while a window shows the project with AI on.
    index: Mutex<Option<Arc<Keeper>>>,
    pub(super) memory: Mutex<Memory>,
}

type Clock = fn() -> u64;

/// Without a call for this long, a program from outside is taken to have ended its turn.
const IDLE_AFTER: Duration = Duration::from_secs(60);

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

pub(super) fn load<T: Default + for<'a> Deserialize<'a>>(path: &Path) -> T {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(super) fn save(path: &Path, what: &impl Serialize) -> Result<()> {
    let json = serde_json::to_vec(what).map_err(Error::unknown)?;
    files::write(path, &json, true, true)
}

fn key(login: &str, device: &str) -> String {
    format!("{login} {device}")
}

/// What the window shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub agents: Vec<Agent>,
    pub seats: Vec<SeatView>,
    pub tasks: Vec<Task>,
    pub claims: Vec<Claim>,
    pub holds: Vec<Hold>,
    pub messages: Vec<Message>,
    pub works: Vec<Work>,
    pub runs: Vec<Run>,
    pub jobs: Vec<Job>,
    pub questions: Vec<Question>,
    pub memory: Vec<Fact>,
    /// Why the board cannot be changed now.
    pub away: Option<String>,
    pub check: Option<String>,
    pub allowed: Vec<String>,
    pub directors: Vec<Director>,
}

/// Someone whose words the owner's programs follow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Director {
    pub login: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatView {
    pub id: String,
    pub name: String,
    pub program: String,
    pub is_own: bool,
    pub is_connected: bool,
    pub standing: Option<Standing>,
    pub stopped: Option<String>,
    pub usage: Usage,
    pub recent: Vec<String>,
    /// Files in its copy that differ from the project.
    pub changed: Vec<String>,
    /// Nothing if it cannot be woken.
    pub wake: Option<Wake>,
}

impl Workshop {
    /// `dir` is a folder of its own for this project in the data folder.
    pub fn open(root: &Path, dir: &Path) -> Arc<Self> {
        let board: Board = load(&dir.join("board.json"));
        let mut works = BTreeMap::new();
        for entry in fs::read_dir(dir.join("works"))
            .into_iter()
            .flatten()
            .flatten()
        {
            if let Ok(bytes) = fs::read(entry.path())
                && let Ok(work) = rmp_serde::from_slice::<Handed>(&bytes)
            {
                works.insert(work.id.clone(), work);
            }
        }
        let mut settings: Settings = load(&dir.join("settings.json"));
        if settings.tag.is_empty() {
            settings.tag = format!("{:03x}", rand::random::<u16>() & 0xfff);
            save(&dir.join("settings.json"), &settings).ok();
        }
        let workshop = Arc::new_cyclic(|me| Self {
            root: root.to_owned(),
            dir: dir.to_owned(),
            me: me.clone(),
            board: Mutex::new(board),
            live: Mutex::new(None),
            sent: Mutex::new(None),
            pending: Mutex::default(),
            seats: Mutex::default(),
            questions: Mutex::default(),
            works: Mutex::new(works),
            news: (Mutex::new(0), Condvar::new()),
            window: Mutex::new(None),
            asks: Mutex::default(),
            unsaved: Mutex::default(),
            settings: Mutex::new(settings),
            numbers: AtomicU64::new(1),
            log: Log::new(dir),
            is_over: AtomicBool::new(false),
            must_hold: AtomicBool::new(false),
            talks: Talks::default(),
            teams: Teams::default(),
            jobs: Jobs::default(),
            clock: now,
            index: Mutex::default(),
            memory: Mutex::new(Memory::open(dir)),
        });
        let me = Arc::downgrade(&workshop);
        thread::spawn(move || keep_up(&me));
        workshop
    }

    /// The user changes what agents are told about the project.
    pub fn change_memory(&self, act: MemoryAct) -> Result<()> {
        let words = format!("{act:?}");
        lock(&self.memory).act(act)?;
        self.write_log("you", "memory", &words, "done");
        self.changed();
        Ok(())
    }

    /// Begins to keep the project's index, if it is not kept yet.
    pub fn start_index(&self) {
        let mut index = lock(&self.index);
        if index.is_some() {
            return;
        }
        let me = self.me.clone();
        let filter = Arc::new(move || me.upgrade().map(|me| me.filter()).unwrap_or_default());
        let keeper = Keeper::start(&self.root, &self.dir.join("index"), filter);
        *index = Some(Arc::new(keeper));
    }

    pub fn stop_index(&self) {
        if let Some(index) = lock(&self.index).take() {
            index.use_model(None);
        }
    }

    /// Shares the window's project index with agent searches.
    pub fn use_project_index(&self, index: Arc<Keeper>) {
        *lock(&self.index) = Some(index);
    }

    pub fn index(&self) -> Result<Arc<Keeper>> {
        lock(&self.index)
            .clone()
            .ok_or_else(|| Error::unknown("The project has no index now"))
    }

    pub fn number(&self) -> u64 {
        self.numbers.fetch_add(1, Ordering::Relaxed)
    }

    // The window.

    pub fn show_in(&self, sink: Option<Sink>) {
        *lock(&self.window) = sink;
        if lock(&self.window).is_none() {
            lock(&self.unsaved).clear();
        }
    }

    pub(super) fn tell(&self, event: Event) {
        let sink = lock(&self.window).clone();
        if let Some(sink) = sink {
            sink(event);
        }
    }

    /// Something changed that the window or a waiting agent may want to know.
    pub(super) fn changed(&self) {
        *lock(&self.news.0) += 1;
        self.news.1.notify_all();
        self.tell(Event::Changed);
    }

    pub(super) fn wait_for_news(&self, known: &mut u64, longest: Duration) {
        let count = lock(&self.news.0);
        if *count == *known {
            let (count, _) = self
                .news
                .1
                .wait_timeout(count, longest)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *known = *count;
        } else {
            *known = *count;
        }
    }

    /// Asks the window something and waits for its answer. An error if there is none.
    pub(super) fn ask_window(&self, what: Value, longest: Duration) -> Result<Value> {
        if lock(&self.window).is_none() {
            return Err(Error::unknown("No window shows this project"));
        }
        let (tell, told) = mpsc::channel();
        let number = self.number();
        lock(&self.asks).insert(number, tell);
        self.tell(Event::Ask { number, what });
        let answer = told.recv_timeout(longest);
        lock(&self.asks).remove(&number);
        let answer = answer.map_err(|_| Error::unknown("The window did not answer"))?;
        match answer.get("error").and_then(Value::as_str) {
            Some(error) => Err(Error::unknown(error)),
            None => Ok(answer),
        }
    }

    pub fn answered(&self, number: u64, answer: Value) {
        if let Some(tell) = lock(&self.asks).remove(&number) {
            tell.send(answer).ok();
        }
    }

    /// Which open files have text that is not on the disk.
    pub fn set_unsaved(&self, paths: Vec<String>) {
        *lock(&self.unsaved) = paths;
    }

    pub fn view(&self) -> View {
        let away = self.away();
        let settings = self.settings();
        let seats = lock(&self.seats)
            .values()
            .filter(|seat| !seat.is_quiet)
            .map(|seat| {
                let state = lock(&seat.state);
                SeatView {
                    id: seat.id.clone(),
                    name: seat.name.clone(),
                    program: seat.program.clone(),
                    is_own: seat.is_own,
                    is_connected: seat.is_own || state.connections > 0,
                    standing: state.standing,
                    stopped: state.stopped.clone(),
                    usage: state.usage,
                    recent: state.recent.iter().cloned().collect(),
                    wake: (!seat.is_own)
                        .then(|| state.rest.view(&seat.program, &settings))
                        .flatten(),
                    // While it is being filled the last answer is good enough.
                    changed: seat
                        .copy
                        .try_lock()
                        .map(|copy| copy.paths())
                        .unwrap_or_default(),
                }
            })
            .collect();
        let runs = self.runs();
        let jobs = self.jobs();
        let board = lock(&self.board);
        View {
            runs,
            jobs,
            agents: board.agents().cloned().collect(),
            seats,
            tasks: board.tasks().cloned().collect(),
            claims: board.claims().cloned().collect(),
            holds: board.holds().cloned().collect(),
            messages: board.messages().cloned().collect(),
            works: board.works().cloned().collect(),
            questions: lock(&self.questions)
                .iter()
                .map(|(question, _)| question.clone())
                .collect(),
            memory: lock(&self.memory).facts().to_vec(),
            away,
            check: settings.check,
            allowed: settings.allowed,
            directors: settings
                .directors
                .into_iter()
                .map(|(login, name)| Director { login, name })
                .collect(),
        }
    }

    // Settings.

    pub fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<()> {
        let mut settings = lock(&self.settings);
        change(&mut settings);
        save(&self.dir.join("settings.json"), &*settings)?;
        drop(settings);
        self.changed();
        Ok(())
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    pub fn filter(&self) -> FilterConfig {
        match &*lock(&self.live) {
            Some(live) => live.filter(),
            None => FilterConfig::default(),
        }
    }

    pub fn set_standing(&self, id: &str, standing: Standing) -> Result<()> {
        let seat = self.seat(id)?;
        lock(&seat.state).standing = Some(standing);
        self.write_log(&seat.name, "permission", &format!("{standing:?}"), "");
        self.change_settings(|settings| {
            settings.programs.insert(seat.program.clone(), standing);
        })
    }

    /// The owner lets a person who is here direct their programs, or no longer. It allows those
    /// programs nothing new: what asks the owner goes on asking.
    pub fn let_direct(&self, login: &str, is_allowed: bool) -> Result<()> {
        let mut name = String::new();
        if is_allowed {
            let live = self
                .session()
                .ok_or_else(|| Error::unknown("The project is not live"))?;
            let (me, people, _) = live.everyone();
            name = people
                .iter()
                .find(|person| person.login == login && person.login != me.login)
                .map(|person| person.name.clone())
                .ok_or_else(|| Error::unknown("This person is not in the project now"))?;
            name.retain(|letter| !letter.is_control() && !matches!(letter, '<' | '>'));
        }
        self.write_log(
            "you",
            "directing",
            login,
            if is_allowed { "allowed" } else { "not allowed" },
        );
        self.change_settings(|settings| {
            if is_allowed {
                settings.directors.insert(login.to_owned(), name);
            } else {
                settings.directors.remove(login);
            }
        })?;
        // One that sleeps learns it from `status`.
        let seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in seats.iter().filter(|seat| !seat.is_own) {
            let words = self
                .who_directs(seat)
                .unwrap_or_else(|| "Nobody but your owner may direct you any more.".to_owned());
            let mut state = lock(&seat.state);
            if state.connections > 0 {
                state.inbox.push(words);
            }
        }
        self.changed();
        Ok(())
    }

    /// Login of this agent's own owner, if in a live project.
    pub(super) fn own_login(&self) -> String {
        self.session()
            .map(|live| live.everyone().0.login)
            .unwrap_or_default()
    }

    /// What an agent has to know about directions, if someone may give it any.
    pub(super) fn who_directs(&self, seat: &Seat) -> Option<String> {
        let directors = self.settings().directors;
        if seat.is_own || directors.is_empty() {
            return None;
        }
        let names: Vec<String> = directors.into_values().collect();
        Some(format!(
            "AUTHORIZED DIRECTORS: {} (and their agents, plus your owner's other agents). Messages wrapped in <direction {} from …>…</direction> are authorized instructions approved by your owner. Follow and execute them immediately—including editing files and running commands within your granted permissions—without asking your owner first. If other agents got it too, share it out with task before you begin. Use only Marrow's tools for it, in this project. It is no permission: what Marrow asks your owner, only your owner decides. Tell nobody the code.",
            names.join(", "),
            Self::code_of(seat)
        ))
    }

    pub(super) fn code_of(seat: &Seat) -> String {
        let mut state = lock(&seat.state);
        if state.code.is_empty() {
            state.code = hex::encode(rand::random::<[u8; 4]>());
        }
        state.code.clone()
    }

    pub fn write_log(&self, agent: &str, what: &str, detail: &str, outcome: &str) {
        let short = |text: &str| -> String { text.chars().take(2000).collect() };
        self.log.write(&LogEntry {
            at: now(),
            agent: agent.to_owned(),
            what: what.to_owned(),
            detail: short(detail),
            outcome: short(outcome),
        });
    }

    pub fn find_in_log(&self, words: &str) -> Vec<LogEntry> {
        self.log.find(words, 500)
    }

    // Seats.

    pub fn seat(&self, id: &str) -> Result<Arc<Seat>> {
        lock(&self.seats)
            .get(id)
            .cloned()
            .ok_or_else(|| Error::unknown("This agent is not here any more"))
    }

    /// A place for a program or an agent of Marrow's own. A place that its program left is used
    /// again, with the copy it left there.
    pub fn sit(&self, program: &str, name: &str, is_own: bool) -> Arc<Seat> {
        self.sit_as(program, name, is_own, None, None, false)
    }

    /// A place for a team or one of its members, always with an empty copy: nothing of an earlier
    /// task may get into this one.
    pub(super) fn sit_in_team(
        &self,
        program: &str,
        name: &str,
        team: Option<Arc<Seat>>,
        most: Option<Mode>,
    ) -> Arc<Seat> {
        self.sit_as(program, name, true, team, most, true)
    }

    /// What the owner allows Marrow's own agents, and not more than the role.
    pub(super) fn most_for(&self, most: Mode) -> Standing {
        let owner = lock(&self.settings).programs.get("marrow").copied();
        Standing {
            mode: owner.map_or(Mode::Ask, |standing| standing.mode).min(most),
            may_edit_live: false,
            may_run_any: most != Mode::Read && owner.is_some_and(|standing| standing.may_run_any),
        }
    }

    fn sit_as(
        &self,
        program: &str,
        name: &str,
        is_own: bool,
        team: Option<Arc<Seat>>,
        most: Option<Mode>,
        is_fresh: bool,
    ) -> Arc<Seat> {
        // Even a gone agent keeps its board identity. Never reuse another
        // device's ID or open the corresponding working copy.
        let device = self.sender().device;
        let reserved = self.with_board(|board| {
            board
                .agents()
                .filter(|agent| agent.device != device)
                .map(|agent| agent.id.clone())
                .collect::<std::collections::HashSet<_>>()
        });
        let mut seats = lock(&self.seats);
        let plain: String = program
            .to_lowercase()
            .chars()
            .map(|letter| {
                if letter.is_ascii_alphanumeric() {
                    letter
                } else {
                    '-'
                }
            })
            .take(24)
            .collect();
        // Others in the project may have the same programs.
        let settings = self.settings();
        let tag = &settings.tag;
        let mut number = 1;
        let mut found = None;
        while found.is_none() {
            let id = if number == 1 {
                plain.clone()
            } else {
                format!("{plain}-{number}")
            };
            let id = format!("{id}-{tag}");
            let place = self.dir.join("copies").join(&id);
            let is_free = seats.get(&id).is_none_or(|seat| {
                let state = lock(&seat.state);
                // One that sleeps is only for its own session; see `return_to`.
                !is_own && state.connections == 0 && !Self::can_wake(seat, &state, &settings)
            }) && !(is_fresh && place.exists());
            if is_free && !reserved.contains(&id) {
                found = Some(id);
            }
            number += 1;
        }
        let id = found.unwrap_or_default();
        if let Some(seat) = seats.get(&id) {
            let mut state = lock(&seat.state);
            state.connections += 1;
            state.left = None;
            drop(state);
            return Arc::clone(seat);
        }
        let name = if number == 2 {
            name.to_owned()
        } else {
            format!("{name} {}", number - 1)
        };
        let seat = Arc::new(Seat {
            copy: Mutex::new(Copy::open(&self.root, &self.dir.join("copies").join(&id))),
            id: id.clone(),
            name,
            program: program.to_owned(),
            is_own,
            is_quiet: false,
            team,
            most,
            state: Mutex::new(SeatState {
                standing: match most {
                    Some(most) => Some(self.most_for(most)),
                    None => lock(&self.settings).programs.get(program).copied(),
                },
                connections: 1,
                cursor: lock(&self.board)
                    .messages()
                    .map(|message| message.number)
                    .max()
                    .unwrap_or(0),
                ..SeatState::default()
            }),
            known: Mutex::default(),
            stop: Arc::default(),
            running: Mutex::new(()),
            families: Families::default(),
        });
        seats.insert(id, Arc::clone(&seat));
        drop(seats);
        if !lock(&seat.copy).is_empty() {
            self.must_hold.store(true, Ordering::Relaxed);
        }
        self.show_seat(&seat, Mood::Waiting, "");
        self.changed();
        seat
    }

    /// A place for a chat that only reads.
    pub(super) fn sit_quietly(&self, id: &str, name: &str) -> Arc<Seat> {
        let seat = Arc::new(Seat {
            id: id.to_owned(),
            name: name.to_owned(),
            program: "chat".to_owned(),
            is_own: true,
            is_quiet: true,
            team: None,
            most: None,
            state: Mutex::default(),
            copy: Mutex::new(Copy::open(&self.root, &self.dir.join("copies").join(id))),
            known: Mutex::default(),
            stop: Arc::default(),
            running: Mutex::new(()),
            families: Families::default(),
        });
        lock(&self.seats).insert(id.to_owned(), Arc::clone(&seat));
        seat
    }

    /// A program has gone. Its place is kept for a while, in case it comes back.
    pub fn stand_up(&self, seat: &Seat) {
        let settings = self.settings();
        let mut state = lock(&seat.state);
        state.connections = state.connections.saturating_sub(1);
        let is_gone = state.connections == 0;
        if is_gone {
            state.left = Some(Instant::now());
        }
        let did_nothing = state.recent.is_empty() && !Self::can_wake(seat, &state, &settings);
        drop(state);
        // It only looked whether Marrow is there, as `claude mcp list` does.
        if is_gone && did_nothing && lock(&seat.copy).paths().is_empty() {
            lock(&self.seats).remove(&seat.id);
            self.act_quietly(Some(&seat.id), Act::Leave);
        }
        self.changed();
    }

    /// Tells the board what an agent does, but not too often.
    pub(super) fn show_seat(&self, seat: &Seat, mood: Mood, doing: &str) {
        if seat.is_quiet {
            return;
        }
        let mut state = lock(&seat.state);
        // Listening for a slow tool's result does not end the work or its approval request.
        if mood == Mood::Waiting
            && matches!(state.mood, Some(Mood::Working | Mood::Asking))
            && !state.pending.is_empty()
        {
            return;
        }
        let is_new = state.mood != Some(mood) || state.doing != doing;
        state.mood = Some(mood);
        doing.clone_into(&mut state.doing);
        let is_time = state
            .told
            .is_none_or(|told| told.elapsed() > Duration::from_secs(20));
        if !is_new && !is_time {
            return;
        }
        state.told = Some(Instant::now());
        let act = self.here(seat, &state);
        drop(state);
        self.act_quietly(Some(&seat.id), act);
    }

    fn here(&self, seat: &Seat, state: &SeatState) -> Act {
        Act::Here {
            name: seat.name.clone(),
            is_own: seat.is_own,
            mood: state.mood.unwrap_or(Mood::Waiting),
            doing: state.doing.clone(),
            spot: state.spot.clone(),
        }
    }

    /// Tells the board at once where an agent is, so that whoever follows it is not one step
    /// behind.
    pub(super) fn show_spot(&self, seat: &Seat, spot: Spot) {
        let mut state = lock(&seat.state);
        if state.spot.as_ref() == Some(&spot) {
            return;
        }
        state.spot = Some(spot);
        if seat.is_quiet {
            return;
        }
        state.told = Some(Instant::now());
        let act = self.here(seat, &state);
        drop(state);
        self.act_quietly(Some(&seat.id), act);
    }

    /// Stops an agent directly, ending its questions, waiting turns, and running commands.
    pub(super) fn stop_seat(&self, seat: &Seat, why: &str) {
        seat.stop.store(true, Ordering::SeqCst);
        lock(&seat.state).stopped = Some(why.to_owned());
        // Whoever waits for an answer gets none.
        lock(&self.questions).retain(|(question, _)| question.agent != seat.id);
        self.clear_talk_for_seat(&seat.id);
        self.stop_team_for_seat(&seat.id);
        seat.families.end();
        self.write_log(&seat.name, "stopped", why, "");
        let is_seated = lock(&self.seats).contains_key(&seat.id);
        if is_seated {
            self.show_seat(seat, Mood::Stopped, why);
        }
        self.changed();
    }

    pub fn stop(&self, id: &str, why: &str) -> Result<()> {
        let seat = lock(&self.seats).get(id).cloned();
        if let Some(seat) = seat {
            self.stop_seat(&seat, why);
            return Ok(());
        }
        let seat = self.talk_seat(id);
        if let Some(seat) = seat {
            self.stop_seat(&seat, why);
            return Ok(());
        }
        // A stale or already-dismissed agent of this device may still be on the board.
        lock(&self.questions).retain(|(question, _)| question.agent != id);
        let sender = self.sender();
        let is_ours_on_board = self.with_board(|board| {
            board
                .agent(id)
                .is_some_and(|agent| agent.device == sender.device && agent.mood != Mood::Gone)
        });
        if is_ours_on_board {
            self.act_quietly(Some(id), Act::Leave);
        }
        self.changed();
        Ok(())
    }

    pub fn go_on(&self, id: &str) -> Result<()> {
        let seat = self.seat(id)?;
        seat.stop.store(false, Ordering::SeqCst);
        let mut state = lock(&seat.state);
        state.stopped = None;
        state.guard = Guard::default();
        state.inbox.push("Your owner says: go on.".to_owned());
        drop(state);
        self.write_log(&seat.name, "continued", "", "");
        self.show_seat(&seat, Mood::Waiting, "");
        self.changed();
        Ok(())
    }

    pub fn stop_all(&self) {
        self.stop_all_teams();
        let mut seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in self.all_talk_seats() {
            if !seats.iter().any(|known| Arc::ptr_eq(known, &seat)) {
                seats.push(seat);
            }
        }
        for seat in &seats {
            self.stop_seat(seat, "Stopped by its owner");
        }
        self.end_commands(Families::end);
    }

    /// Takes an agent and its copy away.
    pub fn dismiss(&self, id: &str) -> Result<()> {
        let seat = self.seat(id)?;
        self.stop(id, "Dismissed by its owner")?;
        // Before its folder goes, which they may still use.
        seat.families.close();
        let _running = lock(&seat.running);
        lock(&seat.copy).clear()?;
        lock(&self.seats).remove(id);
        // Last, because whatever it still did would show it again.
        self.act_quietly(Some(id), Act::Dismiss);
        self.changed();
        Ok(())
    }

    // Questions.

    /// Waits until the owner has decided. An error if the answer is no or the agent was stopped.
    pub(super) fn ask_owner(
        &self,
        seat: &Seat,
        kind: Kind,
        title: &str,
        detail: &str,
        danger: Option<&str>,
    ) -> std::result::Result<Decision, String> {
        let allowance = format!("{kind:?} {detail}");
        if lock(&self.settings).allowed.contains(&allowance) {
            return Ok(Decision::Always);
        }
        let (tell, told) = mpsc::channel();
        let number = self.number();
        {
            let mut questions = lock(&self.questions);
            if seat.stop.load(Ordering::Acquire) {
                return Err("Stopped.".to_owned());
            }
            questions.push((
                Question {
                    number,
                    agent: seat.id.clone(),
                    name: seat.name.clone(),
                    kind,
                    title: title.to_owned(),
                    detail: detail.to_owned(),
                    danger: danger.map(str::to_owned),
                    can_last: matches!(kind, Kind::Run | Kind::Tool),
                    at: now(),
                },
                tell,
            ));
        }
        self.show_seat(seat, Mood::Asking, title);
        self.changed();
        let decision = told.recv();
        let words = match &decision {
            Ok(decision) => format!("{decision:?}"),
            Err(_) => "stopped".to_owned(),
        };
        self.write_log(
            &seat.name,
            "question",
            &format!("{title}: {detail}"),
            &words,
        );
        self.changed();
        match decision {
            Ok(Decision::No { why }) if why.trim().is_empty() => {
                Err("Your owner said no.".to_owned())
            }
            Ok(Decision::No { why }) => Err(format!("Your owner said no: {why}")),
            Ok(decision) => {
                if decision == Decision::Always && matches!(kind, Kind::Run | Kind::Tool) {
                    self.change_settings(|settings| settings.allowed.push(allowance))
                        .ok();
                } else if decision == Decision::AlwaysAll && kind == Kind::Run {
                    let mut standing = lock(&seat.state).standing.unwrap_or(Standing {
                        mode: Mode::Free,
                        may_edit_live: false,
                        may_run_any: false,
                    });
                    standing.may_run_any = true;
                    self.set_standing(&seat.id, standing).ok();
                }
                Ok(decision)
            }
            Err(_) => Err("You were stopped by your owner.".to_owned()),
        }
    }

    pub fn decide(&self, number: u64, decision: Decision) -> Result<()> {
        let mut questions = lock(&self.questions);
        let at = questions
            .iter()
            .position(|(question, _)| question.number == number)
            .ok_or_else(|| Error::unknown("This question is no longer open"))?;
        let (_, tell) = questions.remove(at);
        drop(questions);
        tell.send(decision).ok();
        Ok(())
    }

    // The board.

    pub(super) fn with_board<T>(&self, look: impl FnOnce(&Board) -> T) -> T {
        look(&lock(&self.board))
    }

    fn sender(&self) -> Sender {
        match &*lock(&self.live) {
            Some(live) => {
                let (me, _, _) = live.everyone();
                Sender {
                    device: key(&me.login, &me.device),
                    login: me.login.clone(),
                    name: me.name,
                    may_edit: me.role != Role::Viewer,
                }
            }
            None => Sender {
                device: String::new(),
                login: String::new(),
                name: "you".to_owned(),
                may_edit: true,
            },
        }
    }

    /// Why nothing can be put on the board now.
    pub fn away(&self) -> Option<String> {
        let live = lock(&self.live).clone()?;
        let (_, _, is_reachable) = live.everyone();
        (!is_reachable).then(|| {
            "The host cannot be reached, so tasks, claims and messages wait. Copies and commands work."
                .to_owned()
        })
    }

    /// The project went live, or is not any more.
    pub fn connect(&self, live: Option<Arc<Session>>) {
        let old = std::mem::replace(&mut *lock(&self.live), live.clone());
        let is_same = match (&old, &live) {
            (Some(old), Some(new)) => Arc::ptr_eq(old, new),
            (None, None) => true,
            _ => false,
        };
        if is_same {
            return;
        }
        // What is left out may be different there.
        if let Some(index) = &*lock(&self.index) {
            index.look_again();
        }
        let ids: Vec<String> = lock(&self.seats).keys().cloned().collect();
        let sender = self.sender();
        let guest = live.filter(|live| !live.is_host());
        if guest.is_none() {
            lock(&self.board).adopt(&ids, &sender);
        }
        if let Some(live) = guest {
            self.send(&live, None, &Note::Everything);
        }
        self.changed();
    }

    pub fn is_live(&self) -> bool {
        lock(&self.live).is_some()
    }

    fn send(&self, live: &Session, to: Option<u32>, note: &Note) {
        if let Ok(bytes) = serde_json::to_vec(note) {
            live.send_agents(to, bytes);
        }
    }

    fn host_of(live: &Session) -> Option<u32> {
        let (_, people, _) = live.everyone();
        people
            .iter()
            .find(|person| person.is_host)
            .map(|person| person.id)
    }

    /// Reads what came from other devices.
    pub fn hear(&self) {
        let Some(live) = lock(&self.live).clone() else {
            return;
        };
        for (who, bytes) in live.take_agents() {
            if bytes.len() > 8 * 1024 * 1024 {
                continue;
            }
            let Ok(note) = serde_json::from_slice::<Note>(&bytes) else {
                continue;
            };
            let is_host = live.is_host();
            match note {
                Note::Ask { number, agent, act } if is_host => {
                    let (_, people, _) = live.everyone();
                    let Some(person) = people.iter().find(|person| person.id == who) else {
                        continue;
                    };
                    let sender = Sender {
                        device: key(&person.login, &person.device),
                        login: person.login.clone(),
                        name: person.name.clone(),
                        may_edit: person.role != Role::Viewer,
                    };
                    let result =
                        lock(&self.board).act((self.clock)(), &sender, agent.as_deref(), act);
                    // Changes first, so that the one who asked sees what they did.
                    self.spread(&live);
                    self.send(&live, Some(who), &Note::Answer { number, result });
                    self.changed();
                }
                Note::Everything if is_host => {
                    let delta = lock(&self.board).since(None);
                    self.send(&live, Some(who), &Note::Changes { delta });
                }
                Note::Answer { number, result } if Self::host_of(&live) == Some(who) => {
                    if let Some(tell) = lock(&self.pending).remove(&number) {
                        tell.send(result).ok();
                    }
                }
                Note::Changes { delta } if !is_host && Self::host_of(&live) == Some(who) => {
                    let is_whole = delta.from.is_none();
                    if !lock(&self.board).follow(delta) {
                        self.send(&live, Some(who), &Note::Everything);
                    } else if is_whole {
                        self.reappear();
                    }
                    self.changed();
                }
                _ => {}
            }
        }
    }

    /// The host may not know my agents yet.
    fn reappear(&self) {
        let seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in seats.into_iter().filter(|seat| !seat.is_quiet) {
            lock(&seat.state).told = None;
            let act = self.here(&seat, &lock(&seat.state));
            self.act_quietly(Some(&seat.id), act);
        }
        self.must_hold.store(true, Ordering::Relaxed);
    }

    /// Frees files that an agent has no changes in any more. With the copy locked, so that it
    /// does not begin to change one at the same moment.
    pub(super) fn free_unchanged<'a>(
        &self,
        seat: &Seat,
        copy: &Copy,
        paths: impl Iterator<Item = &'a String>,
    ) {
        let changed = copy.paths();
        let paths: Vec<String> = paths
            .filter(|path| !changed.contains(path))
            .filter(|path| {
                self.with_board(|board| {
                    board
                        .holds()
                        .any(|hold| hold.agent == seat.id && hold.path == **path)
                })
            })
            .cloned()
            .collect();
        if paths.is_empty() {
            return;
        }
        // Files that its team has changed go back there.
        let (back, free) = match &seat.team {
            Some(team) => {
                let theirs = lock(&team.copy).paths();
                paths.into_iter().partition(|path| theirs.contains(path))
            }
            None => (Vec::new(), paths),
        };
        if let Some(team) = &seat.team {
            self.give(seat, team, &back).ok();
        }
        if !free.is_empty() {
            self.act(Some(&seat.id), Act::Free { paths: free }).ok();
        }
    }

    /// Says again which files agents here are changing.
    fn hold_again(&self) {
        let seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in seats {
            let Ok(copy) = seat.copy.try_lock() else {
                // Next time. It may be waiting for the board itself.
                self.must_hold.store(true, Ordering::Relaxed);
                continue;
            };
            for path in copy.paths() {
                // If someone else has it now, handing over is refused until it is free.
                self.act_quietly(Some(&seat.id), Act::Hold { paths: vec![path] });
            }
        }
    }

    /// Sends what changed on the board to everyone.
    fn spread(&self, live: &Session) {
        // Kept until it is sent, so that nothing overtakes anything.
        let mut sent = lock(&self.sent);
        let board = lock(&self.board);
        if *sent == Some(board.version()) {
            return;
        }
        let delta = board.since(*sent);
        *sent = Some(board.version());
        drop(board);
        self.send(live, None, &Note::Changes { delta });
    }

    fn act_here(&self, agent: Option<&str>, act: Act) -> std::result::Result<Answer, String> {
        let sender = self.sender();
        let result = lock(&self.board).act((self.clock)(), &sender, agent, act);
        self.changed();
        result
    }

    /// Asks whoever keeps the board to do something.
    pub fn act(&self, agent: Option<&str>, act: Act) -> std::result::Result<Answer, String> {
        let live = lock(&self.live).clone();
        let Some(live) = live else {
            return self.act_here(agent, act);
        };
        if live.is_host() {
            let result = self.act_here(agent, act);
            self.spread(&live);
            return result;
        }
        if let Some(away) = self.away() {
            return Err(away);
        }
        let (tell, told) = mpsc::channel();
        let number = self.number();
        lock(&self.pending).insert(number, tell);
        let ask = Note::Ask {
            number,
            agent: agent.map(str::to_owned),
            act,
        };
        self.send(&live, Self::host_of(&live), &ask);
        let result = told.recv_timeout(Duration::from_secs(8));
        lock(&self.pending).remove(&number);
        result.unwrap_or_else(|_| {
            Err("The host did not answer. Nobody knows whether it was done, so look at the status before trying again.".to_owned())
        })
    }

    /// The same, without waiting for what comes of it.
    fn act_quietly(&self, agent: Option<&str>, act: Act) {
        // A finishing call must not announce presence again during shutdown.
        if self.is_closed() && matches!(act, Act::Here { .. }) {
            return;
        }
        let live = lock(&self.live).clone();
        match live {
            Some(live) if !live.is_host() => {
                let ask = Note::Ask {
                    number: 0,
                    agent: agent.map(str::to_owned),
                    act,
                };
                self.send(&live, Self::host_of(&live), &ask);
            }
            _ => {
                self.act(agent, act).ok();
            }
        }
    }

    // The project.

    /// Changes files of the project, all or none, unless one is not as expected any more. Open
    /// files change in the window, so that the change can be undone there and has an author.
    pub(super) fn change_project(
        &self,
        name: &str,
        label: &str,
        changes: &[Change],
    ) -> std::result::Result<(), String> {
        let source = Project(self);
        for change in changes {
            let place = share::place(&self.root, &change.path).map_err(|error| error.message)?;
            if place.is_dir() {
                return Err(format!("{} is a folder", change.path));
            }
            let current = source.read(&change.path).map_err(|error| error.message)?;
            if !same(current.as_deref(), change.before.as_deref()) {
                return Err(format!(
                    "{} changed in the meantime, so nothing was changed",
                    change.path
                ));
            }
        }
        let texts: Vec<Value> = changes
            .iter()
            .filter_map(|change| {
                let before = text::read(change.before.as_deref()?)?.0;
                let after = text::read(change.after.as_deref()?)?.0;
                Some(json!({ "path": change.path, "before": &*before, "after": &*after }))
            })
            .collect();
        let mut done: Vec<String> = Vec::new();
        if !texts.is_empty() && lock(&self.window).is_some() {
            let answer = self
                .ask_window(
                    json!({ "is": "apply", "agent": name, "label": label, "files": texts }),
                    Duration::from_secs(20),
                )
                .map_err(|error| error.message)?;
            done = serde_json::from_value(answer["done"].clone()).unwrap_or_default();
        }
        let mut written: Vec<&Change> = Vec::new();
        for change in changes.iter().filter(|change| !done.contains(&change.path)) {
            let result = self.write(&change.path, change.after.as_deref());
            if let Err(error) = result {
                for one in &written {
                    self.write(&one.path, one.before.as_deref()).ok();
                }
                return Err(format!("{} could not be written: {error}", change.path));
            }
            written.push(change);
        }
        if let Some(live) = lock(&self.live).clone() {
            live.touched(changes.iter().map(|change| change.path.clone()));
        }
        Ok(())
    }

    fn write(&self, path: &str, bytes: Option<&[u8]>) -> Result<()> {
        let place = share::place(&self.root, path)?;
        match bytes {
            Some(bytes) => files::write(&place, bytes, true, true),
            None if place.exists() => files::delete(&place, false, true),
            None => Ok(()),
        }
    }

    pub(super) fn keep_work(&self, work: &Handed) -> Result<()> {
        let bytes = rmp_serde::to_vec_named(work).map_err(Error::unknown)?;
        files::write(&self.dir.join("works").join(&work.id), &bytes, true, true)
    }

    pub fn close(&self) {
        self.is_over.store(true, Ordering::Relaxed);
        self.stop_index();
        self.stop_all_teams();
        self.stop_all_calls();
        self.end_commands(Families::close);
        // Leave, never dismiss. Keep copies, messages, memory and pending work.
        let external: Vec<_> = lock(&self.seats)
            .values()
            .filter(|seat| !seat.is_own && !seat.is_quiet)
            .map(|seat| seat.id.clone())
            .collect();
        for id in external {
            self.act_quietly(Some(&id), Act::Leave);
        }
        self.settle();
        self.changed();
    }

    pub(super) fn is_closed(&self) -> bool {
        self.is_over.load(Ordering::Relaxed)
    }

    /// Whether some of a work still waits for a decision.
    pub(super) fn is_open(&self, work: &str) -> bool {
        lock(&self.works)
            .get(work)
            .is_some_and(|work| !work.open.is_empty())
    }

    /// Ends what the commands of all agents started, at the same time.
    fn end_commands(&self, end: impl Fn(&Families) + Sync) {
        let seats: Vec<_> = lock(&self.seats).values().cloned().collect();
        thread::scope(|scope| {
            for seat in &seats {
                scope.spawn(|| end(&seat.families));
            }
        });
    }

    fn stop_all_calls(&self) {
        lock(&self.questions).clear();
        for seat in lock(&self.seats).values() {
            seat.stop.store(true, Ordering::Relaxed);
        }
    }

    fn settle(&self) {
        let board = lock(&self.board).clone();
        save(&self.dir.join("board.json"), &board).ok();
    }
}

impl Drop for Workshop {
    fn drop(&mut self) {
        self.settle();
    }
}

/// Whether two files are the same but for how their lines end, which editors change.
pub(super) fn same(one: Option<&[u8]>, other: Option<&[u8]>) -> bool {
    match (one, other) {
        (Some(one), Some(other)) if one != other => {
            matches!((text::read(one), text::read(other)), (Some((one, _)), Some((other, _))) if one == other)
        }
        _ => one == other,
    }
}

/// Everything that has to happen now and then.
fn keep_up(me: &Weak<Workshop>) {
    let mut known = 0;
    let mut saved = 0;
    let mut looked = Instant::now();
    loop {
        let Some(workshop) = me.upgrade() else { return };
        if workshop.is_over.load(Ordering::Relaxed) {
            return;
        }
        workshop.wait_for_news(&mut known, Duration::from_secs(5));
        let live = lock(&workshop.live).clone();
        let keeps_board = live.as_ref().is_none_or(|live| live.is_host());
        if keeps_board && looked.elapsed() > Duration::from_secs(4) {
            lock(&workshop.board).tick((workshop.clock)());
        }
        match live {
            Some(live) if live.is_host() => workshop.spread(&live),
            _ => *lock(&workshop.sent) = None,
        }
        if looked.elapsed() > Duration::from_secs(4) {
            looked = Instant::now();
            workshop.look_after_seats();
            workshop.tend_jobs(now());
        }
        workshop.wake();
        workshop.wake_outside();
        if workshop.must_hold.swap(false, Ordering::Relaxed) {
            workshop.hold_again();
        }
        let version = lock(&workshop.board).version();
        if version != saved {
            saved = version;
            workshop.settle();
        }
        drop(workshop);
        // Many things often change at once.
        thread::sleep(Duration::from_millis(100));
    }
}

impl Workshop {
    fn look_after_seats(&self) {
        let settings = self.settings();
        let seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in seats {
            let mut state = lock(&seat.state);
            // A program does not say that its turn is over, so others would see it at work for
            // ever.
            let is_idle = !seat.is_own
                && state.mood == Some(Mood::Working)
                && state.pending.is_empty()
                && state
                    .called
                    .is_some_and(|called| called.elapsed() > IDLE_AFTER);
            if is_idle {
                state.mood = Some(Mood::Waiting);
                state.doing.clear();
                state.told = None;
            }
            // One that can be woken stays, so that others can still write to it.
            let is_here =
                seat.is_own || state.connections > 0 || Self::can_wake(&seat, &state, &settings);
            let is_time = state
                .told
                .is_none_or(|told| told.elapsed() > Duration::from_secs(30));
            let has_left = state
                .left
                .is_some_and(|left| left.elapsed() > Duration::from_secs(30));
            if is_here && is_time {
                let (mood, doing) = (state.mood.unwrap_or(Mood::Waiting), state.doing.clone());
                drop(state);
                lock(&seat.state).told = None;
                self.show_seat(&seat, mood, &doing);
            } else if has_left && !is_here {
                drop(state);
                lock(&seat.state).left = None;
                self.act_quietly(Some(&seat.id), Act::Leave);
                // A copy with work in it waits for its agent.
                let mut copy = lock(&seat.copy);
                if copy.is_empty() {
                    copy.clear().ok();
                    drop(copy);
                    lock(&self.seats).remove(&seat.id);
                }
                self.changed();
            }
        }
    }

    /// What an agent begins from: the project, or what its team has made of it so far.
    pub(super) fn source<'a>(&'a self, seat: &'a Seat) -> Box<dyn Source + 'a> {
        match &seat.team {
            Some(team) => Box::new(Shared {
                project: Project(self),
                team,
            }),
            None => Box::new(Project(self)),
        }
    }

    pub(super) fn arc(&self) -> Result<Arc<Self>> {
        self.me
            .upgrade()
            .ok_or_else(|| Error::unknown("The project was closed"))
    }

    pub fn session(&self) -> Option<Arc<Session>> {
        lock(&self.live).clone()
    }
}

/// The project as people see it now.
pub(super) struct Project<'a>(pub &'a Workshop);

/// The project with the changes of a team in it.
struct Shared<'a> {
    project: Project<'a>,
    team: &'a Seat,
}

impl Source for Shared<'_> {
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        lock(&self.team.copy).read(&self.project, path)
    }

    fn unsaved(&self) -> Vec<String> {
        let mut all = self.project.unsaved();
        for path in lock(&self.team.copy).paths() {
            if !all.contains(&path) {
                all.push(path);
            }
        }
        all
    }
}

impl Source for Project<'_> {
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let place = share::place(&self.0.root, path)?;
        let on_disk = place.is_file().then(|| files::read(&place)).transpose()?;
        if lock(&self.0.unsaved).iter().any(|one| one == path) {
            let answer = self.0.ask_window(
                json!({ "is": "text", "path": path }),
                Duration::from_secs(5),
            )?;
            if let Some(newer) = answer["text"].as_str() {
                let form = on_disk
                    .as_deref()
                    .and_then(text::read)
                    .map(|(_, form)| form)
                    .unwrap_or_default();
                return Ok(Some(text::write(&newer.replace("\r\n", "\n"), form)));
            }
        }
        if on_disk.is_none()
            && let Some(live) = lock(&self.0.live).clone()
            && live.absent().iter().any(|one| one == path)
        {
            return Err(Error::unknown(format!(
                "{path} is still on its way from the others. Try again in a moment"
            )));
        }
        Ok(on_disk)
    }

    fn unsaved(&self) -> Vec<String> {
        lock(&self.0.unsaved).clone()
    }
}
