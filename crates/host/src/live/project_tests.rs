use std::collections::BTreeMap;

use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};
use tempfile::TempDir;

use super::*;

struct Computer {
    folder: TempDir,
    project: Project,
    /// Takes the project's place while the project is shared between threads.
    spare: Option<Project>,
    name: String,
}

impl Computer {
    fn new(name: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("project")).unwrap();
        let project = Self::start(folder.path(), name);
        fs::create_dir_all(folder.path().join("spare/project")).unwrap();
        let spare = Self::start(&folder.path().join("spare"), name);
        Self {
            folder,
            project,
            spare: Some(spare),
            name: name.to_owned(),
        }
    }

    fn start(folder: &Path, name: &str) -> Project {
        Project::open(
            &folder.join("project"),
            &folder.join("data"),
            name,
            FilterConfig::default(),
        )
        .unwrap()
    }

    fn at(&self, path: &str) -> PathBuf {
        self.folder.path().join("project").join(path)
    }

    /// Another program writes a file.
    fn put(&self, path: &str, bytes: impl AsRef<[u8]>) {
        fs::create_dir_all(self.at(path).parent().unwrap()).unwrap();
        let old = fs::metadata(self.at(path)).map(|meta| share::modified(&meta));
        loop {
            fs::write(self.at(path), bytes.as_ref()).unwrap();
            // Two writes within one tick of the disk's clock would look like one.
            let new = share::modified(&fs::metadata(self.at(path)).unwrap());
            if old.as_ref().ok() != Some(&new) {
                break;
            }
        }
    }

    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.at(path)).unwrap()
    }

    fn scan(&mut self) {
        let entries = share::scan(&mut self.project.rules, "");
        let project = std::mem::replace(&mut self.project, self.spare.take().unwrap());
        let shared = Shared::new(project);
        Project::scanned(&shared, &entries, |_| {});
        let project = shared.into_inner();
        self.spare = Some(std::mem::replace(&mut self.project, project));
        while let Some((id, place)) = self.project.next_unread(None) {
            let bytes = fs::read(&place).unwrap();
            let modified = share::modified(&fs::metadata(&place).unwrap());
            self.project.read(id, &Ready::new(bytes), modified);
        }
    }

    /// As if the watcher had seen everything, and the time for being gone had passed.
    fn notice(&mut self) {
        self.scan();
        for since in self.project.gone.values_mut() {
            *since = Instant::now().checked_sub(REALLY_GONE).unwrap();
        }
        self.project.settle();
    }

    fn write(&mut self) {
        for _ in 0..10_000 {
            let Some(job) = self.project.next_job(None) else {
                return;
            };
            let outcome = job.run();
            self.project.finish(job, outcome);
            assert_eq!(self.project.failures(), [], "{}", self.name);
        }
        panic!("{} never finishes writing", self.name);
    }

    fn restart(&mut self, cleanly: bool) {
        if cleanly {
            self.project.close().unwrap();
        }
        let mut old = std::mem::replace(&mut self.project, self.spare.take().unwrap());
        old.release();
        drop(old);
        let new = Self::start(self.folder.path(), &self.name);
        self.spare = Some(std::mem::replace(&mut self.project, new));
        // What was not written yet comes before looking for changes.
        self.write();
        self.notice();
    }

    fn type_in(&mut self, path: &str, at: u32, words: &str) {
        assert!(self.try_type_in(path, at, words), "{path} is not open");
    }

    /// `false` if the file was just deleted by someone, which a window would know.
    fn try_type_in(&mut self, path: &str, at: u32, words: &str) -> bool {
        let Some(opened) = self.project.open_text(path) else {
            return false;
        };
        // The window has a document of its own.
        let window = super::super::random::<u32>().max(2);
        let mut window = Text::from_state(window, &opened.state).unwrap();
        let update = window.splice(at, 0, words);
        self.project
            .edit(opened.file, opened.version, update)
            .unwrap();
        true
    }

    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        let mut rules = Rules::new(&self.project.root, FilterConfig::default());
        share::scan(&mut rules, "")
            .into_iter()
            .filter(|entry| !entry.folder)
            .map(|entry| (entry.path.clone(), fs::read(self.at(&entry.path)).unwrap()))
            .collect()
    }
}

