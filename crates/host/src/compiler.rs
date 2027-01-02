//! Automatic project language & toolchain detection, single-approval per-user installation with
//! checksum verification, progress/cancellation/recovery, and hello-world smoke-test verification.

mod archive;
pub use archive::{
    extract_tar_gz_safe, extract_zip_safe, is_valid_sha256_hex, parse_sha256_text, verify_sha256,
};

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};

use crate::{
    Error, ErrorCode, Result,
    debuggers::{self, Kind},
    platform, process,
    share::digest_hex,
};

/// Told to the others in a live project, because different versions build differently.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompilerVersionInfo {
    pub language: String,
    pub tool: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub role: String, // "compiler" | "languageServer" | "formatter" | "debugger"
    pub name: String,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub installed_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallItem {
    pub id: String,
    pub language: String,
    pub role: String,
    pub tool: String,
    pub version: String,
    pub source_label: String,
    pub source_url: String,
    pub estimated_size_mb: u32,
    pub install_dir: String,
    pub requires_admin: bool,
    /// Optional command/script strategy used during execution.
    pub strategy: InstallStrategy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InstallStrategy {
    /// Downloads an official archive, verifies optional SHA-256, and unpacks per-user.
    Archive {
        url: String,
        sha256: Option<String>,
        format: String, // "tar.gz" | "zip"
        strip_components: usize,
    },
    /// Runs an official per-user version manager or package manager command.
    Command { program: String, args: Vec<String> },
    /// Platform requires an OS-provided step (e.g. Xcode Command Line Tools on macOS).
    ManualNote { command: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLanguage {
    pub id: String,
    pub name: String,
    pub marker_file: String,
    pub wanted_version: Option<String>,
    pub version_source: Option<String>,
    pub compiler: ToolStatus,
    pub language_server: ToolStatus,
    pub formatter: ToolStatus,
    /// Only for languages that Marrow can debug.
    #[serde(default)]
    pub debugger: Option<ToolStatus>,
    pub missing_items: Vec<InstallItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectToolchainReport {
    pub project_root: String,
    pub detected: Vec<DetectedLanguage>,
    pub install_plan: Vec<InstallItem>,
    pub total_estimated_mb: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum InstallProgress {
    Started {
        total_items: usize,
    },
    Step {
        item_id: String,
        tool: String,
        stage: String,
        percent: u8,
        detail: String,
    },
    SmokeTest {
        language: String,
        passed: bool,
        output: String,
    },
    Completed {
        installed: Vec<String>,
        failed: Vec<String>,
        cancelled: bool,
    },
}

/// Base per-user directory where Marrow installs managed toolchains without admin rights.
pub fn toolchains_dir() -> PathBuf {
    platform::home().join(".marrow").join("toolchains")
}

/// All per-user toolchain bin directories that Marrow manages or probes.
pub fn toolchain_bin_dirs() -> Vec<PathBuf> {
    let base = toolchains_dir();
    let home = platform::home();
    let mut dirs = vec![
        base.join("node"),
        base.join("node").join("bin"),
        base.join("node").join("node_modules").join(".bin"),
        base.join("go").join("bin"),
        base.join("java").join("bin"),
        base.join("dotnet"),
        base.join("python").join("bin"),
        base.join("uv"),
        base.join("llvm").join("bin"),
        home.join(".cargo").join("bin"),
        home.join("go").join("bin"),
        home.join(".local").join("bin"),
        home.join(".dotnet"),
        home.join(".dotnet").join("tools"),
    ];
    dirs.extend(platform::llvm_folders());
    dirs
}

/// Adds existing toolchain bin directories to Marrow's live session `PATH` and persists them into
/// the user's OS `PATH` so newly installed compilers work immediately in every terminal.
pub fn register_toolchain_paths() -> Vec<PathBuf> {
    let dirs = toolchain_bin_dirs();
    let _ = platform::prepend_to_session_path(&dirs);
    let existing: Vec<PathBuf> = dirs.into_iter().filter(|d| d.is_dir()).collect();
    platform::add_to_user_path(&existing).unwrap_or_default()
}

/// Inspects `project_root`, detects required languages and versions from project files, checks
/// installed compilers, language servers, and formatters, and builds a single-approval plan.
pub fn detect_project_toolchains(project_root: &Path) -> Result<ProjectToolchainReport> {
    // Make sure any previously installed Marrow toolchains are already on the live PATH.
    let _ = platform::prepend_to_session_path(&toolchain_bin_dirs());
    let mut detected = Vec::new();
    let specs = all_language_specs();

    for spec in specs {
        let Some(marker) = find_marker(project_root, spec.markers, spec.ext_markers) else {
            continue;
        };
        let (wanted_version, version_source) = (spec.parse_version)(project_root);
        let compiler = probe_tool("compiler", spec.compiler_names, spec.compiler_version_arg);
        let language_server = probe_tool("languageServer", spec.lsp_names, "--version");
        let formatter = probe_tool("formatter", spec.formatter_names, "--version");

        let mut missing_items = Vec::new();
        if !compiler.installed {
            missing_items.push((spec.plan_compiler)(
                wanted_version.as_deref(),
                &toolchains_dir(),
            ));
        }
        if !language_server.installed {
            missing_items.push((spec.plan_lsp)(&toolchains_dir()));
        }
        if !formatter.installed {
            missing_items.push((spec.plan_formatter)(&toolchains_dir()));
        }

        let debugger = debugger_of(spec.id).map(|kind| {
            let is_there = debuggers::is_there(kind, project_root);
            // Nothing can be debugged without the language itself.
            if !is_there && compiler.installed {
                missing_items.push(debuggers::plan(kind));
            }
            ToolStatus {
                role: "debugger".to_owned(),
                name: debuggers::name(kind).to_owned(),
                installed: is_there,
                installed_version: None,
                installed_path: None,
            }
        });

        detected.push(DetectedLanguage {
            id: spec.id.to_owned(),
            name: spec.name.to_owned(),
            marker_file: marker,
            wanted_version,
            version_source,
            compiler,
            language_server,
            formatter,
            debugger,
            missing_items,
        });
    }

    let install_plan: Vec<InstallItem> = detected
        .iter()
        .flat_map(|lang| lang.missing_items.clone())
        .collect();
    let total_estimated_mb = install_plan.iter().map(|i| i.estimated_size_mb).sum();

    Ok(ProjectToolchainReport {
        project_root: project_root.to_string_lossy().into_owned(),
        detected,
        install_plan,
        total_estimated_mb,
    })
}

fn debugger_of(language: &str) -> Option<Kind> {
    match language {
        "rust" | "c" => Some(Kind::Lldb),
        "python" => Some(Kind::Python),
        "typescript" => Some(Kind::Node),
        "go" => Some(Kind::Go),
        _ => None,
    }
}

/// Extracts installed compiler versions for collaboration version mismatch detection.
pub fn installed_compiler_versions(report: &ProjectToolchainReport) -> Vec<CompilerVersionInfo> {
    report
        .detected
        .iter()
        .filter_map(|lang| {
            let ver = lang.compiler.installed_version.as_ref()?;
            Some(CompilerVersionInfo {
                language: lang.id.clone(),
                tool: lang.compiler.name.clone(),
                version: ver.clone(),
            })
        })
        .collect()
}

/// Executes an approved installation plan with live progress, cancellation, checksum verification,
/// clean rollback of partial staging files on error, and post-install smoke tests.
pub fn execute_install_plan(
    items: &[InstallItem],
    cancel: &Arc<AtomicBool>,
    progress: impl Fn(InstallProgress),
) -> Result<()> {
    progress(InstallProgress::Started {
        total_items: items.len(),
    });
    let mut installed = Vec::new();
    let mut failed = Vec::new();
    let mut languages_touched = Vec::new();

    for item in items {
        if cancel.load(Ordering::Relaxed) {
            progress(InstallProgress::Completed {
                installed,
                failed,
                cancelled: true,
            });
            return Ok(());
        }
        progress(InstallProgress::Step {
            item_id: item.id.clone(),
            tool: item.tool.clone(),
            stage: "downloading".to_owned(),
            percent: 15,
            detail: format!(
                "Installing {} {} from {}",
                item.tool, item.version, item.source_label
            ),
        });

        let result = run_install_item(item, cancel, &progress);
        if cancel.load(Ordering::Relaxed) {
            progress(InstallProgress::Completed {
                installed,
                failed,
                cancelled: true,
            });
            return Ok(());
        }
        match result {
            Ok(()) => {
                // Immediately expose newly installed tools on PATH so dependent steps (e.g. npm
                // after node, gopls after go, smoke tests) and terminals find them right away.
                let _ = platform::prepend_to_session_path(&toolchain_bin_dirs());
                progress(InstallProgress::Step {
                    item_id: item.id.clone(),
                    tool: item.tool.clone(),
                    stage: "done".to_owned(),
                    percent: 100,
                    detail: format!("Installed {} to {}", item.tool, item.install_dir),
                });
                installed.push(item.id.clone());
                if !languages_touched.contains(&item.language) {
                    languages_touched.push(item.language.clone());
                }
            }
            Err(err) => {
                progress(InstallProgress::Step {
                    item_id: item.id.clone(),
                    tool: item.tool.clone(),
                    stage: "failed".to_owned(),
                    percent: 100,
                    detail: err.message.clone(),
                });
                failed.push(format!("{}: {}", item.tool, err.message));
            }
        }
    }

    // Persist all installed toolchain bin directories directly to the user's OS PATH.
    if !installed.is_empty() && !cancel.load(Ordering::Relaxed) {
        let _ = register_toolchain_paths();
    }

    // Smoke-test every language we installed tools for so the user knows it actually compiles/runs!
    for lang in languages_touched {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let (passed, output) = run_smoke_test(&lang);
        progress(InstallProgress::SmokeTest {
            language: lang,
            passed,
            output,
        });
    }

    progress(InstallProgress::Completed {
        installed,
        failed,
        cancelled: cancel.load(Ordering::Relaxed),
    });
    Ok(())
}

fn item_already_satisfied(item: &InstallItem) -> bool {
    let names: &[&str] = match item.id.as_str() {
        "c-lsp" => &["clangd"],
        "c-fmt" => &["clang-format"],
        "go-fmt" => &["gofmt"],
        "csharp-fmt" => &["dotnet"],
        "rust-lsp" => &["rust-analyzer"],
        "rust-fmt" => &["rustfmt"],
        _ => return false,
    };
    names
        .iter()
        .any(|name| resolve_tool_program(name).is_some())
}

fn toolchain_command_env() -> HashMap<String, String> {
    let base = toolchains_dir();
    let mut env = HashMap::new();
    let go_bin = base.join("go").join("bin");
    let py_bin = base.join("python").join("bin");
    let _ = fs::create_dir_all(&go_bin);
    let _ = fs::create_dir_all(&py_bin);
    env.insert("GOBIN".to_owned(), go_bin.to_string_lossy().into_owned());
    env.insert(
        "UV_PYTHON_BIN_DIR".to_owned(),
        py_bin.to_string_lossy().into_owned(),
    );
    env.insert(
        "UV_TOOL_BIN_DIR".to_owned(),
        py_bin.to_string_lossy().into_owned(),
    );
    env
}

fn bootstrap_uv(cancel: &Arc<AtomicBool>, progress: &impl Fn(InstallProgress)) -> Result<PathBuf> {
    if let Some(found) = resolve_tool_program("uv") {
        return Ok(found);
    }
    let (target, format) = platform::uv_archive_target();
    let url =
        format!("https://github.com/astral-sh/uv/releases/latest/download/uv-{target}.{format}");
    let install_dir = toolchains_dir().join("uv");
    let item = InstallItem {
        id: "uv-bootstrap".to_owned(),
        language: "python".to_owned(),
        role: "compiler".to_owned(),
        tool: "uv".to_owned(),
        version: "latest".to_owned(),
        source_label: "Official Astral uv release".to_owned(),
        source_url: url.clone(),
        estimated_size_mb: 15,
        install_dir: install_dir.to_string_lossy().into_owned(),
        requires_admin: false,
        strategy: InstallStrategy::Archive {
            url,
            sha256: None,
            format: format.to_owned(),
            // Windows zip has uv.exe at root; Unix tar.gz has uv-<target>/uv
            strip_components: if platform::IS_WINDOWS { 0 } else { 1 },
        },
    };
    run_install_item(&item, cancel, progress)?;
    let _ = platform::prepend_to_session_path(&toolchain_bin_dirs());
    resolve_tool_program("uv").ok_or_else(|| {
        Error::new(
            ErrorCode::NotFound,
            "Bootstrapped uv, but could not locate uv executable in ~/.marrow/toolchains/uv",
        )
    })
}

fn bootstrap_rustup(
    channel: &str,
    cancel: &Arc<AtomicBool>,
    progress: &impl Fn(InstallProgress),
) -> Result<PathBuf> {
    if let Some(found) = resolve_tool_program("rustup") {
        return Ok(found);
    }
    let url = platform::rustup_init_url();
    let staging = toolchains_dir().join(".staging-rustup-init");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging)?;
    let installer_name = if platform::IS_WINDOWS {
        "rustup-init.exe"
    } else {
        "rustup-init"
    };
    let installer_path = staging.join(installer_name);
    progress(InstallProgress::Step {
        item_id: "rust-compiler".to_owned(),
        tool: "rustup-init".to_owned(),
        stage: "downloading".to_owned(),
        percent: 30,
        detail: format!("Downloading rustup-init from {url}"),
    });
    if let Err(err) = download_file(url, &installer_path) {
        let _ = fs::remove_dir_all(&staging);
        return Err(err);
    }
    if cancel.load(Ordering::Relaxed) {
        let _ = fs::remove_dir_all(&staging);
        return Err(Error::unknown("Cancelled"));
    }
    progress(InstallProgress::Step {
        item_id: "rust-compiler".to_owned(),
        tool: "rustup-init".to_owned(),
        stage: "verifying".to_owned(),
        percent: 45,
        detail: "Verifying rustup-init SHA-256 checksum".to_owned(),
    });
    let bytes = fs::read(&installer_path)?;
    let Some(expected) = fetch_official_sha256(url) else {
        let _ = fs::remove_dir_all(&staging);
        return Err(Error::new(
            ErrorCode::NoPermissions,
            format!("Could not verify SHA-256 checksum for rustup-init ({url})"),
        ));
    };
    verify_sha256(&bytes, &expected).inspect_err(|_| {
        let _ = fs::remove_dir_all(&staging);
    })?;
    progress(InstallProgress::Step {
        item_id: "rust-compiler".to_owned(),
        tool: "rustup-init".to_owned(),
        stage: "installing".to_owned(),
        percent: 60,
        detail: format!("Installing Rust ({channel}) via rustup-init"),
    });
    let _ = platform::set_executable(&installer_path, true);
    let out = process::run(&process::Run {
        program: installer_path.to_string_lossy().into_owned(),
        args: vec![
            "-y".to_owned(),
            "--no-modify-path".to_owned(),
            "--default-toolchain".to_owned(),
            channel.to_owned(),
        ],
        cwd: platform::home(),
        env: HashMap::new(),
        input: None,
    });
    let _ = fs::remove_dir_all(&staging);
    let out = out?;
    if out.code != Some(0) {
        return Err(Error::unknown(format!(
            "rustup-init failed with {:?}: {}",
            out.code,
            out.stderr.trim()
        )));
    }
    let _ = platform::prepend_to_session_path(&toolchain_bin_dirs());
    resolve_tool_program("rustup").ok_or_else(|| {
        Error::new(
            ErrorCode::NotFound,
            "rustup-init succeeded, but rustup was not found in ~/.cargo/bin",
        )
    })
}

fn run_install_item(
    item: &InstallItem,
    cancel: &Arc<AtomicBool>,
    progress: &impl Fn(InstallProgress),
) -> Result<()> {
    if item_already_satisfied(item) {
        return Ok(());
    }
    match &item.strategy {
        InstallStrategy::ManualNote { command } => Err(Error::new(
            ErrorCode::Unknown,
            format!("Run `{command}` to complete installation on this OS"),
        )),
        InstallStrategy::Command { program, args } => {
            let resolved = match resolve_tool_program(program) {
                Some(found) => found,
                None if program == "uv" => bootstrap_uv(cancel, progress)?,
                None if program == "rustup" => {
                    let channel = args
                        .get(2)
                        .filter(|_| args.first().map(String::as_str) == Some("toolchain"))
                        .map(String::as_str)
                        .unwrap_or("stable");
                    bootstrap_rustup(channel, cancel, progress)?
                }
                None => {
                    return Err(Error::new(
                        ErrorCode::NotFound,
                        format!("Required installer `{program}` was not found on PATH"),
                    ));
                }
            };
            progress(InstallProgress::Step {
                item_id: item.id.clone(),
                tool: item.tool.clone(),
                stage: "installing".to_owned(),
                percent: 50,
                detail: format!("Running {} {}", program, args.join(" ")),
            });
            let out = process::run(&process::Run {
                program: resolved.to_string_lossy().into_owned(),
                args: args.clone(),
                cwd: platform::home(),
                env: toolchain_command_env(),
                input: None,
            })?;
            if cancel.load(Ordering::Relaxed) {
                return Err(Error::unknown("Cancelled"));
            }
            if out.code != Some(0) {
                return Err(Error::new(
                    ErrorCode::Unknown,
                    format!(
                        "{} exited with {:?}: {}",
                        program,
                        out.code,
                        out.stderr.trim()
                    ),
                ));
            }
            Ok(())
        }
        InstallStrategy::Archive {
            url,
            sha256,
            format,
            strip_components,
        } => {
            if !url.starts_with("https://") {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    "Toolchain downloads must use HTTPS",
                ));
            }
            let base_dir = toolchains_dir();
            let install_dir = PathBuf::from(&item.install_dir);
            if install_dir
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
                || !install_dir.starts_with(&base_dir)
            {
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    "Toolchain install directory must stay inside ~/.marrow/toolchains",
                ));
            }
            let staging = install_dir
                .parent()
                .unwrap_or(&base_dir)
                .join(format!(".staging-{}", item.id));
            let _ = fs::remove_dir_all(&staging);
            fs::create_dir_all(&staging)?;

            let (download_url, resolved_sha) = resolve_archive_source(url, sha256.as_deref())?;
            let archive_path = staging.join(format!("download.{format}"));
            let download_res = download_file(&download_url, &archive_path);
            if let Err(err) = download_res {
                let _ = fs::remove_dir_all(&staging);
                return Err(err);
            }
            if cancel.load(Ordering::Relaxed) {
                let _ = fs::remove_dir_all(&staging);
                return Err(Error::unknown("Cancelled"));
            }

            let bytes = fs::read(&archive_path)?;
            let expected_sha = resolved_sha.or_else(|| fetch_official_sha256(&download_url));
            let Some(expected) = expected_sha.as_deref() else {
                let _ = fs::remove_dir_all(&staging);
                return Err(Error::new(
                    ErrorCode::NoPermissions,
                    format!(
                        "Could not verify SHA-256 checksum for downloaded archive ({download_url})"
                    ),
                ));
            };
            progress(InstallProgress::Step {
                item_id: item.id.clone(),
                tool: item.tool.clone(),
                stage: "verifying".to_owned(),
                percent: 60,
                detail: "Verifying SHA-256 checksum".to_owned(),
            });
            verify_sha256(&bytes, expected).inspect_err(|_| {
                let _ = fs::remove_dir_all(&staging);
            })?;

            progress(InstallProgress::Step {
                item_id: item.id.clone(),
                tool: item.tool.clone(),
                stage: "extracting".to_owned(),
                percent: 80,
                detail: format!("Extracting to {}", install_dir.display()),
            });
            let extract_dir = staging.join("extracted");
            fs::create_dir_all(&extract_dir)?;
            let extract_res = match format.as_str() {
                "tar.gz" => extract_tar_gz_safe(&bytes, &extract_dir, *strip_components),
                "zip" => extract_zip_safe(&bytes, &extract_dir, *strip_components),
                other => Err(Error::unknown(format!(
                    "Unsupported archive format: {other}"
                ))),
            };
            if let Err(err) = extract_res {
                let _ = fs::remove_dir_all(&staging);
                return Err(err);
            }

            if let Some(parent) = install_dir.parent() {
                fs::create_dir_all(parent)?;
            }
            if install_dir.exists() {
                let _ = fs::remove_dir_all(&install_dir);
            }
            fs::rename(&extract_dir, &install_dir)?;
            let _ = fs::remove_dir_all(&staging);
            Ok(())
        }
    }
}

