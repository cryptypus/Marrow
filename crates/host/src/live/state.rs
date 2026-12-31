//! What everyone in a live project agrees on: which files there are, where, and what is in them.
//!
//! Each change makes a [`Delta`], a piece of state. Deltas can arrive in any order, twice, or
//! after a week, and all copies still end up the same. Nothing here decides by a clock: a change
//! is newer than another if whoever made it had seen the other.
//!
//! - A file has a number for life, so an edit finds it after a move.
//! - Deleting means "as far as I have seen it". A file with an edit that the deleter had not seen
//!   stays.
//! - What is not text is replaced as a whole. Two replacements that did not know of each other are
//!   both kept, and a person chooses.
//! - Two files may want the same name. One gets it, the other gets a name with its author's.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use super::text::{Form, Text};
use crate::{Error, Result};

pub type FileId = u64;
pub type Digest = [u8; 32];

/// When something was done, counted in changes and not in seconds.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
pub struct Stamp {
    pub count: u64,
    /// Who did it: one start of the program on one computer.
    pub replica: u32,
}

/// What someone has seen: from each replica, everything up to this count.
pub type Seen = BTreeMap<u32, u64>;

fn covers(all: &Seen, part: &Seen) -> bool {
    part.iter()
        .all(|(replica, count)| all.get(replica).is_some_and(|known| known >= count))
}

fn join(into: &mut Seen, more: &Seen) {
    for (replica, count) in more {
        let known = into.entry(*replica).or_default();
        *known = (*known).max(*count);
    }
}

/// A value of which the newest one counts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Latest<T> {
    pub value: T,
    pub at: Stamp,
    pub by: Arc<str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Kind {
    Text,
    /// Kept as whole versions.
    Bytes,
    Folder,
}

/// What a version of a file holds. Not known until the file has been read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Content {
    pub kind: Kind,
    /// Of the bytes on the disk before any edit.
    pub digest: Digest,
    pub size: u64,
}

/// One whole version of a file, with the edits made to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub at: Stamp,
    pub by: Arc<str>,
    pub content: Option<Content>,
    /// What it takes the place of.
    pub replaces: Seen,
    /// Rivals that `replaces` happens to cover, and that stay.
    #[serde(default)]
    pub keeps: Vec<Stamp>,
    pub edits: Seen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Deletion {
    pub at: Stamp,
    pub by: Arc<str>,
    pub seen: Seen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct File {
    pub path: Latest<Arc<str>>,
    pub form: Latest<Form>,
    pub versions: Vec<Version>,
    pub deletions: Vec<Deletion>,
}

/// Edits to the text of one version.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Edits {
    pub version: Stamp,
    #[serde(with = "serde_bytes")]
    pub update: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Delta {
    pub id: FileId,
    pub path: Option<Latest<Arc<str>>>,
    pub form: Option<Latest<Form>>,
    pub versions: Vec<Version>,
    pub deletions: Vec<Deletion>,
    pub edits: Vec<Edits>,
    /// What the version had seen before this. Whoever has not seen all of that is missing
    /// something, and must not believe to have everything once this arrives. `None` if nothing
    /// before it is needed.
    pub after: Option<Seen>,
}

impl Delta {
    fn of(id: FileId) -> Self {
        Self {
            id,
            path: None,
            form: None,
            versions: Vec::new(),
            deletions: Vec::new(),
            edits: Vec::new(),
            after: None,
        }
    }

    /// Whether it only tells what a file holds that nobody has changed.
    pub fn is_only_description(&self) -> bool {
        self.path.is_none()
            && self.form.is_none()
            && self.deletions.is_empty()
            && self.edits.is_empty()
            && self
                .versions
                .iter()
                .all(|version| version.replaces.is_empty())
    }

    /// Whether it changes anything but the text of a file.
    pub fn is_only_text(&self) -> bool {
        self.path.is_none() && self.form.is_none() && self.deletions.is_empty()
    }
}

/// What a delta changed here.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Changed {
    /// Something that came before this is missing. The whole file has to be asked for.
    pub gap: bool,
    /// Something is new.
    pub any: bool,
    /// The text or bytes to show are different.
    pub content: bool,
    /// Files whose name, or whether they exist, may be different. Not only the one in the delta.
    pub names: BTreeSet<FileId>,
    /// It was deleted by someone who had not seen the last edits, so it stays.
    pub kept: bool,
}

