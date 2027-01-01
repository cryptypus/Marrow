//! Agents with roles that work through one task together. A planner cuts it up, builders work side
//! by side, a tester and a reviewer look at what came out, and a person gets one result.
//!
//! The team has a seat of its own, whose copy gathers what its members hand over. Members read
//! from there, so each begins from what the others finished. Nothing reaches the project before
//! the person has accepted it.

use std::{
    fmt::Write as _,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    merge,
    models::{Model, Offered},
    talk::Limits,
    workshop::{Mode, Project, Seat, Usage, Workshop, load, now, save},
};
use crate::{
    Error, Result,
    live::{net::lock, text},
};

/// Never more at the same time.
const MOST_BUILDERS: usize = 3;
const MOST_PARTS: usize = 12;
/// How often what was found is mended before a person has to look.
const MOST_ROUNDS: usize = 2;
const KEPT_RUNS: usize = 30;
const LONGEST_DIFF: usize = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Job {
    Plan,
    Build,
    Test,
    Review,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Role {
    pub name: String,
    pub instructions: String,
    pub model: Model,
    /// The most it may do. What the owner allows Marrow's agents is the limit all the same.
    pub mode: Mode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub job: Job,
    pub role: Role,
}

/// What a talk with a role carries along.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub role: Role,
    pub job: Job,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Planning,
    Building,
    Testing,
    Reviewing,
    /// Its result waits for the person.
    Done,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    pub title: String,
    pub detail: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub is_done: bool,
    #[serde(default)]
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub path: String,
    #[serde(default)]
    pub line: u32,
    pub text: String,
    /// To be mended before a person gets the result.
    #[serde(default, alias = "is_serious")]
    pub is_serious: bool,
}

/// How a run is, for the window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub goal: String,
    pub stage: Stage,
    pub pieces: Vec<Piece>,
    pub findings: Vec<Finding>,
    /// What the tester said last, and whether it was content.
    pub tested: Option<(bool, String)>,
    pub usage: Usage,
    pub began: u64,
    pub ended: Option<u64>,
    pub problem: Option<String>,
    /// The result, to be reviewed.
    pub work: Option<String>,
}

pub struct Team {
    steps: Vec<Step>,
    limits: Limits,
    pub(super) seat: Arc<Seat>,
    run: Mutex<Run>,
    talks: Mutex<Vec<String>>,
    stop: AtomicBool,
}

#[derive(Default)]
pub struct Teams {
    pub(super) running: Mutex<Vec<Arc<Team>>>,
    kept: Mutex<Option<Vec<Run>>>,
}

/// The one tool with which a role says what came out. Only it has it.
pub fn report_tool(job: Job) -> Option<Offered> {
    let (name, about, schema) = match job {
        Job::Plan => (
            "plan",
            "Hands in the plan. Each part is done by one agent, side by side with the others, so no two parts may change the same file. Fewer parts are better: one is fine.",
            json!({
                "parts": { "type": "array", "items": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string" },
                        "detail": { "type": "string", "description": "All that the agent has to know" },
                        "paths": { "type": "array", "items": { "type": "string" }, "description": "Files it changes" }
                    },
                    "required": ["title", "detail"]
                } }
            }),
        ),
        Job::Test => (
            "verdict",
            "Hands in whether it works.",
            json!({
                "passed": { "type": "boolean" },
                "text": { "type": "string", "description": "What was run, and what fails" }
            }),
        ),
        Job::Review => (
            "report",
            "Hands in what you found. An empty list if all is well.",
            json!({
                "findings": { "type": "array", "items": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "line": { "type": "integer" },
                        "text": { "type": "string" },
                        "is_serious": { "type": "boolean", "description": "Wrong or dangerous, not a matter of taste" }
                    },
                    "required": ["path", "text", "is_serious"]
                } }
            }),
        ),
        Job::Build => return None,
    };
    let required: Vec<&String> = schema.as_object()?.keys().collect();
    let schema = json!({ "type": "object", "required": required, "properties": schema });
    Some(Offered {
        name: name.to_owned(),
        about: about.to_owned(),
        schema: schema.as_object()?.clone(),
    })
}