fn http_get_bytes(url: &str) -> Result<Vec<u8>> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let client = reqwest::Client::builder()
            .user_agent("marrow-toolchain-installer")
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|err| Error::unknown(format!("HTTP client error: {err}")))?;
        let response = client
            .get(url)
            .send()
            .await
            .map_err(|err| Error::unknown(format!("Download from {url} failed: {err}")))?;
        if !response.status().is_success() {
            return Err(Error::unknown(format!(
                "Download from {url} failed with HTTP {}",
                response.status()
            )));
        }
        response
            .bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|err| Error::unknown(format!("Reading response from {url} failed: {err}")))
    })
}

fn http_get_text(url: &str) -> Option<String> {
    http_get_bytes(url)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
}

/// Resolves dynamic official API URLs (such as Adoptium Temurin) into the exact archive URL and
/// its official SHA-256 digest so download and checksum always match the same artifact.
fn resolve_archive_source(url: &str, preset_sha: Option<&str>) -> Result<(String, Option<String>)> {
    if let Some(sha) = preset_sha.filter(|s| is_valid_sha256_hex(s)) {
        return Ok((url.to_owned(), Some(sha.trim().to_ascii_lowercase())));
    }
    if url.starts_with("https://api.adoptium.net/v3/assets/latest/") {
        let text = http_get_text(url).ok_or_else(|| {
            Error::unknown(format!(
                "Failed to query Adoptium release metadata at {url}"
            ))
        })?;
        return parse_adoptium_asset(&text).ok_or_else(|| {
            Error::new(
                ErrorCode::NoPermissions,
                "Could not find official Adoptium package URL and SHA-256 checksum",
            )
        });
    }
    Ok((url.to_owned(), None))
}

