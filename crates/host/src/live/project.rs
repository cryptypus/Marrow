//! One live project on this computer: keeps the shared state and the folder on the disk in step.
//!
//! The two rules that keep work safe:
//! - Before a file is written, it must still be what was last seen there. If not, that change is
//!   taken in first and merged.
//! - What is about to be replaced by someone else's version is kept in `versions` first.
//!
//! Nothing here waits for the network. Reading and writing files is split into steps, so that the
//! lock around a project is never held for long: ask for a [`Job`], do it, report back.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

use serde::{Deserialize, Serialize};

use super::{
    net::lock,
    state::{Content, Delta, Digest, FileId, Kind, Stamp, State, Version, name_key},
    store::{Event, History, Journal, Pack, Resolution, Standing, compress, load, now, save},
    text::{self, Edit, Form, Text, differences},
};
use crate::{
    Error, Result,
    share::{self, Entry, FilterConfig, OWN, Rules, digest},
};

/// Text up to this size is kept as it was before its first edit, to compare a change with.
const KEEP_ORIGINAL: usize = 1024 * 1024;
/// How long a program may take between reading a file and writing it.
const RECENT: Duration = Duration::from_secs(20);
const HALF_WRITTEN: Duration = Duration::from_millis(30);
/// A file that is gone may only be in the middle of being saved.
const REALLY_GONE: Duration = Duration::from_millis(250);

/// Edits or a whole document, as Yjs writes them.
type Update = Vec<u8>;

/// A file as it was last seen, or written, on this disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct OnDisk {
    path: String,
    size: u64,
    modified: u64,
    digest: Option<Digest>,
    /// Which version of the file this is.
    version: Option<Stamp>,
    /// The document as it was when the file was written, to find out what another program changed.
    #[serde(skip)]
    written: Option<Vec<u8>>,
}

#[derive(Serialize, Deserialize)]
enum Entry_ {
    Change(Delta),
    Seen(FileId, OnDisk),
    Unseen(FileId),
    Apart(String, FileId, Stamp, Vec<u8>),
}

/// Texts as they were when the connection to someone ended, once they were changed without them.
type Bases = HashMap<FileId, (Stamp, Vec<u8>)>;

/// A text that was changed on both sides, while the changes of the other side still come in.
struct Joined {
    /// Before any of theirs.
    mine: String,
    theirs: Text,
    /// Its place in the history, once there is something to say.
    entry: Option<u64>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    format: u32,
    files: Vec<Delta>,
    seen: Vec<(FileId, OnDisk)>,
    apart: BTreeMap<String, Bases>,
}

const FORMAT: u32 = 1;

/// A project that several threads use. What someone waits for goes before work in the background,
/// which a plain lock does not promise.
pub struct Shared {
    project: Mutex<Project>,
    waiting: AtomicUsize,
    turn: Mutex<()>,
}

impl Shared {
    pub fn new(project: Project) -> Self {
        Self {
            project: Mutex::new(project),
            waiting: AtomicUsize::new(0),
            turn: Mutex::new(()),
        }
    }

    /// For typing, opening a file, and edits that arrive.
    pub fn now(&self) -> MutexGuard<'_, Project> {
        self.waiting.fetch_add(1, Ordering::Relaxed);
        let project = lock(&self.project);
        self.waiting.fetch_sub(1, Ordering::Relaxed);
        project
    }

    /// For everything else. Hold it only for a short time.
    pub fn later(&self) -> MutexGuard<'_, Project> {
        // One at a time, so that whoever is in a hurry never waits for more than one of them.
        let _turn = lock(&self.turn);
        let start = Instant::now();
        while self.waiting.load(Ordering::Relaxed) > 0 && start.elapsed().as_millis() < 50 {
            thread::sleep(Duration::from_micros(100));
        }
        lock(&self.project)
    }

    #[cfg(test)]
    pub fn into_inner(self) -> Project {
        self.project
            .into_inner()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Where the bytes of a version are, to read them without holding the project.
pub enum Source {
    Bytes(Vec<u8>),
    Disk(PathBuf, Digest),
    /// Nobody has looked into it yet.
    Unread(PathBuf),
}

/// The bytes of a file with everything worked out that takes time, so that it happens before the
/// project is held.
pub struct Ready {
    pub bytes: Vec<u8>,
    content: Content,
    form: Option<Form>,
    /// Without it a change from outside replaces the file instead of being merged.
    packed: Option<Vec<u8>>,
}

impl Ready {
    pub fn new(bytes: Vec<u8>) -> Self {
        let (content, form) = describe(&bytes, digest(&bytes));
        let packed = (content.kind == Kind::Text && bytes.len() <= KEEP_ORIGINAL)
            .then(|| compress(&bytes).ok())
            .flatten();
        Self {
            bytes,
            content,
            form,
            packed,
        }
    }
}

/// Something the windows may want to show.
#[derive(Debug, Clone)]
pub enum News {
    Text {
        file: FileId,
        version: Stamp,
        update: Vec<u8>,
        by: Arc<str>,
    },
    /// Another version is shown now, so the text has to be read again.
    Reload(FileId),
    Moved {
        from: String,
        to: String,
    },
    Removed {
        path: String,
        by: Arc<str>,
    },
    Listing,
    Resolved(Box<Resolution>),
}

/// A step on the disk. Do it with [`Job::run`] and give the result to [`Project::finish`].
#[derive(Debug)]
pub struct Job {
    file: FileId,
    root: PathBuf,
    /// What must be there now, or it has to be looked at first.
    expected: Option<OnDisk>,
    step: Step,
}

#[derive(Debug)]
enum Step {
    Remove,
    Move {
        to: String,
    },
    Folder {
        path: String,
    },
    Write {
        path: String,
        bytes: Vec<u8>,
        digest: Digest,
        version: Stamp,
        written: Option<Vec<u8>>,
        executable: bool,
    },
}

#[derive(Debug)]
pub enum Outcome {
    Done,
    Written {
        size: u64,
        modified: u64,
    },
    /// Another program was faster. Nothing was done.
    Changed(String),
    Failed(Error),
}

impl Job {
    /// Whether it only makes a file that was not there, so that many can be done at once.
    pub fn is_fresh(&self) -> bool {
        self.expected.is_none() && matches!(self.step, Step::Write { .. })
    }

    /// Makes files that were not there. `checked` keeps the folders that are known to be fine, so
    /// that a thousand files in one do not look a thousand times.
    pub fn run_fresh(&self, checked: &mut HashSet<PathBuf>) -> Outcome {
        let Step::Write {
            path,
            bytes,
            executable,
            ..
        } = &self.step
        else {
            return self.run();
        };
        let mut attempt = || -> Result<Outcome> {
            let likely = self.root.join(path);
            let is_checked = likely
                .parent()
                .is_some_and(|parent| checked.contains(parent));
            let place = if is_checked {
                share::clean_path(path)?;
                likely
            } else {
                share::place(&self.root, path)?
            };
            if !is_checked && let Some(parent) = place.parent() {
                fs::create_dir_all(parent)?;
                checked.insert(parent.to_owned());
            }
            // Quick, because a whole project comes in this way. A computer that loses its power
            // now leaves an empty file, which is recognised when it starts again.
            crate::files::has_room(&place)?;
            let mut file = match fs::File::create_new(&place) {
                Ok(file) => file,
                Err(_) if fs::symlink_metadata(&place).is_ok() => {
                    return Ok(Outcome::Changed(path.clone()));
                }
                Err(error) => return Err(error.into()),
            };
            if let Err(error) = file.write_all(bytes) {
                // Half a file would look like a change that someone made.
                drop(file);
                fs::remove_file(&place).ok();
                return Err(error.into());
            }
            if *executable {
                set_executable(&place, true);
            }
            // A write by another program right after this one has another time.
            file.set_modified(SystemTime::now()).ok();
            Ok(Outcome::Written {
                size: bytes.len() as u64,
                modified: share::modified(&file.metadata()?),
            })
        };
        attempt().unwrap_or_else(Outcome::Failed)
    }

    pub fn run(&self) -> Outcome {
        match self.attempt() {
            Ok(outcome) => outcome,
            Err(error) => Outcome::Failed(error),
        }
    }

    fn attempt(&self) -> Result<Outcome> {
        if let Some(expected) = &self.expected {
            let place = share::place(&self.root, &expected.path)?;
            match fs::symlink_metadata(&place) {
                Ok(meta) if meta.is_dir() => {}
                Ok(meta)
                    if share::modified(&meta) != expected.modified
                        || meta.len() != expected.size =>
                {
                    return Ok(Outcome::Changed(expected.path.clone()));
                }
                Ok(_) => {}
                // It is wanted elsewhere or not at all, so nothing is missing.
                Err(_) if matches!(self.step, Step::Remove | Step::Write { .. }) => {}
                Err(_) => return Ok(Outcome::Changed(expected.path.clone())),
            }
        }
        match &self.step {
            Step::Remove => {
                if let Some(expected) = &self.expected {
                    let place = share::place(&self.root, &expected.path)?;
                    if place.is_dir() {
                        fs::remove_dir(&place).ok();
                    } else if place.exists() {
                        fs::remove_file(&place)?;
                    }
                    self.leave_folder(&expected.path);
                }
                Ok(Outcome::Done)
            }
            Step::Move { to } => {
                let Some(expected) = &self.expected else {
                    return Ok(Outcome::Done);
                };
                let from = share::place(&self.root, &expected.path)?;
                let target = share::place(&self.root, to)?;
                if target.exists() && name_key(&expected.path) != name_key(to) {
                    return Ok(Outcome::Changed(to.clone()));
                }
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(from, target)?;
                self.leave_folder(&expected.path);
                Ok(Outcome::Done)
            }
            Step::Folder { path } => {
                fs::create_dir_all(share::place(&self.root, path)?)?;
                Ok(Outcome::Done)
            }
            Step::Write {
                path,
                bytes,
                executable,
                ..
            } => {
                if self.expected.is_none() {
                    return Ok(self.run_fresh(&mut HashSet::new()));
                }
                let place = share::place(&self.root, path)?;
                let expected = self.expected.as_ref();
                let is_expected = |now: &fs::Metadata| {
                    expected.is_some_and(|expected| {
                        share::modified(now) == expected.modified && now.len() == expected.size
                    })
                };
                if !place.exists() {
                    // It is gone, and what it was meanwhile is known.
                    return Ok(self.run_fresh(&mut HashSet::new()));
                }
                let Some(modified) = crate::files::write_over(&place, bytes, is_expected)? else {
                    return Ok(Outcome::Changed(path.clone()));
                };
                set_executable(&place, *executable);
                Ok(Outcome::Written {
                    size: bytes.len() as u64,
                    modified: share::time(modified),
                })
            }
        }
    }

    /// Removes folders that are empty now.
    fn leave_folder(&self, path: &str) {
        let mut path = path;
        while let Some((parent, _)) = path.rsplit_once('/') {
            if fs::remove_dir(self.root.join(parent)).is_err() {
                break;
            }
            path = parent;
        }
    }
}

#[cfg(unix)]
fn set_executable(place: &Path, executable: bool) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = fs::metadata(place) {
        let mode = meta.permissions().mode();
        let wanted = if executable {
            mode | 0o111
        } else {
            mode & !0o111
        };
        if mode != wanted {
            fs::set_permissions(place, fs::Permissions::from_mode(wanted)).ok();
        }
    }
}

