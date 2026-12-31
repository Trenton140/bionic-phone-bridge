package app.bionicphone;

import android.util.Base64;
import android.util.Log;
import java.io.*;
import java.math.BigInteger;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.*;
import javax.crypto.spec.*;
import javax.net.ssl.*;
import org.json.*;

/** End-to-end encrypted blind relay client and local loopback HTTP proxy for WebView. */
final class Relay {
    static final int MUX_REQ_HEAD = 1, MUX_REQ_BODY = 2, MUX_REQ_END = 3;
    static final int MUX_RES_HEAD = 4, MUX_RES_BODY = 5, MUX_RES_END = 6;
    static final int MUX_RST = 7, MUX_PING = 8, MUX_PONG = 9;
    private static final byte[] DIR_P2C = {'P', '2', 'C', 0};
    private static final byte[] DIR_C2P = {'C', '2', 'P', 0};

    private static final Map<String, Tunnel> TUNNELS = new ConcurrentHashMap<>();
    private static volatile ServerSocket proxyServer;
    private static volatile int proxyPort;
    private static volatile Thread proxyThread;

    static final class Response implements Closeable {
        final int status;
        final Map<String, String> headers;
        final InputStream body;
        private final Runnable onClose;
        Response(int status, Map<String, String> headers, InputStream body, Runnable onClose) {
            this.status = status; this.headers = headers; this.body = body; this.onClose = onClose;
        }
        String header(String name) { return headers.get(name.toLowerCase(Locale.ROOT)); }
        long contentLength() {
            String v = header("content-length");
            if (v == null) return -1;
            try { return Long.parseLong(v.trim()); } catch (NumberFormatException e) { return -1; }
        }
        @Override public void close() { onClose.run(); }
    }

    static String normalize(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";
        try {
            URI u = new URI(s);
            String sch = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
            String host = u.getHost();
            if (host == null || u.getUserInfo() != null || u.getRawQuery() != null || u.getRawFragment() != null) return null;
            boolean local = "127.0.0.1".equals(host) || "localhost".equals(host);
            if ("https".equals(sch)) sch = "wss";
            else if ("http".equals(sch) && local) sch = "ws";
            else if (!"wss".equals(sch) && !("ws".equals(sch) && local)) return null;
            int port = u.getPort();
            String path = u.getRawPath() == null ? "" : u.getRawPath().replaceAll("/+$", "");
            return sch + "://" + (host.indexOf(':') >= 0 ? "[" + host + "]" : host) + (port > 0 ? ":" + port : "") + path;
        } catch (URISyntaxException e) { return null; }
    }

    static Response request(Pcs.One pc, String method, String path, Map<String, String> headers, byte[] body) throws Exception {
        if (pc == null || pc.relay == null || pc.relay.isEmpty() || pc.token == null || pc.token.isEmpty()) throw new Pc.Unpaired();
        try {
            return requestVia(pc, pc.relay, pc.mailbox, method, path, headers, body);
        } catch (Pc.Unpaired e) {
            throw e;
        } catch (Exception e) {
            // B1 change-over: the current relay didn't answer. If we had moved off a previous address (onto the new
            // relay) and the PC was rolled back to 4.8, it answers only the old relay at the old v1 mailbox. Fall back
            // to it so a rollback can't strand us. A PC's own 401 still unpairs; a relay that just won't answer does not.
            if (pc.relayPrev != null && !pc.relayPrev.isEmpty() && !pc.relayPrev.equals(pc.relay)) {
                return requestVia(pc, pc.relayPrev, "", method, path, headers, body);
            }
            throw e;
        }
    }

    private static Response requestVia(Pcs.One pc, String relayUrl, String mailbox, String method, String path, Map<String, String> headers, byte[] body) throws Exception {
        for (int attempt = 0; attempt < 2; attempt++) {
            String key = pc.id + "|" + relayUrl;
            Tunnel cached = TUNNELS.get(key);
            boolean reused = cached != null && cached.isAlive();
            Tunnel t = tunnelFor(pc.id, pc.token, relayUrl, mailbox);
            try {
                InputStream in = body == null ? null : new ByteArrayInputStream(body);
                return t.request(method, path, headers, in, body == null ? 0 : body.length);
            } catch (Pc.Unpaired e) {
                throw e;
            } catch (Exception e) {
                TUNNELS.remove(key, t);
                t.close();
                if (!reused || attempt == 1) throw e;
            }
        }
        throw new IOException("relay failed");
    }

