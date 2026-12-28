using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace TabletControl.Windows
{
    public static class Entry
    {
        public static void Run(string mode, string op, string windowId, string pid, string started,
            string appId, string displayId, bool viewOnly)
        {
            op = op.ToLowerInvariant();
            try
            {
                Native.RequireDesktop();
                Native.UsePhysicalPixels();
                if (mode.Equals("monitor", StringComparison.OrdinalIgnoreCase)) Monitor.Run(op, displayId);
                else Control.Run(op, windowId, pid, started, appId, viewOnly);
            }
            catch (Failure error) { Wire.Error(op, error.Message); }
            catch (Exception) { Wire.Error(op, "helper"); }
        }

        // Compile and check the ABI and wire format without requiring an interactive desktop.
        public static void SelfTest()
        {
            if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA ||
                Marshal.SizeOf(typeof(Native.Input)) != (IntPtr.Size == 8 ? 40 : 28))
                throw new InvalidOperationException("STA / INPUT ABI check failed.");
            Control.SelfTest();
            Monitor.SelfTest();
            Wire.Send(new { op = "selfTest", ok = true, text = "\ud55c\uae00" });
        }
    }

    internal sealed class Failure : Exception
    {
        internal Failure(string code) : base(code) { }
    }

    internal static class Wire
    {
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private static readonly StreamWriter Output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        private static readonly object OutputLock = new object();
        private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

        internal static StreamReader Input()
        {
            return new StreamReader(Console.OpenStandardInput(), Utf8, false);
        }

        internal static JavaScriptSerializer Json()
        {
            return new JavaScriptSerializer { MaxJsonLength = 21 * 1024 * 1024, RecursionLimit = 12 };
        }

        internal static void Send(object reply)
        {
            string line = Json().Serialize(reply);
            lock (OutputLock)
            {
                Output.WriteLine(line);
                Output.Flush();
            }
        }

        internal static void Error(string op, string code)
        {
            Send(new { op = op, error = code });
        }

        internal static bool Id(string value, out uint id)
        {
            return UInt32.TryParse(value, NumberStyles.None, Invariant, out id) && id != 0;
        }

        internal static ulong Generation(string value)
        {
            ulong number;
            if (!UInt64.TryParse(value, NumberStyles.None, Invariant, out number) || number == 0)
                throw new Failure("missing");
            return number;
        }

        internal static string Stamp(ulong value) { return value.ToString(Invariant); }

        internal static object Frame(Rectangle r)
        {
            return new { x = r.X, y = r.Y, width = r.Width, height = r.Height };
        }

        internal static string Label(string name, int limit)
        {
            string text = Regex.Replace(name, @"[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]", " ").Trim();
            if (text.Length <= limit) return text;
            return text.Substring(0, Char.IsHighSurrogate(text[limit - 1]) ? limit - 1 : limit).TrimEnd();
        }
    }

    internal static class Native
    {
        internal const string OwnTitle = "TabletControl Windows: ";
        private static readonly uint OwnPid = GetCurrentProcessId();

        [StructLayout(LayoutKind.Sequential)]
        internal struct Pt
        {
            internal int X, Y;
            internal Pt(int x, int y) { X = x; Y = y; }
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct Rect { internal int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        internal struct GuiState
        {
            internal uint Size, Flags;
            internal IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
            internal Rect CaretBounds;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct Mouse
        {
            internal int X, Y;
            internal uint Data, Flags, Time;
            internal UIntPtr Extra;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct Keyboard
        {
            internal ushort Key, Scan;
            internal uint Flags, Time;
            internal UIntPtr Extra;
        }

        [StructLayout(LayoutKind.Explicit)]
        internal struct InputData
        {
            [FieldOffset(0)] internal Mouse Mouse;
            [FieldOffset(0)] internal Keyboard Keyboard;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct Input
        {
            internal uint Type;
            internal InputData Data;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileTime { internal uint Low, High; }

        internal sealed class Owner
        {
            internal uint Pid;
            internal ulong Started;
            internal string Path;
        }

        internal sealed class Window
        {
            internal IntPtr Handle;
            internal string Title;
            internal Owner Owner;
        }

        private delegate bool EnumProc(IntPtr hwnd, IntPtr data);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc fn, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowEx(uint ex, string type,
            string name, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
        [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] private static extern IntPtr GetDesktopWindow();
        [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attr, out int value, int size);
        [DllImport("user32.dll")] internal static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
        [DllImport("user32.dll")] internal static extern bool ClientToScreen(IntPtr hwnd, ref Pt point);
        [DllImport("user32.dll")] internal static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
        [DllImport("user32.dll")] internal static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] internal static extern bool GetGUIThreadInfo(uint thread, ref GuiState state);
        [DllImport("user32.dll")] internal static extern IntPtr WindowFromPoint(Pt point);
        [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Pt point);
        [DllImport("user32.dll")] internal static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] internal static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll", SetLastError = true)] internal static extern uint SendInput(uint count, Input[] inputs, int size);
        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint thread);
        [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(
            IntPtr handle, int index, StringBuilder info, int bytes, out int needed);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
        [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] internal static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out FileTime create,
            out FileTime exit, out FileTime kernel, out FileTime user);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(
            IntPtr process, uint flags, StringBuilder file, ref int size);

        internal static void PrepareGui()
        {
            // Node starts the PowerShell console with SW_HIDE. Consume that first ShowWindow state
            // on a zero-sized, nonactivating window, not on the actual picker or monitor form.
            IntPtr placeholder = CreateWindowEx(0x08000080, "STATIC", "", 0x80000000, 0, 0, 0, 0,
                IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (placeholder == IntPtr.Zero) throw new Failure("helper");
            try { ShowWindow(placeholder, 0); }
            finally { DestroyWindow(placeholder); }
        }

        internal static void UsePhysicalPixels()
        {
            try
            {
                // PER_MONITOR_AWARE_V2 (or V1 on older Windows 10).
                if (SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero ||
                    SetThreadDpiAwarenessContext(new IntPtr(-3)) != IntPtr.Zero) return;
            }
            catch (EntryPointNotFoundException) { }
            SetProcessDPIAware();
        }

        private static string DesktopName(IntPtr desktop)
        {
            if (desktop == IntPtr.Zero) return null;
            var buffer = new StringBuilder(256);
            int needed;
            return GetUserObjectInformation(desktop, 2, buffer, buffer.Capacity * 2, out needed) ? buffer.ToString() : null;
        }

        internal static void RequireDesktop()
        {
            if (!Environment.UserInteractive) throw new Failure("desktop");
            IntPtr desktop = OpenInputDesktop(0, false, 0x1); // DESKTOP_READOBJECTS
            try
            {
                string active = DesktopName(desktop);
                if (active == null || active != DesktopName(GetThreadDesktop(GetCurrentThreadId())))
                    throw new Failure("desktop");
            }
            finally { if (desktop != IntPtr.Zero) CloseDesktop(desktop); }
        }

        internal static IntPtr Handle(uint id) { return new IntPtr(unchecked((int)id)); }
        internal static uint Id(IntPtr hwnd) { return unchecked((uint)hwnd.ToInt64()); }
        internal static IntPtr Root(IntPtr hwnd) { return GetAncestor(hwnd, 2); }

        internal static Owner ProcessOwner(uint pid, bool withPath)
        {
            if (pid == 0 || pid == OwnPid) return null;
            IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (process == IntPtr.Zero) return null;
            try
            {
                FileTime created, exit, kernel, user;
                if (!GetProcessTimes(process, out created, out exit, out kernel, out user)) return null;
                var owner = new Owner { Pid = pid, Started = ((ulong)created.High << 32) | created.Low };
                if (withPath)
                {
                    var path = new StringBuilder(32768);
                    int length = path.Capacity;
                    if (!QueryFullProcessImageName(process, 0, path, ref length)) return null;
                    owner.Path = path.ToString();
                }
                return owner;
            }
            finally { CloseHandle(process); }
        }

        internal static string WindowTitle(IntPtr hwnd)
        {
            if (!IsWindowVisible(hwnd) || Root(hwnd) != hwnd || hwnd == GetShellWindow() || hwnd == GetDesktopWindow())
                return null;
            int cloaked;
            if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) != 0 || cloaked != 0) return null;
            var text = new StringBuilder(1025);
            if (GetClassName(hwnd, text, 256) == 0) return null;
            switch (text.ToString())
            {
                case "Progman": case "WorkerW": case "Shell_TrayWnd": case "Shell_SecondaryTrayWnd":
                case "TaskSwitcherWnd": case "MultitaskingViewFrame": return null;
            }
            if (GetWindowText(hwnd, text, text.Capacity) == 0) return null;
            string title = Wire.Label(text.ToString(), 1024);
            return title.Length == 0 || title.StartsWith(OwnTitle, StringComparison.Ordinal) ? null : title;
        }

        internal static List<Window> Windows()
        {
            var result = new List<Window>();
            var owners = new Dictionary<uint, Owner>();
            EnumWindows(delegate(IntPtr hwnd, IntPtr data)
            {
                if (result.Count == 1024) return false;
                string title = WindowTitle(hwnd);
                if (title == null || IsIconic(hwnd)) return true;
                uint pid;
                if (GetWindowThreadProcessId(hwnd, out pid) == 0) return true;
                Owner owner;
                if (!owners.TryGetValue(pid, out owner)) owners[pid] = owner = ProcessOwner(pid, true);
                if (owner != null) result.Add(new Window { Handle = hwnd, Title = title, Owner = owner });
                return true;
            }, IntPtr.Zero);
            return result;
        }
    }
}
