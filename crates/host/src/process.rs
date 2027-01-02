//! Running a program to the end and reading what it said. Git goes through here.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    thread,
};

use serde::{Deserialize, Serialize};

use crate::{
    Error, ErrorCode, Result,
    platform::{
        self,
        family::{Families, Family},
    },
};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Run {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: HashMap<String, String>,
    pub input: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// A command with the user's environment and no console window.
pub fn command(program: &str) -> Result<Command> {
    let path = platform::find_program(program).ok_or_else(|| {
        Error::new(
            ErrorCode::NotFound,
            format!("{program} is not installed, or not on the PATH"),
        )
    })?;
    let mut command = Command::new(path);
    command.env_clear().envs(platform::environment());
    platform::hide_console(&mut command);
    Ok(command)
}

pub fn run(run: &Run) -> Result<Output> {
    run_among(run, None)
}

/// Cap captured stdout/stderr per invocation to prevent OOM from noisy subprocesses.
const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

fn read_bounded(mut pipe: impl Read) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buf = [0u8; 8192];
    while let Ok(n) = pipe.read(&mut buf) {
        if n == 0 {
            break;
        }
        if kept.len() < MAX_OUTPUT_BYTES {
            let take = n.min(MAX_OUTPUT_BYTES - kept.len());
            kept.extend_from_slice(&buf[..take]);
        }
    }
    kept
}

/// `families` can end it, and has what it leaves behind.
pub fn run_among(run: &Run, families: Option<&Families>) -> Result<Output> {
    let mut command = command(&run.program)?;
    command
        .args(&run.args)
        .envs(&run.env)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if !run.cwd.as_os_str().is_empty() {
        command.current_dir(&run.cwd);
    }
    command.stdin(if run.input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    let mut child = command.spawn()?;
    if let Some(families) = families {
        families.add(Family::of(&child));
    }
    // Written on its own thread: a program may fill its output before reading all its input.
    let writing = child
        .stdin
        .take()
        .zip(run.input.clone())
        .map(|(mut stdin, input)| thread::spawn(move || stdin.write_all(input.as_bytes()).ok()));
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_thread = stdout_pipe.map(|pipe| thread::spawn(move || read_bounded(pipe)));
    let err_thread = stderr_pipe.map(|pipe| thread::spawn(move || read_bounded(pipe)));
    let status = child.wait()?;
    if let Some(writing) = writing {
        writing.join().ok();
    }
    let stdout = out_thread.and_then(|t| t.join().ok()).unwrap_or_default();
    let stderr = err_thread.and_then(|t| t.join().ok()).unwrap_or_default();
    Ok(Output {
        code: status.code(),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_gets_its_input_and_its_output_comes_back() {
        let hash = Run {
            program: "git".into(),
            args: vec!["hash-object".into(), "--stdin".into()],
            input: Some("hello\n".into()),
            ..Run::default()
        };
        let output = run(&hash).unwrap();
        assert_eq!(output.code, Some(0));
        assert_eq!(
            output.stdout.trim(),
            "ce013625030ba8dba906f756967f9e9ca394464a"
        );
        let missing = Run {
            program: "no-such-program".into(),
            ..Run::default()
        };
        assert_eq!(run(&missing).unwrap_err().code, ErrorCode::NotFound);
    }

    #[test]
    fn a_program_among_families_ends_when_they_end() {
        use std::sync::Arc;

        let families = Arc::new(Families::default());
        let sleeper = Run {
            program: "node".into(),
            args: vec!["-e".into(), "setTimeout(() => {}, 20000)".into()],
            ..Run::default()
        };
        let there = Arc::clone(&families);
        let began = std::time::Instant::now();
        let running = thread::spawn(move || run_among(&sleeper, Some(&there)));
        thread::sleep(std::time::Duration::from_millis(400));
        families.end();
        let output = running.join().unwrap().unwrap();
        assert!(began.elapsed() < std::time::Duration::from_secs(10));
        assert_ne!(output.code, Some(0));
    }
}
