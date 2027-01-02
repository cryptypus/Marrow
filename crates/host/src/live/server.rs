//! Everything live on this computer: the one listener, the projects, and what others have live.

use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, SocketAddr, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;

use super::{
    net::{self, Conditions, lock},
    protocol::{About, BackupOffer, Frame, Listed, Profile, Role},
    session::{Audience, Card, HostAt, Session, Signal},
};
use crate::{
    Error, Result,
    share::{FilterConfig, Rules},
    tailscale::{DEFAULT_PORT, PeerIdentity, TailscaleProvider, TailscaleState, TailscaleStatus},
};

pub type Sink = Arc<dyn Fn(Signal) + Send + Sync>;

/// Connections that nobody was let in with yet.
const STRANGERS: usize = 64;

/// Owned by the greeting closure, including while the OS is starting its thread.
struct GreetingSlot(Arc<AtomicUsize>);

impl GreetingSlot {
    fn reserve(count: &Arc<AtomicUsize>) -> Option<Self> {
        // The count protects capacity only. No connection data is published here.
        let mut used = count.load(Ordering::Relaxed);
        while used < STRANGERS {
            match count.compare_exchange_weak(used, used + 1, Ordering::Relaxed, Ordering::Relaxed)
            {
                Ok(_) => return Some(Self(Arc::clone(count))),
                Err(actual) => used = actual,
            }
        }
        None
    }
}

impl Drop for GreetingSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// A project that someone else has live.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    #[serde(flatten)]
    pub listed: Listed,
    pub host: String,
    pub login: String,
    pub address: String,
    pub is_own_device: bool,
}

struct Heard {
    listed: Vec<Listed>,
    who: PeerIdentity,
    port: u16,
}

pub struct Live {
    tailnet: Arc<dyn TailscaleProvider>,
    dir: PathBuf,
    sink: Sink,
    sessions: Mutex<Vec<Arc<Session>>>,
    profile_write: Mutex<()>,
    listening: Mutex<Option<SocketAddr>>,
    /// By address, what is live there.
    heard: Mutex<HashMap<IpAddr, Heard>>,
    names: Mutex<HashMap<IpAddr, (Instant, PeerIdentity)>>,
    status: Mutex<Option<(Instant, TailscaleStatus)>>,
    /// Computers that did not answer, and when to ask them again.
    silent: Mutex<HashMap<IpAddr, (Instant, u32)>>,
    strangers: Arc<AtomicUsize>,
    is_looking: AtomicBool,
    is_closed: AtomicBool,
    /// Where backups of the user's other devices are kept.
    backups: PathBuf,
}

impl Live {
    pub fn new(tailnet: Arc<dyn TailscaleProvider>, dir: &Path, sink: Sink) -> Arc<Self> {
        remove_discarded(&dir.with_file_name(UNSAVED));
        let live = Arc::new(Self {
            tailnet,
            dir: dir.to_owned(),
            sink,
            sessions: Mutex::default(),
            profile_write: Mutex::default(),
            listening: Mutex::default(),
            heard: Mutex::default(),
            names: Mutex::default(),
            status: Mutex::default(),
            silent: Mutex::default(),
            strangers: Arc::new(AtomicUsize::new(0)),
            is_looking: AtomicBool::new(false),
            is_closed: AtomicBool::new(false),
            backups: dir.with_file_name("received-backups"),
        });
        let weak = Arc::downgrade(&live);
        thread::spawn(move || tick(&weak));
        live
    }

    pub(super) fn tell(&self, signal: Signal) {
        (self.sink)(signal);
    }

    pub(super) fn connect(&self, mine: IpAddr, to: SocketAddr) -> Result<TcpStream> {
        if self.conditions().is_cut() {
            return Err(Error::unknown("There is no network"));
        }
        net::connect(mine, to)
    }

    pub(super) fn conditions(&self) -> Conditions {
        self.tailnet.conditions()
    }

    pub(super) fn dir_of(&self, project: &str) -> PathBuf {
        self.dir.join(project)
    }

    /// What Tailscale says, at most a few seconds old.
    pub fn status(&self, age: Duration) -> TailscaleStatus {
        if let Some((when, status)) = &*lock(&self.status)
            && when.elapsed() < age
        {
            return status.clone();
        }
        let status = self.tailnet.status();
        *lock(&self.status) = Some((Instant::now(), status.clone()));
        status
    }

