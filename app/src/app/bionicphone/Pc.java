package app.bionicphone;

import android.content.SharedPreferences;
import java.io.*;
import java.net.URL;
import java.security.cert.*;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.*;
import org.json.JSONObject;

/** Talks to one paired computer. Only the exact certificate seen while pairing is accepted. */
final class Pc {
    static final class Unpaired extends IOException { }
    /** The bridge understood the request and said no. The message is its short reason. */
    static final class Refused extends IOException { Refused(String why) { super(why); } }

    /** Tries every known address at once and returns the first that really is this computer, or null. */
    static String reach(SharedPreferences prefs, Pcs.One pc) throws Unpaired { return reach(prefs, pc, true); }
    private static String reach(SharedPreferences prefs, Pcs.One pc, boolean searching) throws Unpaired {
        List<String> hosts = new ArrayList<>(pc.hosts);
        if (hosts.isEmpty()) return null;
        ExecutorService pool = Executors.newFixedThreadPool(hosts.size());
        try {
            CompletionService<Object[]> first = new ExecutorCompletionService<>(pool);
            for (String h : hosts) first.submit(() -> {
                HttpsURLConnection c = connect(pc, h, "/api/ping", 8000, 8000);
                try {
                    int status = c.getResponseCode(); // fails here if the certificate is another computer's
                    if (status == 401) throw new Unpaired();
                    return new Object[]{h, status == 200 ? new JSONObject(new String(read(c.getInputStream(), 20000), "UTF-8")) : new JSONObject()};
                } finally { c.disconnect(); }
            });
            boolean unpaired = false;
            long until = System.nanoTime() + 15_000_000_000L;
            for (int i = 0; i < hosts.size(); i++) {
                Future<Object[]> f = first.poll(until - System.nanoTime(), TimeUnit.NANOSECONDS);
                if (f == null) break;
                try { Object[] r = f.get(); Pcs.found(prefs, pc, (String) r[0], (JSONObject) r[1]); return (String) r[0]; }
                catch (ExecutionException e) { if (e.getCause() instanceof Unpaired) unpaired = true; }
            }
            pc.works = null;
            if (unpaired) throw new Unpaired();
            if (!searching) return null;
            String at = Find.where(pc.id, 2500); // the router may have given it a new address
            if (at == null || hosts.contains(at)) return null;
            Pcs.address(prefs, pc, at);
            return reach(prefs, pc, false);
        } catch (InterruptedException e) { return null; }
        finally { pool.shutdownNow(); }
    }

    static JSONObject get(SharedPreferences prefs, Pcs.One pc, String path) throws Exception {
        HttpsURLConnection c = open(prefs, pc, path);
        try { return new JSONObject(new String(read(c.getInputStream(), 500000), "UTF-8")); } finally { c.disconnect(); }
    }

    /** Copies one file from the computer, and fails if it arrives incomplete. */
    static void copy(SharedPreferences prefs, Pcs.One pc, String path, OutputStream out) throws Exception {
        HttpsURLConnection c = open(prefs, pc, path);
        try (InputStream i = c.getInputStream()) {
            long expected = c.getContentLengthLong(), got = 0;
            byte[] buf = new byte[65536];
            for (int k; (k = i.read(buf)) > 0; got += k) out.write(buf, 0, k);
            if (expected >= 0 && got != expected) throw new IOException("incomplete");
        } finally { c.disconnect(); }
    }

    interface Progress { boolean tell(long done, long total, boolean stuck); } // gives false to stop
    /** Fetches a file for saving. After a break it goes on where it stopped, for as long as the connection keeps coming back within 3 minutes. */
    static void fetch(SharedPreferences prefs, Pcs.One pc, String path, File to, Progress p) throws Exception {
        String tag = null;
        long got = 0, total = -1, lastGood = System.nanoTime();
        for (int fails = 0; ; ) {
            HttpsURLConnection c = null;
            try {
                String host = pc.works != null ? pc.works : reach(prefs, pc);
                if (host == null) throw new IOException("unreachable");
                c = connect(pc, host, path, 10000, 30000);
                if (got > 0 && tag != null) { c.setRequestProperty("Range", "bytes=" + got + "-"); c.setRequestProperty("If-Range", tag); }
                int status = c.getResponseCode();
                if (status != 206) { checked(c); got = 0; } // from the start: the file changed, or it can't be continued
                tag = c.getHeaderField("ETag");
                long length = c.getContentLengthLong();
                total = length < 0 ? -1 : got + length;
                try (InputStream i = c.getInputStream(); FileOutputStream o = new FileOutputStream(to, got > 0)) {
                    byte[] buf = new byte[32768];
                    for (int k; (k = i.read(buf)) > 0; ) { o.write(buf, 0, k); got += k; lastGood = System.nanoTime(); fails = 0; if (!p.tell(got, total, false)) throw new InterruptedException(); }
                }
                if (total < 0 || got == total) return;
                throw new IOException("incomplete");
            } catch (Refused | Unpaired | InterruptedException e) { throw e;
            } catch (IOException e) {
                if (System.nanoTime() - lastGood > 180_000_000_000L) throw e;
                if (!p.tell(got, total, true)) throw new InterruptedException();
                if (++fails > 2) pc.works = null; // its address may have changed
                Thread.sleep(Math.min(8000, 700L * fails));
            } finally { if (c != null) c.disconnect(); }
        }
    }

