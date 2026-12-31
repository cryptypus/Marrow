//! Terminals that people share. The owner's computer runs them, decides who sees and types, and
//! checks it for every key. Nothing here is kept: when the owner leaves, it is over.

use std::{collections::HashMap, sync::Arc, time::Instant};

use serde::{Deserialize, Serialize};
use serde_bytes::ByteBuf;

use super::{
    protocol::{Access, Person, SharedTerminal, Term},
    session::{Signal, encode_base64},
};
use crate::{Error, ErrorCode, Result};

/// Output on its way to one person. With more than this, they get the finished screen instead.
const ON_THE_WAY: usize = 192 * 1024;
/// Lines above the screen that can be sent if the owner allows it.
const LINES: usize = 2000;

/// What the owner decided.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Sharing {
    pub everyone: Access,
    /// By login. Counts instead of `everyone`.
    pub people: HashMap<String, Access>,
    pub agents_may_type: bool,
    /// Also what was printed before.
    pub earlier_output: bool,
}

impl Default for Sharing {
    fn default() -> Self {
        Self {
            everyone: Access::Watch,
            people: HashMap::new(),
            agents_may_type: false,
            earlier_output: false,
        }
    }
}

/// The program behind a terminal.
pub trait Shell: Send + Sync {
    fn write(&self, bytes: &[u8]) -> Result<()>;
}

struct Viewer {
    on_the_way: usize,
    is_behind: bool,
}

struct Mine {
    title: String,
    shell: String,
    is_running: bool,
    sharing: Sharing,
    screen: vt100::Parser,
    viewers: HashMap<u32, Viewer>,
    typing: Option<(u32, Instant)>,
    pending: Vec<u8>,
    program: Arc<dyn Shell>,
    asked: HashMap<u32, Instant>,
}

#[derive(Default)]
pub struct Terminals {
    mine: HashMap<String, Mine>,
    theirs: HashMap<String, SharedTerminal>,
    /// Who was told about which of mine.
    told: HashMap<u32, Vec<String>>,
    me: u32,
}

/// What follows from something that was said.
#[derive(Default)]
pub struct Then {
    pub send: Vec<(Option<u32>, Term)>,
    pub signals: Vec<Signal>,
}

/// For the list that the windows show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalView {
    #[serde(flatten)]
    pub terminal: SharedTerminal,
    /// Only for my own.
    pub sharing: Option<Sharing>,
}

fn access(sharing: &Sharing, person: &Person) -> Access {
    if person.is_away {
        return Access::None;
    }
    sharing
        .people
        .get(&person.login)
        .copied()
        .unwrap_or(sharing.everyone)
}

impl Mine {
    fn is(&self, id: &str, owner: u32, access: Access) -> SharedTerminal {
        let (rows, cols) = self.screen.screen().size();
        let mut watchers: Vec<u32> = self.viewers.keys().copied().collect();
        watchers.sort_unstable();
        SharedTerminal {
            id: id.to_owned(),
            owner,
            title: self.title.clone(),
            shell: self.shell.clone(),
            cols,
            rows,
            is_running: self.is_running,
            access,
            agents_may_type: self.sharing.agents_may_type,
            watchers,
            typing: self
                .typing
                .filter(|(_, when)| when.elapsed().as_secs() < 3)
                .map(|(who, _)| who),
        }
    }

    /// Everything needed to draw the same screen elsewhere.
    fn whole(&self, id: &str) -> Term {
        let screen = self.screen.screen();
        let (rows, cols) = screen.size();
        let mut bytes = b"\x1bc".to_vec();
        if screen.alternate_screen() {
            // Below a full-screen program is what comes back when it ends.
            let mut below = vt100::Parser::new(rows, cols, 0);
            *below.screen_mut() = screen.clone();
            below.process(b"\x1b[?1049l");
            bytes.extend(below.screen().contents_formatted());
            bytes.extend(b"\x1b[?1049h");
        } else if self.sharing.earlier_output {
            bytes.extend(earlier(screen));
        }
        bytes.extend(screen.state_formatted());
        Term::Screen {
            id: id.to_owned(),
            cols,
            rows,
            bytes: ByteBuf::from(bytes),
        }
    }
}

/// The lines above the screen, oldest first, ending with the screen empty.
fn earlier(screen: &vt100::Screen) -> Vec<u8> {
    let mut above = screen.clone();
    above.set_scrollback(usize::MAX);
    let count = above.scrollback();
    let (rows, cols) = above.size();
    let mut out = Vec::new();
    let mut left = count;
    while left > 0 {
        above.set_scrollback(left);
        let some = left.min(usize::from(rows));
        for row in above.rows_formatted(0, cols).take(some) {
            out.extend(row);
            out.extend(b"\x1b[m\r\n");
        }
        left -= some;
    }
    if count > 0 {
        // Pushes the last of them above the screen.
        out.extend(b"\n".repeat(usize::from(rows)));
    }
    out
}

