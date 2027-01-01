// The windows: pairing, the setup check, and a small question box.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Json = System.Collections.Generic.Dictionary<string, object>;

class Window : Form {
    protected static readonly Color Ink = Color.FromArgb(20, 33, 29), Soft = Color.FromArgb(91, 106, 101), Accent = Color.FromArgb(13, 92, 74);
    readonly List<Font> ownedFonts = new List<Font>();
    readonly Icon ownedIcon;
    protected Window(string title, int w, int h) {
        AutoScaleMode = AutoScaleMode.Dpi; AutoScaleDimensions = new SizeF(96, 96);
        Text = title; ClientSize = new Size(w, h); BackColor = Color.White; ForeColor = Ink; Font = MakeFont(false, 10.5f); StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false;
        ownedIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Icon = ownedIcon;
    }
    protected Font MakeFont(bool bold, float size) { var f = new Font(bold ? "Segoe UI Semibold" : "Segoe UI", size); ownedFonts.Add(f); return f; }
    protected override void Dispose(bool disposing) {
        if (disposing) {
            foreach (var f in ownedFonts) f.Dispose();
            ownedFonts.Clear();
            if (ownedIcon != null) ownedIcon.Dispose();
        }
        base.Dispose(disposing);
    }
    protected Label Words(string t, int x, int y, int w, float size, Color c, bool bold = false) { var l = new Label { Text = t, Left = x, Top = y, MaximumSize = new Size(w, 0), AutoSize = true, ForeColor = c, Font = MakeFont(bold, size), UseMnemonic = false }; Controls.Add(l); return l; }
    protected static Button Push(string t, bool main) { var b = new Button { Text = t, AutoSize = true, MinimumSize = new Size(96, 34), FlatStyle = FlatStyle.Flat, BackColor = main ? Accent : Color.White, ForeColor = main ? Color.White : Ink, Padding = new Padding(8, 0, 8, 0) }; b.FlatAppearance.BorderColor = main ? Accent : Color.FromArgb(200, 210, 206); return b; }
    protected static string S(Json j, string k) { return App.Str(App.Get(j, k)); }
}

/** The QR code and the pairing code. */
sealed class PairForm : Window {
    readonly Bridge bridge; readonly PictureBox pic; readonly Label code, where, left; DateTime end; bool asking;
    readonly Timer clock = new Timer { Interval = 1000 };
    public PairForm(Bridge b) : base("Pair a phone", 440, 640) {
        bridge = b;
        Words("Pair a phone", 28, 20, 380, 17, Ink, true);
        Words("Install the Bionic Phone app, open it, and choose Scan the QR code. The phone has to be on the same network as this PC.", 28, 58, 384, 10.5f, Soft);
        pic = new PictureBox { Left = 80, Top = 124, Width = 280, Height = 280, BackColor = Color.White, AccessibleName = "QR code" }; Controls.Add(pic);
        code = Words("", 28, 418, 384, 21, Ink, true); code.AccessibleName = "Pairing code";
        where = Words("", 28, 462, 384, 10.5f, Soft); left = Words("", 28, 530, 384, 10.5f, Soft);
        var again = Push("New code", false); again.Left = 28; again.Top = 580; again.Click += (s, e) => Ask(true); Controls.Add(again);
        var close = Push("Close", true); close.Left = 316; close.Top = 580; close.Click += (s, e) => Close(); Controls.Add(close); CancelButton = close;
        clock.Tick += (s, e) => { var t = end - DateTime.Now; if (end == default(DateTime)) return; if (t.TotalSeconds <= 0) { if (!asking) Ask(true); } else left.Text = "Works once, for " + (int)t.TotalMinutes + ":" + t.Seconds.ToString("00") + " more."; };
        clock.Start(); FormClosed += (s, e) => { clock.Dispose(); bridge.Ask(new Json { { "do", "pair-done" } }, null); };
        Load += (s, e) => Ask(false);
    }
    public void Renew() { if (!asking) Ask(true); }
    void Ask(bool fresh) {
        asking = true;
        bridge.Ask(new Json { { "do", "pair" }, { "fresh", fresh } }, d => {
            asking = false; if (IsDisposed) return;
            var p = App.Get(d, "pair") as Json;
            if (p == null) { left.Text = "Couldn't get a pairing code. Try New code."; return; }
            string c = S(p, "code"); code.Text = c.Length == 10 ? c.Substring(0, 5) + "-" + c.Substring(5) : c;
            var addrRaw = App.Get(p, "addresses") as IEnumerable;
            var at = addrRaw == null ? new string[0] : addrRaw.Cast<object>().Select(App.Str).Take(3).ToArray();
            where.Text = at.Length == 0 ? "This PC isn't connected to a network." : "Without a camera: choose \"" + S(p, "name") + "\" in the app, or type the address " + string.Join(" or ", at) + ", and then this code.";
            double expMs;
            if (double.TryParse(S(p, "expires"), out expMs)) end = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(expMs).ToLocalTime();
            var qrRaw = App.Get(p, "qr") as IEnumerable;
            if (qrRaw != null) Draw(qrRaw.Cast<IEnumerable>().Select(r => r.Cast<object>().Select(x => x is bool && (bool)x).ToArray()).ToArray());
        });
    }
    void Draw(bool[][] q) {
        int n = q.Length + 8, k = Math.Max(1, Math.Min(pic.Width, pic.Height) / n); var b = new Bitmap(n * k, n * k);
        using (var g = Graphics.FromImage(b)) { g.Clear(Color.White); for (int y = 0; y < q.Length; y++) for (int x = 0; x < q.Length; x++) if (q[y][x]) g.FillRectangle(Brushes.Black, (x + 4) * k, (y + 4) * k, k, k); }
        var old = pic.Image; pic.SizeMode = PictureBoxSizeMode.CenterImage; pic.Image = b; if (old != null) old.Dispose();
    }
}

