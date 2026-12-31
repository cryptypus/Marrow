use std::{fmt, io};

use serde::Serialize;

/// The kinds of failure the interface treats differently. The names are the ones VS Code's file
/// service expects, so they reach it unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ErrorCode {
    #[serde(rename = "EntryExists")]
    Exists,
    #[serde(rename = "EntryNotFound")]
    NotFound,
    #[serde(rename = "EntryNotADirectory")]
    NotADirectory,
    #[serde(rename = "EntryIsADirectory")]
    IsADirectory,
    NoPermissions,
    Unavailable,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
pub struct Error {
    pub code: ErrorCode,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn unknown(error: impl fmt::Display) -> Self {
        Self::new(ErrorCode::Unknown, error.to_string())
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        let code = match error.kind() {
            io::ErrorKind::NotFound => ErrorCode::NotFound,
            io::ErrorKind::AlreadyExists | io::ErrorKind::DirectoryNotEmpty => ErrorCode::Exists,
            io::ErrorKind::PermissionDenied => ErrorCode::NoPermissions,
            io::ErrorKind::NotADirectory => ErrorCode::NotADirectory,
            io::ErrorKind::IsADirectory => ErrorCode::IsADirectory,
            io::ErrorKind::ResourceBusy => ErrorCode::Unavailable,
            _ => ErrorCode::Unknown,
        };
        Self::new(code, error.to_string())
    }
}
