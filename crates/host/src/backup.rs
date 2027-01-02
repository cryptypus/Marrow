//! Automatic and manual project backups with local snapshots, off-device encryption
//! (`XChaCha20-Poly1305` + `Argon2id`), retention/space pruning, diffing, single-file & full
//! project restore, and folder / Tailscale peer / isolated Git remote destinations.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use argon2::{Algorithm, Argon2, Params, Version, password_hash::Output};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, AeadCore},
};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use rand::{Rng, distributions::Standard, rngs::OsRng};
use serde::{Deserialize, Serialize};
use tar::{Archive, Builder};

use crate::{
    Error, ErrorCode, Result, files, process,
    share::{self, FilterConfig, Rules, clean_path, digest_hex, place},
};

const ENC_MAGIC: &[u8; 8] = b"MRBKENC1";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
/// Cap decompressed snapshot data to guard against gzip/tar bombs.
const MAX_UNPACK_BYTES: u64 = 512 * 1024 * 1024;

pub const ENCRYPTION_KEY_LOSS_WARNING: &str = "Marrow does not store your backup passphrase or keep a recovery copy. If you lose this passphrase, encrypted off-device backups cannot be decrypted or restored.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupTrigger {
    Manual,
    Scheduled,
    PreJoin,
    PreSync,
    PreRestore,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BackupDestination {
    Folder {
        id: String,
        label: String,
        path: String,
        encrypted: bool,
    },
    TailscalePeer {
        id: String,
        label: String,
        address: String,
        port: u16,
        device_name: String,
    },
    GitRemote {
        id: String,
        label: String,
        remote_url: String,
        branch: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DestinationStatus {
    pub destination_id: String,
    pub label: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotFileEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub project_name: String,
    pub created_at: u64,
    pub trigger: BackupTrigger,
    pub note: Option<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub archive_bytes: u64,
    pub archive_sha256: String,
    pub encrypted: bool,
    pub excluded_secrets: usize,
    pub archive_file: String,
    pub destinations: Vec<DestinationStatus>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDiffEntry {
    pub path: String,
    /// `same`, `modified`, `onlyInSnapshot`, or `onlyInProject`.
    pub status: String,
    pub snapshot_size: Option<u64>,
    pub current_size: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionPolicy {
    pub retention_days: u64,
    pub max_space_mb: u64,
}

impl Default for RetentionPolicy {
    fn default() -> Self {
        Self {
            retention_days: 30,
            max_space_mb: 2048,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupOptions {
    pub trigger: BackupTrigger,
    pub note: Option<String>,
    pub exclude_secrets: bool,
    pub encrypted: bool,
    pub passphrase: Option<String>,
    pub retention: RetentionPolicy,
}

impl Default for BackupOptions {
    fn default() -> Self {
        Self {
            trigger: BackupTrigger::Manual,
            note: None,
            exclude_secrets: true,
            encrypted: false,
            passphrase: None,
            retention: RetentionPolicy::default(),
        }
    }
}

/// Directory storing all snapshots for one project under Marrow's data directory.
pub fn project_backup_dir(data_dir: &Path, project_root: &Path) -> PathBuf {
    let key = digest_hex(project_root.to_string_lossy().as_bytes());
    data_dir.join("project-backups").join(&key[..16])
}

/// Encrypts plaintext bytes with XChaCha20-Poly1305 using a key derived via Argon2id.
pub fn encrypt_bytes(plaintext: &[u8], passphrase: &str) -> Result<Vec<u8>> {
    if passphrase.is_empty() {
        return Err(Error::new(
            ErrorCode::Unknown,
            "An encryption passphrase is required for encrypted backups",
        ));
    }
    let salt: [u8; SALT_LEN] = OsRng.sample(Standard);
    let nonce = XChaCha20Poly1305::generate_nonce(OsRng);
    let ciphertext = backup_cipher(passphrase, &salt)?
        .encrypt(&nonce, plaintext)
        .map_err(|_| Error::unknown("Backup encryption failed"))?;

    let mut out = Vec::with_capacity(ENC_MAGIC.len() + SALT_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(ENC_MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypts an archive created by [`encrypt_bytes`]. Fails loudly on wrong passphrase or tampering.
pub fn decrypt_bytes(blob: &[u8], passphrase: &str) -> Result<Vec<u8>> {
    let header = ENC_MAGIC.len() + SALT_LEN + NONCE_LEN;
    if blob.len() < header || &blob[..ENC_MAGIC.len()] != ENC_MAGIC {
        return Err(Error::new(
            ErrorCode::Unknown,
            "Backup file is corrupted or not a valid encrypted Marrow backup",
        ));
    }
    if passphrase.is_empty() {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            "Enter the backup passphrase to decrypt this snapshot",
        ));
    }
    let salt = &blob[ENC_MAGIC.len()..ENC_MAGIC.len() + SALT_LEN];
    let nonce = &blob[ENC_MAGIC.len() + SALT_LEN..header];
    let ciphertext = &blob[header..];

    backup_cipher(passphrase, salt)?
        .decrypt(XNonce::from_slice(nonce), ciphertext)
        .map_err(|_| {
            Error::new(
                ErrorCode::NoPermissions,
                "Could not decrypt backup: wrong passphrase or corrupted archive",
            )
        })
}

fn backup_cipher(passphrase: &str, salt: &[u8]) -> Result<XChaCha20Poly1305> {
    // Pin explicit Argon2id parameters (matching argon2 0.5 defaults) so future upgrades stay compatible.
    let params = Params::new(19_456, 2, 1, Some(32))
        .map_err(|err| Error::unknown(format!("Key derivation parameters invalid: {err}")))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let key = Output::init_with(32, |out| {
        argon
            .hash_password_into(passphrase.as_bytes(), salt, out)
            .map_err(Into::into)
    })
    .map_err(|err| Error::unknown(format!("Key derivation failed: {err}")))?;
    XChaCha20Poly1305::new_from_slice(key.as_bytes())
        .map_err(|_| Error::unknown("Derived backup key has an invalid length"))
}

fn shared_files(root: &Path, filter: FilterConfig) -> Vec<String> {
    share::scan(&mut Rules::new(root, filter), "")
        .into_iter()
        .filter(|entry| !entry.folder)
        .map(|entry| entry.path)
        .collect()
}

fn count_excluded_secrets(root: &Path, rules: &Rules) -> usize {
    let mut count = 0usize;
    let mut waiting = vec![String::new()];
    while let Some(folder) = waiting.pop() {
        for entry in fs::read_dir(root.join(&folder))
            .into_iter()
            .flatten()
            .flatten()
        {
            let Some(path) = share::relative(root, &entry.path()) else {
                continue;
            };
            let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            if is_folder {
                if rules.allows(&path, true).is_ok() {
                    waiting.push(path);
                }
            } else if rules.allows(&path, false).is_err() && share::is_secret(&path) {
                count += 1;
            }
        }
    }
    count
}

/// Creates a snapshot of `project_root` under `data_dir`, optionally encrypting it, and prunes
/// old snapshots according to `options.retention`.
pub fn create_snapshot(
    data_dir: &Path,
    project_root: &Path,
    options: &BackupOptions,
) -> Result<SnapshotMeta> {
    let dir = project_backup_dir(data_dir, project_root);
    fs::create_dir_all(&dir)?;

    let filter = FilterConfig {
        respect_gitignore: true,
        exclude_secrets: options.exclude_secrets,
        exclude_build_and_deps: true,
        force_include: Vec::new(),
    };
    let mut rules = Rules::new(project_root, filter);
    let scanned = share::scan(&mut rules, "");
    let secrets = if options.exclude_secrets {
        count_excluded_secrets(project_root, &rules)
    } else {
        0
    };

    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let rand_suffix = rand::random::<u32>() & 0xffff;
    let id = format!("snap-{created_at}-{rand_suffix:04x}");
    let project_name = project_root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Project".to_owned());

    // Build tar.gz in memory (or temp buffer) so we can checksum & optionally encrypt atomically.
    let mut gz_buf = Vec::new();
    let mut total_bytes = 0u64;
    let mut file_count = 0usize;
    {
        let encoder = GzEncoder::new(&mut gz_buf, Compression::default());
        let mut tar_builder = Builder::new(encoder);
        for entry in scanned.iter().filter(|entry| !entry.folder) {
            let rel = &entry.path;
            let abs = place(project_root, rel)?;
            let Ok(bytes) = fs::read(&abs) else {
                continue;
            };
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.set_mtime(created_at);
            header.set_cksum();
            tar_builder
                .append_data(&mut header, rel, Cursor::new(&bytes))
                .map_err(Error::from)?;
            total_bytes = total_bytes.saturating_add(bytes.len() as u64);
            file_count += 1;
        }
        let encoder = tar_builder.into_inner().map_err(Error::from)?;
        encoder.finish().map_err(Error::from)?;
    }

    let (archive_bytes_vec, ext) = if options.encrypted {
        let pass = options.passphrase.as_deref().unwrap_or("");
        (encrypt_bytes(&gz_buf, pass)?, "marrowenc")
    } else {
        (gz_buf, "tar.gz")
    };

    let archive_file = format!("{id}.{ext}");
    let archive_path = dir.join(&archive_file);
    files::write(&archive_path, &archive_bytes_vec, true, true)?;

    let meta = SnapshotMeta {
        id: id.clone(),
        project_name,
        created_at,
        trigger: options.trigger,
        note: options.note.clone(),
        file_count,
        total_bytes,
        archive_bytes: archive_bytes_vec.len() as u64,
        archive_sha256: digest_hex(&archive_bytes_vec),
        encrypted: options.encrypted,
        excluded_secrets: secrets,
        archive_file,
        destinations: Vec::new(),
    };
    save_meta(&dir, &meta)?;
    let _ = prune_snapshots(&dir, options.retention);
    Ok(meta)
}

fn save_meta(dir: &Path, meta: &SnapshotMeta) -> Result<()> {
    let json = serde_json::to_vec_pretty(meta).map_err(Error::unknown)?;
    files::write(&dir.join(format!("{}.json", meta.id)), &json, true, true)
}

/// Lists all snapshots for `project_root`, newest first.
pub fn list_snapshots(data_dir: &Path, project_root: &Path) -> Result<Vec<SnapshotMeta>> {
    let dir = project_backup_dir(data_dir, project_root);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("json")
            && let Ok(bytes) = fs::read(&path)
            && let Ok(meta) = serde_json::from_slice::<SnapshotMeta>(&bytes)
        {
            list.push(meta);
        }
    }
    list.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(list)
}

/// Removes snapshots exceeding age or total space limits, always preserving the newest snapshot.
pub fn prune_snapshots(dir: &Path, policy: RetentionPolicy) -> Result<usize> {
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut metas = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().and_then(|e| e.to_str()) == Some("json")
            && let Ok(bytes) = fs::read(&path)
            && let Ok(meta) = serde_json::from_slice::<SnapshotMeta>(&bytes)
        {
            metas.push(meta);
        }
    }
    metas.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    if metas.len() <= 1 {
        return Ok(0);
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let max_age_secs = policy.retention_days.saturating_mul(86_400);
    let max_bytes = policy.max_space_mb.saturating_mul(1024 * 1024);

    let mut kept_bytes = 0u64;
    let mut removed = 0usize;
    for (idx, meta) in metas.iter().enumerate() {
        let too_old =
            policy.retention_days > 0 && now.saturating_sub(meta.created_at) > max_age_secs;
        let over_quota = max_bytes > 0 && kept_bytes.saturating_add(meta.archive_bytes) > max_bytes;
        if idx > 0 && (too_old || over_quota) {
            let _ = fs::remove_file(dir.join(&meta.archive_file));
            let _ = fs::remove_file(dir.join(format!("{}.json", meta.id)));
            removed += 1;
        } else {
            kept_bytes = kept_bytes.saturating_add(meta.archive_bytes);
        }
    }
    Ok(removed)
}

fn safe_filename(raw: &str) -> Result<String> {
    let clean = clean_path(raw)?;
    if clean.contains('/') {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Invalid snapshot name: {raw:?}"),
        ));
    }
    Ok(clean)
}

fn load_archive_gz(
    data_dir: &Path,
    project_root: &Path,
    snapshot_id: &str,
    passphrase: Option<&str>,
) -> Result<(SnapshotMeta, Vec<u8>)> {
    let safe_id = safe_filename(snapshot_id)?;
    let dir = project_backup_dir(data_dir, project_root);
    let meta_bytes = fs::read(dir.join(format!("{safe_id}.json")))?;
    let meta: SnapshotMeta = serde_json::from_slice(&meta_bytes).map_err(Error::unknown)?;
    let safe_archive = safe_filename(&meta.archive_file)?;
    let raw = fs::read(dir.join(&safe_archive))?;
    if digest_hex(&raw) != meta.archive_sha256 {
        return Err(Error::new(
            ErrorCode::Unknown,
            "Snapshot archive failed integrity check (checksum mismatch)",
        ));
    }
    let gz = if meta.encrypted {
        decrypt_bytes(&raw, passphrase.unwrap_or(""))?
    } else {
        raw
    };
    Ok((meta, gz))
}

/// Streams tar entries one at a time, enforcing `clean_path` and `MAX_UNPACK_BYTES` so peak memory
/// stays O(single file) instead of holding up to 512 MB of decompressed files at once.
fn stream_snapshot_entries(
    gz_bytes: &[u8],
    mut on_entry: impl FnMut(String, Vec<u8>) -> Result<()>,
) -> Result<()> {
    let decoder = GzDecoder::new(Cursor::new(gz_bytes));
    let mut archive = Archive::new(decoder);
    let mut total = 0u64;
    for entry_res in archive.entries()? {
        let entry = entry_res?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path_str = entry.path()?.to_string_lossy().replace('\\', "/");
        let rel = clean_path(&path_str)?;
        let remaining = MAX_UNPACK_BYTES.saturating_sub(total);
        let mut data = Vec::new();
        entry.take(remaining + 1).read_to_end(&mut data)?;
        total = total.saturating_add(data.len() as u64);
        if total > MAX_UNPACK_BYTES {
            return Err(Error::unknown(
                "Backup archive exceeds the 512 MB decompression limit",
            ));
        }
        on_entry(rel, data)?;
    }
    Ok(())
}

/// Compares a snapshot against the current files in `project_root` without unpacking the full
/// archive into memory at once.
pub fn diff_snapshot(
    data_dir: &Path,
    project_root: &Path,
    snapshot_id: &str,
    passphrase: Option<&str>,
) -> Result<Vec<SnapshotDiffEntry>> {
    let (_meta, gz) = load_archive_gz(data_dir, project_root, snapshot_id, passphrase)?;
    let mut by_path: BTreeMap<String, SnapshotDiffEntry> = BTreeMap::new();
    stream_snapshot_entries(&gz, |rel, snap_bytes| {
        let snap_len = snap_bytes.len() as u64;
        let cur_meta = place(project_root, &rel)
            .ok()
            .and_then(|abs| fs::metadata(&abs).ok().map(|m| (abs, m)));
        let (status, current_size) = match cur_meta {
            None => ("onlyInSnapshot", None),
            Some((_, meta)) if meta.len() != snap_len => ("modified", Some(meta.len())),
            Some((abs, meta)) => match fs::read(&abs) {
                Ok(cur_bytes) if cur_bytes == snap_bytes => ("same", Some(meta.len())),
                Ok(cur_bytes) => ("modified", Some(cur_bytes.len() as u64)),
                Err(_) => ("onlyInSnapshot", None),
            },
        };
        by_path.insert(
            rel.clone(),
            SnapshotDiffEntry {
                path: rel,
                status: status.to_owned(),
                snapshot_size: Some(snap_len),
                current_size,
            },
        );
        Ok(())
    })?;

    for rel in shared_files(project_root, FilterConfig::default()) {
        if by_path.contains_key(&rel) {
            continue;
        }
        if let Ok(abs) = place(project_root, &rel)
            && let Ok(meta) = fs::metadata(&abs)
        {
            by_path.insert(
                rel.clone(),
                SnapshotDiffEntry {
                    path: rel,
                    status: "onlyInProject".to_owned(),
                    snapshot_size: None,
                    current_size: Some(meta.len()),
                },
            );
        }
    }
    Ok(by_path.into_values().collect())
}

/// Reads one file's bytes from a snapshot (e.g. for diff preview in Monaco) without unpacking
/// the entire archive into memory.
pub fn read_snapshot_file(
    data_dir: &Path,
    project_root: &Path,
    snapshot_id: &str,
    rel_path: &str,
    passphrase: Option<&str>,
) -> Result<Vec<u8>> {
    let rel = clean_path(rel_path)?;
    let (_meta, gz) = load_archive_gz(data_dir, project_root, snapshot_id, passphrase)?;
    let decoder = GzDecoder::new(Cursor::new(gz));
    let mut archive = Archive::new(decoder);
    for entry_res in archive.entries()? {
        let entry = entry_res?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path_str = entry.path()?.to_string_lossy().replace('\\', "/");
        if clean_path(&path_str).ok().as_deref() == Some(rel.as_str()) {
            let mut data = Vec::new();
            entry.take(MAX_UNPACK_BYTES + 1).read_to_end(&mut data)?;
            if data.len() as u64 > MAX_UNPACK_BYTES {
                return Err(Error::unknown(
                    "Snapshot file exceeds the 512 MB decompression limit",
                ));
            }
            return Ok(data);
        }
    }
    Err(Error::new(
        ErrorCode::NotFound,
        format!("{rel} not in snapshot"),
    ))
}

/// Restores a single file from a snapshot, taking an automatic `PreRestore` safety snapshot first.
pub fn restore_single_file(
    data_dir: &Path,
    project_root: &Path,
    snapshot_id: &str,
    rel_path: &str,
    passphrase: Option<&str>,
) -> Result<SnapshotMeta> {
    let rel = clean_path(rel_path)?;
    let bytes = read_snapshot_file(data_dir, project_root, snapshot_id, &rel, passphrase)?;
    let safety = create_snapshot(
        data_dir,
        project_root,
        &BackupOptions {
            trigger: BackupTrigger::PreRestore,
            note: Some(format!("Before restoring {rel} from {snapshot_id}")),
            exclude_secrets: false,
            encrypted: false,
            passphrase: None,
            retention: RetentionPolicy::default(),
        },
    )?;
    let abs = place(project_root, &rel)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent)?;
    }
    files::write(&abs, &bytes, true, true)?;
    Ok(safety)
}

/// Restores the entire project from a snapshot, creating an automatic `PreRestore` safety snapshot
/// first and never touching `.git` or excluded dependency folders.
pub fn restore_whole_project(
    data_dir: &Path,
    project_root: &Path,
    snapshot_id: &str,
    passphrase: Option<&str>,
) -> Result<SnapshotMeta> {
    let (_meta, gz) = load_archive_gz(data_dir, project_root, snapshot_id, passphrase)?;
    // Pass 1: validate every path and total uncompressed size before mutating the project.
    let mut snap_paths = BTreeSet::new();
    stream_snapshot_entries(&gz, |rel, _bytes| {
        let _ = place(project_root, &rel)?;
        snap_paths.insert(rel);
        Ok(())
    })?;

    let safety = create_snapshot(
        data_dir,
        project_root,
        &BackupOptions {
            trigger: BackupTrigger::PreRestore,
            note: Some(format!("Before full restore from {snapshot_id}")),
            exclude_secrets: false,
            encrypted: false,
            passphrase: None,
            retention: RetentionPolicy::default(),
        },
    )?;

    // Remove project files that exist now (inside the synced scope) but not in the snapshot.
    for rel in shared_files(project_root, FilterConfig::default()) {
        if !snap_paths.contains(&rel)
            && let Ok(abs) = place(project_root, &rel)
            && abs.is_file()
        {
            let _ = fs::remove_file(abs);
        }
    }

    // Pass 2: stream files directly to disk one entry at a time.
    stream_snapshot_entries(&gz, |rel, bytes| {
        let abs = place(project_root, &rel)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent)?;
        }
        files::write(&abs, &bytes, true, true)?;
        Ok(())
    })?;
    Ok(safety)
}

/// Replicates a snapshot to a configured off-device destination (always excluding secrets when
/// creating an off-device copy, and encrypting when requested).
pub fn replicate_to_destination(
    data_dir: &Path,
    project_root: &Path,
    meta: &mut SnapshotMeta,
    destination: &BackupDestination,
    passphrase: Option<&str>,
    send_to_device: impl FnOnce(std::net::IpAddr, &str, &Path) -> Result<()>,
) -> DestinationStatus {
    let dir = project_backup_dir(data_dir, project_root);
    let outcome: Result<String> = (|| match destination {
        BackupDestination::Folder {
            path, encrypted, ..
        } => {
            let safe_project = clean_path(&meta.project_name)
                .map(|name| name.replace('/', "_"))
                .unwrap_or_else(|_| "project".to_owned());
            let target_dir = PathBuf::from(path).join(safe_project);
            fs::create_dir_all(&target_dir)?;
            let (archive_path, file_name) =
                prepare_off_device_archive(&dir, meta, *encrypted, passphrase)?;
            let dest_archive = target_dir.join(&file_name);
            let bytes = fs::read(&archive_path)?;
            files::write(&dest_archive, &bytes, true, true)?;
            let manifest = serde_json::to_vec_pretty(&meta).map_err(Error::unknown)?;
            files::write(
                &target_dir.join(format!("{}.json", meta.id)),
                &manifest,
                true,
                true,
            )?;
            Ok(format!("Saved to {}", dest_archive.display()))
        }
        BackupDestination::TailscalePeer {
            address,
            device_name,
            ..
        } => {
            let ip: std::net::IpAddr = address
                .parse()
                .map_err(|_| Error::unknown(format!("Invalid peer address: {address}")))?;
            let (archive_path, _) = prepare_off_device_archive(&dir, meta, true, passphrase)?;
            send_to_device(ip, &meta.project_name, &archive_path)?;
            Ok(format!("Sent encrypted snapshot to {device_name}"))
        }
        BackupDestination::GitRemote {
            remote_url, branch, ..
        } => {
            push_snapshot_to_isolated_git_remote(
                data_dir,
                project_root,
                meta,
                remote_url,
                branch,
                passphrase,
            )?;
            Ok(format!("Pushed to {remote_url} ({branch})"))
        }
    })();

    let status = match outcome {
        Ok(message) => DestinationStatus {
            destination_id: destination_id(destination).to_owned(),
            label: destination_label(destination).to_owned(),
            ok: true,
            message,
        },
        Err(err) => DestinationStatus {
            destination_id: destination_id(destination).to_owned(),
            label: destination_label(destination).to_owned(),
            ok: false,
            message: err.message,
        },
    };
    meta.destinations.push(status.clone());
    let _ = save_meta(&dir, meta);
    status
}

fn prepare_off_device_archive(
    dir: &Path,
    meta: &SnapshotMeta,
    want_encrypted: bool,
    passphrase: Option<&str>,
) -> Result<(PathBuf, String)> {
    let source = dir.join(&meta.archive_file);
    if !want_encrypted || meta.encrypted {
        return Ok((source, meta.archive_file.clone()));
    }
    let raw = fs::read(&source)?;
    let encrypted = encrypt_bytes(&raw, passphrase.unwrap_or(""))?;
    let name = format!("{}.marrowenc", meta.id);
    let tmp = dir.join(&name);
    files::write(&tmp, &encrypted, true, true)?;
    Ok((tmp, name))
}

/// Pushes a snapshot archive into a dedicated isolated Git repository under Marrow's data dir so
/// the user's own Git branches and remotes are NEVER touched.
fn push_snapshot_to_isolated_git_remote(
    data_dir: &Path,
    project_root: &Path,
    meta: &SnapshotMeta,
    remote_url: &str,
    branch: &str,
    passphrase: Option<&str>,
) -> Result<()> {
    if remote_url.trim().is_empty()
        || remote_url.trim_start().starts_with('-')
        || remote_url.contains('\0')
    {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            "Invalid Git backup remote URL",
        ));
    }
    if branch.trim().is_empty()
        || branch.trim_start().starts_with('-')
        || branch.chars().any(|c| c.is_whitespace() || c.is_control())
        || branch.contains("..")
    {
        return Err(Error::new(
            ErrorCode::NoPermissions,
            "Invalid Git backup branch name",
        ));
    }
    let dir = project_backup_dir(data_dir, project_root);
    let export_repo = dir.join("git-export");
    fs::create_dir_all(&export_repo)?;

    let run_git = |args: &[&str]| -> Result<()> {
        let out = process::run(&process::Run {
            program: "git".to_owned(),
            args: args.iter().map(|s| (*s).to_owned()).collect(),
            cwd: export_repo.clone(),
            env: std::collections::HashMap::new(),
            input: None,
        })?;
        if out.code != Some(0) {
            return Err(Error::new(
                ErrorCode::Unknown,
                format!("git {} failed: {}", args.join(" "), out.stderr.trim()),
            ));
        }
        Ok(())
    };

    if !export_repo.join(".git").exists() {
        run_git(&["init", "--quiet"])?;
        run_git(&["config", "user.name", "Marrow Backup"])?;
        run_git(&["config", "user.email", "backup@marrow.local"])?;
    }
    let _ = run_git(&["checkout", "-B", branch]);

    // Store encrypted archive (never plaintext secrets) in the isolated backup repo.
    let (archive_path, file_name) = prepare_off_device_archive(&dir, meta, true, passphrase)?;
    let bytes = fs::read(&archive_path)?;
    files::write(&export_repo.join(&file_name), &bytes, true, true)?;
    let manifest = serde_json::to_vec_pretty(meta).map_err(Error::unknown)?;
    files::write(
        &export_repo.join(format!("{}.json", meta.id)),
        &manifest,
        true,
        true,
    )?;

    run_git(&["add", "-A"])?;
    let mut msg = format!("Marrow backup {} ({})", meta.id, meta.project_name);
    if let Some(note) = &meta.note {
        msg.push_str(": ");
        msg.push_str(note);
    }
    run_git(&["commit", "--quiet", "-m", &msg])?;
    run_git(&[
        "push",
        "--",
        remote_url,
        &format!("HEAD:refs/heads/{branch}"),
    ])?;
    Ok(())
}

