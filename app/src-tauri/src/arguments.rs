//! What was asked for on the command line.

use std::{
    net::IpAddr,
    path::{Path, PathBuf},
};

use serde::Serialize;

/// A file to show, and optionally where in it, counting from one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Target {
    pub path: PathBuf,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Arguments {
    pub data_dir: Option<PathBuf>,
    pub folder: Option<PathBuf>,
    pub files: Vec<Target>,
    /// For tests: a file that describes a tailnet, and which address in it is ours. Only together
    /// with a data folder of its own, so that nobody's real projects meet a pretended network.
    pub fake_tailnet: Option<(PathBuf, IpAddr)>,
}

impl Arguments {
    /// Understands `marrow [--data-dir DIR] [folder] [file[:line[:column]]]...`.
    pub fn parse(words: impl Iterator<Item = String>, current: &Path) -> Self {
        let mut found = Self::default();
        let mut words = words;
        while let Some(word) = words.next() {
            if word == "--data-dir" {
                found.data_dir = words.next().map(|dir| current.join(dir));
            } else if word == "--fake-tailnet" {
                let file = words.next().map(|file| current.join(file));
                let address = words.next().and_then(|address| address.parse().ok());
                found.fake_tailnet = file.zip(address);
            } else if !word.starts_with('-') {
                let target = target(&word, current);
                if target.path.is_dir() {
                    found.folder = Some(target.path);
                } else {
                    found.files.push(target);
                }
            }
        }
        if found.data_dir.is_none() {
            found.fake_tailnet = None;
        }
        found
    }
}

pub const HELP: &str = "\
marrow [--data-dir DIR] [folder] [file[:line[:column]]]...
marrow mcp [--as PROGRAM] [--project FOLDER] [--data-dir DIR]
marrow wait --agent ID [--project FOLDER] [--data-dir DIR]
marrow --help
marrow --version";

/// What to print instead of opening a window, if that was asked for.
pub fn answer(mut words: impl Iterator<Item = String>) -> Option<String> {
    match words.next()?.as_str() {
        "--help" | "-h" => Some(HELP.to_owned()),
        "--version" | "-v" | "-V" => Some(format!("marrow {}", env!("CARGO_PKG_VERSION"))),
        _ => None,
    }
}

/// `marrow mcp [--as PROGRAM] [--project FOLDER] [--data-dir DIR]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mcp {
    pub program: String,
    pub project: PathBuf,
    pub data_dir: Option<PathBuf>,
}

impl Mcp {
    /// Nothing if Marrow itself is wanted.
    pub fn parse(mut words: impl Iterator<Item = String>, current: &Path) -> Option<Self> {
        if words.next().as_deref() != Some("mcp") {
            return None;
        }
        let mut found = Self {
            program: String::new(),
            project: current.to_owned(),
            data_dir: None,
        };
        while let Some(word) = words.next() {
            match word.as_str() {
                "--as" => found.program = words.next().unwrap_or_default(),
                // Some programs pass on `${workspaceFolder}` as it is written.
                "--project" => {
                    if let Some(folder) = words.next().filter(|folder| !folder.contains("${")) {
                        found.project = current.join(folder);
                    }
                }
                "--data-dir" => found.data_dir = words.next().map(|dir| current.join(dir)),
                _ => {}
            }
        }
        Some(found)
    }
}

/// `marrow wait --agent ID [--project FOLDER] [--data-dir DIR]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wait {
    pub agent: String,
    pub project: PathBuf,
    pub data_dir: Option<PathBuf>,
}

impl Wait {
    /// Nothing without an agent: `wait` may be the name of a file.
    pub fn parse(mut words: impl Iterator<Item = String>, current: &Path) -> Option<Self> {
        if words.next().as_deref() != Some("wait") {
            return None;
        }
        let mut agent = None;
        let mut project = current.to_owned();
        let mut data_dir = None;
        while let Some(word) = words.next() {
            match word.as_str() {
                "--agent" => agent = words.next(),
                "--project" => project = words.next().map_or(project, |dir| current.join(dir)),
                "--data-dir" => data_dir = words.next().map(|dir| current.join(dir)),
                _ => {}
            }
        }
        Some(Self {
            agent: agent?,
            project,
            data_dir,
        })
    }
}

