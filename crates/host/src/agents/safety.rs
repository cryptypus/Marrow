//! Which commands are known to be harmless, and what others may do.
//!
//! This looks at how a command is written. It is no sandbox: a project's own tests are code, and
//! running them runs it. So the list names what builds, tests and looks, and the rest asks.

use crate::share;

/// Programs that only look or build, with the first words they may have. An empty list allows any.
const KNOWN: &[(&str, &[&str])] = &[
    (
        "cargo",
        &[
            "build", "b", "check", "c", "test", "t", "clippy", "fmt", "doc", "tree", "nextest",
        ],
    ),
    ("rustc", &["--version"]),
    (
        "git",
        &[
            "status",
            "diff",
            "log",
            "show",
            "blame",
            "ls-files",
            "rev-parse",
            "grep",
        ],
    ),
    ("go", &["build", "test", "vet", "fmt", "list", "version"]),
    ("dotnet", &["build", "test", "format"]),
    ("tsc", &[]),
    ("eslint", &[]),
    ("oxlint", &[]),
    ("oxfmt", &[]),
    ("prettier", &[]),
    ("vitest", &["run"]),
    ("jest", &[]),
    ("pytest", &[]),
    ("ruff", &["check", "format"]),
    ("mypy", &[]),
    ("make", &["test", "check", "build", "all", "lint"]),
    ("gradle", &["build", "test", "check"]),
    ("gradlew", &["build", "test", "check"]),
    ("mvn", &["compile", "test", "verify"]),
    ("ctest", &[]),
    ("ls", &[]),
    ("dir", &[]),
    ("cat", &[]),
    ("type", &[]),
    ("head", &[]),
    ("tail", &[]),
    ("wc", &[]),
    ("grep", &[]),
    ("rg", &[]),
    ("echo", &[]),
    ("pwd", &[]),
    ("cd", &[]),
];
const PACKAGE_MANAGERS: &[&str] = &["npm", "pnpm", "yarn", "bun"];
const SCRIPTS: &[&str] = &[
    "test",
    "build",
    "lint",
    "check",
    "typecheck",
    "type-check",
    "format",
    "fmt",
    "format:check",
];
/// Words that make a harmless program run another, write elsewhere or change something.
const DOUBTFUL: &[&str] = &[
    "--output",
    "--output-file",
    "--exec",
    "--pre",
    "--ext-diff",
    "--textconv",
    "--open-files-in-pager",
    "--config",
    "--config-env",
    "--fix",
    "--unsafe-fixes",
    "--write",
    "--upload-pack",
    "--rsh",
    "--rulesdir",
    "--resolve-plugins-relative-to",
    "--plugin",
    "--allow-dirty",
    "--manifest-path",
    "--target-dir",
    "--out-dir",
    "--outdir",
    "--outfile",
    "--out-file",
    "--prefix",
    "--cwd",
    "--dir",
    "--git-dir",
    "--work-tree",
    "--follow",
    "--userconfig",
    "--store-dir",
    "--testrunner",
    "--setupfiles",
    "--globalsetup",
    "--reporters",
    "--file",
    "--makefile",
];

/// What a command is likely to do that cannot be taken back, in a few words.
pub fn danger(command: &str) -> Option<&'static str> {
    // Strip quotes before splitting so obfuscations like `r""m` or `g''it push` cannot hide words.
    let unquoted: String = command
        .to_lowercase()
        .chars()
        .filter(|letter| !matches!(letter, '"' | '\''))
        .collect();
    let words: Vec<&str> = unquoted
        .split(|letter: char| {
            letter.is_whitespace() || matches!(letter, ';' | '&' | '|' | '(' | ')' | '`')
        })
        .filter(|word| !word.is_empty())
        .collect();
    let has = |all: &[&str]| words.iter().any(|word| all.contains(word));
    let pair = |first: &[&str], second: &[&str]| {
        first.iter().any(|first| {
            words
                .iter()
                .position(|word| program(word) == *first)
                .is_some_and(|at| words[at + 1..].iter().any(|word| second.contains(word)))
        })
    };
    if pair(&["git"], &["push"]) {
        return Some("sends commits to a server");
    }
    if pair(
        &[
            "cargo", "npm", "pnpm", "yarn", "bun", "twine", "gem", "dotnet", "gh", "docker",
            "podman", "poetry", "uv", "vsce",
        ],
        &["publish", "upload", "push", "release", "deploy"],
    ) || has(&["deploy", "publish"])
    {
        return Some("publishes something");
    }
    if pair(
        &["git"],
        &[
            "reset",
            "clean",
            "checkout",
            "restore",
            "rebase",
            "filter-branch",
            "gc",
            "stash",
            "branch",
            "worktree",
        ],
    ) {
        return Some("can throw away work in Git");
    }
    if words.iter().any(|word| {
        matches!(
            program(word),
            "rm" | "del"
                | "erase"
                | "rmdir"
                | "rd"
                | "remove-item"
                | "ri"
                | "shred"
                | "unlink"
                | "format"
                | "mkfs"
                | "dd"
                | "truncate"
                | "clear-content"
        )
    }) || has(&["-delete", "--delete", "--mirror"])
    {
        return Some("deletes files");
    }
    if pair(
        &[
            "npm", "pnpm", "yarn", "bun", "pip", "pip3", "cargo", "go", "gem", "brew", "apt",
            "apt-get", "dnf", "pacman", "winget", "choco", "scoop", "uv", "poetry", "dotnet",
            "rustup", "conda",
        ],
        &[
            "install",
            "i",
            "add",
            "get",
            "sync",
            "tool",
            "remove",
            "uninstall",
            "update",
            "upgrade",
            "ci",
        ],
    ) || has(&["npx", "bunx", "uvx", "pipx"])
    {
        return Some("installs or removes software");
    }
    if has(&["sudo", "doas", "runas", "su"]) {
        return Some("runs as administrator");
    }
    if words.iter().any(|word| {
        matches!(
            program(word),
            "curl" | "wget" | "invoke-webrequest" | "iwr" | "ssh" | "scp" | "rsync" | "ftp"
        )
    }) {
        return Some("uses the network");
    }
    None
}