enum TextOf {
    /// Edits as they came. They may be waiting for the text they were made in, and the library
    /// that merges them can lose removals if it gets them before it.
    Stored(Vec<Vec<u8>>),
    Open(Box<Text>),
}

/// `None` if the text from before the first edit is missing. The library forgets removals in a text
/// that it does not have, without saying so.
fn load(replica: u32, original: Option<&str>, stored: &[Vec<u8>]) -> Option<Box<Text>> {
    let mut text = Text::empty(replica);
    if let Some(original) = original {
        text.seed(original);
    }
    for update in stored {
        text.apply(update).ok()?;
    }
    let is_whole = original.is_some() || text.is_seeded();
    (is_whole && !text.waits()).then(|| Box::new(text))
}

impl File {
    fn seen(&self) -> Seen {
        let mut all = Seen::new();
        for version in &self.versions {
            join(&mut all, &version.edits);
        }
        all
    }

    /// Whoever deletes a file means the versions they know. It is gone once each version was
    /// deleted by someone who knew it with all its edits.
    pub fn exists(&self) -> bool {
        let standing = self.standing();
        standing.iter().any(|version| !self.was_deleted(version))
    }

    fn was_deleted(&self, version: &Version) -> bool {
        let mut deletions = self.deletions.iter();
        deletions.any(|deletion| covers(&deletion.seen, &version.edits))
    }

    /// Versions that no other version took the place of.
    fn standing(&self) -> Vec<&Version> {
        let is_replaced = |version: &Version| {
            self.versions.iter().any(|other| {
                other.at != version.at
                    && !other.keeps.contains(&version.at)
                    && covers(&other.replaces, &version.edits)
            })
        };
        self.versions
            .iter()
            .filter(|version| !is_replaced(version))
            .collect()
    }

    /// The versions that count. More than one is a conflict.
    pub fn current(&self) -> Vec<&Version> {
        let mut current = self.standing();
        // What was deleted does not come back only because another version keeps the file.
        if current.iter().any(|version| !self.was_deleted(version)) {
            current.retain(|version| !self.was_deleted(version));
        }
        current.sort_by_key(|version| std::cmp::Reverse(version.at));
        current
    }

    /// The version that has the file's name.
    pub fn shown(&self) -> Option<&Version> {
        self.current().first().copied()
    }

    pub fn kind(&self) -> Option<Kind> {
        self.shown()?.content.map(|content| content.kind)
    }

    fn is_folder(&self) -> bool {
        self.kind() == Some(Kind::Folder)
    }

    fn digest(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        self.path.at.hash(&mut hasher);
        self.form.at.hash(&mut hasher);
        for version in &self.versions {
            (version.at, version.content.is_some(), &version.edits).hash(&mut hasher);
        }
        for deletion in &self.deletions {
            (deletion.at, &deletion.seen).hash(&mut hasher);
        }
        hasher.finish()
    }
}

/// Names that are the same file on some system are the same here on every system.
pub fn name_key(path: &str) -> String {
    if path.is_ascii() {
        path.to_ascii_lowercase()
    } else {
        path.nfc().collect::<String>().to_lowercase()
    }
}

fn parents(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/').map(|(at, _)| &path[..at])
}

#[derive(Default)]
struct Names {
    /// The files that want each name.
    wanted: HashMap<String, Vec<FileId>>,
    /// How many files are somewhere inside each folder.
    folders: HashMap<String, u32>,
}

/// Compared in groups, so that two copies find what differs without sending a list of everything.
pub const GROUPS: usize = 256;

pub struct State {
    pub replica: u32,
    pub me: Arc<str>,
    count: u64,
    files: HashMap<FileId, File>,
    texts: HashMap<(FileId, Stamp), TextOf>,
    names: Names,
    digests: HashMap<FileId, u64>,
    groups: Vec<u64>,
    /// Files whose name may be another one because of a change to a different file.
    affected: BTreeSet<FileId>,
}

