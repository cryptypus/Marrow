//! One live project with other people in it: as its host, or as someone who joined.
//!
//! Everyone is connected to the host, who passes on what they do. The host decides who gets in and
//! checks every change; a guest only has to trust it with the project, never with the computer.
//!
//! Locks are always taken in this order: `project`, then `room`.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    net::{IpAddr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_bytes::ByteBuf;

use super::{
    net::{self, Link, lock},
    project::{
        Differences, Job, News, Opened, Outcome, Project, Ready, Shared, Source, is_being_written,
    },
    protocol::{
        About, Frame, GitPlace, Join, Member, Person, Piece, Place, Pointer, Presence, Profile,
        Role, Term, Welcome, is_reasonable, sign,
    },
    server::Live,
    state::{FileId, GROUPS, Stamp},
    store::Resolution,
    terminals::{Sharing, Shell, TerminalView, Terminals},
};
use crate::{
    Error, ErrorCode, Result,
    compiler::CompilerVersionInfo,
    share::{self, FilterConfig, Rules, digest},
    tailscale::PeerIdentity,
    watch::{Watch, WatchEvent},
};

const PING: Duration = Duration::from_secs(2);
/// Without a word for this long, the connection is over, whatever the system says.
const SILENT: Duration = Duration::from_secs(9);
const AWAY: Duration = Duration::from_secs(30);
/// How many files are asked for before the first of them has arrived.
const AT_ONCE: usize = 1024;
const PIECE: usize = 1024 * 1024;

/// Who sees that the project is live.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Audience {
    #[default]
    Everyone,
    /// Only my own devices.
    Own,
    People {
        logins: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostAt {
    pub login: String,
    pub device: String,
    pub address: String,
}

/// What is remembered about a project between two times of being live.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub about: About,
    pub root: PathBuf,
    pub audience: Audience,
    pub is_host: bool,
    pub host_at: Option<HostAt>,
    /// Marrow ended while it was live, so it goes on when the project is opened again.
    pub resume: bool,
    pub role: Role,
    /// Who was let in since it went live. They do not have to ask again after a restart.
    #[serde(default)]
    pub let_in: HashMap<String, Role>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Standing {
    Hosting,
    Connecting,
    /// The host is being asked.
    Waiting,
    Joined,
    /// Working on their own copy until the host is back.
    Away {
        reason: String,
    },
    /// Over. The files stay.
    Ended {
        reason: String,
    },
}

/// Someone who asks to be let in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: u32,
    pub login: String,
    pub name: String,
    pub device: String,
}

struct Asking {
    request: Request,
    answer: mpsc::Sender<Option<Role>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// All files of the project that are known so far.
    pub files: usize,
    /// Those that are not on this computer yet.
    pub missing: usize,
    /// Those that are here, and still have to be put into the folder.
    pub unwritten: usize,
    /// Files of the host's folder that were not read yet.
    pub unread: usize,
    /// Whether more files may still turn up.
    pub is_listing: bool,
}

/// Everything a window shows about a live project.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    pub is_host: bool,
    pub standing: Standing,
    pub me: Person,
    pub people: Vec<Person>,
    pub members: Vec<Member>,
    pub requests: Vec<Request>,
    pub audience: Audience,
    pub filter: FilterConfig,
    pub progress: Progress,
    /// Milliseconds there and back, by person.
    pub delays: Vec<(u32, u64)>,
    /// Everyone has exactly the same files.
    pub is_same: bool,
    pub failures: Vec<(String, String)>,
    pub problem: Option<String>,
    /// Someone asks me to be the host.
    pub offer_from: Option<u32>,
    /// Where the host's folder stands in Git.
    pub git: GitPlace,
    /// The host's compilers.
    pub tools: Vec<CompilerVersionInfo>,
    /// Files in a joined folder that were there before, and that nobody else gets.
    pub alone: usize,
    /// The folder had files, and nothing is written until the user has seen the differences.
    pub is_held: bool,
}

/// Something the windows are told at once.
#[derive(Debug, Clone, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "signal"
)]
pub enum Signal {
    /// The list of servers is different.
    Servers,
    /// Read the [`View`] again.
    Changed {
        id: String,
    },
    /// Files appeared, moved or went.
    Files {
        id: String,
    },
    Text {
        id: String,
        file: String,
        version: String,
        update: String,
        by: String,
    },
    /// Open the file again: another version of it is shown now, or it has arrived.
    Reload {
        id: String,
        file: String,
        path: Option<String>,
    },
    Moved {
        id: String,
        from: String,
        to: String,
    },
    Removed {
        id: String,
        path: String,
        by: String,
    },
    Resolved {
        id: String,
        entry: Resolution,
    },
    Presence {
        id: String,
        who: u32,
        presence: Option<Presence>,
    },
    Pointer {
        id: String,
        who: u32,
        pointer: Option<Pointer>,
    },
    Invite {
        id: String,
        from: u32,
        place: Place,
        at: Option<String>,
    },
    Terminals {
        id: String,
    },
    Output {
        id: String,
        terminal: String,
        /// Begins again with a whole screen of this size.
        size: Option<(u16, u16)>,
        bytes: String,
    },
    TypingRequest {
        id: String,
        terminal: String,
        from: u32,
    },
    /// Someone else pressed Enter in my terminal.
    Ran {
        id: String,
        terminal: String,
        who: u32,
        /// Their agent, if it was not they themself.
        agent: Option<String>,
    },
    /// Something to say once, such as why a change was not let in.
    Notice {
        id: String,
        text: String,
    },
    Agents {
        id: String,
    },
}

impl Signal {
    /// The project it is about, and whether only a window that shows that project needs it.
    pub fn about(&self) -> Option<(&str, bool)> {
        Some(match self {
            Self::Servers => return None,
            Self::Changed { id }
            | Self::Notice { id, .. }
            | Self::Agents { id }
            | Self::Invite { id, .. }
            | Self::TypingRequest { id, .. } => (id, false),
            Self::Files { id }
            | Self::Text { id, .. }
            | Self::Reload { id, .. }
            | Self::Moved { id, .. }
            | Self::Removed { id, .. }
            | Self::Resolved { id, .. }
            | Self::Presence { id, .. }
            | Self::Pointer { id, .. }
            | Self::Terminals { id }
            | Self::Output { id, .. }
            | Self::Ran { id, .. } => (id, true),
        })
    }
}

struct Peer {
    first: Link,
    second: Option<Link>,
    key: [u8; 16],
    /// Tells this connection from an earlier one of the same person.
    number: u64,
    name: Arc<str>,
    login: String,
    device: String,
    role: Role,
    /// Still telling us what they did while they were away.
    is_back: bool,
    delay: Option<u64>,
    pinged: Instant,
    ip: IpAddr,
}

impl Peer {
    fn who(&self) -> String {
        format!("{}@{}", self.login, self.device)
    }

    fn slow(&self) -> &Link {
        match &self.second {
            Some(second) if !second.is_closed() => second,
            _ => &self.first,
        }
    }
}

pub(super) struct Room {
    pub about: About,
    audience: Audience,
    pub me: Person,
    profile: Profile,
    fallback_name: String,
    pub is_host: bool,
    host_at: Option<HostAt>,
    standing: Standing,
    pub people: Vec<Person>,
    away: HashMap<u32, Instant>,
    presence: HashMap<u32, Presence>,
    peers: HashMap<u32, Peer>,
    requests: Vec<Asking>,
    /// Logins let in since the project went live.
    let_in: HashMap<String, Role>,
    refused: HashMap<String, Instant>,
    colors: HashMap<String, u8>,
    asked: HashMap<(FileId, Stamp), (u32, Instant)>,
    lacking: HashSet<(FileId, Stamp, u32)>,
    lacked: Instant,
    parts: HashMap<(FileId, Stamp), Vec<u8>>,
    /// Files someone here waits for.
    wanted: Vec<FileId>,
    is_listing: bool,
    is_same: bool,
    compared: Instant,
    rounds: u32,
    offered: Option<u32>,
    offer_from: Option<u32>,
    git: GitPlace,
    tools: Vec<CompilerVersionInfo>,
    pub terminals: Terminals,
    /// Terminals whose output is being gathered.
    flushing: HashSet<String>,
    pub agents: Vec<(u32, Vec<u8>)>,
}

#[derive(Default)]
struct Work {
    /// The thread that reads and writes has ended.
    is_done: bool,
    touched: BTreeSet<String>,
    /// Those that were changing at the moment they were looked at.
    touched_later: BTreeSet<String>,
    scan: bool,
    more: bool,
    stop: bool,
}

pub struct Session {
    pub id: String,
    pub root: PathBuf,
    dir: PathBuf,
    live: Weak<Live>,
    project: Shared,
    pub(super) room: Mutex<Room>,
    work: Mutex<Work>,
    wake: Condvar,
    /// Ends the wait before the next attempt to connect.
    poke: (Mutex<bool>, Condvar),
    waiting: Mutex<Option<TcpStream>>,
    watch: Mutex<Option<Watch>>,
    numbers: AtomicU64,
    is_over: AtomicBool,
    /// Ends without saving, in tests.
    #[cfg(test)]
    crashes: AtomicBool,
}

fn encode_stamp(at: Stamp) -> String {
    format!("{}.{}", at.count, at.replica)
}

pub fn decode_stamp(text: &str) -> Option<Stamp> {
    let (count, replica) = text.split_once('.')?;
    Some(Stamp {
        count: count.parse().ok()?,
        replica: replica.parse().ok()?,
    })
}

pub fn encode_base64(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

pub fn decode_base64(text: &str) -> Result<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(Error::unknown)
}

/// The text of a file, for a window.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenText {
    pub file: String,
    pub version: String,
    pub state: String,
    pub crlf: bool,
    pub bom: bool,
    pub may_edit: bool,
}

impl Session {
    /// Starts with what is known of the project. Nothing is sent to anyone yet.
    pub(super) fn open(live: &Arc<Live>, card: Card, me: &PeerIdentity) -> Result<Arc<Self>> {
        let dir = live.dir_of(&card.about.project);
        let mut project = Project::open(
            &card.root,
            &dir,
            &me.display_name,
            card.about.filter.clone(),
        )?;
        project.quiet = Duration::from_millis(300);
        project.may_edit = card.is_host || card.role == Role::Editor;
        if !card.is_host {
            if project.state.is_empty() {
                let entries = share::scan(&mut project.rules, "");
                let files = entries.into_iter().filter(|entry| !entry.folder);
                project.adopt(files.map(|entry| entry.path));
            }
            // Anything that changed since is a change made alone.
            project.disconnected("host");
        }
        let id = project.state.replica;
        let person = Person {
            id,
            login: me.login.clone(),
            name: me.display_name.clone(),
            username: String::new(),
            avatar: String::new(),
            device: me.device_name.clone(),
            role: if card.is_host {
                Role::Editor
            } else {
                card.role
            },
            is_host: card.is_host,
            color: 0,
            is_away: false,
        };
        let room = Room {
            about: card.about.clone(),
            audience: card.audience.clone(),
            me: person.clone(),
            profile: Profile::default(),
            fallback_name: me.display_name.clone(),
            is_host: card.is_host,
            host_at: card.host_at.clone(),
            standing: if card.is_host {
                Standing::Hosting
            } else {
                Standing::Connecting
            },
            people: vec![person],
            away: HashMap::new(),
            presence: HashMap::new(),
            peers: HashMap::new(),
            requests: Vec::new(),
            let_in: card.let_in,
            refused: HashMap::new(),
            colors: HashMap::new(),
            asked: HashMap::new(),
            lacking: HashSet::new(),
            lacked: Instant::now(),
            parts: HashMap::new(),
            wanted: Vec::new(),
            is_listing: true,
            is_same: false,
            compared: Instant::now(),
            rounds: 0,
            offered: None,
            offer_from: None,
            git: git_place(&card.root),
            tools: Vec::new(),
            terminals: Terminals::default(),
            flushing: HashSet::new(),
            agents: Vec::new(),
        };
        let session = Arc::new(Self {
            id: card.about.project.clone(),
            root: card.root.clone(),
            dir,
            live: Arc::downgrade(live),
            project: Shared::new(project),
            room: Mutex::new(room),
            work: Mutex::default(),
            wake: Condvar::new(),
            poke: (Mutex::new(false), Condvar::new()),
            waiting: Mutex::default(),
            watch: Mutex::default(),
            numbers: AtomicU64::new(1),
            is_over: AtomicBool::new(false),
            #[cfg(test)]
            crashes: AtomicBool::new(false),
        });
        session.remember(true);
        let worker = Arc::clone(&session);
        thread::Builder::new()
            .name("live project".to_owned())
            .spawn(move || worker.work())?;
        session.watch_folder()?;
        session.rescan();
        if !card.is_host {
            session.keep_joined();
        }
        Ok(session)
    }

