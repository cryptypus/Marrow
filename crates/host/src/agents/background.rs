//! Tasks that wait: for their turn, for a time, or for a commit. When it has come, a team does
//! them in its own copy, one task after the other, and the result waits for the user.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};

use super::{
    talk::Limits,
    team::Step,
    workshop::{Workshop, load, now, save},
};
use crate::{Error, Result, live::net::lock};

const MOST: usize = 50;
/// A mistake in a number should not cost a fortune.
const SHORTEST_MINUTES: u64 = 15;
const MINUTE: u64 = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub enum When {
    /// As soon as nothing else is being done.
    Next,
    At {
        at: u64,
    },
    Every {
        minutes: u64,
    },
    /// After each commit in the repository of the project.
    Commit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub goal: String,
    pub steps: Vec<Step>,
    pub limits: Limits,
    pub when: When,
    pub is_on: bool,
    /// When it was begun last, or made.
    pub last: u64,
    /// The commit that was there then.
    pub seen: Option<String>,
    /// What became of it last.
    pub run: Option<String>,
    pub problem: Option<String>,
}

/// What the user asks for. No agent can.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "do")]
pub enum JobAct {
    Add {
        goal: String,
        steps: Vec<Step>,
        limits: Limits,
        when: When,
    },
    Turn {
        id: u64,
        #[serde(rename = "isOn")]
        is_on: bool,
    },
    Delete {
        id: u64,
    },
}

#[derive(Default)]
pub struct Jobs {
    known: Mutex<Option<Vec<Job>>>,
}

impl Job {
    fn is_due(&self, now: u64, commit: Option<&str>) -> bool {
        self.is_on
            && match self.when {
                When::Next => true,
                When::At { at } => now >= at,
                // One that was missed while Marrow was closed is done once, not many times.
                When::Every { minutes } => {
                    now.saturating_sub(self.last)
                        >= minutes.max(SHORTEST_MINUTES).saturating_mul(MINUTE)
                }
                When::Commit => commit.is_some() && commit != self.seen.as_deref(),
            }
    }

    fn is_repeated(&self) -> bool {
        matches!(self.when, When::Every { .. } | When::Commit)
    }
}

fn git_folder(root: &Path) -> Option<PathBuf> {
    let place = root
        .ancestors()
        .map(|folder| folder.join(".git"))
        .find(|place| place.exists())?;
    if place.is_dir() {
        return Some(place);
    }
    // In a worktree it is a file that says where to look.
    let text = fs::read_to_string(&place).ok()?;
    let folder = text.trim().strip_prefix("gitdir: ")?;
    Some(place.parent()?.join(folder))
}

/// The last commit made here. Switching branches and pulling make none.
fn last_commit(root: &Path) -> Option<String> {
    let log = fs::read_to_string(git_folder(root)?.join("logs/HEAD")).ok()?;
    let line = log.lines().rev().find(|line| {
        line.split_once('\t')
            .is_some_and(|(_, what)| what.starts_with("commit"))
    })?;
    line.split(' ').nth(1).map(str::to_owned)
}

impl Workshop {
    fn with_jobs<T>(&self, work: impl FnOnce(&mut Vec<Job>) -> T) -> T {
        let mut known = lock(&self.jobs.known);
        work(known.get_or_insert_with(|| load(&self.dir.join("jobs.json"))))
    }

    pub fn jobs(&self) -> Vec<Job> {
        self.with_jobs(|jobs| jobs.clone())
    }

    fn change_jobs(&self, change: impl FnOnce(&mut Vec<Job>) -> Result<()>) -> Result<()> {
        self.with_jobs(|jobs| {
            let mut next = jobs.clone();
            change(&mut next)?;
            save(&self.dir.join("jobs.json"), &next)?;
            *jobs = next;
            Result::Ok(())
        })?;
        self.changed();
        Ok(())
    }

