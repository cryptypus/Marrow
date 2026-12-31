//! The debugger of each kind of language: where it is, how it is started, and how to get one.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::{
    compiler::{InstallItem, InstallStrategy, toolchains_dir},
    platform, process,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Lldb,
    Python,
    Node,
    Go,
}

/// How to start one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Debugger {
    pub program: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    /// It listens on a port, which takes the place of `{port}`.
    pub listens: bool,
}

const JS_DEBUG: &str = "1.151.0";
/// From the release itself.
const JS_DEBUG_SHA256: &str = "e106f4b93e28240a6d02587709c9b243b866f0fa4a2db3fc44d6e7f69bef27d4";

/// Names of the kinds in reports and settings.
pub const fn name(kind: Kind) -> &'static str {
    match kind {
        Kind::Lldb => "lldb-dap",
        Kind::Python => "debugpy",
        Kind::Node => "js-debug",
        Kind::Go => "dlv",
    }
}

/// The Python on the PATH, which is not the project's.
fn system_python() -> Option<PathBuf> {
    platform::find_program("python3").or_else(|| platform::find_program("python"))
}

/// The Python of a project: its own environment, or else the one on the PATH. The first is code of
/// the project, so it is for folders that are trusted.
fn python(project: &Path) -> Option<PathBuf> {
    let own = [".venv", "venv", "env"]
        .iter()
        .flat_map(|folder| {
            ["Scripts/python", "bin/python"].map(|name| project.join(folder).join(name))
        })
        .find_map(|path| platform::find_program(&path.to_string_lossy()));
    own.or_else(system_python)
}

/// Whether the environment of a project has `debugpy`, without running anything of it.
fn is_in_environment(project: &Path) -> bool {
    [".venv", "venv", "env"].iter().any(|folder| {
        let folder = project.join(folder);
        let unix = folder
            .join("lib")
            .read_dir()
            .into_iter()
            .flatten()
            .flatten();
        unix.map(|version| version.path())
            .chain([folder.join("Lib")])
            .any(|library| library.join("site-packages/debugpy").is_dir())
    })
}

/// Whether there is a debugger, for the report on a project that may not be trusted. Nothing of the
/// project is run for it.
pub fn is_there(kind: Kind, project: &Path) -> bool {
    match kind {
        Kind::Python => {
            let folder = toolchains_dir().join("debugpy");
            is_in_environment(project)
                || system_python().is_some_and(|python| {
                    has_debugpy(&python, None)
                        || (folder.is_dir() && has_debugpy(&python, Some(&folder)))
                })
        }
        _ => find(kind, project, None).is_some(),
    }
}

