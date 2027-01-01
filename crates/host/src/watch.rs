//! Telling the interface when something outside it changes files.

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError, TrySendError},
    },
    thread,
    time::{Duration, Instant},
};

use globset::{Glob, GlobSet, GlobSetBuilder};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

use crate::{Error, Result};

/// Changes closer together than this arrive as one batch.
const QUIET: Duration = Duration::from_millis(75);
/// A steady stream of changes still gets through this often.
const LONGEST: Duration = Duration::from_millis(500);
/// Maximum queued raw filesystem events before coalescing into a `Lost` notification.
const QUEUE_LIMIT: usize = 4096;

/// VS Code's numbers for what happened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(into = "u32")]
pub enum ChangeKind {
    Updated,
    Added,
    Deleted,
}

impl From<ChangeKind> for u32 {
    fn from(kind: ChangeKind) -> u32 {
        match kind {
            ChangeKind::Updated => 0,
            ChangeKind::Added => 1,
            ChangeKind::Deleted => 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    pub path: String,
    #[serde(rename = "type")]
    pub kind: ChangeKind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum WatchEvent {
    Changes {
        changes: Vec<Change>,
    },
    /// Changes were missed, so everything shown should be read again.
    Lost {
        message: String,
    },
}

struct Subscriber {
    id: u64,
    excluded: GlobSet,
    only: Option<PathBuf>,
    watched_as: PathBuf,
    notify: Mutex<Box<dyn Fn(WatchEvent) + Send>>,
}

struct SharedWatch {
    key: WatchKey,
    _watcher: RecommendedWatcher,
    subscribers: Arc<Mutex<Vec<Arc<Subscriber>>>>,
}

impl Drop for SharedWatch {
    fn drop(&mut self) {
        if let Ok(mut hub) = WATCH_HUB.lock()
            && hub
                .get(&self.key)
                .is_some_and(|weak| weak.strong_count() == 0)
        {
            hub.remove(&self.key);
        }
    }
}

type WatchKey = (PathBuf, bool);

static WATCH_HUB: LazyLock<Mutex<HashMap<WatchKey, Weak<SharedWatch>>>> =
    LazyLock::new(Mutex::default);
static NEXT_SUBSCRIBER: AtomicU64 = AtomicU64::new(1);

/// Watches until dropped. Multiple callers watching the same folder and recursion mode share a
/// single OS watcher and debouncer thread.
pub struct Watch {
    id: u64,
    shared: Arc<SharedWatch>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        if let Ok(mut subs) = self.shared.subscribers.lock() {
            subs.retain(|sub| sub.id != self.id);
        }
    }
}

/// Number of live OS watchers currently active in the shared hub (used by tests and diagnostics).
pub fn active_watcher_count() -> usize {
    WATCH_HUB
        .lock()
        .map(|hub| hub.values().filter(|w| w.strong_count() > 0).count())
        .unwrap_or(0)
}

/// Builds the set of paths to ignore from patterns such as `**/node_modules/*/**`.
fn excluded(root: &Path, patterns: &[String]) -> GlobSet {
    let mut set = GlobSetBuilder::new();
    for pattern in patterns {
        let whole = if pattern.starts_with("**") || Path::new(pattern).is_absolute() {
            pattern.clone()
        } else {
            format!("{}/{pattern}", root.to_string_lossy().replace('\\', "/"))
        };
        // A pattern that cannot be read excludes nothing, which only means more events.
        if let Ok(glob) = Glob::new(&whole) {
            set.add(glob);
        }
        // Windows emits a modification event for the excluded directory itself when files change
        // inside it, so `**/ignored/**` must also exclude `**/ignored`.
        if let Some(dir_pattern) = whole.strip_suffix("/**")
            && let Ok(glob) = Glob::new(dir_pattern)
        {
            set.add(glob);
        }
    }
    set.build().unwrap_or_else(|_| GlobSet::empty())
}

impl Watch {
    pub fn start(
        root: &Path,
        recursive: bool,
        excludes: &[String],
        notify: impl Fn(WatchEvent) + Send + 'static,
    ) -> Result<Self> {
        let kind = root.metadata()?;
        // A save often replaces the file, and a watch on the file itself would end there, so its
        // folder is watched instead.
        let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_owned());
        let file = kind.is_file().then(|| canonical_root.clone());
        let watched = file
            .as_deref()
            .and_then(Path::parent)
            .unwrap_or(&canonical_root)
            .to_owned();
        let recursive = recursive && kind.is_dir();
        let key = (watched.clone(), recursive);

        let id = NEXT_SUBSCRIBER.fetch_add(1, Ordering::Relaxed);
        let subscriber = Arc::new(Subscriber {
            id,
            excluded: excluded(&canonical_root, excludes),
            only: file,
            watched_as: if kind.is_file() {
                root.parent().unwrap_or(root).to_owned()
            } else {
                root.to_owned()
            },
            notify: Mutex::new(Box::new(notify)),
        });

        let mut hub = WATCH_HUB
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(shared) = hub.get(&key).and_then(Weak::upgrade) {
            shared
                .subscribers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(subscriber);
            return Ok(Self { id, shared });
        }

        let subscribers = Arc::new(Mutex::new(vec![subscriber]));
        let (send, receive) = mpsc::sync_channel::<notify::Result<Event>>(QUEUE_LIMIT);
        let overflowed = Arc::new(AtomicBool::new(false));
        let overflow_tx = Arc::clone(&overflowed);
        let mut watcher = notify::recommended_watcher(move |event| {
            if let Err(TrySendError::Full(_)) = send.try_send(event) {
                overflow_tx.store(true, Ordering::Release);
            }
        })
        .map_err(Error::unknown)?;
        let mode = if recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };
        watcher.watch(&watched, mode).map_err(Error::unknown)?;

        let subs_thread = Arc::clone(&subscribers);
        thread::spawn(move || {
            while let Ok(first) = receive.recv() {
                let started = Instant::now();
                let mut raw_events = vec![first];
                while raw_events.len() < QUEUE_LIMIT && started.elapsed() < LONGEST {
                    match receive.recv_timeout(QUIET) {
                        Ok(event) => raw_events.push(event),
                        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
                    }
                }
                let queue_overflow = overflowed.swap(false, Ordering::AcqRel);
                let subs = subs_thread
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone();
                for sub in subs {
                    let mut seen = BTreeMap::new();
                    let mut lost =
                        queue_overflow.then(|| "Too many files changed at once".to_owned());
                    for event in &raw_events {
                        collect(
                            event,
                            &sub.excluded,
                            sub.only.as_deref(),
                            &mut seen,
                            &mut lost,
                        );
                    }
                    let notify = sub
                        .notify
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if let Some(message) = lost {
                        notify(WatchEvent::Lost { message });
                    }
                    let changes: Vec<Change> = seen
                        .into_iter()
                        .filter_map(|(path, created)| {
                            let relative = path.strip_prefix(&watched).ok()?;
                            let mut change = settle((&path, created));
                            change.path =
                                sub.watched_as.join(relative).to_string_lossy().into_owned();
                            Some(change)
                        })
                        .collect();
                    if !changes.is_empty() {
                        notify(WatchEvent::Changes { changes });
                    }
                }
            }
        });

        let shared = Arc::new(SharedWatch {
            key: key.clone(),
            _watcher: watcher,
            subscribers,
        });
        hub.insert(key, Arc::downgrade(&shared));
        Ok(Self { id, shared })
    }
}

