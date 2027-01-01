//! An agent's own copy of the project. It holds what the agent changed; everything else is the
//! project as it is now. The first command makes it a whole folder.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
};

use serde::{Deserialize, Serialize};

use super::merge;
use crate::{
    Error, Result, files,
    live::{net::lock, text},
    platform,
    share::{self, FilterConfig, Rules},
};

/// The project as it is now, with what is typed but not saved.
pub trait Source: Sync {
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>>;
    /// Files whose text on the disk is not the newest.
    fn unsaved(&self) -> Vec<String>;
}

/// Older copies linked these dependency folders back to the project.
const LEGACY_LINKS: &[&str] = &["node_modules", ".venv", "venv"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    /// The digest of the text it began from. Nothing if there was no file.
    base: Option<String>,
    is_gone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Changed {
    pub path: String,
    pub base: Option<Vec<u8>>,
    pub now: Option<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clash {
    pub path: String,
    pub what: String,
}

/// The size of a file and when it was changed.
type Stamp = (u64, u64);

pub struct Copy {
    root: PathBuf,
    dir: PathBuf,
    changes: BTreeMap<String, Change>,
    /// Size and time of each file that was copied, first in the project and then here.
    copied: HashMap<String, (Stamp, Stamp)>,
    /// Digests of what was written there that is not on the disk of the project.
    given: HashMap<String, String>,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = fs::symlink_metadata(path).ok()?;
    meta.is_file().then(|| (meta.len(), share::modified(&meta)))
}

fn unlink_legacy_dependencies(folder: &Path) -> Result<()> {
    if platform::is_reparse_or_symlink(&fs::symlink_metadata(folder)?) {
        return Err(Error::unknown("The command copy must be a regular folder"));
    }
    let mut pending = vec![folder.to_owned()];
    while let Some(folder) = pending.pop() {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)?;
            let is_dependency = LEGACY_LINKS
                .iter()
                .any(|name| entry.file_name().eq_ignore_ascii_case(name));
            if is_dependency {
                if platform::is_reparse_or_symlink(&meta) {
                    platform::unlink_folder(&path)?;
                }
            } else if meta.is_dir() && !platform::is_reparse_or_symlink(&meta) {
                pending.push(path);
            }
        }
    }
    Ok(())
}

/// Whether an agent may see a path, by the rules for what is shared.
pub fn allowed(root: &Path, config: &FilterConfig, path: &str) -> Result<String> {
    let clean = share::clean_path(path)?;
    let mut rules = Rules::new(root, config.clone());
    for (at, _) in clean.match_indices('/') {
        rules.read_ignore(&clean[..at]);
    }
    rules
        .allows(&clean, false)
        .map_err(|reason| Error::unknown(format!("{clean} is left out: {}", reason.words())))?;
    // Also refuses links on the way.
    share::place(root, &clean)?;
    Ok(clean)
}

impl Copy {
    /// Opens the copy that is kept in `dir`, or begins one.
    pub fn open(root: &Path, dir: &Path) -> Self {
        let changes = fs::read(dir.join("copy.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            root: root.to_owned(),
            dir: dir.to_owned(),
            changes,
            copied: HashMap::new(),
            given: HashMap::new(),
        }
    }

    /// Where commands run.
    pub fn folder(&self) -> PathBuf {
        self.dir.join("files")
    }

    pub fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }

    pub fn paths(&self) -> Vec<String> {
        self.changes.keys().cloned().collect()
    }

    fn save(&self) -> Result<()> {
        let json = serde_json::to_vec(&self.changes).map_err(Error::unknown)?;
        files::write(&self.dir.join("copy.json"), &json, true, true)
    }

    fn keep(&self, bytes: &[u8]) -> Result<String> {
        let digest = share::digest_hex(bytes);
        let place = self.dir.join("base").join(&digest);
        if !place.is_file() {
            files::write(&place, bytes, true, true)?;
        }
        Ok(digest)
    }

    fn base(&self, change: &Change) -> Result<Option<Vec<u8>>> {
        change
            .base
            .as_ref()
            .map(|digest| files::read(&self.dir.join("base").join(digest)))
            .transpose()
    }