impl Terminals {
    pub fn set_me(&mut self, me: u32) {
        self.me = me;
    }

    pub fn list(&self) -> Vec<TerminalView> {
        let mine = self.mine.iter().map(|(id, mine)| TerminalView {
            terminal: mine.is(id, self.me, Access::Type),
            sharing: Some(mine.sharing.clone()),
        });
        let theirs = self.theirs.values().map(|terminal| TerminalView {
            terminal: terminal.clone(),
            sharing: None,
        });
        let mut all: Vec<_> = mine.chain(theirs).collect();
        all.sort_by(|a, b| a.terminal.id.cmp(&b.terminal.id));
        all
    }

    pub fn is_mine(&self, id: &str) -> bool {
        self.mine.contains_key(id)
    }

    // For the owner.

    #[allow(clippy::too_many_arguments)]
    pub fn share(
        &mut self,
        id: &str,
        title: &str,
        shell: &str,
        (cols, rows): (u16, u16),
        sharing: Sharing,
        now_on_it: &[u8],
        program: Arc<dyn Shell>,
    ) {
        let mut screen = vt100::Parser::new(rows.max(1), cols.max(1), LINES);
        screen.process(now_on_it);
        self.mine.insert(
            id.to_owned(),
            Mine {
                title: title.to_owned(),
                shell: shell.to_owned(),
                is_running: true,
                sharing,
                screen,
                viewers: HashMap::new(),
                typing: None,
                pending: Vec::new(),
                program,
                asked: HashMap::new(),
            },
        );
    }

    /// Tells everyone what they may know now, and takes away what they may not see any more.
    pub fn sync(&mut self, people: &[Person]) -> Vec<(Option<u32>, Term)> {
        let mut send = Vec::new();
        for (id, mine) in &mut self.mine {
            // First who may still watch, because everyone is told who does.
            mine.viewers.retain(|who, _| {
                people
                    .iter()
                    .find(|person| person.id == *who)
                    .is_some_and(|person| access(&mine.sharing, person) != Access::None)
            });
            if let Some((who, _)) = mine.typing
                && who != self.me
                && !people
                    .iter()
                    .any(|p| p.id == who && access(&mine.sharing, p) == Access::Type)
            {
                mine.typing = None;
            }
            for person in people.iter().filter(|person| person.id != self.me) {
                let told = self.told.entry(person.id).or_default();
                let may = access(&mine.sharing, person);
                if may == Access::None {
                    if told.contains(id) {
                        told.retain(|other| other != id);
                        send.push((Some(person.id), Term::Gone(id.clone())));
                    }
                    continue;
                }
                if !told.contains(id) {
                    told.push(id.clone());
                }
                send.push((Some(person.id), Term::Is(mine.is(id, self.me, may))));
            }
        }
        self.told
            .retain(|who, _| people.iter().any(|person| person.id == *who));
        send
    }

    pub fn set_sharing(&mut self, id: &str, sharing: Sharing) -> Result<()> {
        let mine = self
            .mine
            .get_mut(id)
            .ok_or_else(|| Error::unknown("This terminal is not shared"))?;
        mine.sharing = sharing;
        Ok(())
    }

    /// The program goes on.
    pub fn stop(&mut self, id: &str) -> Vec<(Option<u32>, Term)> {
        if self.mine.remove(id).is_none() {
            return Vec::new();
        }
        let mut send = Vec::new();
        for (who, told) in &mut self.told {
            if told.contains(&id.to_owned()) {
                told.retain(|other| other != id);
                send.push((Some(*who), Term::Gone(id.to_owned())));
            }
        }
        send
    }

    pub fn stop_all(&mut self) -> Vec<(Option<u32>, Term)> {
        let ids: Vec<_> = self.mine.keys().cloned().collect();
        ids.iter().flat_map(|id| self.stop(id)).collect()
    }

    /// Output of my terminal. `true` if someone has to be sent it.
    pub fn printed(&mut self, id: &str, bytes: &[u8]) -> bool {
        let Some(mine) = self.mine.get_mut(id) else {
            return false;
        };
        mine.screen.process(bytes);
        if mine.viewers.is_empty() {
            return false;
        }
        if mine.pending.len() < ON_THE_WAY {
            mine.pending.extend_from_slice(bytes);
        } else {
            // Nobody can read this fast. They get the screen as it is when it calms down.
            for viewer in mine.viewers.values_mut() {
                viewer.is_behind = true;
            }
            mine.pending.clear();
        }
        true
    }

