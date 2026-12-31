//! What all agents of a project share: who there is, tasks, claims, messages and finished work.
//!
//! Only one device decides, the host of a live project or the only one there is. The others have a
//! copy that follows by [`Delta`]s. Everything on it was written by someone else, so it is never
//! an instruction or a permission; see `threat-model.md`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// An agent that was not heard of for this long is gone, and what it held is free again.
pub const GONE_AFTER: u64 = 90_000;
const FORGOTTEN_AFTER: u64 = 24 * 60 * 60 * 1000;
const MOST_MESSAGES: usize = 300;
const MOST_TASKS: usize = 1000;
const MOST_WORKS: usize = 200;
const LONGEST: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mood {
    Working,
    Waiting,
    /// Waits for its owner's answer.
    Asking,
    Paused,
    Stopped,
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spot {
    pub path: String,
    pub line: u32,
    pub is_editing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub name: String,
    /// Whose it is: login and device, as the live project knows them. The board's keeper writes
    /// both.
    pub device: String,
    pub owner: String,
    /// Marrow's own, and not a program from outside.
    pub is_own: bool,
    pub mood: Mood,
    /// In a few words.
    pub doing: String,
    pub spot: Option<Spot>,
    pub seen: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Open,
    Taken,
    /// Its result waits for a person.
    Review,
    Done,
    Dropped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub number: u32,
    pub title: String,
    pub detail: String,
    /// Files and folders it is about.
    pub paths: Vec<String>,
    /// Tasks that have to be done first.
    pub after: Vec<u32>,
    pub stage: Stage,
    pub agent: Option<String>,
    pub by: String,
    /// What was said about it, the newest last.
    pub notes: Vec<String>,
    pub changed: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub agent: String,
    pub paths: Vec<String>,
    pub why: String,
}

/// A file that one agent is changing. Nobody else's agent can, until its changes are in the
/// project or thrown away, so two agents never have different versions of a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hold {
    pub path: String,
    pub agent: String,
    /// Agents that wanted it meanwhile, and are told when it is free.
    pub wanted: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub number: u64,
    /// The agent, or nothing for a person.
    pub agent: Option<String>,
    pub from: String,
    /// Of the person who wrote it, as the board's keeper knows them. Empty for agents, for what
    /// the board says itself, and in a project that is not live.
    #[serde(default)]
    pub login: String,
    /// One agent, or everyone.
    pub to: Option<String>,
    /// Stays for those who come later.
    pub is_note: bool,
    pub text: String,
    pub at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Waiting,
    Accepted,
    /// Some of it.
    Partly,
    Rejected,
    /// To be done differently. The agent goes on with it.
    SentBack,
    Undone,
}

/// Something an agent handed over. The changes themselves stay on its owner's device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub id: String,
    pub agent: String,
    pub name: String,
    pub owner: String,
    pub task: Option<u32>,
    pub intent: String,
    pub paths: Vec<String>,
    pub verdict: Verdict,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Entry {
    Agent(Agent),
    Task(Task),
    Claim(Claim),
    Hold(Hold),
    Message(Message),
    Work(Work),
}

