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

    /** Updated by MainActivity's NetworkCallback when the phone is on cellular data only (no Wi-Fi, Ethernet, or VPN). */
    static volatile boolean cellularOnly;

    /** Tries every known address at once and returns the first that really is this computer, or null. */
    static String reach(SharedPreferences prefs, Pcs.One pc) throws Unpaired { return reach(prefs, pc, true, 15_000_000_000L, 8000); }
    /** Fast LAN-only probe used to return from relay to Wi-Fi without clearing pc.works if LAN is unreachable. */
    static String reachLanQuick(SharedPreferences prefs, Pcs.One pc) throws Unpaired {
        if (cellularOnly) return null;
        return reachLan(prefs, pc, 2_000_000_000L, 1500);
    }
    private static String reachLan(SharedPreferences prefs, Pcs.One pc, long budgetNs, int eachMs) throws Unpaired {
        List<String> hosts = new ArrayList<>(pc.hosts);
        if (hosts.isEmpty()) return null;
        ExecutorService pool = Executors.newFixedThreadPool(hosts.size());
        try {
            CompletionService<Object[]> first = new ExecutorCompletionService<>(pool);
            for (String h : hosts) first.submit(() -> {
                HttpsURLConnection c = connect(pc, h, "/api/ping", eachMs, eachMs);
                try {
                    int status = c.getResponseCode(); // fails here if the certificate is another computer's
                    if (status == 401) throw new Unpaired();
                    return new Object[]{h, status == 200 ? new JSONObject(new String(read(c.getInputStream(), 20000), "UTF-8")) : new JSONObject()};
                } finally { c.disconnect(); }
            });
            boolean unpaired = false;
            long until = System.nanoTime() + budgetNs;
            for (int i = 0; i < hosts.size(); i++) {
                long left = until - System.nanoTime();
                if (left <= 0) break;
                Future<Object[]> f = first.poll(left, TimeUnit.NANOSECONDS);
                if (f == null) break;
                try { Object[] r = f.get(); Pcs.found(prefs, pc, (String) r[0], (JSONObject) r[1]); return (String) r[0]; }
                catch (ExecutionException e) { if (e.getCause() instanceof Unpaired) unpaired = true; }
            }
            if (unpaired) throw new Unpaired();
            return null;
        } catch (InterruptedException e) { return null; }
        finally { pool.shutdownNow(); }
    }
    private static String reach(SharedPreferences prefs, Pcs.One pc, boolean searching, long budgetNs, int eachMs) throws Unpaired {
        boolean hasRelay = pc.relay != null && !pc.relay.isEmpty();
        if (cellularOnly && hasRelay) {
            String rel = tryRelay(prefs, pc);
            if (rel != null) return rel;
        }
        long lanBudget = hasRelay ? Math.min(budgetNs, 2_500_000_000L) : budgetNs; // at home an answer takes a fraction of a second, so away from home the relay's turn comes soon
        int lanEach = hasRelay ? Math.min(eachMs, 2000) : eachMs;
        String lan = reachLan(prefs, pc, lanBudget, lanEach);
        if (lan != null) return lan;
        if (hasRelay && !cellularOnly) {
            String rel = tryRelay(prefs, pc);
            if (rel != null) return rel;
        }
        if (searching && !cellularOnly) {
            String at = Find.where(pc.id, 2500); // the router may have given it a new address
            if (at != null && !pc.hosts.contains(at)) {
                Pcs.address(prefs, pc, at);
                String foundLan = reachLan(prefs, pc, Math.min(budgetNs, 4_000_000_000L), Math.min(eachMs, 3000));
                if (foundLan != null) return foundLan;
            }
        }
        pc.works = null;
        return null;
    }
    /** Asks the computer through the relay. Gives "relay" when it answered. */
    static String tryRelay(SharedPreferences prefs, Pcs.One pc) throws Unpaired {
        if (pc.relay == null || pc.relay.isEmpty()) return null;
        try {
            if (askWho(prefs, pc, null) == null) return null;
            pc.works = "relay";
            Relay.lookNow(pc);
            return "relay";
        } catch (Unpaired e) { throw e; } catch (Exception ignored) { return null; }
    }
    /** Asks the computer who it is, and learns where to find it from now on. way: exactly this relay, or null for the one that works.
     * While the computer moves to another relay its answer holds a word. Giving that back over the same way shows the computer that its answers arrive there, and only then does it leave the old relay. */
    static JSONObject askWho(SharedPreferences prefs, Pcs.One pc, String[] way) throws Exception {
        JSONObject o; String url, mailbox;
        try (Relay.Response r = way == null ? Relay.request(pc, "GET", "/api/ping", null, null) : Relay.requestVia(pc, way, "/api/ping")) {
            if (r.status == 401 && way == null) throw new Unpaired();
            if (r.status != 200) return null;
            o = new JSONObject(new String(read(r.body, 20000), "UTF-8")); url = r.url; mailbox = r.mailbox;
        }
        Pcs.heard(prefs, pc, o, url, mailbox);
        String word = o.optString("arrived", "");
        if (word.matches("[0-9a-f]{32}")) try (Relay.Response r = Relay.requestVia(pc, new String[]{url, mailbox}, "/api/ping?arrived=" + word)) { read(r.body, 20000); } catch (Exception ignored) { } // it asks again next time
        return o;
    }

    static JSONObject get(SharedPreferences prefs, Pcs.One pc, String path) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new Refused("unreachable");
        if ("relay".equals(host)) {
            try (Relay.Response r = Relay.request(pc, "GET", path, null, null)) {
                checkedRelay(r);
                return new JSONObject(new String(read(r.body, 500000), "UTF-8"));
            } catch (Refused | Unpaired e) { throw e; } catch (Exception e) { pc.works = null; throw e; }
        }
        HttpsURLConnection c = open(prefs, pc, path);
        try { return new JSONObject(new String(read(c.getInputStream(), 500000), "UTF-8")); } finally { c.disconnect(); }
    }

    /** Copies one file from the computer, and fails if it arrives incomplete. */
    static void copy(SharedPreferences prefs, Pcs.One pc, String path, OutputStream out) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new Refused("unreachable");
        if ("relay".equals(host)) {
            try (Relay.Response r = Relay.request(pc, "GET", path, null, null)) {
                checkedRelay(r);
                long expected = r.contentLength(), got = 0;
                byte[] buf = new byte[65536];
                for (int k; (k = r.body.read(buf)) > 0; got += k) out.write(buf, 0, k);
                if (expected >= 0 && got != expected) throw new IOException("incomplete");
                return;
            }
        }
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
            Relay.Response rr = null;
            try {
                String host = pc.works != null ? pc.works : reach(prefs, pc);
                if (host == null) throw new IOException("unreachable");
                InputStream i;
                if ("relay".equals(host)) {
                    Map<String, String> h = new HashMap<>();
                    if (got > 0 && tag != null) { h.put("range", "bytes=" + got + "-"); h.put("if-range", tag); }
                    rr = Relay.request(pc, "GET", path, h, null);
                    if (rr.status != 206) { checkedRelay(rr); got = 0; }
                    tag = rr.header("etag");
                    long length = rr.contentLength();
                    total = length < 0 ? -1 : got + length;
                    i = rr.body;
                } else {
                    c = connect(pc, host, path, 10000, 30000);
                    if (got > 0 && tag != null) { c.setRequestProperty("Range", "bytes=" + got + "-"); c.setRequestProperty("If-Range", tag); }
                    int status = c.getResponseCode();
                    if (status != 206) { checked(c); got = 0; } // from the start: the file changed, or it can't be continued
                    tag = c.getHeaderField("ETag");
                    long length = c.getContentLengthLong();
                    total = length < 0 ? -1 : got + length;
                    i = c.getInputStream();
                }
                try (InputStream in = i; FileOutputStream o = new FileOutputStream(to, got > 0)) {
                    byte[] buf = new byte[32768];
                    for (int k; (k = in.read(buf)) > 0; ) { o.write(buf, 0, k); got += k; lastGood = System.nanoTime(); fails = 0; if (!p.tell(got, total, false)) throw new InterruptedException(); }
                }
                if (total < 0 || got == total) return;
                throw new IOException("incomplete");
            } catch (Refused | Unpaired | InterruptedException e) { throw e;
            } catch (IOException e) {
                if (System.nanoTime() - lastGood > 180_000_000_000L) throw e;
                if (!p.tell(got, total, true)) throw new InterruptedException();
                if (++fails > 2) pc.works = null; // its address may have changed
                Thread.sleep(Math.min(8000, 700L * fails));
            } finally { if (c != null) c.disconnect(); if (rr != null) rr.close(); }
        }
    }

    private static void checkedRelay(Relay.Response r) throws IOException {
        if (r.status == 401) throw new Unpaired();
        if (r.status == 200) return;
        String why = "status " + r.status;
        try { why = new JSONObject(new String(read(r.body, 5000), "UTF-8")).optString("error", why); } catch (Exception ignored) { }
        throw new Refused(r.status == 404 && "not found".equals(why) ? "old" : why);
    }

    /** Answers a question from a notification. Asking twice is safe: the PC knows each question by its key. */
    static void answer(SharedPreferences prefs, Pcs.One pc, String json) throws Exception { // Android gives a notification button only ~10s before ANR
        long deadline = System.nanoTime() + 7_500_000_000L;
        for (int n = 1; ; n++) try {
            long leftMs = Math.max(500, (deadline - System.nanoTime()) / 1_000_000L);
            String host = pc.works != null ? pc.works : reach(prefs, pc, false, Math.min(3_000_000_000L, leftMs * 1_000_000L), 2500);
            if (host == null) throw new IOException("unreachable");
            if ("relay".equals(host)) {
                Map<String, String> h = new HashMap<>();
                h.put("content-type", "application/json");
                h.put("x-bionic-phone", "answer");
                try (Relay.Response r = Relay.request(pc, "POST", "/api/answer", h, json.getBytes("UTF-8"))) { checkedRelay(r); return; }
            }
            leftMs = Math.max(500, (deadline - System.nanoTime()) / 1_000_000L);
            HttpsURLConnection c = connect(pc, host, "/api/answer", (int) Math.min(2500, leftMs), (int) Math.min(4500, leftMs));
            try {
                c.setRequestMethod("POST"); c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("X-Bionic-Phone", "answer");
                try (OutputStream o = c.getOutputStream()) { o.write(json.getBytes("UTF-8")); }
                checked(c); return;
            } finally { c.disconnect(); }
        } catch (Refused | Unpaired e) { throw e;
        } catch (IOException e) { pc.works = null; if (n >= 2 || System.nanoTime() >= deadline) throw e; }
    }

    /** Text to one of Gemini's or local PC's voices, through the computer. The caller reads and closes the returned stream. */
    static InputStream speakStream(SharedPreferences prefs, Pcs.One pc, String json) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new IOException("unreachable");
        if ("relay".equals(host)) {
            Map<String, String> h = new HashMap<>();
            h.put("content-type", "application/json");
            h.put("x-bionic-phone", "speak");
            Relay.Response r = Relay.request(pc, "POST", "/api/speak", h, json.getBytes("UTF-8"));
            try { checkedRelay(r); } catch (Exception e) { r.close(); throw e; }
            return new FilterInputStream(r.body) { @Override public void close() throws IOException { try { super.close(); } finally { r.close(); } } };
        }
        HttpsURLConnection c = post(prefs, pc, "/api/speak", "speak", json);
        return new FilterInputStream(c.getInputStream()) { @Override public void close() throws IOException { try { super.close(); } finally { c.disconnect(); } } };
    }
    /** Tells the computer to forget this phone. */
    static void unpair(SharedPreferences prefs, Pcs.One pc) throws Exception {
        String host = pc.works != null ? pc.works : reach(prefs, pc);
        if (host == null) throw new IOException("unreachable");
        if ("relay".equals(host)) {
            Map<String, String> h = new HashMap<>();
            h.put("content-type", "application/json");
            h.put("x-bionic-phone", "answer");
            try (Relay.Response r = Relay.request(pc, "POST", "/api/unpair", h, "{}".getBytes("UTF-8"))) { checkedRelay(r); }
            return;
        }
        post(prefs, pc, "/api/unpair", "answer", "{}").disconnect();
    }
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
            if ("relay".equals(to.works)) {
                Map<String, String> h = new HashMap<>();
                h.put("content-type", "application/json");
                h.put("x-bionic-phone", "move");
                h.put("content-length", String.valueOf(f.length()));
                try (InputStream fi = new FileInputStream(f); Relay.Response r = Relay.request(to, "POST", "/api/import", h, fi, f.length())) {
                    checkedRelay(r);
                    return new JSONObject(new String(read(r.body, 20000), "UTF-8"));
                }
            }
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
