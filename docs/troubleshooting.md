# Troubleshooting & Errors

Common errors, why they happen, and how to resolve them.

---

## AI keeps responding after an agent disappears

Use **Force Stop** in the chat or run **Force Stop the Current Chat** from the command palette. Marrow cancels the active request directly through the conversation even if the agent has disappeared from the Agents view. You can send another message in the same chat.

**Force Stop All My Agents** in the Agents toolbar also stops your other agents in this project, including their running commands. It remains available when the list is empty. It leaves edits already made in place.

## Startup & window issues

### Windows app tests cannot connect to WebView2

The test launcher assigns a fresh loopback CDP port and a separate profile for
each Marrow process. To check startup before running the whole suite, run
`pnpm test:app tests/app/startup.test.ts` in `app/` after building the app.
The smoke test also reopens the same profile after a forced exit. The launcher
waits for WebView2 to release the profile before reuse. If the runner cannot
connect, the error includes the endpoint and the last Playwright connection error.

### Windows SmartScreen warns about an unrecognised app
The release installer (`Marrow_0.1.3_x64-setup.exe`) is not code-signed yet. Click **More info → Run anyway** after verifying the SHA-256 checksum against the release.

### Corrupted settings or broken window layout
- Marrow never overwrites a `settings.json` it cannot parse; invalid settings are highlighted directly in the file and ignored until fixed.
- To test whether an issue comes from your settings or saved layout, start Marrow with a fresh data folder:
  ```powershell
  marrow --data-dir ./test-profile
  ```
- Settings and layout files live in:
  - **Windows**: `%APPDATA%\Marrow`
  - **macOS**: `~/Library/Application Support/Marrow`
  - **Linux**: `$XDG_CONFIG_HOME/marrow` or `~/.config/marrow`

### Starting Marrow in a headless or restricted sandbox fails
Opening a GUI window requires a desktop session. CLI subcommands (`marrow --help`, `marrow --version`, `marrow mcp`, `marrow wait`) work without a window.

---

## Language servers & diagnostics

### Diagnostics, completions, or inlay hints are not showing
1. **Check folder trust**: Language servers do not start in untrusted folders. Click **Trust this folder** in the prompt or run **Trust** from the command palette.
2. **Check server availability**: Look at the status bar or **Toolchains & Compilers** sidebar to see whether the language server (e.g., `rust-analyzer`, `typescript-language-server`, `pyright`, `gopls`) is installed on your `PATH`.
3. **Check the Output panel**: Open **Output** (`Ctrl+Shift+U`) and select the language server channel for startup errors.
4. **Restart**: Run **Restart Language Servers** from the command palette.

### Language servers or `git` missing when launched from Dock / launcher (macOS & Linux)
GUI launchers sometimes omit shell `PATH` additions. Marrow queries your login shell once at startup, or you can set explicit server paths under `marrow.languageServers` in your user `settings.json`.

---

## Live collaboration & Tailscale

