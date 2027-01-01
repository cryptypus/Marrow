//! Checking GitHub Releases for a newer version of Marrow.
//!
//! Never runs on its own: the interface calls [`check_latest`] only when the user asks for it
//! or has enabled update checks in their own settings.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{Error, ErrorCode, Result, platform};

const LATEST_RELEASE_URL: &str = "https://api.github.com/repos/cryptypus/Marrow/releases/latest";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub release_name: Option<String>,
    pub published_at: Option<String>,
    pub asset_url: Option<String>,
    pub asset_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ReleasePayload {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Debug, Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
}

/// Checks GitHub Releases for the latest published Marrow release and compares it against
/// `current_version`.
pub async fn check_latest(current_version: &str) -> Result<UpdateCheck> {
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent(format!("Marrow/{current_version}"))
        .build()
        .map_err(|error| {
            Error::new(ErrorCode::Unknown, format!("update client failed: {error}"))
        })?;

    let response = client
        .get(LATEST_RELEASE_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| {
            Error::new(
                ErrorCode::Unavailable,
                format!("could not reach update server: {error}"),
            )
        })?;

    if !response.status().is_success() {
        return Err(Error::new(
            ErrorCode::Unavailable,
            format!("update server replied with HTTP {}", response.status()),
        ));
    }

    let release: ReleasePayload = response.json().await.map_err(|error| {
        Error::new(
            ErrorCode::Unknown,
            format!("unexpected response from update server: {error}"),
        )
    })?;

    Ok(from_release(current_version, release))
}

fn from_release(current_version: &str, release: ReleasePayload) -> UpdateCheck {
    let latest_version = normalize_version(&release.tag_name).to_owned();
    let current_clean = normalize_version(current_version).to_owned();
    let update_available = is_newer(&latest_version, &current_clean);
    let asset = pick_asset(&release.assets, platform::installer_endings());
    UpdateCheck {
        current_version: current_clean,
        latest_version,
        update_available,
        release_url: release.html_url,
        release_name: release.name.filter(|s| !s.trim().is_empty()),
        published_at: release.published_at,
        asset_url: asset.as_ref().map(|a| a.browser_download_url.clone()),
        asset_name: asset.map(|a| a.name.clone()),
    }
}

fn normalize_version(raw: &str) -> &str {
    raw.trim().trim_start_matches(['v', 'V'])
}

/// Parses `major.minor.patch` (ignoring any `-prerelease` or `+build` suffix).
fn parse_triple(version: &str) -> Option<(u64, u64, u64, bool)> {
    let clean = normalize_version(version);
    let (core, is_prerelease) = match clean.split_once(['-', '+']) {
        Some((head, tail)) => (head, clean.contains('-') && !tail.is_empty()),
        None => (clean, false),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch, is_prerelease))
}

/// True when `candidate` is strictly newer than `current`.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_triple(candidate), parse_triple(current)) {
        (Some((cm, cn, cp, c_pre)), Some((km, kn, kp, k_pre))) => {
            match (cm, cn, cp).cmp(&(km, kn, kp)) {
                std::cmp::Ordering::Greater => true,
                std::cmp::Ordering::Less => false,
                // Stable release beats pre-release of the same triple.
                std::cmp::Ordering::Equal => !c_pre && k_pre,
            }
        }
        _ => false,
    }
}

fn pick_asset<'a>(assets: &'a [ReleaseAsset], endings: &[&str]) -> Option<&'a ReleaseAsset> {
    for ending in endings {
        let lower = ending.to_ascii_lowercase();
        if let Some(asset) = assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(&lower))
        {
            return Some(asset);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semantic_versions_cleanly() {
        assert!(is_newer("0.1.4", "0.1.3"));
        assert!(is_newer("v0.2.0", "0.1.9"));
        assert!(is_newer("1.0.0", "0.9.9"));
        assert!(is_newer("0.1.3", "0.1.3-beta.1"));
        assert!(!is_newer("0.1.3", "0.1.3"));
        assert!(!is_newer("v0.1.3", "0.1.3"));
        assert!(!is_newer("0.1.2", "0.1.3"));
        assert!(!is_newer("0.1.3-rc.1", "0.1.3"));
        assert!(!is_newer("not-a-version", "0.1.3"));
    }

    #[test]
    fn picks_preferred_asset_for_platform() {
        let assets = vec![
            ReleaseAsset {
                name: "Marrow_0.1.4_x64.msi".into(),
                browser_download_url: "https://example.com/msi".into(),
            },
            ReleaseAsset {
                name: "Marrow_0.1.4_x64-setup.exe".into(),
                browser_download_url: "https://example.com/exe".into(),
            },
        ];
        let picked = pick_asset(&assets, &["-setup.exe", ".msi"]).unwrap();
        assert_eq!(picked.name, "Marrow_0.1.4_x64-setup.exe");
    }
}
