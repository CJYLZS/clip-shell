// clip-shell low-latency Win32 daemon for .NET Framework 4.x (C# 5 compatible).
// Compiled on demand by src/win32.mjs with csc.exe.
// References ONLY: System.dll, System.Core.dll, System.Drawing.dll,
// System.Windows.Forms.dll, System.Web.Extensions.dll.
using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ClipShellDaemon
{
    internal static class Native
    {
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

        [DllImport("user32.dll")]
        public static extern bool AddClipboardFormatListener(IntPtr hwnd);

        [DllImport("user32.dll")]
        public static extern bool RemoveClipboardFormatListener(IntPtr hwnd);

        [DllImport("user32.dll")]
        public static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern uint RegisterClipboardFormat(string lpszFormat);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint EnumClipboardFormats(IntPtr hWnd);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr GlobalFree(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern UIntPtr GlobalSize(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint GlobalFlags(IntPtr hMem);

        public const uint CF_TEXT = 1;
        public const uint CF_OEMTEXT = 7;
        public const uint CF_DIB = 8;
        public const uint CF_UNICODETEXT = 13;
        public const uint CF_HDROP = 15;
        public const uint CF_LOCALE = 16;
        public const uint CF_DIBV5 = 17;
        public const uint GMEM_MOVEABLE = 0x0002;
        public const uint GMEM_INVALID_HANDLE = 0xFFFFFFFF;
        public const int WM_CLIPBOARDUPDATE = 0x031D;

        public const int SW_RESTORE = 9;
        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        public const uint PW_RENDERFULLCONTENT = 2;

        public const uint INPUT_KEYBOARD = 1;

        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public uint type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public InputAbiPad pad;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        // Win32 SendInput validates cbSize == sizeof(INPUT) (40 bytes on x64, 28 on x86).
        // Without a 32-byte (x64) / 24-byte (x86) union arm, SendInput fails silently with ERROR_INVALID_PARAMETER.
        [StructLayout(LayoutKind.Sequential)]
        public struct InputAbiPad
        {
            public int _p0;
            public int _p1;
            public uint _p2;
            public uint _p3;
            public uint _p4;
            public IntPtr _p5;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        public static void EnableDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }
    }

    internal class WindowInfo
    {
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

    // Registered clipboard formats, registered exactly once (static init).
    // NOTE: intentionally no ExcludeClipboardContentFromMonitorProcessing format,
    // so RustDesk/RDP keep syncing CF_UNICODETEXT normally.
    internal static class ClipboardFormats
    {
        public static readonly uint History = Native.RegisterClipboardFormat("CanIncludeInClipboardHistory");
        public static readonly uint Cloud = Native.RegisterClipboardFormat("CanUploadToCloudClipboard");
        public static readonly uint Html = Native.RegisterClipboardFormat("HTML Format");
        public static readonly uint RichText = Native.RegisterClipboardFormat("Rich Text Format");
        public static readonly uint Png = Native.RegisterClipboardFormat("PNG");
        public static readonly uint PreferredDropEffect = Native.RegisterClipboardFormat("Preferred DropEffect");
        public static readonly uint UrlW = Native.RegisterClipboardFormat("UniformResourceLocatorW");
        public static readonly uint Url = Native.RegisterClipboardFormat("UniformResourceLocator");
    }

    internal static class HostState
    {
        public static string Token;
        public static string Hash;
        public static int Port;
        public static long IdleMs = 600000;
        public static string DataDir;
        public static DateTime StartedAtUtc = DateTime.UtcNow;
        public static long LastActivityTicks = DateTime.UtcNow.Ticks;
        public static readonly ManualResetEventSlim ClipEvent = new ManualResetEventSlim(false);
        public static volatile int ClipboardSeq;
        // Set by /cancel (HTTP thread) while the serialized UI thread is
        // blocked in ExecBridge's clipboard-marker wait; the wait loop and
        // the paste/enter delays poll it and unwind promptly, restoring
        // the clipboard snapshot and freeing the UI thread for queued
        // keys/capture/windows requests.
        public static readonly ManualResetEventSlim BridgeCancel = new ManualResetEventSlim(false);
        public static volatile bool BridgeBusy;

        public static bool SignalBridgeCancel()
        {
            if (!BridgeBusy) return false;
            BridgeCancel.Set();
            ClipEvent.Set();
            return true;
        }

        public static void TouchActivity()
        {
            Interlocked.Exchange(ref LastActivityTicks, DateTime.UtcNow.Ticks);
        }
    }

    internal class ClipboardEntry
    {
        public uint Format;
        public byte[] Data;
    }

    internal class ClipboardSnapshot
    {
        public bool WasEmpty;
        public bool HadUnsnapshotted;
        public readonly List<ClipboardEntry> Entries = new List<ClipboardEntry>();
    }

    // Port of the embedded C# helper class from win32.ps1 (behavior preserved),
    // plus zero-pollution multi-format clipboard snapshot/restore.
    internal static class ClipShellWin32
    {
        private const long MaxSnapshotBytes = 20L * 1024L * 1024L;

        public static Native.RECT GetBounds(IntPtr hwnd)
        {
            Native.RECT r;
            try
            {
                int hr = Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(Native.RECT)));
                if (hr == 0 && r.Right > r.Left && r.Bottom > r.Top)
                {
                    return r;
                }
            }
            catch { }
            Native.GetWindowRect(hwnd, out r);
            return r;
        }

        public static List<WindowInfo> ListWindows()
        {
            List<WindowInfo> list = new List<WindowInfo>();
            Native.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hWnd)) return true;
                int len = Native.GetWindowTextLength(hWnd);
                if (len <= 0) return true;
                StringBuilder sb = new StringBuilder(len + 1);
                Native.GetWindowText(hWnd, sb, sb.Capacity);
                string title = sb.ToString();
                if (string.IsNullOrWhiteSpace(title)) return true;
                uint pid;
                Native.GetWindowThreadProcessId(hWnd, out pid);
                string pname = "";
                try
                {
                    pname = Process.GetProcessById((int)pid).ProcessName;
                }
                catch { }
                Native.RECT r = GetBounds(hWnd);
                list.Add(new WindowInfo
                {
                    hwnd = hWnd.ToInt64(),
                    pid = pid,
                    processName = pname,
                    title = title,
                    minimized = Native.IsIconic(hWnd),
                    left = r.Left,
                    top = r.Top,
                    width = Math.Max(0, r.Right - r.Left),
                    height = Math.Max(0, r.Bottom - r.Top)
                });
                return true;
            }, IntPtr.Zero);
            return list;
        }

        public static bool FocusWindow(IntPtr hWnd, bool restore)
        {
            if (!Native.IsWindow(hWnd)) return false;
            if (restore && Native.IsIconic(hWnd))
            {
                Native.ShowWindow(hWnd, Native.SW_RESTORE);
                Thread.Sleep(120);
            }
            if (Native.GetForegroundWindow() == hWnd) return true;

            uint fgPid;
            IntPtr fg = Native.GetForegroundWindow();
            uint fgThread = fg != IntPtr.Zero ? Native.GetWindowThreadProcessId(fg, out fgPid) : 0;
            uint curThread = Native.GetCurrentThreadId();
            uint targetPid;
            uint targetThread = Native.GetWindowThreadProcessId(hWnd, out targetPid);

            bool attachedFg = false;
            bool attachedTarget = false;
            try
            {
                if (fgThread != 0 && fgThread != curThread)
                {
                    attachedFg = Native.AttachThreadInput(curThread, fgThread, true);
                }
                if (targetThread != 0 && targetThread != curThread)
                {
                    attachedTarget = Native.AttachThreadInput(curThread, targetThread, true);
                }
                Native.BringWindowToTop(hWnd);
                Native.SetForegroundWindow(hWnd);
            }
            finally
            {
                if (attachedTarget) Native.AttachThreadInput(curThread, targetThread, false);
                if (attachedFg) Native.AttachThreadInput(curThread, fgThread, false);
            }

            Thread.Sleep(120);
            if (Native.GetForegroundWindow() == hWnd) return true;

            // Fallback when Windows foreground lock refuses attempt 1: Z-order nudge
            fg = Native.GetForegroundWindow();
            uint fgPid2;
            fgThread = fg != IntPtr.Zero ? Native.GetWindowThreadProcessId(fg, out fgPid2) : 0;
            attachedFg = false;
            attachedTarget = false;
            try
            {
                if (fgThread != 0 && fgThread != curThread)
                {
                    attachedFg = Native.AttachThreadInput(curThread, fgThread, true);
                }
                if (targetThread != 0 && targetThread != curThread)
                {
                    attachedTarget = Native.AttachThreadInput(curThread, targetThread, true);
                }
                Native.SetWindowPos(hWnd, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_SHOWWINDOW);
                Native.SetWindowPos(hWnd, Native.HWND_NOTOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_SHOWWINDOW);
                Native.BringWindowToTop(hWnd);
                Native.SetForegroundWindow(hWnd);
            }
            finally
            {
                if (attachedTarget) Native.AttachThreadInput(curThread, targetThread, false);
                if (attachedFg) Native.AttachThreadInput(curThread, fgThread, false);
            }

            Thread.Sleep(120);
            return Native.GetForegroundWindow() == hWnd;
        }

        private static bool IsExtendedVk(ushort vk)
        {
            switch (vk)
            {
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

        private static Native.INPUT MakeKeyInput(ushort vk, bool keyUp)
        {
            ushort scan = (ushort)Native.MapVirtualKey(vk, 0);
            uint flags = 0;
            if (IsExtendedVk(vk)) flags |= Native.KEYEVENTF_EXTENDEDKEY;
            if (keyUp) flags |= Native.KEYEVENTF_KEYUP;
            Native.INPUT inp = new Native.INPUT();
            inp.type = Native.INPUT_KEYBOARD;
            inp.U.ki = new Native.KEYBDINPUT
            {
                wVk = vk,
                wScan = scan,
                dwFlags = flags,
                time = 0,
                dwExtraInfo = IntPtr.Zero
            };
            return inp;
        }

        private static Native.INPUT MakeUnicodeInput(char ch, bool keyUp)
        {
            uint flags = Native.KEYEVENTF_UNICODE | (keyUp ? Native.KEYEVENTF_KEYUP : 0);
            Native.INPUT inp = new Native.INPUT();
            inp.type = Native.INPUT_KEYBOARD;
            inp.U.ki = new Native.KEYBDINPUT
            {
                wVk = 0,
                wScan = ch,
                dwFlags = flags,
                time = 0,
                dwExtraInfo = IntPtr.Zero
            };
            return inp;
        }

        public static void KeyTap(ushort vk, bool unused, int holdMs)
        {
            Native.SendInput(1, new Native.INPUT[] { MakeKeyInput(vk, false) }, Marshal.SizeOf(typeof(Native.INPUT)));
            if (holdMs > 0) Thread.Sleep(holdMs);
            Native.SendInput(1, new Native.INPUT[] { MakeKeyInput(vk, true) }, Marshal.SizeOf(typeof(Native.INPUT)));
        }

        public static void SendChord(ushort[] mods, ushort key, int holdMs)
        {
            int size = Marshal.SizeOf(typeof(Native.INPUT));
            List<Native.INPUT> downs = new List<Native.INPUT>();
            if (mods != null)
            {
                for (int i = 0; i < mods.Length; i++)
                {
                    downs.Add(MakeKeyInput(mods[i], false));
                }
            }
            downs.Add(MakeKeyInput(key, false));
            Native.SendInput((uint)downs.Count, downs.ToArray(), size);
            Thread.Sleep(Math.Max(20, holdMs));
            List<Native.INPUT> ups = new List<Native.INPUT>();
            ups.Add(MakeKeyInput(key, true));
            if (mods != null)
            {
                for (int i = mods.Length - 1; i >= 0; i--)
                {
                    ups.Add(MakeKeyInput(mods[i], true));
                }
            }
            Native.SendInput((uint)ups.Count, ups.ToArray(), size);
            Thread.Sleep(10);
        }

        public static void SendUnicodeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            int size = Marshal.SizeOf(typeof(Native.INPUT));
            foreach (char ch in text)
            {
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    KeyTap(0x0D, false, 20);
                    continue;
                }
                Native.SendInput(1, new Native.INPUT[] { MakeUnicodeInput(ch, false) }, size);
                Thread.Sleep(6);
                Native.SendInput(1, new Native.INPUT[] { MakeUnicodeInput(ch, true) }, size);
                Thread.Sleep(6);
            }
        }

        public static byte[] CaptureWindowPngBytes(IntPtr hWnd, bool noFocus)
        {
            Native.RECT r = GetBounds(hWnd);
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            if (w <= 0 || h <= 0)
            {
                throw new Exception("Window has zero size (minimized or hidden): " + w + "x" + h);
            }
            using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    if (noFocus)
                    {
                        IntPtr hdc = g.GetHdc();
                        try
                        {
                            bool ok = Native.PrintWindow(hWnd, hdc, Native.PW_RENDERFULLCONTENT);
                            if (!ok)
                            {
                                Native.PrintWindow(hWnd, hdc, 0);
                            }
                        }
                        finally
                        {
                            g.ReleaseHdc(hdc);
                        }
                    }
                    else
                    {
                        g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
                    }
                }
                using (MemoryStream ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    return ms.ToArray();
                }
            }
        }

        public static void CaptureWindow(IntPtr hWnd, string outPath, bool noFocus)
        {
            byte[] bytes = CaptureWindowPngBytes(hWnd, noFocus);
            string dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            File.WriteAllBytes(outPath, bytes);
        }

        private static string DescribeClipboardOwner()
        {
            try
            {
                IntPtr owner = Native.GetOpenClipboardWindow();
                if (owner == IntPtr.Zero) return "owner=none";
                uint pid;
                Native.GetWindowThreadProcessId(owner, out pid);
                string pname = "";
                try { pname = Process.GetProcessById((int)pid).ProcessName; } catch { }
                return "owner_hwnd=" + owner.ToInt64() + " pid=" + pid + " proc=" + pname;
            }
            catch
            {
                return "owner=unknown";
            }
        }

        private static bool OpenClipboardRetry()
        {
            for (int i = 0; i < 30; i++)
            {
                if (Native.OpenClipboard(IntPtr.Zero)) return true;
                Thread.Sleep(50);
            }
            return false;
        }

        public static string GetClipboardTextRetry()
        {
            for (int i = 0; i < 30; i++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (!Native.IsClipboardFormatAvailable(Native.CF_UNICODETEXT))
                        {
                            return "";
                        }
                        IntPtr hData = Native.GetClipboardData(Native.CF_UNICODETEXT);
                        if (hData == IntPtr.Zero)
                        {
                            return "";
                        }
                        IntPtr ptr = Native.GlobalLock(hData);
                        if (ptr == IntPtr.Zero)
                        {
                            return "";
                        }
                        try
                        {
                            string s = Marshal.PtrToStringUni(ptr);
                            return s ?? "";
                        }
                        finally
                        {
                            Native.GlobalUnlock(hData);
                        }
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(50);
            }
            throw new Exception("CLIPBOARD_LOCKED: failed to read clipboard after retries (" + DescribeClipboardOwner() + ")");
        }

        // Assumes clipboard is already open. Ownership passes to the system on success.
        private static bool WriteDwordFormat(uint fmt, int value)
        {
            IntPtr hMem = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (UIntPtr)4);
            if (hMem == IntPtr.Zero) return false;
            IntPtr ptr = Native.GlobalLock(hMem);
            if (ptr == IntPtr.Zero)
            {
                Native.GlobalFree(hMem);
                return false;
            }
            try
            {
                Marshal.WriteInt32(ptr, 0, value);
            }
            finally
            {
                Native.GlobalUnlock(hMem);
            }
            if (Native.SetClipboardData(fmt, hMem) == IntPtr.Zero)
            {
                Native.GlobalFree(hMem);
                return false;
            }
            return true;
        }

        public static void SetClipboardTextRetry(string text)
        {
            SetClipboardTextRetry(text, false);
        }

        public static void SetClipboardTextRetry(string text, bool excludeFromHistory)
        {
            for (int i = 0; i < 30; i++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (!Native.EmptyClipboard())
                        {
                            throw new Exception("EmptyClipboard failed (win32=" + Marshal.GetLastWin32Error() + ")");
                        }
                        if (!string.IsNullOrEmpty(text))
                        {
                            char[] chars = text.ToCharArray();
                            int byteCount = (chars.Length + 1) * 2;
                            IntPtr hGlobal = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (UIntPtr)byteCount);
                            if (hGlobal == IntPtr.Zero)
                            {
                                throw new Exception("GlobalAlloc failed (win32=" + Marshal.GetLastWin32Error() + ")");
                            }
                            IntPtr ptr = Native.GlobalLock(hGlobal);
                            if (ptr == IntPtr.Zero)
                            {
                                Native.GlobalFree(hGlobal);
                                throw new Exception("GlobalLock failed (win32=" + Marshal.GetLastWin32Error() + ")");
                            }
                            try
                            {
                                Marshal.Copy(chars, 0, ptr, chars.Length);
                                Marshal.WriteInt16(ptr, chars.Length * 2, 0);
                            }
                            finally
                            {
                                Native.GlobalUnlock(hGlobal);
                            }
                            if (Native.SetClipboardData(Native.CF_UNICODETEXT, hGlobal) == IntPtr.Zero)
                            {
                                int err = Marshal.GetLastWin32Error();
                                Native.GlobalFree(hGlobal);
                                throw new Exception("SetClipboardData failed (win32=" + err + ")");
                            }
                            // Windows owns hGlobal after successful SetClipboardData; do not GlobalFree.
                        }
                        if (excludeFromHistory)
                        {
                            WriteDwordFormat(ClipboardFormats.History, 0);
                            WriteDwordFormat(ClipboardFormats.Cloud, 0);
                        }
                        return;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(50);
            }
            throw new Exception("CLIPBOARD_LOCKED: failed to write clipboard after retries (" + DescribeClipboardOwner() + ")");
        }

        private static bool IsAllowedSnapshotFormat(uint fmt)
        {
            switch (fmt)
            {
                case Native.CF_TEXT:
                case Native.CF_OEMTEXT:
                case Native.CF_DIB:
                case Native.CF_UNICODETEXT:
                case Native.CF_HDROP:
                case Native.CF_LOCALE:
                case Native.CF_DIBV5:
                    return true;
                default:
                    return fmt == ClipboardFormats.Html
                        || fmt == ClipboardFormats.RichText
                        || fmt == ClipboardFormats.Png
                        || fmt == ClipboardFormats.PreferredDropEffect
                        || fmt == ClipboardFormats.UrlW
                        || fmt == ClipboardFormats.Url;
            }
        }

        public static ClipboardSnapshot SnapshotClipboard()
        {
            ClipboardSnapshot snap = new ClipboardSnapshot();
            for (int attempt = 0; attempt < 30; attempt++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        long totalCopied = 0;
                        bool anyFormat = false;
                        uint fmt = Native.EnumClipboardFormats(IntPtr.Zero);
                        while (fmt != 0)
                        {
                            anyFormat = true;
                            if (fmt == ClipboardFormats.History || fmt == ClipboardFormats.Cloud)
                            {
                                // Skipped on purpose: rewritten cleanly (value 0) on restore.
                            }
                            else if (!IsAllowedSnapshotFormat(fmt))
                            {
                                snap.HadUnsnapshotted = true;
                            }
                            else
                            {
                                IntPtr hData = Native.GetClipboardData(fmt);
                                if (hData == IntPtr.Zero)
                                {
                                    snap.HadUnsnapshotted = true;
                                }
                                else if (Native.GlobalFlags(hData) == Native.GMEM_INVALID_HANDLE)
                                {
                                    snap.HadUnsnapshotted = true;
                                }
                                else
                                {
                                    long size = unchecked((long)Native.GlobalSize(hData).ToUInt64());
                                    if (size <= 0)
                                    {
                                        snap.HadUnsnapshotted = true;
                                    }
                                    else if (totalCopied + size > MaxSnapshotBytes)
                                    {
                                        snap.HadUnsnapshotted = true;
                                    }
                                    else
                                    {
                                        IntPtr ptr = Native.GlobalLock(hData);
                                        if (ptr == IntPtr.Zero)
                                        {
                                            snap.HadUnsnapshotted = true;
                                        }
                                        else
                                        {
                                            try
                                            {
                                                byte[] data = new byte[(int)size];
                                                Marshal.Copy(ptr, data, 0, (int)size);
                                                totalCopied += size;
                                                ClipboardEntry entry = new ClipboardEntry();
                                                entry.Format = fmt;
                                                entry.Data = data;
                                                snap.Entries.Add(entry);
                                            }
                                            finally
                                            {
                                                Native.GlobalUnlock(hData);
                                            }
                                        }
                                    }
                                }
                            }
                            fmt = Native.EnumClipboardFormats(new IntPtr((long)fmt));
                        }
                        snap.WasEmpty = !anyFormat;
                        return snap;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(50);
            }
            throw new Exception("CLIPBOARD_LOCKED: failed to snapshot clipboard after retries (" + DescribeClipboardOwner() + ")");
        }

        public static void RestoreClipboardSnapshot(ClipboardSnapshot snapshot)
        {
            for (int attempt = 0; attempt < 30; attempt++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (!Native.EmptyClipboard())
                        {
                            throw new Exception("EmptyClipboard failed (win32=" + Marshal.GetLastWin32Error() + ")");
                        }
                        for (int i = 0; i < snapshot.Entries.Count; i++)
                        {
                            ClipboardEntry entry = snapshot.Entries[i];
                            IntPtr hMem = Native.GlobalAlloc(Native.GMEM_MOVEABLE, (UIntPtr)entry.Data.Length);
                            if (hMem == IntPtr.Zero)
                            {
                                throw new Exception("GlobalAlloc failed (win32=" + Marshal.GetLastWin32Error() + ")");
                            }
                            IntPtr ptr = Native.GlobalLock(hMem);
                            if (ptr == IntPtr.Zero)
                            {
                                Native.GlobalFree(hMem);
                                throw new Exception("GlobalLock failed (win32=" + Marshal.GetLastWin32Error() + ")");
                            }
                            try
                            {
                                Marshal.Copy(entry.Data, 0, ptr, entry.Data.Length);
                            }
                            finally
                            {
                                Native.GlobalUnlock(hMem);
                            }
                            if (Native.SetClipboardData(entry.Format, hMem) == IntPtr.Zero)
                            {
                                int err = Marshal.GetLastWin32Error();
                                Native.GlobalFree(hMem);
                                throw new Exception("SetClipboardData failed (win32=" + err + ")");
                            }
                        }
                        WriteDwordFormat(ClipboardFormats.History, 0);
                        WriteDwordFormat(ClipboardFormats.Cloud, 0);
                        return;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(50);
            }
            throw new Exception("CLIPBOARD_LOCKED: failed to restore clipboard after retries (" + DescribeClipboardOwner() + ")");
        }

        public static void EmptyClipboardRetry()
        {
            for (int attempt = 0; attempt < 30; attempt++)
            {
                if (Native.OpenClipboard(IntPtr.Zero))
                {
                    try
                    {
                        if (!Native.EmptyClipboard())
                        {
                            throw new Exception("EmptyClipboard failed (win32=" + Marshal.GetLastWin32Error() + ")");
                        }
                        return;
                    }
                    finally
                    {
                        Native.CloseClipboard();
                    }
                }
                Thread.Sleep(50);
            }
            throw new Exception("CLIPBOARD_LOCKED: failed to empty clipboard after retries (" + DescribeClipboardOwner() + ")");
        }
    }

    // Action dispatch (ports of win32.ps1 script-level functions) + exec-bridge.
    internal static class Dispatcher
    {
        internal static string GetString(Dictionary<string, object> req, string key, string def)
        {
            object v;
            if (req == null || !req.TryGetValue(key, out v) || v == null) return def;
            return Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        private static long GetLong(Dictionary<string, object> req, string key, long def)
        {
            object v;
            if (req == null || !req.TryGetValue(key, out v) || v == null) return def;
            try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); }
            catch { return def; }
        }

        private static int GetInt(Dictionary<string, object> req, string key, int def)
        {
            long v = GetLong(req, key, def);
            if (v > int.MaxValue) return int.MaxValue;
            if (v < int.MinValue) return int.MinValue;
            return (int)v;
        }

        internal static bool GetBool(Dictionary<string, object> req, string key, bool def)
        {
            object v;
            if (req == null || !req.TryGetValue(key, out v) || v == null) return def;
            if (v is bool) return (bool)v;
            bool parsed;
            if (bool.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), out parsed)) return parsed;
            return def;
        }

        private static List<string> GetStringList(Dictionary<string, object> req, string key)
        {
            List<string> result = new List<string>();
            object v;
            if (req == null || !req.TryGetValue(key, out v) || v == null) return result;
            if (v is string)
            {
                result.Add((string)v);
                return result;
            }
            IEnumerable en = v as IEnumerable;
            if (en != null)
            {
                foreach (object item in en)
                {
                    if (item != null) result.Add(Convert.ToString(item, CultureInfo.InvariantCulture));
                }
            }
            return result;
        }

        private static Dictionary<string, object> Error(string code, string error)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = false;
            resp["code"] = code;
            resp["error"] = error;
            return resp;
        }

        private static ushort ResolveVk(string name)
        {
            string n = (name ?? "").Trim().ToLowerInvariant();
            switch (n)
            {
                case "enter":
                case "return":
                    return 0x0D;
                case "esc":
                case "escape":
                    return 0x1B;
                case "tab":
                    return 0x09;
                case "backspace":
                case "bs":
                    return 0x08;
                case "space":
                    return 0x20;
                case "insert":
                case "ins":
                    return 0x2D;
                case "delete":
                case "del":
                    return 0x2E;
                case "home":
                    return 0x24;
                case "end":
                    return 0x23;
                case "pgup":
                case "pageup":
                    return 0x21;
                case "pgdn":
                case "pagedown":
                    return 0x22;
                case "up":
                    return 0x26;
                case "down":
                    return 0x28;
                case "left":
                    return 0x25;
                case "right":
                    return 0x27;
                case "ctrl":
                case "control":
                    return 0x11;
                case "shift":
                    return 0x10;
                case "alt":
                    return 0x12;
                default:
                    if (n.Length == 1)
                    {
                        int ch = char.ToUpperInvariant(n[0]);
                        if ((ch >= 0x41 && ch <= 0x5A) || (ch >= 0x30 && ch <= 0x39))
                        {
                            return (ushort)ch;
                        }
                    }
                    if (n.Length >= 2 && n[0] == 'f')
                    {
                        int fnum;
                        if (int.TryParse(n.Substring(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out fnum) && fnum >= 1 && fnum <= 12)
                        {
                            return (ushort)(0x6F + fnum);
                        }
                    }
                    throw new Exception("Unsupported key name: " + name);
            }
        }

        private static void InvokeKeySpec(IntPtr hWnd, string spec)
        {
            string trimmed = (spec ?? "").Trim();
            if (trimmed.Length == 0) return;
            if (trimmed.StartsWith("text:"))
            {
                ClipShellWin32.SendUnicodeText(trimmed.Substring(5));
                return;
            }
            string[] parts = trimmed.Split('+');
            List<ushort> mods = new List<ushort>();
            for (int i = 0; i < parts.Length - 1; i++)
            {
                string m = parts[i].Trim().ToLowerInvariant();
                switch (m)
                {
                    case "ctrl":
                    case "control":
                        mods.Add(0x11);
                        break;
                    case "shift":
                        mods.Add(0x10);
                        break;
                    case "alt":
                        mods.Add(0x12);
                        break;
                    default:
                        throw new Exception("Unsupported modifier: " + m);
                }
            }
            ushort keyVk = ResolveVk(parts[parts.Length - 1]);
            ClipShellWin32.SendChord(mods.ToArray(), keyVk, 25);
        }

        private static void InvokePasteMode(IntPtr hWnd, string pasteMode)
        {
            string pm = string.IsNullOrEmpty(pasteMode) ? "shift-insert" : pasteMode.ToLowerInvariant();
            switch (pm)
            {
                case "shift-insert":
                    InvokeKeySpec(hWnd, "shift+insert");
                    break;
                case "ctrl-v":
                    InvokeKeySpec(hWnd, "ctrl+v");
                    break;
                case "ctrl-shift-v":
                    InvokeKeySpec(hWnd, "ctrl+shift+v");
                    break;
                default:
                    throw new Exception("Unsupported paste mode: " + pasteMode);
            }
        }

        public static Dictionary<string, object> DispatchAction(Dictionary<string, object> req)
        {
            string action = GetString(req, "action", "");
            switch (action)
            {
                case "list-windows":
                    {
                        List<WindowInfo> wins = ClipShellWin32.ListWindows();
                        List<object> arr = new List<object>();
                        for (int i = 0; i < wins.Count; i++)
                        {
                            WindowInfo w = wins[i];
                            Dictionary<string, object> d = new Dictionary<string, object>();
                            d["hwnd"] = w.hwnd;
                            d["pid"] = w.pid;
                            d["processName"] = w.processName;
                            d["title"] = w.title;
                            d["minimized"] = w.minimized;
                            d["left"] = w.left;
                            d["top"] = w.top;
                            d["width"] = w.width;
                            d["height"] = w.height;
                            arr.Add(d);
                        }
                        Dictionary<string, object> resp = new Dictionary<string, object>();
                        resp["ok"] = true;
                        resp["windows"] = arr;
                        return resp;
                    }
                case "clipboard-get":
                    {
                        Dictionary<string, object> resp = new Dictionary<string, object>();
                        resp["ok"] = true;
                        resp["text"] = ClipShellWin32.GetClipboardTextRetry();
                        return resp;
                    }
                case "clipboard-set":
                    {
                        ClipShellWin32.SetClipboardTextRetry(GetString(req, "text", ""), GetBool(req, "excludeFromHistory", false));
                        Dictionary<string, object> resp = new Dictionary<string, object>();
                        resp["ok"] = true;
                        return resp;
                    }
                case "capture":
                    {
                        IntPtr hWnd = new IntPtr(GetLong(req, "hwnd", 0));
                        if (!Native.IsWindow(hWnd))
                        {
                            return Error("WINDOW_NOT_FOUND", "Window handle no longer exists: " + GetLong(req, "hwnd", 0));
                        }
                        bool noFocus = GetBool(req, "noFocus", false);
                        bool returnBase64 = GetBool(req, "returnBase64", false);
                        string outPath = GetString(req, "outPath", "");
                        if (!noFocus)
                        {
                            bool focused = ClipShellWin32.FocusWindow(hWnd, true);
                            if (!focused)
                            {
                                return Error("FOCUS_FAILED", "Failed to focus target window " + GetLong(req, "hwnd", 0));
                            }
                            Thread.Sleep(120);
                        }
                        byte[] pngBytes = ClipShellWin32.CaptureWindowPngBytes(hWnd, noFocus);
                        Dictionary<string, object> resp = new Dictionary<string, object>();
                        resp["ok"] = true;
                        if (returnBase64)
                        {
                            resp["pngBase64"] = Convert.ToBase64String(pngBytes);
                        }
                        if (!string.IsNullOrEmpty(outPath))
                        {
                            string dir = Path.GetDirectoryName(outPath);
                            if (!string.IsNullOrEmpty(dir))
                            {
                                Directory.CreateDirectory(dir);
                            }
                            File.WriteAllBytes(outPath, pngBytes);
                            resp["outPath"] = outPath;
                        }
                        return resp;
                    }
                case "send-keys":
                    {
                        IntPtr hWnd = new IntPtr(GetLong(req, "hwnd", 0));
                        if (!Native.IsWindow(hWnd))
                        {
                            return Error("WINDOW_NOT_FOUND", "Window handle no longer exists: " + GetLong(req, "hwnd", 0));
                        }
                        bool focused = ClipShellWin32.FocusWindow(hWnd, true);
                        if (!focused)
                        {
                            return Error("FOCUS_FAILED", "Failed to focus target window " + GetLong(req, "hwnd", 0));
                        }
                        int delayMs = GetInt(req, "delayMs", 80);
                        List<string> keys = GetStringList(req, "keys");
                        for (int i = 0; i < keys.Count; i++)
                        {
                            if (Native.GetForegroundWindow() != hWnd)
                            {
                                return Error("FOCUS_LOST", "Target window lost focus while sending keys");
                            }
                            InvokeKeySpec(hWnd, keys[i]);
                            if (delayMs > 0) Thread.Sleep(delayMs);
                        }
                        Dictionary<string, object> resp = new Dictionary<string, object>();
                        resp["ok"] = true;
                        resp["sent"] = keys.Count;
                        return resp;
                    }
                case "exec-bridge":
                    return ExecBridge(req);
                default:
                    return Error("UNKNOWN_ACTION", "Unknown action: " + action);
            }
        }

        private static string CleanupAfterBridge(ClipboardSnapshot snapshot, bool hadClipError, bool payloadWritten, uint payloadWriteSeq, string payloadText, string startMarker)
        {
            try
            {
                if (hadClipError || snapshot == null) return "skipped_unsnapshotted";
                if (!payloadWritten) return "skipped_user_modified";

                uint curSeq = Native.GetClipboardSequenceNumber();
                string curText = null;
                bool haveText = false;
                try
                {
                    curText = ClipShellWin32.GetClipboardTextRetry();
                    haveText = true;
                }
                catch { }

                bool shouldClean = false;
                if (curSeq == payloadWriteSeq)
                {
                    shouldClean = true;
                }
                else if (!string.IsNullOrEmpty(payloadText) && haveText && curText == payloadText)
                {
                    shouldClean = true;
                }
                else if (!string.IsNullOrEmpty(startMarker) && haveText && curText != null && curText.Contains(startMarker))
                {
                    shouldClean = true;
                }

                if (!shouldClean) return "skipped_user_modified";

                if (snapshot.WasEmpty)
                {
                    ClipShellWin32.EmptyClipboardRetry();
                    return "emptied";
                }
                if (snapshot.Entries.Count > 0)
                {
                    ClipShellWin32.RestoreClipboardSnapshot(snapshot);
                    return "restored";
                }
                if (snapshot.HadUnsnapshotted)
                {
                    return "skipped_unsnapshotted";
                }
                ClipShellWin32.EmptyClipboardRetry();
                return "emptied";
            }
            catch
            {
                return "skipped_unsnapshotted";
            }
        }

        // Best-effort Win+V history scrub via WinRT reflection. Fire-and-forget:
        // silently no-ops when WinRT types are not loadable from this classic
        // .NET Framework process. Never blocks the caller, never crashes.
        private static void ScrubClipboardHistoryAsync(string startMarker, string payloadText)
        {
            try
            {
                Thread t = new Thread(delegate()
                {
                    try
                    {
                        Type clipType = Type.GetType("Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType=WindowsRuntime", false);
                        if (clipType == null) return;
                        System.Reflection.MethodInfo getHistory = clipType.GetMethod("GetHistoryItemsAsync", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
                        if (getHistory == null) return;
                        object op = getHistory.Invoke(null, null);
                        if (op == null) return;
                        object result = InvokeWinRtGetResults(op);
                        if (result == null) return;
                        System.Reflection.PropertyInfo itemsProp = result.GetType().GetProperty("Items");
                        if (itemsProp == null) return;
                        IEnumerable items = itemsProp.GetValue(result, null) as IEnumerable;
                        if (items == null) return;

                        List<object> toDelete = new List<object>();
                        Type itemType = null;
                        int inspected = 0;
                        foreach (object item in items)
                        {
                            if (item == null) continue;
                            if (itemType == null) itemType = item.GetType();
                            inspected++;
                            if (inspected > 25) break;
                            string text = null;
                            try
                            {
                                System.Reflection.PropertyInfo contentProp = item.GetType().GetProperty("Content");
                                object content = contentProp != null ? contentProp.GetValue(item, null) : null;
                                if (content != null)
                                {
                                    System.Reflection.MethodInfo getText = content.GetType().GetMethod("GetTextAsync");
                                    if (getText != null)
                                    {
                                        object textOp = getText.Invoke(content, null);
                                        object textResult = InvokeWinRtGetResults(textOp);
                                        text = textResult as string;
                                    }
                                }
                            }
                            catch { }
                            if (text != null && ((!string.IsNullOrEmpty(startMarker) && text.Contains(startMarker)) || (!string.IsNullOrEmpty(payloadText) && text == payloadText)))
                            {
                                toDelete.Add(item);
                                if (toDelete.Count >= 5) break;
                            }
                        }
                        if (toDelete.Count == 0) return;
                        System.Reflection.MethodInfo deleteMany = clipType.GetMethod("DeleteHistoryItemsAsync", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
                        if (deleteMany != null)
                        {
                            try { deleteMany.Invoke(null, new object[] { toDelete }); } catch { }
                            return;
                        }
                        System.Reflection.MethodInfo deleteOne = clipType.GetMethod("DeleteHistoryItemAsync", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
                        if (deleteOne != null)
                        {
                            for (int i = 0; i < toDelete.Count; i++)
                            {
                                try { deleteOne.Invoke(null, new object[] { toDelete[i] }); } catch { }
                            }
                        }
                    }
                    catch { }
                });
                try { t.SetApartmentState(ApartmentState.STA); } catch { }
                t.IsBackground = true;
                t.Start();
            }
            catch { }
        }

        private static object InvokeWinRtGetResults(object op)
        {
            if (op == null) return null;
            try
            {
                System.Reflection.MethodInfo m = op.GetType().GetMethod("GetResults");
                if (m != null) return m.Invoke(op, null);
            }
            catch { }
            return null;
        }

        // Payload-aware Enter delay floor (mirrors the client-side
        // computeEnterDelayMs in src/protocol.mjs): <=512 bytes keeps the
        // requested delay; beyond that the floor grows ~300ms per extra KB,
        // capped at 5000ms. The client already widens base+extra, so taking
        // max(requested, floor) never double-counts for runner-driven calls
        // and still protects direct API callers that pass a short fixed delay.
        internal static int EffectiveEnterDelayMs(int requestedMs, int payloadBytes)
        {
            int requested = requestedMs < 0 ? 0 : requestedMs;
            if (payloadBytes <= 1024) return requested;
            long extra = ((payloadBytes - 1024 + 1023) / 1024) * 300L;
            long floor = 150L + extra;
            long eff = requested > floor ? requested : floor;
            if (eff > 5000L) eff = 5000L;
            return (int)eff;
        }

        private static Dictionary<string, object> CancelledError()
        {
            Dictionary<string, object> resp = Error("CANCELLED", "Bridge cancelled by client (/cancel)");
            resp["cancelled"] = true;
            resp["timedOut"] = false;
            return resp;
        }

        private static Dictionary<string, object> ExecBridge(Dictionary<string, object> req)
        {
            HostState.BridgeCancel.Reset();
            HostState.BridgeBusy = true;
            try
            {
                return ExecBridgeCore(req);
            }
            finally
            {
                HostState.BridgeBusy = false;
                HostState.BridgeCancel.Reset();
            }
        }

        private static Dictionary<string, object> ExecBridgeCore(Dictionary<string, object> req)
        {
            IntPtr hWnd = new IntPtr(GetLong(req, "hwnd", 0));
            if (!Native.IsWindow(hWnd))
            {
                return Error("WINDOW_NOT_FOUND", "Window handle no longer exists: " + GetLong(req, "hwnd", 0));
            }

            long hwndLong = hWnd.ToInt64();
            bool restoreClipboard = GetBool(req, "restoreClipboard", true);
            string payloadText = GetString(req, "payloadText", "");
            string pasteMode = GetString(req, "pasteMode", "shift-insert");
            int pasteDelayMs = GetInt(req, "pasteDelayMs", 350);
            int enterDelayMs = GetInt(req, "enterDelayMs", 50);
            bool pressEnter = GetBool(req, "pressEnter", true);
            string waitMode = GetString(req, "waitMode", "clipboard-marker");
            string startMarker = GetString(req, "startMarker", "");
            string endMarker = GetString(req, "endMarker", "");
            int timeoutMs = GetInt(req, "timeoutMs", 20000);
            List<string> copyKeys = GetStringList(req, "copyKeys");
            int copyIntervalMs = GetInt(req, "copyIntervalMs", 1200);
            string timeoutCapturePath = GetString(req, "timeoutCapturePath", "");
            bool returnTimeoutCaptureBase64 = GetBool(req, "returnTimeoutCaptureBase64", false);
            int payloadBytes = payloadText == null ? 0 : Encoding.UTF8.GetByteCount(payloadText);
            int effectiveEnterDelayMs = EffectiveEnterDelayMs(enterDelayMs, payloadBytes);

            ClipboardSnapshot snapshot = null;
            bool hadClipError = false;
            if (restoreClipboard)
            {
                try
                {
                    snapshot = ClipShellWin32.SnapshotClipboard();
                }
                catch
                {
                    hadClipError = true;
                    snapshot = null;
                }
            }

            Dictionary<string, object> resp = null;
            uint payloadWriteSeq = 0;
            bool payloadWritten = false;
            bool seenStartMarker = false;
            try
            {
                Stopwatch sw = Stopwatch.StartNew();

                bool focused = ClipShellWin32.FocusWindow(hWnd, true);
                if (!focused)
                {
                    resp = Error("FOCUS_FAILED", "Failed to focus target window " + hwndLong);
                    return resp;
                }

                if (Native.GetForegroundWindow() != hWnd)
                {
                    resp = Error("FOCUS_LOST", "Target window lost focus before clipboard sync");
                    return resp;
                }

                // Put wrapped payload into clipboard (excluded from Win+V/cloud history)
                // and let RustDesk/RDP sync it.
                ClipShellWin32.SetClipboardTextRetry(payloadText, true);
                payloadWriteSeq = Native.GetClipboardSequenceNumber();
                payloadWritten = true;
                if (pasteDelayMs > 0 && HostState.BridgeCancel.Wait(pasteDelayMs))
                {
                    resp = CancelledError();
                    return resp;
                }

                if (Native.GetForegroundWindow() != hWnd)
                {
                    resp = Error("FOCUS_LOST", "Target window lost focus before paste");
                    return resp;
                }

                InvokePasteMode(hWnd, pasteMode);

                if (pressEnter)
                {
                    if (effectiveEnterDelayMs > 0 && HostState.BridgeCancel.Wait(effectiveEnterDelayMs))
                    {
                        resp = CancelledError();
                        return resp;
                    }
                    if (Native.GetForegroundWindow() != hWnd)
                    {
                        resp = Error("FOCUS_LOST", "Target window lost focus before pressing Enter");
                        return resp;
                    }
                    InvokeKeySpec(hWnd, "enter");
                }

                if (waitMode != "clipboard-marker" || !pressEnter)
                {
                    sw.Stop();
                    resp = new Dictionary<string, object>();
                    resp["ok"] = true;
                    resp["pastedOnly"] = true;
                    resp["elapsedMs"] = (long)sw.ElapsedMilliseconds;
                    resp["enterDelayMs"] = effectiveEnterDelayMs;
                    resp["payloadBytes"] = payloadBytes;
                    return resp;
                }

                long lastSeq = payloadWriteSeq;
                long lastCopyAt = 0;
                string lastClip = "";
                string matchedText = null;
                string matchedSource = null;

                while (sw.ElapsedMilliseconds < timeoutMs)
                {
                    if (HostState.BridgeCancel.IsSet)
                    {
                        resp = CancelledError();
                        resp["elapsedMs"] = (long)sw.ElapsedMilliseconds;
                        resp["enterDelayMs"] = effectiveEnterDelayMs;
                        resp["payloadBytes"] = payloadBytes;
                        return resp;
                    }
                    bool forceRead = false;
                    if (copyKeys.Count > 0 && (sw.ElapsedMilliseconds - lastCopyAt) >= copyIntervalMs)
                    {
                        lastCopyAt = sw.ElapsedMilliseconds;
                        if (Native.GetForegroundWindow() == hWnd)
                        {
                            for (int i = 0; i < copyKeys.Count; i++)
                            {
                                InvokeKeySpec(hWnd, copyKeys[i]);
                                Thread.Sleep(100);
                            }
                            Thread.Sleep(200);
                            forceRead = true;
                        }
                    }

                    // Zero-lock wait: sleep until WM_CLIPBOARDUPDATE signals the event
                    // (15ms upper bound keeps the sequence check responsive while the
                    // STA message loop is blocked inside this bridge call). Only touch
                    // the clipboard (OpenClipboard) when the sequence number changed.
                    HostState.ClipEvent.Reset();
                    HostState.ClipEvent.Wait(15);
                    uint curSeq = Native.GetClipboardSequenceNumber();
                    bool seqChanged = curSeq != lastSeq;

                    if (seqChanged || forceRead)
                    {
                        try
                        {
                            string clip = ClipShellWin32.GetClipboardTextRetry();
                            lastClip = clip;
                            lastSeq = Native.GetClipboardSequenceNumber();
                            if (!string.IsNullOrEmpty(clip))
                            {
                                if (!string.IsNullOrEmpty(startMarker) && clip.Contains(startMarker))
                                {
                                    seenStartMarker = true;
                                }
                                if (!string.IsNullOrEmpty(startMarker) && clip.Contains(startMarker) && clip.Contains(endMarker))
                                {
                                    matchedText = clip;
                                    matchedSource = "local";
                                    break;
                                }
                            }
                        }
                        catch
                        {
                            // Ignore transient clipboard lock during polling; lastSeq is
                            // deliberately not advanced so the next loop retries the read.
                        }
                    }
                }

                sw.Stop();
                if (matchedText != null)
                {
                    ScrubClipboardHistoryAsync(startMarker, payloadText);
                    resp = new Dictionary<string, object>();
                    resp["ok"] = true;
                    resp["rawClipboard"] = matchedText;
                    resp["clipboardSource"] = matchedSource;
                    resp["elapsedMs"] = (long)sw.ElapsedMilliseconds;
                    resp["enterDelayMs"] = effectiveEnterDelayMs;
                    resp["payloadBytes"] = payloadBytes;
                    return resp;
                }

                if (seenStartMarker)
                {
                    ScrubClipboardHistoryAsync(startMarker, payloadText);
                }

                string screenshotPath = null;
                string screenshotBase64 = null;
                if (returnTimeoutCaptureBase64 || !string.IsNullOrEmpty(timeoutCapturePath))
                {
                    try
                    {
                        bool capNoFocus = Native.GetForegroundWindow() != hWnd;
                        byte[] pngBytes = ClipShellWin32.CaptureWindowPngBytes(hWnd, capNoFocus);
                        if (returnTimeoutCaptureBase64)
                        {
                            screenshotBase64 = Convert.ToBase64String(pngBytes);
                        }
                        if (!string.IsNullOrEmpty(timeoutCapturePath))
                        {
                            string dir = Path.GetDirectoryName(timeoutCapturePath);
                            if (!string.IsNullOrEmpty(dir))
                            {
                                Directory.CreateDirectory(dir);
                            }
                            File.WriteAllBytes(timeoutCapturePath, pngBytes);
                            screenshotPath = timeoutCapturePath;
                        }
                    }
                    catch
                    {
                        screenshotPath = null;
                        screenshotBase64 = null;
                    }
                }

                string preview = lastClip != null && lastClip.Length > 240 ? lastClip.Substring(0, 240) : (lastClip ?? "");
                resp = new Dictionary<string, object>();
                resp["ok"] = false;
                resp["timedOut"] = true;
                resp["code"] = "TIMEOUT";
                resp["elapsedMs"] = (long)sw.ElapsedMilliseconds;
                resp["enterDelayMs"] = effectiveEnterDelayMs;
                resp["payloadBytes"] = payloadBytes;
                resp["screenshotPath"] = screenshotPath;
                if (screenshotBase64 != null)
                {
                    resp["screenshotBase64"] = screenshotBase64;
                }
                resp["lastClipboardPreview"] = preview;
                resp["error"] = "Timed out waiting for result marker after " + sw.ElapsedMilliseconds + "ms";
                return resp;
            }
            catch (Exception ex)
            {
                resp = Error("WIN32_ERROR", ex.Message);
            }
            finally
            {
                if (restoreClipboard && resp != null)
                {
                    resp["clipboardCleaned"] = CleanupAfterBridge(snapshot, hadClipError, payloadWritten, payloadWriteSeq, payloadText, startMarker);
                }
            }
            return resp;
        }
    }

    internal class DaemonForm : Form
    {
        public void EnsureHandle()
        {
            CreateHandle();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_CLIPBOARDUPDATE)
            {
                try
                {
                    HostState.ClipboardSeq = unchecked((int)Native.GetClipboardSequenceNumber());
                }
                catch { }
                HostState.ClipEvent.Set();
            }
            base.WndProc(ref m);
        }
    }

    internal static class Program
    {
        private static JavaScriptSerializer NewSerializer()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = 64 * 1024 * 1024;
            return s;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            string dataDir = null;
            string hash = null;
            long idleMs = 600000;
            int requestedPort = 0;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (a == "--data-dir" && i + 1 < args.Length) { dataDir = args[++i]; }
                else if (a == "--hash" && i + 1 < args.Length) { hash = args[++i]; }
                else if (a == "--idle-ms" && i + 1 < args.Length)
                {
                    long v;
                    if (long.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out v)) idleMs = v;
                }
                else if (a == "--port" && i + 1 < args.Length)
                {
                    int v;
                    if (int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out v)) requestedPort = v;
                }
            }

            if (string.IsNullOrEmpty(dataDir) || string.IsNullOrEmpty(hash))
            {
                Console.Error.WriteLine("usage: clip-shell-win32 --data-dir <dir> --hash <hash> [--idle-ms <ms>] [--port <port>]");
                return 2;
            }

            Native.EnableDpiAwareness();

            HostState.DataDir = dataDir;
            HostState.Hash = hash;
            HostState.IdleMs = idleMs;
            HostState.StartedAtUtc = DateTime.UtcNow;
            HostState.TouchActivity();
            HostState.Token = GenerateToken();
            try { HostState.ClipboardSeq = unchecked((int)Native.GetClipboardSequenceNumber()); } catch { }

            Directory.CreateDirectory(dataDir);

            int port;
            HttpListener listener;
            try
            {
                listener = StartListenerWithRetry(requestedPort, out port);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("failed to bind HttpListener: " + ex.Message);
                return 1;
            }
            HostState.Port = port;

            DaemonForm form = new DaemonForm();
            form.Text = "ClipShellWin32Daemon";
            form.ShowInTaskbar = false;
            form.FormBorderStyle = FormBorderStyle.None;
            form.Opacity = 0;
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-32000, -32000);
            form.Size = new Size(1, 1);
            form.EnsureHandle();

            Native.AddClipboardFormatListener(form.Handle);

            try
            {
                WriteDaemonJson(dataDir, Process.GetCurrentProcess().Id, port, HostState.Token, hash, HostState.StartedAtUtc);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("failed to write daemon.json: " + ex.Message);
                try { listener.Close(); } catch { }
                return 1;
            }

            Thread acceptThread = new Thread(delegate() { AcceptLoop(listener, form); });
            acceptThread.IsBackground = true;
            acceptThread.Name = "ClipShellHttpAccept";
            acceptThread.Start();

            System.Windows.Forms.Timer idleTimer = new System.Windows.Forms.Timer();
            idleTimer.Interval = 5000;
            idleTimer.Tick += delegate
            {
                try
                {
                    if (HostState.IdleMs > 0)
                    {
                        long idleTicks = DateTime.UtcNow.Ticks - Interlocked.Read(ref HostState.LastActivityTicks);
                        long limitTicks = HostState.IdleMs * TimeSpan.TicksPerMillisecond;
                        if (idleTicks >= limitTicks)
                        {
                            idleTimer.Stop();
                            form.Close();
                        }
                    }
                }
                catch { }
            };
            idleTimer.Start();

            Application.Run(form);

            try { idleTimer.Stop(); } catch { }
            try { idleTimer.Dispose(); } catch { }
            try { Native.RemoveClipboardFormatListener(form.Handle); } catch { }
            try { listener.Close(); } catch { }
            DeleteDaemonJsonIfMine(dataDir, Process.GetCurrentProcess().Id);
            try { form.Dispose(); } catch { }
            return 0;
        }

        private static string GenerateToken()
        {
            byte[] buf = new byte[24];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            StringBuilder sb = new StringBuilder(buf.Length * 2);
            for (int i = 0; i < buf.Length; i++)
            {
                sb.Append(buf[i].ToString("x2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        private static int PickFreePort()
        {
            TcpListener tcp = new TcpListener(IPAddress.Loopback, 0);
            tcp.Start();
            try
            {
                return ((IPEndPoint)tcp.LocalEndpoint).Port;
            }
            finally
            {
                tcp.Stop();
            }
        }

        private static HttpListener StartListenerWithRetry(int requestedPort, out int actualPort)
        {
            Exception last = null;
            for (int attempt = 0; attempt < 5; attempt++)
            {
                int port = requestedPort != 0 ? requestedPort : PickFreePort();
                HttpListener listener = new HttpListener();
                listener.Prefixes.Add("http://127.0.0.1:" + port + "/");
                try
                {
                    listener.Start();
                    actualPort = port;
                    return listener;
                }
                catch (Exception ex)
                {
                    last = ex;
                    try { listener.Close(); } catch { }
                }
            }
            actualPort = 0;
            throw last != null ? last : new Exception("failed to bind HttpListener");
        }

        private static void WriteDaemonJson(string dataDir, int pid, int port, string token, string hash, DateTime startedAtUtc)
        {
            Dictionary<string, object> obj = new Dictionary<string, object>();
            obj["pid"] = pid;
            obj["port"] = port;
            obj["token"] = token;
            obj["hash"] = hash;
            obj["startedAt"] = startedAtUtc.ToString("o", CultureInfo.InvariantCulture);
            string json = NewSerializer().Serialize(obj);
            string dest = Path.Combine(dataDir, "daemon.json");
            string tmp = Path.Combine(dataDir, "daemon.json.tmp-" + pid);
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            if (File.Exists(dest))
            {
                File.Replace(tmp, dest, null);
            }
            else
            {
                try
                {
                    File.Move(tmp, dest);
                }
                catch (IOException)
                {
                    // Lost a race with another starter: replace instead.
                    if (File.Exists(tmp)) File.Replace(tmp, dest, null);
                }
            }
        }

        private static void DeleteDaemonJsonIfMine(string dataDir, int myPid)
        {
            try
            {
                string dest = Path.Combine(dataDir, "daemon.json");
                if (!File.Exists(dest)) return;
                string raw = File.ReadAllText(dest, Encoding.UTF8);
                Dictionary<string, object> obj = NewSerializer().Deserialize<Dictionary<string, object>>(raw);
                object pidObj;
                if (obj != null && obj.TryGetValue("pid", out pidObj) && pidObj != null)
                {
                    long pid = Convert.ToInt64(pidObj, CultureInfo.InvariantCulture);
                    if (pid == myPid) File.Delete(dest);
                }
            }
            catch { }
        }

        private static void AcceptLoop(HttpListener listener, Form form)
        {
            while (true)
            {
                HttpListenerContext ctx;
                try
                {
                    ctx = listener.GetContext();
                }
                catch
                {
                    break;
                }
                HttpListenerContext captured = ctx;
                Thread handler = new Thread(delegate() { HandleRequest(captured, form); });
                handler.IsBackground = true;
                handler.Start();
            }
        }

        private static void WriteJson(HttpListenerResponse response, int status, object obj)
        {
            try
            {
                string json = NewSerializer().Serialize(obj);
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                response.StatusCode = status;
                response.ContentType = "application/json; charset=utf-8";
                response.ContentEncoding = Encoding.UTF8;
                response.ContentLength64 = bytes.Length;
                response.OutputStream.Write(bytes, 0, bytes.Length);
                response.OutputStream.Close();
            }
            catch { }
        }

        private static Dictionary<string, object> HealthObject()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = true;
            d["pid"] = Process.GetCurrentProcess().Id;
            d["port"] = HostState.Port;
            d["hash"] = HostState.Hash;
            d["startedAt"] = HostState.StartedAtUtc.ToString("o", CultureInfo.InvariantCulture);
            d["idleMs"] = HostState.IdleMs;
            d["uptimeMs"] = (long)(DateTime.UtcNow - HostState.StartedAtUtc).TotalMilliseconds;
            d["clipboardSeq"] = (long)HostState.ClipboardSeq;
            d["bridgeBusy"] = HostState.BridgeBusy;
            return d;
        }

        private static void HandleRequest(HttpListenerContext ctx, Form form)
        {
            try
            {
                string method = ctx.Request.HttpMethod;
                string urlPath = ctx.Request.Url != null ? ctx.Request.Url.AbsolutePath : "/";
                string auth = ctx.Request.Headers["Authorization"];
                if (auth != "Bearer " + HostState.Token)
                {
                    Dictionary<string, object> unauth = new Dictionary<string, object>();
                    unauth["ok"] = false;
                    unauth["code"] = "UNAUTHORIZED";
                    unauth["error"] = "Invalid bearer token";
                    WriteJson(ctx.Response, 401, unauth);
                    return;
                }

                HostState.TouchActivity();

                if (urlPath == "/health" && method == "GET")
                {
                    WriteJson(ctx.Response, 200, HealthObject());
                    return;
                }

                if (urlPath == "/shutdown" && method == "POST")
                {
                    Dictionary<string, object> resp = new Dictionary<string, object>();
                    resp["ok"] = true;
                    resp["stopping"] = true;
                    WriteJson(ctx.Response, 200, resp);
                    // Unwind a stuck bridge wait first: the Application.Exit
                    // below is queued on the same UI thread the bridge blocks.
                    HostState.SignalBridgeCancel();
                    Thread stopper = new Thread(delegate()
                    {
                        try
                        {
                            Thread.Sleep(100);
                            form.BeginInvoke((MethodInvoker)delegate { Application.Exit(); });
                        }
                        catch { }
                    });
                    stopper.IsBackground = true;
                    stopper.Start();
                    return;
                }

                if (urlPath == "/cancel" && method == "POST")
                {
                    // Handled on the HTTP thread (never queued behind the
                    // blocked UI thread) so it can preempt a stuck wait.
                    bool wasBusy = HostState.BridgeBusy;
                    bool signalled = HostState.SignalBridgeCancel();
                    Dictionary<string, object> resp = new Dictionary<string, object>();
                    resp["ok"] = true;
                    resp["cancelled"] = signalled;
                    resp["bridgeBusy"] = wasBusy;
                    WriteJson(ctx.Response, 200, resp);
                    return;
                }

                if (urlPath == "/action" && method == "POST")
                {
                    string body;
                    using (StreamReader reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8))
                    {
                        body = reader.ReadToEnd();
                    }
                    Dictionary<string, object> req;
                    try
                    {
                        req = NewSerializer().Deserialize<Dictionary<string, object>>(body);
                    }
                    catch (Exception ex)
                    {
                        Dictionary<string, object> bad = new Dictionary<string, object>();
                        bad["ok"] = false;
                        bad["code"] = "BAD_REQUEST";
                        bad["error"] = "Invalid JSON: " + ex.Message;
                        WriteJson(ctx.Response, 400, bad);
                        return;
                    }
                    if (req == null) req = new Dictionary<string, object>();

                    string actionName = Dispatcher.GetString(req, "action", "");
                    if (actionName == "cancel" || actionName == "cancel-bridge")
                    {
                        bool signalledAction = HostState.SignalBridgeCancel();
                        Dictionary<string, object> cancelResp = new Dictionary<string, object>();
                        cancelResp["ok"] = true;
                        cancelResp["cancelled"] = signalledAction;
                        cancelResp["bridgeBusy"] = HostState.BridgeBusy;
                        WriteJson(ctx.Response, 200, cancelResp);
                        return;
                    }
                    if (actionName == "send-keys" && HostState.BridgeBusy)
                    {
                        // Keys issued to unstick a terminal (e.g. ctrl+c)
                        // must not queue behind a stuck bridge wait: cancel
                        // the wait (clipboard is restored on unwind), then
                        // the queued send-keys runs on the freed UI thread.
                        HostState.SignalBridgeCancel();
                    }
                    // Read-only actions bypass the serialized UI thread so a
                    // long exec wait cannot lock out /windows, clipboard
                    // reads, or no-focus captures.
                    bool bypassUiThread = actionName == "list-windows"
                        || actionName == "clipboard-get"
                        || (actionName == "capture" && Dispatcher.GetBool(req, "noFocus", false));

                    object resultObj = null;
                    Exception dispatchEx = null;
                    try
                    {
                        if (bypassUiThread)
                        {
                            try
                            {
                                resultObj = Dispatcher.DispatchAction(req);
                            }
                            catch (Exception ex)
                            {
                                dispatchEx = ex;
                            }
                        }
                        else
                        {
                            form.Invoke((MethodInvoker)delegate
                            {
                                try
                                {
                                    resultObj = Dispatcher.DispatchAction(req);
                                }
                                catch (Exception ex)
                                {
                                    dispatchEx = ex;
                                }
                            });
                        }
                    }
                    catch (Exception ex)
                    {
                        Dictionary<string, object> down = new Dictionary<string, object>();
                        down["ok"] = false;
                        down["code"] = "SHUTTING_DOWN";
                        down["error"] = ex.Message;
                        WriteJson(ctx.Response, 503, down);
                        return;
                    }

                    Dictionary<string, object> resp;
                    if (dispatchEx != null)
                    {
                        resp = new Dictionary<string, object>();
                        resp["ok"] = false;
                        resp["code"] = "WIN32_ERROR";
                        resp["error"] = dispatchEx.Message;
                    }
                    else
                    {
                        resp = resultObj as Dictionary<string, object>;
                        if (resp == null)
                        {
                            resp = new Dictionary<string, object>();
                            resp["ok"] = true;
                        }
                    }
                    WriteJson(ctx.Response, 200, resp);
                    return;
                }

                Dictionary<string, object> notFound = new Dictionary<string, object>();
                notFound["ok"] = false;
                notFound["code"] = "NOT_FOUND";
                notFound["error"] = "Unknown endpoint: " + method + " " + urlPath;
                WriteJson(ctx.Response, 404, notFound);
            }
            catch (Exception ex)
            {
                try
                {
                    Dictionary<string, object> err = new Dictionary<string, object>();
                    err["ok"] = false;
                    err["code"] = "WIN32_ERROR";
                    err["error"] = ex.Message;
                    WriteJson(ctx.Response, 500, err);
                }
                catch { }
            }
            finally
            {
                try { ctx.Response.Close(); } catch { }
            }
        }
    }
}
