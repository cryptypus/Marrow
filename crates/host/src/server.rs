//! Running a language server or debugger and passing its messages both ways. The two protocols
//! frame their messages alike.

use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, Shutdown, TcpListener, TcpStream},
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicUsize, Ordering},
        mpsc::{self, SyncSender, TrySendError},
    },
    thread,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use crate::{Error, Result, platform::family::Family, process};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum ServerEvent {
    /// One message, as the JSON text the server sent.
    Message {
        json: String,
    },
    /// Something the server wrote for people to read.
    Log {
        text: String,
    },
    Exit {
        code: Option<i32>,
    },
}

pub struct Server {
    input: Mutex<Option<Writer>>,
    /// Missing for a second connection to a program that runs already.
    child: Option<Arc<Running>>,
    stream: Option<TcpStream>,
}

struct Running {
    child: Mutex<Child>,
    /// Many are started by a script, which would otherwise end alone.
    family: Family,
}

/// What to run, and how.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Program {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

/// How long a debugger may take until it listens.
const LISTEN: Duration = Duration::from_secs(15);

/// More than any real message, and small enough that a broken length cannot use up memory.
const LARGEST_MESSAGE: usize = 512 * 1024 * 1024;
const MAX_HEADER_LINE: u64 = 16 * 1024;
const MAX_LOG_LINE: usize = 64 * 1024;
const WRITE_QUEUE_LIMIT: usize = 4096;

// One maximum-size message can be in flight. Small messages have a separate count limit.
const WRITE_QUEUE_BYTES: usize = LARGEST_MESSAGE + 64;

struct Writer {
    send: SyncSender<Vec<u8>>,
    buffered: Arc<AtomicUsize>,
}