impl State {
    pub fn new(replica: u32, me: &str) -> Self {
        Self {
            replica,
            me: me.into(),
            count: 0,
            files: HashMap::new(),
            texts: HashMap::new(),
            names: Names::default(),
            digests: HashMap::new(),
            groups: vec![0; GROUPS],
            affected: BTreeSet::new(),
        }
    }

    /// One that knows nothing, but goes on counting where this one is.
    pub fn empty(&self) -> Self {
        Self {
            count: self.count,
            ..Self::new(self.replica, &self.me)
        }
    }

    pub fn take_affected(&mut self) -> BTreeSet<FileId> {
        std::mem::take(&mut self.affected)
    }

    pub fn len(&self) -> usize {
        self.files.len()
    }

    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    pub fn get(&self, id: FileId) -> Option<&File> {
        self.files.get(&id)
    }

    pub fn ids(&self) -> impl Iterator<Item = FileId> + '_ {
        self.files.keys().copied()
    }

    fn known(&self, id: FileId) -> Result<&File> {
        self.files
            .get(&id)
            .ok_or_else(|| Error::unknown("This file is not part of the live project"))
    }

    fn stamp(&mut self) -> Stamp {
        self.count += 1;
        Stamp {
            count: self.count,
            replica: self.replica,
        }
    }

    fn latest<T>(&mut self, value: T) -> Latest<T> {
        Latest {
            value,
            at: self.stamp(),
            by: Arc::clone(&self.me),
        }
    }

    // Changes made here.

    pub fn create(&mut self, path: &str, form: Form, content: Option<Content>) -> Delta {
        let mut id = super::random();
        while id == 0 || self.files.contains_key(&id) {
            id = super::random();
        }
        self.create_as(id, path, form, content)
    }

    pub fn create_as(
        &mut self,
        id: FileId,
        path: &str,
        form: Form,
        content: Option<Content>,
    ) -> Delta {
        let mut delta = Delta::of(id);
        delta.path = Some(self.latest(path.into()));
        delta.form = Some(self.latest(form));
        let at = self.stamp();
        delta.versions.push(Version {
            at,
            by: Arc::clone(&self.me),
            content,
            replaces: Seen::new(),
            keeps: Vec::new(),
            edits: Seen::from([(at.replica, at.count)]),
        });
        self.merge(&delta);
        delta
    }

    /// Says what a version holds, once it has been read. Everyone reads the same.
    pub fn describe(&mut self, id: FileId, at: Stamp, content: Content) -> Option<Delta> {
        let version = self
            .files
            .get(&id)?
            .versions
            .iter()
            .find(|version| version.at == at && version.content.is_none())?;
        let mut version = version.clone();
        version.content = Some(content);
        let mut delta = Delta::of(id);
        delta.after = Some(version.edits.clone());
        delta.versions.push(version);
        self.merge(&delta);
        Some(delta)
    }

    pub fn rename(&mut self, id: FileId, path: &str) -> Result<Delta> {
        self.known(id)?;
        let mut delta = Delta::of(id);
        delta.path = Some(self.latest(path.into()));
        self.merge(&delta);
        Ok(delta)
    }

    pub fn reform(&mut self, id: FileId, form: Form) -> Result<Delta> {
        self.known(id)?;
        let mut delta = Delta::of(id);
        delta.form = Some(self.latest(form));
        self.merge(&delta);
        Ok(delta)
    }

    pub fn delete(&mut self, id: FileId) -> Result<Delta> {
        let seen = self.known(id)?.seen();
        let mut delta = Delta::of(id);
        delta.deletions.push(Deletion {
            at: self.stamp(),
            by: Arc::clone(&self.me),
            seen,
        });
        self.merge(&delta);
        Ok(delta)
    }

    /// Brings a deleted file back as it was.
    pub fn restore(&mut self, id: FileId) -> Result<Delta> {
        let mut version = self
            .known(id)?
            .shown()
            .cloned()
            .ok_or_else(|| Error::unknown("Nothing is left of this file"))?;
        let mut delta = Delta::of(id);
        delta.after = Some(version.edits.clone());
        let at = self.stamp();
        version.edits.insert(at.replica, at.count);
        delta.versions.push(version);
        self.merge(&delta);
        Ok(delta)
    }

    /// Takes the place of every version seen so far, which also settles a conflict.
    /// Puts a new version in the place of all that are known.
    pub fn replace(&mut self, id: FileId, content: Content) -> Result<Delta> {
        let replaces = self.known(id)?.seen();
        self.new_version(id, content, replaces, Vec::new())
    }

    /// Puts a new version in the place of one. Its rivals stay.
    pub fn replace_one(&mut self, id: FileId, old: Stamp, content: Content) -> Result<Delta> {
        let file = self.known(id)?;
        let version = file
            .versions
            .iter()
            .find(|version| version.at == old)
            .ok_or_else(|| Error::unknown("This version of the file is not known"))?;
        let mut replaces = version.replaces.clone();
        join(&mut replaces, &version.edits);
        let mut keeps = version.keeps.clone();
        for rival in file.current() {
            if rival.at != old && !keeps.contains(&rival.at) {
                keeps.push(rival.at);
            }
        }
        self.new_version(id, content, replaces, keeps)
    }

    fn new_version(
        &mut self,
        id: FileId,
        content: Content,
        replaces: Seen,
        keeps: Vec<Stamp>,
    ) -> Result<Delta> {
        let at = self.stamp();
        let mut delta = Delta::of(id);
        delta.versions.push(Version {
            at,
            by: Arc::clone(&self.me),
            content: Some(content),
            replaces,
            keeps,
            edits: Seen::from([(at.replica, at.count)]),
        });
        self.merge(&delta);
        Ok(delta)
    }

    /// Records an edit to the text, made with the document of [`State::text`] or elsewhere.
    pub fn edit(&mut self, id: FileId, at: Stamp, update: Vec<u8>) -> Result<Delta> {
        let mut version = self
            .known(id)?
            .versions
            .iter()
            .find(|version| version.at == at)
            .cloned()
            .ok_or_else(|| Error::unknown("This version of the file is not known"))?;
        let mut delta = Delta::of(id);
        delta.after = Some(version.edits.clone());
        let now = self.stamp();
        version.edits.insert(now.replica, now.count);
        delta.versions.push(version);
        delta.edits.push(Edits {
            version: at,
            update,
        });
        self.merge(&delta);
        Ok(delta)
    }

    // Changes made anywhere.

    /// Everything about a file, or only the edits that someone who knows `known` lacks.
    pub fn whole(&mut self, id: FileId, known: &[(Stamp, Vec<u8>)]) -> Option<Delta> {
        let file = self.files.get(&id)?;
        let mut delta = Delta {
            id,
            path: Some(file.path.clone()),
            form: Some(file.form.clone()),
            versions: file.versions.clone(),
            deletions: file.deletions.clone(),
            edits: Vec::new(),
            after: None,
        };
        for at in file.versions.iter().map(|version| version.at) {
            let updates = match self.texts.get(&(id, at)) {
                None => continue,
                Some(TextOf::Stored(updates)) => updates.clone(),
                Some(TextOf::Open(text)) => {
                    let known = known.iter().find(|(stamp, _)| *stamp == at);
                    let known = known.map_or(&[][..], |(_, vector)| vector);
                    vec![text.missing(known).ok()?]
                }
            };
            delta.edits.extend(updates.into_iter().map(|update| Edits {
                version: at,
                update,
            }));
        }
        Some(delta)
    }

    /// What is known of the texts of a file, for [`State::whole`] on another computer.
    pub fn texts_known(&mut self, id: FileId) -> Vec<(Stamp, Vec<u8>)> {
        let stamps: Vec<_> = self
            .files
            .get(&id)
            .map(|file| file.versions.iter().map(|version| version.at).collect())
            .unwrap_or_default();
        stamps
            .into_iter()
            .filter_map(|at| Some((at, self.text_of(id, at)?.known())))
            .collect()
    }

    pub fn merge(&mut self, delta: &Delta) -> Changed {
        let mut changed = Changed::default();
        let counts = delta
            .path
            .iter()
            .map(|path| path.at.count)
            .chain(delta.form.iter().map(|form| form.at.count))
            .chain(delta.deletions.iter().map(|deletion| deletion.at.count))
            .chain(
                delta
                    .versions
                    .iter()
                    .flat_map(|version| version.edits.values().copied()),
            );
        self.count = self.count.max(counts.max().unwrap_or_default());

        let before = self.files.get(&delta.id).map(|file| {
            (
                file.exists().then(|| Arc::clone(&file.path.value)),
                file.is_folder(),
                file.shown().map(|version| (version.at, version.content)),
                Some(file.path.at),
            )
        });
        for edits in &delta.edits {
            if edits.update.len() > 2 {
                self.apply(delta.id, edits, &mut changed);
            }
        }
        match self.files.get_mut(&delta.id) {
            Some(file) => {
                let (any, gap) = merge_file(file, delta);
                changed.any |= any;
                changed.gap = gap;
            }
            None => {
                // Without a name there is no file yet. Its creation is still on the way.
                let (Some(path), Some(form)) = (&delta.path, &delta.form) else {
                    return changed;
                };
                changed.any = true;
                self.files.insert(
                    delta.id,
                    File {
                        path: path.clone(),
                        form: form.clone(),
                        versions: delta.versions.clone(),
                        deletions: delta.deletions.clone(),
                    },
                );
            }
        }
        if !changed.any {
            return changed;
        }
        let Some(file) = self.files.get(&delta.id) else {
            return changed;
        };
        let after = (
            file.exists().then(|| Arc::clone(&file.path.value)),
            file.is_folder(),
            file.shown().map(|version| (version.at, version.content)),
            Some(file.path.at),
        );
        let digest = file.digest();
        changed.kept = after.0.is_some() && !file.deletions.is_empty();
        let group = &mut self.groups[(delta.id % GROUPS as u64) as usize];
        *group ^= self.digests.insert(delta.id, digest).unwrap_or_default() ^ digest;

        let (name, folder, shown, named) = before.unwrap_or_default();
        changed.content |= shown != after.2;
        // Who has a name for longer keeps it, so being given the same one again matters too.
        if name != after.0 || folder != after.1 || named != after.3 {
            self.take_name(delta.id, name.as_deref(), &mut changed.names);
            self.give_name(delta.id, after.0.as_deref(), &mut changed.names);
            changed.names.insert(delta.id);
            self.affected.extend(&changed.names);
        }
        changed
    }

    fn apply(&mut self, id: FileId, edits: &Edits, changed: &mut Changed) {
        match self
            .texts
            .entry((id, edits.version))
            .or_insert_with(|| TextOf::Stored(Vec::new()))
        {
            TextOf::Stored(updates) => {
                if updates.contains(&edits.update) {
                    return;
                }
                updates.push(edits.update.clone());
            }
            TextOf::Open(text) => {
                if text.apply(&edits.update).is_err() {
                    return;
                }
            }
        }
        changed.any = true;
        changed.content = true;
    }

    // Text.

    pub fn has_edits(&self, id: FileId, at: Stamp) -> bool {
        self.texts.contains_key(&(id, at))
    }

    /// Whether the text of a version is here with all its edits, so its bytes are not needed.
    pub fn is_loaded(&self, id: FileId, at: Stamp) -> bool {
        match self.texts.get(&(id, at)) {
            Some(TextOf::Open(_)) => true,
            Some(TextOf::Stored(updates)) => load(self.replica, None, updates).is_some(),
            None => false,
        }
    }

    /// The document of a version, if it has one that can be shown. It has none until its first
    /// edit, and its edits may have come before the text they belong to.
    pub fn text_of(&mut self, id: FileId, at: Stamp) -> Option<&mut Text> {
        self.open(id, at, None)
    }

    /// The document of a version, made from the text it had before the first edit.
    pub fn open_text(&mut self, id: FileId, at: Stamp, original: &str) -> Option<&mut Text> {
        self.texts
            .entry((id, at))
            .or_insert_with(|| TextOf::Stored(Vec::new()));
        self.open(id, at, Some(original))
    }

    fn open(&mut self, id: FileId, at: Stamp, original: Option<&str>) -> Option<&mut Text> {
        let version = self.files.get(&id)?.versions.iter();
        let is_empty = version
            .filter(|version| version.at == at)
            .any(|version| version.content.is_some_and(|content| content.size == 0));
        let original = original.or(is_empty.then_some(""));
        let slot = self.texts.get_mut(&(id, at))?;
        if let TextOf::Stored(updates) = slot {
            *slot = TextOf::Open(load(self.replica, original, updates)?);
        }
        match slot {
            TextOf::Open(text) => Some(text),
            TextOf::Stored(_) => None,
        }
    }

    /// Lets go of the working copy of a text that nobody looks at.
    pub fn rest(&mut self, id: FileId) {
        for (key, slot) in &mut self.texts {
            if key.0 == id
                && let TextOf::Open(text) = slot
            {
                *slot = TextOf::Stored(vec![text.state()]);
            }
        }
    }

    // Names.

    fn take_name(&mut self, id: FileId, path: Option<&str>, affected: &mut BTreeSet<FileId>) {
        let Some(path) = path else { return };
        let key = name_key(path);
        if let Some(group) = self.names.wanted.get_mut(&key) {
            group.retain(|other| *other != id);
            affected.extend(group.iter().copied());
            if group.is_empty() {
                self.names.wanted.remove(&key);
            }
        }
        for folder in parents(&key) {
            if let Some(count) = self.names.folders.get_mut(folder) {
                *count -= 1;
                if *count == 0 {
                    self.names.folders.remove(folder);
                    affected.extend(self.names.wanted.get(folder).into_iter().flatten().copied());
                }
            }
        }
    }

    fn give_name(&mut self, id: FileId, path: Option<&str>, affected: &mut BTreeSet<FileId>) {
        let Some(path) = path else { return };
        let key = name_key(path);
        for folder in parents(&key) {
            let count = self.names.folders.entry(folder.to_owned()).or_default();
            *count += 1;
            if *count == 1 {
                affected.extend(self.names.wanted.get(folder).into_iter().flatten().copied());
            }
        }
        let group = self.names.wanted.entry(key).or_default();
        affected.extend(group.iter().copied());
        group.push(id);
    }

    /// Where a file is, on every computer the same. `None` if it was deleted.
    pub fn path_of(&self, id: FileId) -> Option<Arc<str>> {
        let file = self.files.get(&id)?;
        let wanted = &file.path.value;
        if !file.exists() {
            return None;
        }
        if file.is_folder() {
            return Some(Arc::clone(wanted));
        }
        let key = name_key(wanted);
        let group = self.names.wanted.get(&key)?;
        let is_folder = |id: &FileId| self.files.get(id).is_some_and(File::is_folder);
        let taken = self.names.folders.contains_key(&key) || group.iter().any(is_folder);
        if group.len() == 1 && !taken {
            return Some(Arc::clone(wanted));
        }
        let mut rivals: Vec<_> = group
            .iter()
            .filter(|id| !is_folder(id))
            .filter_map(|id| Some((self.files.get(id)?.path.at, *id)))
            .collect();
        rivals.sort_unstable();
        let mut given = HashSet::new();
        for (index, (_, rival)) in rivals.iter().enumerate() {
            let rival_file = self.files.get(rival)?;
            let name = if index == 0 && !taken {
                Arc::clone(&rival_file.path.value)
            } else {
                self.other_name(&rival_file.path, &given)
            };
            if *rival == id {
                return Some(name);
            }
            given.insert(name_key(&name));
        }
        None
    }

    fn other_name(&self, path: &Latest<Arc<str>>, given: &HashSet<String>) -> Arc<str> {
        let (folder, name) = path
            .value
            .rsplit_once('/')
            .map_or(("", &*path.value), |(folder, name)| (folder, name));
        let (stem, ending) = match name.rfind('.') {
            Some(dot) if dot > 0 => name.split_at(dot),
            _ => (name, ""),
        };
        let by: String = path
            .by
            .chars()
            .filter(|letter| letter.is_alphanumeric() || " -_".contains(*letter))
            .collect();
        let by = if by.trim().is_empty() {
            "copy"
        } else {
            by.trim()
        };
        let folder = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let mut number = 1;
        loop {
            let made = if number == 1 {
                format!("{folder}{stem} ({by}){ending}")
            } else {
                format!("{folder}{stem} ({by} {number}){ending}")
            };
            let key = name_key(&made);
            if !given.contains(&key)
                && !self.names.wanted.contains_key(&key)
                && !self.names.folders.contains_key(&key)
            {
                return made.into();
            }
            number += 1;
        }
    }

    /// The file that has this name now.
    pub fn at_path(&self, path: &str) -> Option<FileId> {
        let key = name_key(path);
        let direct = self.names.wanted.get(&key).into_iter().flatten().copied();
        if let Some(id) = direct
            .into_iter()
            .find(|id| self.path_of(*id).is_some_and(|name| name_key(&name) == key))
        {
            return Some(id);
        }
        // A name that was made up for a file that did not get the one it wanted.
        if !path.contains('(') {
            return None;
        }
        self.names
            .wanted
            .values()
            .filter(|group| group.len() > 1 || self.is_taken_by_folder(group))
            .flatten()
            .copied()
            .find(|id| self.path_of(*id).is_some_and(|name| name_key(&name) == key))
    }

    fn is_taken_by_folder(&self, group: &[FileId]) -> bool {
        group.first().is_some_and(|id| {
            self.files
                .get(id)
                .is_some_and(|file| self.names.folders.contains_key(&name_key(&file.path.value)))
        })
    }

    /// Everything inside a folder, for moving or deleting it.
    pub fn inside(&self, folder: &str) -> Vec<FileId> {
        let start = format!("{}/", name_key(folder));
        self.names
            .wanted
            .iter()
            .filter(|(key, _)| key.starts_with(&start) || **key == start[..start.len() - 1])
            .flat_map(|(_, group)| group.iter().copied())
            .collect()
    }

    // Comparing two copies.

    pub fn groups(&self) -> &[u64] {
        &self.groups
    }

    pub fn group(&self, group: usize) -> Vec<(FileId, u64)> {
        self.digests
            .iter()
            .filter(|(id, _)| **id % GROUPS as u64 == group as u64)
            .map(|(id, digest)| (*id, *digest))
            .collect()
    }

    pub fn digest_of(&self, id: FileId) -> Option<u64> {
        self.digests.get(&id).copied()
    }
}