/// What someone wants done. `agent` is one of the sender's own, or nothing for the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "do")]
pub enum Act {
    /// I am here, and this is what I do. Also says that nothing changed.
    #[serde(rename_all = "camelCase")]
    Here {
        name: String,
        is_own: bool,
        mood: Mood,
        doing: String,
        spot: Option<Spot>,
    },
    Leave,
    /// Its owner does not want it any more, so nobody has to see it.
    Dismiss,
    Create {
        title: String,
        detail: String,
        paths: Vec<String>,
        after: Vec<u32>,
    },
    Take {
        task: u32,
    },
    Note {
        task: u32,
        text: String,
    },
    /// Gives it to another agent.
    Pass {
        task: u32,
        to: String,
        text: String,
    },
    Release {
        task: u32,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Finish {
        task: u32,
        text: String,
        needs_review: bool,
    },
    Drop {
        task: u32,
    },
    #[serde(rename_all = "camelCase")]
    Say {
        to: Option<String>,
        is_note: bool,
        text: String,
    },
    /// `is_shared` claims it although someone else has, and tells them.
    #[serde(rename_all = "camelCase")]
    Claim {
        paths: Vec<String>,
        why: String,
        is_shared: bool,
    },
    /// All of them if there are no paths.
    Unclaim {
        paths: Vec<String>,
    },
    /// Keeps these files for this agent alone. All of them or none.
    Hold {
        paths: Vec<String>,
    },
    /// Lets another agent of the same device have these files, with nobody in between.
    Give {
        paths: Vec<String>,
        to: String,
        /// Who can have them now, and is told if it waited. Others wait on.
        tell: Vec<String>,
    },
    /// Others may change these again. A person may free any.
    Free {
        paths: Vec<String>,
    },
    Hand {
        id: String,
        task: Option<u32>,
        intent: String,
        paths: Vec<String>,
    },
    Judge {
        id: String,
        verdict: Verdict,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub task: Option<u32>,
    /// Others work on the same thing, and the like.
    pub warnings: Vec<String>,
}

/// Who asks, as the live project knows them, not as they say.
#[derive(Debug, Clone)]
pub struct Sender {
    pub device: String,
    /// Empty in a project that is not live.
    pub login: String,
    pub name: String,
    pub may_edit: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Delta {
    /// Nothing means that this is everything.
    pub from: Option<u64>,
    pub to: u64,
    pub set: Vec<(String, Entry)>,
    pub gone: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Board {
    version: u64,
    entries: BTreeMap<String, Entry>,
    /// When each last changed, also those that are gone.
    changed: BTreeMap<String, u64>,
    last_task: u32,
    last_message: u64,
}

fn short(text: &str) -> String {
    let text = text.trim();
    if text.len() <= LONGEST {
        return text.to_owned();
    }
    format!("{}…", &text[..text.floor_char_boundary(LONGEST)])
}

fn clean(paths: &[String]) -> Result<Vec<String>, String> {
    let mut all = Vec::new();
    for path in paths.iter().take(200) {
        let path = area(path);
        if path.contains("..") || path.contains(':') {
            return Err(format!("{path} is not a path in the project"));
        }
        if !all.contains(&path) {
            all.push(path);
        }
    }
    Ok(all)
}

/// `src/**`, `./src/` and `src` are the same area. So is `src/*.rs`, to be on the safe side.
fn area(path: &str) -> String {
    let path = path.trim().replace('\\', "/");
    let mut parts = Vec::new();
    for part in path.split('/').filter(|part| !matches!(*part, "" | ".")) {
        if part.contains(['*', '?', '[', '{']) {
            break;
        }
        parts.push(part);
    }
    parts.join("/")
}

/// Whether two files or folders are the same or one is in the other. `""` is the whole project.
pub fn overlap(one: &str, other: &str) -> bool {
    let (one, other) = (one.to_lowercase(), other.to_lowercase());
    let within = |inner: &str, outer: &str| {
        outer.is_empty()
            || inner == outer
            || inner
                .strip_prefix(outer)
                .is_some_and(|rest| rest.starts_with('/'))
    };
    within(&one, &other) || within(&other, &one)
}

fn common(one: &[String], other: &[String]) -> Option<String> {
    one.iter()
        .find(|path| other.iter().any(|theirs| overlap(path, theirs)))
        .cloned()
}

impl Board {
    pub fn version(&self) -> u64 {
        self.version
    }

    pub fn agents(&self) -> impl Iterator<Item = &Agent> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Agent(agent) => Some(agent),
            _ => None,
        })
    }

    pub fn agent(&self, id: &str) -> Option<&Agent> {
        match self.entries.get(&format!("agent/{id}")) {
            Some(Entry::Agent(agent)) => Some(agent),
            _ => None,
        }
    }

    pub fn tasks(&self) -> impl Iterator<Item = &Task> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Task(task) => Some(task),
            _ => None,
        })
    }

    pub fn task(&self, number: u32) -> Option<&Task> {
        match self.entries.get(&task_key(number)) {
            Some(Entry::Task(task)) => Some(task),
            _ => None,
        }
    }

    pub fn claims(&self) -> impl Iterator<Item = &Claim> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Claim(claim) => Some(claim),
            _ => None,
        })
    }

    pub fn holds(&self) -> impl Iterator<Item = &Hold> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Hold(hold) => Some(hold),
            _ => None,
        })
    }

    fn hold(&self, path: &str) -> Option<&Hold> {
        match self.entries.get(&hold_key(path)) {
            Some(Entry::Hold(hold)) => Some(hold),
            _ => None,
        }
    }

    pub fn messages(&self) -> impl Iterator<Item = &Message> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Message(message) => Some(message),
            _ => None,
        })
    }

    pub fn works(&self) -> impl Iterator<Item = &Work> {
        self.entries.values().filter_map(|entry| match entry {
            Entry::Work(work) => Some(work),
            _ => None,
        })
    }

    pub fn work(&self, id: &str) -> Option<&Work> {
        match self.entries.get(&format!("work/{id}")) {
            Some(Entry::Work(work)) => Some(work),
            _ => None,
        }
    }

    /// Whether everything it waits for is done.
    pub fn is_ready(&self, task: &Task) -> bool {
        task.after.iter().all(|before| {
            self.task(*before)
                .is_none_or(|before| matches!(before.stage, Stage::Done | Stage::Dropped))
        })
    }

    /// Who else says they work on this path.
    pub fn claimed_by(&self, path: &str, except: &str) -> Option<&Claim> {
        self.claims().find(|claim| {
            claim.agent != except && claim.paths.iter().any(|mine| overlap(mine, path))
        })
    }

    fn set(&mut self, key: String, entry: Entry) {
        if self.entries.get(&key) == Some(&entry) {
            return;
        }
        self.version += 1;
        self.changed.insert(key.clone(), self.version);
        self.entries.insert(key, entry);
    }

    fn remove(&mut self, key: &str) {
        if self.entries.remove(key).is_some() {
            self.version += 1;
            self.changed.insert(key.to_owned(), self.version);
        }
    }

    /// What changed since a version, or everything.
    pub fn since(&self, version: Option<u64>) -> Delta {
        let known = version.unwrap_or(0);
        let mut delta = Delta {
            from: version,
            to: self.version,
            ..Delta::default()
        };
        for (key, at) in &self.changed {
            if *at <= known {
                continue;
            }
            match self.entries.get(key) {
                Some(entry) => delta.set.push((key.clone(), entry.clone())),
                None if version.is_some() => delta.gone.push(key.clone()),
                None => {}
            }
        }
        delta
    }

    /// Takes over what the keeper of the board sent. `false` if something in between is missing.
    pub fn follow(&mut self, delta: Delta) -> bool {
        match delta.from {
            None => {
                self.entries.clear();
                self.changed.clear();
            }
            Some(from) if from != self.version => return false,
            Some(_) => {}
        }
        for (key, entry) in delta.set {
            match &entry {
                Entry::Task(task) => self.last_task = self.last_task.max(task.number),
                Entry::Message(message) => {
                    self.last_message = self.last_message.max(message.number);
                }
                _ => {}
            }
            self.changed.insert(key.clone(), delta.to);
            self.entries.insert(key, entry);
        }
        for key in delta.gone {
            self.changed.insert(key.clone(), delta.to);
            self.entries.remove(&key);
        }
        self.version = delta.to;
        true
    }

    /// The same agents, but their device is known under another name now, because the project went
    /// live or stopped being live.
    pub fn adopt(&mut self, ids: &[String], sender: &Sender) {
        for id in ids {
            if let Some(mut agent) = self.agent(id).cloned() {
                agent.device.clone_from(&sender.device);
                agent.owner.clone_from(&sender.name);
                self.set(format!("agent/{id}"), Entry::Agent(agent));
            }
        }
    }

    /// Takes note of those who disappeared. To be called now and then.
    pub fn tick(&mut self, now: u64) {
        let gone: Vec<Agent> = self
            .agents()
            .filter(|agent| agent.mood != Mood::Gone && now.saturating_sub(agent.seen) > GONE_AFTER)
            .cloned()
            .collect();
        for agent in gone {
            self.lose(&agent.id, now, "disappeared");
        }
        let forgotten: Vec<String> = self
            .agents()
            .filter(|agent| {
                agent.mood == Mood::Gone
                    && now.saturating_sub(agent.seen) > FORGOTTEN_AFTER
                    // Or nobody could see whose files these are.
                    && !self.holds().any(|hold| hold.agent == agent.id)
            })
            .map(|agent| format!("agent/{}", agent.id))
            .collect();
        for key in forgotten {
            self.remove(&key);
        }
        // What is gone is remembered only for those who are a little behind.
        if self.changed.len() > self.entries.len() + 1000 {
            let entries = &self.entries;
            let oldest = self.version.saturating_sub(2000);
            self.changed
                .retain(|key, at| entries.contains_key(key) || *at > oldest);
        }
    }

    fn lose(&mut self, id: &str, now: u64, how: &str) {
        let Some(mut agent) = self.agent(id).cloned() else {
            return;
        };
        agent.mood = Mood::Gone;
        agent.doing = String::new();
        agent.spot = None;
        let name = agent.name.clone();
        self.set(format!("agent/{id}"), Entry::Agent(agent));
        self.remove(&format!("claim/{id}"));
        let held: Vec<Task> = self
            .tasks()
            .filter(|task| task.stage == Stage::Taken && task.agent.as_deref() == Some(id))
            .cloned()
            .collect();
        for mut task in held {
            task.stage = Stage::Open;
            task.agent = None;
            task.notes
                .push(format!("{name} ({id}) had this and {how}."));
            task.changed = now;
            self.set(task_key(task.number), Entry::Task(task));
        }
    }

    /// Says that a person wrote the last message, and nobody else.
    fn sign(&mut self, login: &str) {
        let last = self
            .messages()
            .find(|message| message.number == self.last_message)
            .cloned();
        if let Some(mut message) = last {
            login.clone_into(&mut message.login);
            self.set(
                format!("message/{:012}", message.number),
                Entry::Message(message),
            );
        }
    }

    fn say(
        &mut self,
        now: u64,
        agent: Option<&str>,
        from: &str,
        to: Option<&str>,
        is_note: bool,
        text: &str,
    ) {
        self.last_message += 1;
        let number = self.last_message;
        self.set(
            format!("message/{number:012}"),
            Entry::Message(Message {
                number,
                agent: agent.map(str::to_owned),
                from: from.to_owned(),
                login: String::new(),
                to: to.map(str::to_owned),
                is_note,
                text: short(text),
                at: now,
            }),
        );
        let count = self.messages().count();
        if count > MOST_MESSAGES {
            // Notes stay longest.
            let oldest = self
                .messages()
                .find(|message| !message.is_note)
                .or_else(|| self.messages().next())
                .map(|message| format!("message/{:012}", message.number));
            if let Some(key) = oldest {
                self.remove(&key);
            }
        }
    }

    /// Does what someone asks, or says why not.
    pub fn act(
        &mut self,
        now: u64,
        sender: &Sender,
        agent: Option<&str>,
        act: Act,
    ) -> Result<Answer, String> {
        if let Some(id) = agent {
            let known = self.agent(id);
            if known.is_some_and(|known| known.device != sender.device) {
                return Err(format!("{id} is an agent of someone else"));
            }
            if known.is_none() && !matches!(act, Act::Here { .. }) {
                return Err(format!("There is no agent {id}"));
            }
            if id.is_empty() || id.len() > 60 || id.contains(['/', '\n']) {
                return Err("An agent needs a short name".to_owned());
            }
        }
        if !sender.may_edit
            && !matches!(
                act,
                Act::Here { .. }
                    | Act::Leave
                    | Act::Dismiss
                    | Act::Say { .. }
                    | Act::Unclaim { .. }
                    | Act::Free { .. }
            )
        {
            return Err(format!("{} may only read in this project", sender.name));
        }
        // Whatever an agent does shows that it is still there.
        if let Some(mut known) = agent.and_then(|id| self.agent(id)).cloned()
            && known.seen + 10_000 < now
        {
            known.seen = now;
            self.set(format!("agent/{}", known.id), Entry::Agent(known));
        }
        let who = match agent.and_then(|id| self.agent(id)) {
            Some(agent) => format!("{} of {}", agent.name, sender.name),
            None => sender.name.clone(),
        };
        let mut answer = Answer::default();
        match act {
            Act::Here {
                name,
                is_own,
                mood,
                doing,
                spot,
            } => {
                let id = agent.ok_or("Only an agent can say that")?;
                let seen = match self.agent(id) {
                    // Not worth telling everyone each time.
                    Some(known) if known.seen + 20_000 > now => known.seen,
                    _ => now,
                };
                self.set(
                    format!("agent/{id}"),
                    Entry::Agent(Agent {
                        id: id.to_owned(),
                        name: name.chars().take(40).collect(),
                        device: sender.device.clone(),
                        owner: sender.name.clone(),
                        is_own,
                        mood,
                        doing: doing.chars().take(200).collect(),
                        spot,
                        seen,
                    }),
                );
            }
            Act::Leave => {
                let id = agent.ok_or("Only an agent can say that")?;
                self.lose(id, now, "left");
            }
            Act::Dismiss => {
                let id = agent.ok_or("Only an agent can be dismissed")?;
                self.lose(id, now, "was dismissed");
                let held: Vec<String> = self
                    .holds()
                    .filter(|hold| hold.agent == id)
                    .map(|hold| hold.path.clone())
                    .collect();
                self.free(now, &who, &held);
                self.remove(&format!("agent/{id}"));
            }
            Act::Create {
                title,
                detail,
                paths,
                after,
            } => {
                if title.trim().is_empty() {
                    return Err("A task needs a title".to_owned());
                }
                if self.tasks().count() >= MOST_TASKS {
                    let old = self
                        .tasks()
                        .find(|task| matches!(task.stage, Stage::Done | Stage::Dropped))
                        .map(|task| task_key(task.number));
                    let Some(old) = old else {
                        return Err("There are too many tasks".to_owned());
                    };
                    self.remove(&old);
                }
                if let Some(missing) = after.iter().find(|before| self.task(**before).is_none()) {
                    return Err(format!("There is no task {missing} to wait for"));
                }
                let paths = clean(&paths)?;
                self.last_task += 1;
                let number = self.last_task;
                answer.task = Some(number);
                answer.warnings = self.overlapping(&paths, None, Some(number));
                self.set(
                    task_key(number),
                    Entry::Task(Task {
                        number,
                        title: short(&title).chars().take(200).collect(),
                        detail: short(&detail),
                        paths,
                        after,
                        stage: Stage::Open,
                        agent: None,
                        by: who,
                        notes: Vec::new(),
                        changed: now,
                    }),
                );
            }
            Act::Take { task: number } => {
                let id = agent.ok_or("Only an agent can take a task")?;
                let mut task = self.known_task(number)?;
                match task.stage {
                    Stage::Open => {}
                    Stage::Taken if task.agent.as_deref() == Some(id) => {}
                    _ => {
                        let holder = task.agent.as_deref().unwrap_or("nobody");
                        return Err(format!(
                            "Task {number} is not free: it is {} and {holder} has it. Nothing was changed.",
                            stage_words(task.stage)
                        ));
                    }
                }
                if !self.is_ready(&task) {
                    let waits: Vec<String> = task
                        .after
                        .iter()
                        .filter(|before| {
                            self.task(**before).is_some_and(|before| {
                                !matches!(before.stage, Stage::Done | Stage::Dropped)
                            })
                        })
                        .map(ToString::to_string)
                        .collect();
                    return Err(format!("Task {number} waits for task {}", waits.join(", ")));
                }
                answer.warnings = self.overlapping(&task.paths, Some(id), Some(number));
                self.tell_overlapping(now, &task.paths, id, &who, &format!("task {number}"));
                task.stage = Stage::Taken;
                task.agent = Some(id.to_owned());
                answer.task = Some(number);
                self.keep(now, task);
            }
            Act::Note { task: number, text } => {
                let mut task = self.known_task(number)?;
                task.notes.push(format!("{who}: {}", short(&text)));
                answer.task = Some(number);
                self.keep(now, task);
            }
            Act::Pass {
                task: number,
                to,
                text,
            } => {
                let mut task = self.held(number, agent)?;
                let Some(next) = self.agent(&to).cloned() else {
                    return Err(format!("There is no agent {to}"));
                };
                if next.mood == Mood::Gone {
                    return Err(format!("{to} is not here any more"));
                }
                task.stage = Stage::Taken;
                task.agent = Some(to.clone());
                task.notes
                    .push(format!("{who} gave this to {to}: {}", short(&text)));
                answer.task = Some(number);
                let message = format!("You have task {number} now, “{}”. {text}", task.title);
                self.keep(now, task);
                self.say(now, agent, &who, Some(&to), false, &message);
            }
            Act::Release { task: number, text } => {
                let mut task = self.held(number, agent)?;
                task.stage = Stage::Open;
                task.agent = None;
                task.notes
                    .push(format!("{who} let this go: {}", short(&text)));
                answer.task = Some(number);
                self.keep(now, task);
            }
            Act::Finish {
                task: number,
                text,
                needs_review,
            } => {
                let mut task = self.held(number, agent)?;
                task.stage = if needs_review {
                    Stage::Review
                } else {
                    Stage::Done
                };
                task.notes.push(format!("{who}: {}", short(&text)));
                answer.task = Some(number);
                self.keep(now, task);
            }
            Act::Drop { task: number } => {
                let mut task = self.known_task(number)?;
                if agent.is_some() && !task.by.starts_with(&who) {
                    return Err("Only a person can drop a task of someone else".to_owned());
                }
                task.stage = Stage::Dropped;
                self.keep(now, task);
            }
            Act::Say { to, is_note, text } => {
                if text.trim().is_empty() {
                    return Err("The message is empty".to_owned());
                }
                if let Some(to) = &to
                    && self.agent(to).is_none()
                {
                    return Err(format!("There is no agent {to}"));
                }
                self.say(now, agent, &who, to.as_deref(), is_note, &text);
                if agent.is_none() {
                    self.sign(&sender.login);
                }
            }
            Act::Claim {
                paths,
                why,
                is_shared,
            } => {
                let id = agent.ok_or("Only an agent can claim files")?;
                let paths = clean(&paths)?;
                if paths.is_empty() {
                    return Err("Say which files or folders".to_owned());
                }
                let taken: Vec<Claim> = self
                    .claims()
                    .filter(|claim| claim.agent != id && common(&paths, &claim.paths).is_some())
                    .cloned()
                    .collect();
                if let Some(claim) = taken.first()
                    && !is_shared
                {
                    return Err(format!(
                        "{} works on {}: {}. Nothing was claimed. Ask them, take something else, or claim it as shared.",
                        claim.agent,
                        claim.paths.join(", "),
                        claim.why
                    ));
                }
                answer.warnings = self.overlapping(&paths, Some(id), None);
                self.tell_overlapping(now, &paths, id, &who, &why);
                let mut mine = self
                    .claims()
                    .find(|claim| claim.agent == id)
                    .cloned()
                    .unwrap_or_else(|| Claim {
                        agent: id.to_owned(),
                        paths: Vec::new(),
                        why: String::new(),
                    });
                for path in paths {
                    if !mine.paths.contains(&path) {
                        mine.paths.push(path);
                    }
                }
                mine.why = short(&why).chars().take(300).collect();
                self.set(format!("claim/{id}"), Entry::Claim(mine));
            }
            Act::Unclaim { paths } => {
                let id = agent.ok_or("Only an agent can claim files")?;
                let paths = clean(&paths)?;
                let key = format!("claim/{id}");
                if let Some(Entry::Claim(mut claim)) = self.entries.get(&key).cloned() {
                    claim
                        .paths
                        .retain(|path| !paths.is_empty() && !paths.contains(path));
                    if claim.paths.is_empty() {
                        self.remove(&key);
                    } else {
                        self.set(key, Entry::Claim(claim));
                    }
                }
            }
            Act::Hold { paths } => {
                let id = agent.ok_or("Only an agent can hold files")?;
                self.may_hold(id, &paths)?;
                for path in paths.iter().take(5000) {
                    if self.hold(path).is_none() {
                        self.set(
                            hold_key(path),
                            Entry::Hold(Hold {
                                path: path.clone(),
                                agent: id.to_owned(),
                                wanted: Vec::new(),
                            }),
                        );
                    }
                }
            }
            Act::Give { paths, to, tell } => {
                let id = agent.ok_or("Only an agent can give files")?;
                if self.agent(&to).is_none_or(|to| to.device != sender.device) {
                    return Err(format!("{to} is not an agent of yours"));
                }
                let mut waiting = BTreeMap::new();
                for path in paths {
                    if let Some(mut hold) = self.hold(&path).filter(|one| one.agent == id).cloned()
                    {
                        hold.agent.clone_from(&to);
                        hold.wanted.retain(|one| {
                            let is_told = tell.contains(one);
                            if is_told {
                                let paths: &mut Vec<String> =
                                    waiting.entry(one.clone()).or_default();
                                paths.push(path.clone());
                            }
                            !is_told
                        });
                        self.set(hold_key(&path), Entry::Hold(hold));
                    }
                }
                self.say_free(now, &who, waiting);
            }
            Act::Free { paths } => {
                let mine: Vec<String> = paths
                    .into_iter()
                    .filter(|path| {
                        self.hold(path).is_some_and(|hold| match agent {
                            Some(id) => hold.agent == id,
                            None => sender.may_edit,
                        })
                    })
                    .collect();
                self.free(now, &who, &mine);
            }
            Act::Hand {
                id: work,
                task,
                intent,
                paths,
            } => {
                let id = agent.ok_or("Only an agent can hand over work")?;
                if self.work(&work).is_some_and(|known| known.agent != id) {
                    return Err("This is someone else's work".to_owned());
                }
                let name = self
                    .agent(id)
                    .map(|agent| agent.name.clone())
                    .unwrap_or_default();
                self.set(
                    format!("work/{work}"),
                    Entry::Work(Work {
                        id: work,
                        agent: id.to_owned(),
                        name,
                        owner: sender.name.clone(),
                        task,
                        intent: short(&intent),
                        paths: paths.into_iter().take(500).collect(),
                        verdict: Verdict::Waiting,
                        at: now,
                    }),
                );
                if self.works().count() > MOST_WORKS {
                    let oldest = self
                        .works()
                        .filter(|work| work.verdict != Verdict::Waiting)
                        .min_by_key(|work| work.at)
                        .map(|work| format!("work/{}", work.id));
                    if let Some(key) = oldest {
                        self.remove(&key);
                    }
                }
            }
            Act::Judge { id: work, verdict } => {
                // Agents judge nothing, not even their own.
                if agent.is_some() {
                    return Err("Only a person can decide about work".to_owned());
                }
                let Some(mut known) = self.work(&work).cloned() else {
                    return Err("This work is not on the board any more".to_owned());
                };
                if self
                    .agent(&known.agent)
                    .is_some_and(|agent| agent.device != sender.device)
                {
                    return Err("Only the owner of the agent decides about its work".to_owned());
                }
                known.verdict = verdict;
                if let Some(mut task) = known.task.and_then(|number| self.task(number)).cloned() {
                    match verdict {
                        Verdict::Accepted | Verdict::Partly => task.stage = Stage::Done,
                        Verdict::Rejected | Verdict::SentBack | Verdict::Undone => {
                            let is_here = self
                                .agent(&known.agent)
                                .is_some_and(|agent| agent.mood != Mood::Gone);
                            task.stage = if is_here { Stage::Taken } else { Stage::Open };
                            task.agent = is_here.then(|| known.agent.clone());
                        }
                        Verdict::Waiting => {}
                    }
                    self.keep(now, task);
                }
                self.set(format!("work/{work}"), Entry::Work(known));
            }
        }
        Ok(answer)
    }

    /// Whether an agent may change these files, or who does already. Remembers that it asked.
    fn may_hold(&mut self, id: &str, paths: &[String]) -> Result<(), String> {
        for path in paths {
            if let Some(hold) = self.hold(path).filter(|hold| hold.agent != id).cloned() {
                let is_mutual = self
                    .holds()
                    .any(|mine| mine.agent == id && mine.wanted.contains(&hold.agent));
                let holder = self.agent(&hold.agent);
                let how = match holder.map(|agent| agent.mood) {
                    None | Some(Mood::Gone) => " It is not here now; a person can free the file.",
                    _ if is_mutual => " It waits for a file of yours: submit what you have.",
                    _ => " You are told when it is free. Do something else until then.",
                };
                let text = format!("{} is changing {path}.{how}", hold.agent);
                if !hold.wanted.iter().any(|one| one == id) {
                    let mut hold = hold;
                    hold.wanted.push(id.to_owned());
                    self.set(hold_key(path), Entry::Hold(hold));
                }
                return Err(text);
            }
            let shares = self.claims().any(|claim| {
                claim.agent == id && claim.paths.iter().any(|mine| overlap(mine, path))
            });
            if let Some(claim) = self.claimed_by(path, id).filter(|_| !shares) {
                return Err(format!(
                    "{} has claimed {}. Ask it, or do something else.",
                    claim.agent,
                    common(std::slice::from_ref(path), &claim.paths).unwrap_or_default()
                ));
            }
        }
        Ok(())
    }

    fn free(&mut self, now: u64, who: &str, paths: &[String]) {
        let mut waiting: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for path in paths {
            if let Some(Entry::Hold(hold)) = self.entries.get(&hold_key(path)).cloned() {
                self.remove(&hold_key(path));
                for one in hold.wanted {
                    waiting.entry(one).or_default().push(hold.path.clone());
                }
            }
        }
        self.say_free(now, who, waiting);
    }

    fn say_free(&mut self, now: u64, who: &str, waiting: BTreeMap<String, Vec<String>>) {
        for (one, paths) in waiting {
            if self
                .agent(&one)
                .is_some_and(|agent| agent.mood != Mood::Gone)
            {
                let text = format!("Free now: {}. Read before you edit.", paths.join(", "));
                self.say(now, None, who, Some(&one), false, &text);
            }
        }
    }

    fn known_task(&self, number: u32) -> Result<Task, String> {
        self.task(number)
            .cloned()
            .ok_or_else(|| format!("There is no task {number}"))
    }

    /// A task that the agent has. A person may decide about any.
    fn held(&self, number: u32, agent: Option<&str>) -> Result<Task, String> {
        let task = self.known_task(number)?;
        if let Some(id) = agent
            && task.agent.as_deref() != Some(id)
        {
            return Err(format!("Task {number} is not yours. Nothing was changed."));
        }
        Ok(task)
    }

    fn keep(&mut self, now: u64, mut task: Task) {
        task.changed = now;
        let extra = task.notes.len().saturating_sub(30);
        task.notes.drain(..extra);
        self.set(task_key(task.number), Entry::Task(task));
    }

    /// Who else works on the same files.
    fn overlapping(&self, paths: &[String], me: Option<&str>, task: Option<u32>) -> Vec<String> {
        let mut found = Vec::new();
        for claim in self.claims() {
            if Some(claim.agent.as_str()) != me
                && let Some(path) = common(paths, &claim.paths)
            {
                found.push(format!("{} works on {path}: {}", claim.agent, claim.why));
            }
        }
        for other in self.tasks() {
            if Some(other.number) != task
                && other.stage == Stage::Taken
                && other.agent.as_deref() != me
                && let Some(path) = common(paths, &other.paths)
            {
                found.push(format!(
                    "Task {} of {} is about {path} too: {}",
                    other.number,
                    other.agent.as_deref().unwrap_or("someone"),
                    other.title
                ));
            }
        }
        found
    }

    fn tell_overlapping(&mut self, now: u64, paths: &[String], me: &str, who: &str, what: &str) {
        let mut others: Vec<(String, String)> = self
            .claims()
            .filter(|claim| claim.agent != me)
            .filter_map(|claim| Some((claim.agent.clone(), common(paths, &claim.paths)?)))
            .collect();
        others.extend(
            self.tasks()
                .filter(|task| task.stage == Stage::Taken)
                .filter_map(|task| {
                    let agent = task.agent.clone().filter(|agent| agent != me)?;
                    Some((agent, common(paths, &task.paths)?))
                }),
        );
        others.sort();
        others.dedup_by(|a, b| a.0 == b.0);
        for (agent, path) in others {
            let text = format!("I also work on {path} now: {what}");
            self.say(now, Some(me), who, Some(&agent), false, &text);
        }
    }
}

