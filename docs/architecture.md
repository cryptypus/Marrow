# Architecture

Marrow pairs a lightweight React/TypeScript frontend around Monaco and `xterm.js` with a native Rust backend (`marrow-host`) inside Tauri 2. There is no bundled Node runtime or Chromium binary.

```mermaid
flowchart LR
  subgraph UI["Frontend (app/src)"]
    React["React 19 + Zustand"]
    Monaco["Monaco Editor & Diff"]
    Xterm["xterm.js (WebGL)"]
  end
  subgraph Shell["Tauri 2 Shell (app/src-tauri)"]
    Windows["Windows, Tray & Menus"]
    Ipc["Commands & Channels"]
  end
  subgraph Host["Rust Host (crates/host)"]
    Local["Files • Watcher • Search<br/>Git • LSP • DAP • PTY"]
    Live["Live Sync (Yjs / Tailscale)<br/>Encrypted Backups"]
    Agents["Agent Workshop • Index<br/>Memory • Keychain"]
  end
  Ext["External Agents<br/>(marrow mcp via stdio)"]
  Peers["Teammates<br/>(Tailscale)"]

  UI <-- IPC & streams --> Shell
  Shell --> Host
  Ext <-- 127.0.0.1 + secret --> Agents
  Live <--> Peers
```

---

## Workspace layout

| Path | Responsibility |
| --- | --- |
| `app/src` | Interface: React 19, Zustand stores, Monaco editor/diff, `xterm.js` terminals, Radix menus/dialogs, viewers, and command registry |
| `app/src/host/bridge.ts` | Single IPC boundary from the UI to Tauri commands (alongside `host/agents.ts`) |
| `app/src-tauri` | Thin Tauri 2 shell: window lifecycle, system tray, native menus, capability permissions, and command forwarding |
| `crates/host` | Pure Rust engine (`marrow-host`): filesystem, file watching, search, Git, LSP, DAP, PTYs, live sync, backups, toolchains, and agents |
| `crates/host/src/platform` | The only place OS-specific logic lives (Windows, macOS, Linux) |

---

## Data flow

```text
key / click / menu / palette
        │
        ▼
command registry (app/src/commands/registry.ts)
        │
        ▼
Zustand store or Monaco model ──► React renders
        │ (via host/bridge.ts)
        ▼
app/src-tauri/src/commands.rs ──► marrow-host ──► disk / processes / network
```

- **Every user action is a command**: Menus, buttons, shortcuts, and the command palette all dispatch through one command registry.
- **Typing never blocks**: Heavy operations (directory scans, regex search, Git, LSP, DAP, backups, model calls, and terminal output) run off the UI thread in Rust.
- **Terminal backpressure**: If a process floods output, the UI acknowledges rendered chunks and Rust pauses PTY reads until the UI catches up so the window remains responsive.
- **Process cleanup**: Every window tracks the process tree it spawns (terminals, dev servers, language servers, debuggers) and tears it down cleanly when closing a folder or quitting.

---

## Core subsystems

| Subsystem | Implementation |
| --- | --- |
| **Text & recovery** | One Monaco model per open file across any number of splits; unsaved buffers snapshot locally within ~0.5 s of edits and restore automatically after a crash |
| **Live sync** | `Yjs` CRDT documents synced over Tailscale with relative-path validation, per-user undo, and automatic conflict history |
| **Backups** | Content-addressed compressed archives with JSON manifests; off-device copies encrypted with XChaCha20-Poly1305 + Argon2id |
| **Source Control** | Shells out directly to the user's `git` binary (preserving hooks, GPG/SSH signing, and credential helpers) |
| **Languages & Debug** | Standard LSP (`vscode-languageserver-protocol`) and DAP adapters (`lldb-dap`, `debugpy`, `js-debug`, `dlv`) |
| **Agents & MCP** | Local `127.0.0.1` authenticated bridge served by `marrow mcp` over stdio, plus direct Rust HTTP clients for Anthropic and OpenAI-compatible APIs |

The Call Hierarchy tab uses language-server results for caller and callee
definitions and for exact call-site links. Outgoing call sites open in the
selected symbol's file. These are static source relationships and work with AI off.

**Architecture: Inspect Imports** uses the shared local index to list static
JavaScript and TypeScript imports and re-exports from saved files. The view works
with AI off. It links requests to source and offers inferred destinations for
unique relative file matches. It leaves package, alias and dynamic resolution
to project tooling.

---

## Data & config locations

| Platform | Settings, layout, backups & logs |
| --- | --- |
| **Windows** | `%APPDATA%\Marrow` |
| **macOS** | `~/Library/Application Support/Marrow` |
| **Linux** | `$XDG_CONFIG_HOME/marrow` (fallback: `~/.config/marrow`) |

Pass `--data-dir <folder>` to launch an isolated Marrow instance with its own settings, layout, and session state.

---

## Explorer and live project tests

Explorer moves and copies run through `explorer.drop` and use the same undo history as cut and paste. Hovering over a closed folder expands it after 600 ms. Hold Ctrl to copy on Windows and Linux, or Option on macOS. Dropping in empty space targets the project root.

Rust collaboration tests assign each simulated computer a logical address. Each listener binds to an OS-assigned port on `127.0.0.1`. The test harness maps connected sockets back to those logical addresses so the tests can check peer identity without configuring loopback aliases. Production connections still use Tailscale addresses.

## Measured performance

Measured on a release build (Windows 11 x64):

| Metric | Result |
| --- | --- |
| Cold start until usable | `0.8 s` |
| Keystroke to screen (small file) | `5 ms` |
| Open ordinary file | `94 ms` |
| Open `110 MB` log file | `1.2 s` (`4 ms` keystroke latency) |
| Idle CPU | `0.2%` of one core |
| Index search (`20,000` files) | `24 ms` |
