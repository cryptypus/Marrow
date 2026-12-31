//! Everything agents did and what their owner answered, on this device only.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

use crate::{files, live::net::lock};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub at: u64,
    pub agent: String,
    /// The tool, or `question`, `answer`, `review` and the like.
    pub what: String,
    pub detail: String,
    pub outcome: String,
}

const LARGEST: u64 = 5 * 1024 * 1024;

pub struct Log {
    path: PathBuf,
    turn: Mutex<()>,
}

impl Log {
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join("log.jsonl"),
            turn: Mutex::new(()),
        }
    }

    fn older(&self) -> PathBuf {
        self.path.with_extension("old.jsonl")
    }

    pub fn write(&self, entry: &Entry) {
        let _turn = lock(&self.turn);
        if fs::metadata(&self.path).is_ok_and(|meta| meta.len() > LARGEST) {
            fs::rename(&self.path, self.older()).ok();
        }
        if let Ok(mut line) = serde_json::to_vec(entry) {
            line.push(b'\n');
            // A full disk must not stop anyone from working.
            files::append(&self.path, &line).ok();
        }
    }

    /// The newest entries with all the words, the newest first.
    pub fn find(&self, words: &str, most: usize) -> Vec<Entry> {
        let _turn = lock(&self.turn);
        let words: Vec<String> = words.split_whitespace().map(str::to_lowercase).collect();
        let mut found = Vec::new();
        for path in [self.path.clone(), self.older()] {
            let Ok(text) = fs::read_to_string(path) else {
                continue;
            };
            for line in text.lines().rev() {
                if found.len() >= most {
                    return found;
                }
                let lower = line.to_lowercase();
                if words.iter().all(|word| lower.contains(word))
                    && let Ok(entry) = serde_json::from_str(line)
                {
                    found.push(entry);
                }
            }
        }
        found
    }
}