/// Some systems do not tell capitals apart, so nobody may rely on them.
fn hold_key(path: &str) -> String {
    format!("hold/{}", path.to_lowercase())
}

fn task_key(number: u32) -> String {
    format!("task/{number:08}")
}

pub fn stage_words(stage: Stage) -> &'static str {
    match stage {
        Stage::Open => "free",
        Stage::Taken => "taken",
        Stage::Review => "waiting for review",
        Stage::Done => "done",
        Stage::Dropped => "dropped",
    }
}

#[cfg(test)]
mod tests {
    use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};

    use super::*;

    fn sender(device: u32, may_edit: bool) -> Sender {
        Sender {
            device: device.to_string(),
            login: format!("{device}@example.com"),
            name: format!("Person {device}"),
            may_edit,
        }
    }

    fn here(board: &mut Board, now: u64, device: u32, id: &str) {
        let act = Act::Here {
            name: id.to_owned(),
            is_own: false,
            mood: Mood::Working,
            doing: String::new(),
            spot: None,
        };
        board
            .act(now, &sender(device, true), Some(id), act)
            .unwrap();
    }

    fn create(board: &mut Board, title: &str, paths: &[&str], after: &[u32]) -> u32 {
        let act = Act::Create {
            title: title.to_owned(),
            detail: String::new(),
            paths: paths.iter().map(|path| (*path).to_owned()).collect(),
            after: after.to_vec(),
        };
        let answer = board.act(0, &sender(1, true), None, act).unwrap();
        answer.task.unwrap()
    }

    #[test]
    fn a_task_goes_to_the_first_who_asks() {
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        here(&mut board, 0, 2, "b");
        let task = create(&mut board, "One", &[], &[]);
        let next = create(&mut board, "Two", &[], &[task]);
        let take = |board: &mut Board, device, id, task| {
            board.act(1, &sender(device, true), Some(id), Act::Take { task })
        };
        assert!(
            take(&mut board, 2, "b", next)
                .unwrap_err()
                .contains("waits")
        );
        assert!(take(&mut board, 1, "a", task).is_ok());
        assert!(
            take(&mut board, 2, "b", task)
                .unwrap_err()
                .contains("not free")
        );
        // Nobody finishes what someone else has.
        let finish = Act::Finish {
            task,
            text: "done".to_owned(),
            needs_review: false,
        };
        assert!(
            board
                .act(1, &sender(2, true), Some("b"), finish.clone())
                .is_err()
        );
        board.act(1, &sender(1, true), Some("a"), finish).unwrap();
        assert!(take(&mut board, 2, "b", next).is_ok());
    }

    #[test]
    fn nobody_speaks_for_an_agent_of_someone_else() {
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        let say = Act::Say {
            to: None,
            is_note: false,
            text: "hi".to_owned(),
        };
        assert!(
            board
                .act(1, &sender(2, true), Some("a"), say.clone())
                .is_err()
        );
        assert!(board.act(1, &sender(1, true), Some("nobody"), say).is_err());
        let reader = sender(3, false);
        let act = Act::Create {
            title: "No".to_owned(),
            detail: String::new(),
            paths: Vec::new(),
            after: Vec::new(),
        };
        assert!(board.act(1, &reader, None, act).is_err());
    }

    #[test]
    fn agents_judge_nothing_and_people_only_the_work_of_their_own() {
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        here(&mut board, 0, 2, "b");
        let hand = Act::Hand {
            id: "w".to_owned(),
            task: None,
            intent: "Add x".to_owned(),
            paths: vec!["a.rs".to_owned()],
        };
        board
            .act(1, &sender(1, true), Some("a"), hand.clone())
            .unwrap();
        assert!(board.act(1, &sender(2, true), Some("b"), hand).is_err());
        let judge = Act::Judge {
            id: "w".to_owned(),
            verdict: Verdict::Accepted,
        };
        assert!(
            board
                .act(1, &sender(1, true), Some("a"), judge.clone())
                .is_err()
        );
        assert!(board.act(1, &sender(2, true), None, judge.clone()).is_err());
        assert!(board.act(1, &sender(1, true), None, judge).is_ok());
    }

    #[test]
    fn claims_keep_others_away_and_overlaps_are_told() {
        assert!(overlap("src/a.rs", "src"));
        assert!(overlap("src", "SRC/a.rs"));
        assert!(overlap("", "x"));
        assert!(!overlap("src2/a.rs", "src"));
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        here(&mut board, 0, 2, "b");
        let claim = |paths: &[&str], is_shared| Act::Claim {
            paths: paths.iter().map(|path| (*path).to_owned()).collect(),
            why: "login".to_owned(),
            is_shared,
        };
        board
            .act(1, &sender(1, true), Some("a"), claim(&["src/**"], false))
            .unwrap();
        let refused = board
            .act(1, &sender(2, true), Some("b"), claim(&["src/x.rs"], false))
            .unwrap_err();
        assert!(refused.contains("a works on src"), "{refused}");
        let shared = board
            .act(1, &sender(2, true), Some("b"), claim(&["src/x.rs"], true))
            .unwrap();
        assert_eq!(shared.warnings.len(), 1);
        assert!(
            board
                .messages()
                .any(|message| message.to.as_deref() == Some("a"))
        );
        let outside = claim(&["../x"], false);
        assert!(board.act(1, &sender(1, true), Some("a"), outside).is_err());
    }

    #[test]
    fn what_a_lost_agent_held_is_free_again() {
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        let task = create(&mut board, "One", &["src"], &[]);
        board
            .act(1, &sender(1, true), Some("a"), Act::Take { task })
            .unwrap();
        let claim = Act::Claim {
            paths: vec!["src".to_owned()],
            why: String::new(),
            is_shared: false,
        };
        board.act(1, &sender(1, true), Some("a"), claim).unwrap();
        board.tick(GONE_AFTER);
        assert_eq!(board.task(task).unwrap().stage, Stage::Taken);
        board.tick(GONE_AFTER + 2);
        assert_eq!(board.task(task).unwrap().stage, Stage::Open);
        assert_eq!(board.claims().count(), 0);
        here(&mut board, GONE_AFTER + 3, 1, "a");
        assert_eq!(board.agent("a").unwrap().mood, Mood::Working);
    }

    #[test]
    fn a_dismissed_agent_is_gone_for_everyone_and_its_task_is_free() {
        let mut board = Board::default();
        here(&mut board, 0, 1, "a");
        let task = create(&mut board, "One", &["src"], &[]);
        board
            .act(1, &sender(1, true), Some("a"), Act::Take { task })
            .unwrap();
        // Nobody dismisses the agent of someone else.
        assert!(
            board
                .act(2, &sender(2, true), Some("a"), Act::Dismiss)
                .is_err()
        );
        board
            .act(2, &sender(1, true), Some("a"), Act::Dismiss)
            .unwrap();
        assert_eq!(board.agents().count(), 0);
        assert_eq!(board.task(task).unwrap().stage, Stage::Open);
    }

    /// Several devices do things at random; whoever follows by small steps, with some lost on the
    /// way, has the same board as the one who decides, and no task ever has two agents.
    #[test]
    fn copies_of_the_board_are_the_same() {
        for seed in 0..200 {
            let mut random = StdRng::seed_from_u64(seed);
            let mut board = Board::default();
            let mut copies = vec![Board::default(); 3];
            let ids = ["a", "b", "c", "d"];
            for (at, id) in ids.iter().enumerate() {
                here(&mut board, 0, at as u32 % 3, id);
            }
            let mut holders: BTreeMap<u32, String> = BTreeMap::new();
            for step in 1..120_u64 {
                let now = step * 3000;
                let at = random.gen_range(0..ids.len());
                let sender = sender(at as u32 % 3, true);
                let task = random.gen_range(1..8);
                let act = match random.gen_range(0..9) {
                    0 | 1 => Act::Create {
                        title: format!("T{step}"),
                        detail: String::new(),
                        paths: vec![
                            ["src", "src/a", "docs"]
                                .choose(&mut random)
                                .unwrap()
                                .to_string(),
                        ],
                        after: Vec::new(),
                    },
                    2 | 3 => Act::Take { task },
                    4 => Act::Release {
                        task,
                        text: String::new(),
                    },
                    5 => Act::Pass {
                        task,
                        to: ids.choose(&mut random).unwrap().to_string(),
                        text: String::new(),
                    },
                    6 => Act::Claim {
                        paths: vec!["src".to_owned()],
                        why: String::new(),
                        is_shared: random.gen_bool(0.5),
                    },
                    7 => Act::Leave,
                    _ => Act::Here {
                        name: ids[at].to_owned(),
                        is_own: true,
                        mood: Mood::Waiting,
                        doing: format!("{step}"),
                        spot: None,
                    },
                };
                let before = holders.get(&task).cloned();
                let taking = matches!(act, Act::Take { .. });
                let result = board.act(now, &sender, Some(ids[at]), act);
                if taking && result.is_ok() {
                    assert!(
                        before.is_none() || before.as_deref() == Some(ids[at]),
                        "seed {seed}"
                    );
                }
                board.tick(now);
                holders = board
                    .tasks()
                    .filter_map(|task| Some((task.number, task.agent.clone()?)))
                    .collect();
                for copy in &mut copies {
                    if random.gen_bool(0.3) {
                        // As if a message was lost: the next one does not fit.
                        continue;
                    }
                    let known = random.gen_bool(0.9).then(|| copy.version());
                    assert!(copy.follow(board.since(known)), "seed {seed}");
                }
            }
            for copy in &mut copies {
                if copy.version() != board.version() {
                    let skipped = Delta {
                        from: Some(copy.version() + 1),
                        ..Delta::default()
                    };
                    assert!(!copy.follow(skipped));
                }
                copy.follow(board.since(Some(copy.version())));
                assert_eq!(copy.entries, board.entries, "seed {seed}");
            }
        }
    }
}
