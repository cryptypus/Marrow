//! Running one command line for an agent: with a time limit, an end that can be forced, and only
//! as much of the output as is of use.

use std::{
    io::Read,
    path::Path,
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use crate::{
    Error, Result,
    live::net::lock,
    platform::{
        self,
        family::{Families, Family},
    },
};

/// Kept from the start and from the end.
const HEAD: usize = 6_000;
const TAIL: usize = 14_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub command: String,
    /// Nothing if it was stopped.
    pub code: Option<i32>,
    pub output: String,
    pub millis: u64,
    pub is_timed_out: bool,
}

#[derive(Default)]
struct Kept {
    head: Vec<u8>,
    tail: Vec<u8>,
    dropped: usize,
}

impl Kept {
    fn add(&mut self, mut bytes: &[u8]) {
        if self.head.len() < HEAD {
            let fits = bytes.len().min(HEAD - self.head.len());
            self.head.extend_from_slice(&bytes[..fits]);
            bytes = &bytes[fits..];
        }
        self.tail.extend_from_slice(bytes);
        if self.tail.len() > TAIL * 2 {
            let extra = self.tail.len() - TAIL;
            self.tail.drain(..extra);
            self.dropped += extra;
        }
    }

    fn text(&self) -> String {
        let mut dropped = self.dropped;
        let mut tail = &self.tail[..];
        if tail.len() > TAIL {
            dropped += tail.len() - TAIL;
            tail = &tail[tail.len() - TAIL..];
        }
        let head = String::from_utf8_lossy(&self.head);
        let tail = String::from_utf8_lossy(tail);
        let whole = if dropped > 0 {
            format!("{head}\n… {dropped} bytes left out …\n{tail}")
        } else {
            format!("{head}{tail}")
        };
        plain(&whole)
    }
}

/// Without colours and other signs meant for a terminal.
fn plain(text: &str) -> String {
    let mut clean = String::with_capacity(text.len());
    let mut letters = text.chars().peekable();
    while let Some(letter) = letters.next() {
        match letter {
            '\u{1b}' => match letters.next() {
                Some('[') => {
                    while letters
                        .next()
                        .is_some_and(|letter| !('@'..='~').contains(&letter))
                    {}
                }
                Some(']') => {
                    while letters
                        .next()
                        .is_some_and(|letter| !matches!(letter, '\u{7}' | '\u{1b}'))
                    {
                    }
                }
                _ => {}
            },
            '\r' => {}
            letter if letter.is_control() && !matches!(letter, '\n' | '\t') => {}
            letter => clean.push(letter),
        }
    }
    clean
}

/// What it leaves running in the background, such as a web server, stays in `families`.
pub fn run(
    command: &str,
    folder: &Path,
    limit: Duration,
    stop: &AtomicBool,
    families: &Families,
    printed: impl Fn(&str) + Send + Sync + 'static,
) -> Result<Outcome> {
    let began = Instant::now();
    let mut program = platform::shell_command(command)?;
    program
        .current_dir(folder)
        // So that nothing waits for someone who is not there.
        .env("CI", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = program.spawn()?;
    let family = families.add(Family::of(&child));
    let kept = Arc::new(Mutex::new(Kept::default()));
    let printed = Arc::new(printed);
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|pipe| Box::new(pipe) as _),
        child.stderr.take().map(|pipe| Box::new(pipe) as _),
    ];
    let open = Arc::new(());
    for mut pipe in pipes.into_iter().flatten() {
        let (kept, printed, open) = (Arc::clone(&kept), Arc::clone(&printed), Arc::clone(&open));
        thread::spawn(move || {
            let mut bytes = [0; 8192];
            while let Ok(count) = pipe.read(&mut bytes)
                && count > 0
            {
                lock(&kept).add(&bytes[..count]);
                printed(&plain(&String::from_utf8_lossy(&bytes[..count])));
            }
            drop(open);
        });
    }
    let (status, is_timed_out) = loop {
        let is_stopped = stop.load(Ordering::Acquire);
        let is_timed_out = !is_stopped && began.elapsed() > limit;
        if is_timed_out || is_stopped {
            family.end();
            child.kill().ok();
            child.wait().ok();
            break (None, is_timed_out);
        }
        if let Some(status) = child.try_wait()? {
            break ((!stop.load(Ordering::Acquire)).then_some(status), false);
        }
        thread::sleep(Duration::from_millis(if began.elapsed().as_secs() < 2 {
            10
        } else {
            50
        }));
    };
    // The last output may still be on its way. Something left running in the background could keep
    // the pipe open for ever, so not for long.
    let ended = Instant::now();
    let drain = if stop.load(Ordering::Acquire) {
        Duration::from_millis(50)
    } else {
        Duration::from_secs(1)
    };
    while Arc::strong_count(&open) > 1 && ended.elapsed() < drain {
        thread::sleep(Duration::from_millis(5));
    }
    let output = lock(&kept).text();
    Ok(Outcome {
        command: command.to_owned(),
        code: status.and_then(|status| status.code()),
        output,
        millis: u64::try_from(began.elapsed().as_millis()).map_err(Error::unknown)?,
        is_timed_out,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_runs_in_its_folder_and_ends_in_time() {
        let dir = tempfile::tempdir().unwrap();
        let go = AtomicBool::new(false);
        let all = Families::default();
        let run = |line: &str, seconds| {
            super::run(
                line,
                dir.path(),
                Duration::from_secs(seconds),
                &go,
                &all,
                |_| {},
            )
            .unwrap()
        };
        let made = run("echo hello> a.txt && echo said", 20);
        assert_eq!(made.code, Some(0), "{made:?}");
        assert!(made.output.contains("said"));
        assert!(dir.path().join("a.txt").is_file());
        assert_ne!(run("no-such-program-here", 20).code, Some(0));
        let sleep = if cfg!(windows) {
            "ping -n 30 127.0.0.1"
        } else {
            "sleep 30"
        };
        let began = Instant::now();
        let slow = run(sleep, 1);
        assert!(slow.is_timed_out && slow.code.is_none());
        assert!(began.elapsed() < Duration::from_secs(8));
        go.store(true, Ordering::Relaxed);
        assert!(!run(sleep, 20).is_timed_out);
    }

    #[test]
    fn a_server_left_in_the_background_stays_until_the_agent_goes() {
        let site = platform::family::tests::Site::new();
        let (go, all) = (AtomicBool::new(false), Families::default());
        let limit = Duration::from_secs(20);
        run("node start.js", site.dir.path(), limit, &go, &all, |_| {}).unwrap();
        site.wait();
        all.close();
        assert!(!site.answers());
    }

    #[test]
    fn long_output_keeps_its_ends() {
        let mut kept = Kept::default();
        kept.add(b"\x1b[31mstart\x1b[0m\r\n");
        for _ in 0..20_000 {
            kept.add(b"middle\n");
        }
        kept.add(b"end\n");
        let text = kept.text();
        assert!(text.starts_with("start\n") && text.ends_with("end\n"));
        assert!(text.contains("bytes left out") && text.len() < HEAD + TAIL + 200);
    }
}
