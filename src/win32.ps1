param(
    [Parameter(Mandatory=$true)][string]$ReqFile,
    [Parameter(Mandatory=$true)][string]$ResFile
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Result($obj) {
    $json = $obj | ConvertTo-Json -Depth 10 -Compress
    [System.IO.File]::WriteAllText($ResFile, $json, $utf8NoBom)
}

$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class RemoteOpsWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool EmptyClipboard();

    [DllImport("user32.dll")]
    public static extern bool IsClipboardFormatAvailable(uint format);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr GetClipboardData(uint uFormat);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

    [DllImport("user32.dll")]
    public static extern IntPtr GetOpenClipboardWindow();

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GlobalUnlock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GlobalFree(IntPtr hMem);

    public const uint CF_UNICODETEXT = 13;
    public const uint GMEM_MOVEABLE = 0x0002;

    public const int SW_RESTORE = 9;
    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const uint PW_RENDERFULLCONTENT = 2;

    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;

    public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    public class WindowInfo {
        public long hwnd;
        public uint pid;
        public string processName;
        public string title;
        public bool minimized;
        public int left;
        public int top;
        public int width;
        public int height;
    }

    public static void EnableDpiAwareness() {
        try {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
                SetProcessDPIAware();
            }
        } catch {
            try { SetProcessDPIAware(); } catch { }
        }
    }

    public static RECT GetBounds(IntPtr hwnd) {
        RECT r;
        try {
            int hr = DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
            if (hr == 0 && r.Right > r.Left && r.Bottom > r.Top) {
                return r;
            }
        } catch { }
        GetWindowRect(hwnd, out r);
        return r;
    }

    public static List<WindowInfo> ListWindows() {
        var list = new List<WindowInfo>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len <= 0) return true;
            var sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            if (string.IsNullOrWhiteSpace(title)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string pname = "";
            try {
                pname = Process.GetProcessById((int)pid).ProcessName;
            } catch { }
            RECT r = GetBounds(hWnd);
            list.Add(new WindowInfo {
                hwnd = hWnd.ToInt64(),
                pid = pid,
                processName = pname,
                title = title,
                minimized = IsIconic(hWnd),
                left = r.Left,
                top = r.Top,
                width = Math.Max(0, r.Right - r.Left),
                height = Math.Max(0, r.Bottom - r.Top)
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }

    public static bool FocusWindow(IntPtr hWnd, bool restore) {
        if (!IsWindow(hWnd)) return false;
        if (restore && IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_RESTORE);
            Thread.Sleep(120);
        }
        if (GetForegroundWindow() == hWnd) return true;

        uint fgPid;
        IntPtr fg = GetForegroundWindow();
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint curThread = GetCurrentThreadId();
        uint targetPid;
        uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);

        bool attachedFg = false;
        bool attachedTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) {
                attachedFg = AttachThreadInput(curThread, fgThread, true);
            }
            if (targetThread != 0 && targetThread != curThread) {
                attachedTarget = AttachThreadInput(curThread, targetThread, true);
            }
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
            if (attachedFg) AttachThreadInput(curThread, fgThread, false);
        }

        Thread.Sleep(120);
        if (GetForegroundWindow() == hWnd) return true;

        // Fallback when Windows foreground lock refuses Attempt 1: Z-order nudge
        fg = GetForegroundWindow();
        fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        attachedFg = false;
        attachedTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) {
                attachedFg = AttachThreadInput(curThread, fgThread, true);
            }
            if (targetThread != 0 && targetThread != curThread) {
                attachedTarget = AttachThreadInput(curThread, targetThread, true);
            }
            SetWindowPos(hWnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            SetWindowPos(hWnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
            if (attachedFg) AttachThreadInput(curThread, fgThread, false);
        }

        Thread.Sleep(120);
        return GetForegroundWindow() == hWnd;
    }

    private static bool IsExtendedVk(ushort vk) {
        switch (vk) {
            case 0x21: // PRIOR (PgUp)
            case 0x22: // NEXT (PgDn)
            case 0x23: // END
            case 0x24: // HOME
            case 0x25: // LEFT
            case 0x26: // UP
            case 0x27: // RIGHT
            case 0x28: // DOWN
            case 0x2D: // INSERT
            case 0x2E: // DELETE
            case 0xA3: // RCONTROL
            case 0xA5: // RMENU
                return true;
            default:
                return false;
        }
    }

    private static INPUT MakeKeyInput(ushort vk, bool keyUp) {
        ushort scan = (ushort)MapVirtualKey(vk, 0);
        uint flags = 0;
        if (IsExtendedVk(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
        if (keyUp) flags |= KEYEVENTF_KEYUP;
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.U.ki = new KEYBDINPUT {
            wVk = vk,
            wScan = scan,
            dwFlags = flags,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        return inp;
    }

    private static INPUT MakeUnicodeInput(char ch, bool keyUp) {
        uint flags = KEYEVENTF_UNICODE | (keyUp ? KEYEVENTF_KEYUP : 0);
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.U.ki = new KEYBDINPUT {
            wVk = 0,
            wScan = ch,
            dwFlags = flags,
            time = 0,
            dwExtraInfo = IntPtr.Zero
        };
        return inp;
    }

    public static void KeyTap(ushort vk, bool unused, int holdMs) {
        SendInput(1, new INPUT[] { MakeKeyInput(vk, false) }, Marshal.SizeOf(typeof(INPUT)));
        if (holdMs > 0) Thread.Sleep(holdMs);
        SendInput(1, new INPUT[] { MakeKeyInput(vk, true) }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendChord(ushort[] mods, ushort key, int holdMs) {
        int size = Marshal.SizeOf(typeof(INPUT));
        for (int i = 0; i < mods.Length; i++) {
            SendInput(1, new INPUT[] { MakeKeyInput(mods[i], false) }, size);
            Thread.Sleep(15);
        }
        SendInput(1, new INPUT[] { MakeKeyInput(key, false) }, size);
        Thread.Sleep(Math.Max(20, holdMs));
        SendInput(1, new INPUT[] { MakeKeyInput(key, true) }, size);
        Thread.Sleep(15);
        for (int i = mods.Length - 1; i >= 0; i--) {
            SendInput(1, new INPUT[] { MakeKeyInput(mods[i], true) }, size);
            Thread.Sleep(10);
        }
    }

    public static void SendUnicodeText(string text) {
        if (string.IsNullOrEmpty(text)) return;
        int size = Marshal.SizeOf(typeof(INPUT));
        foreach (char ch in text) {
            if (ch == '\r') continue;
            if (ch == '\n') {
                KeyTap(0x0D, false, 20);
                continue;
            }
            SendInput(1, new INPUT[] { MakeUnicodeInput(ch, false) }, size);
            Thread.Sleep(6);
            SendInput(1, new INPUT[] { MakeUnicodeInput(ch, true) }, size);
            Thread.Sleep(6);
        }
    }

    public static void ClickAt(int x, int y, bool rightButton) {
        SetCursorPos(x, y);
        Thread.Sleep(35);
        int size = Marshal.SizeOf(typeof(INPUT));
        INPUT down = new INPUT();
        down.type = INPUT_MOUSE;
        down.U.mi = new MOUSEINPUT {
            dwFlags = rightButton ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN
        };
        INPUT up = new INPUT();
        up.type = INPUT_MOUSE;
        up.U.mi = new MOUSEINPUT {
            dwFlags = rightButton ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP
        };
        SendInput(1, new INPUT[] { down }, size);
        Thread.Sleep(25);
        SendInput(1, new INPUT[] { up }, size);
        Thread.Sleep(40);
    }

    public static void CaptureWindow(IntPtr hWnd, string outPath, bool noFocus) {
        RECT r = GetBounds(hWnd);
        int w = r.Right - r.Left;
        int h = r.Bottom - r.Top;
        if (w <= 0 || h <= 0) {
            throw new Exception("Window has zero size (minimized or hidden): " + w + "x" + h);
        }
        using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
            using (Graphics g = Graphics.FromImage(bmp)) {
                if (noFocus) {
                    IntPtr hdc = g.GetHdc();
                    try {
                        bool ok = PrintWindow(hWnd, hdc, PW_RENDERFULLCONTENT);
                        if (!ok) {
                            PrintWindow(hWnd, hdc, 0);
                        }
                    } finally {
                        g.ReleaseHdc(hdc);
                    }
                } else {
                    g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
                }
            }
            string dir = System.IO.Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) {
                System.IO.Directory.CreateDirectory(dir);
            }
            bmp.Save(outPath, ImageFormat.Png);
        }
    }

    private static string DescribeClipboardOwner() {
        try {
            IntPtr owner = GetOpenClipboardWindow();
            if (owner == IntPtr.Zero) return "owner=none";
            uint pid;
            GetWindowThreadProcessId(owner, out pid);
            string pname = "";
            try { pname = Process.GetProcessById((int)pid).ProcessName; } catch { }
            return "owner_hwnd=" + owner.ToInt64() + " pid=" + pid + " proc=" + pname;
        } catch {
            return "owner=unknown";
        }
    }

    public static string GetClipboardTextRetry() {
        for (int i = 0; i < 30; i++) {
            if (OpenClipboard(IntPtr.Zero)) {
                try {
                    if (!IsClipboardFormatAvailable(CF_UNICODETEXT)) {
                        return "";
                    }
                    IntPtr hData = GetClipboardData(CF_UNICODETEXT);
                    if (hData == IntPtr.Zero) {
                        return "";
                    }
                    IntPtr ptr = GlobalLock(hData);
                    if (ptr == IntPtr.Zero) {
                        return "";
                    }
                    try {
                        return Marshal.PtrToStringUni(ptr) ?? "";
                    } finally {
                        GlobalUnlock(hData);
                    }
                } finally {
                    CloseClipboard();
                }
            }
            Thread.Sleep(50);
        }
        throw new Exception("CLIPBOARD_LOCKED: failed to read clipboard after retries (" + DescribeClipboardOwner() + ")");
    }

    public static void SetClipboardTextRetry(string text) {
        for (int i = 0; i < 30; i++) {
            if (OpenClipboard(IntPtr.Zero)) {
                try {
                    if (!EmptyClipboard()) {
                        throw new Exception("EmptyClipboard failed (win32=" + Marshal.GetLastWin32Error() + ")");
                    }
                    if (!string.IsNullOrEmpty(text)) {
                        char[] chars = text.ToCharArray();
                        int byteCount = (chars.Length + 1) * 2;
                        IntPtr hGlobal = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)byteCount);
                        if (hGlobal == IntPtr.Zero) {
                            throw new Exception("GlobalAlloc failed (win32=" + Marshal.GetLastWin32Error() + ")");
                        }
                        IntPtr ptr = GlobalLock(hGlobal);
                        if (ptr == IntPtr.Zero) {
                            GlobalFree(hGlobal);
                            throw new Exception("GlobalLock failed (win32=" + Marshal.GetLastWin32Error() + ")");
                        }
                        try {
                            Marshal.Copy(chars, 0, ptr, chars.Length);
                            Marshal.WriteInt16(ptr, chars.Length * 2, 0);
                        } finally {
                            GlobalUnlock(hGlobal);
                        }
                        if (SetClipboardData(CF_UNICODETEXT, hGlobal) == IntPtr.Zero) {
                            int err = Marshal.GetLastWin32Error();
                            GlobalFree(hGlobal);
                            throw new Exception("SetClipboardData failed (win32=" + err + ")");
                        }
                        // Windows owns hGlobal after successful SetClipboardData; do not GlobalFree.
                    }
                    return;
                } finally {
                    CloseClipboard();
                }
            }
            Thread.Sleep(50);
        }
        throw new Exception("CLIPBOARD_LOCKED: failed to write clipboard after retries (" + DescribeClipboardOwner() + ")");
    }

    public static string RunCommandCaptureUtf8(string cmd, int timeoutMs) {
        if (string.IsNullOrWhiteSpace(cmd)) return "";
        try {
            var psi = new ProcessStartInfo {
                FileName = "cmd.exe",
                Arguments = "/d /s /c \"" + cmd + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = new UTF8Encoding(false)
            };
            using (var p = Process.Start(psi)) {
                if (p == null) return "";
                p.ErrorDataReceived += delegate { };
                p.BeginErrorReadLine();
                string stdout = "";
                var reader = new Thread(delegate() {
                    try { stdout = p.StandardOutput.ReadToEnd(); } catch { }
                });
                reader.IsBackground = true;
                reader.Start();
                int waitMs = Math.Max(500, timeoutMs);
                if (!p.WaitForExit(waitMs)) {
                    try { p.Kill(); } catch { }
                    reader.Join(300);
                    return "";
                }
                reader.Join(500);
                return p.ExitCode == 0 ? (stdout ?? "") : "";
            }
        } catch {
            return "";
        }
    }
}
'@