    pub fn act_on_jobs(&self, act: JobAct) -> Result<()> {
        let commit = last_commit(&self.root);
        self.change_jobs(|jobs| {
            match act {
                JobAct::Add {
                    goal,
                    steps,
                    limits,
                    when,
                } => {
                    if goal.trim().is_empty() {
                        return Err(Error::unknown("Say what should be done"));
                    }
                    if jobs.len() >= MOST {
                        return Err(Error::unknown(format!("{MOST} tasks wait already")));
                    }
                    if matches!(when, When::Every { minutes } if minutes < SHORTEST_MINUTES) {
                        return Err(Error::unknown(format!(
                            "At the most every {SHORTEST_MINUTES} minutes"
                        )));
                    }
                    jobs.push(Job {
                        id: jobs.iter().map(|job| job.id).max().unwrap_or(0) + 1,
                        goal: goal.trim().to_owned(),
                        steps,
                        limits,
                        when,
                        is_on: true,
                        last: now(),
                        seen: commit,
                        run: None,
                        problem: None,
                    });
                }
                JobAct::Turn { id, is_on } => {
                    let job = jobs
                        .iter_mut()
                        .find(|job| job.id == id)
                        .ok_or_else(|| Error::unknown("This task is not there any more"))?;
                    job.is_on = is_on;
                    // What happened while it was off is not made up for.
                    job.last = now();
                    job.seen = commit;
                    job.problem = None;
                }
                JobAct::Delete { id } => jobs.retain(|job| job.id != id),
            }
            Ok(())
        })
    }

    /// Whether what came out of it last has not been looked at.
    fn still_waits(&self, job: &Job) -> bool {
        let Some(id) = &job.run else { return false };
        let work = self
            .runs()
            .into_iter()
            .find(|run| run.id == *id)
            .and_then(|run| run.work);
        work.is_some_and(|work| self.is_open(&work))
    }

    /// Begins the next task whose time has come. Called now and again.
    pub(super) fn tend_jobs(self: &Arc<Self>, now: u64) {
        if self.is_closed() || !self.is_equipped() || self.team_is_at_work() {
            return;
        }
        let jobs = self.jobs();
        if jobs.is_empty() {
            return;
        }
        let commit = last_commit(&self.root);
        // One that repeats does not pile up results that nobody reads.
        let Some(job) = jobs
            .into_iter()
            .find(|job| job.is_due(now, commit.as_deref()) && !self.still_waits(job))
        else {
            return;
        };
        // Noted first: if that fails, it must not begin again every few seconds.
        let noted = self.change_jobs(|jobs| {
            if job.is_repeated() {
                for one in jobs.iter_mut().filter(|one| one.id == job.id) {
                    one.last = now;
                    one.seen.clone_from(&commit);
                }
            } else {
                jobs.retain(|one| one.id != job.id);
            }
            Ok(())
        });
        if noted.is_err() {
            return;
        }
        let started = self.start_team(&job.goal, job.steps.clone(), job.limits);
        self.change_jobs(|jobs| {
            match started {
                Ok(run) => {
                    for one in jobs.iter_mut().filter(|one| one.id == job.id) {
                        one.run = Some(run.clone());
                    }
                }
                Err(error) => {
                    jobs.retain(|one| one.id != job.id);
                    jobs.push(Job {
                        is_on: false,
                        problem: Some(error.message),
                        ..job
                    });
                }
            }
            Ok(())
        })
        .ok();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(when: When) -> Job {
        Job {
            id: 1,
            goal: "Go".to_owned(),
            steps: Vec::new(),
            limits: Limits::default(),
            when,
            is_on: true,
            last: 0,
            seen: Some("a".to_owned()),
            run: None,
            problem: None,
        }
    }

    #[test]
    fn a_task_waits_for_its_time_or_a_commit() {
        assert!(job(When::Next).is_due(0, None));
        assert!(!job(When::At { at: 5 }).is_due(4, None));
        assert!(job(When::At { at: 5 }).is_due(5, None));
        // Never more often than is sensible, even if the file says so.
        let often = job(When::Every { minutes: 1 });
        assert!(!often.is_due(14 * MINUTE, None));
        assert!(often.is_due(15 * MINUTE, None));
        let commit = job(When::Commit);
        assert!(!commit.is_due(0, Some("a")) && !commit.is_due(0, None));
        assert!(commit.is_due(0, Some("b")));
        let off = Job {
            is_on: false,
            ..job(When::Next)
        };
        assert!(!off.is_due(0, None));
    }

    #[test]
    fn only_a_commit_counts_and_not_a_switch() {
        let dir = tempfile::tempdir().unwrap();
        let inner = dir.path().join("inner");
        fs::create_dir_all(&inner).unwrap();
        assert_eq!(last_commit(&inner), None);
        fs::create_dir_all(dir.path().join(".git/logs")).unwrap();
        let log = "0 aaa A <a> 1 +0\tcommit (initial): One\naaa bbb A <a> 2 +0\tcheckout: moving\n";
        fs::write(dir.path().join(".git/logs/HEAD"), log).unwrap();
        assert_eq!(last_commit(&inner).as_deref(), Some("aaa"));
    }
}
