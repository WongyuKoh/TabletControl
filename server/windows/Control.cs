using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace TabletControl.Windows
{
    internal static class Control
    {
        private const int MaxJpeg = 15 * 1024 * 1024;
        private const uint LeftDown = 0x2, LeftUp = 0x4, RightDown = 0x8, RightUp = 0x10;
        private const uint Extended = 0x1, KeyUp = 0x2, Unicode = 0x4;
        private static readonly int InputSize = Marshal.SizeOf(typeof(Native.Input));
        private static readonly int[] Modifiers = { 0x10, 0x11, 0x12, 0x5b, 0x5c };
        private static readonly int[] Buttons = { 0x01, 0x02, 0x04, 0x05, 0x06 };
        private static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort>(StringComparer.Ordinal) {
            {"Enter", 0x0d}, {"Backspace", 0x08}, {"Tab", 0x09}, {"Escape", 0x1b}, {"Delete", 0x2e},
            {"Home", 0x24}, {"End", 0x23}, {"PageUp", 0x21}, {"PageDown", 0x22},
            {"ArrowUp", 0x26}, {"ArrowDown", 0x28}, {"ArrowLeft", 0x25}, {"ArrowRight", 0x27}
        };
        private static readonly Dictionary<string, ushort> Shortcuts = new Dictionary<string, ushort>(StringComparer.Ordinal) {
            {"copy", 'C'}, {"paste", 'V'}, {"cut", 'X'}, {"selectAll", 'A'}, {"undo", 'Z'}, {"redo", 'Y'}
        };
        private static readonly Color Empty = Color.FromArgb(3, 235, 7);

        internal static void Run(string op, string windowId, string pid, string started, string appId, bool viewOnly)
        {
            if (op == "list")
            {
                var windows = Native.Windows().Select(w => new {
                    id = Native.Id(w.Handle), pid = w.Owner.Pid, started = Wire.Stamp(w.Owner.Started), title = w.Title,
                    app = Wire.Label(Path.GetFileNameWithoutExtension(w.Owner.Path), 255)
                }).Where(w => w.app.Length != 0).ToArray();
                Wire.Send(new { op = op, windows = windows });
                return;
            }
            if (op == "choose") { Apps.Choose(); return; }
            if (op != "open") throw new Failure("helper");

            uint id, owner;
            Session session;
            if (!String.IsNullOrEmpty(appId))
            {
                Native.Window window = Apps.Launch(appId);
                session = new Session(window.Handle, window.Owner.Pid, window.Owner.Started, viewOnly);
            }
            else
            {
                if (!Wire.Id(windowId, out id) || !Wire.Id(pid, out owner)) throw new Failure("missing");
                session = new Session(Native.Handle(id), owner, Wire.Generation(started), viewOnly);
            }
            session.Bounds();
            Wire.Send(new { op = "open" });
            Serve(session);
        }

        // One consumer serializes native operations. The reader notices EOF even during a drag
        // or PrintWindow, so a disconnected client cannot leave a queued input to replay later.
        private static void Serve(Session session)
        {
            var queue = new BlockingCollection<string>(2);
            var disconnected = new CancellationTokenSource();
            var token = disconnected.Token;
            var reader = new Thread(delegate()
            {
                try
                {
                    using (var input = Wire.Input())
                    {
                        string line;
                        while ((line = input.ReadLine()) != null && line.Length <= 8192) queue.Add(line);
                    }
                }
                catch (IOException) { }
                catch (System.Text.DecoderFallbackException) { }
                finally { disconnected.Cancel(); }
            });
            reader.IsBackground = true;
            reader.Start();
            try
            {
                while (!token.IsCancellationRequested)
                {
                    var request = Wire.Json().DeserializeObject(queue.Take(token)) as Dictionary<string, object>;
                    string op = Field(request, "op") as string;
                    if (op != "frame" && op != "input") return;
                    try
                    {
                        token.ThrowIfCancellationRequested();
                        if (op == "frame") Wire.Send(new { op = op, jpeg = Convert.ToBase64String(session.Frame()) });
                        else
                        {
                            session.Apply(Field(request, "event") as Dictionary<string, object>, token);
                            Wire.Send(new { op = op });
                        }
                    }
                    catch (Failure error) { Wire.Error(op, error.Message); }
                }
            }
            catch (OperationCanceledException) { }
            catch (ArgumentException) { /* Broken protocol: close the pipe. */ }
            catch (InvalidOperationException) { }
            catch (IOException) { }
        }

        private static bool Print(IntPtr hwnd, Bitmap bitmap, uint flags)
        {
            bool drawn;
            using (Graphics graphics = Graphics.FromImage(bitmap))
            {
                graphics.Clear(Empty);
                IntPtr dc = graphics.GetHdc();
                try { drawn = Native.PrintWindow(hwnd, dc, flags); }
                finally { graphics.ReleaseHdc(dc); }
            }
            int marker = Empty.ToArgb();
            return drawn && (bitmap.GetPixel(0, 0).ToArgb() != marker ||
                bitmap.GetPixel(bitmap.Width / 2, bitmap.Height / 2).ToArgb() != marker ||
                bitmap.GetPixel(bitmap.Width - 1, bitmap.Height - 1).ToArgb() != marker);
        }

        private static byte[] Encode(Bitmap bitmap)
        {
            ImageCodecInfo jpeg = ImageCodecInfo.GetImageEncoders().First(codec => codec.FormatID == ImageFormat.Jpeg.Guid);
            using (var stream = new MemoryStream())
            {
                foreach (long quality in new long[] { 82, 60, 40, 20 })
                {
                    stream.SetLength(0);
                    using (var settings = new EncoderParameters(1))
                    {
                        settings.Param[0] = new EncoderParameter(Encoder.Quality, quality);
                        bitmap.Save(stream, jpeg, settings);
                    }
                    if (stream.Length <= MaxJpeg) return stream.ToArray();
                }
            }
            throw new Failure("capture");
        }

        private sealed class Session
        {
            private readonly IntPtr hwnd;
            private readonly uint pid;
            private readonly ulong started;
            private readonly bool viewOnly;
            private Rectangle lastFrame;

            internal Session(IntPtr hwnd, uint pid, ulong started, bool viewOnly)
            {
                this.hwnd = hwnd;
                this.pid = pid;
                this.started = started;
                this.viewOnly = viewOnly;
            }

            private uint ThreadId()
            {
                uint currentPid;
                uint thread = Native.GetWindowThreadProcessId(hwnd, out currentPid);
                if (thread == 0 || currentPid != pid) throw new Failure("missing");
                return thread;
            }

            internal Rectangle Bounds()
            {
                ThreadId();
                Native.Owner owner = Native.ProcessOwner(pid, false);
                if (owner == null || owner.Started != started) throw new Failure("missing");
                if (Native.IsIconic(hwnd)) throw new Failure("minimized");
                if (Native.WindowTitle(hwnd) == null) throw new Failure("missing");
                Native.Rect rect;
                if (!Native.GetClientRect(hwnd, out rect)) throw new Failure("missing");
                var a = new Native.Pt(rect.Left, rect.Top);
                var b = new Native.Pt(rect.Right, rect.Bottom);
                if (!Native.ClientToScreen(hwnd, ref a) || !Native.ClientToScreen(hwnd, ref b)) throw new Failure("missing");
                var bounds = Rectangle.FromLTRB(a.X, a.Y, b.X, b.Y);
                if (bounds.Width <= 0 || bounds.Height <= 0 || (long)bounds.Width * bounds.Height > 40000000L)
                    throw new Failure("capture");
                return bounds;
            }

            internal byte[] Frame()
            {
                lastFrame = Rectangle.Empty;
                Native.RequireDesktop();
                var bounds = Bounds();
                RequireCaptureAllowed();
                byte[] jpeg;
                try
                {
                    using (var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
                    {
                        // Do not fall back to grabbing the desktop or anything in front of this window.
                        if (!Print(hwnd, bitmap, 0x3) && !Print(hwnd, bitmap, 0x1)) throw new Failure("capture");
                        // Coordinates stay normalized to the full client area; transport can use fewer pixels.
                        double scale = 2560.0 / Math.Max(bitmap.Width, bitmap.Height);
                        if (scale >= 1) jpeg = Encode(bitmap);
                        else
                        {
                            using (var resized = new Bitmap(bitmap, Math.Max(1, (int)Math.Round(bitmap.Width * scale)),
                                Math.Max(1, (int)Math.Round(bitmap.Height * scale)))) jpeg = Encode(resized);
                        }
                    }
                }
                catch (ExternalException) { throw new Failure("capture"); }
                catch (ArgumentException) { throw new Failure("capture"); }
                catch (OutOfMemoryException) { throw new Failure("capture"); }
                Native.RequireDesktop();
                if (Bounds() != bounds) throw new Failure("changed");
                RequireCaptureAllowed();
                lastFrame = bounds;
                return jpeg;
            }

            private void RequireCaptureAllowed()
            {
                uint affinity;
                if (Native.GetWindowDisplayAffinity(hwnd, out affinity) && affinity != 0) throw new Failure("capture");
            }

            private Rectangle Current()
            {
                var bounds = Bounds();
                if (bounds != lastFrame) throw new Failure("changed");
                return bounds;
            }

            private void Activate()
            {
                if (!Native.IsWindowEnabled(hwnd)) throw new Failure("focus");
                if (Native.GetForegroundWindow() == hwnd) return;
                Native.SetForegroundWindow(hwnd);
                for (int i = 0; i < 10 && Native.GetForegroundWindow() != hwnd; i++) Thread.Sleep(15);
                if (Native.GetForegroundWindow() != hwnd) throw new Failure("focus");
            }

            private void Verify(Native.Pt? point, bool drag, CancellationToken token)
            {
                token.ThrowIfCancellationRequested();
                Current();
                if (Native.GetForegroundWindow() != hwnd || !Native.IsWindowEnabled(hwnd) ||
                    Modifiers.Any(Down) || (!drag && Buttons.Any(Down))) throw new Failure("focus");
                var state = new Native.GuiState { Size = (uint)Marshal.SizeOf(typeof(Native.GuiState)) };
                if (!Native.GetGUIThreadInfo(ThreadId(), ref state) || (state.Flags & 0x1e) != 0 ||
                    (state.Capture != IntPtr.Zero && (!drag || Native.Root(state.Capture) != hwnd)))
                    throw new Failure("focus");
                if (point.HasValue ? Native.Root(Native.WindowFromPoint(point.Value)) != hwnd : Native.Root(state.Focus) != hwnd)
                    throw new Failure("focus");
            }

            private void Move(Native.Pt point, bool drag, CancellationToken token)
            {
                Verify(point, drag, token);
                if (!Native.SetCursorPos(point.X, point.Y) || !CursorAt(point)) throw new Failure("focus");
                Verify(point, drag, token);
                if (!CursorAt(point)) throw new Failure("focus");
            }

            private static bool CursorAt(Native.Pt expected)
            {
                Native.Pt actual;
                return Native.GetCursorPos(out actual) && actual.X == expected.X && actual.Y == expected.Y;
            }

            private void Drag(Native.Pt start, Native.Pt end, int duration, uint down, uint up, CancellationToken token)
            {
                Verify(end, false, token);
                Move(start, false, token);
                Send(Mouse(down));
                try
                {
                    var clock = Stopwatch.StartNew();
                    Native.Pt last = start;
                    int steps = (duration + 15) / 16;
                    for (int i = 1; i <= steps; i++)
                    {
                        int delay = duration * i / steps - (int)clock.ElapsedMilliseconds;
                        if (delay > 0 && token.WaitHandle.WaitOne(delay)) token.ThrowIfCancellationRequested();
                        if (!CursorAt(last)) throw new Failure("focus");
                        last = new Native.Pt(start.X + (int)((long)(end.X - start.X) * i / steps),
                            start.Y + (int)((long)(end.Y - start.Y) * i / steps));
                        Move(last, true, token);
                    }
                }
                finally
                {
                    // After losing focus, only release our button; never move or click in a different window.
                    Send(Mouse(up));
                }
            }

            internal void Apply(Dictionary<string, object> data, CancellationToken token)
            {
                if (viewOnly) throw new Failure("readOnly");
                var action = new Action(data);
                Native.RequireDesktop();
                var bounds = Current();
                Activate();
                if (action.KeyInputs != null)
                {
                    Verify(null, false, token);
                    Send(action.KeyInputs);
                    return;
                }
                var point = PointIn(bounds, action.X, action.Y);
                if (action.Type == "scroll")
                {
                    Move(point, false, token);
                    var wheels = new List<Native.Input>(2);
                    if (action.Dy != 0) wheels.Add(Mouse(0x0800, (int)Math.Round(-action.Dy, MidpointRounding.AwayFromZero)));
                    if (action.Dx != 0) wheels.Add(Mouse(0x1000, (int)Math.Round(action.Dx, MidpointRounding.AwayFromZero)));
                    if (wheels.Count != 0) Send(wheels.ToArray());
                    return;
                }
                bool right = (action.Type == "secondary") ^ (Native.GetSystemMetrics(23) != 0);
                uint down = right ? RightDown : LeftDown, up = right ? RightUp : LeftUp;
                if (action.Type == "drag")
                {
                    Drag(point, PointIn(bounds, action.ToX, action.ToY), action.Duration, down, up, token);
                    return;
                }
                Move(point, false, token);
                Send(Mouse(down), Mouse(up));
                if (action.Type == "double")
                {
                    if (token.WaitHandle.WaitOne(35)) token.ThrowIfCancellationRequested();
                    Verify(point, false, token);
                    if (!CursorAt(point)) throw new Failure("focus");
                    Send(Mouse(down), Mouse(up));
                }
            }
        }

        private static Native.Pt PointIn(Rectangle r, double x, double y)
        {
            return new Native.Pt(r.X + Math.Min(r.Width - 1, (int)(x * r.Width)), r.Y + Math.Min(r.Height - 1, (int)(y * r.Height)));
        }

        private static bool Down(int key) { return (Native.GetAsyncKeyState(key) & 0x8000) != 0; }

        private static Native.Input Mouse(uint flags, int data = 0)
        {
            return new Native.Input { Data = new Native.InputData { Mouse = new Native.Mouse {
                Flags = flags, Data = unchecked((uint)data)
            } } };
        }

        private static Native.Input Key(ushort key, uint flags = 0, ushort scan = 0)
        {
            return new Native.Input { Type = 1, Data = new Native.InputData { Keyboard = new Native.Keyboard {
                Key = key, Scan = scan, Flags = flags
            } } };
        }

        private static void Send(params Native.Input[] inputs)
        {
            uint sent = Native.SendInput((uint)inputs.Length, inputs, InputSize);
            if (sent == inputs.Length) return;
            // A partial batch may have injected a down event without its corresponding release.
            var releases = new List<Native.Input>();
            for (int i = 0; i < sent; i++)
            {
                if (inputs[i].Type == 0)
                {
                    uint flags = inputs[i].Data.Mouse.Flags;
                    if (flags == LeftDown || flags == RightDown) releases.Add(Mouse(flags << 1));
                    else if ((flags == LeftUp || flags == RightUp) && releases.Count != 0) releases.RemoveAt(releases.Count - 1);
                }
                else
                {
                    var key = inputs[i].Data.Keyboard;
                    if ((key.Flags & KeyUp) == 0) releases.Add(Key(key.Key, key.Flags | KeyUp, key.Scan));
                    else if (releases.Count != 0) releases.RemoveAt(releases.Count - 1);
                }
            }
            if (releases.Count != 0)
            {
                releases.Reverse();
                Native.SendInput((uint)releases.Count, releases.ToArray(), InputSize);
            }
            // Windows does not report UIPI as a separate SendInput error.
            throw new Failure("access");
        }

        private static object Field(Dictionary<string, object> data, string field)
        {
            object value;
            return data != null && data.TryGetValue(field, out value) ? value : null;
        }

        private static double Number(Dictionary<string, object> data, string field, double min, double max)
        {
            object number = Field(data, field);
            if (!(number is int || number is long || number is decimal || number is double)) throw new Failure("input");
            double value = Convert.ToDouble(number);
            if (Double.IsNaN(value) || value < min || value > max) throw new Failure("input");
            return value;
        }

        private static void RequireFields(Dictionary<string, object> data, int count)
        {
            if (data.Count != count) throw new Failure("input");
        }

        private sealed class Action
        {
            internal readonly string Type;
            internal readonly double X, Y, ToX, ToY, Dx, Dy;
            internal readonly int Duration;
            internal readonly Native.Input[] KeyInputs;

            internal Action(Dictionary<string, object> data)
            {
                Type = Field(data, "type") as string;
                ushort key;
                uint flags;
                switch (Type)
                {
                    case "key":
                    case "shortcut":
                        bool shortcut = Type == "shortcut";
                        string name = Field(data, "key") as string;
                        RequireFields(data, 2);
                        if (name == null || !(shortcut ? Shortcuts : Keys).TryGetValue(name, out key)) throw new Failure("input");
                        flags = !shortcut && key >= 0x21 ? Extended : 0;
                        KeyInputs = shortcut ? new[] { Key(0x11), Key(key), Key(key, KeyUp), Key(0x11, KeyUp) } :
                            new[] { Key(key, flags), Key(key, flags | KeyUp) };
                        break;
                    case "back": case "forward": case "reload":
                        RequireFields(data, 1);
                        key = (ushort)(Type == "back" ? 0xa6 : Type == "forward" ? 0xa7 : 0xa8);
                        KeyInputs = new[] { Key(key, Extended), Key(key, Extended | KeyUp) };
                        break;
                    case "text":
                        RequireFields(data, 2);
                        string text = Field(data, "text") as string;
                        if (String.IsNullOrEmpty(text) || text.Length > 512) throw new Failure("input");
                        KeyInputs = new Native.Input[text.Length * 2];
                        for (int i = 0; i < text.Length; i++)
                        {
                            char ch = text[i];
                            if (Char.IsControl(ch) || ch == '\u2028' || ch == '\u2029' ||
                                (Char.IsHighSurrogate(ch) && (i + 1 == text.Length || !Char.IsLowSurrogate(text[i + 1]))) ||
                                (Char.IsLowSurrogate(ch) && (i == 0 || !Char.IsHighSurrogate(text[i - 1])))) throw new Failure("input");
                            KeyInputs[i * 2] = Key(0, Unicode, ch);
                            KeyInputs[i * 2 + 1] = Key(0, Unicode | KeyUp, ch);
                        }
                        break;
                    case "tap": case "double": case "secondary": case "drag": case "scroll":
                        RequireFields(data, Type == "drag" ? 6 : Type == "scroll" ? 5 : 3);
                        X = Number(data, "x", 0, 1);
                        Y = Number(data, "y", 0, 1);
                        if (Type == "scroll")
                        {
                            Dx = Number(data, "dx", -2400, 2400);
                            Dy = Number(data, "dy", -2400, 2400);
                        }
                        if (Type == "drag")
                        {
                            ToX = Number(data, "toX", 0, 1);
                            ToY = Number(data, "toY", 0, 1);
                            double millis = Number(data, "duration", 60, 1200);
                            Duration = (int)millis;
                            if (millis != Duration) throw new Failure("input");
                        }
                        break;
                    default: throw new Failure("input");
                }
            }
        }

        internal static void SelfTest()
        {
            var p = PointIn(new Rectangle(-100, -10, 10, 20), 1, 1);
            var text = new Action(new Dictionary<string, object> { { "type", "text" }, { "text", "\ud55c\ud83d\ude00" } });
            if (p.X != -91 || p.Y != 9 || text.KeyInputs.Length != 6 || text.KeyInputs[0].Data.Keyboard.Scan != '\ud55c' ||
                text.KeyInputs[3].Data.Keyboard.Flags != (Unicode | KeyUp)) throw new InvalidOperationException("Input check failed.");
            using (var bitmap = new Bitmap(3, 2, PixelFormat.Format24bppRgb))
            {
                byte[] jpeg = Encode(bitmap);
                if (jpeg.Length < 4 || jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[jpeg.Length - 1] != 0xd9)
                    throw new InvalidOperationException("JPEG check failed.");
            }
        }
    }
}
