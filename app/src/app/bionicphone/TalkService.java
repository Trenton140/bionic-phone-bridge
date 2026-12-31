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

    private static volatile boolean wanted, alive; // changed on the main thread only
    private static volatile boolean known; // the page says when a conversation ends. An older one doesn't, and then nothing would ever stop this
    private static volatile TalkService instance;
    private static volatile String lastText = "Listening. Just talk";
    private static volatile boolean muted, canMute = true;

    private PowerManager.WakeLock awake;

    /** Gives false when Android would not let it start, so nothing pretends to keep going in the background. */
    static boolean start(Context c) {
        if (!known) return false;
        if (wanted && alive) return true; // the microphone opens again after a mute, maybe with the app put away: then a new start isn't allowed, and not needed
        wanted = true;
        try { c.startForegroundService(new Intent(c, TalkService.class)); return true; }
        catch (RuntimeException e) { wanted = false; android.util.Log.w("BionicPhone", "starting the conversation service", e); return false; }
    }
    static void stop(Context c) { wanted = known = false; if (alive) c.stopService(new Intent(c, TalkService.class)); }
    /** A conversation is going, also while it is muted, thinking or paused. */
    static boolean going() { return wanted; }

    /** The page says what it is doing. Only a change posts again, and the last words are kept for the next start. Called from the page's thread, so posting goes back to the main one. */
    static void status(String text, boolean isMuted, boolean canMuteNow) {
        known = true;
        if (text == null || text.isEmpty()) return;
        if (text.equals(lastText) && isMuted == muted && canMuteNow == canMute) return;
        lastText = text; muted = isMuted; canMute = canMuteNow;
        TalkService s = instance; if (s != null && alive) new Handler(Looper.getMainLooper()).post(s::show);
    }
    /** Only the words change. Asking for the microphone again from the background could be refused. */
    private void show() { if (!alive || !wanted) return; getSystemService(NotificationManager.class).notify(ID, build()); hold(canMute); }
    /** Keeps the phone awake while there is something to hear or say. A paused conversation waits for you, so the phone may sleep. */
    private void hold(boolean on) {
        try {
            if (on && awake == null) { awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bionicphone:talk"); awake.acquire(2 * 60 * 60 * 1000L); }
            else if (!on && awake != null) { awake.release(); awake = null; }
        } catch (RuntimeException ignored) { }
    }

    private boolean post() {
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(ID, build());
            return true;
        }
        catch (RuntimeException e) { // the microphone right was taken away: without it there is no background conversation to keep
            android.util.Log.w("BionicPhone", "showing the conversation notification", e);
            wanted = false; stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return false;
        }
    }

    /** Android doesn't let an app that is put away open the clock, and doesn't say so. One tap does it. */
    static void timer(Context c, Intent set, int seconds, String label) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel("timer", "Timers to start", NotificationManager.IMPORTANCE_HIGH));
        String length = seconds % 60 == 0 ? seconds / 60 + " min" : seconds + " s";
        m.notify(ID + 10, new Notification.Builder(c, "timer").setSmallIcon(R.drawable.note).setContentTitle("Tap to start the timer").setContentText(label == null || label.isEmpty() ? length : label + ", " + length)
                .setAutoCancel(true).setColor(c.getColor(R.color.accent)).setContentIntent(PendingIntent.getActivity(c, ID + 10, set, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build());
    }
    static void channels(Context c) {
        NotificationChannel w = new NotificationChannel("conversation", "A conversation in progress", NotificationManager.IMPORTANCE_DEFAULT); // lower ones are tucked away under "Silent"
        w.setShowBadge(false); w.setSound(null, null); w.enableVibration(false);
        c.getSystemService(NotificationManager.class).createNotificationChannel(w);
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        channels(this);
        instance = this;
        if (!post()) return START_NOT_STICKY; // always first, also when it is already over: Android crashes an app whose service doesn't show itself
        if (!wanted) { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY; }
        alive = true;
        hold(canMute); // or the streaming pauses when the screen goes off
        return START_NOT_STICKY; // the conversation lives in the page, so a restarted service would have nothing to keep going
    }

    private Notification build() {
        PendingIntent mute = PendingIntent.getBroadcast(this, ID + 1, new Intent(this, TalkReceiver.class).setAction(ACTION_MUTE), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent end = PendingIntent.getBroadcast(this, ID + 2, new Intent(this, TalkReceiver.class).setAction(ACTION_END), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, "conversation").setSmallIcon(R.drawable.note).setContentText(lastText).setCategory(Notification.CATEGORY_CALL)
                .setOngoing(true).setOnlyAlertOnce(true).setColor(getColor(R.color.accent))
                .setContentIntent(PendingIntent.getActivity(this, ID, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        if (canMute) b.addAction(new Notification.Action.Builder(null, muted ? "Unmute" : "Mute", mute).build()); // the button on screen is hidden while paused, so is this one
        // Like a phone call: it stays on top, with its buttons in view.
        if (Build.VERSION.SDK_INT >= 31) b.setStyle(Notification.CallStyle.forOngoingCall(new Person.Builder().setName("Talking with the model").setImportant(true).build(), end));
        else b.setContentTitle("Talking with the model").addAction(new Notification.Action.Builder(null, "End", end).build());
        return b.build();
    }

    @Override public void onTaskRemoved(Intent root) { // swiped away: the page is going too, so do not leave a notification for a conversation that is over
        wanted = false; stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onDestroy() {
        hold(false); alive = false; if (instance == this) instance = null;
        super.onDestroy();
    }
}
