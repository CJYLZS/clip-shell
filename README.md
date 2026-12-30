# clip-shell

零依赖的 Windows 远程终端桥接工具（**CLI + Agent Skill + MCP Server**），专为 **跳板机 A（OpenSSH）→ 多层 RDP 嵌套终端**（剪贴板双向互通、无法直连内层 Linux SSH）场景设计，**优先面向远端 Linux shell**。

采用**纯 SSH 远端 Session-1 Daemon 架构（Option C）**：
- **本机零桌面干扰**：本机 `clip-shell` 只通过持久 SSH 隧道（`ssh -N -L`）向跳板机 A 的 Session-1 Daemon 发 HTTP+JSON 请求，**彻底移除所有鼠标点击代码与本地 Win32/PowerShell 兜底路径**——本机绝不动鼠标、不抢前台焦点、不碰本地剪贴板，甚至不需要打开 RustDesk 远程桌面画面。
- **SSH 强校验不回退**：未配置 SSH 直接报 `SSH_REQUIRED`，SSH 隧道不可达立刻报 `SSH_UNREACHABLE`，远端 Daemon 未就绪报 `REMOTE_DAEMON_UNAVAILABLE`，绝不静默回退到本机操作。
- **远端精确安全执行**：AI 将带 **0ms Polyglot 语法级防误执行守卫** 的单行 Base64 封装命令写入跳板机 A 剪贴板，纯键盘激活 `mstsc`（`Shift+Insert` / `Ctrl+V` / `Ctrl+Shift+V` + `Enter`），内层 Linux 执行后通过 **OSC 52**（或复制缓冲 / PowerShell `Set-Clipboard`）回传完整 stdout/stderr 与精确退出码；依托 `WM_CLIPBOARDUPDATE` 零锁监听与多格式快照实现高频低延迟、零剪贴板污染。

## 为什么最内层终端优先选「Windows Terminal + `ssh`」而不是 `cmd.exe`？

1. **Windows Terminal + `ssh`（强烈推荐）**
   - 原生支持 **OSC 52** 写剪贴板（`linux-osc52` 模式无需模拟选中复制，零误差、毫秒级回传）。
   - 默认 UTF-8，中文与多字节字符不乱码。
   - 无旧版 `cmd.exe` 的 QuickEdit 卡死问题；粘贴键推荐 `--paste shift-insert` 或 `--paste ctrl-shift-v`。
2. **MobaXterm / Xshell / PuTTY**
   - 需开启「允许远端程序访问剪贴板（OSC 52）」；否则可改用 `--shell linux-copy`。
3. **尽量避开旧版 `cmd.exe`**
   - 默认 GBK 易乱码，QuickEdit 易冻结输出，conhost 对 OSC 52 支持不全。

## 快速开始

### 1. 安装本地短命令（可选）

```powershell
node .\bin\clip-shell.mjs install-shim
```

之后可直接在终端使用 `clip-shell` 和 `clip-shell-mcp`（位于 `%USERPROFILE%\.local\bin`）。

### 2. 一键部署远端 Session-1 Daemon 到跳板机 A

确保本机可通过免密 SSH 连上跳板机 A（例如通过 RustDesk TCP 隧道映射的 `127.0.0.1:4456`），且跳板机 A 的 Session 1 已登录桌面：

```powershell
clip-shell remote setup --ssh SWMaster@127.0.0.1 --ssh-port 4456
```

`remote setup` 会自动完成：
1. 本机用自带 `csc.exe` 预编译零依赖 `clip-shell-win32-<hash>.exe`（仅 `System` 等 5 个 .NET 4.x 内置引用）；
2. 校验 SSH 连通性（失败直接报 `SSH_UNREACHABLE`）；
3. 展开远端数据目录（默认 `%USERPROFILE%\.clip-shell`），按字节大小幂等上传 exe 与 `start-daemon.cmd`（`--idle-ms 0` 常驻）；
4. 创建/更新交互式计划任务（默认 `ClipShellDaemon`，`/sc onlogon /it /f`），按「优雅 `/shutdown` → SSH 清理旧 `clip-shell-win32-*.exe` 与 `daemon.json` → `schtasks /run`」顺序切换版本；
5. 建立本机持久 SSH 转发隧道并严格校验 `/health` 返回的 `hash`（不一致直接抛 `REMOTE_SETUP_FAILED`）。

### 3. 查找跳板机 A 上的窗口并绑定默认 Profile

