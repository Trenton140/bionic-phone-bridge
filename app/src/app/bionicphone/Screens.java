package app.bionicphone;

import android.content.*;
import android.webkit.WebResourceResponse;
import java.io.*;
import java.util.*;

/** The app's screens. They come with the app, and each computer's own newer ones are kept, so the app opens at once and also without a connection. */
final class Screens {
    static final String[] FILES = {"page.html", "text.js", "net.js", "speed.js", "more.js", "talk.js", "extras.js", "app.js"};
    private static File dir(Context c, String id) { return new File(c.getFilesDir(), "screens/" + id.substring(0, 16)); }
    static synchronized WebResourceResponse get(Context c, Pcs.One pc, String path) {
        String f = "/".equals(path) ? "page.html" : path.substring(1);
        if (!Arrays.asList(FILES).contains(f)) return null;
        InputStream in = null;
        File kept = pc == null ? null : new File(dir(c, pc.id), f);
        try { in = kept != null && new File(dir(c, pc.id), "complete").exists() ? new FileInputStream(kept) : c.getAssets().open(f); } catch (IOException e) { try { in = c.getAssets().open(f); } catch (IOException x) { return null; } }
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store"); h.put("X-Content-Type-Options", "nosniff");
        h.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; form-action 'none'");
        return new WebResourceResponse(f.endsWith(".js") ? "text/javascript" : "text/html", "utf-8", 200, "OK", h, in);
    }
    /** Fetches the computer's screens when they differ. Gives true when they changed. */
    static synchronized boolean update(Context c, SharedPreferences prefs, Pcs.One pc) {
        File d = dir(c, pc.id), fresh = new File(d.getPath() + ".new");
        try {
            String now = Pc.get(prefs, pc, "/api/status").optString("ui"); // a short word that changes with the screens, so nothing is fetched again for nothing
            if (!now.isEmpty() && now.equals(kept(d))) return false;
            wipe(fresh); fresh.mkdirs();
            boolean differs = !new File(d, "complete").exists();
            for (String f : FILES) {
                File to = new File(fresh, f);
                try (OutputStream o = new FileOutputStream(to)) { Pc.copy(prefs, pc, f.equals("page.html") ? "/" : "/" + f, o); }
                if (!differs) differs = !Arrays.equals(java.nio.file.Files.readAllBytes(to.toPath()), java.nio.file.Files.readAllBytes(new File(d, f).toPath()));
            }
            if (!differs) { keep(d, now); return false; }
            boolean same = true; // as what the app itself brought
            for (String f : FILES) try (InputStream i = c.getAssets().open(f)) { ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[16384]; for (int k; (k = i.read(buf)) > 0; ) b.write(buf, 0, k); same &= Arrays.equals(b.toByteArray(), java.nio.file.Files.readAllBytes(new File(fresh, f).toPath())); }
            boolean had = new File(d, "complete").exists();
            new File(fresh, "complete").createNewFile(); keep(fresh, now); wipe(d); if (!fresh.renameTo(d)) return false;
            return had || !same;
        } catch (Exception e) { return false; } finally { wipe(fresh); }
    }
    private static String kept(File d) { File f = new File(d, "version"); try { return new File(d, "complete").exists() && f.exists() ? new String(java.nio.file.Files.readAllBytes(f.toPath()), "UTF-8") : ""; } catch (IOException e) { return ""; } }
    private static void keep(File d, String version) throws IOException { try (OutputStream o = new FileOutputStream(new File(d, "version"))) { o.write(version.getBytes("UTF-8")); } }
    static synchronized void forget(Context c, String id) { wipe(dir(c, id)); }
    private static void wipe(File d) { File[] l = d.listFiles(); if (l != null) for (File f : l) f.delete(); d.delete(); }
}
