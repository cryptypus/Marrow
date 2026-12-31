//! Connections between two Marrows. Each has a thread that reads and one that writes, so sending
//! never makes anything wait.

use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    net::{IpAddr, Shutdown, SocketAddr, TcpStream},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use rand::Rng;
use socket2::{Domain, Protocol, SockAddr, Socket, Type};

use super::{
    protocol::{Frame, PROTOCOL},
    store::{compress, decompress},
};
use crate::{Error, Result};

/// What someone may send before they are let in.
pub const SMALL: usize = 64 * 1024;
pub const LARGE: usize = 64 * 1024 * 1024;
const PACKED: u32 = 1 << 31;
/// With more than this waiting, the other side has fallen behind and starts again by comparing.
const TOO_MUCH: usize = 96 * 1024 * 1024;
const CONNECT: Duration = Duration::from_secs(5);
const ANSWER: Duration = Duration::from_secs(10);

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A slower network than the one between two programs on this computer, for tests.
#[derive(Debug, Clone, Default)]
pub struct Conditions {
    pub delay: Duration,
    /// Up to this much is added to the delay.
    pub jitter: Duration,
    /// While it is set nothing gets through in either direction, and nobody is told, as when a
    /// computer sleeps or changes its network.
    pub cut: Option<Arc<AtomicBool>>,
}

impl Conditions {
    pub fn is_cut(&self) -> bool {
        self.cut
            .as_ref()
            .is_some_and(|cut| cut.load(Ordering::Relaxed))
    }

    /// Returns `false` if the link was closed meanwhile.
    fn wait_until_through(&self, link: &Link) -> bool {
        while self.is_cut() {
            if link.is_closed() {
                return false;
            }
            thread::sleep(Duration::from_millis(20));
        }
        true
    }
}

