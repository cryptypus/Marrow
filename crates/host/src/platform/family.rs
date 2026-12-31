//! A program and everything it started, such as a web server behind `npm run dev`, so that
//! nothing stays behind when Marrow ends it.

use std::{
    collections::HashSet,
    path::Path,
    process::Child,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use sysinfo::{
    Pid, Process, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, Signal, System, UpdateKind,
};

use crate::live::net::lock;

/// How long programs may take to end by themselves, on systems that can ask them to.
const PATIENCE: Duration = Duration::from_millis(500);

pub struct Family {
    root: Pid,
    /// When the first program began. Its number may belong to another program by now.
    began: Option<u64>,
    /// Windows keeps count itself, also of those whose parent has gone.
    #[cfg(windows)]
    job: Option<win32job::Job>,
    /// Held while it is being ended, so that whoever comes second waits until it is done.
    is_ended: Mutex<bool>,
}

/// All programs that run now. Nothing if the system does not tell.
fn look() -> Option<System> {
    let mut system = System::new().ok()?;
    let what = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always);
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
    Some(system)
}

impl Family {
    /// Call it as soon as the program has started: what it starts before this can be missed.
    pub fn of(child: &Child) -> Self {
        #[cfg(windows)]
        let handle = Some(std::os::windows::io::AsRawHandle::as_raw_handle(child));
        Self::new(
            child.id(),
            #[cfg(windows)]
            handle,
        )
    }

    /// The same for a shell in a terminal.
    pub fn of_shell(child: &dyn portable_pty::Child) -> Option<Self> {
        Some(Self::new(
            child.process_id()?,
            #[cfg(windows)]
            child.as_raw_handle(),
        ))
    }

    fn new(pid: u32, #[cfg(windows)] handle: Option<std::os::windows::io::RawHandle>) -> Self {
        // First of all, so that it misses as little as possible.
        #[cfg(windows)]
        let job = handle.and_then(job_for);
        let root = Pid::from_u32(pid);
        let began = System::new().ok().and_then(|mut system| {
            let what = ProcessRefreshKind::nothing();
            system.refresh_processes_specifics(ProcessesToUpdate::Some(&[root]), true, what);
            system.process(root).map(Process::start_time)
        });
        Self {
            root,
            began,
            #[cfg(windows)]
            job,
            is_ended: Mutex::default(),
        }
    }

    /// Those Windows counted, if it could.
    fn counted(&self) -> Option<Vec<Pid>> {
        #[cfg(windows)]
        return self
            .job
            .as_ref()?
            .query_process_id_list()
            .ok()
            .map(|all| all.into_iter().map(Pid::from).collect());
        #[cfg(not(windows))]
        None
    }

    /// Whether another program has the number of the first one now.
    fn is_replaced(&self, system: &System) -> bool {
        let root = system.process(self.root);
        root.is_some_and(|root| Some(root.start_time()) != self.began)
    }

    /// Tells the group that the first program leads, if it does. Those whose parent has gone are
    /// still in it. Windows has no such groups.
    fn tell_group(&self, signal: &str) -> bool {
        cfg!(unix)
            && crate::process::command("kill").is_ok_and(|mut kill| {
                kill.args([signal, "--", &format!("-{}", self.root)]);
                kill.output().is_ok_and(|output| output.status.success())
            })
    }

    fn members(&self, system: &System) -> HashSet<Pid> {
        let mut found: HashSet<Pid> = self.counted().unwrap_or_default().into_iter().collect();
        if self.is_replaced(system) {
            return found;
        }
        if system.process(self.root).is_some() {
            found.insert(self.root);
        }
        // Everything a terminal runs is in the session of its shell, also after the shell ended.
        let in_session = system
            .processes()
            .iter()
            .filter(|(_, one)| cfg!(unix) && one.session_id() == Some(self.root));
        found.extend(in_session.map(|(pid, _)| *pid));
        loop {
            let more: Vec<Pid> = system
                .processes()
                .iter()
                .filter(|(pid, one)| !found.contains(pid) && is_child(one, &found, system))
                .map(|(pid, _)| *pid)
                .collect();
            if more.is_empty() {
                return found;
            }
            found.extend(more);
        }
    }

    /// Whether nothing of it runs any more.
    fn is_over(&self) -> bool {
        if let Some(counted) = self.counted() {
            return counted.is_empty();
        }
        let Some(system) = look() else {
            return false;
        };
        self.members(&system).is_empty() && (self.is_replaced(&system) || !self.tell_group("-0"))
    }

