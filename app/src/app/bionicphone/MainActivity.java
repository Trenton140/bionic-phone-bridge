package app.bionicphone;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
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
    private final java.util.ArrayDeque<String[]> waiting = new java.util.ArrayDeque<>();
    private ValueCallback<Uri[]> picking;
    private Object backCallback;
    private VoiceBox voice;
    private boolean alone; // used without any computer
    private volatile String origin; // the address the page was opened at
    private volatile int looking; // so only the newest search for computers goes on
    static volatile boolean showing; // the app is on screen
    private Scan scan;
    private static final int PICK = 1, SPEECH = 2, NOTIFY = 3, MICROPHONE = 4, CAMERA = 5, SCANNER = 6, LISTEN = 7, SHOOT = 8, CONVERSE = 9;
    static final String VERSION = "4.10.0";
    private Uri shot; // where the camera app puts a new photo
    private final java.util.Set<String> stopped = java.util.Collections.synchronizedSet(new java.util.HashSet<>());
    private static final java.util.concurrent.atomic.AtomicInteger downloads = new java.util.concurrent.atomic.AtomicInteger();
    private static volatile MainActivity instance; // the one on screen, if any
    private android.media.MediaRecorder recorder;
    private java.io.File recorded;
    private android.net.ConnectivityManager.NetworkCallback netCallback;
    private volatile String lastNetKind = "";
    private volatile String activeProxyKey = "";
    private volatile String currentChat = "";
    private final java.util.concurrent.atomic.AtomicBoolean routeChecking = new java.util.concurrent.atomic.AtomicBoolean();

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
        instance = this;
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true); // only in a test build
        voice = new VoiceBox(this, prefs, this::tell);
        pc = Pcs.current(prefs);
        CheckJob.plan(this, prefs.getBoolean("notify", false) && pc != null);
        initNetworkWatch();
        openCurrent();
        String chat = b == null ? "" : b.getString("chat", "");
        if (b == null) take(getIntent()); else if (!chat.isEmpty()) reopen(chat);
        new Thread(() -> { java.io.File[] all = unsent().listFiles(); if (all != null) for (java.io.File d : all) new Keep(d).dropOld(System.currentTimeMillis()); }).start();
    }
    /** Android can close the app in the background, or start it over when the phone turns dark. Then the chat that was open comes back. */
    @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); b.putString("chat", currentChat); }
    private void reopen(String chat) { try { tell("open", new org.json.JSONObject(chat).toString()); } catch (org.json.JSONException ignored) { } }
    private java.io.File unsent() { return new java.io.File(getNoBackupFilesDir(), "unsent"); }
    /** What was added to messages for one computer. Each has its own folder, because each page only knows its own messages. */
    private Keep keep(Pcs.One p) { return new Keep(new java.io.File(unsent(), p == null ? "none" : p.id.substring(0, 16))); }

    private void initNetworkWatch() {
        try {
            android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
            if (cm == null) return;
            updateNetState(cm.getNetworkCapabilities(cm.getActiveNetwork()), false);
            netCallback = new android.net.ConnectivityManager.NetworkCallback() {
                @Override public void onCapabilitiesChanged(android.net.Network network, android.net.NetworkCapabilities caps) {
                    updateNetState(caps, true);
                }
                @Override public void onLost(android.net.Network network) {
                    android.net.Network cur = cm.getActiveNetwork();
                    updateNetState(cur == null ? null : cm.getNetworkCapabilities(cur), true);
                }
            };
            cm.registerDefaultNetworkCallback(netCallback);
        } catch (Exception ignored) { }
    }

    private void updateNetState(android.net.NetworkCapabilities caps, boolean notify) {
        boolean cellOnly = caps != null
                && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)
                && !caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                && !caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)
                && !caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN);
        Pc.cellularOnly = cellOnly;
        String kind = caps == null ? "none"
                : cellOnly ? "cell"
                : caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) ? "wifi"
                : "other";
        String prev = lastNetKind;
        lastNetKind = kind;
        if (!notify || prev.isEmpty() || kind.equals(prev)) return;
        Pcs.One mine = pc;
        new Thread(() -> {
            Relay.resetTunnels();
            if (!"none".equals(kind) && mine != null) recheckRoute(mine, null);
        }, "net-switch").start();
    }

    private void recheckRoute(Pcs.One mine, String chat) {
        if (mine == null || !routeChecking.compareAndSet(false, true)) return;
        new Thread(() -> {
            try {
                String now = Pc.reach(prefs, mine);
                if (now == null || now.equals(origin)) return;
                String keep = chat != null && !chat.isEmpty() && !"null".equals(chat) ? chat : currentChat;
                runOnUiThread(() -> {
                    if (pc != mine || web == null || TalkService.going()) return;
                    showChats();
                    if (keep != null && !keep.isEmpty()) reopen(keep);
                });
            } catch (Pc.Unpaired ignored) {
            } finally {
                routeChecking.set(false);
            }
        }, "route-check").start();
    }

    // ---- opened from a notification, the share menu or the icon's shortcut ----
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); take(i); }
    /** The notification's Mute and End buttons. */
    static void askTalk(Context c, String kind) {
        MainActivity m = instance;
        if (m != null && m.pageReady && m.web != null) { m.tell(kind, "null"); return; }
        TalkService.stop(c); // without its page there is no conversation anymore
    }
    private void take(Intent i) {
        String action = i == null || i.getAction() == null ? "" : i.getAction();
        if (TalkService.going() && action.endsWith(".OPEN")) return; // don't pull the page out from under a conversation
        try {
            if (action.endsWith(".NEW")) tell("new", "null");
            else if (action.endsWith(".OPEN")) {
                if (!Pcs.intentSecret(prefs).equals(i.getStringExtra("from"))) return; // only our own notifications may switch PCs or inject chat payloads
                if (i.hasExtra("pc") && !use(i.getStringExtra("pc"))) return; // that computer was removed
                else if (i.hasExtra("chat")) tell("open", new org.json.JSONObject(i.getStringExtra("chat")).toString());
            } else if (Intent.ACTION_SEND.equals(action)) {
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
        if (TalkService.going() && p != pc) return false; // a conversation is going: switching would destroy its page without saving it. Hang up first.
        if (pc == p && web != null && !alone) return true;
        Pcs.use(prefs, id);
        pc = p; alone = false;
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
            if (web == null || !pageReady) { if (waiting.size() < 20) waiting.addLast(new String[]{kind, json}); return; }
            web.evaluateJavascript("window.fromPhone&&fromPhone('" + kind + "'," + json.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + ")", null);
        });
    }
    private boolean mayNotify() { return android.os.Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == android.content.pm.PackageManager.PERMISSION_GRANTED; }

    /** What the page may ask Android to do. Only a paired computer's own page ever runs here. */
    private final class Phone {
        private final Pcs.One mine; // the computer this page belongs to, or null without one
        private final Keep kept;
        private SharedPreferences memory() { return getSharedPreferences("page." + (mine == null ? "none" : mine.id.substring(0, 16)), MODE_PRIVATE); }
        @JavascriptInterface public String version() { return VERSION; }
        @JavascriptInterface public boolean offline() { return mine == null; }
        @JavascriptInterface public String load(String k) { return memory().getString(k, ""); }
        @JavascriptInterface public void save(String k, String v) { memory().edit().putString(k, v).apply(); }
        @JavascriptInterface public String ownLoad(String k) { return getSharedPreferences("own", MODE_PRIVATE).getString(k, ""); }
        @JavascriptInterface public void ownSave(String k, String v) {
            synchronized (Phone.class) { // all pages share this, so what belongs to another computer stays as that computer's page left it
                SharedPreferences own = getSharedPreferences("own", MODE_PRIVATE);
                own.edit().putString(k, "chats".equals(k) ? mineOnly(own.getString(k, ""), v, mine == null ? "" : mine.id) : v).apply();
            }
        }
        /** Moves a chat that waits for another computer to this one, or deletes it. Asked by the app and not by the page, because the page comes from one of the computers. */
        @JavascriptInterface public void askChat(String id, boolean drop) {
            if (mine == null || id == null) return;
            SharedPreferences own = getSharedPreferences("own", MODE_PRIVATE);
            org.json.JSONObject found = null;
            try { org.json.JSONArray a = new org.json.JSONArray(own.getString("chats", "")); for (int i = 0; i < a.length() && found == null; i++) if (id.equals(a.getJSONObject(i).optString("id"))) found = a.getJSONObject(i); } catch (org.json.JSONException ignored) { }
            if (found == null || !waitsElsewhere(found, mine.id)) return;
            org.json.JSONObject of = found.optJSONObject("pc");
            Pcs.One other = Pcs.get(prefs, of.optString("id"));
            String name = other == null ? "another computer" : other.name, title = found.optString("title");
            runOnUiThread(() -> { if (pc != mine || isFinishing()) return; new android.app.AlertDialog.Builder(MainActivity.this).setTitle(drop ? "Delete this chat?" : "Send this chat to " + mine.name + "?")
                .setMessage("\"" + title + "\" waits for " + name + (drop ? " and hasn't been sent." : ". " + mine.name + " gets everything that was said in it."))
                .setNegativeButton("Cancel", null)
                .setPositiveButton(drop ? "Delete" : "Send", (d, w) -> {
                    synchronized (Phone.class) { own.edit().putString("chats", decided(own.getString("chats", ""), id, drop)).apply(); }
                    if (pc == mine) tell("chat", "{\"id\":" + org.json.JSONObject.quote(id) + ",\"drop\":" + drop + "}");
                }).show(); });
        }
        /** Photos and files of a message stay here until the PC has them. Gives how much is kept, or -1. */
        @JavascriptInterface public long keepFile(String id, long from, String part) { try { return kept.add(id, from, android.util.Base64.decode(part, android.util.Base64.DEFAULT)); } catch (IllegalArgumentException e) { return -1; } }
        @JavascriptInterface public String keptFile(String id, long from) { return android.util.Base64.encodeToString(kept.read(id, from), android.util.Base64.NO_WRAP); }
        @JavascriptInterface public void keepOnly(String ids) { try { org.json.JSONArray a = new org.json.JSONArray(ids); java.util.Set<String> s = new java.util.HashSet<>(); for (int i = 0; i < a.length(); i++) s.add(a.getString(i)); kept.only(s); } catch (org.json.JSONException ignored) { } }
        /** The computer has newer screens than the ones kept here. */
        @JavascriptInterface public void refresh() { if (mine != null) new Thread(() -> { if (Screens.update(MainActivity.this, prefs, mine)) runOnUiThread(() -> { if (web != null && pc == mine) web.reload(); }); }).start(); }
        @JavascriptInterface public boolean canWake() { return mine != null && mine.wake.length() > 0; }
        @JavascriptInterface public void wakePc() { if (mine != null) new Thread(() -> { boolean ok = Find.wake(mine.wake, mine.hosts); tell("toast", ok ? "\"Wake-up signal sent. This can take a minute.\"" : "\"The signal couldn't be sent. Check your phone's connection.\""); }).start(); }
        @JavascriptInterface public void say(String id, String t, String v, String from) { voice.say(id, t, from.isEmpty() ? "" : v, mine, "pc".equals(from)); }
        @JavascriptInterface public void hush() { voice.hush(); }
        @JavascriptInterface public void listen() { runOnUiThread(() -> { if (checkSelfPermission("android.permission.RECORD_AUDIO") == android.content.pm.PackageManager.PERMISSION_GRANTED) voice.listen(); else requestPermissions(new String[]{"android.permission.RECORD_AUDIO"}, LISTEN); }); }
        /** Keeps the microphone open for a conversation. Gives false on a phone that can only listen sentence by sentence. */
        @JavascriptInterface public boolean converse(boolean on) {
            if (on && !Ears.can(MainActivity.this)) return false;
            runOnUiThread(() -> {
                if (!on) { voice.converse(false, null); return; } // muting and pausing close the microphone only: the conversation goes on, so its service stays up
                if (checkSelfPermission("android.permission.RECORD_AUDIO") != android.content.pm.PackageManager.PERMISSION_GRANTED) { requestPermissions(new String[]{"android.permission.RECORD_AUDIO"}, CONVERSE); return; }
                if (voice.converse(true, null)) TalkService.start(MainActivity.this); // started now, while on screen: a backgrounded app may not start a microphone service
            });
            return true;
        }
        /** Muting: close the open microphone, but hand over whatever was already heard, so the model still answers. */
        @JavascriptInterface public void stopConverse(boolean keep) { runOnUiThread(() -> voice.stopConverse(keep)); }
        /** The conversation is over. This, and only this, stops its service; closing the microphone for a mute must not. */
        @JavascriptInterface public void talkEnded() { runOnUiThread(() -> TalkService.stop(MainActivity.this)); }
        /** What the conversation is doing, for the notification. */
        @JavascriptInterface public void talkStatus(String text, boolean isMuted, boolean canMute) { runOnUiThread(() -> TalkService.status(text, isMuted, canMute)); }
        /** Whether this phone can hear from your voice if you're done, and your switch for it. */
        @JavascriptInterface public String turnInfo() { return Ears.can(MainActivity.this) ? Turn.info(MainActivity.this) : "{\"state\":\"no\"}"; }
        @JavascriptInterface public void getTurn() { Turn.get(MainActivity.this, this::turnTold); }
        @JavascriptInterface public void dropTurn() { Turn.drop(MainActivity.this, this::turnTold); }
        private void turnTold() { runOnUiThread(() -> { tell("turn", "null"); voice.turnChanged(); }); }
        @JavascriptInterface public void smartTurn(boolean on) { runOnUiThread(() -> voice.smartTurn(on)); }
        /** Only in a test build: a recording instead of the microphone. */
        @JavascriptInterface public void hearFile(String path) { if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) runOnUiThread(() -> { try { voice.converse(false, null); voice.converse(true, new java.io.FileInputStream(path)); } catch (java.io.IOException e) { tell("toast", org.json.JSONObject.quote(e.toString())); } }); }
        @JavascriptInterface public void timer(int seconds, String label) { runOnUiThread(() -> { try {
            Intent t = new Intent(android.provider.AlarmClock.ACTION_SET_TIMER).putExtra(android.provider.AlarmClock.EXTRA_LENGTH, seconds).putExtra(android.provider.AlarmClock.EXTRA_MESSAGE, label).putExtra(android.provider.AlarmClock.EXTRA_SKIP_UI, true);
            if (showing) startActivity(t); else TalkService.timer(MainActivity.this, t, seconds, label); } catch (ActivityNotFoundException | SecurityException e) { tell("toast", "\"This phone's clock app can't set timers for other apps\""); } }); }
        @JavascriptInterface public void stopListening() { voice.stopListening(false); }
        @JavascriptInterface public void stopListening(boolean answer) { voice.stopListening(answer); }
        @JavascriptInterface public void awake(boolean on) { runOnUiThread(() -> { if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); }); }
        @JavascriptInterface public boolean hasKey() { return Gemini.has(prefs); }
        @JavascriptInterface public void askKey() { runOnUiThread(MainActivity.this::askKey); }
        @JavascriptInterface public void stopGemini(String id) { Gemini.stop(id); }
        @JavascriptInterface public void gemini(String id, String list, boolean spoken) {
            new Thread(() -> {
                org.json.JSONObject last = new org.json.JSONObject();
                try {
                    last.put("id", id).put("end", true);
                    try { Gemini.chat(prefs, id, new org.json.JSONArray(list), spoken, (b, t) -> { try { tell("gemini", new org.json.JSONObject().put("id", id).put("add", t).toString()); } catch (org.json.JSONException ignored) { } return true; }); }
                    catch (java.io.IOException e) { last.remove("end"); last.put("error", e instanceof Gemini.Trouble ? e.getMessage() : "google"); }
                } catch (org.json.JSONException ignored) { }
                tell("gemini", last.toString());
            }).start();
        }
        Phone(Pcs.One mine) { this.mine = mine; kept = keep(mine); }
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
        @JavascriptInterface public void pairAgain() { runOnUiThread(() -> { if (pc != null) showPairing(pc, MainActivity.this::showChats); else showPcs(); }); }
        @JavascriptInterface public void managePcs() { runOnUiThread(MainActivity.this::showPcs); }
        @JavascriptInterface public void moveChat(String project, String id, String to) {
            Pcs.One there = Pcs.get(prefs, to);
            if (there == null || mine == null || there == mine) return;
            // Asked by the app and not by the page, because the page comes from one of the two computers.
            runOnUiThread(() -> { if (pc != mine || isFinishing()) return; new android.app.AlertDialog.Builder(MainActivity.this).setTitle("Copy this chat to " + there.name + "?")
                .setMessage(there.name + " gets everything that was said in it on " + mine.name + ", and its files.")
                .setNegativeButton("Cancel", (d, w) -> tell("moved", "{\"error\":\"cancelled\"}")).setOnCancelListener(d -> tell("moved", "{\"error\":\"cancelled\"}"))
                .setPositiveButton("Copy", (d, w) -> move(project, id, to, there)).show(); });
        }
        private void move(String project, String id, String to, Pcs.One there) {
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
            try { for (int k = 0; k < n.length; k++) o.put(n[k], String.format(java.util.Locale.ROOT, "#%06x", getColor(c[k]) & 0xffffff)); } catch (org.json.JSONException ignored) { }
            return o.toString();
        }
        @JavascriptInterface public void ready() { runOnUiThread(() -> { pageReady = true; while (!waiting.isEmpty()) { String[] w = waiting.removeFirst(); tell(w[0], w[1]); } }); }
        @JavascriptInterface public void canGoBack(boolean yes) { runOnUiThread(() -> { pageBack = yes; hookBack(); }); }
        @JavascriptInterface public void busy(String json) { if (mine != null) WatchService.busy(mine.id, json); }
        @JavascriptInterface public void haptic(String kind) {
            int k = android.os.Build.VERSION.SDK_INT < 30 ? HapticFeedbackConstants.VIRTUAL_KEY
                : "error".equals(kind) ? HapticFeedbackConstants.REJECT : "send".equals(kind) || "done".equals(kind) || "ask".equals(kind) ? HapticFeedbackConstants.CONFIRM
                : "long".equals(kind) ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.CONTEXT_CLICK;
            runOnUiThread(() -> root.performHapticFeedback(k));
        }
        @JavascriptInterface public void copy(String t) { runOnUiThread(() -> getSystemService(android.content.ClipboardManager.class).setPrimaryClip(android.content.ClipData.newPlainText("Bionic Phone", t))); }
        @JavascriptInterface public void share(String t) { String cut = t.substring(0, Math.min(t.length(), 100000)); runOnUiThread(() -> startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, cut), null))); }
        @JavascriptInterface public void download(String path, String name) { if (mine != null && path != null && path.startsWith("/api/file") && !path.contains("..")) new Thread(() -> download0(mine, path, name)).start(); }
        @JavascriptInterface public void cancelDownload(String id) { stopped.add(id); }
        /** Tells the page that this version can pick any file. */
        @JavascriptInterface public boolean files() { return true; }
        /** Per-launch loopback proxy key when talking over the encrypted relay. */
        @JavascriptInterface public String proxyKey() { return activeProxyKey; }
        /** Remembers which chat is open so a Wi-Fi/cellular route switch returns right to it. */
        @JavascriptInterface public void viewing(String chat) { currentChat = chat == null ? "" : chat; }
        /** The page lost its PC for a while. If the PC answers at another address, such as after leaving home, go on there. */
        @JavascriptInterface public void findPc(String chat) {
            if (mine == null) return;
            recheckRoute(mine, chat);
        }
        @JavascriptInterface public void openFile(String uri, String type) { runOnUiThread(() -> view(uri, type, Intent.ACTION_VIEW)); }
        @JavascriptInterface public void shareFile(String uri, String type) { runOnUiThread(() -> view(uri, type, Intent.ACTION_SEND)); }
        @JavascriptInterface public void record() { runOnUiThread(() -> { if (checkSelfPermission("android.permission.RECORD_AUDIO") == android.content.pm.PackageManager.PERMISSION_GRANTED) startRecording(); else requestPermissions(new String[]{"android.permission.RECORD_AUDIO"}, MICROPHONE); }); }
        @JavascriptInterface public void stopRecording(boolean keep) { runOnUiThread(() -> endRecording(keep, null)); }
        @JavascriptInterface public int level() { android.media.MediaRecorder r = recorder; try { return r == null ? 0 : r.getMaxAmplitude(); } catch (RuntimeException e) { return 0; } }
        @JavascriptInterface public void dictate() {
            runOnUiThread(() -> {
                try { startActivityForResult(new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM), SPEECH); }
                catch (ActivityNotFoundException e) { tell("toast", "\"This phone has no voice typing. Use your keyboard's microphone.\""); }
            });
        }
        @JavascriptInterface public boolean notifications() { return prefs.getBoolean("notify", false) && mayNotify(); }
        @JavascriptInterface public void setNotifications(boolean on) { runOnUiThread(() -> { prefs.edit().putBoolean("notify", on).apply(); CheckJob.plan(MainActivity.this, on); if (on) askToNotify(); }); }
        @JavascriptInterface public void sent() { runOnUiThread(() -> { if (!prefs.contains("notify")) { prefs.edit().putBoolean("notify", true).apply(); CheckJob.plan(MainActivity.this, true); askToNotify(); } }); }
    }
    /** Saves a file from the PC into Downloads. It only appears there once it has arrived completely. */
    private void download0(Pcs.One from, String path, String asked) {
        android.content.ContentResolver r = getContentResolver();
        Uri where = null;
        String id = "d" + downloads.incrementAndGet();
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
        boolean yes = given.length > 0 && given[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (code == SCANNER) { if (yes) showScan(); else android.widget.Toast.makeText(this, "Allow the camera in Android's settings, or type the code", android.widget.Toast.LENGTH_LONG).show(); }
        if (code == SHOOT) { if (yes) takePhoto(); else { if (picking != null) picking.onReceiveValue(null); picking = null; tell("toast", "\"Allow the camera in Android's settings to take photos\""); } }
        if (code == CONVERSE) { if (yes && voice.converse(true, null)) TalkService.start(this); else if (!yes) tell("notHeard", "\"Allow the microphone in Android's settings, then tap to try again.\""); }
        if (code == LISTEN) { if (yes) voice.listen(); else tell("notHeard", "\"Allow the microphone in Android's settings, then tap to try again.\""); }
        if (code != MICROPHONE) return;
        if (yes) startRecording();
        else tell("norecording", "\"Allow the microphone in Android's settings to speak your messages\"");
    }
    private void startRecording() {
        endRecording(false, null);
        try {
            voice.hush();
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
        final java.io.File file = recorded;
        recorded = null;
        if (keep && file != null) {
            new Thread(() -> {
                String bad = null;
                try { tell("recorded", org.json.JSONObject.quote(android.util.Base64.encodeToString(java.nio.file.Files.readAllBytes(file.toPath()), android.util.Base64.NO_WRAP))); }
                catch (java.io.IOException e) { bad = "The recording couldn't be read."; }
                finally { file.delete(); }
                if (bad != null) tell("norecording", org.json.JSONObject.quote(bad));
            }).start();
        } else if (file != null) file.delete();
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
    private void askKey() {
        EditText e = field("Gemini key", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        FrameLayout f = new FrameLayout(this); f.setPadding(dp(22), dp(8), dp(22), 0); f.addView(e);
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this).setTitle("Gemini key on this phone")
            .setMessage("With your own key from aistudio.google.com/apikey, this phone can answer and read aloud with Google's Gemini when your computer can't be reached. What you write or say then goes to Google. The key stays encrypted on this phone.")
            .setView(f).setNegativeButton("Cancel", null).setPositiveButton("Save", (d, w) -> { String k = e.getText().toString().trim(); if (k.length() < 20) tell("toast", "\"That doesn't look like a key\""); else tell("toast", Gemini.keep(prefs, k) ? "\"Key saved on this phone\"" : "\"The key couldn't be saved\""); tell("key", "null"); });
        if (Gemini.has(prefs)) b.setNeutralButton("Remove key", (d, w) -> { Gemini.keep(prefs, null); tell("key", "null"); });
        b.show();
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
    private void takePhoto() {
        try {
            android.content.ContentValues c = new android.content.ContentValues();
            c.put("_display_name", "Bionic " + System.currentTimeMillis() + ".jpg"); c.put("mime_type", "image/jpeg");
            shot = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, c);
            startActivityForResult(new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE).putExtra(android.provider.MediaStore.EXTRA_OUTPUT, shot).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION), CAMERA);
        } catch (RuntimeException e) { dropShot(); if (picking != null) picking.onReceiveValue(null); picking = null; tell("toast", "\"The camera couldn't be opened\""); }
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

    private final java.util.Map<String, long[]> othersAsked = new java.util.HashMap<>(); // id -> { being asked now, misses in a row, not before }
    /** One question at a time for each computer, and a computer that is off is asked less and less often, up to once in 2 minutes. */
    private boolean othersTurn(String id) { synchronized (othersAsked) { long[] a = othersAsked.computeIfAbsent(id, k -> new long[3]); if (a[0] != 0 || android.os.SystemClock.elapsedRealtime() < a[2]) return false; a[0] = 1; return true; } }
    private void othersDone(String id, boolean there) { synchronized (othersAsked) { long[] a = othersAsked.computeIfAbsent(id, k -> new long[3]); a[0] = 0; a[1] = there ? 0 : a[1] + 1; a[2] = there ? 0 : android.os.SystemClock.elapsedRealtime() + Math.min(120000, 10000L << Math.min(4, a[1])); } }

    /** Stays connected to the other computers too: every 10 seconds it asks each one what it is doing, while the app is on screen. */
    private void keepUp() {
        int mine = ++round;
        synchronized (othersAsked) { for (long[] a : othersAsked.values()) a[1] = a[2] = 0; } // you just opened the app: ask all of them again
        new Thread(() -> {
            while (visible && round == mine) {
                for (Pcs.One p : Pcs.all(prefs)) if (p != pc && othersTurn(p.id)) new Thread(() -> {
                    boolean there = true;
                    try {
                        org.json.JSONObject o = new org.json.JSONObject().put("id", p.id).put("name", p.name);
                        try {
                            org.json.JSONObject w = Pc.get(prefs, p, "/api/watch");
                            org.json.JSONArray both = new org.json.JSONArray();
                            for (String k : new String[]{"working", "asks"}) { org.json.JSONArray a = w.getJSONArray(k); for (int i = 0; i < a.length(); i++) both.put(a.getJSONObject(i)); }
                            if (p != pc) WatchService.busy(p.id, both.toString()); // so notifications cover every computer
                            o.put("online", true).put("working", w.getJSONArray("working")).put("asks", w.getJSONArray("asks"));
                        } catch (Pc.Unpaired e) { o.put("online", false).put("unpaired", true);
                        } catch (Exception e) { o.put("online", false); there = false; }
                        String s = o.toString();
                        runOnUiThread(() -> { if (web != null && pageReady && p != pc) tell("watch", s); });
                    } catch (org.json.JSONException ignored) {
                    } finally { othersDone(p.id, there); }
                }).start();
                android.os.SystemClock.sleep(10000);
            }
        }).start();
    }

    // ---- pairing screen ----
    /** repairing: the computer this replaces, or null for a new one. back: where Back and Cancel lead, or null when there is nothing to go back to. */
    private void showPairing(Pcs.One repairing, Runnable back) { showPairing(repairing, back, null); }
    private void showPairing(Pcs.One repairing, Runnable back, String host) {
        closeWeb();
        int mine = ++looking;
        pairFor = repairing; pairBack = back;
        LinearLayout col = column();
        col.addView(text(repairing != null ? "Pair " + repairing.name + " again" : back != null ? "Add a computer" : "Connect your computer", 26, R.color.ink, true));
        col.addView(text("1. Install Bionic Phone Bridge on your computer, if it isn't there yet.\n2. Click its icon next to the clock and choose Pair a phone.\n3. Scan the QR code it shows.", 16, R.color.soft, false));
        col.addView(button("Scan the QR code", this::startScan));
        TextView or = text("No camera? Choose your computer and type the code it shows.", 16, R.color.soft, false);
        or.setPadding(0, dp(14), 0, 0);
        LinearLayout found = new LinearLayout(this); found.setOrientation(LinearLayout.VERTICAL); found.setLayoutParams(gap());
        TextView none = text("Looking for computers", 16, R.color.ink, false);
        EditText address = field("Computer's address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(host != null ? host : repairing != null && !repairing.hosts.isEmpty() ? Pcs.shown(repairing.hosts.get(0), repairing.port) : "");
        EditText code = field("Pairing code", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        TextView note = text("", 16, R.color.ink, false);
        note.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        Button go = button("Pair");
        col.addView(or); found.addView(none); col.addView(found); col.addView(address); col.addView(code); col.addView(note); col.addView(go);
        if (back != null) col.addView(quiet("Cancel", back));
        else if (repairing == null) col.addView(quiet("Start without a computer", () -> { alone = true; pc = null; showChats(); }));
        code.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_GO); code.setOnEditorActionListener((v, what, e) -> { if (what != android.view.inputmethod.EditorInfo.IME_ACTION_GO || !go.isEnabled()) return false; go.performClick(); return true; });
        go.setOnClickListener(v -> pair(address.getText().toString().trim(), code.getText().toString(), note, go, Pcs.PORT));
        show(col, back);
        java.util.Map<String, Button> rows = new java.util.HashMap<>();
        new Thread(() -> {
            while (looking == mine) {
                Find.look(4000, x -> runOnUiThread(() -> {
                    if (looking != mine) return;
                    if (rows.isEmpty()) found.removeAllViews();
                    Button b = rows.get(x.id);
                    if (b == null) {
                        b = button(x.name + ", " + x.host, () -> { address.setText(Pcs.shown(x.host, x.port)); for (Button o : rows.values()) o.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0x22808080)); rows.get(x.id).setBackgroundTintList(android.content.res.ColorStateList.valueOf(getColor(R.color.accent) & 0x55ffffff)); code.requestFocus(); getSystemService(android.view.inputmethod.InputMethodManager.class).showSoftInput(code, 0); });
                        b.setTextColor(getColor(R.color.ink)); b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0x22808080));
                        rows.put(x.id, b); found.addView(b);
                        if (address.getText().length() == 0) { address.setText(Pcs.shown(x.host, x.port)); b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(getColor(R.color.accent) & 0x55ffffff)); }
                    }
                }));
                runOnUiThread(() -> { if (looking == mine && rows.isEmpty()) none.setText("None found yet. Check that your phone and computer are on the same network, or type the address that the computer shows."); });
            }
        }).start();
    }
    private Pcs.One pairFor; private Runnable pairBack; // what the pairing screen was opened for
    /** hosts: one address, or several with commas from a QR code. The first that answers is used. port: for addresses that don't name one. */
    private void pair(String hosts, String typed, TextView note, Button go, int port) {
        String c = typed.toUpperCase(java.util.Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        java.util.List<String[]> all = new java.util.ArrayList<>();
        for (String h : hosts.split(",")) { String[] x = Pcs.apart(h); if (x != null) all.add(x); }
        if (all.isEmpty()) { note.setText("Choose your computer above, or type its address, such as 192.168.1.20."); return; }
        if (c.length() != 10 && c.length() != 20) { note.setText("The code has 10 letters and numbers. A backup code has 20."); return; }
        go.setEnabled(false);
        note.setText("Connecting");
        Pcs.One repairing = pairFor;
        new Thread(() -> {
            String error = null;
            int n = 0;
            for (String[] x : all) { if (all.size() > 1) { String step = "Connecting, trying address " + ++n + " of " + all.size(); runOnUiThread(() -> note.setText(step)); } String h = x[0]; int at = x[1] == null ? port : Integer.parseInt(x[1]); try {
                Pairing.Result r = Pairing.pair(h, c, (android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL).trim(), at);
                Pcs.One p = new Pcs.One();
                p.id = r.fingerprint; p.token = r.token; p.port = at; p.name = repairing != null ? repairing.name : h; p.hosts.add(h);
                try { Pc.reach(prefs, p); } catch (Exception ignored) { } // learns its name and other addresses
                if (repairing != null && !repairing.id.equals(p.id) && repairing.name.equals(p.name)) Pcs.remove(prefs, repairing.id); // the bridge there was set up from scratch
                Pcs.add(prefs, p);
                runOnUiThread(() -> { alone = false; pc = p; showChats(); });
                return;
            } catch (Pairing.Problem p) { error = p.getMessage(); break;
            } catch (Exception e) { error = "Can't reach the computer at " + h + ". Check that both are on the same network, then use Check my setup on the computer."; } }
            String shown = error;
            runOnUiThread(() -> { note.setText(shown); go.setEnabled(true); });
        }).start();
    }
    private void startScan() { if (checkSelfPermission("android.permission.CAMERA") == android.content.pm.PackageManager.PERMISSION_GRANTED) showScan(); else requestPermissions(new String[]{"android.permission.CAMERA"}, SCANNER); }
    private void showScan() {
        looking++;
        FrameLayout f = new FrameLayout(this);
        f.setBackgroundColor(Color.BLACK);
        Runnable back = () -> showPairing(pairFor, pairBack);
        TextView t = text("Point the camera at the QR code on your computer", 18, R.color.onAccent, false);
        t.setTextColor(Color.WHITE); t.setGravity(Gravity.CENTER); t.setPadding(dp(24), dp(20), dp(24), dp(20)); t.setBackgroundColor(0x99000000); t.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        Button cancel = button("Type the code instead", back);
        scan = new Scan(this, new Scan.Done() {
            public void read(String text) {
                String[] p = text.split(":", 5);
                int port = Pcs.PORT; // a QR code only has a port when it isn't the usual one
                if (p.length == 5) { try { int scanned = Integer.parseInt(p[4].trim()); if (scanned >= 1 && scanned <= 65535) port = scanned; } catch (NumberFormatException ignored) { } }
                root.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                pair(p.length >= 4 ? p[3] : "", p.length > 2 ? p[2] : "", t, new Button(MainActivity.this) { @Override public void setEnabled(boolean on) { super.setEnabled(on); if (on) cancel.setText("Try again"); } }, port);
            }
            public void failed() { back.run(); android.widget.Toast.makeText(MainActivity.this, "The camera couldn't start. Type the code instead.", android.widget.Toast.LENGTH_LONG).show(); }
        });
        f.addView(scan, new FrameLayout.LayoutParams(-1, -1));
        f.addView(t, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM); at.setMargins(dp(24), 0, dp(24), dp(24));
        f.addView(cancel, at);
        backTo = back; hookBack(); root.removeAllViews(); root.addView(f, new FrameLayout.LayoutParams(-1, -1));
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
        Runnable back = all.isEmpty() ? null : this::openCurrent; looking++;
        if (back != null) col.addView(quiet("Back to chats", back));
        show(col, back);
    }
    private void openCurrent() { pc = Pcs.current(prefs); alone = pc == null && alone; if (pc != null || alone) showChats(); else showPairing(null, null); }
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
            .setMessage("Its chats stay on that computer. This phone deletes its copies of them, your drafts, and messages that haven't been sent yet. To use it from this phone again, you need a new pairing code.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Remove", (d, w) -> {
                new Thread(() -> { try { Pc.unpair(prefs, p); } catch (Exception ignored) { } }).start();
                CookieManager cm = CookieManager.getInstance();
                for (String h : p.hosts) cm.setCookie("https://" + Pc.authority(p, h), "bp=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict");
                cm.flush();
                Pcs.remove(prefs, p.id); WatchService.WORK.remove(p.id); forget(p);
                if (Pcs.all(prefs).isEmpty()) showPairing(null, null); else showPcs();
            }).show();
    }
    /** Deletes everything this phone kept of a computer: copies of chats, drafts, unsent messages and files, chats that waited for it, and its screens. */
    private void forget(Pcs.One p) {
        closeWeb(); // its page may not write anything back
        keep(p).only(java.util.Collections.emptySet());
        deleteSharedPreferences("page." + p.id.substring(0, 16));
        Screens.forget(this, p.id);
        getSharedPreferences("seen", MODE_PRIVATE).edit().remove("asks" + p.id).remove("work" + p.id).apply();
        SharedPreferences own = getSharedPreferences("own", MODE_PRIVATE);
        String left = without(own.getString("chats", ""), p.id);
        if (left != null) own.edit().putString("chats", left).commit();
    }
    /** What one computer's page may change in the chats on this phone: its own ones. A chat that waits for another computer stays exactly as it was, and only askChat can move or delete it. One that this page makes for another computer loses its address. */
    static String mineOnly(String was, String now, String me) {
        try {
            java.util.Map<String, org.json.JSONObject> before = new java.util.HashMap<>();
            try { org.json.JSONArray a = new org.json.JSONArray(was); for (int i = 0; i < a.length(); i++) before.put(a.getJSONObject(i).optString("id"), a.getJSONObject(i)); } catch (org.json.JSONException ignored) { }
            org.json.JSONArray a = new org.json.JSONArray(now), out = new org.json.JSONArray();
            java.util.Set<String> seen = new java.util.HashSet<>();
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject c = a.getJSONObject(i), old = before.get(c.optString("id"));
                if (!seen.add(c.optString("id"))) continue; // one chat, one entry
                if (old != null && waitsElsewhere(old, me)) { out.put(old); continue; }
                String to = of(c, "pc");
                if (to != null && !to.equals(me)) { c.remove("pc"); c.remove("key"); }
                String home = of(c, "home");
                if (c.has("home") && !me.equals(home)) { c.remove("home"); c.remove("key"); }
                out.put(c);
            }
            for (org.json.JSONObject old : before.values()) if (waitsElsewhere(old, me) && seen.add(old.optString("id"))) out.put(old); // left out by this page
            return out.toString();
        } catch (org.json.JSONException e) { return was; }
    }
    private static boolean waitsElsewhere(org.json.JSONObject c, String me) {
        String to = of(c, "pc");
        return to != null && !to.isEmpty() && !"?".equals(to) && !to.equals(me) && (c.optBoolean("waits") || c.has("refused"));
    }
    /** The chats on this phone after you decided about one that waits for another computer: without it, or without its address. */
    static String decided(String chats, String id, boolean drop) {
        try {
            org.json.JSONArray a = new org.json.JSONArray(chats), left = new org.json.JSONArray();
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject c = a.getJSONObject(i);
                if (id.equals(c.optString("id"))) { if (drop) continue; c.remove("pc"); c.remove("key"); c.remove("home"); c.remove("refused"); }
                left.put(c);
            }
            return left.toString();
        } catch (org.json.JSONException e) { return chats; }
    }
    /** The computer that a chat waits for ("pc"), or has begun on ("home"). Null when it doesn't say. */
    private static String of(org.json.JSONObject c, String what) {
        if (!c.has(what)) return null;
        org.json.JSONObject o = c.optJSONObject(what);
        return o == null ? "?" : o.optString("pc".equals(what) ? "id" : "pc", "?");
    }
    /** The chats on this phone without the ones that wait for this computer. Null when nothing changes. */
    static String without(String chats, String pcId) {
        try {
            org.json.JSONArray a = new org.json.JSONArray(chats), left = new org.json.JSONArray();
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject c = a.getJSONObject(i), of = c.optJSONObject("pc");
                if (!(of != null && pcId.equals(of.optString("id")) && (c.optBoolean("waits") || c.has("refused")))) left.put(c);
            }
            return left.length() == a.length() ? null : left.toString();
        } catch (org.json.JSONException e) { return null; }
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
        address.setText(p.hosts.isEmpty() ? "" : Pcs.shown(p.hosts.get(0), p.port));
        col.addView(address);
        col.addView(text("Optional remote relay address (works away from home without a VPN):", 14, R.color.soft, false));
        EditText relayBox = field("https://your-relay.workers.dev", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        relayBox.setText(p.relay == null ? "" : p.relay);
        col.addView(relayBox);
        col.addView(button("Connect", () -> {
            String h = address.getText().toString().trim();
            String[] x = Pcs.apart(h);
            if (x == null) { state.setText("Enter an address such as 192.168.1.20."); return; }
            String rel = Relay.normalize(relayBox.getText().toString());
            if (rel == null) { state.setText("Enter a valid https:// relay address, or leave it blank."); return; }
            Pcs.setRelay(prefs, p, rel);
            Pcs.setPortAndAddress(prefs, p, x[1] == null ? Pcs.PORT : Integer.parseInt(x[1]), x[0]);
            state.setText("Checking the connection");
            check(p, state::setText);
        }));
        col.addView(button("Pair again with a new code", () -> showPairing(p, () -> showRepair(p))));
        col.addView(quiet("Back to computers", this::showPcs));
        show(col, this::showPcs);
        check(p, state::setText);
    }

    // ---- shown when the computer in use has to be paired again ----
    /** The computer answered but doesn't know this phone, or the phone's secure storage didn't keep the pairing: one tap leads to pairing again. */
    private void showUnpaired(Pcs.One p) {
        closeWeb();
        boolean lost = p.token == null || p.token.isEmpty();
        LinearLayout col = column();
        col.addView(text("Pair " + p.name + " again", 26, R.color.ink, true));
        col.addView(text(lost ? "This phone's secure storage couldn't keep the pairing, and it is never saved without protection. If this happens again, restart your phone first." : p.name + " no longer knows this phone.", 16, R.color.soft, false));
        col.addView(text("Your chats stay on your computer, and messages that you haven't sent stay on this phone.", 16, R.color.soft, false));
        col.addView(button("Pair again", () -> showPairing(p, this::showChats)));
        for (Pcs.One o : Pcs.all(prefs)) if (!o.id.equals(p.id)) col.addView(button("Use " + o.name, () -> use(o.id)));
        col.addView(quiet("All computers", this::showPcs));
        show(col, null);
    }

    // ---- chats ----
    private void showChats() {
        if (pc != null && (pc.token == null || pc.token.isEmpty())) { looking++; showUnpaired(pc); return; }
        closeWeb();
        backTo = null; hookBack(); looking++;
        if (scan != null) { scan.close(); scan = null; }
        root.removeAllViews();
        Pcs.One using = pc;
        android.content.pm.PackageInfo view = WebView.getCurrentWebViewPackage();
        try { if (view != null && Integer.parseInt(view.versionName.split("\\.")[0]) < 105) { showNote("Update needed", "This app needs a newer Android System WebView. Update it in the Play Store, then open the app again."); return; } } catch (NumberFormatException ignored) { }
        boolean hasRelay = using != null && using.relay != null && !using.relay.isEmpty();
        String host = using == null ? "phone.invalid"
                : using.works != null ? using.works
                : (Pc.cellularOnly && hasRelay) ? "relay"
                : using.hosts.isEmpty() ? (hasRelay ? "relay" : "phone.invalid") : using.hosts.get(0);
        boolean viaRelay = using != null && "relay".equals(host) && hasRelay;
        String proxyCookie = "";
        int localPort = 0;
        if (viaRelay) {
            try {
                byte[] rb = new byte[16];
                new java.security.SecureRandom().nextBytes(rb);
                StringBuilder sb = new StringBuilder();
                for (byte b : rb) sb.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
                proxyCookie = sb.toString();
                localPort = Relay.startProxy(using, proxyCookie);
                using.works = "relay";
            } catch (java.io.IOException e) {
                android.util.Log.w("BionicPhone", "startProxy failed", e);
                viaRelay = false;
                proxyCookie = "";
            }
        }
        final boolean isRelay = viaRelay;
        activeProxyKey = isRelay ? proxyCookie : "";
        final String pageHost = isRelay ? "127.0.0.1" : host;
        final String url = isRelay ? "http://127.0.0.1:" + localPort : using != null ? "https://" + Pc.authority(using, host) : "https://" + host + ":" + Pcs.PORT;
        origin = isRelay ? "relay" : host;
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT); // the PC decides: its pages are always checked, only pictures are kept
        web.addJavascriptInterface(new Phone(using), "Phone");
        web.setHapticFeedbackEnabled(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                String[] want = p.getAcceptTypes();
                boolean photos = want != null && want.length > 0 && want[0] != null && want[0].startsWith("image/");
                if (photos && p.isCaptureEnabled()) { if (checkSelfPermission("android.permission.CAMERA") == android.content.pm.PackageManager.PERMISSION_GRANTED) takePhoto(); else requestPermissions(new String[]{"android.permission.CAMERA"}, SHOOT); return true; }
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
        web.setWebViewClient(new WebViewClient() {
            private String normHost(String h) { return h != null && h.startsWith("[") && h.endsWith("]") ? h.substring(1, h.length() - 1) : h; }
            // The screens come from the phone, so they open at once and also without a connection. Everything else is asked from the computer.
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return "GET".equals(r.getMethod()) && pageHost.equals(normHost(r.getUrl().getHost())) ? Screens.get(MainActivity.this, using, r.getUrl().getPath()) : null; }
            @Override public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                boolean ours = false;
                try {
                    String errHost = normHost(Uri.parse(error.getUrl()).getHost());
                    SslCertificate c = error.getCertificate();
                    ours = !isRelay && using != null && host.equals(errHost) && c.getX509Certificate() != null && Pairing.fingerprint(c.getX509Certificate()).equals(using.id);
                } catch (Exception ignored) { }
                if (ours) handler.proceed();
                else handler.cancel(); // another computer has this address now; the search for ours goes on
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (using != null && u.toString().startsWith(url + "/")) return false;
                if ("https".equals(u.getScheme()) && r.hasGesture())
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (using == null) { web.loadUrl(url + "/"); return; }
        if (isRelay) {
            cm.setAcceptThirdPartyCookies(web, true);
            cm.setCookie(url, "bproxy=" + proxyCookie + "; Path=/; HttpOnly; SameSite=Lax", ok -> { cm.flush(); if (web == current) web.loadUrl(url + "/"); });
        } else {
            // session cookie (no Max-Age/Expires) and never flushed, so the token stays in WebView memory and is not written to the cookie store on disk; the only persistent copy is the key-store-sealed entry in Pcs
            cm.setCookie(url, "bp=" + using.token + "; Path=/; Secure; HttpOnly; SameSite=Strict", ok -> { if (web == current) web.loadUrl(url + "/"); });
        }
        new Thread(() -> {
            String now = null; boolean gone = false;
            try {
                if (isRelay) {
                    String lan = Pc.cellularOnly ? null : Pc.reachLanQuick(prefs, using);
                    if (lan == null) Pc.tryRelay(prefs, using); // the computer may be moving to another relay: this is how a phone that is away hears of it
                    now = lan != null ? lan : "relay";
                } else {
                    now = Pc.reach(prefs, using);
                }
            } catch (Pc.Unpaired e) { gone = true; }
            if (web != current) return; // switched again meanwhile
            if (gone) { runOnUiThread(() -> { if (web == current) showUnpaired(using); }); return; }
            if (now == null) return; // the page itself keeps trying
            boolean moved = !now.equals(origin), newer = Screens.update(this, prefs, using);
            runOnUiThread(() -> { if (web != current || TalkService.going()) return; // a conversation wins over a move or a reload: the page keeps trying on its own
                if (moved) showChats(); else if (newer) web.reload(); });
        }).start();
    }
    private void showNote(String title, String words) { LinearLayout col = column(); col.addView(text(title, 26, R.color.ink, true)); col.addView(text(words, 16, R.color.soft, false)); show(col, null); }

    private void closeWeb() { activeProxyKey = ""; Relay.stopProxy(); pageReady = pageBack = false; TalkService.stop(this); if (voice != null) { voice.converse(false, null); voice.hush(); } if (web != null) { root.removeView(web); web.destroy(); web = null; } hookBack(); }
    @Override protected void onStop() {
        // Keep an eye on a running task only while you're away from the app, and only if there is one.
        if (!WatchService.WORK.isEmpty() && prefs.getBoolean("notify", false) && mayNotify() && !isChangingConfigurations())
            WatchService.start(this);
        visible = showing = false;
        super.onStop();
    }
    @Override protected void onStart() { super.onStart(); showing = true; WatchService.stop(this); if (!visible) { visible = true; keepUp(); } }
    @Override protected void onPause() {
        if (recorder != null) endRecording(false, "Recording stopped because you left the app");
        super.onPause();
        boolean talking = TalkService.going(); // a conversation still going: its microphone and its streaming must go on while the app is away
        if (!talking) { voice.stopListening(false); voice.converse(false, null); }
        if (web != null && !talking) web.onPause();
    }
    @Override protected void onResume() { super.onResume(); getSystemService(android.app.NotificationManager.class).cancelAll(); if (web != null) { web.onResume(); tell("back", "null"); } }
    @Override protected void onDestroy() { if (netCallback != null) try { getSystemService(android.net.ConnectivityManager.class).unregisterNetworkCallback(netCallback); } catch (Exception ignored) { } TalkService.stop(this); voice.close(); if (scan != null) scan.close(); looking++; closeWeb(); if (instance == this) instance = null; super.onDestroy(); }
    @SuppressWarnings("deprecation") @Override public void onBackPressed() { if (backTo != null) backTo.run(); else if (web != null && pageBack) web.evaluateJavascript("history.back()", null); else super.onBackPressed(); }

    // ---- small view helpers ----
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private void show(View v, Runnable back) { backTo = back; hookBack(); if (scan != null) { scan.close(); scan = null; } root.removeAllViews(); ScrollView s = new ScrollView(this); s.setFillViewport(true); s.addView(v); root.addView(s); }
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
        if (sp >= 26 && android.os.Build.VERSION.SDK_INT >= 28) v.setAccessibilityHeading(true);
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