/// Gives each the changes of the other, and the bytes that are missing.
fn meet(all: &mut [&mut Computer]) {
    for _ in 0..20 {
        let mut quiet = true;
        for from in 0..all.len() {
            let deltas = all[from].project.take_outgoing();
            let by = all[from].name.clone();
            quiet &= deltas.is_empty();
            for (to, computer) in all.iter_mut().enumerate() {
                if to != from {
                    for delta in &deltas {
                        computer.project.allows(delta).unwrap();
                        computer.project.merge(delta, &by, None);
                    }
                }
            }
        }
        for to in 0..all.len() {
            let missing: Vec<_> = all[to].project.missing().collect();
            for (id, at) in missing {
                for from in 0..all.len() {
                    if from != to
                        && let Some(bytes) = all[from].project.give(id, at)
                    {
                        all[to].project.receive(id, at, Ready::new(bytes)).unwrap();
                        quiet = false;
                        break;
                    }
                }
            }
            all[to].write();
        }
        if quiet {
            break;
        }
    }
}

fn exchange_all(a: &mut Computer, b: &mut Computer) {
    for (from, to) in [(true, false), (false, true)] {
        let (from, to) = if from {
            (&mut *a, &mut *b)
        } else {
            let _ = to;
            (&mut *b, &mut *a)
        };
        from.project.take_outgoing();
        let mut ids: Vec<_> = from.project.state.ids().collect();
        ids.sort_unstable();
        for id in ids {
            if from.project.state.digest_of(id) == to.project.state.digest_of(id) {
                continue;
            }
            let known = to.project.state.texts_known(id);
            let whole = from.project.state.whole(id, &known).unwrap();
            let by = from.name.clone();
            to.project.merge(&whole, &by, Some("other"));
        }
    }
    meet(&mut [a, b]);
}

fn pair(files: &[(&str, &str)]) -> (Computer, Computer) {
    let mut ann = Computer::new("Ann");
    for (path, text) in files {
        ann.put(path, text);
    }
    ann.scan();
    let mut bea = Computer::new("Bea");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.files(), bea.files());
    (ann, bea)
}

#[test]
fn a_project_arrives_byte_for_byte() {
    let mut ann = Computer::new("Ann");
    ann.put("a.txt", "one\r\ntwo\r\n");
    ann.put("bom.txt", b"\xef\xbb\xbfx\n");
    ann.put("latin.txt", b"caf\xe9\n");
    ann.put("picture.png", b"\x89PNG\0\x01");
    ann.put("mixed.txt", "a\r\nb\n");
    ann.put("deep/er/file", "x");
    ann.put("empty", "");
    ann.put(".env", "SECRET=1");
    fs::create_dir(ann.at("nothing in it")).unwrap();
    ann.scan();
    let mut bea = Computer::new("Bea");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.files(), bea.files());
    assert_eq!(bea.files().len(), 7);
    assert!(!bea.at(".env").exists());
    assert!(bea.at("nothing in it").is_dir());
}

#[test]
fn typing_reaches_the_other_disk_with_its_line_breaks() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\r\ntwo\r\n")]);
    ann.type_in("a.txt", 4, "and ");
    bea.type_in("a.txt", 0, "zero\n");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.text("a.txt"), "zero\r\none\r\nand two\r\n");
    assert_eq!(ann.files(), bea.files());
}

#[test]
fn a_formatter_does_not_undo_what_is_typed_meanwhile() {
    let (mut ann, mut bea) = pair(&[("a.js", "let a=1\nlet b=2\nlet c=3\n")]);
    ann.type_in("a.js", 0, "// new\n");
    ann.write();
    // It has read the file, and writes while more is typed.
    ann.type_in("a.js", 7, "// newer\n");
    ann.put("a.js", "// new\nlet a = 1;\nlet b=2\nlet c = 3;\n");
    ann.write();
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(
        ann.text("a.js"),
        "// new\n// newer\nlet a = 1;\nlet b=2\nlet c = 3;\n"
    );
    assert_eq!(ann.files(), bea.files());
}