### "Tailscale is missing, stopped, or signed out"
Install and sign into [Tailscale](https://tailscale.com) on every participating device, then click the refresh icon in the **Live** sidebar. Everything outside live projects works normally without Tailscale.

### A hosted project does not appear under Servers
- Confirm both devices are signed into the same tailnet and can reach each other (`tailscale status`).
- Ask the host to check visibility in the **Live** view (**Everyone** vs. **Chosen people**).

### Cannot edit files or type in a shared terminal
- **Files**: Your role in the live project may be **Look only** (read-only). Ask the host to grant edit permission.
- **Shared terminal**: Shared terminals default to read-only. Request typing access from the terminal's owner (not necessarily the project host).

### Files appear dimmed in the Explorer after joining
Marrow fetches the host's active file first and streams remaining files in the background. Clicking any dimmed file prioritises downloading it immediately.

### Git branch or merge conflict warning in Live view
Participants can check out different Git branches locally while live files remain synced. Check the **Live** view banner for details, and open **History** to inspect or undo any automatically merged conflict.

---

## Agents & AI

### No AI buttons, Chat, or Agents view appear
AI is disabled by default. Enable `ai.enabled` in Settings or run **AI: Turn On Agents and AI** from the command palette (`Ctrl+Shift+P`).

### External agent (Claude Code, Codex, Cursor, Antigravity) cannot connect
1. Make sure Marrow is running with the target project open and `ai.enabled` turned on.
2. Run **Agents: Connect an Agent…** in Marrow and verify the registered command points to your current `marrow` binary (`marrow mcp`).
3. Confirm the agent was started inside the open project folder (Marrow matches the agent to the open project containing its working directory).
4. On first connection, approve the agent's permissions in Marrow's window.

### "File is reserved by another agent"
Marrow allows only one agent to edit a given file at a time to prevent conflicting overwrites.
- Wait for the holding agent's changes to be accepted, rejected, or undone.
- If an agent disconnected while holding a file, open the **Agents** sidebar under **Kept files** and click **Free its files…** (people are always free to edit regardless of agent locks).

### Model errors (missing key, refused, connection failed, or truncated answer)

For a free local model, open **Models and Set-Up** and select **Download local
model**. Install [Ollama](https://ollama.com/download) first if the runtime is
missing. Choose 1.5B for a smaller download (986 MB) or 7B for a larger model
(4.7 GB). Marrow connects the model to chat when it has downloaded and loaded.
If loading runs out of memory, retry with the smaller model.
- Open **AI: Models and Set-Up** to verify provider, endpoint URL, model name, and API key.
- On Linux, storing API keys requires a running **Secret Service** daemon (e.g., GNOME Keyring or KWallet).
- For local models (Ollama, LM Studio, `llama.cpp`), verify the local server is running and matches the configured base URL.

### A file (like `.env`) was excluded from AI context
By design, Marrow excludes files matching secret patterns from agent reads, project indexing, code reviews, and right-click AI actions. The excluded filename is shown in **What is sent**.

---

## Git & Source Control

### Git operations fail with authentication errors
Marrow uses your installed `git` and its configured credential helper; it never prompts for or stores Git passwords. Configure `git config --global credential.helper ...` (or SSH keys) in your terminal first.

### Commit fails or branch switch is refused
- Open **Output** (`Ctrl+Shift+U`) and choose the **Git** channel to view exact hook or Git error output.
- Your commit message is preserved when a commit fails.
- Marrow never stashes local changes behind your back. Commit, stage, or discard conflicting changes before switching branches.

### Git badges or polling slow down a large repo
Toggle Source Control off temporarily via the power button in the Source Control view or `marrow.git.toggle` (`git.enabled: false`).

---

## Running & debugging

### Debugger missing (`lldb-dap`, `debugpy`, `js-debug`, or `dlv`)
- Check **Toolchains & Compilers** or set a custom binary path under `marrow.debuggers` in your user `settings.json`.
- On Windows, `lldb-dap` ships with LLVM's official installer (which requires administrator rights); Marrow shows the exact install command.

### Breakpoint is hollow
The active debugger rejected the breakpoint (for example, uncompiled code, missing debug symbols, or an unsupported conditional/log breakpoint type). Hover the hollow breakpoint to see the debugger's reason.

### Program waits for keyboard input (`stdin`) while debugging
For Python or Node, set `"console": "integratedTerminal"` in the launch
configuration. When the adapter asks Marrow to start the debug target in a
terminal, Marrow opens a terminal tab where you can type. For an adapter that
does not support terminal requests, run the program in the Terminal panel.

Select the adapter's `Debug: …` channel in **Output** for diagnostic messages.
The **Breakpoints** section in **Run and Debug** shows the exception filters
offered by the active adapter.

---

## Backups

### Off-device backup fails (drive unmounted, Tailscale unreachable, or Git push rejected)
Failures are never silent: check the error message and **Retry** action in the **Backups** view. Local snapshots continue independently even if an off-device destination is offline.

### Wrong or lost encryption passphrase
Off-device backups are encrypted with XChaCha20-Poly1305 + Argon2id and Marrow does not store the passphrase. Without the original passphrase, encrypted off-device snapshots cannot be decrypted.

Use the lock button in **Backups** to set and confirm the passphrase for this
session. The panel shows **Locking on for this session** when the passphrase is
ready. Local snapshots use the existing local storage format. Use the
**Automatic backups** switch to pause or resume scheduled snapshots.

---

## Terminals, viewers & logs

### Terminal layout looks garbled after resizing
Click the **Refresh Terminal** button in the terminal toolbar or run `marrow.terminal.refresh` from the command palette.

### A background dev server kept running after a crash
Normal window closes and folder switches terminate child process trees automatically. If Marrow itself crashes on Windows, a detached background server may survive; stop it from Task Manager or your shell.

### Video or audio file won't play / large file opens as hex bytes
- Media playback depends on codecs supported by your OS web view (e.g., WebView2 on Windows, WebKit on macOS/Linux). Unsupported files offer the raw byte viewer instead.
- Binary files over `16 MB` open in paginated 16-byte rows so multi-gigabyte files load without exhausting memory.

### Where to find logs
- **Git & Language Servers**: Bottom panel → **Output** (`Ctrl+Shift+U`) → select channel.
- **Agent actions & tool calls**: Stored locally per project in your Marrow data folder (`%APPDATA%\Marrow` on Windows, `~/Library/Application Support/Marrow` on macOS, `~/.config/marrow` on Linux).

## File watching and drops

If the system reports missed file changes, Marrow automatically rereads open
files, Explorer, settings, shortcuts, and Git status. Unsaved text stays in its
buffer. Review any conflict Marrow shows before saving.

Drop local files on Marrow to open them as tabs. Drop a folder to open it in a
separate project window. For attachments or other virtual files, save them to
disk before dropping them.