fn has_debugpy(python: &Path, folder: Option<&Path>) -> bool {
    let env = folder
        .map(|folder| ("PYTHONPATH".to_owned(), text(folder)))
        .into_iter()
        .collect();
    process::run(&process::Run {
        program: text(python),
        args: vec!["-c".into(), "import debugpy.adapter".into()],
        cwd: platform::home(),
        env,
        input: None,
    })
    .is_ok_and(|output| output.code == Some(0))
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn plain(program: String) -> Debugger {
    Debugger {
        program,
        args: Vec::new(),
        env: HashMap::new(),
        listens: false,
    }
}

/// Finds the debugger of a kind. `own` is the one that the user's settings name, and then no other
/// is looked for. It can run the project's own Python, so ask for trust before. For Python it is a folder that holds `debugpy`, and for JavaScript the server.
pub fn find(kind: Kind, project: &Path, own: Option<&str>) -> Option<Debugger> {
    let own = own.filter(|name| !name.trim().is_empty());
    match kind {
        Kind::Lldb => {
            let found = match own {
                Some(name) => platform::find_program(name),
                None => platform::find_program("lldb-dap").or_else(|| {
                    // LLVM's installers do not put it on the PATH.
                    platform::llvm_folders()
                        .iter()
                        .chain([&toolchains_dir().join("llvm/bin")])
                        .find_map(|dir| platform::find_program(&text(&dir.join("lldb-dap"))))
                }),
            }?;
            Some(plain(text(&found)))
        }
        Kind::Python => {
            let python = python(project)?;
            let args = vec!["-m".to_owned(), "debugpy.adapter".to_owned()];
            let folder = own.map_or_else(|| toolchains_dir().join("debugpy"), PathBuf::from);
            if own.is_none() && has_debugpy(&python, None) {
                return Some(Debugger {
                    args,
                    ..plain(text(&python))
                });
            }
            (folder.is_dir() && has_debugpy(&python, Some(&folder))).then(|| Debugger {
                args,
                env: HashMap::from([("PYTHONPATH".to_owned(), text(&folder))]),
                ..plain(text(&python))
            })
        }
        Kind::Node => {
            let server = own.map_or_else(
                || toolchains_dir().join("js-debug/src/dapDebugServer.js"),
                PathBuf::from,
            );
            let node = platform::find_program("node")?;
            server.is_file().then(|| Debugger {
                args: vec![text(&server), "{port}".to_owned(), "127.0.0.1".to_owned()],
                listens: true,
                ..plain(text(&node))
            })
        }
        Kind::Go => {
            let found = match own {
                Some(name) => platform::find_program(name),
                None => platform::find_program("dlv").or_else(|| {
                    let folder = platform::home().join("go/bin/dlv");
                    platform::find_program(&text(&folder))
                }),
            }?;
            Some(Debugger {
                args: vec!["dap".to_owned(), "--listen=127.0.0.1:{port}".to_owned()],
                listens: true,
                ..plain(text(&found))
            })
        }
    }
}

/// How to get one, for the approval.
pub fn plan(kind: Kind) -> InstallItem {
    let dir = toolchains_dir();
    let (language, version, source_label, source_url, size, folder, strategy) = match kind {
        Kind::Lldb => (
            "rust",
            "latest",
            "LLVM",
            "https://github.com/llvm/llvm-project/releases".to_owned(),
            400,
            PathBuf::new(),
            InstallStrategy::ManualNote {
                command: platform::LLVM_INSTALL.to_owned(),
            },
        ),
        Kind::Python => {
            let folder = dir.join("debugpy");
            let program = system_python().map_or_else(|| "python".to_owned(), |path| text(&path));
            let args = ["-m", "pip", "install", "--upgrade", "--target"].map(str::to_owned);
            (
                "python",
                "latest",
                "PyPI via pip",
                "https://pypi.org/project/debugpy/".to_owned(),
                6,
                folder.clone(),
                InstallStrategy::Command {
                    program,
                    args: args
                        .into_iter()
                        .chain([text(&folder), "debugpy".to_owned()])
                        .collect(),
                },
            )
        }
        Kind::Node => {
            let url = format!(
                "https://github.com/microsoft/vscode-js-debug/releases/download/v{JS_DEBUG}/js-debug-dap-v{JS_DEBUG}.tar.gz"
            );
            (
                "typescript",
                JS_DEBUG,
                "Its releases on GitHub",
                url.clone(),
                2,
                dir.join("js-debug"),
                InstallStrategy::Archive {
                    url,
                    sha256: Some(JS_DEBUG_SHA256.to_owned()),
                    format: "tar.gz".to_owned(),
                    strip_components: 1,
                },
            )
        }
        Kind::Go => (
            "go",
            "latest",
            "Go modules",
            "https://github.com/go-delve/delve".to_owned(),
            20,
            platform::home().join("go/bin"),
            InstallStrategy::Command {
                program: "go".to_owned(),
                args: vec![
                    "install".to_owned(),
                    "github.com/go-delve/delve/cmd/dlv@latest".to_owned(),
                ],
            },
        ),
    };
    InstallItem {
        id: format!("{language}-debugger"),
        language: language.to_owned(),
        role: "debugger".to_owned(),
        tool: name(kind).to_owned(),
        version: version.to_owned(),
        source_label: source_label.to_owned(),
        source_url,
        estimated_size_mb: size,
        install_dir: text(&folder),
        requires_admin: false,
        strategy,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn what_the_user_names_is_the_only_one_that_is_looked_for() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(find(Kind::Lldb, dir.path(), Some("no-such-lldb")), None);
        assert_eq!(find(Kind::Go, dir.path(), Some("no-such-dlv")), None);
        let server = dir.path().join("server.js");
        let named = text(&server);
        assert_eq!(find(Kind::Node, dir.path(), Some(&named)), None);
        fs::write(&server, "").unwrap();
        let found = find(Kind::Node, dir.path(), Some(&named)).unwrap();
        assert!(found.listens);
        assert_eq!(found.args[1], "{port}");
    }

    /// Opening a folder makes the report, before anybody trusts it.
    #[test]
    fn the_report_never_runs_the_python_of_a_project() {
        let dir = tempfile::tempdir().unwrap();
        let scripts = dir.path().join(".venv/Scripts");
        fs::create_dir_all(&scripts).unwrap();
        let ran = dir.path().join("ran");
        let script = format!("@echo off\r\necho x> \"{}\"\r\n", ran.display());
        fs::write(scripts.join("python.bat"), script).unwrap();
        is_there(Kind::Python, dir.path());
        assert!(!ran.exists());
        // It would be found and run by the other way, so the check above means something.
        if cfg!(windows) {
            find(Kind::Python, dir.path(), None);
            assert!(ran.exists());
        }
        fs::create_dir_all(dir.path().join(".venv/Lib/site-packages/debugpy")).unwrap();
        assert!(is_there(Kind::Python, dir.path()));
    }

    #[test]
    fn what_would_be_installed_stays_in_the_users_folders() {
        for kind in [Kind::Python, Kind::Node, Kind::Go] {
            let item = plan(kind);
            assert!(Path::new(&item.install_dir).starts_with(platform::home()));
            assert!(!item.requires_admin);
        }
        let InstallStrategy::Archive { sha256, url, .. } = plan(Kind::Node).strategy else {
            panic!("js-debug comes as an archive");
        };
        assert_eq!(sha256.unwrap().len(), 64);
        assert!(url.starts_with("https://"));
    }
}
