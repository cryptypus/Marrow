//! Which file has which word. Names are also found by their parts: `openFile` by `file`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{
    imports,
    symbols::{self, Symbol, SymbolKind},
};

/// The size of a file and when it was changed.
pub type Stamp = (u64, u64);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct File {
    path: String,
    stamp: Stamp,
    /// How many words it has, so that long files do not always win.
    length: u32,
    symbols: Vec<Symbol>,
    imports: Option<imports::Parsed>,
}

/// What was read out of one file, made without holding anything up.
pub struct Read {
    path: String,
    stamp: Stamp,
    words: HashMap<String, u8>,
    length: u32,
    symbols: Vec<Symbol>,
    imports: Option<imports::Parsed>,
}

/// Changed when what is stored changes, so that an old one is made anew.
const VERSION: u32 = 2;
const LONGEST_WORD: usize = 64;
/// More different words than this are in data, not in something people read.
const MOST_WORDS: usize = 20_000;
const LOOKED_AT: usize = 500;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Words {
    version: u32,
    files: Vec<Option<File>>,
    /// For each word the files that have it: the number of the file, and in the lowest eight bits
    /// how often. Numbers of files that are gone stay until there are many.
    places: HashMap<String, Vec<u32>>,
    #[serde(skip)]
    by_path: HashMap<String, u32>,
    gone: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub path: String,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundSymbol {
    pub name: String,
    pub kind: SymbolKind,
    pub path: String,
    pub line: u32,
}

/// Calls `each` with every word in lower case, and with the parts of names.
pub fn each_word(text: &str, mut each: impl FnMut(&str)) {
    let is_word = |letter: char| letter.is_alphanumeric() || letter == '_';
    let mut lower = String::new();
    for word in text.split(|letter| !is_word(letter)) {
        let word = word.trim_matches('_');
        if word.len() < 2 || word.len() > LONGEST_WORD {
            continue;
        }
        lower.clear();
        lower.extend(word.chars().flat_map(char::to_lowercase));
        each(&lower);
        let mut start = 0;
        let mut before = ' ';
        let mut has_parts = false;
        let mut part = |from: usize, to: usize| {
            if to > from + 1 {
                lower.clear();
                lower.extend(word[from..to].chars().flat_map(char::to_lowercase));
                each(&lower);
            }
        };
        for (at, letter) in word.char_indices() {
            if letter == '_' {
                part(start, at);
                start = at + 1;
                has_parts = true;
            } else if letter.is_uppercase() && before.is_lowercase() {
                part(start, at);
                start = at;
                has_parts = true;
            }
            before = letter;
        }
        if has_parts {
            part(start, word.len());
        }
    }
}

pub fn read(path: &str, stamp: Stamp, text: &str) -> Read {
    let mut words: HashMap<String, u8> = HashMap::new();
    let mut length = 0_u32;
    each_word(text, |word| {
        length = length.saturating_add(1);
        if let Some(count) = words.get_mut(word) {
            *count = count.saturating_add(1);
        } else if words.len() < MOST_WORDS {
            words.insert(word.to_owned(), 1);
        }
    });
    Read {
        path: path.to_owned(),
        stamp,
        words,
        length,
        symbols: symbols::symbols(path, text),
        imports: imports::read(path, text),
    }
}

impl Words {
    pub fn new() -> Self {
        Self {
            version: VERSION,
            ..Self::default()
        }
    }

    /// One that was stored, if it can be used.
    pub fn restored(mut self) -> Option<Self> {
        if self.version != VERSION {
            return None;
        }
        self.by_path = self
            .files
            .iter()
            .enumerate()
            .filter_map(|(id, file)| Some((file.as_ref()?.path.clone(), id as u32)))
            .collect();
        let is_whole = self
            .places
            .values()
            .flatten()
            .all(|place| (place >> 8) < self.files.len() as u32);
        is_whole.then_some(self)
    }

    pub fn len(&self) -> usize {
        self.by_path.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_path.is_empty()
    }

    pub fn stamp(&self, path: &str) -> Option<Stamp> {
        let id = *self.by_path.get(path)?;
        Some(self.files.get(id as usize)?.as_ref()?.stamp)
    }

    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.by_path.keys().map(String::as_str)
    }

    pub(super) fn imports(&self, path: &str, stamp: Stamp) -> Option<imports::Parsed> {
        let id = *self.by_path.get(path)?;
        let file = self.files.get(id as usize)?.as_ref()?;
        (file.stamp == stamp)
            .then(|| file.imports.clone())
            .flatten()
    }

    pub(super) fn all_imports(&self) -> impl Iterator<Item = (&str, &imports::Parsed)> {
        self.files
            .iter()
            .flatten()
            .filter_map(|file| Some((file.path.as_str(), file.imports.as_ref()?)))
    }

    pub fn add(&mut self, read: Read) {
        self.remove(&read.path);
        // Eight bits are for the count.
        if self.files.len() >= 1 << 24 {
            return;
        }
        let id = self.files.len() as u32;
        for (word, count) in read.words {
            self.places
                .entry(word)
                .or_default()
                .push(id << 8 | u32::from(count));
        }
        self.by_path.insert(read.path.clone(), id);
        self.files.push(Some(File {
            path: read.path,
            stamp: read.stamp,
            length: read.length,
            symbols: read.symbols,
            imports: read.imports,
        }));
    }

    pub fn remove(&mut self, path: &str) {
        if let Some(id) = self.by_path.remove(path) {
            self.files[id as usize] = None;
            self.gone += 1;
        }
    }

    /// Whether so much is gone that [`Self::tidy`] is worth it.
    pub fn is_untidy(&self) -> bool {
        self.gone > 1000 && self.gone * 4 > self.files.len()
    }

    /// Leaves out what is gone.
    pub fn tidy(&mut self) {
        let mut ids = vec![None; self.files.len()];
        let mut files = Vec::with_capacity(self.by_path.len());
        for (old, file) in std::mem::take(&mut self.files).into_iter().enumerate() {
            if let Some(file) = file {
                ids[old] = Some(files.len() as u32);
                self.by_path.insert(file.path.clone(), files.len() as u32);
                files.push(Some(file));
            }
        }
        self.files = files;
        self.gone = 0;
        self.places.retain(|_, places| {
            *places = places
                .iter()
                .filter_map(|place| Some(ids[(place >> 8) as usize]? << 8 | (place & 0xff)))
                .collect();
            places.shrink_to_fit();
            !places.is_empty()
        });
    }

    /// The files that fit these words best. Not every word has to be there.
    pub fn search(&self, query: &str, most: usize) -> Vec<Found> {
        let mut wanted: HashSet<String> = HashSet::new();
        each_word(query, |word| {
            wanted.insert(word.to_owned());
        });
        let count = self.by_path.len().max(1) as f64;
        let total: f64 = self
            .files
            .iter()
            .flatten()
            .map(|file| f64::from(file.length))
            .sum();
        let usual = (total / count).max(1.0);
        let mut all = vec![0.0_f64; self.files.len()];
        let mut weights: Vec<(&str, f64)> = Vec::new();
        for word in &wanted {
            let places = self.places.get(word).map_or(&[][..], Vec::as_slice);
            let here = places.len() as f64;
            let weight = (1.0 + (count - here + 0.5).max(0.0) / (here + 0.5)).ln();
            weights.push((word, weight));
            for place in places {
                let Some(file) = &self.files[(place >> 8) as usize] else {
                    continue;
                };
                let often = f64::from(place & 0xff);
                let long = 0.25 + 0.75 * f64::from(file.length) / usual;
                all[(place >> 8) as usize] += weight * often * 2.2 / (often + 1.2 * long);
            }
        }
        let mut scores: Vec<(u32, f64)> = all
            .into_iter()
            .enumerate()
            .filter(|(_, score)| *score > 0.0)
            .map(|(id, score)| (id as u32, score))
            .collect();
        // A closer look only at those that can still come first.
        let close = LOOKED_AT.max(most * 4);
        if scores.len() > close {
            scores.select_nth_unstable_by(close, |a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
            scores.truncate(close);
        }
        // The name of a file and what it defines say more than a word somewhere in it.
        for (id, score) in &mut scores {
            let Some(file) = &self.files[*id as usize] else {
                continue;
            };
            let mut named: HashSet<String> = HashSet::new();
            each_word(&file.path, |word| {
                named.insert(word.to_owned());
            });
            let mut defined: HashSet<String> = HashSet::new();
            for symbol in &file.symbols {
                each_word(&symbol.name, |word| {
                    defined.insert(word.to_owned());
                });
            }
            for (word, weight) in &weights {
                if named.contains(*word) {
                    *score += weight;
                }
                if defined.contains(*word) {
                    *score += weight;
                }
            }
        }
        let mut found: Vec<Found> = scores
            .into_iter()
            .filter_map(|(id, score)| {
                let path = self.files[id as usize].as_ref()?.path.clone();
                Some(Found { path, score })
            })
            .collect();
        found.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.path.cmp(&b.path))
        });
        found.truncate(most);
        found
    }

    /// Definitions whose name has these letters, the closest first.
    pub fn symbols(&self, query: &str, most: usize) -> Vec<FoundSymbol> {
        let wanted: Vec<char> = query
            .chars()
            .filter(|letter| !letter.is_whitespace())
            .flat_map(char::to_lowercase)
            .collect();
        if wanted.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<(u32, &str, &Symbol)> = Vec::new();
        for file in self.files.iter().flatten() {
            for symbol in &file.symbols {
                if let Some(rank) = closeness(&symbol.name, &wanted) {
                    found.push((rank, &file.path, symbol));
                }
            }
        }
        found.sort_by(|a, b| (a.0, a.1, a.2.line).cmp(&(b.0, b.1, b.2.line)));
        found
            .into_iter()
            .take(most)
            .map(|(_, path, symbol)| FoundSymbol {
                name: symbol.name.clone(),
                kind: symbol.kind,
                path: path.to_owned(),
                line: symbol.line,
            })
            .collect()
    }

    pub fn symbol_count(&self) -> usize {
        self.files
            .iter()
            .flatten()
            .map(|file| file.symbols.len())
            .sum()
    }
}

