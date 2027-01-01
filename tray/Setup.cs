// The installer. It carries everything inside itself and needs no administrator rights, except for the one firewall rule.
//   /quiet        no window, with the usual choices      /dir="..."   another folder      /nofirewall /nostart /noautostart
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

sealed class Setup : Form {
    const string Title = "Bionic Phone Bridge", DefaultRelay = ""; // no relay ships by default; away access uses a custom relay set in Settings
    static string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Title);
    static string Exe { get { return Path.Combine(dir, "BionicPhoneBridge.exe"); } }
    readonly Label words, note; readonly CheckBox start, allow, remote, answers; readonly Button go, cancel; readonly ProgressBar bar; bool done;

    [STAThread] static int Main(string[] a) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        string d = a.FirstOrDefault(x => x.StartsWith("/dir=")); if (d != null) dir = Path.GetFullPath(d.Substring(5).Trim('"')).TrimEnd('\\', '/');
        if (!Environment.Is64BitOperatingSystem || Environment.OSVersion.Version.Major < 10) { if (!a.Contains("/quiet")) MessageBox.Show("This needs a 64-bit version of Windows 10 or 11.", Title); return 1; }
        if (a.Contains("/quiet")) try { Copy(null); Register(!a.Contains("/noautostart")); if (a.Contains("/remote")) SaveSettings(false, true); if (!a.Contains("/nofirewall")) Allow(); if (!a.Contains("/nostart")) Process.Start(Exe); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
        Application.Run(new Setup()); return 0;
    }
    Setup() {
        bool had = File.Exists(Exe);
        AutoScaleMode = AutoScaleMode.Dpi; AutoScaleDimensions = new SizeF(96, 96); Text = Title; ClientSize = new Size(500, 440); BackColor = Color.White; Font = new Font("Segoe UI", 10.5f); StartPosition = FormStartPosition.CenterScreen; FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Color soft = Color.FromArgb(91, 106, 101), accent = Color.FromArgb(13, 92, 74);
        Controls.Add(new Label { Text = had ? "Update " + Title : "Install " + Title, Left = 28, Top = 22, AutoSize = true, Font = new Font("Segoe UI Semibold", 17) });
        words = new Label { Text = had ? "Your paired phones and settings stay as they are." : "Use Bionic on this PC from your Android phone. Your chats and models stay on this PC.", Left = 28, Top = 64, MaximumSize = new Size(444, 0), AutoSize = true, ForeColor = soft }; Controls.Add(words);
        start = Tick("Start with Windows", 122, true); allow = Tick("Let phones on my network connect (Windows asks for permission)", 154, true); remote = Tick("Work away from home without a VPN (end-to-end encrypted)", 186, false); remote.Visible = false; /* away access needs your own relay, set in Settings */ answers = Tick("Let my phone answer Bionic's questions, such as allowing a command", 218, false); answers.Visible = !had;
        note = new Label { Text = had ? "" : "Letting your phone answer Bionic is off until you turn it on. Leave it off if others can use your unlocked phone. You can change any of these later.", Left = 48, Top = 248, MaximumSize = new Size(424, 0), AutoSize = true, ForeColor = soft, Font = new Font("Segoe UI", 9.5f) }; Controls.Add(note);
        bar = new ProgressBar { Left = 28, Top = 336, Width = 444, Height = 8, Visible = false }; Controls.Add(bar);
        go = new Button { Text = had ? "Update" : "Install", Left = 352, Top = 376, Width = 120, Height = 36, FlatStyle = FlatStyle.Flat, BackColor = accent, ForeColor = Color.White }; go.FlatAppearance.BorderColor = accent; go.Click += (s, e) => { if (done) { Process.Start(Exe, had ? "" : "--pair"); Close(); } else Work(); }; Controls.Add(go);
        cancel = new Button { Text = "Cancel", Left = 224, Top = 376, Width = 120, Height = 36, FlatStyle = FlatStyle.Flat }; cancel.FlatAppearance.BorderColor = Color.FromArgb(200, 210, 206); cancel.Click += (s, e) => Close(); Controls.Add(cancel);
        AcceptButton = go; CancelButton = cancel;
    }
    CheckBox Tick(string t, int y, bool on) { var c = new CheckBox { Text = t, Left = 30, Top = y, AutoSize = true, Checked = on }; Controls.Add(c); return c; }
    void Work() {
        go.Enabled = cancel.Enabled = start.Enabled = allow.Enabled = remote.Enabled = answers.Enabled = false; bar.Visible = true; note.Visible = true; note.Text = "Installing";
        bool a = answers.Checked && answers.Visible, rem = remote.Checked && remote.Visible, w = start.Checked, f = allow.Checked;
        var t = new Thread(() => {
            string bad = null; bool open = true, home = true;
            try { Copy(p => SafeUi(() => bar.Value = Math.Max(0, Math.Min(100, p)))); Register(w); if (a || rem) SaveSettings(a, rem); if (f) open = Allow(); } catch (Exception e) { bad = e is IOException || e is UnauthorizedAccessException ? "Some files are in use. Close Bionic Phone Bridge and try again.\n" + e.Message : e.Message; }
            SafeUi(() => {
                bar.Visible = false; go.Enabled = true;
                if (bad == null && f && open) home = HomeNetwork.Ask(this);
                if (bad != null) { note.Text = "It didn't work: " + bad; go.Text = "Try again"; cancel.Enabled = true; return; }
                done = true; cancel.Visible = start.Visible = allow.Visible = remote.Visible = answers.Visible = false; go.Text = "Start"; note.Top = words.Bottom + 20;
                words.Text = "Installed. It lives next to the clock, in the corner of your screen."; note.Text = !open ? "Phones can't connect yet, because the firewall rule wasn't allowed. Use Check my setup in its menu to add it." : !home ? "Phones on this network can't connect, because Windows treats it as public. Check my setup in its menu can change that." : ""; go.Focus();
            });
        }) { IsBackground = true }; t.Start();
    }
    void SafeUi(Action a) {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(a); } catch (ObjectDisposedException) { } catch (InvalidOperationException) { }
    }

    // ---- the steps ----
    static void Copy(Action<int> tell) {
        if (Process.GetProcessesByName("BionicPhoneBridge").Any()) { if (File.Exists(Exe)) Process.Start(Exe, "--quit").WaitForExit(5000); for (int i = 0; i < 40 && Running(); i++) Thread.Sleep(250); }
        string fresh = dir + ".new"; if (Directory.Exists(fresh)) Directory.Delete(fresh, true); Directory.CreateDirectory(fresh);
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("files.zip")) using (var z = new ZipArchive(s)) {
            long all = z.Entries.Sum(e => e.Length), got = 0; string root = Path.GetFullPath(fresh) + "\\";
            foreach (var e in z.Entries) {
                string to = Path.GetFullPath(Path.Combine(fresh, e.FullName)); if (!to.StartsWith(root)) throw new InvalidDataException("bad path");
                if (e.FullName.EndsWith("/")) { Directory.CreateDirectory(to); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(to));
                using (var i = e.Open()) using (var o = File.Create(to)) { var b = new byte[1 << 18]; for (int k; (k = i.Read(b, 0, b.Length)) > 0; ) { o.Write(b, 0, k); got += k; if (tell != null && all > 0) tell((int)Math.Min(100, got * 100 / all)); } }
            }
        }
        if (Directory.Exists(dir)) {
            if (!File.Exists(Path.Combine(dir, "installed.txt")) && Directory.EnumerateFileSystemEntries(dir).Any()) throw new IOException("The folder " + dir + " has other files in it.");
            // The old version steps aside whole, so it is never half gone. When a window or a terminal keeps its folder open, the new files go into it instead.
            string old = dir + ".old"; bool aside = false; if (Directory.Exists(old)) Directory.Delete(old, true);
            for (int n = 0; n < 8 && !aside; n++) try { Directory.Move(dir, old); aside = true; } catch (Exception x) { if (!(x is IOException || x is UnauthorizedAccessException)) throw; Thread.Sleep(400); }
            if (aside) { try { Directory.Move(fresh, dir); } catch (Exception) { Directory.Move(old, dir); throw; } try { Directory.Delete(old, true); } catch (Exception x) { if (!(x is IOException || x is UnauthorizedAccessException)) throw; } }
            else { Into(fresh, dir); Directory.Delete(fresh, true); }
        } else Directory.Move(fresh, dir);
        File.WriteAllText(Path.Combine(dir, "installed.txt"), "Made by the installer. Everything in this folder belongs to " + Title + ".\r\n");
    }
    static void Into(string from, string to) {
        Directory.CreateDirectory(to);
        foreach (var f in Directory.GetFiles(from)) for (int n = 0; ; n++) try { File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true); break; } catch (Exception x) { if (n > 12 || !(x is IOException || x is UnauthorizedAccessException)) throw; Thread.Sleep(400); }
        foreach (var f in Directory.GetFiles(to)) if (!File.Exists(Path.Combine(from, Path.GetFileName(f)))) File.Delete(f);
        foreach (var d in Directory.GetDirectories(from)) Into(d, Path.Combine(to, Path.GetFileName(d)));
    }
    static bool Running() {
        foreach (string name in new[] { "BionicPhoneBridge", "node" }) {
            foreach (var p in Process.GetProcessesByName(name)) {
                using (p) try { if (p.MainModule.FileName.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) return true; } catch { }
            }
        }
        return false;
    }
    static void Register(bool autostart) {
        dynamic sh = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic l = sh.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Title + ".lnk")); l.TargetPath = Exe; l.WorkingDirectory = dir; l.Description = "Use Bionic from your phone"; l.Save();
        using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\BionicPhoneBridge")) { k.SetValue("DisplayName", Title); k.SetValue("DisplayVersion", FileVersionInfo.GetVersionInfo(Exe).ProductVersion); k.SetValue("DisplayIcon", Exe); k.SetValue("InstallLocation", dir); k.SetValue("UninstallString", "\"" + Exe + "\" --uninstall"); k.SetValue("QuietUninstallString", "\"" + Exe + "\" --uninstall --quiet"); k.SetValue("URLInfoAbout", "https://github.com/Trenton140/bionic-phone-bridge"); k.SetValue("NoModify", 1); k.SetValue("NoRepair", 1); k.SetValue("EstimatedSize", (int)(new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) / 1024)); }
        using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run")) if (autostart) k.SetValue("BionicPhoneBridge", "\"" + Exe + "\" --startup"); else k.DeleteValue("BionicPhoneBridge", false);
    }
    static void SaveSettings(bool answersOn, bool remoteOn) {
        string d = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Title, "data"), f = Path.Combine(d, "machine.json");
        Directory.CreateDirectory(d);
        if (!File.Exists(f)) {
            var parts = new System.Collections.Generic.List<string>();
            if (answersOn) parts.Add("\"answers\": true");
            if (remoteOn && DefaultRelay.Length > 0) parts.Add("\"relay\": \"" + DefaultRelay + "\"");
            if (parts.Count > 0) File.WriteAllText(f, "{\r\n  " + string.Join(",\r\n  ", parts) + "\r\n}\r\n");
        }
    }
    // Adds the firewall rule through Windows' own netsh (never by re-running the freshly-installed program with admin rights), so a tampered
    // copy of it can't gain admin. netsh reads the rule from a script file and cannot run programs. Mirrors Firewall.Script in the tray (home LAN, default port).
    static bool Allow() {
        string node = Path.Combine(dir, "node", "node.exe"), netsh = Path.Combine(Environment.SystemDirectory, "netsh.exe");
        string prog = "program=\"" + node + "\"", file = Path.Combine(Path.GetTempPath(), "bpfw-" + Guid.NewGuid().ToString("N") + ".txt");
        string script = "advfirewall firewall\r\n"
            + "delete rule name=all dir=in " + prog + "\r\n"
            + "add rule name=\"Bionic Phone Bridge app\" dir=in action=allow " + prog + " localport=8788 protocol=TCP profile=private,domain remoteip=localsubnet\r\n"
            + "add rule name=\"Bionic Phone Bridge app\" dir=in action=allow " + prog + " localport=8788 protocol=UDP profile=private,domain remoteip=localsubnet\r\n";
        byte[] bytes = System.Text.Encoding.Unicode.GetBytes(script);
        try {
            // Hold the script open read-only (deny write and delete) under a random name from the moment it is written, so
            // a same-user process can't swap it for its own between the write and netsh's elevated read. netsh can load
            // helper DLLs, so the script's content must stay the one generated here.
            using (var create = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) create.Write(bytes, 0, bytes.Length);
            using (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                using (var p = Process.Start(new ProcessStartInfo(netsh, "-f \"" + file + "\"") { Verb = "runas", UseShellExecute = true })) {
                    if (p == null) return false;
                    p.WaitForExit(60000);
                }
            }
            return RuleExists(netsh, node); // the rule itself is the proof: on a fresh PC the leading delete finds nothing and netsh can still exit nonzero
        } catch (System.ComponentModel.Win32Exception) { return false; }
          catch (IOException) { return false; }
          finally { try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    }
    static bool RuleExists(string netsh, string node) {
        try {
            using (var p = Process.Start(new ProcessStartInfo(netsh, "advfirewall firewall show rule name=\"Bionic Phone Bridge app\" verbose") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true })) {
                if (p == null) return false;
                string output = p.StandardOutput.ReadToEnd();
                if (!p.WaitForExit(20000)) { try { p.Kill(); } catch (InvalidOperationException) { } return false; }
                return p.ExitCode == 0 && output.IndexOf(node, StringComparison.OrdinalIgnoreCase) >= 0;
            }
        } catch (System.ComponentModel.Win32Exception) { return false; }
          catch (IOException) { return false; }
    }
}
