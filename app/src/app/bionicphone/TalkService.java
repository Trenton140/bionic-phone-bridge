package app.bionicphone;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;

/** Keeps a conversation going while the app is put away. The page still runs the conversation; this only keeps the microphone, the process and a wake lock alive, and shows Mute and End in the notification. Started while the app is on screen, because Android will not let a backgrounded app start a microphone service. */
public class TalkService extends Service {
    static final int ID = 2; // 1 is WatchService's ongoing notification
    static final String ACTION_MUTE = "app.bionicphone.TALK_MUTE";
    static final String ACTION_END = "app.bionicphone.TALK_END";

    private static volatile boolean wanted, alive; // both only used on the main thread
    private static volatile TalkService instance;
    private static volatile String lastText = "Listening. Just talk";
    private static volatile boolean muted, canMute = true;

    private PowerManager.WakeLock awake;

    /** Gives false when Android would not let it start, so nothing pretends to keep going in the background. */
    static boolean start(Context c) {
        wanted = true;
        try { c.startForegroundService(new Intent(c, TalkService.class)); return true; }
        catch (RuntimeException e) { wanted = false; android.util.Log.w("BionicPhone", "starting the conversation service", e); return false; }
    }
    static void stop(Context c) { wanted = false; if (alive) c.stopService(new Intent(c, TalkService.class)); }
    static boolean on() { return alive; }

    /** The page says what it is doing. Only a change posts again, and the last words are kept for the next start. Called from the page's thread, so posting goes back to the main one. */
    static void status(String text, boolean isMuted, boolean canMuteNow) {
        if (text == null || text.isEmpty()) return;
        if (text.equals(lastText) && isMuted == muted && canMuteNow == canMute) return;
        lastText = text; muted = isMuted; canMute = canMuteNow;
        TalkService s = instance; if (s != null && alive) new Handler(Looper.getMainLooper()).post(s::post);
    }
    /** Puts the notification back after onResume cleared it. */
    static void refresh() { TalkService s = instance; if (s != null && alive) s.post(); }

    private int type() {
        // The microphone type exists only since Android 13, and startForeground may only use types declared in the manifest.
        return Build.VERSION.SDK_INT >= 33 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
    }
    private boolean post() {
        try { startForeground(ID, build(), type()); return true; }
        catch (RuntimeException e) { // the microphone right was taken away: without it there is no background conversation to keep
            android.util.Log.w("BionicPhone", "showing the conversation notification", e);
            wanted = false; stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return false;
        }
    }

    static void channels(Context c) {
        NotificationChannel w = new NotificationChannel("talk", "A conversation in progress", NotificationManager.IMPORTANCE_LOW);
        w.setShowBadge(false);
        c.getSystemService(NotificationManager.class).createNotificationChannel(w);
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        channels(this);
        instance = this;
        if (!post()) return START_NOT_STICKY; // show itself before anything else, or Android stops a started service
        if (!wanted) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY; }
        alive = true;
        try {
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bionicphone:talk");
            if (!awake.isHeld()) awake.acquire(); // or the streaming pauses when the screen goes off
        } catch (RuntimeException ignored) { }
        return START_NOT_STICKY; // the conversation lives in the page, so a restarted service would have nothing to keep going
    }

    private Notification build() {
        PendingIntent mute = PendingIntent.getBroadcast(this, ID + 1, new Intent(ACTION_MUTE).setPackage(getPackageName()), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent end = PendingIntent.getBroadcast(this, ID + 2, new Intent(ACTION_END).setPackage(getPackageName()), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, "talk").setSmallIcon(R.drawable.note).setContentTitle("Talking with the model")
                .setContentText(lastText).setStyle(new Notification.BigTextStyle().bigText(lastText))
                .setOngoing(true).setOnlyAlertOnce(true).setColor(getColor(R.color.accent))
                .setContentIntent(PendingIntent.getActivity(this, ID, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        if (canMute) b.addAction(new Notification.Action.Builder(null, muted ? "Unmute" : "Mute", mute).build()); // the button on screen is hidden while paused, so is this one
        b.addAction(new Notification.Action.Builder(null, "End", end).build());
        return b.build();
    }

    @Override public void onTaskRemoved(Intent root) { // swiped away: the page is going too, so do not leave a notification for a conversation that is over
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onTimeout(int startId, int type) { stopSelf(); }
    @Override public void onDestroy() {
        if (awake != null && awake.isHeld()) awake.release();
        awake = null; alive = false; if (instance == this) instance = null;
        super.onDestroy();
    }
}