    /// Ends all of it. On Windows a program with windows of its own, such as a browser or another
    /// editor, stays open with what it started: it may hold unsaved work.
    pub fn end(&self) {
        let mut is_ended = lock(&self.is_ended);
        if std::mem::replace(&mut *is_ended, true)
            || self.counted().is_some_and(|counted| counted.is_empty())
        {
            return;
        }
        let began = Instant::now();
        // More than once, for what was started in the meantime.
        for _ in 0..20 {
            let Some(system) = look() else {
                return;
            };
            let members = self.members(&system);
            let doomed: Vec<&Process> = members
                .iter()
                .filter(|pid| !self.stays(**pid, &members, &system))
                .filter_map(|pid| system.process(*pid))
                .filter(|one| one.status() != ProcessStatus::Zombie)
                .collect();
            let gently = began.elapsed() < PATIENCE;
            let signal = if gently { "-TERM" } else { "-KILL" };
            let is_heard = !self.is_replaced(&system) && self.tell_group(signal);
            if doomed.is_empty() && !(is_heard && gently) {
                return;
            }
            stop(&doomed, gently);
            thread::sleep(Duration::from_millis(50));
        }
    }

    /// Whether it, or what started it, has windows of its own.
    fn stays(&self, pid: Pid, members: &HashSet<Pid>, system: &System) -> bool {
        let mut seen = HashSet::new();
        let mut next = Some(pid);
        while let Some(pid) = next.filter(|pid| *pid != self.root && members.contains(pid)) {
            let Some(one) = system.process(pid).filter(|_| seen.insert(pid)) else {
                return false;
            };
            if one.exe().is_some_and(has_windows) {
                return true;
            }
            next = one.parent();
        }
        false
    }
}

fn is_child(one: &Process, parents: &HashSet<Pid>, system: &System) -> bool {
    one.parent()
        .filter(|parent| parents.contains(parent))
        .and_then(|parent| system.process(parent))
        // An older one had a parent whose number was given away again.
        .is_some_and(|parent| parent.start_time() <= one.start_time())
}

#[cfg(windows)]
fn job_for(handle: std::os::windows::io::RawHandle) -> Option<win32job::Job> {
    let mut limits = win32job::ExtendedLimitInfo::new();
    // Without this, programs that ask to live on by themselves could not start at all.
    limits.limit_breakaway_ok();
    let job = win32job::Job::create_with_limit_info(&limits).ok()?;
    job.assign_process(handle as isize).ok()?;
    Some(job)
}

/// `gently` asks first, where the system can.
fn stop(programs: &[&Process], gently: bool) {
    if cfg!(windows) {
        // All with one call, which is quicker than one for each.
        if let Ok(mut kill) = crate::process::command("taskkill") {
            kill.arg("/F");
            for one in programs {
                kill.args(["/PID", &one.pid().to_string()]);
            }
            kill.output().ok();
        }
        return;
    }
    for one in programs {
        one.kill_with(if gently { Signal::Term } else { Signal::Kill });
    }
}

/// Whether Windows starts this file as a program with windows, not one for a console. It is
/// written in the head of the file.
fn has_windows(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const WINDOWS: u16 = 2;
    let read = || -> std::io::Result<u16> {
        let mut file = std::fs::File::open(path)?;
        let mut start = [0; 4];
        file.seek(SeekFrom::Start(0x3c))?;
        file.read_exact(&mut start)?;
        let mut kind = [0; 2];
        file.seek(SeekFrom::Start(u64::from(u32::from_le_bytes(start)) + 92))?;
        file.read_exact(&mut kind)?;
        Ok(u16::from_le_bytes(kind))
    };
    cfg!(windows) && read().is_ok_and(|kind| kind == WINDOWS)
}

/// All that somebody has running. It ends with this.
#[derive(Default)]
pub struct Families {
    all: Mutex<Vec<Arc<Family>>>,
    is_closed: AtomicBool,
}

