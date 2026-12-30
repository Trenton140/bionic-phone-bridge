package app.bionicphone;

import java.util.*;

/** Finds and reads one QR code in a grey picture. Only what the bridge draws: error correction M, versions 1 to 10, bytes. */
final class QrReader {
    private final int w, h;
    private final boolean[] dark;

    static String read(byte[] grey, int w, int h) {
        try { return new QrReader(grey, w, h).find(); } catch (RuntimeException e) { return null; }
    }
    /** Dark or light is decided against the surroundings, so shadows and reflections don't matter. */
    private QrReader(byte[] g, int w, int h) {
        this.w = w; this.h = h; dark = new boolean[w * h];
        long[] sum = new long[(w + 1) * (h + 1)];
        for (int y = 0; y < h; y++) { long row = 0; for (int x = 0; x < w; x++) { row += g[y * w + x] & 255; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; } }
        int r = Math.max(8, Math.min(w, h) / 12);
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            int x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(w, x + r + 1), y1 = Math.min(h, y + r + 1), n = (x1 - x0) * (y1 - y0);
            long s = sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0];
            int v = g[y * w + x] & 255;
            dark[y * w + x] = v * n < s - 5L * n;
        }
    }
    private boolean at(int x, int y) { return x >= 0 && y >= 0 && x < w && y < h && dark[y * w + x]; }

    // ---- the three corner squares: dark, light, dark, light, dark in the proportions 1 1 3 1 1 ----
    private static final class Spot { double x, y, size; int n = 1; Spot(double x, double y, double size) { this.x = x; this.y = y; this.size = size; } }
    private static double unit(int[] c) {
        int all = c[0] + c[1] + c[2] + c[3] + c[4];
        if (all < 7) return 0;
        double u = all / 7.0, most = u * .7;
        return Math.abs(c[0] - u) < most && Math.abs(c[1] - u) < most && Math.abs(c[2] - 3 * u) < 3 * most && Math.abs(c[3] - u) < most && Math.abs(c[4] - u) < most ? u : 0;
    }
    /** Measures through a point in one direction. Gives { centre, unit }, or null when it isn't a corner square. */
    private double[] across(int x, int y, int dx, int dy, int most) {
        int[] c = new int[5];
        int i = 0;
        while (at(x - i * dx, y - i * dy) && i < most) i++;
        int left = i, k = i; c[2] = i;
        while (inside(x - k * dx, y - k * dy) && !at(x - k * dx, y - k * dy) && c[1] < most) { c[1]++; k++; }
        while (at(x - k * dx, y - k * dy) && c[0] < most) { c[0]++; k++; }
        k = 1;
        while (at(x + k * dx, y + k * dy) && k < most) { c[2]++; k++; }
        int right = k - 1;
        while (inside(x + k * dx, y + k * dy) && !at(x + k * dx, y + k * dy) && c[3] < most) { c[3]++; k++; }
        while (at(x + k * dx, y + k * dy) && c[4] < most) { c[4]++; k++; }
        double u = unit(c);
        return u == 0 ? null : new double[]{(right - left + 1) / 2.0 + .5, u};
    }
    private boolean inside(int x, int y) { return x >= 0 && y >= 0 && x < w && y < h; }
    private List<Spot> spots() {
        List<Spot> out = new ArrayList<>();
        int step = Math.max(1, Math.min(w, h) / 400);
        for (int y = 0; y < h; y += step) {
            int[] c = new int[5]; int k = 0;
            for (int x = 0; x <= w; x++) {
                boolean d = x < w && at(x, y);
                if (d == (k % 2 == 0) && x < w) { c[k]++; continue; }
                if (k < 4) { if (k == 0 && c[0] == 0) continue; k++; if (x < w) c[k]++; continue; }
                double u = unit(c);
                if (u > 0) add(out, x - c[4] - c[3] - c[2] / 2, y, u);
                c = new int[]{c[2], c[3], c[4], x < w ? 1 : 0, 0}; k = 3;
            }
        }
        return out;
    }
    private void add(List<Spot> out, int cx, int y, double u) {
        int most = (int) (u * 9) + 4;
        double[] v = across(cx, y, 0, 1, most);
        if (v == null) return;
        int cy = (int) (y + v[0]);
        double[] a = across(cx, cy, 1, 0, most);
        if (a == null || Math.max(v[1], a[1]) > 1.8 * Math.min(v[1], a[1])) return;
        double x = cx + a[0], size = (a[1] + v[1]) / 2;
        for (Spot s : out) if (Math.abs(s.x - x) < size * 2 && Math.abs(s.y - cy) < size * 2) { s.x = (s.x * s.n + x) / (s.n + 1); s.y = (s.y * s.n + cy) / (s.n + 1); s.size = (s.size * s.n + size) / (s.n + 1); s.n++; return; }
        out.add(new Spot(x, cy + .5, size));
    }

    private String find() {
        List<Spot> all = spots();
        all.sort((a, b) -> b.n - a.n);
        if (all.size() > 9) all = all.subList(0, 9);
        List<Object[]> sets = new ArrayList<>();
        for (int i = 0; i < all.size(); i++) for (int j = i + 1; j < all.size(); j++) for (int k = j + 1; k < all.size(); k++) {
            Spot[] t = {all.get(i), all.get(j), all.get(k)};
            double small = Math.min(t[0].size, Math.min(t[1].size, t[2].size)), large = Math.max(t[0].size, Math.max(t[1].size, t[2].size));
            if (large > small * 2) continue;
            double d01 = far(t[0], t[1]), d02 = far(t[0], t[2]), d12 = far(t[1], t[2]);
            Spot top = d12 >= d01 && d12 >= d02 ? t[0] : d02 >= d01 ? t[1] : t[2], a = top == t[0] ? t[1] : t[0], b = top == t[2] ? t[1] : t[2];
            double p = far(top, a), q = far(top, b), long1 = far(a, b), odd = Math.abs(p - q) / Math.max(p, q) + Math.abs(long1 * long1 - p * p - q * q) / (long1 * long1);
            if (odd > 1.1) continue;
            if ((a.x - top.x) * (b.y - top.y) - (a.y - top.y) * (b.x - top.x) < 0) { Spot x = a; a = b; b = x; } // a: top right, b: bottom left
            sets.add(new Object[]{odd, top, a, b});
        }
        sets.sort((a, b) -> Double.compare((Double) a[0], (Double) b[0]));
        for (Object[] s : sets.subList(0, Math.min(12, sets.size()))) { String t = decode((Spot) s[1], (Spot) s[2], (Spot) s[3]); if (t != null) return t; }
        return null;
    }
    private static double far(Spot a, Spot b) { return Math.hypot(a.x - b.x, a.y - b.y); }

    // ---- from the picture to a grid of squares ----
    private String decode(Spot top, Spot right, Spot low) {
        double size = (top.size + right.size + low.size) / 3, n = (far(top, right) + far(top, low)) / 2 / size + 7;
        int guess = (int) Math.round((n - 17) / 4);
        for (int off : new int[]{0, 1, -1, 2, -2}) {
            int v = guess + off;
            if (v < 1 || v > 10) continue;
            int dim = v * 4 + 17;
            double k = (dim - 10.0) / (dim - 7.0), px = right.x + low.x - top.x, py = right.y + low.y - top.y; // the fourth corner, if the picture were flat
            double[][] tries = new double[4][];
            int count = 0;
            if (v > 1) { // a small square near that corner shows how the picture is tilted
                double ax = top.x + (px - top.x) * k, ay = top.y + (py - top.y) * k;
                for (double[] p : small(ax, ay, far(top, right) / (dim - 7), dim)) if (count < 3) tries[count++] = new double[]{p[0], p[1], dim - 6.5};
            }
            tries[count++] = new double[]{px, py, dim - 3.5};
            for (int i = 0; i < count; i++) {
                double[] q = tries[i], m = tilt(new double[]{3.5, dim - 3.5, 3.5, q[2]}, new double[]{3.5, 3.5, dim - 3.5, q[2]}, new double[]{top.x, right.x, low.x, q[0]}, new double[]{top.y, right.y, low.y, q[1]});
                if (m == null) continue;
                boolean[][] g = new boolean[dim][dim];
                for (int y = 0; y < dim; y++) for (int x = 0; x < dim; x++) {
                    int on = 0;
                    for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) {
                        double u = x + .5 + a * .22, t = y + .5 + b * .22, z = m[6] * u + m[7] * t + 1;
                        if (at((int) ((m[0] * u + m[1] * t + m[2]) / z), (int) ((m[3] * u + m[4] * t + m[5]) / z))) on++;
                    }
                    g[y][x] = on >= 5;
                }
                String s = words(g, v);
                if (s != null) return s;
            }
        }
        return null;
    }
    /** Places that look like the small square: a dark dot, a light ring, a dark ring. Nearest first. */
    private List<double[]> small(double ax, double ay, double u, int dim) {
        List<double[]> out = new ArrayList<>();
        int reach = (int) (u * Math.max(5, dim / 6.0)), most = (int) (u * 4) + 3;
        for (int y = (int) ay - reach; y <= ay + reach; y++) for (int x = (int) ax - reach; x <= ax + reach; x++) {
            if (!at(x, y)) continue;
            double cx = middle(x, y, 1, 0, u, most), cy = middle(x, y, 0, 1, u, most);
            if (Double.isNaN(cx) || Double.isNaN(cy)) continue;
            double fx = x + cx, fy = y + cy; boolean known = false;
            for (double[] o : out) if (Math.hypot(o[0] - fx, o[1] - fy) < u) { known = true; break; }
            if (!known) out.add(new double[]{fx, fy});
        }
        out.sort((a, b) -> Double.compare(Math.hypot(a[0] - ax, a[1] - ay), Math.hypot(b[0] - ax, b[1] - ay)));
        return out;
    }
    private double middle(int x, int y, int dx, int dy, double u, int most) {
        int l = 0, r = 0;
        while (l < most && at(x - (l + 1) * dx, y - (l + 1) * dy)) l++;
        while (r < most && at(x + (r + 1) * dx, y + (r + 1) * dy)) r++;
        double wide = l + r + 1;
        if (wide < u * .4 || wide > u * 1.9) return Double.NaN;
        for (int s = -1; s <= 1; s += 2) { int e = s < 0 ? l : r, gap = 0; while (gap < most && !at(x + s * (e + 1 + gap) * dx, y + s * (e + 1 + gap) * dy)) gap++; if (gap < u * .4 || gap > u * 1.9) return Double.NaN; }
        return (r - l) / 2.0 + .5;
    }
    /** The map from squares to pixels that puts four known points in the right place. */
    private static double[] tilt(double[] u, double[] v, double[] x, double[] y) {
        double[][] a = new double[8][9];
        for (int i = 0; i < 4; i++) {
            a[i] = new double[]{u[i], v[i], 1, 0, 0, 0, -u[i] * x[i], -v[i] * x[i], x[i]};
            a[i + 4] = new double[]{0, 0, 0, u[i], v[i], 1, -u[i] * y[i], -v[i] * y[i], y[i]};
        }
        for (int c = 0; c < 8; c++) {
            int best = c; for (int r = c + 1; r < 8; r++) if (Math.abs(a[r][c]) > Math.abs(a[best][c])) best = r;
            if (Math.abs(a[best][c]) < 1e-9) return null;
            double[] t = a[c]; a[c] = a[best]; a[best] = t;
            for (int r = 0; r < 8; r++) if (r != c) { double f = a[r][c] / a[c][c]; for (int k = c; k < 9; k++) a[r][k] -= f * a[c][k]; }
        }
        double[] m = new double[8]; for (int i = 0; i < 8; i++) m[i] = a[i][8] / a[i][i];
        return m;
    }

    // ---- from squares to text ----
    private static final int[] ECC = {0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26}, BLOCKS = {0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5}, EXP = new int[512], LOG = new int[256];
    static { for (int i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x = x << 1 ^ ((x & 128) != 0 ? 0x11d : 0); } }
    private static int mul(int a, int b) { return a == 0 || b == 0 ? 0 : EXP[LOG[a] + LOG[b]]; }
    private static int raw(int v) { int n = (16 * v + 128) * v + 64; if (v >= 2) { int a = v / 7 + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; } return n >> 3; }
    private static String words(boolean[][] g, int v) {
        int n = g.length, one = 0, two = 0;
        for (int i = 0; i <= 5; i++) one |= bit(g[i][8]) << i;
        one |= bit(g[7][8]) << 6 | bit(g[8][8]) << 7 | bit(g[8][7]) << 8;
        for (int i = 9; i < 15; i++) one |= bit(g[8][14 - i]) << i;
        for (int i = 0; i < 8; i++) two |= bit(g[8][n - 1 - i]) << i;
        for (int i = 8; i < 15; i++) two |= bit(g[n - 15 + i][8]) << i;
        int mask = -1, least = 4;
        for (int m = 0; m < 8; m++) { int r = m; for (int i = 0; i < 10; i++) r = r << 1 ^ (r >> 9) * 0x537; int f = (m << 10 | r) ^ 0x5412, d = Math.min(Integer.bitCount(f ^ one), Integer.bitCount(f ^ two)); if (d < least) { least = d; mask = m; } }
        if (mask < 0) return null;
        boolean[][] fixed = new boolean[n][n];
        for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) fixed[y][x] = x == 6 || y == 6 || x < 9 && y < 9 || x >= n - 8 && y < 9 || x < 9 && y >= n - 8 || v >= 7 && (x >= n - 11 && y < 6 || y >= n - 11 && x < 6);
        if (v > 1) { int c = v / 7 + 2, step = (int) Math.ceil((v * 4 + 4) / (c * 2 - 2.0)) * 2; int[] p = new int[c]; p[0] = 6; for (int i = c - 1, q = n - 7; i > 0; i--, q -= step) p[i] = q;
            for (int i = 0; i < c; i++) for (int j = 0; j < c; j++) if (!(i == 0 && j == 0 || i == 0 && j == c - 1 || i == c - 1 && j == 0)) for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) fixed[p[j] + dy][p[i] + dx] = true; }
        int[] all = new int[raw(v)]; int at = 0;
        for (int right = n - 1; right >= 1; right -= 2) { if (right == 6) right = 5; for (int k = 0; k < n; k++) for (int j = 0; j < 2; j++) { int x = right - j, y = (right + 1 & 2) == 0 ? n - 1 - k : k; if (!fixed[y][x] && at < all.length * 8) { if (g[y][x] ^ masked(mask, x, y)) all[at >> 3] |= 1 << 7 - (at & 7); at++; } } }
        int count = BLOCKS[v], shorts = count - all.length % count, size = all.length / count - ECC[v], pos = 0;
        int[][] b = new int[count][]; for (int i = 0; i < count; i++) b[i] = new int[size + (i < shorts ? 0 : 1) + ECC[v]];
        for (int i = 0; i <= size; i++) for (int[] x : b) if (i < x.length - ECC[v]) x[i] = all[pos++];
        for (int i = 0; i < ECC[v]; i++) for (int[] x : b) x[x.length - ECC[v] + i] = all[pos++];
        int[] data = new int[all.length]; int len = 0;
        for (int[] x : b) { if (!repair(x, ECC[v])) return null; for (int i = 0; i < x.length - ECC[v]; i++) data[len++] = x[i]; }
        if (data[0] >> 4 != 4) return null;
        int bits = v < 10 ? 8 : 16, chars = take(data, 4, bits), from = 4 + bits;
        if (from + chars * 8 > len * 8) return null;
        byte[] out = new byte[chars]; for (int i = 0; i < chars; i++) out[i] = (byte) take(data, from + i * 8, 8);
        return new String(out, java.nio.charset.StandardCharsets.UTF_8);
    }
    private static int bit(boolean b) { return b ? 1 : 0; }
    private static int take(int[] d, int from, int n) { int r = 0; for (int i = 0; i < n; i++) r = r << 1 | d[from + i >> 3] >> 7 - (from + i & 7) & 1; return r; }
    private static boolean masked(int m, int x, int y) {
        switch (m) { case 0: return (x + y) % 2 == 0; case 1: return y % 2 == 0; case 2: return x % 3 == 0; case 3: return (x + y) % 3 == 0; case 4: return (x / 3 + y / 2) % 2 == 0; case 5: return x * y % 2 + x * y % 3 == 0; case 6: return (x * y % 2 + x * y % 3) % 2 == 0; default: return ((x + y) % 2 + x * y % 3) % 2 == 0; }
    }
    /** Corrects wrong bytes with the extra ones the code carries (Reed-Solomon). */
    private static boolean repair(int[] w, int ecc) {
        int[] s = new int[ecc]; boolean bad = false;
        for (int i = 0; i < ecc; i++) { int r = 0; for (int x : w) r = mul(r, EXP[i]) ^ x; s[i] = r; bad |= r != 0; }
        if (!bad) return true;
        int[] c = new int[ecc + 1], b = new int[ecc + 1]; c[0] = b[0] = 1; int l = 0, m = 1, bb = 1;
        for (int n = 0; n < ecc; n++) {
            int d = s[n]; for (int i = 1; i <= l; i++) d ^= mul(c[i], s[n - i]);
            if (d == 0) { m++; continue; }
            int[] t = c.clone(); int f = mul(d, EXP[255 - LOG[bb]]);
            for (int i = 0; i + m <= ecc; i++) c[i + m] ^= mul(f, b[i]);
            if (2 * l <= n) { l = n + 1 - l; b = t; bb = d; m = 1; } else m++;
        }
        if (l > ecc / 2) return false;
        int[] om = new int[ecc]; for (int i = 0; i < ecc; i++) for (int j = 0; j <= Math.min(i, l); j++) om[i] ^= mul(s[i - j], c[j]);
        int found = 0;
        for (int p = 0; p < w.length; p++) {
            int back = (255 - p % 255) % 255, z = 0, top = 0, low = 0; // tries the place p from the end
            for (int i = l; i >= 0; i--) z = mul(z, EXP[back]) ^ c[i];
            if (z != 0) continue;
            for (int i = ecc - 1; i >= 0; i--) top = mul(top, EXP[back]) ^ om[i];
            for (int i = 1; i <= l; i += 2) low ^= mul(c[i], EXP[back * (i - 1) % 255]);
            if (low == 0) return false;
            w[w.length - 1 - p] ^= mul(mul(top, EXP[255 - LOG[low]]), EXP[p % 255]); found++;
        }
        if (found != l) return false;
        for (int i = 0; i < ecc; i++) { int r = 0; for (int x : w) r = mul(r, EXP[i]) ^ x; if (r != 0) return false; }
        return true;
    }
}