#[test]
fn a_formatter_that_was_slow_does_not_undo_the_last_write() {
    let (mut ann, _bea) = pair(&[("a.js", "let a=1\n")]);
    ann.type_in("a.js", 8, "let b=2\n");
    ann.write();
    // It reads this, and is not done before more is typed and written.
    ann.type_in("a.js", 16, "let c=3\n");
    ann.write();
    ann.put("a.js", "let a = 1\nlet b = 2\n");
    ann.notice();
    ann.write();
    assert_eq!(ann.text("a.js"), "let a = 1\nlet b = 2\nlet c=3\n");
    // Going back to exactly what was there before is meant.
    ann.type_in("a.js", 0, "// x\n");
    ann.write();
    ann.put("a.js", "let a = 1\nlet b = 2\nlet c=3\n");
    ann.notice();
    assert_eq!(
        ann.project.text_at("a.js").unwrap(),
        "let a = 1\nlet b = 2\nlet c=3\n"
    );
}

#[test]
fn going_back_leaves_nothing_of_what_was_typed_in_steps() {
    let (mut ann, _bea) = pair(&[("a.txt", "first\n")]);
    ann.type_in("a.txt", 0, "brok");
    ann.write();
    ann.type_in("a.txt", 4, "en ");
    ann.write();
    // It looks more like what was there half way than like the newest text.
    ann.put("a.txt", "first\n");
    ann.notice();
    assert_eq!(ann.project.text_at("a.txt").unwrap(), "first\n");

    // The same for a backup of something that was never written like this.
    ann.type_in("a.txt", 0, "brok");
    ann.write();
    ann.type_in("a.txt", 4, "en ");
    ann.write();
    ann.project.goes_back();
    ann.put("a.txt", "the first\n");
    ann.notice();
    assert_eq!(ann.project.text_at("a.txt").unwrap(), "the first\n");
}

#[test]
fn the_first_key_press_survives_a_change_by_another_program() {
    let (mut ann, _bea) = pair(&[("a.txt", "a\n")]);
    ann.type_in("a.txt", 0, "typed ");
    ann.put("a.txt", "a\nb\n");
    ann.notice();
    ann.write();
    assert_eq!(ann.text("a.txt"), "typed a\nb\n");
}

#[test]
fn deleting_a_file_does_not_delete_what_was_just_typed() {
    let (mut ann, mut bea) = pair(&[("a.txt", "a\n")]);
    ann.type_in("a.txt", 0, "typed ");
    fs::remove_file(ann.at("a.txt")).unwrap();
    ann.notice();
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.text("a.txt"), "typed a\n");
    assert_eq!(bea.text("a.txt"), "typed a\n");
}

#[test]
fn moves_and_deletions_by_other_programs() {
    let (mut ann, mut bea) = pair(&[("src/a.txt", "a"), ("src/b.txt", "b"), ("c.txt", "c")]);
    let id = bea.project.id_at("src/a.txt").unwrap();
    fs::rename(ann.at("src"), ann.at("lib")).unwrap();
    fs::remove_file(ann.at("c.txt")).unwrap();
    ann.notice();
    // Written before the move is known.
    bea.type_in("src/a.txt", 1, "!");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(bea.project.id_at("lib/a.txt"), Some(id));
    assert_eq!(ann.text("lib/a.txt"), "a!");
    assert!(!bea.at("src").exists() && !bea.at("c.txt").exists());
    assert_eq!(ann.files(), bea.files());
}

#[test]
fn an_edited_file_that_someone_deleted_comes_back_and_both_are_told() {
    let (mut ann, mut bea) = pair(&[("a.txt", "a")]);
    fs::remove_file(ann.at("a.txt")).unwrap();
    ann.notice();
    bea.type_in("a.txt", 1, "!");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.text("a.txt"), "a!");
    for computer in [&ann, &bea] {
        let entry = computer.project.history.entries.last().unwrap();
        assert_eq!((entry.event, entry.path.as_str()), (Event::Kept, "a.txt"));
    }
    let number = ann.project.history.entries.last().unwrap().number;
    ann.project.undo(number, None).unwrap();
    meet(&mut [&mut ann, &mut bea]);
    assert!(ann.files().is_empty() && bea.files().is_empty());
}

#[test]
fn files_of_one_name_both_stay() {
    let (mut ann, mut bea) = pair(&[("x", "")]);
    ann.put("Notes.txt", "from Ann");
    ann.notice();
    bea.put("notes.txt", "from Bea");
    bea.notice();
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.files(), bea.files());
    // Neither was first, so either may have got the name.
    if ann.at("notes (Bea).txt").exists() {
        assert_eq!(ann.text("Notes.txt"), "from Ann");
        assert_eq!(ann.text("notes (Bea).txt"), "from Bea");
    } else {
        assert_eq!(ann.text("Notes (Ann).txt"), "from Ann");
        assert_eq!(ann.text("notes.txt"), "from Bea");
    }
    for computer in [&ann, &bea] {
        let entry = computer.project.history.entries.last().unwrap();
        assert_eq!(entry.event, Event::SameName);
    }
}