fn parse_adoptium_asset(json_text: &str) -> Option<(String, Option<String>)> {
    let value: serde_json::Value = serde_json::from_str(json_text).ok()?;
    let entries = value.as_array()?;
    for entry in entries {
        let pkg = entry.get("binary")?.get("package")?;
        let link = pkg.get("link")?.as_str()?;
        let checksum = pkg.get("checksum")?.as_str()?;
        if link.starts_with("https://") && is_valid_sha256_hex(checksum) {
            return Some((link.to_owned(), Some(checksum.to_ascii_lowercase())));
        }
    }
    None
}

fn parse_go_dl_json(json_text: &str, filename: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json_text).ok()?;
    for release in value.as_array()? {
        if let Some(files) = release.get("files").and_then(|f| f.as_array()) {
            for file in files {
                if file.get("filename").and_then(|f| f.as_str()) == Some(filename)
                    && let Some(sum) = file.get("sha256").and_then(|s| s.as_str())
                    && is_valid_sha256_hex(sum)
                {
                    return Some(sum.to_ascii_lowercase());
                }
            }
        }
    }
    None
}

/// Fetches the official published SHA-256 digest for known vendor release URLs.
fn fetch_official_sha256(url: &str) -> Option<String> {
    let (base, file) = url.rsplit_once('/')?;
    if url.starts_with("https://nodejs.org/dist/") {
        let text = http_get_text(&format!("{base}/SHASUMS256.txt"))?;
        return parse_sha256_text(&text, Some(file));
    }
    if url.starts_with("https://go.dev/dl/") {
        if let Some(text) = http_get_text(&format!("{url}.sha256"))
            && let Some(sum) = parse_sha256_text(&text, Some(file))
        {
            return Some(sum);
        }
        let json = http_get_text("https://go.dev/dl/?mode=json&include=all")?;
        return parse_go_dl_json(&json, file);
    }
    // Standard sidecar checksum files (Astral uv on GitHub, Eclipse JDT LS, etc.)
    for suffix in [".sha256", ".sha256sum", ".sha256.txt"] {
        if let Some(text) = http_get_text(&format!("{url}{suffix}"))
            && let Some(sum) = parse_sha256_text(&text, Some(file))
        {
            return Some(sum);
        }
    }
    None
}

