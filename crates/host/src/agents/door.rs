//! How programs on this computer reach their workshop. `marrow mcp` is one end, the running Marrow
//! the other. Each call is a connection of its own: one line there, one line back.

use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    tools::Reply,
    workshop::{Seat, Workshop},
};
use crate::{Error, Result, live::net::lock, share};

const LONGEST: u64 = 16 * 1024 * 1024;
/// Not a tool: `marrow wait` asks for it.
const NEWS: &str = "$news";
const MOST_AT_ONCE: usize = 64;

/// Where Marrow can be reached, for programs of the same user.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Address {
    port: u16,
    secret: String,
}

fn address_file(data_dir: &Path) -> PathBuf {
    data_dir.join("agents").join("door.json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    secret: String,
    /// The same for everything one program does.
    pub visitor: String,
    pub program: String,
    pub name: String,
    pub folder: PathBuf,
    /// What the program calls its conversation, if it says so.
    #[serde(default)]
    pub session: Option<String>,
    /// Nothing says only that the program is there, for as long as the connection lasts.
    pub call: Option<(String, Value)>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Response {
    text: String,
    is_error: bool,
}

/// Finds the open project that a folder belongs to, or says which there are.
pub type Find = Arc<dyn Fn(&Path) -> std::result::Result<Arc<Workshop>, String> + Send + Sync>;

struct Guest {
    workshop: Arc<Workshop>,
    seat: Arc<Seat>,
    connections: usize,
    last_used: Instant,
}

pub struct Door {
    file: PathBuf,
    port: u16,
    is_closed: Arc<AtomicBool>,
}

struct Hall {
    secret: String,
    find: Find,
    guests: Mutex<HashMap<String, Guest>>,
    inside: AtomicUsize,
}

impl Door {
    /// Listens on this computer only.
    pub fn open(data_dir: &Path, find: Find) -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let secret = hex::encode(rand::random::<[u8; 32]>());
        let file = address_file(data_dir);
        write_private(
            &file,
            &serde_json::to_vec(&Address {
                port,
                secret: secret.clone(),
            })
            .map_err(Error::unknown)?,
        )?;
        let is_closed = Arc::new(AtomicBool::new(false));
        let hall = Arc::new(Hall {
            secret,
            find,
            guests: Mutex::default(),
            inside: AtomicUsize::new(0),
        });
        let closed = Arc::clone(&is_closed);
        thread::spawn(move || {
            for stream in listener.incoming() {
                if closed.load(Ordering::Relaxed) {
                    return;
                }
                let Ok(stream) = stream else { continue };
                let hall = Arc::clone(&hall);
                if hall.inside.fetch_add(1, Ordering::Relaxed) >= MOST_AT_ONCE {
                    hall.inside.fetch_sub(1, Ordering::Relaxed);
                    continue;
                }
                thread::spawn(move || {
                    hall.receive(&stream).ok();
                    hall.inside.fetch_sub(1, Ordering::Relaxed);
                });
            }
        });
        Ok(Self {
            file,
            port,
            is_closed,
        })
    }
}

impl Drop for Door {
    fn drop(&mut self) {
        self.is_closed.store(true, Ordering::Relaxed);
        // Another Marrow may have written its own since.
        let is_mine = fs::read(&self.file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Address>(&bytes).ok())
            .is_some_and(|address| address.port == self.port);
        if is_mine {
            fs::remove_file(&self.file).ok();
        }
        TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).ok();
    }
}

/// Only for this user. On Windows the folder for settings already is.
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    crate::platform::write_private(path, bytes)
}

/// Takes as long for a wrong secret as for the right one.
fn is_same(one: &str, other: &str) -> bool {
    share::digest(one.as_bytes()) == share::digest(other.as_bytes())
}