/** Everything the app depends on, with a button where this program can fix it. */
sealed class CheckForm : Window {
    readonly Bridge bridge; readonly Label title; readonly FlowLayoutPanel list; readonly Button again, copy; readonly Dictionary<string, KeyValuePair<string, Action>> fixes; readonly Font rowTitleFont, rowBodyFont; string report = "";
    public CheckForm(Bridge b, Action bionic, Action pair, Action awake, Func<bool> firewall) : base("Check my setup", 540, 600) {
        bridge = b;
        rowTitleFont = MakeFont(true, 10.5f);
        rowBodyFont = MakeFont(false, 10.5f);
        fixes = new Dictionary<string, KeyValuePair<string, Action>> { { "open-bionic", new KeyValuePair<string, Action>("Open Bionic", bionic) }, { "pair", new KeyValuePair<string, Action>("Pair a phone", pair) }, { "awake", new KeyValuePair<string, Action>("Keep it awake", awake) }, { "firewall", new KeyValuePair<string, Action>("Allow phones", () => firewall()) }, { "network", new KeyValuePair<string, Action>("Make it private", () => { HomeNetwork.Ask(this); }) } };
        title = Words("Checking", 28, 20, 480, 17, Ink, true);
        list = new FlowLayoutPanel { Left = 28, Top = 64, Width = 496, Height = 468, AutoScroll = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right }; Controls.Add(list);
        again = Push("Check again", true); again.Left = 28; again.Top = 548; again.Click += (s, e) => Run(); Controls.Add(again);
        copy = Push("Copy for a bug report", false); copy.Left = 170; copy.Top = 548; copy.Enabled = false; copy.Click += (s, e) => { try { Clipboard.SetText(report); copy.Text = "Copied"; } catch (System.Runtime.InteropServices.ExternalException) { copy.Text = "Clipboard busy"; } }; Controls.Add(copy);
        Load += (s, e) => Run();
    }
    static string Scrub(string text) {
        string s = Regex.Replace(text, @"\b\d{1,3}(\.\d{1,3}){3}\b", "(address)");
        s = Regex.Replace(s, @"(?i)(?<![0-9a-f:])([0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9a-f:])", "(address)");
        s = Regex.Replace(s, @"(?i)[A-Z]:\\Users\\[^\\/\r\n""]+", @"C:\Users\(user)");
        return s;
    }
    void Run() {
        title.Text = "Checking"; again.Enabled = copy.Enabled = false; copy.Text = "Copy for a bug report";
        bridge.Ask(new Json { { "do", "check" } }, d => {
            if (IsDisposed) return;
            again.Enabled = true; var c = App.Get(d, "check") as Json;
            if (c == null) { title.Text = "The check didn't work. Try again."; return; }
            title.Text = S(c, "worst") == "ok" ? "Everything is ready" : S(c, "worst") == "warn" ? "Ready, with a few notes" : "Something needs fixing";
            var t = new StringBuilder("Bionic Phone Bridge " + S(c, "version") + ", Bionic " + (S(c, "bionic") == "" ? "not found" : S(c, "bionic")) + ", " + Environment.OSVersion.VersionString + "\r\n");
            list.SuspendLayout(); while (list.Controls.Count > 0) list.Controls[0].Dispose();
            var rows = App.Get(c, "list") as IEnumerable;
            if (rows != null) foreach (Json x in rows.Cast<Json>()) { list.Controls.Add(Row(x)); t.AppendLine("[" + S(x, "state") + "] " + S(x, "title") + ": " + Scrub(S(x, S(x, "safe") == "" ? "text" : "safe"))); }
            list.ResumeLayout(); report = t.ToString(); copy.Enabled = true;
        });
    }
    Control Row(Json x) {
        string st = S(x, "state"), act = S(x, "act"); int w = list.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 8, off = LogicalToDeviceUnits2(22);
        var p = new Panel { Width = w, Margin = new Padding(0, 0, 0, LogicalToDeviceUnits2(12)) };
        Color dot = st == "ok" ? Accent : st == "bad" ? Color.FromArgb(194, 69, 58) : st == "warn" ? Color.FromArgb(201, 138, 27) : Color.Silver;
        int d = LogicalToDeviceUnits2(10); p.Paint += (s, e) => { e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias; using (var br = new SolidBrush(dot)) e.Graphics.FillEllipse(br, 0, d * .6f, d, d); };
        var a = new Label { Text = S(x, "title") + (st == "bad" ? " (needs fixing)" : ""), Left = off, AutoSize = true, Font = rowTitleFont }; p.Controls.Add(a); int line = TextRenderer.MeasureText("Ag", a.Font).Height;
        var b = new Label { Text = S(x, "text"), Left = off, Top = line + 2, Font = rowBodyFont, MaximumSize = new Size(w - off, 0), AutoSize = true, ForeColor = Soft, UseMnemonic = false }; p.Controls.Add(b);
        int h = b.Top + b.GetPreferredSize(new Size(w - off, 0)).Height + 4;
        if (fixes.ContainsKey(act)) { var f = Push(fixes[act].Key, false); f.Left = off; f.Top = h + 6; f.Click += (s, e) => { fixes[act].Value(); var t = new Timer { Interval = 2500 }; t.Tick += (q, r) => { t.Dispose(); if (!IsDisposed && again.Enabled) Run(); }; t.Start(); }; p.Controls.Add(f); h = f.Top + f.PreferredSize.Height; }
        p.Height = h + 2; return p;
    }
    int LogicalToDeviceUnits2(int v) { using (var g = CreateGraphics()) return (int)(v * g.DpiX / 96); }
}

