using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

namespace TabletControl.Windows
{
    internal static class Apps
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct FileInfoNative
        {
            internal uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
            internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Startup
        {
            internal uint Size;
            internal IntPtr Reserved, Desktop, Title;
            internal uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
            internal ushort ShowWindow, ReservedSize;
            internal IntPtr ReservedBytes, StdIn, StdOut, StdErr;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo { internal IntPtr Process, Thread; internal uint Pid, Tid; }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfoNative info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint length, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processSecurity,
            IntPtr threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string currentDirectory,
            ref Startup startup, out ProcessInfo process);

        private static string LocalPath(string path, string extension)
        {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || path[1] != ':' || path[2] != '\\' ||
                path.IndexOf(':', 2) != -1 || !Char.IsLetter(path[0]) || path.IndexOf('"') != -1) throw new Failure("invalidApp");
            path = Path.GetFullPath(path);
            DriveType drive = new DriveInfo(Path.GetPathRoot(path)).DriveType;
            if ((drive != DriveType.Fixed && drive != DriveType.Removable) ||
                !String.Equals(Path.GetExtension(path), extension, StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
                throw new Failure("invalidApp");
            return path;
        }

        private static string ShortcutTarget(string path)
        {
            object shell = null, shortcut = null;
            try
            {
                shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
                shortcut = shell.GetType().InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { path });
                Type type = shortcut.GetType();
                string args = type.InvokeMember("Arguments", BindingFlags.GetProperty, null, shortcut, null) as string;
                if (!String.IsNullOrEmpty(args)) throw new Failure("invalidApp");
                return type.InvokeMember("TargetPath", BindingFlags.GetProperty, null, shortcut, null) as string;
            }
            finally
            {
                if (shortcut != null && Marshal.IsComObject(shortcut)) Marshal.ReleaseComObject(shortcut);
                if (shell != null && Marshal.IsComObject(shell)) Marshal.ReleaseComObject(shell);
            }
        }

        private static string Fingerprint(FileStream file, out string path)
        {
            var full = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(file.SafeFileHandle, full, (uint)full.Capacity, 0);
            if (length <= 4 || length >= full.Capacity || !full.ToString().StartsWith(@"\\?\", StringComparison.Ordinal))
                throw new Failure("invalidApp");
            path = LocalPath(full.ToString(4, (int)length - 4), ".exe"); // Reject redirected UNC targets too.
            FileInfoNative info;
            if (!GetFileInformationByHandle(file.SafeFileHandle, out info)) throw new Failure("invalidApp");
            return String.Format(CultureInfo.InvariantCulture, "{0:x8}:{1:x8}{2:x8}:{3:x8}{4:x8}:{5:x8}{6:x8}",
                info.Volume, info.IndexHigh, info.IndexLow, info.WriteHigh, info.WriteLow, info.SizeHigh, info.SizeLow);
        }

        private static void CheckDirectory(string path)
        {
            var attrs = File.GetAttributes(path);
            if ((attrs & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
                throw new Failure("store");
        }

        private static string Registry(bool create)
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (String.IsNullOrEmpty(appData)) throw new Failure("store");
            string parent = Path.Combine(appData, "TabletControl");
            string path = Path.Combine(parent, "WindowsApps");
            if (create) Directory.CreateDirectory(parent);
            CheckDirectory(parent);
            using (var identity = WindowsIdentity.GetCurrent())
            {
                SecurityIdentifier user = identity.User;
                if (user == null) throw new Failure("store");
                if (create && !Directory.Exists(path))
                {
                    var privateAcl = new DirectorySecurity();
                    privateAcl.SetAccessRuleProtection(true, false);
                    privateAcl.SetOwner(user);
                    privateAcl.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
                        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                    Directory.CreateDirectory(path, privateAcl);
                }
                CheckDirectory(path);
                var security = Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner);
                if (!user.Equals(security.GetOwner(typeof(SecurityIdentifier)))) throw new Failure("store");
                foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                {
                    string sid = rule.IdentityReference.Value;
                    if (rule.AccessControlType == AccessControlType.Allow && sid != user.Value &&
                        sid != "S-1-5-18" && sid != "S-1-5-32-544") throw new Failure("store");
                }
            }
            return path;
        }

        internal static void Choose()
        {
            Native.PrepareGui();
            string selected;
            using (var dialog = new OpenFileDialog())
            {
                dialog.Title = Native.OwnTitle + "\uc571 \uc120\ud0dd";
                dialog.Filter = "Windows \uc571 (*.exe;*.lnk)|*.exe;*.lnk";
                dialog.CheckFileExists = dialog.CheckPathExists = dialog.ValidateNames = dialog.RestoreDirectory = true;
                dialog.DereferenceLinks = false;
                if (dialog.ShowDialog() != DialogResult.OK) throw new Failure("cancelled");
                selected = dialog.FileName;
            }
            string name, path, fingerprint;
            try
            {
                string extension = Path.GetExtension(selected).ToLowerInvariant();
                if (extension != ".exe" && extension != ".lnk") throw new Failure("invalidApp");
                selected = LocalPath(selected, extension);
                name = Wire.Label(Path.GetFileNameWithoutExtension(selected), 255);
                if (name.Length == 0) throw new Failure("invalidApp");
                string exe = LocalPath(extension == ".lnk" ? ShortcutTarget(selected) : selected, ".exe");
                using (var file = new FileStream(exe, FileMode.Open, FileAccess.Read, FileShare.Read)) fingerprint = Fingerprint(file, out path);
            }
            catch (Exception) { throw new Failure("invalidApp"); }

            string id = Guid.NewGuid().ToString("D");
            try
            {
                string record = Path.Combine(Registry(true), id + ".json");
                using (var file = new FileStream(record, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var writer = new StreamWriter(file, new UTF8Encoding(false)))
                    writer.Write(Wire.Json().Serialize(new { path = path, fingerprint = fingerprint }));
            }
            catch (Exception) { throw new Failure("store"); }
            Wire.Send(new { op = "choose", id = id, name = name });
        }

        private static void Start(string path)
        {
            // Use a fully qualified executable and no caller-supplied arguments. Do not pass the helper's
            // protocol handles to the application, even if it is a console executable.
            var startup = new Startup { Size = (uint)Marshal.SizeOf(typeof(Startup)) };
            ProcessInfo process;
            if (!CreateProcess(path, new StringBuilder("\"" + path + "\""), IntPtr.Zero, IntPtr.Zero,
                false, 0, IntPtr.Zero, Path.GetDirectoryName(path), ref startup, out process))
            {
                int error = Marshal.GetLastWin32Error();
                throw new Failure(error == 5 || error == 740 ? "access" : "launch");
            }
            Native.CloseHandle(process.Thread);
            Native.CloseHandle(process.Process);
        }

        internal static Native.Window Launch(string id)
        {
            Guid guid;
            if (!Guid.TryParseExact(id, "D", out guid) || guid.ToString("D") != id || id[14] != '4' || "89ab".IndexOf(id[19]) == -1)
                throw new Failure("invalidApp");
            string path;
            try
            {
                string record = Path.Combine(Registry(false), id + ".json");
                if ((File.GetAttributes(record) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                    throw new Failure("invalidApp");
                Dictionary<string, string> app;
                using (var file = new FileStream(record, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var reader = new StreamReader(file, new UTF8Encoding(false, true)))
                {
                    if (file.Length > 64 * 1024) throw new Failure("invalidApp");
                    app = Wire.Json().Deserialize<Dictionary<string, string>>(reader.ReadToEnd());
                }
                using (var file = new FileStream(LocalPath(app["path"], ".exe"), FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (Fingerprint(file, out path) != app["fingerprint"]) throw new Failure("invalidApp");
                    Start(path);
                }
            }
            catch (Failure) { throw; }
            catch (Exception) { throw new Failure("invalidApp"); }

            var clock = Stopwatch.StartNew();
            Native.Window previous = null;
            long sameSince = 0;
            int count = 0;
            while (clock.ElapsedMilliseconds < 12000L)
            {
                Native.RequireDesktop();
                // Some single-instance apps forward launch to an existing process. Accept only windows
                // with the same full executable path, never an unrelated process spawned by the app.
                var matches = Native.Windows().Where(w => String.Equals(w.Owner.Path, path, StringComparison.OrdinalIgnoreCase)).ToList();
                count = matches.Count;
                var candidate = count == 1 ? matches[0] : null;
                long now = clock.ElapsedMilliseconds;
                if (candidate != null && previous != null && candidate.Handle == previous.Handle &&
                    candidate.Owner.Pid == previous.Owner.Pid && candidate.Owner.Started == previous.Owner.Started)
                {
                    if (now >= 1500 && now - sameSince >= 750) return candidate;
                }
                else sameSince = now;
                previous = candidate;
                Thread.Sleep(150);
            }
            throw new Failure(count > 1 ? "multiple" : "noWindow");
        }
    }
}
