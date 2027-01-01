// The bridge's icon next to the clock. It runs the bridge without a window, shows the pairing code, and checks the setup.
// Written for the C# compiler that comes with Windows, so building it needs nothing extra.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Json = System.Collections.Generic.Dictionary<string, object>;

static class App {
    public const string Name = "Bionic Phone Bridge", RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    public static readonly string Folder = Path.GetDirectoryName(Application.ExecutablePath), Node = Path.Combine(Folder, @"node\node.exe");
    public static readonly string Data = Environment.GetEnvironmentVariable("BIONIC_PHONE_DATA") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Name, "data");
    public static readonly int Port = ParsePort();
    static int ParsePort() {
        int p;
        return int.TryParse(Environment.GetEnvironmentVariable("BIONIC_PHONE_PORT"), out p) && p >= 1 && p <= 65535 ? p : 8788;
    }
    [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);

    [STAThread] static int Main(string[] args) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        if (args.Contains("--uninstall")) return Uninstall.Run(args.Contains("--quiet"));
        if (args.Contains("--quit")) { Signal("quit"); return 0; }
        if (args.Contains("--check")) { Signal("check"); return 0; }
        bool first;
        string who = Port == 8788 ? "" : "-" + Port;
        using (new Mutex(true, @"Local\BionicPhoneBridge" + who, out first)) {
            if (!first) { Signal("show"); return 0; }
            Application.ThreadException += (s, e) => Log.Write("tray: " + e.Exception);
            Application.Run(new Tray(args.Contains("--startup"), args.Contains("--pair")));
        }
        return 0;
    }
    public static EventWaitHandle Bell(string what) { return new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\BionicPhoneBridge-" + what + (Port == 8788 ? "" : "-" + Port)); }
    static void Signal(string what) { using (var e = Bell(what)) e.Set(); }
    public static string Str(object o) { return o == null ? "" : Convert.ToString(o); }
    public static object Get(Json j, string k) { object v; return j != null && j.TryGetValue(k, out v) ? v : null; }
    public static bool Yes(Json j, string k) { return Get(j, k) is bool && (bool)Get(j, k); }
}