impl Hall {
    fn receive(&self, stream: &TcpStream) -> Result<()> {
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        stream.set_write_timeout(Some(Duration::from_secs(30)))?;
        let mut reader = BufReader::new(stream.take(LONGEST));
        let mut line = Vec::new();
        // The start alone tells whether it is one of ours. Browsers begin with `GET` or `POST`.
        reader.by_ref().take(1).read_to_end(&mut line)?;
        if line != b"{" {
            return Ok(());
        }
        reader.read_until(b'\n', &mut line)?;
        let visit: Visit = serde_json::from_slice(&line).map_err(Error::unknown)?;
        if !is_same(&visit.secret, &self.secret) {
            return Ok(());
        }
        let Some((tool, args)) = &visit.call else {
            return self.stay(stream, &visit);
        };
        let reply = if tool == NEWS {
            // Without a place of its own: it only listens for one that has.
            let agent = args.as_str().unwrap_or_default();
            let found = (self.find)(&visit.folder)
                .and_then(|workshop| workshop.has_news(agent, Duration::from_secs(45)));
            Reply {
                is_error: found.is_err(),
                text: found.map_or_else(|why| why, |is_new| is_new.to_string()),
            }
        } else {
            self.answer(&visit, tool, args)
        };
        let mut bytes = serde_json::to_vec(&Response {
            text: reply.text,
            is_error: reply.is_error,
        })
        .map_err(Error::unknown)?;
        bytes.push(b'\n');
        (&*stream).write_all(&bytes)?;
        Ok(())
    }

    fn answer(&self, visit: &Visit, tool: &str, args: &Value) -> Reply {
        match self.seat(visit, false) {
            Ok((workshop, seat)) => workshop.call_briefly(&seat, tool, args),
            Err(text) => Reply {
                text,
                is_error: true,
            },
        }
    }

    /// The program is there until the connection ends.
    fn stay(&self, stream: &TcpStream, visit: &Visit) -> Result<()> {
        stream.set_read_timeout(Some(Duration::from_secs(10)))?;
        let mut is_seated = self.seat(visit, true).is_ok();
        let mut byte = [0];
        loop {
            match (&*stream).read(&mut byte) {
                Ok(0) => break,
                Ok(_) => {}
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    // Its project may have been opened only now.
                    if !is_seated {
                        is_seated = self.seat(visit, true).is_ok();
                    }
                }
                Err(_) => break,
            }
        }
        if is_seated {
            let mut guests = lock(&self.guests);
            if let Some(guest) = guests.get_mut(&visit.visitor) {
                guest.connections = guest.connections.saturating_sub(1);
                if guest.connections == 0 {
                    guest.workshop.stand_up(&guest.seat);
                    guests.remove(&visit.visitor);
                }
            }
        }
        Ok(())
    }

    fn prune_guests(&self, now: Instant) {
        let expired: Vec<_> = lock(&self.guests)
            .extract_if(|_, guest| {
                guest.connections == 0
                    && now.saturating_duration_since(guest.last_used)
                        >= Duration::from_secs(30 * 60)
                    && lock(&guest.seat.state).pending.is_empty()
            })
            .map(|(_, guest)| guest)
            .collect();
        for guest in expired {
            guest.workshop.stand_up(&guest.seat);
        }
    }

    fn seat(
        &self,
        visit: &Visit,
        stays: bool,
    ) -> std::result::Result<(Arc<Workshop>, Arc<Seat>), String> {
        self.prune_guests(Instant::now());
        let workshop = (self.find)(&visit.folder)?;
        let mut guests = lock(&self.guests);
        let known = guests
            .get_mut(&visit.visitor)
            .filter(|guest| Arc::ptr_eq(&guest.workshop, &workshop))
            .filter(|guest| workshop.seat(&guest.seat.id).is_ok());
        if let Some(guest) = known {
            guest.connections += usize::from(stays);
            guest.last_used = Instant::now();
            if let Some(session) = &visit.session {
                guest.seat = workshop.return_to(&guest.seat, session);
            }
            return Ok((workshop, Arc::clone(&guest.seat)));
        }
        let mut seat = workshop.sit(&visit.program, &visit.name, false);
        if let Some(session) = &visit.session {
            seat = workshop.return_to(&seat, session);
        }
        guests.insert(
            visit.visitor.clone(),
            Guest {
                workshop: Arc::clone(&workshop),
                seat: Arc::clone(&seat),
                connections: usize::from(stays),
                last_used: Instant::now(),
            },
        );
        Ok((workshop, seat))
    }
}