    fn watch_folder(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let root = self.root.clone();
        let excludes = [".git/**", "node_modules/**", "**/node_modules/**"].map(str::to_owned);
        let watch = Watch::start(&self.root, true, &excludes, move |event| {
            let Some(session) = weak.upgrade() else {
                return;
            };
            match event {
                WatchEvent::Changes { changes } => {
                    let paths = changes
                        .iter()
                        .filter_map(|change| share::relative(&root, Path::new(&change.path)));
                    lock(&session.work).touched.extend(paths);
                    session.wake.notify_all();
                }
                WatchEvent::Lost { .. } => session.rescan(),
            }
        })?;
        *lock(&self.watch) = Some(watch);
        Ok(())
    }

    /// Compares the whole folder with what is known.
    pub fn rescan(&self) {
        lock(&self.work).scan = true;
        self.wake.notify_all();
    }

    fn nudge(&self) {
        lock(&self.work).more = true;
        self.wake.notify_all();
    }

    fn tell(&self, signal: Signal) {
        if let Some(live) = self.live.upgrade() {
            live.tell(signal);
        }
    }

    pub(super) fn changed(&self) {
        self.tell(Signal::Changed {
            id: self.id.clone(),
        });
    }

    fn notice(&self, text: impl Into<String>) {
        self.tell(Signal::Notice {
            id: self.id.clone(),
            text: text.into(),
        });
    }

    fn remember(&self, resume: bool) {
        let card = {
            let room = lock(&self.room);
            Card {
                about: room.about.clone(),
                root: self.root.clone(),
                audience: room.audience.clone(),
                is_host: room.is_host,
                host_at: room.host_at.clone(),
                resume,
                role: room.me.role,
                let_in: room.let_in.clone(),
            }
        };
        if let Ok(bytes) = serde_json::to_vec_pretty(&card) {
            crate::files::write(&self.dir.join("project.json"), &bytes, true, true).ok();
        }
    }

    pub fn is_host(&self) -> bool {
        lock(&self.room).is_host
    }

    /// Who I am here, everyone who is inside, and whether they can be reached now.
    pub fn everyone(&self) -> (Person, Vec<Person>, bool) {
        let room = lock(&self.room);
        let is_reachable = matches!(room.standing, Standing::Hosting | Standing::Joined);
        (room.me.clone(), room.people.clone(), is_reachable)
    }

    pub fn filter(&self) -> FilterConfig {
        lock(&self.room).about.filter.clone()
    }

    pub fn is_over(&self) -> bool {
        self.is_over.load(Ordering::Relaxed)
    }

    pub fn view(&self) -> View {
        let (progress, failures, problem, alone, is_held) = {
            let project = self.project.now();
            (
                Progress {
                    files: project.state.len(),
                    missing: project.missing_count(),
                    unwritten: project.unwritten_count(),
                    unread: project.unread_count(),
                    is_listing: false,
                },
                project.failures(),
                project.trouble(),
                project.alone(),
                project.is_held,
            )
        };
        let room = lock(&self.room);
        View {
            id: self.id.clone(),
            name: room.about.name.clone(),
            root: self.root.clone(),
            is_host: room.is_host,
            standing: room.standing.clone(),
            me: room.me.clone(),
            people: room.people.clone(),
            members: room.about.members.clone(),
            requests: room
                .requests
                .iter()
                .map(|asking| asking.request.clone())
                .collect(),
            audience: room.audience.clone(),
            filter: room.about.filter.clone(),
            progress: Progress {
                is_listing: room.is_listing,
                ..progress
            },
            delays: room
                .peers
                .iter()
                .filter_map(|(id, peer)| Some((*id, peer.delay?)))
                .collect(),
            is_same: room.is_same,
            failures,
            problem,
            offer_from: room.offer_from,
            git: room.git.clone(),
            tools: room.tools.clone(),
            alone,
            is_held,
        }
    }

    pub fn differences(&self) -> Differences {
        self.project.later().differences()
    }

    /// Goes on with a folder that had files. See [`Project::release_hold`].
    pub fn release_hold(&self, mine: &[String]) -> Result<()> {
        self.within(|project| project.release_hold(mine))?;
        self.changed();
        Ok(())
    }

    /// Tells the others which compilers the host has.
    pub fn set_tools(&self, tools: Vec<CompilerVersionInfo>) {
        let mut room = lock(&self.room);
        if room.is_host {
            room.tools = tools;
        }
    }

    /// Shares also what was in the folder before it joined.
    pub fn share_all(&self) {
        self.project.now().share_all();
        self.rescan();
        self.changed();
    }

    // The disk. One thread does all of it, so nothing here can overtake itself.

    fn work(self: Arc<Self>) {
        let mut wait = Some(Duration::ZERO);
        let mut told = Instant::now();
        let mut last = None;
        let mut is_told = true;
        loop {
            let (touched, scan) = {
                let mut work = lock(&self.work);
                while work.touched.is_empty() && !work.scan && !work.more && !work.stop {
                    let Some(limit) = wait.take() else {
                        work = self
                            .wake
                            .wait(work)
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        continue;
                    };
                    work = self
                        .wake
                        .wait_timeout(work, limit)
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .0;
                    break;
                }
                if work.stop {
                    break;
                }
                work.more = false;
                let later = std::mem::take(&mut work.touched_later);
                work.touched.extend(later);
                (
                    std::mem::take(&mut work.touched),
                    std::mem::take(&mut work.scan),
                )
            };
            if scan {
                self.scan();
                // It said how things were in the middle of it.
                last = None;
            }
            // In small steps, so that typing never waits for a branch switch.
            let (later, touched): (Vec<_>, Vec<_>) = touched
                .into_iter()
                .partition(|path| is_being_written(&self.root.join(path)));
            let waits = !later.is_empty();
            lock(&self.work).touched_later.extend(later);
            for some in touched.chunks(16) {
                let mut project = self.project.later();
                project.touched(some);
                self.spread(&mut project);
            }
            let settle = {
                let mut project = self.project.later();
                let settle = project.settle();
                self.spread(&mut project);
                settle
            };
            let read = self.read_some();
            let wrote = self.write_some();
            self.fetch();
            if self.project.later().should_save() {
                Project::save_or_later(&self.project);
            }
            let (is_unsaved, behind, trouble, counts) = {
                let mut project = self.project.later();
                (
                    project.settle_disk(),
                    project.is_behind(),
                    project.trouble(),
                    (
                        project.missing_count() + project.unwritten_count(),
                        project.unread_count(),
                    ),
                )
            };
            let now = Some((counts, trouble));
            if last != now {
                last = now;
                is_told = false;
            }
            if !is_told && (told.elapsed() > Duration::from_millis(200) || counts == (0, 0)) {
                is_told = true;
                told = Instant::now();
                self.changed();
            }
            wait = if read || wrote {
                Some(Duration::ZERO)
            } else if waits {
                Some(Duration::from_millis(30))
            } else if behind {
                Some(Duration::from_millis(60))
            } else if is_unsaved {
                Some(Duration::from_millis(500))
            } else {
                settle
            };
        }
        #[cfg(test)]
        if self.crashes.load(Ordering::Relaxed) {
            self.project.later().release();
            lock(&self.work).is_done = true;
            self.wake.notify_all();
            return;
        }
        // What was typed last belongs into the files too. More than a moment's work goes on the
        // next time.
        self.project.now().quiet = Duration::ZERO;
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until && self.write_some() {}
        let mut project = self.project.later();
        if let Err(error) = project.close() {
            project.release();
            self.notice(format!("The project could not be saved: {error}"));
        }
        drop(project);
        lock(&self.work).is_done = true;
        self.wake.notify_all();
    }

