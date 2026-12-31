// The tray icon's menu and windows.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Json = System.Collections.Generic.Dictionary<string, object>;

sealed class Tray : ApplicationContext {
    readonly NotifyIcon icon; readonly Icon appIcon; readonly Bridge bridge; readonly ContextMenuStrip menu = new ContextMenuStrip(); readonly Control ui = new Control();
    readonly EventWaitHandle show = App.Bell("show"), quit = App.Bell("quit"), look = App.Bell("check");
    readonly RegisteredWaitHandle showWait, lookWait, quitWait;
    PairForm pair; CheckForm check; bool awake, opened, quitting; Action onBalloon;

    public Tray(bool startup, bool pairNow) {
        ui.CreateControl(); SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
        appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon = new NotifyIcon { Icon = appIcon, Text = App.Name, Visible = true, ContextMenuStrip = menu };
        icon.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) typeof(NotifyIcon).GetMethod("ShowContextMenu", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic).Invoke(icon, null); };
        icon.BalloonTipClicked += (s, e) => { if (onBalloon != null) onBalloon(); };
        menu.Opening += (s, e) => Fill();
        Fill();
        bridge = new Bridge(SynchronizationContext.Current); bridge.Changed += Changed; bridge.Told += Told; bridge.Start();
        showWait = ThreadPool.RegisterWaitForSingleObject(show, (o, t) => SafeUi(Pair), null, -1, false);
        lookWait = ThreadPool.RegisterWaitForSingleObject(look, (o, t) => SafeUi(Check), null, -1, false);
        quitWait = ThreadPool.RegisterWaitForSingleObject(quit, (o, t) => SafeUi(Quit), null, -1, false);
        SystemEvents.PowerModeChanged += Power;
        if (pairNow) { var w = new System.Windows.Forms.Timer { Interval = 1500 }; w.Tick += (s, e) => { if (bridge.State == null && bridge.Problem == null) return; w.Dispose(); Pair(); }; w.Start(); }
    }
    void SafeUi(Action a) {
        if (quitting || ui.IsDisposed || !ui.IsHandleCreated) return;
        try { ui.BeginInvoke(a); } catch (ObjectDisposedException) { } catch (InvalidOperationException) { }
    }
    void Power(object s, PowerModeChangedEventArgs e) { if (e.Mode == PowerModes.Resume) SafeUi(() => { awake = false; Changed(); }); }
    void Balloon(string title, string text, Action go) { onBalloon = go; icon.ShowBalloonTip(8000, title, text, ToolTipIcon.None); }
    void Changed() {
        var s = bridge.State;
        string t = bridge.Problem ?? (s == null ? "Starting" : App.Yes(s, "near") ? "Your phone is connected" : "Ready");
        icon.Text = (App.Name + "\n" + t).Substring(0, Math.Min(63, (App.Name + "\n" + t).Length));
        bool want = s != null && App.Yes(s, "awake");
        if (want != awake) { awake = want; App.SetThreadExecutionState(want ? 0x80000001 : 0x80000000); } // keeps the PC from sleeping, not the screen
        if (s != null && !opened) { // Bionic has to be open, in the way the phone needs
            opened = true;
            if (Setting("OpenBionic", true)) OpenBionic(false, true);
        }
        if (bridge.Problem != null && bridge.Problem.StartsWith("Another")) Balloon("The bridge didn't start", bridge.Problem, null);
    }
    void OpenBionic(bool force, bool quiet) {
        bridge.Ask(new Json { { "do", "open-bionic" }, { "force", force }, { "quiet", quiet } }, d => {
            object r = App.Get(d, "bionic");
            if (App.Str(r) == "plain") { if (quiet) Balloon("Bionic has to restart once", "It is open, but not in the way your phone needs. Click here to restart it.", () => OpenBionic(false, false)); else if (MessageBox.Show("Bionic is open, but not in phone mode. Restart it now?\n\nA chat that is still working stops.", App.Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) == DialogResult.OK) OpenBionic(true, false); }
            else if (r is bool && !(bool)r && !quiet) MessageBox.Show("Bionic wasn't found on this PC. Get it from lmstudio.ai.", App.Name);
        });
    }
    void Told(Json d) {
        string who = App.Str(App.Get(d, "paired"));
        if (who != "") { if (pair != null) pair.Close(); Balloon("Phone paired", who + " can use Bionic on this PC now.", null); }
    }

    // ---- settings of this program ----
    const string Key = @"Software\Bionic Phone Bridge";
    static bool Setting(string n, bool usual) { using (var k = Registry.CurrentUser.OpenSubKey(Key)) return k == null || k.GetValue(n) == null ? usual : Convert.ToInt32(k.GetValue(n)) != 0; }
    static void Set(string n, bool v) { using (var k = Registry.CurrentUser.CreateSubKey(Key)) k.SetValue(n, v ? 1 : 0); }
    static bool Autostart { get { using (var k = Registry.CurrentUser.OpenSubKey(App.RunKey)) return k != null && k.GetValue("BionicPhoneBridge") != null; } set { using (var k = Registry.CurrentUser.CreateSubKey(App.RunKey)) if (value) k.SetValue("BionicPhoneBridge", "\"" + Application.ExecutablePath + "\" --startup"); else k.DeleteValue("BionicPhoneBridge", false); } }

    ToolStripMenuItem Item(string t, Action go, bool on = false, bool enabled = true) { var i = new ToolStripMenuItem(t) { Checked = on, Enabled = enabled }; if (go != null) i.Click += (s, e) => go(); return i; }
    void Fill() {
        while (menu.Items.Count > 0) menu.Items[0].Dispose();
        var s = bridge == null ? null : bridge.State; bool up = s != null;
        var head = Item(bridge == null ? "Starting" : bridge.Problem ?? (!up ? "Starting" : App.Yes(s, "near") ? "Your phone is connected" : "Ready"), null, false, false); menu.Items.Add(head);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Item("Pair a phone", Pair, false, up)); menu.Items.Add(Item("Check my setup", Check, false, up)); menu.Items.Add(Item("Open Bionic for the phone", () => OpenBionic(false, false), false, up));
        menu.Items.Add(new ToolStripSeparator());
        var set = new ToolStripMenuItem("Settings");
        set.DropDownItems.Add(Item("Start with Windows", () => Autostart = !Autostart, Autostart));
        set.DropDownItems.Add(Item("Open Bionic when the bridge starts", () => Set("OpenBionic", !Setting("OpenBionic", true)), Setting("OpenBionic", true)));
        set.DropDownItems.Add(Item("Phones may answer Bionic's questions", () => Answers(!App.Yes(s, "answers")), App.Yes(s, "answers"), up));
        var a = new ToolStripMenuItem("Keep this PC awake") { Enabled = up };
        foreach (var o in new[] { new[] { "work", "While the model works or a phone is connected" }, new[] { "always", "Always" }, new[] { "never", "Never" } }) { string v = o[0]; a.DropDownItems.Add(Item(o[1], () => Send("keepAwake", v), App.Str(App.Get(s, "keepAwake")) == v)); }
        set.DropDownItems.Add(a);
        set.DropDownItems.Add(Item("Allow phones that come in through a VPN", () => {
            bool v = !Setting("Vpn", false);
            if (Firewall.ApplyElevated(v)) {
                Set("Vpn", v);
                if (v) MessageBox.Show("VPN access is on.\n\nIf your phone still can't reach this PC over the VPN, open Windows network settings and set the VPN connection to Private. Public Wi-Fi stays blocked either way.", App.Name, MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }, Setting("Vpn", false)));
        bool hasRelay = App.Str(App.Get(s, "relay")) != "";
        set.DropDownItems.Add(Item("Work away from home without a VPN", () => ToggleRelay(!hasRelay), hasRelay, up));
        set.DropDownItems.Add(Item("Custom relay address...", RelaySetup, false, up));
        set.DropDownItems.Add(Item("Allow command approvals away from home", () => Send("remoteAnswers", !App.Yes(s, "remoteAnswers")), App.Yes(s, "remoteAnswers"), up && App.Yes(s, "answers") && hasRelay));
        set.DropDownItems.Add(Item("Name of this PC...", Rename, false, up));
        set.DropDownItems.Add(Item(App.Yes(s, "key") ? "Change or remove the Gemini key..." : "Add a Gemini key...", GeminiKey));
        menu.Items.Add(set);
        var phones = new ToolStripMenuItem("Paired phones") { Enabled = up };
        var list = App.Get(s, "phones") as IEnumerable;
        if (list != null) foreach (var o in list) { var p = o as Json; if (p == null) continue; string id = App.Str(App.Get(p, "id")), name = App.Str(App.Get(p, "name")); phones.DropDownItems.Add(Item("Remove " + name, () => { if (MessageBox.Show(name + " can then no longer connect until you pair it again.", "Remove this phone?", MessageBoxButtons.OKCancel) == DialogResult.OK) bridge.Ask(new Json { { "do", "unpair" }, { "id", id } }, null); })); }
        if (phones.DropDownItems.Count == 0) phones.Enabled = false;
        menu.Items.Add(phones);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Item("Open the log", () => { if (File.Exists(Log.File)) using (Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "notepad.exe"), "\"" + Log.File + "\""))) { } }));
        menu.Items.Add(Item("Restart the bridge", () => bridge.Restart()));
        menu.Items.Add(Item("Quit", Quit));
    }
    void Send(string name, object value) { bridge.Ask(new Json { { "do", "set" }, { "name", name }, { "value", value } }, null); }
    void Answers(bool on) {
        if (on && MessageBox.Show("Bionic asks before it runs commands or changes files. With this on, a paired phone can allow that.\n\nThat is handy away from home, but anyone who holds your unlocked phone could allow a command on this PC.", "Let phones answer?", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
        Send("answers", on);
    }
    void Rename() { string n = Prompt.Ask("Name of this PC", "Your phone shows this name.", App.Str(App.Get(bridge.State, "name")), false, null); if (!string.IsNullOrWhiteSpace(n)) Send("name", n.Trim().Substring(0, Math.Min(30, n.Trim().Length))); }
    void ToggleRelay(bool on) {
        bridge.Ask(new Json { { "do", "set" }, { "name", "relay" }, { "value", on } }, d => {
            string err = App.Str(App.Get(d, "error"));
            if (err != "") MessageBox.Show(err, App.Name);
            else if (!on) Balloon("Remote access turned off", "Only your own network or VPN can reach this PC now.", null);
            else Balloon("Remote access turned on", "End-to-end encrypted relay enabled. Open the app on home Wi-Fi once so your phone learns it.", null);
        });
    }
    void RelaySetup() {
        string now = App.Str(App.Get(bridge.State, "relay"));
        string v = Prompt.Ask("Custom relay address", "Leave blank or click Use default for the built-in end-to-end encrypted relay, or enter your own https:// relay address.", now, false, "Use default");
        if (v == null) return;
        object send = v == "\0" ? (object)true : (object)v.Trim();
        bridge.Ask(new Json { { "do", "set" }, { "name", "relay" }, { "value", send } }, d => {
            string err = App.Str(App.Get(d, "error"));
            if (err != "") MessageBox.Show(err, App.Name);
            else if (send is string && (string)send == "") Balloon("Remote access turned off", "Only your own network or VPN can reach this PC now.", null);
            else Balloon("Relay address saved", "Open the app on home Wi-Fi once so your phone learns it.", null);
        });
    }
    void GeminiKey() {
        string file = Path.Combine(App.Data, "gemini-key.txt");
        string k = Prompt.Ask("Gemini key", "Your own key from aistudio.google.com/apikey turns on Google's voice typing and natural voices. What you say, and what is read aloud, then goes to Google. The key is encrypted for your Windows account.", "", true, File.Exists(file) ? "Remove the key" : null);
        if (k == null) return;
        if (k == "\0") { File.Delete(file); return; }
        k = k.Trim(); if (k.Length < 20) { MessageBox.Show("That doesn't look like a key. Nothing was saved.", App.Name); return; }
        Directory.CreateDirectory(App.Data);
        File.WriteAllText(file, BitConverter.ToString(ProtectedData.Protect(Encoding.Unicode.GetBytes(k), null, DataProtectionScope.CurrentUser)).Replace("-", "").ToLowerInvariant(), Encoding.ASCII);
        Balloon("Gemini key saved", "Voice typing and the natural voices are ready in the app.", null);
    }
    void Pair() { if (bridge.State == null) { Balloon(App.Name, bridge.Problem ?? "The bridge is starting. Try again in a moment.", null); return; } if (pair == null || pair.IsDisposed) { pair = new PairForm(bridge); pair.FormClosed += (s, e) => pair = null; pair.Show(); } pair.Activate(); }
    void Check() { if (check == null || check.IsDisposed) { check = new CheckForm(bridge, () => OpenBionic(false, false), Pair, () => Send("keepAwake", "always"), () => Firewall.ApplyElevated(Setting("Vpn", false))); check.FormClosed += (s, e) => check = null; check.Show(); } check.Activate(); }
    void Quit() {
        if (quitting) return;
        quitting = true;
        SystemEvents.PowerModeChanged -= Power;
        if (showWait != null) showWait.Unregister(null);
        if (lookWait != null) lookWait.Unregister(null);
        if (quitWait != null) quitWait.Unregister(null);
        icon.Visible = false;
        App.SetThreadExecutionState(0x80000000);
        bridge.Dispose();
        while (menu.Items.Count > 0) menu.Items[0].Dispose();
        menu.Dispose();
        icon.Dispose();
        if (appIcon != null) appIcon.Dispose();
        show.Dispose(); look.Dispose(); quit.Dispose();
        ui.Dispose();
        ExitThread();
    }
}
