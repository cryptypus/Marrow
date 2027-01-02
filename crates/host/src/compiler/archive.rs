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

/// Returns true if `text` is a valid 64-character hex SHA-256 digest.
pub fn is_valid_sha256_hex(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Extracts a 64-hex SHA-256 digest from standard checksum files:
/// - bare `<hash>`
/// - GNU `sha256sum`: `<hash>  <filename>` or `<hash> *<filename>`
/// - BSD: `SHA256 (<filename>) = <hash>`
///
/// When `filename` is provided, lines matching that file are preferred.
pub fn parse_sha256_text(text: &str, filename: Option<&str>) -> Option<String> {
    let target = filename.map(|f| f.trim().trim_start_matches("./"));
    let mut first_bare: Option<String> = None;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        // BSD format: SHA256 (file) = <hash>
        if let Some(rest) = line
            .strip_prefix("SHA256")
            .or_else(|| line.strip_prefix("sha256"))
            && let Some((lhs, rhs)) = rest.split_once('=')
        {
            let hash = rhs.trim();
            if is_valid_sha256_hex(hash) {
                let file = lhs
                    .trim()
                    .trim_start_matches('(')
                    .trim_end_matches(')')
                    .trim()
                    .trim_start_matches("./");
                if target.is_none_or(|t| file == t || file.ends_with(&format!("/{t}"))) {
                    return Some(hash.to_ascii_lowercase());
                }
            }
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };
        if !is_valid_sha256_hex(first) {
            continue;
        }
        match parts.next() {
            Some(file_token) => {
                let file = file_token.trim_start_matches('*').trim_start_matches("./");
                if target.is_none_or(|t| file == t || file.ends_with(&format!("/{t}"))) {
                    return Some(first.to_ascii_lowercase());
                }
            }
            None => {
                if first_bare.is_none() {
                    first_bare = Some(first.to_ascii_lowercase());
                }
            }
        }
    }
    first_bare
}

/// Verifies downloaded bytes against an expected hex SHA-256 digest.
pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> Result<()> {
    let trimmed = expected_hex.trim();
    if !is_valid_sha256_hex(trimmed) {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Invalid expected SHA-256 digest: '{trimmed}'"),
        ));
    }
    let actual = digest_hex(bytes);
    if !actual.eq_ignore_ascii_case(trimmed) {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Checksum mismatch (expected {trimmed}, got {actual})"),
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
