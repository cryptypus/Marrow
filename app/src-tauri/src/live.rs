//! Live projects, for the windows. The work is done by `marrow_host::live`; this passes on what it
//! says, shares terminals, and keeps a project live after its window has closed.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock, Weak,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};

use marrow_host::{
    Error, Result,
    live::{
        net::lock,
        protocol::{Pointer, Presence},
        server::Live,
        session::{Session, Signal},
        terminals::{Sharing, Shell},
    },
    share,
    tailscale::{CliTailscaleProvider, FakeTailnet, TailscaleProvider},
    terminal::Terminal,
};
use tauri::{AppHandle, Manager, ipc::Channel};

use crate::{agents::Agents, arguments::Arguments, tray};

/// What a window sends all the time. It is done in order, on a thread of its own, so that neither
/// the window nor the main thread ever waits for a project.
pub enum Work {
    Edit {
        id: String,
        file: String,
        version: String,
        update: String,
    },
    Present(String, Box<Presence>),
    Point(String, Option<Pointer>),
    /// Tells when everything before it is done.
    Done(mpsc::Sender<()>),
}

#[derive(Default)]
struct Window {
    /// Nothing until its page listens, which may be after it said what it shows.
    signals: Option<Channel<Vec<Signal>>>,
    /// The project it shows.
    shows: Option<String>,
}

pub struct LiveProjects {
    data_dir: PathBuf,
    tailnet: Mutex<Option<Arc<dyn TailscaleProvider>>>,
    live: Arc<OnceLock<Arc<Live>>>,
    windows: Arc<Mutex<HashMap<String, Window>>>,
    work: OnceLock<mpsc::Sender<Work>>,
    /// Whether projects stay live when the last window closes.
    pub keeps_running: AtomicBool,
}

impl LiveProjects {
    pub fn new(data_dir: PathBuf, arguments: &Arguments) -> Result<Self> {
        let tailnet: Arc<dyn TailscaleProvider> = match &arguments.fake_tailnet {
            Some((file, ip)) => Arc::new(FakeTailnet::new(file, *ip)?),
            None => Arc::new(CliTailscaleProvider),
        };
        Ok(Self {
            data_dir,
            tailnet: Mutex::new(Some(tailnet)),
            live: Arc::default(),
            windows: Arc::default(),
            work: OnceLock::new(),
            keeps_running: AtomicBool::new(true),
        })
    }

    /// Starts nothing that uses the network by itself.
    pub fn live(&self, app: &AppHandle) -> &Arc<Live> {
        self.live.get_or_init(|| {
            let (tell, told) = mpsc::channel();
            let windows = Arc::clone(&self.windows);
            let app = app.clone();
            thread::spawn(move || pass_on(&told, &windows, &app));
            let tailnet = lock(&self.tailnet)
                .take()
                .unwrap_or_else(|| Arc::new(CliTailscaleProvider));
            Live::new(
                tailnet,
                &self.data_dir.join("live"),
                Arc::new(move |signal| drop(tell.send(signal))),
            )
        })
    }

    pub fn if_started(&self) -> Option<&Arc<Live>> {
        self.live.get()
    }

    pub fn index_filter(&self, root: PathBuf) -> marrow_host::index::keeper::Filter {
        let live = Arc::downgrade(&self.live);
        Arc::new(move || {
            let Some(live) = live.upgrade() else {
                return share::FilterConfig::default();
            };
            live.get()
                .and_then(|live| {
                    live.sessions()
                        .into_iter()
                        .find(|session| session.root == root)
                })
                .map(|session| session.filter())
                .unwrap_or_default()
        })
    }

    pub fn session(&self, id: &str) -> Result<Arc<Session>> {
        self.live
            .get()
            .ok_or_else(|| Error::unknown("This project is not live"))?
            .session(id)
    }

    pub fn subscribe(&self, window: &str, signals: Channel<Vec<Signal>>) {
        let mut windows = lock(&self.windows);
        windows.entry(window.to_owned()).or_default().signals = Some(signals);
    }

    pub fn show(&self, window: &str, id: Option<String>) {
        let mut windows = lock(&self.windows);
        windows.entry(window.to_owned()).or_default().shows = id;
    }

    /// Its window is gone, so nobody there sees or does anything in the project.
    pub fn closed(&self, window: &str) {
        let shows = lock(&self.windows)
            .remove(window)
            .and_then(|window| window.shows);
        if let Some(session) = shows.and_then(|id| self.session(&id).ok()) {
            session.present(Presence::default());
            session.point(None);
        }
    }

    pub fn work(&self, app: &AppHandle, work: Work) {
        let queue = self.work.get_or_init(|| {
            let (send, receive) = mpsc::channel();
            let live = Arc::clone(self.live(app));
            thread::spawn(move || do_work(&receive, &live));
            send
        });
        queue.send(work).ok();
    }

