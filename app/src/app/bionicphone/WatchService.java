package app.bionicphone;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import java.util.*;
import org.json.*;

/** Runs only while the model is working and the app is closed. Says when a chat finishes or needs an answer, then stops. */
public class WatchService extends Service {
    private static final int ONGOING = 1;
    /** Chats still going on, by computer and then by chat. Kept while you switch computers, so each one can tell you when it finishes. */
    static final Map<String, Map<String, JSONObject>> WORK = new java.util.concurrent.ConcurrentHashMap<>();
    static void busy(String pc, String json) {
        try { Map<String, JSONObject> m = byId(new JSONArray(json)); if (m.isEmpty()) WORK.remove(pc); else WORK.put(pc, m); } catch (JSONException ignored) { }
    }
    private final Set<String> asked = Collections.synchronizedSet(new HashSet<>());
    private final List<Thread> workers = Collections.synchronizedList(new ArrayList<>());
    private volatile boolean running;
    private NotificationManager nm;
    private static boolean wanted, alive; // both only used on the main thread

    static void start(Context c) {
        wanted = true;
        try { c.startForegroundService(new Intent(c, WatchService.class)); } catch (RuntimeException e) { wanted = false; }
    }
    /** Android requires a started service to show itself before it may stop, so one that is still starting stops itself. */
    static boolean on() { return alive; }
    static void stop(Context c) { wanted = false; if (alive) c.stopService(new Intent(c, WatchService.class)); }

