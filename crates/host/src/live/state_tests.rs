//! Random histories: people edit, rename, delete and replace at the same time, lose connections
//! and crash. In the end every copy has to be the same, and nothing anyone wrote may be missing.

use std::collections::{HashSet, VecDeque};

use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};

use super::*;

const ORIGINAL: &str = "one\ntwo\nthree\nfour\n";

fn text_content() -> Option<Content> {
    Some(Content {
        kind: Kind::Text,
        digest: [0; 32],
        size: ORIGINAL.len() as u64,
    })
}

fn bytes_content(mark: u32) -> Content {
    let mut digest = [0; 32];
    digest[..4].copy_from_slice(&mark.to_le_bytes());
    Content {
        kind: Kind::Bytes,
        digest,
        size: 4,
    }
}

fn mark_of(content: &Content) -> u32 {
    u32::from_le_bytes([
        content.digest[0],
        content.digest[1],
        content.digest[2],
        content.digest[3],
    ])
}

fn send(delta: &Delta) -> Vec<u8> {
    rmp_serde::to_vec(delta).unwrap()
}

fn receive(bytes: &[u8]) -> Delta {
    rmp_serde::from_slice(bytes).unwrap()
}

struct Person {
    state: State,
    online: bool,
    /// Messages on their way to the host and back. They arrive in order or not at all.
    to_host: VecDeque<Vec<u8>>,
    from_host: VecDeque<Vec<u8>>,
}

impl Person {
    /// Edits arrive after those they build on, so none may be left waiting.
    fn check(&mut self, delta: &Delta) {
        for edits in &delta.edits {
            if let Some(TextOf::Open(text)) = self.state.texts.get(&(delta.id, edits.version)) {
                assert!(!text.waits(), "waits after {delta:?}");
            }
        }
    }
}

struct World {
    random: StdRng,
    people: Vec<Person>,
    host: usize,
    replicas: u32,
    marks: u32,
    /// Everything anyone wrote, and what someone removed after seeing it.
    written: Vec<(FileId, String)>,
    removed: HashSet<String>,
}

impl World {
    fn new(seed: u64, people: usize) -> Self {
        let mut world = Self {
            random: StdRng::seed_from_u64(seed),
            people: Vec::new(),
            host: 0,
            replicas: 100,
            marks: 0,
            written: Vec::new(),
            removed: HashSet::new(),
        };
        for number in 0..people {
            world.replicas += 1;
            world.people.push(Person {
                state: State::new(world.replicas, &format!("Person {number}")),
                online: number == 0,
                to_host: VecDeque::new(),
                from_host: VecDeque::new(),
            });
        }
        for number in 0..4 {
            let id = 1000 + number;
            let path = format!("src/file{number}.txt");
            world.people[0]
                .state
                .create_as(id, &path, Form::default(), text_content());
        }
        world
    }

    fn share(&mut self, who: usize, delta: &Delta) {
        let bytes = send(delta);
        if who == self.host {
            for (number, person) in self.people.iter_mut().enumerate() {
                if number != who && person.online {
                    person.from_host.push_back(bytes.clone());
                }
            }
        } else if self.people[who].online {
            self.people[who].to_host.push_back(bytes);
        }
    }

    fn connect(&mut self, who: usize) {
        if who == self.host || self.people[who].online {
            return;
        }
        self.people[who].online = true;
        // Both compare what they have, and send what the other one lacks.
        let host = self.host;
        let differing: Vec<usize> = (0..GROUPS)
            .filter(|group| {
                self.people[host].state.groups()[*group] != self.people[who].state.groups()[*group]
            })
            .collect();
        for (from, to) in [(host, who), (who, host)] {
            for group in &differing {
                let mut members = self.people[from].state.group(*group);
                members.sort_unstable();
                for (id, digest) in members {
                    if self.people[to].state.digest_of(id) == Some(digest) {
                        continue;
                    }
                    let known = self.people[to].state.texts_known(id);
                    let whole = self.people[from].state.whole(id, &known).unwrap();
                    let bytes = send(&whole);
                    if from == host {
                        self.people[to].from_host.push_back(bytes);
                    } else {
                        self.people[from].to_host.push_back(bytes);
                    }
                }
            }
        }
    }

