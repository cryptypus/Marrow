//! The text of one file as a `yrs` document, which merges edits made at the same time.
//!
//! Every copy of a file that nobody edited yet makes the same document from the same text, because
//! the text is put in under a fixed name. So a file needs no history until its first edit.

use std::sync::Arc;

use similar::{ChangeTag, TextDiff};
use yrs::{
    Doc, GetString, OffsetKind, Options, ReadTxn, StateVector, Text as _, Transact, Update,
    updates::{decoder::Decode, encoder::Encode},
};

use crate::{Error, Result};

const KEY: &str = "content";
/// Who "typed" the text a file had before it was live. Nobody else may use this number.
pub const SEED: u32 = 1;

pub struct Text {
    doc: Doc,
}

fn broken(error: impl std::fmt::Display) -> Error {
    Error::unknown(format!("An edit could not be read: {error}"))
}

impl Text {
    /// `replica` must be new for every start of the program, or edits could be mistaken for others.
    pub fn empty(replica: u32) -> Self {
        let doc = Doc::with_options(Options {
            client_id: u64::from(replica),
            offset_kind: OffsetKind::Utf16,
            ..Options::default()
        });
        doc.get_or_insert_text(KEY);
        Self { doc }
    }

    pub fn seeded(replica: u32, text: &str) -> Self {
        let mut made = Self::empty(replica);
        made.seed(text);
        made
    }

    pub fn from_state(replica: u32, state: &[u8]) -> Result<Self> {
        let mut made = Self::empty(replica);
        made.apply(state)?;
        Ok(made)
    }

    /// Puts in the text from before the first edit. Edits that came earlier then find their place.
    pub fn seed(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let seed = Self::empty(SEED);
        let content = seed.doc.get_or_insert_text(KEY);
        content.insert(&mut seed.doc.transact_mut(), 0, text);
        let state = seed.state();
        if let Ok(update) = Update::decode_v1(&state) {
            let _ = self.doc.transact_mut().apply_update(update);
        }
    }

    pub fn apply(&mut self, update: &[u8]) -> Result<()> {
        let update = Update::decode_v1(update).map_err(broken)?;
        self.doc.transact_mut().apply_update(update).map_err(broken)
    }

    pub fn text(&self) -> String {
        let read = self.doc.transact();
        read.get_text(KEY)
            .map(|text| text.get_string(&read))
            .unwrap_or_default()
    }

    /// Whether edits wait for something that has not arrived.
    pub fn waits(&self) -> bool {
        let read = self.doc.transact();
        let store = read.store();
        store.pending_update().is_some() || store.pending_ds().is_some()
    }

    /// Whether the text from before the first edit is in it.
    pub fn is_seeded(&self) -> bool {
        self.doc.transact().state_vector().get(&u64::from(SEED)) > 0
    }

    pub fn state(&self) -> Vec<u8> {
        self.missing(&[]).unwrap_or_default()
    }

    /// What is known here, to ask others for the rest.
    pub fn known(&self) -> Vec<u8> {
        self.doc.transact().state_vector().encode_v1()
    }

    /// Everything that someone who knows `known` does not have.
    pub fn missing(&self, known: &[u8]) -> Result<Vec<u8>> {
        let vector = if known.is_empty() {
            StateVector::default()
        } else {
            StateVector::decode_v1(known).map_err(broken)?
        };
        Ok(self.doc.transact().encode_state_as_update_v1(&vector))
    }

    /// Replaces text at a place counted in UTF-16 units, as Monaco counts. Returns the edit.
    pub fn splice(&mut self, at: u32, delete: u32, insert: &str) -> Vec<u8> {
        self.splices(&[(at, delete, insert)])
    }

    /// Several replacements at once. Places are those before any of them, in rising order.
    pub fn splices(&mut self, edits: &[(u32, u32, &str)]) -> Vec<u8> {
        let content = self.doc.get_or_insert_text(KEY);
        let mut change = self.doc.transact_mut();
        for (at, delete, insert) in edits.iter().rev() {
            if *delete > 0 {
                content.remove_range(&mut change, *at, *delete);
            }
            if !insert.is_empty() {
                content.insert(&mut change, *at, insert);
            }
        }
        change.encode_update_v1()
    }