#[test]
fn a_file_moved_to_the_name_of_a_deleted_one_does_not_stop_anything() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\n"), ("b.txt", "two\n"), ("c.txt", "three\n")]);
    fs::remove_file(ann.at("a.txt")).unwrap();
    ann.project.touched(&["a.txt".to_owned()]);
    fs::rename(ann.at("b.txt"), ann.at("a.txt")).unwrap();
    ann.project.moved("b.txt", "a.txt");
    ann.project.settle();
    exchange_all(&mut ann, &mut bea);
    bea.type_in("a.txt", 0, "bea ");
    bea.type_in("c.txt", 0, "bea ");
    exchange_all(&mut ann, &mut bea);
    for one in [&ann, &bea] {
        assert_eq!(one.text("a.txt"), "bea two\n");
        assert_eq!(one.text("c.txt"), "bea three\n");
        assert_eq!(one.files().len(), 2);
    }
}

#[test]
fn a_change_after_a_crash_does_not_remove_what_was_not_written_yet() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\ntwo\nthree\n")]);
    bea.type_in("a.txt", 0, "bea ");
    exchange_all(&mut ann, &mut bea);
    assert_eq!(ann.text("a.txt"), "bea one\ntwo\nthree\n");
    // This arrives, but the program ends before it is in the file.
    ann.type_in("a.txt", 0, "ann ");
    let mut old = std::mem::replace(&mut ann.project, ann.spare.take().unwrap());
    old.release();
    drop(old);
    let new = Computer::start(ann.folder.path(), "Ann");
    ann.spare = Some(std::mem::replace(&mut ann.project, new));
    for round in 1..3 {
        let text = ann.text("a.txt");
        ann.put("a.txt", format!("{text}program {round}\n"));
        ann.notice();
    }
    exchange_all(&mut ann, &mut bea);
    for one in [&ann, &bea] {
        assert_eq!(
            one.text("a.txt"),
            "ann bea one\ntwo\nthree\nprogram 1\nprogram 2\n"
        );
    }
}

#[test]
fn deleting_a_picture_does_not_delete_a_newer_one() {
    let (mut ann, mut bea) = pair(&[("a.bin", "\0old")]);
    bea.put("a.bin", "\0new");
    bea.notice();
    fs::remove_file(ann.at("a.bin")).unwrap();
    ann.project.touched(&["a.bin".to_owned()]);
    // The new one arrives before Marrow is sure that the old one was deleted.
    let (one, other) = (&mut ann.project, &mut bea.project);
    for delta in other.take_outgoing() {
        one.merge(&delta, "Bea", None);
    }
    ann.notice();
    exchange_all(&mut ann, &mut bea);
    for one in [&ann, &bea] {
        assert_eq!(one.text("a.bin"), "\0new");
    }
}

#[test]
fn a_new_name_seen_before_the_old_one_is_missed_is_a_move() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\n"), ("b.txt", "two\n")]);
    fs::rename(ann.at("a.txt"), ann.at("c.txt")).unwrap();
    ann.project.touched(&["c.txt".to_owned()]);
    ann.type_in("c.txt", 0, "ann ");
    ann.project.moved("a.txt", "c.txt");
    exchange_all(&mut ann, &mut bea);
    for one in [&ann, &bea] {
        assert_eq!(one.text("c.txt"), "ann one\n");
        assert_eq!(one.files().len(), 2);
    }
}