#[cfg(not(unix))]
fn set_executable(_: &Path, _: bool) {}

/// The name on this disk. Windows cannot store some names that others can.
fn local_name(path: &str) -> String {
    if !cfg!(windows) {
        return path.to_owned();
    }
    let parts: Vec<String> = path
        .split('/')
        .map(|part| {
            let mut name: String = part
                .chars()
                .map(|letter| {
                    if "<>:\"|?*".contains(letter) {
                        '_'
                    } else {
                        letter
                    }
                })
                .collect();
            if name.ends_with(['.', ' ']) {
                name.push('_');
            }
            let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
            let is_device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || (stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit());
            if is_device {
                name.insert(0, '_');
            }
            name
        })
        .collect();
    parts.join("/")
}

/// The text of an open file, for a window.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Differences {
    /// In both, with another content.
    pub different: Vec<String>,
    /// Only in the folder that joins. In small letters, as names are compared.
    pub only_mine: Vec<String>,
    pub only_theirs: usize,
    pub same: usize,
    /// Not read by the host yet.
    pub unknown: usize,
}

pub struct Opened {
    pub file: FileId,
    pub version: Stamp,
    pub state: Vec<u8>,
    pub form: Form,
}

/// When a file was written, from which version, and what it was before.
type Written = (Instant, Stamp, Option<Vec<u8>>);

pub struct Project {
    pub root: PathBuf,
    dir: PathBuf,
    pub state: State,
    pub rules: Rules,
    seen: HashMap<FileId, OnDisk>,
    by_path: BTreeMap<String, FileId>,
    /// Bytes that were received and not written yet.
    received: HashMap<(FileId, Stamp), Arc<[u8]>>,
    /// Files whose bytes are still elsewhere, and the versions of them.
    missing: BTreeMap<FileId, BTreeSet<Stamp>>,
    to_write: BTreeSet<FileId>,
    unread: VecDeque<FileId>,
    gone: BTreeMap<FileId, Instant>,
    /// Files that something else took the place of on the disk, and how they were.
    displaced: Vec<(FileId, OnDisk)>,
    versions: Pack,
    journal: Journal,
    pub history: History,
    /// People who may only look do not send what they change on their own disk.
    pub may_edit: bool,
    /// Why something cannot be kept safe or written, such as a full disk.
    pub problem: Option<String>,
    /// The last full save did not work: when to try it again, and why.
    unsaved: Option<(Instant, String)>,
    /// Files that could not be written, when to try again, and why.
    failed: HashMap<FileId, (Instant, String)>,
    /// Changes made here that others have to get.
    outgoing: Vec<Delta>,
    news: Vec<News>,
    /// By the people that the connection to has ended.
    apart: BTreeMap<String, Bases>,
    /// What was already put together with someone who is just back.
    joined: HashMap<(String, FileId), Joined>,
    /// Edits that arrived before the file they are for.
    early: HashMap<FileId, Vec<(Delta, String)>>,
    /// Files of which something came before what was missing.
    pub incomplete: BTreeSet<FileId>,
    /// Files that a window showed. Only for these it wants to know about every change.
    pub open: HashSet<FileId>,
    /// When a text was first and last edited since it was written.
    typed: HashMap<FileId, (Instant, Instant)>,
    /// What files were before the last few times they were written. `None` is the original.
    recent: HashMap<FileId, VecDeque<Written>>,
    /// Files are written once nobody has typed in them for this long.
    pub quiet: Duration,
    /// Files that were here before the project came. Where the project has one of that name, it
    /// takes its place, and the others are left alone.
    before: HashSet<String>,
    /// Nothing is written until the differences to those files were looked at.
    pub is_held: bool,
    was_cut_off: bool,
    was_scanned: bool,
    /// Keeps a second Marrow from writing to the same files.
    guard: Option<fs::File>,
}

/// When a file that could not be written is tried again.
const RETRY: Duration = Duration::from_secs(2);

/// Waits until whoever used the project before has saved it.
fn hold(path: &Path) -> Result<fs::File> {
    let file = fs::File::create(path)?;
    let start = Instant::now();
    while file.try_lock().is_err() {
        if start.elapsed() > Duration::from_secs(10) {
            return Err(Error::unknown(
                "This project is live in another Marrow on this computer",
            ));
        }
        thread::sleep(Duration::from_millis(10));
    }
    Ok(file)
}

impl Project {
    /// Opens what is known about a project, or starts with nothing. `dir` is outside the project.
    pub fn open(root: &Path, dir: &Path, me: &str, config: FilterConfig) -> Result<Self> {
        fs::create_dir_all(dir)?;
        let running = dir.join("running");
        let was_cut_off = running.exists();
        let guard = hold(&running)?;
        let mut state = State::new(super::random::<u32>().max(2), me);
        let mut seen = HashMap::new();
        let mut apart = BTreeMap::new();
        if let Some(saved) = load::<Saved>(&dir.join("state"))
            && saved.format == FORMAT
        {
            for delta in &saved.files {
                state.merge(delta);
            }
            seen.extend(saved.seen);
            apart = saved.apart;
        }
        // What a save that was cut off had not taken in yet comes first.
        let old = dir.join("journal.old");
        let mut entries = if old.exists() {
            Journal::open::<Entry_>(&old)?.1
        } else {
            Vec::new()
        };
        let (journal, newer) = Journal::open::<Entry_>(&dir.join("journal"))?;
        entries.extend(newer);
        for entry in entries {
            match entry {
                Entry_::Change(delta) => drop(state.merge(&delta)),
                Entry_::Seen(id, on_disk) => drop(seen.insert(id, on_disk)),
                Entry_::Unseen(id) => drop(seen.remove(&id)),
                Entry_::Apart(who, id, at, base) => {
                    apart
                        .entry(who)
                        .or_insert_with(Bases::new)
                        .insert(id, (at, base));
                }
            }
        }
        let by_path = seen
            .iter()
            .map(|(id, on_disk)| (name_key(&on_disk.path), *id))
            .collect();
        let mut project = Self {
            root: root.to_owned(),
            dir: dir.to_owned(),
            state,
            rules: Rules::new(root, config),
            seen,
            by_path,
            received: HashMap::new(),
            missing: BTreeMap::new(),
            to_write: BTreeSet::new(),
            unread: VecDeque::new(),
            gone: BTreeMap::new(),
            displaced: Vec::new(),
            versions: Pack::open(&dir.join("versions"))?,
            journal,
            history: History::open(&dir.join("history.jsonl")),
            may_edit: true,
            problem: None,
            unsaved: None,
            failed: HashMap::new(),
            outgoing: Vec::new(),
            news: Vec::new(),
            apart,
            joined: HashMap::new(),
            early: HashMap::new(),
            incomplete: BTreeSet::new(),
            open: HashSet::new(),
            typed: HashMap::new(),
            recent: HashMap::new(),
            quiet: Duration::ZERO,
            before: load(&dir.join("before")).unwrap_or_default(),
            is_held: dir.join("held").exists(),
            was_cut_off,
            was_scanned: false,
            guard: Some(guard),
        };
        project.was_scanned = !project.state.is_empty();
        let ids: Vec<_> = project.state.ids().collect();
        for id in ids {
            project.look_at(id);
            project.keep_old_disk_text(id);
        }
        Ok(project)
    }

    /// Keeps what is on the disk of a file whose edits are not all there, because only with that
    /// text can a change by another program be told from edits that were not written yet.
    fn keep_disk_text(&mut self, id: FileId, bytes: &[u8]) {
        if let Some(seen) = self.seen.get(&id)
            && seen.written.is_none()
            && let Some(key) = seen.digest
        {
            self.versions.put_as(key, bytes).ok();
        }
    }

    fn keep_old_disk_text(&mut self, id: FileId) {
        let Some(seen) = self.seen.get(&id) else {
            return;
        };
        let Some(at) = seen.version.filter(|at| self.state.has_edits(id, *at)) else {
            return;
        };
        let place = self.root.join(&seen.path);
        let is_known = self.state.get(id).is_some_and(|file| {
            let mut versions = file.versions.iter();
            versions.any(|version| {
                version.at == at && version.content.map(|content| content.digest) == seen.digest
            })
        });
        if !is_known
            && let Ok(bytes) = fs::read(place)
            && Some(digest(&bytes)) == self.seen.get(&id).and_then(|seen| seen.digest)
        {
            self.keep_disk_text(id, &bytes);
        }
    }

    /// Saves everything in one piece and empties the journal.
    pub fn save(&mut self) -> Result<()> {
        let mut ids: Vec<_> = self.state.ids().collect();
        ids.sort_unstable();
        let files = ids
            .into_iter()
            .filter_map(|id| self.state.whole(id, &[]))
            .collect();
        let saved = Saved {
            format: FORMAT,
            files,
            seen: self.seen.iter().map(|(id, on)| (*id, on.clone())).collect(),
            apart: self.apart.clone(),
        };
        save(&self.dir.join("state"), &saved)?;
        self.journal.clear()?;
        fs::remove_file(self.dir.join("journal.old")).ok();
        Ok(())
    }

    /// Like [`Project::save`], in small steps, so that nobody waits for it.
    pub fn save_slowly(shared: &Shared) -> Result<()> {
        let (dir, mut ids) = {
            let mut project = shared.later();
            let old = project.dir.join("journal.old");
            if old.exists() {
                // An earlier one did not finish. Everything at once is safe.
                return project.save();
            }
            let path = project.dir.join("journal");
            if !project.journal.turn(&path, &old)? {
                return Ok(());
            }
            let ids: Vec<_> = project.state.ids().collect();
            (project.dir.clone(), ids)
        };
        // What changes from here on is in the new journal, so it does not matter which of the
        // files are saved before it and which after.
        ids.sort_unstable();
        let mut saved = Saved {
            format: FORMAT,
            files: Vec::with_capacity(ids.len()),
            seen: Vec::with_capacity(ids.len()),
            apart: BTreeMap::new(),
        };
        for some in ids.chunks(200) {
            let mut project = shared.later();
            for id in some {
                saved.files.extend(project.state.whole(*id, &[]));
                if let Some(seen) = project.seen.get(id) {
                    saved.seen.push((*id, seen.clone()));
                }
            }
        }
        saved.apart.clone_from(&shared.later().apart);
        save(&dir.join("state"), &saved)?;
        fs::remove_file(dir.join("journal.old"))?;
        Ok(())
    }

    /// Saves, and remembers to try again if that is not possible now.
    pub fn save_or_later(shared: &Shared) {
        let outcome = Self::save_slowly(shared);
        shared.later().was_saved(outcome);
    }

    fn was_saved(&mut self, outcome: Result<()>) {
        self.unsaved = outcome
            .err()
            .map(|error| (Instant::now() + RETRY, error.message));
    }

    pub fn close(&mut self) -> Result<()> {
        self.history.settle();
        self.save()?;
        self.release();
        fs::remove_file(self.dir.join("running")).ok();
        Ok(())
    }

    pub fn release(&mut self) {
        self.guard = None;
    }

    /// Tries again what the disk did not take. Says whether something is still waiting.
    pub fn settle_disk(&mut self) -> bool {
        self.history.settle();
        let is_kept = self.versions.settle();
        !(self.journal.settle() && is_kept)
    }

