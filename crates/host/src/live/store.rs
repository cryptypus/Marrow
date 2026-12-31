//! What a live project keeps outside its folder: old versions, the history of what was resolved,
//! and a journal of changes, so that a crash loses nothing.

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use flate2::{Compression, read::DeflateDecoder, write::DeflateEncoder};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use super::state::Digest;
use crate::{Error, Result, share::digest};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| u64::try_from(time.as_millis()).unwrap_or(0))
}

pub fn compress(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(bytes)?;
    Ok(encoder.finish()?)
}

pub fn decompress(bytes: &[u8], limit: u64) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    DeflateDecoder::new(bytes)
        .take(limit + 1)
        .read_to_end(&mut out)?;
    if out.len() as u64 > limit {
        return Err(Error::unknown("More was sent than announced"));
    }
    Ok(out)
}

/// The end of a file that only grows. What the disk does not take, because it is full or gone,
/// stays in memory until it does, and half an entry is never left behind.
struct Tail {
    path: PathBuf,
    file: File,
    /// How much of the file is whole.
    end: u64,
    waiting: Vec<u8>,
    tried: Instant,
    /// Since when the disk takes nothing.
    since: Instant,
    trouble: Option<String>,
}

impl Tail {
    fn new(path: &Path, file: File, end: u64) -> Self {
        Self {
            path: path.to_owned(),
            file,
            end,
            waiting: Vec::new(),
            tried: Instant::now(),
            since: Instant::now(),
            trouble: None,
        }
    }

    /// Where the next entry begins.
    fn next(&self) -> u64 {
        self.end + self.waiting.len() as u64
    }

    fn push(&mut self, entry: &[u8]) {
        self.waiting.extend_from_slice(entry);
        if self.trouble.is_none() || self.tried.elapsed() > RETRY {
            self.settle();
        }
    }

    /// Writes what is waiting, and says whether nothing is any more.
    fn settle(&mut self) -> bool {
        if self.waiting.is_empty() {
            return true;
        }
        let mut write = || {
            crate::files::has_room(&self.path)?;
            self.file.seek(SeekFrom::Start(self.end))?;
            self.file.write_all(&self.waiting)
        };
        match write() {
            Ok(()) => {
                self.end += self.waiting.len() as u64;
                self.waiting = Vec::new();
                self.trouble = None;
                true
            }
            Err(error) => {
                self.file.set_len(self.end).ok();
                self.tried = Instant::now();
                if self.trouble.is_none() {
                    self.since = self.tried;
                }
                self.trouble = Some(Error::from(error).message);
                false
            }
        }
    }

    fn read(&mut self, at: u64, bytes: &mut [u8]) -> Result<()> {
        if let Some(from) = at.checked_sub(self.end) {
            let from = usize::try_from(from).map_err(Error::unknown)?;
            let there = self.waiting.get(from..from + bytes.len());
            bytes.copy_from_slice(there.ok_or_else(|| Error::unknown("It is not there"))?);
        } else {
            self.file.seek(SeekFrom::Start(at))?;
            self.file.read_exact(bytes)?;
        }
        Ok(())
    }
}

/// How often a disk that took nothing is tried again.
const RETRY: Duration = Duration::from_millis(500);
/// How long files wait for a journal that cannot be written.
const PATIENCE: Duration = Duration::from_secs(10);

/// Old versions of files by their digest, in one file, because a hundred thousand small ones are
/// slow to make. Each entry is digest, packed length, time and packed bytes.
pub struct Pack {
    tail: Tail,
    index: HashMap<Digest, (u64, u32)>,
}

const HEAD: usize = 32 + 4 + 8;
/// Larger files are not kept as old versions.
pub const LARGEST_KEPT: usize = 64 * 1024 * 1024;