    fn mine(&self, path: &str, change: &Change) -> Result<Option<Vec<u8>>> {
        if change.is_gone {
            return Ok(None);
        }
        files::read(&share::place(&self.folder(), path)?).map(Some)
    }

    pub fn read(&self, source: &dyn Source, path: &str) -> Result<Option<Vec<u8>>> {
        match self.changes.get(path) {
            Some(change) => self.mine(path, change),
            None => source.read(path),
        }
    }

    /// Writes a file, or deletes it if there are no bytes.
    pub fn write(&mut self, source: &dyn Source, path: &str, new: Option<&[u8]>) -> Result<()> {
        let base = match self.changes.get(path) {
            Some(change) => self.base(change)?,
            None => source.read(path)?,
        };
        self.put(path, base.as_deref(), new)
    }

    fn put(&mut self, path: &str, base: Option<&[u8]>, new: Option<&[u8]>) -> Result<()> {
        let place = share::place(&self.folder(), path)?;
        match new {
            Some(bytes) => files::write(&place, bytes, true, true)?,
            None if place.is_file() => files::delete(&place, false, false)?,
            None => {}
        }
        if base == new {
            self.changes.remove(path);
            // To be copied anew, in case the project moved on.
            self.copied.remove(path);
        } else {
            let base = base.map(|bytes| self.keep(bytes)).transpose()?;
            let is_gone = new.is_none();
            self.changes
                .insert(path.to_owned(), Change { base, is_gone });
        }
        self.save()
    }

    /// Takes back what was changed in these files here.
    pub fn undo(&mut self, paths: &[String]) -> Result<()> {
        for path in paths {
            if let Some(change) = self.changes.get(path) {
                let base = self.base(change)?;
                self.put(path, base.as_deref(), base.as_deref())?;
            }
        }
        Ok(())
    }

    pub fn changes(&self) -> Result<Vec<Changed>> {
        self.changes
            .iter()
            .map(|(path, change)| {
                Ok(Changed {
                    path: path.clone(),
                    base: self.base(change)?,
                    now: self.mine(path, change)?,
                })
            })
            .collect()
    }

    /// The project has these now, or does not want them: they are no longer changes.
    pub fn settle(&mut self, submitted: &[Changed], source: &dyn Source) -> Result<()> {
        for one in submitted {
            let Some(change) = self.changes.get(&one.path) else {
                continue;
            };
            if self.mine(&one.path, change)? == one.now {
                self.changes.remove(&one.path);
                self.copied.remove(&one.path);
                let place = share::place(&self.folder(), &one.path)?;
                if place.is_file() {
                    files::delete(&place, false, false)?;
                }
            } else {
                // Changed again since. What it began from is what the project has now.
                let mine = self.mine(&one.path, change)?;
                let theirs = source.read(&one.path)?;
                let merged = join(one.now.as_deref(), mine.as_deref(), theirs.as_deref());
                self.put(&one.path, theirs.as_deref(), merged.bytes.as_deref())?;
            }
        }
        self.save()
    }

    /// Takes in what others changed in the project since. Where both changed the same lines, the
    /// copy has both sides afterwards, and this says so.
    pub fn catch_up(&mut self, source: &dyn Source) -> Result<Vec<Clash>> {
        let mut clashes = Vec::new();
        for path in self.paths() {
            let Some(change) = self.changes.get(&path) else {
                continue;
            };
            let theirs = source.read(&path)?;
            let base = self.base(change)?;
            if theirs == base {
                continue;
            }
            let mine = self.mine(&path, change)?;
            let joined = join(base.as_deref(), mine.as_deref(), theirs.as_deref());
            if let Some(what) = joined.clash {
                clashes.push(Clash {
                    path: path.clone(),
                    what,
                });
            }
            self.put(&path, theirs.as_deref(), joined.bytes.as_deref())?;
        }
        Ok(clashes)
    }

