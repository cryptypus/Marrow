//! Putting together what two sides made of the same text, and showing changes piece by piece.

use std::ops::Range;

use serde::Serialize;
use similar::{Algorithm, DiffOp, capture_diff_slices};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Piece {
    Fine {
        text: String,
    },
    /// Both changed the same lines, differently.
    Clash {
        base: String,
        mine: String,
        theirs: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Merged {
    pub pieces: Vec<Piece>,
}

/// The lines of a text with their ends, so that joining them gives the text back.
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

struct Change {
    old: Range<usize>,
    new: Range<usize>,
}

fn changes(old: &[&str], new: &[&str]) -> Vec<Change> {
    capture_diff_slices(Algorithm::Myers, old, new)
        .into_iter()
        .filter(|op| !matches!(op, DiffOp::Equal { .. }))
        .map(|op| Change {
            old: op.old_range(),
            new: op.new_range(),
        })
        .collect()
}

/// The text of one side for some lines of the base, given its changes there.
fn side(changes: &[&Change], base: &[&str], new: &[&str], range: &Range<usize>) -> String {
    let mut text = String::new();
    let mut at = range.start;
    for change in changes {
        text.extend(base[at..change.old.start].iter().copied());
        text.extend(new[change.new.clone()].iter().copied());
        at = change.old.end;
    }
    text.extend(base[at..range.end].iter().copied());
    text
}

/// Lines next to each other that both sides changed belong together: changing one often depends
/// on the other.
fn touch(one: &Range<usize>, other: &Range<usize>) -> bool {
    one.start <= other.end && other.start <= one.end
}

pub fn merge(base: &str, mine: &str, theirs: &str) -> Merged {
    let whole = |text: &str| Merged {
        pieces: vec![Piece::Fine {
            text: text.to_owned(),
        }],
    };
    if mine == theirs || theirs == base {
        return whole(mine);
    }
    if mine == base {
        return whole(theirs);
    }
    let (base, mine, theirs) = (lines(base), lines(mine), lines(theirs));
    let my_changes = changes(&base, &mine);
    let their_changes = changes(&base, &theirs);
    let mut merged = Merged { pieces: Vec::new() };
    let (mut next_mine, mut next_theirs, mut at) = (0, 0, 0);
    loop {
        let my = my_changes.get(next_mine);
        let their = their_changes.get(next_theirs);
        let start = match (my, their) {
            (None, None) => break,
            (Some(one), None) | (None, Some(one)) => one.old.start,
            (Some(one), Some(other)) => one.old.start.min(other.old.start),
        };
        // Everything that touches, on either side, is one region.
        let mut region: Option<Range<usize>> = None;
        let (first_mine, first_theirs) = (next_mine, next_theirs);
        loop {
            let mut grew = false;
            for (list, next) in [
                (&my_changes, &mut next_mine),
                (&their_changes, &mut next_theirs),
            ] {
                while let Some(change) = list.get(*next) {
                    let fits = match &region {
                        None => change.old.start == start,
                        Some(region) => touch(region, &change.old),
                    };
                    if !fits {
                        break;
                    }
                    let known = region.get_or_insert_with(|| change.old.clone());
                    known.end = known.end.max(change.old.end);
                    *next += 1;
                    grew = true;
                }
            }
            if !grew {
                break;
            }
        }
        let Some(region) = region else { break };
        merged.fine(&base[at..region.start].concat());
        let ours: Vec<&Change> = my_changes[first_mine..next_mine].iter().collect();
        let others: Vec<&Change> = their_changes[first_theirs..next_theirs].iter().collect();
        let my_text = side(&ours, &base, &mine, &region);
        let their_text = side(&others, &base, &theirs, &region);
        if others.is_empty() || my_text == their_text {
            merged.fine(&my_text);
        } else if ours.is_empty() {
            merged.fine(&their_text);
        } else {
            merged.pieces.push(Piece::Clash {
                base: base[region.clone()].concat(),
                mine: my_text,
                theirs: their_text,
            });
        }
        at = region.end;
    }
    merged.fine(&base[at..].concat());
    merged
}

const MINE: &str = "<<<<<<< yours";
const MIDDLE: &str = "=======";
const THEIRS: &str = ">>>>>>> in the project";

impl Merged {
    fn fine(&mut self, new: &str) {
        if new.is_empty() {
            return;
        }
        if let Some(Piece::Fine { text }) = self.pieces.last_mut() {
            text.push_str(new);
        } else {
            self.pieces.push(Piece::Fine {
                text: new.to_owned(),
            });
        }
    }

    pub fn clashes(&self) -> usize {
        self.pieces
            .iter()
            .filter(|piece| matches!(piece, Piece::Clash { .. }))
            .count()
    }

    /// The text, or nothing if someone has to decide.
    pub fn clean(&self) -> Option<String> {
        self.pieces
            .iter()
            .map(|piece| match piece {
                Piece::Fine { text } => Some(text.as_str()),
                Piece::Clash { .. } => None,
            })
            .collect()
    }

    /// With both sides where they clash, as Git writes it.
    pub fn marked(&self) -> String {
        let mut whole = String::new();
        let ended = |text: &str| {
            if text.is_empty() || text.ends_with('\n') {
                text.to_owned()
            } else {
                format!("{text}\n")
            }
        };
        for piece in &self.pieces {
            match piece {
                Piece::Fine { text } => whole.push_str(text),
                Piece::Clash { mine, theirs, .. } => {
                    whole.push_str(&format!(
                        "{MINE}\n{}{MIDDLE}\n{}{THEIRS}\n",
                        ended(mine),
                        ended(theirs)
                    ));
                }
            }
        }
        whole
    }
}

/// Whether both sides of a clash are still in a text.
pub fn is_marked(text: &str) -> bool {
    text.lines().any(|line| line == MINE || line == THEIRS)
}

/// Some lines that changed. Lines count from one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub line: usize,
    pub before: String,
    pub after: String,
}

pub fn hunks(before: &str, after: &str) -> Vec<Hunk> {
    let (old, new) = (lines(before), lines(after));
    changes(&old, &new)
        .into_iter()
        .map(|change| Hunk {
            line: change.old.start + 1,
            before: old[change.old].concat(),
            after: new[change.new].concat(),
        })
        .collect()
}

/// `before` with only some of the changes that lead to `after`.
pub fn with_hunks(before: &str, after: &str, wanted: &[usize]) -> String {
    let (old, new) = (lines(before), lines(after));
    let mut text = String::new();
    let mut at = 0;
    for (number, change) in changes(&old, &new).into_iter().enumerate() {
        text.extend(old[at..change.old.start].iter().copied());
        if wanted.contains(&number) {
            text.extend(new[change.new].iter().copied());
        } else {
            text.extend(old[change.old.clone()].iter().copied());
        }
        at = change.old.end;
    }
    text.extend(old[at..].iter().copied());
    text
}

/// What changed, short, for someone who knows the old text.
pub fn describe(before: &str, after: &str, most: usize) -> String {
    let mut text = String::new();
    let mut offset: isize = 0;
    for hunk in hunks(before, after) {
        let line = hunk.line.saturating_add_signed(offset);
        text.push_str(&format!("@@ line {line}\n"));
        for old in hunk.before.lines() {
            text.push_str(&format!("-{old}\n"));
        }
        for new in hunk.after.lines() {
            text.push_str(&format!("+{new}\n"));
        }
        offset += hunk.after.lines().count() as isize - hunk.before.lines().count() as isize;
        if text.len() > most {
            text.truncate(text.floor_char_boundary(most));
            text.push_str("\n… more changed. Read the file again.\n");
            break;
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use rand::{Rng, SeedableRng, rngs::StdRng};

    use super::*;

    #[test]
    fn changes_in_different_places_are_put_together() {
        let base = "1\n2\n3\n4\n5\n6\n";
        let merged = merge(base, "1\nTWO\n3\n4\n5\n6\n", "0\n1\n2\n3\n4\n5\n6\n7");
        assert_eq!(merged.clean().unwrap(), "0\n1\nTWO\n3\n4\n5\n6\n7");
        // The same change on both sides counts once.
        let same = merge(base, "1\n2\nx\n4\n5\n6\n", "1\n2\nx\n4\n5\nsix\n");
        assert_eq!(same.clean().unwrap(), "1\n2\nx\n4\n5\nsix\n");
    }

    #[test]
    fn a_clash_keeps_both_sides() {
        let merged = merge("a\nb\nc\n", "a\nB1\nc\n", "a\nB2\nc\nd\n");
        assert_eq!(merged.clashes(), 1);
        assert!(merged.clean().is_none());
        let marked = merged.marked();
        assert!(is_marked(&marked));
        assert_eq!(
            marked,
            "a\n<<<<<<< yours\nB1\n=======\nB2\n>>>>>>> in the project\nc\nd\n"
        );
        assert!(!is_marked("a\n=======\nb"));
        // Changed here and deleted there.
        assert_eq!(merge("a\nb\n", "a\nx\n", "").clashes(), 1);
    }

    #[test]
    fn single_changes_can_be_left_out() {
        let (before, after) = ("1\n2\n3\n4\n5\n", "1\ntwo\n3\n4\n5\n6\n");
        assert_eq!(hunks(before, after).len(), 2);
        assert_eq!(with_hunks(before, after, &[0]), "1\ntwo\n3\n4\n5\n");
        assert_eq!(with_hunks(before, after, &[1]), "1\n2\n3\n4\n5\n6\n");
        assert_eq!(with_hunks(before, after, &[0, 1]), after);
        assert_eq!(with_hunks(before, after, &[]), before);
        assert_eq!(
            describe(before, after, 500),
            "@@ line 2\n-2\n+two\n@@ line 6\n+6\n"
        );
    }

    fn changed(random: &mut StdRng, base: &[String], mark: &str) -> (Vec<String>, Vec<String>) {
        let mut lines = base.to_vec();
        let mut added = Vec::new();
        for number in 0..random.gen_range(0..4) {
            let at = random.gen_range(0..=lines.len());
            match random.gen_range(0..3) {
                0 if at < lines.len() => {
                    lines.remove(at);
                }
                _ => {
                    let line = format!("{mark}{number}\n");
                    added.push(line.clone());
                    lines.insert(at, line);
                }
            }
        }
        (lines, added)
    }

    /// Whatever two sides do: nothing that either wrote is missing afterwards, and without a clash
    /// it does not matter who was first.
    #[test]
    fn nothing_is_dropped() {
        let mut random = StdRng::seed_from_u64(7);
        for _ in 0..3000 {
            let base: Vec<String> = (0..random.gen_range(0..12))
                .map(|_| format!("{}\n", random.gen_range(0..6)))
                .collect();
            let (mine, my_lines) = changed(&mut random, &base, "m");
            let (theirs, their_lines) = changed(&mut random, &base, "t");
            let (base, mine, theirs) = (base.concat(), mine.concat(), theirs.concat());
            let merged = merge(&base, &mine, &theirs);
            let marked = merged.marked();
            for line in my_lines.iter().chain(&their_lines) {
                let was_kept = mine.contains(line.as_str()) || theirs.contains(line.as_str());
                assert!(
                    !was_kept || marked.contains(line.as_str()),
                    "{base:?} {mine:?} {theirs:?}"
                );
            }
            assert_eq!(merged.clean(), merge(&base, &theirs, &mine).clean());
        }
    }
}
