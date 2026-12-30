package app.bionicphone;

import android.content.SharedPreferences;
import android.security.keystore.*;
import android.util.Base64;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

/** Google's Gemini, straight from the phone. Only with a key you typed in yourself, kept encrypted on this phone. */
final class Gemini {
    static final class Trouble extends IOException { Trouble(String why) { super(why); } }
    interface Piece { boolean take(byte[] sound, String text) throws IOException; } // gives false to stop
    private static final Map<String, HttpURLConnection> GOING = new ConcurrentHashMap<>();
    private static final Set<String> STOPPED = Collections.synchronizedSet(new HashSet<>());

    // ---- the key ----
    private static SecretKey lock() throws Exception {
        KeyStore k = KeyStore.getInstance("AndroidKeyStore"); k.load(null);
        if (k.getKey("gemini", null) == null) {
            KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            g.init(new KeyGenParameterSpec.Builder("gemini", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            g.generateKey();
        }
        return (SecretKey) k.getKey("gemini", null);
    }
    static boolean has(SharedPreferences p) { return p.contains("gemini"); }
    static boolean keep(SharedPreferences p, String key) {
        if (key == null || key.isEmpty()) { p.edit().remove("gemini").apply(); return true; }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, lock());
            p.edit().putString("gemini", Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + "." + Base64.encodeToString(c.doFinal(key.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP)).apply();
            return true;
        } catch (Exception e) { return false; }
    }
    private static String key(SharedPreferences p) throws Trouble {
        try {
            String[] s = p.getString("gemini", "").split("\\.");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, lock(), new GCMParameterSpec(128, Base64.decode(s[0], Base64.NO_WRAP)));
            return new String(c.doFinal(Base64.decode(s[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (Exception e) { throw new Trouble("nokey"); }
    }

    // ---- asking ----
    static void stop(String id) { STOPPED.add(id); HttpURLConnection c = GOING.get(id); if (c != null) new Thread(c::disconnect).start(); }
    private static JSONObject step(String type, JSONObject content) throws JSONException { return new JSONObject().put("type", type).put("content", new JSONArray().put(content)); }
    /** list: [{ who: "you" | "qwen", text }]. */
    static void chat(SharedPreferences p, String id, JSONArray list, boolean spoken, Piece each) throws IOException, JSONException {
        JSONArray in = new JSONArray();
        for (int i = 0; i < list.length(); i++) { JSONObject m = list.getJSONObject(i); in.put(step("you".equals(m.getString("who")) ? "user_input" : "model_output", new JSONObject().put("type", "text").put("text", m.getString("text")))); }
        send(p, id, new JSONObject().put("model", "gemini-3.5-flash-lite").put("input", in).put("system_instruction", spoken
            ? "You are having a spoken conversation. Answer the way a person talks: usually one to three short sentences, in the language of the other person. Never use lists, markdown or emoji, because your words are read aloud."
            : "You are a helpful assistant in a chat app on a phone. Keep answers clear and to the point."), each);
    }
    /** Sound: 16-bit samples, 24,000 a second. */
    static void speak(SharedPreferences p, String id, String text, String voice, Piece each) throws IOException, JSONException {
        JSONObject words = new JSONObject().put("type", "text").put("text", text).put("annotations", new JSONArray().put(new JSONObject().put("type", "speech_metadata").put("style", "relaxed and natural, like chatting with a friend on the phone, at an easy everyday pace, not like reading aloud")));
        send(p, id, new JSONObject().put("model", "gemini-3.8-flash-lite-tts").put("input", new JSONArray().put(step("user_input", words))).put("response_format", new JSONObject().put("type", "audio"))
            .put("generation_config", new JSONObject().put("speech_config", new JSONArray().put(new JSONObject().put("voice", voice)))), each);
    }
    private static void send(SharedPreferences p, String id, JSONObject body, Piece each) throws IOException, JSONException {
        String key = key(p);
        HttpURLConnection c = (HttpURLConnection) new URL("https://generativelanguage.googleapis.com/v1beta/interactions").openConnection();
        GOING.put(id, c);
        try {
            c.setConnectTimeout(10000); c.setReadTimeout(40000); c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("x-goog-api-key", key);
            try (OutputStream o = c.getOutputStream()) { o.write(body.put("store", false).put("stream", true).toString().getBytes(StandardCharsets.UTF_8)); }
            int s = c.getResponseCode();
            if (s != 200) {
                StringBuilder why = new StringBuilder();
                try (InputStream e = c.getErrorStream()) { byte[] b = new byte[2000]; int n = e == null ? -1 : e.read(b); if (n > 0) why.append(new String(b, 0, n, StandardCharsets.UTF_8)); } catch (IOException ignored) { }
                throw new Trouble(s == 429 ? "limit" : s == 401 || s == 403 || why.toString().toLowerCase(Locale.ROOT).contains("api key") ? "badkey" : "google");
            }
            try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                for (String l; (l = r.readLine()) != null; ) {
                    if (STOPPED.contains(id)) return;
                    if (!l.startsWith("data:")) continue;
                    JSONObject e; try { e = new JSONObject(l.substring(5)); } catch (JSONException x) { continue; }
                    if (e.has("error")) throw new Trouble("google");
                    JSONObject d = e.optJSONObject("delta");
                    if (d == null) continue;
                    if ("text".equals(d.optString("type")) && !d.optString("text").isEmpty() && !each.take(null, d.getString("text"))) return;
                    if ("audio".equals(d.optString("type")) && !d.optString("data").isEmpty() && !each.take(Base64.decode(d.getString("data"), Base64.DEFAULT), null)) return;
                }
            }
        } catch (IOException e) { if (STOPPED.contains(id)) return; throw e; }
        finally { GOING.remove(id); STOPPED.remove(id); c.disconnect(); }
    }
}
