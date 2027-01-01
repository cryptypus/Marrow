//! Running a shell inside a real terminal device.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, mpsc},
    thread,
};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};

use crate::{
    Error, Result,
    platform::{self, family::Family},
};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// Added to the user's environment. An empty option removes the name.
    pub env: HashMap<String, Option<String>>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum TerminalEvent {
    Data { data: String },
    Exit { code: Option<u32> },
}

/// Output waiting to be drawn beyond this pauses the program, so `yes` cannot use up memory.
const MOST_UNREAD: usize = 100_000;

#[derive(Default)]
struct Flow {
    unread: Mutex<Option<usize>>,
    changed: Condvar,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Terminal {
    pub pid: Option<u32>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    /// Ordered bounded queue drained on a dedicated thread so `write` never blocks the UI thread.
    input: Mutex<Option<mpsc::SyncSender<Vec<u8>>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    /// What was started in it.
    family: Option<Family>,
    flow: Arc<Flow>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(1),
        rows: rows.max(1),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl Terminal {
    pub fn start(launch: &Launch, notify: impl Fn(TerminalEvent) + Send + 'static) -> Result<Self> {
        let program = platform::find_program(&launch.program)
            .ok_or_else(|| Error::unknown(format!("{} was not found", launch.program)))?;
        let mut command = CommandBuilder::new(program);
        command.args(&launch.args);
        command.env_clear();
        for (name, value) in platform::environment() {
            command.env(name, value);
        }
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("TERM_PROGRAM", "marrow");
        for (name, value) in &launch.env {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            }
        }
        command.cwd(if launch.cwd.is_dir() {
            launch.cwd.clone()
        } else {
            platform::home()
        });

        let pair = native_pty_system()
            .openpty(size(launch.cols, launch.rows))
            .map_err(Error::unknown)?;
        let mut child = pair.slave.spawn_command(command).map_err(Error::unknown)?;
        let family = Family::of_shell(child.as_ref());
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(Error::unknown)?;
        let mut writer = pair.master.take_writer().map_err(Error::unknown)?;
        let (send_input, recv_input) = mpsc::sync_channel::<Vec<u8>>(1024);
        thread::spawn(move || {
            while let Ok(bytes) = recv_input.recv() {
                if writer.write_all(&bytes).is_err() || writer.flush().is_err() {
                    break;
                }
            }
        });
        let flow = Arc::new(Flow {
            unread: Mutex::new(Some(0)),
            changed: Condvar::new(),
        });

        let notify = Arc::new(notify_once_at_a_time(notify));
        let output = Arc::clone(&notify);
        let limit = Arc::clone(&flow);
        let reading = thread::spawn(move || read_output(reader, &limit, output.as_ref()));
        let (pid, killer) = (child.process_id(), child.clone_killer());
        let ending = Arc::clone(&flow);
        thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            // On Windows the device stays open until it is told to close, so output ends here
            // rather than at the end of the stream. Give the last of it a moment to arrive.
            if crate::platform::IS_WINDOWS {
                thread::sleep(std::time::Duration::from_millis(100));
                *lock(&ending.unread) = None;
                ending.changed.notify_all();
            } else {
                *lock(&ending.unread) = None;
                ending.changed.notify_all();
                reading.join().ok();
            }
            notify(TerminalEvent::Exit { code });
        });
        Ok(Self {
            pid,
            master: Mutex::new(pair.master),
            input: Mutex::new(Some(send_input)),
            killer: Mutex::new(killer),
            family,
            flow,
        })
    }

    pub fn write(&self, data: &[u8]) -> Result<()> {
        let sender = lock(&self.input)
            .clone()
            .ok_or_else(|| Error::unknown("This terminal has ended"))?;
        sender
            .try_send(data.to_vec())
            .map_err(|_| Error::unknown("Terminal input buffer is full or closed"))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        lock(&self.master)
            .resize(size(cols, rows))
            .map_err(Error::unknown)
    }

    /// The interface has drawn this many characters.
    pub fn acknowledge(&self, characters: usize) {
        if let Some(unread) = lock(&self.flow.unread).as_mut() {
            *unread = unread.saturating_sub(characters);
        }
        self.flow.changed.notify_all();
    }

    /// Ends the shell and what was started in it.
    pub fn kill(&self) {
        lock(&self.input).take();
        if let Some(family) = &self.family {
            family.end();
        }
        // Already gone is fine.
        lock(&self.killer).kill().ok();
        *lock(&self.flow.unread) = None;
        self.flow.changed.notify_all();
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.kill();
    }
}

fn notify_once_at_a_time(
    notify: impl Fn(TerminalEvent) + Send + 'static,
) -> impl Fn(TerminalEvent) + Send + Sync {
    let notify = Mutex::new(notify);
    move |event| lock(&notify)(event)
}

