//! Finding text and files across a project, using the libraries ripgrep is made of.

use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};

use crate::{Error, ErrorCode, Result};

/// Where to look and what to leave out.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Scope {
    pub folder: PathBuf,
    /// Empty means everything.
    pub includes: Vec<String>,
    pub excludes: Vec<String>,
    /// Leave out what `.gitignore` leaves out.
    pub use_ignore_files: bool,
    pub follow_links: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TextQuery {
    pub pattern: String,
    pub is_regex: bool,
    pub whole_word: bool,
    pub match_case: bool,
    pub multiline: bool,
    pub max_results: usize,
    pub max_file_size: Option<u64>,
}

/// One run of matching lines. Positions count from zero, in UTF-16 units, as VS Code counts them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Match {
    pub line: u64,
    pub text: String,
    /// Start line, start column, end line, end column, with lines counted from `line`.
    pub ranges: Vec<[u64; 4]>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileMatches {
    pub path: String,
    pub matches: Vec<Match>,
}

/// Set to stop a search early.
pub type Cancel = Arc<AtomicBool>;

/// Lines longer than this are cut, so a minified file cannot fill the results.
const LONGEST_LINE: usize = 2000;

struct Filter {
    folder: PathBuf,
    includes: Option<GlobSet>,
    excludes: GlobSet,
}

fn globs(patterns: &[String]) -> Result<GlobSet> {
    let mut set = GlobSetBuilder::new();
    for pattern in patterns {
        let pattern = pattern.trim_start_matches("./").trim_end_matches('/');
        // "src" means the folder and everything in it, as it does in VS Code.
        for variant in [pattern.to_owned(), format!("{pattern}/**")] {
            let glob = GlobBuilder::new(&variant)
                .literal_separator(true)
                .case_insensitive(crate::platform::IS_CASE_INSENSITIVE_FS)
                .build()
                .map_err(Error::unknown)?;
            set.add(glob);
        }
    }
    set.build().map_err(Error::unknown)
}

impl Filter {
    fn new(scope: &Scope) -> Result<Self> {
        Ok(Self {
            folder: scope.folder.clone(),
            includes: if scope.includes.is_empty() {
                None
            } else {
                Some(globs(&scope.includes)?)
            },
            excludes: globs(&scope.excludes)?,
        })
    }

    fn relative<'a>(&self, path: &'a Path) -> &'a Path {
        path.strip_prefix(&self.folder).unwrap_or(path)
    }

    fn allows(&self, path: &Path) -> bool {
        let path = self.relative(path);
        self.includes.as_ref().is_none_or(|set| set.is_match(path)) && !self.excludes.is_match(path)
    }
}

/// Visits every file in scope on several threads. `visit` returns false to stop everything.
fn walk(
    scope: &Scope,
    cancel: &Cancel,
    max_size: Option<u64>,
    visit: &(impl Fn(&Path) -> bool + Sync),
) -> Result<()> {
    if !scope.folder.is_dir() {
        return Err(Error::new(
            ErrorCode::NotFound,
            "The folder to search no longer exists",
        ));
    }
    let filter = Arc::new(Filter::new(scope)?);
    let entering = Arc::clone(&filter);
    let walker = WalkBuilder::new(&scope.folder)
        .hidden(false)
        .standard_filters(false)
        .git_ignore(scope.use_ignore_files)
        .git_exclude(scope.use_ignore_files)
        .git_global(scope.use_ignore_files)
        .ignore(scope.use_ignore_files)
        .parents(scope.use_ignore_files)
        .follow_links(scope.follow_links)
        .max_filesize(max_size)
        .filter_entry(move |entry| {
            entry.depth() == 0 || !entering.excludes.is_match(entering.relative(entry.path()))
        })
        .build_parallel();
    walker.run(|| {
        Box::new(|entry| {
            if cancel.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            // A folder that cannot be read is skipped rather than ending the search.
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            let is_file = entry.file_type().is_some_and(|kind| kind.is_file());
            if is_file && filter.allows(entry.path()) && !visit(entry.path()) {
                return WalkState::Quit;
            }
            WalkState::Continue
        })
    });
    Ok(())
}

fn matcher(query: &TextQuery) -> Result<RegexMatcher> {
    let mut builder = RegexMatcherBuilder::new();
    builder
        .case_insensitive(!query.match_case)
        .word(query.whole_word)
        .fixed_strings(!query.is_regex)
        .multi_line(true);
    if query.multiline {
        // A line break in the pattern should find both kinds of line ending.
        let pattern = if query.is_regex {
            query
                .pattern
                .replace(r"\r?\n", r"\n")
                .replace(r"\n", r"\r?\n")
        } else {
            query.pattern.clone()
        };
        builder.build(&pattern)
    } else {
        builder.line_terminator(Some(b'\n')).build(&query.pattern)
    }
    .map_err(|error| Error::new(ErrorCode::Unknown, error.to_string()))
}