    /// Why something cannot be kept safe or written, such as a full disk.
    pub fn trouble(&self) -> Option<String> {
        let unsaved = self.journal.trouble().or(self.versions.trouble());
        unsaved
            .map(|why| {
                format!(
                    "Changes are only in memory until there is room for them on the disk. {why}"
                )
            })
            .or_else(|| self.unsaved.as_ref().map(|(_, why)| why.clone()))
            .or_else(|| self.problem.clone())
    }

    /// Whether the journal has become so long that a start would take a while.
    pub fn should_save(&self) -> bool {
        let again = self.unsaved.as_ref();
        again.is_some_and(|(when, _)| Instant::now() >= *when)
            || self.journal.size() > 64 * 1024 * 1024
    }

    pub fn take_outgoing(&mut self) -> Vec<Delta> {
        std::mem::take(&mut self.outgoing)
    }

    pub fn take_news(&mut self) -> Vec<News> {
        let mut news = std::mem::take(&mut self.news);
        let mut is_listed = false;
        news.retain(|item| match item {
            News::Reload(id) | News::Text { file: id, .. } => self.open.contains(id),
            News::Listing => !std::mem::replace(&mut is_listed, true),
            _ => true,
        });
        news
    }

    fn note(&mut self, entry: &Entry_) {
        if let Err(error) = self.journal.add(entry) {
            self.problem = Some(format!("Changes cannot be kept safe: {error}"));
        }
    }

    /// A change made here: kept in the journal before anything else happens to it.
    fn made(&mut self, delta: Delta) {
        let entry = Entry_::Change(delta);
        self.note(&entry);
        if let Entry_::Change(delta) = entry {
            self.look_at(delta.id);
            for other in self.state.take_affected() {
                self.look_at(other);
            }
            self.outgoing.push(delta);
        }
    }

    fn saw(&mut self, id: FileId, on_disk: OnDisk) {
        self.note(&Entry_::Seen(id, on_disk.clone()));
        self.saw_quietly(id, on_disk);
    }

    fn saw_quietly(&mut self, id: FileId, on_disk: OnDisk) {
        if let Some(old) = self.seen.get(&id) {
            let key = name_key(&old.path);
            if self.by_path.get(&key) == Some(&id) {
                self.by_path.remove(&key);
            }
        }
        let before = self.by_path.insert(name_key(&on_disk.path), id);
        self.seen.insert(id, on_disk);
        // Another file is in this place now, so the one that was here is gone.
        if let Some(other) = before.filter(|other| *other != id) {
            self.gone.remove(&other);
            if let Some(seen) = self.seen.remove(&other) {
                self.note(&Entry_::Unseen(other));
                self.displaced.push((other, seen));
            }
        }
    }

    fn unsaw(&mut self, id: FileId) {
        if let Some(old) = self.seen.remove(&id) {
            let key = name_key(&old.path);
            if self.by_path.get(&key) == Some(&id) {
                self.by_path.remove(&key);
            }
            self.note(&Entry_::Unseen(id));
        }
    }

    /// Finds out what has to happen for a file: write it, or get its bytes.
    fn look_at(&mut self, id: FileId) {
        self.missing.remove(&id);
        let Some(file) = self.state.get(id) else {
            return;
        };
        if file.exists() {
            let lacking: BTreeSet<Stamp> = file
                .current()
                .into_iter()
                .filter(|version| self.lacks(id, version))
                .map(|version| version.at)
                .collect();
            if !lacking.is_empty() {
                self.missing.insert(id, lacking);
            }
        }
        self.to_write.insert(id);
    }

    fn is_folder(&self, id: FileId) -> bool {
        self.state.get(id).and_then(super::state::File::kind) == Some(Kind::Folder)
    }

    fn lacks(&self, id: FileId, version: &Version) -> bool {
        let Some(content) = version.content else {
            // Whoever has the file has not read it yet. Here it would be on the disk.
            return !self.seen.contains_key(&id);
        };
        if content.kind == Kind::Folder || content.size == 0 {
            return false;
        }
        let on_disk = self.seen.get(&id).and_then(|seen| seen.digest);
        !(self.received.contains_key(&(id, version.at))
            || on_disk == Some(content.digest)
            || self.versions.has(&content.digest)
            || self.state.is_loaded(id, version.at))
    }

    /// Files whose bytes have to come from someone else.
    pub fn is_missing(&self, id: FileId) -> bool {
        self.missing.contains_key(&id)
    }

