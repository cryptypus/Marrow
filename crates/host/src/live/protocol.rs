//! What Marrow says to another Marrow. Everything here came over the network, so whoever receives
//! it checks who may say it.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_bytes::ByteBuf;

use super::state::{Delta, FileId, Stamp};
use crate::{compiler::CompilerVersionInfo, share::FilterConfig};

/// Both sides must speak the same one.
pub const PROTOCOL: u32 = 2;

/// Cosmetic identity only. Login, device and roles always come from the host.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub username: String,
    pub display_name: String,
    pub avatar: String,
}

impl Profile {
    pub fn valid(&self) -> bool {
        self.username.len() <= 32
            && self
                .username
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && self.display_name.chars().count() <= 64
            && !self.display_name.chars().any(char::is_control)
            && valid_avatar(&self.avatar)
    }

    pub(super) fn apply(&self, person: &mut Person, fallback: &str) {
        person.name = if self.display_name.trim().is_empty() {
            fallback.to_owned()
        } else {
            self.display_name.trim().to_owned()
        };
        person.username.clone_from(&self.username);
        person.avatar.clone_from(&self.avatar);
    }
}

fn valid_avatar(avatar: &str) -> bool {
    if avatar.is_empty() {
        return true;
    }
    if avatar.len() > "data:image/png;base64,".len() + 64 * 1024 {
        return false;
    }
    let Some(data) = avatar.strip_prefix("data:image/png;base64,") else {
        return false;
    };
    let Ok(bytes) = super::session::decode_base64(data) else {
        return false;
    };
    bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        && bytes.len() >= 45
        && [16, 20]
            .into_iter()
            .all(|i| bytes[i..i + 3] == [0, 0, 0] && (1..=96).contains(&bytes[i + 3]))
}

impl Person {
    pub(super) fn valid_profile(&self) -> bool {
        self.username.len() <= 32
            && self
                .username
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && valid_avatar(&self.avatar)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Viewer,
    Editor,
}

/// A live project, as others see it before they join.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    pub project: String,
    pub name: String,
    pub epoch: u64,
    /// Who is inside, the host first.
    pub people: Vec<String>,
    pub device: String,
    /// Whether you get in without being asked about.
    pub is_known: bool,
}

/// Someone inside, on one device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    /// The number of their copy, new each time Marrow starts.
    pub id: u32,
    pub login: String,
    pub name: String,
    pub device: String,
    pub role: Role,
    pub is_host: bool,
    /// Which of the colours for people is theirs.
    pub color: u8,
    /// The connection to them has ended a moment ago, and may come back.
    pub is_away: bool,
    pub username: String,
    pub avatar: String,
}

/// Someone who has been let in, and may be again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub login: String,
    pub name: String,
    pub role: Role,
    /// Gets in without being asked about the next time the project is live.
    pub is_trusted: bool,
}

/// What everyone inside knows about the project. Only the host changes it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    pub project: String,
    pub name: String,
    /// Grows each time someone else becomes the host. The highest one is right.
    pub epoch: u64,
    pub members: Vec<Member>,
    pub filter: FilterConfig,
}

/// Where a folder stands in Git.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPlace {
    pub branch: Option<String>,
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Join {
    pub project: String,
    pub id: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Welcome {
    pub about: About,
    pub you: Person,
    pub people: Vec<Person>,
    pub git: GitPlace,
    /// The compilers of the host.
    pub tools: Vec<CompilerVersionInfo>,
    /// Opens the second connection, for everything that can wait.
    pub key: [u8; 16],
    /// What the host has open, to be there at once.
    pub first: Vec<Delta>,
    pub first_bytes: Vec<Piece>,
}

/// The bytes of a version, or a part of them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Piece {
    pub file: FileId,
    pub version: Stamp,
    pub from: u64,
    pub total: u64,
    pub bytes: ByteBuf,
}

/// Where someone is and what they have selected. Only the newest one counts, and none is kept.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Presence {
    pub place: Place,
    /// Every place in view, for the icons on tabs, panes and files.
    pub open: Vec<Place>,
    /// Positions in the text that move with it, as Yjs writes them.
    pub cursors: Vec<Selection>,
    /// The lines in view, to be followed.
    pub top: Option<String>,
    pub is_typing: bool,
    pub is_idle: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Place {
    /// Inside, but nowhere in particular.
    #[default]
    Nowhere,
    /// Something that is not shared. Never says what.
    Private,
    File {
        file: String,
    },
    Terminal {
        terminal: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub anchor: String,
    pub head: String,
}

/// The mouse, attached to what is under it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pointer {
    pub place: Place,
    /// In a text: the position under it, and how far from there, in the size of a letter.
    pub at: Option<String>,
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    None,
    Watch,
    Type,
}

