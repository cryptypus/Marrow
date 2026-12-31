//! What the owner does with the work of an agent: looks at it, takes all or some of it, and takes
//! it back later.

use std::{collections::BTreeMap, sync::Arc};

use serde::{Deserialize, Serialize};

use super::{
    board::{Act, Verdict},
    command::Outcome,
    copy::{self, Changed, Source as _},
    merge::{self, Hunk},
    workshop::{Change, Handed, Project, Workshop},
};
use crate::{
    Error, Result,
    live::{net::lock, text},
    share,
};

/// One file of some work, against the project as it is now.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    pub path: String,
    /// Nothing if there is no file, or it is not a text.
    pub before: Option<String>,
    pub after: Option<String>,
    pub is_binary: bool,
    pub is_new: bool,
    pub is_deleted: bool,
    /// The project has changed in the same place since.
    pub clash: Option<String>,
    pub is_open: bool,
    /// It was decided about, and it or a part of it is in the project.
    pub is_taken: bool,
    pub hunks: Vec<Hunk>,
    /// To be given back with a decision, which counts only for what was seen.
    pub seen: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkView {
    pub id: String,
    pub agent: String,
    pub name: String,
    pub task: Option<u32>,
    pub intent: String,
    pub at: u64,
    pub check: Option<Outcome>,
    pub files: Vec<FileView>,
    pub can_undo: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub path: String,
    pub seen: String,
    /// Nothing for the whole file; an empty list for none of it.
    pub hunks: Option<Vec<usize>>,
    /// The person wrote the result, for example of a clash.
    pub text: Option<String>,
}

fn words(bytes: Option<&[u8]>) -> Option<Arc<str>> {
    bytes.and_then(text::read).map(|(text, _)| text)
}

fn fingerprint(before: Option<&[u8]>, after: Option<&[u8]>) -> String {
    let mut whole = Vec::new();
    for part in [before, after] {
        whole.push(u8::from(part.is_some()));
        whole.extend((part.unwrap_or_default().len() as u64).to_le_bytes());
        whole.extend(part.unwrap_or_default());
    }
    share::digest_hex(&whole)
}

/// What the project has, and what it would have with the change.
struct Prospect {
    now: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
    clash: Option<String>,
}

impl Workshop {
    fn prospect(&self, change: &Change) -> Result<Prospect> {
        let now = Project(self).read(&change.path)?;
        let joined = copy::join(
            change.before.as_deref(),
            change.after.as_deref(),
            now.as_deref(),
        );
        Ok(Prospect {
            now,
            after: joined.bytes,
            clash: joined.clash,
        })
    }

    fn handed(&self, id: &str) -> Result<Handed> {
        lock(&self.works)
            .get(id)
            .cloned()
            .ok_or_else(|| Error::unknown("This work is not on this device"))
    }

    pub fn look_at(&self, id: &str) -> Result<WorkView> {
        let work = self.handed(id)?;
        let mut files = Vec::new();
        for change in &work.changes {
            let is_open = work.open.contains(&change.path);
            let shown = if is_open {
                self.prospect(change)?
            } else {
                let applied = work.applied.iter().find(|one| one.path == change.path);
                Prospect {
                    now: applied.map_or_else(|| change.before.clone(), |one| one.before.clone()),
                    after: applied.map_or_else(|| change.after.clone(), |one| one.after.clone()),
                    clash: None,
                }
            };
            files.push(FileView {
                is_taken: work.applied.iter().any(|one| one.path == change.path),
                ..view(change.path.clone(), &shown, is_open)
            });
        }
        for change in &work.applied {
            if !work.changes.iter().any(|one| one.path == change.path) {
                let shown = Prospect {
                    now: change.before.clone(),
                    after: change.after.clone(),
                    clash: None,
                };
                files.push(FileView {
                    is_taken: true,
                    ..view(change.path.clone(), &shown, false)
                });
            }
        }
        Ok(WorkView {
            id: work.id,
            agent: work.agent,
            name: work.name,
            task: work.task,
            intent: work.intent,
            at: work.at,
            check: work.check,
            files,
            can_undo: !work.applied.is_empty(),
        })
    }

