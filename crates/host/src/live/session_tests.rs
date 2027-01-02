//! Several computers in one process, connected by real sockets.

use std::{
    collections::BTreeMap,
    net::Ipv4Addr,
    sync::mpsc::{Receiver, channel},
};

use tempfile::TempDir;

use super::*;
use crate::{
    live::{
        protocol::Access,
        server::{Live, Server},
    },
    tailscale::{FakeNetwork, FakePerson, FakeTailnet},
};

pub struct Net {
    pub dir: TempDir,
    prefix: [u8; 3],
    network: FakeNetwork,
}

pub struct Computer {
    pub live: Arc<Live>,
    pub signals: Receiver<Signal>,
    pub dir: PathBuf,
    ip: IpAddr,
    net: PathBuf,
}

impl Net {
    pub fn new(delay_ms: u64, jitter_ms: u64) -> Self {
        static NEXT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(1);
        let [high, low] = NEXT.fetch_add(1, Ordering::Relaxed).to_be_bytes();
        Self {
            dir: tempfile::tempdir().unwrap(),
            prefix: [127, high, low],
            network: FakeNetwork {
                people: Vec::new(),
                delay_ms,
                jitter_ms,
            },
        }
    }

    fn file(&self) -> PathBuf {
        self.dir.path().join("net.json")
    }

    pub fn save(&self) {
        let bytes = serde_json::to_vec(&self.network).unwrap();
        crate::files::write(&self.file(), &bytes, true, true).unwrap();
    }

    pub fn add(&mut self, name: &str) -> Computer {
        let [a, b, c] = self.prefix;
        let number = u8::try_from(self.network.people.len() + 1).unwrap();
        let ip = IpAddr::V4(Ipv4Addr::new(a, b, c, number));
        self.network.people.push(FakePerson {
            ip,
            login: format!("{}@example.com", name.to_lowercase()),
            name: name.to_owned(),
            device: format!("{}-pc", name.to_lowercase()),
            online: true,
        });
        self.save();
        let dir = self.dir.path().join(name);
        fs::create_dir_all(dir.join("project")).unwrap();
        Computer::start(&self.file(), ip, dir)
    }
}

impl Computer {
    fn start(net: &Path, ip: IpAddr, dir: PathBuf) -> Self {
        let (sender, signals) = channel();
        let sender = Mutex::new(sender);
        let live = Live::new(
            Arc::new(FakeTailnet::new(net, ip).unwrap()),
            &dir.join("live"),
            Arc::new(move |signal| drop(lock(&sender).send(signal))),
        );
        live.listen()
            .unwrap_or_else(|error| panic!("listening for {ip}: {error:?}"));
        Self {
            live,
            signals,
            dir,
            ip,
            net: net.to_owned(),
        }
    }

    pub fn root(&self) -> PathBuf {
        self.dir.join("project")
    }

    pub fn put(&self, path: &str, bytes: impl AsRef<[u8]>) {
        let place = self.root().join(path);
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        fs::write(place, bytes).unwrap();
    }

    pub fn text(&self, path: &str) -> String {
        fs::read_to_string(self.root().join(path)).unwrap_or_default()
    }

    pub fn session(&self) -> Arc<Session> {
        self.live.sessions().pop().expect("a live project")
    }

    pub fn go_live(&self) -> Arc<Session> {
        self.live.go_live(&self.root(), None, None).unwrap()
    }

    pub fn server(&self) -> Server {
        wait("the server is listed", || !self.live.servers().is_empty());
        self.live.servers().remove(0)
    }

    pub fn ask(&self) -> Arc<Session> {
        let server = self.server();
        self.live
            .join(&server.address, &server.listed.project, &self.root())
            .unwrap()
    }

    /// Joins, and the host says yes.
    pub fn join(&self, host: &Self, role: Role) -> Arc<Session> {
        let session = self.ask();
        let host = host.session();
        let login = session.view().me.login;
        let asks = |host: &Session| {
            let mut requests = host.view().requests.into_iter();
            requests.find(|request| request.login == login)
        };
        wait("someone is let in", || {
            if let Some(request) = asks(&host) {
                host.answer(request.id, Some(role), false).unwrap();
            }
            session.view().standing == Standing::Joined
        });
        session
    }

    pub fn files(&self) -> BTreeMap<String, String> {
        let mut rules = Rules::new(&self.root(), FilterConfig::default());
        share::scan(&mut rules, "")
            .into_iter()
            .filter(|entry| !entry.folder)
            .map(|entry| {
                let bytes = fs::read(self.root().join(&entry.path)).unwrap_or_default();
                (entry.path, String::from_utf8_lossy(&bytes).into_owned())
            })
            .collect()
    }

    /// Ends as if Marrow had closed, and starts again.
    pub fn restart(self) -> Self {
        self.live.close();
        thread::sleep(Duration::from_millis(300));
        let Self { ip, net, dir, .. } = self;
        Self::start(&net, ip, dir)
    }
}

