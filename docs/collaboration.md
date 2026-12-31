# Human & AI Collaboration

Marrow is built around a single shared workspace where **humans and AI agents work side by side** — without cloud accounts, relays, or locked-in model providers.

---

## Human collaboration (Live projects)

Live projects connect teammates directly over [Tailscale](https://tailscale.com).

### Hosting a project

1. Open any folder and click **Go live** in the title bar or **Live** sidebar.
2. On first share, Marrow shows what will be shared and what stays excluded by default: `.git`, build output, dependencies, `.gitignore` matches, and files that look like secrets (`.env*`, keys, certificates).
3. Choose visibility on your tailnet: **everyone** or **chosen people**.
4. Optionally enable `live.keepRunning` so the project stays hosted from the system tray after you close the window.

### Joining a project

- Shared projects appear automatically under **Live → Servers** with their name, host, and active participants.
- Click **Join** and choose whether to keep a local folder copy (under `live.folder`) or join with a temporary copy that Marrow cleans up when you leave.
- The host approves each new person once using their verified Tailscale identity: **Let in (edit)**, **Look only (read-only)**, **Always**, or **Refuse**. Your own Tailscale devices are admitted automatically.
- Joining never executes scripts, language servers, or tasks from the project — the joined folder stays untrusted until you explicitly trust it.

### Profiles

Click the profile icon in the activity bar to set a display name (up to 64 characters), username (up to 32 characters), and avatar (PNG, JPEG, WebP, or GIF, cropped and scaled to at most `96 × 96`). Profiles are cosmetic; access control always uses the verified Tailscale login.

### Co-editing, presence & following

- **Live cursors & pointers**: Every participant gets a distinct colour for both their typing cursor/selection and mouse pointer, anchored to text positions so they stay accurate across different window sizes, zoom levels, and folds.
- **Presence**: Participant initials appear on files, folders, tabs, splits, and shared terminals (filled = editing, outlined = viewing). Private terminals, settings, and unshared files appear simply as *"in a private area"*.
- **Follow & invite**: Click a person in the title bar or Live view to jump to their location; double-click to follow them until you type or move. **Bring everyone here** sends a request without forcefully moving anyone.
- **Per-user undo**: `Ctrl+Z` / `Cmd+Z` undoes only your own edits.

### Shared terminals

- Share any terminal from its toolbar, context menu, palette, or `Ctrl+Alt+Shift+S`, or open a new one from the **Shared terminals** panel tab.
- Shared terminals start **read-only** with prior scrollback hidden.
- Only the terminal's owner can grant typing access (globally or per person), after an explicit warning that others can run commands under the owner's account. Commands typed by others are attributed in the terminal.

### Conflict handling

Marrow merges concurrent text edits automatically using CRDTs (`Yjs`) and records every resolution under **History** so it can be undone:

| Situation | Result |
| --- | --- |
| Concurrent edits in the same file | Merged consistently for everyone |
| Overlapping edits while offline/apart | Merged and flagged for side-by-side review |
| File edited while renamed | Edits follow the renamed file |
| File edited while deleted | File is kept and both participants are notified |
| Duplicate filenames (or case clash) | Both kept, one suffixed with its author |
| Binary file changed by two people | Both versions kept until someone picks one |
| Different Git branch or commit | Shown in the Live view with next steps; synced files stay identical |

---

## AI & multi-agent collaboration

AI and agents are **off by default** (`ai.enabled: false`). Turn them on via Settings or the command **AI: Turn On Agents and AI** (`marrow.ai.turnOn`).

### How humans and agents share the workspace

```mermaid
flowchart LR
    CC["Claude Code"] <-- "stdio (marrow mcp)" --> W["Local Workshop<br/>(copies, permissions, log)"]
    CX["Codex / Cursor / Antigravity"] <-- "stdio (marrow mcp)" --> W
    Own["Marrow's Own Agents<br/>(Claude / OpenAI / Ollama)"] --> W
    W <-- "live project sync" --> Board["Shared Board<br/>(tasks, file claims, group chat)"]
    Human["People in Marrow"] <--> Board
```

- **Local workshop**: Runs on each participant's machine, holding that user's agents, isolated file copies, permissions, and full audit logs.
- **Shared board**: Tracks online agents, tasks (with dependencies), file reservations, messages, notes, and submitted work. In a live project, the host coordinates the board in order so two agents never claim the same task or edit the same file at once.

### Connecting external coding agents (MCP)

Run **Agents: Connect an Agent…** to see the exact config edit or command before applying it:

| Agent | Integration |
| --- | --- |
| **Claude Code** | `claude mcp add --scope user marrow -- <marrow> mcp --as claude-code` |
| **Codex** | Adds `[mcp_servers.marrow]` to `~/.codex/config.toml` |
| **Cursor** | Adds `marrow` to `~/.cursor/mcp.json` |
| **Antigravity** | Adds `marrow` to `~/.gemini/config/mcp_config.json` |
| **Any MCP client** | Run `<marrow> mcp` over stdio |

External agents receive 14 focused tools (`status`, `wait`, `task`, `message`, `claim`, `find`, `search`, `read`, `edit`, `memory`, `problems`, `run`, `terminal`, `submit`). Every response automatically includes unread news and what other agents started doing.

### Group chat (`Everyone`) & private chat

Open the right chat sidebar (`Ctrl+Alt+I`):
- **Everyone**: Shared group chat for all people and connected agents in the project, with `@mentions`, unread counts, and program icons. Owners can also explicitly allow chosen teammates to direct their agents.
- **Chat**: Private conversation with your configured model in **Ask** (read-only) or **Agent** (plan, edit copy, test, submit for review) mode. Attached context (active file, selection, problems, terminal output) appears as removable chips, and **What is sent** shows the exact payload before or after sending.

### Bring your own models

Configure models under **AI: Models and Set-Up**:
- **Providers**: Anthropic Claude, OpenAI, OpenRouter, or any OpenAI-compatible local server (Ollama, LM Studio, `llama.cpp`).
- **Per-task routing**: Assign separate models for `ai.model.chat`, `ai.model.agent`, `ai.model.edit`, `ai.model.completions`, and `ai.model.meaning`.
- **Key storage**: Keys go directly into Rust and are stored only in your OS keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service).