    static Response request(Pcs.One pc, String method, String path, Map<String, String> headers, InputStream body, long bodyLen) throws Exception {
        if (pc == null || pc.relay == null || pc.relay.isEmpty() || pc.token == null || pc.token.isEmpty()) throw new Pc.Unpaired();
        if (body == null || bodyLen == 0) return request(pc, method, path, headers, (byte[]) null);
        // Buffer small/medium request bodies (e.g. JSON API POSTs <= 1 MB) so a stale socket can transparently reconnect and retry once.
        if (bodyLen > 0 && bodyLen <= 1024 * 1024) {
            byte[] buf = new byte[(int) bodyLen];
            readFully(body, buf);
            return request(pc, method, path, headers, buf);
        }
        Tunnel t = tunnel(pc);
        try {
            return t.request(method, path, headers, body, bodyLen);
        } catch (Pc.Unpaired e) {
            throw e;
        } catch (Exception e) {
            TUNNELS.remove(pc.id + "|" + pc.relay, t);
            t.close();
            throw e;
        }
    }

    private static Tunnel tunnel(Pcs.One pc) throws Exception {
        return tunnelFor(pc.id, pc.token, pc.relay, pc.mailbox);
    }

    private static Tunnel tunnelFor(String pcId, String token, String relayUrl, String mailbox) throws Exception {
        String key = pcId + "|" + relayUrl;
        Tunnel existing = TUNNELS.get(key);
        if (existing != null && existing.isAlive()) return existing;
        synchronized (TUNNELS) {
            existing = TUNNELS.get(key);
            if (existing != null && existing.isAlive()) return existing;
            Tunnel created = new Tunnel(pcId, token, relayUrl, mailbox);
            TUNNELS.put(key, created);
            try { created.connect(); }
            catch (Exception e) { TUNNELS.remove(key, created); created.close(); throw e; }
            return created;
        }
    }

    static void resetTunnels() {
        for (Tunnel t : TUNNELS.values()) t.close();
        TUNNELS.clear();
    }

    static void closeAll() {
        stopProxy();
        resetTunnels();
    }

