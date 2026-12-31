//! Running a program to the end and reading what it said. Git goes through here.

use std::{
    collections::HashMap,
    io::Write,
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
    let output = child.wait_with_output()?;
    if let Some(writing) = writing {
        writing.join().ok();
    }
    Ok(Output {
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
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
}
