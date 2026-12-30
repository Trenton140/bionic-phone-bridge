// Runs the bridge in the background and talks with it: one JSON message on each line.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Json = System.Collections.Generic.Dictionary<string, object>;

sealed class Bridge {
    readonly SynchronizationContext ui; readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 10000000 };
    readonly Dictionary<int, Action<Json>> waiting = new Dictionary<int, Action<Json>>();
    Process p; int next = 1, crashes; bool closing; DateTime started;
    public Json State; public string Problem; // Problem: why it isn't running, in words
    public event Action Changed; public event Action<Json> Told;
    public Bridge(SynchronizationContext ui) { this.ui = ui; }

    public void Start() {
        closing = false; Problem = null; State = null;
        string script = Path.Combine(App.Folder, @"bridge\bridge.mjs");
        if (!File.Exists(App.Node) || !File.Exists(script)) { Problem = "Some of the bridge's files are missing. Install it again."; Tell(); return; }
        var i = new ProcessStartInfo(App.Node, "--no-warnings \"" + script + "\" --lan") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, WorkingDirectory = App.Folder };
        i.EnvironmentVariables["BIONIC_PHONE_TRAY"] = "1"; i.EnvironmentVariables["BIONIC_PHONE_DATA"] = App.Data; i.EnvironmentVariables.Remove("NODE_OPTIONS");
        started = DateTime.Now;
        try { p = Process.Start(i); } catch (Exception e) { Problem = "The bridge couldn't start: " + e.Message; Tell(); return; }
        var mine = p; mine.EnableRaisingEvents = true;
        mine.OutputDataReceived += (s, e) => { if (e.Data != null) Line(e.Data); };
        mine.ErrorDataReceived += (s, e) => { if (e.Data != null) Log.Write(e.Data); };
        mine.Exited += (s, e) => ui.Post(o => Ended(mine), null);
        mine.BeginOutputReadLine(); mine.BeginErrorReadLine();
        Log.Write(DateTime.Now + "  The bridge starts");
    }
    void Ended(Process was) {
        if (was != p || closing) return;
        int code = was.ExitCode; State = null; p = null; waiting.Clear();
        Log.Write(DateTime.Now + "  The bridge stopped (" + code + ")");
        if (code == 2) { Problem = "Another copy of the bridge is already running on this PC."; Tell(); return; }
        crashes = (DateTime.Now - started).TotalMinutes > 5 ? 1 : crashes + 1;
        Problem = crashes > 4 ? "The bridge keeps stopping. Look in the log for the reason." : "The bridge stopped and starts again in a moment."; Tell();
        var t = new System.Windows.Forms.Timer { Interval = crashes > 4 ? 60000 : 3000 * crashes }; t.Tick += (s, e) => { t.Dispose(); if (p == null && !closing) Start(); }; t.Start();
    }
    void Line(string l) {
        if (!l.StartsWith("@@")) { Log.Write(l); return; }
        Json d; try { d = json.Deserialize<Json>(l.Substring(2)); } catch (ArgumentException) { return; }
        ui.Post(o => {
            var s = App.Get(d, "state") as Json;
            if (s != null) { State = s; Problem = null; Tell(); return; }
            int to; Action<Json> then;
            if (int.TryParse(App.Str(App.Get(d, "to")), out to) && waiting.TryGetValue(to, out then)) { waiting.Remove(to); then(d); return; }
            if (Told != null) Told(d);
        }, null);
    }
    void Tell() { if (Changed != null) Changed(); }
    public bool Running { get { return p != null && !p.HasExited; } }
    /** Asks the bridge something. The answer comes back on the main thread. */
    public void Ask(Json what, Action<Json> then) {
        if (!Running) return;
        what["n"] = next; if (then != null) waiting[next] = then; next++;
        try { byte[] b = Encoding.UTF8.GetBytes(json.Serialize(what) + "\n"); p.StandardInput.BaseStream.Write(b, 0, b.Length); p.StandardInput.BaseStream.Flush(); } catch (IOException) { }
    }
    public void Stop() { closing = true; if (Running) { try { p.StandardInput.Close(); if (!p.WaitForExit(3000)) p.Kill(); } catch (InvalidOperationException) { } catch (IOException) { } } p = null; State = null; }
    public void Restart() { Stop(); crashes = 0; Start(); }
}