    pub(super) fn address(&self) -> Result<IpAddr> {
        if let Some(address) = *lock(&self.listening) {
            return Ok(address.ip());
        }
        self.tailnet.local_bind_ip()
    }

    pub(super) fn who_is(&self, ip: IpAddr) -> Result<PeerIdentity> {
        if let Some((when, who)) = lock(&self.names).get(&ip)
            && when.elapsed() < Duration::from_secs(120)
        {
            return Ok(who.clone());
        }
        let who = self.tailnet.who_is(ip)?;
        lock(&self.names).insert(ip, (Instant::now(), who.clone()));
        Ok(who)
    }

    fn me(&self) -> Result<PeerIdentity> {
        let status = self.status(Duration::from_secs(5));
        match (status.state, status.self_identity) {
            (TailscaleState::Running, Some(me)) => Ok(me),
            _ => Err(Error::unknown(
                status
                    .next_step
                    .unwrap_or_else(|| "Tailscale is not running".to_owned()),
            )),
        }
    }

    // Projects here.

    pub fn profile(&self) -> Result<Profile> {
        let path = self.dir.with_file_name("profile.json");
        match std::fs::read(path) {
            Ok(bytes) => {
                let profile: Profile = serde_json::from_slice(&bytes).map_err(Error::unknown)?;
                if !profile.valid() {
                    return Err(Error::unknown("Invalid profile"));
                }
                Ok(profile)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Profile::default()),
            Err(error) => Err(Error::unknown(error)),
        }
    }

    pub fn set_profile(&self, profile: Profile) -> Result<Profile> {
        if !profile.valid() {
            return Err(Error::unknown(
                "Check the username, display name and PNG picture",
            ));
        }
        let _guard = lock(&self.profile_write);
        let bytes = serde_json::to_vec_pretty(&profile).map_err(Error::unknown)?;
        crate::files::write(&self.dir.with_file_name("profile.json"), &bytes, true, true)?;
        for session in self.sessions() {
            session.set_profile(&profile);
        }
        Ok(profile)
    }

    pub fn sessions(&self) -> Vec<Arc<Session>> {
        lock(&self.sessions).clone()
    }

    pub fn session(&self, id: &str) -> Result<Arc<Session>> {
        lock(&self.sessions)
            .iter()
            .find(|session| session.id == id && !session.is_over())
            .cloned()
            .ok_or_else(|| Error::unknown("This project is not live"))
    }

    pub fn session_at(&self, root: &Path) -> Option<Arc<Session>> {
        lock(&self.sessions)
            .iter()
            .find(|session| same_folder(&session.root, root) && !session.is_over())
            .cloned()
    }

    fn cards(&self) -> Vec<Card> {
        let Ok(folders) = std::fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        folders
            .flatten()
            .filter_map(|folder| {
                let text = std::fs::read(folder.path().join("project.json")).ok()?;
                serde_json::from_slice(&text).ok()
            })
            .collect()
    }

    /// What is remembered about a folder that was live before.
    pub fn card_at(&self, root: &Path) -> Option<Card> {
        self.cards()
            .into_iter()
            .find(|card| same_folder(&card.root, root))
    }

    /// Where a project of someone else goes: where it was before, or a new folder in `parent`.
    pub fn folder_for(&self, project: &str, name: &str, parent: &Path) -> PathBuf {
        let is_kept = !self.is_unsaved(&parent.join("any"));
        let known = self.cards().into_iter().find(|card| {
            // An own project on this computer cannot be joined into its own folder.
            card.about.project == project
                && card.root.is_dir()
                && is_kept != self.is_unsaved(&card.root)
        });
        if let Some(card) = known {
            return card.root;
        }
        let name: String = name
            .chars()
            .map(|letter| match letter {
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
                letter if letter.is_control() => '-',
                letter => letter,
            })
            .take(80)
            .collect();
        let name = match name.trim_matches(['.', ' ']) {
            "" => "Project",
            name => name,
        };
        let is_free = |path: &Path| {
            std::fs::read_dir(path).map_or(!path.exists(), |mut entries| entries.next().is_none())
        };
        let mut folder = parent.join(name);
        let mut number = 2;
        // One that waits to be removed is not free either.
        let is_free = |path: &Path| {
            let mut mark = path.as_os_str().to_owned();
            mark.push(DISCARDED);
            is_free(path) && !PathBuf::from(mark).exists()
        };
        while !is_free(&folder) {
            folder = parent.join(format!("{name} {number}"));
            number += 1;
        }
        folder
    }

