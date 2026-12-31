//! What is worth knowing about a project: decisions and conventions. The user writes, changes and
//! approves them. What an agent says is a suggestion until then, and other agents do not see it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::workshop::{load, now, save};
use crate::{Error, Result};

const LONGEST: usize = 1_000;
const MOST: usize = 500;
/// So that an agent cannot bury the user in them.
const MOST_SUGGESTED: usize = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FactKind {
    Decision,
    Convention,
}

/// Where an entry came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    /// The agent, or nothing for the user.
    pub agent: Option<String>,
    pub name: String,
    pub task: Option<u32>,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fact {
    pub id: u64,
    pub kind: FactKind,
    pub text: String,
    pub origin: Origin,
    pub is_approved: bool,
    /// When the user changed its words last.
    pub edited: Option<u64>,
}

/// What the user does. There is no way for an agent to do any of it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", tag = "do")]
pub enum MemoryAct {
    Add {
        kind: FactKind,
        text: String,
    },
    Edit {
        id: u64,
        kind: FactKind,
        text: String,
    },
    Approve {
        id: u64,
    },
    Delete {
        id: u64,
    },
}

pub struct Memory {
    path: PathBuf,
    facts: Vec<Fact>,
}

fn clean(text: &str) -> Result<String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(Error::unknown("It has no words"));
    }
    if text.chars().count() > LONGEST {
        return Err(Error::unknown(format!(
            "It is longer than {LONGEST} letters. Say it shorter."
        )));
    }
    Ok(text.to_owned())
}

impl Memory {
    pub fn open(dir: &Path) -> Self {
        let path = dir.join("memory.json");
        Self {
            facts: load(&path),
            path,
        }
    }

    pub fn facts(&self) -> &[Fact] {
        &self.facts
    }

    fn next(&self) -> u64 {
        self.facts.iter().map(|fact| fact.id).max().unwrap_or(0) + 1
    }

    /// Changes them only if that could be kept.
    fn change(&mut self, change: impl FnOnce(&mut Vec<Fact>) -> Result<()>) -> Result<()> {
        let mut facts = self.facts.clone();
        change(&mut facts)?;
        if facts.len() > MOST {
            return Err(Error::unknown(format!(
                "There are {MOST} entries already. Delete some first."
            )));
        }
        save(&self.path, &facts)?;
        self.facts = facts;
        Ok(())
    }

    fn is_known(&self, text: &str) -> bool {
        let plain = |text: &str| text.trim().to_lowercase();
        self.facts
            .iter()
            .any(|fact| plain(&fact.text) == plain(text))
    }

    pub fn suggest(&mut self, kind: FactKind, text: &str, origin: Origin) -> Result<()> {
        let text = clean(text)?;
        if self.is_known(&text) {
            return Err(Error::unknown("This is in the memory or suggested already"));
        }
        let waiting = self.facts.iter().filter(|fact| !fact.is_approved).count();
        if waiting >= MOST_SUGGESTED {
            return Err(Error::unknown(
                "Too many suggestions wait for the user. Suggest nothing more for now.",
            ));
        }
        let id = self.next();
        self.change(|facts| {
            facts.push(Fact {
                id,
                kind,
                text,
                origin,
                is_approved: false,
                edited: None,
            });
            Ok(())
        })
    }

    pub fn act(&mut self, act: MemoryAct) -> Result<()> {
        let find = |facts: &mut Vec<Fact>, id: u64| {
            facts
                .iter()
                .position(|fact| fact.id == id)
                .ok_or_else(|| Error::unknown("This entry is not there any more"))
        };
        let next = self.next();
        self.change(|facts| {
            match act {
                MemoryAct::Add { kind, text } => facts.push(Fact {
                    id: next,
                    kind,
                    text: clean(&text)?,
                    origin: Origin {
                        agent: None,
                        name: "You".to_owned(),
                        task: None,
                        at: now(),
                    },
                    is_approved: true,
                    edited: None,
                }),
                // Whoever writes it anew stands behind it, so this approves it as well.
                MemoryAct::Edit { id, kind, text } => {
                    let at = find(facts, id)?;
                    facts[at].kind = kind;
                    facts[at].text = clean(&text)?;
                    facts[at].is_approved = true;
                    facts[at].edited = Some(now());
                }
                MemoryAct::Approve { id } => {
                    let at = find(facts, id)?;
                    facts[at].is_approved = true;
                }
                MemoryAct::Delete { id } => {
                    let at = find(facts, id)?;
                    facts.remove(at);
                }
            }
            Ok(())
        })
    }

    /// What agents are told. Nothing if nothing was approved.
    pub fn words(&self) -> Option<String> {
        let mut text = String::new();
        for (kind, title) in [
            (FactKind::Decision, "Decisions"),
            (FactKind::Convention, "Conventions"),
        ] {
            let mut of_kind = self
                .facts
                .iter()
                .filter(|fact| fact.is_approved && fact.kind == kind)
                .peekable();
            if of_kind.peek().is_none() {
                continue;
            }
            text.push_str(title);
            text.push_str(":\n");
            for fact in of_kind {
                text.push_str("- ");
                text.push_str(&fact.text.replace('\n', "\n  "));
                text.push('\n');
            }
        }
        (!text.is_empty()).then_some(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Origin {
        Origin {
            agent: Some("ann".to_owned()),
            name: "Ann".to_owned(),
            task: Some(3),
            at: 1,
        }
    }

    #[test]
    fn a_suggestion_counts_only_when_it_was_approved() {
        let dir = tempfile::tempdir().unwrap();
        let mut memory = Memory::open(dir.path());
        let kind = FactKind::Decision;
        memory.suggest(kind, " Use yrs ", origin()).unwrap();
        assert_eq!(memory.words(), None);
        assert!(memory.suggest(kind, "use YRS", origin()).is_err());
        let id = memory.facts()[0].id;
        memory.act(MemoryAct::Approve { id }).unwrap();
        assert_eq!(memory.words().unwrap(), "Decisions:\n- Use yrs\n");
        let again = Memory::open(dir.path());
        assert_eq!(again.facts(), memory.facts());
        // Where it came from stays, also when the user wrote it anew.
        let edit = MemoryAct::Edit {
            id,
            kind: FactKind::Convention,
            text: "Prefer yrs".to_owned(),
        };
        memory.act(edit).unwrap();
        assert_eq!(memory.facts()[0].origin, origin());
        assert!(memory.facts()[0].edited.is_some());
        memory.act(MemoryAct::Delete { id }).unwrap();
        assert!(memory.act(MemoryAct::Delete { id }).is_err());
        assert_eq!(memory.words(), None);
    }

    #[test]
    fn nobody_is_buried_in_suggestions() {
        let dir = tempfile::tempdir().unwrap();
        let mut memory = Memory::open(dir.path());
        for number in 0..MOST_SUGGESTED {
            let text = format!("Fact {number}");
            memory
                .suggest(FactKind::Convention, &text, origin())
                .unwrap();
        }
        assert!(
            memory
                .suggest(FactKind::Convention, "More", origin())
                .is_err()
        );
        assert!(memory.suggest(FactKind::Convention, " ", origin()).is_err());
        let long = "x".repeat(LONGEST + 1);
        let add = MemoryAct::Add {
            kind: FactKind::Convention,
            text: long,
        };
        assert!(memory.act(add).is_err());
    }
}
