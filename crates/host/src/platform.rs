//! The questions whose answers depend on the system. Everything else asks here.

use std::{
    collections::HashMap,
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

pub mod family;

/// `win32`, `darwin` or `linux`, the names VS Code uses.
pub const NAME: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "darwin"
} else {
    "linux"
};

pub const IS_WINDOWS: bool = cfg!(windows);
pub const IS_MACOS: bool = cfg!(target_os = "macos");
pub const IS_ARM64: bool = cfg!(target_arch = "aarch64");
pub const IS_CASE_INSENSITIVE_FS: bool = cfg!(any(windows, target_os = "macos"));

pub fn exe_name(base: &str) -> String {
    if IS_WINDOWS {
        format!("{base}.exe")
    } else {
        base.to_owned()
    }
}

pub fn node_archive_target() -> (&'static str, &'static str) {
    if IS_WINDOWS {
        ("win-x64", "zip")
    } else if IS_MACOS {
        if IS_ARM64 {
            ("darwin-arm64", "tar.gz")
        } else {
            ("darwin-x64", "tar.gz")
        }
    } else if IS_ARM64 {
        ("linux-arm64", "tar.gz")
    } else {
        ("linux-x64", "tar.gz")
    }
}

pub fn go_archive_target() -> (&'static str, &'static str) {
    if IS_WINDOWS {
        ("windows-amd64", "zip")
    } else if IS_MACOS {
        if IS_ARM64 {
            ("darwin-arm64", "tar.gz")
        } else {
            ("darwin-amd64", "tar.gz")
        }
    } else if IS_ARM64 {
        ("linux-arm64", "tar.gz")
    } else {
        ("linux-amd64", "tar.gz")
    }
}

pub fn java_archive_target() -> (&'static str, &'static str, &'static str) {
    let arch = if IS_ARM64 { "aarch64" } else { "x64" };
    if IS_WINDOWS {
        ("windows", "x64", "zip")
    } else if IS_MACOS {
        ("mac", arch, "tar.gz")
    } else {
        ("linux", arch, "tar.gz")
    }
}

/// The build number of Windows, or nothing on other systems.
pub fn windows_build() -> Option<u32> {
    #[cfg(windows)]
    return Some(windows_version::OsVersion::current().build);
    #[cfg(not(windows))]
    None
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

/// Where settings, keybindings and unsaved work are kept: `%APPDATA%\Marrow` on Windows,
/// `~/Library/Application Support/Marrow` on macOS, `~/.config/marrow` on Linux.
pub fn data_dir() -> PathBuf {
    let name = if cfg!(any(windows, target_os = "macos")) {
        "Marrow"
    } else {
        "marrow"
    };
    dirs::config_dir().unwrap_or_else(home).join(name)
}

/// Why no window can be opened here, if that is known. macOS ends a program at once, with a report
/// of a crash, if it tries that inside the sandbox where Codex runs commands.
pub fn no_windows() -> Option<&'static str> {
    let is_in_sandbox = env::var_os("CODEX_SANDBOX").is_some_and(|kind| kind == "seatbelt");
    (cfg!(target_os = "macos") && is_in_sandbox)
        .then_some("no window can be opened inside the sandbox of Codex. Start it outside.")
}

/// Stops Windows from flashing a console window for a program Marrow runs in the background.
pub fn hide_console(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// A command line as the system's plain shell understands it: `cmd` on Windows, `sh` elsewhere.
/// It runs apart from Marrow, so that a [`family::Family`] can end everything it started.
pub fn shell_command(line: &str) -> crate::Result<Command> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = crate::process::command("cmd")?;
        // Programs started from here say what they have to say in UTF-8, where they can.
        command.raw_arg(format!("/D /S /C \"{line}\""));
        Ok(command)
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        let mut command = crate::process::command("sh")?;
        command.args(["-c", line]).process_group(0);
        Ok(command)
    }
}

/// Terminal on macOS starts login shells, and people's settings rely on it.
#[cfg(not(windows))]
pub fn default_shell_args() -> &'static [&'static str] {
    if IS_MACOS { &["-l"] } else { &[] }
}

/// Removes a legacy directory link without following it.
pub fn unlink_folder(path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    return std::fs::remove_dir(path);
    #[cfg(not(windows))]
    std::fs::remove_file(path)
}