    /// Waits until everything is in the files and saved.
    pub fn finish(&self) {
        let until = Instant::now() + Duration::from_secs(8);
        let mut work = lock(&self.work);
        while !work.is_done {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            work = self
                .wake
                .wait_timeout(work, left)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }

    fn scan(&self) {
        let mut rules = {
            let project = self.project.later();
            Rules::new(&project.root, project.rules.config.clone())
        };
        let entries = share::scan(&mut rules, "");
        let count = entries.len() as u64;
        self.project.later().rules = rules;
        Project::scanned(&self.project, &entries, |project| self.spread(project));
        self.spread(&mut self.project.later());
        let mut room = lock(&self.room);
        if room.is_host && room.is_listing {
            room.is_listing = false;
            send_all(&room, &Frame::Listed { files: count }, None, false);
        }
        drop(room);
        self.changed();
    }

    /// Finds out what files hold that nobody has looked into yet.
    fn read_some(&self) -> bool {
        let files: Vec<_> = {
            let mut project = self.project.later();
            (0..256).map_while(|_| project.next_unread(None)).collect()
        };
        if files.is_empty() {
            return false;
        }
        let part = files.len().div_ceil(4);
        thread::scope(|scope| {
            for files in files.chunks(part) {
                scope.spawn(move || {
                    for some in files.chunks(16) {
                        let ready: Vec<_> = some
                            .iter()
                            .filter_map(|(id, place)| {
                                let meta = fs::metadata(place).ok()?;
                                let bytes = fs::read(place).ok()?;
                                Some((*id, Ready::new(bytes), share::modified(&meta)))
                            })
                            .collect();
                        let mut project = self.project.later();
                        for (id, ready, modified) in ready {
                            project.read(id, &ready, modified);
                        }
                    }
                });
            }
        });
        self.spread(&mut self.project.later());
        true
    }

    fn write_some(&self) -> bool {
        let wanted = lock(&self.room).wanted.first().copied();
        let mut wrote = false;
        for _ in 0..8 {
            let mut fresh: Vec<Job> = Vec::new();
            let mut other = None;
            {
                let mut project = self.project.later();
                while fresh.len() < 256 {
                    match project.next_job(wanted) {
                        Some(job) if job.is_fresh() => fresh.push(job),
                        job => {
                            other = job;
                            break;
                        }
                    }
                }
            }
            if fresh.is_empty() && other.is_none() {
                break;
            }
            wrote = true;
            let part = fresh.len().div_ceil(8).max(8);
            let outcomes: Vec<Outcome> = thread::scope(|scope| {
                let running: Vec<_> = fresh
                    .chunks(part)
                    .map(|jobs| {
                        scope.spawn(|| {
                            let mut checked = HashSet::new();
                            let run = |job: &Job| job.run_fresh(&mut checked);
                            jobs.iter().map(run).collect::<Vec<_>>()
                        })
                    })
                    .collect();
                running
                    .into_iter()
                    .flat_map(|thread| thread.join().unwrap_or_default())
                    .collect()
            });
            if outcomes.len() != fresh.len() {
                break;
            }
            let other = other.map(|job| {
                let outcome = job.run();
                (job, outcome)
            });
            let mut done = fresh.into_iter().zip(outcomes).chain(other).peekable();
            while done.peek().is_some() {
                let mut project = self.project.later();
                for (job, outcome) in done.by_ref().take(32) {
                    project.finish(job, outcome);
                }
                self.spread(&mut project);
            }
        }
        wrote
    }

    // Telling others.

    /// Sends what was changed here, and tells the windows what is new.
    fn spread(&self, project: &mut Project) {
        let deltas = project.take_outgoing();
        let news = project.take_news();
        if !deltas.is_empty() {
            let mut room = lock(&self.room);
            room.is_same = false;
            let (notes, changes): (Vec<_>, Vec<_>) = deltas
                .into_iter()
                .partition(super::state::Delta::is_only_description);
            let now = changes.len() < 50;
            send_changes(&room, &changes, None, now);
            send_changes(&room, &notes, None, false);
        }
        for item in news {
            self.tell_news(project, item);
        }
    }

    fn tell_news(&self, project: &Project, item: News) {
        let id = self.id.clone();
        self.tell(match item {
            News::Text {
                file,
                version,
                update,
                by,
            } => Signal::Text {
                id,
                file: file.to_string(),
                version: encode_stamp(version),
                update: encode_base64(&update),
                by: by.to_string(),
            },
            News::Reload(file) => Signal::Reload {
                id,
                file: file.to_string(),
                path: project.path_of(file),
            },
            News::Moved { from, to } => Signal::Moved { id, from, to },
            News::Removed { path, by } => Signal::Removed {
                id,
                path,
                by: by.to_string(),
            },
            News::Listing => Signal::Files { id },
            News::Resolved(entry) => Signal::Resolved { id, entry: *entry },
        });
    }

    /// Asks for files that are not here yet, those someone waits for first.
    fn fetch(&self) {
        let project = self.project.later();
        if project.missing_count() == 0 {
            return;
        }
        let mut room = lock(&self.room);
        if room.peers.is_empty() {
            return;
        }
        let room = &mut *room;
        let choose = |room: &Room, id: FileId, at: Stamp| -> Option<u32> {
            // Whoever made a version has it. Otherwise the host, or anyone.
            let mut able = room
                .peers
                .keys()
                .filter(|peer| !room.lacking.contains(&(id, at, **peer)));
            if room.peers.contains_key(&at.replica) && !room.lacking.contains(&(id, at, at.replica))
            {
                return Some(at.replica);
            }
            able.next().copied()
        };
        let mut batches: HashMap<(u32, bool), Vec<(FileId, Stamp)>> = HashMap::new();
        let wanted: HashSet<FileId> = room.wanted.iter().copied().collect();
        let first: Vec<_> = if wanted.is_empty() {
            Vec::new()
        } else {
            project
                .missing()
                .filter(|(id, _)| wanted.contains(id))
                .collect()
        };
        let mut left = AT_ONCE.saturating_sub(room.asked.len());
        let is_urgent = first.len();
        for (index, item) in first.into_iter().chain(project.missing()).enumerate() {
            let urgent = index < is_urgent;
            if left == 0 && !urgent {
                break;
            }
            if room.asked.contains_key(&item) {
                continue;
            }
            if let Some(peer) = choose(room, item.0, item.1) {
                room.asked.insert(item, (peer, Instant::now()));
                batches.entry((peer, urgent)).or_default().push(item);
                left = left.saturating_sub(1);
            }
        }
        for ((peer, urgent), items) in batches {
            if let Some(peer) = room.peers.get(&peer) {
                for some in items.chunks(64) {
                    let frame = Frame::Fetch(some.to_vec());
                    if urgent {
                        peer.first.send(&frame);
                    } else {
                        peer.slow().send(&frame);
                    }
                }
            }
        }
    }

    /// Answers with the bytes that were asked for.
    fn serve(&self, items: Vec<(FileId, Stamp)>, link: &Link) {
        let mut pieces = Vec::new();
        let mut size = 0;
        let mut lacking = Vec::new();
        for (id, at) in items {
            let source = self.project.later().source(id, at);
            let bytes = match source {
                Some(Source::Bytes(bytes)) => Some(bytes),
                Some(Source::Unread(place)) => {
                    if let (Ok(meta), Ok(bytes)) = (fs::metadata(&place), fs::read(&place)) {
                        let ready = Ready::new(bytes);
                        self.project
                            .later()
                            .read(id, &ready, share::modified(&meta));
                        Some(ready.bytes)
                    } else {
                        None
                    }
                }
                Some(Source::Disk(place, wanted)) => fs::read(place)
                    .ok()
                    .filter(|bytes| digest(bytes) == wanted)
                    .or_else(|| self.project.later().give(id, at)),
                None => None,
            };
            let Some(bytes) = bytes else {
                lacking.push((id, at));
                continue;
            };
            let total = bytes.len() as u64;
            for (index, part) in bytes.chunks(PIECE).enumerate() {
                pieces.push(Piece {
                    file: id,
                    version: at,
                    from: (index * PIECE) as u64,
                    total,
                    bytes: ByteBuf::from(part),
                });
                size += part.len();
                if size >= PIECE {
                    link.send_later(&Frame::Pieces(std::mem::take(&mut pieces)));
                    size = 0;
                    while link.waiting() > 8 * PIECE && !link.is_closed() {
                        thread::sleep(Duration::from_millis(2));
                    }
                }
            }
            if bytes.is_empty() {
                pieces.push(Piece {
                    file: id,
                    version: at,
                    from: 0,
                    total,
                    bytes: ByteBuf::new(),
                });
            }
        }
        if !pieces.is_empty() {
            link.send_later(&Frame::Pieces(pieces));
        }
        if !lacking.is_empty() {
            link.send_later(&Frame::Lacking(lacking));
        }
        // Another file may have been described while it was read.
        self.spread(&mut self.project.later());
    }

    fn receive(&self, from: u32, pieces: Vec<Piece>) {
        let mut arrived = Vec::new();
        for piece in pieces {
            let key = (piece.file, piece.version);
            let whole = {
                let mut room = lock(&self.room);
                // Only what was asked for, and only from whom it was asked.
                if room.asked.get(&key).is_none_or(|(peer, _)| *peer != from) {
                    continue;
                }
                if piece.from == 0 && piece.bytes.len() as u64 == piece.total {
                    room.asked.remove(&key);
                    piece.bytes.into_vec()
                } else {
                    let part = room.parts.entry(key).or_default();
                    if part.len() as u64 != piece.from {
                        room.parts.remove(&key);
                        room.asked.remove(&key);
                        continue;
                    }
                    part.extend_from_slice(&piece.bytes);
                    if (part.len() as u64) < piece.total {
                        room.asked.insert(key, (from, Instant::now()));
                        continue;
                    }
                    room.asked.remove(&key);
                    room.parts.remove(&key).unwrap_or_default()
                }
            };
            arrived.push((piece.file, piece.version, Ready::new(whole)));
        }
        while !arrived.is_empty() {
            let rest = arrived.split_off(arrived.len().min(16));
            let some = std::mem::replace(&mut arrived, rest);
            let files: Vec<_> = some.iter().map(|(id, _, _)| *id).collect();
            let mut project = self.project.later();
            for (id, at, ready) in some {
                project.receive(id, at, ready).ok();
            }
            self.spread(&mut project);
            drop(project);
            lock(&self.room).wanted.retain(|id| !files.contains(id));
        }
        self.nudge();
    }

    // Being the host.

    pub(super) fn listed(&self, for_whom: &PeerIdentity) -> Option<super::protocol::Listed> {
        let room = lock(&self.room);
        if !room.is_host || self.is_over() || !self.is_visible_to(&room, for_whom) {
            return None;
        }
        Some(super::protocol::Listed {
            project: self.id.clone(),
            name: room.about.name.clone(),
            epoch: room.about.epoch,
            people: room
                .people
                .iter()
                .filter(|person| !person.is_away)
                .map(|person| person.name.clone())
                .collect(),
            device: room.me.device.clone(),
            is_known: known_role(&room, for_whom).is_some(),
        })
    }

    fn is_visible_to(&self, room: &Room, who: &PeerIdentity) -> bool {
        if known_role(room, who).is_some() {
            return true;
        }
        match &room.audience {
            Audience::Everyone => true,
            Audience::Own => false,
            Audience::People { logins } => logins.contains(&who.login),
        }
    }

    /// Lets someone in, now or after the host was asked. Runs on the thread of the connection.
    pub(super) fn admit(
        self: &Arc<Self>,
        mut stream: TcpStream,
        ip: IpAddr,
        who: &PeerIdentity,
        join: &Join,
    ) -> Result<()> {
        let deny =
            |stream: &mut TcpStream, why: &str| net::write(stream, &Frame::Denied(why.to_owned()));
        let role = {
            let mut room = lock(&self.room);
            if !room.is_host || self.is_over() || !self.is_visible_to(&room, who) {
                drop(room);
                return deny(&mut stream, "This project is not live here");
            }
            let recently = Duration::from_secs(60);
            room.refused.retain(|_, when| when.elapsed() < recently);
            if room.refused.contains_key(&who.login) {
                drop(room);
                return deny(&mut stream, "The host did not let you in");
            }
            if room.requests.len() >= 50 {
                drop(room);
                return deny(&mut stream, "Too many people are waiting");
            }
            known_role(&room, who)
        };
        let role = match role {
            Some(role) => role,
            None => match self.ask_host(&mut stream, who, join.id)? {
                Some(role) => role,
                None => return deny(&mut stream, "The host did not let you in"),
            },
        };
        self.welcome(stream, ip, who, join, role)
    }

    fn ask_host(
        &self,
        stream: &mut TcpStream,
        who: &PeerIdentity,
        id: u32,
    ) -> Result<Option<Role>> {
        net::write(stream, &Frame::Waiting)?;
        let (answer, answered) = mpsc::channel();
        {
            let mut room = lock(&self.room);
            // Asking again takes the place of the first time.
            room.requests
                .retain(|other| other.request.id != id && other.request.login != who.login);
            room.requests.push(Asking {
                request: Request {
                    id,
                    login: who.login.clone(),
                    name: who.display_name.clone(),
                    device: who.device_name.clone(),
                },
                answer,
            });
        }
        self.changed();
        stream.set_read_timeout(Some(Duration::from_millis(20)))?;
        let role = loop {
            match answered.recv_timeout(Duration::from_millis(100)) {
                Ok(role) => break role,
                Err(mpsc::RecvTimeoutError::Disconnected) => break None,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let mut byte = [0];
                    // Nothing is sent while waiting, so this only tells whether they left.
                    let is_gone = match stream.peek(&mut byte) {
                        Ok(count) => count == 0,
                        Err(error) => !matches!(
                            error.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ),
                    };
                    if is_gone {
                        lock(&self.room)
                            .requests
                            .retain(|other| other.request.id != id);
                        self.changed();
                        return Err(Error::unknown("They stopped waiting"));
                    }
                }
            }
        };
        net::prepare(stream)?;
        Ok(role)
    }

    /// The host's answer to someone who asks to join.
    pub fn answer(&self, id: u32, role: Option<Role>, trust: bool) -> Result<()> {
        {
            let mut room = lock(&self.room);
            let index = room
                .requests
                .iter()
                .position(|asking| asking.request.id == id)
                .ok_or_else(|| Error::unknown("They are not waiting any more"))?;
            let asking = room.requests.remove(index);
            match role {
                Some(role) => {
                    let request = &asking.request;
                    room.let_in.insert(request.login.clone(), role);
                    room.about
                        .members
                        .retain(|member| member.login != request.login);
                    room.about.members.push(Member {
                        login: request.login.clone(),
                        name: request.name.clone(),
                        role,
                        is_trusted: trust,
                    });
                }
                None => {
                    let login = asking.request.login.clone();
                    room.refused.insert(login, Instant::now());
                }
            }
            asking.answer.send(role).ok();
            let about = Frame::About(Box::new(room.about.clone()));
            send_all(&room, &about, None, true);
        }
        self.remember(true);
        self.changed();
        Ok(())
    }