Add-Type -TypeDefinition $source -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing')
[RemoteOpsWin32]::EnableDpiAwareness()

function Resolve-Vk([string]$name) {
    $n = $name.Trim().ToLowerInvariant()
    switch ($n) {
        'enter' { return [uint16]0x0D }
        'return' { return [uint16]0x0D }
        'esc' { return [uint16]0x1B }
        'escape' { return [uint16]0x1B }
        'tab' { return [uint16]0x09 }
        'backspace' { return [uint16]0x08 }
        'bs' { return [uint16]0x08 }
        'space' { return [uint16]0x20 }
        'insert' { return [uint16]0x2D }
        'ins' { return [uint16]0x2D }
        'delete' { return [uint16]0x2E }
        'del' { return [uint16]0x2E }
        'home' { return [uint16]0x24 }
        'end' { return [uint16]0x23 }
        'pgup' { return [uint16]0x21 }
        'pageup' { return [uint16]0x21 }
        'pgdn' { return [uint16]0x22 }
        'pagedown' { return [uint16]0x22 }
        'up' { return [uint16]0x26 }
        'down' { return [uint16]0x28 }
        'left' { return [uint16]0x25 }
        'right' { return [uint16]0x27 }
        'ctrl' { return [uint16]0x11 }
        'control' { return [uint16]0x11 }
        'shift' { return [uint16]0x10 }
        'alt' { return [uint16]0x12 }
        default {
            if ($n.Length -eq 1) {
                $ch = [int][char]$n.ToUpperInvariant()
                if (($ch -ge 0x41 -and $ch -le 0x5A) -or ($ch -ge 0x30 -and $ch -le 0x39)) {
                    return [uint16]$ch
                }
            }
            if ($n -match '^f([1-9]|1[0-2])$') {
                return [uint16](0x6F + [int]$matches[1])
            }
            throw "Unsupported key name: $name"
        }
    }
}