#[test]
fn moving_a_stale_file_after_a_delete_does_not_duplicate_edits() {
    let (mut ann, mut bea) = pair(&[("a.txt", "<7>one\n")]);
    let mut cat = Computer::new("Cat");
    exchange_all(&mut ann, &mut cat);
    ann.type_in("a.txt", 0, "<16>");
    ann.write();
    // Propagate the edit without writing the other disks.
    for delta in ann.project.take_outgoing() {
        bea.project.merge(&delta, "Ann", None);
        cat.project.merge(&delta, "Ann", None);
    }
    fs::remove_file(ann.at("a.txt")).unwrap();
    ann.notice();
    let deleted = ann.project.take_outgoing();
    for delta in &deleted {
        bea.project.merge(delta, "Ann", None);
    }
    cat.type_in("a.txt", 0, "<concurrent>");
    for delta in &deleted {
        cat.project.merge(delta, "Ann", None);
    }
    fs::rename(bea.at("a.txt"), bea.at("c.txt")).unwrap();
    bea.project.touched(&["c.txt".to_owned()]);
    bea.project.moved("a.txt", "c.txt");
    meet(&mut [&mut ann, &mut bea, &mut cat]);
    assert_eq!(ann.files(), cat.files());
    assert_eq!(ann.files(), bea.files());
    let all: Vec<u8> = ann.files().into_values().flatten().collect();
    let all = String::from_utf8_lossy(&all);
    assert_eq!(all.matches("<7>").count(), 1, "{all:?}");
    assert_eq!(all.matches("<concurrent>").count(), 1, "{all:?}");
}

#[test]
fn a_write_job_that_was_planned_before_a_move_does_not_recreate_the_source() {
    let (mut ann, _bea) = pair(&[("src/0.txt", "<7>one\n")]);
    ann.type_in("src/0.txt", 0, "<16>");
    let job = ann.project.next_job(None).unwrap();
    // Someone moves the file while the write job is in flight.
    fs::create_dir_all(ann.at("lib")).unwrap();
    fs::rename(ann.at("src/0.txt"), ann.at("lib/3.txt")).unwrap();
    ann.project.moved("src/0.txt", "lib/3.txt");
    let outcome = job.run();
    ann.project.finish(job, outcome);
    ann.write();
    assert!(!ann.at("src/0.txt").exists(), "{:?}", ann.files());
    assert_eq!(ann.text("lib/3.txt"), "<16><7>one\n");
    assert_eq!(ann.files().len(), 1);
    assert_eq!(ann.project.disagreements(), Vec::<String>::new());
}

#[test]
fn a_remove_job_that_finishes_after_a_move_keeps_the_moved_file() {
    let (mut ann, mut bea) = pair(&[("src/0.txt", "<7>one\n")]);
    let mut cat = Computer::new("Cat");
    exchange_all(&mut ann, &mut cat);
    // Cat edits the file, then moves it, before Ann has seen either change.
    cat.type_in("src/0.txt", 0, "<16>");
    fs::create_dir_all(cat.at("lib")).unwrap();
    fs::rename(cat.at("src/0.txt"), cat.at("lib/3.txt")).unwrap();
    cat.project.moved("src/0.txt", "lib/3.txt");
    let moved = cat.project.take_outgoing();
    // Bea deletes the file without having seen Cat's change.
    fs::remove_file(bea.at("src/0.txt")).unwrap();
    bea.notice();
    let deleted = bea.project.take_outgoing();
    for delta in &deleted {
        ann.project.merge(delta, "Bea", None);
    }
    let job = ann.project.next_job(None).unwrap();
    let id = job.file;
    // Ann learns of the move and the edit while the remove job is in flight.
    for delta in &moved {
        ann.project.merge(delta, "Cat", None);
    }
    fs::create_dir_all(ann.at("lib")).unwrap();
    fs::rename(ann.at("src/0.txt"), ann.at("lib/3.txt")).unwrap();
    ann.project.moved("src/0.txt", "lib/3.txt");
    let outcome = job.run();
    ann.project.finish(job, outcome);
    assert_eq!(
        ann.project.seen.get(&id).map(|seen| seen.path.clone()),
        Some("lib/3.txt".to_owned()),
        "the moved file was forgotten"
    );
    ann.write();
    assert!(!ann.at("src/0.txt").exists());
    let text = ann.text("lib/3.txt");
    assert!(text.contains("<16>") && text.contains("<7>"), "{text:?}");
    assert_eq!(ann.files().len(), 1);
    assert_eq!(ann.project.disagreements(), Vec::<String>::new());
}