/// Searches file contents, handing over each file's matches as they are found. Returns whether it
/// stopped at the limit.
pub fn text(
    scope: &Scope,
    query: &TextQuery,
    cancel: &Cancel,
    found: impl Fn(FileMatches) + Sync,
) -> Result<bool> {
    let matcher = matcher(query)?;
    let count = AtomicUsize::new(0);
    let limit_hit = AtomicBool::new(false);
    walk(scope, cancel, query.max_file_size, &|path| {
        let mut sink = Collect {
            matcher: &matcher,
            matches: Vec::new(),
            cancel,
            room: usize::MAX,
        };
        sink.room = query
            .max_results
            .saturating_sub(count.load(Ordering::Relaxed));
        let mut searcher: Searcher = SearcherBuilder::new()
            .multi_line(query.multiline)
            .binary_detection(BinaryDetection::quit(0))
            .build();
        // A file that cannot be read is skipped; the rest of the project still matters.
        if searcher.search_path(&matcher, path, &mut sink).is_err() || sink.matches.is_empty() {
            return true;
        }
        let here: usize = sink.matches.iter().map(|found| found.ranges.len()).sum();
        let before = count.fetch_add(here, Ordering::Relaxed);
        if before < query.max_results {
            found(FileMatches {
                path: path.to_string_lossy().into_owned(),
                matches: sink.matches,
            });
        }
        let room_left = before + here < query.max_results;
        if !room_left {
            limit_hit.store(true, Ordering::Relaxed);
        }
        room_left
    })?;
    Ok(limit_hit.into_inner())
}

/// Searches some files one after the other. Gives back lines as `name:line: text`, and whether
/// there were more.
pub fn in_files(files: &[(String, PathBuf)], query: &TextQuery) -> Result<(Vec<String>, bool)> {
    let matcher = matcher(query)?;
    let cancel = Cancel::default();
    let mut lines = Vec::new();
    for (name, path) in files {
        let mut sink = Collect {
            matcher: &matcher,
            matches: Vec::new(),
            cancel: &cancel,
            room: query.max_results.saturating_sub(lines.len()),
        };
        if sink.room == 0 {
            return Ok((lines, true));
        }
        let is_large = std::fs::metadata(path)
            .is_ok_and(|meta| query.max_file_size.is_some_and(|most| meta.len() > most));
        let mut searcher: Searcher = SearcherBuilder::new()
            .binary_detection(BinaryDetection::quit(0))
            .build();
        if !is_large && searcher.search_path(&matcher, path, &mut sink).is_ok() {
            lines.extend(sink.matches.iter().map(|found| {
                let text: String = found.text.chars().take(300).collect();
                format!("{name}:{}: {}", found.line + 1, text.trim_end())
            }));
        }
    }
    Ok((lines, false))
}

struct Collect<'a> {
    matcher: &'a RegexMatcher,
    matches: Vec<Match>,
    cancel: &'a Cancel,
    room: usize,
}

impl Sink for Collect<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _: &Searcher, found: &SinkMatch<'_>) -> std::io::Result<bool> {
        let bytes = found.bytes();
        let mut ranges = Vec::new();
        self.matcher.find_iter(bytes, |hit| {
            let (start_line, start) = position(bytes, hit.start());
            let (end_line, end) = position(bytes, hit.end());
            ranges.push([start_line, start, end_line, end]);
            ranges.len() < self.room
        })?;
        self.room -= ranges.len().min(self.room);
        let text = String::from_utf8_lossy(bytes);
        let text = text.trim_end_matches(['\r', '\n']);
        let cut = text.floor_char_boundary(LONGEST_LINE);
        if !ranges.is_empty() {
            self.matches.push(Match {
                line: found.line_number().unwrap_or(1) - 1,
                text: text[..cut].to_owned(),
                ranges,
            });
        }
        Ok(self.room > 0 && !self.cancel.load(Ordering::Relaxed))
    }
}

/// Line and UTF-16 column of a byte offset.
fn position(bytes: &[u8], offset: usize) -> (u64, u64) {
    let before = &bytes[..offset];
    let line = before.iter().filter(|byte| **byte == b'\n').count();
    let start = before
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map_or(0, |at| at + 1);
    let column = String::from_utf8_lossy(&before[start..])
        .encode_utf16()
        .count();
    (line as u64, column as u64)
}

/// Lists files whose path contains the letters of `pattern` in order, the likeliest first.
/// Returns the paths and whether there were more than `max_results`.
pub fn files(
    scope: &Scope,
    pattern: &str,
    max_results: usize,
    cancel: &Cancel,
) -> Result<(Vec<String>, bool)> {
    let wanted: Vec<char> = pattern
        .chars()
        .filter(|letter| !letter.is_whitespace())
        .map(|letter| if letter == '\\' { '/' } else { letter })
        .flat_map(char::to_lowercase)
        .collect();
    let found = Mutex::new(Vec::new());
    walk(scope, cancel, None, &|path| {
        let relative = path
            .strip_prefix(&scope.folder)
            .unwrap_or(path)
            .to_string_lossy();
        if let Some(rank) = rank(&relative.replace('\\', "/"), &wanted)
            && let Ok(mut found) = found.lock()
        {
            found.push((rank, path.to_string_lossy().into_owned()));
        }
        true
    })?;
    let mut found = found.into_inner().map_err(Error::unknown)?;
    found.sort();
    let more = found.len() > max_results;
    found.truncate(max_results);
    Ok((found.into_iter().map(|(_, path)| path).collect(), more))
}