/// Quotes a single argument safely for the platform's plain shell (`cmd` on Windows, `sh` on Unix).
/// Returns `None` if the value contains characters that cannot be represented safely.
pub fn shell_quote(value: &str) -> Option<String> {
    if value.chars().any(|c| c.is_control()) {
        return None;
    }
    #[cfg(windows)]
    {
        // Reject cmd.exe metacharacters that can break out of double quotes or expand variables.
        if value.contains(['"', '%', '!', '^']) {
            return None;
        }
        Some(format!("\"{}\"", value.replace('\\', "/")))
    }
    #[cfg(not(windows))]
    {
        // Single quotes in POSIX sh inhibit all expansion; embed literal `'` as `'\''`.
        let escaped = value.replace('\'', "'\\''");
        Some(format!("'{escaped}'"))
    }
}

/// Writes a file readable only by the current user (0600 on Unix; Windows data_dir is user-scoped),
/// using a temporary sibling file and atomic rename so readers never observe a partial write.
pub fn write_private(path: &Path, bytes: &[u8]) -> crate::Result<()> {
    use std::{
        fs,
        io::Write,
        sync::atomic::{AtomicU64, Ordering},
    };
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut name = path.file_name().unwrap_or_default().to_owned();
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    name.push(format!(".{}-{seq}.tmp", std::process::id()));
    let temp = path.with_file_name(name);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    let write_res = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    let write_res = write_res.and_then(|()| fs::rename(&temp, path));
    if let Err(err) = write_res {
        fs::remove_file(&temp).ok();
        return Err(err.into());
    }
    Ok(())
}

/// Whether `meta` refers to a symbolic link or (on Windows) an NTFS reparse point / junction.
pub fn is_reparse_or_symlink(meta: &std::fs::Metadata) -> bool {
    let is_link = meta.file_type().is_symlink();
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        is_link || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        is_link
    }
}

/// Whether a file has any execute bit set on Unix (always `false` on Windows).
pub fn is_executable(meta: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

/// Sets or clears executable permission bits on Unix (no-op on Windows).
pub fn set_executable(path: &Path, executable: bool) -> crate::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = std::fs::metadata(path)?.permissions();
        let mode = permissions.mode();
        let next = if executable {
            mode | 0o111
        } else {
            mode & !0o111
        };
        if next != mode {
            permissions.set_mode(next);
            std::fs::set_permissions(path, permissions)?;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (path, executable);
    }
    Ok(())
}

/// The environment programs should run with. An app started from the Dock or a Linux launcher
/// does not get what the user's shell sets up, such as `PATH`, so it is asked for once.
pub fn environment() -> &'static HashMap<String, String> {
    static ENVIRONMENT: OnceLock<HashMap<String, String>> = OnceLock::new();
    ENVIRONMENT.get_or_init(|| {
        let mut variables: HashMap<String, String> = env::vars_os()
            .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
            .collect();
        // Set by a terminal when Marrow was started from one, in which case PATH is already right.
        if cfg!(unix) && env::var_os("TERM").is_none() {
            variables.extend(login_environment().unwrap_or_default());
        }
        variables
    })
}

/// Runs the user's login shell and reads back its environment, giving up after ten seconds.
fn login_environment() -> Option<HashMap<String, String>> {
    use std::{process::Stdio, sync::mpsc, thread, time::Duration};
    const MARK: &str = "__marrow_environment__";
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_owned());
    let mut child = Command::new(shell)
        .args([
            "-l",
            "-i",
            "-c",
            &format!("printf {MARK}; env -0; printf {MARK}"),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = std::io::Read::read_to_end(&mut stdout, &mut bytes);
        send.send(read.map(|_| bytes)).ok();
    });
    let bytes = receive.recv_timeout(Duration::from_secs(10));
    child.kill().ok();
    child.wait().ok();
    parse_environment(&String::from_utf8_lossy(&bytes.ok()?.ok()?), MARK)
}

fn parse_environment(text: &str, mark: &str) -> Option<HashMap<String, String>> {
    let block = text.split(mark).nth(1)?;
    Some(
        block
            .split('\0')
            .filter_map(|line| line.split_once('='))
            .filter(|(name, _)| !matches!(*name, "_" | "SHLVL" | "PWD" | "OLDPWD" | "TERM"))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect(),
    )
}

fn variable(name: &str) -> Option<&'static String> {
    environment()
        .iter()
        .find(|(key, _)| {
            if cfg!(windows) {
                key.eq_ignore_ascii_case(name)
            } else {
                *key == name
            }
        })
        .map(|(_, value)| value)
}

