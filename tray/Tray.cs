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
    public static readonly int Port = int.Parse(Environment.GetEnvironmentVariable("BIONIC_PHONE_PORT") ?? "8788");
    [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);

    [STAThread] static int Main(string[] args) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        if (args.Contains("--firewall")) return Firewall.Apply(args.Contains("--vpn"));
        if (args.Contains("--firewall-off")) return Firewall.Remove();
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
    /** Runs this program once more with administrator rights. Windows asks for permission. */
    public static bool Elevated(string args) {
        try { var p = Process.Start(new ProcessStartInfo(Application.ExecutablePath, args) { Verb = "runas", UseShellExecute = true }); p.WaitForExit(60000); return p.HasExited && p.ExitCode == 0; } catch (System.ComponentModel.Win32Exception) { return false; }
    }
}

static class Log {
    public static readonly string File = Path.Combine(Path.GetDirectoryName(App.Data), "bridge.log");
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
    static string Mine { get { return "delete rule name=\"" + Rule + "\" program=\"" + App.Node + "\""; } } // only ever this program's own rule
    static int Sh(string args) { var p = Process.Start(new ProcessStartInfo("netsh.exe", "advfirewall firewall " + args) { UseShellExecute = false, CreateNoWindow = true }); p.WaitForExit(20000); return p.ExitCode; }
    /** Lets phones on this network in, and nobody else. With vpn: also phones that come in through a VPN. */
    public static int Apply(bool vpn) {
        Sh("delete rule name=all dir=in program=\"" + App.Node + "\""); // an old "block" would win from the new "allow"
        string from = "localsubnet" + (vpn ? ",10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10" : ""), to = " dir=in action=allow program=\"" + App.Node + "\" localport=" + App.Port + " remoteip=" + from;
        return Sh("add rule name=\"" + Rule + "\"" + to + " protocol=TCP") + Sh("add rule name=\"" + Rule + "\"" + to + " protocol=UDP");
    }
    public static bool Exists() { return Sh("show rule name=\"" + Rule + "\"") == 0; }
    public static int Remove() { Sh(Mine); return 0; }
}

static class Uninstall {
    public const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\BionicPhoneBridge";
    public static int Run(bool quiet) {
        bool keep = true;
        if (!quiet) {
            var r = MessageBox.Show("Remove Bionic Phone Bridge from this PC?\n\nYes: also forget the paired phones and settings.\nNo: keep them for a later install.\n\nYour Bionic chats are never touched.", App.Name, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (r == DialogResult.Cancel) return 1;
            keep = r == DialogResult.No;
        }
        using (var e = App.Bell("quit")) e.Set();
        Thread.Sleep(2500);
        if (Firewall.Exists()) App.Elevated("--firewall-off");
        try { using (var k = Registry.CurrentUser.OpenSubKey(App.RunKey, true)) if (k != null) k.DeleteValue("BionicPhoneBridge", false); Registry.CurrentUser.DeleteSubKeyTree(Key, false); } catch (Exception e) { Log.Write("uninstall: " + e.Message); }
        try { File.Delete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), App.Name + ".lnk")); } catch (IOException) { }
        if (!keep) try { Directory.Delete(Path.GetDirectoryName(App.Data), true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        // A running program can't delete itself, so Windows does it a moment later. Only this program's own folder.
        if (File.Exists(Path.Combine(App.Folder, "installed.txt"))) Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 4 127.0.0.1 >nul & rmdir /s /q \"" + App.Folder + "\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() });
        if (!quiet) MessageBox.Show("Bionic Phone Bridge was removed. You can delete the app from your phone too.", App.Name);
        return 0;
    }
}