fn lines_of(findings: &[Finding]) -> String {
    let mut text = String::new();
    for one in findings {
        writeln!(text, "- {}:{}: {}", one.path, one.line, one.text).ok();
    }
    text
}

impl Team {
    pub fn view(&self) -> Run {
        lock(&self.run).clone()
    }

    fn is_over(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// What is left for the next talk. An error if nothing is.
    fn left(&self, began: Instant) -> Result<Limits> {
        let usage = lock(&self.run).usage;
        let minutes = began.elapsed().as_secs() / 60;
        let left = Limits {
            steps: self.limits.steps.saturating_sub(usage.steps),
            minutes: self.limits.minutes.saturating_sub(minutes),
            tokens: self
                .limits
                .tokens
                .saturating_sub(usage.input + usage.output),
        };
        for (is_out, what) in [
            (left.steps == 0, format!("{} steps", self.limits.steps)),
            (
                left.minutes == 0,
                format!("{} minutes", self.limits.minutes),
            ),
            (left.tokens == 0, format!("{} tokens", self.limits.tokens)),
        ] {
            if is_out {
                return Err(Error::unknown(format!(
                    "The team reached your limit of {what}"
                )));
            }
        }
        Ok(left)
    }
}

impl Workshop {
    pub fn runs(&self) -> Vec<Run> {
        let mut all: Vec<Run> = lock(&self.teams.running)
            .iter()
            .map(|team| team.view())
            .collect();
        let mut kept = lock(&self.teams.kept);
        let kept = kept.get_or_insert_with(|| {
            let mut runs: Vec<Run> = load(&self.dir.join("runs.json"));
            for run in runs.iter_mut().filter(|run| run.ended.is_none()) {
                run.stage = Stage::Stopped;
                run.ended = Some(run.began);
                run.problem = Some("Marrow was closed before the team was done.".to_owned());
            }
            runs
        });
        all.extend(
            kept.iter()
                .filter(|run| !all.iter().any(|one| one.id == run.id))
                .cloned()
                .collect::<Vec<_>>(),
        );
        all.sort_by_key(|run| std::cmp::Reverse(run.began));
        all.truncate(KEPT_RUNS);
        all
    }

    fn keep_runs(&self) {
        save(&self.dir.join("runs.json"), &self.runs()).ok();
        self.changed();
    }

    fn update(&self, team: &Team, change: impl FnOnce(&mut Run)) {
        change(&mut lock(&team.run));
        self.keep_runs();
    }

    /// Begins a task with a team. Gives back which run it is.
    pub fn start_team(
        self: &Arc<Self>,
        goal: &str,
        steps: Vec<Step>,
        limits: Limits,
    ) -> Result<String> {
        if goal.trim().is_empty() {
            return Err(Error::unknown("Say what the team should do"));
        }
        if !steps.iter().any(|step| step.job == Job::Build) {
            return Err(Error::unknown("A team needs someone who builds"));
        }
        // What was kept is read before anything new is written.
        self.runs();
        let id = format!("{:x}-{:04x}", now(), rand::random::<u16>());
        let seat = self.sit_in_team("team", "Team", None, None);
        let team = Arc::new(Team {
            steps,
            limits,
            seat,
            run: Mutex::new(Run {
                id: id.clone(),
                goal: goal.trim().to_owned(),
                stage: Stage::Planning,
                pieces: Vec::new(),
                findings: Vec::new(),
                tested: None,
                usage: Usage::default(),
                began: now(),
                ended: None,
                problem: None,
                work: None,
            }),
            talks: Mutex::default(),
            stop: AtomicBool::new(false),
        });
        lock(&self.teams.running).push(Arc::clone(&team));
        self.go(&team, None);
        Ok(id)
    }