impl Pack {
    pub fn open(path: &Path) -> Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        let length = file.metadata()?.len();
        let mut reader = BufReader::new(&file);
        let mut index = HashMap::new();
        let mut at = 0;
        let mut head = [0; HEAD];
        while at + (HEAD as u64) <= length && reader.read_exact(&mut head).is_ok() {
            let mut key = [0; 32];
            key.copy_from_slice(&head[..32]);
            let packed = u32::from_le_bytes([head[32], head[33], head[34], head[35]]);
            let next = at + HEAD as u64 + u64::from(packed);
            // What a crash cut off is written over.
            if next > length || reader.seek_relative(i64::from(packed)).is_err() {
                break;
            }
            index.insert(key, (at + HEAD as u64, packed));
            at = next;
        }
        drop(reader);
        Ok(Self {
            tail: Tail::new(path, file, at),
            index,
        })
    }

    pub fn has(&self, key: &Digest) -> bool {
        self.index.contains_key(key)
    }

    /// Whether this version is only in memory, because the disk did not take it yet.
    pub fn is_waiting(&self, key: &Digest) -> bool {
        self.index
            .get(key)
            .is_some_and(|(at, _)| *at >= self.tail.end)
    }

    pub fn size(&self) -> u64 {
        self.tail.next()
    }

    pub fn trouble(&self) -> Option<&str> {
        self.tail.trouble.as_deref()
    }

    pub fn settle(&mut self) -> bool {
        self.tail.settle()
    }

    pub fn put(&mut self, bytes: &[u8]) -> Result<Digest> {
        let key = digest(bytes);
        self.put_as(key, bytes)?;
        Ok(key)
    }

    pub fn put_as(&mut self, key: Digest, bytes: &[u8]) -> Result<()> {
        if self.has(&key) || bytes.len() > LARGEST_KEPT {
            return Ok(());
        }
        self.put_packed(key, &compress(bytes)?)
    }

    /// For bytes that were compressed before, which is the slow part.
    pub fn put_packed(&mut self, key: Digest, packed: &[u8]) -> Result<()> {
        if self.has(&key) {
            return Ok(());
        }
        let length = u32::try_from(packed.len()).map_err(Error::unknown)?;
        let mut entry = Vec::with_capacity(HEAD + packed.len());
        entry.extend_from_slice(&key);
        entry.extend_from_slice(&length.to_le_bytes());
        entry.extend_from_slice(&now().to_le_bytes());
        entry.extend_from_slice(packed);
        self.index
            .insert(key, (self.tail.next() + HEAD as u64, length));
        self.tail.push(&entry);
        Ok(())
    }

    pub fn get(&mut self, key: &Digest) -> Option<Vec<u8>> {
        let (at, length) = *self.index.get(key)?;
        let mut packed = vec![0; length as usize];
        self.tail.read(at, &mut packed).ok()?;
        let bytes = decompress(&packed, LARGEST_KEPT as u64).ok()?;
        // Damage must not come back as someone's text.
        (digest(&bytes) == *key).then_some(bytes)
    }

    /// Leaves out what is neither needed nor newer than `since`.
    pub fn tidy(&mut self, needed: impl Fn(&Digest) -> bool, since: u64) -> Result<()> {
        if !self.tail.settle() {
            return Ok(());
        }
        let path = self.tail.path.clone();
        let temporary = path.with_extension("tidy");
        fs::remove_file(&temporary).ok();
        crate::files::has_room(&temporary)?;
        {
            let mut kept = BufWriter::new(File::create(&temporary)?);
            let mut entries: Vec<_> = self.index.iter().map(|(k, v)| (*k, *v)).collect();
            entries.sort_by_key(|(_, (at, _))| *at);
            for (key, (at, length)) in entries {
                let mut entry = vec![0; HEAD + length as usize];
                self.tail.read(at - HEAD as u64, &mut entry)?;
                let mut time = [0; 8];
                time.copy_from_slice(&entry[36..44]);
                if needed(&key) || u64::from_le_bytes(time) >= since {
                    kept.write_all(&entry)?;
                }
            }
            kept.flush()?;
        }
        // Until this moment the old file is whole and in use.
        fs::rename(&temporary, &path)?;
        *self = Self::open(&path)?;
        Ok(())
    }
}

/// Changes since the last full save, one after the other.
pub struct Journal {
    tail: Tail,
}