pub fn wait(what: &str, mut done: impl FnMut() -> bool) {
    wait_showing(what, String::new, &mut done);
}

/// Like `wait`, and says how things are if it takes too long.
pub fn wait_showing(what: &str, show: impl Fn() -> String, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(60);
    while !done() {
        let left = Instant::now() < end;
        assert!(left, "waited too long until {what} {}", show());
        thread::sleep(Duration::from_millis(5));
    }
}

pub fn type_in(session: &Session, path: &str, at: u32, words: &str) {
    let opened = session.open_text(path).unwrap().unwrap();
    let state = decode_base64(&opened.state).unwrap();
    let mut window =
        crate::live::text::Text::from_state(rand::random::<u32>().max(2), &state).unwrap();
    let update = window.splice(at, 0, words);
    session
        .edit(&opened.file, &opened.version, &encode_base64(&update))
        .unwrap();
}

#[test]
fn what_is_open_is_shared_before_the_project_was_looked_at() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    for index in 0..3_000 {
        ann.put(&format!("part{}/{index}.txt", index % 50), "text\n");
    }
    ann.put("open.txt", "one\n");
    let host = ann.go_live();
    let opened = host.open_text("open.txt").unwrap();
    assert!(opened.is_some(), "it is part of the project at once");
    assert!(host.open_text("no.txt").unwrap().is_none());
    type_in(&host, "open.txt", 0, "zero ");
    let guest = bea.join(&ann, Role::Editor);
    wait("the open file has come", || {
        guest
            .open_text("open.txt")
            .is_ok_and(|opened| opened.is_some())
    });
    type_in(&guest, "open.txt", 0, "bea ");
    wait("everything is there", || bea.files().len() == 3_001);
    wait("both are the same", || {
        ann.text("open.txt") == "bea zero one\n" && bea.text("open.txt") == "bea zero one\n"
    });
}

#[test]
fn a_window_hears_when_everything_was_looked_at() {
    for count in [10, 700] {
        let mut net = Net::new(0, 0);
        let ann = net.add("Ann");
        for index in 0..count {
            ann.put(&format!("{index}.txt"), format!("text {index}\n"));
        }
        let host = ann.go_live();
        // As a window does: it looks each time it is told, and never otherwise.
        let mut shown = host.view().progress;
        wait("it knows that nothing is left", || {
            for signal in ann.signals.try_iter() {
                if matches!(signal, Signal::Changed { .. }) {
                    shown = host.view().progress;
                }
            }
            shown.unread == 0 && shown.files == count && !shown.is_listing
        });
    }
}

#[test]
fn profiles_follow_the_connection_and_keep_the_tailnet_login() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    let profile = Profile {
        username: "bee".into(),
        display_name: "B".into(),
        avatar: concat!(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC",
            "AAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
        )
        .into(),
    };
    bea.live.set_profile(profile.clone()).unwrap();
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    wait("guest profile visible", || {
        host.view().people.iter().any(|p| {
            p.login == "bea@example.com"
                && p.username == "bee"
                && p.name == "B"
                && p.avatar == profile.avatar
        })
    });
    bea.live.set_profile(Profile::default()).unwrap();
    wait("guest profile reset", || {
        host.view()
            .people
            .iter()
            .any(|p| p.login == "bea@example.com" && p.name == "Bea" && p.avatar.is_empty())
    });
    ann.live.set_profile(profile.clone()).unwrap();
    wait("host profile visible", || {
        guest
            .view()
            .people
            .iter()
            .any(|p| p.is_host && p.username == "bee")
    });
    let mut bad = profile.clone();
    bad.avatar = "https://example.com/photo".into();
    assert!(ann.live.set_profile(bad).is_err());
    assert_eq!(ann.live.profile().unwrap(), profile);
}

#[test]
fn a_project_appears_is_joined_and_edited_together() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("src/a.txt", "one\n");
    ann.put(".env", "KEY=1");
    let host = ann.go_live();
    let server = bea.server();
    assert_eq!(
        (server.host.as_str(), server.listed.name.as_str()),
        ("Ann", "project")
    );
    assert!(!server.listed.is_known);
    let guest = bea.join(&ann, Role::Editor);
    wait("the file arrived", || bea.text("src/a.txt") == "one\n");
    assert!(!bea.root().join(".env").exists());
    type_in(&guest, "src/a.txt", 0, "bea ");
    wait("Ann has it", || ann.text("src/a.txt") == "bea one\n");
    type_in(&host, "src/a.txt", 0, "ann ");
    wait("Bea has it", || bea.text("src/a.txt") == "ann bea one\n");
    // A file made by another program.
    bea.put("new.txt", "new");
    wait("the new file arrived", || ann.text("new.txt") == "new");
    fs::rename(ann.root().join("src"), ann.root().join("lib")).unwrap();
    wait("the move arrived", || {
        bea.root().join("lib/a.txt").exists() && !bea.root().join("src").exists()
    });
    wait("both are the same", || guest.view().is_same);
    assert_eq!(ann.files(), bea.files());
    let people = host.view().people;
    assert_eq!(people.len(), 2);
    assert_ne!(people[0].color, people[1].color);
}

