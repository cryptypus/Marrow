<div align="center">

<img src="design/banner.png" alt="Marrow (noun) — The soft core inside a bone." width="100%" />

<br />
<br />

<img src="design/icon.svg" alt="Marrow icon" width="84" />

# Marrow

**A local-first desktop IDE built for collaboration — between humans and AI agents — written in Rust and TypeScript.**

![Version](https://img.shields.io/badge/VERSION-0.1.0-ff5b45?style=for-the-badge&labelColor=2b313a)
![Platform](https://img.shields.io/badge/PLATFORM-WINDOWS%20%E2%80%A2%20MACOS%20%E2%80%A2%20LINUX-2563eb?style=for-the-badge&labelColor=2b313a)
![Offline](https://img.shields.io/badge/PRIVACY-LOCAL--FIRST-16a34a?style=for-the-badge&labelColor=2b313a)

![Rust](https://img.shields.io/badge/Rust-2024-b7410e?style=flat-square&logo=rust&logoColor=white&labelColor=1c2026)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8D8?style=flat-square&logo=tauri&logoColor=24C8D8&labelColor=1c2026)
![React](https://img.shields.io/badge/React-19-087ea4?style=flat-square&logo=react&logoColor=61DAFB&labelColor=1c2026)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white&labelColor=1c2026)
![Monaco](https://img.shields.io/badge/Monaco-0.58-8c1f2d?style=flat-square&labelColor=1c2026)
![xterm.js](https://img.shields.io/badge/xterm.js-6-64748b?style=flat-square&labelColor=1c2026)

[Install](#install) • [Screenshots](#screenshots) • [Features](#features) • [Performance](#performance) • [How it works](#how-it-works) • [Platforms & Limits](#platforms--limits) • [Build](#build-from-source) • [Privacy](#privacy) • [Docs](#docs)

</div>

---

## Install

Download from [Releases](https://github.com/cryptypus/Marrow/releases/latest) or [build from source](#build-from-source).

| Platform | Package | Status |
| --- | --- | --- |
| Windows 11 (x64) | `Marrow_0.1.0_x64-setup.exe` | Tested |
| macOS (Apple Silicon) | `.dmg` | Untested on hardware |
| Linux (x64) | `.deb` / `.AppImage` | Untested on hardware |

The Windows installer installs for the current user and optionally adds **Open with Marrow** / **Open in Marrow** to File Explorer's right-click menu. Because the installer is not code-signed, Windows SmartScreen may show a warning.

<details>
<summary><strong>Command-line usage</strong></summary>

```powershell
# Open a folder or jump straight to a file, line, and column
marrow path/to/project
marrow src/main.rs:42:10

# Start with an isolated data folder (leaves your settings untouched)
marrow --data-dir ./sandbox-profile path/to/project

# Print CLI help or version without opening a window
marrow --help
marrow --version

# Run the MCP bridge for external coding agents (Claude Code, Codex, Cursor, Antigravity)
marrow mcp
```

</details>

<details>
<summary><strong>Verify a download</strong></summary>

```powershell
Get-FileHash .\Marrow_0.1.0_x64-setup.exe -Algorithm SHA256
```

Compare the hash with the release checksums.

</details>

---

## Screenshots

<p align="center">
  <img src="design/screenshots/editor-dark.png" alt="Marrow editor in Ayu Dark with file explorer, Rust syntax highlighting, minimap, Git gutter marks, and integrated terminal running cargo" width="100%" />
</p>
<p align="center"><strong>Editor &amp; Integrated Terminal (Ayu Dark)</strong></p>

<table>
  <tr>
    <td width="50%">
      <img src="design/screenshots/git-diff.png" alt="Source Control sidebar with modified files, commit history, and side-by-side Monaco diff editor" width="100%" />
      <p align="center"><strong>Source Control &amp; Diff</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshots/search-mirage.png" alt="Project-wide search with split editors and live rust-analyzer inlay hints in Ayu Mirage theme" width="100%" />
      <p align="center"><strong>Search &amp; Split View (Ayu Mirage)</strong></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="design/screenshots/agents-ai.png" alt="Optional Agents board, Models and Set-Up page with keychain storage, project index, memory, roles, and Chat/Everyone sidebar" width="100%" />
      <p align="center"><strong>Optional Agents, Models &amp; Group Chat</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshot.png" alt="Ayu Light theme showing a Rust project with live rust-analyzer diagnostics in the Problems panel" width="100%" />
      <p align="center"><strong>Diagnostics &amp; Light Theme (Ayu Light)</strong></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="design/screenshots/markdown-preview.png" alt="Markdown file edited alongside its live sanitized preview" width="100%" />
      <p align="center"><strong>Markdown Live Preview</strong></p>
    </td>
    <td width="50%">
      <img src="design/screenshots/settings.png" alt="Settings editor with theme switcher and per-element window layout toggles" width="100%" />
      <p align="center"><strong>Settings &amp; Granular Layout</strong></p>
    </td>
  </tr>
</table>

---

## Features

Marrow is designed around **one shared workspace where teammates and AI agents collaborate directly** — without cloud accounts, relays, or model lock-in.

### Human Collaboration (Live Projects over Tailscale)
- **One-click live hosting** — share the open project across your [Tailscale](https://tailscale.com) network with zero port-forwarding, choosing who can see or join, with optional background hosting in the system tray
- **Real-time co-editing** — CRDT-backed text sync (`Yjs`), live typing cursors, mouse pointers, selections, follow mode, per-user undo, conflict history with side-by-side resolution, and custom user profiles
- **Shared terminals** — share any terminal read-only by default, with explicit per-person typing approval and command attribution

### AI & Multi-Agent Collaboration *(opt-in via `ai.enabled`)*
- **Shared human + agent workspace over MCP** — connect Claude Code, Codex, Cursor, Antigravity, or any MCP client via `marrow mcp` to a shared project board with tasks, one-agent-per-file locks, group chat (`Everyone`) with `@mentions`, and isolated working copies handed over for human review
- **Bring your own models** — works with Anthropic Claude, OpenAI, OpenRouter, and local servers (Ollama, LM Studio, `llama.cpp`); API keys live exclusively in your OS keychain and never leave Rust
- **Editor & project intelligence** — inline **Edit with AI** (`Ctrl+I`), ghost-text completions, context-aware right-click AI actions (**Fix with AI**, explain, commit messages, summaries), local project index, user-approved project memory, multi-agent roles & teams, and code review
- **Zero footprint until enabled** — starts with `ai.enabled` off so nothing shows, runs, or touches the network unless you turn it on

### Editor, Languages & Viewers
- **Familiar layout & editing** — tabs, splits, minimap, breadcrumbs, multiple cursors, find & replace, command palette, file finder (`Ctrl+P`), and crash-safe recovery for unsaved buffers
- **Language servers (LSP)** — live diagnostics, completions, inlay hints, go-to-definition, rename, and formatting using your installed servers (`rust-analyzer`, TypeScript, Python, Go, C/C++, etc.), gated by folder trust
- **Built-in file viewers** — images (including SVG preview), video, audio, password-aware PDFs, fonts, live Markdown preview, a paginated hex byte viewer for multi-gigabyte files, plus a side browser and standalone **Marrow Browser** window
- **Integrated terminals** — `xterm.js` with WebGL rendering, tabs, splits, search, shell selection, and automatic cleanup of child processes when closed

### Git, Debugging & Toolchains
- **Source Control** — powered directly by your installed `git` (preserving hooks, credentials, and signing): Explorer badges, gutter change bars, inline side-by-side diffs, staging/discarding, commit history, branches, push/pull, and conflict markers
- **Run & Debug (DAP)** — supports `lldb-dap` (Rust/C/C++), `debugpy` (Python), `js-debug` (JS/TS), and `dlv` (Go) with auto-detected targets or `.vscode/launch.json`, conditional/log breakpoints, stepping, variables, watch expressions, call stacks, and debug console
- **Toolchain & compiler setup** — detects missing compilers, language servers, formatters, and debuggers and offers guided, explicit installation

### Encrypted Backups
- **Automatic snapshots** — content-addressed local snapshots taken on a schedule and automatically before risky transitions (such as joining a live project or restoring an older snapshot)
- **Off-device destinations** — optionally replicate snapshots to a local folder/external drive, another of your own Tailscale devices, or an isolated Git remote
- **Strong encryption** — off-device backups are encrypted with **XChaCha20-Poly1305** using a key derived via **Argon2id**, excluding secrets (`.env*`, private keys, certificates) by default, with single-file diff and restore

### Customisation
- **Themes** — Ayu Dark, Ayu Mirage, Ayu Light, High Contrast Dark, High Contrast Light, or follow OS theme
- **Portable config** — JSONC `settings.json` and `keybindings.json` with shortcut presets for VS Code, JetBrains, and Sublime Text
- **Hide anything** — right-click any bar or toggle individual UI elements under **Settings → Layout**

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

Marrow's built-in project index also searches `20,000` files in `24 ms`.

<details>
<summary><strong>Methodology &amp; how to reproduce</strong></summary>

Reproduce on Windows (after `pnpm tauri build`) from `app/`:

```powershell
node tests/app/measure-vs-vscode.mts
```

- **Same workspace & files**: a 500-line Rust file (`small.rs`) and a `100.3 MB` / `2,600,000`-line log file (`large.log`).
- **Clean isolated profiles**: Marrow runs with `--data-dir <temp>`; VS Code runs with `--user-data-dir <temp> --extensions-dir <empty> --disable-extensions --skip-welcome --skip-release-notes --disable-workspace-trust --disable-telemetry --disable-updates`. Both are launched once beforehand to initialize their profile caches.
- **Startup & open time**: wall-clock time from process spawn until the file's text is rendered in `.monaco-editor .view-lines` over Chrome DevTools Protocol.
- **Keystroke latency**: 40 keystrokes spaced 30 ms apart, measured inside each page from `keydown` `event.timeStamp` to the post-paint frame (`requestAnimationFrame` → `setTimeout`).
- **Memory**: sum of Windows **Private Working Set** (`Win32_PerfRawData_PerfProc_Process.WorkingSetPrivate`, matching Task Manager without double-counting shared DLLs) across the entire process tree after a 5-second settle period.
- **Notes**: Marrow reuses the system WebView2 runtime on Windows rather than bundling Chromium, which accounts for most of the disk-footprint difference. Results vary with hardware, OS, and enabled extensions.

</details>

---

## How it works

```mermaid
flowchart LR
    UI["Frontend UI<br/>React • Monaco • xterm.js"] <-- Tauri IPC & Channels --> Shell["Tauri 2 Shell<br/>Windows • Tray • Menus"]
    Shell --> Host["marrow-host (Rust)"]
    Host --> Local["Files • Search • Git<br/>LSP • DAP • PTY"]
    Host --> Live["Tailscale Live Sync<br/>& Encrypted Backups"]
    Host --> Workshop["Agent Workshop<br/>& Local Keychain"]
    MCP["External Agents<br/>Claude Code • Codex • Cursor"] <-- stdio (marrow mcp) --> Workshop
```

Heavy work — file watching, search, Git, language servers, debuggers, terminals, live sync, backups, and model calls — runs in Rust (`crates/host`) off the UI thread, keeping typing responsive without bundling Node or Chromium.

---

## Platforms & Limits

- **Windows 11 x64** is tested end-to-end (editor, terminals, Git, viewers, installer, automated UI & app tests).
- **macOS (arm64)** and **Linux (x64)** builds are configured in `.github/workflows/check.yml`, but have not yet been tested on real macOS or Linux hardware.
- **No extension marketplace** — VS Code extensions do not run; Git, viewers, LSP, DAP, collaboration, backups, and agents are built directly into Marrow.
- **Real-world testing still in progress** — live collaboration has been verified across multiple local instances on a simulated network (not yet on a live tailnet), and built-in AI model flows have so far been verified against scripted model servers rather than live API keys.
- **Current known limits**:
  - Dropping files onto the window from the OS file manager is not supported yet.
  - Debugged programs do not receive an interactive stdin terminal (run interactive programs in the integrated terminal).
  - Agent commands run with your user permissions without an OS sandbox; unknown commands always prompt for approval first.
  - Single-line files with millions of characters open as plain text to keep editing responsive.

---

## Build from source

Requires **Rust** (stable, 1.96+), **Node 24**, **pnpm**, and **Git**, plus platform build tools:

| System | Requirements |
| --- | --- |
| Windows | Visual Studio C++ Build Tools (WebView2 is included in Windows 11) |
| macOS | `xcode-select --install` |
| Linux (Debian / Ubuntu) | `build-essential curl file pkg-config libwebkit2gtk-4.1-dev libssl-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev` |

```bash
git clone https://github.com/cryptypus/Marrow.git
cd Marrow/app
pnpm install

# Run in development mode (Vite on port 5193)
pnpm tauri dev

# Build release installer / bundle
pnpm tauri build
```

<details>
<summary><strong>Tests &amp; checks</strong></summary>

```bash
# Frontend checks and tests (from app/)
cd app
pnpm typecheck
pnpm lint
pnpm test           # unit tests
pnpm test:look      # visual component checks in headless Edge
pnpm test:real      # tests with locally installed debuggers
pnpm test:app       # end-to-end tests against the built Windows app (after pnpm tauri build)

# Rust checks and tests (from repo root)
cd ..
cargo fmt --check
cargo clippy --all-targets
cargo test
```

</details>

---

## Privacy

Everything runs locally on your machine. Marrow has **no accounts**, **no telemetry**, and makes **no network connections** unless you explicitly trigger one (such as Git push/pull/clone, Tailscale live hosting/joining, off-device backups, Marrow Browser, or enabling AI with your own model provider).

- AI features are **off by default** (`ai.enabled: false`).
- API keys are stored in your operating system's keychain and are never exposed to the UI, logs, files, or agents.
- Folder trust prevents untrusted repositories from automatically launching language servers, debuggers, or project-defined tools.
- Live sessions and off-device backups exclude `.git`, build artifacts, and likely secret files (`.env*`, `*.pem`, `*.key`, credentials) by default.

---

## Docs

[Collaboration & Agents](docs/collaboration.md) · [Architecture](docs/architecture.md) · [Threat model](docs/threat-model.md) · [Troubleshooting & Errors](docs/troubleshooting.md)

---

## Acknowledgements

Built with [Tauri](https://tauri.app), [Monaco Editor](https://github.com/microsoft/monaco-editor), [xterm.js](https://xtermjs.org), [React](https://react.dev), [Radix UI](https://www.radix-ui.com), [Yjs](https://yjs.dev), [PDF.js](https://mozilla.github.io/pdf.js/), [Lucide](https://lucide.dev), [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), [Lobe Icons](https://github.com/lobehub/lobe-icons), [JetBrains Mono](https://www.jetbrains.com/lp/mono/), [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/), and the [Ayu](https://github.com/ayu-theme/ayu-colors) color palette.
