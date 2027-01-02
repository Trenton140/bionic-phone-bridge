package app.bionicphone;

import android.content.Context;
import android.os.*;
import android.util.Log;
import java.io.*;
import java.nio.FloatBuffer;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;
import java.util.function.ToDoubleFunction;

/**
 * Smart Turn v3 by Daily/Pipecat: hears from how you said it whether you're done or only thinking. It runs on this phone; the sound goes nowhere.
 * You get it with one tap (TurnFiles). It is only ever a help. Without it, or when it is late, Pause judges by the words, as the app did before.
 */
final class Turn {
    interface Said { void done(double how); }
    private static final ScheduledThreadPoolExecutor WORK = new ScheduledThreadPoolExecutor(1, r -> { Thread t = new Thread(r, "smart turn"); t.setDaemon(true); return t; });
    private static ToDoubleFunction<FloatBuffer> model; private static ScheduledFuture<?> rest; private static int slow; // only on WORK
    private static volatile boolean ready, broken; private static volatile boolean wanted = true;
    private Turn() { }

    static boolean can() { return Build.VERSION.SDK_INT >= 33 && TurnFiles.exist(); }
    static void want(boolean on) { wanted = on; }
    static boolean on() { return wanted && ready && !broken; }

    // ---- getting it ----
    private static Thread getting; private static volatile int percent = -1; private static volatile String problem = "";
    /** For the page: no (not on this phone), none, getting, ready or broken. */
    static String info(Context c) {
        String s = !can() ? "no" : percent >= 0 ? "getting" : !TurnFiles.here(c) ? "none" : broken ? "broken" : "ready";
        return "{\"state\":\"" + s + "\",\"mb\":" + TurnFiles.mb() + ",\"percent\":" + Math.max(0, percent) + ",\"problem\":\"" + problem + "\"}";
    }
    /** then: runs at every step, and once more when it is over. */
    static synchronized void get(Context c, Runnable then) {
        if (!can() || getting != null) return; Context app = c.getApplicationContext(); percent = 0; problem = "";
        Thread t = new Thread(() -> {
            String why = ""; try { TurnFiles.get(app, p -> { if (getting == Thread.currentThread()) { percent = p; then.run(); } }); }
            catch (IOException | RuntimeException e) { why = "full".equals(e.getMessage()) || app.getNoBackupFilesDir().getUsableSpace() < 5_000_000 ? "full" : "failed"; Log.w("BionicPhone", "smart turn: " + e); }
            synchronized (Turn.class) { if (getting != Thread.currentThread()) return; getting = null; percent = -1; problem = why; if (why.isEmpty()) { broken = false; mark(app).delete(); } }
            then.run();
        }, "get smart turn");
        getting = t; t.start(); then.run();
    }
    /** Stops getting it, or removes it. */
    static synchronized void drop(Context c, Runnable then) {
        Context app = c.getApplicationContext(); Thread t = getting; getting = null; percent = -1; problem = ""; if (t != null) t.interrupt();
        WORK.execute(() -> { try { if (t != null) t.join(25000); } catch (InterruptedException e) { return; } synchronized (Turn.class) { if (getting != null) return; } close(); broken = false; TurnFiles.drop(app); mark(app).delete(); then.run(); });
    }
    private static File mark(Context c) { return new File(c.getNoBackupFilesDir(), "smart-turn-" + MainActivity.VERSION); }

    private static ClassLoader loader; // one for as long as the app lives: a library can't be loaded by two
    @SuppressWarnings("unchecked") private static ToDoubleFunction<FloatBuffer> open(Context c) throws Exception {
        File dir = TurnFiles.dir(c); if (loader == null) loader = new dalvik.system.PathClassLoader(c.getApplicationInfo().sourceDir, dir.getPath(), Object.class.getClassLoader());
        java.lang.reflect.Constructor<?> n = Class.forName("app.bionicphone.TurnModel", true, loader).getDeclaredConstructor(String.class); n.setAccessible(true);
        return (ToDoubleFunction<FloatBuffer>) n.newInstance(new File(dir, TurnFiles.MODEL).getPath());
    }

    /** Loading takes a moment, so it starts together with the microphone. Until then the words decide. */
    static void warm(Context c) {
        if (!wanted || !can() || broken) return;
        Context app = c.getApplicationContext();
        WORK.execute(() -> {
            if (rest != null) { rest.cancel(false); rest = null; }
            if (model != null || broken || !TurnFiles.here(app)) return;
            // A fault inside the library can't be caught: it takes the whole app down. So a mark is made first. Two that were never cleared, and this version of the app does without.
            File mark = mark(app);
            if (mark.length() >= 2) { broken = true; Log.w("BionicPhone", "smart turn is off: it stopped the app before"); return; }
            try (FileOutputStream m = new FileOutputStream(mark, true)) { m.write(1); } catch (IOException e) { fail(e); return; }
            try {
                long t = SystemClock.elapsedRealtime(); model = open(app);
                judge(new short[Mel.SOUND / 2]); // the first time is slower than the rest
                slow = 0; ready = true; Log.i("BionicPhone", "smart turn ready in " + (SystemClock.elapsedRealtime() - t) + " ms");
            } catch (Throwable e) { fail(e.getCause() != null ? e.getCause() : e); } // also a phone that can't load the library, or is out of memory
            close(mark);
        });
    }
    /** The conversation is over or muted. It gives its memory back if nothing follows within a minute. */
    static void rest() { WORK.execute(() -> { if (rest != null) rest.cancel(false); rest = WORK.schedule(() -> { rest = null; close(); }, 60, TimeUnit.SECONDS); }); }
    private static void close() { ready = false; ToDoubleFunction<FloatBuffer> m = model; model = null; if (m != null) try { ((Closeable) m).close(); } catch (IOException | RuntimeException ignored) { } }
    private static void close(File mark) { if (!mark.delete()) Log.w("BionicPhone", "the mark stays"); }
    private static void fail(Throwable e) { broken = true; Log.w("BionicPhone", "smart turn is off: " + e); close(); }

    /** Answers on its own thread, or never. stale: you went on speaking in the meantime, so the question is no longer needed. */
    static void ask(short[] pcm, BooleanSupplier stale, Said then) {
        if (!on()) return;
        WORK.execute(() -> {
            if (model == null || stale.getAsBoolean()) return;
            try {
                long t = SystemClock.elapsedRealtime(); double how = judge(pcm); long took = SystemClock.elapsedRealtime() - t;
                if (Log.isLoggable("BionicPhone", Log.DEBUG)) Log.d("BionicPhone", String.format(Locale.ROOT, "smart turn %.2f in %d ms", how, took));
                slow = took > 600 ? slow + 1 : 0; if (slow >= 4) { fail(new TimeoutException("too slow on this phone")); return; } // then it only costs battery
                if (how >= 0 && how <= 1) then.done(how);
            } catch (Throwable e) { fail(e); }
        });
    }
    private static double judge(short[] pcm) { return model.applyAsDouble(FloatBuffer.wrap(Mel.of(pcm))); }
}
