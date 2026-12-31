//! The shells a terminal can run.

use std::path::PathBuf;

use serde::Serialize;

use crate::platform::{environment, find_program};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shell {
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
    /// One of VS Code's icon names.
    pub icon: String,
}

fn shell(name: &str, path: PathBuf, args: &[&str], icon: &str) -> Shell {
    Shell {
        name: name.to_owned(),
        path: path.to_string_lossy().into_owned(),
        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        icon: icon.to_owned(),
    }
}

/// Every shell found on this computer. The first is the default: the user's own shell on macOS and
/// Linux, and the newest PowerShell on Windows, which has no such setting.
#[cfg(windows)]
pub fn all() -> Vec<Shell> {
    let mut shells = Vec::new();
    let variables = environment();
    // Its case depends on what started Marrow.
    let program_files = variables
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("ProgramFiles"))
        .map(|(_, value)| value.clone())
        .unwrap_or_default();
    let newest = find_program("pwsh")
        .or_else(|| find_program(&format!(r"{program_files}\PowerShell\7\pwsh.exe")));
    if let Some(path) = newest {
        shells.push(shell("PowerShell", path, &[], "terminal-powershell"));
    }
    if let Some(path) = find_program("powershell") {
        shells.push(shell(
            "Windows PowerShell",
            path,
            &[],
            "terminal-powershell",
        ));
    }
    if let Some(path) = find_program("cmd") {
        shells.push(shell("Command Prompt", path, &[], "terminal-cmd"));
    }
    let beside_git = find_program("git")
        // Git is in `cmd`, or in `mingw64\bin` when Marrow is started from Git Bash itself.
        .and_then(|git| {
            git.ancestors()
                .skip(2)
                .take(2)
                .map(|folder| folder.join(r"bin\bash.exe"))
                .find(|path| path.is_file())
        });
    if let Some(path) =
        beside_git.or_else(|| find_program(&format!(r"{program_files}\Git\bin\bash.exe")))
    {
        shells.push(shell(
            "Git Bash",
            path,
            &["--login", "-i"],
            "terminal-git-bash",
        ));
    }
    shells
}

#[cfg(not(windows))]
pub fn all() -> Vec<Shell> {
    let own = environment()
        .get("SHELL")
        .cloned()
        .unwrap_or_else(|| "/bin/sh".to_owned());
    let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    let listed = listed
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with('/'));
    // Terminal on macOS starts login shells, and people's settings rely on it.
    let args: &[&str] = if cfg!(target_os = "macos") {
        &["-l"]
    } else {
        &[]
    };
    let mut shells: Vec<Shell> = Vec::new();
    for path in std::iter::once(own.as_str()).chain(listed) {
        let Some(name) = path.rsplit('/').next() else {
            continue;
        };
        if shells.iter().any(|known| known.name == name) {
            continue;
        }
        if let Some(found) = find_program(path) {
            let icon = match name {
                "bash" => "terminal-bash",
                "pwsh" => "terminal-powershell",
                "tmux" => "terminal-tmux",
                _ => "terminal",
            };
            shells.push(shell(
                name,
                found,
                if name == "pwsh" { &[] } else { args },
                icon,
            ));
        }
    }
    shells
}

#[cfg(test)]
mod tests {
    /// Git for Windows always brings Bash, wherever its `git` was found.
    #[cfg(windows)]
    #[test]
    fn git_bash_is_found_beside_git() {
        let git = crate::platform::find_program("git");
        if git.is_some_and(|git| git.to_string_lossy().contains(r"\Git\")) {
            assert!(super::all().iter().any(|shell| shell.name == "Git Bash"));
        }
    }

    #[test]
    fn this_computer_has_a_shell() {
        let shells = super::all();
        assert!(!shells.is_empty());
        assert!(
            shells
                .iter()
                .all(|shell| std::path::Path::new(&shell.path).is_file())
        );
    }
}