    fn disconnect(&mut self, who: usize) {
        self.people[who].online = false;
        self.people[who].to_host.clear();
        self.people[who].from_host.clear();
    }

    fn deliver(&mut self, who: usize) -> bool {
        if self.random.gen_bool(0.5) {
            if let Some(bytes) = self.people[who].from_host.pop_front() {
                let delta = receive(&bytes);
                self.people[who].state.merge(&delta);
                self.people[who].check(&delta);
                return true;
            }
        } else if let Some(bytes) = self.people[who].to_host.pop_front() {
            let delta = receive(&bytes);
            self.people[self.host].state.merge(&delta);
            self.people[self.host].check(&delta);
            for (number, person) in self.people.iter_mut().enumerate() {
                if number != who && number != self.host && person.online {
                    person.from_host.push_back(bytes.clone());
                }
            }
            return true;
        }
        false
    }

    /// The program starts again: a new replica with what was on the disk.
    fn restart(&mut self, who: usize) {
        if who == self.host {
            for number in 0..self.people.len() {
                self.disconnect(number);
            }
        } else {
            self.disconnect(who);
        }
        self.replicas += 1;
        let mut fresh = State::new(self.replicas, &format!("Person {who}"));
        let ids: Vec<_> = self.people[who].state.ids().collect();
        for id in ids {
            let whole = self.people[who].state.whole(id, &[]).unwrap();
            fresh.merge(&receive(&send(&whole)));
        }
        self.people[who].state = fresh;
    }

    fn some_file(&mut self, who: usize) -> Option<FileId> {
        let state = &self.people[who].state;
        let mut ids: Vec<_> = state
            .ids()
            .filter(|id| state.path_of(*id).is_some())
            .collect();
        ids.sort_unstable();
        ids.choose(&mut self.random).copied()
    }

    fn marks_in(&mut self, who: usize, id: FileId) -> Vec<String> {
        let state = &mut self.people[who].state;
        let versions: Vec<_> = state.get(id).unwrap().versions.clone();
        let mut marks = Vec::new();
        for version in versions {
            match version.content {
                Some(content) if content.kind == Kind::Bytes => {
                    marks.push(format!("<{}>", mark_of(&content)));
                }
                _ => {
                    if let Some(text) = state.open_text(id, version.at, ORIGINAL) {
                        let text = text.text();
                        marks.extend(
                            self.written
                                .iter()
                                .filter(|(_, mark)| text.contains(mark.as_str()))
                                .map(|(_, mark)| mark.clone()),
                        );
                    }
                }
            }
        }
        marks
    }

