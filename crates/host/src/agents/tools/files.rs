use super::*;

impl Workshop {
    /// A file as this agent sees it.
    pub(in crate::agents) fn seen(
        &self,
        seat: &Seat,
        live: bool,
        path: &str,
    ) -> Result<Option<Vec<u8>>, String> {
        if live {
            Project(self).read(path)
        } else {
            let source = self.source(seat);
            lock(&seat.copy).read(&*source, path)
        }
        .map_err(plain)
    }

    pub(in crate::agents) fn remember(&self, seat: &Seat, path: &str, text: &Arc<str>) -> String {
        let version = version(text);
        let mut known = lock(&seat.known);
        known.retain(|(old, at, _)| old != path || *at != version);
        known.push_back((path.to_owned(), version.clone(), Arc::clone(text)));
        let mut size: usize = known.iter().map(|(_, _, text)| text.len()).sum();
        while size > 16 * 1024 * 1024 && known.len() > 1 {
            size -= known.pop_front().map_or(0, |(_, _, text)| text.len());
        }
        version
    }

    fn is_live_editor(&self, seat: &Seat) -> bool {
        lock(&seat.state)
            .standing
            .filter(|_| seat.most.is_none())
            .is_some_and(|standing| standing.may_edit_live && standing.mode != Mode::Read)
    }

    pub(in crate::agents) fn read(&self, seat: &Seat, args: &Value) -> Said {
        let path =
            copy::allowed(&self.root, &self.filter(), &text_of(args, "path")).map_err(plain)?;
        let live = self.is_live_editor(seat);
        let bytes = self.seen(seat, live, &path)?;
        let Some((text, _)) = read_text(bytes.as_deref(), &path)? else {
            return Err(format!("There is no file {path}"));
        };
        let version = self.remember(seat, &path, &text);
        let from = args["from"].as_u64().unwrap_or(1).max(1) as usize;
        let count = args["lines"].as_u64().unwrap_or(READ_LINES).max(1) as usize;
        self.show_spot(
            seat,
            Spot {
                path: path.clone(),
                line: from as u32,
                is_editing: false,
            },
        );
        let all = text.lines().count();
        let mut shown = format!("version {version}, {all} lines\n");
        for (number, line) in text.lines().enumerate().skip(from - 1).take(count) {
            if shown.len() > LONGEST_READ {
                write!(shown, "… cut. Go on from line {}.", number + 1).ok();
                return Ok(shown);
            }
            writeln!(shown, "{}\t{line}", number + 1).ok();
        }
        if from - 1 + count < all {
            write!(shown, "… {} more lines", all - (from - 1 + count)).ok();
        }
        Ok(shown)
    }

