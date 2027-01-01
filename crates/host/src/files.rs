//! Reading and changing files and folders.

use std::{
    fs::{self, File, FileType, Metadata, OpenOptions},
    io::{self, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

use crate::{Error, ErrorCode, Result};

/// VS Code's numbers for what an entry is. A link has `LINK` added to the kind it points at.
pub mod kind {
    pub const UNKNOWN: u32 = 0;
    pub const FILE: u32 = 1;
    pub const FOLDER: u32 = 2;
    pub const LINK: u32 = 64;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stat {
    #[serde(rename = "type")]
    pub kind: u32,
    pub mtime: u64,
    pub ctime: u64,
    pub size: u64,
    pub readonly: bool,
}

fn kind_of(file_type: FileType) -> u32 {
    if file_type.is_file() {
        kind::FILE
    } else if file_type.is_dir() {
        kind::FOLDER
    } else {
        kind::UNKNOWN
    }
}

fn milliseconds(time: io::Result<std::time::SystemTime>) -> u64 {
    time.ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .and_then(|age| u64::try_from(age.as_millis()).ok())
        .unwrap_or(0)
}

pub fn stat(path: &Path) -> Result<Stat> {
    let own = fs::symlink_metadata(path)?;
    let (metadata, link): (Metadata, u32) = if own.file_type().is_symlink() {
        // A link to nothing still exists, and can be renamed or deleted.
        (fs::metadata(path).unwrap_or(own), kind::LINK)
    } else {
        (own, 0)
    };
    let mtime = milliseconds(metadata.modified());
    Ok(Stat {
        kind: kind_of(metadata.file_type()) | link,
        mtime,
        ctime: match milliseconds(metadata.created()) {
            0 => mtime,
            created => created,
        },
        size: metadata.len(),
        readonly: metadata.is_file() && metadata.permissions().readonly(),
    })
}

pub fn read_dir(path: &Path) -> Result<Vec<(String, u32)>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let kind = if file_type.is_symlink() {
            kind::LINK | fs::metadata(entry.path()).map_or(0, |target| kind_of(target.file_type()))
        } else {
            kind_of(file_type)
        };
        // A name that is not valid Unicode cannot be opened again from the interface.
        if let Ok(name) = entry.file_name().into_string() {
            entries.push((name, kind));
        }
    }
    Ok(entries)
}

pub fn read(path: &Path) -> Result<Vec<u8>> {
    if fs::metadata(path)?.is_dir() {
        return Err(Error::new(
            ErrorCode::IsADirectory,
            "This is a folder, not a file",
        ));
    }
    Ok(fs::read(path)?)
}

/// Largest single chunk `read_part` will allocate, preventing OOM from an oversized request.
const MAX_READ_PART: u64 = 64 * 1024 * 1024;

/// Reads up to `length` bytes from `position`, so a huge file can arrive in pieces.
pub fn read_part(path: &Path, position: u64, length: u64) -> Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let bounded = length.min(MAX_READ_PART);
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(position))?;
    let mut bytes = Vec::new();
    file.take(bounded).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The ending of the temporary files made while saving. Watching leaves them out.
pub const TEMPORARY: &str = ".marrow-saving";

/// Writes beside the file and then renames over it, so a crash leaves the old text or the new,
/// never half of one. Where that is not possible, or would replace a link, it writes in place.
pub fn write(path: &Path, bytes: &[u8], create: bool, overwrite: bool) -> Result<()> {
    let existing = fs::symlink_metadata(path).ok();
    if existing.is_some() && !overwrite {
        return Err(Error::new(
            ErrorCode::Exists,
            "A file with this name already exists",
        ));
    }
    if existing.is_none() && !create {
        return Err(Error::new(ErrorCode::NotFound, "The file no longer exists"));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Some(existing) = &existing {
        if existing.is_dir() {
            return Err(Error::new(
                ErrorCode::IsADirectory,
                "This is a folder, not a file",
            ));
        }
        if existing.permissions().readonly() {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                "The file is read-only",
            ));
        }
    }
    let is_link = existing
        .as_ref()
        .is_some_and(|existing| existing.file_type().is_symlink());
    if !is_link {
        match replace(path, bytes, existing.as_ref(), |_| true) {
            Ok(_) => return Ok(()),
            Err(error) if is_full(&error) => return Err(error.into()),
            Err(_) => {}
        }
    }
    let file = write_in_place(path, bytes)?;
    // Some network folders cannot do this; the write itself has worked.
    file.sync_all().ok();
    Ok(())
}

fn is_full(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded | io::ErrorKind::FileTooLarge
    )
}

/// Writes over what is there, but only once there is room for all of it.
fn write_in_place(path: &Path, bytes: &[u8]) -> Result<File> {
    has_room(path)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    let old = file.metadata()?.len();
    let new = bytes.len() as u64;
    if new > old
        && let Err(error) = file.set_len(new)
    {
        file.set_len(old).ok();
        return Err(error.into());
    }
    file.write_all(bytes)?;
    file.set_len(new)?;
    Ok(file)
}