/// Smaller is better: letters together in the file's name, then in its name, then anywhere.
fn rank(path: &str, wanted: &[char]) -> Option<(u8, usize)> {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    let joined: String = wanted.iter().collect();
    let in_order = |text: &str| {
        let mut letters = text.chars();
        wanted
            .iter()
            .all(|letter| letters.any(|other| other == *letter))
    };
    let group = if name.starts_with(&joined) {
        0
    } else if name.contains(&joined) {
        1
    } else if path.contains(&joined) {
        2
    } else if in_order(name) {
        3
    } else if in_order(&path) {
        4
    } else {
        return None;
    };
    Some((group, path.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::write;

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in [
            (".gitignore", "built\n"),
            (
                "src/main.rs",
                "fn main() {\r\n    let naïve = \"☃ Main\";\r\n}\r\n",
            ),
            ("src/domain.rs", "mod x;\n"),
            ("built/main.js", "main main\n"),
            ("node_modules/a/main.js", "main\n"),
            ("image.png", "main\0main\n"),
        ] {
            write(&dir.path().join(path), text.as_bytes(), true, false).unwrap();
        }
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        dir
    }

    fn scope(dir: &tempfile::TempDir) -> Scope {
        Scope {
            folder: dir.path().to_owned(),
            excludes: vec!["**/node_modules".to_owned(), "**/.git".to_owned()],
            use_ignore_files: true,
            ..Scope::default()
        }
    }

    fn run(scope: &Scope, query: TextQuery) -> (Vec<FileMatches>, bool) {
        let found = Mutex::new(Vec::new());
        let query = TextQuery {
            max_results: query.max_results.max(1),
            ..query
        };
        let limit = text(scope, &query, &Cancel::default(), |file| {
            found.lock().unwrap().push(file)
        });
        (found.into_inner().unwrap(), limit.unwrap())
    }

    #[test]
    fn text_is_found_where_it_is() {
        let dir = project();
        let query = TextQuery {
            pattern: "main".into(),
            max_results: 100,
            ..TextQuery::default()
        };
        let (found, limit) = run(&scope(&dir), query.clone());
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(!limit);
        assert_eq!(found[0].matches[0].ranges, [[0, 3, 0, 7]]);
        assert_eq!(found[0].matches[1].line, 1);
        assert_eq!(found[0].matches[1].ranges, [[0, 19, 0, 23]]);
        assert_eq!(found[0].matches[1].text, "    let naïve = \"☃ Main\";");

        let (found, _) = run(
            &scope(&dir),
            TextQuery {
                match_case: true,
                ..query.clone()
            },
        );
        assert_eq!(found[0].matches.len(), 1);
        let everything = Scope {
            use_ignore_files: false,
            ..scope(&dir)
        };
        assert_eq!(run(&everything, query.clone()).0.len(), 2);
        let only = Scope {
            includes: vec!["src".to_owned()],
            ..everything
        };
        assert_eq!(run(&only, query.clone()).0.len(), 1);
        assert!(
            run(
                &scope(&dir),
                TextQuery {
                    max_results: 1,
                    ..query
                }
            )
            .1
        );
    }

    #[test]
    fn a_pattern_can_cross_lines_and_a_wrong_one_is_reported() {
        let dir = project();
        let across = TextQuery {
            pattern: r"\{\n\s+let".into(),
            is_regex: true,
            multiline: true,
            max_results: 10,
            ..TextQuery::default()
        };
        let (found, _) = run(&scope(&dir), across);
        assert_eq!(found[0].matches[0].ranges, [[0, 10, 1, 7]]);
        let wrong = TextQuery {
            pattern: "(".into(),
            is_regex: true,
            ..TextQuery::default()
        };
        assert!(text(&scope(&dir), &wrong, &Cancel::default(), |_| ()).is_err());
    }

    #[test]
    fn files_are_found_by_their_letters() {
        let dir = project();
        let find = |pattern: &str| {
            let (found, _) = files(&scope(&dir), pattern, 10, &Cancel::default()).unwrap();
            found
                .iter()
                .map(|path| {
                    Path::new(path)
                        .file_name()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .to_owned()
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(find("main"), ["main.rs", "domain.rs"]);
        assert_eq!(find("src/mrs"), ["main.rs", "domain.rs"]);
        assert_eq!(find("zzz"), Vec::<String>::new());
        assert!(files(&scope(&dir), "", 2, &Cancel::default()).unwrap().1);
    }
}