    pub(in crate::agents) fn edit(
        &self,
        seat: &Seat,
        standing: super::super::workshop::Standing,
        given: Value,
    ) -> Said {
        let given: EditArgs = args(given)?;
        let filter = self.filter();
        let path = copy::allowed(&self.root, &filter, &given.path).map_err(plain)?;
        let live = standing.may_edit_live;
        let ways = [
            given.replace.is_some(),
            given.content.is_some(),
            given.delete,
            given.move_to.is_some(),
        ];
        if ways.iter().filter(|used| **used).count() != 1 {
            return Err("Use exactly one of replace, content, delete and move_to".to_owned());
        }
        let bytes = self.seen(seat, live, &path)?;
        let old = read_text(bytes.as_deref(), &path)?;
        if let Some((text, _)) = &old {
            let current = version(text);
            match &given.version {
                // What is replaced has to be there exactly once, which says enough.
                None if given.replace.is_some() => {}
                None => {
                    return Err(format!(
                        "{path} exists. Read it first and give its version. Nothing was changed."
                    ));
                }
                Some(known) if *known != current => {
                    let before = lock(&seat.known)
                        .iter()
                        .find(|(name, at, _)| *name == path && at == known)
                        .map(|(_, _, text)| Arc::clone(text));
                    self.remember(seat, &path, text);
                    let what = match before {
                        Some(before) => merge::describe(&before, text, 6000),
                        None => "Read it again.".to_owned(),
                    };
                    return Err(format!(
                        "{path} has changed since version {known}, so nothing was changed. It is version {current} now. What is different:\n{what}"
                    ));
                }
                Some(_) => {}
            }
        } else if given.content.is_none() {
            return Err(format!("There is no file {path}"));
        }
        let form = old.as_ref().map(|(_, form)| *form).unwrap_or_default();
        let old_text = old.as_ref().map_or("", |(text, _)| text);
        let mut line = 1;
        let mut changes = Vec::new();
        let mut new_text = None;
        if let Some(target) = &given.move_to {
            let target = copy::allowed(&self.root, &filter, target).map_err(plain)?;
            if self.seen(seat, live, &target)?.is_some() {
                return Err(format!("{target} exists already"));
            }
            changes.push((path.clone(), bytes.clone(), None));
            changes.push((target, None, bytes.clone()));
        } else if given.delete {
            changes.push((path.clone(), bytes.clone(), None));
        } else {
            let text = match (&given.replace, &given.content) {
                (Some(all), _) => {
                    let mut text = old_text.to_owned();
                    for one in all {
                        let (from, to) =
                            (one.old.replace("\r\n", "\n"), one.new.replace("\r\n", "\n"));
                        let mut places = text.match_indices(&from);
                        let Some((at, _)) = places.next().filter(|_| !from.is_empty()) else {
                            return Err(format!(
                                "This is not in {path}, so nothing was changed:\n{}",
                                one.old
                            ));
                        };
                        if places.next().is_some() {
                            return Err(format!(
                                "This is in {path} more than once, so nothing was changed. Give more of what is around it:\n{}",
                                one.old
                            ));
                        }
                        line = text[..at].matches('\n').count() + 1;
                        text.replace_range(at..at + from.len(), &to);
                    }
                    text
                }
                (None, Some(content)) => content.replace("\r\n", "\n"),
                (None, None) => String::new(),
            };
            let text: Arc<str> = text.into();
            changes.push((path.clone(), bytes.clone(), Some(text::write(&text, form))));
            new_text = Some(text);
        }
        self.show_spot(
            seat,
            Spot {
                path: path.clone(),
                line: line as u32,
                is_editing: true,
            },
        );
        let paths: Vec<String> = changes.iter().map(|(path, ..)| path.clone()).collect();
        if live {
            let detail: String = changes
                .iter()
                .map(|(path, before, after)| {
                    let read = |bytes: &Option<Vec<u8>>| {
                        bytes
                            .as_deref()
                            .and_then(text::read)
                            .map_or_else(String::new, |(text, _)| text.to_string())
                    };
                    match after {
                        None => format!("Delete {path}\n"),
                        Some(_) => format!(
                            "{path}\n{}",
                            merge::describe(&read(before), &read(after), 20_000)
                        ),
                    }
                })
                .collect();
            let removes_source = given.delete || given.move_to.is_some();
            if standing.mode == Mode::Ask || removes_source {
                self.ask_owner(
                    seat,
                    Kind::Edit,
                    &format!("{} wants to change {path}", seat.name),
                    &detail,
                    removes_source.then_some(if given.delete {
                        "deletes files"
                    } else {
                        "moves files"
                    }),
                )?;
            }
            let changes: Vec<Change> = changes
                .into_iter()
                .map(|(path, before, after)| Change {
                    path,
                    before,
                    after,
                })
                .collect();
            self.hold(seat, &paths)?;
            let done = self.change_project(&seat.name, &format!("Edit of {}", seat.name), &changes);
            // It is in the project, so whoever comes next begins from there.
            self.free_unchanged(seat, &lock(&seat.copy), paths.iter());
            done?;
            self.note_live_edit(seat, changes)?;
        } else {
            let mut copy = lock(&seat.copy);
            self.hold(seat, &paths)?;
            for (path, _, after) in &changes {
                copy.write(&*self.source(seat), path, after.as_deref())
                    .map_err(plain)?;
            }
            // Back to what it was.
            self.free_unchanged(seat, &copy, paths.iter());
        }
        let text = match (&given.move_to, given.delete, &new_text) {
            (Some(target), ..) => format!("Moved {path} to {target}."),
            (_, true, _) => format!("Deleted {path}."),
            (.., Some(text)) => {
                format!("Changed. Version {}", self.remember(seat, &path, text))
            }
            _ => String::new(),
        };
        self.tell(super::super::workshop::Event::Changed);
        Ok(text)
    }