function Invoke-KeySpec([IntPtr]$hWnd, [string]$spec) {
    $trimmed = $spec.Trim()
    if ([string]::IsNullOrEmpty($trimmed)) { return }
    if ($trimmed.StartsWith('text:')) {
        [RemoteOpsWin32]::SendUnicodeText($trimmed.Substring(5))
        return
    }
    $lower = $trimmed.ToLowerInvariant()
    if ($lower -eq 'left-click' -or $lower -eq 'right-click') {
        $r = [RemoteOpsWin32]::GetBounds($hWnd)
        $cx = [int](($r.Left + $r.Right) / 2)
        $cy = [int](($r.Top + $r.Bottom) / 2)
        [RemoteOpsWin32]::ClickAt($cx, $cy, ($lower -eq 'right-click'))
        return
    }
    $parts = $trimmed.Split('+')
    $mods = New-Object System.Collections.Generic.List[uint16]
    for ($i = 0; $i -lt $parts.Length - 1; $i++) {
        $m = $parts[$i].Trim().ToLowerInvariant()
        switch ($m) {
            'ctrl' { $mods.Add([uint16]0x11) }
            'control' { $mods.Add([uint16]0x11) }
            'shift' { $mods.Add([uint16]0x10) }
            'alt' { $mods.Add([uint16]0x12) }
            default { throw "Unsupported modifier: $m" }
        }
    }
    $keyVk = Resolve-Vk $parts[$parts.Length - 1]
    [RemoteOpsWin32]::SendChord($mods.ToArray(), $keyVk, 25)
}