fn target(word: &str, current: &Path) -> Target {
    let whole = current.join(word);
    if whole.exists() {
        return Target {
            path: whole,
            line: None,
            column: None,
        };
    }
    // Take numbers off the end, but never the drive letter of `C:\file`.
    let mut numbers = Vec::new();
    let mut rest = word;
    while numbers.len() < 2
        && let Some((before, number)) = rest.rsplit_once(':')
        && let Ok(number) = number.parse()
    {
        numbers.insert(0, number);
        rest = before;
    }
    Target {
        path: current.join(rest),
        line: numbers.first().copied(),
        column: numbers.get(1).copied(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn questions_are_answered_without_a_window() {
        let ask = |words: &[&str]| answer(words.iter().map(|&word| word.into()));
        assert!(ask(&["--help"]).unwrap().contains("marrow mcp"));
        assert_eq!(
            ask(&["--version"]),
            Some(format!("marrow {}", env!("CARGO_PKG_VERSION")))
        );
        assert_eq!(ask(&[]), None);
        assert_eq!(ask(&["folder"]), None);
        assert_eq!(ask(&["--data-dir", "--help"]), None);
    }

    #[test]
    fn waiting_needs_an_agent() {
        let current = Path::new("/here");
        let parse = |words: &[&str]| Wait::parse(words.iter().map(|&word| word.into()), current);
        assert_eq!(parse(&["wait"]), None);
        assert_eq!(parse(&["mcp", "--agent", "a"]), None);
        let found = parse(&["wait", "--agent", "a-1", "--project", "sub"]).unwrap();
        assert_eq!(found.agent, "a-1");
        assert_eq!(found.project, current.join("sub"));
    }

    #[test]
    fn the_server_for_agents_is_told_apart() {
        let current = Path::new("/here");
        let parse =
            |words: &[&str]| Mcp::parse(words.iter().map(|word| (*word).to_owned()), current);
        assert_eq!(parse(&[]), None);
        assert_eq!(parse(&["folder", "mcp"]), None);
        let found = parse(&["mcp", "--as", "cursor", "--project", "${workspaceFolder}"]).unwrap();
        assert_eq!(
            (found.program.as_str(), found.project.as_path()),
            ("cursor", current)
        );
        let found = parse(&["mcp", "--project", "sub", "--data-dir", "d"]).unwrap();
        assert_eq!(found.project, current.join("sub"));
        assert_eq!(found.data_dir, Some(current.join("d")));
    }

    #[test]
    fn folders_files_and_places_are_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.rs"), "").unwrap();
        let parse = |words: &[&str]| {
            Arguments::parse(words.iter().map(|word| (*word).to_owned()), dir.path())
        };
        let at = |name: &str, line, column| Target {
            path: dir.path().join(name),
            line,
            column,
        };
        let found = parse(&[
            "--data-dir",
            "data",
            ".",
            "a.rs:12:3",
            "a.rs",
            "new.txt:4",
            "--flag",
        ]);
        assert_eq!(found.data_dir, Some(dir.path().join("data")));
        assert_eq!(found.folder, Some(dir.path().join(".")));
        assert_eq!(
            found.files,
            [
                at("a.rs", Some(12), Some(3)),
                at("a.rs", None, None),
                at("new.txt", Some(4), None)
            ]
        );
    }

    /// The entries in File Explorer add `\.`, because in `"C:\"` the quote would count as text.
    #[cfg(windows)]
    #[test]
    fn folders_from_file_explorer_are_folders() {
        let dir = tempfile::tempdir().unwrap();
        for word in [format!(r"{}\.", dir.path().display()), r"C:\\.".to_owned()] {
            let found = Arguments::parse([word.clone()].into_iter(), Path::new(r"C:\"));
            assert_eq!(found.folder, Some(PathBuf::from(word)));
            assert!(found.files.is_empty());
        }
    }
}