### Isolated copies, file locks & human review

- **Isolated working copies**: By default, each agent edits its own copy rather than mutating your live files directly. `node_modules` and `.venv` are linked rather than duplicated.
- **One agent per file**: The first agent to edit or claim a file reserves it across every connected device until its work is accepted, rejected, or undone. People are never blocked.
- **Human review**: When an agent calls `submit`, Marrow merges non-overlapping changes, runs the project check command if configured, and presents a diff by file or hunk to **Accept**, **Reject**, or **Send back** with feedback. Accepted edits are attributed to that agent and undoable in one step.
- **Permissions**: Every agent runs under **Read only**, **Ask first**, or **Free** — controlled strictly by its owner on their own machine. Destructive commands (`rm`, `git push`, package installs) and unrecognised commands always prompt unless explicitly allowed.

### Editor & project intelligence

- **Edit with AI (`Ctrl+I`)**: Stream inline edits directly above the selection and accept or discard as a single undo step.
- **Ghost completions**: Triggered after a short pause so typing never stalls; accept with `Tab`.
- **Right-click AI actions**: Context-aware actions on selections, errors (**Fix with AI**), files, diffs, commits, conflicts, terminal output, and debugger values.
- **Project index, memory, roles & review**: Local symbol/word/semantic index, user-approved project memory facts, reusable multi-agent roles (**Planner**, **Builder**, **Tester**, **Reviewer**) and workflows, background jobs, and AI code review on uncommitted changes or branches.
