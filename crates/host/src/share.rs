//! Which files of a project may leave the computer, and where received ones may be written.
//!
//! Used by live projects and by backups. Paths between computers are always relative, with `/`.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use ignore::{
    WalkBuilder, WalkState,
    gitignore::{Gitignore, GitignoreBuilder},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::{Error, ErrorCode, Result, files::TEMPORARY};

/// Made by tools, and never source.
const MADE: &[&str] = &[
    "node_modules",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".next",
    ".nuxt",
    ".turbo",
    ".gradle",
    ".marrow-backups",
];
/// Usually made by tools, but `src/bin` or a committed `dist` is source. A `.gitignore` knows
/// better, so these count only in projects without one.
const MAYBE_MADE: &[&str] = &[
    "target", "dist", "build", "out", "obj", "bin", "vendor", "venv",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterConfig {
    pub respect_gitignore: bool,
    pub exclude_secrets: bool,
    pub exclude_build_and_deps: bool,
    /// Shared although a rule leaves it out. `.git` never is.
    pub force_include: Vec<String>,
}

impl Default for FilterConfig {
    fn default() -> Self {
        Self {
            respect_gitignore: true,
            exclude_secrets: true,
            exclude_build_and_deps: true,
            force_include: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Git,
    Secret,
    Made,
    Ignored,
    Temporary,
    Invalid,
    Large,
}

impl Reason {
    pub fn words(self) -> &'static str {
        match self {
            Self::Git => "Git's own files are never shared",
            Self::Secret => "It looks like a secret",
            Self::Made => "It is made by a tool",
            Self::Ignored => ".gitignore leaves it out",
            Self::Temporary => "It is a temporary file",
            Self::Invalid => "Its name cannot be shared",
            Self::Large => "It is larger than 256 MB",
        }
    }
}

fn refuse(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::NoPermissions, message)
}

/// Whether a part of a path would reach Git's folder on some system: capitals, a dot or space at
/// the end, Windows' short names, or letters that macOS does not see.
pub fn is_git(segment: &str) -> bool {
    let seen: String = segment
        .chars()
        .filter(|letter| {
            !matches!(letter, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
        .collect();
    let plain = seen
        .split(':')
        .next()
        .unwrap_or_default()
        .trim_end_matches(['.', ' '])
        .to_lowercase();
    plain == ".git"
        || plain
            .strip_prefix("git~")
            .is_some_and(|rest| rest.parse::<u8>().is_ok())
}

/// Whether a path segment is a Windows reserved device name (CON, NUL, COM1, LPT1, etc.).
fn is_reserved_name(segment: &str) -> bool {
    let without_ads = segment.split(':').next().unwrap_or(segment);
    let base = without_ads
        .split('.')
        .next()
        .unwrap_or(without_ads)
        .trim_end_matches(' ');
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// A relative path in one spelling, or an error if it could lead out of the project.
pub fn clean_path(raw: &str) -> Result<String> {
    if raw.contains(['\0', '\\', ':']) || raw.starts_with('/') || raw.len() > 4000 {
        return Err(refuse(format!("This path is not allowed: {raw:?}")));
    }
    let mut parts = Vec::new();
    for part in raw.split('/').filter(|part| !matches!(*part, "" | ".")) {
        if part.trim_end_matches([' ', '.']).is_empty()
            || part.contains(char::is_control)
            || is_reserved_name(part)
        {
            return Err(refuse(format!("This path is not allowed: {raw:?}")));
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return Err(refuse("A path cannot be empty"));
    }
    Ok(parts.join("/"))
}

pub fn relative(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let parts: Option<Vec<_>> = relative
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect();
    let joined = parts?.join("/");
    (!joined.is_empty() && !joined.contains('\\')).then_some(joined)
}

/// Where a received path is on this disk. Links on the way are refused, because they could lead
/// anywhere.
pub fn place(root: &Path, path: &str) -> Result<PathBuf> {
    let clean = clean_path(path)?;
    if clean.split('/').any(is_git) {
        return Err(refuse(Reason::Git.words()));
    }
    let mut place = root.to_owned();
    for part in clean.split('/') {
        place.push(part);
        if fs::symlink_metadata(&place)
            .is_ok_and(|found| crate::platform::is_reparse_or_symlink(&found))
        {
            return Err(refuse(format!("{clean} leads through a link")));
        }
    }
    Ok(place)
}

pub fn is_secret(path: &str) -> bool {
    let normalized: String = path
        .replace('\\', "/")
        .chars()
        .filter(|letter| {
            !matches!(letter, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
        .collect();
    let lower = normalized.to_lowercase();
    let raw_name = lower.rsplit('/').next().unwrap_or(&lower);
    // Strip NTFS ADS suffix (`:stream`) and trailing dots/spaces that Windows ignores on open.
    let name = raw_name
        .split(':')
        .next()
        .unwrap_or(raw_name)
        .trim_end_matches(['.', ' ']);
    let is_env = name == ".env" || name == ".envrc" || name.starts_with(".env.");
    let is_example = [".example", ".sample", ".template", ".schema", ".dist"]
        .iter()
        .any(|ending| name.ends_with(ending));
    let endings = [
        ".pem",
        ".key",
        ".p12",
        ".pfx",
        ".jks",
        ".keystore",
        ".kdbx",
        ".ppk",
        ".gpg",
    ];
    let starts = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"];
    let names = [
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".git-credentials",
        ".htpasswd",
        "secrets.yaml",
        "secrets.yml",
        "secrets.json",
        "secrets.toml",
        "service-account.json",
    ];
    (is_env && !is_example)
        || endings.iter().any(|ending| name.ends_with(ending))
        || starts.iter().any(|start| name.starts_with(start)) && !name.ends_with(".pub")
        || names.contains(&name)
        || name.contains("credentials") && name.ends_with(".json")
        || name.contains(".secret.")
        || lower.starts_with(".aws/")
        || lower.contains("/.aws/")
        || lower.starts_with(".ssh/")
        || lower.contains("/.ssh/")
}

/// The rules of one project, with the `.gitignore` files in it.
pub struct Rules {
    pub config: FilterConfig,
    root: PathBuf,
    /// By folder, `""` for the project itself.
    ignores: HashMap<String, Gitignore>,
}

impl Rules {
    pub fn new(root: &Path, config: FilterConfig) -> Self {
        let mut rules = Self {
            config,
            root: root.to_owned(),
            ignores: HashMap::new(),
        };
        rules.read_ignore("");
        rules
    }

    /// Reads the `.gitignore` of a folder again.
    pub fn read_ignore(&mut self, folder: &str) {
        self.ignores.remove(folder);
        if !self.config.respect_gitignore {
            return;
        }
        let place = self.root.join(folder);
        let mut builder = GitignoreBuilder::new(&place);
        let mut found = place.join(".gitignore").is_file();
        if found {
            builder.add(place.join(".gitignore"));
        }
        if folder.is_empty() && place.join(".git/info/exclude").is_file() {
            builder.add(place.join(".git/info/exclude"));
            found = true;
        }
        if found && let Ok(ignore) = builder.build() {
            self.ignores.insert(folder.to_owned(), ignore);
        }
    }

    fn has_ignore(&self) -> bool {
        self.ignores.contains_key("")
    }

    /// What a name alone says, without `.gitignore`.
    fn by_name(&self, path: &str) -> std::result::Result<(), Reason> {
        let mut parts = path.split('/').peekable();
        let mut in_source = false;
        while let Some(part) = parts.next() {
            if is_git(part) {
                return Err(Reason::Git);
            }
            let is_folder = parts.peek().is_some();
            if self.config.exclude_build_and_deps && is_folder {
                let maybe = MAYBE_MADE.contains(&part) && !self.has_ignore() && !in_source;
                if MADE.contains(&part) || maybe {
                    return Err(Reason::Made);
                }
            }
            in_source |= part == "src";
        }
        if path.ends_with(TEMPORARY) || path.contains(OWN) {
            return Err(Reason::Temporary);
        }
        if self.config.exclude_secrets && is_secret(path) {
            return Err(Reason::Secret);
        }
        Ok(())
    }

    /// Whether a file, or with `folder` everything in a folder, may be shared.
    pub fn allows(&self, path: &str, folder: bool) -> std::result::Result<(), Reason> {
        if path.split('/').any(is_git) {
            return Err(Reason::Git);
        }
        if self
            .config
            .force_include
            .iter()
            .any(|forced| forced == path)
        {
            return Ok(());
        }
        if folder {
            // As if there were a file in it.
            self.by_name(&format!("{path}/x"))?;
        } else {
            self.by_name(path)?;
        }
        if self.config.respect_gitignore && self.is_ignored(path, folder) {
            return Err(Reason::Ignored);
        }
        Ok(())
    }

    fn is_ignored(&self, path: &str, folder: bool) -> bool {
        // As Git does it: a folder that is left out takes everything in it along, and the closest
        // `.gitignore` with an opinion decides.
        let ends = path
            .match_indices('/')
            .map(|(at, _)| (at, true))
            .chain([(path.len(), folder)]);
        for (end, is_folder) in ends {
            let part = &path[..end];
            let mut parent = part.rsplit_once('/').map(|(parent, _)| parent);
            loop {
                let folder = parent.unwrap_or("");
                if let Some(ignore) = self.ignores.get(folder) {
                    let verdict = ignore.matched(self.root.join(part), is_folder);
                    if verdict.is_ignore() {
                        return true;
                    }
                    if verdict.is_whitelist() {
                        break;
                    }
                }
                let Some(above) = parent else { break };
                parent = above.rsplit_once('/').map(|(parent, _)| parent);
            }
        }
        false
    }
}

/// In the names of files that only this program uses for a moment.
pub const OWN: &str = ".marrow-moving";

/// Larger files stay where they are. They are read as a whole to compare and send them.
pub const LARGEST: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub path: String,
    pub folder: bool,
    pub size: u64,
    pub modified: u64,
    pub executable: bool,
}

pub fn modified(meta: &fs::Metadata) -> u64 {
    meta.modified().map_or(0, time)
}

pub fn time(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |since| u64::try_from(since.as_nanos()).unwrap_or(0))
}

pub fn is_executable(meta: &fs::Metadata) -> bool {
    crate::platform::is_executable(meta)
}

/// Everything that is shared below `folder` (`""` for all), and the `.gitignore` files on the way.
pub fn scan(rules: &mut Rules, folder: &str) -> Vec<Entry> {
    let start = rules.root.join(folder);
    let root = rules.root.clone();
    let mut builder = WalkBuilder::new(&start);
    builder
        .standard_filters(false)
        .git_ignore(rules.config.respect_gitignore)
        .git_exclude(rules.config.respect_gitignore)
        .require_git(false)
        .parents(!folder.is_empty())
        .follow_links(false)
        .threads(std::thread::available_parallelism().map_or(4, |count| count.get().min(8)));
    {
        let config = rules.config.clone();
        let has_ignore = rules.has_ignore();
        let root = root.clone();
        builder.filter_entry(move |entry| {
            let Some(path) = relative(&root, entry.path()) else {
                return entry.depth() == 0;
            };
            let name = entry.file_name().to_string_lossy();
            if is_git(&name) {
                return false;
            }
            let is_folder = entry.file_type().is_some_and(|kind| kind.is_dir());
            if !is_folder || !config.exclude_build_and_deps {
                return true;
            }
            let in_source = path.starts_with("src/") || path.contains("/src/");
            !MADE.contains(&&*name) && !(MAYBE_MADE.contains(&&*name) && !has_ignore && !in_source)
        });
    }
    let found = Mutex::new(Vec::new());
    builder.build_parallel().run(|| {
        let mut batch = Batch {
            found: &found,
            entries: Vec::new(),
        };
        let root = &root;
        Box::new(move |entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            let Some(path) = relative(root, entry.path()) else {
                return WalkState::Continue;
            };
            let Ok(meta) = entry.metadata() else {
                return WalkState::Continue;
            };
            if meta.is_file() || meta.is_dir() {
                batch.entries.push(Entry {
                    path,
                    folder: meta.is_dir(),
                    size: if meta.is_dir() { 0 } else { meta.len() },
                    modified: modified(&meta),
                    executable: meta.is_file() && is_executable(&meta),
                });
            }
            WalkState::Continue
        })
    });
    let mut entries = found.into_inner().unwrap_or_default();
    for forced in rules.config.force_include.clone() {
        if entries.iter().any(|entry| entry.path == forced) {
            continue;
        }
        if let Ok(place) = place(&root, &forced)
            && let Ok(meta) = fs::metadata(&place)
            && meta.is_file()
        {
            entries.push(Entry {
                path: forced,
                folder: false,
                size: meta.len(),
                modified: modified(&meta),
                executable: is_executable(&meta),
            });
        }
    }
    let ignores: Vec<_> = entries
        .iter()
        .filter_map(|entry| {
            if entry.path == ".gitignore" {
                Some(String::new())
            } else {
                entry.path.strip_suffix("/.gitignore").map(str::to_owned)
            }
        })
        .collect();
    for folder in ignores {
        rules.read_ignore(&folder);
    }
    entries.retain(|entry| {
        entry.size <= LARGEST
            && clean_path(&entry.path).is_ok()
            && (entry.folder
                || rules.config.force_include.contains(&entry.path)
                || rules.by_name(&entry.path).is_ok())
    });
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries
}

/// Collects without a lock for each file.
struct Batch<'a> {
    found: &'a Mutex<Vec<Entry>>,
    entries: Vec<Entry>,
}

impl Drop for Batch<'_> {
    fn drop(&mut self) {
        if let Ok(mut found) = self.found.lock() {
            found.append(&mut self.entries);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharePreview {
    pub files: usize,
    pub bytes: u64,
    /// Files that look like secrets, and are left out.
    pub secrets: Vec<String>,
    /// Folders and files that are left out, with the reason. At most 100.
    pub left_out: Vec<LeftOut>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    pub path: String,
    pub reason: String,
}

pub fn preview(root: &Path, config: &FilterConfig) -> SharePreview {
    let mut rules = Rules::new(root, config.clone());
    let entries = scan(&mut rules, "");
    let files = entries.iter().filter(|entry| !entry.folder);
    let (count, bytes) = files.fold((0, 0), |(count, bytes), entry| {
        (count + 1, bytes + entry.size)
    });
    let mut secrets = Vec::new();
    let mut left_out = Vec::new();
    // Not into folders that are left out, or this would read all of `node_modules`.
    let mut waiting = vec![String::new()];
    while let Some(folder) = waiting.pop() {
        for entry in fs::read_dir(root.join(&folder))
            .into_iter()
            .flatten()
            .flatten()
        {
            let Some(path) = relative(root, &entry.path()) else {
                continue;
            };
            let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            let is_large = !is_folder && entry.metadata().is_ok_and(|meta| meta.len() > LARGEST);
            let allowed = rules.allows(&path, is_folder).and(if is_large {
                Err(Reason::Large)
            } else {
                Ok(())
            });
            match allowed {
                Ok(()) if is_folder => waiting.push(path),
                Ok(()) => {}
                _ if !is_folder && is_secret(&path) => secrets.push(path),
                Err(reason) if left_out.len() < 100 => left_out.push(LeftOut {
                    path,
                    reason: reason.words().to_owned(),
                }),
                Err(_) => {}
            }
        }
    }
    secrets.sort();
    left_out.sort_by(|a, b| a.path.cmp(&b.path));
    SharePreview {
        files: count,
        bytes,
        secrets,
        left_out,
    }
}

pub fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub fn digest_hex(bytes: &[u8]) -> String {
    hex::encode(digest(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_cannot_lead_out_or_into_git() {
        for path in [
            "",
            "/etc/x",
            "../x",
            "a/../../x",
            "C:/x",
            "c:x",
            "a\\b",
            "a\0b",
            "..",
            "a/. /b",
            "a/.../b",
        ] {
            assert!(clean_path(path).is_err(), "{path:?}");
        }
        assert_eq!(clean_path("./a//b").unwrap(), "a/b");
        let root = tempfile::tempdir().unwrap();
        for path in [
            ".git/config",
            ".GIT/hooks/post-checkout",
            "sub/.Git/x",
            ".git./x",
            ".git /x",
            "GIT~1/hooks/x",
            ".g\u{200c}it/x",
            ".git::$INDEX_ALLOCATION/x",
        ] {
            assert!(place(root.path(), path).is_err(), "{path:?}");
        }
        assert!(place(root.path(), ".github/x").is_ok());
        assert!(place(root.path(), ".gitignore").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_refused() {
        let root = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("/tmp", root.path().join("out")).unwrap();
        assert!(place(root.path(), "out/x").is_err());
    }

    fn make(root: &Path, files: &[(&str, &str)]) {
        for (path, text) in files {
            let place = root.join(path);
            fs::create_dir_all(place.parent().unwrap()).unwrap();
            fs::write(place, text).unwrap();
        }
    }

    fn shared(root: &Path, config: FilterConfig) -> Vec<String> {
        let mut rules = Rules::new(root, config);
        let entries = scan(&mut rules, "");
        for entry in &entries {
            assert_eq!(rules.allows(&entry.path, entry.folder), Ok(()), "{entry:?}");
        }
        entries
            .into_iter()
            .filter(|entry| !entry.folder)
            .map(|entry| entry.path)
            .collect()
    }

    #[test]
    fn what_is_shared() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        make(
            root,
            &[
                (".gitignore", "*.log\n/dist\nlogs/\n"),
                (".git/config", ""),
                (".env", "KEY=1"),
                (".env.example", ""),
                ("server.pem", ""),
                ("id_rsa.pub", ""),
                ("a.log", ""),
                ("dist/x.js", ""),
                ("logs/keep.txt", ""),
                ("node_modules/x/index.js", ""),
                ("src/bin/tool.rs", ""),
                ("bin/cli.js", ""),
                ("web/.gitignore", "!keep.log\nmade\n"),
                ("web/keep.log", ""),
                ("web/made", ""),
            ],
        );
        let expected = [
            ".env.example",
            ".gitignore",
            "bin/cli.js",
            "id_rsa.pub",
            "src/bin/tool.rs",
            "web/.gitignore",
            "web/keep.log",
        ];
        assert_eq!(shared(root, FilterConfig::default()), expected);
        let mut rules = Rules::new(root, FilterConfig::default());
        scan(&mut rules, "");
        for (path, reason) in [
            ("new.log", Reason::Ignored),
            ("logs/new.txt", Reason::Ignored),
            ("web/made", Reason::Ignored),
            ("deep/.env.local", Reason::Secret),
            ("node_modules/x", Reason::Made),
            (".GIT/hooks/x", Reason::Git),
        ] {
            assert_eq!(rules.allows(path, false), Err(reason), "{path}");
        }
        let forced = FilterConfig {
            force_include: vec![".env".to_owned()],
            ..FilterConfig::default()
        };
        assert!(shared(root, forced).contains(&".env".to_owned()));
        let preview = preview(root, &FilterConfig::default());
        assert_eq!(preview.files, expected.len());
        assert_eq!(preview.secrets, [".env", "server.pem"]);
        assert!(
            preview
                .left_out
                .iter()
                .any(|item| item.path == "node_modules")
        );
    }

    #[test]
    fn reserved_windows_names_and_nested_secrets_are_blocked() {
        for bad in [
            "CON",
            "con.txt",
            "CON::$DATA",
            "NUL",
            "sub/COM1.log",
            "a/LPT9/b",
            "PRN ",
            ".env::$DATA",
            "foo:stream",
        ] {
            assert!(clean_path(bad).is_err(), "{bad}");
        }
        assert!(clean_path("console.txt").is_ok());
        assert!(is_secret("infra/.aws/credentials"));
        assert!(is_secret("deploy/.ssh/id_custom"));
        assert!(is_secret(".env::$DATA"));
        assert!(is_secret(".env "));
        assert!(is_secret(".npmrc."));
        assert!(is_secret("server.pem."));
        assert!(is_secret("id_rsa::$DATA"));
    }

    #[test]
    fn without_gitignore_build_folders_are_left_out_by_name() {
        let dir = tempfile::tempdir().unwrap();
        make(
            dir.path(),
            &[
                ("target/x", ""),
                ("src/bin/x", ""),
                ("bin/x", ""),
                ("a", ""),
            ],
        );
        assert_eq!(
            shared(dir.path(), FilterConfig::default()),
            ["a", "src/bin/x"]
        );
    }
}