    /** Answers a question from a notification. Asking twice is safe: the PC knows each question by its key. */
    static void answer(SharedPreferences prefs, Pcs.One pc, String json) throws Exception { // Android gives a notification button only a few seconds
        for (int n = 1; ; n++) try {
            String host = pc.works != null ? pc.works : reach(prefs, pc);
            if (host == null) throw new IOException("unreachable");
            HttpsURLConnection c = connect(pc, host, "/api/answer", 5000, 15000);
            try {
                c.setRequestMethod("POST"); c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("X-Bionic-Phone", "answer");
                try (OutputStream o = c.getOutputStream()) { o.write(json.getBytes("UTF-8")); }
                checked(c); return;
            } finally { c.disconnect(); }
        } catch (Refused | Unpaired e) { throw e;
        } catch (IOException e) { pc.works = null; if (n >= 2) throw e; }
    }

    /** Text to one of Gemini's voices, through the computer. The caller reads the sound and closes it. */
    static HttpsURLConnection speak(SharedPreferences prefs, Pcs.One pc, String json) throws Exception { return post(prefs, pc, "/api/speak", "speak", json); }
    /** Tells the computer to forget this phone. */
    static void unpair(SharedPreferences prefs, Pcs.One pc) throws Exception { post(prefs, pc, "/api/unpair", "answer", "{}").disconnect(); }
    private static HttpsURLConnection post(SharedPreferences prefs, Pcs.One pc, String path, String what, String json) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new IOException("unreachable");
        HttpsURLConnection c = connect(pc, host, path, 8000, 40000);
        c.setRequestMethod("POST"); c.setDoOutput(true); c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("X-Bionic-Phone", what);
        try { try (OutputStream o = c.getOutputStream()) { o.write(json.getBytes("UTF-8")); } checked(c); return c; } catch (IOException e) { c.disconnect(); throw e; }
    }

    /** Carries a chat from one computer to another. The copy on the phone is deleted right after. */
    static JSONObject move(SharedPreferences prefs, Pcs.One from, Pcs.One to, String path, File cache) throws Exception {
        File f = File.createTempFile("chat", ".json", cache);
        try {
            if (reach(prefs, to) == null) throw new Refused("unreachable"); // check the far end before copying anything
            try (OutputStream o = new FileOutputStream(f)) { copy(prefs, from, path, o); }
            HttpsURLConnection c = connect(to, to.works, "/api/import", 8000, 60000);
            try {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(f.length());
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("X-Bionic-Phone", "move");
                try (OutputStream o = c.getOutputStream(); InputStream i = new FileInputStream(f)) { byte[] buf = new byte[65536]; for (int k; (k = i.read(buf)) > 0; ) o.write(buf, 0, k); }
                checked(c);
                return new JSONObject(new String(read(c.getInputStream(), 20000), "UTF-8"));
            } finally { c.disconnect(); }
        } finally { f.delete(); }
    }

    private static byte[] read(InputStream i, int most) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (InputStream in = i) { byte[] buf = new byte[8192]; for (int k; (k = in.read(buf)) > 0 && b.size() < most; ) b.write(buf, 0, k); }
        return b.toByteArray();
    }
    private static HttpsURLConnection open(SharedPreferences prefs, Pcs.One pc, String path) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new Refused("unreachable");
        HttpsURLConnection c = connect(pc, host, path, 8000, 30000);
        try { checked(c); return c; }
        catch (Refused | Unpaired e) { c.disconnect(); throw e; }
        catch (Exception e) { c.disconnect(); pc.works = null; throw e; } // its address may have changed: look again next time
    }
    private static void checked(HttpsURLConnection c) throws IOException {
        int status = c.getResponseCode();
        if (status == 401) throw new Unpaired();
        if (status == 200) return;
        String why = "status " + status;
        try { why = new JSONObject(new String(read(c.getErrorStream(), 5000), "UTF-8")).optString("error", why); } catch (Exception ignored) { }
        throw new Refused(status == 404 && "not found".equals(why) ? "old" : why);
    }
    /** The host:port part of a URL, bracketing IPv6 literals. */
    static String authority(Pcs.One pc, String host) { return (host.indexOf(':') >= 0 ? "[" + host + "]" : host) + ":" + pc.port; }

    private static HttpsURLConnection connect(Pcs.One pc, String host, String path, int connect, int read) throws Exception {
        if (pc.id.isEmpty() || pc.token.isEmpty()) throw new Unpaired();
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] c, String a) throws CertificateException { throw new CertificateException(); }
            public void checkServerTrusted(X509Certificate[] c, String a) throws CertificateException {
                try { if (Pairing.fingerprint(c[0]).equals(pc.id)) return; } catch (java.security.GeneralSecurityException ignored) { }
                throw new CertificateException("not the paired PC");
            }
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }}, null);
        HttpsURLConnection c = (HttpsURLConnection) new URL("https://" + authority(pc, host) + path).openConnection();
        c.setSSLSocketFactory(tls.getSocketFactory());
        c.setHostnameVerifier((h, s) -> true); // identity comes from the certificate check, not the address
        c.setConnectTimeout(connect);
        c.setReadTimeout(read);
        c.setRequestProperty("Accept-Encoding", "identity");
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Cookie", "bp=" + pc.token);
        return c;
    }
}