/// Writes over a file only while it is what `is_expected` says, looking at the last moment. Gives
/// back the time of the new one, which a write by another program right afterwards would change,
/// or `None` if someone was faster.
pub fn write_over(
    path: &Path,
    bytes: &[u8],
    is_expected: impl Fn(&Metadata) -> bool,
) -> Result<Option<SystemTime>> {
    let existing = fs::metadata(path)?;
    if !is_expected(&existing) {
        return Ok(None);
    }
    match replace(path, bytes, Some(&existing), &is_expected) {
        Ok(modified) => Ok(Some(modified)),
        Err(error) if error.kind() == io::ErrorKind::Interrupted => Ok(None),
        Err(error) if is_full(&error) => Err(error.into()),
        Err(_) => {
            // Someone keeps it open in a way that it cannot be replaced.
            if !is_expected(&fs::metadata(path)?) {
                return Ok(None);
            }
            let file = write_in_place(path, bytes)?;
            let now = SystemTime::now();
            file.set_modified(now)?;
            Ok(Some(file.metadata()?.modified()?))
        }
    }
}

fn replace(
    path: &Path,
    bytes: &[u8],
    existing: Option<&Metadata>,
    is_expected: impl Fn(&Metadata) -> bool,
) -> io::Result<SystemTime> {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let mut name = path.file_name().unwrap_or_default().to_owned();
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    name.push(format!(".{}-{count}{TEMPORARY}", std::process::id()));
    let temporary = path.with_file_name(name);
    let written = (|| {
        has_room(path)?;
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        if let Some(existing) = existing {
            file.set_permissions(existing.permissions())?;
        }
        file.set_modified(SystemTime::now()).ok();
        file.sync_all()?;
        let modified = file.metadata()?.modified()?;
        drop(file);
        if existing.is_some() && !fs::metadata(path).is_ok_and(|now| is_expected(&now)) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        fs::rename(&temporary, path)?;
        Ok(modified)
    })();
    if written.is_err() {
        fs::remove_file(&temporary).ok();
    }
    written
}

/// Tests say here which folders are on a full disk.
#[cfg(test)]
pub(crate) static FULL: std::sync::Mutex<Vec<std::path::PathBuf>> =
    std::sync::Mutex::new(Vec::new());

/// Called before writing, so that tests can see what happens when a disk is full.
#[cfg(test)]
pub(crate) fn has_room(path: &Path) -> io::Result<()> {
    let full = FULL
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if full.iter().any(|folder| path.starts_with(folder)) {
        return Err(io::ErrorKind::StorageFull.into());
    }
    Ok(())
}

#[cfg(not(test))]
#[expect(clippy::unnecessary_wraps, reason = "Tests say that a disk is full")]
#[inline]
pub(crate) fn has_room(_: &Path) -> io::Result<()> {
    Ok(())
}

/// Adds to the end of a file, creating it if needed.
pub fn append(path: &Path, bytes: &[u8]) -> Result<()> {
    has_room(path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)?
        .write_all(bytes)?;
    Ok(())
}

pub fn create_dir(path: &Path) -> Result<()> {
    if path.is_dir() {
        return Err(Error::new(
            ErrorCode::Exists,
            "A folder with this name already exists",
        ));
    }
    Ok(fs::create_dir_all(path)?)
}

pub fn delete(path: &Path, recursive: bool, to_bin: bool) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if to_bin {
        return trash::delete(path).map_err(Error::unknown);
    }
    if metadata.is_dir() {
        if recursive {
            fs::remove_dir_all(path)?
        } else {
            fs::remove_dir(path)?
        }
    } else if metadata.file_type().is_symlink() && metadata.permissions().readonly() {
        fs::remove_file(path)?;
    } else {
        // On Windows a link to a folder is removed as a folder.
        fs::remove_file(path).or_else(|error| fs::remove_dir(path).map_err(|_| error))?;
    }
    Ok(())
}

/// Clears the way for `to`. Changing only the letter case of a name is not a clash where the disk
/// ignores case, because both names are the same file.
fn make_room(from: &Path, to: &Path, overwrite: bool) -> Result<()> {
    if fs::symlink_metadata(to).is_err() || same_file::is_same_file(from, to).unwrap_or(false) {
        return Ok(());
    }
    if !overwrite {
        return Err(Error::new(
            ErrorCode::Exists,
            "Something with this name already exists",
        ));
    }
    delete(to, true, false)
}

pub fn rename(from: &Path, to: &Path, overwrite: bool) -> Result<()> {
    if to.starts_with(from) && to != from && from.is_dir() {
        return Err(Error::new(
            ErrorCode::Unknown,
            "A folder cannot be moved into itself",
        ));
    }
    make_room(from, to, overwrite)?;
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(from, to) {
        // Another disk: copy, and remove the original only once the copy is whole.
        Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
            copy_all(from, to)?;
            delete(from, true, false)
        }
        result => Ok(result?),
    }
}