    fn welcome(
        self: &Arc<Self>,
        stream: TcpStream,
        ip: IpAddr,
        who: &PeerIdentity,
        join: &Join,
        role: Role,
    ) -> Result<()> {
        // What the host has open is sent along, so that it is there before anything else.
        let (first, first_bytes) = self.open_files();
        let mut project = self.project.now();
        let mut room = lock(&self.room);
        if room
            .peers
            .get(&join.id)
            .is_some_and(|peer| peer.login != who.login)
            || join.id == room.me.id
            || join.id < 2
        {
            return Err(Error::unknown("This number is taken"));
        }
        let device = format!("{}@{}", who.login, who.device_name);
        // The same computer again: the connection before is over, even if nobody noticed.
        let stale: Vec<_> = room
            .peers
            .iter()
            .filter(|(_, peer)| peer.who() == device)
            .map(|(id, _)| *id)
            .collect();
        for id in stale {
            if let Some(peer) = room.peers.remove(&id) {
                peer.first.close();
                if let Some(second) = peer.second {
                    second.close();
                }
            }
            room.people.retain(|person| person.id != id);
            if id != join.id {
                send_all(&room, &Frame::Pointer(id, None), None, true);
            }
        }
        let color = choose_color(&room, &device);
        room.colors.insert(device.clone(), color);
        room.away.remove(&join.id);
        let person = Person {
            id: join.id,
            login: who.login.clone(),
            name: who.display_name.clone(),
            username: String::new(),
            avatar: String::new(),
            device: who.device_name.clone(),
            role,
            is_host: false,
            color,
            is_away: false,
        };
        // Perhaps still listed from before, as someone who may come back.
        room.people.retain(|other| {
            other.id != join.id
                && (other.login != person.login || other.device != person.device || other.is_host)
        });
        room.people.push(person.clone());
        let key = rand::random::<[u8; 16]>();
        let number = self.numbers.fetch_add(1, Ordering::Relaxed);
        let link = self.start(stream, join.id, number)?;
        link.send(&Frame::Welcome(Box::new(Welcome {
            about: room.about.clone(),
            you: person,
            people: room.people.clone(),
            git: room.git.clone(),
            tools: room.tools.clone(),
            key,
            first,
            first_bytes,
        })));
        if !room.is_listing {
            link.send_later(&Frame::Listed {
                files: project.state.len() as u64,
            });
        }
        for (id, presence) in &room.presence {
            link.send(&Frame::Presence(*id, Box::new(presence.clone())));
        }
        project.disconnected(&device);
        let people = Frame::People(room.people.clone());
        send_all(&room, &people, None, true);
        room.peers.insert(
            join.id,
            Peer {
                first: link,
                second: None,
                key,
                number,
                name: who.display_name.as_str().into(),
                login: who.login.clone(),
                device: who.device_name.clone(),
                role,
                is_back: true,
                delay: None,
                pinged: Instant::now(),
                ip,
            },
        );
        self.sync_terminals(&mut room);
        drop(room);
        drop(project);
        self.announce();
        self.changed();
        Ok(())
    }

    fn open_files(&self) -> (Vec<super::state::Delta>, Vec<Piece>) {
        let open: Vec<String> = {
            let room = lock(&self.room);
            let mut files = Vec::new();
            for presence in room
                .presence
                .get(&room.me.id)
                .into_iter()
                .chain(room.presence.values())
            {
                for place in std::iter::once(&presence.place).chain(&presence.open) {
                    if let Place::File { file } = place
                        && !files.contains(file)
                    {
                        files.push(file.clone());
                    }
                }
            }
            files.truncate(12);
            files
        };
        let mut project = self.project.now();
        let mut deltas = Vec::new();
        let mut pieces = Vec::new();
        for id in open.iter().filter_map(|file| file.parse::<FileId>().ok()) {
            let Some(at) = project
                .state
                .get(id)
                .and_then(|file| file.shown())
                .map(|version| version.at)
            else {
                continue;
            };
            let Some(bytes) = project.give(id, at) else {
                continue;
            };
            if let Some(whole) = project.state.whole(id, &[]) {
                deltas.push(whole);
            }
            if bytes.len() <= PIECE {
                pieces.push(Piece {
                    file: id,
                    version: at,
                    from: 0,
                    total: bytes.len() as u64,
                    bytes: ByteBuf::from(bytes),
                });
            }
        }
        self.spread(&mut project);
        (deltas, pieces)
    }

    fn start(self: &Arc<Self>, stream: TcpStream, from: u32, number: u64) -> Result<Link> {
        let live = self
            .live
            .upgrade()
            .ok_or_else(|| Error::unknown("Marrow is closing"))?;
        let hears = Arc::downgrade(self);
        let ends = Arc::downgrade(self);
        Link::start(
            stream,
            live.conditions(),
            move |frame| {
                hears
                    .upgrade()
                    .is_some_and(|session| session.heard(from, number, frame))
            },
            move || {
                if let Some(session) = ends.upgrade() {
                    session.lost(from, number);
                }
            },
        )
    }

    pub(super) fn has_key(&self, key: [u8; 16], ip: IpAddr) -> bool {
        lock(&self.room)
            .peers
            .values()
            .any(|peer| peer.key == key && peer.ip == ip)
    }

    /// The second connection of someone who is inside.
    pub(super) fn attach(self: &Arc<Self>, stream: TcpStream, ip: IpAddr, key: [u8; 16]) -> bool {
        let (id, number) = {
            let room = lock(&self.room);
            let found = room
                .peers
                .iter()
                .find(|(_, peer)| peer.key == key && peer.ip == ip);
            let Some((id, peer)) = found else {
                return false;
            };
            (*id, peer.number)
        };
        let hears = Arc::downgrade(self);
        let Some(live) = self.live.upgrade() else {
            return false;
        };
        // Held until it is known, so that the first thing said over it is answered over it.
        let mut room = lock(&self.room);
        let link = Link::start(
            stream,
            live.conditions(),
            move |frame| {
                hears
                    .upgrade()
                    .is_some_and(|session| session.heard(id, number, frame))
            },
            || {},
        );
        if let Ok(link) = link
            && let Some(peer) = room.peers.get_mut(&id)
        {
            peer.second = Some(link);
        }
        drop(room);
        self.nudge();
        true
    }

    /// A connection has ended.
    fn lost(self: &Arc<Self>, from: u32, number: u64) {
        let who = {
            let mut room = lock(&self.room);
            if room
                .peers
                .get(&from)
                .is_none_or(|peer| peer.number != number)
            {
                return;
            }
            let Some(peer) = room.peers.remove(&from) else {
                return;
            };
            if let Some(second) = &peer.second {
                second.close();
            }
            room.asked.retain(|_, (whom, _)| *whom != from);
            room.lacking.retain(|(_, _, whom)| *whom != from);
            room.parts.clear();
            if room.offered == Some(from) {
                room.offered = None;
            }
            let gone: Vec<u32> = if room.is_host {
                vec![from]
            } else {
                // Without the host, nobody is there.
                let me = room.me.id;
                room.people
                    .iter()
                    .map(|person| person.id)
                    .filter(|id| *id != me)
                    .collect()
            };
            for id in &gone {
                self.gone(&mut room, *id);
            }
            if room.is_host {
                let people = Frame::People(room.people.clone());
                send_all(&room, &people, None, true);
                peer.who()
            } else {
                if room.standing == Standing::Joined {
                    room.standing = Standing::Away {
                        reason: "The connection to the host ended".to_owned(),
                    };
                }
                room.is_same = false;
                "host".to_owned()
            }
        };
        self.project.later().disconnected(&who);
        self.wake_connecting();
        self.changed();
    }

    /// Takes away what is shown of someone whose connection ended.
    fn gone(&self, room: &mut Room, id: u32) {
        if let Some(person) = room.people.iter_mut().find(|person| person.id == id) {
            person.is_away = true;
        }
        room.away.insert(id, Instant::now());
        room.presence.remove(&id);
        if room.is_host {
            send_all(room, &Frame::Pointer(id, None), Some(id), true);
        }
        self.tell(Signal::Presence {
            id: self.id.clone(),
            who: id,
            presence: None,
        });
        let ended = room.terminals.person_left(id);
        for terminal in ended {
            if room.is_host {
                let gone = Frame::Terminal {
                    from: id,
                    to: None,
                    what: Term::Gone(terminal),
                };
                send_all(room, &gone, Some(id), true);
            }
        }
        self.tell(Signal::Terminals {
            id: self.id.clone(),
        });
    }

    // What others say.

    fn heard(self: &Arc<Self>, from: u32, number: u64, frame: Frame) -> bool {
        let (is_host, role, name, link, slow) = {
            let room = lock(&self.room);
            let Some(peer) = room.peers.get(&from).filter(|peer| peer.number == number) else {
                return false;
            };
            (
                room.is_host,
                peer.role,
                Arc::clone(&peer.name),
                peer.first.clone(),
                peer.slow().clone(),
            )
        };
        match frame {
            Frame::Ping(at) => link.send(&Frame::Pong(at)),
            Frame::Pong(at) => {
                let delay = super::store::now().saturating_sub(at);
                if let Some(peer) = lock(&self.room).peers.get_mut(&from) {
                    peer.delay = Some(delay);
                }
            }
            Frame::Digests(theirs) => self.compare(from, &theirs, &slow),
            Frame::Group { files, group } => self.compare_group(&files, group, &slow),
            Frame::Ask(files) => {
                for some in files.chunks(200) {
                    let mut project = self.project.later();
                    let whole: Vec<_> = some
                        .iter()
                        .filter_map(|(id, known)| {
                            let known: Vec<_> = known
                                .iter()
                                .map(|(at, bytes)| (*at, bytes.to_vec()))
                                .collect();
                            project.state.whole(*id, &known)
                        })
                        .collect();
                    slow.send_later(&Frame::Changes(whole));
                }
            }
            Frame::Changes(deltas) => self.take_changes(from, is_host, role, &name, deltas, &link),
            Frame::Refused(file, why) => {
                let path = self.project.later().path_of(file).unwrap_or_default();
                self.notice(format!("The host did not take a change to {path}: {why}"));
            }
            Frame::Fetch(items) => {
                if items.len() <= 4096 {
                    // Urgent ones come over the first connection, and must not hold it up.
                    let session = Arc::clone(self);
                    let is_first = items.len() <= 64;
                    let link = if is_first { slow } else { link };
                    thread::spawn(move || session.serve(items, &link));
                }
            }
            Frame::Pieces(pieces) => self.receive(from, pieces),
            Frame::Lacking(items) => {
                let mut room = lock(&self.room);
                for (id, at) in items {
                    room.asked.remove(&(id, at));
                    room.lacking.insert((id, at, from));
                }
                drop(room);
                self.nudge();
            }
            Frame::Listed { .. } if !is_host => {
                lock(&self.room).is_listing = false;
                self.changed();
            }
            Frame::Same if !is_host => {
                {
                    let mut room = lock(&self.room);
                    room.is_same = true;
                    room.rounds = 0;
                }
                let mut project = self.project.later();
                project.reunited("host");
                drop(project);
                self.changed();
            }
            Frame::Profile(profile) if is_host && profile.valid() => {
                {
                    let mut room = lock(&self.room);
                    if !room
                        .peers
                        .get(&from)
                        .is_some_and(|peer| peer.number == number)
                    {
                        return false;
                    }
                    let Some(person) = room.people.iter_mut().find(|p| p.id == from && !p.is_host)
                    else {
                        return false;
                    };
                    profile.apply(person, &name);
                    send_all(&room, &Frame::People(room.people.clone()), None, true);
                }
                self.changed();
            }
            Frame::People(people) if !is_host && people.iter().all(Person::valid_profile) => {
                {
                    let mut room = lock(&self.room);
                    let me = room.me.id;
                    if let Some(person) = people.iter().find(|person| person.id == me) {
                        room.me = person.clone();
                    }
                    let left: Vec<u32> = room
                        .presence
                        .keys()
                        .copied()
                        .filter(|id| {
                            !people
                                .iter()
                                .any(|person| person.id == *id && !person.is_away)
                        })
                        .collect();
                    for id in left {
                        room.presence.remove(&id);
                        self.tell(Signal::Presence {
                            id: self.id.clone(),
                            who: id,
                            presence: None,
                        });
                    }
                    room.people = people;
                    self.sync_terminals(&mut room);
                }
                self.apply_role();
                self.changed();
            }
            Frame::About(about) if !is_host => {
                {
                    let mut project = self.project.later();
                    let mut room = lock(&self.room);
                    if about.project != self.id || about.epoch < room.about.epoch {
                        return true;
                    }
                    if about.filter != room.about.filter {
                        project.rules = Rules::new(&self.root, about.filter.clone());
                    }
                    room.about = *about;
                }
                self.remember(true);
                self.changed();
            }
            Frame::Presence(who, presence) => {
                if is_reasonable(&presence) {
                    let who = if is_host { from } else { who };
                    self.set_presence(who, *presence, Some(from));
                }
            }
            Frame::Pointer(who, pointer) => {
                let who = if is_host { from } else { who };
                if is_host {
                    let room = lock(&self.room);
                    for (id, peer) in &room.peers {
                        if *id != from {
                            peer.first
                                .send_latest(1, who, Frame::Pointer(who, pointer.clone()));
                        }
                    }
                }
                self.tell(Signal::Pointer {
                    id: self.id.clone(),
                    who,
                    pointer,
                });
            }
            Frame::Invite {
                from: who,
                place,
                at,
                to,
            } => {
                let who = if is_host { from } else { who };
                let me = {
                    let room = lock(&self.room);
                    if is_host {
                        let frame = Frame::Invite {
                            from: who,
                            place: place.clone(),
                            at: at.clone(),
                            to,
                        };
                        match to {
                            Some(to) => send_one(&room, to, &frame),
                            None => send_all(&room, &frame, Some(from), true),
                        }
                    }
                    room.me.id
                };
                if to.is_some_and(|to| to != me) {
                    return true;
                }
                self.tell(Signal::Invite {
                    id: self.id.clone(),
                    from: who,
                    place,
                    at,
                });
            }
            Frame::Terminal {
                from: who,
                to,
                what,
            } => {
                let who = if is_host { from } else { who };
                self.heard_terminal(who, to, what, is_host);
            }
            Frame::Agents {
                from: who,
                to,
                what,
            } => {
                let who = if is_host { from } else { who };
                let me = {
                    let mut room = lock(&self.room);
                    let me = room.me.id;
                    if is_host {
                        let frame = Frame::Agents {
                            from: who,
                            to,
                            what: what.clone(),
                        };
                        match to {
                            Some(to) => {
                                if let Some(peer) = room.peers.get(&to) {
                                    peer.first.send(&frame);
                                }
                            }
                            None => send_all(&room, &frame, Some(from), true),
                        }
                    }
                    if to.is_none_or(|to| to == me) {
                        room.agents.push((who, what.into_vec()));
                    }
                    me
                };
                if to.is_none_or(|to| to == me) {
                    self.tell(Signal::Agents {
                        id: self.id.clone(),
                    });
                }
            }
            Frame::Offer if !is_host => {
                lock(&self.room).offer_from = Some(from);
                self.changed();
            }
            Frame::Accept(yes) if is_host => self.offer_answered(from, yes, &name),
            Frame::Handover(about) if !is_host => return self.become_host(*about, &link),
            Frame::NewHost { epoch, address } => {
                return self.new_host(from, is_host, epoch, &address);
            }
            Frame::Removed(why) if !is_host => {
                self.end(&why);
                return false;
            }
            Frame::Goodbye => {
                if !is_host {
                    lock(&self.room).standing = Standing::Away {
                        reason: "The host stopped the server".to_owned(),
                    };
                    return false;
                }
                let mut room = lock(&self.room);
                self.gone(&mut room, from);
                room.people.retain(|person| person.id != from);
                room.away.remove(&from);
                return false;
            }
            // Everything else has no place here.
            _ => return false,
        }
        true
    }

