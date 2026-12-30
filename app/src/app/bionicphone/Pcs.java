package app.bionicphone;

import android.content.SharedPreferences;
import java.util.*;
import org.json.*;

/** The computers this phone is paired with. Each one is known by its own certificate, so its address may change. */
final class Pcs {
    static final class One {
        String id, name, token;                        // id: the certificate's fingerprint
        int port = PORT;                               // the bridge port chosen at pairing (BIONIC_PHONE_PORT on the PC)
        List<String> hosts = new ArrayList<>();        // newest first
        volatile String works;                         // the address that answered last
        JSONArray wake = new JSONArray();              // [{ mac, to }]: how to wake it
        JSONObject json() throws JSONException { return new JSONObject().put("id", id).put("name", name).put("token", token).put("port", port).put("hosts", new JSONArray(hosts)).put("wake", wake); }
    }
    private static List<One> list;
    private static String current;

    static synchronized List<One> all(SharedPreferences prefs) {
        if (list != null) return new ArrayList<>(list);
        list = new ArrayList<>();
        try {
            if (prefs.contains("pcs")) {
                JSONArray a = new JSONArray(prefs.getString("pcs", "[]"));
                for (int i = 0; i < a.length(); i++) {
                    JSONObject o = a.getJSONObject(i);
                    One p = new One();
                    p.id = o.getString("id"); p.name = o.getString("name"); p.token = o.getString("token");
                    int savedPort = o.optInt("port", PORT); if (savedPort >= 1 && savedPort <= 65535) p.port = savedPort; // paired with an older version: default port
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
        if (renamed || wakes || !now.equals(p.hosts)) { p.hosts = now; if (list != null && list.contains(p)) save(prefs); }
        p.works = host;
        return renamed;
    }
    static synchronized void address(SharedPreferences prefs, One p, String host) { List<String> h = new ArrayList<>(p.hosts); h.remove(host); h.add(0, host); p.hosts = h; p.works = null; save(prefs); }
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
        try {
            JSONArray a = new JSONArray();
            for (One p : list) a.put(p.json());
            prefs.edit().putString("pcs", a.toString()).putString("current", current == null ? "" : current).remove("token").remove("fingerprint").remove("host").commit();
        } catch (JSONException ignored) { }
    }
}