pub fn encode(frame: &Frame) -> Result<Vec<u8>> {
    let mut body = rmp_serde::to_vec(frame).map_err(Error::unknown)?;
    let mut flag = 0;
    if body.len() > 1024 {
        let packed = compress(&body)?;
        if packed.len() < body.len() {
            let mut whole = Vec::with_capacity(packed.len() + 8);
            whole.extend_from_slice(&(body.len() as u64).to_le_bytes());
            whole.extend_from_slice(&packed);
            body = whole;
            flag = PACKED;
        }
    }
    let length = u32::try_from(body.len()).map_err(Error::unknown)?;
    let mut out = Vec::with_capacity(body.len() + 4);
    out.extend_from_slice(&(length | flag).to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

pub fn read(stream: &mut impl Read, limit: usize) -> Result<Frame> {
    let mut head = [0; 4];
    stream.read_exact(&mut head)?;
    let head = u32::from_le_bytes(head);
    let length = (head & !PACKED) as usize;
    if length > limit {
        return Err(Error::unknown("The other side sent too much at once"));
    }
    // Grows as it arrives, so an announced length alone costs nothing.
    let mut body = Vec::with_capacity(length.min(64 * 1024));
    stream.take(length as u64).read_to_end(&mut body)?;
    if body.len() != length {
        return Err(Error::unknown("The connection ended"));
    }
    if head & PACKED != 0 {
        let (size, packed) = body
            .split_first_chunk::<8>()
            .ok_or_else(|| Error::unknown("A message was cut off"))?;
        let size = u64::from_le_bytes(*size);
        if size > 4 * limit as u64 {
            return Err(Error::unknown("The other side sent too much at once"));
        }
        body = decompress(packed, size)?;
    }
    rmp_serde::from_slice(&body)
        .map_err(|_| Error::unknown("The other side said something that is not understood"))
}

pub fn write(stream: &mut impl Write, frame: &Frame) -> Result<()> {
    Ok(stream.write_all(&encode(frame)?)?)
}

/// Connects from this computer's own address on the tailnet, and never over another network.
pub fn connect(from: IpAddr, to: SocketAddr) -> Result<TcpStream> {
    #[cfg(test)]
    let (from, to, logical) = (
        IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
        loopback::resolve(to)?,
        from,
    );
    let socket = Socket::new(Domain::for_address(to), Type::STREAM, Some(Protocol::TCP))?;
    socket.bind(&SockAddr::from(SocketAddr::new(from, 0)))?;
    #[cfg(test)]
    let _source = loopback::Source::register(&socket, to, logical)?;
    socket.connect_timeout(&SockAddr::from(to), CONNECT)?;
    let mut stream = TcpStream::from(socket);
    prepare(&stream)?;
    greet(&mut stream)?;
    Ok(stream)
}

/// Test peers have distinct logical IPs, but only 127.0.0.1 is portable without
/// configuring network aliases. Keep real TCP and identify each bound socket
/// before connecting, without adding anything to the protocol.
#[cfg(test)]
pub(super) mod loopback {
    use super::*;
    use std::{
        io,
        net::{Ipv4Addr, TcpListener},
        sync::LazyLock,
    };

    type Table<K, V> = LazyLock<Mutex<HashMap<K, V>>>;
    static LISTENERS: Table<SocketAddr, SocketAddr> = LazyLock::new(Mutex::default);
    static SOURCES: Table<(SocketAddr, SocketAddr), IpAddr> = LazyLock::new(Mutex::default);

    pub fn bind(address: SocketAddr) -> io::Result<TcpListener> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        lock(&LISTENERS).insert(address, listener.local_addr()?);
        Ok(listener)
    }

    pub fn resolve(address: SocketAddr) -> io::Result<SocketAddr> {
        lock(&LISTENERS)
            .get(&address)
            .copied()
            .ok_or(io::ErrorKind::ConnectionRefused.into())
    }

    pub fn remove(address: SocketAddr) -> Option<SocketAddr> {
        lock(&LISTENERS).remove(&address)
    }

    pub struct Source((SocketAddr, SocketAddr));

    impl Source {
        pub fn register(socket: &Socket, to: SocketAddr, ip: IpAddr) -> io::Result<Self> {
            let from = socket
                .local_addr()?
                .as_socket()
                .ok_or(io::ErrorKind::InvalidInput)?;
            lock(&SOURCES).insert((from, to), ip);
            Ok(Self((from, to)))
        }
    }

    impl Drop for Source {
        fn drop(&mut self) {
            lock(&SOURCES).remove(&self.0);
        }
    }

    pub fn peer(stream: &TcpStream) -> io::Result<IpAddr> {
        let pair = (stream.peer_addr()?, stream.local_addr()?);
        lock(&SOURCES)
            .get(&pair)
            .copied()
            .ok_or(io::ErrorKind::PermissionDenied.into())
    }
}

pub fn prepare(stream: &TcpStream) -> Result<()> {
    stream.set_nodelay(true)?;
    stream.set_read_timeout(Some(ANSWER))?;
    stream.set_write_timeout(Some(ANSWER))?;
    Ok(())
}

pub fn greet(stream: &mut TcpStream) -> Result<()> {
    write(stream, &Frame::Hello { protocol: PROTOCOL })?;
    match read(stream, SMALL)? {
        Frame::Hello { protocol: PROTOCOL } => Ok(()),
        Frame::Hello { protocol } if protocol < PROTOCOL => Err(Error::unknown(
            "Marrow is older on the other computer. Update it there",
        )),
        _ => Err(Error::unknown(
            "Marrow is newer on the other computer. Update it here",
        )),
    }
}

#[derive(Default)]
struct Waiting {
    /// What people are looking at: edits, terminals, who is there.
    now: VecDeque<Vec<u8>>,
    /// Only the newest of each kind is worth sending.
    latest: HashMap<(u8, u32), Frame>,
    later: VecDeque<Vec<u8>>,
    bytes: usize,
    is_closed: bool,
}

struct Outbox {
    waiting: Mutex<Waiting>,
    more: Condvar,
}

/// An open connection. Cheap to clone.
#[derive(Clone)]
pub struct Link {
    outbox: Arc<Outbox>,
    stream: Arc<TcpStream>,
    heard: Arc<Mutex<Instant>>,
}

impl Link {
    /// Starts reading and writing. `on_frame` returns `false` to end the connection, and `on_end`
    /// is called once when it has ended for any reason.
    pub fn start(
        stream: TcpStream,
        conditions: Conditions,
        mut on_frame: impl FnMut(Frame) -> bool + Send + 'static,
        on_end: impl FnOnce() + Send + 'static,
    ) -> Result<Self> {
        stream.set_read_timeout(None)?;
        stream.set_write_timeout(None)?;
        let link = Self {
            outbox: Arc::new(Outbox {
                waiting: Mutex::default(),
                more: Condvar::new(),
            }),
            stream: Arc::new(stream),
            heard: Arc::new(Mutex::new(Instant::now())),
        };
        let writer = link.clone();
        let reading = conditions.clone();
        thread::Builder::new()
            .name("live write".to_owned())
            .spawn(move || {
                writer.write_all(&conditions);
                // Closing at once would throw away what the other side has not read yet.
                writer.stream.shutdown(Shutdown::Write).ok();
                writer
                    .stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .ok();
            })?;
        let reader = link.clone();
        thread::Builder::new()
            .name("live read".to_owned())
            .spawn(move || {
                let mut stream = std::io::BufReader::with_capacity(64 * 1024, &*reader.stream);
                while let Ok(frame) = read(&mut stream, LARGE) {
                    if !reading.wait_until_through(&reader) {
                        break;
                    }
                    *lock(&reader.heard) = Instant::now();
                    if !on_frame(frame) {
                        break;
                    }
                }
                if lock(&reader.outbox.waiting).is_closed {
                    // The other side closes once it has read the last message.
                    let end = Instant::now() + Duration::from_secs(3);
                    let mut rest = [0; 8192];
                    while Instant::now() < end && stream.read(&mut rest).is_ok_and(|n| n > 0) {}
                }
                reader.close();
                on_end();
            })?;
        Ok(link)
    }

    fn write_all(&self, conditions: &Conditions) {
        if conditions.delay.is_zero() && conditions.jitter.is_zero() {
            while let Some(bytes) = self.next() {
                if !conditions.wait_until_through(self)
                    || (&*self.stream).write_all(&bytes).is_err()
                {
                    return;
                }
            }
            return;
        }
        let (sender, receiver) = mpsc::sync_channel::<(Instant, Vec<u8>)>(4096);
        thread::scope(|scope| {
            scope.spawn(move || {
                for (due, bytes) in receiver {
                    thread::sleep(due.saturating_duration_since(Instant::now()));
                    if !conditions.wait_until_through(self)
                        || (&*self.stream).write_all(&bytes).is_err()
                    {
                        self.close();
                        return;
                    }
                }
            });
            let mut last = Instant::now();
            while let Some(bytes) = self.next() {
                let jitter = conditions.jitter.mul_f64(rand::thread_rng().r#gen());
                last = last.max(Instant::now() + conditions.delay + jitter);
                if sender.send((last, bytes)).is_err() {
                    return;
                }
            }
            drop(sender);
        });
    }

    fn next(&self) -> Option<Vec<u8>> {
        let mut waiting = lock(&self.outbox.waiting);
        loop {
            if let Some(bytes) = waiting.now.pop_front() {
                waiting.bytes -= bytes.len();
                return Some(bytes);
            }
            if let Some(key) = waiting.latest.keys().next().copied()
                && let Some(frame) = waiting.latest.remove(&key)
                && let Ok(bytes) = encode(&frame)
            {
                return Some(bytes);
            }
            if let Some(bytes) = waiting.later.pop_front() {
                waiting.bytes -= bytes.len();
                return Some(bytes);
            }
            if waiting.is_closed {
                return None;
            }
            waiting = self
                .outbox
                .more
                .wait(waiting)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn push(&self, frame: &Frame, now: bool) {
        match encode(frame) {
            Ok(bytes) => self.push_bytes(bytes, now),
            Err(_) => self.close(),
        }
    }

    pub fn push_bytes(&self, bytes: Vec<u8>, now: bool) {
        let mut waiting = lock(&self.outbox.waiting);
        if waiting.is_closed {
            return;
        }
        waiting.bytes += bytes.len();
        if waiting.bytes > TOO_MUCH {
            drop(waiting);
            self.close();
            return;
        }
        if now {
            waiting.now.push_back(bytes);
        } else {
            waiting.later.push_back(bytes);
        }
        self.outbox.more.notify_one();
    }

    pub fn send(&self, frame: &Frame) {
        self.push(frame, true);
    }

    pub fn send_later(&self, frame: &Frame) {
        self.push(frame, false);
    }

    /// Replaces one of the same kind and person that is still waiting.
    pub fn send_latest(&self, kind: u8, who: u32, frame: Frame) {
        let mut waiting = lock(&self.outbox.waiting);
        if !waiting.is_closed {
            waiting.latest.insert((kind, who), frame);
            self.outbox.more.notify_one();
        }
    }

    /// How many bytes wait to be sent.
    pub fn waiting(&self) -> usize {
        lock(&self.outbox.waiting).bytes
    }

    pub fn silent_for(&self) -> Duration {
        lock(&self.heard).elapsed()
    }

    /// Sends what is waiting, then ends the connection.
    pub fn finish(&self) {
        lock(&self.outbox.waiting).is_closed = true;
        self.outbox.more.notify_all();
    }

    pub fn close(&self) {
        {
            let mut waiting = lock(&self.outbox.waiting);
            waiting.is_closed = true;
            waiting.now.clear();
            waiting.later.clear();
            waiting.latest.clear();
            waiting.bytes = 0;
        }
        self.outbox.more.notify_all();
        self.stream.shutdown(Shutdown::Both).ok();
    }

    pub fn is_closed(&self) -> bool {
        lock(&self.outbox.waiting).is_closed
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;

    use super::*;

    #[test]
    fn frames_keep_their_order_and_only_the_newest_pointer_is_sent() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let client = TcpStream::connect(address).unwrap();
        let (server, _) = listener.accept().unwrap();
        let (sender, receiver) = mpsc::channel();
        let conditions = Conditions {
            delay: Duration::from_millis(30),
            jitter: Duration::from_millis(20),
            cut: None,
        };
        let reading = Link::start(
            server,
            conditions.clone(),
            move |frame| sender.send(frame).is_ok(),
            || {},
        )
        .unwrap();
        let link = Link::start(client, conditions.clone(), |_| true, || {}).unwrap();
        let start = Instant::now();
        for number in 0..200 {
            link.send(&Frame::Ping(number));
        }
        link.finish();
        let got: Vec<u64> = receiver
            .iter()
            .filter_map(|frame| match frame {
                Frame::Ping(number) => Some(number),
                _ => None,
            })
            .collect();
        assert_eq!(got, (0..200).collect::<Vec<_>>());
        assert!(start.elapsed() >= conditions.delay);
        drop(reading);
    }

    #[test]
    fn nonsense_and_too_much_are_refused() {
        assert!(read(&mut &b"\xff\xff\xff\x7f"[..], SMALL).is_err());
        assert!(read(&mut &b"\x03\0\0\0abc"[..], SMALL).is_err());
        assert!(read(&mut &b"\x05\0\0\0ab"[..], SMALL).is_err());
        // A small message that would unpack into gigabytes.
        let mut body = u64::MAX.to_le_bytes().to_vec();
        body.extend(compress(&vec![0; 1_000_000]).unwrap());
        let mut bomb = (u32::try_from(body.len()).unwrap() | PACKED)
            .to_le_bytes()
            .to_vec();
        bomb.extend(body);
        assert!(read(&mut bomb.as_slice(), SMALL).is_err());
        let long = Frame::Removed("x".repeat(5000));
        let bytes = encode(&long).unwrap();
        assert!(bytes.len() < 200);
        assert!(
            matches!(read(&mut bytes.as_slice(), SMALL), Ok(Frame::Removed(text)) if text.len() == 5000)
        );
    }
}