    /// Where copies are that nobody wants to keep, beside what is known about live projects.
    pub fn unsaved_dir(&self) -> PathBuf {
        self.dir.with_file_name(UNSAVED)
    }

    fn is_unsaved(&self, root: &Path) -> bool {
        root.parent()
            .is_some_and(|parent| parent == self.unsaved_dir())
    }

    /// Removes a copy that was joined without saving it, and what is remembered about it. Only
    /// called once the user said so. A folder that is still in use goes at the next start.
    pub fn discard(&self, root: &Path) -> Result<()> {
        if !self.is_unsaved(root) || root.file_name().is_none() {
            return Err(Error::unknown("This folder is one that you keep"));
        }
        if self.session_at(root).is_some() {
            return Err(Error::unknown("Leave the project first"));
        }
        let card = self.card_at(root);
        let mut mark = root.as_os_str().to_owned();
        mark.push(DISCARDED);
        std::fs::write(PathBuf::from(mark), "")?;
        if let Some(card) = card.filter(|card| is_id(&card.about.project)) {
            std::fs::remove_dir_all(self.dir_of(&card.about.project)).ok();
        }
        if let Some(data) = self.dir.parent() {
            std::fs::remove_dir_all(crate::backup::project_backup_dir(data, root)).ok();
        }
        let dir = self.unsaved_dir();
        // The window that shows it needs a moment to let go.
        thread::spawn(move || {
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(500));
                if remove_discarded(&dir) {
                    return;
                }
            }
        });
        Ok(())
    }

    /// Remembers what was left out when the user agreed to go live.
    pub fn agreed(&self, project: &str, left_out: &[String]) {
        super::store::save(&self.dir_of(project).join("left-out"), &left_out).ok();
    }

    /// What was left out when the user agreed to go live, and would be shared now, for example
    /// because `.gitignore` was changed.
    pub fn newly_shared(&self, card: &Card) -> Vec<String> {
        let left_out: Vec<String> =
            super::store::load(&self.dir_of(&card.about.project).join("left-out"))
                .unwrap_or_default();
        let mut rules = Rules::new(&card.root, card.about.filter.clone());
        let mut shared: Vec<_> = left_out
            .into_iter()
            .filter(|path| {
                // Its own folders may have a `.gitignore` too.
                for (at, _) in path.match_indices('/') {
                    rules.read_ignore(&path[..at]);
                }
                std::fs::symlink_metadata(card.root.join(path))
                    .is_ok_and(|meta| rules.allows(path, meta.is_dir()).is_ok())
            })
            .collect();
        shared.sort();
        shared
    }

    /// Makes a folder live. Everything slow happens afterwards.
    pub fn go_live(
        self: &Arc<Self>,
        root: &Path,
        audience: Option<Audience>,
        filter: Option<FilterConfig>,
    ) -> Result<Arc<Session>> {
        if let Some(session) = self.session_at(root) {
            return Ok(session);
        }
        let root = std::path::absolute(root)?;
        if !root.is_dir() {
            return Err(Error::unknown("Open a folder first"));
        }
        let me = self.me()?;
        self.listen()?;
        let card = match self.card_at(&root) {
            Some(mut card) => {
                card.let_in.clear();
                if !card.is_host {
                    // It was someone else's, and goes on here.
                    card.about.epoch += 1;
                    card.is_host = true;
                    card.host_at = None;
                }
                if let Some(audience) = audience {
                    card.audience = audience;
                }
                if let Some(filter) = filter {
                    card.about.filter = filter;
                }
                card
            }
            None => Card {
                about: About {
                    project: hex::encode(rand::random::<[u8; 16]>()),
                    name: root.file_name().map_or_else(
                        || root.to_string_lossy().into_owned(),
                        |name| name.to_string_lossy().into_owned(),
                    ),
                    epoch: 1,
                    members: Vec::new(),
                    filter: filter.unwrap_or_default(),
                },
                root,
                audience: audience.unwrap_or_default(),
                is_host: true,
                host_at: None,
                resume: true,
                role: Role::Editor,
                let_in: HashMap::new(),
            },
        };
        self.start(card, &me)
    }

    fn start(self: &Arc<Self>, card: Card, me: &PeerIdentity) -> Result<Arc<Session>> {
        let session = Session::open(self, card, me)?;
        {
            let _guard = lock(&self.profile_write);
            lock(&self.sessions).push(Arc::clone(&session));
            if let Ok(profile) = self.profile() {
                session.set_profile(&profile);
            }
        }
        self.look();
        self.announce();
        session.changed();
        Ok(session)
    }

    /// Joins a project that someone has live. Its files come into `root`.
    pub fn join(
        self: &Arc<Self>,
        address: &str,
        project: &str,
        root: &Path,
    ) -> Result<Arc<Session>> {
        if let Ok(session) = self.session(project) {
            session.wake_connecting();
            return Ok(session);
        }
        let me = self.me()?;
        let address: SocketAddr = address.parse().map_err(Error::unknown)?;
        let (listed, who) = {
            let heard = lock(&self.heard);
            let there = heard
                .get(&address.ip())
                .ok_or_else(|| Error::unknown("This server is gone"))?;
            let listed = there
                .listed
                .iter()
                .find(|listed| listed.project == project)
                .cloned()
                .ok_or_else(|| Error::unknown("This server is gone"))?;
            (listed, there.who.clone())
        };
        if !is_id(&listed.project) {
            return Err(Error::unknown("This server is not valid"));
        }
        let host_at = Some(HostAt {
            login: who.login,
            device: who.device_name,
            address: address.to_string(),
        });
        std::fs::create_dir_all(root)?;
        let root = std::path::absolute(root)?;
        let known = self
            .cards()
            .into_iter()
            .find(|card| card.about.project == project && same_folder(&card.root, &root));
        let card = match known {
            Some(card) => Card {
                is_host: false,
                host_at,
                ..card
            },
            None => {
                // Another copy of it, elsewhere on this computer, starts from nothing.
                let dir = self.dir_of(project);
                if dir.exists() {
                    std::fs::rename(
                        &dir,
                        dir.with_extension(format!("{:x}", super::store::now())),
                    )?;
                }
                Card {
                    about: About {
                        project: listed.project,
                        name: listed.name,
                        epoch: listed.epoch,
                        members: Vec::new(),
                        filter: FilterConfig::default(),
                    },
                    root,
                    audience: Audience::default(),
                    is_host: false,
                    host_at,
                    resume: true,
                    role: Role::Viewer,
                    let_in: HashMap::new(),
                }
            }
        };
        self.start(card, &me)
    }

    /// Goes on with a project that was live when Marrow ended.
    pub fn resume(self: &Arc<Self>, root: &Path) -> Result<Option<Arc<Session>>> {
        if let Some(session) = self.session_at(root) {
            return Ok(Some(session));
        }
        let Some(card) = self.card_at(root).filter(|card| card.resume) else {
            return Ok(None);
        };
        let me = self.me()?;
        if card.is_host {
            self.listen()?;
        }
        self.start(card, &me).map(Some)
    }

    pub(super) fn ended(self: &Arc<Self>, id: &str) {
        let mut sessions = lock(&self.sessions);
        sessions.retain(|session| session.id != id || !session.is_over());
        drop(sessions);
        self.announce();
    }

    /// When Marrow closes. Projects go on the next time their folder is opened.
    pub fn close(&self) {
        self.is_closed.store(true, Ordering::Relaxed);
        let sessions = std::mem::take(&mut *lock(&self.sessions));
        for session in &sessions {
            session.shut();
        }
        for session in &sessions {
            session.finish();
        }
        // Lets the listener notice.
        if let Some(address) = lock(&self.listening).take() {
            #[cfg(test)]
            let Some(address) = net::loopback::remove(address) else {
                return;
            };
            TcpStream::connect_timeout(&address, Duration::from_secs(1)).ok();
        }
    }

    // Being found.

    /// Listens on the address that only the tailnet reaches.
    pub fn listen(self: &Arc<Self>) -> Result<SocketAddr> {
        let mut listening = lock(&self.listening);
        if let Some(address) = *listening {
            return Ok(address);
        }
        // Whoever was still looking around must not take the port again.
        if self.is_closed.load(Ordering::Relaxed) {
            return Err(Error::unknown("Marrow is closing"));
        }
        let ip = self.tailnet.local_bind_ip()?;
        if !self.tailnet.is_allowed_ip(ip) {
            return Err(Error::unknown(
                "Marrow only listens on Tailscale's own address",
            ));
        }
        let address = SocketAddr::new(ip, DEFAULT_PORT);
        #[cfg(test)]
        let listener = net::loopback::bind(address);
        #[cfg(not(test))]
        let listener = std::net::TcpListener::bind(address);
        let listener = listener.map_err(|error| {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                Error::unknown("Another Marrow is already live on this computer")
            } else {
                Error::from(error)
            }
        })?;
        *listening = Some(address);
        let weak = Arc::downgrade(self);
        thread::Builder::new()
            .name("live listen".to_owned())
            .spawn(move || {
                for stream in listener.incoming() {
                    let Some(live) = weak.upgrade() else {
                        return;
                    };
                    if live.is_closed.load(Ordering::Relaxed) {
                        return;
                    }
                    let Ok(stream) = stream else {
                        thread::sleep(Duration::from_millis(50));
                        continue;
                    };
                    let Some(slot) = GreetingSlot::reserve(&live.strangers) else {
                        continue;
                    };
                    let started = thread::Builder::new().spawn(move || {
                        let _slot = slot;
                        live.greet(stream).ok();
                    });
                    if started.is_err() {
                        thread::sleep(Duration::from_millis(50));
                    }
                }
            })?;
        Ok(address)
    }

    /// Finds out who it is, from Tailscale and not from them, and what they want.
    fn greet(self: &Arc<Self>, mut stream: TcpStream) -> Result<()> {
        net::prepare(&stream)?;
        #[cfg(test)]
        let ip = net::loopback::peer(&stream)?;
        #[cfg(not(test))]
        let ip = stream.peer_addr()?.ip();
        if !self.tailnet.is_allowed_ip(ip) {
            return Err(Error::unknown("Not from the tailnet"));
        }
        let who = self.who_is(ip)?;
        net::greet(&mut stream)?;
        match net::read(&mut stream, net::SMALL)? {
            Frame::List => net::write(&mut stream, &Frame::Listing(self.visible_to(&who))),
            Frame::Announce(listed) => {
                self.heard(ip, &who, listed);
                Ok(())
            }
            Frame::Join(join) => match self.session(&join.project) {
                Ok(session) => session.admit(stream, ip, &who, &join),
                Err(_) => net::write(
                    &mut stream,
                    &Frame::Denied("This project is not live here".to_owned()),
                ),
            },
            Frame::Second { key } => {
                let sessions = self.sessions();
                for session in sessions {
                    if session.has_key(key, ip) {
                        session.attach(stream, ip, key);
                        break;
                    }
                }
                Ok(())
            }
            Frame::Backup(offer) => {
                let is_mine = self.me().is_ok_and(|me| me.login == who.login);
                let answer = if is_mine {
                    match self.take_backup(&mut stream, &who, &offer) {
                        Ok(()) => Frame::Same,
                        Err(error) => Frame::Denied(error.message),
                    }
                } else {
                    Frame::Denied("Backups are only taken from your own devices".to_owned())
                };
                net::write(&mut stream, &answer)
            }
            _ => Err(Error::unknown("Not understood")),
        }
    }

    fn take_backup(
        &self,
        stream: &mut TcpStream,
        who: &PeerIdentity,
        offer: &BackupOffer,
    ) -> Result<()> {
        const MAX_BACKUP_BYTES: u64 = 512 * 1024 * 1024;
        if offer.size > MAX_BACKUP_BYTES {
            return Err(Error::unknown("This backup exceeds the 512 MB size limit"));
        }
        // Names come from another computer, so only plain ones are used.
        let plain = |name: &str| -> String {
            let name: String = name
                .chars()
                .map(|letter| match letter {
                    '.' | '-' | '_' | ' ' => letter,
                    letter if letter.is_alphanumeric() => letter,
                    _ => '_',
                })
                .take(120)
                .collect();
            name.trim_matches(['.', ' ']).to_owned()
        };
        let (device, project, file) = (
            plain(&who.device_name),
            plain(&offer.project),
            plain(&offer.file),
        );
        if device.is_empty()
            || project.is_empty()
            || file.is_empty()
            || crate::share::clean_path(&device).is_err()
            || crate::share::clean_path(&project).is_err()
            || crate::share::clean_path(&file).is_err()
        {
            return Err(Error::unknown("This backup has no valid name"));
        }
        let folder = self.backups.join(device).join(project);
        std::fs::create_dir_all(&folder)?;
        let temporary = folder.join(format!("{file}{}", crate::files::TEMPORARY));
        let mut receive = || -> Result<()> {
            let mut out = std::fs::File::create(&temporary)?;
            let mut hash = <sha2::Sha256 as sha2::Digest>::new();
            let mut size = 0;
            while size < offer.size {
                let Frame::Part(bytes) = net::read(stream, net::LARGE)? else {
                    return Err(Error::unknown("Not understood"));
                };
                size += bytes.len() as u64;
                if bytes.is_empty() || size > offer.size {
                    return Err(Error::unknown("The backup is not as long as announced"));
                }
                sha2::Digest::update(&mut hash, &bytes);
                std::io::Write::write_all(&mut out, &bytes)?;
            }
            if hex::encode(sha2::Digest::finalize(hash)) != offer.digest {
                return Err(Error::unknown("The backup arrived damaged"));
            }
            out.sync_all()?;
            drop(out);
            Ok(std::fs::rename(&temporary, folder.join(&file))?)
        };
        let received = receive();
        if received.is_err() {
            std::fs::remove_file(&temporary).ok();
        }
        received
    }

    /// Sends a backup, already encrypted, to another device of the user.
    pub fn send_backup(&self, to: IpAddr, project: &str, archive: &Path) -> Result<()> {
        let who = self.who_is(to)?;
        if who.login != self.me()?.login {
            return Err(Error::unknown("Backups only go to your own devices"));
        }
        let bytes = std::fs::read(archive)?;
        let mut stream = self.connect(self.address()?, SocketAddr::new(to, DEFAULT_PORT))?;
        stream.set_write_timeout(Some(Duration::from_secs(60)))?;
        stream.set_read_timeout(Some(Duration::from_secs(60)))?;
        let offer = BackupOffer {
            project: project.to_owned(),
            file: archive
                .file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
            size: bytes.len() as u64,
            digest: crate::share::digest_hex(&bytes),
        };
        net::write(&mut stream, &Frame::Backup(offer))?;
        for part in bytes.chunks(1024 * 1024) {
            net::write(&mut stream, &Frame::Part(serde_bytes::ByteBuf::from(part)))?;
        }
        match net::read(&mut stream, net::SMALL)? {
            Frame::Same => Ok(()),
            Frame::Denied(why) => Err(Error::unknown(why)),
            _ => Err(Error::unknown("The other device did not take the backup")),
        }
    }

    fn visible_to(&self, who: &PeerIdentity) -> Vec<Listed> {
        self.sessions()
            .iter()
            .filter_map(|session| session.listed(who))
            .collect()
    }

    /// Tells everyone what they may see here, so that it appears at once.
    pub fn announce(self: &Arc<Self>) {
        let live = Arc::clone(self);
        thread::spawn(move || {
            let Ok(mine) = live.address() else {
                return;
            };
            let status = live.status(Duration::from_secs(5));
            for peer in status.peers.iter().filter(|peer| peer.online) {
                let Some(ip) = peer.ips.iter().find_map(|ip| {
                    let ip: IpAddr = ip.parse().ok()?;
                    (ip.is_ipv4() == mine.is_ipv4()).then_some(ip)
                }) else {
                    continue;
                };
                let live = Arc::clone(&live);
                thread::spawn(move || {
                    let tell = || {
                        let who = live.who_is(ip)?;
                        let listed = live.visible_to(&who);
                        let mut stream = live.connect(mine, SocketAddr::new(ip, DEFAULT_PORT))?;
                        net::write(&mut stream, &Frame::Announce(listed))
                    };
                    // One lost connection must not keep a project from appearing.
                    tell().or_else(|_| {
                        thread::sleep(Duration::from_millis(1_500));
                        tell()
                    })
                });
            }
        });
    }

    // Finding others.

    pub fn servers(&self) -> Vec<Server> {
        let me = self.me().ok();
        let mut servers: Vec<Server> = lock(&self.heard)
            .iter()
            .flat_map(|(ip, there)| {
                let me = me.clone();
                there.listed.iter().map(move |listed| Server {
                    listed: listed.clone(),
                    host: there.who.display_name.clone(),
                    login: there.who.login.clone(),
                    address: SocketAddr::new(*ip, there.port).to_string(),
                    is_own_device: me.as_ref().is_some_and(|me| me.login == there.who.login),
                })
            })
            .collect();
        servers.sort_by(|a, b| {
            (&a.listed.name, &a.host, &a.address).cmp(&(&b.listed.name, &b.host, &b.address))
        });
        servers
    }

    fn heard(&self, ip: IpAddr, who: &PeerIdentity, mut listed: Vec<Listed>) {
        listed.truncate(100);
        listed.retain(|listed| is_id(&listed.project) && listed.name.len() < 300);
        let address = SocketAddr::new(ip, DEFAULT_PORT);
        for session in self.sessions() {
            if let Some(there) = listed.iter().find(|listed| listed.project == session.id) {
                session.heard_of(who, address, there.epoch);
            }
        }
        let is_new = {
            let mut heard = lock(&self.heard);
            let old = heard.get(&ip).map(|there| there.listed.clone());
            if listed.is_empty() {
                heard.remove(&ip);
                old.is_some()
            } else {
                let is_new = old.as_ref() != Some(&listed);
                heard.insert(
                    ip,
                    Heard {
                        listed,
                        who: who.clone(),
                        port: DEFAULT_PORT,
                    },
                );
                is_new
            }
        };
        if is_new {
            self.tell(Signal::Servers);
        }
    }

    /// Starts to look for projects of others, and to be told about them.
    pub fn look(self: &Arc<Self>) {
        self.listen().ok();
        if self.is_looking.swap(true, Ordering::Relaxed) {
            return;
        }
        let weak = Arc::downgrade(self);
        thread::spawn(move || {
            loop {
                let Some(live) = weak.upgrade() else {
                    return;
                };
                if live.is_closed.load(Ordering::Relaxed) {
                    return;
                }
                live.discover(false);
                drop(live);
                // Announcements bring news at once. This finds what they missed.
                thread::sleep(Duration::from_secs(20));
            }
        });
    }

    /// An explicit refresh must retry even peers that failed the last background check.
    pub fn ask_around(self: &Arc<Self>) {
        self.discover(true);
    }

    fn discover(self: &Arc<Self>, refresh: bool) {
        // Tailscale may have been started since.
        self.listen().ok();
        let status = self.status(Duration::from_secs(3));
        let Ok(mine) = self.address() else {
            return;
        };
        let online: Vec<IpAddr> = status
            .peers
            .iter()
            .filter(|peer| peer.online)
            .filter_map(|peer| {
                peer.ips.iter().find_map(|ip| {
                    let ip: IpAddr = ip.parse().ok()?;
                    (ip.is_ipv4() == mine.is_ipv4()).then_some(ip)
                })
            })
            .collect();
        let there: HashSet<IpAddr> = online.iter().copied().collect();
        let left: Vec<IpAddr> = lock(&self.heard)
            .keys()
            .filter(|ip| !there.contains(ip))
            .copied()
            .collect();
        for ip in left {
            lock(&self.heard).remove(&ip);
            self.tell(Signal::Servers);
        }
        let ask: Vec<IpAddr> = online
            .into_iter()
            .filter(|ip| {
                refresh
                    || lock(&self.silent)
                        .get(ip)
                        .is_none_or(|(until, _)| Instant::now() >= *until)
            })
            .collect();
        for some in ask.chunks(16) {
            thread::scope(|scope| {
                for ip in some {
                    scope.spawn(move || {
                        let listed = self.ask(mine, *ip);
                        match listed {
                            Ok((who, listed)) => {
                                lock(&self.silent).remove(ip);
                                self.heard(*ip, &who, listed);
                            }
                            Err(_) => {
                                // Most devices do not run Marrow. If one starts to, it says so.
                                let mut silent = lock(&self.silent);
                                let times = silent.get(ip).map_or(0, |(_, times)| *times);
                                let wait = Duration::from_secs(15 << times.min(3));
                                silent.insert(*ip, (Instant::now() + wait, times + 1));
                                drop(silent);
                                if lock(&self.heard).remove(ip).is_some() {
                                    self.tell(Signal::Servers);
                                }
                            }
                        }
                    });
                }
            });
        }
    }

    fn ask(&self, mine: IpAddr, ip: IpAddr) -> Result<(PeerIdentity, Vec<Listed>)> {
        let who = self.who_is(ip)?;
        let mut stream = self.connect(mine, SocketAddr::new(ip, DEFAULT_PORT))?;
        net::write(&mut stream, &Frame::List)?;
        match net::read(&mut stream, net::SMALL)? {
            Frame::Listing(listed) => Ok((who, listed)),
            _ => Err(Error::unknown("Not understood")),
        }
    }

    /// The network may be another one now, for example after sleep.
    fn network_changed(self: &Arc<Self>) {
        lock(&self.silent).clear();
        lock(&self.names).clear();
        *lock(&self.status) = None;
        for session in self.sessions() {
            session.wake_connecting();
            session.rescan();
        }
    }
}