#[test]
fn what_someone_deleted_can_be_brought_back() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\n"), ("a.bin", "\0one")]);
    ann.type_in("a.txt", 0, "ann ");
    exchange_all(&mut ann, &mut bea);
    for path in ["a.txt", "a.bin"] {
        fs::remove_file(ann.at(path)).unwrap();
    }
    ann.notice();
    exchange_all(&mut ann, &mut bea);
    assert!(bea.files().is_empty());
    let entries = bea.project.history.entries.clone();
    let listed: Vec<_> = entries
        .iter()
        .map(|entry| (entry.event, &*entry.by))
        .collect();
    assert_eq!(listed, [(Event::Deleted, "Ann"); 2]);
    for entry in &entries {
        bea.project.undo(entry.number, None).unwrap();
    }
    exchange_all(&mut ann, &mut bea);
    for one in [&ann, &bea] {
        assert_eq!(one.text("a.txt"), "ann one\n");
        assert_eq!(one.text("a.bin"), "\0one");
    }
}

#[test]
fn names_can_be_swapped() {
    let (mut ann, mut bea) = pair(&[("a", "first"), ("b", "second")]);
    let (a, b) = (
        ann.project.id_at("a").unwrap(),
        ann.project.id_at("b").unwrap(),
    );
    for (id, path) in [(a, "b"), (b, "a")] {
        let delta = ann.project.state.rename(id, path).unwrap();
        ann.project.made(delta);
    }
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(
        (ann.text("a"), ann.text("b")),
        ("second".into(), "first".into())
    );
    assert_eq!(ann.files(), bea.files());
}

#[test]
fn a_picture_changed_on_both_sides_waits_for_a_choice() {
    let mut ann = Computer::new("Ann");
    ann.put("p.png", b"\0old");
    ann.scan();
    let mut bea = Computer::new("Bea");
    meet(&mut [&mut ann, &mut bea]);
    ann.put("p.png", b"\0ann");
    ann.notice();
    bea.put("p.png", b"\0bea");
    bea.notice();
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.files(), bea.files());
    let id = ann.project.id_at("p.png").unwrap();
    let rivals = ann.project.rivals(id);
    assert_eq!(rivals.len(), 2);
    assert!(rivals.iter().all(|(_, bytes)| bytes.is_some()));
    let keep: Vec<_> = rivals.iter().map(|(version, _)| version.at).collect();
    ann.project.choose(id, &keep).unwrap();
    meet(&mut [&mut ann, &mut bea]);
    let files = ann.files();
    assert_eq!(files.len(), 2, "{files:?}");
    let mut contents: Vec<_> = files.values().cloned().collect();
    contents.sort();
    assert_eq!(contents, [b"\0ann".to_vec(), b"\0bea".to_vec()]);
    assert_eq!(ann.files(), bea.files());
    assert!(
        ann.project
            .history
            .entries
            .iter()
            .all(|entry| entry.standing != Standing::Open)
    );
}

#[test]
fn a_crash_loses_no_typing_and_doubles_nothing() {
    let (mut ann, mut bea) = pair(&[("a.txt", "a\n")]);
    ann.type_in("a.txt", 0, "one ");
    meet(&mut [&mut ann, &mut bea]);
    // Typed, and neither written nor sent before the program ended.
    ann.type_in("a.txt", 0, "zero ");
    ann.restart(false);
    exchange_all(&mut ann, &mut bea);
    assert_eq!(bea.text("a.txt"), "zero one a\n");
    ann.restart(true);
    ann.type_in("a.txt", 0, "! ");
    exchange_all(&mut ann, &mut bea);
    assert_eq!(bea.text("a.txt"), "! zero one a\n");
    assert_eq!(ann.files(), bea.files());
}

#[test]
fn a_file_that_a_power_cut_emptied_comes_back() {
    let (mut ann, mut bea) = pair(&[("a.txt", "precious\n")]);
    bea.put("a.txt", "");
    bea.restart(false);
    exchange_all(&mut ann, &mut bea);
    assert_eq!(ann.text("a.txt"), "precious\n");
    assert_eq!(bea.text("a.txt"), "precious\n");
}