static class Log {
    static readonly string BaseDir = Path.GetDirectoryName(App.Data) ?? App.Data;
    public static readonly string File = Path.Combine(BaseDir, "bridge.log");
    static readonly object gate = new object();
    public static void Write(string line) {
        lock (gate) try {
            Directory.CreateDirectory(Path.GetDirectoryName(File));
            var f = new FileInfo(File); if (f.Exists && f.Length > 1000000) { System.IO.File.Delete(File + ".old"); f.MoveTo(File + ".old"); }
            System.IO.File.AppendAllText(File, line + "\r\n", Encoding.UTF8);
        } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}

static class Firewall {
    // Windows ignores capital letters in these names, and older versions of the bridge had a rule "Bionic Phone bridge" that may still be in use.
    const string Rule = "Bionic Phone Bridge app";
    static readonly string Netsh = Path.Combine(Environment.SystemDirectory, "netsh.exe");
    static int Sh(string args, out string output) {
        using (var p = Process.Start(new ProcessStartInfo(Netsh, "advfirewall firewall " + args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true })) {
            if (p == null) { output = ""; return -1; }
            output = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(20000)) { try { p.Kill(); } catch (InvalidOperationException) { } return -1; }
            return p.ExitCode;
        }
    }
    static int Sh(string args) { string unused; return Sh(args, out unused); }
    // The netsh script that lets phones in. Home LAN always; with vpn, also phones arriving over a VPN.
    // Public Wi-Fi is never opened to the local subnet. With vpn on, a Public-marked adapter additionally allows the
    // carrier-grade NAT range (100.64/10) that mesh VPNs such as Tailscale and UniFi Teleport use. That range is private,
    // but some carrier and public networks run on it too, so on such a network a device that shares it could reach this PC
    // on the bridge port. netsh can't reliably scope a rule to one VPN adapter across the VPN types people use, so this is
    // the trade-off, and the menu says so: turn vpn access on only if your VPN uses this range and you accept that.
    static string Script(bool vpn) {
        string prog = "program=\"" + App.Node + "\"", port = "localport=" + App.Port;
        var sb = new StringBuilder();
        sb.AppendLine("advfirewall firewall");                                  // enter the context once, then issue sub-commands
        sb.AppendLine("delete rule name=all dir=in " + prog);                   // an old "block" would win over the new "allow"
        string home = "localsubnet" + (vpn ? ",10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10" : "");
        foreach (string proto in new[] { "TCP", "UDP" }) {
            string head = "add rule name=\"" + Rule + "\" dir=in action=allow " + prog + " " + port + " protocol=" + proto + " ";
            sb.AppendLine(head + "profile=private,domain remoteip=" + home);
            if (vpn) sb.AppendLine(head + "profile=public remoteip=100.64.0.0/10");
        }
        return sb.ToString();
    }
    /** Adds the rule with administrator rights. Elevates only Windows' own netsh (never this program, which lives in a
        user-writable folder), passing the rule as a script file. netsh can load helper DLLs and change system state, so the
        script's content matters: it is generated here (never from input) and, from the moment it is written, this process
        holds the file open read-only with a share mode that denies writing and deleting, under a random name. A same-user
        process therefore cannot swap the script for its own between the write and netsh's elevated read. */
    public static bool ApplyElevated(bool vpn) {
        string file = Path.Combine(Path.GetTempPath(), "bpfw-" + Guid.NewGuid().ToString("N") + ".txt");
        byte[] bytes = Encoding.Unicode.GetBytes(Script(vpn)); // netsh -f reads a Unicode script
        try {
            using (var create = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) create.Write(bytes, 0, bytes.Length);
            using (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) { // hold it: others can read but not write or delete
                using (var p = Process.Start(new ProcessStartInfo(Netsh, "-f \"" + file + "\"") { Verb = "runas", UseShellExecute = true })) {
                    if (p == null) return false;
                    p.WaitForExit(60000);
                    return Exists(); // the rule itself is the proof, so netsh's own exit code doesn't matter
                }
            }
        } catch (System.ComponentModel.Win32Exception) { return false; }
          catch (IOException) { return false; }
          finally { try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    }
    /** Removes the rule with administrator rights, again through netsh only (the rule name and program are fixed, so no shell parses them). */
    public static int RemoveElevated() {
        try {
            using (var p = Process.Start(new ProcessStartInfo(Netsh, "advfirewall firewall delete rule name=\"" + Rule + "\" program=\"" + App.Node + "\"") { Verb = "runas", UseShellExecute = true })) {
                if (p != null) p.WaitForExit(60000);
            }
        } catch (System.ComponentModel.Win32Exception) { }
        return 0;
    }
    public static bool Exists() {
        string output;
        return Sh("show rule name=\"" + Rule + "\" verbose", out output) == 0 && output.IndexOf(App.Node, StringComparison.OrdinalIgnoreCase) >= 0;
    }
}

static class Uninstall {
    public const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\BionicPhoneBridge";
    static readonly string Cmd = Path.Combine(Environment.SystemDirectory, "cmd.exe");
    static bool ChildRunning() {
        foreach (string name in new[] { "BionicPhoneBridge", "node" }) {
            foreach (var proc in Process.GetProcessesByName(name)) {
                using (proc) try { if (proc.Id != Process.GetCurrentProcess().Id && proc.MainModule.FileName.StartsWith(App.Folder, StringComparison.OrdinalIgnoreCase)) return true; } catch { }
            }
        }
        return false;
    }
    public static int Run(bool quiet) {
        bool keep = true;
        if (!quiet) {
            var r = MessageBox.Show("Remove Bionic Phone Bridge from this PC?\n\nYes: also forget the paired phones and settings.\nNo: keep them for a later install.\n\nYour Bionic chats are never touched.", App.Name, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (r == DialogResult.Cancel) return 1;
            keep = r == DialogResult.No;
        }
        using (var e = App.Bell("quit")) e.Set();
        for (int i = 0; i < 24 && ChildRunning(); i++) Thread.Sleep(250);
        if (Firewall.Exists()) Firewall.RemoveElevated();
        try { using (var k = Registry.CurrentUser.OpenSubKey(App.RunKey, true)) if (k != null) k.DeleteValue("BionicPhoneBridge", false); Registry.CurrentUser.DeleteSubKeyTree(Key, false); } catch (Exception e) { Log.Write("uninstall: " + e.Message); }
        if (!keep) try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Bionic Phone Bridge", false); } catch (Exception e) { Log.Write("uninstall: " + e.Message); }
        try { File.Delete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), App.Name + ".lnk")); } catch (IOException) { }
        if (!keep) {
            try { if (Directory.Exists(App.Data)) Directory.Delete(App.Data, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            try { if (File.Exists(Log.File)) File.Delete(Log.File); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            string defaultParent = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), App.Name);
            if (string.Equals(Path.GetDirectoryName(App.Data), defaultParent, StringComparison.OrdinalIgnoreCase))
                try { if (Directory.Exists(defaultParent) && !Directory.EnumerateFileSystemEntries(defaultParent).Any()) Directory.Delete(defaultParent); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        if (!quiet) MessageBox.Show("Bionic Phone Bridge was removed. You can delete the app from your phone too.", App.Name);
        // A running program can't delete itself, so Windows does it a moment later. Only this program's own folder.
        if (File.Exists(Path.Combine(App.Folder, "installed.txt"))) {
            var psi = new ProcessStartInfo(Cmd, "/d /s /c \"ping -n 4 127.0.0.1 >nul & rmdir /s /q \"%BP_REMOVE_DIR%\"\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() };
            psi.EnvironmentVariables["BP_REMOVE_DIR"] = App.Folder;
            using (Process.Start(psi)) { }
        }
        return 0;
    }
}