fn tick(live: &Weak<Live>) {
    let often = Duration::from_millis(500);
    let mut last = std::time::SystemTime::now();
    loop {
        thread::sleep(often);
        let Some(live) = live.upgrade() else {
            return;
        };
        if live.is_closed.load(Ordering::Relaxed) {
            return;
        }
        let slept = last.elapsed().unwrap_or_default() > Duration::from_secs(10);
        last = std::time::SystemTime::now();
        if slept {
            live.network_changed();
        }
        for session in live.sessions() {
            session.tick();
        }
    }
}

/// The folder for copies that are not kept.
pub const UNSAVED: &str = "live-unsaved";
/// Ends the name of an empty file beside a copy that may go.
const DISCARDED: &str = ".discarded";

/// Removes the copies that the user gave up. Whether all of them are gone.
fn remove_discarded(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return true;
    };
    let mut is_done = true;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(copy) = name.to_str().and_then(|name| name.strip_suffix(DISCARDED)) else {
            continue;
        };
        let copy = dir.join(copy);
        if copy.is_dir() && std::fs::remove_dir_all(&copy).is_err() {
            is_done = false;
        } else {
            std::fs::remove_file(entry.path()).ok();
        }
    }
    is_done
}

fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|letter| letter.is_ascii_hexdigit())
}