    // ---- crypto helpers ----
    private static String sha256Hex(String s) throws GeneralSecurityException {
        return hex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
    }
    private static String hmacHex(String key, String data) throws GeneralSecurityException {
        Mac m = Mac.getInstance("HmacSHA256");
        m.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return hex(m.doFinal(data.getBytes(StandardCharsets.UTF_8)));
    }
    private static byte[] hkdfSha256(byte[] ikm, byte[] salt, byte[] info, int len) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        byte[] okm = new byte[len];
        byte[] prev = new byte[0];
        int pos = 0;
        for (int i = 1; pos < len; i++) {
            mac.init(new SecretKeySpec(prk, "HmacSHA256"));
            mac.update(prev);
            mac.update(info);
            mac.update((byte) i);
            prev = mac.doFinal();
            int n = Math.min(prev.length, len - pos);
            System.arraycopy(prev, 0, okm, pos, n);
            pos += n;
        }
        return okm;
    }
    private static byte[] toFixed32(BigInteger v) {
        byte[] raw = v.toByteArray();
        byte[] out = new byte[32];
        if (raw.length == 32) return raw;
        if (raw.length > 32) System.arraycopy(raw, raw.length - 32, out, 0, 32);
        else System.arraycopy(raw, 0, out, 32 - raw.length, raw.length);
        return out;
    }
    private static byte[] encodePoint(ECPublicKey pub) {
        byte[] x = toFixed32(pub.getW().getAffineX());
        byte[] y = toFixed32(pub.getW().getAffineY());
        byte[] out = new byte[65];
        out[0] = 0x04;
        System.arraycopy(x, 0, out, 1, 32);
        System.arraycopy(y, 0, out, 33, 32);
        return out;
    }
    private static PublicKey decodePoint(byte[] pt, ECParameterSpec spec) throws GeneralSecurityException {
        if (pt.length != 65 || pt[0] != 0x04) throw new GeneralSecurityException("bad ec point");
        BigInteger x = new BigInteger(1, Arrays.copyOfRange(pt, 1, 33));
        BigInteger y = new BigInteger(1, Arrays.copyOfRange(pt, 33, 65));
        return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(x, y), spec));
    }
    private static String hex(byte[] b) {
        char[] out = new char[b.length * 2];
        final char[] d = "0123456789abcdef".toCharArray();
        for (int i = 0; i < b.length; i++) { out[i * 2] = d[(b[i] >> 4) & 15]; out[i * 2 + 1] = d[b[i] & 15]; }
        return new String(out);
    }
    private static byte[] unhex(String s) {
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return b;
    }
    private static byte[] iv(byte[] dir, long seq) {
        byte[] out = new byte[12];
        System.arraycopy(dir, 0, out, 0, 4);
        for (int i = 0; i < 8; i++) out[11 - i] = (byte) (seq >>> (i * 8));
        return out;
    }
    private static byte[] mux(int type, int streamId, byte[] payload) {
        int plen = payload == null ? 0 : payload.length;
        byte[] out = new byte[5 + plen];
        out[0] = (byte) type;
        out[1] = (byte) (streamId >>> 24);
        out[2] = (byte) (streamId >>> 16);
        out[3] = (byte) (streamId >>> 8);
        out[4] = (byte) streamId;
        if (plen > 0) System.arraycopy(payload, 0, out, 5, plen);
        return out;
    }

    // ---- persistent E2EE WebSocket tunnel ----
    private static final class Tunnel {
        private final String pcId, token, relayUrl, mailbox;
        private final AtomicInteger nextStream = new AtomicInteger(1);
        private final Map<Integer, StreamState> streams = new ConcurrentHashMap<>();
        private final Object sendLock = new Object();
        private volatile boolean alive, ready, closed; // C6: `ready` is set only once the AES keys exist, so a half-connected tunnel is never handed out as usable
        private Socket socket;
        private OutputStream rawOut;
        private SecretKeySpec sendKey, recvKey;
        private long sendSeq, recvSeq;
        private CountDownLatch welcomeLatch = new CountDownLatch(1);
        private volatile String welcomeText;
        private volatile int closeCode;

        Tunnel(String pcId, String token, String relayUrl, String mailbox) { this.pcId = pcId; this.token = token; this.relayUrl = relayUrl; this.mailbox = mailbox; }
        boolean isAlive() { return alive && ready && !closed; }

        void connect() throws Exception {
            String tokenHash = sha256Hex(token);
            // B1: use the mailbox the PC told us over /api/ping. With none (a 4.8 PC, or before the first ping, or after a
            // rollback), fall back to the old fingerprint-derived mailbox so we can still reach it at the old address.
            String mb = (mailbox != null && !mailbox.isEmpty()) ? mailbox : sha256Hex("bionic-mailbox-v1|" + pcId);
            String relayKey = hmacHex(tokenHash, "bionic-relay-auth-v1|" + pcId);
            URI uri = new URI(relayUrl + "/v1/phone/" + mb);
            boolean tls = "wss".equalsIgnoreCase(uri.getScheme());
            String host = uri.getHost();
            int port = uri.getPort() > 0 ? uri.getPort() : (tls ? 443 : 80);
            Socket s;
            if (tls) {
                SSLSocket ssl = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
                ssl.connect(new InetSocketAddress(host, port), 8000);
                ssl.setSoTimeout(20000);
                ssl.startHandshake();
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.getSession())) {
                    ssl.close();
                    throw new SSLPeerUnverifiedException("relay hostname mismatch");
                }
                s = ssl;
            } else {
                s = new Socket();
                s.connect(new InetSocketAddress(host, port), 8000);
                s.setSoTimeout(20000);
            }
            socket = s;
            rawOut = new BufferedOutputStream(s.getOutputStream());
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());

            byte[] nonceBytes = new byte[16];
            new SecureRandom().nextBytes(nonceBytes);
            String wsKey = Base64.encodeToString(nonceBytes, Base64.NO_WRAP);
            String reqPath = uri.getRawPath();
            String hostHdr = (host.indexOf(':') >= 0 ? "[" + host + "]" : host) + ((tls && port == 443) || (!tls && port == 80) ? "" : ":" + port);
            String req = "GET " + reqPath + " HTTP/1.1\r\n" +
                    "Host: " + hostHdr + "\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: " + wsKey + "\r\n" +
                    "Sec-WebSocket-Version: 13\r\n\r\n";
            rawOut.write(req.getBytes(StandardCharsets.US_ASCII));
            rawOut.flush();
            String statusLine = readLine(in);
            if (statusLine == null || !statusLine.contains(" 101 ")) throw new IOException("relay rejected upgrade");
            String accept = null;
            for (String line; (line = readLine(in)) != null && !line.isEmpty(); ) {
                int colon = line.indexOf(':');
                if (colon > 0 && "sec-websocket-accept".equalsIgnoreCase(line.substring(0, colon).trim())) {
                    accept = line.substring(colon + 1).trim();
                }
            }
            String expect = Base64.encodeToString(MessageDigest.getInstance("SHA-1").digest((wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)), Base64.NO_WRAP);
            if (!expect.equals(accept)) throw new IOException("bad relay handshake");

            s.setSoTimeout(0);
            alive = true;
            new Thread(() -> readLoop(in), "relay-read").start();

            // Authenticate to relay edge
            sendWs(0x1, new JSONObject().put("t", "auth").put("key", relayKey).toString().getBytes(StandardCharsets.UTF_8));

            // Ephemeral P-256 ECDH handshake with PC
            KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
            kpg.initialize(new ECGenParameterSpec("secp256r1"));
            KeyPair kp = kpg.generateKeyPair();
            ECPublicKey myPub = (ECPublicKey) kp.getPublic();
            byte[] pubP = encodePoint(myPub);
            byte[] nonceP = new byte[16];
            new SecureRandom().nextBytes(nonceP);
            String noncePHex = hex(nonceP);
            String auth = hmacHex(tokenHash, "p2c|" + pcId + "|" + hex(pubP) + "|" + noncePHex);
            sendWs(0x1, new JSONObject().put("t", "hello").put("pub", Base64.encodeToString(pubP, Base64.NO_WRAP)).put("nonce", noncePHex).put("auth", auth).toString().getBytes(StandardCharsets.UTF_8));

            if (!welcomeLatch.await(10, TimeUnit.SECONDS)) {
                // B1: a 4403 from the relay edge means the relay refused this connection (wrong/stale mailbox, a
                // change-over in progress, revoked at the relay). It is transient, not proof the PC dropped us: only
                // the PC's own 401 response unpairs. So retry rather than tell the user to pair again.
                if (closeCode == 4403) throw new IOException("relay refused");
                throw new IOException("relay timeout");
            }
            String wRaw = welcomeText;
            if (wRaw == null) {
                if (closeCode == 4403) throw new IOException("relay refused");
                throw new IOException("relay closed");
            }
            JSONObject w = new JSONObject(wRaw);
            byte[] pubC = Base64.decode(w.getString("pub"), Base64.NO_WRAP);
            String nonceCHex = w.getString("nonce");
            String wAuth = w.getString("auth");
            String expectAuth = hmacHex(tokenHash, "c2p|" + pcId + "|" + hex(pubP) + "|" + hex(pubC) + "|" + noncePHex + "|" + nonceCHex);
            if (!MessageDigest.isEqual(expectAuth.getBytes(StandardCharsets.UTF_8), wAuth.getBytes(StandardCharsets.UTF_8))) {
                throw new IOException("bad pc auth");
            }
            PublicKey pcKey = decodePoint(pubC, myPub.getParams());
            KeyAgreement ka = KeyAgreement.getInstance("ECDH");
            ka.init(kp.getPrivate());
            ka.doPhase(pcKey, true);
            byte[] shared = ka.generateSecret();
            byte[] th = tokenHash.getBytes(StandardCharsets.UTF_8);
            byte[] ikm = new byte[shared.length + th.length];
            System.arraycopy(shared, 0, ikm, 0, shared.length);
            System.arraycopy(th, 0, ikm, shared.length, th.length);
            byte[] nonceC = unhex(nonceCHex);
            byte[] salt = new byte[nonceP.length + nonceC.length];
            System.arraycopy(nonceP, 0, salt, 0, nonceP.length);
            System.arraycopy(nonceC, 0, salt, nonceP.length, nonceC.length);
            byte[] okm = hkdfSha256(ikm, salt, ("bionic-phone-e2ee-v1|" + pcId).getBytes(StandardCharsets.UTF_8), 64);
            sendKey = new SecretKeySpec(Arrays.copyOfRange(okm, 0, 32), "AES");
            recvKey = new SecretKeySpec(Arrays.copyOfRange(okm, 32, 64), "AES");
            ready = true; // C6: keys are set, so the tunnel may now be reused by other requests
        }

        private void readLoop(BufferedInputStream in) {
            try {
                int fragOp = 0;
                ByteArrayOutputStream frag = new ByteArrayOutputStream();
                while (!closed) {
                    int b0 = in.read();
                    int b1 = in.read();
                    if (b0 < 0 || b1 < 0) break;
                    boolean fin = (b0 & 0x80) != 0;
                    int op = b0 & 0x0f;
                    boolean masked = (b1 & 0x80) != 0;
                    long len = b1 & 0x7f;
                    if (len == 126) len = (in.read() << 8) | in.read();
                    else if (len == 127) {
                        len = 0;
                        for (int i = 0; i < 8; i++) len = (len << 8) | in.read();
                    }
                    if (len < 0 || len > 4 * 1024 * 1024) break;
                    byte[] mask = null;
                    if (masked) { mask = new byte[4]; readFully(in, mask); }
                    byte[] data = new byte[(int) len];
                    readFully(in, data);
                    if (masked) for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];

                    if (op == 0x8) {
                        if (data.length >= 2) closeCode = ((data[0] & 255) << 8) | (data[1] & 255);
                        break;
                    }
                    if (op == 0x9) { sendWs(0xA, data); continue; }
                    if (op == 0xA) continue;
                    if (op == 0x0) {
                        frag.write(data);
                        if (fin) { handleFrame(fragOp, frag.toByteArray()); frag.reset(); fragOp = 0; }
                    } else if (!fin) {
                        fragOp = op; frag.reset(); frag.write(data);
                    } else {
                        handleFrame(op, data);
                    }
                }
            } catch (Exception ignored) {
            } finally {
                close();
            }
        }

        private void handleFrame(int op, byte[] data) throws Exception {
            if (op == 0x1) {
                welcomeText = new String(data, StandardCharsets.UTF_8);
                welcomeLatch.countDown();
                return;
            }
            if (op != 0x2 || recvKey == null) return;
            byte[] plain = decrypt(data);
            if (plain.length < 5) return;
            int type = plain[0] & 255;
            int sid = ((plain[1] & 255) << 24) | ((plain[2] & 255) << 16) | ((plain[3] & 255) << 8) | (plain[4] & 255);
            byte[] payload = Arrays.copyOfRange(plain, 5, plain.length);
            if (type == MUX_PING) { sendEncrypted(MUX_PONG, sid, payload); return; }
            if (type == MUX_PONG) return;
            StreamState st = streams.get(sid);
            if (st == null) return;
            if (type == MUX_RES_HEAD) st.onHead(new String(payload, StandardCharsets.UTF_8));
            else if (type == MUX_RES_BODY) st.onBody(payload);
            else if (type == MUX_RES_END) { streams.remove(sid); st.onEnd(); }
            else if (type == MUX_RST) { streams.remove(sid); st.onFail(new IOException("reset")); }
        }

        private void sendWs(int opcode, byte[] data) throws IOException {
            synchronized (sendLock) {
                if (closed || rawOut == null) throw new IOException("closed");
                rawOut.write(0x80 | (opcode & 0x0f));
                if (data.length < 126) rawOut.write(0x80 | data.length);
                else if (data.length < 65536) { rawOut.write(0x80 | 126); rawOut.write((data.length >>> 8) & 255); rawOut.write(data.length & 255); }
                else {
                    rawOut.write(0x80 | 127);
                    long l = data.length;
                    for (int i = 7; i >= 0; i--) rawOut.write((int) (l >>> (i * 8)) & 255);
                }
                byte[] mask = new byte[4];
                new SecureRandom().nextBytes(mask);
                rawOut.write(mask);
                byte[] masked = new byte[data.length];
                for (int i = 0; i < data.length; i++) masked[i] = (byte) (data[i] ^ mask[i & 3]);
                rawOut.write(masked);
                rawOut.flush();
            }
        }

        private void sendEncrypted(int type, int sid, byte[] payload) throws Exception {
            synchronized (sendLock) {
                byte[] plain = mux(type, sid, payload);
                long seq = ++sendSeq;
                byte[] aad = new byte[]{(byte) (seq >>> 24), (byte) (seq >>> 16), (byte) (seq >>> 8), (byte) seq};
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, sendKey, new GCMParameterSpec(128, iv(DIR_P2C, seq)));
                c.updateAAD(aad);
                byte[] enc = c.doFinal(plain);
                byte[] frame = new byte[4 + enc.length];
                System.arraycopy(aad, 0, frame, 0, 4);
                System.arraycopy(enc, 0, frame, 4, enc.length);
                sendWs(0x2, frame);
            }
        }

        private byte[] decrypt(byte[] frame) throws Exception {
            if (frame.length < 20) throw new GeneralSecurityException("short frame");
            long seq = ((frame[0] & 255L) << 24) | ((frame[1] & 255L) << 16) | ((frame[2] & 255L) << 8) | (frame[3] & 255L);
            if (seq != recvSeq + 1) throw new GeneralSecurityException("bad seq");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, recvKey, new GCMParameterSpec(128, iv(DIR_C2P, seq)));
            c.updateAAD(frame, 0, 4);
            byte[] plain = c.doFinal(frame, 4, frame.length - 4);
            recvSeq = seq;
            return plain;
        }

        Response request(String method, String path, Map<String, String> headers, InputStream body, long bodyLen) throws Exception {
            int sid = nextStream.getAndIncrement();
            StreamState st = new StreamState();
            streams.put(sid, st);
            JSONObject h = new JSONObject();
            h.put("cookie", "bp=" + token);
            if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) {
                String k = e.getKey().toLowerCase(Locale.ROOT);
                if (!"cookie".equals(k) && !"host".equals(k) && !"connection".equals(k) && !"transfer-encoding".equals(k) && !"x-bionic-proxy".equals(k)) h.put(k, e.getValue());
            }
            JSONObject meta = new JSONObject().put("method", method).put("path", path).put("headers", h);
            sendEncrypted(MUX_REQ_HEAD, sid, meta.toString().getBytes(StandardCharsets.UTF_8));
            if (body != null && bodyLen != 0) {
                byte[] buf = new byte[32768];
                long left = bodyLen;
                while (bodyLen < 0 || left > 0) {
                    int want = bodyLen < 0 ? buf.length : (int) Math.min(buf.length, left);
                    int n = body.read(buf, 0, want);
                    if (n <= 0) break;
                    sendEncrypted(MUX_REQ_BODY, sid, Arrays.copyOf(buf, n));
                    if (bodyLen > 0) left -= n;
                }
            }
            sendEncrypted(MUX_REQ_END, sid, null);
            if (!st.headLatch.await(30, TimeUnit.SECONDS)) {
                streams.remove(sid);
                try { sendEncrypted(MUX_RST, sid, null); } catch (Exception ignored) { }
                throw new IOException("relay timeout");
            }
            if (st.error != null) throw st.error;
            Runnable closer = () -> {
                if (streams.remove(sid) != null) try { sendEncrypted(MUX_RST, sid, null); } catch (Exception ignored) { }
                st.onEnd();
            };
            return new Response(st.status, st.headers, st.stream, closer);
        }

        void close() {
            closed = true;
            alive = false;
            welcomeLatch.countDown();
            try { if (socket != null) socket.close(); } catch (IOException ignored) { }
            for (StreamState st : streams.values()) st.onFail(new IOException("closed"));
            streams.clear();
        }
    }

    private static final class StreamState {
        final CountDownLatch headLatch = new CountDownLatch(1);
        final BlockingQueue<byte[]> queue = new LinkedBlockingQueue<>();
        private static final byte[] EOF = new byte[0];
        volatile int status = 502;
        volatile Map<String, String> headers = new HashMap<>();
        volatile IOException error;
        final InputStream stream = new InputStream() {
            private byte[] cur;
            private int pos;
            @Override public int read() throws IOException {
                byte[] one = new byte[1];
                int n = read(one, 0, 1);
                return n < 0 ? -1 : (one[0] & 255);
            }
            @Override public int read(byte[] b, int off, int len) throws IOException {
                while (cur == null || pos >= cur.length) {
                    if (cur == EOF) { if (error != null) throw error; return -1; }
                    try { cur = queue.take(); pos = 0; }
                    catch (InterruptedException e) { throw new IOException("interrupted"); }
                    if (cur == EOF) { if (error != null) throw error; return -1; }
                }
                int n = Math.min(len, cur.length - pos);
                System.arraycopy(cur, pos, b, off, n);
                pos += n;
                return n;
            }
        };
        void onHead(String json) {
            try {
                JSONObject o = new JSONObject(json);
                status = o.getInt("status");
                Map<String, String> m = new HashMap<>();
                JSONObject h = o.optJSONObject("headers");
                if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                    String k = it.next();
                    m.put(k.toLowerCase(Locale.ROOT), h.optString(k, ""));
                }
                headers = m;
            } catch (JSONException e) {
                error = new IOException("bad response head");
            } finally {
                headLatch.countDown();
            }
        }
        void onBody(byte[] b) { if (b.length > 0) queue.add(b); }
        void onEnd() { queue.add(EOF); headLatch.countDown(); }
        void onFail(IOException e) { error = e; queue.add(EOF); headLatch.countDown(); }
    }

    // ---- local 127.0.0.1 loopback proxy for WebView ----
    static synchronized int startProxy(Pcs.One pc, String proxyCookie) throws IOException {
        stopProxy();
        ServerSocket ss = new ServerSocket(0, 24, InetAddress.getByName("127.0.0.1"));
        proxyServer = ss;
        proxyPort = ss.getLocalPort();
        proxyThread = new Thread(() -> {
            while (!ss.isClosed()) {
                try {
                    Socket client = ss.accept();
                    new Thread(() -> handleProxy(client, pc, proxyCookie), "relay-proxy").start();
                } catch (IOException ignored) { }
            }
        }, "relay-accept");
        proxyThread.start();
        return proxyPort;
    }

    static synchronized void stopProxy() {
        ServerSocket ss = proxyServer;
        proxyServer = null;
        proxyPort = 0;
        if (ss != null) try { ss.close(); } catch (IOException ignored) { }
    }

    private static void handleProxy(Socket client, Pcs.One pc, String proxyCookie) {
        String reqPath = "";
        boolean wroteHead = false;
        try (Socket s = client; BufferedInputStream in = new BufferedInputStream(s.getInputStream()); OutputStream out = new BufferedOutputStream(s.getOutputStream())) {
            s.setSoTimeout(30000);
            String line = readLine(in);
            if (line == null || line.isEmpty()) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            String method = parts[0], path = parts[1];
            // C7: log the path without its query string, so a proxy key passed as ?_bp=... never lands in the log.
            reqPath = path.indexOf('?') >= 0 ? path.substring(0, path.indexOf('?')) : path;
            Map<String, String> headers = new HashMap<>();
            long contentLen = 0;
            boolean reqChunked = false;
            String cookie = "";
            String proxyHdr = "";
            for (String h; (h = readLine(in)) != null && !h.isEmpty(); ) {
                int c = h.indexOf(':');
                if (c <= 0) continue;
                String k = h.substring(0, c).trim().toLowerCase(Locale.ROOT);
                String v = h.substring(c + 1).trim();
                headers.put(k, v);
                if ("content-length".equals(k)) try { contentLen = Long.parseLong(v); } catch (NumberFormatException ignored) { }
                if ("transfer-encoding".equals(k) && v.toLowerCase(Locale.ROOT).contains("chunked")) reqChunked = true;
                if ("cookie".equals(k)) cookie = cookie.isEmpty() ? v : cookie + "; " + v;
                if ("x-bionic-proxy".equals(k)) proxyHdr = v;
            }
            String[] stripped = stripProxyParam(path, proxyCookie);
            boolean authed = cookie.contains("bproxy=" + proxyCookie) || proxyCookie.equals(proxyHdr) || stripped != null;
            if (stripped != null) path = stripped[0];
            if (!authed) {
                byte[] b = "{\"error\":\"forbidden\"}".getBytes(StandardCharsets.UTF_8);
                out.write(("HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                out.write(b); out.flush();
                return;
            }
            byte[] chunkedBody = null;
            if (reqChunked) {
                chunkedBody = readChunked(in, 32 * 1024 * 1024);
                headers.put("content-length", String.valueOf(chunkedBody.length));
                contentLen = chunkedBody.length;
            }
            try (Response r = chunkedBody != null
                    ? request(pc, method, path, headers, chunkedBody)
                    : request(pc, method, path, headers, contentLen > 0 ? in : null, contentLen)) {
                StringBuilder sb = new StringBuilder();
                sb.append("HTTP/1.1 ").append(r.status).append(" OK\r\n");
                boolean chunked = r.contentLength() < 0 && !"HEAD".equals(method);
                for (Map.Entry<String, String> e : r.headers.entrySet()) {
                    String k = e.getKey();
                    if ("connection".equals(k) || "transfer-encoding".equals(k)) continue;
                    sb.append(k).append(": ").append(e.getValue()).append("\r\n");
                }
                if (chunked) sb.append("Transfer-Encoding: chunked\r\n");
                sb.append("Connection: close\r\n\r\n");
                out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
                out.flush();
                wroteHead = true;
                if (!"HEAD".equals(method)) {
                    byte[] buf = new byte[16384];
                    for (int n; (n = r.body.read(buf)) > 0; ) {
                        if (chunked) {
                            out.write((Integer.toHexString(n) + "\r\n").getBytes(StandardCharsets.US_ASCII));
                            out.write(buf, 0, n);
                            out.write("\r\n".getBytes(StandardCharsets.US_ASCII));
                        } else {
                            out.write(buf, 0, n);
                        }
                        out.flush();
                    }
                    if (chunked) { out.write("0\r\n\r\n".getBytes(StandardCharsets.US_ASCII)); out.flush(); }
                }
            } catch (Exception e) {
                Log.w("BionicPhone", "relay proxy " + reqPath + ": " + e);
                if (!wroteHead) {
                    int code = e instanceof Pc.Unpaired ? 401 : 502;
                    byte[] b = (e instanceof Pc.Unpaired ? "{\"error\":\"not paired\"}" : "{\"error\":\"relay\"}").getBytes(StandardCharsets.UTF_8);
                    try {
                        out.write(("HTTP/1.1 " + code + " Error\r\nContent-Type: application/json\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                        out.write(b); out.flush();
                    } catch (IOException ignored) { }
                }
            }
        } catch (Exception e) {
            Log.w("BionicPhone", "relay proxy io " + reqPath + ": " + e);
        }
    }

    /** If path carries _bp=<proxyCookie>, returns { cleanPath }, else null. */
    private static String[] stripProxyParam(String path, String secret) {
        int q = path.indexOf('?');
        if (q < 0) return null;
        String base = path.substring(0, q);
        String query = path.substring(q + 1);
        String[] parts = query.split("&");
        StringBuilder keep = new StringBuilder();
        boolean matched = false;
        for (String part : parts) {
            if (part.equals("_bp=" + secret)) { matched = true; continue; }
            if (keep.length() > 0) keep.append('&');
            keep.append(part);
        }
        if (!matched) return null;
        return new String[]{keep.length() == 0 ? base : base + "?" + keep};
    }

    private static byte[] readChunked(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (;;) {
            String szLine = readLine(in);
            if (szLine == null) throw new EOFException("chunked eof");
            int semi = szLine.indexOf(';');
            int len = Integer.parseInt((semi >= 0 ? szLine.substring(0, semi) : szLine).trim(), 16);
            if (len == 0) {
                for (String t; (t = readLine(in)) != null && !t.isEmpty(); ) { /* skip trailers */ }
                return out.toByteArray();
            }
            if (len < 0 || out.size() + len > maxBytes) throw new IOException("chunked too big");
            byte[] buf = new byte[len];
            readFully(in, buf);
            out.write(buf);
            readLine(in); // trailing CRLF
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        boolean gotAny = false;
        for (int c; (c = in.read()) >= 0; ) {
            gotAny = true;
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 8192) throw new IOException("line too long");
        }
        return !gotAny ? null : b.toString("US-ASCII");
    }
    private static void readFully(InputStream in, byte[] dst) throws IOException {
        int off = 0;
        while (off < dst.length) {
            int n = in.read(dst, off, dst.length - off);
            if (n < 0) throw new EOFException();
            off += n;
        }
    }
}