#[test]
fn trust_lets_in_until_it_is_taken_back() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("a.txt", "a");
    ann.go_live();
    let guest = bea.ask();
    wait("Ann is asked", || ann.session().view().requests.len() == 1);
    let request = ann.session().view().requests.remove(0);
    assert_eq!(request.login, "bea@example.com");
    let show = || format!("{:?} {:?}", ann.session().view(), guest.view());
    wait_showing("Bea knows", show, || {
        guest.view().standing == Standing::Waiting
    });
    ann.session()
        .answer(request.id, Some(Role::Editor), true)
        .unwrap();
    wait("Bea is in", || {
        guest.view().standing == Standing::Joined && bea.text("a.txt") == "a"
    });
    ann.session().leave();
    wait("Bea is told", || {
        matches!(guest.view().standing, Standing::Away { .. })
    });
    // The next time, Bea comes back without anyone doing anything.
    ann.go_live();
    wait("Bea is back", || guest.view().standing == Standing::Joined);
    ann.session().trust("bea@example.com", false).unwrap();
    ann.session().remove("bea@example.com").unwrap();
    wait("Bea is out", || {
        matches!(guest.view().standing, Standing::Ended { .. })
    });
    let again = bea.ask();
    let show = || format!("{:?} {:?}", ann.session().view(), again.view());
    wait_showing("Ann is asked again", show, || {
        ann.session().view().requests.len() == 1
    });
    let id = ann.session().view().requests[0].id;
    ann.session().answer(id, None, false).unwrap();
    wait("Bea was refused", || {
        matches!(again.view().standing, Standing::Ended { .. })
    });
    assert_eq!(bea.text("a.txt"), "a");
}

#[test]
fn someone_who_may_only_look_cannot_change_anything() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("a.txt", "a");
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Viewer);
    wait("the file arrived", || bea.text("a.txt") == "a");
    bea.put("a.txt", "mine");
    bea.put("b.txt", "mine");
    let opened = guest.open_text("a.txt").unwrap().unwrap();
    assert!(!opened.may_edit);
    assert!(guest.edit(&opened.file, &opened.version, "AAA=").is_err());
    // A changed Marrow would send it all the same.
    let mut state = crate::live::state::State::new(guest.view().me.id, "Host");
    let delta = state.create("evil.txt", crate::live::text::Form::default(), None);
    send_all(&lock(&guest.room), &Frame::Changes(vec![delta]), None, true);
    type_in(&host, "a.txt", 0, "ann ");
    wait("Bea sees it", || bea.text("a.txt") == "ann a");
    assert_eq!(ann.files().keys().collect::<Vec<_>>(), ["a.txt"]);
    host.set_role("bea@example.com", Role::Editor).unwrap();
    wait("Bea may edit", || guest.view().me.role == Role::Editor);
    type_in(&guest, "a.txt", 0, "bea ");
    wait("Ann has it", || ann.text("a.txt") == "bea ann a");
}

#[test]
fn late_join_failure_preserves_hosting_after_takeover() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    ann.live.close();
    wait("Bea notices", || {
        matches!(guest.view().standing, Standing::Away { .. })
    });
    guest.take_over().unwrap();
    guest.join_failed("old host unavailable".to_owned());
    assert_eq!(guest.view().standing, Standing::Hosting);
}

#[test]
fn work_goes_on_without_the_host_and_is_merged() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    let cem = net.add("Cem");
    ann.put("a.txt", "one\ntwo\n");
    ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    cem.join(&ann, Role::Editor);
    wait("the file arrived", || {
        bea.text("a.txt") == "one\ntwo\n" && cem.text("a.txt") == "one\ntwo\n"
    });
    let ann_dir = ann.root();
    ann.live.close();
    wait("Bea notices", || {
        matches!(guest.view().standing, Standing::Away { .. })
    });
    type_in(&guest, "a.txt", 0, "bea ");
    // Ann's computer is on, but Marrow is not.
    fs::write(ann_dir.join("a.txt"), "one\ntwo\nann\n").unwrap();
    guest.take_over().unwrap();
    let cem_session = cem.session();
    wait("Cem follows Bea", || {
        cem_session.view().standing == Standing::Joined && cem.text("a.txt") == "bea one\ntwo\n"
    });
    let ann = ann.restart();
    ann.live.resume(&ann.root()).unwrap().unwrap();
    ann.live.ask_around();
    wait("everyone has everything", || {
        let all = "bea one\ntwo\nann\n";
        [&ann, &bea, &cem]
            .iter()
            .all(|one| one.text("a.txt") == all)
    });
    assert!(!ann.session().is_host());
    assert_eq!(guest.view().people.len(), 3);
}