    /// Puts what was chosen into the project, and tells the agent what became of the rest.
    pub fn judge(&self, id: &str, choices: &[Choice], why: &str) -> Result<()> {
        let mut work = self.handed(id)?;
        let mut applied = Vec::new();
        let mut is_whole = true;
        for choice in choices {
            let change = work
                .changes
                .iter()
                .find(|change| change.path == choice.path && work.open.contains(&change.path))
                .ok_or_else(|| Error::unknown(format!("{} was already decided", choice.path)))?;
            let prospect = self.prospect(change)?;
            if fingerprint(prospect.now.as_deref(), prospect.after.as_deref()) != choice.seen {
                return Err(Error::unknown(format!(
                    "{} has changed since you looked. Look again.",
                    choice.path
                )));
            }
            let form = prospect
                .now
                .as_deref()
                .and_then(text::read)
                .map(|(_, form)| form)
                .unwrap_or_default();
            let wants_none = choice.hunks.as_ref().is_some_and(Vec::is_empty);
            if prospect.clash.is_some() && choice.text.is_none() && !wants_none {
                return Err(Error::unknown(format!(
                    "{} clashes with what is in the project now",
                    choice.path
                )));
            }
            let after = match (&choice.text, &choice.hunks) {
                (Some(written), _) => Some(text::write(&written.replace("\r\n", "\n"), form)),
                (None, None) => prospect.after.clone(),
                (None, Some(hunks)) if hunks.is_empty() => {
                    is_whole = false;
                    prospect.now.clone()
                }
                (None, Some(hunks)) => {
                    let (Some(now), Some(after)) = (
                        words(prospect.now.as_deref().or(Some(b""))),
                        words(prospect.after.as_deref().or(Some(b""))),
                    ) else {
                        return Err(Error::unknown("Only a text can be taken in parts"));
                    };
                    let all = merge::hunks(&now, &after).len();
                    if hunks.len() < all {
                        is_whole = false;
                        let text = merge::with_hunks(&now, &after, hunks);
                        Some(text::write(&text, form))
                    } else {
                        prospect.after.clone()
                    }
                }
            };
            if after != prospect.now {
                applied.push(Change {
                    path: choice.path.clone(),
                    before: prospect.now,
                    after,
                });
            }
        }
        if !applied.is_empty() {
            self.change_project(&work.name, &work.intent, &applied)
                .map_err(Error::unknown)?;
        }
        work.open
            .retain(|path| !choices.iter().any(|choice| choice.path == *path));
        work.applied.extend(applied);
        self.keep_work(&work)?;
        let verdict = match (work.open.is_empty(), work.applied.is_empty(), is_whole) {
            (false, ..) => Verdict::Waiting,
            (true, true, _) => Verdict::Rejected,
            (true, false, true) if work.applied.len() == work.changes.len() => Verdict::Accepted,
            _ => Verdict::Partly,
        };
        lock(&self.works).insert(id.to_owned(), work.clone());
        let decided: Vec<Changed> = work
            .changes
            .iter()
            .filter(|change| choices.iter().any(|choice| choice.path == change.path))
            .map(|change| Changed {
                path: change.path.clone(),
                base: change.before.clone(),
                now: change.after.clone(),
            })
            .collect();
        if let Ok(seat) = self.seat(&work.agent) {
            {
                let mut copy = lock(&seat.copy);
                copy.settle(&decided, &Project(self))?;
                self.free_unchanged(&seat, &copy, decided.iter().map(|one| &one.path));
            }
            let paths: Vec<&str> = choices.iter().map(|choice| choice.path.as_str()).collect();
            let what = match verdict {
                Verdict::Accepted => "accepted your work".to_owned(),
                Verdict::Rejected => "rejected your work".to_owned(),
                Verdict::Partly => {
                    "took a part of your work. Read the files to see which".to_owned()
                }
                _ => format!("decided about {}", paths.join(", ")),
            };
            let why = if why.trim().is_empty() {
                String::new()
            } else {
                format!(" They said: {why}")
            };
            lock(&seat.state)
                .inbox
                .push(format!("Your owner {what}.{why}"));
        } else {
            // Its agent has not come back since Marrow was started, so nobody else frees these.
            let place = self.dir.join("copies").join(&work.agent);
            let mut copy = copy::Copy::open(&self.root, &place);
            copy.settle(&decided, &Project(self))?;
            let changed = copy.paths();
            let paths: Vec<String> = decided
                .into_iter()
                .map(|one| one.path)
                .filter(|path| !changed.contains(path))
                .filter(|path| {
                    self.with_board(|board| {
                        board
                            .holds()
                            .any(|hold| hold.agent == work.agent && hold.path == *path)
                    })
                })
                .collect();
            self.act(None, Act::Free { paths }).ok();
        }
        self.decided(&work, verdict, &format!("{verdict:?} {why}"));
        Ok(())
    }