```powershell
# 列出跳板机 A Session 1 上的可见窗口（不会触碰本机窗口）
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

> - 设好默认 Profile 后，日常命令**无需重复写 SSH 或目标**。
> - `--ssh` 支持 `user@host`、`host`、`user@host:port`、`ssh://user@host:port`（显式 `--ssh-port` 优先，默认 `22`）。
> - 其他 SSH 选项：`--ssh-identity <path>`（清除 `--clear-ssh-identity`）、`--ssh-remote-dir <dir>`（清除 `--clear-ssh-remote-dir`）、`--ssh-task-name <name>`（清除 `--clear-ssh-task-name`）、`--ssh-connect-timeout <sec>`（清除 `--clear-ssh-connect-timeout`）。
> - 仅支持纯键盘粘贴模式：`--paste shift-insert | ctrl-v | ctrl-shift-v`（已移除鼠标点击与 `right-click`）。
> - 其他 Profile 选项：`--cwd <dir>`（`--clear-cwd`）、`--paste-delay-ms <ms>`（默认 `350`）、`--enter-delay-ms <ms>`（默认 `50`）、`--copy-keys <specs>`、`--allow-non-linux` / `--clear-allow-non-linux`。

### 4. 目标选择模型（`-t / --target`）

解析优先级：`--hwnd <n>` → `--profile/-p <name>` → `--window <pattern>` → `--target/-t <spec>` → 默认 Profile。其中 `<spec>` 按以下顺序识别：
1. `hwnd:<n>`：精确匹配远端窗口句柄；
2. 已配置的 Profile 名：继承该 Profile 的 SSH 与窗口配置；
3. 否则当作窗口标题子串 / `/regex/` 直接匹配跳板机 A 上的可见窗口（多窗口命中会报错并列出候选）。

```powershell
clip-shell ls /srv/app -t a2-pd
clip-shell exec -t mstsc --ssh SWMaster@127.0.0.1 --ssh-port 4456 --cmd uptime
clip-shell capture -t hwnd:197432
```

### 5. 连通性探测

```powershell
clip-shell probe
```

### 6. 执行命令（单行与多行输入）

`exec` 支持**四选一**的命令来源（`--cmd`、`--command-file`、`--base64`、或 `stdin`，同时传入多个显式来源会报错退出 `2`）：

```powershell
# 单条命令
clip-shell exec --cmd "hostname; id; uptime"

# 指定远端工作目录并从文件执行复杂多行脚本
clip-shell exec --cwd /srv/app --command-file .\check.sh --timeout 30

# 通过 stdin 传入多行脚本
@'
set -euo pipefail
git status -s
git log -n 5 --oneline
'@ | clip-shell exec --cwd /srv/app

# Windows PowerShell 5.1 含中文或复杂引号时推荐 --base64（避免管道 ANSI 乱码）
clip-shell exec --base64 "ZWNobyAi5L2g5aW9Ig=="

# 输出截断策略与完整日志本地落盘
clip-shell exec --cmd "journalctl -n 500" --truncate tail --max-chars 16000 --out-file .\run.log

# 高危命令只粘贴不回车，人工目视核对后再按回车
clip-shell exec --cmd "rm -rf /tmp/old-cache" --no-enter
```

常用增强参数：`--raw-eol`（保留 BOM/CRLF，默认规范化为 LF）、`--truncate middle|tail|head`（默认 `middle` 40%/60%）、`--max-chars <n>`（紧凑模式字符上限，默认 `16000`；`--json` 始终无损）、`--max-bytes <n>`（远端截断上限，默认 `48000`；超限完整日志留在远端 `/tmp/cs_<runId>.log`）、`--out-file <local>`（原子写入完整输出并打印摘要 + 最后 20 行）。

### 7. Linux 高阶文件与检索命令

统一退出码：`0` 成功（含 `search` 0 匹配）、`1` 远端失败/超时/拦截/拒绝、`2` 参数错误/SSH 或桥接错误；默认超时 `45s`（显式 `--timeout` 优先，`search` 会额外留出检索预算），并按操作精简下发的 Python helper：

```powershell
clip-shell ls
clip-shell ls /srv/app --all --limit 200
clip-shell read /srv/app/config.yaml --start 1 --end 120
clip-shell write /srv/app/check.sh --file .\check.sh --create-only
@'
{"edits":[{"target":"port: 8000","replacement":"port: 9000"}]}
'@ | clip-shell edit /srv/app/config.yaml --expected-version <v>
clip-shell search "CUDA_VISIBLE_DEVICES" /srv/app --glob "*.py" -i --max-results 50
clip-shell grep -F "exact_symbol" /srv/app
clip-shell pull /srv/app/run.log .\run.log
clip-shell push .\patch.diff /srv/app/patch.diff --create-only
```

### 8. SSH 隧道、远端 Daemon 与其他命令

```powershell
# 查看/拉起/停止/重启（stop/restart 默认只断开本机隧道；加 --remote 才会关闭远端 daemon）
clip-shell daemon status
clip-shell daemon start
clip-shell daemon restart --remote
clip-shell daemon stop

# 远端窗口截图（PNG 通过 Base64 回传并原子落盘本机；--no-focus 不抢远端焦点）
clip-shell capture --no-focus

# 发送硬件扫描码按键（纯键盘，发前严格校验远端焦点 HWND）
clip-shell keys "ctrl+c"
clip-shell keys "ctrl+c,enter"

# 读写跳板机 A 的剪贴板、本地审计历史与分命令帮助
clip-shell clipboard get
clip-shell history --limit 20
clip-shell help remote
clip-shell help exec
```