    /// Makes the folder whole and up to date, so that commands work in it.
    pub fn fill(&mut self, source: &dyn Source, config: &FilterConfig) -> Result<()> {
        let folder = self.folder();
        fs::create_dir_all(&folder)?;
        if self.copied.is_empty() {
            unlink_legacy_dependencies(&folder)?;
            // What an earlier start of Marrow left there may be old.
            let known: HashSet<&String> = self.changes.keys().collect();
            let mut rules = Rules::new(&folder, config.clone());
            for entry in share::scan(&mut rules, "") {
                if !entry.folder && !known.contains(&entry.path) {
                    fs::remove_file(folder.join(&entry.path)).ok();
                }
            }
        }
        let entries = share::scan(&mut Rules::new(&self.root, config.clone()), "");
        let mut unsaved: HashSet<String> = source.unsaved().into_iter().collect();
        let mut todo = Vec::new();
        let mut present = HashSet::with_capacity(entries.len());
        for entry in &entries {
            if entry.folder {
                fs::create_dir_all(folder.join(&entry.path))?;
                continue;
            }
            present.insert(entry.path.as_str());
            if self.changes.contains_key(&entry.path) || unsaved.contains(&entry.path) {
                continue;
            }
            let now = (entry.size, entry.modified);
            if self
                .copied
                .get(&entry.path)
                .is_none_or(|known| known.0 != now)
            {
                todo.push((entry.path.clone(), now));
            }
        }
        let copied = Mutex::new(Vec::with_capacity(todo.len()));
        let failed = Mutex::new(None);
        let workers = thread::available_parallelism().map_or(4, |count| count.get().min(8));
        thread::scope(|scope| {
            for part in todo.chunks(todo.len().div_ceil(workers).max(1)) {
                let (copied, failed, folder, root) = (&copied, &failed, &folder, &self.root);
                scope.spawn(move || {
                    let mut done = Vec::with_capacity(part.len());
                    for (path, before) in part {
                        let place = folder.join(path);
                        match fs::copy(root.join(path), &place) {
                            Ok(_) => {
                                if let Some(here) = stamp(&place) {
                                    done.push((path.clone(), (*before, here)));
                                }
                            }
                            // Deleted in the meantime.
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                            Err(error) => {
                                lock(failed).get_or_insert(error);
                                break;
                            }
                        }
                    }
                    lock(copied).append(&mut done);
                });
            }
        });
        if let Some(error) = lock(&failed).take() {
            return Err(error.into());
        }
        self.copied.extend(lock(&copied).drain(..));
        unsaved.retain(|path| !self.changes.contains_key(path));
        for path in unsaved {
            if let Some(bytes) = source.read(&path)? {
                let place = share::place(&folder, &path)?;
                files::write(&place, &bytes, true, true)?;
                if let Some(here) = stamp(&place) {
                    // No time of the project fits, so it is written again next time.
                    let digest = self.keep(&bytes)?;
                    self.given.insert(path.clone(), digest);
                    self.copied.insert(path, ((0, 0), here));
                }
            } else {
                // Deleted by the team, though the project still has it.
                self.copied.remove(&path);
                fs::remove_file(folder.join(&path)).ok();
            }
        }
        let old: Vec<String> = self
            .copied
            .iter()
            .filter(|(path, known)| known.0 != (0, 0) && !present.contains(path.as_str()))
            .map(|(path, _)| path.clone())
            .collect();
        for path in old {
            self.copied.remove(&path);
            if !self.changes.contains_key(&path) {
                fs::remove_file(folder.join(&path)).ok();
            }
        }
        Ok(())
    }