function Invoke-FocusClick([IntPtr]$hWnd, $clickRatio, [bool]$rightButton = $false) {
    if ($null -eq $clickRatio) { return }
    $r = [RemoteOpsWin32]::GetBounds($hWnd)
    $w = $r.Right - $r.Left
    $h = $r.Bottom - $r.Top
    if ($w -le 0 -or $h -le 0) { return }
    $rx = [double]$clickRatio.x
    $ry = [double]$clickRatio.y
    if ($rx -lt 0) { $rx = 0.05 }
    if ($rx -gt 1) { $rx = 0.95 }
    if ($ry -lt 0) { $ry = 0.05 }
    if ($ry -gt 1) { $ry = 0.95 }
    $x = [int]($r.Left + $w * $rx)
    $y = [int]($r.Top + $h * $ry)
    [RemoteOpsWin32]::ClickAt($x, $y, $rightButton)
}

function Invoke-PasteMode([IntPtr]$hWnd, [string]$pasteMode, $focusClick) {
    $pm = if ($pasteMode) { $pasteMode.ToLowerInvariant() } else { 'shift-insert' }
    switch ($pm) {
        'shift-insert' { Invoke-KeySpec $hWnd 'shift+insert' }
        'ctrl-v' { Invoke-KeySpec $hWnd 'ctrl+v' }
        'ctrl-shift-v' { Invoke-KeySpec $hWnd 'ctrl+shift+v' }
        'right-click' {
            if ($null -ne $focusClick) {
                Invoke-FocusClick $hWnd $focusClick $true
            } else {
                Invoke-KeySpec $hWnd 'right-click'
            }
        }
        default { throw "Unsupported paste mode: $pasteMode" }
    }
}

