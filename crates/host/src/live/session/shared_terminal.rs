use super::*;

impl Session {
    // Terminals. What they mean is in `terminals`; here they are only passed on.

    pub(super) fn heard_terminal(&self, from: u32, to: Option<u32>, what: Term, is_host: bool) {
        let mut room = lock(&self.room);
        let me = room.me.id;
        if is_host {
            let frame = Frame::Terminal {
                from,
                to,
                what: what.clone(),
            };
            match to {
                Some(to) if to != me => {
                    if let Some(peer) = room.peers.get(&to) {
                        peer.first.send(&frame);
                    }
                    return;
                }
                Some(_) => {}
                None => send_all(&room, &frame, Some(from), true),
            }
        }
        if to.is_some_and(|to| to != me) {
            return;
        }
        let people = room.people.clone();
        let then = room.terminals.heard(from, what, &people, &self.id);
        for (to, what) in then.send {
            self.send_terminal(&room, to, what);
        }
        drop(room);
        for signal in then.signals {
            self.tell(signal);
        }
    }

    pub(super) fn sync_terminals(&self, room: &mut Room) {
        let people = room.people.clone();
        room.terminals.set_me(room.me.id);
        for (to, what) in room.terminals.sync(&people) {
            self.send_terminal(room, to, what);
        }
        self.tell(Signal::Terminals {
            id: self.id.clone(),
        });
    }

    pub fn terminals(&self) -> Vec<TerminalView> {
        lock(&self.room).terminals.list()
    }

    /// Shares a terminal of mine. `number` is what it is called on this computer, and
    /// `now_on_it` draws its screen as it is now. Gives back what everyone calls it.
    pub fn share_terminal(
        self: &Arc<Self>,
        number: u32,
        (title, shell): (&str, &str),
        size: (u16, u16),
        sharing: Sharing,
        now_on_it: &[u8],
        program: Arc<dyn Shell>,
    ) -> String {
        let mut room = lock(&self.room);
        let id = format!("{}.{number}", room.me.id);
        let me = room.me.id;
        room.terminals.set_me(me);
        room.terminals
            .share(&id, title, shell, size, sharing, now_on_it, program);
        self.sync_terminals(&mut room);
        id
    }

    pub fn set_sharing(&self, terminal: &str, sharing: Sharing) -> Result<()> {
        let mut room = lock(&self.room);
        room.terminals.set_sharing(terminal, sharing)?;
        self.sync_terminals(&mut room);
        Ok(())
    }

    pub fn stop_sharing(&self, terminal: &str) {
        let mut room = lock(&self.room);
        for (to, what) in room.terminals.stop(terminal) {
            self.send_terminal(&room, to, what);
        }
        self.sync_terminals(&mut room);
    }

    /// Takes output of my shared terminal. It is sent a moment later, together with what follows.
    pub fn printed(self: &Arc<Self>, terminal: &str, bytes: &[u8]) {
        let mut room = lock(&self.room);
        if !room.terminals.printed(terminal, bytes) {
            return;
        }
        if room.flushing.insert(terminal.to_owned()) {
            // The first piece goes at once, so an echo is not held up.
            for (to, what) in room.terminals.flush(terminal) {
                self.send_terminal(&room, to, what);
            }
            let weak = Arc::downgrade(self);
            let terminal = terminal.to_owned();
            thread::spawn(move || {
                loop {
                    thread::sleep(Duration::from_millis(8));
                    let Some(session) = weak.upgrade() else {
                        return;
                    };
                    let mut room = lock(&session.room);
                    let send = room.terminals.flush(&terminal);
                    if send.is_empty() {
                        room.flushing.remove(&terminal);
                        return;
                    }
                    for (to, what) in send {
                        session.send_terminal(&room, to, what);
                    }
                }
            });
        }
    }

    pub fn terminal_resized(&self, terminal: &str, cols: u16, rows: u16) {
        let mut room = lock(&self.room);
        for (to, what) in room.terminals.resized(terminal, cols, rows) {
            self.send_terminal(&room, to, what);
        }
    }

    pub fn terminal_renamed(&self, terminal: &str, title: &str) {
        let mut room = lock(&self.room);
        if room.terminals.renamed(terminal, title) {
            self.sync_terminals(&mut room);
        }
    }

    pub fn terminal_exited(&self, terminal: &str) {
        let mut room = lock(&self.room);
        if room.terminals.exited(terminal) {
            self.sync_terminals(&mut room);
        }
    }

    pub fn typed_in_mine(&self, terminal: &str) {
        let mut room = lock(&self.room);
        if room.terminals.typed_by_me(terminal) {
            self.sync_terminals(&mut room);
        }
    }

    /// Says something to the owner of a terminal that I watch.
    fn to_owner(&self, terminal: &str, what: Term) -> Result<()> {
        let room = lock(&self.room);
        let owner = room
            .terminals
            .owner(terminal)
            .ok_or_else(|| Error::unknown("This terminal is not shared any more"))?;
        self.send_terminal(&room, Some(owner), what);
        Ok(())
    }

    pub fn watch_terminal(&self, terminal: &str, on: bool) -> Result<()> {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Watch { id, on })
    }

    pub fn terminal_drawn(&self, terminal: &str, bytes: u32) {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Got { id, bytes }).ok();
    }

    pub fn type_in(&self, terminal: &str, bytes: Vec<u8>) -> Result<()> {
        if !lock(&self.room).terminals.may_type(terminal, false) {
            return Err(super::super::terminals::not_allowed());
        }
        let id = terminal.to_owned();
        let bytes = ByteBuf::from(bytes);
        let agent = None;
        self.to_owner(terminal, Term::Input { id, bytes, agent })
    }

    /// The same for an agent of mine, for whom the owner of the terminal has to allow agents.
    pub fn type_as_agent(&self, terminal: &str, bytes: Vec<u8>, name: &str) -> Result<()> {
        let id = terminal.to_owned();
        let agent = Some(name.to_owned());
        {
            let mut room = lock(&self.room);
            if let Some(result) = room.terminals.typed_by_agent(terminal, &bytes) {
                let who = room.me.id;
                drop(room);
                result?;
                self.tell(Signal::Ran {
                    id: self.id.clone(),
                    terminal: id,
                    who,
                    agent,
                });
                return Ok(());
            }
            if !room.terminals.may_type(terminal, true) {
                return Err(super::super::terminals::not_allowed());
            }
        }
        let bytes = ByteBuf::from(bytes);
        self.to_owner(terminal, Term::Input { id, bytes, agent })
    }

    pub fn ask_to_type(&self, terminal: &str) -> Result<()> {
        let id = terminal.to_owned();
        self.to_owner(terminal, Term::Request { id })
    }

    pub(super) fn send_terminal(&self, room: &Room, to: Option<u32>, what: Term) {
        let frame = Frame::Terminal {
            from: room.me.id,
            to,
            what,
        };
        let peer = match to {
            Some(to) if room.is_host => room.peers.get(&to),
            // The host passes it on.
            Some(_) => room.peers.values().next(),
            None => {
                send_all(room, &frame, None, true);
                return;
            }
        };
        if let Some(peer) = peer {
            peer.first.send(&frame);
        }
    }
}