fn strip_path_components(path: &str, strip: usize) -> String {
    path.split('/')
        .filter(|s| !s.is_empty())
        .skip(strip)
        .collect::<Vec<_>>()
        .join("/")
}

fn download_file(url: &str, dest: &Path) -> Result<()> {
    let bytes = http_get_bytes(url)?;
    fs::write(dest, bytes)?;
    Ok(())
}

/// Compiles or runs a tiny hello-world snippet in a temporary folder to prove the toolchain works.
pub fn run_smoke_test(language: &str) -> (bool, String) {
    let Ok(temp) = tempfile::tempdir() else {
        return (
            false,
            "Could not create temporary directory for smoke test".to_owned(),
        );
    };
    let cwd = temp.path().to_path_buf();
    let run_cmd = |program: &str, args: &[&str]| -> (bool, String) {
        let Some(bin) = resolve_tool_program(program) else {
            return (
                false,
                format!("{program} not found on PATH or in ~/.marrow/toolchains"),
            );
        };
        match process::run(&process::Run {
            program: bin.to_string_lossy().into_owned(),
            args: args.iter().map(|s| (*s).to_owned()).collect(),
            cwd: cwd.clone(),
            env: HashMap::new(),
            input: None,
        }) {
            Ok(out) if out.code == Some(0) => {
                let text = format!("{}{}", out.stdout.trim(), out.stderr.trim());
                (
                    true,
                    if text.is_empty() {
                        "OK".to_owned()
                    } else {
                        text
                    },
                )
            }
            Ok(out) => (
                false,
                format!("Exited with {:?}: {}", out.code, out.stderr.trim()),
            ),
            Err(err) => (false, err.message),
        }
    };

    match language {
        "typescript" | "javascript" => run_cmd("node", &["-e", "console.log('marrow-ok')"]),
        "python" => {
            let first = run_cmd("python3", &["-c", "print('marrow-ok')"]);
            if first.0 {
                first
            } else {
                run_cmd("python", &["-c", "print('marrow-ok')"])
            }
        }
        "rust" => {
            let src = cwd.join("smoke.rs");
            if fs::write(&src, "fn main() { println!(\"marrow-ok\"); }\n").is_err() {
                return (false, "Failed to write smoke.rs".to_owned());
            }
            let out_bin = cwd.join(platform::exe_name("smoke"));
            let compiled = run_cmd(
                "rustc",
                &[&src.to_string_lossy(), "-o", &out_bin.to_string_lossy()],
            );
            if !compiled.0 {
                return compiled;
            }
            run_cmd(&out_bin.to_string_lossy(), &[])
        }
        "go" => {
            let src = cwd.join("main.go");
            let _ = fs::write(
                &src,
                "package main\nfunc main() { println(\"marrow-ok\") }\n",
            );
            run_cmd("go", &["run", &src.to_string_lossy()])
        }
        "c" => {
            let src = cwd.join("smoke.c");
            let _ = fs::write(&src, "int main(void) { return 0; }\n");
            let out_bin = cwd.join(platform::exe_name("smoke"));
            let res = run_cmd(
                "clang",
                &[&src.to_string_lossy(), "-o", &out_bin.to_string_lossy()],
            );
            if res.0 {
                res
            } else {
                run_cmd(
                    "gcc",
                    &[&src.to_string_lossy(), "-o", &out_bin.to_string_lossy()],
                )
            }
        }
        "java" => {
            let src = cwd.join("Main.java");
            let _ = fs::write(
                &src,
                "public class Main { public static void main(String[] a) { System.out.println(\"marrow-ok\"); } }\n",
            );
            let compiled = run_cmd("javac", &[&src.to_string_lossy()]);
            if !compiled.0 {
                return compiled;
            }
            run_cmd("java", &["-cp", &cwd.to_string_lossy(), "Main"])
        }
        "csharp" => run_cmd("dotnet", &["--version"]),
        _ => (true, "No smoke test defined".to_owned()),
    }
}

/// Declarative descriptor for a supported language ecosystem. Adding a new language means adding
/// one entry to [`all_language_specs`].
struct LanguageSpec {
    id: &'static str,
    name: &'static str,
    markers: &'static [&'static str],
    ext_markers: &'static [&'static str],
    compiler_names: &'static [&'static str],
    compiler_version_arg: &'static str,
    lsp_names: &'static [&'static str],
    formatter_names: &'static [&'static str],
    parse_version: fn(&Path) -> (Option<String>, Option<String>),
    plan_compiler: fn(Option<&str>, &Path) -> InstallItem,
    plan_lsp: fn(&Path) -> InstallItem,
    plan_formatter: fn(&Path) -> InstallItem,
}

