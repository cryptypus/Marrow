# Threat Model & Security

What Marrow protects, what it treats as untrusted, and the boundaries it enforces.

## What Marrow protects

1. **Your code and unsaved text**: preventing silent loss, corruption, or unauthorised reads/writes.
2. **Your machine**: preventing untrusted repositories, teammates, or agents from silently executing code.
3. **Secrets**: project secrets (`.env*`, private keys, certificates), AI provider API keys, and backup passphrases.
4. **Everything outside the open project**: blocking path traversal and symlink escapes.

---

## Untrusted actors & surfaces

| Surface | Risk | Defence |
| --- | --- | --- |
| **Others on the same tailnet** | Probing the port, impersonating a teammate | Listens only on the Tailscale IP; authenticates via Tailscale `whois`, never self-reported profile names; host must approve each person per project |
| **Read-only live guests** | Sending forged edit or terminal input packets | Enforced server-side on the host and terminal owner; edits/input from readers are dropped |
| **Edit-allowed live guests** | Path traversal (`..`), symlinks outside project, `.git/hooks` injection, oversized frames | Strictly relative paths verified component by component; symlinks are never created over sync; `.git` and secrets excluded on both host and guest; message size caps |
| **Untrusted repositories** | Malicious `.vscode/settings.json`, `launch.json`, `tasks.json`, LSP servers, or `AGENTS.md` | Folder trust required before starting LSPs, debuggers, tasks, or trusting project agent instructions; project settings can never override shells, binaries, models, or AI actions |
| **Local programs / web pages** | Connecting to the local agent MCP bridge | Bound to `127.0.0.1` only; requires a 32-byte per-launch random secret read from a user-only file; invalid handshakes drop immediately |
| **AI agents** | Prompt injection via files, terminal output, or other agents; runaway loops; overwriting others | Isolated working copies; human-only approvals in Marrow's window; one-agent-per-file locks; time/step/token limits; full local audit log |
| **Backup destinations** | Reading or tampering with stored snapshots | Encrypted copies use **XChaCha20-Poly1305** and **Argon2id**. Each encryption draws a fresh salt and nonce from the operating system. Tampered archives fail authentication. |
| **Embedded web views** | Remote pages calling editor APIs or reading local files | Strict CSP, separate browser capability scope, `http:`/`https:` only (blocks `file:`, `javascript:`, `data:`), `no-referrer`, popups and device permissions denied |

---

## Live projects

- **Tailscale identity is authoritative**: Display names, usernames, and avatars are user-chosen and can be copied by anyone. Always check the Tailscale login when approving or trusting a participant.
- **Default exclusions**: `.git`, dependency directories, build outputs, `.gitignore` entries, and likely secret files are excluded unless explicitly shared by the host.
- **No silent execution on join**: Joining a live project never runs commands, language servers, or build scripts.
- **Shared terminals**: Always start read-only with earlier scrollback stripped. Typing access is granted only by the terminal's owner, never by the project host on someone else's behalf.

---

## Agents & AI

- **Off by default**: With `ai.enabled` off, no agent bridge, model client, or AI UI runs.
- **Keychain-only secrets**: Model API keys are stored in the OS keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service), read only in Rust, scrubbed from error messages, and never sent to the UI, logs, or agents.
- **Human-only approvals**: No message, task, or board event from another agent or person can grant permission. Approvals require an explicit click or keypress in the agent owner's Marrow window.
- **Board content is untrusted data**: Tasks, messages, and reviews from other agents are clearly tagged as third-party input. Only project memory entries explicitly approved by the user persist across sessions.
- **Commands**: Run locally on the agent owner's device inside the agent's copy. Recognised read/build/test commands may run under **Free** mode; unrecognised or destructive commands prompt unless explicitly allowed. Note that this is a command check, not an OS sandbox: running a project's test suite executes project code.
- **Secret filtering**: Files matching secret rules (such as `.env*`, `*.key`, `*.pem`, `credentials*.json`) are excluded from agent reads, project indexing, code reviews, and right-click AI actions. Terminal output and debugger variable values are not automatically scanned for secrets, so inspect **What is sent** before sending sensitive output to a cloud model.

---

## Encrypted backups & toolchains

- Existing `MRBKENC1` backups use the same format and can be decrypted with their original passphrase.
- **No passphrase recovery**: Marrow never stores your off-device backup passphrase. If you lose it, encrypted off-device backups cannot be decrypted.
- **Explicit toolchain installs**: Missing compilers, language servers, or debuggers are never installed silently. Marrow shows the tool, source, and target location and verifies published checksums where available.

---

## Not protected against

- Malware or another process running as the same OS user (or as Administrator / root).
- What a trusted collaborator does with files they have been given access to.
- Side effects of a command or test suite you explicitly allow an agent or debugger to run.