fn spawn_writer(mut target: impl Write + Send + 'static) -> Writer {
    let (send, read) = mpsc::sync_channel::<Vec<u8>>(WRITE_QUEUE_LIMIT);
    let buffered = Arc::new(AtomicUsize::new(0));
    let pending = Arc::clone(&buffered);
    thread::spawn(move || {
        while let Ok(bytes) = read.recv() {
            let result = target.write_all(&bytes).and_then(|()| target.flush());
            pending.fetch_sub(bytes.len(), Ordering::Relaxed);
            if result.is_err() {
                break;
            }
        }
    });
    Writer { send, buffered }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

type Notify = Arc<dyn Fn(ServerEvent) + Send + Sync>;

impl Server {
    /// Talks to a program over its own input and output.
    pub fn start(
        program: &Program,
        notify: impl Fn(ServerEvent) + Send + Sync + 'static,
    ) -> Result<Self> {
        let notify: Notify = Arc::new(notify);
        let (child, stdin, stdout) = spawn(program, &notify)?;
        let child = Arc::new(child);
        let ended = Arc::clone(&child);
        thread::spawn(move || {
            pass_on(stdout, &notify);
            // Its output has closed, so it has ended or can no longer be used.
            let code = end(&ended);
            notify(ServerEvent::Exit { code });
        });
        Ok(Self {
            input: Mutex::new(Some(spawn_writer(stdin))),
            child: Some(child),
            stream: None,
        })
    }

    /// Starts a program that listens, and connects to it. `{port}` in its arguments is the port.
    pub fn start_listening(
        program: &Program,
        notify: impl Fn(ServerEvent) + Send + Sync + 'static,
    ) -> Result<(Self, u16)> {
        // Free now. Somebody could take it before the program does, and then it says so and ends.
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
            .local_addr()?
            .port();
        let mut program = program.clone();
        for arg in &mut program.args {
            *arg = arg.replace("{port}", &port.to_string());
        }
        let notify: Notify = Arc::new(notify);
        let (child, _stdin, stdout) = spawn(&program, &notify)?;
        let child = Arc::new(child);
        // What it prints is for people: the protocol goes over the connection.
        log_lines(stdout, Arc::clone(&notify));
        let stream = match dial(port, Some(&child)) {
            Ok(stream) => stream,
            Err(error) => {
                end(&child);
                return Err(error);
            }
        };
        Ok((Self::over(stream, Some(child), notify)?, port))
    }

    /// One more connection to a program that listens already.
    pub fn connect(
        port: u16,
        notify: impl Fn(ServerEvent) + Send + Sync + 'static,
    ) -> Result<Self> {
        Self::over(dial(port, None)?, None, Arc::new(notify))
    }

    fn over(stream: TcpStream, child: Option<Arc<Running>>, notify: Notify) -> Result<Self> {
        stream.set_nodelay(true)?;
        let reading = stream.try_clone()?;
        let writing = stream.try_clone()?;
        let ended = child.clone();
        thread::spawn(move || {
            pass_on(reading, &notify);
            let code = ended.as_deref().and_then(end);
            notify(ServerEvent::Exit { code });
        });
        Ok(Self {
            input: Mutex::new(Some(spawn_writer(writing))),
            child,
            stream: Some(stream),
        })
    }

    pub fn send(&self, json: &str) -> Result<()> {
        let input = lock(&self.input);
        let writer = input
            .as_ref()
            .ok_or_else(|| Error::unknown("The program has stopped"))?;
        if json.len() > LARGEST_MESSAGE {
            return Err(Error::unknown("The message exceeds the server size limit"));
        }
        let head = format!("Content-Length: {}\r\n\r\n", json.len());
        let size = head.len() + json.len();
        if writer.buffered.load(Ordering::Relaxed) + size > WRITE_QUEUE_BYTES {
            return Err(Error::unknown("The server input queue is full"));
        }
        // At once, or a slow connection would send the head by itself.
        let mut bytes = Vec::with_capacity(size);
        bytes.extend_from_slice(head.as_bytes());
        bytes.extend_from_slice(json.as_bytes());
        writer.buffered.fetch_add(size, Ordering::Relaxed);
        writer.send.try_send(bytes).map_err(|err| {
            writer.buffered.fetch_sub(size, Ordering::Relaxed);
            match err {
                TrySendError::Full(_) => Error::unknown("The server input queue is full"),
                TrySendError::Disconnected(_) => Error::unknown("The program has stopped"),
            }
        })
    }

    pub fn stop(&self) {
        lock(&self.input).take();
        if let Some(stream) = &self.stream {
            stream.shutdown(Shutdown::Both).ok();
        }
        if let Some(running) = &self.child {
            running.family.end();
            // Already gone is fine.
            lock(&running.child).kill().ok();
        }
    }
}

fn spawn(program: &Program, notify: &Notify) -> Result<(Running, ChildStdin, ChildStdout)> {
    let mut child = process::command(&program.program)?
        .args(&program.args)
        .envs(&program.env)
        .current_dir(&program.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let family = Family::of(&child);
    let (Some(stdin), Some(stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return Err(Error::unknown("The program could not be connected to"));
    };
    log_lines(stderr, Arc::clone(notify));
    let child = Mutex::new(child);
    Ok((Running { child, family }, stdin, stdout))
}

fn log_lines(from: impl Read + Send + 'static, notify: Notify) {
    thread::spawn(move || {
        let mut reader = BufReader::new(from);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let mut limited = reader.by_ref().take((MAX_LOG_LINE + 1) as u64);
            match limited.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if buf.last() == Some(&b'\n') {
                        buf.pop();
                    }
                    notify(ServerEvent::Log {
                        text: String::from_utf8_lossy(&buf).into_owned(),
                    });
                }
            }
        }
    });
}

fn pass_on(from: impl Read, notify: &Notify) {
    let mut reader = BufReader::new(from);
    while let Some(json) = read_message(&mut reader) {
        notify(ServerEvent::Message { json });
    }
}

fn end(running: &Running) -> Option<i32> {
    running.family.end();
    let mut child = lock(&running.child);
    child.kill().ok();
    child.wait().ok().and_then(|status| status.code())
}

