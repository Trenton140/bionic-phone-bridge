package app.bionicphone;

import android.content.Context;
import android.os.Process;
import android.os.Build;
import java.io.*;
import java.net.*;
import java.security.MessageDigest;
import java.util.zip.*;

/**
 * Smart Turn's files. They aren't in the app, because that would make it sixty times larger for everyone. One tap gets them.
 * Fixed versions from the makers' own places, and every file is checked before it is used. From ONNX Runtime's package only the part for this phone is fetched.
 */
final class TurnFiles {
    interface Step { void at(int percent); }
    private static final class Item { final String name, url, sum; final long from; final int packed, size; Item(String name, String url, long from, int packed, int size, String sum) { this.name = name; this.url = url; this.from = from; this.packed = packed; this.size = size; this.sum = sum; } }
    private static final String ORT = "https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime-android/1.23.0/onnxruntime-android-1.23.0.aar", LIB = "libonnxruntime.so", JNI = "libonnxruntime4j_jni.so";
    static final String MODEL = "smart-turn.onnx";
    private static Item[] items() {
        Item m = new Item(MODEL, "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx", -1, 8679182, 8679182, "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f");
        for (String k : Process.is64Bit() ? Build.SUPPORTED_64_BIT_ABIS : Build.SUPPORTED_32_BIT_ABIS) switch (k) {
            case "arm64-v8a": return new Item[]{new Item(LIB, ORT, 247225, 6934292, 19242472, "cd1285f8955f3abcb0127d1ffaf1e5da7893d2547872a831b4717c0bfe388328"), new Item(JNI, ORT, 7181604, 29146, 100648, "b475dec0daca8df567c8bed806b99a4caa984aef274a9aa7089d8c3b539dfa30"), m};
            case "armeabi-v7a": return new Item[]{new Item(LIB, ORT, 7210833, 6295596, 13923568, "3b6ed91ef8792a0e11d79e58dff8a15e4e6825a75e6d618397d645343e1f9eb1"), new Item(JNI, ORT, 13506518, 26328, 73680, "6b7303c5029315e8e590d133805c0513f3ed65778db570b426cc673724573198"), m};
            case "x86_64": return new Item[]{new Item(LIB, ORT, 21784583, 8222593, 23048768, "63950eb2495baec6c561309c833f81ba5b6d90222491772941780c210c054fac"), new Item(JNI, ORT, 30007260, 27377, 90728, "708c0695867fe1dd4c4bd0fbd3210210a5412e9842a3a9c2d1fbcabba38dc50a"), m};
            default: // the next one
        }
        return new Item[0];
    }
    private static final Item[] ITEMS = items();
    private TurnFiles() { }

    static File dir(Context c) { return new File(c.getNoBackupFilesDir(), "smart-turn-3.2"); }
    /** Whether there is a version for this phone's processor. */
    static boolean exist() { return ITEMS.length > 0; }
    static int mb() { long n = 0; for (Item i : ITEMS) n += i.packed; return (int) Math.round(n / 1e6); }
    static boolean here(Context c) { if (!exist()) return false; for (Item i : ITEMS) if (new File(dir(c), i.name).length() != i.size) return false; return true; }
    static void drop(Context c) { File[] l = dir(c).listFiles(); if (l != null) for (File f : l) if (!f.delete()) android.util.Log.w("BionicPhone", "can't remove " + f.getName()); if (dir(c).exists() && !dir(c).delete()) android.util.Log.w("BionicPhone", "can't remove the folder"); }

    /** Stops when its thread is interrupted. What already arrived whole is kept. */
    static void get(Context c, Step step) throws IOException {
        File to = dir(c); if (!to.isDirectory() && !to.mkdirs()) throw new IOException("no folder");
        long all = 0, got = 0, need = 20_000_000; for (Item i : ITEMS) { all += i.packed; if (new File(to, i.name).length() != i.size) need += i.size; }
        if (to.getUsableSpace() < need) throw new IOException("full");
        File[] old = to.listFiles((d, n) -> n.endsWith(".part")); if (old != null) for (File f : old) if (!f.delete()) android.util.Log.w("BionicPhone", "an old part stays"); // the app was closed in the middle
        int told = -1;
        for (Item i : ITEMS) {
            File f = new File(to, i.name), part = new File(to, i.name + "." + Thread.currentThread().getId() + ".part"); // its own: one that was stopped may still be finishing
            if (f.length() == i.size) { got += i.packed; continue; }
            HttpURLConnection h = (HttpURLConnection) new URL(i.url).openConnection(); h.setConnectTimeout(15000); h.setReadTimeout(20000); h.setRequestProperty("Accept-Encoding", "identity");
            if (i.from >= 0) h.setRequestProperty("Range", "bytes=" + i.from + "-" + (i.from + i.packed - 1));
            try {
                int code = h.getResponseCode(); if (code != (i.from >= 0 ? 206 : 200)) throw new IOException(i.name + " " + code);
                MessageDigest sum = MessageDigest.getInstance("SHA-256"); long start = got; int n = 0;
                CountIn in = new CountIn(h.getInputStream(), i.packed); Inflater z = new Inflater(true);
                try (InputStream s = i.from >= 0 ? new InflaterInputStream(in, z, 1 << 16) : in; FileOutputStream o = new FileOutputStream(part)) {
                    byte[] b = new byte[1 << 16];
                    for (int k; (k = s.read(b)) > 0; ) {
                        if (Thread.interrupted()) throw new InterruptedIOException("stopped");
                        n += k; if (n > i.size) break; sum.update(b, 0, k); o.write(b, 0, k);
                        got = start + in.count; int p = (int) Math.min(99, got * 100 / all); if (p != told) step.at(told = p);
                    }
                    o.getFD().sync();
                } finally { z.end(); }
                StringBuilder hex = new StringBuilder(); for (byte x : sum.digest()) hex.append(Character.forDigit(x >> 4 & 15, 16)).append(Character.forDigit(x & 15, 16));
                if (n != i.size || !hex.toString().equals(i.sum)) throw new IOException(i.name + " is not the file it should be");
                if (!part.setReadOnly() || !part.renameTo(f)) throw new IOException("can't keep " + i.name); // newer versions of Android only load a library that can't be changed
                got = start + i.packed;
            } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
            finally { h.disconnect(); if (part.exists() && !part.delete()) android.util.Log.w("BionicPhone", "a part stays"); }
        }
    }
    /** Counts what came over the line, and never reads past its own part. */
    private static final class CountIn extends FilterInputStream {
        long count; private final long most; CountIn(InputStream in, long most) { super(in); this.most = most; }
        @Override public int read() throws IOException { byte[] b = new byte[1]; return read(b, 0, 1) < 1 ? -1 : b[0] & 255; }
        @Override public int read(byte[] b, int at, int n) throws IOException { if (count >= most) return -1; int k = in.read(b, at, (int) Math.min(n, most - count)); if (k > 0) count += k; return k; }
    }
}