impl Journal {
    /// Reads what is there, then continues after the last whole entry.
    pub fn open<T: DeserializeOwned>(path: &Path) -> Result<(Self, Vec<T>)> {
        let bytes = fs::read(path).unwrap_or_default();
        let mut entries = Vec::new();
        let mut at = 0;
        while let Some(head) = bytes.get(at..at + 8) {
            let length = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
            let check = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
            let Some(body) = bytes.get(at + 8..at + 8 + length) else {
                break;
            };
            if sum(body) != check {
                break;
            }
            let Ok(entry) = rmp_serde::from_slice(body) else {
                break;
            };
            entries.push(entry);
            at += 8 + length;
        }
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.set_len(at as u64)?;
        Ok((
            Self {
                tail: Tail::new(path, file, at as u64),
            },
            entries,
        ))
    }

    pub fn add(&mut self, entry: &impl Serialize) -> Result<()> {
        let body = rmp_serde::to_vec(entry).map_err(Error::unknown)?;
        let length = u32::try_from(body.len()).map_err(Error::unknown)?;
        let mut whole = Vec::with_capacity(8 + body.len());
        whole.extend_from_slice(&length.to_le_bytes());
        whole.extend_from_slice(&sum(&body).to_le_bytes());
        whole.extend_from_slice(&body);
        self.tail.push(&whole);
        Ok(())
    }

    pub fn size(&self) -> u64 {
        self.tail.next()
    }

    pub fn trouble(&self) -> Option<&str> {
        self.tail.trouble.as_deref()
    }

    pub fn settle(&mut self) -> bool {
        self.tail.settle()
    }

    /// Whether something written now would not be known after a crash, and might be taken for
    /// someone else's work. After a while that is better than writing nothing at all.
    pub fn is_behind(&mut self) -> bool {
        !self.tail.waiting.is_empty() && !self.tail.settle() && self.tail.since.elapsed() < PATIENCE
    }

    /// Goes on in an empty file. What was there until now is called `old` from here on. It says
    /// whether that was possible.
    pub fn turn(&mut self, path: &Path, old: &Path) -> Result<bool> {
        if !self.tail.settle() {
            return Ok(false);
        }
        let fresh = path.with_extension("new");
        crate::files::has_room(&fresh)?;
        let file = File::create(&fresh)?;
        fs::rename(path, old)?;
        if let Err(error) = fs::rename(&fresh, path) {
            fs::rename(old, path)?;
            return Err(error.into());
        }
        self.tail = Tail::new(path, file, 0);
        Ok(true)
    }

    /// Once everything in it was saved elsewhere.
    pub fn clear(&mut self) -> Result<()> {
        self.tail.waiting = Vec::new();
        self.tail.trouble = None;
        self.tail.file.set_len(0)?;
        self.tail.end = 0;
        Ok(())
    }
}

fn sum(bytes: &[u8]) -> u32 {
    // FNV: enough to notice an entry that a crash cut off.
    bytes.iter().fold(0x811c_9dc5, |sum: u32, byte| {
        (sum ^ u32::from(*byte)).wrapping_mul(0x0100_0193)
    })
}

/// Saves beside the old file and renames, so there is always a whole one.
pub fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    let bytes = rmp_serde::to_vec(value).map_err(Error::unknown)?;
    crate::files::write(path, &bytes, true, true)
}

pub fn load<T: DeserializeOwned>(path: &Path) -> Option<T> {
    rmp_serde::from_slice(&fs::read(path).ok()?).ok()
}

/// What Marrow resolved by itself, or needs a person for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Event {
    /// Two people changed the same text while apart.
    Merged,
    /// They changed the same lines, so the result should be looked at.
    Overlap,
    /// Not text, changed on both sides. Someone has to choose.
    Versions,
    /// Deleted by one, edited by the other.
    Kept,
    Deleted,
    /// Two files wanted the same name.
    SameName,
    /// Two people renamed the same file.
    Renamed,
    /// A version was replaced as a whole.
    Replaced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Standing {
    /// Someone has to choose.
    Open,
    Done,
    /// Taken back.
    Undone,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub number: u64,
    pub at: u64,
    pub event: Event,
    pub standing: Standing,
    /// The number of the file, as text because it does not fit into JavaScript's numbers.
    pub file: String,
    pub path: String,
    /// The path before, or the name that was not given.
    pub other_path: Option<String>,
    pub mine: Option<String>,
    pub theirs: Option<String>,
    /// What was there before both.
    pub before: Option<String>,
    pub by: String,
}