    /// Whether something here is live for others, so that Marrow should not simply end.
    pub fn is_hosting(&self) -> bool {
        self.live.get().is_some_and(|live| {
            let sessions = live.sessions();
            sessions.iter().any(|session| session.is_host())
        })
    }

    /// Marrow moved or changed something itself, so nobody has to notice it.
    pub fn moved(&self, from: &Path, to: &Path) {
        self.within(from, |session, path| {
            if let Some(to) = share::relative(&session.root, to) {
                session.moved(&path, &to);
            }
        });
    }

    /// A backup or Git is about to replace files in a folder.
    pub fn goes_back(&self, folder: &Path) {
        let Some(live) = self.live.get() else {
            return;
        };
        for session in live.sessions() {
            if session.root.starts_with(folder) || folder.starts_with(&session.root) {
                session.goes_back();
            }
        }
    }

    pub fn touched(&self, path: &Path) {
        self.within(path, |session, path| session.touched([path]));
    }

    fn within(&self, path: &Path, act: impl Fn(&Session, String)) {
        let Some(live) = self.live.get() else {
            return;
        };
        for session in live.sessions() {
            if let Some(relative) = share::relative(&session.root, path) {
                act(&session, relative);
            }
        }
    }

    pub fn close(&self) {
        if let Some(work) = self.work.get() {
            let (tell, done) = mpsc::channel();
            work.send(Work::Done(tell)).ok();
            done.recv_timeout(std::time::Duration::from_secs(5)).ok();
        }
        if let Some(live) = self.live.get() {
            live.close();
        }
    }
}

/// Tells the windows what happened, as much as there is at once.
fn pass_on(
    told: &mpsc::Receiver<Signal>,
    windows: &Mutex<HashMap<String, Window>>,
    app: &AppHandle,
) {
    while let Ok(first) = told.recv() {
        let signals = newest(std::iter::once(first).chain(told.try_iter()).collect());
        let changes_tray = signals
            .iter()
            .any(|signal| matches!(signal, Signal::Changed { .. }));
        for window in lock(windows).values() {
            let wanted: Vec<_> = signals
                .iter()
                .filter(|signal| match signal.about() {
                    Some((id, true)) => window.shows.as_deref() == Some(id),
                    _ => true,
                })
                .cloned()
                .collect();
            if !wanted.is_empty()
                && let Some(signals) = &window.signals
            {
                signals.send(wanted).ok();
            }
        }
        for_agents(&signals, app);
        if changes_tray {
            tray::update(app);
        }
    }
}

fn for_agents(signals: &[Signal], app: &AppHandle) {
    let agents = app.state::<Agents>();
    let projects = app.state::<LiveProjects>();
    let Some(live) = projects.if_started() else {
        return;
    };
    let is_new = |signal: &Signal| matches!(signal, Signal::Changed { .. } | Signal::Servers);
    if signals.iter().any(is_new) {
        agents.follow(&live.sessions());
    }
    for signal in signals {
        if let Signal::Agents { id } = signal
            && let Ok(session) = live.session(id)
        {
            agents.hear(&session);
        }
    }
}

/// Leaves out what is no longer true, and what is said twice.
fn newest(signals: Vec<Signal>) -> Vec<Signal> {
    if signals.len() == 1 {
        return signals;
    }
    let mut known = HashSet::new();
    let mut kept: Vec<_> = signals
        .into_iter()
        .rev()
        .filter(|signal| {
            let key = match signal {
                Signal::Servers => (0, String::new(), 0),
                Signal::Changed { id } => (1, id.clone(), 0),
                Signal::Files { id } => (2, id.clone(), 0),
                Signal::Terminals { id } => (3, id.clone(), 0),
                Signal::Presence { id, who, .. } => (4, id.clone(), *who),
                Signal::Pointer { id, who, .. } => (5, id.clone(), *who),
                Signal::Agents { id } => (6, id.clone(), 0),
                _ => return true,
            };
            known.insert(key)
        })
        .collect();
    kept.reverse();
    kept
}

fn do_work(queue: &mpsc::Receiver<Work>, live: &Arc<Live>) {
    while let Ok(first) = queue.recv() {
        let mut waiting: VecDeque<_> = std::iter::once(first).chain(queue.try_iter()).collect();
        while let Some(work) = waiting.pop_front() {
            match work {
                Work::Edit {
                    id,
                    file,
                    version,
                    update,
                } => {
                    if let Ok(session) = live.session(&id)
                        && let Err(error) = session.edit(&file, &version, &update)
                    {
                        session.refused(&file, &error.message);
                    }
                }
                // Only the newest place counts.
                Work::Present(id, presence) => {
                    let is_old = waiting
                        .iter()
                        .any(|later| matches!(later, Work::Present(other, _) if *other == id));
                    if !is_old && let Ok(session) = live.session(&id) {
                        session.present(*presence);
                    }
                }
                Work::Point(id, pointer) => {
                    let is_old = waiting
                        .iter()
                        .any(|later| matches!(later, Work::Point(other, _) if *other == id));
                    if !is_old && let Ok(session) = live.session(&id) {
                        session.point(pointer);
                    }
                }
                Work::Done(tell) => drop(tell.send(())),
            }
        }
    }
}

