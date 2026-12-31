package app.bionicphone;

import android.content.SharedPreferences;
import android.security.keystore.*;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

/** The computers this phone is paired with. Each one is known by its own certificate, so its address may change. */
final class Pcs {
    static final class One {
        String id, name, token;                        // id: the certificate's fingerprint
        int port = PORT;                               // the bridge port chosen at pairing (BIONIC_PHONE_PORT on the PC)
        String relay = "";                             // optional blind E2EE relay URL
        String mailbox = "";                           // B1: the relay mailbox, learned from the PC over /api/ping ("" => fall back to the old fingerprint-derived one)
        String relayPrev = "";                          // B1 change-over: the relay address we moved off, tried as a fallback so a rolled-back PC on the old address stays reachable
        List<String> hosts = new ArrayList<>();        // newest first
        volatile String works;                         // the address that answered last, or "relay"
        JSONArray wake = new JSONArray();              // [{ mac, to }]: how to wake it
        JSONObject json() throws JSONException { return base().put("token", seal(token)); } // seal() throws if the key store can't protect the token
        JSONObject jsonWithoutToken() throws JSONException { return base().put("token", ""); } // used only when the token can't be protected: keep the entry, store no token, re-pair needed
        private JSONObject base() throws JSONException { return new JSONObject().put("id", id).put("name", name).put("port", port).put("relay", relay == null ? "" : relay).put("mailbox", mailbox == null ? "" : mailbox).put("relayPrev", relayPrev == null ? "" : relayPrev).put("hosts", new JSONArray(hosts)).put("wake", wake); }
    }
    private static final String ENC_PREFIX = "enc:";
    private static SecretKey tokenKey() throws Exception {
        KeyStore k = KeyStore.getInstance("AndroidKeyStore"); k.load(null);
        if (k.getKey("pc_tokens", null) == null) {
            KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            g.init(new KeyGenParameterSpec.Builder("pc_tokens", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            g.generateKey();
        }
        return (SecretKey) k.getKey("pc_tokens", null);
    }
    private static String seal(String plain) {
        if (plain == null || plain.isEmpty() || plain.startsWith(ENC_PREFIX)) return plain;
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, tokenKey());
            return ENC_PREFIX + Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + "." + Base64.encodeToString(c.doFinal(plain.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        } catch (Exception e) { throw new RuntimeException("token could not be protected by the key store", e); } // never fall back to storing the token unprotected
    }
    private static String unseal(String stored) {
        if (stored == null || !stored.startsWith(ENC_PREFIX)) return stored;
        try {
            String[] s = stored.substring(ENC_PREFIX.length()).split("\\.");
            if (s.length != 2) return "";
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, tokenKey(), new GCMParameterSpec(128, Base64.decode(s[0], Base64.NO_WRAP)));
            return new String(c.doFinal(Base64.decode(s[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) { return ""; }
    }
    static synchronized String intentSecret(SharedPreferences prefs) {
        String s = prefs.getString("intentSecret", "");
        if (s.isEmpty()) {
            byte[] b = new byte[16]; new SecureRandom().nextBytes(b);
            StringBuilder sb = new StringBuilder();
            for (byte x : b) sb.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
            s = sb.toString();
            prefs.edit().putString("intentSecret", s).commit();
        }
        return s;
    }
    private static List<One> list;
    private static String current;

    static synchronized List<One> all(SharedPreferences prefs) {
        if (list != null) return new ArrayList<>(list);
        list = new ArrayList<>();
        boolean needSave = false;
        try {
            if (prefs.contains("pcs")) {
                JSONArray a = new JSONArray(prefs.getString("pcs", "[]"));
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.getJSONObject(i);
                    One p = new One();
                    String rawTok = o.getString("token");
                    p.id = o.getString("id"); p.name = o.getString("name"); p.token = unseal(rawTok);
                    if (!rawTok.startsWith(ENC_PREFIX) && !p.token.isEmpty()) needSave = true;
                    int savedPort = o.optInt("port", PORT); if (savedPort >= 1 && savedPort <= 65535) p.port = savedPort; // paired with an older version: default port
                    String savedRelay = Relay.normalize(o.optString("relay", ""));
                    p.relay = savedRelay == null ? "" : savedRelay;
                    p.mailbox = o.optString("mailbox", "");
                    String savedPrev = Relay.normalize(o.optString("relayPrev", ""));
                    p.relayPrev = savedPrev == null ? "" : savedPrev;
                    JSONArray h = o.getJSONArray("hosts");
                    for (int k = 0; k < h.length(); k++) p.hosts.add(h.getString(k));
                    if (o.optJSONArray("wake") != null) p.wake = o.getJSONArray("wake");
                    list.add(p);
                }
            } else if (prefs.contains("token") && prefs.contains("fingerprint")) { // paired with an older version of the app, which knew one PC
                One p = new One();
                p.id = prefs.getString("fingerprint", ""); p.name = "your computer"; // its own name is learned on the first connection
                p.token = prefs.getString("token", "");
                p.hosts.add(prefs.getString("host", ""));
                list.add(p);
                current = p.id;
                save(prefs);
            }
        } catch (JSONException ignored) { }
        if (needSave) save(prefs);
        if (current == null) current = prefs.getString("current", "");
        return new ArrayList<>(list);
    }
    static synchronized One get(SharedPreferences prefs, String id) { for (One p : all(prefs)) if (p.id.equals(id)) return p; return null; }
    static synchronized One current(SharedPreferences prefs) {
        List<One> a = all(prefs);
        One p = get(prefs, current);
        return p != null ? p : a.isEmpty() ? null : a.get(0);
    }
    static synchronized void use(SharedPreferences prefs, String id) { all(prefs); current = id; save(prefs); }
    static synchronized void add(SharedPreferences prefs, One p) { all(prefs); list.removeIf(x -> x.id.equals(p.id)); list.add(p); current = p.id; save(prefs); }
    static synchronized void remove(SharedPreferences prefs, String id) {
        all(prefs);
        list.removeIf(x -> x.id.equals(id));
        if (id.equals(current)) current = list.isEmpty() ? "" : list.get(0).id;
        save(prefs);
    }
    /** Remembers where a computer was found, and the other addresses it says it has. Returns true if its name changed. */
    static synchronized boolean found(SharedPreferences prefs, One p, String host, JSONObject says) {
        LinkedHashSet<String> h = new LinkedHashSet<>();
        h.add(host);
        JSONArray a = says.optJSONArray("addresses");
        for (int i = 0; a != null && i < a.length() && i < 6; i++) if (valid(a.optString(i))) h.add(a.optString(i));
        String local = says.optString("host") + ".local";
        if (valid(local) && local.length() > 6) h.add(local);
        for (String old : p.hosts) if (h.size() < 10) h.add(old);
        String name = says.optString("name", p.name);
        boolean renamed = !name.isEmpty() && !name.equals(p.name);
        if (renamed) p.name = name;
        List<String> now = new ArrayList<>(h);
        JSONArray w = says.optJSONArray("wake"); boolean wakes = w != null && w.length() > 0 && !w.toString().equals(p.wake.toString()); if (wakes) p.wake = w;
        boolean relayed = false;
        // B1 / change-over: a new PC sends `mailbox` (the v2 mailbox) and, during a change-over, `relayNext` (the new
        // address to move to). A PC with no `mailbox` field is a 4.8 PC, or one the watchdog rolled back: fall back to
        // the old fingerprint-derived mailbox and the old address. `relayPrev` keeps the address we moved off so a
        // rolled-back PC that answers only the old relay stays reachable. We never learn the mailbox from the relay.
        if (says.has("mailbox")) {
            String mb = says.optString("mailbox", "");
            if (!mb.equals(p.mailbox)) { p.mailbox = mb; relayed = true; }
            String next = Relay.normalize(says.optString("relayNext", ""));
            if (next != null && !next.isEmpty()) {
                if (!next.equals(p.relay)) { if (p.relay != null && !p.relay.isEmpty()) p.relayPrev = p.relay; p.relay = next; relayed = true; }
            } else if (says.has("relay")) {
                String nr = Relay.normalize(says.optString("relay", ""));
                if (nr != null && !nr.equals(p.relay)) { p.relay = nr; relayed = true; }
            }
        } else {
            if (p.mailbox != null && !p.mailbox.isEmpty()) { p.mailbox = ""; relayed = true; } // a 4.8 / rolled-back PC: back to the v1 mailbox
            if (says.has("relay")) {
                String nr = Relay.normalize(says.optString("relay", ""));
                if (nr != null && !nr.equals(p.relay)) { if (p.relay != null && !p.relay.isEmpty()) p.relayPrev = p.relay; p.relay = nr; relayed = true; }
            }
        }
        if (renamed || wakes || relayed || !now.equals(p.hosts)) { p.hosts = now; if (list != null && list.contains(p)) save(prefs); }
        p.works = host;
        return renamed;
    }
    static synchronized void address(SharedPreferences prefs, One p, String host) { List<String> h = new ArrayList<>(p.hosts); h.remove(host); h.add(0, host); p.hosts = h; p.works = null; save(prefs); }
    static synchronized void setPortAndAddress(SharedPreferences prefs, One p, int port, String host) { p.port = port; address(prefs, p, host); }
    static synchronized void setRelay(SharedPreferences prefs, One p, String relay) { String nr = Relay.normalize(relay); p.relay = nr == null ? "" : nr; p.works = null; save(prefs); }
    static final int PORT = 8788;
    /** An address with its port, when that isn't the usual one. */
    static String shown(String host, int port) { return port == PORT ? host : (host.indexOf(':') >= 0 ? "[" + host + "]" : host) + ":" + port; }
    /** Takes "host", "host:port", "[IPv6]:port" or a bare IPv6 address apart: { host, port or null }. Null when it is no address. */
    static String[] apart(String typed) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?:\\[([^\\]]+)\\]|([^:]+)):(\\d{1,5})").matcher(typed.trim());
        String h = typed.trim(), p = null;
        if (m.matches()) { h = m.group(1) != null ? m.group(1) : m.group(2); p = m.group(3); int n = Integer.parseInt(p); if (n < 1 || n > 65535) return null; }
        else if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        return valid(h) ? new String[]{h, p} : null;
    }
    /** Hostnames and IPv4 addresses as shown by the bridge, plus IPv6 literals and underscores used by some home devices. */
    static boolean valid(String h) {
        if (h == null || h.isEmpty() || h.length() > 253) return false;
        if (h.indexOf(':') >= 0) return h.matches("([0-9a-fA-F]{0,4}:)+[0-9a-fA-F]{0,4}"); // IPv6 literal, unbracketed
        return h.matches("[A-Za-z0-9._-]{1,253}") && h.chars().anyMatch(c -> Character.isLetterOrDigit(c));
    }

    private static void save(SharedPreferences prefs) {
        JSONArray a = new JSONArray();
        for (One p : list) {
            try { a.put(p.json()); }
            catch (Exception protect) { // key store couldn't protect this token: keep the computer, store no token (the phone re-pairs) rather than store it in the clear
                try { a.put(p.jsonWithoutToken()); } catch (JSONException ignored) { }
            }
        }
        prefs.edit().putString("pcs", a.toString()).putString("current", current == null ? "" : current).remove("token").remove("fingerprint").remove("host").commit();
    }
}