    fn act(&mut self, who: usize) {
        let Some(id) = self.some_file(who) else {
            return;
        };
        let choice = self.random.gen_range(0..100);
        let delta = match choice {
            0..60 => {
                let version = self.people[who].state.get(id).unwrap().shown().unwrap();
                let (at, content) = (version.at, version.content);
                if content.is_none_or(|content| content.kind != Kind::Text) {
                    return;
                }
                self.marks += 1;
                let mark = format!("<{}>", self.marks);
                let text = self.people[who].state.open_text(id, at, ORIGINAL).unwrap();
                let now = text.text();
                // Only between marks, so that a mark is there or not and never half there.
                let free: Vec<u32> = (0..=now.len())
                    .filter(|place| {
                        let before = &now[..*place];
                        before
                            .rfind('<')
                            .is_none_or(|open| before[open..].contains('>'))
                    })
                    .map(|place| u32::try_from(place).unwrap())
                    .collect();
                let place = *free.choose(&mut self.random).unwrap();
                let update = if self.random.gen_bool(0.2) {
                    // Someone removes what they see, and everything written in it.
                    let end = *free
                        .iter()
                        .filter(|end| **end >= place)
                        .nth(8)
                        .unwrap_or(&place);
                    let gone = &now[place as usize..end as usize];
                    for (_, mark) in &self.written {
                        if gone.contains(mark.as_str()) {
                            self.removed.insert(mark.clone());
                        }
                    }
                    text.splice(place, end - place, "")
                } else {
                    let update = text.splice(place, 0, &mark);
                    self.written.push((id, mark));
                    update
                };
                self.people[who].state.edit(id, at, update).unwrap()
            }
            60..75 => {
                let number = self.random.gen_range(0..5);
                let path = match self.random.gen_range(0..5) {
                    0 => format!("SRC/File{number}.txt"),
                    1 => "src".to_owned(),
                    2 => format!("src/file{number}.txt/inner{number}"),
                    3 => format!("lib/deep/{number}"),
                    _ => format!("src/file{number}.txt"),
                };
                self.people[who].state.rename(id, &path).unwrap()
            }
            75..85 => {
                for mark in self.marks_in(who, id) {
                    self.removed.insert(mark);
                }
                self.people[who].state.delete(id).unwrap()
            }
            85..93 => {
                let id = 2000 + u64::from(self.marks);
                self.marks += 1;
                let number = self.random.gen_range(0..5);
                self.people[who].state.create_as(
                    id,
                    &format!("src/file{number}.txt"),
                    Form::default(),
                    text_content(),
                )
            }
            _ => {
                for mark in self.marks_in(who, id) {
                    self.removed.insert(mark);
                }
                self.marks += 1;
                self.written.push((id, format!("<{}>", self.marks)));
                self.people[who]
                    .state
                    .replace(id, bytes_content(self.marks))
                    .unwrap()
            }
        };
        self.share(who, &delta);
    }

    fn settle(&mut self) {
        for who in 0..self.people.len() {
            self.connect(who);
        }
        loop {
            let waiting = self
                .people
                .iter()
                .any(|person| !person.to_host.is_empty() || !person.from_host.is_empty());
            if !waiting {
                break;
            }
            let who = self.random.gen_range(0..self.people.len());
            self.deliver(who);
        }
    }

    fn picture(&mut self, who: usize) -> Vec<(Arc<str>, FileId, String)> {
        let state = &mut self.people[who].state;
        let ids: Vec<_> = state.ids().collect();
        let mut picture = Vec::new();
        for id in ids {
            let Some(path) = state.path_of(id) else {
                continue;
            };
            assert_eq!(state.at_path(&path), Some(id), "{path}");
            let versions: Vec<_> = state
                .get(id)
                .unwrap()
                .current()
                .into_iter()
                .cloned()
                .collect();
            let mut all = String::new();
            for version in versions {
                match version.content.unwrap().kind {
                    Kind::Text => {
                        let text = state.open_text(id, version.at, ORIGINAL).unwrap();
                        assert!(!text.waits());
                        all.push_str(&text.text());
                    }
                    _ => all.push_str(&format!("<{}>", mark_of(&version.content.unwrap()))),
                }
                all.push('|');
            }
            picture.push((path, id, all));
        }
        picture.sort();
        picture
    }
}

fn play(seed: u64) {
    let mut world = World::new(seed, 5);
    for who in 1..5 {
        world.connect(who);
    }
    world.settle();
    for _ in 0..400 {
        let who = world.random.gen_range(0..5);
        match world.random.gen_range(0..100) {
            0..45 => world.act(who),
            45..90 => drop(world.deliver(who)),
            90..94 if who != world.host => world.disconnect(who),
            94..98 => world.connect(who),
            98 => world.restart(who),
            _ => {
                // The host is gone, and someone else takes over.
                for number in 0..5 {
                    world.disconnect(number);
                }
                world.host = who;
            }
        }
    }
    world.settle();
    let first = world.picture(0);
    let mut names = HashSet::new();
    for (path, ..) in &first {
        assert!(
            names.insert(name_key(path)),
            "seed {seed}: two files at {path}"
        );
        for folder in parents(path) {
            let taken = first
                .iter()
                .any(|(other, ..)| name_key(other) == name_key(folder));
            assert!(!taken, "seed {seed}: {folder} is a file and a folder");
        }
    }
    for who in 1..5 {
        assert_eq!(first, world.picture(who), "seed {seed}: copies differ");
        assert_eq!(
            world.people[0].state.groups(),
            world.people[who].state.groups(),
            "seed {seed}: digests differ"
        );
    }
    let all: String = first.iter().map(|(.., text)| text.as_str()).collect();
    for (id, mark) in &world.written {
        assert!(
            world.removed.contains(mark) || all.contains(mark.as_str()),
            "seed {seed}: {mark} in {id} is lost"
        );
    }
}