fn all_language_specs() -> &'static [LanguageSpec] {
    &[
        LanguageSpec {
            id: "typescript",
            name: "JavaScript / TypeScript",
            markers: &["package.json", "tsconfig.json", "jsconfig.json"],
            ext_markers: &[],
            compiler_names: &["node"],
            compiler_version_arg: "--version",
            lsp_names: &["tsc", "typescript-language-server"],
            formatter_names: &["oxfmt", "prettier"],
            parse_version: parse_node_version,
            plan_compiler: plan_node_compiler,
            plan_lsp: |dir| InstallItem {
                id: "ts-lsp".to_owned(),
                language: "typescript".to_owned(),
                role: "languageServer".to_owned(),
                tool: "typescript-language-server".to_owned(),
                version: "latest".to_owned(),
                source_label: "npm registry (official)".to_owned(),
                source_url: "https://registry.npmjs.org/typescript-language-server".to_owned(),
                estimated_size_mb: 15,
                install_dir: dir.join("node").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "npm".to_owned(),
                    args: vec![
                        "install".to_owned(),
                        "--prefix".to_owned(),
                        dir.join("node").to_string_lossy().into_owned(),
                        "typescript".to_owned(),
                        "typescript-language-server".to_owned(),
                    ],
                },
            },
            plan_formatter: |dir| InstallItem {
                id: "ts-fmt".to_owned(),
                language: "typescript".to_owned(),
                role: "formatter".to_owned(),
                tool: "prettier".to_owned(),
                version: "latest".to_owned(),
                source_label: "npm registry (official)".to_owned(),
                source_url: "https://registry.npmjs.org/prettier".to_owned(),
                estimated_size_mb: 8,
                install_dir: dir.join("node").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "npm".to_owned(),
                    args: vec![
                        "install".to_owned(),
                        "--prefix".to_owned(),
                        dir.join("node").to_string_lossy().into_owned(),
                        "prettier".to_owned(),
                    ],
                },
            },
        },
        LanguageSpec {
            id: "python",
            name: "Python",
            markers: &[
                "pyproject.toml",
                "requirements.txt",
                "setup.py",
                ".python-version",
            ],
            ext_markers: &[],
            compiler_names: &["python3", "python"],
            compiler_version_arg: "--version",
            lsp_names: &["basedpyright-langserver", "pyright-langserver", "pylsp"],
            formatter_names: &["ruff", "black"],
            parse_version: parse_python_version,
            plan_compiler: |wanted, dir| {
                let ver = wanted.unwrap_or("3.12");
                InstallItem {
                    id: "python-compiler".to_owned(),
                    language: "python".to_owned(),
                    role: "compiler".to_owned(),
                    tool: "Python (via uv)".to_owned(),
                    version: ver.to_owned(),
                    source_label: "Astral uv / python-build-standalone".to_owned(),
                    source_url: "https://astral.sh/uv".to_owned(),
                    estimated_size_mb: 45,
                    install_dir: dir.join("python").to_string_lossy().into_owned(),
                    requires_admin: false,
                    strategy: InstallStrategy::Command {
                        program: "uv".to_owned(),
                        args: vec!["python".to_owned(), "install".to_owned(), ver.to_owned()],
                    },
                }
            },
            plan_lsp: |dir| InstallItem {
                id: "python-lsp".to_owned(),
                language: "python".to_owned(),
                role: "languageServer".to_owned(),
                tool: "basedpyright".to_owned(),
                version: "latest".to_owned(),
                source_label: "PyPI via uv".to_owned(),
                source_url: "https://pypi.org/project/basedpyright/".to_owned(),
                estimated_size_mb: 18,
                install_dir: dir.join("python").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "uv".to_owned(),
                    args: vec![
                        "tool".to_owned(),
                        "install".to_owned(),
                        "basedpyright".to_owned(),
                    ],
                },
            },
            plan_formatter: |dir| InstallItem {
                id: "python-fmt".to_owned(),
                language: "python".to_owned(),
                role: "formatter".to_owned(),
                tool: "ruff".to_owned(),
                version: "latest".to_owned(),
                source_label: "PyPI via uv".to_owned(),
                source_url: "https://pypi.org/project/ruff/".to_owned(),
                estimated_size_mb: 12,
                install_dir: dir.join("python").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "uv".to_owned(),
                    args: vec!["tool".to_owned(), "install".to_owned(), "ruff".to_owned()],
                },
            },
        },
        LanguageSpec {
            id: "rust",
            name: "Rust",
            markers: &["Cargo.toml", "rust-toolchain.toml", "rust-toolchain"],
            ext_markers: &[],
            compiler_names: &["rustc"],
            compiler_version_arg: "--version",
            lsp_names: &["rust-analyzer"],
            formatter_names: &["rustfmt"],
            parse_version: parse_rust_version,
            plan_compiler: |wanted, _dir| {
                let channel = wanted.unwrap_or("stable");
                InstallItem {
                    id: "rust-compiler".to_owned(),
                    language: "rust".to_owned(),
                    role: "compiler".to_owned(),
                    tool: "rustup + rustc".to_owned(),
                    version: channel.to_owned(),
                    source_label: "Official rustup (rust-lang.org)".to_owned(),
                    source_url: "https://rustup.rs".to_owned(),
                    estimated_size_mb: 240,
                    install_dir: platform::home()
                        .join(".rustup")
                        .to_string_lossy()
                        .into_owned(),
                    requires_admin: false,
                    strategy: InstallStrategy::Command {
                        program: "rustup".to_owned(),
                        args: vec![
                            "toolchain".to_owned(),
                            "install".to_owned(),
                            channel.to_owned(),
                        ],
                    },
                }
            },
            plan_lsp: |_dir| InstallItem {
                id: "rust-lsp".to_owned(),
                language: "rust".to_owned(),
                role: "languageServer".to_owned(),
                tool: "rust-analyzer".to_owned(),
                version: "matching toolchain".to_owned(),
                source_label: "Official rustup component".to_owned(),
                source_url: "https://rust-analyzer.github.io".to_owned(),
                estimated_size_mb: 35,
                install_dir: platform::home()
                    .join(".rustup")
                    .to_string_lossy()
                    .into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "rustup".to_owned(),
                    args: vec![
                        "component".to_owned(),
                        "add".to_owned(),
                        "rust-analyzer".to_owned(),
                    ],
                },
            },
            plan_formatter: |_dir| InstallItem {
                id: "rust-fmt".to_owned(),
                language: "rust".to_owned(),
                role: "formatter".to_owned(),
                tool: "rustfmt".to_owned(),
                version: "matching toolchain".to_owned(),
                source_label: "Official rustup component".to_owned(),
                source_url: "https://github.com/rust-lang/rustfmt".to_owned(),
                estimated_size_mb: 8,
                install_dir: platform::home()
                    .join(".rustup")
                    .to_string_lossy()
                    .into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "rustup".to_owned(),
                    args: vec![
                        "component".to_owned(),
                        "add".to_owned(),
                        "rustfmt".to_owned(),
                    ],
                },
            },
        },
        LanguageSpec {
            id: "go",
            name: "Go",
            markers: &["go.mod", "go.work"],
            ext_markers: &[],
            compiler_names: &["go"],
            compiler_version_arg: "version",
            lsp_names: &["gopls"],
            formatter_names: &["gofmt"],
            parse_version: parse_go_version,
            plan_compiler: plan_go_compiler,
            plan_lsp: |dir| InstallItem {
                id: "go-lsp".to_owned(),
                language: "go".to_owned(),
                role: "languageServer".to_owned(),
                tool: "gopls".to_owned(),
                version: "latest".to_owned(),
                source_label: "Official Go proxy (golang.org/x/tools/gopls)".to_owned(),
                source_url: "https://pkg.go.dev/golang.org/x/tools/gopls".to_owned(),
                estimated_size_mb: 25,
                install_dir: dir.join("go").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "go".to_owned(),
                    args: vec![
                        "install".to_owned(),
                        "golang.org/x/tools/gopls@latest".to_owned(),
                    ],
                },
            },
            plan_formatter: |dir| InstallItem {
                id: "go-fmt".to_owned(),
                language: "go".to_owned(),
                role: "formatter".to_owned(),
                tool: "gofmt".to_owned(),
                version: "included with Go".to_owned(),
                source_label: "Official Go distribution".to_owned(),
                source_url: "https://go.dev/dl/".to_owned(),
                estimated_size_mb: 0,
                install_dir: dir.join("go").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "go".to_owned(),
                    args: vec!["version".to_owned()],
                },
            },
        },
        LanguageSpec {
            id: "c",
            name: "C / C++",
            markers: &[
                "CMakeLists.txt",
                "Makefile",
                "compile_commands.json",
                ".clangd",
                "meson.build",
            ],
            ext_markers: &["c", "cpp", "cc", "cxx"],
            compiler_names: &["clang", "gcc", "cl"],
            compiler_version_arg: "--version",
            lsp_names: &["clangd"],
            formatter_names: &["clang-format"],
            parse_version: |_| (None, None),
            plan_compiler: |_wanted, dir| {
                let (source_label, strategy) = if platform::IS_WINDOWS {
                    (
                        "Official LLVM (winget user scope)",
                        InstallStrategy::Command {
                            program: "winget".to_owned(),
                            args: vec![
                                "install".to_owned(),
                                "--id".to_owned(),
                                "LLVM.LLVM".to_owned(),
                                "--scope".to_owned(),
                                "user".to_owned(),
                                "--accept-package-agreements".to_owned(),
                                "--accept-source-agreements".to_owned(),
                            ],
                        },
                    )
                } else if platform::IS_MACOS {
                    (
                        "Apple Xcode Command Line Tools",
                        InstallStrategy::ManualNote {
                            command: "xcode-select --install".to_owned(),
                        },
                    )
                } else {
                    (
                        "System LLVM / Clang",
                        InstallStrategy::ManualNote {
                            command: "sudo apt install clang clangd clang-format".to_owned(),
                        },
                    )
                };
                InstallItem {
                    id: "c-compiler".to_owned(),
                    language: "c".to_owned(),
                    role: "compiler".to_owned(),
                    tool: "LLVM / Clang".to_owned(),
                    version: "latest".to_owned(),
                    source_label: source_label.to_owned(),
                    source_url: "https://releases.llvm.org".to_owned(),
                    estimated_size_mb: 180,
                    install_dir: dir.join("llvm").to_string_lossy().into_owned(),
                    requires_admin: false,
                    strategy,
                }
            },
            plan_lsp: |dir| InstallItem {
                id: "c-lsp".to_owned(),
                language: "c".to_owned(),
                role: "languageServer".to_owned(),
                tool: "clangd".to_owned(),
                version: "latest".to_owned(),
                source_label: "Official LLVM / clangd".to_owned(),
                source_url: "https://clangd.llvm.org".to_owned(),
                estimated_size_mb: 40,
                install_dir: dir.join("llvm").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: if platform::IS_WINDOWS {
                    InstallStrategy::Command {
                        program: "winget".to_owned(),
                        args: vec![
                            "install".to_owned(),
                            "--id".to_owned(),
                            "LLVM.LLVM".to_owned(),
                            "--scope".to_owned(),
                            "user".to_owned(),
                            "--accept-package-agreements".to_owned(),
                            "--accept-source-agreements".to_owned(),
                            "--silent".to_owned(),
                        ],
                    }
                } else if platform::IS_MACOS && platform::find_program("brew").is_some() {
                    InstallStrategy::Command {
                        program: "brew".to_owned(),
                        args: vec!["install".to_owned(), "llvm".to_owned()],
                    }
                } else {
                    InstallStrategy::ManualNote {
                        command: if platform::IS_MACOS {
                            "brew install llvm".to_owned()
                        } else {
                            "sudo apt install clangd".to_owned()
                        },
                    }
                },
            },
            plan_formatter: |dir| InstallItem {
                id: "c-fmt".to_owned(),
                language: "c".to_owned(),
                role: "formatter".to_owned(),
                tool: "clang-format".to_owned(),
                version: "latest".to_owned(),
                source_label: "Official LLVM".to_owned(),
                source_url: "https://clang.llvm.org/docs/ClangFormat.html".to_owned(),
                estimated_size_mb: 10,
                install_dir: dir.join("llvm").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: if platform::IS_WINDOWS {
                    InstallStrategy::Command {
                        program: "winget".to_owned(),
                        args: vec![
                            "install".to_owned(),
                            "--id".to_owned(),
                            "LLVM.LLVM".to_owned(),
                            "--scope".to_owned(),
                            "user".to_owned(),
                            "--accept-package-agreements".to_owned(),
                            "--accept-source-agreements".to_owned(),
                            "--silent".to_owned(),
                        ],
                    }
                } else if platform::IS_MACOS && platform::find_program("brew").is_some() {
                    InstallStrategy::Command {
                        program: "brew".to_owned(),
                        args: vec!["install".to_owned(), "clang-format".to_owned()],
                    }
                } else {
                    InstallStrategy::ManualNote {
                        command: if platform::IS_MACOS {
                            "brew install clang-format".to_owned()
                        } else {
                            "sudo apt install clang-format".to_owned()
                        },
                    }
                },
            },
        },
        LanguageSpec {
            id: "java",
            name: "Java",
            markers: &[
                "pom.xml",
                "build.gradle",
                "build.gradle.kts",
                ".java-version",
            ],
            ext_markers: &[],
            compiler_names: &["javac"],
            compiler_version_arg: "-version",
            lsp_names: &["jdtls"],
            formatter_names: &["google-java-format"],
            parse_version: parse_java_version,
            plan_compiler: plan_java_compiler,
            plan_lsp: |dir| {
                InstallItem {
                id: "java-lsp".to_owned(),
                language: "java".to_owned(),
                role: "languageServer".to_owned(),
                tool: "Eclipse JDT LS".to_owned(),
                version: "latest".to_owned(),
                source_label: "Eclipse Foundation official download".to_owned(),
                source_url: "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz".to_owned(),
                estimated_size_mb: 65,
                install_dir: dir.join("jdtls").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Archive {
                    url: "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz".to_owned(),
                    sha256: None,
                    format: "tar.gz".to_owned(),
                    strip_components: 0,
                },
            }
            },
            plan_formatter: |dir| InstallItem {
                id: "java-fmt".to_owned(),
                language: "java".to_owned(),
                role: "formatter".to_owned(),
                tool: "google-java-format".to_owned(),
                version: "1.24.0".to_owned(),
                source_label: "GitHub Releases (google/google-java-format)".to_owned(),
                source_url: "https://github.com/google/google-java-format/releases".to_owned(),
                estimated_size_mb: 5,
                install_dir: dir.join("java-format").to_string_lossy().into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::ManualNote {
                    command:
                        "Download google-java-format JAR into ~/.marrow/toolchains/java-format"
                            .to_owned(),
                },
            },
        },
        LanguageSpec {
            id: "csharp",
            name: "C# / .NET",
            markers: &["global.json"],
            ext_markers: &["csproj", "sln"],
            compiler_names: &["dotnet"],
            compiler_version_arg: "--version",
            lsp_names: &["csharp-ls"],
            formatter_names: &["dotnet"],
            parse_version: parse_dotnet_version,
            plan_compiler: |wanted, dir| {
                let channel = wanted
                    .and_then(sanitize_version)
                    .unwrap_or_else(|| "9.0".to_owned());
                let install_dir = dir.join("dotnet").to_string_lossy().into_owned();
                let strategy = if platform::IS_WINDOWS {
                    let ps_dir = install_dir.replace('\'', "''");
                    InstallStrategy::Command {
                        program: "powershell".to_owned(),
                        args: vec![
                            "-NoProfile".to_owned(),
                            "-Command".to_owned(),
                            format!(
                                "& ([scriptblock]::Create((Invoke-WebRequest -UseBasicParsing https://dot.net/v1/dotnet-install.ps1))) -Channel '{channel}' -InstallDir '{ps_dir}'"
                            ),
                        ],
                    }
                } else {
                    InstallStrategy::Command {
                        program: "sh".to_owned(),
                        args: vec![
                            "-c".to_owned(),
                            "curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel \"$1\" --install-dir \"$2\"".to_owned(),
                            "_".to_owned(),
                            channel.clone(),
                            install_dir.clone(),
                        ],
                    }
                };
                InstallItem {
                    id: "csharp-compiler".to_owned(),
                    language: "csharp".to_owned(),
                    role: "compiler".to_owned(),
                    tool: ".NET SDK".to_owned(),
                    version: channel,
                    source_label: "Official Microsoft dotnet-install".to_owned(),
                    source_url: "https://dot.net/v1/".to_owned(),
                    estimated_size_mb: 210,
                    install_dir,
                    requires_admin: false,
                    strategy,
                }
            },
            plan_lsp: |_dir| InstallItem {
                id: "csharp-lsp".to_owned(),
                language: "csharp".to_owned(),
                role: "languageServer".to_owned(),
                tool: "csharp-ls".to_owned(),
                version: "latest".to_owned(),
                source_label: "NuGet (.NET global tool)".to_owned(),
                source_url: "https://www.nuget.org/packages/csharp-ls".to_owned(),
                estimated_size_mb: 20,
                install_dir: platform::home()
                    .join(".dotnet/tools")
                    .to_string_lossy()
                    .into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "dotnet".to_owned(),
                    args: vec![
                        "tool".to_owned(),
                        "install".to_owned(),
                        "--global".to_owned(),
                        "csharp-ls".to_owned(),
                    ],
                },
            },
            plan_formatter: |_dir| InstallItem {
                id: "csharp-fmt".to_owned(),
                language: "csharp".to_owned(),
                role: "formatter".to_owned(),
                tool: "dotnet format".to_owned(),
                version: "included with .NET SDK".to_owned(),
                source_label: "Official .NET SDK".to_owned(),
                source_url: "https://dot.net".to_owned(),
                estimated_size_mb: 0,
                install_dir: platform::home()
                    .join(".dotnet")
                    .to_string_lossy()
                    .into_owned(),
                requires_admin: false,
                strategy: InstallStrategy::Command {
                    program: "dotnet".to_owned(),
                    args: vec!["--version".to_owned()],
                },
            },
        },
    ]
}