    pub fn missing(&self) -> impl Iterator<Item = (FileId, Stamp)> + '_ {
        self.missing
            .iter()
            .flat_map(|(id, versions)| versions.iter().map(|at| (*id, *at)))
    }

    pub fn missing_count(&self) -> usize {
        self.missing.len()
    }

    // The disk, seen as a whole.

    /// Takes in what a scan of the project found, in small steps. `after` is called after each.
    pub fn scanned(shared: &Shared, entries: &[Entry], after: impl Fn(&mut Self)) {
        // The file that is open when the project goes live comes before the first scan.
        let is_first = {
            let mut project = shared.later();
            project.may_edit && !std::mem::replace(&mut project.was_scanned, true)
        };
        let mut present = HashSet::new();
        let mut full: HashSet<&str> = HashSet::new();
        for entry in entries.iter().filter(|entry| !entry.folder) {
            let mut path = entry.path.as_str();
            while let Some((parent, _)) = path.rsplit_once('/') {
                if !full.insert(parent) {
                    break;
                }
                path = parent;
            }
        }
        let mut changed = Vec::new();
        for some in entries.chunks(200) {
            let mut project = shared.later();
            for entry in some {
                let key = name_key(&entry.path);
                let known = project.by_path.get(&key).copied();
                match known {
                    Some(id) => {
                        project.gone.remove(&id);
                        let Some(seen) = project.seen.get(&id) else {
                            continue;
                        };
                        let same = seen.size == entry.size && seen.modified == entry.modified;
                        if !entry.folder && (!same || seen.path != entry.path) {
                            changed.push(entry.path.clone());
                        }
                    }
                    // Only folders without files need an entry of their own.
                    None if entry.folder && full.contains(entry.path.as_str()) => {}
                    None if project.before.contains(&key)
                        && project.state.at_path(&entry.path).is_none() => {}
                    None if is_first => project.found(entry),
                    None => changed.push(entry.path.clone()),
                }
                present.insert(key);
            }
            after(&mut project);
        }
        let known: Vec<_> = {
            let project = shared.later();
            let known = project.by_path.iter();
            known.map(|(key, id)| (key.clone(), *id)).collect()
        };
        let mut lost = known;
        lost.retain(|(key, _)| !present.contains(key) && !key.contains(OWN));
        for some in lost.chunks(200) {
            let mut project = shared.later();
            for (key, id) in some {
                // It may have come or moved since the scan.
                let place = project
                    .seen
                    .get(id)
                    .map(|seen| project.root.join(&seen.path));
                if project.by_path.get(key) == Some(id)
                    && place.is_some_and(|place| !place.exists())
                {
                    project.gone.entry(*id).or_insert_with(Instant::now);
                }
            }
        }
        if is_first {
            shared.later().news.push(News::Listing);
            Self::save_or_later(shared);
        }
        for some in changed.chunks(16) {
            let mut project = shared.later();
            project.touched(some);
            after(&mut project);
        }
    }

    /// Everything at or below a path, by the keys of `by_path`.
    fn at_or_below(&self, path: &str) -> Vec<FileId> {
        let key = name_key(path);
        let inside = format!("{key}/");
        let below = self
            .by_path
            .range(inside.clone()..)
            .take_while(|(known, _)| known.starts_with(&inside))
            .map(|(_, id)| *id);
        self.by_path
            .get(&key)
            .copied()
            .into_iter()
            .chain(below)
            .collect()
    }

    /// A file that was there before the project went live. Its content is read later.
    fn found(&mut self, entry: &Entry) {
        let form = Form {
            executable: entry.executable,
            ..Form::default()
        };
        let folder = Content {
            kind: Kind::Folder,
            digest: Digest::default(),
            size: 0,
        };
        let delta = self
            .state
            .create(&entry.path, form, entry.folder.then_some(folder));
        let version = delta.versions.first().map(|version| version.at);
        self.saw_quietly(
            delta.id,
            OnDisk {
                path: entry.path.clone(),
                size: entry.size,
                modified: entry.modified,
                digest: None,
                version,
                written: None,
            },
        );
        if !entry.folder {
            self.unread.push_back(delta.id);
        }
        self.outgoing.push(delta);
    }

    /// The next file to read, or the one asked for. Read it, and call [`Project::read`].
    pub fn next_unread(&mut self, wanted: Option<FileId>) -> Option<(FileId, PathBuf)> {
        if let Some(id) = wanted {
            return self.unread_place(id).map(|place| (id, place));
        }
        while let Some(id) = self.unread.pop_front() {
            if let Some(place) = self.unread_place(id) {
                return Some((id, place));
            }
        }
        None
    }

    fn unread_place(&self, id: FileId) -> Option<PathBuf> {
        let version = self.state.get(id)?.shown()?;
        let seen = self.seen.get(&id)?;
        version
            .content
            .is_none()
            .then(|| self.root.join(&seen.path))
    }

    pub fn unread_count(&self) -> usize {
        self.unread.len()
    }

    /// Records what a file holds. Its bytes may have changed since the scan, which is fine.
    pub fn read(&mut self, id: FileId, ready: &Ready, modified: u64) {
        let Some(at) = self
            .state
            .get(id)
            .and_then(|file| {
                file.versions
                    .iter()
                    .find(|version| version.content.is_none())
            })
            .map(|version| version.at)
        else {
            return;
        };
        let content = ready.content;
        self.keep_ready(ready);
        if let Some(delta) = self.state.describe(id, at, content) {
            self.note(&Entry_::Change(delta.clone()));
            self.outgoing.push(delta);
        }
        if let Some(seen) = self.seen.get(&id) {
            let seen = OnDisk {
                size: content.size,
                modified,
                digest: Some(content.digest),
                path: seen.path.clone(),
                version: Some(at),
                written: None,
            };
            self.saw(id, seen);
        }
        self.set_form(id, ready.form);
    }

    fn keep_ready(&mut self, ready: &Ready) {
        if let Some(packed) = &ready.packed {
            self.versions.put_packed(ready.content.digest, packed).ok();
        }
    }

    fn keep_original(&mut self, content: Content, bytes: &[u8]) {
        if content.kind == Kind::Text && bytes.len() <= KEEP_ORIGINAL {
            // Without it a change from outside replaces the file instead of being merged.
            self.versions.put_as(content.digest, bytes).ok();
        }
    }

    pub fn set_line_ends(&mut self, path: &str, crlf: bool) -> Result<()> {
        let id = self
            .id_at(path)
            .filter(|_| self.may_edit)
            .ok_or_else(|| Error::unknown("This file cannot be changed"))?;
        let form = self.state.get(id).map(|file| file.form.value);
        self.set_form(id, form.map(|form| Form { crlf, ..form }));
        self.to_write.insert(id);
        Ok(())
    }

    fn set_form(&mut self, id: FileId, form: Option<Form>) {
        let Some(old) = self.state.get(id).map(|file| file.form.value) else {
            return;
        };
        let Some(form) = form else { return };
        let form = Form {
            executable: old.executable,
            ..form
        };
        if form != old
            && let Ok(delta) = self.state.reform(id, form)
        {
            self.made(delta);
        }
    }

    // Changes by other programs.

    /// Looks at paths where something happened. Files that are gone are looked at once more.
    pub fn touched(&mut self, paths: &[String]) {
        let mut appeared = Vec::new();
        for path in paths {
            if path.contains(OWN) || path.ends_with(crate::files::TEMPORARY) {
                continue;
            }
            if let Some(folder) = path.strip_suffix(".gitignore") {
                self.rules.read_ignore(folder.trim_end_matches('/'));
            }
            let place = self.root.join(path);
            let known = self.by_path.get(&name_key(path)).copied();
            let Ok(meta) = fs::symlink_metadata(&place) else {
                self.vanished(path);
                continue;
            };
            if meta.is_dir() {
                // A folder with files that are known already tells about each new one itself.
                if self.rules.allows(path, true).is_ok()
                    && known.is_none()
                    && !self.has_inside(path)
                {
                    let entries = share::scan(&mut self.rules, path);
                    let is_empty = entries.iter().all(|entry| entry.folder);
                    let news: Vec<_> = entries
                        .into_iter()
                        .filter(|entry| !entry.folder || is_empty)
                        .filter(|entry| !self.by_path.contains_key(&name_key(&entry.path)))
                        .collect();
                    if is_empty && news.is_empty() {
                        appeared.push((path.clone(), None, meta));
                    }
                    for entry in news {
                        if let Ok(meta) = fs::symlink_metadata(self.root.join(&entry.path)) {
                            let bytes = (!entry.folder)
                                .then(|| fs::read(self.root.join(&entry.path)).ok())
                                .flatten();
                            if entry.folder || bytes.is_some() {
                                appeared.push((entry.path, bytes, meta));
                            }
                        }
                    }
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            if let Some(id) = known {
                self.gone.remove(&id);
                let seen = self.seen.get(&id);
                if seen.is_some_and(|seen| {
                    seen.size == meta.len()
                        && seen.modified == share::modified(&meta)
                        && seen.path == *path
                }) {
                    continue;
                }
                if let Ok(bytes) = fs::read(&place) {
                    self.changed_outside(id, path, &bytes, &meta);
                }
            } else if self.rules.allows(path, false).is_ok()
                && meta.len() <= share::LARGEST
                && share::clean_path(path).is_ok()
                && let Ok(bytes) = fs::read(&place)
            {
                appeared.push((path.clone(), Some(bytes), meta));
            }
        }
        // A new name can be noticed before the old one is missed. With many new files, such as after
        // a branch switch, looking for each would take long.
        if appeared.len() <= 64 {
            for (_, bytes, meta) in &appeared {
                if bytes.is_some() && meta.len() > 0 {
                    self.miss_same_size(meta.len());
                }
            }
        }
        for (path, bytes, meta) in appeared {
            self.appeared(&path, bytes.as_deref(), &meta);
        }
    }

    /// Notices files of this size that are not where they were.
    fn miss_same_size(&mut self, size: u64) {
        let missed: Vec<_> = self
            .seen
            .iter()
            .filter(|(id, seen)| {
                seen.size == size
                    && !self.gone.contains_key(id)
                    && !self.root.join(&seen.path).exists()
            })
            .map(|(id, _)| *id)
            .collect();
        for id in missed {
            self.gone.insert(id, Instant::now());
        }
    }

    fn has_inside(&self, folder: &str) -> bool {
        let start = format!("{}/", name_key(folder));
        self.by_path
            .range(start.clone()..)
            .next()
            .is_some_and(|(key, _)| key.starts_with(&start))
    }

    fn vanished(&mut self, path: &str) {
        for id in self.at_or_below(path) {
            self.gone.entry(id).or_insert_with(Instant::now);
        }
    }

    /// Deletes for everyone what is still gone. Call it from time to time. Gives the time to call
    /// it again.
    pub fn settle(&mut self) -> Option<Duration> {
        let mut next = None;
        for (id, since) in self.gone.clone() {
            let waited = since.elapsed();
            if waited < REALLY_GONE {
                let left = REALLY_GONE.saturating_sub(waited);
                next = Some(next.map_or(left, |next: Duration| next.min(left)));
                continue;
            }
            self.gone.remove(&id);
            let Some(seen) = self.seen.get(&id).cloned() else {
                continue;
            };
            if self.root.join(&seen.path).exists() {
                self.touched(&[seen.path]);
                continue;
            }
            // The whole project being gone is a drive that was pulled out, not a wish to delete.
            if !self.root.is_dir() {
                self.problem = Some("The project's folder is gone".to_owned());
                continue;
            }
            self.unsaw(id);
            self.deleted_outside(id, &seen);
        }
        for (id, seen) in std::mem::take(&mut self.displaced) {
            if !self.seen.contains_key(&id) {
                self.deleted_outside(id, &seen);
            }
        }
        next
    }

    fn deleted_outside(&mut self, id: FileId, seen: &OnDisk) {
        if self.has_unwritten(id, seen) {
            // Whoever deleted it had not seen what was just typed.
            self.look_at(id);
            return;
        }
        if self.may_edit
            && self.state.path_of(id).is_some()
            && let Ok(delta) = self.state.delete(id)
        {
            self.made(delta);
            self.news.push(News::Listing);
        }
    }

    /// Whether there are edits that never reached the disk.
    fn has_unwritten(&mut self, id: FileId, seen: &OnDisk) -> bool {
        let Some(file) = self.state.get(id) else {
            return false;
        };
        let form = file.form.value;
        let Some(version) = file.shown().cloned() else {
            return false;
        };
        // A picture that someone replaced meanwhile, for example.
        if seen.version.is_some_and(|at| at != version.at) {
            return true;
        }
        self.state.has_edits(id, version.at)
            && self.document(id, &version).is_none_or(|document| {
                Some(digest(&text::write(&document.text(), form))) != seen.digest
            })
    }

    fn appeared(&mut self, path: &str, bytes: Option<&[u8]>, meta: &fs::Metadata) {
        let key = bytes.map(digest);
        let on_disk = OnDisk {
            path: path.to_owned(),
            size: bytes.map_or(0, |bytes| bytes.len() as u64),
            modified: share::modified(meta),
            digest: key.or(Some(Digest::default())),
            version: None,
            written: None,
        };
        let was_before = self.before.contains(&name_key(path));
        if was_before {
            if self.is_held {
                return;
            }
            let is_wanted = self
                .state
                .at_path(path)
                .is_some_and(|id| !self.seen.contains_key(&id));
            if !is_wanted {
                return;
            }
            self.before.remove(&name_key(path));
            self.save_before();
        }
        self.news.push(News::Listing);
        // A file with the same content that is gone was moved.
        let moved = key.and_then(|key| {
            let mut same: Vec<_> = self
                .gone
                .keys()
                .filter(|id| {
                    self.seen
                        .get(id)
                        .is_some_and(|seen| seen.digest == Some(key))
                })
                .copied()
                .collect();
            let name = path.rsplit('/').next();
            same.sort_by_key(|id| {
                let old = self.seen.get(id).map(|seen| seen.path.as_str());
                (old.and_then(|old| old.rsplit('/').next()) != name, *id)
            });
            same.first().copied()
        });
        if let Some(id) = moved {
            self.gone.remove(&id);
            let written = self.seen.get(&id).and_then(|seen| seen.written.clone());
            let version = self.seen.get(&id).and_then(|seen| seen.version);
            let from = self.seen.get(&id).map(|seen| seen.path.clone());
            self.saw(
                id,
                OnDisk {
                    written,
                    version,
                    ..on_disk
                },
            );
            if self.may_edit
                && let Ok(delta) = self.state.rename(id, path)
            {
                self.made(delta);
                if let Some(from) = from {
                    self.news.push(News::Moved {
                        from,
                        to: path.to_owned(),
                    });
                }
            }
            return;
        }
        // It may be one that everyone has, and that was missing here.
        if let Some(id) = self.state.at_path(path)
            && !self.seen.contains_key(&id)
        {
            let shown = self.state.get(id).and_then(|file| file.shown()).cloned();
            let same = shown
                .as_ref()
                .and_then(|version| version.content)
                .is_some_and(|content| Some(content.digest) == key);
            if same || !self.may_edit || was_before {
                if !same
                    && let Some(bytes) = bytes
                    && let Ok(kept) = self.versions.put(bytes)
                {
                    self.resolved(id, Event::Replaced, Some(kept), None, None, "");
                }
                let version = shown.map(|version| version.at);
                self.saw(id, OnDisk { version, ..on_disk });
                self.look_at(id);
                return;
            }
            // Two files of one name: both stay, and `path_of` gives them different ones.
        }
        if !self.may_edit {
            return;
        }
        let (content, form) = match (bytes, key) {
            (Some(bytes), Some(key)) => describe(bytes, key),
            _ => (
                Content {
                    kind: Kind::Folder,
                    digest: Digest::default(),
                    size: 0,
                },
                None,
            ),
        };
        if let Some(bytes) = bytes {
            self.keep_original(content, bytes);
        }
        let form = Form {
            executable: share::is_executable(meta),
            ..form.unwrap_or_default()
        };
        let delta = self.state.create(path, form, Some(content));
        let version = delta.versions.first().map(|version| version.at);
        self.saw(delta.id, OnDisk { version, ..on_disk });
        self.made(delta);
    }

    fn changed_outside(&mut self, id: FileId, path: &str, bytes: &[u8], meta: &fs::Metadata) {
        let key = digest(bytes);
        let Some(old) = self.seen.get(&id).cloned() else {
            return;
        };
        let on_disk = OnDisk {
            path: path.to_owned(),
            size: bytes.len() as u64,
            modified: share::modified(meta),
            digest: Some(key),
            version: old.version,
            written: old.written.clone(),
        };
        if old.path != path && self.may_edit {
            // Only the capitals of the name are different.
            if let Ok(delta) = self.state.rename(id, path) {
                self.made(delta);
                self.news.push(News::Listing);
            }
        }
        if old.digest == Some(key) {
            self.saw(id, on_disk);
            return;
        }
        // Not always the version that is shown: a newer one may not be written yet.
        let version = self.state.get(id).and_then(|file| {
            let mut versions = file.versions.iter();
            versions
                .find(|version| Some(version.at) == old.version)
                .or_else(|| file.shown())
                .cloned()
        });
        let Some(version) = version else {
            return;
        };
        if version.content.is_none() {
            let modified = on_disk.modified;
            self.saw(id, on_disk);
            self.read(id, &Ready::new(bytes.to_vec()), modified);
            return;
        }
        if self.was_cut_off && bytes.is_empty() && old.size > 0 {
            // The computer stopped before this file reached the disk. Nobody emptied it.
            self.saw(
                id,
                OnDisk {
                    written: None,
                    ..on_disk
                },
            );
            self.look_at(id);
            return;
        }
        if !self.may_edit {
            self.versions.put_as(key, bytes).ok();
            self.saw(id, on_disk);
            return;
        }
        let now_text = text::read(bytes);
        let was_text = version
            .content
            .is_some_and(|content| content.kind == Kind::Text);
        if was_text
            && let Some((new, form)) = &now_text
            && let Some((update, written)) = self.changed_text(id, &version, &old, new)
        {
            self.remember_apart(id);
            self.saw(id, OnDisk { written, ..on_disk });
            self.keep_disk_text(id, bytes);
            if let Some(update) = update
                && let Ok(delta) = self.state.edit(id, version.at, update.clone())
            {
                self.made(delta);
                self.news.push(News::Text {
                    file: id,
                    version: version.at,
                    update,
                    by: Arc::clone(&self.state.me),
                });
            } else {
                // The disk may still lack something.
                self.look_at(id);
            }
            self.set_form(id, Some(*form));
            return;
        }
        // Not text, or not known what it was before: a new version as a whole.
        let (content, form) = describe(bytes, key);
        self.keep_original(content, bytes);
        if let Ok(delta) = self.state.replace_one(id, version.at, content) {
            self.saw(
                id,
                OnDisk {
                    version: Some(delta.versions[0].at),
                    written: None,
                    ..on_disk
                },
            );
            self.made(delta);
            self.news.push(News::Reload(id));
        }
        self.set_form(id, form);
    }

    /// The edit that another program made, if any, and the document as it is on the disk now, if
    /// that is known.
    fn changed_text(
        &mut self,
        id: FileId,
        version: &Version,
        old: &OnDisk,
        new: &str,
    ) -> Option<(Option<Update>, Option<Update>)> {
        let form = self.state.get(id)?.form.value;
        // Edited, but on the disk it is still what it was before the first edit.
        let before = (old.written.is_none()
            && version.content.map(|content| content.digest) == old.digest)
            .then(|| self.original(id, version))
            .flatten()
            .and_then(|bytes| Some(Text::seeded(2, &text::read(&bytes)?.0).state()));
        let earlier = self.earlier_base(id, version, old, before.as_deref(), new);
        let document = self.document(id, version)?;
        let base = match earlier
            .as_ref()
            .or(old.written.as_ref())
            .or(before.as_ref())
        {
            Some(written) => written.clone(),
            None if Some(digest(&text::write(&document.text(), form))) == old.digest => {
                document.state()
            }
            None => {
                // After a crash it is not known which edits had reached the disk, but often the
                // text that was there. What was typed since then is a change to that text too.
                let text = document.text();
                let was = old.digest.and_then(|key| self.versions.get(&key));
                if let Some((was, _)) = was.as_deref().and_then(text::read) {
                    let base = Text::seeded(2, &was).state();
                    let [mut mine, mut theirs] =
                        [3, 4].map(|client| Text::from_state(client, &base).ok());
                    mine.as_mut()?.change_to(&text);
                    if let Some(update) = theirs.as_mut()?.change_to(new) {
                        mine.as_mut()?.apply(&update).ok()?;
                    }
                    let merged = mine?.text();
                    let update = self.document(id, version)?.change_to(&merged);
                    return Some((update, None));
                }
                // Nobody knows whether what the disk does not have was deleted or never written,
                // so it stays.
                let both = text::both(&text, new);
                let update = self.document(id, version)?.change_to(&both);
                let mine = self.versions.put(text.as_bytes()).ok();
                self.resolved(id, Event::Merged, mine, None, None, "another program");
                return Some((update, None));
            }
        };
        // Made in a copy of what that program had read, so edits since then stay.
        let mut copy = Text::from_state(super::random::<u32>().max(2), &base).ok()?;
        let update = copy.change_to(new);
        if let Some(update) = &update {
            document.apply(update).ok()?;
        }
        Some((update, Some(copy.state())))
    }

    /// A formatter can read a file, and write its result after Marrow has written once more. What
    /// it wrote is then a change to what it had read. Taken as a change to the newest text, it
    /// would remove what was typed in between.
    ///
    /// Someone who goes back to what the file once was means all of it, though, however much an
    /// earlier state looks like it.
    fn earlier_base(
        &mut self,
        id: FileId,
        version: &Version,
        old: &OnDisk,
        before: Option<&[u8]>,
        new: &str,
    ) -> Option<Vec<u8>> {
        let recent = self.recent.get(&id)?.clone();
        let text_of = |state: &[u8]| Some(Text::from_state(2, state).ok()?.text());
        let cost = |text: &str| -> usize {
            let edits = differences(text, new);
            edits
                .iter()
                .map(|edit| edit.delete as usize + edit.insert.len())
                .sum()
        };
        let first = self
            .original(id, version)
            .and_then(|bytes| Some(text::read(&bytes)?.0));
        if first.as_deref() == Some(new) {
            return None;
        }
        let newest = text_of(old.written.as_deref().or(before)?)?;
        let mut best = (cost(&newest), None);
        for (when, at, state) in recent.iter().rev() {
            if when.elapsed() > RECENT || *at != version.at {
                continue;
            }
            let state = match state {
                Some(state) => state.clone(),
                None => Text::seeded(2, first.as_deref()?).state(),
            };
            let text = text_of(&state)?;
            if text == new {
                return None;
            }
            if cost(&text) < best.0 {
                best = (cost(&text), Some(state));
            }
        }
        best.1
    }

    /// Files are about to be replaced on purpose, by a backup or by Git. So what comes is a change
    /// to the newest text, whatever it looks like.
    pub fn goes_back(&mut self) {
        self.recent.clear();
    }

    /// The document of a version, opened if need be. `None` if its text is not here yet.
    fn document(&mut self, id: FileId, version: &Version) -> Option<&mut Text> {
        if self.state.text_of(id, version.at).is_none() {
            let original = self.original(id, version)?;
            let (original, _) = text::read(&original)?;
            self.state.open_text(id, version.at, &original)?;
        }
        self.state.text_of(id, version.at)
    }

    /// The bytes of a version before any edit, if they are on this computer.
    fn original(&mut self, id: FileId, version: &Version) -> Option<Vec<u8>> {
        let content = version.content?;
        if content.size == 0 {
            return Some(Vec::new());
        }
        if let Some(bytes) = self.received.get(&(id, version.at)) {
            return Some(bytes.to_vec());
        }
        if let Some(bytes) = self.versions.get(&content.digest) {
            return Some(bytes);
        }
        let seen = self.seen.get(&id)?;
        if seen.digest != Some(content.digest) {
            return None;
        }
        let bytes = fs::read(self.root.join(&seen.path)).ok()?;
        (digest(&bytes) == content.digest).then_some(bytes)
    }

    // Changes made in Marrow.

    pub fn id_at(&self, path: &str) -> Option<FileId> {
        let direct = self.by_path.get(&name_key(path)).copied();
        direct.or_else(|| self.state.at_path(path))
    }

    /// Where a file is on this disk, or will be.
    pub fn path_of(&self, id: FileId) -> Option<String> {
        let path = self.state.path_of(id)?;
        Some(local_name(&path))
    }

    fn read_now(&mut self, id: FileId) {
        if let Some((_, place)) = self.next_unread(Some(id))
            && let Ok(meta) = fs::metadata(&place)
            && let Ok(bytes) = fs::read(&place)
        {
            self.read(id, &Ready::new(bytes), share::modified(&meta));
        }
    }

    /// Opens the document of a file. `None` if it is not text or not here yet.
    pub fn open_text(&mut self, path: &str) -> Option<Opened> {
        let id = self.id_at(path)?;
        self.read_now(id);
        self.open.insert(id);
        let file = self.state.get(id)?;
        let version = file.shown()?.clone();
        let form = file.form.value;
        if version.content?.kind != Kind::Text {
            return None;
        }
        let document = self.document(id, &version)?;
        Some(Opened {
            file: id,
            version: version.at,
            state: document.state(),
            form,
        })
    }

    /// An edit typed in a window. It is safe once this returns, and written to the file soon.
    pub fn edit(&mut self, id: FileId, version: Stamp, update: Vec<u8>) -> Result<()> {
        if !self.may_edit {
            return Err(Error::new(
                crate::ErrorCode::NoPermissions,
                "You can look at this project, but not change it",
            ));
        }
        self.remember_apart(id);
        let known = self.state.get(id).and_then(|file| {
            let mut versions = file.versions.iter();
            versions.find(|known| known.at == version).cloned()
        });
        known
            .and_then(|version| self.document(id, &version))
            .ok_or_else(|| Error::unknown("This file is not open"))?
            .apply(&update)?;
        let delta = self.state.edit(id, version, update)?;
        self.made(delta);
        self.was_typed(id);
        Ok(())
    }

    /// Sets the whole text, as small edits. For undoing a resolution, and for agents.
    pub fn set_text(&mut self, id: FileId, new: &str, by: &str) -> Result<()> {
        let path = self
            .path_of(id)
            .ok_or_else(|| Error::unknown("The file was deleted"))?;
        let opened = self
            .open_text(&path)
            .ok_or_else(|| Error::unknown("This file is not text"))?;
        let Some(document) = self.state.text_of(id, opened.version) else {
            return Ok(());
        };
        if let Some(update) = document.change_to(new) {
            let delta = self.state.edit(id, opened.version, update.clone())?;
            self.made(delta);
            self.news.push(News::Text {
                file: id,
                version: opened.version,
                update,
                by: by.into(),
            });
        }
        Ok(())
    }

    pub fn text_at(&mut self, path: &str) -> Option<String> {
        let opened = self.open_text(path)?;
        Some(self.state.text_of(opened.file, opened.version)?.text())
    }

    /// Marrow itself moved a file or folder on the disk.
    pub fn moved(&mut self, from: &str, to: &str) {
        for id in self.at_or_below(from) {
            let Some(seen) = self.seen.get(&id).cloned() else {
                continue;
            };
            let path = format!("{to}{}", seen.path.get(from.len()..).unwrap_or(""));
            self.gone.remove(&id);
            if self.rules.allows(&path, false).is_err() {
                // Moved to where nothing is shared, so for the others it is deleted.
                self.unsaw(id);
                if let Ok(delta) = self.state.delete(id) {
                    self.made(delta);
                }
                continue;
            }
            self.saw(
                id,
                OnDisk {
                    path: path.clone(),
                    ..seen
                },
            );
            if self.may_edit
                && let Ok(delta) = self.state.rename(id, &path)
            {
                self.made(delta);
            }
        }
        self.news.push(News::Listing);
    }

    // Changes made by others.

    /// What even the host may not do: name something outside the project, or inside `.git`.
    pub fn is_safe(delta: &Delta) -> Result<()> {
        if let Some(path) = &delta.path {
            let clean = share::clean_path(&path.value)?;
            if *clean != *path.value || clean.split('/').any(share::is_git) {
                return Err(Error::unknown("This path is not allowed"));
            }
        }
        Ok(())
    }

    /// Whether a change by a guest may be let in. A path must not lead out of the project or into
    /// what is not shared.
    pub fn allows(&self, delta: &Delta) -> Result<()> {
        Self::is_safe(delta)?;
        if let Some(path) = &delta.path {
            let clean = &path.value;
            let is_folder = delta.versions.iter().any(|version| {
                version
                    .content
                    .is_some_and(|content| content.kind == Kind::Folder)
            });
            self.rules
                .allows(clean, is_folder)
                .map_err(|reason| Error::new(crate::ErrorCode::NoPermissions, reason.words()))?;
        }
        Ok(())
    }

    /// Takes in a change by someone else. `after` names them if they are only now back, to list
    /// what was changed on both sides meanwhile.
    pub fn merge(&mut self, delta: &Delta, by: &str, after: Option<&str>) {
        let id = delta.id;
        // The files came from someone else, so the folder has nothing to say about them yet.
        self.was_scanned = true;
        if self.state.get(id).is_none() && delta.path.is_none() {
            // Files come over another connection than edits, which may be faster.
            let early = self.early.entry(id).or_default();
            if early.len() < 10_000 {
                early.push((delta.clone(), by.to_owned()));
            }
            return;
        }
        self.merge_known(delta, by, after);
        for (delta, by) in self.early.remove(&id).unwrap_or_default() {
            self.merge_known(&delta, &by, None);
        }
    }

    fn merge_known(&mut self, delta: &Delta, by: &str, returning: Option<&str>) {
        let id = delta.id;
        if !delta.edits.is_empty() {
            self.remember_apart_except(id, returning);
        }
        let before = self.path_of(id);
        let old = self.state.get(id).map(|file| {
            (
                file.shown().map(|version| version.at),
                file.path.clone(),
                file.deletions.len(),
                file.current().len(),
            )
        });
        let apart = returning.and_then(|who| self.compare_apart(delta, who));
        let changed = self.state.merge(delta);
        if changed.gap {
            self.incomplete.insert(id);
        }
        if !changed.any {
            return;
        }
        self.note(&Entry_::Change(delta.clone()));
        self.look_at(id);
        if delta.is_only_text() {
            self.was_typed(id);
        }
        self.state.take_affected();
        for other in &changed.names {
            self.look_at(*other);
        }
        if changed.names.iter().any(|other| *other != id) {
            for other in changed.names.iter().filter(|other| **other != id) {
                let wanted = self.state.get(*other).map(|file| file.path.value.clone());
                let given = self.state.path_of(*other);
                if let (Some(wanted), Some(given)) = (wanted, given)
                    && wanted != given
                {
                    self.resolve_name(*other, &wanted, by);
                }
            }
        }
        let after = self.path_of(id);
        let Some(file) = self.state.get(id) else {
            return;
        };
        let shown = file.shown().map(|version| version.at);
        let (path, deletions, current) = (
            file.path.clone(),
            file.deletions.len(),
            file.current().len(),
        );
        if before != after {
            self.news.push(News::Listing);
        }
        if let (Some(path), None) = (&before, &after)
            && !self.is_folder(id)
        {
            let entry = self.entry(id, Event::Deleted, by);
            self.add(Resolution {
                path: path.clone(),
                ..entry
            });
        }
        match (&before, &after) {
            (Some(from), Some(to)) if from != to => self.news.push(News::Moved {
                from: from.clone(),
                to: to.clone(),
            }),
            (Some(path), None) => self.news.push(News::Removed {
                path: path.clone(),
                by: by.into(),
            }),
            _ => {}
        }
        let Some((old_shown, old_path, old_deletions, old_current)) = old else {
            if after.as_deref() != Some(&*local_name(&path.value)) && after.is_some() {
                self.resolve_name(id, &path.value.clone(), by);
            }
            return;
        };
        if old_shown != shown {
            self.news.push(News::Reload(id));
        } else if let Some(version) = shown {
            for edits in delta.edits.iter().filter(|edits| edits.version == version) {
                self.news.push(News::Text {
                    file: id,
                    version,
                    update: edits.update.clone(),
                    by: by.into(),
                });
            }
        }
        if changed.kept && (deletions > old_deletions || before.is_none()) {
            self.resolved(id, Event::Kept, None, None, None, by);
        }
        if current > 1 && old_current <= 1 {
            self.resolved(id, Event::Versions, None, None, None, by);
        }
        // Both renamed it without knowing of each other: one name was lost.
        if path.at != old_path.at
            && old_path.at.replica == self.state.replica
            && old_path.value != path.value
            && returning.is_some_and(|who| self.apart.contains_key(who))
        {
            let entry = self.entry(id, Event::Renamed, by);
            self.add(Resolution {
                other_path: Some(old_path.value.to_string()),
                ..entry
            });
        }
        if let Some((mine, theirs, base, overlap)) = apart {
            let event = if overlap {
                Event::Overlap
            } else {
                Event::Merged
            };
            let mine = self.versions.put(mine.as_bytes()).ok();
            let theirs = self.versions.put(theirs.as_bytes()).ok();
            let base = self.versions.put(base.as_bytes()).ok();
            let key = (returning.unwrap_or_default().to_owned(), id);
            let entry = Resolution {
                mine: mine.map(hex::encode),
                theirs: theirs.map(hex::encode),
                before: base.map(hex::encode),
                ..self.entry(id, event, by)
            };
            // Their changes may come in several parts, and are one thing to look at.
            let known = self.joined.get(&key).and_then(|joined| joined.entry);
            let known = known.and_then(|number| {
                let mut entries = self.history.entries.iter();
                entries.find(|old| old.number == number).cloned()
            });
            let number = match known {
                Some(old) if old.theirs == entry.theirs => old.number,
                Some(old) => {
                    let entry = Resolution {
                        number: old.number,
                        at: old.at,
                        ..entry
                    };
                    self.history.replace(entry.clone());
                    self.news.push(News::Resolved(Box::new(entry)));
                    old.number
                }
                None => {
                    self.add(entry);
                    self.history.entries.last().map_or(0, |last| last.number)
                }
            };
            if let Some(joined) = self.joined.get_mut(&key) {
                joined.entry = Some(number);
            }
        }
    }

    fn resolve_name(&mut self, id: FileId, wanted: &str, by: &str) {
        let known = self.history.entries.iter().rev().take(50).any(|entry| {
            entry.event == Event::SameName
                && entry.file == id.to_string()
                && entry.other_path.as_deref() == Some(wanted)
        });
        if !known {
            let entry = self.entry(id, Event::SameName, by);
            self.add(Resolution {
                other_path: Some(wanted.to_owned()),
                ..entry
            });
        }
    }

    // Being apart from the others.

    /// Call when the connection to someone ends, to be able to tell later what was changed on
    /// both sides.
    pub fn disconnected(&mut self, from: &str) {
        self.apart.entry(from.to_owned()).or_default();
    }

    /// Call when both sides have everything again.
    pub fn reunited(&mut self, with: &str) {
        self.apart.remove(with);
        self.joined.retain(|(who, _), _| who != with);
    }

    fn remember_apart(&mut self, id: FileId) {
        self.remember_apart_except(id, None);
    }

    fn remember_apart_except(&mut self, id: FileId, except: Option<&str>) {
        let lacking: Vec<String> = self
            .apart
            .iter()
            .filter(|(who, bases)| Some(who.as_str()) != except && !bases.contains_key(&id))
            .map(|(who, _)| who.clone())
            .collect();
        if lacking.is_empty() {
            return;
        }
        let Some(version) = self.state.get(id).and_then(|file| file.shown()).cloned() else {
            return;
        };
        if version
            .content
            .is_none_or(|content| content.kind != Kind::Text)
        {
            return;
        }
        if let Some(document) = self.document(id, &version) {
            let base = document.state();
            for who in lacking {
                self.note(&Entry_::Apart(who.clone(), id, version.at, base.clone()));
                if let Some(bases) = self.apart.get_mut(&who) {
                    bases.insert(id, (version.at, base.clone()));
                }
            }
        }
    }

    /// If the text of a file was changed here and elsewhere while apart: mine, theirs, what was
    /// there before, and whether the same lines were changed.
    fn compare_apart(
        &mut self,
        delta: &Delta,
        with: &str,
    ) -> Option<(String, String, String, bool)> {
        let (at, state) = self.apart.get(with)?.get(&delta.id)?;
        let base = Text::from_state(2, state).ok()?.text();
        let key = (with.to_owned(), delta.id);
        if !self.joined.contains_key(&key) {
            let joined = Joined {
                mine: self.state.text_of(delta.id, *at)?.text(),
                theirs: Text::from_state(2, state).ok()?,
                entry: None,
            };
            self.joined.insert(key.clone(), joined);
        }
        let joined = self.joined.get_mut(&key)?;
        for edits in delta.edits.iter().filter(|edits| edits.version == *at) {
            joined.theirs.apply(&edits.update).ok()?;
        }
        let (mine, theirs) = (joined.mine.clone(), joined.theirs.text());
        if theirs == base || mine == base || mine == theirs {
            return None;
        }
        let overlap = overlaps(&base, &mine, &theirs);
        Some((mine, theirs, base, overlap))
    }

    /// Forgets everything but the files themselves, to take all from the others again. What is
    /// different here then is kept in the history.
    pub fn start_over(&mut self) {
        self.state = self.state.empty();
        self.seen.clear();
        let files = std::mem::take(&mut self.by_path);
        self.adopt(files.into_keys());
        self.received.clear();
        self.missing.clear();
        self.to_write.clear();
        self.gone.clear();
        self.early.clear();
        self.typed.clear();
        self.failed.clear();
        self.apart.clear();
        self.joined.clear();
        let outcome = self.save();
        self.was_saved(outcome);
        self.news.push(News::Listing);
    }

    /// Says which files were here before the project came. It takes the place of those it has too,
    /// and the others stay as they are, for this computer only.
    pub fn adopt(&mut self, files: impl IntoIterator<Item = String>) {
        self.was_scanned = true;
        self.before
            .extend(files.into_iter().map(|path| name_key(&path)));
        self.save_before();
        if !self.before.is_empty() {
            self.set_held(true);
        }
    }

    fn set_held(&mut self, held: bool) {
        self.is_held = held;
        let mark = self.dir.join("held");
        if held {
            fs::write(mark, b"").ok();
        } else {
            fs::remove_file(mark).ok();
        }
    }

    /// What would happen to the files that were here before.
    pub fn differences(&self) -> Differences {
        let mut found = Differences::default();
        let mut mine = self.before.clone();
        for id in self.state.ids() {
            let Some(path) = self.path_of(id) else {
                continue;
            };
            let Some(version) = self.state.get(id).and_then(|file| file.shown()) else {
                continue;
            };
            if version
                .content
                .is_some_and(|content| content.kind == Kind::Folder)
            {
                continue;
            }
            if !mine.remove(&name_key(&path)) {
                found.only_theirs += 1;
                continue;
            }
            let Some(content) = version.content else {
                found.unknown += 1;
                continue;
            };
            let size = fs::metadata(self.root.join(&path)).map_or(0, |meta| meta.len());
            let same = size == content.size
                && !self.state.has_edits(id, version.at)
                && fs::read(self.root.join(&path))
                    .is_ok_and(|bytes| digest(&bytes) == content.digest);
            if same {
                found.same += 1;
            } else {
                found.different.push(path);
            }
        }
        found.different.sort();
        found.only_mine = mine.into_iter().collect();
        found.only_mine.sort();
        found
    }

    /// Starts to write into a folder that had files. Of `mine`, the version here is taken for
    /// everyone. The others are replaced, and kept in the history.
    pub fn release_hold(&mut self, mine: &[String]) -> Result<()> {
        if !mine.is_empty() && !self.may_edit {
            return Err(Error::new(
                crate::ErrorCode::NoPermissions,
                "You can look at this project, but not change it",
            ));
        }
        for path in mine {
            let Some(id) = self.id_at(path) else {
                continue;
            };
            let place = self.root.join(path);
            let (bytes, meta) = (fs::read(&place)?, fs::metadata(&place)?);
            let theirs = self
                .open_text(path)
                .and_then(|opened| Some(self.state.text_of(id, opened.version)?.text()));
            let (kept, written) = match (theirs, text::read(&bytes)) {
                (Some(theirs), Some((mine, form))) => {
                    let me = self.state.me.to_string();
                    self.set_text(id, &mine, &me)?;
                    self.set_form(id, Some(form));
                    let version = self.state.get(id).and_then(|file| file.shown()).cloned();
                    let written = version
                        .and_then(|version| self.document(id, &version).map(|text| text.state()));
                    (self.versions.put(theirs.as_bytes()).ok(), written)
                }
                _ => {
                    // A new version as a whole. The one it replaces stays with whoever has it.
                    let old = self
                        .state
                        .get(id)
                        .and_then(|file| file.shown()?.content)
                        .map(|content| content.digest);
                    self.replace_with(id, bytes.clone())?;
                    (old, None)
                }
            };
            let version = self.state.get(id).and_then(|file| file.shown());
            let on_disk = OnDisk {
                path: path.clone(),
                size: bytes.len() as u64,
                modified: share::modified(&meta),
                digest: Some(digest(&bytes)),
                version: version.map(|version| version.at),
                written,
            };
            self.saw(id, on_disk);
            self.before.remove(&name_key(path));
            self.resolved(id, Event::Replaced, kept, None, None, "");
        }
        self.save_before();
        self.set_held(false);
        self.news.push(News::Listing);
        Ok(())
    }

    /// Files here that nobody else gets.
    pub fn alone(&self) -> usize {
        self.before.len()
    }

    /// Shares also what was here before. Scan the folder afterwards.
    pub fn share_all(&mut self) {
        self.before.clear();
        self.save_before();
    }

    fn save_before(&mut self) {
        if let Err(error) = save(&self.dir.join("before"), &self.before) {
            self.problem = Some(error.message);
        }
    }

    // History.

    fn entry(&self, id: FileId, event: Event, by: &str) -> Resolution {
        let wanted = self.state.get(id).map(|file| file.path.value.to_string());
        Resolution {
            number: 0,
            at: now(),
            event,
            standing: if matches!(event, Event::Versions | Event::Overlap) {
                Standing::Open
            } else {
                Standing::Done
            },
            file: id.to_string(),
            path: self.path_of(id).or(wanted).unwrap_or_default(),
            other_path: None,
            mine: None,
            theirs: None,
            before: None,
            by: by.to_owned(),
        }
    }

    fn add(&mut self, entry: Resolution) {
        let entry = self.history.add(entry);
        self.news.push(News::Resolved(Box::new(entry)));
    }

    fn resolved(
        &mut self,
        id: FileId,
        event: Event,
        mine: Option<Digest>,
        theirs: Option<Digest>,
        before: Option<Digest>,
        by: &str,
    ) {
        let entry = self.entry(id, event, by);
        self.add(Resolution {
            mine: mine.map(hex::encode),
            theirs: theirs.map(hex::encode),
            before: before.map(hex::encode),
            ..entry
        });
    }

    /// An old version from the history.
    pub fn version(&mut self, key: &str) -> Option<Vec<u8>> {
        let mut wanted = Digest::default();
        hex::decode_to_slice(key, &mut wanted).ok()?;
        self.versions.get(&wanted)
    }

    /// The versions of a file that someone has to choose from, newest first.
    pub fn rivals(&mut self, id: FileId) -> Vec<(Version, Option<Vec<u8>>)> {
        let versions: Vec<_> = self
            .state
            .get(id)
            .map(|file| file.current().into_iter().cloned().collect())
            .unwrap_or_default();
        versions
            .into_iter()
            .map(|version| {
                let bytes = self.bytes_of(id, &version);
                (version, bytes)
            })
            .collect()
    }

    /// What a version looks like as a file, with its edits.
    fn bytes_of(&mut self, id: FileId, version: &Version) -> Option<Vec<u8>> {
        let form = self.state.get(id)?.form.value;
        if self.state.has_edits(id, version.at) {
            let document = self.document(id, version)?;
            return Some(text::write(&document.text(), form));
        }
        self.original(id, version)
    }

    /// Settles a file with several versions. `keep` are the ones to keep, the first under the
    /// file's name and the others beside it.
    pub fn choose(&mut self, id: FileId, keep: &[Stamp]) -> Result<()> {
        let rivals = self.rivals(id);
        let mut chosen = Vec::new();
        for at in keep {
            let (version, bytes) = rivals
                .iter()
                .find(|(version, _)| version.at == *at)
                .ok_or_else(|| Error::unknown("This version is no longer there"))?;
            let bytes = bytes
                .clone()
                .ok_or_else(|| Error::unknown("This version has not arrived yet"))?;
            chosen.push((version.clone(), bytes));
        }
        for (_, bytes) in &rivals {
            if let Some(bytes) = bytes {
                self.versions.put(bytes)?;
            }
        }
        let path = self
            .path_of(id)
            .ok_or_else(|| Error::unknown("The file was deleted"))?;
        for (index, (version, bytes)) in chosen.into_iter().enumerate() {
            let key = digest(&bytes);
            let (content, form) = describe(&bytes, key);
            self.versions.put_as(key, &bytes)?;
            let id = if index == 0 {
                let delta = self.state.replace(id, content)?;
                self.received
                    .insert((id, delta.versions[0].at), bytes.into());
                self.made(delta);
                id
            } else {
                // The same name on purpose, so that everyone gives it the same other one.
                let me = std::mem::replace(&mut self.state.me, Arc::clone(&version.by));
                let delta = self
                    .state
                    .create(&path, form.unwrap_or_default(), Some(content));
                self.state.me = me;
                let id = delta.id;
                self.received
                    .insert((id, delta.versions[0].at), bytes.into());
                self.made(delta);
                id
            };
            self.set_form(id, form);
            self.news.push(News::Reload(id));
        }
        self.settled(id);
        self.news.push(News::Listing);
        Ok(())
    }

    fn settled(&mut self, id: FileId) {
        let numbers: Vec<_> = self
            .history
            .entries
            .iter()
            .filter(|entry| entry.standing == Standing::Open && entry.file == id.to_string())
            .map(|entry| entry.number)
            .collect();
        for number in numbers {
            self.history.set(number, Standing::Done);
        }
    }

    /// Takes back what was resolved automatically, or takes one of the versions kept of it.
    pub fn undo(&mut self, number: u64, version: Option<&str>) -> Result<()> {
        let entry = self
            .history
            .entries
            .iter()
            .find(|entry| entry.number == number)
            .cloned()
            .ok_or_else(|| Error::unknown("This entry is no longer there"))?;
        let id: FileId = entry.file.parse().map_err(Error::unknown)?;
        let me = self.state.me.to_string();
        match entry.event {
            Event::Merged | Event::Overlap | Event::Replaced => {
                let key = version
                    .or(entry.mine.as_deref())
                    .ok_or_else(|| Error::unknown("No earlier version was kept"))?;
                let bytes = self
                    .version(key)
                    .ok_or_else(|| Error::unknown("This version is no longer kept"))?;
                match std::str::from_utf8(&bytes) {
                    Ok(text) if self.state.get(id).and_then(|f| f.kind()) == Some(Kind::Text) => {
                        self.set_text(id, text, &me)?;
                    }
                    _ => self.replace_with(id, bytes)?,
                }
            }
            Event::Kept => {
                let delta = self.state.delete(id)?;
                self.made(delta);
            }
            Event::Deleted => {
                let delta = self.state.restore(id)?;
                self.made(delta);
            }
            Event::Renamed | Event::SameName => {
                let path = entry
                    .other_path
                    .as_deref()
                    .ok_or_else(|| Error::unknown("The other name is not known"))?;
                let delta = self.state.rename(id, path)?;
                self.made(delta);
            }
            Event::Versions => return Err(Error::unknown("Choose a version instead")),
        }
        self.news.push(News::Listing);
        self.history.set(number, Standing::Undone);
        Ok(())
    }

    /// The result is good as it is.
    pub fn accept(&mut self, number: u64) {
        self.history.set(number, Standing::Done);
    }

    fn replace_with(&mut self, id: FileId, bytes: Vec<u8>) -> Result<()> {
        let key = digest(&bytes);
        let (content, form) = describe(&bytes, key);
        self.versions.put_as(key, &bytes)?;
        let delta = self.state.replace(id, content)?;
        self.received
            .insert((id, delta.versions[0].at), bytes.into());
        self.made(delta);
        self.set_form(id, form);
        self.news.push(News::Reload(id));
        Ok(())
    }

    // Bytes for others, and from them.

    /// The bytes of a version before its edits, for someone who does not have them.
    pub fn give(&mut self, id: FileId, at: Stamp) -> Option<Vec<u8>> {
        self.read_now(id);
        let version = self
            .state
            .get(id)?
            .versions
            .iter()
            .find(|version| version.at == at)?
            .clone();
        self.original(id, &version)
    }

    /// Like [`Project::give`], but leaves reading from the disk to the caller.
    pub fn source(&mut self, id: FileId, at: Stamp) -> Option<Source> {
        if let Some((_, place)) = self.next_unread(Some(id)) {
            return Some(Source::Unread(place));
        }
        let version = self.state.get(id)?.versions.iter().find(|v| v.at == at)?;
        if let Some(content) = version.content
            && !self.received.contains_key(&(id, at))
            && let Some(seen) = self.seen.get(&id)
            && seen.digest == Some(content.digest)
            && content.size > 0
        {
            return Some(Source::Disk(self.root.join(&seen.path), content.digest));
        }
        self.give(id, at).map(Source::Bytes)
    }

    /// Bytes that were asked for.
    pub fn receive(&mut self, id: FileId, at: Stamp, ready: Ready) -> Result<()> {
        let version = self
            .state
            .get(id)
            .and_then(|file| file.versions.iter().find(|version| version.at == at))
            .cloned()
            .ok_or_else(|| Error::unknown("Nobody asked for this file"))?;
        let content = match version.content {
            Some(content) => content,
            None => {
                if let Some(delta) = self.state.describe(id, at, ready.content) {
                    self.note(&Entry_::Change(delta));
                }
                ready.content
            }
        };
        if content.digest != ready.content.digest {
            return Err(Error::unknown(
                "A file arrived damaged and is asked for again",
            ));
        }
        self.keep_ready(&ready);
        let is_shown = self
            .state
            .get(id)
            .and_then(|file| file.shown())
            .is_some_and(|version| version.at == at);
        if is_shown {
            self.received.insert((id, at), ready.bytes.into());
        } else {
            // A rival is not written to the project, so it is kept here until someone chooses.
            self.versions.put_as(content.digest, &ready.bytes)?;
        }
        self.look_at(id);
        self.news.push(News::Reload(id));
        Ok(())
    }

    // Writing.

    pub fn has_work(&self) -> bool {
        !self.is_held && self.to_write.iter().any(|id| !self.is_busy(*id))
    }

    pub fn unwritten_count(&self) -> usize {
        let to_write = self.to_write.iter();
        to_write.filter(|id| !self.missing.contains_key(id)).count()
    }

    /// Whether there is something to write, now or later.
    pub fn is_behind(&self) -> bool {
        !self.is_held && !self.to_write.is_empty()
    }

    /// What could not be written, and why. It is tried again until it works.
    pub fn failures(&self) -> Vec<(String, String)> {
        let failed = self.failed.iter();
        failed
            .take(20)
            .map(|(id, (_, why))| (self.path_of(*id).unwrap_or_default(), why.clone()))
            .collect()
    }

    /// Whether someone is still typing in a file, so that writing it can wait a moment.
    fn is_busy(&self, id: FileId) -> bool {
        if self
            .failed
            .get(&id)
            .is_some_and(|(retry, _)| Instant::now() < *retry)
        {
            return true;
        }
        self.typed.get(&id).is_some_and(|(first, last)| {
            last.elapsed() < self.quiet && first.elapsed() < self.quiet * 4
        })
    }

    fn was_typed(&mut self, id: FileId) {
        let now = Instant::now();
        self.typed.entry(id).or_insert((now, now)).1 = now;
    }

    /// The next thing to do on the disk.
    pub fn next_job(&mut self, first: Option<FileId>) -> Option<Job> {
        if self.is_held || self.journal.is_behind() {
            return None;
        }
        let mut next = first.filter(|id| self.to_write.contains(id));
        loop {
            let id = next.take().or_else(|| {
                let mut ids = self.to_write.iter();
                ids.find(|id| !self.is_busy(**id)).copied()
            })?;
            self.typed.remove(&id);
            match self.plan(id) {
                Some(job) if self.would_lose(&job) => {
                    let why = "There is no room to keep the version that is replaced";
                    self.failed
                        .insert(id, (Instant::now() + RETRY, why.to_owned()));
                }
                Some(job) => {
                    self.to_write.remove(&id);
                    // The one in the way comes first, and this one after it.
                    if job.file != id {
                        self.to_write.insert(id);
                    }
                    return Some(job);
                }
                None => drop(self.to_write.remove(&id)),
            }
        }
    }

    /// Whether the version that a job takes from the disk is nowhere else but in memory.
    fn would_lose(&self, job: &Job) -> bool {
        let old = job.expected.as_ref().and_then(|seen| seen.digest);
        matches!(job.step, Step::Write { .. } | Step::Remove)
            && old.is_some_and(|old| self.versions.is_waiting(&old))
    }

    fn plan(&mut self, id: FileId) -> Option<Job> {
        let seen = self.seen.get(&id).cloned();
        let root = self.root.clone();
        let expected = seen.clone();
        let job = move |step| Job {
            file: id,
            root,
            expected,
            step,
        };
        let Some(path) = self.path_of(id) else {
            let seen = seen.as_ref()?;
            // Someone else deleted it, so what is here is kept.
            if let Some(key) = seen.digest
                && !self.versions.has(&key)
                && let Ok(bytes) = fs::read(self.root.join(&seen.path))
            {
                self.versions.put(&bytes).ok();
            }
            return Some(job(Step::Remove));
        };
        let is_there = seen.as_ref().is_some_and(|seen| seen.path == path);
        if !is_there
            && !self.is_folder(id)
            && let Some(other) = self.by_path.get(&name_key(&path)).copied()
            && other != id
            && !self.is_folder(other)
        {
            // Two files can swap their names. The one in the way steps aside for a moment.
            let aside = format!("{path}{OWN}-{other:x}");
            let expected = self.seen.get(&other).cloned();
            self.to_write.insert(other);
            return Some(Job {
                file: other,
                root: self.root.clone(),
                expected,
                step: Step::Move { to: aside },
            });
        }
        if seen.is_some() && !is_there {
            return Some(job(Step::Move { to: path }));
        }
        let file = self.state.get(id)?;
        let form = file.form.value;
        let version = file.shown()?.clone();
        let content = version.content?;
        if content.kind == Kind::Folder {
            return (seen.is_none()).then(|| job(Step::Folder { path }));
        }
        if self.missing.contains_key(&id) && self.lacks(id, &version) {
            return None;
        }
        let (bytes, written) = if self.state.has_edits(id, version.at) {
            let document = self.document(id, &version)?;
            (text::write(&document.text(), form), Some(document.state()))
        } else if seen.as_ref().and_then(|seen| seen.digest) == Some(content.digest) {
            return None;
        } else {
            (self.original(id, &version)?, None)
        };
        let key = digest(&bytes);
        if let Some(seen) = &seen
            && seen.digest == Some(key)
        {
            if let Some(seen) = self.seen.get_mut(&id) {
                seen.written = written;
                seen.version = Some(version.at);
            }
            return None;
        }
        if let Some(seen) = &seen
            && seen.written.is_none()
            && let Some(old) = seen.digest
            && !self.versions.has(&old)
            && let Ok(bytes) = fs::read(self.root.join(&seen.path))
        {
            // Another version takes its place.
            self.versions.put(&bytes).ok();
        }
        Some(job(Step::Write {
            path,
            bytes,
            digest: key,
            version: version.at,
            written,
            executable: form.executable,
        }))
    }

    pub fn finish(&mut self, job: Job, outcome: Outcome) {
        match (outcome, job.step) {
            (Outcome::Done, Step::Remove) => self.unsaw(job.file),
            (Outcome::Done, Step::Move { to }) => {
                if let Some(seen) = job.expected {
                    self.saw(job.file, OnDisk { path: to, ..seen });
                }
                self.to_write.insert(job.file);
            }
            (Outcome::Done, Step::Folder { path }) => self.saw(
                job.file,
                OnDisk {
                    path,
                    size: 0,
                    modified: 0,
                    digest: Some(Digest::default()),
                    version: None,
                    written: None,
                },
            ),
            (
                Outcome::Written { size, modified },
                Step::Write {
                    path,
                    digest,
                    version,
                    written,
                    ..
                },
            ) => {
                if let Some(old) = job.expected
                    && old.version == Some(version)
                    && old.size < KEEP_ORIGINAL as u64
                {
                    let recent = self.recent.entry(job.file).or_default();
                    recent.push_back((Instant::now(), version, old.written));
                    recent.retain(|(when, _, _)| when.elapsed() < RECENT);
                    while recent.len() > 12 {
                        recent.pop_front();
                    }
                }
                self.saw(
                    job.file,
                    OnDisk {
                        path,
                        size,
                        modified,
                        digest: Some(digest),
                        version: Some(version),
                        written,
                    },
                );
                self.received.remove(&(job.file, version));
                self.look_at_missing(job.file);
            }
            (Outcome::Changed(path), step) => {
                self.to_write.insert(job.file);
                if !self.quiet.is_zero() && is_being_written(&self.root.join(&path)) {
                    self.was_typed(job.file);
                    return;
                }
                let had = self.by_path.contains_key(&name_key(&path));
                self.touched(std::slice::from_ref(&path));
                // Something that is not shared is in the way. It is kept, and then replaced.
                if !had
                    && !self.by_path.contains_key(&name_key(&path))
                    && !matches!(step, Step::Remove)
                {
                    self.clear_way(job.file, &path);
                }
            }
            (Outcome::Failed(error), _) => {
                self.to_write.insert(job.file);
                self.failed
                    .insert(job.file, (Instant::now() + RETRY, error.message));
                return;
            }
            _ => {}
        }
        self.failed.remove(&job.file);
    }

    fn look_at_missing(&mut self, id: FileId) {
        let again = self.to_write.contains(&id);
        self.look_at(id);
        if !again {
            self.to_write.remove(&id);
        }
    }

    fn clear_way(&mut self, id: FileId, path: &str) {
        let place = self.root.join(path);
        if let Ok(bytes) = fs::read(&place)
            && let Ok(key) = self.versions.put(&bytes)
            && !self.versions.is_waiting(&key)
            && fs::remove_file(&place).is_ok()
        {
            self.resolved(id, Event::Replaced, Some(key), None, None, "");
        }
    }

    /// Files whose disk, record and state do not agree, for tests.
    #[cfg(test)]
    pub fn disagreements(&mut self) -> Vec<String> {
        let ids: Vec<_> = self.state.ids().collect();
        let mut out = Vec::new();
        for id in ids {
            let Some(path) = self.path_of(id) else {
                continue;
            };
            let Some(version) = self.state.get(id).and_then(|file| file.shown()).cloned() else {
                continue;
            };
            let want = self.bytes_of(id, &version).unwrap_or_default();
            let there = fs::read(self.root.join(&path)).unwrap_or_default();
            let seen = self.seen.get(&id);
            if want != there {
                let meta = fs::metadata(self.root.join(&path));
                out.push(format!(
                    "{path}: state {:?}, disk {:?}, record {:?} says state {} disk {}, disk time {:?}",
                    String::from_utf8_lossy(&want),
                    String::from_utf8_lossy(&there),
                    seen.map(|seen| (&seen.path, seen.size, seen.modified, seen.version)),
                    seen.is_some_and(|seen| seen.digest == Some(digest(&want))),
                    seen.is_some_and(|seen| seen.digest == Some(digest(&there))),
                    meta.map(|meta| share::modified(&meta)),
                ));
            }
        }
        out
    }

    /// Removes old versions that no history mentions and no file needs.
    pub fn tidy(&mut self, days: u64) -> Result<()> {
        let mut needed: HashSet<Digest> = self
            .state
            .ids()
            .filter_map(|id| self.state.get(id))
            .flat_map(|file| file.versions.iter())
            .filter_map(|version| version.content.map(|content| content.digest))
            .collect();
        for entry in &self.history.entries {
            for key in [&entry.mine, &entry.theirs, &entry.before]
                .into_iter()
                .flatten()
            {
                let mut digest = Digest::default();
                if hex::decode_to_slice(key, &mut digest).is_ok() {
                    needed.insert(digest);
                }
            }
        }
        let since = now().saturating_sub(days * 24 * 60 * 60 * 1000);
        self.versions.tidy(|key| needed.contains(key), since)
    }
}

/// Whether a file changed this very moment, so that perhaps only half of it is there.
pub fn is_being_written(place: &Path) -> bool {
    fs::metadata(place)
        .and_then(|meta| meta.modified())
        .is_ok_and(|when| when.elapsed().is_ok_and(|ago| ago < HALF_WRITTEN))
}

fn describe(bytes: &[u8], key: Digest) -> (Content, Option<Form>) {
    let text = text::read(bytes);
    let content = Content {
        kind: if text.is_some() {
            Kind::Text
        } else {
            Kind::Bytes
        },
        digest: key,
        size: bytes.len() as u64,
    };
    (content, text.map(|(_, form)| form))
}

/// Whether two people changed the same lines of a text.
fn overlaps(base: &str, mine: &str, theirs: &str) -> bool {
    let lines = |edits: Vec<Edit>| -> Vec<(usize, usize)> {
        let units: Vec<u16> = base.encode_utf16().collect();
        let line = |at: usize| {
            units[..at.min(units.len())]
                .iter()
                .filter(|u| **u == 10)
                .count()
        };
        edits
            .iter()
            .map(|edit| {
                let start = edit.at as usize;
                (line(start), line(start + edit.delete as usize))
            })
            .collect()
    };
    let mine = lines(differences(base, mine));
    let theirs = lines(differences(base, theirs));
    mine.iter()
        .any(|(a, b)| theirs.iter().any(|(c, d)| a <= d && c <= b))
}

#[cfg(test)]
#[path = "project_tests.rs"]
mod tests;