/// Seeds that failed once stay here.
#[test]
fn histories_that_failed_before() {
    for seed in [
        2_557_503_639,
        2_558_503_866,
        1,
        3_435_335_575,
        3_436_335_718,
        3_438_336_076,
    ] {
        play(seed);
    }
}

#[test]
fn copies_agree_and_nothing_is_lost() {
    let rounds: u64 = std::env::var("MARROW_ROUNDS")
        .ok()
        .and_then(|rounds| rounds.parse().ok())
        .unwrap_or(150);
    let start = u64::from(rand::random::<u32>());
    std::thread::scope(|scope| {
        for part in 0..4 {
            scope.spawn(move || {
                for seed in 0..rounds / 4 {
                    play(start + part * 1_000_000 + seed);
                }
            });
        }
    });
}

fn pair() -> (State, State, FileId) {
    let mut ann = State::new(10, "Ann");
    let mut bea = State::new(20, "Bea");
    bea.merge(&ann.create_as(1, "notes.txt", Form::default(), text_content()));
    (ann, bea, 1)
}

fn write(state: &mut State, id: FileId, words: &str) -> Delta {
    let at = state.get(id).unwrap().shown().unwrap().at;
    let update = state
        .open_text(id, at, ORIGINAL)
        .unwrap()
        .splice(0, 0, words);
    state.edit(id, at, update).unwrap()
}

#[test]
fn an_edited_file_survives_a_deletion_that_did_not_know() {
    let (mut ann, mut bea, id) = pair();
    let deletion = ann.delete(id).unwrap();
    let edit = write(&mut bea, id, "new ");
    assert!(ann.path_of(id).is_none());
    assert!(ann.merge(&edit).kept);
    assert!(bea.merge(&deletion).kept);
    assert_eq!(ann.path_of(id).as_deref(), Some("notes.txt"));
    // Deleting it again, now with the edit seen, does delete it.
    bea.merge(&ann.delete(id).unwrap());
    assert!(bea.path_of(id).is_none());
    ann.merge(&bea.restore(id).unwrap());
    assert!(ann.path_of(id).is_some());
}

#[test]
fn a_file_that_both_replaced_and_deleted_is_gone() {
    let mut ann = State::new(1, "Ann");
    let made = ann.create("a.bin", Form::default(), Some(bytes_content(1)));
    let id = made.id;
    let mut bea = State::new(2, "Bea");
    bea.merge(&made);
    let from_ann = [ann.replace(id, bytes_content(2)), ann.delete(id)].map(Result::unwrap);
    let from_bea = [bea.replace(id, bytes_content(3)), bea.delete(id)].map(Result::unwrap);
    from_bea.iter().for_each(|delta| drop(ann.merge(delta)));
    from_ann.iter().for_each(|delta| drop(bea.merge(delta)));
    assert_eq!(ann.path_of(id), None);
    assert_eq!(bea.path_of(id), None);
}