#[test]
fn work_done_apart_is_merged_and_listed() {
    let (mut ann, mut bea) = pair(&[("a.txt", "one\ntwo\nthree\nfour\n"), ("b.txt", "same\n")]);
    ann.project.disconnected("other");
    bea.project.disconnected("other");
    ann.type_in("a.txt", 0, "ann ");
    bea.type_in("a.txt", 18, "bea ");
    ann.type_in("b.txt", 0, "ann ");
    bea.type_in("b.txt", 0, "bea ");
    exchange_all(&mut ann, &mut bea);
    assert_eq!(ann.files(), bea.files());
    assert_eq!(ann.text("a.txt"), "ann one\ntwo\nthree\nfourbea \n");
    let mut events: Vec<_> = ann
        .project
        .history
        .entries
        .iter()
        .map(|entry| (entry.path.clone(), entry.event))
        .collect();
    events.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        events,
        [
            ("a.txt".to_owned(), Event::Merged),
            ("b.txt".to_owned(), Event::Overlap)
        ]
    );
    let entry = ann
        .project
        .history
        .entries
        .iter()
        .find(|entry| entry.event == Event::Overlap)
        .unwrap()
        .clone();
    ann.project
        .undo(entry.number, entry.theirs.as_deref())
        .unwrap();
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(bea.text("b.txt"), "bea same\n");
}

#[test]
fn what_is_not_shared_is_not_let_in() {
    let (mut ann, bea) = pair(&[("a", "a")]);
    let content = Some(Content {
        kind: Kind::Text,
        digest: [0; 32],
        size: 1,
    });
    for path in [
        "../out",
        ".GIT/hooks/post-merge",
        ".env",
        "node_modules/x/y",
        "C:/x",
        "a/./b",
    ] {
        let delta = ann.project.state.create(path, Form::default(), content);
        assert!(bea.project.allows(&delta).is_err(), "{path}");
    }
}

#[test]
fn someone_who_only_looks_changes_nothing_for_others() {
    let (mut ann, mut bea) = pair(&[("a.txt", "a"), ("b.txt", "b")]);
    bea.project.may_edit = false;
    bea.put("a.txt", "mine");
    bea.put("new.txt", "mine");
    fs::remove_file(bea.at("b.txt")).unwrap();
    bea.notice();
    assert!(bea.project.take_outgoing().is_empty());
    assert_eq!(bea.text("a.txt"), "mine");
    ann.type_in("a.txt", 1, "!");
    ann.type_in("b.txt", 1, "!");
    meet(&mut [&mut ann, &mut bea]);
    assert_eq!(ann.text("a.txt"), "a!");
    assert_eq!(bea.text("a.txt"), "a!");
    assert_eq!(bea.text("b.txt"), "b!");
    // Their own version is kept.
    assert!(bea.project.versions.has(&digest(b"mine")));
}

fn compare_all(people: &mut [Computer]) {
    for _ in 0..3 {
        for (a, b) in [(0, 1), (1, 2), (0, 2)] {
            let (left, right) = people.split_at_mut(b);
            exchange_all(&mut left[a], &mut right[0]);
        }
    }
}

