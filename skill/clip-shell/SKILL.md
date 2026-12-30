---
name: clip-shell
description: >-
  Operate remote Linux shells inside nested RDP terminals by driving a
  Session-1 Win32 daemon on jump host A strictly over a persistent SSH tunnel
  (zero local mouse, keyboard, focus, or clipboard interference), with a 0ms
  polyglot shell guard, zero-pollution clipboard cleanup, high-level Linux
  file/search/transfer ops (ls/read/write/edit/search/pull/push), and Base64
  DPI-aware screenshot fallback. Use when direct SSH to the inner Linux server
  is unavailable and jump host A is reachable over SSH.
---

# Clip Shell (`clip-shell`)

Call `clip-shell` directly from `PATH` (installed at `%USERPROFILE%\.local\bin\clip-shell.cmd`; if missing, run `node <repo>\bin\clip-shell.mjs install-shim`).

**Pure SSH Remote Session-1 Architecture**: `clip-shell` NEVER touches the local mouse, keyboard, foreground window, or local clipboard, and contains NO mouse-clicking code and NO local Win32/PowerShell fallback. Every command forwards over a persistent `ssh -N -L` tunnel to the resident Session-1 daemon on jump host A. If SSH is missing (`SSH_REQUIRED`) or unreachable (`SSH_UNREACHABLE`), it fails immediately.

Prefer `Windows Terminal + ssh` inside the innermost Windows host for native OSC 52, UTF-8, and no QuickEdit freeze.

## 1. Deploy Remote Session-1 Daemon Once

Ensure passwordless SSH works to jump host A (e.g. via RustDesk TCP tunnel on `127.0.0.1:4456`) and Session 1 is logged in on A:

```powershell
clip-shell remote setup --ssh SWMaster@127.0.0.1 --ssh-port 4456
```

This compiles `clip-shell-win32-<hash>.exe` locally (`csc.exe`), verifies SSH, expands the remote dir (default `%USERPROFILE%\.clip-shell`), uploads the exe + `start-daemon.cmd` (`--idle-ms 0`), creates/updates Scheduled Task `ClipShellDaemon` (`/sc onlogon /it /f`), gracefully calls `/shutdown` + cleans stale `clip-shell-win32-*.exe` / `daemon.json`, runs `schtasks /run`, opens the local SSH tunnel, and strictly verifies the `/health` hash (`REMOTE_SETUP_FAILED` on mismatch).

## 2. Bind Default Profile & Target Selection

```powershell
clip-shell windows --ssh SWMaster@127.0.0.1 --ssh-port 4456 --filter mstsc
clip-shell profile set a2-pd `
  --ssh SWMaster@127.0.0.1 `
  --ssh-port 4456 `
  --window "mstsc" `
  --shell linux-osc52 `
  --paste shift-insert `
  --paste-delay-ms 800 `
  --enter-delay-ms 150 `
  --default
```

Once a default profile is set, omit SSH/target flags on daily commands. Override with `-t / --target <spec>` (`hwnd:<n>`, profile name, or window title substring / `/regex/`).
Precedence: `--hwnd <n>` → `--profile/-p <name>` → `--window <pattern>` → `--target/-t <spec>` → default profile.

- `--ssh` accepts `user@host`, `host`, `user@host:port`, `ssh://user@host:port` (explicit `--ssh-port` overrides).
- Optional SSH flags: `--ssh-identity <path>` (`--clear-ssh-identity`), `--ssh-remote-dir <dir>` (`--clear-ssh-remote-dir`), `--ssh-task-name <name>` (`--clear-ssh-task-name`), `--ssh-connect-timeout <sec>` (`--clear-ssh-connect-timeout`).
- Paste modes (keyboard only; mouse clicking and `right-click` are removed): `shift-insert` (default, best for nested RDP), `ctrl-v`, `ctrl-shift-v`.
- Deep multi-hop RDP tuning: start `--paste-delay-ms 700–1200`, `--enter-delay-ms 150–250` (for payloads > 1024 bytes, both client and daemon auto-widen enter delay by ~300 ms/KB up to 5000 ms); lower `--max-bytes` (e.g. `24000`) or `--chunk-bytes` (e.g. `16384`) if an intermediate hop throttles large clipboard payloads.
- Other profile options: `--cwd <dir>` (`--clear-cwd`), `--copy-keys <specs>` (for `--shell linux-copy`), `--allow-non-linux` / `--clear-allow-non-linux`.

## 3. Probe Channel

```powershell
clip-shell probe
```

- `linux-osc52` (default): native OSC 52 terminals (Windows Terminal + `ssh`, auto tmux passthrough).
- `linux-copy`: fallback when OSC 52 is disabled; triggers `--copy-keys` (`ctrl+shift+a,ctrl+shift+c`).
- `powershell`: legacy remote Windows PowerShell mode only (high-level ops require Linux).

## 4. Execute Commands (`exec`)

Exactly **one** command source: `--cmd <str>`, `--command-file <path>`, `--base64 <b64>`, or `stdin` (multiple explicit sources exit `2`).

```powershell
clip-shell exec --cmd "hostname; id; uptime"
clip-shell exec --cwd /srv/app --command-file .\check.sh --timeout 30
clip-shell exec --cwd /srv/app --base64 "<utf8-b64>" --truncate tail --out-file .\run.log

@'
set -euo pipefail
git status -s
git log -n 5 --oneline
'@ | clip-shell exec --cwd /srv/app
```

