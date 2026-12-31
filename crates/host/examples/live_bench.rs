//! Measures live projects between two copies on this computer.
//! cargo run --release -p marrow-host --example live_bench -- [files] [delay in ms]

use std::{
    error::Error,
    fs,
    path::Path,
    sync::{
        Arc, Mutex,
        mpsc::{Receiver, channel},
    },
    thread,
    time::{Duration, Instant},
};

use marrow_host::{
    live::{
        protocol::{Place, Presence, Role},
        server::Live,
        session::{Session, Signal, Standing, decode_base64, encode_base64},
        text::Text,
    },
    tailscale::FakeTailnet,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn start(dir: &Path, name: &str, ip: &str) -> Result<(Arc<Live>, Receiver<Signal>)> {
    let (sender, receiver) = channel();
    let sender = Mutex::new(sender);
    let live = Live::new(
        Arc::new(FakeTailnet::new(&dir.join("net.json"), ip.parse()?)?),
        &dir.join(name).join("live"),
        Arc::new(move |signal| {
            if let Ok(sender) = sender.lock() {
                sender.send(signal).ok();
            }
        }),
    );
    live.listen()?;
    Ok((live, receiver))
}

fn until(mut done: impl FnMut() -> bool) -> Duration {
    let start = Instant::now();
    while !done() {
        thread::sleep(Duration::from_millis(1));
        if start.elapsed() > Duration::from_secs(600) {
            println!("gave up after ten minutes");
            break;
        }
    }
    start.elapsed()
}

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let count: usize = args.next().map_or(Ok(1000), |text| text.parse())?;
    let delay: u64 = args.next().map_or(Ok(0), |text| text.parse())?;
    let dir = tempfile::tempdir()?;
    let person = |number: u8, name: &str| {
        serde_json::json!({
            "ip": format!("127.9.9.{number}"),
            "login": format!("{name}@example.com"),
            "name": name,
            "device": name,
        })
    };
    let network = serde_json::json!({
        "people": [person(1, "host"), person(2, "guest")],
        "delayMs": delay,
    });
    fs::write(dir.path().join("net.json"), serde_json::to_vec(&network)?)?;
    let project = dir.path().join("host/project");
    let body = "    let value = compute(input)?; // a line of code\n".repeat(80);
    for number in 0..count {
        let folder = project.join(format!("src/m{}/n{}", number % 40, number / 40 % 25));
        if number < 1000 {
            fs::create_dir_all(&folder)?;
        }
        fs::write(
            folder.join(format!("f{number}.rs")),
            format!("// {number}\n{body}"),
        )?;
    }
    fs::write(project.join("open.rs"), &body)?;
    println!(
        "{count} files of {} KB, {delay} ms each way",
        body.len() / 1024
    );

    let (host, _host_signals) = start(dir.path(), "host", "127.9.9.1")?;
    let (guest, guest_signals) = start(dir.path(), "guest", "127.9.9.2")?;
    guest.look();
    let clicked = Instant::now();
    let session = host.go_live(&project, None, None)?;
    println!("go live returns after        {:>8.1?}", clicked.elapsed());
    session.touched(["open.rs".to_owned()]);
    until(|| !guest.servers().is_empty());
    println!("a friend sees it after       {:>8.1?}", clicked.elapsed());
    until(|| session.file_of("open.rs").is_some());
    let file = session.file_of("open.rs").unwrap_or_default();
    session.present(Presence {
        place: Place::File { file },
        ..Presence::default()
    });
    let root = dir.path().join("guest/project");
    let server = guest.servers().remove(0);
    let clicked = Instant::now();
    let joined = guest.join(&server.address, &server.listed.project, &root)?;
    let mut allowed = Duration::ZERO;
    until(|| {
        if let Some(request) = session.view().requests.first() {
            allowed = clicked.elapsed();
            session.answer(request.id, Some(Role::Editor), true).ok();
        }
        joined.view().standing == Standing::Joined
    });
    until(|| {
        joined
            .open_text("open.rs")
            .is_ok_and(|opened| opened.is_some())
    });
    println!(
        "the host's file opens after  {:>8.1?} (asked after {allowed:.1?})",
        clicked.elapsed()
    );
    if std::env::var_os("QUIET").is_none() {
        typing(&session, &joined, &guest_signals, "while it syncs")?;
    }
    until(|| joined.view().progress.files > count);
    println!("the list is complete after   {:>8.1?}", clicked.elapsed());
    until(|| {
        let view = joined.view();
        !view.progress.is_listing
            && view.progress.missing == 0
            && view.progress.unwritten == 0
            && view.is_same
    });
    println!("everything is there after    {:>8.1?}", clicked.elapsed());
    typing(&session, &joined, &guest_signals, "afterwards")?;

    guest.close();
    drop(joined);
    thread::sleep(Duration::from_secs(1));
    let (guest, _signals) = start(dir.path(), "guest", "127.9.9.2")?;
    let clicked = Instant::now();
    let joined = guest.resume(&root)?.ok_or("nothing to resume")?;
    println!("starting again returns after {:>8.1?}", clicked.elapsed());
    until(|| joined.view().is_same);
    println!("the same again after         {:>8.1?}", clicked.elapsed());
    Ok(())
}

fn typing(from: &Session, to: &Session, signals: &Receiver<Signal>, when: &str) -> Result<()> {
    let opened = from.open_text("open.rs")?.ok_or("not a text")?;
    to.open_text("open.rs")?;
    let mut window = Text::from_state(
        77 + rand::random::<u32>() / 2,
        &decode_base64(&opened.state)?,
    )
    .map_err(|error| error.message)?;
    signals.try_iter().for_each(drop);
    let mut mine = Vec::new();
    let mut theirs = Vec::new();
    for number in 0..200 {
        let update = window.splice(0, 0, "x");
        let start = Instant::now();
        from.edit(&opened.file, &opened.version, &encode_base64(&update))
            .map_err(|error| error.message)?;
        mine.push(start.elapsed());
        while let Ok(signal) = signals.recv_timeout(Duration::from_secs(5)) {
            if matches!(signal, Signal::Text { .. }) {
                break;
            }
        }
        theirs.push(start.elapsed());
        thread::sleep(Duration::from_millis(5 + number % 7));
    }
    mine.sort();
    theirs.sort();
    println!(
        "a key {when}: kept {:.1?} (worst {:.1?}), at the other {:.1?} (95 % {:.1?}, worst {:.1?})",
        mine[100], mine[199], theirs[100], theirs[190], theirs[199]
    );
    Ok(())
}
