//! Everything Marrow does to the computer: files, watching, search, terminals and programs.
//!
//! Nothing here knows about the window, so all of it can be tested on its own. Differences
//! between systems live in [`platform`] and, for deleting to the bin, in [`files`].

pub mod addons;
pub mod agents;
pub mod backup;
pub mod compiler;
pub mod debuggers;
pub mod error;
pub mod files;
pub mod index;
pub mod live;
pub mod local_models;
pub mod platform;
pub mod process;
pub mod search;
pub mod server;
pub mod share;
pub mod shells;
pub mod tailscale;
pub mod terminal;
pub mod updates;
pub mod watch;

pub use error::{Error, ErrorCode, Result};