#[test]
fn an_edit_after_a_gap_does_not_hide_the_gap() {
    let (mut ann, mut bea, id) = pair();
    let first = write(&mut ann, id, "lost ");
    let second = write(&mut ann, id, "arrives ");
    assert!(bea.merge(&second).gap);
    assert_ne!(ann.digest_of(id), bea.digest_of(id));
    let known = bea.texts_known(id);
    let rest = ann.whole(id, &known).unwrap();
    assert!(!bea.merge(&rest).gap);
    assert_eq!(ann.digest_of(id), bea.digest_of(id));
    let at = ann.get(id).unwrap().shown().unwrap().at;
    let text = ann.text_of(id, at).unwrap().text();
    assert_eq!(bea.text_of(id, at).unwrap().text(), text);
    assert!(text.contains("lost ") && text.contains("arrives "));
    // Late, and already known.
    bea.merge(&first);
    assert_eq!(bea.text_of(id, at).unwrap().text(), text);
}

#[test]
fn an_edit_follows_a_moved_file() {
    let (mut ann, mut bea, id) = pair();
    let moved = ann.rename(id, "docs/notes.txt").unwrap();
    let edit = write(&mut bea, id, "new ");
    ann.merge(&edit);
    bea.merge(&moved);
    assert_eq!(bea.path_of(id).as_deref(), Some("docs/notes.txt"));
    let at = bea.get(id).unwrap().shown().unwrap().at;
    assert!(bea.text_of(id, at).unwrap().text().starts_with("new one"));
}

#[test]
fn files_of_one_name_get_two() {
    let (mut ann, mut bea, _) = pair();
    let a = ann.create_as(2, "Readme.md", Form::default(), text_content());
    let b = bea.create_as(3, "README.md", Form::default(), text_content());
    let more = bea.create_as(4, "README.md", Form::default(), text_content());
    for delta in [&b, &more] {
        ann.merge(delta);
    }
    bea.merge(&a);
    for state in [&ann, &bea] {
        assert_eq!(state.path_of(2).as_deref(), Some("Readme.md"));
        assert_eq!(state.path_of(3).as_deref(), Some("README (Bea).md"));
        assert_eq!(state.path_of(4).as_deref(), Some("README (Bea 2).md"));
        assert_eq!(state.at_path("readme (bea).md"), Some(3));
    }
}

#[test]
fn folders_moved_into_each_other_keep_their_files() {
    let mut ann = State::new(10, "Ann");
    let mut bea = State::new(20, "Bea");
    for (id, path) in [(1, "a/x"), (2, "b/y")] {
        bea.merge(&ann.create_as(id, path, Form::default(), text_content()));
    }
    let a = ann.rename(1, "b/a/x").unwrap();
    let b = bea.rename(2, "a/b/y").unwrap();
    ann.merge(&b);
    bea.merge(&a);
    for state in [&ann, &bea] {
        assert_eq!(state.path_of(1).as_deref(), Some("b/a/x"));
        assert_eq!(state.path_of(2).as_deref(), Some("a/b/y"));
    }
}

#[test]
fn bytes_replaced_on_both_sides_are_both_kept_until_someone_chooses() {
    let (mut ann, mut bea, id) = pair();
    let a = ann.replace(id, bytes_content(7)).unwrap();
    let b = bea.replace(id, bytes_content(8)).unwrap();
    ann.merge(&b);
    bea.merge(&a);
    assert_eq!(ann.get(id).unwrap().current().len(), 2);
    assert_eq!(
        ann.get(id).unwrap().current(),
        bea.get(id).unwrap().current()
    );
    bea.merge(&ann.replace(id, bytes_content(7)).unwrap());
    assert_eq!(bea.get(id).unwrap().current().len(), 1);
}

#[test]
fn being_renamed_to_the_same_name_tells_whoever_wants_it_too() {
    let mut state = State::new(2, "Ann");
    let content = |n: u8| Content {
        kind: Kind::Bytes,
        digest: [n; 32],
        size: 1,
    };
    let first = state.create("a.txt", Form::default(), Some(content(1))).id;
    let second = state.create("a.txt", Form::default(), Some(content(2))).id;
    assert_eq!(state.path_of(first).as_deref(), Some("a.txt"));
    state.take_affected();
    state.rename(first, "a.txt").unwrap();
    assert_eq!(state.path_of(second).as_deref(), Some("a.txt"));
    assert!(state.take_affected().contains(&second));
}
