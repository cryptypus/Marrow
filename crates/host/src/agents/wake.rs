//! Starting programs from outside again when there is news for them. Most programs do nothing once
//! their turn is over. Some can go on with an earlier session on the command line, and if the
//! owner allowed exactly that line, Marrow runs it.
//!
//! Only a program that has gone is woken: two at once in one session would get in each other's way.

use std::{
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::Value;

use super::{
    command::{self, Outcome},
    workshop::{Seat, SeatState, Settings, Workshop},
};
use crate::{Error, Result, live::net::lock};

/// Stands for the session in a line.
const SESSION: &str = "{session}";
/// In an hour, for each agent.
const MOST: usize = 20;
const HOUR: Duration = Duration::from_secs(3600);
const LONGEST: Duration = Duration::from_secs(30 * 60);

/// What Marrow knows about waking one agent.
#[derive(Default)]
pub(super) struct Rest {
    /// What its program calls the conversation.
    session: Option<String>,
    is_waking: bool,
    woken: Vec<Instant>,
    /// The news it was woken for last, so that it is not woken for the same again.
    tried: Vec<String>,
    problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wake {
    /// What is run, word for word but for the session.
    pub line: String,
    pub is_allowed: bool,
    /// Whether the session is known, without which nothing can be run.
    pub is_known: bool,
    pub is_waking: bool,
    /// Why it did not work the last time.
    pub problem: Option<String>,
}

/// How a program goes on with a session. The words are always the same: what others wrote never
/// gets into a command.
pub fn offer(program: &str) -> Option<String> {
    let start = match program {
        "codex" => "codex exec resume",
        _ => return None,
    };
    Some(format!(
        "{start} {SESSION} \"There is news for you in Marrow. Call its tool status and go on from there.\""
    ))
}

/// Whether this program includes session metadata on MCP calls.
pub fn uses_meta(program: &str) -> bool {
    program == "codex"
}

/// The session a call belongs to, from what the program sends along with it.
pub fn session_of(program: &str, meta: &Value) -> Option<String> {
    let session = match program {
        // Its helpers have threads of their own, but share the session.
        "codex" => meta["x-codex-turn-metadata"]["session_id"]
            .as_str()
            .or_else(|| meta["threadId"].as_str()),
        _ => None,
    }?;
    is_plain(session).then(|| session.to_owned())
}

/// It becomes part of a command, so it can be nothing but a name.
fn is_plain(session: &str) -> bool {
    (1..=64).contains(&session.len())
        && !session.starts_with('-')
        && session
            .bytes()
            .all(|letter| letter.is_ascii_alphanumeric() || letter == b'-')
}

impl Rest {
    pub(super) fn view(&self, program: &str, settings: &Settings) -> Option<Wake> {
        let allowed = settings.wakes.get(program);
        Some(Wake {
            line: allowed.cloned().or_else(|| offer(program))?,
            is_allowed: allowed.is_some(),
            is_known: self.session.is_some(),
            is_waking: self.is_waking,
            problem: self.problem.clone(),
        })
    }
}

/// Why a program that ran did not do what it was woken for.
fn problem_of(result: &Result<Outcome>) -> String {
    let outcome = match result {
        Ok(outcome) => outcome,
        Err(error) => return error.message.clone(),
    };
    let what = match outcome.code {
        _ if outcome.is_timed_out => "It was ended after 30 minutes".to_owned(),
        Some(0) => "It ran, but did not ask Marrow for its news".to_owned(),
        Some(code) => format!("It ended with code {code}"),
        None => "It was ended".to_owned(),
    };
    let said = outcome.output.trim();
    let from = said.floor_char_boundary(said.len().saturating_sub(400));
    if said.is_empty() {
        what
    } else {
        format!("{what}: {}", &said[from..])
    }
}

impl Workshop {
    /// The owner allows that a program is woken, with the line that was shown, or no longer.
    pub fn allow_wake(&self, id: &str, line: Option<&str>) -> Result<()> {
        let seat = self.seat(id)?;
        if line.is_some() && line != offer(&seat.program).as_deref() {
            return Err(Error::unknown(
                "This is not what Marrow would run. Look at it again.",
            ));
        }
        self.write_log(&seat.name, "waking", line.unwrap_or("not allowed"), "");
        self.change_settings(|settings| {
            match line {
                Some(line) => settings.wakes.insert(seat.program.clone(), line.to_owned()),
                None => settings.wakes.remove(&seat.program),
            };
        })
    }

    /// The place of a session: the one it left, if it sleeps there, or else the one it has now.
    pub(super) fn return_to(&self, now: &Arc<Seat>, session: &str) -> Arc<Seat> {
        if !is_plain(session) || lock(&now.state).rest.session.as_deref() == Some(session) {
            return Arc::clone(now);
        }
        let old = lock(&self.seats)
            .values()
            .filter(|seat| seat.program == now.program && !Arc::ptr_eq(seat, now))
            .find(|seat| {
                let mut state = lock(&seat.state);
                let is_it =
                    state.connections == 0 && state.rest.session.as_deref() == Some(session);
                if is_it {
                    state.connections = 1;
                    state.left = None;
                }
                is_it
            })
            .cloned();
        if let Some(old) = old {
            self.stand_up(now);
            return old;
        }
        lock(&now.state).rest.session = Some(session.to_owned());
        Arc::clone(now)
    }

    /// Whether an agent keeps its place although its program has gone.
    pub(super) fn can_wake(seat: &Seat, state: &SeatState, settings: &Settings) -> bool {
        !seat.is_own
            && state.stopped.is_none()
            && state.rest.session.is_some()
            && settings.wakes.contains_key(&seat.program)
    }

    /// Wakes programs that have gone and have news.
    pub(super) fn wake_outside(self: &Arc<Self>) {
        let settings = self.settings();
        if settings.wakes.is_empty() {
            return;
        }
        let seats: Vec<Arc<Seat>> = lock(&self.seats).values().cloned().collect();
        for seat in seats {
            let Some(line) = settings.wakes.get(&seat.program) else {
                continue;
            };
            let news = self.unread(&seat);
            if news.is_empty() {
                continue;
            }
            let mut state = lock(&seat.state);
            if state.connections > 0
                || !state.pending.is_empty()
                || !Self::can_wake(&seat, &state, &settings)
            {
                continue;
            }
            let rest = &mut state.rest;
            rest.woken.retain(|when| when.elapsed() < HOUR);
            if rest.is_waking || rest.tried == news || rest.woken.len() >= MOST {
                continue;
            }
            let Some(session) = &rest.session else {
                continue;
            };
            let line = line.replace(SESSION, session);
            rest.woken.push(Instant::now());
            rest.is_waking = true;
            rest.tried.clone_from(&news);
            rest.problem = None;
            drop(state);
            self.changed();
            let (workshop, seat) = (Arc::clone(self), Arc::clone(&seat));
            thread::spawn(move || workshop.run_woken(&seat, &line, &news));
        }
    }

    fn run_woken(&self, seat: &Seat, line: &str, news: &[String]) {
        let result = command::run(
            line,
            &self.root,
            LONGEST,
            &seat.stop,
            &seat.families,
            |_| {},
        );
        // How it ended proves nothing: a program may have been refused every tool and still say
        // that all is well. Only that it took its news counts.
        let is_heard = !self.unread(seat).iter().any(|one| news.contains(one));
        let is_stopped = seat.stop.load(Ordering::Relaxed);
        let problem = (!is_heard && !is_stopped).then(|| problem_of(&result));
        self.write_log(
            &seat.name,
            "woken",
            line,
            problem
                .as_deref()
                .unwrap_or(if is_stopped { "stopped" } else { "done" }),
        );
        let mut state = lock(&seat.state);
        state.rest.is_waking = false;
        state.rest.problem = problem;
        drop(state);
        self.changed();
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path};

    use serde_json::json;

    use super::{super::board::Act, *};
    use crate::live::session::tests::wait;

    #[test]
    fn a_session_is_only_a_name() {
        let codex = |meta: Value| session_of("codex", &meta);
        let id = "0199a213-81c0-7800-8aa1-bbab2a035a53";
        assert_eq!(codex(json!({ "threadId": id })).as_deref(), Some(id));
        let both = json!({ "threadId": "helper", "x-codex-turn-metadata": { "session_id": id } });
        assert_eq!(codex(both).as_deref(), Some(id));
        for bad in ["", "--last", "a b", "a\"&calc", "$(x)", "%PATH%", "a\nb"] {
            assert_eq!(codex(json!({ "threadId": bad })), None, "{bad}");
        }
        assert_eq!(codex(json!({ "threadId": "a".repeat(65) })), None);
        assert_eq!(codex(Value::Null), None);
        assert_eq!(session_of("other", &json!({ "threadId": id })), None);
    }

    fn shop(dir: &Path) -> Arc<Workshop> {
        let root = dir.join("project");
        fs::create_dir_all(&root).unwrap();
        Workshop::open(&root, &dir.join("shop"))
    }

    fn say(shop: &Workshop, text: &str) {
        let act = Act::Say {
            to: None,
            is_note: false,
            text: text.to_owned(),
        };
        shop.act(None, act).unwrap();
    }

    /// Writes its session down each time it is started.
    fn allow_script(shop: &Workshop) {
        shop.change_settings(|settings| {
            settings
                .wakes
                .insert("codex".to_owned(), format!("echo {SESSION} >> woken.txt"));
        })
        .unwrap();
    }

    fn times(shop: &Workshop) -> usize {
        fs::read_to_string(shop.root.join("woken.txt"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.trim() == "abc-1")
            .count()
    }

    fn has_begun(seat: &Seat) -> bool {
        lock(&seat.state).rest.is_waking
    }

    fn wake_of(shop: &Workshop) -> Wake {
        shop.view().seats[0].wake.clone().unwrap()
    }

    #[test]
    fn only_what_was_shown_is_allowed() {
        let dir = tempfile::tempdir().unwrap();
        let shop = shop(dir.path());
        let seat = shop.sit("codex", "Codex", false);
        let shown = wake_of(&shop);
        assert!(!shown.is_allowed && !shown.is_known);
        assert!(
            shop.allow_wake(&seat.id, Some("codex something else"))
                .is_err()
        );
        assert!(!wake_of(&shop).is_allowed);
        shop.allow_wake(&seat.id, Some(&shown.line)).unwrap();
        assert!(wake_of(&shop).is_allowed);
        shop.allow_wake(&seat.id, None).unwrap();
        assert!(!wake_of(&shop).is_allowed);
        let other = shop.sit("other", "Other", false);
        assert!(shop.allow_wake(&other.id, Some(&shown.line)).is_err());
    }

    #[test]
    fn a_program_that_has_gone_is_woken_once_for_the_same_news() {
        let dir = tempfile::tempdir().unwrap();
        let shop = shop(dir.path());
        let seat = shop.sit("codex", "Codex", false);
        shop.return_to(&seat, "abc-1");
        allow_script(&shop);
        say(&shop, "first");
        shop.wake_outside();
        assert!(!has_begun(&seat), "it is still there");
        shop.stand_up(&seat);
        wait("it was woken", || {
            times(&shop) == 1 && !wake_of(&shop).is_waking
        });
        // It never asked for its news, which is no reason to try for ever.
        let problem = wake_of(&shop).problem.unwrap();
        assert!(problem.contains("did not ask"), "{problem}");
        shop.wake_outside();
        assert!(!has_begun(&seat));
        assert_eq!(times(&shop), 1);
        say(&shop, "second");
        wait("it was woken again", || times(&shop) == 2);
        // Whoever comes back finds the same place and all news.
        wait("it is done", || !wake_of(&shop).is_waking);
        let again = shop.sit("codex", "Codex", false);
        assert_ne!(again.id, seat.id);
        let again = shop.return_to(&again, "abc-1");
        assert_eq!(again.id, seat.id);
        assert_eq!(shop.view().seats.len(), 1);
        let status = shop.call(&again, "status", &json!({})).text;
        assert!(status.contains("first") && status.contains("second"));
    }

    #[test]
    fn nobody_is_woken_without_permission_or_after_being_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let shop = shop(dir.path());
        let seat = shop.sit("codex", "Codex", false);
        shop.return_to(&seat, "abc-1");
        // Otherwise its place would be gone as well.
        lock(&seat.state).recent.push_front("message".to_owned());
        shop.stand_up(&seat);
        say(&shop, "news");
        shop.wake_outside();
        assert!(!has_begun(&seat));
        shop.stop(&seat.id, "Stopped by its owner").unwrap();
        allow_script(&shop);
        shop.wake_outside();
        assert!(!has_begun(&seat));
        shop.go_on(&seat.id).unwrap();
        wait("it was woken", || times(&shop) == 1);
    }

    #[test]
    fn there_is_a_limit_for_an_hour() {
        let dir = tempfile::tempdir().unwrap();
        let shop = shop(dir.path());
        let seat = shop.sit("codex", "Codex", false);
        shop.return_to(&seat, "abc-1");
        lock(&seat.state).rest.woken = vec![Instant::now(); MOST];
        allow_script(&shop);
        shop.stand_up(&seat);
        say(&shop, "news");
        shop.wake_outside();
        assert!(!has_begun(&seat));
    }
}