    /// What has to be sent of a terminal now.
    pub fn flush(&mut self, id: &str) -> Vec<(Option<u32>, Term)> {
        let Some(mine) = self.mine.get_mut(id) else {
            return Vec::new();
        };
        let bytes = std::mem::take(&mut mine.pending);
        let mut send = Vec::new();
        let mut behind = Vec::new();
        for (who, viewer) in &mut mine.viewers {
            if viewer.is_behind {
                if viewer.on_the_way == 0 {
                    behind.push(*who);
                }
                continue;
            }
            if bytes.is_empty() {
                continue;
            }
            if viewer.on_the_way + bytes.len() > ON_THE_WAY {
                viewer.is_behind = true;
                continue;
            }
            viewer.on_the_way += bytes.len();
            send.push((
                Some(*who),
                Term::Output {
                    id: id.to_owned(),
                    bytes: ByteBuf::from(bytes.clone()),
                },
            ));
        }
        if !behind.is_empty() {
            let whole = mine.whole(id);
            for who in behind {
                if let Some(viewer) = mine.viewers.get_mut(&who) {
                    viewer.is_behind = false;
                    viewer.on_the_way = size(&whole);
                }
                send.push((Some(who), whole.clone()));
            }
        }
        send
    }

    pub fn resized(&mut self, id: &str, cols: u16, rows: u16) -> Vec<(Option<u32>, Term)> {
        let Some(mine) = self.mine.get_mut(id) else {
            return Vec::new();
        };
        if mine.screen.screen().size() == (rows, cols) || cols == 0 || rows == 0 {
            return Vec::new();
        }
        mine.screen.screen_mut().set_size(rows, cols);
        // Output before the change belongs to the size before it.
        let mut send = self.flush(id);
        let Some(mine) = self.mine.get(id) else {
            return send;
        };
        send.extend(mine.viewers.keys().map(|who| {
            (
                Some(*who),
                Term::Resize {
                    id: id.to_owned(),
                    cols,
                    rows,
                },
            )
        }));
        send
    }

    pub fn renamed(&mut self, id: &str, title: &str) -> bool {
        self.mine.get_mut(id).is_some_and(|mine| {
            let is_new = mine.title != title;
            title.clone_into(&mut mine.title);
            is_new
        })
    }

    pub fn exited(&mut self, id: &str) -> bool {
        self.mine.get_mut(id).is_some_and(|mine| {
            mine.is_running = false;
            true
        })
    }

    /// One of my own agents types in a terminal of mine. Tells whether it is allowed.
    pub fn typed_by_agent(&mut self, id: &str, bytes: &[u8]) -> Option<Result<()>> {
        let mine = self.mine.get_mut(id)?;
        if !mine.sharing.agents_may_type || !mine.is_running {
            return Some(Err(not_allowed()));
        }
        Some(mine.program.write(bytes))
    }

    pub fn typed_by_me(&mut self, id: &str) -> bool {
        let me = self.me;
        self.mine.get_mut(id).is_some_and(|mine| {
            let is_new = mine
                .typing
                .is_none_or(|(who, when)| who != me || when.elapsed().as_secs() >= 2);
            mine.typing = Some((me, Instant::now()));
            is_new && !mine.viewers.is_empty()
        })
    }

    // For those who watch.

    pub fn owner(&self, id: &str) -> Option<u32> {
        self.theirs.get(id).map(|terminal| terminal.owner)
    }

    pub fn may_type(&self, id: &str, is_agent: bool) -> bool {
        self.theirs.get(id).is_some_and(|terminal| {
            terminal.access == Access::Type
                && terminal.is_running
                && (!is_agent || terminal.agents_may_type)
        })
    }

    /// Someone's connection has ended. Gives back the terminals of theirs that are over.
    pub fn person_left(&mut self, who: u32) -> Vec<String> {
        self.told.remove(&who);
        for mine in self.mine.values_mut() {
            mine.viewers.remove(&who);
            if mine.typing.is_some_and(|(typing, _)| typing == who) {
                mine.typing = None;
            }
        }
        let ended: Vec<_> = self
            .theirs
            .values()
            .filter(|terminal| terminal.owner == who)
            .map(|terminal| terminal.id.clone())
            .collect();
        for id in &ended {
            self.theirs.remove(id);
        }
        ended
    }

