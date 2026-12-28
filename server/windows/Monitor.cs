using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace TabletControl.Windows
{
    internal static class Monitor
    {
        private const uint MaxPacket = 20 * 1024 * 1024;
        private const int MaxPixels = 16777216;
        private static readonly byte[] Png = { 137, 80, 78, 71, 13, 10, 26, 10 };

        private static Dictionary<uint, Screen> Screens()
        {
            var result = new Dictionary<uint, Screen>();
            foreach (Screen screen in Screen.AllScreens)
            {
                // DeviceName is the Windows GDI display identity, not an array index.
                uint id = 2166136261;
                foreach (char c in screen.DeviceName.ToUpperInvariant()) id = unchecked((id ^ c) * 16777619);
                if (id == 0 || result.ContainsKey(id)) throw new Failure("helper");
                result.Add(id, screen);
            }
            return result;
        }

        private static string Name(Screen screen)
        {
            string name = screen.DeviceName.TrimEnd('\0');
            if (name.StartsWith(@"\\.\DISPLAY", StringComparison.OrdinalIgnoreCase))
            {
                uint unit;
                if (Wire.Id(name.Substring(11), out unit)) return "\ub514\uc2a4\ud50c\ub808\uc774 " + unit.ToString(CultureInfo.InvariantCulture);
            }
            return Wire.Label(name, 255);
        }

        internal static void Run(string op, string displayId)
        {
            if (op == "open") Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            var screens = Screens();
            if (op == "list")
            {
                Wire.Send(new { op = op, displays = screens.Select(pair => new {
                    id = pair.Key, name = Name(pair.Value), main = pair.Value.Primary,
                    frame = Wire.Frame(pair.Value.Bounds), visibleFrame = Wire.Frame(pair.Value.WorkingArea)
                }).ToArray() });
                return;
            }
            uint id;
            Screen screen;
            if (op != "open" || !Wire.Id(displayId, out id) || !screens.TryGetValue(id, out screen)) throw new Failure("missing");
            Open(id, screen);
        }

        private sealed class OutputWindow : Form
        {
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override CreateParams CreateParams
            {
                get
                {
                    CreateParams style = base.CreateParams;
                    style.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                    return style;
                }
            }
        }

        private static void Open(uint id, Screen initial)
        {
            Native.PrepareGui();
            var bounds = initial.WorkingArea;
            using (var window = new OutputWindow())
            using (var picture = new PictureBox())
            using (var menu = new ContextMenuStrip())
            using (var timer = new System.Windows.Forms.Timer())
            {
                window.Text = Native.OwnTitle + "\ubaa8\ub2c8\ud130 \ud45c\uc2dc";
                window.FormBorderStyle = FormBorderStyle.None;
                window.StartPosition = FormStartPosition.Manual;
                window.AutoScaleMode = AutoScaleMode.None;
                window.ShowInTaskbar = false;
                window.TopMost = true;
                window.BackColor = Color.Black;
                window.Bounds = bounds;
                picture.Dock = DockStyle.Fill;
                picture.SizeMode = PictureBoxSizeMode.Zoom;
                window.Controls.Add(picture);
                menu.Items.Add("\ud45c\uc2dc \ucc3d \ub2eb\uae30", null, delegate { window.Close(); });
                picture.ContextMenuStrip = menu;
                window.ContextMenuStrip = menu;

                Func<bool> stillSelected = delegate
                {
                    Screen screen;
                    return Native.IsWindowVisible(window.Handle) && Screens().TryGetValue(id, out screen) &&
                        screen.DeviceName == initial.DeviceName &&
                        screen.WorkingArea == bounds && window.Bounds == bounds && Screen.FromHandle(window.Handle).DeviceName == initial.DeviceName;
                };
                window.Shown += delegate
                {
                    if (!stillSelected())
                    {
                        Wire.Error("open", "changed");
                        window.Close();
                        return;
                    }
                    Wire.Send(new { op = "open", id = id, frame = Wire.Frame(window.Bounds) });
                    var reader = new Thread(delegate() { Serve(window, picture); });
                    reader.IsBackground = true;
                    reader.Start();
                    timer.Start();
                };
                timer.Interval = 1000;
                timer.Tick += delegate
                {
                    // Do not silently move a sharing window onto a different display after unplugging it.
                    try { if (!stillSelected()) window.Close(); }
                    catch (Failure) { window.Close(); }
                };
                try { Application.Run(window); }
                finally
                {
                    timer.Stop();
                    if (picture.Image != null) picture.Image.Dispose();
                }
            }
        }

        private static uint U32(byte[] bytes, int at)
        {
            return ((uint)bytes[at] << 24) | ((uint)bytes[at + 1] << 16) | ((uint)bytes[at + 2] << 8) | bytes[at + 3];
        }

        private static bool Read(Stream stream, byte[] bytes, bool allowEof)
        {
            int offset = 0;
            while (offset < bytes.Length)
            {
                int count = stream.Read(bytes, offset, bytes.Length - offset);
                if (count == 0)
                {
                    if (allowEof && offset == 0) return false;
                    throw new EndOfStreamException();
                }
                offset += count;
            }
            return true;
        }

        private static byte[] Packet(Stream input)
        {
            byte[] header = new byte[4];
            if (!Read(input, header, true)) return null;
            uint size = U32(header, 0);
            if (size > MaxPacket) throw new InvalidDataException();
            var bytes = new byte[(int)size];
            Read(input, bytes, false);
            return bytes;
        }

        private static bool AllowedSize(uint width, uint height)
        {
            return width > 0 && height > 0 && width <= MaxPixels / height;
        }

        private static ImageFormat CheckHeader(byte[] bytes)
        {
            if (bytes.Length >= 33 && Png.SequenceEqual(bytes.Take(8)) && U32(bytes, 8) == 13 &&
                U32(bytes, 12) == 0x49484452 && AllowedSize(U32(bytes, 16), U32(bytes, 20))) return ImageFormat.Png;
            if (bytes.Length < 4 || bytes[0] != 0xff || bytes[1] != 0xd8) return null;
            int i = 2;
            // Inspect SOF dimensions before letting GDI+ decode a potentially oversized image.
            while (i + 3 < bytes.Length && bytes[i++] == 0xff)
            {
                while (i < bytes.Length && bytes[i] == 0xff) i++;
                if (i + 2 >= bytes.Length) return null;
                int marker = bytes[i++];
                if (marker == 0xda || marker == 0xd9) return null;
                int length = (bytes[i] << 8) | bytes[i + 1];
                if (length < 2 || i + length > bytes.Length) return null;
                if (marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc)
                {
                    if (length < 8) return null;
                    uint height = (uint)((bytes[i + 3] << 8) | bytes[i + 4]);
                    uint width = (uint)((bytes[i + 5] << 8) | bytes[i + 6]);
                    return AllowedSize(width, height) ? ImageFormat.Jpeg : null;
                }
                i += length;
            }
            return null;
        }

        private static Bitmap Decode(byte[] bytes)
        {
            ImageFormat format = CheckHeader(bytes);
            if (format == null) return null;
            try
            {
                using (var stream = new MemoryStream(bytes, false))
                using (var decoded = Image.FromStream(stream, false, true))
                {
                    if (decoded.RawFormat.Guid != format.Guid || !AllowedSize((uint)decoded.Width, (uint)decoded.Height))
                        return null;
                    // PictureBox must own the rendered bitmap independently of the packet stream.
                    return new Bitmap(decoded);
                }
            }
            catch (ArgumentException) { return null; }
            catch (ExternalException) { return null; }
            catch (OutOfMemoryException) { return null; }
        }

        private static void Serve(Form window, PictureBox picture)
        {
            try
            {
                using (var input = Console.OpenStandardInput())
                {
                    byte[] bytes;
                    while ((bytes = Packet(input)) != null)
                    {
                        bool clear = bytes.Length == 0;
                        string op = clear ? "clear" : "show";
                        Bitmap image = clear ? null : Decode(bytes);
                        if (!clear && image == null) { Wire.Error(op, "image"); continue; }
                        try
                        {
                            window.Invoke((MethodInvoker)delegate
                            {
                                Image old = picture.Image;
                                picture.Image = image;
                                image = null;
                                if (old != null) old.Dispose();
                            });
                            Wire.Send(new { op = op });
                        }
                        finally { if (image != null) image.Dispose(); }
                    }
                }
            }
            catch (IOException) { }
            catch (InvalidDataException) { }
            catch (InvalidOperationException) { } // The form was closed while the worker was reading.
            finally
            {
                try { window.BeginInvoke((MethodInvoker)window.Close); }
                catch (InvalidOperationException) { }
            }
        }

        internal static void SelfTest()
        {
            using (var bitmap = new Bitmap(3, 2))
            {
                foreach (ImageFormat format in new[] { ImageFormat.Jpeg, ImageFormat.Png })
                {
                    using (var stream = new MemoryStream())
                    {
                        bitmap.Save(stream, format);
                        using (var decoded = Decode(stream.ToArray()))
                            if (decoded == null || decoded.Width != 3 || decoded.Height != 2)
                                throw new InvalidOperationException("Monitor image check failed.");
                    }
                }
            }
            using (var stream = new MemoryStream(new byte[] { 0, 0, 0, 3, 1, 2, 3, 0, 0, 0, 0 }))
            {
                if (!Packet(stream).SequenceEqual(new byte[] { 1, 2, 3 }) || Packet(stream).Length != 0 || Packet(stream) != null)
                    throw new InvalidOperationException("Monitor packet check failed.");
            }
        }
    }
}
