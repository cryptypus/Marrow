//! Telling the interface when something outside it changes files.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::mpsc::{self, RecvTimeoutError},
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

/// Watches until dropped.
pub struct Watch {
    _watcher: RecommendedWatcher,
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
        let (send, receive) = mpsc::channel::<notify::Result<Event>>();
        let mut watcher = notify::recommended_watcher(move |event| drop(send.send(event)))
            .map_err(Error::unknown)?;
        let kind = root.metadata()?;
        // A save often replaces the file, and a watch on the file itself would end there, so its
        // folder is watched instead.
        let file = kind.is_file().then(|| root.to_owned());
        let watched = file.as_deref().and_then(Path::parent).unwrap_or(root);
        let recursive = recursive && kind.is_dir();
        let mode = if recursive {
            RecursiveMode::Recursive
        } else {
            RecursiveMode::NonRecursive
        };
        watcher.watch(watched, mode).map_err(Error::unknown)?;
        let excluded = excluded(root, excludes);
        thread::spawn(move || {
            let only = file.as_deref();
            while let Ok(first) = receive.recv() {
                let started = Instant::now();
                let mut seen = BTreeMap::new();
                let mut lost = None;
                collect(first, &excluded, only, &mut seen, &mut lost);
                while started.elapsed() < LONGEST {
                    match receive.recv_timeout(QUIET) {
                        Ok(event) => collect(event, &excluded, only, &mut seen, &mut lost),
                        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
                    }
                }
                if let Some(message) = lost {
                    notify(WatchEvent::Lost { message });
                }
                let changes: Vec<Change> = seen.into_iter().map(settle).collect();
                if !changes.is_empty() {
                    notify(WatchEvent::Changes { changes });
                }
            }
        });
        Ok(Self { _watcher: watcher })
    }
}

/// Remembers each path once, and whether it was created since the last batch.
fn collect(
    event: notify::Result<Event>,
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
            for path in event.paths {
                let saving = path.to_string_lossy().ends_with(crate::files::TEMPORARY);
                if !saving && only.is_none_or(|only| only == path) && !excluded.is_match(&path) {
                    *seen.entry(path).or_default() |= created;
                }
            }
        }
        Err(error) => *lost = Some(error.to_string()),
    }
}

/// Decides what happened from what is there now, because a save can look like a delete followed
/// by a create.
fn settle((path, created): (PathBuf, bool)) -> Change {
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
}