- On **Windows PowerShell 5.1**, use `--command-file` or `--base64` for non-ASCII (Chinese) or complex quoting to avoid pipe ANSI mojibake.
- Key flags: `--cwd <dir>`, `--raw-eol` (default normalizes BOM + CRLF → LF), `--truncate middle|tail|head` (default `middle`), `--max-chars <n>` (compact budget, default `16000`; `--json` is lossless), `--max-bytes <n>` (remote cap, default `48000`), `--out-file <local>` (atomic full save + last 20 lines summary), `--no-enter` (paste without executing).

## 5. Linux High-Level File, Search & Transfer Ops

```powershell
clip-shell ls [path] [--all] [--limit <n>]
clip-shell read <path> [--start <line>] [--end <line>] [--max-chars <n>]
clip-shell write <path> [--file <local> | stdin] [--create-only] [--expected-version <v>] [--raw-eol] [--no-mkdirp]
clip-shell edit <path> [--file <local-json> | stdin] [--expected-version <v>]
clip-shell search <pattern> [path] [--glob <pat>] [-F|--fixed] [-i|--ignore-case] [--max-results <n>] [--timeout <sec>]
clip-shell grep <pattern> [path]   # alias of search
clip-shell pull <remote-path> [local-path] [--max-bytes <n>] [--chunk-bytes <n>]
clip-shell push <local-path> <remote-path> [--create-only] [--expected-version <v>] [--no-mkdirp] [--max-bytes <n>] [--chunk-bytes <n>]
```

- `edit` accepts `{"edits":[{"target":"...","replacement":"...","replaceAll":false}]}` or a single `{"target":"...","replacement":"..."}` (atomic via remote `python3`, returns unified diff).
- Default timeout for high-level ops is `45s` (explicit `--timeout` wins; `search` adds its own budget), with trimmed per-op Python helpers for `ls`/`read`/`search`.
- `pull` / `push`: default cap `2 MiB`, single round-trip when `<= 24 KB`, chunked Base64 + `sha256` verified otherwise.
- Exit codes: **`0`** success (incl. `search`/`grep` 0 matches), **`1`** remote failure / timeout / guard block / refusal (`FS_NOT_FOUND`, `FS_STALE_VERSION`, `FS_EDIT_NOT_FOUND`, `FS_AMBIGUOUS_EDIT`, `TRANSFER_TOO_LARGE`, `LOCAL_WINDOWS_SHELL_BLOCKED`), **`2`** usage or SSH/bridge error (`SSH_REQUIRED`, `SSH_UNREACHABLE`, `REMOTE_DAEMON_UNAVAILABLE`, `USAGE_ERROR`).
- Short flags: `-t/--target`, `-p/--profile`, `-F/--fixed`, `-i/--ignore-case`, `-h/--help`. Per-command help: `clip-shell help <command>`.

## 6. Remote Daemon, Tunnel, Capture & Recovery

```powershell
clip-shell daemon status|start|stop|restart [--remote] [--json]
clip-shell capture [--no-focus] [--out <path>]
clip-shell keys "ctrl+c"
clip-shell clipboard get
clip-shell history --limit 20
```

- `daemon stop|restart` only manages the local `ssh -N -L` tunnel unless `--remote` is passed to shut down the remote Session-1 daemon.
- Ctrl+C (`SIGINT`/`SIGTERM`) sends a best-effort `/cancel` over the tunnel to preempt an in-flight paste/enter wait; read-only actions bypass the daemon UI thread, and `/health` reports `bridgeBusy`.
- `capture` and timeout screenshots return PNG bytes as Base64 over the tunnel and save locally.

## Safety, Cleanup & Escalation Rules

- **Strict SSH only**: Never ask for or expect local desktop fallback. On `SSH_REQUIRED`, `SSH_UNREACHABLE`, or `REMOTE_DAEMON_UNAVAILABLE`, immediately report the error to the user (check TCP tunnel, SSH auth, or Session-1 login / `clip-shell remote setup`).
- **0ms Polyglot guard**: Every Linux command starts with `: && [ -d /proc ] && sh -c '...' _ <runId> <cmdB64>` plus `uname -s` check. Never pass `--force-window` or `--allow-non-linux` unless explicitly requested.
- **No dangerous overrides**: Never bypass `DANGEROUS_COMMAND_BLOCKED` with `--allow-dangerous` without explicit user approval; use `--no-enter` for human review.
- **Fast escalation on window state issues**: On timeout, `FOCUS_LOST`, or `LOCAL_WINDOWS_SHELL_BLOCKED`, inspect the returned `screenshotPath` (and `lastClipboardPreview`) and alert the user to verify the nested `mstsc` window on jump host A is unminimized and focused on a Linux prompt.
- **Zero-pollution clipboard (on jump host A)**: `clip-shell` sets `CanIncludeInClipboardHistory = 0` and `CanUploadToCloudClipboard = 0`, snapshots common formats (up to `20 MiB`), and restores/empties only if the clipboard still holds its own payload/result.
- **Remote temp files**: `/tmp/cs_<runId>.sh` is removed immediately after execution; `/tmp/cs_<runId>.log` is removed unless output exceeded `--max-bytes`. `write`/`edit`/`push` clean up sibling `.cs-tmp-*`/`.cs-push-*` files on error or checksum mismatch.