fn same_folder(a: &Path, b: &Path) -> bool {
    a == b || same_file::is_same_file(a, b).unwrap_or(false)
}

#[cfg(test)]
#[test]
fn greeting_slots_bound_concurrent_attempts_and_reopen() {
    let count = Arc::new(AtomicUsize::new(0));
    let held: Vec<_> = (1..STRANGERS)
        .map(|_| GreetingSlot::reserve(&count).unwrap())
        .collect();
    let barrier = std::sync::Barrier::new(4);
    let winners = thread::scope(|scope| {
        let attempts: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    GreetingSlot::reserve(&count)
                })
            })
            .collect();
        attempts
            .into_iter()
            .filter_map(|attempt| attempt.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(winners.len(), 1);
    assert!(GreetingSlot::reserve(&count).is_none());
    drop(winners);
    // A failed spawn drops its closure without calling it.
    let slot = GreetingSlot::reserve(&count).unwrap();
    drop(move || drop(slot));
    drop(held);
    assert_eq!(count.load(Ordering::Relaxed), 0);
}

#[cfg(test)]
#[test]
fn manual_refresh_retries_a_peer_during_backoff() {
    let mut network = super::session::tests::Net::new(0, 0);
    let ann = network.add("Ann");
    let bea = network.add("Bea");
    let ip = bea.live.address().unwrap();
    lock(&ann.live.silent).insert(ip, (Instant::now() + Duration::from_secs(120), 4));
    ann.live.discover(false);
    assert!(lock(&ann.live.silent).contains_key(&ip));
    ann.live.ask_around();
    assert!(!lock(&ann.live.silent).contains_key(&ip));
}