/// The other end: a program that wants something from the running Marrow.
#[derive(Debug, Clone)]
pub struct Visitor {
    instance: Arc<OnceLock<[u8; 32]>>,
    cached_address: Arc<Mutex<Option<Address>>>,
    data_dir: PathBuf,
    visitor: String,
    pub program: String,
    pub name: String,
    pub folder: PathBuf,
}

const NOT_THERE: &str = "Marrow is not running, or agents are turned off in its settings (ai.enabled). Ask your user to open the project in Marrow, then try again.";
const RESTARTED: &str = "Disconnected because Marrow restarted. Stop polling. Reconnect the Marrow MCP server in your existing CLI conversation, then check status. Project history is kept.";
const GONE: &str = "Marrow ended before it answered, so nobody knows whether this was done. Your copy is kept. Reconnect the MCP server and check status before repeating it.";

impl Visitor {
    pub fn new(data_dir: &Path, program: &str, name: &str, folder: &Path) -> Self {
        Self {
            instance: Arc::default(),
            cached_address: Arc::default(),
            data_dir: data_dir.to_owned(),
            visitor: hex::encode(rand::random::<[u8; 8]>()),
            program: program.to_owned(),
            name: name.to_owned(),
            folder: folder.to_owned(),
        }
    }

    fn read_address(&self) -> Result<Address> {
        let address: Address = fs::read(address_file(&self.data_dir))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(|| Error::unknown(NOT_THERE))?;
        let instance = share::digest(address.secret.as_bytes());
        if self.instance.get().is_some_and(|key| key != &instance) {
            return Err(Error::unknown(RESTARTED));
        }
        Ok(address)
    }

    fn visit(&self, session: Option<String>, call: Option<(String, Value)>) -> Result<TcpStream> {
        // Reuse the cached door address on the hot path; re-read door.json if the connection fails.
        let cached = lock(&self.cached_address).clone();
        let (address, mut stream) = match cached.and_then(|address| {
            TcpStream::connect_timeout(
                &(Ipv4Addr::LOCALHOST, address.port).into(),
                Duration::from_secs(3),
            )
            .ok()
            .map(|stream| (address, stream))
        }) {
            Some(connected) => connected,
            None => {
                *lock(&self.cached_address) = None;
                let address = self.read_address()?;
                let instance = share::digest(address.secret.as_bytes());
                let stream = TcpStream::connect_timeout(
                    &(Ipv4Addr::LOCALHOST, address.port).into(),
                    Duration::from_secs(3),
                )
                .map_err(|_| Error::unknown(NOT_THERE))?;
                // Concurrent first calls can race with a restart. Check before sending anything.
                if self.instance.get_or_init(|| instance) != &instance {
                    return Err(Error::unknown(RESTARTED));
                }
                *lock(&self.cached_address) = Some(address.clone());
                (address, stream)
            }
        };
        let mut line = serde_json::to_vec(&Visit {
            secret: address.secret,
            visitor: self.visitor.clone(),
            program: self.program.clone(),
            name: self.name.clone(),
            folder: self.folder.clone(),
            session,
            call,
        })
        .map_err(Error::unknown)?;
        line.push(b'\n');
        stream.set_nodelay(true)?;
        stream.write_all(&line)?;
        Ok(stream)
    }

    pub fn call(&self, tool: &str, args: Value) -> Reply {
        self.call_in(None, tool, args)
    }