/// Tries until the program listens, or has ended.
fn dial(port: u16, child: Option<&Running>) -> Result<TcpStream> {
    let started = Instant::now();
    loop {
        match TcpStream::connect((Ipv4Addr::LOCALHOST, port)) {
            Ok(stream) => return Ok(stream),
            Err(error) if started.elapsed() > LISTEN => return Err(error.into()),
            Err(_) => {}
        }
        let has_ended =
            child.is_some_and(|child| !matches!(lock(&child.child).try_wait(), Ok(None)));
        if has_ended {
            return Err(Error::unknown("The program ended before it listened"));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Reads one message: headers, an empty line, then as many bytes as `Content-Length` says.
fn read_message(reader: &mut impl BufRead) -> Option<String> {
    let mut length = None;
    let mut headers = 0usize;
    loop {
        headers += 1;
        if headers > 64 {
            return None;
        }
        let mut raw = Vec::new();
        let read = reader
            .by_ref()
            .take(MAX_HEADER_LINE + 1)
            .read_until(b'\n', &mut raw)
            .ok()?;
        if read == 0 || raw.len() as u64 > MAX_HEADER_LINE {
            return None;
        }
        let line = String::from_utf8_lossy(&raw);
        let line = line.trim();
        if line.is_empty() {
            // Some servers print a stray empty line first.
            if length.is_some() { break } else { continue }
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = value
                .trim()
                .parse::<usize>()
                .ok()
                .filter(|size| *size <= LARGEST_MESSAGE);
        }
    }
    let expected = length?;
    // Read incrementally instead of allocating up to 512 MB upfront before any body arrives.
    let mut body = Vec::with_capacity(expected.min(64 * 1024));
    reader
        .by_ref()
        .take(expected as u64)
        .read_to_end(&mut body)
        .ok()?;
    if body.len() != expected {
        return None;
    }
    Some(String::from_utf8_lossy(&body).into_owned())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    /// Says everything back, and prints a line for people before it listens.
    const ECHO: &str = "const net = require('net'); console.log('ready'); \
        net.createServer((one) => one.pipe(one)).listen(Number(process.argv[1]), '127.0.0.1')";

    #[test]
    fn a_program_that_listens_can_be_talked_to_twice() {
        let (tell, told) = std::sync::mpsc::channel();
        let program = Program {
            program: "node".into(),
            args: vec!["-e".into(), ECHO.into(), "{port}".into()],
            cwd: std::env::temp_dir(),
            env: HashMap::new(),
        };
        let first = tell.clone();
        let (server, port) =
            Server::start_listening(&program, move |event| drop(first.send((1, event)))).unwrap();
        let second = Server::connect(port, move |event| drop(tell.send((2, event)))).unwrap();
        server.send("{\"a\":1}").unwrap();
        second.send("{\"b\":2}").unwrap();
        let mut seen = Vec::new();
        while seen.len() < 2 {
            let (from, event) = told.recv_timeout(Duration::from_secs(20)).unwrap();
            if let ServerEvent::Message { json } = event {
                seen.push((from, json));
            }
        }
        seen.sort();
        assert_eq!(seen, [(1, "{\"a\":1}".into()), (2, "{\"b\":2}".into())]);
        // The second connection ends with the program.
        server.stop();
        let ended = std::iter::from_fn(|| told.recv_timeout(Duration::from_secs(20)).ok())
            .filter(|(_, event)| matches!(event, ServerEvent::Exit { .. }))
            .take(2);
        assert_eq!(ended.count(), 2);
    }

    #[test]
    fn a_program_that_ends_at_once_is_not_waited_for() {
        let program = Program {
            program: "node".into(),
            args: vec!["-e".into(), "process.exit(3)".into()],
            cwd: std::env::temp_dir(),
            env: HashMap::new(),
        };
        let error = Server::start_listening(&program, |_| {}).err().unwrap();
        assert!(error.message.contains("before it listened"));
    }

    #[test]
    fn messages_are_split_where_they_say_they_end() {
        let mut stream = Cursor::new(
            "\r\nContent-Length: 6\r\nContent-Type: x\r\n\r\n\"☃\"\ncontent-length: 2\r\n\r\n{}",
        );
        assert_eq!(read_message(&mut stream).unwrap(), "\"☃\"\n");
        assert_eq!(read_message(&mut stream).unwrap(), "{}");
        assert_eq!(read_message(&mut stream), None);
        assert_eq!(
            read_message(&mut Cursor::new("Content-Length: 9\r\n\r\n{}")),
            None
        );
    }
}