    pub(in crate::agents) fn give(
        &self,
        from: &Seat,
        to: &Seat,
        paths: &[String],
    ) -> Result<(), String> {
        if paths.is_empty() {
            return Ok(());
        }
        // The members of a team can go on with what it was given. Nobody else can.
        let tell = lock(&self.seats)
            .values()
            .filter(|seat| seat.team.as_ref().is_some_and(|team| team.id == to.id))
            .map(|seat| seat.id.clone())
            .collect();
        let act = Act::Give {
            paths: paths.to_vec(),
            to: to.id.clone(),
            tell,
        };
        self.act(Some(&from.id), act).map(drop)
    }

    /// Hands over what a team made, and gives back which work it is.
    pub(in crate::agents) fn hand_in(&self, seat: &Seat, intent: &str) -> Result<String, String> {
        self.submit(seat, &json!({ "intent": intent }))?;
        lock(&self.works)
            .values()
            .filter(|work| work.agent == seat.id && !work.open.is_empty())
            .max_by_key(|work| work.at)
            .map(|work| work.id.clone())
            .ok_or_else(|| "The result was not kept".to_owned())
    }

    /// Keeps files for this agent alone, before it changes them.
    pub(in crate::agents) fn hold(&self, seat: &Seat, paths: &[String]) -> Result<(), String> {
        if let Some(team) = &seat.team {
            // What a member finished belongs to the team, so another member can go on with it.
            self.give(team, seat, paths)?;
        }
        let has_all = self.with_board(|board| {
            paths.iter().all(|path| {
                board
                    .holds()
                    .any(|hold| hold.agent == seat.id && hold.path == *path)
            })
        });
        if has_all {
            return Ok(());
        }
        let act = Act::Hold {
            paths: paths.to_vec(),
        };
        match self.act(Some(&seat.id), act) {
            Ok(_) => Ok(()),
            Err(why) => Err(format!(
                "Nothing was changed: {}",
                quoted("the board", &why)
            )),
        }
    }

    /// Edits made directly are work as well: one for each task, so that it can be taken back.
    fn note_live_edit(&self, seat: &Seat, changes: Vec<Change>) -> Result<(), String> {
        let task = lock(&seat.state).task;
        let id = format!("live-{}-{}", seat.id, task.unwrap_or(0));
        let mut works = lock(&self.works);
        let is_new = !works.contains_key(&id);
        let work = works.entry(id.clone()).or_insert_with(|| Handed {
            id: id.clone(),
            agent: seat.id.clone(),
            name: seat.name.clone(),
            task,
            intent: "Edited directly".to_owned(),
            at: now(),
            changes: Vec::new(),
            check: None,
            applied: Vec::new(),
            open: Vec::new(),
        });
        for change in changes {
            match work.applied.iter_mut().find(|one| one.path == change.path) {
                // What was there before the first of them.
                Some(known) => known.after = change.after,
                None => work.applied.push(change),
            }
        }
        let paths: Vec<String> = work.applied.iter().map(|one| one.path.clone()).collect();
        let count = paths.len();
        self.keep_work(work).map_err(plain)?;
        drop(works);
        if is_new || count == 1 {
            self.act(
                Some(&seat.id),
                Act::Hand {
                    id: id.clone(),
                    task,
                    intent: "Edited directly".to_owned(),
                    paths,
                },
            )
            .ok();
            self.act(
                None,
                Act::Judge {
                    id,
                    verdict: Verdict::Accepted,
                },
            )
            .ok();
        }
        Ok(())
    }
}
