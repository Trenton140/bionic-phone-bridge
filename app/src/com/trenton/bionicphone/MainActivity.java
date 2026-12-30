package com.trenton.bionicphone;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.net.http.SslCertificate;
import android.net.http.SslError;
import android.os.Bundle;
import android.text.InputType;
import android.view.*;
import android.webkit.*;
import android.widget.*;

public class MainActivity extends Activity {
    private SharedPreferences prefs;
    private FrameLayout root;
    private WebView web;
    private boolean pageReady, pageBack;
    private Runnable backTo; // where Back leads on the app's own screens
    private volatile boolean visible;
    private volatile int round; // so only the newest checking loop goes on
    private volatile Pcs.One pc; // the computer in use
    private String waitingKind, waitingData;
    private ValueCallback<Uri[]> picking;
    private Object backCallback;
    private android.speech.tts.TextToSpeech voice;
    private static final int PICK = 1, SPEECH = 2, NOTIFY = 3, MICROPHONE = 4, CAMERA = 5;
    private Uri shot; // where the camera app puts a new photo
    private final java.util.Set<String> stopped = java.util.Collections.synchronizedSet(new java.util.HashSet<>());
    private static int downloads;
    private android.media.MediaRecorder recorder;
    private java.io.File recorded;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("pc", MODE_PRIVATE);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bg));
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            } else v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in;
        });
        setContentView(root);
        pc = Pcs.current(prefs);
        openCurrent();
        if (b == null) take(getIntent());
    }

    // ---- opened from a notification, the share menu or the icon's shortcut ----
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); take(i); }
    private void take(Intent i) {
        String action = i == null || i.getAction() == null ? "" : i.getAction();
        try {
            if (action.endsWith(".NEW")) tell("new", "null");
            else if (action.endsWith(".OPEN") && i.hasExtra("pc") && !use(i.getStringExtra("pc"))) return; // that computer was removed
            else if (action.endsWith(".OPEN") && i.hasExtra("chat")) tell("open", new org.json.JSONObject(i.getStringExtra("chat")).toString());
            else if (Intent.ACTION_SEND.equals(action)) {
                Uri u = i.getParcelableExtra(Intent.EXTRA_STREAM);
                String t = i.getStringExtra(Intent.EXTRA_TEXT);
                if (u != null && String.valueOf(i.getType()).startsWith("image/")) new Thread(() -> sharedPhoto(u)).start();
                else if (t != null) tell("text", org.json.JSONObject.quote(t.substring(0, Math.min(t.length(), 8000))));
            }
        } catch (Exception ignored) { }
    }
    /** Switches to another paired computer. */
    private boolean use(String id) {
        Pcs.One p = Pcs.get(prefs, id);
        if (p == null) return false;
        if (pc == p && web != null) return true;
        Pcs.use(prefs, id);
        pc = p;
        showChats();
        return true;
    }
    private void sharedPhoto(Uri u) {
        try {
            Bitmap p = android.graphics.ImageDecoder.decodeBitmap(android.graphics.ImageDecoder.createSource(getContentResolver(), u), (d, info, src) -> {
                int big = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                if (big > 1600) d.setTargetSize(Math.max(1, info.getSize().getWidth() * 1600 / big), Math.max(1, info.getSize().getHeight() * 1600 / big));
                d.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
            });
            java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
            p.compress(Bitmap.CompressFormat.JPEG, 85, o);
            tell("photo", org.json.JSONObject.quote(android.util.Base64.encodeToString(o.toByteArray(), android.util.Base64.NO_WRAP)));
        } catch (Exception e) { tell("toast", "\"Couldn't open that photo\""); }
    }
    /** Passes something to the page, once it is ready. The data is always JSON, so it can't run as code. */
    private void tell(String kind, String json) {
        runOnUiThread(() -> {
            if (web == null || !pageReady) { waitingKind = kind; waitingData = json; return; }
            web.evaluateJavascript("window.fromPhone&&fromPhone('" + kind + "'," + json.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + ")", null);
        });
    }
    private boolean mayNotify() { return android.os.Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == android.content.pm.PackageManager.PERMISSION_GRANTED; }

    /** What the page may ask Android to do. Only a paired computer's own page ever runs here. */
    private final class Phone {
        private final Pcs.One mine; // the computer this page came from
        Phone(Pcs.One mine) { this.mine = mine; }
        @JavascriptInterface public String pcs() {
            org.json.JSONArray a = new org.json.JSONArray();
            try { for (Pcs.One p : Pcs.all(prefs)) a.put(new org.json.JSONObject().put("id", p.id).put("name", p.name).put("current", p == mine)); } catch (org.json.JSONException ignored) { }
            return a.toString();
        }
        /** Asks the other computers how they are. Each answer is passed to the page as it arrives. */
        @JavascriptInterface public void checkPcs() {
            for (Pcs.One p : Pcs.all(prefs)) if (p != mine) new Thread(() -> {
                org.json.JSONObject o = new org.json.JSONObject();
                try {
                    try { if (Pc.reach(prefs, p) == null) throw new java.io.IOException(); o = Pc.get(prefs, p, "/api/status"); if (o.isNull("gpu")) { Thread.sleep(1500); o = Pc.get(prefs, p, "/api/status"); } } // the first look starts the measuring
                    catch (Exception e) { o = new org.json.JSONObject().put("online", false); }
                    o.put("id", p.id);
                } catch (org.json.JSONException ignored) { }
                String s = o.toString();
                runOnUiThread(() -> { if (web != null && pageReady && pc == mine) tell("pc", s); });
            }).start();
        }
        @JavascriptInterface public void usePc(String id) { runOnUiThread(() -> use(id)); }
        @JavascriptInterface public void addPc() { runOnUiThread(() -> showPairing(null, MainActivity.this::openCurrent)); }
        @JavascriptInterface public void managePcs() { runOnUiThread(MainActivity.this::showPcs); }
        @JavascriptInterface public void moveChat(String project, String id, String to) {
            Pcs.One there = Pcs.get(prefs, to);
            if (there == null || there == mine) return;
            new Thread(() -> {
                String error = "failed";
                try {
                    org.json.JSONObject r = Pc.move(prefs, mine, there, "/api/export?project=" + Uri.encode(project) + "&id=" + Uri.encode(id), getCacheDir());
                    runOnUiThread(() -> { if (use(to)) tell("open", r.toString()); });
                    return;
                } catch (Pc.Refused e) { error = e.getMessage();
                } catch (Pc.Unpaired e) { error = "unpaired";
                } catch (Exception e) { android.util.Log.w("BionicPhone", "moving a chat", e); }
                String why = "{\"error\":" + org.json.JSONObject.quote(error) + "}";
                runOnUiThread(() -> { if (pc == mine) tell("moved", why); });
            }).start();
        }
        @JavascriptInterface public String theme() {
            if (android.os.Build.VERSION.SDK_INT < 31) return "{}";
            boolean light = getResources().getBoolean(R.bool.light);
            int[] c = light
                ? new int[]{android.R.color.system_neutral1_50, android.R.color.system_neutral1_0, android.R.color.system_neutral1_900, android.R.color.system_neutral2_700, android.R.color.system_neutral2_200, android.R.color.system_accent1_600, android.R.color.system_accent1_0, android.R.color.system_accent1_100, android.R.color.system_accent1_900, android.R.color.system_neutral2_100}
                : new int[]{android.R.color.system_neutral1_900, android.R.color.system_neutral1_800, android.R.color.system_neutral1_100, android.R.color.system_neutral2_300, android.R.color.system_neutral2_700, android.R.color.system_accent1_200, android.R.color.system_accent1_800, android.R.color.system_accent1_700, android.R.color.system_accent1_100, android.R.color.system_neutral2_800};
            String[] n = {"bg", "card", "ink", "soft", "line", "accent", "onAccent", "tint", "onTint", "code"};
            org.json.JSONObject o = new org.json.JSONObject();
            try { for (int k = 0; k < n.length; k++) o.put(n[k], String.format("#%06x", getColor(c[k]) & 0xffffff)); } catch (org.json.JSONException ignored) { }
            return o.toString();
        }
        @JavascriptInterface public void ready() { runOnUiThread(() -> { pageReady = true; if (waitingKind != null) { String k = waitingKind; waitingKind = null; tell(k, waitingData); } }); }
        @JavascriptInterface public void canGoBack(boolean yes) { runOnUiThread(() -> { pageBack = yes; hookBack(); }); }
        @JavascriptInterface public void busy(String json) { WatchService.busy(mine.id, json); }
        @JavascriptInterface public void haptic(String kind) {
            int k = android.os.Build.VERSION.SDK_INT < 30 ? HapticFeedbackConstants.VIRTUAL_KEY
                : "error".equals(kind) ? HapticFeedbackConstants.REJECT : "send".equals(kind) || "done".equals(kind) || "ask".equals(kind) ? HapticFeedbackConstants.CONFIRM
                : "long".equals(kind) ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.CONTEXT_CLICK;
            runOnUiThread(() -> root.performHapticFeedback(k));
        }
        @JavascriptInterface public void copy(String t) { runOnUiThread(() -> getSystemService(android.content.ClipboardManager.class).setPrimaryClip(android.content.ClipData.newPlainText("Bionic Phone", t))); }
        @JavascriptInterface public void share(String t) { String cut = t.substring(0, Math.min(t.length(), 100000)); runOnUiThread(() -> startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, cut), null))); }
        @JavascriptInterface public void download(String path, String name) { if (path.startsWith("/api/file")) new Thread(() -> download0(mine, path, name)).start(); }
        @JavascriptInterface public void cancelDownload(String id) { stopped.add(id); }
        /** Tells the page that this version can pick any file. */
        @JavascriptInterface public boolean files() { return true; }
        /** The page lost its PC for a while. If the PC answers at another address, such as after leaving home, go on there. */
        @JavascriptInterface public void findPc(String chat) {
            new Thread(() -> {
                String was = mine.works;
                try {
                    String now = Pc.reach(prefs, mine);
                    if (now == null || now.equals(was)) return;
                    runOnUiThread(() -> { if (pc != mine || web == null) return; showChats(); if (chat != null && chat.startsWith("{")) tell("open", chat); });
                } catch (Pc.Unpaired ignored) { }
            }).start();
        }
        @JavascriptInterface public void openFile(String uri, String type) { runOnUiThread(() -> view(uri, type, Intent.ACTION_VIEW)); }
        @JavascriptInterface public void shareFile(String uri, String type) { runOnUiThread(() -> view(uri, type, Intent.ACTION_SEND)); }
        @JavascriptInterface public void record() { runOnUiThread(() -> { if (checkSelfPermission("android.permission.RECORD_AUDIO") == android.content.pm.PackageManager.PERMISSION_GRANTED) startRecording(); else requestPermissions(new String[]{"android.permission.RECORD_AUDIO"}, MICROPHONE); }); }
        @JavascriptInterface public void stopRecording(boolean keep) { runOnUiThread(() -> endRecording(keep, null)); }
        @JavascriptInterface public int level() { android.media.MediaRecorder r = recorder; try { return r == null ? 0 : r.getMaxAmplitude(); } catch (RuntimeException e) { return 0; } }
        @JavascriptInterface public void speak(String t) { runOnUiThread(() -> say(t)); }
        @JavascriptInterface public void stopSpeaking() { runOnUiThread(() -> { if (voice != null) voice.stop(); }); }
        @JavascriptInterface public void dictate() {
            runOnUiThread(() -> {
                try { startActivityForResult(new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM), SPEECH); }
                catch (ActivityNotFoundException e) { tell("toast", "\"This phone has no voice typing. Use your keyboard's microphone.\""); }
            });
        }
        @JavascriptInterface public boolean notifications() { return prefs.getBoolean("notify", false) && mayNotify(); }
        @JavascriptInterface public void setNotifications(boolean on) { runOnUiThread(() -> { prefs.edit().putBoolean("notify", on).apply(); if (on) askToNotify(); }); }
        @JavascriptInterface public void sent() { runOnUiThread(() -> { if (!prefs.contains("notify")) { prefs.edit().putBoolean("notify", true).apply(); askToNotify(); } }); }
    }
    /** Saves a file from the PC into Downloads. It only appears there once it has arrived completely. */
    private void download0(Pcs.One from, String path, String asked) {
        android.content.ContentResolver r = getContentResolver();
        Uri where = null;
        String id = "d" + ++downloads;
        java.io.File part = null;
        try {
            part = java.io.File.createTempFile("save", ".part", getCacheDir());
            long[] last = new long[1];
            Pc.fetch(prefs, from, path, part, (done, total, stuck) -> {
                long now = android.os.SystemClock.elapsedRealtime();
                if (stuck || now - last[0] > 300) { last[0] = now; try { tell("saving", new org.json.JSONObject().put("id", id).put("name", asked).put("done", done).put("total", total).put("stuck", stuck).toString()); } catch (org.json.JSONException ignored) { } }
                return !stopped.contains(id);
            });
            String name = asked.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").replaceAll("^\\.+", "");
            if (name.isEmpty()) name = "file";
            int dot = name.lastIndexOf('.');
            String type = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT));
            if (type == null) type = "application/octet-stream";
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("_display_name", name); v.put("mime_type", type); v.put("relative_path", "Download/Bionic Phone"); v.put("is_pending", 1);
            where = r.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            try (java.io.OutputStream o = r.openOutputStream(where); java.io.InputStream i = new java.io.FileInputStream(part)) { byte[] b = new byte[65536]; for (int k; (k = i.read(b)) > 0; ) o.write(b, 0, k); }
            v.clear(); v.put("is_pending", 0);
            r.update(where, v, null, null);
            String saved = name;
            try (android.database.Cursor c = r.query(where, new String[]{"_display_name"}, null, null, null)) { if (c != null && c.moveToFirst()) saved = c.getString(0); }
            tell("saved", new org.json.JSONObject().put("id", id).put("name", saved).put("uri", where.toString()).put("type", type).toString());
        } catch (Exception e) {
            if (where != null) try { r.delete(where, null, null); } catch (Exception ignored) { }
            tell("unsaved", "{\"id\":\"" + id + "\",\"why\":\"" + (e instanceof InterruptedException ? "cancelled" : "failed") + "\"}");
        } finally { if (part != null) part.delete(); stopped.remove(id); }
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] given) {
        if (code != MICROPHONE) return;
        if (given.length > 0 && given[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) startRecording();
        else tell("norecording", "\"Allow the microphone in Android's settings to speak your messages\"");
    }
    private void startRecording() {
        endRecording(false, null);
        try {
            if (voice != null) voice.stop();
            recorded = new java.io.File(getCacheDir(), "speech.ogg");
            android.media.MediaRecorder r = android.os.Build.VERSION.SDK_INT >= 31 ? new android.media.MediaRecorder(this) : new android.media.MediaRecorder();
            recorder = r;
            r.setAudioSource(android.media.MediaRecorder.AudioSource.VOICE_RECOGNITION);
            r.setOutputFormat(android.media.MediaRecorder.OutputFormat.OGG);
            r.setAudioEncoder(android.media.MediaRecorder.AudioEncoder.OPUS);
            r.setAudioSamplingRate(16000); r.setAudioChannels(1); r.setAudioEncodingBitRate(32000);
            r.setOutputFile(recorded);
            r.prepare(); r.start();
            tell("recording", "null");
        } catch (Exception e) { endRecording(false, "The microphone couldn't start. Another app may be using it."); }
    }
    /** The recording is deleted from the phone as soon as it has been handed over or cancelled. */
    private void endRecording(boolean keep, String problem) {
        if (recorder == null) { if (problem != null) tell("norecording", org.json.JSONObject.quote(problem)); return; }
        try { recorder.stop(); } catch (RuntimeException tooShort) { if (keep) problem = "That was too short. Try again."; keep = false; }
        recorder.release(); recorder = null;
        try { if (keep) tell("recorded", org.json.JSONObject.quote(android.util.Base64.encodeToString(java.nio.file.Files.readAllBytes(recorded.toPath()), android.util.Base64.NO_WRAP))); }
        catch (java.io.IOException e) { problem = "The recording couldn't be read."; }
        if (recorded != null) recorded.delete();
        if (problem != null) tell("norecording", org.json.JSONObject.quote(problem));
    }
    private void view(String uri, String type, String how) {
        Uri u = Uri.parse(uri);
        if (!"content".equals(u.getScheme()) || !"media".equals(u.getAuthority())) return;
        Intent i = new Intent(how).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (Intent.ACTION_SEND.equals(how)) { i.setType(type).putExtra(Intent.EXTRA_STREAM, u); i = Intent.createChooser(i, null); } else i.setDataAndType(u, type);
        try { startActivity(i); } catch (ActivityNotFoundException e) { tell("toast", "\"No app on this phone opens this kind of file\""); }
    }
    private void askToNotify() {
        if (mayNotify()) return;
        if (prefs.getBoolean("askedNotify", false) && !shouldShowRequestPermissionRationale("android.permission.POST_NOTIFICATIONS"))
            startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
        else { prefs.edit().putBoolean("askedNotify", true).apply(); requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, NOTIFY); }
    }
    private void say(String t) {
        if (voice != null) { read(t); return; }
        voice = new android.speech.tts.TextToSpeech(this, ok -> runOnUiThread(() -> {
            if (ok != android.speech.tts.TextToSpeech.SUCCESS || voice == null) { voice = null; tell("spoken", "null"); tell("toast", "\"Reading aloud isn't set up on this phone\""); return; }
            voice.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                public void onStart(String id) { }
                public void onDone(String id) { if ("last".equals(id)) tell("spoken", "null"); }
                public void onError(String id) { tell("spoken", "null"); }
            });
            read(t);
        }));
    }
    private void read(String t) {
        voice.stop();
        for (int at = 0; at < t.length(); ) {
            int end = Math.min(t.length(), at + 3500);
            if (end < t.length()) { int dot = t.lastIndexOf(". ", end); if (dot > at) end = dot + 1; }
            voice.speak(t.substring(at, end), android.speech.tts.TextToSpeech.QUEUE_ADD, null, end >= t.length() ? "last" : "part");
            at = end;
        }
    }
    @Override protected void onActivityResult(int code, int result, Intent d) {
        if (code == SPEECH && result == RESULT_OK && d != null) {
            java.util.List<String> said = d.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS);
            if (said != null && !said.isEmpty()) tell("said", org.json.JSONObject.quote(said.get(0)));
        }
        if (code == CAMERA) {
            Uri u = shot;
            if (result != RESULT_OK || picking == null) { dropShot(); u = null; }
            if (picking != null) picking.onReceiveValue(u == null ? null : new Uri[]{u});
            picking = null; shot = null;
        }
        if (code == PICK && picking != null) {
            java.util.List<Uri> list = new java.util.ArrayList<>();
            if (result == RESULT_OK && d != null) {
                if (d.getClipData() != null) for (int k = 0; k < d.getClipData().getItemCount(); k++) list.add(d.getClipData().getItemAt(k).getUri());
                else if (d.getData() != null) list.add(d.getData());
            }
            picking.onReceiveValue(list.isEmpty() ? null : list.toArray(new Uri[0]));
            picking = null;
        }
    }
    private void dropShot() { if (shot != null) try { getContentResolver().delete(shot, null, null); } catch (Exception ignored) { } shot = null; }
    /** While the page has somewhere to go back to, it handles Back. Otherwise Android shows its own preview of leaving the app. */
    private void hookBack() {
        if (android.os.Build.VERSION.SDK_INT < 33) return;
        boolean want = web != null && pageBack || backTo != null;
        if (want == (backCallback != null)) return;
        if (want) { android.window.OnBackInvokedCallback c = () -> { if (backTo != null) { backTo.run(); return; } if (web != null) web.evaluateJavascript("history.back()", null); }; backCallback = c; getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, c); }
        else { getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((android.window.OnBackInvokedCallback) backCallback); backCallback = null; }
    }

    /** Stays connected to the other computers too: every 10 seconds it asks each one what it is doing, while the app is on screen. */
    private void keepUp() {
        int mine = ++round;
        new Thread(() -> {
            while (visible && round == mine) {
                for (Pcs.One p : Pcs.all(prefs)) if (p != pc) new Thread(() -> {
                    try {
                        org.json.JSONObject o = new org.json.JSONObject().put("id", p.id).put("name", p.name);
                        try {
                            org.json.JSONObject w = Pc.get(prefs, p, "/api/watch");
                            org.json.JSONArray both = new org.json.JSONArray();
                            for (String k : new String[]{"working", "asks"}) { org.json.JSONArray a = w.getJSONArray(k); for (int i = 0; i < a.length(); i++) both.put(a.getJSONObject(i)); }
                            if (p != pc) WatchService.busy(p.id, both.toString()); // so notifications cover every computer
                            o.put("online", true).put("working", w.getJSONArray("working")).put("asks", w.getJSONArray("asks"));
                        } catch (Pc.Unpaired e) { o.put("online", false).put("unpaired", true);
                        } catch (Exception e) { o.put("online", false); }
                        String s = o.toString();
                        runOnUiThread(() -> { if (web != null && pageReady && p != pc) tell("watch", s); });
                    } catch (org.json.JSONException ignored) { }
                }).start();
                android.os.SystemClock.sleep(10000);
            }
        }).start();
    }

    // ---- pairing screen ----
    /** repairing: the computer this replaces, or null for a new one. back: where Back and Cancel lead, or null when there is nothing to go back to. */
    private void showPairing(Pcs.One repairing, Runnable back) {
        closeWeb();
        LinearLayout col = column();
        col.addView(text(repairing != null ? "Pair " + repairing.name + " again" : back != null ? "Add a computer" : "Connect to a computer", 26, R.color.ink, true));
        col.addView(text("Open the Bionic Phone bridge on the computer. For a new pairing code, click its window and press Enter.", 16, R.color.soft, false));
        EditText address = field("Computer's address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        if (repairing != null && !repairing.hosts.isEmpty()) address.setText(repairing.hosts.get(0));
        EditText code = field("Pairing code", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        TextView note = text("", 16, R.color.ink, false);
        note.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        Button go = button("Pair");
        col.addView(address); col.addView(code); col.addView(note); col.addView(go);
        if (back != null) col.addView(quiet("Cancel", back));
        go.setOnClickListener(v -> {
            String h = address.getText().toString().trim();
            String c = code.getText().toString().toUpperCase(java.util.Locale.ROOT).replaceAll("[^A-Z0-9]", "");
            if (!Pcs.valid(h)) { note.setText("Enter the address shown in the bridge window, such as 192.168.1.20."); return; }
            if (c.length() != 10) { note.setText("The code has 10 letters and numbers."); return; }
            go.setEnabled(false);
            note.setText("Connecting");
            new Thread(() -> {
                String error;
                try {
                    Pairing.Result r = Pairing.pair(h, c);
                    Pcs.One p = new Pcs.One();
                    p.id = r.fingerprint; p.token = r.token; p.name = repairing != null ? repairing.name : h; p.hosts.add(h);
                    try { Pc.reach(prefs, p); } catch (Exception ignored) { } // learns its name and other addresses
                    if (repairing != null && !repairing.id.equals(p.id) && repairing.name.equals(p.name)) Pcs.remove(prefs, repairing.id); // the bridge there was set up from scratch
                    Pcs.add(prefs, p);
                    runOnUiThread(() -> { pc = p; showChats(); });
                    return;
                } catch (Pairing.Problem p) { error = p.getMessage();
                } catch (Exception e) { error = "Can't reach a computer at " + h + ". Check that the bridge is running there and that your phone is on the same network."; }
                String shown = error;
                runOnUiThread(() -> { note.setText(shown); go.setEnabled(true); });
            }).start();
        });
        show(col, back);
    }

    // ---- all connections: open, repair, remove, add. Works without reaching any computer. ----
    private void showPcs() {
        closeWeb();
        LinearLayout col = column();
        col.addView(text("Computers", 26, R.color.ink, true));
        java.util.List<Pcs.One> all = Pcs.all(prefs);
        for (Pcs.One p : all) {
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(18), dp(16), dp(18), dp(4));
            card.setBackground(rounded(0x14808080, 22));
            card.setLayoutParams(gap());
            TextView name = text(p.name, 19, R.color.ink, true), state = text("Checking", 15, R.color.soft, false);
            card.addView(name); card.addView(state);
            LinearLayout row = new LinearLayout(this);
            for (Button b : new Button[]{small("Open", () -> use(p.id)), small("Repair", () -> showRepair(p)), small("Remove", () -> askRemove(p))}) row.addView(b, new LinearLayout.LayoutParams(0, -2, 1));
            card.addView(row);
            col.addView(card);
            check(p, m -> { name.setText(p.name); state.setText(m); });
        }
        col.addView(button("Add a computer", () -> showPairing(null, this::showPcs)));
        Runnable back = all.isEmpty() ? null : this::openCurrent;
        if (back != null) col.addView(quiet("Back to chats", back));
        show(col, back);
    }
    private void openCurrent() { pc = Pcs.current(prefs); if (pc != null) showChats(); else showPairing(null, null); }
    /** Looks for one computer and says in words how it went. */
    private void check(Pcs.One p, java.util.function.Consumer<String> say) {
        new Thread(() -> {
            String m;
            try {
                String h = Pc.reach(prefs, p);
                if (h == null) m = "Can't be reached. Check that it's on and its bridge is running.";
                else {
                    org.json.JSONObject s = Pc.get(prefs, p, "/api/status"), q = s.optJSONObject("model");
                    m = "Connected at " + h + (q == null ? "" : ", " + q.optString("name", "The model") + ("loaded".equals(q.optString("state")) ? " loaded" : " not loaded"));
                }
            } catch (Pc.Unpaired e) { m = "This phone is no longer paired with it. Choose Repair.";
            } catch (Exception e) { m = "Its bridge didn't answer. Restart the bridge there."; }
            String shown = m;
            runOnUiThread(() -> say.accept(shown));
        }).start();
    }
    private void askRemove(Pcs.One p) {
        new android.app.AlertDialog.Builder(this).setTitle("Remove " + p.name + "?")
            .setMessage("Its chats stay on that computer. To use it from this phone again, you need a new pairing code.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Remove", (d, w) -> { Pcs.remove(prefs, p.id); WatchService.WORK.remove(p.id); if (Pcs.all(prefs).isEmpty()) showPairing(null, null); else showPcs(); }).show();
    }
    private void showRepair(Pcs.One p) {
        closeWeb();
        LinearLayout col = column();
        col.addView(text("Repair " + p.name, 26, R.color.ink, true));
        TextView state = text("Checking the connection", 16, R.color.ink, false);
        state.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        col.addView(state);
        col.addView(text("If its address changed, enter the one shown in its bridge window.", 16, R.color.soft, false));
        EditText address = field("Computer's address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(p.hosts.isEmpty() ? "" : p.hosts.get(0));
        col.addView(address);
        col.addView(button("Connect", () -> {
            String h = address.getText().toString().trim();
            if (!Pcs.valid(h)) { state.setText("Enter an address such as 192.168.1.20."); return; }
            Pcs.address(prefs, p, h);
            state.setText("Checking the connection");
            check(p, state::setText);
        }));
        col.addView(button("Pair again with a new code", () -> showPairing(p, () -> showRepair(p))));
        col.addView(quiet("Back to computers", this::showPcs));
        show(col, this::showPcs);
        check(p, state::setText);
    }

    // ---- shown when the computer in use can't be reached ----
    private void showOffline(String message) {
        closeWeb();
        LinearLayout col = column();
        col.addView(text("Can't open " + pc.name, 26, R.color.ink, true));
        col.addView(text(message, 16, R.color.soft, false));
        col.addView(button("Try again", this::showChats));
        for (Pcs.One p : Pcs.all(prefs)) if (p != pc) col.addView(button("Use " + p.name, () -> use(p.id)));
        Pcs.One broken = pc;
        col.addView(button("Repair this connection", () -> showRepair(broken)));
        col.addView(quiet("All computers", this::showPcs));
        show(col, null);
    }

    // ---- chats ----
    private void showChats() {
        closeWeb();
        backTo = null; hookBack();
        root.removeAllViews();
        Pcs.One using = pc;
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT); // the PC decides: its pages are always checked, only pictures are kept
        TextView waiting = text("Connecting to " + using.name, 18, R.color.soft, false);
        waiting.setGravity(Gravity.CENTER);
        ProgressBar turning = new ProgressBar(this); // only when it takes longer than a moment
        turning.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(getColor(R.color.accent)));
        FrameLayout.LayoutParams at0 = new FrameLayout.LayoutParams(dp(36), dp(36), Gravity.CENTER);
        at0.topMargin = dp(56);
        waiting.setAlpha(0); turning.setAlpha(0);
        waiting.animate().alpha(1).setStartDelay(400).setDuration(150); turning.animate().alpha(1).setStartDelay(400).setDuration(150);
        waiting.postDelayed(() -> { if (waiting.getParent() != null) waiting.setText("Connecting to " + using.name + "\nThe connection is slow"); }, 7000);
        web.addJavascriptInterface(new Phone(using), "Phone");
        web.setHapticFeedbackEnabled(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                String[] want = p.getAcceptTypes();
                boolean photos = want != null && want.length > 0 && want[0] != null && want[0].startsWith("image/");
                if (photos && p.isCaptureEnabled()) try {
                    android.content.ContentValues c = new android.content.ContentValues();
                    c.put("_display_name", "Bionic " + System.currentTimeMillis() + ".jpg"); c.put("mime_type", "image/jpeg");
                    shot = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, c);
                    startActivityForResult(new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE).putExtra(android.provider.MediaStore.EXTRA_OUTPUT, shot).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION), CAMERA);
                    return true;
                } catch (RuntimeException e) { dropShot(); picking = null; tell("toast", "\"The camera couldn't be opened\""); return false; }
                if (!photos) try {
                    startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK);
                    return true;
                } catch (ActivityNotFoundException e) { picking = null; return false; }
                try { startActivityForResult(android.os.Build.VERSION.SDK_INT >= 33 ? new Intent("android.provider.action.PICK_IMAGES").setType("image/*").putExtra("android.provider.extra.PICK_IMAGES_MAX", 10) : p.createIntent(), PICK); }
                catch (ActivityNotFoundException e) { try { startActivityForResult(p.createIntent(), PICK); } catch (ActivityNotFoundException none) { picking = null; return false; } }
                return true;
            }
        });
        WebView current = web;
        boolean[] settled = new boolean[1];
        web.setWebViewClient(new WebViewClient() {
            private boolean failed;
            { root.postDelayed(() -> { if (!settled[0] && web == current) fail("Check that your PC is on, the bridge is running, and your phone can reach it."); }, 45000); }
            @Override public void onPageCommitVisible(WebView v, String url) { settled[0] = true; root.removeView(waiting); root.removeView(turning); }
            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                boolean ours = false;
                try {
                    SslCertificate c = error.getCertificate();
                    ours = c.getX509Certificate() != null && Pairing.fingerprint(c.getX509Certificate()).equals(using.id);
                } catch (Exception ignored) { }
                if (ours) handler.proceed();
                else { handler.cancel(); fail("The computer at this address isn't the PC you paired with."); }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (using.works != null && u.toString().startsWith("https://" + using.works + ":8788/")) return false;
                if ("https".equals(u.getScheme()) && r.hasGesture())
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) fail("Check that your PC is on, the bridge is running, and your phone can reach it.");
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (r.isForMainFrame()) fail(e.getStatusCode() == 401 ? "This phone is no longer paired. Choose Pair again." : "Your PC sent an unexpected answer.");
            }
            private void fail(String m) { if (!failed) { failed = true; settled[0] = true; root.post(() -> { if (web == current) showOffline(m); }); } }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        root.addView(waiting, new FrameLayout.LayoutParams(-1, -1));
        root.addView(turning, at0);
        new Thread(() -> {
            String host = null, problem = "Check that " + using.name + " is on, its bridge is running, and your phone can reach it.";
            try { host = Pc.reach(prefs, using); } catch (Pc.Unpaired e) { problem = "This phone is no longer paired with " + using.name + ". Choose Pair again."; }
            String at = host, why = problem;
            runOnUiThread(() -> {
                if (web != current) return; // switched again meanwhile
                if (at == null) { settled[0] = true; showOffline(why); return; }
                String origin = "https://" + at + ":8788";
                CookieManager cm = CookieManager.getInstance();
                cm.setAcceptCookie(true);
                cm.setCookie(origin, "bp=" + using.token + "; Path=/; Secure; HttpOnly; SameSite=Strict", ok -> { if (web == current) web.loadUrl(origin + "/"); });
            });
        }).start();
    }

    private void closeWeb() { pageReady = pageBack = false; if (web != null) { root.removeView(web); web.destroy(); web = null; } hookBack(); }
    @Override protected void onStop() {
        // Keep an eye on a running task only while you're away from the app, and only if there is one.
        if (!WatchService.WORK.isEmpty() && prefs.getBoolean("notify", false) && mayNotify() && !isChangingConfigurations())
            WatchService.start(this);
        visible = false;
        super.onStop();
    }
    @Override protected void onStart() { super.onStart(); WatchService.stop(this); if (!visible) { visible = true; keepUp(); } }
    @Override protected void onPause() { if (recorder != null) endRecording(false, "Recording stopped because you left the app"); super.onPause(); if (web != null) web.onPause(); }
    @Override protected void onResume() { super.onResume(); getSystemService(android.app.NotificationManager.class).cancelAll(); if (web != null) web.onResume(); }
    @Override protected void onDestroy() { if (voice != null) { voice.shutdown(); voice = null; } closeWeb(); super.onDestroy(); }
    @SuppressWarnings("deprecation") @Override public void onBackPressed() { if (backTo != null) backTo.run(); else if (web != null && pageBack) web.evaluateJavascript("history.back()", null); else super.onBackPressed(); }

    // ---- small view helpers ----
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private void show(View v, Runnable back) { backTo = back; hookBack(); root.removeAllViews(); ScrollView s = new ScrollView(this); s.setFillViewport(true); s.addView(v); root.addView(s); }
    private LinearLayout column() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(24), dp(48), dp(24), dp(24));
        return c;
    }
    private LinearLayout.LayoutParams gap() { LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2); p.bottomMargin = dp(14); return p; }
    private TextView text(String t, int sp, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setText(t); v.setTextSize(sp); v.setTextColor(getColor(color)); v.setLayoutParams(gap());
        if (bold) v.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return v;
    }
    private EditText field(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint); e.setInputType(type); e.setSingleLine(true); e.setMinHeight(dp(56)); e.setTextSize(18);
        e.setTextColor(getColor(R.color.ink)); e.setHintTextColor(getColor(R.color.soft)); e.setLayoutParams(gap());
        return e;
    }
    private android.graphics.drawable.GradientDrawable rounded(int color, int radius) { android.graphics.drawable.GradientDrawable d = new android.graphics.drawable.GradientDrawable(); d.setColor(color); d.setCornerRadius(dp(radius)); return d; }
    private Button button(String t, Runnable go) { Button b = button(t); b.setOnClickListener(v -> go.run()); return b; }
    private Button quiet(String t, Runnable go) { Button b = button(t, go); b.setTextColor(getColor(R.color.accent)); b.setBackgroundTintList(null); b.setBackgroundColor(Color.TRANSPARENT); return b; }
    private Button small(String t, Runnable go) { Button b = quiet(t, go); b.setTextSize(15); b.setPadding(0, 0, 0, 0); return b; }
    private Button button(String t) {
        Button b = new Button(this);
        b.setText(t); b.setAllCaps(false); b.setTextSize(17); b.setMinHeight(dp(52)); b.setTextColor(getColor(R.color.onAccent));
        b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(getColor(R.color.accent))); b.setLayoutParams(gap());
        return b;
    }
}