    /// The person wants it differently.
    pub(super) fn team_goes_on(self: &Arc<Self>, seat: &str, why: &str) -> bool {
        let team = lock(&self.teams.running)
            .iter()
            .find(|team| team.seat.id == seat)
            .cloned();
        let Some(team) = team else {
            return false;
        };
        {
            let mut run = lock(&team.run);
            if run.ended.is_none() {
                return false;
            }
            run.ended = None;
        }
        self.go(&team, Some(why.to_owned()));
        true
    }

    fn go(self: &Arc<Self>, team: &Arc<Team>, why: Option<String>) {
        lock(&team.run).ended = None;
        team.stop.store(false, Ordering::Relaxed);
        self.keep_runs();
        let (workshop, team) = (Arc::clone(self), Arc::clone(team));
        thread::spawn(move || {
            let result = workshop.lead(&team, why);
            workshop.finish(&team, result);
        });
    }

    pub fn stop_team(&self, id: &str) -> Result<()> {
        let team = lock(&self.teams.running)
            .iter()
            .find(|team| lock(&team.run).id == id)
            .cloned();
        let Some(team) = team else {
            return Ok(());
        };
        self.stop_running_team(&team);
        self.stop_seat(&team.seat, "Stopped by its owner");
        Ok(())
    }

    pub(super) fn stop_team_for_seat(&self, seat_id: &str) {
        let team = lock(&self.teams.running)
            .iter()
            .find(|team| team.seat.id == seat_id)
            .cloned();
        if let Some(team) = team
            && !team.stop.swap(true, Ordering::SeqCst)
        {
            self.stop_running_team(&team);
        }
    }

    fn stop_running_team(&self, team: &Team) {
        team.stop.store(true, Ordering::SeqCst);
        let talks = lock(&team.talks).clone();
        for talk in talks {
            self.stop_talk(&talk).ok();
        }
    }

    pub(super) fn team_is_at_work(&self) -> bool {
        lock(&self.teams.running)
            .iter()
            .any(|team| lock(&team.run).ended.is_none())
    }

    pub(super) fn stop_all_teams(&self) {
        let teams = lock(&self.teams.running).clone();
        for team in teams {
            team.stop.store(true, Ordering::SeqCst);
        }
    }

    /// Whatever happened, what the team made is handed over and nothing of it is lost.
    fn finish(self: &Arc<Self>, team: &Arc<Team>, result: Result<()>) {
        let problem = result.err().map(|error| error.message);
        let run = team.view();
        let mut intent = run.goal.clone();
        for piece in &run.pieces {
            if let Some(why) = &piece.problem {
                write!(intent, "\nNot done: {} ({why})", piece.title).ok();
            }
        }
        if let Some((false, said)) = &run.tested {
            write!(intent, "\nThe tests fail: {said}").ok();
        }
        if !run.findings.is_empty() {
            write!(intent, "\nStill open:\n{}", lines_of(&run.findings)).ok();
        }
        if let Some(problem) = &problem {
            write!(intent, "\nNot finished: {problem}").ok();
        }
        let is_empty = lock(&team.seat.copy).is_empty();
        let handed = if is_empty {
            Ok(None)
        } else {
            // Its own voice has nothing to stop any more.
            lock(&team.seat.state).stopped = None;
            team.seat.stop.store(false, Ordering::Relaxed);
            self.hand_in(&team.seat, &intent)
                .map(Some)
                .map_err(Error::unknown)
        };
        let talks = std::mem::take(&mut *lock(&team.talks));
        for talk in talks {
            // One with changes that nobody has seen stays.
            self.retire(&talk);
        }
        self.update(team, |run| {
            run.ended = Some(now());
            run.problem = problem.clone();
            run.stage = match (&problem, team.is_over()) {
                (_, true) => Stage::Stopped,
                (Some(_), _) => Stage::Failed,
                (None, _) => Stage::Done,
            };
            match handed {
                Ok(work) => run.work = work,
                Err(error) => {
                    run.stage = Stage::Failed;
                    run.problem = Some(error.message);
                }
            }
        });
        if is_empty {
            self.dismiss(&team.seat.id).ok();
            lock(&self.teams.running).retain(|one| !Arc::ptr_eq(one, team));
            // It is among those that were kept from now on.
            lock(&self.teams.kept)
                .get_or_insert_default()
                .push(team.view());
        }
        self.write_log("Team", "team", &run.goal, &format!("{problem:?}"));
    }

