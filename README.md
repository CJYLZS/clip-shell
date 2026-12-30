# clip-shell

零依赖的 Windows 本地桥接工具（**CLI + Agent Skill + MCP Server**），专为 **RustDesk → 多层 RDP 嵌套终端**（剪贴板双向互通、无法直连 SSH）场景设计。

AI 通过本机 Windows 剪贴板向目标窗口粘贴单行 Base64 封装命令，远端执行后用 **OSC 52**（或复制缓冲 / PowerShell `Set-Clipboard`）将**完整 stdout/stderr 与精确退出码**回传本机；超时或异常时自动对目标窗口进行 DPI 感知截图兜底。

## 为什么远程终端优先选「Windows Terminal + `ssh`」而不是 `cmd.exe`？

在远程 RDP 跳板主机桌面里连最内层 Linux 服务器时，终端可靠性排序：

1. **Windows Terminal + `ssh`（强烈推荐）**
   - 原生支持 **OSC 52** 写剪贴板（`linux-osc52` 模式无需模拟选中复制，零误差、毫秒级回传）。
   - 默认 UTF-8，中文与多字节字符不乱码。
   - **没有传统 `cmd.exe` 的 QuickEdit（快速编辑）误点击卡死问题**——不会因为焦点点击把远程进程挂起。
   - 粘贴键推荐 `--paste shift-insert` 或 `--paste ctrl-shift-v`。
2. **MobaXterm / Xshell / PuTTY**
   - 可靠性也不错，但需确认设置中开启「允许远端程序访问剪贴板（OSC 52）」；若未开启，可改用 `--shell linux-copy`。
3. **尽量避开旧版 `cmd.exe`**
   - 默认 GBK（CP936）易乱码；QuickEdit 模式下点一下窗口就会冻结输出直到按回车；且老版 conhost 对 OSC 52 支持不全。

## 快速开始

### 1. 安装本地短命令（可选）

```powershell
node .\bin\clip-shell.mjs install-shim
```

之后可直接在终端使用 `clip-shell` 和 `clip-shell-mcp`（位于 `%USERPROFILE%\.local\bin`）。

### 2. 查找目标窗口

```powershell
clip-shell windows --filter RustDesk
```

### 3. 绑定 Profile

```powershell
clip-shell profile set corp-rdp `
  --window "<rustdesk-id>@<host> - Remote Desktop" `
  --shell linux-osc52 `
  --paste shift-insert `
  --focus-click 0.5,0.5 `
  --default
```

> - 若目标终端不支持 OSC 52，将 `--shell` 改为 `linux-copy`，并可指定 `--copy-keys ctrl+shift+a,ctrl+shift+c`。
> - 若直接在远端 Windows PowerShell 里执行，将 `--shell` 改为 `powershell`、`--paste ctrl-v`。
> - 若粘贴前需要点一下窗口内的终端区域，可加 `--focus-click 0.5,0.5`（点击会先于剪贴板同步执行，避免冷聚焦丢首条命令）。
> - 若远端跳板桌面里的 RDP 窗口（`mstsc`）可能被其他窗口遮挡或最小化，可通过 `--pre-exec <cmd>` 配置前置钩子（例如经 SSH 隧道触发 Session 1 交互式计划任务将 `mstsc` 置顶；超时可用 `--pre-exec-timeout-ms` 调整，单次跳过可用 `--no-pre-exec`，清除可用 `--clear-pre-exec`）。
>
> - 若 RustDesk 反向剪贴板偶发丢包，可通过 `--clipboard-read-cmd <cmd>` 配置回退读取命令（本地剪贴板未命中时每秒兜底直读远端 Session 1 剪贴板；单次跳过可用 `--no-clipboard-read-cmd`，清除可用 `--clear-clipboard-read-cmd`）。
>
> 示例（在跳板机已部署 `ClipShell-RaiseRDP` 与 `ClipShell-ReadClip` 计划任务时）：
>
> ```powershell
> clip-shell profile set corp-rdp `
>   --pre-exec 'ssh -i C:\Users\<local-user>\.ssh\id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=5 -p 2222 <jump-user>@127.0.0.1 C:\Users\<jump-user>\.clip-shell\trigger-raise-rdp.exe' `
>   --pre-exec-timeout-ms 8000 `
>   --clipboard-read-cmd 'ssh -i C:\Users\<local-user>\.ssh\id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=5 -p 2222 <jump-user>@127.0.0.1 C:\Users\<jump-user>\.clip-shell\trigger-read-clip.exe'
> ```

### 4. 连通性探测（先把远程终端窗口切到前台且处于提示符状态）

```powershell
clip-shell probe
```

### 5. 执行命令

```powershell
# 单条命令
clip-shell exec --cmd "hostname; id; uptime"

# 从文件执行复杂脚本
clip-shell exec --command-file .\check.sh --timeout 30

# 高危命令只粘贴不回车，人工目视核对后再按回车
clip-shell exec --cmd "rm -rf /tmp/old-cache" --no-enter
```

### 6. 其他常用命令

```powershell
# DPI 感知窗口截图（--no-focus 可不抢焦点后台截）
clip-shell capture --no-focus

# 发送硬件扫描码按键（发前严格校验焦点 HWND）
clip-shell keys "ctrl+c"
clip-shell keys "ctrl+c,enter"

# 剪贴板读写与审计历史
clip-shell clipboard get
clip-shell history --limit 20
```

## 安全护栏

- **焦点严格校验**：每次粘贴、按回车、发快捷键前均校验 `GetForegroundWindow() == targetHwnd`，焦点漂移立即中止，防止敲错窗口。
- **高危命令拦截**：默认拦截 `rm -rf`、`mkfs`、`dd if=`、`shutdown/reboot`、`Remove-Item -Recurse -Force`、`format C:` 等破坏性命令，未传 `--allow-dangerous` 或 `--no-enter` 时在**触碰剪贴板和窗口之前**直接拒绝。
- **无自匹配标记**：封装命令通过 `printf` / `-f` 动态拼接 `===CS_RES:<id>:` 与 `===CS_END:<id>===`，剪贴板轮询绝不会误匹配刚粘贴出去的命令文本。
- **完整审计日志**：所有 `exec` 和 `keys` 操作自动追加至 `.clip-shell/history.jsonl`。

## MCP Server 接入配置

在支持 stdio MCP 的客户端（Antigravity / Claude Desktop / DSH 等）中添加：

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

暴露的工具：`clip_shell_windows`、`clip_shell_probe`、`clip_shell_exec`、`clip_shell_capture`、`clip_shell_keys`、`clip_shell_clipboard`（截图与超时截图会直接返回 `image/png` 内容块供多模态模型直接查看）。

## 测试

```powershell
npm test
```
