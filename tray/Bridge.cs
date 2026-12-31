// Runs the bridge in the background and talks with it: one JSON message on each line.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Json = System.Collections.Generic.Dictionary<string, object>;

sealed class Bridge : IDisposable {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }

    readonly SynchronizationContext ui;
    readonly Dictionary<int, Action<Json>> waiting = new Dictionary<int, Action<Json>>();
    readonly IntPtr job;
    Process p; int next = 1, crashes; bool closing; DateTime started;
    public Json State; public string Problem; // Problem: why it isn't running, in words
    public event Action Changed; public event Action<Json> Told;
    public Bridge(SynchronizationContext ui) {
        this.ui = ui;
        job = CreateJobObject(IntPtr.Zero, null);
        if (job != IntPtr.Zero) {
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
        }
    }
    static JavaScriptSerializer NewJson() { return new JavaScriptSerializer { MaxJsonLength = 10000000 }; }
    void DrainWaiting() {
        if (waiting.Count == 0) return;
        var callbacks = new List<Action<Json>>(waiting.Values);
        waiting.Clear();
        foreach (var cb in callbacks) try { cb(null); } catch { }
    }

    public void Start() {
        closing = false; Problem = null; State = null;
        string script = Path.Combine(App.Folder, @"bridge\bridge.mjs");
        if (!File.Exists(App.Node) || !File.Exists(script)) { Problem = "Some of the bridge's files are missing. Install it again."; Tell(); return; }
        var i = new ProcessStartInfo(App.Node, "--no-warnings \"" + script + "\" --lan") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, WorkingDirectory = App.Folder };
        i.EnvironmentVariables["BIONIC_PHONE_TRAY"] = "1";
        i.EnvironmentVariables["BIONIC_PHONE_DATA"] = App.Data;
        i.EnvironmentVariables.Remove("NODE_OPTIONS");
        i.EnvironmentVariables.Remove("BIONIC_PHONE_GEMINI_TEST");
        started = DateTime.Now;
        try { p = Process.Start(i); } catch (Exception e) { Problem = "The bridge couldn't start: " + e.Message; Tell(); return; }
        if (p == null) { Problem = "The bridge couldn't start."; Tell(); return; }
        if (job != IntPtr.Zero) try { AssignProcessToJobObject(job, p.Handle); } catch { }
        var mine = p; mine.EnableRaisingEvents = true;
        mine.OutputDataReceived += (s, e) => { if (e.Data != null) Line(e.Data); };
        mine.ErrorDataReceived += (s, e) => { if (e.Data != null) Log.Write(e.Data); };
        mine.Exited += (s, e) => ui.Post(o => Ended(mine), null);
        mine.BeginOutputReadLine(); mine.BeginErrorReadLine();
        Log.Write(DateTime.Now + "  The bridge starts");
    }
    void Ended(Process was) {
        if (was != p || closing) { try { was.Dispose(); } catch { } return; }
        int code = was.ExitCode;
        try { was.Dispose(); } catch { }
        State = null; p = null; DrainWaiting();
        Log.Write(DateTime.Now + "  The bridge stopped (" + code + ")");
        if (code == 2) { Problem = "Another copy of the bridge is already running on this PC."; Tell(); return; }
        crashes = (DateTime.Now - started).TotalMinutes > 5 ? 1 : crashes + 1;
        Problem = crashes > 4 ? "The bridge keeps stopping. Look in the log for the reason." : "The bridge stopped and starts again in a moment."; Tell();
        var t = new System.Windows.Forms.Timer { Interval = crashes > 4 ? 60000 : 3000 * crashes }; t.Tick += (s, e) => { t.Dispose(); if (p == null && !closing) Start(); }; t.Start();
    }
    void Line(string l) {
        if (!l.StartsWith("@@")) { Log.Write(l); return; }
        Json d; try { d = NewJson().Deserialize<Json>(l.Substring(2)); } catch (ArgumentException) { return; }
        ui.Post(o => {
            var s = App.Get(d, "state") as Json;
            if (s != null) { State = s; Problem = null; Tell(); return; }
            int to; Action<Json> then;
            if (int.TryParse(App.Str(App.Get(d, "to")), out to) && waiting.TryGetValue(to, out then)) { waiting.Remove(to); then(d); return; }
            if (Told != null) Told(d);
        }, null);
    }
    void Tell() { if (Changed != null) Changed(); }
    public bool Running { get { try { return p != null && !p.HasExited; } catch (InvalidOperationException) { return false; } } }
    /** Asks the bridge something. The answer comes back on the main thread. */
    public void Ask(Json what, Action<Json> then) {
        if (!Running) { if (then != null) ui.Post(o => then(null), null); return; }
        int reqId = next++;
        what["n"] = reqId;
        if (then != null) waiting[reqId] = then;
        try { byte[] b = Encoding.UTF8.GetBytes(NewJson().Serialize(what) + "\n"); p.StandardInput.BaseStream.Write(b, 0, b.Length); p.StandardInput.BaseStream.Flush(); }
        catch (IOException) { waiting.Remove(reqId); if (then != null) ui.Post(o => then(null), null); }
        catch (InvalidOperationException) { waiting.Remove(reqId); if (then != null) ui.Post(o => then(null), null); }
    }
    public void Stop() {
        closing = true;
        var cur = p; p = null; State = null; DrainWaiting();
        if (cur != null) {
            try { if (!cur.HasExited) { cur.StandardInput.Close(); if (!cur.WaitForExit(3000)) cur.Kill(); } }
            catch (InvalidOperationException) { } catch (IOException) { }
            finally { try { cur.Dispose(); } catch { } }
        }
    }
    public void Restart() { Stop(); crashes = 0; Start(); }
    public void Dispose() { Stop(); if (job != IntPtr.Zero) CloseHandle(job); }
}
