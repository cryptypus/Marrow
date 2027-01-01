//! Automatic project language & toolchain detection, single-approval per-user installation with
//! checksum verification, progress/cancellation/recovery, and hello-world smoke-test verification.

use std::{
    collections::HashMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use tar::Archive;

use crate::{
    Error, ErrorCode, Result,
    debuggers::{self, Kind},
    files, platform, process,
    share::{clean_path, digest_hex},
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

/// Inspects `project_root`, detects required languages and versions from project files, checks
/// installed compilers, language servers, and formatters, and builds a single-approval plan.
pub fn detect_project_toolchains(project_root: &Path) -> Result<ProjectToolchainReport> {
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

fn run_install_item(
    item: &InstallItem,
    cancel: &Arc<AtomicBool>,
    progress: &impl Fn(InstallProgress),
) -> Result<()> {
    match &item.strategy {
        InstallStrategy::ManualNote { command } => Err(Error::new(
            ErrorCode::Unknown,
            format!("Run `{command}` to complete installation on this OS"),
        )),
        InstallStrategy::Command { program, args } => {
            let resolved = resolve_tool_program(program).ok_or_else(|| {
                Error::new(
                    ErrorCode::NotFound,
                    format!("Required installer `{program}` was not found on PATH"),
                )
            })?;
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
                env: HashMap::new(),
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
            let install_dir = PathBuf::from(&item.install_dir);
            let staging = install_dir
                .parent()
                .unwrap_or(&toolchains_dir())
                .join(format!(".staging-{}", item.id));
            let _ = fs::remove_dir_all(&staging);
            fs::create_dir_all(&staging)?;

            let archive_path = staging.join(format!("download.{format}"));
            let download_res = download_file(url, &archive_path);
            if let Err(err) = download_res {
                let _ = fs::remove_dir_all(&staging);
                return Err(err);
            }
            if cancel.load(Ordering::Relaxed) {
                let _ = fs::remove_dir_all(&staging);
                return Err(Error::unknown("Cancelled"));
            }

            let bytes = fs::read(&archive_path)?;
            let expected_sha = sha256.clone().or_else(|| fetch_official_sha256(url));
            if let Some(expected) = expected_sha.as_deref() {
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
            }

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

/// Safely extracts a `.tar.gz` archive, blocking any path traversal (`..` or absolute paths).
pub fn extract_tar_gz_safe(bytes: &[u8], dest: &Path, strip: usize) -> Result<()> {
    let decoder = GzDecoder::new(Cursor::new(bytes));
    let mut archive = Archive::new(decoder);
    for entry_res in archive.entries()? {
        let mut entry = entry_res?;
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
        let mut data = Vec::new();
        entry.read_to_end(&mut data)?;
        files::write(&out_path, &data, true, true)?;
        if entry.header().mode().is_ok_and(|mode| mode & 0o111 != 0) {
            platform::set_executable(&out_path, true)?;
        }
    }
    Ok(())
}

/// Safely extracts a `.zip` archive, blocking zip-slip traversal.
pub fn extract_zip_safe(bytes: &[u8], dest: &Path, strip: usize) -> Result<()> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|err| Error::unknown(format!("Invalid zip archive: {err}")))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|err| Error::unknown(format!("Zip read failed: {err}")))?;
        if entry.is_dir() {
            continue;
        }
        let raw = entry.name().replace('\\', "/");
        let stripped = strip_path_components(&raw, strip);
        if stripped.is_empty() {
            continue;
        }
        let rel = clean_path(&stripped)?;
        let out_path = dest.join(&rel);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut data = Vec::new();
        entry.read_to_end(&mut data)?;
        files::write(&out_path, &data, true, true)?;
        if entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0) {
            platform::set_executable(&out_path, true)?;
        }
    }
    Ok(())
}

/// Fetches the official published SHA-256 digest for known vendor release URLs.
fn fetch_official_sha256(url: &str) -> Option<String> {
    let curl = platform::find_program("curl")?;
    if let Some((base, file)) = url.rsplit_once('/')
        && url.starts_with("https://nodejs.org/dist/")
    {
        let out = process::run(&process::Run {
            program: curl.to_string_lossy().into_owned(),
            args: vec!["-fsSL".to_owned(), format!("{base}/SHASUMS256.txt")],
            cwd: platform::home(),
            env: HashMap::new(),
            input: None,
        })
        .ok()?;
        if out.code == Some(0) {
            return out.stdout.lines().find_map(|line| {
                let mut parts = line.split_whitespace();
                let sum = parts.next()?;
                let name = parts.next()?;
                (name == file && sum.len() == 64).then(|| sum.to_owned())
            });
        }
    }
    if url.starts_with("https://go.dev/dl/") {
        let out = process::run(&process::Run {
            program: curl.to_string_lossy().into_owned(),
            args: vec!["-fsSL".to_owned(), format!("{url}.sha256")],
            cwd: platform::home(),
            env: HashMap::new(),
            input: None,
        })
        .ok()?;
        let sum = out.stdout.trim();
        if out.code == Some(0) && sum.len() == 64 && sum.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(sum.to_owned());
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
    let curl = platform::find_program("curl").ok_or_else(|| {
        Error::unknown("curl is required to download official toolchain archives")
    })?;
    let out = process::run(&process::Run {
        program: curl.to_string_lossy().into_owned(),
        args: vec![
            "-fsSL".to_owned(),
            "--retry".to_owned(),
            "2".to_owned(),
            "-o".to_owned(),
            dest.to_string_lossy().into_owned(),
            url.to_owned(),
        ],
        cwd: platform::home(),
        env: HashMap::new(),
        input: None,
    })?;
    if out.code != Some(0) {
        return Err(Error::new(
            ErrorCode::Unknown,
            format!("Download from {url} failed: {}", out.stderr.trim()),
        ));
    }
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
            let out_bin = cwd.join(if cfg!(windows) { "smoke.exe" } else { "smoke" });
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
            let out_bin = cwd.join(if cfg!(windows) { "smoke.exe" } else { "smoke" });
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
                let (source_label, strategy) = if cfg!(windows) {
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
                } else if cfg!(target_os = "macos") {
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
                strategy: InstallStrategy::ManualNote {
                    command: if cfg!(windows) {
                        "winget install LLVM.LLVM".to_owned()
                    } else if cfg!(target_os = "macos") {
                        "brew install llvm".to_owned()
                    } else {
                        "sudo apt install clangd".to_owned()
                    },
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
                strategy: InstallStrategy::ManualNote {
                    command: if cfg!(windows) {
                        "winget install LLVM.LLVM".to_owned()
                    } else if cfg!(target_os = "macos") {
                        "brew install clang-format".to_owned()
                    } else {
                        "sudo apt install clang-format".to_owned()
                    },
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
                let strategy = if cfg!(windows) {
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
    let (os_arch, format) = if cfg!(windows) {
        ("win-x64", "zip")
    } else if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            ("darwin-arm64", "tar.gz")
        } else {
            ("darwin-x64", "tar.gz")
        }
    } else if cfg!(target_arch = "aarch64") {
        ("linux-arm64", "tar.gz")
    } else {
        ("linux-x64", "tar.gz")
    };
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
    let (os_arch, format) = if cfg!(windows) {
        ("windows-amd64", "zip")
    } else if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            ("darwin-arm64", "tar.gz")
        } else {
            ("darwin-amd64", "tar.gz")
        }
    } else if cfg!(target_arch = "aarch64") {
        ("linux-arm64", "tar.gz")
    } else {
        ("linux-amd64", "tar.gz")
    };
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
    let (os, arch, format) = if cfg!(windows) {
        ("windows", "x64", "zip")
    } else if cfg!(target_os = "macos") {
        (
            "mac",
            if cfg!(target_arch = "aarch64") {
                "aarch64"
            } else {
                "x64"
            },
            "tar.gz",
        )
    } else {
        (
            "linux",
            if cfg!(target_arch = "aarch64") {
                "aarch64"
            } else {
                "x64"
            },
            "tar.gz",
        )
    };
    let url = format!(
        "https://api.adoptium.net/v3/binary/latest/{feature}/ga/{os}/{arch}/jdk/hotspot/normal/eclipse"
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
    // Also check Marrow's per-user toolchain bin folders.
    let base = toolchains_dir();
    let subdirs = [
        "node",
        "node/bin",
        "node/node_modules/.bin",
        "go/bin",
        "java/bin",
        "dotnet",
        "python/bin",
        "llvm/bin",
    ];
    for sub in subdirs {
        let candidate = base.join(sub).join(name);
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
    {
        return (
            extract_semver(node).or_else(|| Some(node.to_owned())),
            Some("package.json".to_owned()),
        );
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
                let v = val.trim().trim_matches('"').trim_matches('\'').to_owned();
                if !v.is_empty() {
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
                let v = text[start + open.len()..start + open.len() + end]
                    .trim()
                    .to_owned();
                if !v.is_empty() {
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
            tb.append_data(&mut hdr, "pkg-1.0/bin/tool.txt", Cursor::new(data))
                .unwrap();
            tb.into_inner().unwrap().finish().unwrap();
        }
        let out = tempfile::tempdir().unwrap();
        extract_tar_gz_safe(&gz, out.path(), 1).unwrap();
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
}