fn plan_node_compiler(wanted: Option<&str>, dir: &Path) -> InstallItem {
    let ver = wanted.unwrap_or("22.14.0").trim_start_matches('v');
    let full = if ver.contains('.') {
        ver.to_owned()
    } else {
        format!("{ver}.0.0")
    };
    let (os_arch, format) = platform::node_archive_target();
    let url = format!("https://nodejs.org/dist/v{full}/node-v{full}-{os_arch}.{format}");
    InstallItem {
        id: "node-compiler".to_owned(),
        language: "typescript".to_owned(),
        role: "compiler".to_owned(),
        tool: "Node.js".to_owned(),
        version: full,
        source_label: "Official nodejs.org archive".to_owned(),
        source_url: url.clone(),
        estimated_size_mb: 32,
        install_dir: dir.join("node").to_string_lossy().into_owned(),
        requires_admin: false,
        strategy: InstallStrategy::Archive {
            url,
            sha256: None,
            format: format.to_owned(),
            strip_components: 1,
        },
    }
}

fn plan_go_compiler(wanted: Option<&str>, dir: &Path) -> InstallItem {
    let ver = wanted.unwrap_or("1.24.0");
    let full = if ver.matches('.').count() >= 2 {
        ver.to_owned()
    } else {
        format!("{ver}.0")
    };
    let (os_arch, format) = platform::go_archive_target();
    let url = format!("https://go.dev/dl/go{full}.{os_arch}.{format}");
    InstallItem {
        id: "go-compiler".to_owned(),
        language: "go".to_owned(),
        role: "compiler".to_owned(),
        tool: "Go".to_owned(),
        version: full,
        source_label: "Official go.dev download".to_owned(),
        source_url: url.clone(),
        estimated_size_mb: 72,
        install_dir: dir.join("go").to_string_lossy().into_owned(),
        requires_admin: false,
        strategy: InstallStrategy::Archive {
            url,
            sha256: None,
            format: format.to_owned(),
            strip_components: 1,
        },
    }
}

