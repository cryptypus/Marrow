//! Package integrity and `SIGNATURE.json` digest verification for installable addons.
//!
//! Enforces the limits and trust rules from `agents/addons.md`:
//! - `addon.json` capped at 128 KiB
//! - Total addon file size capped at 20 MiB
//! - No symlinks, absolute paths, or `..` traversal
//! - Every file matches its SHA-256 digest in `SIGNATURE.json` (no missing or extra files)
//! - Unsigned addons are refused unless developer mode is explicitly enabled
//! - Publisher key changes against the first-key-seen pin are flagged for explicit approval
//!
//! Note: asymmetric cryptographic signature verification (e.g. Ed25519) is not yet enabled because
//! no signing crate is in `crates/host/Cargo.toml`. Callers receive `signature_checked: false`
//! and must not display digests alone as a cryptographically verified signature.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{Error, ErrorCode, Result};

/// Maximum allowed size of `addon.json` (128 KiB).
pub const MAX_MANIFEST_BYTES: u64 = 128 * 1024;
/// Maximum allowed combined size of all files in an addon package (20 MiB).
pub const MAX_PACKAGE_BYTES: u64 = 20 * 1024 * 1024;
/// Name of the addon manifest file.
pub const MANIFEST_FILE: &str = "addon.json";
/// Name of the addon signature/digest file.
pub const SIGNATURE_FILE: &str = "SIGNATURE.json";

/// Contents of `SIGNATURE.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddonSignature {
    /// Format version of `SIGNATURE.json`. Must be `1`.
    pub version: u32,
    /// Stable identifier or public key fingerprint of the addon author.
    pub key_id: String,
    /// Optional detached signature bytes (base64 or hex). Not yet cryptographically verified.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    /// Lowercase hex SHA-256 digest for every relative file path in the addon except `SIGNATURE.json`.
    pub files: BTreeMap<String, String>,
}

/// Outcome of verifying an addon directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum VerificationOutcome {
    /// No `SIGNATURE.json` was present, and developer mode permitted loading it.
    UnsignedAllowed { file_count: usize, total_bytes: u64 },
    /// Every file matched its SHA-256 digest in `SIGNATURE.json`.
    DigestsVerified {
        key_id: String,
        /// True when `key_id` differs from the previously pinned key for this addon.
        key_changed: bool,
        /// Always `false` until an asymmetric signing crate is approved and wired in.
        signature_checked: bool,
        file_count: usize,
        total_bytes: u64,
    },
}

/// Rejects absolute paths, parent traversal, empty segments, and Windows drive prefixes.
pub fn validate_relative_path(raw: &str) -> Result<String> {
    if raw.is_empty() || raw.contains('\\') || raw.contains('\0') {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Unsafe addon file path: {raw:?}"),
        ));
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Addon file path must be relative: {raw:?}"),
        ));
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Addon file path must be relative: {raw:?}"),
        ));
    }
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let s = part.to_str().ok_or_else(|| {
                    Error::new(
                        ErrorCode::NoPermissions,
                        format!("Non-UTF-8 addon file path: {raw:?}"),
                    )
                })?;
                if s.is_empty() {
                    return Err(Error::new(
                        ErrorCode::NoPermissions,
                        format!("Empty segment in addon path: {raw:?}"),
                    ));
                }
                parts.push(s);
            }
            _ => {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    format!("Unsafe addon file path: {raw:?}"),
                ));
            }
        }
    }
    if parts.is_empty() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Empty addon file path: {raw:?}"),
        ));
    }
    Ok(parts.join("/"))
}

fn sha256_file(path: &Path, remaining_budget: &mut u64) -> Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 16 * 1024];
    let mut size: u64 = 0;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        let chunk = read as u64;
        if chunk > *remaining_budget {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!(
                    "Addon exceeds the {} MiB package limit.",
                    MAX_PACKAGE_BYTES / (1024 * 1024)
                ),
            ));
        }
        *remaining_budget -= chunk;
        size += chunk;
        hasher.update(&buffer[..read]);
    }
    Ok((hex::encode(hasher.finalize()), size))
}