/// The name of a program without folder and ending.
fn program(word: &str) -> &str {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
    [".exe", ".cmd", ".bat", ".ps1", ".sh"]
        .iter()
        .find_map(|ending| name.strip_suffix(ending))
        .unwrap_or(name)
}

/// Whether a command only builds, tests or looks, inside the project.
pub fn is_harmless(command: &str) -> bool {
    let command = command.trim();
    if command.is_empty() || command.len() > 1000 || danger(command).is_some() {
        return false;
    }
    let Some(parts) = parts(command) else {
        return false;
    };
    parts.iter().all(|words| is_harmless_part(words))
}

/// The commands of a chain with their words, or nothing if it has anything that a shell would
/// understand in a way of its own.
fn parts(command: &str) -> Option<Vec<Vec<String>>> {
    let mut parts = vec![Vec::new()];
    let mut word: Option<String> = None;
    let mut in_quotes = false;
    let mut letters = command.chars().peekable();
    while let Some(letter) = letters.next() {
        match letter {
            '"' => {
                in_quotes = !in_quotes;
                word.get_or_insert_default();
            }
            '&' if !in_quotes => {
                // Only `&&`. A single one is something else in every shell.
                if letters.next() != Some('&') {
                    return None;
                }
                parts.last_mut()?.extend(word.take());
                parts.push(Vec::new());
            }
            ' ' if !in_quotes => parts.last_mut()?.extend(word.take()),
            _ if letter.is_alphanumeric()
                || matches!(
                    letter,
                    '-' | '_' | '.' | '/' | '=' | ':' | '+' | ',' | '@' | ' '
                ) =>
            {
                word.get_or_insert_default().push(letter);
            }
            _ => return None,
        }
    }
    if in_quotes {
        return None;
    }
    parts.last_mut()?.extend(word);
    parts.iter().all(|words| !words.is_empty()).then_some(parts)
}

fn is_harmless_part(words: &[String]) -> bool {
    let Some((name, rest)) = words.split_first() else {
        return false;
    };
    // `./cargo` or `tools/git` is a file of the project, not the program of that name.
    if name.contains(['/', '=', ':']) {
        return false;
    }
    if rest
        .iter()
        .any(|word| leads_outside(word) || is_doubtful(word))
    {
        return false;
    }
    let name = program(name);
    // Bare `cd` or `cd -` jumps to `$HOME` or the previous directory outside the project.
    if name == "cd" && (rest.len() != 1 || rest[0] == "-") {
        return false;
    }
    // `make` variable overrides like `SHELL=sh` or `CC=evil` can execute arbitrary commands.
    if name == "make" && rest.iter().any(|word| word.contains('=')) {
        return false;
    }
    let first = rest.first().map_or("", String::as_str);
    if PACKAGE_MANAGERS.contains(&name) {
        let script = if first == "run" {
            rest.get(1).map_or("", String::as_str)
        } else {
            first
        };
        return SCRIPTS.contains(&script);
    }
    KNOWN
        .iter()
        .any(|(known, firsts)| *known == name && (firsts.is_empty() || firsts.contains(&first)))
}

