package app.bionicphone;

import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;

/** Finds computers with the bridge on this network, and wakes one that sleeps. */
final class Find {
    static final class Seen { String host, name, id; int port = Pcs.PORT; }
    interface Each { void found(Seen s); }

    /** Every address that reaches all devices on the networks this phone is in. */
    private static Set<InetAddress> everyone() {
        Set<InetAddress> out = new LinkedHashSet<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InterfaceAddress a : n.getInterfaceAddresses()) if (a.getBroadcast() != null) out.add(a.getBroadcast());
            }
            out.add(InetAddress.getByName("255.255.255.255"));
        } catch (Exception ignored) { }
        return out;
    }
    /** Asks for a while who is there. Each computer is reported once. Blocks, so not for the main thread. */
    static void look(int ms, Each each) { look(ms, () -> false, each); }
    static void look(int ms, java.util.function.BooleanSupplier stop, Each each) {
        Map<String, Seen> known = new HashMap<>();
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true); s.setSoTimeout(250);
            byte[] ask = "BIONICPHONE?1".getBytes(StandardCharsets.US_ASCII), buf = new byte[1500];
            long end = System.nanoTime() + ms * 1_000_000L, next = 0;
            while (System.nanoTime() < end && !stop.getAsBoolean() && !Thread.currentThread().isInterrupted()) {
                if (System.nanoTime() > next) { for (InetAddress a : everyone()) try { s.send(new DatagramPacket(ask, ask.length, a, Pcs.PORT)); } catch (Exception ignored) { } next = System.nanoTime() + 900_000_000L; }
                try {
                    DatagramPacket p = new DatagramPacket(buf, buf.length); s.receive(p);
                    JSONObject o = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                    if (o.optInt("bionicphone") != 1 || !o.optString("id").matches("[a-f0-9]{32}")) continue;
                    Seen x = new Seen(); x.id = o.getString("id"); x.host = p.getAddress().getHostAddress(); int seenPort = o.optInt("port", Pcs.PORT); if (seenPort >= 1 && seenPort <= 65535) x.port = seenPort; x.name = o.optString("name", x.host).replaceAll("[\\p{Cntrl}<>]", ""); if (x.name.length() > 40) x.name = x.name.substring(0, 40);
                    if (known.put(x.id, x) == null) each.found(x);
                } catch (SocketTimeoutException | JSONException ignored) { }
            }
        } catch (Exception ignored) { } // no network
    }
    /** Where one known computer is now, or null. Its certificate is still checked before anything is sent to it. */
    static String where(String id, int ms) {
        java.util.concurrent.atomic.AtomicReference<String> at = new java.util.concurrent.atomic.AtomicReference<>();
        Thread t = new Thread(() -> look(ms, () -> at.get() != null, s -> { if (id.startsWith(s.id)) at.compareAndSet(null, s.host); }));
        t.start();
        for (int i = 0; i < ms / 100 + 5 && at.get() == null && t.isAlive(); i++) try { Thread.sleep(100); } catch (InterruptedException e) { break; }
        t.interrupt();
        return at.get();
    }
    /** Sends the signal that wakes a computer (Wake on LAN). wake: [{ mac, to }]. */
    static boolean wake(JSONArray wake, List<String> hosts) {
        boolean sent = false;
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true);
            for (int i = 0; wake != null && i < wake.length(); i++) {
                String[] m = wake.getJSONObject(i).getString("mac").split("[:-]");
                if (m.length != 6) continue;
                byte[] b = new byte[102];
                Arrays.fill(b, 0, 6, (byte) 255);
                for (int k = 6; k < 102; k++) b[k] = (byte) Integer.parseInt(m[k % 6], 16);
                Set<InetAddress> to = everyone();
                try { to.add(InetAddress.getByName(wake.getJSONObject(i).getString("to"))); } catch (Exception ignored) { }
                for (String h : hosts) if (h.matches("[0-9.]+")) try { to.add(InetAddress.getByName(h)); } catch (Exception ignored) { }
                for (int n = 0; n < 3; n++) for (InetAddress a : to) for (int port : new int[]{9, 7}) try { s.send(new DatagramPacket(b, b.length, a, port)); sent = true; } catch (Exception ignored) { }
            }
        } catch (Exception ignored) { }
        return sent;
    }
}