try {
    $reqRaw = [System.IO.File]::ReadAllText($ReqFile, $utf8NoBom)
    $req = $reqRaw | ConvertFrom-Json
    $action = [string]$req.action

    switch ($action) {
        'list-windows' {
            $wins = [RemoteOpsWin32]::ListWindows()
            Write-Result @{ ok = $true; windows = $wins }
        }
        'clipboard-get' {
            $txt = [RemoteOpsWin32]::GetClipboardTextRetry()
            Write-Result @{ ok = $true; text = $txt }
        }
        'clipboard-set' {
            [RemoteOpsWin32]::SetClipboardTextRetry([string]$req.text)
            Write-Result @{ ok = $true }
        }
        'capture' {
            $hWnd = [IntPtr][long]$req.hwnd
            if (-not [RemoteOpsWin32]::IsWindow($hWnd)) {
                Write-Result @{ ok = $false; code = 'WINDOW_NOT_FOUND'; error = "Window handle no longer exists: $($req.hwnd)" }
                exit 0
            }
            $noFocus = [bool]$req.noFocus
            if (-not $noFocus) {
                $focused = [RemoteOpsWin32]::FocusWindow($hWnd, $true)
                if (-not $focused) {
                    Write-Result @{ ok = $false; code = 'FOCUS_FAILED'; error = "Failed to focus target window $($req.hwnd)" }
                    exit 0
                }
                Start-Sleep -Milliseconds 120
            }
            [RemoteOpsWin32]::CaptureWindow($hWnd, [string]$req.outPath, $noFocus)
            Write-Result @{ ok = $true; outPath = [string]$req.outPath }
        }
        'send-keys' {
            $hWnd = [IntPtr][long]$req.hwnd
            if (-not [RemoteOpsWin32]::IsWindow($hWnd)) {
                Write-Result @{ ok = $false; code = 'WINDOW_NOT_FOUND'; error = "Window handle no longer exists: $($req.hwnd)" }
                exit 0
            }
            $focused = [RemoteOpsWin32]::FocusWindow($hWnd, $true)
            if (-not $focused) {
                Write-Result @{ ok = $false; code = 'FOCUS_FAILED'; error = "Failed to focus target window $($req.hwnd)" }
                exit 0
            }
            if ($null -ne $req.focusClick) {
                Invoke-FocusClick $hWnd $req.focusClick $false
            }
            $delayMs = if ($null -ne $req.delayMs) { [int]$req.delayMs } else { 80 }
            $keys = @($req.keys)
            foreach ($k in $keys) {
                if ([RemoteOpsWin32]::GetForegroundWindow() -ne $hWnd) {
                    Write-Result @{ ok = $false; code = 'FOCUS_LOST'; error = 'Target window lost focus while sending keys' }
                    exit 0
                }
                Invoke-KeySpec $hWnd ([string]$k)
                if ($delayMs -gt 0) { Start-Sleep -Milliseconds $delayMs }
            }
            Write-Result @{ ok = $true; sent = $keys.Count }
        }
        'exec-bridge' {
            $hWnd = [IntPtr][long]$req.hwnd
            if (-not [RemoteOpsWin32]::IsWindow($hWnd)) {
                Write-Result @{ ok = $false; code = 'WINDOW_NOT_FOUND'; error = "Window handle no longer exists: $($req.hwnd)" }
                exit 0
            }

            $restoreClipboard = if ($null -ne $req.restoreClipboard) { [bool]$req.restoreClipboard } else { $true }
            $origClip = ''
            $hadClipError = $false
            if ($restoreClipboard) {
                try {
                    $origClip = [RemoteOpsWin32]::GetClipboardTextRetry()
                } catch {
                    $hadClipError = $true
                }
            }

            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            try {
                $focused = [RemoteOpsWin32]::FocusWindow($hWnd, $true)
                if (-not $focused) {
                    Write-Result @{ ok = $false; code = 'FOCUS_FAILED'; error = "Failed to focus target window $($req.hwnd)" }
                    exit 0
                }

                # Click inside remote window BEFORE writing clipboard so RustDesk/RDP
                # grabs input and focuses the inner terminal before clipboard sync runs.
                if ($null -ne $req.focusClick) {
                    Invoke-FocusClick $hWnd $req.focusClick $false
                    Start-Sleep -Milliseconds 200
                }

                if ([RemoteOpsWin32]::GetForegroundWindow() -ne $hWnd) {
                    Write-Result @{ ok = $false; code = 'FOCUS_LOST'; error = 'Target window lost focus before clipboard sync' }
                    exit 0
                }

                # Put wrapped payload into clipboard and let RustDesk/RDP sync it
                [RemoteOpsWin32]::SetClipboardTextRetry([string]$req.payloadText)
                $pasteDelayMs = if ($null -ne $req.pasteDelayMs) { [int]$req.pasteDelayMs } else { 450 }
                if ($pasteDelayMs -gt 0) { Start-Sleep -Milliseconds $pasteDelayMs }

                # Verify focus before pasting
                if ([RemoteOpsWin32]::GetForegroundWindow() -ne $hWnd) {
                    Write-Result @{ ok = $false; code = 'FOCUS_LOST'; error = 'Target window lost focus before paste' }
                    exit 0
                }

                Invoke-PasteMode $hWnd ([string]$req.pasteMode) $req.focusClick

                $pressEnter = if ($null -ne $req.pressEnter) { [bool]$req.pressEnter } else { $true }
                if ($pressEnter) {
                    Start-Sleep -Milliseconds 120
                    if ([RemoteOpsWin32]::GetForegroundWindow() -ne $hWnd) {
                        Write-Result @{ ok = $false; code = 'FOCUS_LOST'; error = 'Target window lost focus before pressing Enter' }
                        exit 0
                    }
                    Invoke-KeySpec $hWnd 'enter'
                }

                $waitMode = if ($req.waitMode) { [string]$req.waitMode } else { 'clipboard-marker' }
                if ($waitMode -ne 'clipboard-marker' -or -not $pressEnter) {
                    $sw.Stop()
                    Write-Result @{
                        ok = $true
                        pastedOnly = $true
                        elapsedMs = [int]$sw.ElapsedMilliseconds
                    }
                    exit 0
                }

                $timeoutMs = if ($null -ne $req.timeoutMs) { [int]$req.timeoutMs } else { 20000 }
                $pollMs = if ($null -ne $req.pollMs) { [int]$req.pollMs } else { 150 }
                $startMarker = [string]$req.startMarker
                $endMarker = [string]$req.endMarker
                $copyKeys = @()
                if ($null -ne $req.copyKeys) {
                    $copyKeys = @($req.copyKeys)
                }
                $copyIntervalMs = if ($null -ne $req.copyIntervalMs) { [int]$req.copyIntervalMs } else { 1200 }
                $lastCopyAt = 0
                $clipboardReadCmd = if ($req.clipboardReadCmd) { [string]$req.clipboardReadCmd } else { '' }
                $remoteReadInitialDelayMs = 1000
                $remoteReadIntervalMs = 1000
                $lastRemoteReadAt = 0
                $lastClip = ''

                while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
                    Start-Sleep -Milliseconds $pollMs

                    if ($copyKeys.Count -gt 0 -and ($sw.ElapsedMilliseconds - $lastCopyAt) -ge $copyIntervalMs) {
                        $lastCopyAt = $sw.ElapsedMilliseconds
                        if ([RemoteOpsWin32]::GetForegroundWindow() -eq $hWnd) {
                            foreach ($ck in $copyKeys) {
                                Invoke-KeySpec $hWnd ([string]$ck)
                                Start-Sleep -Milliseconds 100
                            }
                            Start-Sleep -Milliseconds 200
                        }
                    }

                    try {
                        $clip = [RemoteOpsWin32]::GetClipboardTextRetry()
                        $lastClip = $clip
                        if (-not [string]::IsNullOrEmpty($clip) -and $clip.Contains($startMarker) -and $clip.Contains($endMarker)) {
                            $sw.Stop()
                            Write-Result @{
                                ok = $true
                                rawClipboard = $clip
                                clipboardSource = 'local'
                                elapsedMs = [int]$sw.ElapsedMilliseconds
                            }
                            exit 0
                        }
                    } catch {
                        # Ignore transient clipboard lock during polling
                    }

                    if (-not [string]::IsNullOrWhiteSpace($clipboardReadCmd) -and $sw.ElapsedMilliseconds -ge $remoteReadInitialDelayMs -and ($lastRemoteReadAt -eq 0 -or ($sw.ElapsedMilliseconds - $lastRemoteReadAt) -ge $remoteReadIntervalMs)) {
                        $lastRemoteReadAt = $sw.ElapsedMilliseconds
                        $remMs = [Math]::Max(500, [Math]::Min(4000, $timeoutMs - [int]$sw.ElapsedMilliseconds))
                        $rClip = [RemoteOpsWin32]::RunCommandCaptureUtf8($clipboardReadCmd, $remMs)
                        if (-not [string]::IsNullOrEmpty($rClip)) {
                            $lastClip = $rClip
                            if ($rClip.Contains($startMarker) -and $rClip.Contains($endMarker)) {
                                $sw.Stop()
                                Write-Result @{
                                    ok = $true
                                    rawClipboard = $rClip
                                    clipboardSource = 'remote-cmd'
                                    elapsedMs = [int]$sw.ElapsedMilliseconds
                                }
                                exit 0
                            }
                        }
                    }
                }

                $sw.Stop()
                $screenshotPath = $null
                if ($req.timeoutCapturePath) {
                    try {
                        if ([RemoteOpsWin32]::GetForegroundWindow() -eq $hWnd) {
                            [RemoteOpsWin32]::CaptureWindow($hWnd, [string]$req.timeoutCapturePath, $false)
                        } else {
                            [RemoteOpsWin32]::CaptureWindow($hWnd, [string]$req.timeoutCapturePath, $true)
                        }
                        $screenshotPath = [string]$req.timeoutCapturePath
                    } catch {
                        $screenshotPath = $null
                    }
                }

                $preview = if ($lastClip.Length -gt 240) { $lastClip.Substring(0, 240) } else { $lastClip }
                Write-Result @{
                    ok = $false
                    timedOut = $true
                    code = 'TIMEOUT'
                    elapsedMs = [int]$sw.ElapsedMilliseconds
                    screenshotPath = $screenshotPath
                    lastClipboardPreview = $preview
                    error = "Timed out waiting for result marker after $($sw.ElapsedMilliseconds)ms"
                }
            } finally {
                if ($restoreClipboard -and -not $hadClipError) {
                    try {
                        [RemoteOpsWin32]::SetClipboardTextRetry($origClip)
                    } catch { }
                }
            }
        }
        default {
            Write-Result @{ ok = $false; code = 'UNKNOWN_ACTION'; error = "Unknown action: $action" }
        }
    }
} catch {
    Write-Result @{
        ok = $false
        code = 'WIN32_ERROR'
        error = $_.Exception.Message
    }
}