fn collect_files(
    root: &Path,
    dir: &Path,
    remaining_budget: &mut u64,
    out: &mut BTreeMap<String, String>,
    total_bytes: &mut u64,
) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!(
                    "Addon packages may not contain symlinks: {}",
                    path.display()
                ),
            ));
        }
        if meta.is_dir() {
            collect_files(root, &path, remaining_budget, out, total_bytes)?;
            continue;
        }
        if !meta.is_file() {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!("Unsupported entry in addon package: {}", path.display()),
            ));
        }
        let rel_path = path.strip_prefix(root).map_err(Error::unknown)?;
        let raw = rel_path.to_string_lossy().replace('\\', "/");
        let rel = validate_relative_path(&raw)?;
        if rel == MANIFEST_FILE && meta.len() > MAX_MANIFEST_BYTES {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!(
                    "{} exceeds the {} KiB limit.",
                    MANIFEST_FILE,
                    MAX_MANIFEST_BYTES / 1024
                ),
            ));
        }
        if rel == SIGNATURE_FILE {
            if meta.len() > MAX_MANIFEST_BYTES {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    format!(
                        "{} exceeds the {} KiB limit.",
                        SIGNATURE_FILE,
                        MAX_MANIFEST_BYTES / 1024
                    ),
                ));
            }
            continue;
        }
        let (digest, size) = sha256_file(&path, remaining_budget)?;
        *total_bytes += size;
        out.insert(rel, digest);
    }
    Ok(())
}

/// Computes lowercase SHA-256 digests for every file in an addon directory (excluding `SIGNATURE.json`).
pub fn hash_addon_dir(dir: &Path) -> Result<(BTreeMap<String, String>, u64)> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() {
        return Err(Error::new(
            ErrorCode::NotADirectory,
            format!("Addon path is not a directory: {}", dir.display()),
        ));
    }
    let manifest = dir.join(MANIFEST_FILE);
    let manifest_meta = fs::symlink_metadata(&manifest).map_err(|_| {
        Error::new(
            ErrorCode::NotFound,
            format!("Addon is missing {MANIFEST_FILE}."),
        )
    })?;
    if !manifest_meta.is_file() || manifest_meta.len() > MAX_MANIFEST_BYTES {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!(
                "Addon {MANIFEST_FILE} is invalid or exceeds {} KiB.",
                MAX_MANIFEST_BYTES / 1024
            ),
        ));
    }
    let mut remaining = MAX_PACKAGE_BYTES;
    let mut digests = BTreeMap::new();
    let mut total_bytes = 0u64;
    collect_files(dir, dir, &mut remaining, &mut digests, &mut total_bytes)?;
    Ok((digests, total_bytes))
}

fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Validates an unpacked addon directory against `SIGNATURE.json` and the optional pinned key.
pub fn verify_addon_dir(
    dir: &Path,
    pinned_key_id: Option<&str>,
    allow_unsigned: bool,
) -> Result<VerificationOutcome> {
    let (actual_files, total_bytes) = hash_addon_dir(dir)?;
    let sig_path = dir.join(SIGNATURE_FILE);
    if !sig_path.exists() {
        if allow_unsigned {
            return Ok(VerificationOutcome::UnsignedAllowed {
                file_count: actual_files.len(),
                total_bytes,
            });
        }
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!(
                "Addon is missing {SIGNATURE_FILE}. Turn on developer mode to load unsigned addons."
            ),
        ));
    }
    let sig_meta = fs::symlink_metadata(&sig_path)?;
    if sig_meta.file_type().is_symlink() || !sig_meta.is_file() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("{SIGNATURE_FILE} must be a regular file."),
        ));
    }
    if sig_meta.len() > MAX_MANIFEST_BYTES {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!(
                "{SIGNATURE_FILE} exceeds the {} KiB limit.",
                MAX_MANIFEST_BYTES / 1024
            ),
        ));
    }
    let text = fs::read_to_string(&sig_path)?;
    let sig: AddonSignature = serde_json::from_str(&text).map_err(|err| {
        Error::new(
            ErrorCode::NoPermissions,
            format!("{SIGNATURE_FILE} is not valid JSON: {err}"),
        )
    })?;
    if sig.version != 1 {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Unsupported {SIGNATURE_FILE} version: {}.", sig.version),
        ));
    }
    if sig.key_id.trim().is_empty() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("{SIGNATURE_FILE} is missing key_id."),
        ));
    }

    let mut expected_files = BTreeMap::new();
    for (raw_path, digest) in &sig.files {
        let safe_path = validate_relative_path(raw_path)?;
        if safe_path == SIGNATURE_FILE {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!("{SIGNATURE_FILE} must not list itself."),
            ));
        }
        if !is_valid_sha256_hex(digest) {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!("Invalid SHA-256 digest for {safe_path} in {SIGNATURE_FILE}."),
            ));
        }
        if expected_files
            .insert(safe_path.clone(), digest.to_ascii_lowercase())
            .is_some()
        {
            return Err(Error::new(
                ErrorCode::NoPermissions,
                format!("Duplicate entry for {safe_path} in {SIGNATURE_FILE}."),
            ));
        }
    }

    let actual_keys: BTreeSet<&String> = actual_files.keys().collect();
    let expected_keys: BTreeSet<&String> = expected_files.keys().collect();
    if let Some(missing) = expected_keys.difference(&actual_keys).next() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Addon file listed in {SIGNATURE_FILE} is missing: {missing}"),
        ));
    }
    if let Some(extra) = actual_keys.difference(&expected_keys).next() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Addon contains an unlisted file not in {SIGNATURE_FILE}: {extra}"),
        ));
    }
    for (path, expected_digest) in &expected_files {
        match actual_files.get(path) {
            Some(actual_digest) if actual_digest == expected_digest => {}
            _ => {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    format!("Addon file digest mismatch for {path}."),
                ));
            }
        }
    }

    let key_changed = pinned_key_id.is_some_and(|pinned| pinned != sig.key_id);
    Ok(VerificationOutcome::DigestsVerified {
        key_id: sig.key_id,
        key_changed,
        signature_checked: false,
        file_count: actual_files.len(),
        total_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write_file(root: &Path, rel: &str, body: &[u8]) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, body).unwrap();
    }

    fn write_signature(root: &Path, key_id: &str) {
        let (files, _) = hash_addon_dir(root).unwrap();
        let sig = AddonSignature {
            version: 1,
            key_id: key_id.to_owned(),
            signature: None,
            files,
        };
        write_file(
            root,
            SIGNATURE_FILE,
            serde_json::to_string_pretty(&sig).unwrap().as_bytes(),
        );
    }

    #[test]
    fn verifies_matching_digests_and_flags_key_changes() {
        let dir = TempDir::new().unwrap();
        write_file(dir.path(), MANIFEST_FILE, br#"{"id":"demo"}"#);
        write_file(dir.path(), "web/index.html", b"<h1>Hello</h1>");
        write_signature(dir.path(), "publisher-a");

        let ok = verify_addon_dir(dir.path(), Some("publisher-a"), false).unwrap();
        assert_eq!(
            ok,
            VerificationOutcome::DigestsVerified {
                key_id: "publisher-a".to_owned(),
                key_changed: false,
                signature_checked: false,
                file_count: 2,
                total_bytes: 27,
            }
        );

        let changed = verify_addon_dir(dir.path(), Some("publisher-old"), false).unwrap();
        assert_eq!(
            changed,
            VerificationOutcome::DigestsVerified {
                key_id: "publisher-a".to_owned(),
                key_changed: true,
                signature_checked: false,
                file_count: 2,
                total_bytes: 27,
            }
        );
    }

    #[test]
    fn refuses_unsigned_unless_developer_mode_is_enabled() {
        let dir = TempDir::new().unwrap();
        write_file(dir.path(), MANIFEST_FILE, br#"{"id":"demo"}"#);

        assert!(verify_addon_dir(dir.path(), None, false).is_err());
        assert_eq!(
            verify_addon_dir(dir.path(), None, true).unwrap(),
            VerificationOutcome::UnsignedAllowed {
                file_count: 1,
                total_bytes: 13,
            }
        );
    }

    #[test]
    fn detects_tampered_extra_and_missing_files() {
        let dir = TempDir::new().unwrap();
        write_file(dir.path(), MANIFEST_FILE, br#"{"id":"demo"}"#);
        write_file(dir.path(), "main.js", b"console.log(1);");
        write_signature(dir.path(), "publisher-a");

        // Tampered content
        write_file(dir.path(), "main.js", b"console.log(2);");
        assert!(
            verify_addon_dir(dir.path(), None, false)
                .unwrap_err()
                .message
                .contains("digest mismatch")
        );

        // Restore and add extra unlisted file
        write_file(dir.path(), "main.js", b"console.log(1);");
        write_file(dir.path(), "evil.js", b"x");
        assert!(
            verify_addon_dir(dir.path(), None, false)
                .unwrap_err()
                .message
                .contains("unlisted file")
        );

        // Remove extra and remove signed file
        fs::remove_file(dir.path().join("evil.js")).unwrap();
        fs::remove_file(dir.path().join("main.js")).unwrap();
        assert!(
            verify_addon_dir(dir.path(), None, false)
                .unwrap_err()
                .message
                .contains("missing")
        );
    }

    #[test]
    fn rejects_unsafe_paths_and_oversized_manifest() {
        for bad in ["", "../secret", "/etc/passwd", "a\\b", "C:/foo", "./bar"] {
            assert!(
                validate_relative_path(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
        assert_eq!(validate_relative_path("web/app.js").unwrap(), "web/app.js");

        let dir = TempDir::new().unwrap();
        write_file(
            dir.path(),
            MANIFEST_FILE,
            &vec![b'a'; (MAX_MANIFEST_BYTES + 1) as usize],
        );
        assert!(hash_addon_dir(dir.path()).is_err());
    }
}