    fn lead(self: &Arc<Self>, team: &Arc<Team>, why: Option<String>) -> Result<()> {
        let began = Instant::now();
        let step = |job: Job| team.steps.iter().find(|step| step.job == job);
        let goal = lock(&team.run).goal.clone();
        let mut pieces = match (&why, step(Job::Plan)) {
            (Some(why), _) => vec![Piece::of(
                "Change what was sent back",
                format!("The task was: {goal}\n\nThe person sent the work back and said: {why}"),
            )],
            (None, None) => vec![Piece::of(&goal, goal.clone())],
            (None, Some(step)) => self.plan(team, step, &goal, began)?,
        };
        for round in 0..=MOST_ROUNDS {
            self.update(team, |run| {
                run.stage = Stage::Building;
                run.pieces.extend(pieces.iter().cloned());
                run.findings.clear();
            });
            if let Some(step) = step(Job::Build) {
                self.build(team, step, &goal, pieces.len(), began)?;
            }
            let mut todo = String::new();
            if let Some(step) = step(Job::Test) {
                self.update(team, |run| run.stage = Stage::Testing);
                let ask = format!(
                    "The task was: {goal}\n\nIt was built. Find out whether it works: run the tests of the project and add what is missing. If you change something, submit it. Then call verdict."
                );
                let said = self.ask_role(team, step, "Test", &ask, began)?;
                let passed = said["passed"].as_bool() == Some(true);
                let text = said["text"].as_str().unwrap_or_default().to_owned();
                if !passed {
                    write!(todo, "The tester says: {text}\n\n").ok();
                }
                self.update(team, |run| run.tested = Some((passed, text)));
            }
            if let Some(step) = step(Job::Review) {
                self.update(team, |run| run.stage = Stage::Reviewing);
                let ask = format!(
                    "The task was: {goal}\n\nReview what was changed. You can read every file as it would be. Then call report.\n\n{}",
                    self.difference(&team.seat)?
                );
                let said = self.ask_role(team, step, "Review", &ask, began)?;
                let findings: Vec<Finding> = serde_json::from_value(said["findings"].clone())
                    .map_err(|error| {
                        // Not the same as a review that found nothing.
                        Error::unknown(format!("The review cannot be read: {error}"))
                    })?;
                let serious: Vec<Finding> = findings
                    .iter()
                    .filter(|one| one.is_serious)
                    .cloned()
                    .collect();
                if !serious.is_empty() {
                    write!(todo, "The reviewer found:\n{}", lines_of(&serious)).ok();
                }
                self.update(team, |run| run.findings = findings);
            }
            if todo.is_empty() || round == MOST_ROUNDS {
                break;
            }
            pieces = vec![Piece::of(
                "Mend what was found",
                format!(
                    "The task was: {goal}\n\n{todo}\nMend the causes. Do not hide an error and do not weaken a test."
                ),
            )];
        }
        Ok(())
    }