/// A terminal that its owner shares.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedTerminal {
    /// Its owner's number, a dot, and a number of theirs.
    pub id: String,
    pub owner: u32,
    pub title: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    pub is_running: bool,
    /// What whoever is told may do.
    pub access: Access,
    pub agents_may_type: bool,
    pub watchers: Vec<u32>,
    pub typing: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Term {
    /// Shared or changed, by its owner.
    Is(SharedTerminal),
    Gone(String),
    Watch {
        id: String,
        on: bool,
    },
    /// The whole screen, for someone who starts to watch or fell behind.
    Screen {
        id: String,
        cols: u16,
        rows: u16,
        bytes: ByteBuf,
    },
    Output {
        id: String,
        bytes: ByteBuf,
    },
    Resize {
        id: String,
        cols: u16,
        rows: u16,
    },
    Input {
        id: String,
        bytes: ByteBuf,
        /// The agent that types, for whom its person's right is not enough.
        agent: Option<String>,
    },
    /// This much was drawn, so more may come.
    Got {
        id: String,
        bytes: u32,
    },
    /// Asks the owner to be allowed to type.
    Request {
        id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Frame {
    /// The first one, from both sides.
    Hello {
        protocol: u32,
    },
    /// Asks what is live there. Answered by `Listing`.
    List,
    Listing(Vec<Listed>),
    /// Sent when a project goes live or stops being so: all that you may see there.
    Announce(Vec<Listed>),

    Join(Join),
    Waiting,
    Denied(String),
    Welcome(Box<Welcome>),
    /// The second connection of someone who was let in.
    Second {
        key: [u8; 16],
    },

    // Keeping copies the same.
    /// One number for each group of files.
    Digests(Vec<u64>),
    Group {
        files: Vec<(FileId, u64)>,
        group: u16,
    },
    /// Files to send, with what is known of their texts.
    Ask(Vec<(FileId, Vec<(Stamp, ByteBuf)>)>),
    Changes(Vec<Delta>),
    Fetch(Vec<(FileId, Stamp)>),
    Pieces(Vec<Piece>),
    /// Asked for bytes that are not there either.
    Lacking(Vec<(FileId, Stamp)>),
    /// Compared, and nothing is different.
    Same,
    /// The host has looked at the whole folder. Until then files are still being added.
    Listed {
        files: u64,
    },
    /// The change was not let in, so your copy is different now.
    Refused(FileId, String),

    People(Vec<Person>),
    /// A guest can only update the profile of its own connection.
    Profile(Profile),
    About(Box<About>),
    Presence(u32, Box<Presence>),
    Pointer(u32, Option<Pointer>),
    /// Asks people to come to where someone is. Not more than an offer.
    Invite {
        from: u32,
        place: Place,
        at: Option<String>,
        /// `None` for everyone.
        #[serde(default)]
        to: Option<u32>,
    },

    Terminal {
        from: u32,
        /// `None` for everyone.
        to: Option<u32>,
        what: Term,
    },
    /// Between agents, relayed by the host.
    Agents {
        from: u32,
        to: Option<u32>,
        what: ByteBuf,
    },

    /// Asks someone to be the host.
    Offer,
    Accept(bool),
    Handover(Box<About>),
    /// The one asked is ready, or the host names the new one to everyone.
    NewHost {
        epoch: u64,
        address: String,
    },

    /// The host lets someone go, with the reason.
    Removed(String),
    /// Leaves on purpose. From the host: the project is not live any more.
    Goodbye,
    Ping(u64),
    Pong(u64),

    /// Backups for another computer of the same person. The bytes follow in parts.
    Backup(BackupOffer),
    Part(ByteBuf),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupOffer {
    pub project: String,
    pub file: String,
    pub size: u64,
    pub digest: String,
}

/// Positions are written by the windows. This keeps nonsense out.
pub fn is_reasonable(presence: &Presence) -> bool {
    let is_short = |text: &String| text.len() <= 200;
    presence.cursors.len() <= 1000
        && presence.open.len() <= 100
        && presence.top.iter().all(is_short)
        && presence
            .cursors
            .iter()
            .all(|cursor| is_short(&cursor.anchor) && is_short(&cursor.head))
}

/// Puts the name of whoever sent a change on it, whatever it says.
pub fn sign(delta: &mut Delta, replica: u32, name: &Arc<str>) {
    let set = |at: Stamp, by: &mut Arc<str>| {
        if at.replica == replica {
            *by = Arc::clone(name);
        }
    };
    if let Some(path) = &mut delta.path {
        set(path.at, &mut path.by);
    }
    if let Some(form) = &mut delta.form {
        set(form.at, &mut form.by);
    }
    for version in &mut delta.versions {
        set(version.at, &mut version.by);
    }
    for deletion in &mut delta.deletions {
        set(deletion.at, &mut deletion.by);
    }
}