/** Asks for one line of text. Gives null for Cancel, and "\0" for the extra button. */
sealed class Prompt : Window {
    readonly TextBox box = new TextBox(); string answer;
    Prompt(string title, string words, string now, bool secret, string extra) : base(title, 460, 220) {
        var l = Words(words, 24, 20, 412, 10.5f, Soft); box.Left = 24; box.Width = 412; box.Text = now; box.UseSystemPasswordChar = secret; Controls.Add(box);
        var ok = Push("Save", true); ok.Click += (s, e) => { answer = box.Text; Close(); }; var no = Push("Cancel", false); no.Click += (s, e) => Close(); Controls.Add(ok); Controls.Add(no); AcceptButton = ok; CancelButton = no;
        Button x = null; if (extra != null) { x = Push(extra, false); x.Click += (s, e) => { answer = "\0"; Close(); }; Controls.Add(x); }
        Load += (s, e) => { box.Top = l.Bottom + 14; ok.Top = no.Top = box.Bottom + 18; ok.Left = ClientSize.Width - ok.Width - box.Left; no.Left = ok.Left - no.Width - 8; if (x != null) { x.Top = ok.Top; x.Left = box.Left; } ClientSize = new Size(ClientSize.Width, ok.Bottom + 20); box.Focus(); box.SelectAll(); };
    }
    public static string Ask(string title, string words, string now, bool secret, string extra) { using (var p = new Prompt(title, words, now, secret, extra)) { p.ShowDialog(); return p.answer; } }
}