    fn plan(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        goal: &str,
        began: Instant,
    ) -> Result<Vec<Piece>> {
        let ask = format!(
            "Plan this task for a team. Look at the project first. Then call plan.\n\nThe task: {goal}"
        );
        let said = self.ask_role(team, step, "Plan", &ask, began)?;
        let pieces: Vec<Piece> = serde_json::from_value(said["parts"].clone())
            .map_err(|error| Error::unknown(format!("The plan cannot be read: {error}")))?;
        let mut pieces: Vec<Piece> = pieces
            .into_iter()
            .map(|piece| Piece {
                agent: None,
                is_done: false,
                problem: None,
                ..piece
            })
            .collect();
        if pieces.is_empty() {
            return Err(Error::unknown("The plan has no parts"));
        }
        pieces.truncate(MOST_PARTS);
        Ok(pieces)
    }

    /// The last pieces of the run, a few at a time. One that fails does not end the others.
    fn build(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        goal: &str,
        count: usize,
        began: Instant,
    ) -> Result<()> {
        let first = lock(&team.run).pieces.len() - count;
        let next = Mutex::new(first..first + count);
        thread::scope(|scope| {
            for _ in 0..count.min(MOST_BUILDERS) {
                scope.spawn(|| {
                    loop {
                        let Some(at) = lock(&next).next() else { return };
                        if team.is_over() {
                            return;
                        }
                        let piece = lock(&team.run).pieces[at].clone();
                        let result = self.build_piece(team, step, goal, at, &piece, began);
                        self.update(team, |run| match result {
                            Ok(()) => run.pieces[at].is_done = true,
                            Err(error) => run.pieces[at].problem = Some(error.message),
                        });
                    }
                });
            }
        });
        if team.is_over() {
            return Err(Error::unknown("Stopped by its owner"));
        }
        let run = lock(&team.run);
        let mut failed = run.pieces[first..]
            .iter()
            .filter_map(|one| one.problem.clone());
        match failed.next() {
            // Testing half of it would only find that the other half is missing.
            Some(why) => Err(Error::unknown(why)),
            None => Ok(()),
        }
    }

    fn build_piece(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        goal: &str,
        at: usize,
        piece: &Piece,
        began: Instant,
    ) -> Result<()> {
        let mut ask = format!(
            "You are one of several agents that build this together: {goal}\n\nYour part: {}\n{}",
            piece.title, piece.detail
        );
        if !piece.paths.is_empty() {
            write!(ask, "\nIt is about: {}", piece.paths.join(", ")).ok();
        }
        ask.push_str("\n\nDo only your part, test it, and submit it.");
        let (talk, seat) = self.begin_role(team, step, &piece.title)?;
        self.update(team, |run| run.pieces[at].agent = Some(seat.id.clone()));
        let mut problem = None;
        for _ in 0..3 {
            let failed = self.say_to_role(team, step, &talk, &ask, began)?;
            let has_more = !lock(&seat.copy).is_empty();
            match (failed, has_more) {
                (None, false) => return Ok(()),
                (None, true) => {
                    problem = Some("It did not hand over its changes".to_owned());
                    "You have changes that you did not submit. Submit them when they work, or undo them."
                }
                (Some(why), _) => {
                    problem = Some(why);
                    "The connection broke off. Look at where you are with status, and go on."
                }
            }
            .clone_into(&mut ask);
        }
        Err(Error::unknown(problem.unwrap_or_default()))
    }

    /// Has a role do its job, and gives back what it handed in with its tool.
    fn ask_role(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        title: &str,
        ask: &str,
        began: Instant,
    ) -> Result<Value> {
        let (talk, seat) = self.begin_role(team, step, title)?;
        let mut ask = ask.to_owned();
        let mut problem = None;
        for _ in 0..3 {
            problem = self.say_to_role(team, step, &talk, &ask, began)?;
            let has_more = !lock(&seat.copy).is_empty();
            if let Some(said) = self.reported(&talk).filter(|_| !has_more) {
                return Ok(said);
            }
            ask = if has_more {
                "You have changes that you did not submit. Submit them or undo them, then hand in what came out.".to_owned()
            } else {
                let tool = report_tool(step.job)
                    .map(|tool| tool.name)
                    .unwrap_or_default();
                format!("Hand in what came out by calling {tool}.")
            };
        }
        Err(Error::unknown(problem.unwrap_or_else(|| {
            format!("{} did not say what came out", step.role.name)
        })))
    }