    /// Finds what a command changed in the folder.
    pub fn gather(&mut self, source: &dyn Source, config: &FilterConfig) -> Result<Vec<String>> {
        let folder = self.folder();
        let mut found = Vec::new();
        let mut present = HashSet::new();
        for entry in share::scan(&mut Rules::new(&folder, config.clone()), "") {
            if entry.folder {
                continue;
            }
            let now = (entry.size, entry.modified);
            let is_known = self
                .copied
                .get(&entry.path)
                .is_some_and(|known| known.1 == now);
            if !is_known && !self.changes.contains_key(&entry.path) {
                found.push(entry.path.clone());
            }
            present.insert(entry.path);
        }
        let gone: Vec<String> = self
            .copied
            .keys()
            .filter(|path| !present.contains(*path) && !self.changes.contains_key(*path))
            .cloned()
            .collect();
        let mut changed = Vec::new();
        for path in found.into_iter().chain(gone) {
            let place = share::place(&folder, &path)?;
            let mine = place.is_file().then(|| files::read(&place)).transpose()?;
            let is_as_copied = match self.copied.get(&path) {
                // It was not there when the command began.
                None => source.read(&path)?.is_none(),
                Some((then, _)) => stamp(&self.root.join(&path)) == Some(*then),
            };
            // If someone changed it meanwhile, nobody knows what it began from. Then both are kept.
            let given = self.given.get(&path).filter(|_| {
                self.copied
                    .get(&path)
                    .is_some_and(|known| known.0 == (0, 0))
            });
            let base = if let Some(digest) = given {
                Some(files::read(&self.dir.join("base").join(digest))?)
            } else if is_as_copied {
                source.read(&path)?
            } else {
                None
            };
            if mine == base {
                if let Some(here) = stamp(&place)
                    && let Some(known) = self.copied.get_mut(&path)
                {
                    known.1 = here;
                }
                continue;
            }
            self.put(&path, base.as_deref(), mine.as_deref())?;
            changed.push(path);
        }
        // Files it had changed before may be gone now, or there again.
        for (path, change) in self.changes.clone() {
            let is_there = folder.join(&path).is_file();
            if is_there == change.is_gone {
                let base = self.base(&change)?;
                let mine = is_there
                    .then(|| files::read(&folder.join(&path)))
                    .transpose()?;
                self.put(&path, base.as_deref(), mine.as_deref())?;
                changed.push(path);
            }
        }
        Ok(changed)
    }

    /// Throws the copy away.
    pub fn clear(&mut self) -> Result<()> {
        self.changes.clear();
        self.copied.clear();
        self.given.clear();
        if self.dir.is_dir() {
            fs::remove_dir_all(&self.dir)?;
        }
        Ok(())
    }
}

pub struct Joined {
    pub bytes: Option<Vec<u8>>,
    pub clash: Option<String>,
}

/// Puts two versions of a file together. Nothing means that there is no file.
pub fn join(base: Option<&[u8]>, mine: Option<&[u8]>, theirs: Option<&[u8]>) -> Joined {
    let take = |bytes: Option<&[u8]>, clash: Option<&str>| Joined {
        bytes: bytes.map(<[u8]>::to_vec),
        clash: clash.map(str::to_owned),
    };
    if mine == theirs || theirs == base {
        return take(mine, None);
    }
    if mine == base {
        return take(theirs, None);
    }
    let (Some(mine), Some(theirs)) = (mine, theirs) else {
        return if mine.is_none() {
            take(
                theirs,
                Some("deleted here, but changed in the project since, so it was kept"),
            )
        } else {
            take(
                mine,
                Some("changed here, but deleted in the project since, so it was kept"),
            )
        };
    };
    let old = base.map_or(Some(("".into(), text::Form::default())), text::read);
    let (Some((old, _)), Some((my_text, _)), Some((their_text, form))) =
        (old, text::read(mine), text::read(theirs))
    else {
        return take(
            Some(mine),
            Some("not a text, and changed on both sides. This is the version of this copy"),
        );
    };
    let merged = merge::merge(&old, &my_text, &their_text);
    Joined {
        clash: (merged.clashes() > 0).then(|| {
            format!(
                "{} {} changed on both sides, marked with <<<<<<< and >>>>>>>",
                merged.clashes(),
                if merged.clashes() == 1 {
                    "place"
                } else {
                    "places"
                }
            )
        }),
        bytes: Some(text::write(&merged.marked(), form)),
    }
}