/// Where LLVM's own installers put it.
pub fn llvm_folders() -> Vec<PathBuf> {
    #[cfg(windows)]
    let folders = [r"C:\Program Files\LLVM\bin"];
    #[cfg(target_os = "macos")]
    let folders = [
        "/Library/Developer/CommandLineTools/usr/bin",
        "/Applications/Xcode.app/Contents/Developer/usr/bin",
        "/opt/homebrew/opt/llvm/bin",
        "/usr/local/opt/llvm/bin",
    ];
    #[cfg(all(unix, not(target_os = "macos")))]
    let folders = [
        "/usr/lib/llvm-22/bin",
        "/usr/lib/llvm-21/bin",
        "/usr/lib/llvm-20/bin",
        "/usr/lib/llvm-19/bin",
        "/usr/lib/llvm-18/bin",
    ];
    folders.iter().map(PathBuf::from).collect()
}

/// It needs the system's own installer, which asks for more rights than Marrow has.
#[cfg(windows)]
pub const LLVM_INSTALL: &str = "winget install LLVM.LLVM";
#[cfg(target_os = "macos")]
pub const LLVM_INSTALL: &str = "xcode-select --install";
#[cfg(all(unix, not(target_os = "macos")))]
pub const LLVM_INSTALL: &str = "sudo apt install lldb";

/// Finds a program the way a shell would. On Windows this includes `.cmd` and `.bat` files, which
/// is how tools installed by npm arrive.
pub fn find_program(name: &str) -> Option<PathBuf> {
    let given = Path::new(name);
    if given.is_absolute() {
        return with_ending(given);
    }
    if given.components().count() > 1 {
        return None;
    }
    env::split_paths(variable("PATH")?).find_map(|dir| with_ending(&dir.join(name)))
}

/// Finds Ollama even if the desktop app was opened before its installer changed PATH.
pub fn ollama_program() -> Option<PathBuf> {
    #[cfg(windows)]
    let installed = env::var_os("LOCALAPPDATA")
        .map(|root| PathBuf::from(root).join("Programs/Ollama/ollama.exe"));
    #[cfg(target_os = "macos")]
    let installed = Some(PathBuf::from(
        "/Applications/Ollama.app/Contents/Resources/ollama",
    ));
    #[cfg(all(unix, not(target_os = "macos")))]
    let installed = None::<PathBuf>;
    find_program("ollama").or_else(|| installed.filter(|path| path.is_file()))
}

#[cfg(windows)]
fn with_ending(path: &Path) -> Option<PathBuf> {
    const ENDINGS: [&str; 4] = ["exe", "com", "cmd", "bat"];
    let has_ending = path
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ending| {
            ENDINGS
                .iter()
                .any(|known| ending.eq_ignore_ascii_case(known))
        });
    if has_ending {
        return path.is_file().then(|| path.to_owned());
    }
    ENDINGS.iter().find_map(|ending| {
        let mut name = path.as_os_str().to_owned();
        name.push(".");
        name.push(OsStr::new(ending));
        let candidate = PathBuf::from(name);
        candidate.is_file().then_some(candidate)
    })
}

#[cfg(not(windows))]
fn with_ending(path: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let _: &OsStr = path.as_os_str();
    let runnable = path
        .metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
    runnable.then(|| path.to_owned())
}

/// Linux package-manager installations are updated by their package manager.
pub fn supports_self_update() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_some_and(|path| Path::new(&path).is_file())
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// Windows must release the running executable before the installer can replace it.
pub const fn update_needs_exit() -> bool {
    cfg!(windows)
}

/// File endings for release installers on this system, most preferred first.
pub fn installer_endings() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &["-setup.exe", ".msi", ".exe"]
    }
    #[cfg(target_os = "macos")]
    {
        &[".dmg", ".app.tar.gz"]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        &[".AppImage", ".deb", ".rpm"]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_found_the_way_a_shell_finds_them() {
        assert!(find_program("cargo").is_some());
        assert_eq!(find_program("no-such-program-here"), None);
        assert_eq!(find_program("some/relative/path"), None);
    }

    #[test]
    fn the_environment_survives_noise_from_the_shell() {
        let text = "Welcome!\n@@PATH=/a:/b\0MOTD=x=y\nz\0SHLVL=2\0@@bye";
        let found = parse_environment(text, "@@").unwrap();
        assert_eq!(found["PATH"], "/a:/b");
        assert_eq!(found["MOTD"], "x=y\nz");
        assert!(!found.contains_key("SHLVL"));
        assert!(parse_environment("nothing", "@@").is_none());
    }
}