    /// Someone else said something about a terminal.
    pub fn heard(&mut self, from: u32, what: Term, people: &[Person], session: &str) -> Then {
        let mut then = Then::default();
        let changed = || Signal::Terminals {
            id: session.to_owned(),
        };
        let is_theirs = |terminals: &Self, id: &str| terminals.owner(id) == Some(from);
        match what {
            Term::Is(terminal) => {
                // Nobody speaks for the terminal of another.
                let starts_with = format!("{from}.");
                if terminal.owner == from && terminal.id.starts_with(&starts_with) {
                    self.theirs.insert(terminal.id.clone(), terminal);
                    then.signals.push(changed());
                }
            }
            Term::Gone(id) => {
                if is_theirs(self, &id) {
                    self.theirs.remove(&id);
                    then.signals.push(changed());
                }
            }
            Term::Screen {
                id,
                cols,
                rows,
                bytes,
            } => {
                if is_theirs(self, &id) {
                    then.signals.push(Signal::Output {
                        id: session.to_owned(),
                        terminal: id,
                        size: Some((cols, rows)),
                        bytes: encode_base64(&bytes),
                    });
                }
            }
            Term::Output { id, bytes } => {
                if is_theirs(self, &id) {
                    then.signals.push(Signal::Output {
                        id: session.to_owned(),
                        terminal: id,
                        size: None,
                        bytes: encode_base64(&bytes),
                    });
                }
            }
            Term::Resize { id, cols, rows } => {
                if is_theirs(self, &id) {
                    if let Some(terminal) = self.theirs.get_mut(&id) {
                        (terminal.cols, terminal.rows) = (cols, rows);
                    }
                    then.signals.push(changed());
                }
            }
            Term::Watch { id, on } => {
                let person = people.iter().find(|person| person.id == from);
                let Some(mine) = self.mine.get_mut(&id) else {
                    return then;
                };
                if !on {
                    mine.viewers.remove(&from);
                } else if person.is_some_and(|person| access(&mine.sharing, person) != Access::None)
                {
                    let whole = mine.whole(&id);
                    mine.viewers.insert(
                        from,
                        Viewer {
                            on_the_way: size(&whole),
                            is_behind: false,
                        },
                    );
                    then.send.push((Some(from), whole));
                }
                then.send.extend(self.sync(people));
                then.signals.push(changed());
            }
            Term::Got { id, bytes } => {
                if let Some(viewer) = self
                    .mine
                    .get_mut(&id)
                    .and_then(|mine| mine.viewers.get_mut(&from))
                {
                    viewer.on_the_way = viewer.on_the_way.saturating_sub(bytes as usize);
                    if viewer.is_behind && viewer.on_the_way == 0 {
                        then.send = self.flush(&id);
                    }
                }
            }
            Term::Input { id, bytes, agent } => {
                let person = people.iter().find(|person| person.id == from);
                let Some(mine) = self.mine.get_mut(&id) else {
                    return then;
                };
                // Checked here for every key, whatever their own window allows.
                if person.is_none_or(|person| access(&mine.sharing, person) != Access::Type)
                    || (agent.is_some() && !mine.sharing.agents_may_type)
                    || !mine.is_running
                {
                    return then;
                }
                mine.program.write(&bytes).ok();
                let is_new = mine
                    .typing
                    .is_none_or(|(who, when)| who != from || when.elapsed().as_secs() >= 2);
                mine.typing = Some((from, Instant::now()));
                if bytes.contains(&b'\r') {
                    then.signals.push(Signal::Ran {
                        id: session.to_owned(),
                        terminal: id,
                        who: from,
                        agent,
                    });
                }
                if is_new {
                    then.send.extend(self.sync(people));
                    then.signals.push(changed());
                }
            }
            Term::Request { id } => {
                let person = people.iter().find(|person| person.id == from);
                let Some(mine) = self.mine.get_mut(&id) else {
                    return then;
                };
                let may = person.map_or(Access::None, |person| access(&mine.sharing, person));
                let is_new = mine
                    .asked
                    .get(&from)
                    .is_none_or(|when| when.elapsed().as_secs() >= 10);
                if may == Access::Watch && is_new {
                    mine.asked.insert(from, Instant::now());
                    then.signals.push(Signal::TypingRequest {
                        id: session.to_owned(),
                        terminal: id,
                        from,
                    });
                }
            }
        }
        then
    }
}

fn size(term: &Term) -> usize {
    match term {
        Term::Screen { bytes, .. } | Term::Output { bytes, .. } => bytes.len(),
        _ => 0,
    }
}

pub fn not_allowed() -> Error {
    Error::new(
        ErrorCode::NoPermissions,
        "The owner of this terminal does not let you type",
    )
}
