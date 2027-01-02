<div align="center">

<img src="design/banner.png" alt="Marrow (noun). The soft core inside a bone." width="100%" />

<br />
<br />

<img src="design/icon.svg" alt="Marrow icon" width="84" />

# Marrow

**A local desktop IDE for working with teammates and AI agents, built in Rust and TypeScript.**

![Version](https://img.shields.io/badge/VERSION-0.1.4-ff5b45?style=for-the-badge&labelColor=2b313a)
![Platform](https://img.shields.io/badge/PLATFORM-WINDOWS%20%E2%80%A2%20MACOS%20%E2%80%A2%20LINUX-2563eb?style=for-the-badge&labelColor=2b313a)

![Rust](https://img.shields.io/badge/Rust-2024-b7410e?style=flat-square&logo=rust&logoColor=white&labelColor=1c2026)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?style=flat-square&logo=tauri&logoColor=24C8D8&labelColor=1c2026)
![React](https://img.shields.io/badge/React-19-087ea4?style=flat-square&logo=react&logoColor=61DAFB&labelColor=1c2026)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white&labelColor=1c2026)
![Monaco](https://img.shields.io/badge/Monaco-0.58-8c1f2d?style=flat-square&labelColor=1c2026)
![xterm.js](https://img.shields.io/badge/xterm.js-6-64748b?style=flat-square&labelColor=1c2026)

[Install](#install) • [Open a project](#open-a-project) • [Screenshots](#screenshots) • [Features](#features) • [Performance](#performance) • [How it works](#how-it-works) • [Limits](#limits) • [Build](#build-from-source) • [Privacy](#privacy) • [Docs](#docs)

</div>

---

## Install

Download from [Releases](https://github.com/cryptypus/Marrow/releases/latest) or [build from source](#build-from-source).

| Platform | File | Status |
| --- | --- | --- |
| Windows 11 (x64) | [`Marrow_0.1.4_x64-setup.exe`](https://github.com/cryptypus/Marrow/releases/download/v0.1.4/Marrow_0.1.4_x64-setup.exe) | Tested on Windows 11 |
| macOS (arm64) | [`Marrow_0.1.4_aarch64.dmg`](https://github.com/cryptypus/Marrow/releases/download/v0.1.4/Marrow_0.1.4_aarch64.dmg) | Tested in CI |
| macOS (Intel x64) | [`Marrow_0.1.4_x64.dmg`](https://github.com/cryptypus/Marrow/releases/download/v0.1.4/Marrow_0.1.4_x64.dmg) | Tested in CI |
| Linux (x64) | [`Marrow_0.1.4_amd64.deb`](https://github.com/cryptypus/Marrow/releases/download/v0.1.4/Marrow_0.1.4_amd64.deb) / [`Marrow_0.1.4_amd64.AppImage`](https://github.com/cryptypus/Marrow/releases/download/v0.1.4/Marrow_0.1.4_amd64.AppImage) | Tested in CI |

The Windows installer installs per user and can add **Open with Marrow** / **Open in Marrow** to File Explorer's right-click menu for files and folders. It is not signed yet, so Windows may show a warning.

<details>
<summary><strong>Verify the download</strong></summary>

```powershell
Get-FileHash .\Marrow_0.1.4_x64-setup.exe -Algorithm SHA256
```

Compare the output with `SHA256SUMS.txt`.

</details>

## Open a project

Choose **File → Open Folder** or drop a folder onto the editor. The following instructions describe the current source build. Some features may be newer than the downloads listed above.

| Drop location | What happens |
| --- | --- |
| File onto the editor | Opens the original file in a tab. |
| Folder onto the editor | Shows the full path and asks whether you trust the folder. If a project or document is already open, you can choose the current window or a new one. |
| Files or folders onto Marrow’s Explorer tree | Copies them into the target folder. Dropping on empty tree space copies them to the project root. |

Only trust projects from sources you know. Project settings and tools can run code on your computer.

On Windows, use **Ctrl+C** and **Ctrl+V** to copy files between File Explorer and Marrow’s Explorer. Marrow gives incoming copies unique names to avoid overwriting existing files. With the tree focused, **Ctrl+Z** undoes the last file operation.

### Command line

With the [local Windows shortcuts](#windows-folder-shortcuts-for-a-local-build) installed, type `marrow`, `.marrow` or `marrow .` in Command Prompt to open the current folder. Use `marrow "D:\My Project"` for another folder. Opening the same project again brings its existing window to the front.

To call the executable directly from PowerShell, use its full path. For the local Windows build, run these examples from your project folder.

```powershell
$marrow = "$env:LOCALAPPDATA\Programs\MarrowLocal\marrow.exe"
& $marrow .                         # open the current folder
& $marrow src/main.rs:42:10         # open a file at line and column
& $marrow --data-dir ./profile      # run with a separate settings folder
& $marrow mcp                       # MCP bridge for external agents
& $marrow --help                    # help without opening a window
```

---

## Screenshots

<p align="center">
  <img src="design/screenshots/editor-dark.png" alt="Marrow editor in Ayu Dark with Explorer, Rust code, Git gutter marks, and integrated terminal" width="100%" />
</p>
<p align="center"><strong>Editor &amp; terminal (Ayu Dark)</strong></p>

<table>
  <tr>
    <td width="50%">
      <img src="design/screenshots/git-diff.png" alt="Source Control sidebar with modified files, commits, and side-by-side diff" width="100%" />
      <p align="center"><strong>Source control &amp; diff</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshots/search-mirage.png" alt="Search in files with split editors and rust-analyzer inlay hints in Ayu Mirage" width="100%" />
      <p align="center"><strong>Search &amp; splits (Ayu Mirage)</strong></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="design/screenshots/agents-ai.png" alt="Agents sidebar, model setup, project index, roles, and group chat panel" width="100%" />
      <p align="center"><strong>Agents, models &amp; group chat</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshot.png" alt="Ayu Light theme with rust-analyzer error in the Problems panel" width="100%" />
      <p align="center"><strong>Diagnostics &amp; light theme</strong></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="design/screenshots/markdown-preview.png" alt="Markdown file next to its live preview" width="100%" />
      <p align="center"><strong>Markdown preview</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshots/settings.png" alt="Settings page with theme selector and layout checkboxes" width="100%" />
      <p align="center"><strong>Settings &amp; layout</strong></p>
    </td>
  </tr>
</table>

---

## Features

- **Live collaboration over Tailscale**: host a project in one click with live cursors, pointers, follow mode, conflict history, user profiles, and shared terminals
- **AI & coding agents** *(off until `ai.enabled` is turned on)*: connect Claude Code, Codex, Cursor, or Antigravity over `marrow mcp`, or use your own Claude, OpenAI, OpenRouter, or local models with keys kept in your OS keychain
- **Shared agent board**: group chat for people and agents (`Everyone`), tasks, one-agent-per-file locks, isolated working copies, and diff review before accepting changes
- **Editor & languages**: Monaco tabs, splits, minimap, multi-cursor, crash recovery, and LSP diagnostics, completions, inlay hints, and formatting
- **Git & debugging**: Source Control over your installed `git`, side-by-side diffs, commit history, and DAP debugging (`lldb-dap`, `debugpy`, `js-debug`, `dlv`)
- **Terminals & viewers**: `xterm.js` tabs and splits, Markdown live preview, images, PDF, audio/video, hex viewer for huge files, and a built-in browser that opens beside the editor from the title bar
- **Plugins** add commands, toolbar and status-bar buttons, dialogs, JavaScript text tools, themes, and fonts through one API shared by both manifest versions. See the [plugin authoring guide](docs/plugins.md).
- **Backups**: automatic local snapshots and optional off-device copies encrypted with XChaCha20-Poly1305 and Argon2id
- **Customisation**: Ayu Dark, Mirage, Light, and High Contrast themes, `settings.json` / `keybindings.json`, shortcut presets, and hideable UI parts

### Window and menus

- Right-click the **Activity Bar** or **Status Bar** to show or hide individual items. After hiding an item, right-click the same bar to reset its items.
- On Windows, hover over **Maximize** to choose a zone in one of six layouts. Marrow’s picker resizes the window without showing previews of other apps.
- Open **Help** for GitHub, documentation, release notes, and issue reporting. **About Marrow** includes version, system, and runtime details you can copy into a bug report.
- Marrow checks command arguments at runtime, including those supplied by custom keybindings. Invalid arguments produce an error before the command runs.

---

## Performance

Measured head-to-head on **Windows 11 Pro x64** (`Intel Core i5-14400F`, `16 GB RAM`) comparing a **Marrow `0.1.0`** release build against **VS Code `1.151.1`** with a clean profile and extensions disabled:

| Metric | Marrow `0.1.0` | VS Code `1.151.1` *(no extensions)* | Difference |
| --- | --- | --- | --- |
| Installed footprint on disk | `48.2 MB` *(`15.5 MB` installer)* | `1,060.1 MB` | **22× smaller** |
| Warm start to editable file *(median of 3)* | `939 ms` | `1,830 ms` | **1.9× faster** |
| Keystroke latency, 500-line file *(median / p95)* | `5.3 ms` / `9.2 ms` | `11.9 ms` / `53.7 ms` | **2.2× lower median** |
| Idle RAM *(private working set, full tree)* | `177.2 MB` *(7 processes)* | `1,140.9 MB` *(10 processes)* | **6.4× less RAM** |
| Open `100.3 MB` log *(2.6M lines, fresh window)* | `1,942 ms` | `3,694 ms` | **1.9× faster** |
| Keystroke latency in `100.3 MB` log *(median / p95)* | `4.5 ms` / `6.2 ms` | `24.5 ms` / `363.5 ms` | **5.4× lower median** |
| RAM with `100.3 MB` log open *(private working set)* | `524.4 MB` | `1,166.5 MB` | **2.2× less RAM** |

The built-in project index searches `20,000` files in `24 ms`.

<details>
<summary><strong>Methodology &amp; how to reproduce</strong></summary>

Run on Windows (after `pnpm tauri build`) from `app/`:

```powershell
node tests/app/measure-vs-vscode.mts
```

- **Same workspace & files**: a 500-line Rust file (`small.rs`) and a `100.3 MB` / `2,600,000`-line log file (`large.log`).
- **Clean profiles**: Marrow runs with `--data-dir <temp>`; VS Code runs with `--user-data-dir <temp> --extensions-dir <empty> --disable-extensions --skip-welcome --skip-release-notes --disable-workspace-trust --disable-telemetry --disable-updates`. Both run once beforehand to warm profile caches.
- **Startup & open time**: wall-clock time from process spawn until text renders in `.monaco-editor .view-lines` over CDP.
- **Keystroke latency**: 40 keystrokes spaced 30 ms apart, measured from `keydown` `event.timeStamp` to the post-paint frame.
- **Memory**: sum of Windows Private Working Set (`WorkingSetPrivate`) across the full process tree after a 5-second settle period.
- **Notes**: Marrow uses the system WebView2 runtime instead of bundling Chromium, which explains most of the disk difference. Results vary by hardware, OS, and extensions.

</details>

---

## How it works

```mermaid
flowchart LR
    UI["UI<br/>React, Monaco, xterm.js"] <-- IPC & streams --> Shell["Tauri 2 shell"]
    Shell --> Host["marrow-host (Rust)"]
    Host --> Local["Files, search, Git,<br/>LSP, DAP, PTY"]
    Host --> Live["Tailscale sync<br/>& backups"]
    Host --> Workshop["Agent workshop<br/>& keychain"]
    MCP["Claude Code, Codex,<br/>Cursor, Antigravity"] <-- stdio (marrow mcp) --> Workshop
```

File watching, search, Git, language servers, debuggers, terminals, live sync, backups, and model calls all run in Rust (`crates/host`) off the UI thread.

---

## Limits

- Tested on Windows 11 x64. On macOS arm64 and Linux x64, [GitHub Actions](https://github.com/cryptypus/Marrow/actions/runs/53015327396) passed the Rust and interface tests, built the packages and confirmed that the app started. Installation and interactive use still need manual testing on those two platforms.
- VS Code extensions do not run.
- Live projects have only been tested between local instances on a simulated network, and built-in AI models only against scripted test servers so far.
- Windows desktop tests exercise file and folder drops through Tauri events. Physical drags from the file manager and the native macOS menu bar still need manual verification.
- Debugged programs do not get an interactive stdin terminal.
- Agent commands run with your user account without an OS sandbox; unknown commands ask first.

---

## Build from source

Needs Rust (stable, 1.96+), Node 24, pnpm, and Git, plus:

| System | Build tools |
| --- | --- |
| Windows | Visual Studio C++ Build Tools |
| macOS | `xcode-select --install` |
| Linux (Debian / Ubuntu) | `build-essential curl file pkg-config libwebkit2gtk-4.1-dev libssl-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev` |

```bash
git clone https://github.com/cryptypus/Marrow.git
cd Marrow/app
pnpm install
pnpm tauri dev      # run in dev mode
pnpm tauri build    # build the installer
```

### Windows folder shortcuts for a local build

From the repository root, run these commands in PowerShell to install a standalone build for your account.

```powershell
Set-Location app
pnpm install
pnpm build
cargo build --locked -p marrow --features custom-protocol
.\src-tauri\windows\install-local.ps1
```

The script installs the standalone app in `%LOCALAPPDATA%\Programs\MarrowLocal` and adds launchers in `%USERPROFILE%\.local\bin`. Open a new Command Prompt to use the [shortcuts](#command-line). In File Explorer, right-click a folder or its background and choose **Show more options → Open in Marrow**.

The local build embeds the frontend and runs without a development server. To update it, close Marrow and repeat the steps above.

<details>
<summary><strong>Tests</strong></summary>

```bash
cd app
pnpm typecheck && pnpm lint && pnpm test
pnpm test:look      # visual tests in headless Edge
pnpm test:real      # tests with installed debuggers
pnpm test:app       # end-to-end tests on Windows (after pnpm tauri build)

cd ..
cargo fmt --check
cargo clippy --all-targets
cargo test
```

To run the focused Windows tests against the standalone debug build, use PowerShell from `app/`.

```powershell
$env:MARROW_BUILD = "debug"
pnpm test:app tests/app/platform.test.ts tests/app/filesystem.test.ts
```

These tests cover native Open and Save As dialogs, bar menus, command validation, file and folder drops, window layout, and unsaved changes.

</details>

---

## Privacy

Everything runs locally on your machine. No accounts, no telemetry, and no network traffic unless you trigger it (Git, Tailscale, backups, browser, or AI). AI starts off by default, API keys stay in your OS keychain, and live shares/backups skip `.git` and secret files like `.env` by default.

---

## Docs

[Collaboration & agents](docs/collaboration.md) · [Architecture](docs/architecture.md) · [Threat model](docs/threat-model.md) · [Troubleshooting](docs/troubleshooting.md)

---

## Acknowledgements

Built with [Tauri](https://tauri.app), [Monaco Editor](https://github.com/microsoft/monaco-editor), [xterm.js](https://xtermjs.org), [React](https://react.dev), [Radix UI](https://www.radix-ui.com), [Yjs](https://yjs.dev), [PDF.js](https://mozilla.github.io/pdf.js/), [Lucide](https://lucide.dev), [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), [Lobe Icons](https://github.com/lobehub/lobe-icons), [JetBrains Mono](https://www.jetbrains.com/lp/mono/), [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/), and the [Ayu](https://github.com/ayu-theme/ayu-colors) palette.