fn plan_java_compiler(wanted: Option<&str>, dir: &Path) -> InstallItem {
    let feature = wanted
        .and_then(|v| v.split('.').next())
        .filter(|s| s.chars().all(|c| c.is_ascii_digit()) && !s.is_empty())
        .unwrap_or("21");
    let (os, arch, format) = platform::java_archive_target();
    let url = format!(
        "https://api.adoptium.net/v3/assets/latest/{feature}/hotspot?os={os}&architecture={arch}&image_type=jdk&vendor=eclipse"
    );
    InstallItem {
        id: "java-compiler".to_owned(),
        language: "java".to_owned(),
        role: "compiler".to_owned(),
        tool: "Eclipse Temurin JDK".to_owned(),
        version: feature.to_owned(),
        source_label: "Official Adoptium Temurin API".to_owned(),
        source_url: url.clone(),
        estimated_size_mb: 195,
        install_dir: dir.join("java").to_string_lossy().into_owned(),
        requires_admin: false,
        strategy: InstallStrategy::Archive {
            url,
            sha256: None,
            format: format.to_owned(),
            strip_components: 1,
        },
    }
}

fn find_marker(root: &Path, markers: &[&str], ext_markers: &[&str]) -> Option<String> {
    for marker in markers {
        if root.join(marker).exists() {
            return Some((*marker).to_owned());
        }
    }
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if path.is_file()
                && let Some(ext) = path.extension().and_then(|e| e.to_str())
                && ext_markers.iter().any(|m| ext.eq_ignore_ascii_case(m))
            {
                return Some(name);
            }
            // Also check one level deep (e.g. `app/package.json` in monorepos like Marrow itself!)
            if path.is_dir() && !name.starts_with('.') && name != "node_modules" && name != "target"
            {
                for marker in markers {
                    if path.join(marker).exists() {
                        return Some(format!("{name}/{marker}"));
                    }
                }
            }
        }
    }
    None
}

fn resolve_tool_program(name: &str) -> Option<PathBuf> {
    if let Some(found) = platform::find_program(name) {
        return Some(found);
    }
    for dir in toolchain_bin_dirs() {
        let candidate = dir.join(name);
        if let Some(found) = platform::find_program(&candidate.to_string_lossy()) {
            return Some(found);
        }
    }
    None
}

fn probe_tool(role: &str, names: &[&str], version_arg: &str) -> ToolStatus {
    for name in names {
        if let Some(path) = resolve_tool_program(name) {
            let out = process::run(&process::Run {
                program: path.to_string_lossy().into_owned(),
                args: vec![version_arg.to_owned()],
                cwd: platform::home(),
                env: HashMap::new(),
                input: None,
            })
            .ok();
            let raw = out
                .as_ref()
                .map(|o| {
                    if !o.stdout.trim().is_empty() {
                        o.stdout.trim().to_owned()
                    } else {
                        o.stderr.trim().to_owned()
                    }
                })
                .unwrap_or_default();
            let version = extract_semver(&raw).or_else(|| (!raw.is_empty()).then_some(raw));
            return ToolStatus {
                role: role.to_owned(),
                name: (*name).to_owned(),
                installed: true,
                installed_version: version,
                installed_path: Some(path.to_string_lossy().into_owned()),
            };
        }
    }
    ToolStatus {
        role: role.to_owned(),
        name: names.first().copied().unwrap_or("unknown").to_owned(),
        installed: false,
        installed_version: None,
        installed_path: None,
    }
}

fn extract_semver(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i].is_ascii_digit() {
            let mut j = i;
            let mut dots = 0;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                if bytes[j] == b'.' {
                    dots += 1;
                }
                j += 1;
            }
            if dots >= 1 {
                let candidate = text[i..j].trim_end_matches('.');
                if candidate.contains('.') {
                    return Some(candidate.to_owned());
                }
            }
        }
    }
    None
}

/// Accepts only safe version tokens from untrusted project files (no shell/URL metacharacters).
pub fn sanitize_version(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('v');
    if trimmed.is_empty()
        || trimmed.len() > 32
        || trimmed.contains("..")
        || !trimmed.bytes().next().is_some_and(|b| b.is_ascii_digit())
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'+'))
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn sanitize_rust_channel(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 32
        || trimmed.starts_with('-')
        || trimmed.contains("..")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn parse_node_version(root: &Path) -> (Option<String>, Option<String>) {
    for file in [".nvmrc", ".node-version"] {
        if let Ok(text) = fs::read_to_string(root.join(file))
            && let Some(ver) = sanitize_version(&text)
        {
            return (Some(ver), Some(file.to_owned()));
        }
    }
    if let Ok(text) = fs::read_to_string(root.join("package.json"))
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
        && let Some(node) = val
            .get("engines")
            .and_then(|e| e.get("node"))
            .and_then(|v| v.as_str())
        && let Some(ver) = extract_semver(node).or_else(|| sanitize_version(node))
    {
        return (Some(ver), Some("package.json".to_owned()));
    }
    (None, None)
}

fn parse_python_version(root: &Path) -> (Option<String>, Option<String>) {
    if let Ok(text) = fs::read_to_string(root.join(".python-version"))
        && let Some(ver) = sanitize_version(&text)
    {
        return (Some(ver), Some(".python-version".to_owned()));
    }
    if let Ok(text) = fs::read_to_string(root.join("pyproject.toml")) {
        for line in text.lines() {
            if line.trim_start().starts_with("requires-python")
                && let Some(ver) = extract_semver(line)
            {
                return (Some(ver), Some("pyproject.toml".to_owned()));
            }
        }
    }
    (None, None)
}

fn parse_rust_version(root: &Path) -> (Option<String>, Option<String>) {
    if let Ok(text) = fs::read_to_string(root.join("rust-toolchain.toml")) {
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("channel")
                && let Some((_, val)) = rest.split_once('=')
            {
                let raw = val.trim().trim_matches('"').trim_matches('\'');
                if let Some(v) = sanitize_rust_channel(raw) {
                    return (Some(v), Some("rust-toolchain.toml".to_owned()));
                }
            }
        }
    }
    if let Ok(text) = fs::read_to_string(root.join("Cargo.toml")) {
        for line in text.lines() {
            if line.trim_start().starts_with("rust-version")
                && let Some(ver) = extract_semver(line)
            {
                return (Some(ver), Some("Cargo.toml".to_owned()));
            }
        }
    }
    (None, None)
}