/// Remembers each path once, and whether it was created since the last batch.
fn collect(
    event: &notify::Result<Event>,
    excluded: &GlobSet,
    only: Option<&Path>,
    seen: &mut BTreeMap<PathBuf, bool>,
    lost: &mut Option<String>,
) {
    match event {
        Ok(event) => {
            if event.need_rescan() {
                *lost = Some("Too many files changed at once".to_owned());
            }
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            let created = matches!(
                event.kind,
                EventKind::Create(_) | EventKind::Modify(notify::event::ModifyKind::Name(_))
            );
            for path in &event.paths {
                let saving = path.to_string_lossy().ends_with(crate::files::TEMPORARY);
                if !saving && only.is_none_or(|only| only == path) && !excluded.is_match(path) {
                    *seen.entry(path.clone()).or_default() |= created;
                }
            }
        }
        Err(error) => *lost = Some(error.to_string()),
    }
}

/// Decides what happened from what is there now, because a save can look like a delete followed
/// by a create.
fn settle((path, created): (&Path, bool)) -> Change {
    let kind = if path.symlink_metadata().is_err() {
        ChangeKind::Deleted
    } else if created {
        ChangeKind::Added
    } else {
        ChangeKind::Updated
    };
    Change {
        path: path.to_string_lossy().into_owned(),
        kind,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// Collects changes until `wanted` has been seen, for at most ten seconds.
    fn wait_for(receive: &mpsc::Receiver<WatchEvent>, name: &str, kind: ChangeKind) -> bool {
        let end = Instant::now() + Duration::from_secs(10);
        while let Ok(event) = receive.recv_timeout(end.saturating_duration_since(Instant::now())) {
            if let WatchEvent::Changes { changes } = event {
                assert!(
                    changes.iter().all(|c| !c.path.contains("ignored")),
                    "{changes:?}"
                );
                if changes
                    .iter()
                    .any(|c| c.path.ends_with(name) && c.kind == kind)
                {
                    return true;
                }
            }
        }
        false
    }

    #[test]
    fn a_shared_watch_reports_paths_under_the_callers_root() {
        let dir = tempfile::tempdir().unwrap();
        let canonical = dir.path().canonicalize().unwrap();
        let alias = dir.path().join("inner").join("..");
        fs::create_dir(dir.path().join("inner")).unwrap();
        let _first = Watch::start(&canonical, true, &[], |_| {}).unwrap();
        let (send, receive) = mpsc::channel();
        let _second = Watch::start(&alias, true, &[], move |event| drop(send.send(event))).unwrap();
        fs::write(dir.path().join("new.txt"), "hello").unwrap();
        let WatchEvent::Changes { changes } =
            receive.recv_timeout(Duration::from_secs(10)).unwrap()
        else {
            panic!("expected the new file");
        };
        assert!(
            changes
                .iter()
                .any(|change| Path::new(&change.path) == alias.join("new.txt"))
        );
    }

    #[test]
    fn changes_made_elsewhere_are_noticed() {
        let dir = tempfile::tempdir().unwrap();
        // macOS reports the real path, and its temporary folder is behind a link.
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("ignored")).unwrap();
        let (send, receive) = mpsc::channel();
        let watch = Watch::start(&root, true, &["**/ignored/**".to_owned()], move |event| {
            send.send(event).ok();
        });
        let _watch = watch.unwrap();
        fs::write(root.join("ignored/x"), "x").unwrap();
        fs::write(root.join("one"), "1").unwrap();
        assert!(wait_for(&receive, "one", ChangeKind::Added));
        thread::sleep(LONGEST);
        fs::write(root.join("one"), "2").unwrap();
        // macOS may repeat that the file is new, so only the notice itself is required there.
        assert!(cfg!(target_os = "macos") || wait_for(&receive, "one", ChangeKind::Updated));
        fs::rename(root.join("one"), root.join("two")).unwrap();
        assert!(wait_for(&receive, "two", ChangeKind::Added));
        fs::remove_file(root.join("two")).unwrap();
        assert!(wait_for(&receive, "two", ChangeKind::Deleted));
    }

    #[test]
    fn one_file_is_followed_through_every_save() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().canonicalize().unwrap().join("one");
        fs::write(&file, "1").unwrap();
        let (send, receive) = mpsc::channel();
        let _watch = Watch::start(&file, false, &[], move |event| drop(send.send(event))).unwrap();
        for text in ["2", "3"] {
            thread::sleep(LONGEST);
            crate::files::write(&file, text.as_bytes(), false, true).unwrap();
            let event = receive.recv_timeout(Duration::from_secs(10)).unwrap();
            let WatchEvent::Changes { changes } = event else {
                panic!("{event:?}")
            };
            assert!(
                changes.iter().all(|change| change.path.ends_with("one")),
                "{changes:?}"
            );
        }
    }

    #[test]
    fn duplicate_watches_on_same_folder_share_one_os_watcher() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let (tx1, rx1) = mpsc::channel();
        let (tx2, rx2) = mpsc::channel();
        let w1 = Watch::start(&root, true, &[], move |e| drop(tx1.send(e))).unwrap();
        let w2 = Watch::start(&root, true, &["**/skip/**".to_owned()], move |e| {
            drop(tx2.send(e))
        })
        .unwrap();
        assert!(Arc::ptr_eq(&w1.shared, &w2.shared));
        let weak = Arc::downgrade(&w1.shared);
        fs::write(root.join("shared.txt"), "hi").unwrap();
        assert!(wait_for(&rx1, "shared.txt", ChangeKind::Added));
        assert!(wait_for(&rx2, "shared.txt", ChangeKind::Added));
        drop(w1);
        assert_eq!(weak.strong_count(), 1);
        drop(w2);
        assert_eq!(weak.strong_count(), 0);
    }
}
