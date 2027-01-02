package app.bionicphone;

/**
 * Turns the last 8 seconds of sound into the picture that Smart Turn looks at: 80 tones by 800 moments, made exactly like Whisper's.
 * No Android in here, so app/test can compare it with the original on a computer.
 */
final class Mel {
    static final int SOUND = 128000, TONES = 80, TIMES = 800;
    private static final int N = 400, HOP = 160, BINS = N / 2 + 1;
    private static final double[] WINDOW = new double[N], COS = new double[N], SIN = new double[N];
    private static final float[][] BANK = new float[TONES][]; private static final int[] FROM = new int[TONES];
    static {
        for (int i = 0; i < N; i++) { double a = 2 * Math.PI * i / N; COS[i] = Math.cos(a); SIN[i] = Math.sin(a); WINDOW[i] = .5 - .5 * COS[i]; }
        double[] edge = new double[TONES + 2]; double top = mel(8000);
        for (int i = 0; i < edge.length; i++) edge[i] = hertz(top * i / (TONES + 1));
        for (int m = 0; m < TONES; m++) {
            double low = edge[m], mid = edge[m + 1], high = edge[m + 2], size = 2 / (high - low); int from = -1, to = -1; double[] w = new double[BINS];
            for (int k = 0; k < BINS; k++) { double f = 8000.0 * k / (BINS - 1); w[k] = Math.max(0, Math.min((f - low) / (mid - low), (high - f) / (high - mid))) * size; if (w[k] > 0) { if (from < 0) from = k; to = k; } }
            FROM[m] = Math.max(0, from); BANK[m] = new float[from < 0 ? 0 : to - from + 1]; for (int k = 0; k < BANK[m].length; k++) BANK[m][k] = (float) w[from + k];
        }
    }
    private static double mel(double f) { return f < 1000 ? f * 3 / 200 : 15 + Math.log(f / 1000) * 27 / Math.log(6.4); }
    private static double hertz(double m) { return m < 15 ? m * 200 / 3 : 1000 * Math.exp((m - 15) * Math.log(6.4) / 27); }

    /** Only the last 8 seconds count. Something shorter gets silence in front, so the end is always in the same place. */
    static float[] of(short[] pcm) {
        int n = Math.min(pcm.length, SOUND), skip = pcm.length - n, lead = SOUND - n; double sum = 0, squares = 0;
        for (int i = 0; i < n; i++) { double v = pcm[skip + i] / 32768.0; sum += v; squares += v * v; }
        double mean = sum / SOUND, by = 1 / Math.sqrt(squares / SOUND - mean * mean + 1e-7); // equally loud, however softly you speak
        double[] x = new double[SOUND + N]; int half = N / 2;
        for (int i = 0; i < SOUND; i++) x[half + i] = ((i < lead ? 0 : pcm[skip + i - lead] / 32768.0) - mean) * by;
        for (int i = 0; i < half; i++) { x[half - 1 - i] = x[half + 1 + i]; x[half + SOUND + i] = x[half + SOUND - 2 - i]; }
        float[] out = new float[TONES * TIMES]; double[] re = new double[N], im = new double[N], r2 = new double[N], i2 = new double[N], p = new double[BINS], q = new double[BINS]; double most = -10;
        for (int t = 0; t < TIMES; t += 2) { // two moments at once: one as the real part, one as the imaginary part
            int a = t * HOP, b = a + HOP;
            for (int i = 0; i < N; i++) { re[i] = x[a + i] * WINDOW[i]; im[i] = x[b + i] * WINDOW[i]; }
            fourier(re, im, r2, i2);
            for (int k = 0; k < BINS; k++) {
                int o = (N - k) % N; double ar = (r2[k] + r2[o]) / 2, ai = (i2[k] - i2[o]) / 2, br = (i2[k] + i2[o]) / 2, bi = (r2[o] - r2[k]) / 2;
                p[k] = ar * ar + ai * ai; q[k] = br * br + bi * bi;
            }
            for (int m = 0; m < TONES; m++) {
                double u = 0, v = 0; float[] w = BANK[m]; for (int k = 0, f = FROM[m]; k < w.length; k++, f++) { u += w[k] * p[f]; v += w[k] * q[f]; }
                u = Math.log10(Math.max(1e-10, u)); v = Math.log10(Math.max(1e-10, v)); most = Math.max(most, Math.max(u, v));
                out[m * TIMES + t] = (float) u; out[m * TIMES + t + 1] = (float) v;
            }
        }
        for (int i = 0; i < out.length; i++) out[i] = (float) ((Math.max(out[i], most - 8) + 4) / 4);
        return out;
    }

    private static final int[] PARTS = {4, 4, 5, 5}; // 400
    private static void fourier(double[] re, double[] im, double[] outRe, double[] outIm) { step(re, im, 0, 1, outRe, outIm, 0, N, 0, new double[10]); }
    private static void step(double[] re, double[] im, int at, int gap, double[] or, double[] oi, int to, int n, int level, double[] s) {
        if (n == 1) { or[to] = re[at]; oi[to] = im[at]; return; }
        int r = PARTS[level], m = n / r;
        for (int j = 0; j < r; j++) step(re, im, at + j * gap, gap * r, or, oi, to + j * m, m, level + 1, s);
        for (int k = 0; k < m; k++) {
            for (int j = 0; j < r; j++) { int w = j * k * gap % N; double a = or[to + j * m + k], b = oi[to + j * m + k]; s[2 * j] = a * COS[w] + b * SIN[w]; s[2 * j + 1] = b * COS[w] - a * SIN[w]; }
            for (int h = 0; h < r; h++) { double a = 0, b = 0; for (int j = 0; j < r; j++) { int w = j * h * (N / r) % N; a += s[2 * j] * COS[w] + s[2 * j + 1] * SIN[w]; b += s[2 * j + 1] * COS[w] - s[2 * j] * SIN[w]; } or[to + h * m + k] = a; oi[to + h * m + k] = b; }
        }
    }
}