#[cfg(test)]
mod tests {
    use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};

    use super::*;

    struct Disk(PathBuf);

    impl Source for Disk {
        fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
            let place = self.0.join(path);
            place.is_file().then(|| files::read(&place)).transpose()
        }
        fn unsaved(&self) -> Vec<String> {
            Vec::new()
        }
    }

    fn project() -> (tempfile::TempDir, Disk, Copy) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.txt"), "1\n2\n3\n4\n5\n").unwrap();
        fs::write(root.join("b.txt"), "b\n").unwrap();
        fs::write(root.join(".env"), "KEY=1").unwrap();
        fs::write(root.join(".gitignore"), "made/\nnode_modules/\n").unwrap();
        let copy = Copy::open(&root, &dir.path().join("copy"));
        (dir, Disk(root), copy)
    }

    #[test]
    fn a_copy_changes_nothing_in_the_project() {
        let (dir, disk, mut copy) = project();
        copy.write(&disk, "src/a.txt", Some(b"mine\n")).unwrap();
        copy.write(&disk, "b.txt", None).unwrap();
        copy.write(&disk, "new.txt", Some(b"new\n")).unwrap();
        assert_eq!(disk.read("src/a.txt").unwrap().unwrap(), b"1\n2\n3\n4\n5\n");
        assert_eq!(copy.read(&disk, "b.txt").unwrap(), None);
        // It is still there after a restart.
        let again = Copy::open(&disk.0, &dir.path().join("copy"));
        assert_eq!(again.changes().unwrap(), copy.changes().unwrap());
        assert_eq!(again.changes().unwrap().len(), 3);
        // Changing it back is no change.
        copy.write(&disk, "b.txt", Some(b"b\n")).unwrap();
        assert_eq!(copy.paths(), ["new.txt", "src/a.txt"]);
    }

    #[test]
    fn what_others_do_meanwhile_is_taken_in() {
        let (_dir, disk, mut copy) = project();
        copy.write(&disk, "src/a.txt", Some(b"ONE\n2\n3\n4\n5\n"))
            .unwrap();
        copy.write(&disk, "b.txt", None).unwrap();
        fs::write(disk.0.join("src/a.txt"), "1\r\n2\r\n3\r\n4\r\nFIVE\r\n").unwrap();
        assert_eq!(copy.catch_up(&disk).unwrap(), []);
        assert_eq!(
            copy.read(&disk, "src/a.txt").unwrap().unwrap(),
            b"ONE\r\n2\r\n3\r\n4\r\nFIVE\r\n"
        );
        fs::write(disk.0.join("src/a.txt"), "uno\n2\n3\n4\nFIVE\n").unwrap();
        fs::write(disk.0.join("b.txt"), "b, but better\n").unwrap();
        let clashes = copy.catch_up(&disk).unwrap();
        assert_eq!(clashes.len(), 2);
        let marked = copy.read(&disk, "src/a.txt").unwrap().unwrap();
        assert!(merge::is_marked(std::str::from_utf8(&marked).unwrap()));
        assert_eq!(
            copy.read(&disk, "b.txt").unwrap().unwrap(),
            b"b, but better\n"
        );
        // Told once.
        assert_eq!(copy.catch_up(&disk).unwrap(), []);
    }

    #[test]
    fn commands_get_a_whole_folder_and_their_changes_are_found() {
        let (_dir, disk, mut copy) = project();
        fs::create_dir_all(disk.0.join("node_modules/x")).unwrap();
        fs::write(disk.0.join("node_modules/x/index.js"), "x").unwrap();
        let config = FilterConfig::default();
        copy.write(&disk, "b.txt", Some(b"mine\n")).unwrap();
        copy.fill(&disk, &config).unwrap();
        let folder = copy.folder();
        assert!(folder.join("src/a.txt").is_file());
        assert!(!folder.join(".env").exists());
        assert_eq!(fs::read(folder.join("b.txt")).unwrap(), b"mine\n");
        assert!(!folder.join("node_modules").exists());
        assert_eq!(copy.gather(&disk, &config).unwrap(), Vec::<String>::new());
        fs::write(folder.join("src/a.txt"), "formatted\n").unwrap();
        fs::write(folder.join("made.txt"), "made\n").unwrap();
        fs::create_dir_all(folder.join("made")).unwrap();
        fs::write(folder.join("made/x"), "x").unwrap();
        fs::remove_file(folder.join("b.txt")).unwrap();
        let mut found = copy.gather(&disk, &config).unwrap();
        found.sort();
        assert_eq!(found, ["b.txt", "made.txt", "src/a.txt"]);
        assert_eq!(copy.changes().unwrap().len(), 3);
        // The project moves on, and so does the rest of the folder.
        fs::write(disk.0.join("c.txt"), "c\n").unwrap();
        fs::remove_file(disk.0.join("src/a.txt")).unwrap();
        copy.fill(&disk, &config).unwrap();
        assert!(folder.join("c.txt").is_file());
        assert_eq!(fs::read(folder.join("src/a.txt")).unwrap(), b"formatted\n");
        // Throwing the copy away leaves the original dependencies alone.
        copy.clear().unwrap();
        assert!(!folder.exists());
        assert!(disk.0.join("node_modules/x/index.js").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn an_existing_copy_drops_dependency_links_without_touching_the_target() {
        let (_dir, disk, mut copy) = project();
        let modules = disk.0.join("node_modules");
        fs::create_dir_all(&modules).unwrap();
        fs::write(modules.join("index.js"), "original").unwrap();
        let config = FilterConfig::default();
        let old_folder = copy.folder().join("removed-from-project");
        fs::create_dir_all(&old_folder).unwrap();
        let link = old_folder.join("node_modules");
        std::os::unix::fs::symlink(&modules, &link).unwrap();

        copy.fill(&disk, &config).unwrap();

        assert!(fs::symlink_metadata(link).is_err());
        assert_eq!(
            fs::read_to_string(modules.join("index.js")).unwrap(),
            "original"
        );
    }

    #[test]
    fn a_change_during_a_command_keeps_both() {
        let (_dir, disk, mut copy) = project();
        let config = FilterConfig::default();
        copy.fill(&disk, &config).unwrap();
        fs::write(copy.folder().join("b.txt"), "by the command\n").unwrap();
        fs::write(disk.0.join("b.txt"), "by a person meanwhile\n").unwrap();
        copy.gather(&disk, &config).unwrap();
        assert_eq!(copy.catch_up(&disk).unwrap().len(), 1);
        let both = String::from_utf8(copy.read(&disk, "b.txt").unwrap().unwrap()).unwrap();
        assert!(both.contains("by the command") && both.contains("by a person meanwhile"));
    }

    #[test]
    fn secrets_and_the_outside_stay_out_of_reach() {
        let (_dir, disk, _) = project();
        let config = FilterConfig::default();
        for path in [
            ".env",
            "../x",
            ".git/config",
            "made/x",
            "/etc/passwd",
            "C:/x",
            "a\\b",
        ] {
            assert!(allowed(&disk.0, &config, path).is_err(), "{path}");
        }
        assert_eq!(
            allowed(&disk.0, &config, "./src/a.txt").unwrap(),
            "src/a.txt"
        );
    }

    /// An agent and a person change the same files at random. Every line that either wrote is in
    /// the copy after catching up, unless its writer took it away again.
    #[test]
    fn no_line_is_lost_between_copy_and_project() {
        for seed in 0..60 {
            let mut random = StdRng::seed_from_u64(seed);
            let (_dir, disk, mut copy) = project();
            for step in 0..12 {
                let path = *["src/a.txt", "b.txt"].choose(&mut random).unwrap();
                let add = |bytes: Option<Vec<u8>>, line: &str, random: &mut StdRng| {
                    let text = String::from_utf8(bytes.unwrap_or_default()).unwrap();
                    let mut lines: Vec<String> =
                        text.split_inclusive('\n').map(str::to_owned).collect();
                    lines.insert(random.gen_range(0..=lines.len()), format!("{line}\n"));
                    lines.concat()
                };
                let mine = format!("agent {step}");
                let new = add(copy.read(&disk, path).unwrap(), &mine, &mut random);
                copy.write(&disk, path, Some(new.as_bytes())).unwrap();
                let theirs = format!("person {step}");
                let new = add(disk.read(path).unwrap(), &theirs, &mut random);
                fs::write(disk.0.join(path), new).unwrap();
                if random.gen_bool(0.5) {
                    copy.catch_up(&disk).unwrap();
                    let whole =
                        String::from_utf8(copy.read(&disk, path).unwrap().unwrap()).unwrap();
                    assert!(
                        whole.contains(&mine) && whole.contains(&theirs),
                        "seed {seed}"
                    );
                }
            }
        }
    }
}