    /// Gives work back to be done differently. Unlike after a rejection, the agent keeps its
    /// changes, together with what others did since, and learns what clashes with what.
    pub fn send_back(self: &Arc<Self>, id: &str, why: &str) -> Result<()> {
        let mut work = self.handed(id)?;
        if work.open.is_empty() {
            return Err(Error::unknown("This work was already decided"));
        }
        let seat = self.seat(&work.agent)?;
        let clashes = lock(&seat.copy).catch_up(&Project(self))?;
        work.open.clear();
        self.keep_work(&work)?;
        let mut text = "Your owner sent your work back. Your changes are still in your copy; change them and submit again.".to_owned();
        if !why.trim().is_empty() {
            text.push_str(" They said: ");
            text.push_str(why.trim());
        }
        if !clashes.is_empty() {
            text.push('\n');
            text.push_str(&self.about_clashes(&seat, &clashes));
        }
        lock(&self.works).insert(id.to_owned(), work.clone());
        // Before the news, so that the agent finds its task free to go on with.
        self.decided(&work, Verdict::SentBack, &format!("Sent back {why}"));
        lock(&seat.state).inbox.push(text.clone());
        self.changed();
        self.team_goes_on(&work.agent, &text);
        Ok(())
    }

    fn decided(&self, work: &Handed, verdict: Verdict, outcome: &str) {
        self.write_log(&work.name, "review", &work.intent, outcome);
        if verdict != Verdict::Waiting {
            // The board may be out of reach. What was decided holds all the same.
            self.act(
                None,
                Act::Judge {
                    id: work.id.clone(),
                    verdict,
                },
            )
            .ok();
        }
        self.changed();
    }

    /// Takes the changes of some work out of the project again and leaves everything that others
    /// did since. Gives back files where that is not possible without a person.
    pub fn take_back(&self, id: &str) -> Result<Vec<String>> {
        let mut work = self.handed(id)?;
        let mut changes = Vec::new();
        let mut stuck = BTreeMap::new();
        for done in &work.applied {
            let now = Project(self).read(&done.path)?;
            let joined = copy::join(
                done.after.as_deref(),
                done.before.as_deref(),
                now.as_deref(),
            );
            if let Some(clash) = joined.clash {
                stuck.insert(done.path.clone(), clash);
            } else if joined.bytes != now {
                changes.push(Change {
                    path: done.path.clone(),
                    before: now,
                    after: joined.bytes,
                });
            }
        }
        if !changes.is_empty() {
            self.change_project(&work.name, &format!("Undo: {}", work.intent), &changes)
                .map_err(Error::unknown)?;
        }
        work.applied.retain(|one| stuck.contains_key(&one.path));
        self.keep_work(&work)?;
        let is_done = work.applied.is_empty();
        let (agent, name, intent) = (work.agent.clone(), work.name.clone(), work.intent.clone());
        lock(&self.works).insert(id.to_owned(), work);
        if let Ok(seat) = self.seat(&agent) {
            lock(&seat.state)
                .inbox
                .push(format!("Your owner took back your work “{intent}”."));
        }
        self.write_log(&name, "taken back", &intent, &format!("{stuck:?}"));
        if is_done {
            self.act(
                None,
                Act::Judge {
                    id: id.to_owned(),
                    verdict: Verdict::Undone,
                },
            )
            .ok();
        }
        self.changed();
        Ok(stuck.into_keys().collect())
    }
}

fn view(path: String, shown: &Prospect, is_open: bool) -> FileView {
    let before = words(shown.now.as_deref());
    let after = words(shown.after.as_deref());
    let is_binary =
        (shown.now.is_some() && before.is_none()) || (shown.after.is_some() && after.is_none());
    let hunks = if is_binary {
        Vec::new()
    } else {
        merge::hunks(
            before.as_deref().unwrap_or(""),
            after.as_deref().unwrap_or(""),
        )
    };
    FileView {
        path,
        is_new: shown.now.is_none() && shown.after.is_some(),
        is_deleted: shown.now.is_some() && shown.after.is_none(),
        seen: fingerprint(shown.now.as_deref(), shown.after.as_deref()),
        before: before.map(|text| text.to_string()),
        after: after.map(|text| text.to_string()),
        is_binary,
        clash: shown.clash.clone(),
        is_open,
        is_taken: false,
        hunks,
    }
}
