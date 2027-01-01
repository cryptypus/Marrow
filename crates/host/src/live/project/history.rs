use super::*;

impl Project {
    // History.

    pub(super) fn entry(&self, id: FileId, event: Event, by: &str) -> Resolution {
        let wanted = self.state.get(id).map(|file| file.path.value.to_string());
        Resolution {
            number: 0,
            at: now(),
            event,
            standing: if matches!(event, Event::Versions | Event::Overlap) {
                Standing::Open
            } else {
                Standing::Done
            },
            file: id.to_string(),
            path: self.path_of(id).or(wanted).unwrap_or_default(),
            other_path: None,
            mine: None,
            theirs: None,
            before: None,
            by: by.to_owned(),
        }
    }

    pub(super) fn add(&mut self, entry: Resolution) {
        let entry = self.history.add(entry);
        self.news.push(News::Resolved(Box::new(entry)));
    }

    pub(super) fn resolved(
        &mut self,
        id: FileId,
        event: Event,
        mine: Option<Digest>,
        theirs: Option<Digest>,
        before: Option<Digest>,
        by: &str,
    ) {
        let entry = self.entry(id, event, by);
        self.add(Resolution {
            mine: mine.map(hex::encode),
            theirs: theirs.map(hex::encode),
            before: before.map(hex::encode),
            ..entry
        });
    }

    /// An old version from the history.
    pub fn version(&mut self, key: &str) -> Option<Vec<u8>> {
        let mut wanted = Digest::default();
        hex::decode_to_slice(key, &mut wanted).ok()?;
        self.versions.get(&wanted)
    }

    /// The versions of a file that someone has to choose from, newest first.
    pub fn rivals(&mut self, id: FileId) -> Vec<(Version, Option<Vec<u8>>)> {
        let versions: Vec<_> = self
            .state
            .get(id)
            .map(|file| file.current().into_iter().cloned().collect())
            .unwrap_or_default();
        versions
            .into_iter()
            .map(|version| {
                let bytes = self.bytes_of(id, &version);
                (version, bytes)
            })
            .collect()
    }

    /// What a version looks like as a file, with its edits.
    pub(super) fn bytes_of(&mut self, id: FileId, version: &Version) -> Option<Vec<u8>> {
        let form = self.state.get(id)?.form.value;
        if self.state.has_edits(id, version.at) {
            let document = self.document(id, version)?;
            return Some(text::write(&document.text(), form));
        }
        self.original(id, version)
    }

    /// Settles a file with several versions. `keep` are the ones to keep, the first under the
    /// file's name and the others beside it.
    pub fn choose(&mut self, id: FileId, keep: &[Stamp]) -> Result<()> {
        let rivals = self.rivals(id);
        let mut chosen = Vec::new();
        for at in keep {
            let (version, bytes) = rivals
                .iter()
                .find(|(version, _)| version.at == *at)
                .ok_or_else(|| Error::unknown("This version is no longer there"))?;
            let bytes = bytes
                .clone()
                .ok_or_else(|| Error::unknown("This version has not arrived yet"))?;
            chosen.push((version.clone(), bytes));
        }
        for (_, bytes) in &rivals {
            if let Some(bytes) = bytes {
                self.versions.put(bytes)?;
            }
        }
        let path = self
            .path_of(id)
            .ok_or_else(|| Error::unknown("The file was deleted"))?;
        for (index, (version, bytes)) in chosen.into_iter().enumerate() {
            let key = digest(&bytes);
            let (content, form) = describe(&bytes, key);
            self.versions.put_as(key, &bytes)?;
            let id = if index == 0 {
                let delta = self.state.replace(id, content)?;
                self.received
                    .insert((id, delta.versions[0].at), bytes.into());
                self.made(delta);
                id
            } else {
                // The same name on purpose, so that everyone gives it the same other one.
                let me = std::mem::replace(&mut self.state.me, Arc::clone(&version.by));
                let delta = self
                    .state
                    .create(&path, form.unwrap_or_default(), Some(content));
                self.state.me = me;
                let id = delta.id;
                self.received
                    .insert((id, delta.versions[0].at), bytes.into());
                self.made(delta);
                id
            };
            self.set_form(id, form);
            self.news.push(News::Reload(id));
        }
        self.settled(id);
        self.news.push(News::Listing);
        Ok(())
    }

    fn settled(&mut self, id: FileId) {
        let numbers: Vec<_> = self
            .history
            .entries
            .iter()
            .filter(|entry| entry.standing == Standing::Open && entry.file == id.to_string())
            .map(|entry| entry.number)
            .collect();
        for number in numbers {
            self.history.set(number, Standing::Done);
        }
    }

    /// Takes back what was resolved automatically, or takes one of the versions kept of it.
    pub fn undo(&mut self, number: u64, version: Option<&str>) -> Result<()> {
        let entry = self
            .history
            .entries
            .iter()
            .find(|entry| entry.number == number)
            .cloned()
            .ok_or_else(|| Error::unknown("This entry is no longer there"))?;
        let id: FileId = entry.file.parse().map_err(Error::unknown)?;
        let me = self.state.me.to_string();
        match entry.event {
            Event::Merged | Event::Overlap | Event::Replaced => {
                let key = version
                    .or(entry.mine.as_deref())
                    .ok_or_else(|| Error::unknown("No earlier version was kept"))?;
                let bytes = self
                    .version(key)
                    .ok_or_else(|| Error::unknown("This version is no longer kept"))?;
                match std::str::from_utf8(&bytes) {
                    Ok(text) if self.state.get(id).and_then(|f| f.kind()) == Some(Kind::Text) => {
                        self.set_text(id, text, &me)?;
                    }
                    _ => self.replace_with(id, bytes)?,
                }
            }
            Event::Kept => {
                let delta = self.state.delete(id)?;
                self.made(delta);
            }
            Event::Deleted => {
                let delta = self.state.restore(id)?;
                self.made(delta);
            }
            Event::Renamed | Event::SameName => {
                let path = entry
                    .other_path
                    .as_deref()
                    .ok_or_else(|| Error::unknown("The other name is not known"))?;
                let delta = self.state.rename(id, path)?;
                self.made(delta);
            }
            Event::Versions => return Err(Error::unknown("Choose a version instead")),
        }
        self.news.push(News::Listing);
        self.history.set(number, Standing::Undone);
        Ok(())
    }

    /// The result is good as it is.
    pub fn accept(&mut self, number: u64) {
        self.history.set(number, Standing::Done);
    }

    pub(super) fn replace_with(&mut self, id: FileId, bytes: Vec<u8>) -> Result<()> {
        let key = digest(&bytes);
        let (content, form) = describe(&bytes, key);
        self.versions.put_as(key, &bytes)?;
        let delta = self.state.replace(id, content)?;
        self.received
            .insert((id, delta.versions[0].at), bytes.into());
        self.made(delta);
        self.set_form(id, form);
        self.news.push(News::Reload(id));
        Ok(())
    }
}