#[test]
fn hosting_is_handed_over() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    let cem = net.add("Cem");
    ann.put("a.txt", "a\n");
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    let other = cem.join(&ann, Role::Editor);
    wait("the file arrived", || cem.text("a.txt") == "a\n");
    host.offer(guest.view().me.id).unwrap();
    wait("Bea is asked", || guest.view().offer_from.is_some());
    guest.answer_offer(true);
    wait("Bea is the host", || {
        guest.is_host()
            && host.view().standing == Standing::Joined
            && other.view().standing == Standing::Joined
    });
    type_in(&host, "a.txt", 0, "ann ");
    type_in(&other, "a.txt", 0, "cem ");
    wait("everyone has everything", || {
        let text = ann.text("a.txt");
        text.len() == 10 && [&bea, &cem].iter().all(|one| one.text("a.txt") == text)
    });
}

#[test]
fn a_cut_connection_comes_back_by_itself() {
    let mut net = Net::new(5, 5);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("a.txt", "a\n");
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    wait("the file arrived", || bea.text("a.txt") == "a\n");
    for round in 0..3 {
        for peer in lock(&host.room).peers.values() {
            peer.first.close();
        }
        type_in(&host, "a.txt", 0, &format!("h{round} "));
        type_in(&guest, "a.txt", 0, &format!("g{round} "));
        wait("they are connected again", || {
            guest.view().standing == Standing::Joined && guest.view().is_same
        });
    }
    wait("both have everything", || {
        let text = ann.text("a.txt");
        text.len() == 2 + 6 * 3 && bea.text("a.txt") == text
    });
    let events: Vec<_> = guest
        .history()
        .into_iter()
        .map(|entry| entry.event)
        .collect();
    assert!(!events.is_empty(), "what was merged is listed");
}

#[test]
fn going_live_again_asks_only_if_more_would_be_shared() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    ann.put(".gitignore", "notes.txt\nold\n");
    ann.put("notes.txt", "private");
    ann.put("old/a.txt", "private");
    ann.put("a.txt", "a");
    let id = ann.go_live().id.clone();
    ann.live
        .agreed(&id, &["notes.txt".to_owned(), "old".to_owned()]);
    let card = ann.live.card_at(&ann.root()).unwrap();
    assert!(ann.live.newly_shared(&card).is_empty());
    ann.put(".gitignore", "old\n");
    assert_eq!(ann.live.newly_shared(&card), ["notes.txt"]);
}

#[test]
fn a_folder_with_other_files_keeps_them() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("same.txt", "same");
    ann.put("other.txt", "Ann's");
    bea.put("same.txt", "same");
    bea.put("other.txt", "Bea's");
    bea.put("only Bea's.txt", "private");
    ann.go_live();
    ann.put("mine.txt", "Ann's");
    bea.put("mine.txt", "Bea's, for everyone");
    let guest = bea.join(&ann, Role::Editor);
    wait("the differences are known", || {
        let found = guest.differences();
        found.same == 1 && found.different.len() == 2
    });
    // Until Bea has seen them, nothing is touched.
    assert_eq!(guest.differences().only_mine, ["only bea's.txt"]);
    assert!(guest.view().is_held);
    thread::sleep(Duration::from_millis(200));
    assert_eq!(bea.text("other.txt"), "Bea's");
    guest.release_hold(&["mine.txt".to_owned()]).unwrap();
    wait("the project's version is there", || {
        bea.text("other.txt") == "Ann's" && guest.view().is_same
    });
    wait("Bea's version is there", || {
        ann.text("mine.txt") == "Bea's, for everyone"
    });
    assert_eq!(bea.text("mine.txt"), "Bea's, for everyone");
    guest.rescan();
    thread::sleep(Duration::from_millis(200));
    assert_eq!(bea.text("only Bea's.txt"), "private");
    assert_eq!(ann.files().len(), 3, "{:?}", ann.files());
    let entries = guest.history();
    let entry = entries.iter().find(|entry| entry.path == "other.txt");
    let entry = entry.unwrap();
    let kept = guest.old_version(entry.mine.as_deref().unwrap()).unwrap();
    assert_eq!(kept, b"Bea's");
}

#[test]
fn presence_is_passed_on_without_what_is_private() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    let cem = net.add("Cem");
    ann.put("a.txt", "a\n");
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    let other = cem.join(&ann, Role::Viewer);
    wait("the file arrived", || {
        cem.text("a.txt") == "a\n" && guest.view().people.len() == 3
    });
    let file = guest.file_of("a.txt").unwrap();
    let place = Place::File { file };
    guest.present(Presence {
        place: place.clone(),
        is_typing: true,
        ..Presence::default()
    });
    let me = guest.view().me.id;
    let of_bea = |session: &Session| {
        let mut all = session.everyones_presence().into_iter();
        all.find(|(who, _)| *who == me)
            .map(|(_, presence)| presence)
    };
    wait("both see where Bea is", || {
        [&host, &other]
            .iter()
            .all(|session| of_bea(session).is_some_and(|presence| presence.place == place))
    });
    guest.present(Presence {
        place: Place::File {
            file: "C:/secret.txt".to_owned(),
        },
        top: Some("x".to_owned()),
        ..Presence::default()
    });
    wait("they only see that it is private", || {
        [&host, &other].iter().all(|session| {
            of_bea(session)
                .is_some_and(|presence| presence.place == Place::Private && presence.top.is_none())
        })
    });
    guest.leave();
    wait("nothing of Bea is left", || {
        [&host, &other].iter().all(|session| {
            of_bea(session).is_none() && session.view().people.iter().all(|person| person.id != me)
        })
    });
}