    /// A call that belongs to a session of the program.
    pub fn call_in(&self, session: Option<String>, tool: &str, args: Value) -> Reply {
        let answer = (|| {
            let stream = self.visit(session, Some((tool.to_owned(), args)))?;
            stream.set_read_timeout(Some(Duration::from_secs(90)))?;
            let mut line = String::new();
            let read = BufReader::new(stream).read_line(&mut line);
            if read.is_err() || line.is_empty() {
                *lock(&self.cached_address) = None;
                if let Err(error) = self.read_address()
                    && error.message == RESTARTED
                {
                    return Err(error);
                }
                return Err(Error::unknown(GONE));
            }
            serde_json::from_str::<Response>(&line).map_err(Error::unknown)
        })();
        match answer {
            Ok(answer) => Reply {
                text: answer.text,
                is_error: answer.is_error,
            },
            Err(error) => Reply {
                text: error.message,
                is_error: true,
            },
        }
    }

    /// Ends when there is news for an agent, for programs that go on when a command of theirs has
    /// ended. An error if the agent, its project or Marrow has been gone for `patience`.
    pub fn wait_for_news(&self, agent: &str, patience: Duration) -> Result<()> {
        let mut gone: Option<Instant> = None;
        loop {
            let reply = self.call(NEWS, Value::String(agent.to_owned()));
            if !reply.is_error {
                if reply.text == "true" {
                    return Ok(());
                }
                gone = None;
                continue;
            }
            if reply.text == RESTARTED {
                return Err(Error::unknown(RESTARTED));
            }
            if gone.get_or_insert_with(Instant::now).elapsed() >= patience {
                return Err(Error::unknown(reply.text));
            }
            thread::sleep(Duration::from_secs(2));
        }
    }

    /// The command that waits for news of an agent, to be run in the background.
    pub fn wait_command(&self, agent: &str) -> Option<String> {
        if agent.is_empty()
            || !agent
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            return None;
        }
        let quote = |path: &Path| crate::platform::shell_quote(&path.to_string_lossy());
        let marrow = quote(&std::env::current_exe().ok()?)?;
        let folder = quote(&self.folder)?;
        let mut line = format!("{marrow} wait --agent {agent} --project {folder}");
        if self.data_dir != crate::platform::data_dir() {
            let data = quote(&self.data_dir)?;
            line.push_str(&format!(" --data-dir {data}"));
        }
        Some(line)
    }

    /// Keep presence only for this instance. Never poll a replacement editor.
    pub fn stay(self) {
        thread::spawn(move || self.stay_blocking());
    }

    /// Blocks while the presence connection to this editor instance remains open.
    pub fn stay_blocking(&self) {
        if let Ok(mut stream) = self.visit(None, None) {
            let mut byte = [0];
            while stream.read(&mut byte).is_ok_and(|count| count > 0) {}
        }
    }
}