/// Nothing if the letters are not in the name in this order. Less is closer.
fn closeness(name: &str, wanted: &[char]) -> Option<u32> {
    let mut at = 0;
    let mut spread = 0;
    let mut first = None;
    let mut length = 0;
    for (place, letter) in name.chars().enumerate() {
        length += 1;
        let same = wanted
            .get(at)
            .is_some_and(|wanted| *wanted == letter || letter.to_lowercase().eq([*wanted]));
        if same {
            at += 1;
            first.get_or_insert(place as u32);
        } else if first.is_some() && at < wanted.len() {
            spread += 1;
        }
    }
    (at == wanted.len()).then(|| spread * 50 + first.unwrap_or(0) * 5 + length - at as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(files: &[(&str, &str)]) -> Words {
        let mut words = Words::new();
        for (path, text) in files {
            words.add(read(path, (text.len() as u64, 1), text));
        }
        words
    }

    fn paths(found: &[Found]) -> Vec<&str> {
        found.iter().map(|one| one.path.as_str()).collect()
    }

    #[test]
    fn names_are_found_whole_and_by_their_parts() {
        let mut seen = Vec::new();
        each_word("openFile(max_size) x HTTPServer Größe", |word| {
            seen.push(word.to_owned());
        });
        assert_eq!(
            seen,
            [
                "openfile",
                "open",
                "file",
                "max_size",
                "max",
                "size",
                "httpserver",
                "größe"
            ]
        );
    }

    #[test]
    fn the_file_that_defines_something_comes_first() {
        let words = words(&[
            ("src/a.rs", "fn main() { open_file(); }"),
            ("src/files.rs", "pub fn open_file() {}\n"),
            ("src/c.rs", "nothing"),
        ]);
        assert_eq!(
            paths(&words.search("open file", 10)),
            ["src/files.rs", "src/a.rs"]
        );
        assert!(words.search("elsewhere", 10).is_empty());
        assert!(words.search("", 10).is_empty());
    }

    #[test]
    fn symbols_are_ranked_by_how_close_they_are() {
        let words = words(&[(
            "a.rs",
            "fn reopen_file() {}\nfn open() {}\nfn open_file() {}\nfn other() {}\n",
        )]);
        let names: Vec<String> = words
            .symbols("open", 10)
            .into_iter()
            .map(|one| one.name)
            .collect();
        assert_eq!(names, ["open", "open_file", "reopen_file"]);
        assert_eq!(words.symbols("OpFi", 10)[0].name, "open_file");
        assert!(words.symbols(" ", 10).is_empty());
    }

    #[test]
    fn what_changed_or_went_is_not_found_any_more() {
        let mut words = words(&[("a", "apple pear"), ("b", "apple")]);
        words.add(read("a", (9, 2), "plum"));
        assert_eq!(paths(&words.search("apple", 9)), ["b"]);
        assert_eq!(words.stamp("a"), Some((9, 2)));
        words.remove("b");
        assert!(words.search("apple", 9).is_empty());
        words.tidy();
        assert!(!words.places.contains_key("apple"));
        assert_eq!(paths(&words.search("plum", 9)), ["a"]);
        assert_eq!(words.len(), 1);
    }

    #[test]
    fn a_stored_one_is_the_same_and_a_broken_one_is_refused() {
        let words = words(&[("a", "apple"), ("b", "pear")]);
        let bytes = rmp_serde::to_vec(&words).unwrap();
        let again: Words = rmp_serde::from_slice(&bytes).unwrap();
        let mut again = again.restored().unwrap();
        assert_eq!(paths(&again.search("pear", 9)), ["b"]);
        again.places.insert("bad".to_owned(), vec![99 << 8]);
        assert!(again.clone().restored().is_none());
        again.places.clear();
        again.version = 0;
        assert!(again.restored().is_none());
    }
}