/// The history as lines of JSON. The last line about a number counts.
pub struct History {
    path: PathBuf,
    pub entries: Vec<Resolution>,
    /// Lines that are not on the disk yet.
    waiting: Vec<u8>,
    written: Instant,
}

impl History {
    pub fn open(path: &Path) -> Self {
        let mut entries: Vec<Resolution> = Vec::new();
        for line in fs::read_to_string(path).unwrap_or_default().lines() {
            let Ok(entry) = serde_json::from_str::<Resolution>(line) else {
                continue;
            };
            match entries.iter_mut().find(|old| old.number == entry.number) {
                Some(old) => *old = entry,
                None => entries.push(entry),
            }
        }
        Self {
            path: path.to_owned(),
            entries,
            waiting: Vec::new(),
            written: Instant::now(),
        }
    }

    pub fn add(&mut self, mut entry: Resolution) -> Resolution {
        entry.number = self.entries.last().map_or(1, |last| last.number + 1);
        entry.at = now();
        self.write(&entry);
        self.entries.push(entry.clone());
        entry
    }

    pub fn set(&mut self, number: u64, standing: Standing) {
        if let Some(entry) = self.entries.iter_mut().find(|entry| entry.number == number) {
            entry.standing = standing;
            let entry = entry.clone();
            self.write(&entry);
        }
    }

    /// Says more about something that is in the list already.
    pub fn replace(&mut self, entry: Resolution) {
        self.write(&entry);
        if let Some(old) = self
            .entries
            .iter_mut()
            .find(|old| old.number == entry.number)
        {
            *old = entry;
        }
    }

    fn write(&mut self, entry: &Resolution) {
        if let Ok(mut line) = serde_json::to_vec(entry) {
            line.push(b'\n');
            self.waiting.append(&mut line);
            // Many at once, such as a deleted folder, are written together a moment later.
            if self.written.elapsed() > Duration::from_millis(50) {
                self.settle();
            }
        }
    }

    pub fn settle(&mut self) {
        if self.waiting.is_empty() {
            return;
        }
        self.written = Instant::now();
        if crate::files::append(&self.path, &self.waiting).is_ok() {
            self.waiting.clear();
        } else if self.waiting.first() != Some(&b'\n') {
            // The disk may have taken a part, and the next line must not become part of that.
            self.waiting.insert(0, b'\n');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_survive_a_crash_and_tidying() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("versions");
        let mut pack = Pack::open(&path).unwrap();
        let one = pack.put(b"one").unwrap();
        let two = pack.put(&vec![7; 100_000]).unwrap();
        drop(pack);
        // Cut in the middle of the last entry.
        let length = fs::metadata(&path).unwrap().len();
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(length - 3).unwrap();
        let mut pack = Pack::open(&path).unwrap();
        assert_eq!(pack.get(&one).unwrap(), b"one");
        assert!(pack.get(&two).is_none());
        let three = pack.put(b"three").unwrap();
        pack.tidy(|key| *key == three, u64::MAX).unwrap();
        assert!(pack.get(&one).is_none());
        assert_eq!(pack.get(&three).unwrap(), b"three");
        let four = pack.put(b"four").unwrap();
        assert_eq!(Pack::open(&path).unwrap().get(&four).unwrap(), b"four");
    }

    #[test]
    fn a_journal_ends_at_its_last_whole_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal");
        let (mut journal, old) = Journal::open::<String>(&path).unwrap();
        assert!(old.is_empty());
        journal.add(&"a").unwrap();
        journal.add(&"b").unwrap();
        drop(journal);
        let bytes = fs::read(&path).unwrap();
        fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
        let (mut journal, old) = Journal::open::<String>(&path).unwrap();
        assert_eq!(old, ["a"]);
        journal.add(&"c").unwrap();
        assert_eq!(Journal::open::<String>(&path).unwrap().1, ["a", "c"]);
    }
}