    fn take_changes(
        &self,
        from: u32,
        is_host: bool,
        role: Role,
        name: &Arc<str>,
        mut deltas: Vec<super::state::Delta>,
        link: &Link,
    ) {
        // Many at once are not someone typing.
        let is_first = deltas.len() < 50;
        if is_host && role != Role::Editor {
            for delta in &deltas {
                link.send(&Frame::Refused(
                    delta.id,
                    "you may look but not edit".to_owned(),
                ));
            }
            return;
        }
        let after = {
            let room = lock(&self.room);
            let peer = room.peers.get(&from);
            if is_host {
                peer.filter(|peer| peer.is_back).map(Peer::who)
            } else {
                (!room.is_same).then(|| "host".to_owned())
            }
        };
        for some in deltas.chunks_mut(32) {
            let mut project = self.project.now();
            let mut taken = Vec::with_capacity(some.len());
            for delta in some {
                let allowed = if is_host {
                    sign(delta, from, name);
                    project.allows(delta)
                } else {
                    Project::is_safe(delta)
                };
                match allowed {
                    Ok(()) => {
                        let by = author(delta, name);
                        project.merge(delta, &by, after.as_deref());
                        if is_host {
                            taken.push(delta.clone());
                        }
                    }
                    Err(error) if is_host => {
                        link.send(&Frame::Refused(delta.id, error.message));
                    }
                    Err(_) => {}
                }
            }
            if !taken.is_empty() {
                let mut room = lock(&self.room);
                room.is_same = false;
                let (notes, changes): (Vec<_>, Vec<_>) = taken
                    .into_iter()
                    .partition(super::state::Delta::is_only_description);
                send_changes(&room, &changes, Some(from), is_first);
                send_changes(&room, &notes, Some(from), false);
            }
            let incomplete = std::mem::take(&mut project.incomplete);
            if !incomplete.is_empty() {
                let ask = incomplete
                    .into_iter()
                    .map(|id| (id, known_texts(&mut project, id)))
                    .collect();
                link.send(&Frame::Ask(ask));
            }
            self.spread(&mut project);
        }
        self.nudge();
    }

    /// Finds out which files are different, in groups.
    fn compare(&self, from: u32, theirs: &[u64], link: &Link) {
        if theirs.len() != GROUPS {
            return;
        }
        let mine = self.project.later().state.groups().to_vec();
        if mine == theirs {
            link.send_later(&Frame::Same);
            let who = {
                let mut room = lock(&self.room);
                let who = room.peers.get_mut(&from).map(|peer| {
                    peer.is_back = false;
                    peer.who()
                });
                room.is_same = room.peers.values().all(|peer| !peer.is_back);
                who
            };
            if let Some(who) = who {
                self.project.later().reunited(&who);
            }
            self.changed();
            return;
        }
        for (group, (mine, theirs)) in mine.iter().zip(theirs).enumerate() {
            if mine == theirs {
                continue;
            }
            let mut project = self.project.later();
            let files = project.state.group(group);
            if *theirs == 0 {
                // They have nothing of this, so there is nothing to compare.
                let whole = files
                    .iter()
                    .filter_map(|(id, _)| project.state.whole(*id, &[]))
                    .collect();
                link.send_later(&Frame::Changes(whole));
            } else {
                let group = u16::try_from(group).unwrap_or_default();
                link.send_later(&Frame::Group { files, group });
            }
        }
    }

    fn compare_group(&self, theirs: &[(FileId, u64)], group: u16, link: &Link) {
        let mut project = self.project.later();
        if usize::from(group) >= GROUPS {
            return;
        }
        let theirs: HashMap<FileId, u64> = theirs.iter().copied().collect();
        let mut ask = Vec::new();
        let mut give = Vec::new();
        for (id, digest) in &theirs {
            if project.state.digest_of(*id) != Some(*digest) {
                let known = known_texts(&mut project, *id);
                ask.push((*id, known));
            }
        }
        if project.may_edit {
            for (id, digest) in project.state.group(usize::from(group)) {
                if theirs.get(&id) != Some(&digest)
                    && let Some(whole) = project.state.whole(id, &[])
                {
                    give.push(whole);
                }
            }
        }
        if !ask.is_empty() {
            link.send_later(&Frame::Ask(ask));
        }
        if !give.is_empty() {
            link.send_later(&Frame::Changes(give));
        }
    }

    // Joining.

    fn keep_joined(self: &Arc<Self>) {
        let session = Arc::clone(self);
        thread::spawn(move || {
            let mut wait = Duration::from_millis(250);
            while !session.is_over() && !session.is_host() {
                match session.join() {
                    Ok(()) => {
                        wait = Duration::from_millis(250);
                        // Until the connection ends.
                        session.wait_for_poke(None, |session| lock(&session.room).peers.is_empty());
                    }
                    Err(Failed::ForGood(why)) => {
                        session.end(&why);
                        return;
                    }
                    Err(Failed::Now(why)) => {
                        {
                            let mut room = lock(&session.room);
                            if !session.is_over() && !matches!(room.standing, Standing::Away { .. })
                            {
                                room.standing = Standing::Away { reason: why };
                            }
                        }
                        session.changed();
                    }
                }
                if session.is_over() || session.is_host() {
                    return;
                }
                session.wait_for_poke(Some(wait), |_| false);
                wait = (wait * 2).min(Duration::from_secs(8));
            }
        });
    }

    fn wait_for_poke(&self, limit: Option<Duration>, done: impl Fn(&Self) -> bool) {
        let end = limit.map(|limit| Instant::now() + limit);
        loop {
            if done(self) || self.is_over() {
                return;
            }
            let poked = lock(&self.poke.0);
            let left = end.map_or(Duration::from_secs(1), |end| {
                end.saturating_duration_since(Instant::now())
            });
            if left.is_zero() {
                return;
            }
            let (mut poked, _) = self
                .poke
                .1
                .wait_timeout(poked, left)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if std::mem::take(&mut *poked) && end.is_some() {
                return;
            }
        }
    }

    /// Tries to connect at once, because something suggests that it would work now.
    pub fn wake_connecting(&self) {
        *lock(&self.poke.0) = true;
        self.poke.1.notify_all();
    }

    fn join(self: &Arc<Self>) -> std::result::Result<(), Failed> {
        let live = self
            .live
            .upgrade()
            .ok_or_else(|| Failed::ForGood("Marrow is closing".to_owned()))?;
        let (host_at, id, epoch) = {
            let room = lock(&self.room);
            (room.host_at.clone(), room.me.id, room.about.epoch)
        };
        let host_at = host_at.ok_or_else(|| Failed::Now("The host is not known".to_owned()))?;
        let address: SocketAddr = host_at
            .address
            .parse()
            .map_err(|_| Failed::Now("The host's address is not valid".to_owned()))?;
        let mine = live.address()?;
        // It could be another computer by now.
        let who = live.who_is(address.ip())?;
        if who.login != host_at.login {
            return Err(Failed::Now("Someone else is at that address".to_owned()));
        }
        let mut stream = live.connect(mine, address)?;
        *lock(&self.waiting) = stream.try_clone().ok();
        net::write(
            &mut stream,
            &Frame::Join(Join {
                project: self.id.clone(),
                id,
            }),
        )?;
        let welcome = loop {
            match net::read(&mut stream, net::LARGE)? {
                Frame::Waiting => {
                    lock(&self.room).standing = Standing::Waiting;
                    self.changed();
                    // People take their time.
                    stream.set_read_timeout(None).map_err(Error::from)?;
                    keep_alive(&stream);
                }
                Frame::Denied(why) if why.contains("not live") => return Err(Failed::Now(why)),
                Frame::Denied(why) => return Err(Failed::ForGood(why)),
                Frame::Welcome(welcome) => break welcome,
                _ => return Err(Failed::Now("The host did not answer".to_owned())),
            }
        };
        *lock(&self.waiting) = None;
        if welcome.about.project != self.id || welcome.about.epoch < epoch {
            return Err(Failed::Now("Another project answered".to_owned()));
        }

        if !welcome.you.valid_profile() || !welcome.people.iter().all(Person::valid_profile) {
            return Err(Failed::Now("Invalid profile in welcome".to_owned()));
        }
        let host = welcome
            .people
            .iter()
            .find(|person| person.is_host)
            .cloned()
            .ok_or_else(|| Failed::Now("The host is not inside".to_owned()))?;
        self.joined(*welcome, &host, &who, stream, address)?;
        // The second connection. Without it, everything goes over the first.
        let key = lock(&self.room).peers.get(&host.id).map(|peer| peer.key);
        if let Some(key) = key
            && let Ok(mut stream) = live.connect(mine, address)
            && net::write(&mut stream, &Frame::Second { key }).is_ok()
        {
            self.attach(stream, address.ip(), key);
        }
        // Over the second one, because the answer can be long.
        let digests = Frame::Digests(self.project.now().state.groups().to_vec());
        if let Some(peer) = lock(&self.room).peers.get(&host.id) {
            peer.slow().send(&digests);
        }
        self.nudge();
        Ok(())
    }

