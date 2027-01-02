//! Keeps the index of a project up to date on a thread of its own. It rests after each bit of
//! work, reads only what the rules for shared files allow, and writes only into its own folder.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;

use super::{
    imports,
    meaning::{self, Meaning},
    words::{self, FoundSymbol, Words},
};
use crate::{
    Error, Result, files,
    live::{net::lock, text},
    share::{self, FilterConfig, Rules},
    watch::{ChangeKind, Watch, WatchEvent},
};

/// Larger files are data. They can still be searched for text in the usual way.
const LARGEST: u64 = 1024 * 1024;
const BATCH: usize = 64;
const SAVE_AFTER: Duration = Duration::from_secs(120);
/// So that a build that writes thousands of files does not have everything read again and again.
const BETWEEN_SCANS: Duration = Duration::from_secs(10);
const AFTER_FAILURE: Duration = Duration::from_secs(60);
/// Pieces in one request.
const AT_ONCE: usize = 32;

/// Turns texts into numbers. A model in the app, a script in tests.
pub trait Embed: Send + Sync {
    /// Tells one model from another.
    fn name(&self) -> String;
    fn embed(&self, texts: &[String], stop: &AtomicBool) -> Result<Vec<Vec<f32>>>;
}

pub type Filter = Arc<dyn Fn() -> FilterConfig + Send + Sync>;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub files: usize,
    pub symbols: usize,
    /// Files that are still to be read.
    pub waiting: usize,
    /// Nothing while no model for it is chosen.
    pub meaning: Option<MeaningStatus>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeaningStatus {
    pub model: String,
    pub pieces: usize,
    pub waiting: usize,
    /// The project has more than fits.
    pub is_full: bool,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

enum Note {
    Watch(WatchEvent),
    /// Another model, or other rules.
    Again,
}

struct Shared {
    root: PathBuf,
    dir: PathBuf,
    filter: Filter,
    words: RwLock<Words>,
    meaning: RwLock<Option<Meaning>>,
    embed: Mutex<Option<Arc<dyn Embed>>>,
    waiting: AtomicUsize,
    meaning_waiting: AtomicUsize,
    problem: Mutex<Option<String>>,
    stop: AtomicBool,
}

pub struct Keeper {
    shared: Arc<Shared>,
    tell: Sender<Note>,
}

fn read<T>(lock: &RwLock<T>) -> std::sync::RwLockReadGuard<'_, T> {
    lock.read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn write<T>(lock: &RwLock<T>) -> std::sync::RwLockWriteGuard<'_, T> {
    lock.write()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Keeper {
    /// Begins at once and in the background. `dir` is a folder of its own.
    pub fn start(root: &Path, dir: &Path, filter: Filter) -> Self {
        let shared = Arc::new(Shared {
            root: root.to_owned(),
            dir: dir.to_owned(),
            filter,
            words: RwLock::new(Words::new()),
            meaning: RwLock::new(None),
            embed: Mutex::default(),
            waiting: AtomicUsize::new(0),
            meaning_waiting: AtomicUsize::new(0),
            problem: Mutex::default(),
            stop: AtomicBool::new(false),
        });
        let (tell, told) = mpsc::channel();
        let (work, watch_tell) = (Arc::clone(&shared), tell.clone());
        thread::spawn(move || {
            // Begun before reading, so that nothing in between is missed.
            let watch = Watch::start(
                &work.root,
                true,
                &[
                    "**/node_modules/**".to_owned(),
                    "**/.git/**".to_owned(),
                    "**/target/**".to_owned(),
                    "**/dist/**".to_owned(),
                    "**/build/**".to_owned(),
                    "**/.next/**".to_owned(),
                    "**/.venv/**".to_owned(),
                    "**/__pycache__/**".to_owned(),
                ],
                move |event| drop(watch_tell.send(Note::Watch(event))),
            );
            work.run(&told);
            drop(watch);
        });
        Self { shared, tell }
    }

    /// Nothing turns search by meaning off and forgets what it had.
    pub fn use_model(&self, embed: Option<Arc<dyn Embed>>) {
        let old = lock(&self.shared.embed).as_ref().map(|one| one.name());
        if old == embed.as_ref().map(|one| one.name()) && old.is_some() {
            return;
        }
        *lock(&self.shared.embed) = embed;
        *lock(&self.shared.problem) = None;
        self.tell.send(Note::Again).ok();
    }

    /// The rules for what is left out are different now.
    pub fn look_again(&self) {
        self.tell.send(Note::Again).ok();
    }

    pub fn status(&self) -> Status {
        let shared = &self.shared;
        let words = read(&shared.words);
        Status {
            files: words.len(),
            symbols: words.symbol_count(),
            waiting: shared.waiting.load(Ordering::Relaxed),
            meaning: lock(&shared.embed).as_ref().map(|embed| {
                let meaning = read(&shared.meaning);
                MeaningStatus {
                    model: embed.name(),
                    pieces: meaning.as_ref().map_or(0, Meaning::len),
                    waiting: shared.meaning_waiting.load(Ordering::Relaxed),
                    is_full: meaning.as_ref().is_some_and(Meaning::is_full),
                    problem: lock(&shared.problem).clone(),
                }
            }),
        }
    }

    /// Files that fit the words, each with its best line as it is on the disk now.
    pub fn search(&self, query: &str, most: usize) -> Vec<Hit> {
        let found = read(&self.shared.words).search(query, most * 2);
        let rules = self.shared.rules_now();
        found
            .into_iter()
            .filter(|one| self.shared.may_show(&rules, &one.path))
            .filter_map(|one| self.shared.best_line(&one.path, query))
            .take(most)
            .collect()
    }

    pub fn symbols(&self, query: &str, most: usize) -> Vec<FoundSymbol> {
        let found = read(&self.shared.words).symbols(query, most * 2);
        let rules = self.shared.rules_now();
        found
            .into_iter()
            .filter(|one| self.shared.may_show(&rules, &one.path))
            .take(most)
            .collect()
    }

    pub fn imports(&self, path: &str) -> imports::View {
        if !imports::supported(path) {
            return imports::View::Unsupported;
        }
        let shared = &self.shared;
        let rules = shared.rules_now();
        let metadata = share::place(&shared.root, path)
            .ok()
            .and_then(|place| fs::symlink_metadata(place).ok());
        let Some(metadata) = metadata.filter(|file| file.is_file() && file.len() <= LARGEST) else {
            return imports::View::Unavailable;
        };
        if !shared.may_show(&rules, path) {
            return imports::View::Unavailable;
        }
        let stamp = (metadata.len(), share::modified(&metadata));
        let words = read(&shared.words);
        let parsed = words.imports(path, stamp);
        match parsed {
            None => imports::View::Indexing,
            Some(parsed) => imports::analyze(path, parsed, words.all_imports(), |target| {
                shared.may_show(&rules, target)
                    && share::place(&shared.root, target).is_ok_and(|place| place.is_file())
            }),
        }
    }

    pub fn by_meaning(&self, query: &str, most: usize, stop: &AtomicBool) -> Result<Vec<Hit>> {
        let embed = lock(&self.shared.embed).clone().ok_or_else(|| {
            Error::unknown("Search by meaning is off: no embedding model is chosen.")
        })?;
        let numbers = embed
            .embed(&[query.to_owned()], stop)?
            .pop()
            .ok_or_else(|| Error::unknown("The model gave no answer"))?;
        let found = match &*read(&self.shared.meaning) {
            Some(meaning) if !meaning.is_empty() => meaning.search(&numbers, most * 2),
            _ => return Err(Error::unknown("Nothing was read for search by meaning yet")),
        };
        let rules = self.shared.rules_now();
        Ok(found
            .into_iter()
            .filter(|one| self.shared.may_show(&rules, &one.path))
            .filter_map(|one| {
                let text = self.shared.text(&one.path)?.1;
                let first = text
                    .lines()
                    .skip((one.line as usize).saturating_sub(1))
                    .find(|line| !line.trim().is_empty())?;
                Some(Hit {
                    path: one.path,
                    line: one.line,
                    text: short(first),
                })
            })
            .take(most)
            .collect())
    }
}

impl Drop for Keeper {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
        self.tell.send(Note::Again).ok();
    }
}