fn read_output(mut reader: Box<dyn Read + Send>, flow: &Flow, notify: &dyn Fn(TerminalEvent)) {
    let mut buffer = [0; 16 * 1024];
    let mut pending = Vec::new();
    while let Ok(count) = reader.read(&mut buffer) {
        if count == 0 {
            break;
        }
        pending.extend_from_slice(&buffer[..count]);
        let data = take_text(&mut pending);
        if data.is_empty() {
            continue;
        }
        {
            let mut unread = lock(&flow.unread);
            let Some(count) = unread.as_mut() else {
                break;
            };
            *count += data.encode_utf16().count();
        }
        notify(TerminalEvent::Data { data });
        let mut unread = lock(&flow.unread);
        while unread.is_some_and(|unread| unread > MOST_UNREAD) {
            unread = flow
                .changed
                .wait(unread)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// Takes the readable text off the front, leaving a character that has only half arrived.
fn take_text(pending: &mut Vec<u8>) -> String {
    let whole = match std::str::from_utf8(pending) {
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        _ => match pending.utf8_chunks().last() {
            // Bad bytes earlier on, and an unfinished character at the very end.
            Some(last) if last.invalid().len() < 4 && unfinished(last.invalid()) => {
                pending.len() - last.invalid().len()
            }
            _ => pending.len(),
        },
    };
    let rest = pending.split_off(whole);
    let text = String::from_utf8_lossy(pending).into_owned();
    *pending = rest;
    text
}

fn unfinished(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_err_and(|error| error.error_len().is_none())
}

#[cfg(test)]
mod tests {
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };

    use super::*;

    fn start() -> (Terminal, mpsc::Receiver<TerminalEvent>) {
        // Use a known shell whose syntax matches the test commands, rather than whichever shell
        // happens to be listed last in `/etc/shells` (such as `pwsh` on Linux CI runners).
        let shell = if crate::platform::IS_WINDOWS {
            "cmd"
        } else {
            "/bin/sh"
        };
        let (send, receive) = mpsc::channel();
        let launch = Launch {
            program: shell.to_owned(),
            cwd: std::env::temp_dir(),
            cols: 80,
            rows: 24,
            env: HashMap::from([("MARROW_TEST".to_owned(), Some("it works".to_owned()))]),
            ..Launch::default()
        };
        let terminal = Terminal::start(&launch, move |event| drop(send.send(event))).unwrap();
        (terminal, receive)
    }

    /// Reads until `wanted` appears, answering the cursor question Windows asks at the start.
    fn wait_for(terminal: &Terminal, receive: &mpsc::Receiver<TerminalEvent>, wanted: &str) {
        let end = Instant::now() + Duration::from_secs(20);
        let mut all = String::new();
        while let Ok(event) = receive.recv_timeout(end.saturating_duration_since(Instant::now())) {
            if let TerminalEvent::Data { data } = event {
                if data.contains("\x1b[6n") {
                    terminal.write(b"\x1b[1;1R").unwrap();
                }
                terminal.acknowledge(data.encode_utf16().count());
                all += &data;
                if all.contains(wanted) {
                    return;
                }
            }
        }
        panic!("{wanted:?} never appeared in {all:?}");
    }

    #[test]
    fn a_shell_runs_answers_and_ends() {
        let (terminal, receive) = start();
        let ask: &[u8] = if crate::platform::IS_WINDOWS {
            b"echo [%MARROW_TEST%]\r"
        } else {
            b"echo \"[$MARROW_TEST]\"\r"
        };
        terminal.write(ask).unwrap();
        wait_for(&terminal, &receive, "[it works]");
        terminal.resize(100, 30).unwrap();
        terminal.write(b"exit 3\r").unwrap();
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            match receive
                .recv_timeout(end.saturating_duration_since(Instant::now()))
                .unwrap()
            {
                TerminalEvent::Exit { code } => break assert_eq!(code, Some(3)),
                TerminalEvent::Data { .. } => {}
            }
        }
    }

    #[test]
    fn a_web_server_ends_with_its_terminal() {
        let site = crate::platform::family::tests::Site::new();
        let (terminal, receive) = start();
        let folder = site.dir.path().display();
        let line = if crate::platform::IS_WINDOWS {
            format!("cd /d \"{folder}\" && node start.js && echo sta^rted\r")
        } else {
            format!("cd '{folder}' && node start.js && echo sta''rted\r")
        };
        terminal.write(line.as_bytes()).unwrap();
        wait_for(&terminal, &receive, "started");
        site.wait();
        let began = Instant::now();
        terminal.kill();
        assert!(!site.answers());
        assert!(began.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn half_a_character_waits_for_the_rest() {
        let snowman = "☃".as_bytes();
        let mut pending = [b"a", &snowman[..2]].concat();
        assert_eq!(take_text(&mut pending), "a");
        pending.push(snowman[2]);
        assert_eq!(take_text(&mut pending), "☃");
        let mut broken = vec![b'a', 0xff, b'b', snowman[0]];
        assert_eq!(take_text(&mut broken), "a\u{fffd}b");
        assert_eq!(broken, [snowman[0]]);
    }

    #[test]
    fn a_missing_program_is_reported() {
        let launch = Launch {
            program: "no-such-shell".to_owned(),
            ..Launch::default()
        };
        assert!(Terminal::start(&launch, |_| ()).is_err());
    }
}