    fn begin_role(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        title: &str,
    ) -> Result<(String, Arc<Seat>)> {
        let part = Part {
            role: step.role.clone(),
            job: step.job,
        };
        let title = format!("{}: {title}", step.role.name);
        let (talk, seat) = self.begin_role_talk(part, &team.seat, &title, team.limits)?;
        lock(&team.talks).push(talk.clone());
        Ok((talk, seat))
    }

    /// Waits until its turn has ended. Gives back what went wrong, if it can be tried again.
    fn say_to_role(
        self: &Arc<Self>,
        team: &Arc<Team>,
        step: &Step,
        talk: &str,
        ask: &str,
        began: Instant,
    ) -> Result<Option<String>> {
        if team.is_over() {
            return Err(Error::unknown("Stopped by its owner"));
        }
        let limits = team.left(began)?;
        let before = self.talk(talk)?.usage;
        self.say_in_talk(talk, ask, Vec::new(), step.role.model.clone(), limits)?;
        while self.talk_is_busy(talk) {
            thread::sleep(Duration::from_millis(50));
        }
        let after = self.talk(talk)?.usage;
        self.update(team, |run| {
            run.usage.input += after.input - before.input;
            run.usage.output += after.output - before.output;
            run.usage.steps += after.steps - before.steps;
        });
        if self.talk_was_stopped(talk) {
            team.stop.store(true, Ordering::Relaxed);
        }
        if team.is_over() {
            return Err(Error::unknown("Stopped by its owner"));
        }
        // Several share one limit, so it is looked at after each as well.
        let failed = self.last_failure(talk);
        team.left(began)?;
        Ok(failed)
    }

    /// Everything the team has changed, to be read by a model.
    fn difference(&self, seat: &Seat) -> Result<String> {
        let mut shown = String::new();
        for change in lock(&seat.copy).changes()? {
            let words = |bytes: Option<&[u8]>| {
                bytes
                    .and_then(text::read)
                    .map_or_else(String::new, |(text, _)| text.to_string())
            };
            let what = match (&change.base, &change.now) {
                (None, _) => " (new)",
                (_, None) => " (deleted)",
                _ => "",
            };
            let lines = merge::describe(
                &words(change.base.as_deref()),
                &words(change.now.as_deref()),
                20_000,
            );
            write!(shown, "{}{what}\n{lines}\n\n", change.path).ok();
            if shown.len() > LONGEST_DIFF {
                shown.truncate(shown.floor_char_boundary(LONGEST_DIFF));
                shown.push_str("\n… There is more. Read the other files: ");
                shown.push_str(&lock(&seat.copy).paths().join(", "));
                break;
            }
        }
        Ok(shown)
    }

    /// Takes a member's changes into the copy of its team.
    pub(super) fn hand_to_team(
        &self,
        seat: &Seat,
        team: &Seat,
    ) -> std::result::Result<Vec<String>, String> {
        let words = |error: Error| error.message;
        let mut copy = lock(&seat.copy);
        let changes = copy.changes().map_err(words)?;
        let paths: Vec<String> = changes.iter().map(|change| change.path.clone()).collect();
        {
            let mut whole = lock(&team.copy);
            for change in &changes {
                whole
                    .write(&Project(self), &change.path, change.now.as_deref())
                    .map_err(words)?;
            }
        }
        copy.settle(&changes, &*self.source(seat)).map_err(words)?;
        drop(copy);
        // From the member to the team in one step, so that nobody comes between.
        self.give(seat, team, &paths)?;
        Ok(paths)
    }
}

impl Piece {
    fn of(title: &str, detail: String) -> Self {
        Self {
            title: title.chars().take(120).collect(),
            detail,
            paths: Vec::new(),
            agent: None,
            is_done: false,
            problem: None,
        }
    }
}