/// Whether anything was new.
/// Tells whether anything is new, and whether something before it is missing.
fn merge_file(file: &mut File, delta: &Delta) -> (bool, bool) {
    let mut any = false;
    let mut gap = false;
    if let Some(path) = &delta.path
        && path.at > file.path.at
    {
        file.path = path.clone();
        any = true;
    }
    if let Some(form) = &delta.form
        && form.at > file.form.at
    {
        file.form = form.clone();
        any = true;
    }
    for version in &delta.versions {
        match file
            .versions
            .iter_mut()
            .find(|known| known.at == version.at)
        {
            None if delta.after.is_some() => gap = true,
            None => {
                file.versions.push(version.clone());
                file.versions.sort_by_key(|version| version.at);
                any = true;
            }
            Some(known) => {
                if known.content.is_none() && version.content.is_some() {
                    known.content = version.content;
                    any = true;
                }
                let is_next = delta
                    .after
                    .as_ref()
                    .is_none_or(|after| covers(&known.edits, after));
                if !is_next {
                    gap = true;
                } else if !covers(&known.edits, &version.edits) {
                    join(&mut known.edits, &version.edits);
                    any = true;
                }
            }
        }
    }
    for deletion in &delta.deletions {
        if !file.deletions.iter().any(|known| known.at == deletion.at) {
            file.deletions.push(deletion.clone());
            file.deletions.sort_by_key(|deletion| deletion.at);
            any = true;
        }
    }
    (any, gap)
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
