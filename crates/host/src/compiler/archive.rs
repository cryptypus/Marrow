use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
};

use flate2::read::GzDecoder;
use tar::Archive;

use crate::{Error, ErrorCode, Result, files, platform, share::clean_path};

use super::{digest_hex, strip_path_components};

/// Maximum decompressed bytes extracted from a single toolchain archive (1 GiB).
const MAX_EXTRACT_BYTES: u64 = 1024 * 1024 * 1024;

/// Verifies downloaded bytes against an expected hex SHA-256 digest.
pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> Result<()> {
    let actual = digest_hex(bytes);
    if !actual.eq_ignore_ascii_case(expected_hex.trim()) {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Checksum mismatch (expected {expected_hex}, got {actual})"),
        ));
    }
    Ok(())
}

/// Safely extracts a `.tar.gz` archive, blocking any path traversal (`..` or absolute paths)
/// and guarding against decompression bombs.
pub fn extract_tar_gz_safe(bytes: &[u8], dest: &Path, strip: usize) -> Result<()> {
    let decoder = GzDecoder::new(Cursor::new(bytes));
    let mut archive = Archive::new(decoder);
    let mut total = 0u64;
    for entry_res in archive.entries()? {
        let entry = entry_res?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let raw = entry.path()?.to_string_lossy().replace('\\', "/");
        let stripped = strip_path_components(&raw, strip);
        if stripped.is_empty() {
            continue;
        }
        let rel = clean_path(&stripped)?;
        let out_path = dest.join(&rel);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mode = entry.header().mode().ok();
        let remaining = MAX_EXTRACT_BYTES.saturating_sub(total);
        let mut data = Vec::new();
        entry.take(remaining + 1).read_to_end(&mut data)?;
        total = total.saturating_add(data.len() as u64);
        if total > MAX_EXTRACT_BYTES {
            return Err(Error::unknown(
                "Toolchain archive exceeds the 1 GiB decompression limit",
            ));
        }
        files::write(&out_path, &data, true, true)?;
        if mode.is_some_and(|m| m & 0o111 != 0) {
            platform::set_executable(&out_path, true)?;
        }
    }
    Ok(())
}

/// Safely extracts a `.zip` archive, blocking zip-slip traversal, symlinks, and zip bombs.
pub fn extract_zip_safe(bytes: &[u8], dest: &Path, strip: usize) -> Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|err| Error::unknown(format!("Invalid zip archive: {err}")))?;
    let mut total = 0u64;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|err| Error::unknown(format!("Zip read failed: {err}")))?;
        if entry.is_dir() || entry.is_symlink() {
            continue;
        }
        let unix_mode = entry.unix_mode();
        if unix_mode.is_some_and(|m| (m & 0o170000) == 0o120000) {
            continue;
        }
        let name = entry
            .name()
            .map_err(|err| Error::unknown(format!("Invalid zip entry name: {err}")))?;
        let raw = name.replace('\\', "/");
        let stripped = strip_path_components(&raw, strip);
        if stripped.is_empty() {
            continue;
        }
        let rel = clean_path(&stripped)?;
        let out_path = dest.join(&rel);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let remaining = MAX_EXTRACT_BYTES.saturating_sub(total);
        let mut data = Vec::new();
        entry.take(remaining + 1).read_to_end(&mut data)?;
        total = total.saturating_add(data.len() as u64);
        if total > MAX_EXTRACT_BYTES {
            return Err(Error::unknown(
                "Toolchain zip archive exceeds the 1 GiB decompression limit",
            ));
        }
        files::write(&out_path, &data, true, true)?;
        if unix_mode.is_some_and(|mode| mode & 0o111 != 0) {
            platform::set_executable(&out_path, true)?;
        }
    }
    Ok(())
}