struct Typed(Mutex<Vec<u8>>);

impl Shell for Typed {
    fn write(&self, bytes: &[u8]) -> Result<()> {
        lock(&self.0).extend_from_slice(bytes);
        Ok(())
    }
}

#[test]
fn only_the_owner_decides_about_a_terminal() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    let cem = net.add("Cem");
    ann.put("a.txt", "a\n");
    ann.go_live();
    let owner = bea.join(&ann, Role::Viewer);
    let watcher = cem.join(&ann, Role::Editor);
    wait("everyone knows everyone", || owner.view().people.len() == 3);
    let typed = Arc::new(Typed(Mutex::default()));
    let id = owner.share_terminal(
        1,
        ("zsh", "zsh"),
        (80, 24),
        Sharing::default(),
        b"\x1b[31mred\x1b[m",
        Arc::clone(&typed) as Arc<dyn Shell>,
    );
    wait("Cem and the host see it", || {
        watcher.terminals().len() == 1 && ann.session().terminals().len() == 1
    });
    watcher.watch_terminal(&id, true).unwrap();
    let output = |computer: &Computer| -> Vec<u8> {
        let mut all = Vec::new();
        while let Ok(signal) = computer.signals.recv_timeout(Duration::from_millis(300)) {
            if let Signal::Output { bytes, .. } = signal {
                all.extend(decode_base64(&bytes).unwrap());
            }
        }
        all
    };
    assert!(String::from_utf8_lossy(&output(&cem)).contains("red"));
    // Cem may not type, whatever Cem's own Marrow says.
    assert!(watcher.type_in(&id, b"rm\r".to_vec()).is_err());
    let input_of = |session: &Session, to: u32, agent: Option<String>| {
        let what = Term::Input {
            id: id.clone(),
            bytes: ByteBuf::from(b"rm\r".to_vec()),
            agent,
        };
        session.send_terminal(&lock(&session.room), Some(to), what);
    };
    let input = |session: &Session, to: u32| input_of(session, to, None);
    input(&watcher, owner.view().me.id);
    input(&ann.session(), owner.view().me.id);
    thread::sleep(Duration::from_millis(200));
    assert!(lock(&typed.0).is_empty());
    watcher.ask_to_type(&id).unwrap();
    wait("Bea is asked", || {
        bea.signals
            .try_iter()
            .any(|signal| matches!(signal, Signal::TypingRequest { .. }))
    });
    let people = [("cem@example.com".to_owned(), Access::Type)].into();
    let sharing = Sharing {
        people,
        ..Sharing::default()
    };
    owner.set_sharing(&id, sharing.clone()).unwrap();
    wait("Cem may type", || {
        watcher.type_in(&id, b"ls\r".to_vec()).is_ok()
    });
    wait("it arrived", || lock(&typed.0).starts_with(b"ls\r"));
    // That does not hold for agents, neither Cem's nor the owner's own.
    let typed_so_far = lock(&typed.0).len();
    assert!(
        watcher
            .type_as_agent(&id, b"x\r".to_vec(), "Helper")
            .is_err()
    );
    assert!(owner.type_as_agent(&id, b"x\r".to_vec(), "Helper").is_err());
    input_of(&watcher, owner.view().me.id, Some("Helper".to_owned()));
    thread::sleep(Duration::from_millis(200));
    assert_eq!(lock(&typed.0).len(), typed_so_far);
    let agents_may_type = true;
    let with_agents = Sharing {
        agents_may_type,
        ..sharing
    };
    owner.set_sharing(&id, with_agents).unwrap();
    wait("agents may type", || {
        watcher
            .type_as_agent(&id, b"by agent\r".to_vec(), "Helper")
            .is_ok()
    });
    wait("it arrived", || lock(&typed.0).ends_with(b"by agent\r"));
    owner
        .type_as_agent(&id, b"mine\r".to_vec(), "Helper")
        .unwrap();
    assert!(lock(&typed.0).ends_with(b"mine\r"));
    owner.printed(&id, b"file\r\n");
    assert!(String::from_utf8_lossy(&output(&cem)).contains("file"));
    owner.stop_sharing(&id);
    let before = lock(&typed.0).len();
    input(&watcher, owner.view().me.id);
    wait("it is gone", || {
        watcher.terminals().is_empty() && ann.session().terminals().is_empty()
    });
    assert_eq!(lock(&typed.0).len(), before);
}