## 安全保护与零污染剪贴板

- **纯 SSH 隔离与强错误码**：本机永远不执行任何本地 Win32 操作；缺少 SSH 报 `SSH_REQUIRED`（exit `2`），SSH 断连/认证失败报 `SSH_UNREACHABLE`，远端 Session-1 Daemon 未就绪报 `REMOTE_DAEMON_UNAVAILABLE`。
- **无鼠标点击**：`src/win32-daemon.cs` 已彻底删除 `SetCursorPos`、`MOUSEINPUT`、`MOUSEEVENTF_*`、`ClickAt` 等全部鼠标代码与 `win32.ps1` 本地兜底脚本（保留 `InputAbiPad` 以维持 x64 `sizeof(INPUT) == 40` / x86 `28`）；纯靠 `SW_RESTORE` + `AttachThreadInput` + `SetForegroundWindow` 激活目标窗口并发送键盘粘贴与回车。
- **0ms Polyglot 语法级防误执行守卫**：Linux 封装命令统一以 `: && [ -d /proc ] && sh -c '...' _ <runId> <cmdB64>` 开头，且 `sh -c` 单引号体内不含单引号。误粘贴到 `cmd.exe` 静默无操作；误粘贴到 PowerShell 5.1/7 直接报 `ParserError` 零执行；内层 `uname -s` 校验继续拦截 Git Bash / MSYS2（可用 `--allow-non-linux` 跳过）。
- **远端 shell 窗口拦截**：当目标为 Linux 模式但选中了跳板机 A 上的 `cmd` / `powershell` / `pwsh` 窗口时，在触碰剪贴板之前直接返回 `LOCAL_WINDOWS_SHELL_BLOCKED`（确有需要可传 `--force-window`）。
- **剪贴板零污染与精准清理**：写入与还原时设置 `CanIncludeInClipboardHistory = 0`、`CanUploadToCloudClipboard = 0`；执行前快照常见 HGLOBAL 格式（上限 `20 MiB`）；结束后仅当剪贴板仍是本次 payload 或含本次 `===CS_RES:<runId>:` 标记时才还原/清空，避免覆盖用户新复制的内容。
- **低延迟与可靠性机制**：
  - 跳板机 A 常驻 Session-1 Daemon + 本机持久 `ssh -N -L` 隧道（复用隧道无重复 SSH 握手开销，热态 `listWindows` < 500ms）；`daemonRequest` 禁用连接池（`agent: false` + `Connection: 'close'`）防止 `daemon stop` 挂起，Windows 下用 `taskkill.exe` 回收隧道进程。
  - `WM_CLIPBOARDUPDATE` + `GetClipboardSequenceNumber()` 零锁等待；只读 action 绕过 UI 线程，`/health` 暴露 `bridgeBusy`。
  - CLI 绑定 `SIGINT`/`SIGTERM` 发送 best-effort `/cancel`，可抢占远端正在等待的 `paste`/`enter` 延时。
  - 长负载动态 `enterDelayMs`：payload 超过 `1024` 字节时按约 `300ms/KB` 自动放宽（上限 `5000ms`），客户端与 Daemon 双端对齐。
- **远端临时文件**：`/tmp/cs_<runId>.sh` 执行完立即删除；`/tmp/cs_<runId>.log` 在未超 `--max-bytes` 时删除，超限时保留供排查/拉取。

## MCP Server 接入配置

```json
{
  "mcpServers": {
    "clip-shell": {
      "command": "node",
      "args": ["C:\\path\\to\\clip-shell\\bin\\clip-shell-mcp.mjs"]
    }
  }
}
```

暴露的 **13 个工具**：
- 基础与远端 GUI：`clip_shell_windows`、`clip_shell_probe`、`clip_shell_exec`、`clip_shell_capture`、`clip_shell_keys`、`clip_shell_clipboard`（全部支持 `ssh`、`sshPort`、`sshIdentity`、`sshRemoteDir`、`sshTaskName`、`sshConnectTimeoutSec` 与 `profile`/`target`；截图与超时截图通过 Base64 回传为 `image/png` 内容块）。
- Linux 高阶操作：`clip_shell_ls`、`clip_shell_read`、`clip_shell_write`、`clip_shell_edit`、`clip_shell_search`、`clip_shell_pull`、`clip_shell_push`。

## 测试

```powershell
npm test
```

包含协议守卫（真实 `cmd.exe`/`powershell.exe`/WSL）、高阶文件操作、`runner` 与 CLI/MCP 负向强校验测试，以及基于临时 WSL OpenSSH 服务的端到端测试（临时编译 `clip-shell-win32-<hash>.exe`、反向隧道转发、中文剪贴板往返、Base64 PNG 截图验证与无残留自动清理）。