/// Which of several folders a path is in, the closest one. Capitals count only where the system
/// says so, which nobody knows here, so they are compared without if nothing fits exactly.
pub fn closest<'a>(folders: &'a [PathBuf], path: &Path) -> Option<&'a PathBuf> {
    let plain = |path: &Path| {
        path.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    };
    let wanted = plain(path);
    folders
        .iter()
        .filter(|folder| {
            path.starts_with(folder) || {
                let folder = plain(folder);
                wanted == folder || wanted.starts_with(&format!("{folder}/"))
            }
        })
        .max_by_key(|folder| folder.as_os_str().len())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn idle_one_shot_visitors_release_their_seats() {
        let dir = tempfile::tempdir().unwrap();
        let shop = Workshop::open(dir.path(), &dir.path().join("shop"));
        let found = Arc::clone(&shop);
        let hall = Hall {
            secret: String::new(),
            find: Arc::new(move |_| Ok(Arc::clone(&found))),
            guests: Mutex::default(),
            inside: AtomicUsize::new(0),
        };
        let visit = Visit {
            secret: String::new(),
            visitor: "visitor".to_owned(),
            folder: dir.path().to_owned(),
            program: "test".to_owned(),
            name: "Test".to_owned(),
            session: None,
            call: None,
        };
        let (_, seat) = hall.seat(&visit, false).unwrap();
        hall.prune_guests(Instant::now() + Duration::from_secs(31 * 60));

        assert!(!lock(&hall.guests).contains_key(&visit.visitor));
        assert!(shop.seat(&seat.id).is_err());
    }

    #[test]
    fn programs_reach_the_project_they_are_in() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("a.txt"), "hello\n").unwrap();
        let shop = Workshop::open(&root, &dir.path().join("shop"));
        shop.change_settings(|settings| {
            settings.programs.insert(
                "test".to_owned(),
                super::super::workshop::Standing {
                    mode: super::super::workshop::Mode::Read,
                    may_edit_live: false,
                    may_run_any: false,
                },
            );
        })
        .unwrap();
        let (found, open) = (Arc::clone(&shop), vec![root.clone()]);
        let find: Find = Arc::new(move |folder| {
            closest(&open, folder)
                .map(|_| Arc::clone(&found))
                .ok_or_else(|| "No open project has this folder".to_owned())
        });
        let visitor = Visitor::new(dir.path(), "test", "Test", &root.join("src"));
        assert!(
            visitor
                .call("status", json!({}))
                .text
                .contains("not running")
        );
        let door = Door::open(dir.path(), Arc::clone(&find)).unwrap();
        let status = visitor.call("status", json!({}));
        assert!(status.text.starts_with("You are test-"), "{}", status.text);
        assert!(
            visitor
                .call("read", json!({ "path": "a.txt" }))
                .text
                .contains("hello")
        );
        // The same program has one place, another one its own.
        visitor.clone().stay();
        let other = Visitor::new(dir.path(), "test", "Test", &root);
        other.call("status", json!({}));
        assert_eq!(shop.view().seats.len(), 2);
        let outside = Visitor::new(dir.path(), "test", "Test", dir.path());
        assert!(outside.call("status", json!({})).is_error);

        // Whoever does not know the secret hears nothing.
        let port = door.port;
        for text in [
            "GET / HTTP/1.1\r\n\r\n".to_owned(),
            "{\"secret\":\"no\"}\n".to_owned(),
            format!(
                "{}\n",
                serde_json::to_string(&Visit {
                    secret: "guess".to_owned(),
                    visitor: "x".to_owned(),
                    program: "test".to_owned(),
                    name: "x".to_owned(),
                    folder: root.clone(),
                    session: None,
                    call: Some(("status".to_owned(), json!({}))),
                })
                .unwrap()
            ),
        ] {
            let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            stream.write_all(text.as_bytes()).unwrap();
            let mut heard = Vec::new();
            stream.read_to_end(&mut heard).ok();
            assert!(heard.is_empty(), "{text}");
        }
        // A restart must invalidate both the visitor and its background clone.
        drop(door);
        assert!(visitor.call("status", json!({})).is_error);
        let _door = Door::open(dir.path(), find).unwrap();
        let rejected = visitor.call("status", json!({}));
        assert!(rejected.is_error);
        assert_eq!(rejected.text, RESTARTED);
        assert!(visitor.clone().visit(None, None).is_err());
        let fresh = Visitor::new(dir.path(), "test", "Test", &root);
        assert!(!fresh.call("status", json!({})).is_error);
    }

    #[test]
    fn restart_keeps_project_context_but_requires_a_new_bridge() {
        use super::super::{
            board::{Act, Mood},
            memory::{FactKind, MemoryAct},
        };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        let data = dir.path().join("shop");
        fs::create_dir_all(&root).unwrap();
        let open = |shop: &Arc<Workshop>| {
            let found = Arc::clone(shop);
            Door::open(dir.path(), Arc::new(move |_| Ok(Arc::clone(&found)))).unwrap()
        };
        let shop = Workshop::open(&root, &data);
        let door = open(&shop);
        let old = Visitor::new(dir.path(), "codex", "Codex", &root);
        let _ = old.call("status", json!({}));
        let id = shop.view().seats[0].id.clone();
        shop.show_seat(&shop.seat(&id).unwrap(), Mood::Waiting, "waiting");
        shop.change_memory(MemoryAct::Add {
            kind: FactKind::Convention,
            text: "Keep test fixtures".into(),
        })
        .unwrap();
        shop.act(
            None,
            Act::Say {
                to: None,
                is_note: true,
                text: "Continue testing".into(),
            },
        )
        .unwrap();
        drop(door);
        shop.close();
        drop(shop);
        let restored = Workshop::open(&root, &data);
        let _door = open(&restored);
        assert_eq!(
            old.call("status", json!({"request_approval": true})).text,
            RESTARTED
        );
        assert!(restored.view().seats.is_empty());
        assert!(
            restored
                .view()
                .memory
                .iter()
                .any(|fact| fact.text == "Keep test fixtures")
        );
        restored.with_board(|board| {
            assert_eq!(board.agent(&id).unwrap().mood, Mood::Gone);
            assert!(board.messages().any(|msg| msg.text == "Continue testing"));
        });
        let fresh = Visitor::new(dir.path(), "codex", "Codex", &root);
        let _ = fresh.call("status", json!({}));
        assert_eq!(restored.view().seats[0].id, id);
    }

    #[test]
    fn a_command_ends_when_there_is_news() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(&root).unwrap();
        let shop = Workshop::open(&root, &dir.path().join("shop"));
        let found = Arc::clone(&shop);
        let _door = Door::open(dir.path(), Arc::new(move |_| Ok(Arc::clone(&found)))).unwrap();
        let visitor = Visitor::new(dir.path(), "test", "Test", &root);
        visitor.call("status", json!({}));
        let id = shop.view().seats[0].id.clone();
        let waiter = Visitor::new(dir.path(), "", "", &root);
        assert!(waiter.wait_command(&id).unwrap().contains(&id));
        let (there, agent) = (waiter.clone(), id.clone());
        let waiting = thread::spawn(move || there.wait_for_news(&agent, Duration::ZERO));
        thread::sleep(Duration::from_millis(300));
        assert!(!waiting.is_finished());
        let say = super::super::board::Act::Say {
            to: None,
            is_note: false,
            text: "wake up".to_owned(),
        };
        shop.act(None, say).unwrap();
        waiting.join().unwrap().unwrap();
        // It took no place, and left the news for the agent.
        assert_eq!(shop.view().seats.len(), 1);
        assert!(visitor.call("status", json!({})).text.contains("wake up"));
        assert!(waiter.wait_for_news("nobody", Duration::ZERO).is_err());
    }

    #[test]
    fn a_session_finds_its_place_again() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(&root).unwrap();
        let shop = Workshop::open(&root, &dir.path().join("shop"));
        shop.change_settings(|settings| {
            settings
                .wakes
                .insert("codex".to_owned(), "echo {session}".to_owned());
        })
        .unwrap();
        let found = Arc::clone(&shop);
        let _door = Door::open(dir.path(), Arc::new(move |_| Ok(Arc::clone(&found)))).unwrap();
        let ask = |visitor: &Visitor, session: &str| {
            let text = visitor
                .call_in(Some(session.to_owned()), "status", json!({}))
                .text;
            let id = text.strip_prefix("You are ").unwrap().split(' ').next();
            id.unwrap().to_owned()
        };
        let come = || Visitor::new(dir.path(), "codex", "Codex", &root);
        let (one, two) = (ask(&come(), "one"), ask(&come(), "two"));
        assert_ne!(one, two);
        for id in [&one, &two] {
            shop.stand_up(&shop.seat(id).unwrap());
        }
        // Whoever is started again is another visitor, and may be the second to have left.
        let again = come();
        assert_eq!(ask(&again, "two"), two);
        assert_eq!(ask(&again, "two"), two);
        // A new session leaves the places of those that sleep alone.
        let new = ask(&come(), "three");
        assert!(new != one && new != two);
        assert_eq!(shop.view().seats.len(), 3);
    }

    #[test]
    fn the_closest_project_counts() {
        let folders = [
            PathBuf::from("/a"),
            PathBuf::from("/a/b"),
            PathBuf::from("/ab"),
        ];
        assert_eq!(closest(&folders, Path::new("/a/b/c")), Some(&folders[1]));
        assert_eq!(closest(&folders, Path::new("/A/x")), Some(&folders[0]));
        assert_eq!(closest(&folders, Path::new("/abc")), None);
    }
}