#[test]
fn a_flood_of_output_ends_with_the_right_screen() {
    let mut net = Net::new(10, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("a.txt", "a\n");
    let owner = ann.go_live();
    let watcher = bea.join(&ann, Role::Viewer);
    let program = Arc::new(Typed(Mutex::default()));
    let id = owner.share_terminal(1, ("sh", "sh"), (40, 10), Sharing::default(), b"", program);
    wait("Bea sees it", || watcher.terminals().len() == 1);
    watcher.watch_terminal(&id, true).unwrap();
    let mut screen = vt100::Parser::new(10, 40, 0);
    let mut received = 0;
    let mut show = |limit: Duration, received: &mut usize| {
        while let Ok(signal) = bea.signals.recv_timeout(limit) {
            if let Signal::Output { bytes, .. } = signal {
                let bytes = decode_base64(&bytes).unwrap();
                *received += bytes.len();
                screen.process(&bytes);
                watcher.terminal_drawn(&id, u32::try_from(bytes.len()).unwrap());
            }
        }
        screen.screen().contents()
    };
    show(Duration::from_millis(100), &mut received);
    let line = "0123456789".repeat(3);
    let start = Instant::now();
    for number in 0..200_000 {
        owner.printed(&id, format!("{number} {line}\r\n").as_bytes());
    }
    owner.printed(&id, b"the end");
    let took = start.elapsed();
    let shown = show(Duration::from_millis(500), &mut received);
    assert!(shown.ends_with("the end"), "{shown}");
    assert!(shown.contains("199999 "));
    assert!(received < 5_000_000, "{received} bytes were sent");
    assert!(took < Duration::from_secs(30), "{took:?}");
}

/// Five people work for a while on a bad network, with everything that can go wrong.
fn work_together(seed: u64) {
    // Setup and teardown can panic outside the checks that print the full log.
    if let Err(failure) = std::panic::catch_unwind(|| simulate_network(seed)) {
        eprintln!("Replay five_people_on_a_bad_network with MARROW_SEED={seed}");
        std::panic::resume_unwind(failure);
    }
}

fn simulate_network(seed: u64) {
    use rand::{Rng, SeedableRng, rngs::StdRng, seq::SliceRandom};
    let mut random = StdRng::seed_from_u64(seed);
    let mut net = Net::new(random.gen_range(0..30), random.gen_range(0..30));
    let mut people: Vec<Option<Computer>> = ["Ann", "Bea", "Cem", "Dov", "Eva"]
        .iter()
        .map(|name| Some(net.add(name)))
        .collect();
    let there = |people: &[Option<Computer>], who: usize| -> Arc<Session> {
        people[who].as_ref().unwrap().session()
    };
    {
        let host = people[0].as_ref().unwrap();
        for number in 0..6 {
            host.put(&format!("src/{number}.txt"), "one\ntwo\nthree\n");
        }
        host.put("p.bin", b"\0first");
        host.go_live();
        for guest in &people[1..] {
            guest.as_ref().unwrap().join(host, Role::Editor);
        }
        for member in &people[1..] {
            let login = member.as_ref().unwrap().session().view().me.login;
            host.session().trust(&login, true).unwrap();
        }
    }
    // Since when the disk of each is full, as the number of marks by then.
    let mut full: [Option<usize>; 5] = [None; 5];
    let mut marks: Vec<String> = Vec::new();
    let mut gone: HashSet<String> = HashSet::new();
    let mut twice: HashSet<String> = HashSet::new();
    let mut log = Vec::new();
    for step in 0..60 {
        let who = random.gen_range(0..5);
        let session = there(&people, who);
        let person = people[who].as_ref().unwrap();
        let files: Vec<_> = person.files().into_iter().collect();
        let Some((path, text)) = files.choose(&mut random).cloned() else {
            continue;
        };
        let mark = format!("<{step}>");
        let action = random.gen_range(0..24);
        log.push(format!(
            "{mark} person {who} does {action} on {path} {text:?}"
        ));
        match action {
            0..=8 if !path.ends_with(".bin") => {
                let Ok(Some(opened)) = session.open_text(&path) else {
                    continue;
                };
                let state = decode_base64(&opened.state).unwrap();
                let mut window =
                    crate::live::text::Text::from_state(rand::random::<u32>().max(2), &state)
                        .unwrap();
                let update = encode_base64(&window.splice(0, 0, &mark));
                if session.edit(&opened.file, &opened.version, &update).is_ok() {
                    marks.push(mark);
                }
            }
            9 | 10 if !path.ends_with(".bin") => {
                // A formatter that reads and writes at once.
                let place = person.root().join(&path);
                if append_mark(&place, &mark).is_ok_and(|saved| saved) {
                    marks.push(mark);
                }
            }
            11 | 12 => {
                let to = format!("lib/{}.txt", random.gen_range(0..5));
                let place = person.root().join(&to);
                fs::create_dir_all(place.parent().unwrap()).ok();
                if !place.exists() && fs::rename(person.root().join(&path), &place).is_ok() {
                    session.moved(&path, &to);
                }
            }
            13 => {
                // Everything written so far may be in it, also what is only on its way.
                if fs::remove_file(person.root().join(&path)).is_ok() {
                    gone.extend(marks.iter().cloned());
                }
            }
            14 | 15 => {
                for peer in lock(&session.room).peers.values() {
                    peer.first.close();
                }
            }
            16 => {
                let person = people[who].take().unwrap();
                let crashes = random.gen_bool(0.5);
                session.crashes.store(crashes, Ordering::Relaxed);
                if let Some(since) = full[who] {
                    // What a full disk did not take cannot survive the end of the program. If
                    // the file itself has it, it looks new afterwards.
                    gone.extend(marks[since..].iter().cloned());
                    twice.extend(marks.iter().cloned());
                }
                drop(session);
                let person = person.restart();
                person.live.resume(&person.root()).unwrap().unwrap();
                people[who] = Some(person);
            }
            17 | 18 => {
                let is_full = full[who].is_none();
                if is_full {
                    // Everything until now has been noted.
                    thread::sleep(Duration::from_millis(300));
                }
                full[who] = is_full.then_some(marks.len());
                disk_is_full(&person.dir, is_full);
                if !is_full {
                    wait("it is noted", || session.view().problem.is_none());
                }
            }
            19 | 20 => {
                let file = session.file_of(&path);
                session.present(Presence {
                    place: file.map_or(Place::Nowhere, |file| Place::File { file }),
                    ..Presence::default()
                });
            }
            _ => thread::sleep(Duration::from_millis(random.gen_range(0..150))),
        }
        thread::sleep(Duration::from_millis(random.gen_range(0..25)));
    }
    for person in people.iter().flatten() {
        disk_is_full(&person.dir, false);
    }
    let everyone: Vec<&Computer> = people.iter().flatten().collect();
    let show = || {
        let mut text = format!("seed {seed}\n{}\n", log.join("\n"));
        for person in &everyone {
            let view = person.session().view();
            text.push_str(&format!(
                "{} {:?} same {} {:?} {:?}\n{:?}\n{:#?}\n",
                view.me.name,
                view.standing,
                view.is_same,
                view.progress,
                view.failures,
                person.files(),
                person.session().project.now().disagreements()
            ));
        }
        text
    };
    let mut calm = 0;
    wait_showing("everyone has the same", show, || {
        let views: Vec<_> = everyone.iter().map(|one| one.session().view()).collect();
        let first = everyone[0].files();
        let is_done = views.iter().all(|view| {
            // The host only knows when each of them has compared once more.
            (view.is_same || view.me.is_host)
                && view.progress.missing + view.progress.unwritten + view.progress.unread == 0
                && view.people.iter().filter(|person| !person.is_away).count() == 5
        }) && everyone[1..].iter().all(|one| one.files() == first);
        calm = if is_done { calm + 1 } else { 0 };
        thread::sleep(Duration::from_millis(100));
        calm > 5
    });
    let all: String = everyone[0].files().into_values().collect();
    // Of what is not text, both versions are kept until someone chooses.
    let waiting = |one: &Computer| -> String {
        let session = one.session();
        let files = one.files().into_keys();
        files
            .filter_map(|path| session.rivals(&session.file_of(&path)?).ok())
            .flatten()
            .filter_map(|rival| decode_base64(&rival.bytes?).ok())
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .collect()
    };
    for mark in &marks {
        let count = all.matches(mark.as_str()).count();
        assert!(
            count <= 1 || twice.contains(mark),
            "{mark} is there {count} times\n{}",
            show()
        );
        assert!(
            count > 0
                || gone.contains(mark)
                || everyone
                    .iter()
                    .all(|one| waiting(one).contains(mark.as_str())),
            "{mark} is lost\n{}",
            show()
        );
    }
    for person in &everyone {
        assert_eq!(person.session().view().problem, None, "{}", show());
    }
    // Whoever leaves takes everything about them along.
    let last = everyone[4].session();
    let id = last.view().me.id;
    last.present(Presence::default());
    let knows = |one: &Computer| {
        let session = one.session();
        session
            .everyones_presence()
            .iter()
            .any(|(who, _)| *who == id)
    };
    wait("they are seen", || {
        everyone[..4].iter().all(|one| knows(one))
    });
    last.leave();
    wait("nothing of them is left", || {
        everyone[..4].iter().all(|one| {
            let people = one.session().view().people;
            !knows(one)
                && !people
                    .iter()
                    .any(|person| person.id == id && !person.is_away)
        })
    });
    for person in &everyone[..4] {
        person.live.close();
    }
}

/// Save like a formatter without exposing a truncated file to the watcher.
/// A move or concurrent save can invalidate the snapshot before replacement.
fn append_mark(place: &Path, mark: &str) -> crate::Result<bool> {
    let before = fs::metadata(place)?;
    let modified = before.modified()?;
    let text = fs::read_to_string(place)?;
    let saved = crate::files::write_over(place, format!("{text}{mark}\n").as_bytes(), |now| {
        now.len() == before.len() && now.modified().ok() == Some(modified)
    })?;
    Ok(saved.is_some())
}

fn disk_is_full(folder: &Path, is_full: bool) {
    let mut full = lock(&crate::files::FULL);
    full.retain(|other| other != folder);
    if is_full {
        full.push(folder.to_owned());
    }
}

#[test]
fn a_full_disk_loses_nothing() {
    let mut net = Net::new(0, 0);
    let ann = net.add("Ann");
    let bea = net.add("Bea");
    ann.put("a.txt", "one\n");
    ann.put("b.txt", "two\n");
    let host = ann.go_live();
    let guest = bea.join(&ann, Role::Editor);
    wait("everything is there", || bea.files().len() == 2);
    disk_is_full(&bea.dir, true);
    type_in(&guest, "a.txt", 0, "bea ");
    type_in(&host, "b.txt", 0, "ann ");
    fs::write(bea.root().join("a.txt"), "one\nby a program\n").ok();
    wait("others have it all the same", || {
        ann.text("a.txt") == "bea one\nby a program\n"
    });
    wait("it is said", || guest.view().problem.is_some());
    assert_eq!(bea.text("b.txt"), "two\n", "no file is cut off");
    disk_is_full(&bea.dir, false);
    wait("it is written once there is room", || {
        bea.text("a.txt") == "bea one\nby a program\n" && bea.text("b.txt") == "ann two\n"
    });
    wait("all is well", || guest.view().problem.is_none());
    guest.crashes.store(true, Ordering::Relaxed);
    drop(guest);
    let bea = bea.restart();
    let guest = bea.live.resume(&bea.root()).unwrap().unwrap();
    wait("they are together again", || guest.view().is_same);
    assert_eq!(bea.files(), ann.files());
}

/// Each of these once lost an edit, or left a copy that was never the same.
#[test]
fn five_people_that_failed_before() {
    thread::scope(|scope| {
        for seed in [2_456_739_511, 3_814_573_356, 3_673_782_141, 152_878_227] {
            scope.spawn(move || work_together(seed));
        }
    });
}

#[test]
fn five_people_on_a_bad_network() {
    let again = std::env::var("MARROW_SEED")
        .ok()
        .and_then(|seed| seed.parse().ok());
    if let Some(seed) = again {
        return work_together(seed);
    }
    let rounds: u64 = std::env::var("MARROW_NET_ROUNDS")
        .ok()
        .and_then(|rounds| rounds.parse().ok())
        .unwrap_or(1);
    let start = u64::from(rand::random::<u32>());
    thread::scope(|scope| {
        for part in 0..4 {
            scope.spawn(move || {
                for round in 0..rounds {
                    work_together(start + part * 1000 + round);
                }
            });
        }
    });
}

#[test]
fn a_copy_that_is_not_kept_goes_and_a_kept_one_cannot() {
    let mut net = Net::new(0, 0);
    let (ann, bea) = (net.add("Ann"), net.add("Bea"));
    ann.put("a.txt", "one\n");
    ann.go_live();
    let server = bea.server();
    let project = &server.listed.project;
    let copy = bea
        .live
        .folder_for(project, "shop", &bea.live.unsaved_dir());
    fs::create_dir_all(&copy).unwrap();
    let session = bea.live.join(&server.address, project, &copy).unwrap();
    let host = ann.session();
    wait("she asks", || !host.view().requests.is_empty());
    let request = host.view().requests[0].id;
    host.answer(request, Some(Role::Editor), false).unwrap();
    wait("the file is there", || copy.join("a.txt").is_file());
    // Not while she is inside, and never a folder of her own.
    assert!(bea.live.discard(&copy).is_err());
    session.leave();
    wait("she has left", || bea.live.sessions().is_empty());
    assert!(bea.live.discard(&bea.root()).is_err());
    assert!(
        bea.live
            .discard(&bea.live.unsaved_dir().join(".."))
            .is_err()
    );
    bea.live.discard(&copy).unwrap();
    wait("the copy is gone", || !copy.exists());
    assert!(bea.root().is_dir() && ann.root().join("a.txt").is_file());
}

#[test]
fn one_person_can_be_asked_to_come() {
    let mut net = Net::new(0, 0);
    let (ann, bea, cyd) = (net.add("Ann"), net.add("Bea"), net.add("Cyd"));
    ann.go_live();
    let inside = bea.join(&ann, Role::Editor);
    let other = cyd.join(&ann, Role::Editor);
    let asked = |computer: &Computer| {
        let mut signals = computer.signals.try_iter();
        signals.any(|signal| matches!(signal, Signal::Invite { .. }))
    };
    // From one guest to another, which goes through the host without asking them.
    inside.invite(Place::Nowhere, None, Some(other.view().me.id));
    wait("she is asked", || asked(&cyd));
    assert!(!asked(&ann) && !asked(&bea));
    ann.session()
        .invite(Place::Nowhere, None, Some(inside.view().me.id));
    wait("the other one is asked", || asked(&bea));
    assert!(!asked(&cyd));
}