    /// Changes the text to `wanted` with small edits, so that edits of others survive beside them.
    pub fn change_to(&mut self, wanted: &str) -> Option<Vec<u8>> {
        let now = self.text();
        if now == wanted {
            return None;
        }
        let edits = differences(&now, wanted);
        let edits: Vec<_> = edits
            .iter()
            .map(|edit| (edit.at, edit.delete, edit.insert.as_str()))
            .collect();
        Some(self.splices(&edits))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edit {
    pub at: u32,
    pub delete: u32,
    pub insert: String,
}

fn units(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

/// Letter by letter, for parts that are mostly the same, such as after a formatter. Then what
/// others typed between those letters stays where it belongs.
fn within(edits: &mut Vec<Edit>, start: u32, old: &str, new: &str) -> bool {
    if old.is_empty() || new.is_empty() || old.len() + new.len() > 4000 {
        return false;
    }
    let diff = TextDiff::configure()
        .timeout(std::time::Duration::from_millis(20))
        .diff_chars(old, new);
    if diff.ratio() < 0.7 {
        return false;
    }
    let mut at = start;
    let mut open: Option<Edit> = None;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Equal => {
                edits.extend(open.take());
                at += units(change.value());
            }
            tag => {
                let edit = open.get_or_insert_with(|| Edit {
                    at,
                    delete: 0,
                    insert: String::new(),
                });
                if tag == ChangeTag::Insert {
                    edit.insert.push_str(change.value());
                } else {
                    edit.delete += units(change.value());
                    at += units(change.value());
                }
            }
        }
    }
    edits.extend(open);
    true
}

/// Line by line, with what is equal at both ends of a changed part left alone.
pub fn differences(old: &str, new: &str) -> Vec<Edit> {
    let mut edits = Vec::new();
    let mut at = 0;
    let (mut gone, mut come) = (String::new(), String::new());
    let diff = TextDiff::configure()
        .timeout(std::time::Duration::from_millis(500))
        .diff_lines(old, new);
    let mut flush = |at: &mut u32, gone: &mut String, come: &mut String| {
        if gone.is_empty() && come.is_empty() {
            return;
        }
        let same_start: usize = gone
            .chars()
            .zip(come.chars())
            .take_while(|(a, b)| a == b)
            .map(|(a, _)| a.len_utf8())
            .sum();
        let same_end: usize = gone[same_start..]
            .chars()
            .rev()
            .zip(come[same_start..].chars().rev())
            .take_while(|(a, b)| a == b)
            .map(|(a, _)| a.len_utf8())
            .sum();
        let start = *at + units(&gone[..same_start]);
        let (old, new) = (
            &gone[same_start..gone.len() - same_end],
            &come[same_start..come.len() - same_end],
        );
        if !within(&mut edits, start, old, new) {
            edits.push(Edit {
                at: start,
                delete: units(old),
                insert: new.to_owned(),
            });
        }
        *at += units(gone);
        gone.clear();
        come.clear();
    };
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Equal => {
                flush(&mut at, &mut gone, &mut come);
                at += units(change.value());
            }
            ChangeTag::Delete => gone.push_str(change.value()),
            ChangeTag::Insert => come.push_str(change.value()),
        }
    }
    flush(&mut at, &mut gone, &mut come);
    edits
}

/// One text with everything that is in either, where nobody knows which came first.
pub fn both(old: &str, new: &str) -> String {
    let units: Vec<u16> = old.encode_utf16().collect();
    let mut whole = Vec::with_capacity(units.len());
    let mut at = 0;
    for edit in differences(old, new) {
        let end = (edit.at + edit.delete) as usize;
        whole.extend_from_slice(&units[at..end]);
        whole.extend(edit.insert.encode_utf16());
        at = end;
    }
    whole.extend_from_slice(&units[at..]);
    String::from_utf16_lossy(&whole)
}

/// How a text is written on the disk. The text itself always has plain line breaks here.
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize,
)]
pub struct Form {
    pub crlf: bool,
    pub bom: bool,
    pub executable: bool,
}

/// More than this is kept as whole versions, because merging it would be slow.
pub const LARGEST: usize = 4 * 1024 * 1024;