fn is_doubtful(word: &str) -> bool {
    let flag = word.split('=').next().unwrap_or(word).to_lowercase();
    // Single-dash execution flags (e.g. `go test -exec sh`, `go build -toolexec python`).
    if matches!(flag.as_str(), "-exec" | "-toolexec") {
        return true;
    }
    // Any beginning of a long flag may be enough for a program to understand it.
    (flag.starts_with("--")
        && flag.len() > 3
        && DOUBTFUL.iter().any(|known| known.starts_with(&flag)))
        || DOUBTFUL.contains(&flag.as_str())
        // `-O`, `-c`, `-C`, `-o`, `-f`, `-L` and `-w` of Git, Make, Prettier, ripgrep and others.
        || word.starts_with("-O")
        || word.starts_with("-o")
        || word.starts_with("-C")
        || word.starts_with("-c")
        || word.starts_with("-f")
        || word.starts_with("-L")
        || word == "-w"
}

/// Whether a word could name something outside of the project or a secret.
fn leads_outside(word: &str) -> bool {
    word.split(['=', ',']).any(|part| {
        let attached_path = part.starts_with('-')
            && !part.starts_with("--")
            && part
                .trim_start_matches(|c: char| c == '-' || c.is_ascii_alphabetic())
                .starts_with(['/', '~']);
        attached_path
            || part.starts_with('/')
            || part.starts_with('~')
            || part.contains("..")
            || part.contains('\\')
            || (part.contains(':') && !is_script_name(part))
            || share::is_secret(part)
            || part.split('/').any(share::is_git)
    })
}

/// `format:check`, and not `C:file`.
fn is_script_name(word: &str) -> bool {
    word.split(':').all(|part| {
        part.len() > 1
            && part
                .chars()
                .all(|letter| letter.is_alphanumeric() || matches!(letter, '-' | '_'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn building_testing_and_looking_is_harmless() {
        for command in [
            "cargo test -p marrow-host board",
            "cargo clippy --all-targets",
            "cd app && pnpm typecheck && pnpm run lint",
            "npm test",
            "git status",
            "git log --oneline",
            "git diff src/a.rs",
            "go test ./x",
            "rg \"fn main\" src",
            "cat README.md",
            "pnpm format:check",
        ] {
            assert!(is_harmless(command), "{command}");
        }
    }

    #[test]
    fn everything_else_asks() {
        for command in [
            "",
            "rm -rf src",
            "cargo publish",
            "cargo run",
            "cargo test; rm x",
            "cargo test & del x",
            "cargo test && rm -r .",
            "cargo test | sh",
            "cargo test > src/a.rs",
            "cat $HOME/.ssh/id_rsa",
            "cat ../secret",
            "cat /etc/passwd",
            "cat ~/x",
            "type C:/Users/x/a",
            "type C:x",
            "cat .env",
            "cat .git/config",
            "echo `whoami`",
            "echo $(whoami)",
            "echo %APPDATA%",
            "git push",
            "git -c core.pager=x log",
            "git diff --output=x",
            "git diff --outp x",
            "git grep -Oless x",
            "git log --ext-diff",
            "rg --pre ./x y",
            "npm install left-pad",
            "npm run deploy",
            "npx something",
            "./cargo test",
            "tools/git status",
            "python x.py",
            "node -e 1",
            "eslint --fix .",
            "cargo test\nrm x",
            "FOO=1 cargo test",
            "cargo build --config x",
            "cargo build --target-dir x",
            "echo \"a",
            "&& ls",
            "make install",
            "ls ^",
            "cd",
            "cd && ls",
            "cd - && ls",
            "git --git-dir=foo status",
            "git --work-tree=foo status",
            "./gradlew test",
            "go test -exec sh",
            "go build -toolexec python",
            "eslint -c/tmp/evil.js .",
            "rg -f/etc/passwd .",
            "rg -L secret .",
            "tsc --outDir dist",
            "tsc --outFile out.js",
            "prettier --write .",
            "prettier -w .",
            "make test SHELL=sh",
            "make test -f evil.mk",
            "jest --testRunner=evil",
        ] {
            assert!(!is_harmless(command), "{command}");
        }
    }

    #[test]
    fn dangers_are_named() {
        for (command, part) in [
            ("git push origin main", "server"),
            ("g\"\"it push origin main", "server"),
            ("cd x && git.exe push", "server"),
            ("npm publish", "publishes"),
            ("git reset --hard", "Git"),
            ("rm -r x", "deletes"),
            ("r\"\"m -rf .", "deletes"),
            ("Remove-Item x", "deletes"),
            ("find . -delete", "deletes"),
            ("pnpm add x", "installs"),
            ("sudo ls", "administrator"),
            ("curl http://x", "network"),
            ("c''url http://x", "network"),
        ] {
            assert!(danger(command).unwrap().contains(part), "{command}");
        }
        assert_eq!(danger("cargo test"), None);
    }
}