    fn joined(
        self: &Arc<Self>,
        welcome: Welcome,
        host: &Person,
        who: &PeerIdentity,
        stream: TcpStream,
        address: SocketAddr,
    ) -> Result<()> {
        let name: Arc<str> = who.display_name.as_str().into();
        {
            let mut project = self.project.now();
            if project.rules.config != welcome.about.filter {
                project.rules = Rules::new(&self.root, welcome.about.filter.clone());
            }
            project.may_edit = welcome.you.role == Role::Editor;
            for delta in &welcome.first {
                if Project::is_safe(delta).is_ok() {
                    project.merge(delta, &name, Some("host"));
                }
            }
            for piece in &welcome.first_bytes {
                if piece.bytes.len() as u64 == piece.total {
                    project
                        .receive(piece.file, piece.version, Ready::new(piece.bytes.to_vec()))
                        .ok();
                }
            }
            self.spread(&mut project);
            let mut room = lock(&self.room);
            let number = self.numbers.fetch_add(1, Ordering::Relaxed);
            let link = self.start(stream, host.id, number)?;

            if let Some(mine) = room.presence.get(&room.me.id) {
                link.send(&Frame::Presence(room.me.id, Box::new(mine.clone())));
            }
            room.about = welcome.about;
            room.me = welcome.you;
            room.people = welcome.people;
            if room.profile != Profile::default() {
                link.send(&Frame::Profile(room.profile.clone()));
            }
            room.away.clear();
            room.git = welcome.git;
            room.tools = welcome.tools;
            room.standing = Standing::Joined;
            room.is_listing = true;
            room.is_same = false;
            room.rounds = 0;
            room.compared = Instant::now();
            room.asked.clear();
            room.lacking.clear();
            room.parts.clear();
            room.peers.clear();
            room.peers.insert(
                host.id,
                Peer {
                    first: link,
                    second: None,
                    key: welcome.key,
                    number,
                    name,
                    login: who.login.clone(),
                    device: who.device_name.clone(),
                    role: Role::Editor,
                    is_back: true,
                    delay: None,
                    pinged: Instant::now(),
                    ip: address.ip(),
                },
            );
        }
        self.remember(true);
        self.tell(Signal::Files {
            id: self.id.clone(),
        });
        self.changed();
        Ok(())
    }

    fn apply_role(&self) {
        let role = lock(&self.room).me.role;
        self.project.later().may_edit = role == Role::Editor;
    }

    // Who is the host.

    /// Asks someone inside to be the host from now on.
    pub fn offer(&self, to: u32) -> Result<()> {
        let mut room = lock(&self.room);
        let peer = room
            .peers
            .get(&to)
            .ok_or_else(|| Error::unknown("They are not connected"))?;
        if peer.role != Role::Editor {
            return Err(Error::unknown("The host has to be allowed to edit"));
        }
        peer.first.send(&Frame::Offer);
        room.offered = Some(to);
        Ok(())
    }

    /// Answers someone who asked me to be the host.
    pub fn answer_offer(&self, yes: bool) {
        let mut room = lock(&self.room);
        if let Some(from) = room.offer_from.take()
            && let Some(peer) = room.peers.get(&from)
        {
            peer.first.send(&Frame::Accept(yes));
        }
        drop(room);
        self.changed();
    }

    fn offer_answered(&self, from: u32, yes: bool, name: &str) {
        let mut room = lock(&self.room);
        if room.offered != Some(from) {
            return;
        }
        if !yes {
            room.offered = None;
            drop(room);
            self.notice(format!("{name} does not want to be the host"));
            return;
        }
        let mut about = room.about.clone();
        about.epoch += 1;
        let me = Member {
            login: room.me.login.clone(),
            name: room.me.name.clone(),
            role: Role::Editor,
            is_trusted: true,
        };
        about.members.retain(|member| member.login != me.login);
        about.members.push(me);
        if let Some(peer) = room.peers.get(&from) {
            peer.first.send(&Frame::Handover(Box::new(about)));
        }
    }

    /// The host handed the project over, and this computer said yes.
    fn become_host(self: &Arc<Self>, about: About, link: &Link) -> bool {
        let Some(live) = self.live.upgrade() else {
            return false;
        };
        if about.project != self.id {
            return false;
        }
        match live.listen() {
            Ok(address) => {
                let epoch = about.epoch;
                self.host_from_now(about);
                link.send(&Frame::NewHost {
                    epoch,
                    address: address.to_string(),
                });
                link.finish();
                live.announce();
                true
            }
            Err(error) => {
                self.notice(format!("This computer cannot be the host: {error}"));
                link.send(&Frame::Accept(false));
                true
            }
        }
    }

    fn host_from_now(&self, about: About) {
        {
            let mut project = self.project.later();
            project.may_edit = true;
            let mut room = lock(&self.room);
            room.let_in = about
                .members
                .iter()
                .map(|member| (member.login.clone(), member.role))
                .collect();
            room.about = about;
            room.is_host = true;
            room.offer_from = None;
            room.is_listing = false;
            room.standing = Standing::Hosting;
            room.host_at = None;
            room.me.is_host = true;
            room.me.role = Role::Editor;
            let me = room.me.clone();
            let colors: Vec<_> = room
                .people
                .iter()
                .map(|person| (format!("{}@{}", person.login, person.device), person.color))
                .collect();
            room.colors.extend(colors);
            room.people = vec![me];
            room.asked.clear();
            room.parts.clear();
            for peer in std::mem::take(&mut room.peers).into_values() {
                peer.first.finish();
                if let Some(second) = peer.second {
                    second.close();
                }
            }
        }
        self.remember(true);
        self.wake_connecting();
        self.rescan();
        self.changed();
    }