/// The last output of a terminal: what the window may not have drawn yet. With it a terminal can
/// be shared without a gap between what the window shows and what is sent from then on.
#[derive(Default)]
pub struct Tail {
    waiting: VecDeque<String>,
    /// How many characters came before `waiting`, counted as the window counts them.
    start: usize,
    shared: Option<Shared>,
}

struct Shared {
    session: Arc<Session>,
    id: String,
}

fn units(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.encode_utf16().count()
    }
}

/// Behind a shared terminal. It holds on to nothing, so the program ends with its window.
struct Keys(Weak<Terminal>);

impl Shell for Keys {
    fn write(&self, bytes: &[u8]) -> Result<()> {
        self.0
            .upgrade()
            .ok_or_else(|| Error::unknown("This terminal has ended"))?
            .write(bytes)
    }
}

impl Tail {
    pub fn printed(&mut self, data: &str) {
        if let Some(shared) = &self.shared {
            shared.session.printed(&shared.id, data.as_bytes());
        }
        self.waiting.push_back(data.to_owned());
    }

    pub fn drawn(&mut self, characters: usize) {
        // Whole pieces only. What is too much is left out when the terminal is shared.
        let mut left = characters;
        while let Some(first) = self.waiting.front() {
            let length = units(first);
            if length > left {
                break;
            }
            left -= length;
            self.start += length;
            self.waiting.pop_front();
        }
        if left > 0
            && let Some(first) = self.waiting.front_mut()
        {
            let mut passed = 0;
            let at = first
                .char_indices()
                .find(|(_, letter)| {
                    let is_enough = passed >= left;
                    passed += letter.len_utf16();
                    is_enough
                })
                .map_or(first.len(), |(at, _)| at);
            self.start += left;
            *first = first.split_off(at);
        }
    }

    /// `screen` draws what the window shows, after it drew `drawn` characters in all.
    pub fn share(
        &mut self,
        session: &Arc<Session>,
        terminal: &Arc<Terminal>,
        what: ToShare,
    ) -> String {
        self.stop();
        let mut skip = what.drawn.saturating_sub(self.start);
        let mut now = what.screen.into_bytes();
        for text in &self.waiting {
            let length = units(text);
            if skip >= length {
                skip -= length;
                continue;
            }
            let mut passed = 0;
            for letter in text.chars() {
                if passed >= skip {
                    let mut buffer = [0; 4];
                    now.extend_from_slice(letter.encode_utf8(&mut buffer).as_bytes());
                }
                passed += letter.len_utf16();
            }
            skip = 0;
        }
        let id = session.share_terminal(
            what.number,
            (&what.title, &what.shell),
            (what.cols, what.rows),
            what.sharing,
            &now,
            Arc::new(Keys(Arc::downgrade(terminal))),
        );
        self.shared = Some(Shared {
            session: Arc::clone(session),
            id: id.clone(),
        });
        id
    }

    pub fn stop(&mut self) {
        if let Some(shared) = self.shared.take() {
            shared.session.stop_sharing(&shared.id);
        }
    }

    pub fn is_shared_as(&self, name: &str) -> bool {
        self.shared.as_ref().is_some_and(|shared| shared.id == name)
    }

    pub fn with(&self, act: impl Fn(&Session, &str)) {
        if let Some(shared) = &self.shared {
            act(&shared.session, &shared.id);
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToShare {
    #[serde(default)]
    pub number: u32,
    pub title: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    pub sharing: Sharing,
    pub screen: String,
    pub drawn: usize,
}

pub fn keeps_running(projects: &LiveProjects) -> bool {
    projects.keeps_running.load(Ordering::Relaxed) && projects.is_hosting()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_drawn_is_forgotten_and_the_rest_is_not() {
        let mut tail = Tail::default();
        tail.printed("abc");
        tail.printed("d😀f");
        tail.drawn(4);
        assert_eq!(tail.waiting, ["😀f"]);
        assert_eq!(tail.start, 4);
        tail.drawn(2);
        assert_eq!(tail.waiting, ["f"]);
        tail.drawn(1);
        assert!(tail.waiting.is_empty());
        assert_eq!(tail.start, 7);
    }

    #[test]
    fn only_the_newest_place_is_passed_on() {
        let pointer = |who| Signal::Pointer {
            id: "a".to_owned(),
            who,
            pointer: None,
        };
        let changed = || Signal::Changed { id: "a".to_owned() };
        let kept = newest(vec![
            pointer(1),
            changed(),
            pointer(2),
            pointer(1),
            changed(),
        ]);
        assert_eq!(kept.len(), 3);
        assert!(matches!(kept[1], Signal::Pointer { who: 1, .. }));
        assert!(matches!(kept[2], Signal::Changed { .. }));
    }
}
