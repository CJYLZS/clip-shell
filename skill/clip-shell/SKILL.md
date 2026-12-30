---
name: clip-shell
description: >-
  Execute commands in nested RDP/RustDesk terminal windows on Windows via
  bidirectional clipboard (OSC 52 / copy-buffer / PowerShell Set-Clipboard)
  with DPI-aware screenshot fallback, dangerous-command guardrails, and audit
  logging. Use when direct SSH to the inner server is unavailable and only a
  RustDesk or RDP GUI window can reach the terminal.
---

# Clip Shell (`clip-shell`)

Use `clip-shell` (or `node <path-to-clip-shell>\bin\clip-shell.mjs`) to operate a remote shell inside a RustDesk or nested RDP window via the synced bidirectional clipboard.

## Workflow

1. **Locate & bind window once**:
   ```powershell
   clip-shell windows --filter RustDesk
   clip-shell profile set corp-rdp --window "<rustdesk-id>@<host> - Remote Desktop" --shell linux-osc52 --paste shift-insert --focus-click 0.5,0.5 --default
   ```
   Optional: if a nested RDP (`mstsc`) window inside the RustDesk host can be covered by other windows, configure a `preExec` hook (`--pre-exec <cmd> --pre-exec-timeout-ms 8000`, bypass once with `--no-pre-exec`, remove with `--clear-pre-exec`) to trigger a Session-1 scheduled task that restores and raises `mstsc` before pasting. If RustDesk reverse clipboard sync drops intermittently, configure `--clipboard-read-cmd <cmd>` (bypass with `--no-clipboard-read-cmd`, remove with `--clear-clipboard-read-cmd`) to poll the remote Session-1 clipboard as a lossless fallback.
2. **Verify channel before real commands**:
   ```powershell
   clip-shell probe
   ```
   - `linux-osc52` (default, best for Windows Terminal + `ssh` and OSC 52-capable terminals)
   - `linux-copy` (fallback when OSC 52 is disabled; triggers `--copy-keys`)
   - `powershell` (when executing directly in a remote Windows PowerShell window)
3. **Run commands** (default compact output: stage token on line 1, raw output after `---`):
   ```powershell
   clip-shell exec --cmd "uname -a; df -h"
   clip-shell exec --command-file .\check.sh --timeout 30
   ```
4. **On timeout or visual state checks**:
   - Inspect the `screenshotPath` returned by `exec` (or call `clip-shell capture`).
   - Send recovery keys if stuck (e.g. `clip-shell keys "ctrl+c"`).

## Safety Rules

- Never bypass `DANGEROUS_COMMAND_BLOCKED` with `--allow-dangerous` without explicit user approval. Use `--no-enter` to paste risky commands for human review.
- Keep `exec` commands focused and bounded; large outputs (> `maxBytes`, default 48 KB) are automatically truncated head 40% + tail 60% and the full log stays on the remote host at `/tmp/cs_<runId>.log`.
- Do not modify or poll the clipboard manually while an `exec` is in flight; `clip-shell` backs up and restores clipboard contents automatically.
