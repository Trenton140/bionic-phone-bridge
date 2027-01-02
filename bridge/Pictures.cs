// Opens a picture with what Windows itself brings (JPEG, PNG, WebP, GIF, BMP) and gives it in the size the search model wants, with a small copy to show.
// A program of its own: a damaged or hostile picture can then only stop this, and it runs for one picture at a time.
// Pictures.exe <file> <most pieces>  ->  width, height, size of the small copy (4 bytes each), the colours (red, green, blue), the small copy (JPEG)
using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

static class Pictures {
    const int Piece = 16, Group = 3, Side = Piece * Group;
    [STAThread] static int Main(string[] a) {
        try {
            if (a.Length < 2) return 2;
            int most = int.Parse(a[1]); var f = new FileInfo(a[0]); if (!f.Exists || f.Length == 0 || f.Length > 60L << 20) return 3;
            BitmapSource b; int turn = 1;
            using (var s = new FileStream(a[0], FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
                var look = BitmapDecoder.Create(s, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None).Frames[0];
                int pw = look.PixelWidth, ph = look.PixelHeight; if (pw < 2 || ph < 2 || (long)pw * ph > 120L * 1000 * 1000) return 4; // a small file can hold an enormous picture
                turn = Turn(look); s.Position = 0;
                b = BitmapDecoder.Create(s, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad).Frames[0];
            }
            b = Plain(b); if (turn > 1) b = Turned(b, turn);
            int w, h; Fit(b.PixelWidth, b.PixelHeight, most, out w, out h);
            byte[] bgr = Bytes(Sized(b, w, h), w, h), rgb = new byte[w * h * 3]; for (int i = 0; i < rgb.Length; i += 3) { rgb[i] = bgr[i + 2]; rgb[i + 1] = bgr[i + 1]; rgb[i + 2] = bgr[i]; }
            double by = Math.Min(1, 200.0 / Math.Max(b.PixelWidth, b.PixelHeight)); var e = new JpegBitmapEncoder { QualityLevel = 70 }; e.Frames.Add(BitmapFrame.Create(Sized(b, Math.Max(1, (int)(b.PixelWidth * by)), Math.Max(1, (int)(b.PixelHeight * by)))));
            byte[] small; using (var m = new MemoryStream()) { e.Save(m); small = m.ToArray(); }
            using (var o = Console.OpenStandardOutput()) { foreach (int n in new[] { w, h, small.Length }) o.Write(BitConverter.GetBytes(n), 0, 4); o.Write(rgb, 0, rgb.Length); o.Write(small, 0, small.Length); }
            return 0;
        } catch (Exception e) { Console.Error.WriteLine(e.GetType().Name); return 1; }
    }
    /** Without a transparent background: on white, as it is usually seen. */
    static BitmapSource Plain(BitmapSource b) {
        var v = new DrawingVisual(); var all = new Rect(0, 0, b.PixelWidth, b.PixelHeight);
        bool clear = b.Format == PixelFormats.Bgra32 || b.Format == PixelFormats.Pbgra32 || b.Format == PixelFormats.Rgba64 || b.Format == PixelFormats.Prgba64 || b.Palette != null;
        if (!clear) return new FormatConvertedBitmap(b, PixelFormats.Bgr24, null, 0);
        var n = new FormatConvertedBitmap(b, PixelFormats.Bgra32, null, 0); int w = n.PixelWidth, h = n.PixelHeight; var p = new byte[w * 4 * h]; n.CopyPixels(p, w * 4, 0); var o = new byte[w * 3 * h];
        for (int i = 0, k = 0; i < p.Length; i += 4, k += 3) { int q = p[i + 3]; for (int c = 0; c < 3; c++) o[k + c] = (byte)((p[i + c] * q + 255 * (255 - q)) / 255); }
        return BitmapSource.Create(w, h, 96, 96, PixelFormats.Bgr24, null, o, w * 3);
    }
    /** Phones save a picture as the camera was held, and write down how to turn it. */
    static int Turn(BitmapFrame f) { try { var m = f.Metadata as BitmapMetadata; if (m != null) foreach (var q in new[] { "/app1/ifd/{ushort=274}", "/ifd/{ushort=274}" }) { object o = m.ContainsQuery(q) ? m.GetQuery(q) : null; if (o is ushort && (ushort)o <= 8 && (ushort)o > 1) return (ushort)o; } } catch (Exception) { } return 1; }
    static BitmapSource Turned(BitmapSource b, int t) {
        var g = new TransformGroup(); if (t == 2 || t == 4 || t == 5 || t == 7) g.Children.Add(new ScaleTransform(-1, 1));
        int angle = t == 3 || t == 4 ? 180 : t == 6 || t == 7 ? 90 : t == 8 || t == 5 ? 270 : 0; if (angle != 0) g.Children.Add(new RotateTransform(angle)); return new TransformedBitmap(b, g);
    }
    static void Fit(int w, int h, int most, out int tw, out int th) { // the same rule the model was trained with
        double by = Math.Sqrt((double)most * Piece * Piece / ((double)w * h)); th = (int)(by * h / Side) * Side; tw = (int)(by * w / Side) * Side; int longest = most / (Group * Group) * Side;
        if (th == 0) { th = Side; tw = Math.Min(Math.Max(1, w / h) * Side, longest); } else if (tw == 0) { tw = Side; th = Math.Min(Math.Max(1, h / w) * Side, longest); }
    }
    static BitmapSource Sized(BitmapSource b, int w, int h) {
        var v = new DrawingVisual(); RenderOptions.SetBitmapScalingMode(v, BitmapScalingMode.HighQuality); using (var d = v.RenderOpen()) d.DrawImage(b, new Rect(0, 0, w, h));
        var r = new RenderTargetBitmap(w, h, 96, 96, PixelFormats.Pbgra32); r.Render(v); return new FormatConvertedBitmap(r, PixelFormats.Bgr24, null, 0);
    }
    static byte[] Bytes(BitmapSource b, int w, int h) { var p = new byte[w * 3 * h]; b.CopyPixels(p, w * 3, 0); return p; }
}