/// The text of a file, or `None` if its bytes have to stay as they are.
pub fn read(bytes: &[u8]) -> Option<(Arc<str>, Form)> {
    if bytes.len() > LARGEST || bytes[..bytes.len().min(8000)].contains(&0) {
        return None;
    }
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let text = std::str::from_utf8(if bom { &bytes[3..] } else { bytes }).ok()?;
    let breaks = text.matches('\n').count();
    let crlf = breaks > 0 && text.matches("\r\n").count() * 2 > breaks;
    let form = Form {
        crlf,
        bom,
        executable: false,
    };
    let text = if text.contains('\r') {
        text.replace("\r\n", "\n").replace('\r', "\n").into()
    } else {
        text.into()
    };
    Some((text, form))
}

pub fn write(text: &str, form: Form) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(text.len() + 3);
    if form.bom {
        bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
    }
    if form.crlf {
        bytes.extend_from_slice(text.replace('\n', "\r\n").as_bytes());
    } else {
        bytes.extend_from_slice(text.as_bytes());
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_made_apart_from_the_same_text_are_one_document() {
        let mut ann = Text::seeded(10, "one\ntwo\n");
        let mut bea = Text::seeded(20, "one\ntwo\n");
        let a = ann.splice(0, 0, "A");
        let b = bea.splice(8, 0, "B");
        ann.apply(&b).unwrap();
        bea.apply(&a).unwrap();
        assert_eq!(ann.text(), "Aone\ntwo\nB");
        assert_eq!(ann.text(), bea.text());
    }

    #[test]
    fn an_edit_may_come_before_the_text() {
        let mut ann = Text::seeded(10, "hello");
        let edit = ann.splice(5, 0, " you");
        let mut bea = Text::empty(20);
        bea.apply(&edit).unwrap();
        assert!(bea.waits());
        bea.seed("hello");
        assert_eq!(bea.text(), "hello you");
        assert!(!bea.waits());
    }

    /// Why nothing is applied before the original text is there. If the library learns to keep
    /// such removals, the care in `state.rs` can go.
    #[test]
    fn the_library_forgets_removals_in_a_text_it_does_not_have() {
        let removal = Text::seeded(10, "hello").splice(0, 4, "");
        let mut bea = Text::empty(20);
        bea.apply(&removal).unwrap();
        assert!(!bea.waits() && !bea.is_seeded());
        bea.seed("hello");
        assert_eq!(bea.text(), "hello");
    }

    #[test]
    fn a_rewritten_file_leaves_the_edits_of_others_alone() {
        let old = "a = 1\nb = 2\nc = 3\n";
        let mut formatter = Text::seeded(10, old);
        let mut typing = Text::seeded(20, old);
        let formatted = formatter.change_to("a=1\nb = 2\nc=3\n").unwrap();
        typing.splice(11, 0, "0");
        typing.apply(&formatted).unwrap();
        assert_eq!(typing.text(), "a=1\nb = 20\nc=3\n");
    }

    #[test]
    fn both_texts_are_in_one() {
        assert_eq!(both("😀 a\nb\nc\n", "😀 a\nx\nc\nd\n"), "😀 a\nbx\nc\nd\n");
        assert_eq!(
            both("<1>one\ntwo\n", "one\ntwo\nend\n"),
            "<1>one\ntwo\nend\n"
        );
        assert_eq!(both("", "a"), "a");
        assert_eq!(both("a", ""), "a");
    }

    #[test]
    fn differences_count_like_monaco() {
        let mut text = Text::seeded(10, "😀 a\nb\n");
        text.change_to("😀 ac\n😀b\n");
        assert_eq!(text.text(), "😀 ac\n😀b\n");
    }

    #[test]
    fn bytes_come_back_as_they_were() {
        for bytes in [&b"a\r\nb\r\n"[..], b"a\nb", b"", b"\xef\xbb\xbfa\n"] {
            let (text, form) = read(bytes).unwrap();
            assert!(!text.contains('\r'));
            assert_eq!(write(&text, form), bytes);
        }
        assert!(read(b"caf\xe9").is_none());
        assert!(read(b"a\0b").is_none());
    }
}
