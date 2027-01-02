package app.bionicphone;

import ai.onnxruntime.*;
import android.content.Context;
import android.os.*;
import android.util.Log;
import java.io.*;
import java.nio.FloatBuffer;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BooleanSupplier;

/**
 * Smart Turn v3 by Daily/Pipecat: hears from how you said it whether you're done or only thinking. It runs on this phone; the sound goes nowhere.
 * It is only ever a help. Without it, or when it is late, Pause judges by the words, as the app did before.
 */
final class Turn {
    interface Said { void done(double how); }
    private static final ScheduledThreadPoolExecutor WORK = new ScheduledThreadPoolExecutor(1, r -> { Thread t = new Thread(r, "smart turn"); t.setDaemon(true); return t; });
    private static OrtSession model; private static ScheduledFuture<?> rest; private static int slow; // only on WORK
    private static volatile boolean ready, broken; private static volatile boolean wanted = true;
    private Turn() { }

    static boolean can() { return !broken && Build.VERSION.SDK_INT >= 33; }
    static void want(boolean on) { wanted = on; }
    static boolean on() { return wanted && ready && !broken; }

    /** Loading takes a moment, so it starts together with the microphone. Until then the words decide. */
    static void warm(Context c) {
        if (!wanted || !can()) return;
        Context app = c.getApplicationContext();
        WORK.execute(() -> {
            if (rest != null) { rest.cancel(false); rest = null; }
            if (model != null || broken) return;
            // A fault inside the library can't be caught: it takes the whole app down. So a mark is made first. Two that were never cleared, and this version of the app does without.
            File mark = new File(app.getNoBackupFilesDir(), "smart-turn-" + MainActivity.VERSION);
            if (mark.length() >= 2) { broken = true; Log.w("BionicPhone", "smart turn is off: it stopped the app before"); return; }
            try (FileOutputStream m = new FileOutputStream(mark, true)) { m.write(1); } catch (IOException e) { fail(e); return; }
            try (InputStream in = app.getAssets().open("smart-turn.onnx"); OrtSession.SessionOptions o = new OrtSession.SessionOptions()) {
                o.setIntraOpNumThreads(2); o.setInterOpNumThreads(1); o.setCPUArenaAllocator(false); o.addConfigEntry("session.intra_op.allow_spinning", "0"); // no waiting at full speed: it works a moment and then rests
                long t = SystemClock.elapsedRealtime(); model = OrtEnvironment.getEnvironment().createSession(in.readAllBytes(), o);
                judge(new short[Mel.SOUND / 2]); // the first time is slower than the rest
                slow = 0; ready = true; Log.i("BionicPhone", "smart turn ready in " + (SystemClock.elapsedRealtime() - t) + " ms");
                close(mark);
            } catch (Throwable e) { fail(e); close(mark); } // also a phone that can't load the library, or is out of memory
        });
    }
    /** The conversation is over or muted. It gives its memory back if nothing follows within a minute. */
    static void rest() { WORK.execute(() -> { if (rest != null) rest.cancel(false); rest = WORK.schedule(() -> { rest = null; close(); }, 60, TimeUnit.SECONDS); }); }
    private static void close() { ready = false; OrtSession m = model; model = null; if (m != null) try { m.close(); } catch (OrtException | RuntimeException ignored) { } }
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
    private static double judge(short[] pcm) throws OrtException {
        try (OnnxTensor in = OnnxTensor.createTensor(OrtEnvironment.getEnvironment(), FloatBuffer.wrap(Mel.of(pcm)), new long[]{1, Mel.TONES, Mel.TIMES});
             OrtSession.Result out = model.run(Collections.singletonMap("input_features", in))) { return ((OnnxTensor) out.get(0)).getFloatBuffer().get(0); }
    }
}
