//! What each window has running. It all ends when the window closes or loads a different folder.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread::{self, JoinHandle},
};

use marrow_host::{
    Error, Result, live::net::lock, platform::family::Families, search::Cancel, server::Server,
    terminal::Terminal, watch::Watch,
};

use crate::live::Tail;

#[derive(Default)]
pub struct Session {
    pub watches: HashMap<u32, Watch>,
    pub terminals: HashMap<u32, Arc<Terminal>>,
    /// What the terminals printed last, by the same number.
    pub tails: HashMap<u32, Arc<Mutex<Tail>>>,
    pub servers: HashMap<u32, Arc<Server>>,
    pub searches: HashMap<u32, Cancel>,
    pub installs: HashMap<u32, Arc<AtomicBool>>,
    pub index: Option<Arc<marrow_host::index::keeper::Keeper>>,
    /// Tasks and other programs that run to their end.
    pub runs: Arc<Families>,
    /// Programs that can be ended while they run, by the number the window gave them.
    pub runs_to_cancel: HashMap<u32, Arc<Families>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        for search in self.searches.values() {
            search.store(true, Ordering::Relaxed);
        }
        for install in self.installs.values() {
            install.store(true, Ordering::Relaxed);
        }
        for tail in self.tails.values() {
            lock(tail).stop();
        }
        // Each can take a moment, so all at once.
        thread::scope(|scope| {
            scope.spawn(|| self.runs.close());
            for terminal in self.terminals.values() {
                scope.spawn(|| terminal.kill());
            }
            for server in self.servers.values() {
                scope.spawn(|| server.stop());
            }
        });
    }
}

#[derive(Default)]
pub struct Sessions {
    windows: Mutex<HashMap<String, Session>>,
    shared: AtomicU32,
    /// Sessions that are being ended.
    ending: Mutex<Vec<JoinHandle<()>>>,
}

impl Sessions {
    fn all(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.windows.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Runs `work` on the window's session. Keep it short: every window shares the lock.
    pub fn with<T>(&self, window: &str, work: impl FnOnce(&mut Session) -> T) -> T {
        work(self.all().entry(window.to_owned()).or_default())
    }

    pub fn terminal(&self, window: &str, id: u32) -> Result<Arc<Terminal>> {
        self.with(window, |session| session.terminals.get(&id).cloned())
            .ok_or_else(|| Error::unknown("This terminal has ended"))
    }

    pub fn tail(&self, window: &str, id: u32) -> Result<Arc<Mutex<Tail>>> {
        self.with(window, |session| session.tails.get(&id).cloned())
            .ok_or_else(|| Error::unknown("This terminal has ended"))
    }

    /// A number for a shared terminal, different in every window.
    pub fn next_shared(&self) -> u32 {
        self.shared.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// The terminal with this name for others is not shared any more.
    pub fn forget_shared(&self, window: &str, name: &str) {
        let tails: Vec<_> = self.with(window, |session| session.tails.values().cloned().collect());
        for tail in tails {
            let mut tail = lock(&tail);
            if tail.is_shared_as(name) {
                tail.stop();
            }
        }
    }

    pub fn server(&self, window: &str, id: u32) -> Result<Arc<Server>> {
        self.with(window, |session| session.servers.get(&id).cloned())
            .ok_or_else(|| Error::unknown("The language server has stopped"))
    }

    /// Ends what the window has running, without making the others wait for it.
    pub fn end(&self, window: &str) {
        let Some(ended) = self.all().remove(window) else {
            return;
        };
        let mut ending = lock(&self.ending);
        ending.retain(|one| !one.is_finished());
        ending.push(thread::spawn(move || drop(ended)));
    }

    pub fn end_all(&self) {
        let windows: Vec<String> = self.all().keys().cloned().collect();
        for window in windows {
            self.end(&window);
        }
        // Marrow ends after this, and would leave behind whatever is not done.
        for one in std::mem::take(&mut *lock(&self.ending)) {
            one.join().ok();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        net::{Ipv4Addr, TcpListener, TcpStream},
        time::{Duration, Instant},
    };

    use marrow_host::server::Program;

    use super::*;

    #[test]
    fn marrow_waits_until_what_a_closed_window_had_running_has_ended() {
        // Let go of at once, or the test would answer itself.
        let port = {
            let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            free.local_addr().unwrap().port()
        };
        let answers = || TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_ok();
        let serve = format!("require('http').createServer().listen({port}, '127.0.0.1')");
        let program = Program {
            program: "node".into(),
            args: vec!["-e".into(), serve],
            cwd: std::env::temp_dir(),
            env: HashMap::new(),
        };
        let server = Arc::new(Server::start(&program, |_| {}).unwrap());
        let sessions = Sessions::default();
        // Somebody may still have it in hand while the window closes.
        let _in_use = Arc::clone(&server);
        sessions.with("main", |session| session.servers.insert(1, server));
        let began = Instant::now();
        while !answers() {
            assert!(began.elapsed() < Duration::from_secs(20));
            thread::sleep(Duration::from_millis(20));
        }
        sessions.end("main");
        sessions.end_all();
        assert!(!answers());
    }
}