fn short(line: &str) -> String {
    line.trim().chars().take(200).collect()
}

impl Shared {
    fn is_over(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    fn rules_now(&self) -> Mutex<(Rules, HashMap<String, ()>)> {
        Mutex::new((Rules::new(&self.root, (self.filter)()), HashMap::new()))
    }

    /// Asked again for what is shown: the rules may have changed since it was read.
    fn may_show(&self, rules: &Mutex<(Rules, HashMap<String, ()>)>, path: &str) -> bool {
        let mut rules = lock(rules);
        let (rules, known) = &mut *rules;
        for (at, _) in path.match_indices('/') {
            if known.insert(path[..at].to_owned(), ()).is_none() {
                rules.read_ignore(&path[..at]);
            }
        }
        rules.allows(path, false).is_ok()
    }

    fn text(&self, path: &str) -> Option<(words::Stamp, Arc<str>)> {
        // Also refuses links on the way.
        let place = share::place(&self.root, path).ok()?;
        let meta = fs::symlink_metadata(&place).ok()?;
        if !meta.is_file() || meta.len() > LARGEST {
            return None;
        }
        let bytes = files::read(&place).ok()?;
        Some(((meta.len(), share::modified(&meta)), text::read(&bytes)?.0))
    }

    fn best_line(&self, path: &str, query: &str) -> Option<Hit> {
        let (_, text) = self.text(path)?;
        let mut wanted = Vec::new();
        words::each_word(query, |word| wanted.push(word.to_owned()));
        let mut best = (0, 1, "");
        for (number, line) in text.lines().enumerate() {
            let mut here: Vec<&String> = Vec::new();
            words::each_word(line, |word| {
                if let Some(found) = wanted.iter().find(|one| *one == word)
                    && !here.contains(&found)
                {
                    here.push(found);
                }
            });
            if here.len() > best.0 {
                best = (here.len(), number + 1, line);
            }
        }
        // Only its name may fit.
        let line = if best.0 == 0 {
            text.lines().next().unwrap_or("")
        } else {
            best.2
        };
        Some(Hit {
            path: path.to_owned(),
            line: best.1 as u32,
            text: short(line),
        })
    }

    fn run(&self, told: &Receiver<Note>) {
        if let Some(words) = load::<Words>(&self.dir.join("words")).and_then(Words::restored) {
            *write(&self.words) = words;
        }
        let mut is_changed = self.scan();
        let mut scanned = Instant::now();
        let mut saved = Instant::now();
        let mut wants_scan = false;
        let mut failed: Option<Instant> = None;
        if is_changed {
            self.save();
            is_changed = false;
        }
        while !self.is_over() {
            let is_quiet = failed.is_none_or(|at| at.elapsed() > AFTER_FAILURE);
            let has_more = is_quiet
                && match self.learn_some() {
                    Ok(has_more) => {
                        failed = None;
                        has_more
                    }
                    Err(error) => {
                        *lock(&self.problem) = Some(error.message);
                        failed = Some(Instant::now());
                        false
                    }
                };
            let pause = if has_more {
                Duration::from_millis(20)
            } else {
                Duration::from_secs(5)
            };
            match told.recv_timeout(pause) {
                Ok(Note::Again) => wants_scan = true,
                Ok(Note::Watch(WatchEvent::Lost { .. })) => wants_scan = true,
                Ok(Note::Watch(WatchEvent::Changes { changes })) => {
                    let paths: Vec<(String, ChangeKind)> = changes
                        .iter()
                        .filter_map(|change| {
                            Some((
                                share::relative(&self.root, Path::new(&change.path))?,
                                change.kind,
                            ))
                        })
                        .collect();
                    // Other rules, or a flood in which one look at everything is cheaper.
                    let is_much = paths.len() > 500
                        || paths.iter().any(|(path, _)| path.ends_with(".gitignore"));
                    if is_much {
                        wants_scan = true;
                    } else {
                        is_changed |= self.follow(&paths);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if wants_scan && scanned.elapsed() > BETWEEN_SCANS && !self.is_over() {
                wants_scan = false;
                is_changed |= self.scan();
                scanned = Instant::now();
            }
            if is_changed && saved.elapsed() > SAVE_AFTER {
                self.save();
                saved = Instant::now();
                is_changed = false;
            }
        }
        if is_changed {
            self.save();
        }
    }

    fn save(&self) {
        // It can always be made again, so a full disk is no reason to complain.
        if let Ok(bytes) = rmp_serde::to_vec(&*read(&self.words)) {
            files::write(&self.dir.join("words"), &bytes, true, true).ok();
        }
        if let Some(meaning) = &*read(&self.meaning)
            && let Ok(bytes) = rmp_serde::to_vec(meaning)
        {
            files::write(&self.dir.join("meaning"), &bytes, true, true).ok();
        }
    }

    /// Compares everything with what is known, and reads what is different.
    fn scan(&self) -> bool {
        let mut rules = Rules::new(&self.root, (self.filter)());
        let entries: HashMap<String, words::Stamp> = share::scan(&mut rules, "")
            .into_iter()
            .filter(|entry| !entry.folder && entry.size <= LARGEST)
            .map(|entry| (entry.path, (entry.size, entry.modified)))
            .collect();
        let (gone, todo) = {
            let words = read(&self.words);
            let gone: Vec<String> = words
                .paths()
                .filter(|path| !entries.contains_key(*path))
                .map(str::to_owned)
                .collect();
            let mut todo: Vec<String> = entries
                .iter()
                .filter(|(path, stamp)| words.stamp(path) != Some(**stamp))
                .map(|(path, _)| path.clone())
                .collect();
            todo.sort();
            (gone, todo)
        };
        let is_changed = !gone.is_empty() || !todo.is_empty();
        self.forget(&gone);
        self.take_in(&todo);
        is_changed
    }

    fn forget(&self, gone: &[String]) {
        if gone.is_empty() {
            return;
        }
        let mut words = write(&self.words);
        for path in gone {
            words.remove(path);
        }
        drop(words);
        if let Some(meaning) = &mut *write(&self.meaning) {
            for path in gone {
                meaning.remove(path);
            }
        }
    }

    fn take_in(&self, paths: &[String]) {
        self.waiting.store(paths.len(), Ordering::Relaxed);
        for batch in paths.chunks(BATCH) {
            if self.is_over() {
                return;
            }
            let began = Instant::now();
            // Read without holding up a search.
            let found: Vec<(&String, Option<words::Read>)> = batch
                .iter()
                .map(|path| {
                    let found = self.text(path);
                    (
                        path,
                        found.map(|(stamp, text)| words::read(path, stamp, &text)),
                    )
                })
                .collect();
            let mut words = write(&self.words);
            for (path, one) in found {
                match one {
                    Some(one) => words.add(one),
                    None => words.remove(path),
                }
            }
            if words.is_untidy() {
                words.tidy();
            }
            drop(words);
            self.waiting.fetch_sub(batch.len(), Ordering::Relaxed);
            // Leaves half of one processor core at the most to others.
            thread::sleep(began.elapsed().min(Duration::from_millis(200)));
        }
    }

    fn follow(&self, changes: &[(String, ChangeKind)]) -> bool {
        let rules = self.rules_now();
        let mut gone = Vec::new();
        let mut todo = Vec::new();
        for (path, kind) in changes {
            let safe_place = crate::share::place(&self.root, path).ok();
            if *kind == ChangeKind::Deleted || safe_place.is_none() || !self.may_show(&rules, path)
            {
                let within = format!("{path}/");
                let words = read(&self.words);
                gone.extend(
                    words
                        .paths()
                        .filter(|known| *known == path || known.starts_with(&within))
                        .map(str::to_owned),
                );
            } else if safe_place.as_ref().is_some_and(|place| place.is_dir()) {
                // A folder that was moved here. Its files are not named one by one.
                if *kind == ChangeKind::Added && lock(&rules).0.allows(path, true).is_ok() {
                    let mut rules = Rules::new(&self.root, (self.filter)());
                    let inside = share::scan(&mut rules, path);
                    todo.extend(
                        inside
                            .into_iter()
                            .filter(|one| !one.folder)
                            .map(|one| one.path),
                    );
                }
            } else {
                todo.push(path.clone());
            }
        }
        todo.retain(|path| self.may_show(&rules, path));
        todo.sort();
        todo.dedup();
        self.forget(&gone);
        self.take_in(&todo);
        !gone.is_empty() || !todo.is_empty()
    }

    /// Has the model read a few more files. Gives back whether there are more.
    fn learn_some(&self) -> Result<bool> {
        let Some(embed) = lock(&self.embed).clone() else {
            let mut meaning = write(&self.meaning);
            if meaning.take().is_some() {
                fs::remove_file(self.dir.join("meaning")).ok();
            }
            return Ok(false);
        };
        let name = embed.name();
        if read(&self.meaning)
            .as_ref()
            .is_none_or(|one| one.model != name)
        {
            let kept = load::<Meaning>(&self.dir.join("meaning")).filter(|one| one.model == name);
            *write(&self.meaning) = Some(kept.unwrap_or_else(|| Meaning::new(&name)));
        }
        let todo: Vec<String> = {
            let (words, meaning) = (read(&self.words), read(&self.meaning));
            let Some(meaning) = &*meaning else {
                return Ok(false);
            };
            let mut todo: Vec<String> = words
                .paths()
                .filter(|path| meaning.stamp(path) != words.stamp(path))
                .map(str::to_owned)
                .collect();
            if meaning.is_full() {
                todo.retain(|path| meaning.stamp(path).is_some());
            }
            todo.sort();
            todo
        };
        self.meaning_waiting.store(todo.len(), Ordering::Relaxed);
        let rules = self.rules_now();
        let mut texts = Vec::new();
        let mut read_files = Vec::new();
        for path in &todo {
            // The rules count at the moment of sending.
            let found = self
                .may_show(&rules, path)
                .then(|| self.text(path))
                .flatten();
            let Some((stamp, text)) = found else {
                // The words will follow. Until then it is not asked for again.
                if let Some(meaning) = &mut *write(&self.meaning) {
                    let stamp = read(&self.words).stamp(path).unwrap_or_default();
                    meaning.put(path, stamp, Vec::new());
                }
                continue;
            };
            let pieces = meaning::pieces(path, &text);
            read_files.push((
                path.clone(),
                stamp,
                pieces.iter().map(|one| one.line).collect(),
            ));
            texts.extend(pieces.into_iter().map(|one| one.text));
            if texts.len() >= AT_ONCE {
                break;
            }
        }
        let mut numbers = Vec::with_capacity(texts.len());
        for part in texts.chunks(AT_ONCE) {
            let more = embed.embed(part, &self.stop)?;
            if more.len() != part.len() {
                return Err(Error::unknown("The model gave back too few answers"));
            }
            numbers.extend(more);
        }
        let mut numbers = numbers.into_iter();
        // Another model may have been chosen meanwhile.
        if let Some(meaning) = write(&self.meaning)
            .as_mut()
            .filter(|one| one.model == name)
        {
            for (path, stamp, lines) in read_files {
                let lines: Vec<u32> = lines;
                let rows = lines.into_iter().zip(numbers.by_ref()).collect();
                meaning.put(&path, stamp, rows);
            }
        }
        *lock(&self.problem) = None;
        Ok(!todo.is_empty())
    }
}

fn load<T: for<'a> serde::Deserialize<'a>>(path: &Path) -> Option<T> {
    rmp_serde::from_slice(&fs::read(path).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::session::tests::wait;

    /// Knows two subjects, and what was sent to it.
    #[derive(Default)]
    struct Script {
        sent: Mutex<Vec<String>>,
        fails: AtomicBool,
    }

    impl Embed for Script {
        fn name(&self) -> String {
            "script".to_owned()
        }

        fn embed(&self, texts: &[String], _: &AtomicBool) -> Result<Vec<Vec<f32>>> {
            if self.fails.load(Ordering::Relaxed) {
                return Err(Error::unknown("no luck"));
            }
            lock(&self.sent).extend(texts.iter().cloned());
            let has = |text: &str, words: &[&str]| {
                f32::from(u8::from(words.iter().any(|word| text.contains(word))))
            };
            Ok(texts
                .iter()
                .map(|text| {
                    vec![
                        has(text, &["car", "vehicle"]),
                        has(text, &["tree", "oak"]),
                        0.1,
                    ]
                })
                .collect())
        }
    }

    struct Place {
        dir: tempfile::TempDir,
    }

    impl Place {
        fn new(files: &[(&str, &str)]) -> Self {
            let place = Self {
                dir: tempfile::tempdir().unwrap(),
            };
            for (path, text) in files {
                place.put(path, text);
            }
            place
        }

        fn root(&self) -> PathBuf {
            self.dir.path().canonicalize().unwrap().join("project")
        }

        fn put(&self, path: &str, text: &str) {
            let place = self.dir.path().join("project").join(path);
            fs::create_dir_all(place.parent().unwrap()).unwrap();
            fs::write(place, text).unwrap();
        }

        fn keeper(&self) -> Keeper {
            Keeper::start(
                &self.root(),
                &self.dir.path().join("index"),
                Arc::new(FilterConfig::default),
            )
        }
    }

    fn paths(hits: &[Hit]) -> Vec<&str> {
        hits.iter().map(|hit| hit.path.as_str()).collect()
    }

    #[test]
    fn it_follows_changes_and_leaves_out_secrets() {
        let place = Place::new(&[
            ("src/a.rs", "fn one() {}\n\nfn find_apple() {}\n"),
            (".env", "APPLE=1\n"),
            (".gitignore", "made/\n"),
            ("made/b.rs", "fn made_apple() {}\n"),
        ]);
        let keeper = place.keeper();
        wait("it is read", || !keeper.search("apple", 9).is_empty());
        let hits = keeper.search("apple", 9);
        assert_eq!(paths(&hits), ["src/a.rs"]);
        assert_eq!(
            (hits[0].line, hits[0].text.as_str()),
            (3, "fn find_apple() {}")
        );
        assert_eq!(keeper.symbols("apple", 9).len(), 1);

        place.put("src/new.rs", "fn pear() {}\n");
        wait("a new file is found", || {
            !keeper.search("pear", 9).is_empty()
        });
        place.put("src/new.rs", "fn plum() {}\n");
        wait("it is as it is now", || {
            keeper.search("pear", 9).is_empty() && !keeper.search("plum", 9).is_empty()
        });
        fs::rename(
            place.root().join("src/new.rs"),
            place.root().join("src/moved.rs"),
        )
        .unwrap();
        wait("a renamed file is found only at its new path", || {
            paths(&keeper.search("plum", 9)) == ["src/moved.rs"]
                && keeper
                    .symbols("plum", 9)
                    .iter()
                    .map(|hit| hit.path.as_str())
                    .eq(["src/moved.rs"])
        });
        fs::remove_dir_all(place.root().join("src")).unwrap();
        wait("a folder that went is forgotten", || {
            keeper.search("plum", 9).is_empty() && keeper.symbols("plum", 9).is_empty()
        });
        // Left out from now on, even before it was looked through again.
        place.put("late.rs", "fn cherry() {}\n");
        wait("it is read", || !keeper.search("cherry", 9).is_empty());
        place.put(".gitignore", "made/\nlate.rs\n");
        assert!(keeper.search("cherry", 9).is_empty());
        assert!(keeper.symbols("cherry", 9).is_empty());
    }

    #[test]
    fn it_goes_on_from_what_was_kept() {
        let place = Place::new(&[("a.txt", "apple\n"), ("b.txt", "pear\n")]);
        let keeper = place.keeper();
        let kept = place.dir.path().join("index/words");
        wait("it is kept", || kept.is_file());
        drop(keeper);
        place.put("b.txt", "plum tree\n");
        let keeper = place.keeper();
        wait("it has both", || {
            !keeper.search("apple", 9).is_empty() && !keeper.search("plum", 9).is_empty()
        });
        assert!(keeper.search("pear", 9).is_empty());
        drop(keeper);
        fs::write(&kept, b"broken").unwrap();
        let keeper = place.keeper();
        wait("it is made anew", || !keeper.search("apple", 9).is_empty());
    }

    #[test]
    fn imports_follow_source_and_target_changes() {
        let place = Place::new(&[
            ("src/main.ts", "import './one';\n"),
            ("src/one.ts", "export {};\n"),
            (".gitignore", "src/two.ts\n"),
        ]);
        let keeper = place.keeper();
        let has_target = |expected| {
            matches!(keeper.imports("src/main.ts"), imports::View::Ready { edges, .. }
                if matches!(&edges[0].destination, imports::Destination::Local(path) if path == expected))
        };
        wait("the first import is indexed", || has_target("src/one.ts"));
        fs::rename(
            place.root().join("src/one.ts"),
            place.root().join("src/two.ts"),
        )
        .unwrap();
        place.put("src/main.ts", "import './two';\n");
        wait(
            "the changed request is indexed without linking an ignored target",
            || {
                matches!(keeper.imports("src/main.ts"), imports::View::Ready { edges, .. }
                if edges[0].request.specifier.as_deref() == Some("./two")
                    && matches!(edges[0].destination, imports::Destination::Unresolved))
            },
        );
        place.put(".gitignore", "");
        wait("the target is linkable after the ignore change", || {
            has_target("src/two.ts")
        });
        fs::remove_file(place.root().join("src/main.ts")).unwrap();
        assert!(matches!(
            keeper.imports("src/main.ts"),
            imports::View::Unavailable
        ));
    }

    #[test]
    fn meaning_is_off_until_a_model_is_chosen() {
        let place = Place::new(&[
            ("a.txt", "a red car\n"),
            ("b.txt", "an old oak\n"),
            (".env", "car=secret\n"),
        ]);
        let keeper = place.keeper();
        wait("it is read", || keeper.status().files == 2);
        let stop = AtomicBool::new(false);
        let refused = keeper.by_meaning("vehicle", 9, &stop).unwrap_err();
        assert!(refused.message.contains("is off"), "{refused}");
        assert_eq!(keeper.status().meaning, None);

        let script = Arc::new(Script::default());
        keeper.use_model(Some(script.clone()));
        wait("the model has read both", || {
            let status = keeper.status().meaning.unwrap();
            status.pieces == 2 && status.waiting == 0
        });
        // The word itself is in no file.
        assert_eq!(
            keeper.by_meaning("vehicle", 1, &stop).unwrap()[0].path,
            "a.txt"
        );
        assert!(keeper.search("vehicle", 9).is_empty());
        assert!(
            lock(&script.sent)
                .iter()
                .all(|text| !text.contains("secret"))
        );

        script.fails.store(true, Ordering::Relaxed);
        place.put("c.txt", "a tree\n");
        wait("the problem is said", || {
            keeper.status().meaning.unwrap().problem.as_deref() == Some("no luck")
        });
        assert!(
            !keeper.search("oak", 9).is_empty(),
            "words work all the same"
        );
        keeper.use_model(None);
        wait("it is forgotten", || {
            !place.dir.path().join("index/meaning").exists()
        });
        assert!(keeper.by_meaning("vehicle", 9, &stop).is_err());
    }

    /// By hand: `cargo test -p marrow-host --lib a_large_project -- --ignored --nocapture`.
    #[test]
    #[ignore = "measures"]
    fn a_large_project() {
        let place = Place::new(&[]);
        let count = std::env::var("FILES").map_or(20_000, |count| count.parse().unwrap());
        for number in 0..count {
            place.put(
                &format!("src/d{}/file_{number}.rs", number % 500),
                &format!(
                    "pub fn handle_{number}(value: u32) -> u32 {{\n    value + {number}\n}}\n"
                ),
            );
        }
        let began = Instant::now();
        let keeper = place.keeper();
        while keeper.status().files < count {
            thread::sleep(Duration::from_millis(50));
        }
        println!(
            "read {count} files in {:.1} s",
            began.elapsed().as_secs_f32()
        );
        for (what, query) in [("words", "handle 4711"), ("symbols", "handle_4711")] {
            let began = Instant::now();
            let found = if what == "words" {
                keeper.search(query, 20).len()
            } else {
                keeper.symbols(query, 20).len()
            };
            println!(
                "{what}: {found} in {:.1} ms",
                began.elapsed().as_secs_f32() * 1000.0
            );
        }
    }
}