pub fn copy(from: &Path, to: &Path, overwrite: bool) -> Result<()> {
    if to.starts_with(from) && from.is_dir() {
        return Err(Error::new(
            ErrorCode::Unknown,
            "A folder cannot be copied into itself",
        ));
    }
    make_room(from, to, overwrite)?;
    copy_all(from, to)
}

fn copy_all(from: &Path, to: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        // Never follow symlinks when copying directories, to avoid infinite symlink loops.
        return Ok(());
    }
    if meta.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_all(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(from, to)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_comes_back_as_it_was_written() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("new folder/naïve ☃.txt");
        write(&file, b"one\r\ntwo\n", true, false).unwrap();
        assert_eq!(read(&file).unwrap(), b"one\r\ntwo\n");
        assert_eq!(read_part(&file, 5, 3).unwrap(), b"two");
        assert_eq!(stat(&file).unwrap().kind, kind::FILE);
        write(&file, b"x", true, true).unwrap();
        assert_eq!(read(&file).unwrap(), b"x");
    }

    #[test]
    fn writing_respects_what_is_already_there() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a");
        assert_eq!(
            write(&file, b"", false, true).unwrap_err().code,
            ErrorCode::NotFound
        );
        write(&file, b"keep", true, false).unwrap();
        assert_eq!(
            write(&file, b"lose", true, false).unwrap_err().code,
            ErrorCode::Exists
        );
        assert_eq!(read(&file).unwrap(), b"keep");
        assert_eq!(read(dir.path()).unwrap_err().code, ErrorCode::IsADirectory);
    }

    #[test]
    fn saving_leaves_nothing_behind_and_keeps_what_the_file_was() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("script");
        write(&file, b"one", true, false).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            fs::set_permissions(&file, fs::Permissions::from_mode(0o750)).unwrap();
            write(&file, b"two", false, true).unwrap();
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o750
            );
            let link = dir.path().join("link");
            symlink(&file, &link).unwrap();
            write(&link, b"three", false, true).unwrap();
            assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
            fs::remove_file(link).unwrap();
        }
        write(&file, b"three", false, true).unwrap();
        assert_eq!(read(&file).unwrap(), b"three");
        assert_eq!(read_dir(dir.path()).unwrap().len(), 1);
        let mut permissions = fs::metadata(&file).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&file, permissions.clone()).unwrap();
        assert_eq!(
            write(&file, b"no", false, true).unwrap_err().code,
            ErrorCode::NoPermissions
        );
        assert_eq!(read(&file).unwrap(), b"three");
        #[cfg(windows)]
        #[allow(clippy::permissions_set_readonly_false)]
        {
            permissions.set_readonly(false);
            fs::set_permissions(&file, permissions).unwrap();
        }
    }

    #[test]
    fn a_name_can_change_only_its_case() {
        let dir = tempfile::tempdir().unwrap();
        write(&dir.path().join("readme"), b"text", true, false).unwrap();
        rename(
            &dir.path().join("readme"),
            &dir.path().join("README"),
            false,
        )
        .unwrap();
        assert_eq!(
            read_dir(dir.path()).unwrap(),
            [("README".to_owned(), kind::FILE)]
        );
        assert_eq!(read(&dir.path().join("README")).unwrap(), b"text");
    }

    #[test]
    fn moving_never_replaces_unless_asked() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        write(&a, b"a", true, false).unwrap();
        write(&b, b"b", true, false).unwrap();
        assert_eq!(rename(&a, &b, false).unwrap_err().code, ErrorCode::Exists);
        assert_eq!(read(&b).unwrap(), b"b");
        rename(&a, &b, true).unwrap();
        assert_eq!(read(&b).unwrap(), b"a");
        assert_eq!(stat(&a).unwrap_err().code, ErrorCode::NotFound);
    }

    #[test]
    fn a_folder_cannot_go_into_itself() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("folder");
        write(&folder.join("inside/file"), b"text", true, false).unwrap();
        assert!(rename(&folder, &folder.join("inside/folder"), true).is_err());
        assert!(copy(&folder, &folder.join("inside/folder"), true).is_err());
        copy(&folder, &dir.path().join("copy"), false).unwrap();
        assert_eq!(read(&dir.path().join("copy/inside/file")).unwrap(), b"text");
        assert!(delete(&folder, false, false).is_err());
        delete(&folder, true, false).unwrap();
        assert!(!folder.exists());
    }

    #[test]
    fn a_full_disk_leaves_the_old_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        fs::write(&path, "old").unwrap();
        FULL.lock().unwrap().push(dir.path().to_owned());
        assert!(write(&path, b"new and longer", true, true).is_err());
        assert!(write_over(&path, b"new", |_| true).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        FULL.lock().unwrap().retain(|folder| folder != dir.path());
        for text in ["longer than before", "short"] {
            write_in_place(&path, text.as_bytes()).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
    }
}