    /// Goes on as the host while the host is away.
    pub fn take_over(self: &Arc<Self>) -> Result<()> {
        let live = self
            .live
            .upgrade()
            .ok_or_else(|| Error::unknown("Marrow is closing"))?;
        let about = {
            let room = lock(&self.room);
            if room.is_host || !room.peers.is_empty() {
                return Err(Error::unknown("The host is still there"));
            }
            if room.me.role != Role::Editor {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    "Only people who may edit can go on as the host",
                ));
            }
            let mut about = room.about.clone();
            about.epoch += 1;
            if let Some(host) = &room.host_at
                && !about
                    .members
                    .iter()
                    .any(|member| member.login == host.login)
            {
                about.members.push(Member {
                    login: host.login.clone(),
                    name: host.device.clone(),
                    role: Role::Editor,
                    is_trusted: true,
                });
            }
            about
        };
        live.listen()?;
        self.host_from_now(about);
        live.announce();
        Ok(())
    }

    fn new_host(self: &Arc<Self>, from: u32, is_host: bool, epoch: u64, address: &str) -> bool {
        let Ok(address) = address.parse::<SocketAddr>() else {
            return false;
        };
        let (at, login, device) = {
            let mut room = lock(&self.room);
            if is_host {
                // Only the one who was asked, and only at the address they talk from.
                if room.offered.take() != Some(from) {
                    return true;
                }
                let Some(peer) = room.peers.get(&from) else {
                    return true;
                };
                let at = SocketAddr::new(peer.ip, address.port());
                let frame = Frame::NewHost {
                    epoch,
                    address: at.to_string(),
                };
                let who = (at, peer.login.clone(), peer.device.clone());
                send_all(&room, &frame, Some(from), true);
                room.is_host = false;
                room.me.is_host = false;
                who
            } else {
                drop(room);
                let Some(who) = self
                    .live
                    .upgrade()
                    .and_then(|live| live.who_is(address.ip()).ok())
                else {
                    return false;
                };
                (address, who.login, who.device_name)
            }
        };
        self.follow(
            HostAt {
                login,
                device,
                address: at.to_string(),
            },
            epoch,
        );
        if is_host {
            self.keep_joined();
        }
        false
    }

    /// Connects to another host from now on.
    fn follow(&self, at: HostAt, epoch: u64) {
        {
            let mut project = self.project.later();
            project.disconnected("host");
            let mut room = lock(&self.room);
            room.host_at = Some(at);
            room.about.epoch = room.about.epoch.max(epoch);
            room.standing = Standing::Connecting;
            for peer in std::mem::take(&mut room.peers).into_values() {
                peer.first.finish();
                if let Some(second) = peer.second {
                    second.close();
                }
            }
        }
        self.remember(true);
        self.wake_connecting();
        self.changed();
    }

    /// Someone on the tailnet has this project live. If they went on as the host while the host
    /// was away, everyone goes there, including the host who comes back.
    pub(super) fn heard_of(self: &Arc<Self>, who: &PeerIdentity, address: SocketAddr, epoch: u64) {
        let should_follow = {
            let mut room = lock(&self.room);
            let there = address.to_string();
            if !room.is_host
                && room
                    .host_at
                    .as_ref()
                    .is_some_and(|host| host.address == there && host.login == who.login)
            {
                room.about.epoch = room.about.epoch.max(epoch);
                let is_away = matches!(room.standing, Standing::Away { .. });
                drop(room);
                if is_away {
                    self.wake_connecting();
                }
                return;
            }
            let is_editor = room
                .about
                .members
                .iter()
                .any(|member| member.login == who.login && member.role == Role::Editor)
                || room.me.login == who.login
                || room
                    .host_at
                    .as_ref()
                    .is_some_and(|host| host.login == who.login);
            let is_newer = epoch > room.about.epoch
                || (epoch == room.about.epoch
                    && if room.is_host {
                        // Two went on at the same moment. One of them has to give way.
                        (&who.login, &who.device_name) < (&room.me.login, &room.me.device)
                    } else {
                        room.peers.is_empty()
                    });
            is_editor && is_newer && !self.is_over()
        };
        if !should_follow {
            return;
        }
        let was_host = {
            let mut room = lock(&self.room);
            let was = room.is_host;
            room.is_host = false;
            room.me.is_host = false;
            was
        };
        self.follow(
            HostAt {
                login: who.login.clone(),
                device: who.device_name.clone(),
                address: address.to_string(),
            },
            epoch,
        );
        if was_host {
            self.keep_joined();
            self.notice(format!(
                "{} went on as the host. Your changes are merged there",
                who.display_name
            ));
        }
    }

    // What the host decides.

    pub fn set_role(&self, login: &str, role: Role) -> Result<()> {
        self.change_member(login, |member| member.role = role)
    }

    pub fn trust(&self, login: &str, trusted: bool) -> Result<()> {
        self.change_member(login, |member| member.is_trusted = trusted)
    }

    fn change_member(&self, login: &str, change: impl Fn(&mut Member)) -> Result<()> {
        {
            let mut room = lock(&self.room);
            if !room.is_host {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    "Only the host can do this",
                ));
            }
            let member = room
                .about
                .members
                .iter_mut()
                .find(|member| member.login == login)
                .ok_or_else(|| Error::unknown("They are not a member"))?;
            change(member);
            let role = member.role;
            if let Some(known) = room.let_in.get_mut(login) {
                *known = role;
            }
            for peer in room.peers.values_mut().filter(|peer| peer.login == login) {
                peer.role = role;
            }
            for person in room
                .people
                .iter_mut()
                .filter(|person| person.login == login && !person.is_host)
            {
                person.role = role;
            }
            let about = Frame::About(Box::new(room.about.clone()));
            let people = Frame::People(room.people.clone());
            send_all(&room, &about, None, true);
            send_all(&room, &people, None, true);
        }
        self.remember(true);
        self.changed();
        Ok(())
    }

    /// Sends someone away. They have to ask again.
    pub fn remove(&self, login: &str) -> Result<()> {
        {
            let mut room = lock(&self.room);
            if !room.is_host {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    "Only the host can do this",
                ));
            }
            room.let_in.remove(login);
            room.about.members.retain(|member| member.login != login);
            let ids: Vec<u32> = room
                .peers
                .iter()
                .filter(|(_, peer)| peer.login == login)
                .map(|(id, _)| *id)
                .collect();
            for id in ids {
                self.gone(&mut room, id);
                if let Some(peer) = room.peers.remove(&id) {
                    peer.first
                        .send(&Frame::Removed("The host removed you".to_owned()));
                    peer.first.finish();
                    if let Some(second) = peer.second {
                        second.close();
                    }
                }
                room.people.retain(|person| person.id != id);
            }
            let about = Frame::About(Box::new(room.about.clone()));
            let people = Frame::People(room.people.clone());
            send_all(&room, &about, None, true);
            send_all(&room, &people, None, true);
        }
        self.remember(true);
        self.changed();
        Ok(())
    }

    pub fn set_audience(&self, audience: Audience) {
        lock(&self.room).audience = audience;
        self.remember(true);
        self.announce();
        self.changed();
    }

    /// Changes what is shared. The windows ask first if something new would be exposed.
    pub fn set_filter(&self, filter: &FilterConfig) {
        {
            let mut project = self.project.later();
            project.rules = Rules::new(&self.root, filter.clone());
            let mut room = lock(&self.room);
            if !room.is_host {
                return;
            }
            room.about.filter = filter.clone();
            let about = Frame::About(Box::new(room.about.clone()));
            send_all(&room, &about, None, true);
        }
        self.remember(true);
        self.rescan();
        self.changed();
    }

    fn announce(&self) {
        if let Some(live) = self.live.upgrade() {
            live.announce();
        }
    }

    pub(super) fn set_profile(&self, profile: &Profile) {
        {
            let mut room = lock(&self.room);
            room.profile.clone_from(profile);
            let fallback = room.fallback_name.clone();
            profile.apply(&mut room.me, &fallback);
            let me = room.me.clone();
            if let Some(person) = room.people.iter_mut().find(|p| p.id == me.id) {
                *person = me;
            }
            if room.is_host {
                send_all(&room, &Frame::People(room.people.clone()), None, true);
            } else {
                send_all(&room, &Frame::Profile(profile.clone()), None, true);
            }
        }
        self.changed();
    }

    // Presence. Only the newest matters, and nothing of it is kept.

    /// Where I am. Places that are not shared are not told.
    pub fn present(&self, presence: Presence) {
        let me = lock(&self.room).me.id;
        self.set_presence(me, presence, None);
    }

    fn set_presence(&self, who: u32, mut presence: Presence, from: Option<u32>) {
        {
            let project = self.project.now();
            // Someone else's file may only not have arrived here yet.
            let decides = from.is_none() || lock(&self.room).is_host;
            let hide = |place: &mut Place| {
                if let Place::File { file } = place
                    && decides
                {
                    let is_shared = file
                        .parse()
                        .is_ok_and(|id| project.state.path_of(id).is_some());
                    if !is_shared {
                        *place = Place::Private;
                    }
                }
            };
            hide(&mut presence.place);
            presence.open.iter_mut().for_each(hide);
        }
        presence.open.retain(|place| *place != Place::Private);
        if presence.place == Place::Private {
            presence.cursors.clear();
            presence.top = None;
        }
        {
            let mut room = lock(&self.room);
            if !room.people.iter().any(|person| person.id == who) {
                return;
            }
            room.presence.insert(who, presence.clone());
            if from.is_none() || room.is_host {
                let frame = Frame::Presence(who, Box::new(presence.clone()));
                for (id, peer) in &room.peers {
                    if Some(*id) != from {
                        peer.first.send_latest(0, who, frame.clone());
                    }
                }
            }
        }
        if from.is_some() {
            self.tell(Signal::Presence {
                id: self.id.clone(),
                who,
                presence: Some(presence),
            });
        }
    }

    pub fn everyones_presence(&self) -> Vec<(u32, Presence)> {
        let room = lock(&self.room);
        room.presence
            .iter()
            .filter(|(id, _)| **id != room.me.id)
            .map(|(id, presence)| (*id, presence.clone()))
            .collect()
    }

    pub fn point(&self, pointer: Option<Pointer>) {
        let room = lock(&self.room);
        for peer in room.peers.values() {
            let frame = Frame::Pointer(room.me.id, pointer.clone());
            peer.first.send_latest(1, room.me.id, frame);
        }
    }

    /// Asks everyone, or one person, to come to where I am.
    pub fn invite(&self, place: Place, at: Option<String>, to: Option<u32>) {
        let room = lock(&self.room);
        let frame = Frame::Invite {
            from: room.me.id,
            place,
            at,
            to,
        };
        match to {
            // Only the host knows where to find each person.
            Some(to) if room.is_host => send_one(&room, to, &frame),
            _ => send_all(&room, &frame, None, true),
        }
    }

    // Terminals. What they mean is in `terminals`; here they are only passed on.

    fn heard_terminal(&self, from: u32, to: Option<u32>, what: Term, is_host: bool) {
        let mut room = lock(&self.room);
        let me = room.me.id;
        if is_host {
            let frame = Frame::Terminal {
                from,
                to,
                what: what.clone(),
            };
            match to {
                Some(to) if to != me => {
                    if let Some(peer) = room.peers.get(&to) {
                        peer.first.send(&frame);
                    }
                    return;
                }
                Some(_) => {}
                None => send_all(&room, &frame, Some(from), true),
            }
        }
        if to.is_some_and(|to| to != me) {
            return;
        }
        let people = room.people.clone();
        let then = room.terminals.heard(from, what, &people, &self.id);
        for (to, what) in then.send {
            self.send_terminal(&room, to, what);
        }
        drop(room);
        for signal in then.signals {
            self.tell(signal);
        }
    }

    fn sync_terminals(&self, room: &mut Room) {
        let people = room.people.clone();
        room.terminals.set_me(room.me.id);
        for (to, what) in room.terminals.sync(&people) {
            self.send_terminal(room, to, what);
        }
        self.tell(Signal::Terminals {
            id: self.id.clone(),
        });
    }

    pub fn terminals(&self) -> Vec<TerminalView> {
        lock(&self.room).terminals.list()
    }

    /// Shares a terminal of mine. `number` is what it is called on this computer, and
    /// `now_on_it` draws its screen as it is now. Gives back what everyone calls it.
    pub fn share_terminal(
        self: &Arc<Self>,
        number: u32,
        (title, shell): (&str, &str),
        size: (u16, u16),
        sharing: Sharing,
        now_on_it: &[u8],
        program: Arc<dyn Shell>,
    ) -> String {
        let mut room = lock(&self.room);
        let id = format!("{}.{number}", room.me.id);
        let me = room.me.id;
        room.terminals.set_me(me);
        room.terminals
            .share(&id, title, shell, size, sharing, now_on_it, program);
        self.sync_terminals(&mut room);
        id
    }

    pub fn set_sharing(&self, terminal: &str, sharing: Sharing) -> Result<()> {
        let mut room = lock(&self.room);
        room.terminals.set_sharing(terminal, sharing)?;
        self.sync_terminals(&mut room);
        Ok(())
    }

    pub fn stop_sharing(&self, terminal: &str) {
        let mut room = lock(&self.room);
        for (to, what) in room.terminals.stop(terminal) {
            self.send_terminal(&room, to, what);
        }
        self.sync_terminals(&mut room);
    }

    /// Takes output of my shared terminal. It is sent a moment later, together with what follows.
    pub fn printed(self: &Arc<Self>, terminal: &str, bytes: &[u8]) {
        let mut room = lock(&self.room);
        if !room.terminals.printed(terminal, bytes) {
            return;
        }
        if room.flushing.insert(terminal.to_owned()) {
            // The first piece goes at once, so an echo is not held up.
            for (to, what) in room.terminals.flush(terminal) {
                self.send_terminal(&room, to, what);
            }
            let weak = Arc::downgrade(self);
            let terminal = terminal.to_owned();
            thread::spawn(move || {
                loop {
                    thread::sleep(Duration::from_millis(8));
                    let Some(session) = weak.upgrade() else {
                        return;
                    };
                    let mut room = lock(&session.room);
                    let send = room.terminals.flush(&terminal);
                    if send.is_empty() {
                        room.flushing.remove(&terminal);
                        return;
                    }
                    for (to, what) in send {
                        session.send_terminal(&room, to, what);
                    }
                }
            });
        }
    }

    pub fn terminal_resized(&self, terminal: &str, cols: u16, rows: u16) {
        let mut room = lock(&self.room);
        for (to, what) in room.terminals.resized(terminal, cols, rows) {
            self.send_terminal(&room, to, what);
        }
    }

    pub fn terminal_renamed(&self, terminal: &str, title: &str) {
        let mut room = lock(&self.room);
        if room.terminals.renamed(terminal, title) {
            self.sync_terminals(&mut room);
        }
    }

    pub fn terminal_exited(&self, terminal: &str) {
        let mut room = lock(&self.room);
        if room.terminals.exited(terminal) {
            self.sync_terminals(&mut room);
        }
    }

    pub fn typed_in_mine(&self, terminal: &str) {
        let mut room = lock(&self.room);
        if room.terminals.typed_by_me(terminal) {
            self.sync_terminals(&mut room);
        }
    }

    /// Says something to the owner of a terminal that I watch.
    fn to_owner(&self, terminal: &str, what: Term) -> Result<()> {
        let room = lock(&self.room);
        let owner = room
            .terminals
            .owner(terminal)
            .ok_or_else(|| Error::unknown("This terminal is not shared any more"))?;
        self.send_terminal(&room, Some(owner), what);
        Ok(())
    }

    pub fn watch_terminal(&self, terminal: &str, on: bool) -> Result<()> {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Watch { id, on })
    }

    pub fn terminal_drawn(&self, terminal: &str, bytes: u32) {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Got { id, bytes }).ok();
    }

    pub fn type_in(&self, terminal: &str, bytes: Vec<u8>) -> Result<()> {
        if !lock(&self.room).terminals.may_type(terminal, false) {
            return Err(super::terminals::not_allowed());
        }
        let id = terminal.to_owned();
        let bytes = ByteBuf::from(bytes);
        let agent = None;
        self.to_owner(terminal, Term::Input { id, bytes, agent })
    }

    /// The same for an agent of mine, for whom the owner of the terminal has to allow agents.
    pub fn type_as_agent(&self, terminal: &str, bytes: Vec<u8>, name: &str) -> Result<()> {
        let id = terminal.to_owned();
        let agent = Some(name.to_owned());
        {
            let mut room = lock(&self.room);
            if let Some(result) = room.terminals.typed_by_agent(terminal, &bytes) {
                let who = room.me.id;
                drop(room);
                result?;
                self.tell(Signal::Ran {
                    id: self.id.clone(),
                    terminal: id,
                    who,
                    agent,
                });
                return Ok(());
            }
            if !room.terminals.may_type(terminal, true) {
                return Err(super::terminals::not_allowed());
            }
        }
        let bytes = ByteBuf::from(bytes);
        self.to_owner(terminal, Term::Input { id, bytes, agent })
    }

    pub fn ask_to_type(&self, terminal: &str) -> Result<()> {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Request { id })
    }

    fn send_terminal(&self, room: &Room, to: Option<u32>, what: Term) {
        let frame = Frame::Terminal {
            from: room.me.id,
            to,
            what,
        };
        let peer = match to {
            Some(to) if room.is_host => room.peers.get(&to),
            // The host passes it on.
            Some(_) => room.peers.values().next(),
            None => {
                send_all(room, &frame, None, true);
                return;
            }
        };
        if let Some(peer) = peer {
            peer.first.send(&frame);
        }
    }

    // Between agents.

    pub fn send_agents(&self, to: Option<u32>, what: Vec<u8>) {
        let room = lock(&self.room);
        let frame = Frame::Agents {
            from: room.me.id,
            to,
            what: ByteBuf::from(what),
        };
        match to {
            Some(to) if room.is_host => {
                if let Some(peer) = room.peers.get(&to) {
                    peer.first.send(&frame);
                }
            }
            _ => send_all(&room, &frame, None, true),
        }
    }

    pub fn take_agents(&self) -> Vec<(u32, Vec<u8>)> {
        std::mem::take(&mut lock(&self.room).agents)
    }

    // Files, for the windows.

    fn within<T>(&self, change: impl FnOnce(&mut Project) -> T) -> T {
        let mut project = self.project.now();
        let result = change(&mut project);
        self.spread(&mut project);
        drop(project);
        self.nudge();
        result
    }

    /// The text of a shared file. `None` if it is not text, or not shared.
    pub fn open_text(&self, path: &str) -> Result<Option<OpenText>> {
        let mut project = self.project.now();
        if project.id_at(path).is_none() {
            let is_coming = {
                let room = lock(&self.room);
                room.is_listing && room.standing == Standing::Joined
            };
            if is_coming {
                return Err(Error::new(
                    ErrorCode::Unavailable,
                    "The list of files is still on its way",
                ));
            }
            // What is open comes first, so that nobody waits for a large project to be looked at.
            project.touched(&[path.to_owned()]);
        }
        let Some(id) = project.id_at(path) else {
            return Ok(None);
        };
        let opened = project.open_text(path);
        if opened.is_none() && project.is_missing(id) {
            drop(project);
            {
                let mut room = lock(&self.room);
                room.wanted.retain(|wanted| *wanted != id);
                room.wanted.insert(0, id);
                room.wanted.truncate(50);
            }
            self.nudge();
            self.fetch();
            return Err(Error::new(
                ErrorCode::Unavailable,
                "This file is still on its way",
            ));
        }
        let may_edit = project.may_edit;
        self.spread(&mut project);
        Ok(opened.map(|opened: Opened| OpenText {
            file: opened.file.to_string(),
            version: encode_stamp(opened.version),
            state: encode_base64(&opened.state),
            crlf: opened.form.crlf,
            bom: opened.form.bom,
            may_edit,
        }))
    }

    pub fn edit(&self, file: &str, version: &str, update: &str) -> Result<()> {
        let id: FileId = file.parse().map_err(Error::unknown)?;
        let version =
            decode_stamp(version).ok_or_else(|| Error::unknown("This version is not valid"))?;
        let update = decode_base64(update)?;
        self.within(|project| project.edit(id, version, update))
    }

    /// An edit was not let in, so the window has to show the text as it really is.
    pub fn refused(&self, file: &str, why: &str) {
        self.notice(why);
        self.tell(Signal::Reload {
            id: self.id.clone(),
            file: file.to_owned(),
            path: self.path_of(file),
        });
    }

    /// Sets a whole text. Only what is different is changed.
    pub fn set_text(&self, path: &str, text: &str, by: &str) -> Result<()> {
        self.within(|project| {
            let id = project
                .id_at(path)
                .ok_or_else(|| Error::unknown("This file is not shared"))?;
            project.set_text(id, text, by)
        })
    }

    pub fn text_at(&self, path: &str) -> Option<String> {
        self.within(|project| project.text_at(path))
    }

    /// Marrow moved a file or folder itself, so nobody has to guess.
    pub fn moved(&self, from: &str, to: &str) {
        self.within(|project| project.moved(from, to));
    }

    /// See `Project::goes_back`.
    pub fn goes_back(&self) {
        self.project.now().goes_back();
    }

    /// Something changed on the disk. The watcher would find it too, only later.
    pub fn touched(&self, paths: impl IntoIterator<Item = String>) {
        lock(&self.work).touched.extend(paths);
        self.wake.notify_all();
    }

    pub fn file_of(&self, path: &str) -> Option<String> {
        let project = self.project.now();
        let id = project.id_at(path)?;
        project.state.path_of(id).map(|_| id.to_string())
    }

    pub fn path_of(&self, file: &str) -> Option<String> {
        self.project.now().path_of(file.parse().ok()?)
    }

    pub fn set_line_ends(&self, path: &str, crlf: bool) -> Result<()> {
        self.within(|project| project.set_line_ends(path, crlf))
    }

    /// Files that are part of the project and not on this disk yet.
    pub fn absent(&self) -> Vec<String> {
        let project = self.project.later();
        let mut paths: Vec<_> = project
            .missing()
            .filter_map(|(id, _)| project.path_of(id))
            .collect();
        paths.dedup();
        paths
    }

    pub fn history(&self) -> Vec<Resolution> {
        self.project.later().history.entries.clone()
    }

    pub fn old_version(&self, key: &str) -> Option<Vec<u8>> {
        self.project.later().version(key)
    }

    pub fn rivals(&self, file: &str) -> Result<Vec<Rival>> {
        let id = file.parse().map_err(Error::unknown)?;
        let mut project = self.project.later();
        Ok(project
            .rivals(id)
            .into_iter()
            .map(|(version, bytes)| Rival {
                version: encode_stamp(version.at),
                by: version.by.to_string(),
                size: version.content.map_or(0, |content| content.size),
                bytes: bytes.map(|bytes| encode_base64(&bytes)),
            })
            .collect())
    }

    pub fn choose(&self, file: &str, keep: &[String]) -> Result<()> {
        let id = file.parse().map_err(Error::unknown)?;
        let keep: Vec<_> = keep.iter().filter_map(|at| decode_stamp(at)).collect();
        if keep.is_empty() {
            return Err(Error::unknown("One version has to stay"));
        }
        self.within(|project| project.choose(id, &keep))
    }

    pub fn undo(&self, number: u64, version: Option<&str>) -> Result<()> {
        self.within(|project| project.undo(number, version))
    }

    pub fn accept(&self, number: u64) {
        self.project.later().accept(number);
        self.changed();
    }

    // Time and the end.

    /// Called twice a second.
    pub(super) fn tick(&self) {
        let digests = {
            let mut room = lock(&self.room);
            let now = Instant::now();
            for peer in room.peers.values_mut() {
                if peer.first.silent_for() > SILENT {
                    peer.first.close();
                } else if peer.pinged.elapsed() >= PING {
                    peer.pinged = now;
                    peer.first.send(&Frame::Ping(super::store::now()));
                }
            }
            if room.is_host {
                let left: Vec<u32> = room
                    .away
                    .iter()
                    .filter(|(_, since)| since.elapsed() > AWAY)
                    .map(|(id, _)| *id)
                    .collect();
                if !left.is_empty() {
                    for id in left {
                        room.away.remove(&id);
                        room.people.retain(|person| person.id != id);
                    }
                    let people = Frame::People(room.people.clone());
                    send_all(&room, &people, None, true);
                    drop(room);
                    self.changed();
                    return;
                }
            }
            // Who did not have a file may have it by now.
            if !room.lacking.is_empty() && room.lacked.elapsed() > Duration::from_secs(2) {
                room.lacked = now;
                room.lacking.clear();
                self.nudge();
            }
            // An answer that never came is asked for again.
            room.asked
                .retain(|_, (_, since)| since.elapsed() < Duration::from_secs(60));
            let every = if room.is_same {
                Duration::from_secs(30)
            } else {
                Duration::from_millis(900)
            };
            !room.is_host
                && room.standing == Standing::Joined
                && room.compared.elapsed() > every
                && room.asked.is_empty()
        };
        if !digests {
            return;
        }
        // From time to time everything is compared, so that a mistake cannot stay unnoticed.
        let mut project = self.project.later();
        let mut room = lock(&self.room);
        room.compared = Instant::now();
        room.rounds += 1;
        if room.rounds > 5 && !project.may_edit {
            // Changes made here before that nobody will take. They stay in the history.
            room.rounds = 0;
            project.start_over();
        }
        let frame = Frame::Digests(project.state.groups().to_vec());
        send_all(&room, &frame, None, false);
    }

    /// Leaves, or stops being live. The files stay where they are.
    pub fn leave(&self) {
        {
            let mut room = lock(&self.room);
            for (to, what) in room.terminals.stop_all() {
                self.send_terminal(&room, to, what);
            }
            for peer in room.peers.values() {
                peer.first.send(&Frame::Goodbye);
                peer.first.finish();
            }
        }
        self.end("");
        self.remember(false);
        self.finish();
    }

    fn end(&self, reason: &str) {
        self.is_over.store(true, Ordering::Relaxed);
        lock(&self.room).standing = Standing::Ended {
            reason: reason.to_owned(),
        };
        self.shut();
        self.remember(false);
        self.changed();
        if let Some(live) = self.live.upgrade() {
            live.ended(&self.id);
        }
    }

    /// Ends all work without saying goodbye, as when Marrow closes. It goes on the next time.
    pub(super) fn shut(&self) {
        self.is_over.store(true, Ordering::Relaxed);
        lock(&self.work).stop = true;
        self.wake.notify_all();
        self.wake_connecting();
        *lock(&self.watch) = None;
        if let Some(stream) = lock(&self.waiting).take() {
            stream.shutdown(std::net::Shutdown::Both).ok();
        }
        let mut room = lock(&self.room);
        for asking in std::mem::take(&mut room.requests) {
            asking.answer.send(None).ok();
        }
        for peer in room.peers.values() {
            if let Some(second) = &peer.second {
                second.close();
            }
            peer.first.finish();
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rival {
    pub version: String,
    pub by: String,
    pub size: u64,
    pub bytes: Option<String>,
}

enum Failed {
    /// Worth trying again.
    Now(String),
    ForGood(String),
}

impl From<Error> for Failed {
    fn from(error: Error) -> Self {
        Self::Now(error.message)
    }
}

fn keep_alive(stream: &TcpStream) {
    let often = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(10))
        .with_interval(Duration::from_secs(5));
    socket2::SockRef::from(stream)
        .set_tcp_keepalive(&often)
        .ok();
}

fn send_one(room: &Room, to: u32, frame: &Frame) {
    if let Some(peer) = room.peers.get(&to) {
        peer.first.send(frame);
    }
}

fn send_all(room: &Room, frame: &Frame, except: Option<u32>, now: bool) {
    if room.peers.is_empty() {
        return;
    }
    let Ok(bytes) = net::encode(frame) else {
        return;
    };
    for (id, peer) in &room.peers {
        if Some(*id) != except {
            if now {
                peer.first.push_bytes(bytes.clone(), true);
            } else {
                peer.slow().push_bytes(bytes.clone(), false);
            }
        }
    }
}

fn known_texts(project: &mut Project, id: FileId) -> Vec<(Stamp, ByteBuf)> {
    let known = project.state.texts_known(id);
    known
        .into_iter()
        .map(|(at, bytes)| (at, ByteBuf::from(bytes)))
        .collect()
}

fn send_changes(room: &Room, deltas: &[super::state::Delta], except: Option<u32>, now: bool) {
    for some in deltas.chunks(500) {
        send_all(room, &Frame::Changes(some.to_vec()), except, now);
    }
}

/// Whether someone gets in without the host being asked, and as what.
fn known_role(room: &Room, who: &PeerIdentity) -> Option<Role> {
    if who.login.is_empty() || !who.login.contains('@') {
        // Devices without a person, which share one name.
        return None;
    }
    if who.login == room.me.login {
        return Some(Role::Editor);
    }
    if let Some(role) = room.let_in.get(&who.login) {
        return Some(*role);
    }
    room.about
        .members
        .iter()
        .find(|member| member.login == who.login && member.is_trusted)
        .map(|member| member.role)
}

fn choose_color(room: &Room, device: &str) -> u8 {
    let taken: HashSet<u8> = room.people.iter().map(|person| person.color).collect();
    if let Some(color) = room.colors.get(device)
        && !taken.contains(color)
    {
        return *color;
    }
    (0..=u8::MAX)
        .find(|color| !taken.contains(color))
        .unwrap_or_default()
}

/// Who made a change. For one that was relayed, that is not who sent it.
fn author(delta: &super::state::Delta, sender: &Arc<str>) -> String {
    delta
        .path
        .iter()
        .map(|path| (path.at, &path.by))
        .chain(
            delta
                .versions
                .iter()
                .map(|version| (version.at, &version.by)),
        )
        .chain(
            delta
                .deletions
                .iter()
                .map(|deletion| (deletion.at, &deletion.by)),
        )
        .max_by_key(|(at, _)| *at)
        .map_or(sender, |(_, by)| by)
        .to_string()
}

/// Reads the branch without running Git.
pub fn git_place(root: &Path) -> GitPlace {
    let git = root.join(".git");
    // A worktree has a file here that says where the rest is.
    let dir = fs::read_to_string(&git).ok().map_or(git, |text| {
        root.join(text.trim().trim_start_matches("gitdir:").trim())
    });
    let Ok(head) = fs::read_to_string(dir.join("HEAD")) else {
        return GitPlace::default();
    };
    let head = head.trim();
    let Some(name) = head.strip_prefix("ref: ") else {
        return GitPlace {
            branch: None,
            commit: Some(head.to_owned()),
        };
    };
    let common = fs::read_to_string(dir.join("commondir"))
        .map_or_else(|_| dir.clone(), |common| dir.join(common.trim()));
    let commit = fs::read_to_string(common.join(name))
        .ok()
        .map(|commit| commit.trim().to_owned())
        .or_else(|| {
            let packed = fs::read_to_string(common.join("packed-refs")).ok()?;
            packed
                .lines()
                .find_map(|line| line.strip_suffix(name))
                .map(|commit| commit.trim().to_owned())
        });
    GitPlace {
        branch: Some(name.trim_start_matches("refs/heads/").to_owned()),
        commit,
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
pub(crate) mod tests;