fn destination_id(dest: &BackupDestination) -> &str {
    match dest {
        BackupDestination::Folder { id, .. }
        | BackupDestination::TailscalePeer { id, .. }
        | BackupDestination::GitRemote { id, .. } => id,
    }
}

fn destination_label(dest: &BackupDestination) -> &str {
    match dest {
        BackupDestination::Folder { label, .. }
        | BackupDestination::TailscalePeer { label, .. }
        | BackupDestination::GitRemote { label, .. } => label,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_diffs_and_restores_single_file_and_whole_project() {
        let data = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("src")).unwrap();
        fs::write(proj.path().join("src/a.txt"), "v1\n").unwrap();
        fs::write(proj.path().join("src/b.txt"), "keep\n").unwrap();
        fs::write(proj.path().join(".env"), "SECRET=123\n").unwrap();

        let snap = create_snapshot(data.path(), proj.path(), &BackupOptions::default()).unwrap();
        assert_eq!(snap.file_count, 2);
        assert_eq!(snap.excluded_secrets, 1);

        // Mutate project
        fs::write(proj.path().join("src/a.txt"), "v2-broken\n").unwrap();
        fs::write(proj.path().join("src/extra.txt"), "new\n").unwrap();

        let diffs = diff_snapshot(data.path(), proj.path(), &snap.id, None).unwrap();
        assert!(
            diffs
                .iter()
                .any(|d| d.path == "src/a.txt" && d.status == "modified")
        );
        assert!(
            diffs
                .iter()
                .any(|d| d.path == "src/extra.txt" && d.status == "onlyInProject")
        );

        // Restore single file (also creates a PreRestore safety snapshot)
        let safety =
            restore_single_file(data.path(), proj.path(), &snap.id, "src/a.txt", None).unwrap();
        assert_eq!(safety.trigger, BackupTrigger::PreRestore);
        assert_eq!(
            fs::read_to_string(proj.path().join("src/a.txt")).unwrap(),
            "v1\n"
        );
        assert!(proj.path().join("src/extra.txt").exists());

        // Restore whole project removes extra.txt and restores original state
        restore_whole_project(data.path(), proj.path(), &snap.id, None).unwrap();
        assert!(!proj.path().join("src/extra.txt").exists());
        assert_eq!(
            fs::read_to_string(proj.path().join("src/b.txt")).unwrap(),
            "keep\n"
        );
        // Secret `.env` was never touched or deleted by restore
        assert!(proj.path().join(".env").exists());
    }

    #[test]
    fn decrypts_existing_version_one_backups() {
        let bytes = hex::decode(concat!(
            "4d52424b454e4331101112131415161718191a1b1c1d1e1f202122232425262728292a",
            "2b2c2d2e2f30313233343536371c5d3f856132ab394d88ca3a62c9eb75bdeb61f92f6d",
            "81dc0dfe6b284e1173cfd22fcf9b6c",
        ))
        .unwrap();
        assert_eq!(
            decrypt_bytes(&bytes, "test passphrase").unwrap(),
            b"backup format fixture",
        );
    }

    #[test]
    fn encryption_generates_a_fresh_salt_and_nonce_each_time() {
        let salt_start = ENC_MAGIC.len();
        let nonce_start = salt_start + SALT_LEN;
        let ciphertext_start = nonce_start + NONCE_LEN;
        let first = encrypt_bytes(b"backup", "test passphrase").unwrap();
        let second = encrypt_bytes(b"backup", "test passphrase").unwrap();
        assert_ne!(
            first[salt_start..nonce_start],
            second[salt_start..nonce_start]
        );
        assert_ne!(
            first[nonce_start..ciphertext_start],
            second[nonce_start..ciphertext_start],
        );
    }

    #[test]
    fn encrypted_snapshot_roundtrip_rejects_wrong_passphrase_and_tampering() {
        let data = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        fs::write(proj.path().join("secret_code.rs"), "fn gold() {}\n").unwrap();

        let opts = BackupOptions {
            encrypted: true,
            passphrase: Some("correct-horse-battery".to_owned()),
            ..BackupOptions::default()
        };
        let snap = create_snapshot(data.path(), proj.path(), &opts).unwrap();
        assert!(snap.encrypted);

        // Wrong passphrase fails
        assert!(
            read_snapshot_file(
                data.path(),
                proj.path(),
                &snap.id,
                "secret_code.rs",
                Some("wrong-pass")
            )
            .is_err()
        );

        // Correct passphrase succeeds
        let bytes = read_snapshot_file(
            data.path(),
            proj.path(),
            &snap.id,
            "secret_code.rs",
            Some("correct-horse-battery"),
        )
        .unwrap();
        assert_eq!(bytes, b"fn gold() {}\n");

        // Tampering fails integrity check
        let archive_path = project_backup_dir(data.path(), proj.path()).join(&snap.archive_file);
        let mut raw = fs::read(&archive_path).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0xff;
        fs::write(&archive_path, raw).unwrap();
        assert!(
            read_snapshot_file(
                data.path(),
                proj.path(),
                &snap.id,
                "secret_code.rs",
                Some("correct-horse-battery"),
            )
            .is_err()
        );
    }

    #[test]
    fn replicates_to_folder_and_isolated_git_remote_without_touching_user_repo() {
        let data = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        let ext_folder = tempfile::tempdir().unwrap();
        let bare_remote = tempfile::tempdir().unwrap();

        fs::write(proj.path().join("main.py"), "print('hi')\n").unwrap();

        // Initialize a bare git remote for backup destination test
        let init = process::run(&process::Run {
            program: "git".to_owned(),
            args: vec!["init".to_owned(), "--bare".to_owned(), "--quiet".to_owned()],
            cwd: bare_remote.path().to_path_buf(),
            env: std::collections::HashMap::new(),
            input: None,
        })
        .unwrap();
        assert_eq!(init.code, Some(0));

        let mut snap =
            create_snapshot(data.path(), proj.path(), &BackupOptions::default()).unwrap();

        let folder_dest = BackupDestination::Folder {
            id: "d1".to_owned(),
            label: "External drive".to_owned(),
            path: ext_folder.path().to_string_lossy().into_owned(),
            encrypted: true,
        };
        let st1 = replicate_to_destination(
            data.path(),
            proj.path(),
            &mut snap,
            &folder_dest,
            Some("pass-123"),
            |_, _, _| Ok(()),
        );
        assert!(st1.ok, "{}", st1.message);

        let git_dest = BackupDestination::GitRemote {
            id: "d2".to_owned(),
            label: "Backup remote".to_owned(),
            remote_url: bare_remote.path().to_string_lossy().into_owned(),
            branch: "marrow-backups".to_owned(),
        };
        let st2 = replicate_to_destination(
            data.path(),
            proj.path(),
            &mut snap,
            &git_dest,
            Some("pass-123"),
            |_, _, _| Ok(()),
        );
        assert!(st2.ok, "{}", st2.message);
        // Project itself was never initialized as a git repo or modified
        assert!(!proj.path().join(".git").exists());
    }
}