/// Everything at once, with real folders.
fn play(seed: u64) {
    let mut random = StdRng::seed_from_u64(seed);
    super::super::REPEATED.set(Some(StdRng::seed_from_u64(seed)));
    let mut people: Vec<_> = ["Ann", "Bea", "Cem"].map(Computer::new).into();
    for number in 0..4 {
        people[0].put(&format!("src/{number}.txt"), "one\ntwo\nthree\n");
    }
    people[0].put("p.bin", b"\0first");
    people[0].scan();
    meet(&mut people.iter_mut().collect::<Vec<_>>());
    let mut marks = 0;
    let mut restarted = false;
    let mut log = Vec::new();
    let mut written: Vec<String> = Vec::new();
    let mut gone: HashSet<String> = HashSet::new();
    for _ in 0..40 {
        let who = random.gen_range(0..3);
        let person = &mut people[who];
        let files: Vec<_> = person.files().into_iter().collect();
        let Some((path, bytes)) = files.choose(&mut random).cloned() else {
            continue;
        };
        marks += 1;
        let mark = format!("<{marks}>");
        let known = |written: &[String], bytes: &[u8]| -> Vec<String> {
            let text = String::from_utf8_lossy(bytes).into_owned();
            written
                .iter()
                .filter(|mark| text.contains(mark.as_str()))
                .cloned()
                .collect()
        };
        let action = random.gen_range(0..10);
        log.push(format!(
            "{mark} {} does {action} on {path} {:?}",
            person.name,
            String::from_utf8_lossy(&bytes)
        ));
        match action {
            0..4 if !path.ends_with(".bin") => {
                if person.try_type_in(&path, 0, &mark) {
                    written.push(mark);
                }
                if random.gen_bool(0.5) {
                    person.write();
                }
            }
            4 | 5 if !path.ends_with(".bin") => {
                // Another program adds a line at the end of what it finds.
                let mut text = String::from_utf8(bytes).unwrap();
                text.push_str(&format!("{mark}\n"));
                person.put(&path, text);
                written.push(mark);
                person.notice();
            }
            6 => {
                let to = person.at(&format!("lib/{}.txt", random.gen_range(0..4)));
                if !to.exists() {
                    // What is not on the disk yet is typed, not seen.
                    person.write();
                    if person.at(&path).exists() && !to.exists() {
                        fs::create_dir_all(to.parent().unwrap()).unwrap();
                        fs::rename(person.at(&path), to).unwrap();
                        person.notice();
                    }
                }
            }
            7 => {
                person.write();
                if let Ok(bytes) = fs::read(person.at(&path)) {
                    gone.extend(known(&written, &bytes));
                    // Deleting the file deletes all the versions that are known.
                    if let Some(id) = person.project.id_at(&path) {
                        for (_, bytes) in person.project.rivals(id) {
                            gone.extend(known(&written, &bytes.unwrap_or_default()));
                        }
                    }
                    fs::remove_file(person.at(&path)).unwrap();
                    person.notice();
                }
            }
            8 => {
                // Its connection ends with it, so the next one starts by comparing.
                person.restart(random.gen_bool(0.5));
                restarted = true;
            }
            _ if restarted => {
                restarted = false;
                compare_all(&mut people);
            }
            _ => {
                let mut others: Vec<_> = people.iter_mut().collect();
                meet(&mut others);
            }
        }
    }
    compare_all(&mut people);
    let first = people[0].files();
    for person in &people[1..] {
        assert_eq!(
            readable(&first),
            readable(&person.files()),
            "seed {seed}: {} differs",
            person.name
        );
    }
    let mut all: String = readable(&first).into_iter().map(|(_, text)| text).collect();
    // A version that waits for someone to choose is not on the disk, but it is not lost.
    let project = &mut people[0].project;
    let ids: Vec<_> = project.state.ids().collect();
    for id in ids {
        if project.path_of(id).is_some() {
            for (version, bytes) in project.rivals(id).into_iter().skip(1) {
                let bytes = bytes.unwrap_or_else(|| {
                    panic!(
                        "seed {seed}: the bytes of {version:?} are lost\n{}",
                        log.join("\n")
                    )
                });
                all.push_str(&String::from_utf8_lossy(&bytes));
            }
        }
    }
    for mark in &written {
        let count = all.matches(mark.as_str()).count();
        assert!(
            count <= 1 || project_bin(&all, mark),
            "seed {seed}: {mark} is there {count} times\n{}\n{first:?}",
            log.join("\n"),
            first = readable(&first)
        );
        assert!(
            count > 0 || gone.contains(mark),
            "seed {seed}: {mark} is lost\n{}\n{:?}",
            log.join("\n"),
            readable(&first)
        );
    }
}

/// Versions of the file that is not text can both have a mark that one of them started from.
fn project_bin(all: &str, mark: &str) -> bool {
    all.split("\0first").skip(1).any(|part| part.contains(mark))
}

fn readable(files: &BTreeMap<String, Vec<u8>>) -> Vec<(String, String)> {
    files
        .iter()
        .map(|(path, bytes)| (path.clone(), String::from_utf8_lossy(bytes).into_owned()))
        .collect()
}

/// Seeds that failed once stay here.
#[test]
fn folders_that_failed_before() {
    let again = std::env::var("MARROW_SEED")
        .ok()
        .and_then(|seed| seed.parse().ok());
    for seed in again.map_or(
        vec![1, 2, 3, 3658000867, 3654000869, 3659000875, 2211675740],
        |seed| vec![seed],
    ) {
        play(seed);
    }
}

const PARTS: u64 = 6;

#[test]
fn folders_agree_and_nothing_is_lost() {
    let rounds: u64 = std::env::var("MARROW_FOLDER_ROUNDS")
        .ok()
        .and_then(|rounds| rounds.parse().ok())
        .unwrap_or(24);
    let start = u64::from(rand::random::<u32>());
    std::thread::scope(|scope| {
        for part in 0..PARTS {
            scope.spawn(move || {
                for seed in 0..rounds / PARTS {
                    play(start + part * 1_000_000 + seed);
                }
            });
        }
    });
}