fn parse_go_version(root: &Path) -> (Option<String>, Option<String>) {
    if let Ok(text) = fs::read_to_string(root.join("go.mod")) {
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("go ")
                && let Some(ver) = sanitize_version(rest)
            {
                return (Some(ver), Some("go.mod".to_owned()));
            }
        }
    }
    (None, None)
}

fn parse_java_version(root: &Path) -> (Option<String>, Option<String>) {
    if let Ok(text) = fs::read_to_string(root.join(".java-version"))
        && let Some(ver) = sanitize_version(&text)
    {
        return (Some(ver), Some(".java-version".to_owned()));
    }
    if let Ok(text) = fs::read_to_string(root.join("pom.xml")) {
        for tag in [
            "maven.compiler.release",
            "java.version",
            "maven.compiler.source",
        ] {
            let open = format!("<{tag}>");
            let close = format!("</{tag}>");
            if let Some(start) = text.find(&open)
                && let Some(end) = text[start + open.len()..].find(&close)
            {
                let raw = text[start + open.len()..start + open.len() + end].trim();
                if let Some(v) = sanitize_version(raw) {
                    return (Some(v), Some("pom.xml".to_owned()));
                }
            }
        }
    }
    (None, None)
}

fn parse_dotnet_version(root: &Path) -> (Option<String>, Option<String>) {
    if let Ok(text) = fs::read_to_string(root.join("global.json"))
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(&text)
        && let Some(ver) = val
            .get("sdk")
            .and_then(|s| s.get("version"))
            .and_then(|v| v.as_str())
            .and_then(sanitize_version)
    {
        return (Some(ver), Some("global.json".to_owned()));
    }
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("csproj")
                && let Ok(text) = fs::read_to_string(&path)
                && let Some(start) = text.find("<TargetFramework>")
                && let Some(end) = text[start + 17..].find("</TargetFramework>")
            {
                let tf = &text[start + 17..start + 17 + end];
                if let Some(ver) = extract_semver(tf) {
                    return (
                        Some(ver),
                        Some(entry.file_name().to_string_lossy().into_owned()),
                    );
                }
            }
        }
    }
    (None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_all_seven_languages_and_parses_project_versions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(
            root.join("package.json"),
            r#"{"engines":{"node":">=22.10.0"}}"#,
        )
        .unwrap();
        fs::write(
            root.join("pyproject.toml"),
            "requires-python = \">=3.12\"\n",
        )
        .unwrap();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nrust-version = \"1.88\"\n",
        )
        .unwrap();
        fs::write(root.join("go.mod"), "module example.com/app\n\ngo 1.24\n").unwrap();
        fs::write(
            root.join("CMakeLists.txt"),
            "cmake_minimum_required(VERSION 3.20)\n",
        )
        .unwrap();
        fs::write(
            root.join("pom.xml"),
            "<project><properties><java.version>21</java.version></properties></project>",
        )
        .unwrap();
        fs::write(
            root.join("App.csproj"),
            "<Project><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>",
        )
        .unwrap();

        let report = detect_project_toolchains(root).unwrap();
        let ids: Vec<&str> = report.detected.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["typescript", "python", "rust", "go", "c", "java", "csharp"]
        );

        let by_id = |id: &str| report.detected.iter().find(|d| d.id == id).unwrap();
        assert_eq!(
            by_id("typescript").wanted_version.as_deref(),
            Some("22.10.0")
        );
        assert_eq!(by_id("python").wanted_version.as_deref(), Some("3.12"));
        assert_eq!(by_id("rust").wanted_version.as_deref(), Some("1.88"));
        assert_eq!(by_id("go").wanted_version.as_deref(), Some("1.24"));
        assert_eq!(by_id("java").wanted_version.as_deref(), Some("21"));
        assert_eq!(by_id("csharp").wanted_version.as_deref(), Some("9.0"));
    }

    #[test]
    fn checksum_verification_and_safe_archive_extraction_work() {
        let data = b"hello-toolchain";
        let expected = digest_hex(data);
        assert!(verify_sha256(data, &expected).is_ok());
        assert!(verify_sha256(data, "deadbeef").is_err());

        // Build a valid tar.gz and verify safe extraction strips top directory
        let mut gz = Vec::new();
        {
            let enc = flate2::write::GzEncoder::new(&mut gz, flate2::Compression::default());
            let mut tb = tar::Builder::new(enc);
            let mut hdr = tar::Header::new_gnu();
            hdr.set_size(data.len() as u64);
            hdr.set_mode(0o644);
            hdr.set_cksum();
            tb.append_data(&mut hdr, "pkg-1.0/bin/tool.txt", std::io::Cursor::new(data))
                .unwrap();
            tb.into_inner().unwrap().finish().unwrap();
        }
        let out = tempfile::tempdir().unwrap();
        extract_tar_gz_safe(&gz, out.path(), 1).unwrap();
        assert_eq!(fs::read(out.path().join("bin/tool.txt")).unwrap(), data);
    }

    #[test]
    fn extracts_deflated_zip_toolchain_files() {
        use std::io::{Cursor, Write};

        let data = b"hello-toolchain";
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        archive.start_file("pkg-1.0/bin/tool.txt", options).unwrap();
        archive.write_all(data).unwrap();
        let bytes = archive.finish().unwrap().into_inner();

        let out = tempfile::tempdir().unwrap();
        extract_zip_safe(&bytes, out.path(), 1).unwrap();
        assert_eq!(fs::read(out.path().join("bin/tool.txt")).unwrap(), data);
    }

    #[test]
    fn sanitize_version_rejects_shell_and_path_injection() {
        assert_eq!(sanitize_version("9.0").as_deref(), Some("9.0"));
        assert_eq!(sanitize_version("v24.16.0").as_deref(), Some("24.16.0"));
        assert_eq!(
            sanitize_version("1.24.0-rc1").as_deref(),
            Some("1.24.0-rc1")
        );
        for bad in [
            "",
            "9.0; calc.exe",
            "9.0 && whoami",
            "../../etc/passwd",
            "9.0' -InstallDir 'x",
            "9.0\nwhoami",
            "-flag",
            "$(id)",
        ] {
            assert_eq!(sanitize_version(bad), None, "{bad}");
        }
    }

    #[test]
    fn smoke_test_runs_for_installed_rust_toolchain() {
        let (ok, output) = run_smoke_test("rust");
        assert!(ok, "Rust smoke test failed: {output}");
        assert!(output.contains("marrow-ok"));
    }

    #[test]
    fn parses_sha256_formats_and_vendor_metadata() {
        let hash = "a".repeat(64);
        let other = "b".repeat(64);
        assert_eq!(
            parse_sha256_text(&hash, None).as_deref(),
            Some(hash.as_str())
        );

        // GNU SHASUMS256 with binary `*` prefix and `./` prefix
        let gnu = format!("{other}  other.zip\n{hash} *./node-v22.14.0-win-x64.zip\n");
        assert_eq!(
            parse_sha256_text(&gnu, Some("node-v22.14.0-win-x64.zip")).as_deref(),
            Some(hash.as_str())
        );

        // BSD format
        let bsd = format!("SHA256 (uv-x86_64.zip) = {}\n", hash.to_ascii_uppercase());
        assert_eq!(
            parse_sha256_text(&bsd, Some("uv-x86_64.zip")).as_deref(),
            Some(hash.as_str())
        );

        // Adoptium JSON
        let adoptium = format!(
            r#"[{{"binary":{{"package":{{"link":"https://github.com/adoptium/jdk21.zip","checksum":"{hash}"}}}}}}]"#
        );
        let (url, sum) = parse_adoptium_asset(&adoptium).unwrap();
        assert_eq!(url, "https://github.com/adoptium/jdk21.zip");
        assert_eq!(sum.as_deref(), Some(hash.as_str()));

        // Go JSON
        let go_json = format!(
            r#"[{{"version":"go1.24.0","files":[{{"filename":"go1.24.0.windows-amd64.zip","sha256":"{hash}"}}]}}]"#
        );
        assert_eq!(
            parse_go_dl_json(&go_json, "go1.24.0.windows-amd64.zip").as_deref(),
            Some(hash.as_str())
        );
    }
}
