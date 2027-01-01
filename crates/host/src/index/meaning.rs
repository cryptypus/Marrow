//! Search by meaning: pieces of files as rows of numbers, made by an embedding model that the user
//! chose. Without one there is none of this, and nothing here pretends otherwise.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::words::Stamp;

/// Lines in one piece, and how many the next one repeats.
const LINES: usize = 40;
const SHARED: usize = 8;
const LONGEST: usize = 3_000;
/// More pieces than this take too much memory and too many requests. The status says so.
pub const MOST: usize = 60_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Piece {
    /// Counting from one.
    pub line: u32,
    pub text: String,
}

/// Cuts a text where a model can take it in.
pub fn pieces(path: &str, text: &str) -> Vec<Piece> {
    let lines: Vec<&str> = text.lines().collect();
    let mut found = Vec::new();
    let mut from = 0;
    while from < lines.len() {
        let to = (from + LINES).min(lines.len());
        let mut body = lines[from..to].join("\n");
        body.truncate(body.floor_char_boundary(LONGEST));
        if !body.trim().is_empty() {
            found.push(Piece {
                line: from as u32 + 1,
                text: format!("{path}\n{body}"),
            });
        }
        if to == lines.len() {
            break;
        }
        from = to - SHARED;
    }
    found
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Row {
    line: u32,
    /// Of length one, in steps of 1/127: a quarter of the room, and as good for an order.
    #[serde(with = "serde_bytes")]
    numbers: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Meaning {
    /// Which model made it. Numbers of two models cannot be compared.
    pub model: String,
    files: HashMap<String, (Stamp, Vec<Row>)>,
    count: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Near {
    pub path: String,
    pub line: u32,
    /// Up to one.
    pub closeness: f32,
}

fn small(numbers: &[f32]) -> Vec<u8> {
    let length = numbers.iter().map(|one| one * one).sum::<f32>().sqrt();
    if length <= f32::EPSILON || !length.is_finite() {
        return Vec::new();
    }
    numbers
        .iter()
        .map(|one| ((one / length * 127.0).round() as i8).cast_unsigned())
        .collect()
}

impl Meaning {
    pub fn new(model: &str) -> Self {
        Self {
            model: model.to_owned(),
            ..Self::default()
        }
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn is_full(&self) -> bool {
        self.count >= MOST
    }

    pub fn stamp(&self, path: &str) -> Option<Stamp> {
        self.files.get(path).map(|(stamp, _)| *stamp)
    }

    pub fn put(&mut self, path: &str, stamp: Stamp, rows: Vec<(u32, Vec<f32>)>) {
        self.remove(path);
        let rows: Vec<Row> = rows
            .into_iter()
            .map(|(line, numbers)| Row {
                line,
                numbers: small(&numbers),
            })
            .collect();
        self.count += rows.len();
        self.files.insert(path.to_owned(), (stamp, rows));
    }

    pub fn remove(&mut self, path: &str) {
        if let Some((_, rows)) = self.files.remove(path) {
            self.count -= rows.len();
        }
    }

    pub fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        self.files.retain(|path, _| keep(path));
        self.count = self.files.values().map(|(_, rows)| rows.len()).sum();
    }

    /// The pieces closest to a question, at most one for each file.
    pub fn search(&self, question: &[f32], most: usize) -> Vec<Near> {
        let wanted = small(question);
        let mut found: Vec<Near> = self
            .files
            .iter()
            .filter_map(|(path, (_, rows))| {
                let (line, closeness) = rows
                    .iter()
                    .filter(|row| !wanted.is_empty() && row.numbers.len() == wanted.len())
                    .map(|row| {
                        let sum: i32 = row
                            .numbers
                            .iter()
                            .zip(&wanted)
                            .map(|(a, b)| i32::from(a.cast_signed()) * i32::from(b.cast_signed()))
                            .sum();
                        (row.line, sum as f32 / (127.0 * 127.0))
                    })
                    .max_by(|a, b| a.1.total_cmp(&b.1))?;
                Some(Near {
                    path: path.clone(),
                    line,
                    closeness,
                })
            })
            .collect();
        found.sort_by(|a, b| {
            b.closeness
                .total_cmp(&a.closeness)
                .then_with(|| a.path.cmp(&b.path))
        });
        found.truncate(most);
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_overlap_and_know_their_line() {
        let text: String = (1..=100).map(|line| format!("line {line}\n")).collect();
        let found = pieces("a.txt", &text);
        let starts: Vec<u32> = found.iter().map(|piece| piece.line).collect();
        assert_eq!(starts, [1, 33, 65]);
        assert!(found[2].text.starts_with("a.txt\nline 65") && found[2].text.ends_with("line 100"));
        assert!(pieces("a.txt", "\n\n").is_empty());
        assert!(pieces("a.txt", &"ä".repeat(9_000))[0].text.len() < LONGEST + 10);
    }

    #[test]
    fn the_closest_piece_of_each_file_is_found() {
        let mut meaning = Meaning::new("m");
        meaning.put(
            "cars",
            (1, 1),
            vec![(1, vec![1.0, 0.0]), (33, vec![4.0, 0.4])],
        );
        meaning.put("trees", (1, 1), vec![(1, vec![0.0, 2.0])]);
        // Of another length, or nothing at all: it cannot be compared.
        meaning.put("odd", (1, 1), vec![(1, vec![1.0]), (2, vec![0.0, 0.0])]);
        let found = meaning.search(&[10.0, 0.0], 9);
        assert_eq!((found[0].path.as_str(), found[0].line), ("cars", 1));
        assert!((found[0].closeness - 1.0).abs() < 0.01);
        assert_eq!(found.len(), 2);
        assert_eq!(meaning.len(), 5);
        meaning.put("cars", (2, 2), Vec::new());
        assert_eq!(meaning.search(&[1.0, 0.0], 1)[0].path, "trees");
        meaning.retain(|path| path == "trees");
        assert_eq!(meaning.len(), 1);
    }
}