    static void channels(Context c) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel("ask", "The model needs your answer", NotificationManager.IMPORTANCE_HIGH));
        m.createNotificationChannel(new NotificationChannel("done", "The model finished", NotificationManager.IMPORTANCE_DEFAULT));
        NotificationChannel w = new NotificationChannel("watch", "While the model is working", NotificationManager.IMPORTANCE_LOW);
        w.setShowBadge(false);
        m.createNotificationChannel(w);
    }
    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        nm = getSystemService(NotificationManager.class);
        channels(this);
        Notification n = ongoing("Checking on the model");
        if (Build.VERSION.SDK_INT >= 29) startForeground(ONGOING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        alive = true;
        if (!wanted) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(id); return START_NOT_STICKY; }
        if (running) return START_NOT_STICKY;
        running = true;
        int startId = id;
        List<Thread> each = new ArrayList<>();
        SharedPreferences prefs = getSharedPreferences("pc", MODE_PRIVATE);
        for (String pc : WORK.keySet()) { Pcs.One p = Pcs.get(prefs, pc); if (p != null) each.add(new Thread(() -> watch(prefs, p), "watch")); else WORK.remove(pc); }
        workers.clear(); workers.addAll(each);
        for (Thread t : each) t.start();
        new Thread(() -> {
            for (Thread t : each) try { t.join(); } catch (InterruptedException ignored) { }
            running = false;
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf(startId);
        }).start();
        return START_NOT_STICKY;
    }

    private void watch(SharedPreferences prefs, Pcs.One pc) {
        PowerManager.WakeLock awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bionicphone:watch"); // or the checks pause while the screen is off
        awake.acquire(6 * 3600000L);
        try { watch0(prefs, pc); } finally { if (awake.isHeld()) awake.release(); }
    }
    private void watch0(SharedPreferences prefs, Pcs.One pc) {
        Map<String, JSONObject> working = new LinkedHashMap<>(WORK.getOrDefault(pc.id, Collections.emptyMap()));
        String on = Pcs.all(prefs).size() > 1 ? " on " + pc.name : "";
        long lastOk = SystemClock.elapsedRealtime(), waitingSince = 0;
        int quiet = 0, missed = 0;
        while (running) {
            try {
                JSONObject d = Pc.get(prefs, pc, "/api/watch");
                if (!running) return;
                lastOk = SystemClock.elapsedRealtime(); missed = 0;
                Map<String, JSONObject> now = byId(d.getJSONArray("working")), recent = byId(d.getJSONArray("recent"));
                JSONArray asks = d.getJSONArray("asks");
                Set<String> waiting = new HashSet<>();
                for (int i = 0; i < asks.length(); i++) {
                    JSONObject q = asks.getJSONObject(i);
                    waiting.add(q.getString("id"));
                    if (asked.add(q.getString("key"))) tell(pc, "ask", q, "The model needs your answer" + on, q.optString("text") + (q.optString("folder").isEmpty() ? "" : "\nFolder: " + q.optString("folder")));
                }
                boolean finished = false;
                for (Iterator<JSONObject> it = working.values().iterator(); it.hasNext(); ) {
                    JSONObject was = it.next();
                    String id = was.getString("id");
                    if (now.containsKey(id) || waiting.contains(id)) continue;
                    it.remove();
                    finished = true;
                    JSONObject r = recent.containsKey(id) ? recent.get(id) : was;
                    tell(pc, "done", r, r.optString("title", "The model finished") + (on.isEmpty() ? "" : "," + on), r.optString("preview", "The model finished"));
                }
                working.putAll(now);
                for (String id : waiting) if (recent.containsKey(id)) working.put(id, recent.get(id));
                if (working.isEmpty()) WORK.remove(pc.id); else WORK.put(pc.id, new LinkedHashMap<>(working));
                if (now.isEmpty() && waiting.isEmpty()) { if (finished || ++quiet >= 2) break; } else quiet = 0;
                waitingSince = now.isEmpty() && !waiting.isEmpty() ? (waitingSince == 0 ? lastOk : waitingSince) : 0;
                if (waitingSince > 0 && lastOk - waitingSince > 30 * 60000) break;
                String title = now.isEmpty() ? null : now.values().iterator().next().optString("title");
                nm.notify(ONGOING, ongoing((title != null ? "Working on: " + title : waiting.isEmpty() ? "Checking on the model" : "Waiting for your answer") + (on.isEmpty() ? "" : "," + on)));
            } catch (Pc.Unpaired e) { WORK.remove(pc.id); break;
            } catch (Exception e) {
                if (++missed > 8 && SystemClock.elapsedRealtime() - lastOk > 10 * 60000) { WORK.remove(pc.id); tell(pc, "done", new JSONObject(), "Lost touch with " + pc.name, "Open the app to check on the model."); break; }
            }
            try { Thread.sleep(waitingSince > 0 ? 12000 : 5000); } catch (InterruptedException e) { break; }
        }
    }
    static Map<String, JSONObject> byId(JSONArray a) throws JSONException {
        Map<String, JSONObject> m = new LinkedHashMap<>();
        for (int i = 0; i < a.length(); i++) m.put(a.getJSONObject(i).getString("id"), a.getJSONObject(i));
        return m;
    }
    private static PendingIntent opens(Context c, Pcs.One pc, JSONObject chat, int code) {
        Intent i = new Intent(c, MainActivity.class).setAction("app.bionicphone.OPEN").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        i.putExtra("from", Pcs.intentSecret(c.getSharedPreferences("pc", MODE_PRIVATE)));
        if (pc != null) i.putExtra("pc", pc.id);
        if (chat != null && chat.has("id")) i.putExtra("chat", chat.toString());
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    private Notification ongoing(String text) {
        return new Notification.Builder(this, "watch").setSmallIcon(R.drawable.note).setContentTitle("The model is busy").setContentText(text)
                .setOngoing(true).setOnlyAlertOnce(true).setColor(getColor(R.color.accent)).setContentIntent(opens(this, null, null, ONGOING)).build();
    }
    private void tell(Pcs.One pc, String channel, JSONObject chat, String title, String text) { tell(this, nm, pc, channel, chat, title, text); }
    static void tell(Context c, NotificationManager nm, Pcs.One pc, String channel, JSONObject chat, String title, String text) {
        // floorMod, not %: a negative rest could give the number of the ongoing notification.
        int code = 100 + Math.floorMod((pc.id + channel + chat.optString("id")).hashCode(), 999900);
        JSONObject brief = new JSONObject();
        try { if (chat.has("id") && chat.has("project")) brief.put("id", chat.get("id")).put("project", chat.get("project")).put("title", chat.optString("title")); } catch (JSONException ignored) { }
        Notification.Builder b = new Notification.Builder(c, channel).setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text)).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setAutoCancel(true).setColor(c.getColor(R.color.accent)).setContentIntent(opens(c, pc, brief, code));
        // Short commands can be answered right here, once the phone is unlocked. Long ones open the app, so you always see all of it.
        JSONArray may = chat.optJSONArray("choices");
        String said = chat.optString("text"), off = chat.optString("off"); // off: this phone may not answer right now
        if ("ask".equals(channel) && !off.isEmpty()) b.setStyle(new Notification.BigTextStyle().bigText(text + "\n" + ("away".equals(off) ? "Approvals from away are off, so answer this in Bionic on your PC." : "Answering from phones is off, so answer this in Bionic on your PC.")));
        if ("ask".equals(channel) && Build.VERSION.SDK_INT >= 31 && may != null && may.length() == 2 && chat.optInt("yes", -1) == 0 && chat.optInt("no", -1) == 1 && !chat.optBoolean("cut") && said.length() <= 220 && said.split("\n", -1).length <= 4)
            for (int n = 1; n >= 0; n--) {
                Intent i = new Intent(c, AnswerReceiver.class).setAction("answer." + n + "." + chat.optString("key")).putExtra("pc", pc.id).putExtra("project", chat.optString("project", "-")).putExtra("id", chat.optString("id")).putExtra("key", chat.optString("key")).putExtra("choice", n).putExtra("code", code);
                b.addAction(new Notification.Action.Builder(null, n == 0 ? "Allow" : "Don't allow", PendingIntent.getBroadcast(c, code + n, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).setAuthenticationRequired(true).build());
            }
        nm.notify(code, b.build());
    }
    @Override public void onTimeout(int startId, int type) { running = false; synchronized (workers) { for (Thread t : workers) t.interrupt(); } stopSelf(startId); }
    @Override public void onDestroy() { running = false; alive = false; synchronized (workers) { for (Thread t : workers) t.interrupt(); } super.onDestroy(); }
}