impl Families {
    /// Keeps it until nothing of it runs. After [`Families::close`] it is ended at once.
    pub fn add(&self, family: Family) -> Arc<Family> {
        let family = Arc::new(family);
        let known = {
            let mut all = lock(&self.all);
            all.push(Arc::clone(&family));
            all.clone()
        };
        if self.is_closed.load(Ordering::SeqCst) {
            self.end();
        }
        // Not under the lock, because looking can take a moment.
        let is_over = |one: &Arc<Family>| !Arc::ptr_eq(one, &family) && one.is_over();
        let over: Vec<_> = known.into_iter().filter(is_over).collect();
        lock(&self.all).retain(|one| !over.iter().any(|gone| Arc::ptr_eq(one, gone)));
        family
    }

    pub fn end(&self) {
        let ended = std::mem::take(&mut *lock(&self.all));
        thread::scope(|scope| {
            for family in &ended {
                scope.spawn(|| family.end());
            }
        });
    }

    /// Ends all, and whatever comes later.
    pub fn close(&self) {
        self.is_closed.store(true, Ordering::SeqCst);
        self.end();
    }
}

impl Drop for Families {
    fn drop(&mut self) {
        self.end();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::{
        net::{Ipv4Addr, TcpListener, TcpStream},
        path::PathBuf,
    };

    use super::*;

    /// A program that starts a web server and is gone before it answers, as many scripts do.
    pub(crate) struct Site {
        pub dir: tempfile::TempDir,
        port: u16,
    }

    impl Site {
        pub(crate) fn new() -> Self {
            let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = port.local_addr().unwrap().port();
            let dir = tempfile::tempdir().unwrap();
            let serve = format!("require('http').createServer().listen({port}, '127.0.0.1')");
            std::fs::write(dir.path().join("serve.js"), serve).unwrap();
            let start = "require('child_process').spawn(process.execPath, ['serve.js'], \
                { detached: process.platform === 'win32', stdio: 'ignore', windowsHide: true, \
                cwd: __dirname }).unref()";
            std::fs::write(dir.path().join("start.js"), start).unwrap();
            Self { dir, port }
        }

        pub(crate) fn answers(&self) -> bool {
            TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).is_ok()
        }

        pub(crate) fn wait(&self) {
            assert!(soon(|| self.answers()), "the server never answered");
        }
    }

    pub(crate) fn soon(is_so: impl Fn() -> bool) -> bool {
        let began = Instant::now();
        while !is_so() {
            if began.elapsed() > Duration::from_secs(20) {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
        true
    }

    #[test]
    fn a_server_ends_with_its_family_though_what_started_it_has_gone() {
        let site = Site::new();
        let start = || {
            let mut command = crate::platform::shell_command("node start.js").unwrap();
            command.current_dir(site.dir.path()).spawn().unwrap()
        };
        let mut child = start();
        let families = Families::default();
        families.add(Family::of(&child));
        child.wait().unwrap();
        site.wait();
        // It is still known after others came.
        let mut other = crate::process::command("git").unwrap();
        let mut other = other.arg("--version").spawn().unwrap();
        families.add(Family::of(&other));
        other.wait().unwrap();
        families.end();
        assert!(!site.answers());

        families.close();
        let mut late = start();
        families.add(Family::of(&late));
        late.wait().unwrap();
        thread::sleep(Duration::from_millis(500));
        assert!(!site.answers());
    }

    #[cfg(windows)]
    #[test]
    fn a_program_with_windows_of_its_own_stays() {
        let system = PathBuf::from(std::env::var("SystemRoot").unwrap()).join("System32");
        assert!(has_windows(&system.join("wscript.exe")));
        assert!(!has_windows(&system.join("cmd.exe")));

        // It is of the kind that has windows, but shows none, and ends by itself.
        let dir = tempfile::tempdir().unwrap();
        let script = "WScript.Echo 1\nWScript.Sleep 3000\n\
            CreateObject(\"Scripting.FileSystemObject\").CreateTextFile \"done.txt\"";
        std::fs::write(dir.path().join("a.vbs"), script).unwrap();
        let line = "start wscript //B a.vbs & ping -n 60 127.0.0.1 >nul";
        let mut command = crate::platform::shell_command(line).unwrap();
        let mut child = command.current_dir(dir.path()).spawn().unwrap();
        let family = Family::of(&child);
        let is_there = || {
            let system = look().unwrap();
            let mut all = family.members(&system).into_iter();
            all.any(|pid| family.stays(pid, &family.members(&system), &system))
        };
        assert!(soon(is_there));
        family.end();
        assert!(child.wait().is_ok());
        assert!(soon(|| dir.path().join("done.txt").is_file()));
    }
}
