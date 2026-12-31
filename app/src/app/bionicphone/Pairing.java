package app.bionicphone;

import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.crypto.*;
import javax.crypto.spec.*;
import javax.net.ssl.*;
import org.json.JSONObject;

/** Pairs with the PC. Both sides prove they know the code for the exact certificate in use, so nobody in between can pose as the PC. */
final class Pairing {
    static final class Result { String token, fingerprint; }
    static final class Problem extends Exception { Problem(String m) { super(m); } }

    static Result pair(String host, String code, String phone, int port) throws Exception {
        String[] seen = new String[1];
        SSLContext tls = SSLContext.getInstance("TLS");
        // The certificate is recorded here and verified below, before anything secret is sent.
        tls.init(null, new TrustManager[]{new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] c, String a) throws CertificateException { throw new CertificateException("client certs not supported"); }
            public void checkServerTrusted(X509Certificate[] c, String a) throws CertificateException {
                try {
                    String f = fingerprint(c[0]);
                    if (seen[0] != null && !seen[0].equals(f)) throw new CertificateException("certificate changed");
                    seen[0] = f;
                } catch (GeneralSecurityException e) { throw new CertificateException(e); }
            }
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }}, null);

        byte[] n = new byte[16];
        new SecureRandom().nextBytes(n);
        String nonce = hex(n);
        JSONObject start = post(tls, host, "/pair/start", new JSONObject().put("nonce", nonce), port);
        byte[] key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                .generateSecret(new PBEKeySpec(code.toCharArray(), unhex(start.getString("salt")), 200000, 256)).getEncoded();
        if (!MessageDigest.isEqual(mac(key, "pc|" + seen[0] + "|" + nonce).getBytes(), start.getString("proof").getBytes()))
            throw new Problem("That code doesn't match. Check it and try again.");
        JSONObject done = post(tls, host, "/pair/finish", new JSONObject().put("nonce", nonce).put("proof", mac(key, "phone|" + seen[0] + "|" + nonce)).put("name", phone), port);
        Result r = new Result();
        r.token = done.getString("token");
        r.fingerprint = seen[0];
        return r;
    }

    private static JSONObject post(SSLContext tls, String host, String path, JSONObject body, int port) throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL("https://" + (host.indexOf(':') >= 0 ? "[" + host + "]" : host) + ":" + port + path).openConnection();
        try {
            c.setSSLSocketFactory(tls.getSocketFactory());
            c.setHostnameVerifier((h, s) -> true); // identity comes from the certificate check, not the address
            c.setConnectTimeout(4000); // a QR code can hold several addresses
            c.setReadTimeout(10000);
            c.setInstanceFollowRedirects(false);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            try (OutputStream o = c.getOutputStream()) { o.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
            int status = c.getResponseCode();
            if (status == 403) throw new Problem("Pairing is closed. Get a new code on your PC.");
            if (status != 200) throw new Problem("Your PC sent an unexpected answer.");
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            try (InputStream i = c.getInputStream()) {
                byte[] buf = new byte[4096];
                for (int k; (k = i.read(buf)) > 0 && b.size() < 65536; ) b.write(buf, 0, k);
            }
            return new JSONObject(b.toString("UTF-8"));
        } finally { c.disconnect(); }
    }

    static String fingerprint(X509Certificate c) throws GeneralSecurityException {
        return hex(MessageDigest.getInstance("SHA-256").digest(c.getEncoded()));
    }
    private static String mac(byte[] key, String s) throws GeneralSecurityException {
        Mac m = Mac.getInstance("HmacSHA256");
        m.init(new SecretKeySpec(key, "HmacSHA256"));
        return hex(m.doFinal(s.getBytes(StandardCharsets.UTF_8)));
    }
    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
        return s.toString();
    }
    private static byte[] unhex(String s) throws Problem {
        if (s == null || s.isEmpty() || (s.length() & 1) != 0 || !s.matches("[0-9a-fA-F]+")) throw new Problem("Your PC sent an unexpected answer.");
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return b;
    }
}
