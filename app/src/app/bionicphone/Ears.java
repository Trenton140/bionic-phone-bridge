package app.bionicphone;

import android.app.Activity;
import android.content.Intent;
import android.media.*;
import android.media.audiofx.*;
import android.os.*;
import android.speech.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONObject;

/**
 * Listens during a whole conversation with one open microphone, so nothing beeps between sentences and you can cut in.
 * It finds where you speak by loudness. Only those parts go to Android's speech recognition; the rest is thrown away at once.
 */
final class Ears {
    interface Mouth { double loud(); boolean speaking(); boolean busy(); long left(); void pause(); void resume(); void hush(); String words(); }
    static final int RATE = 16000, FRAME = 320; // 20 ms
    /** Recognition from sound that an app brings itself exists since Android 13. */
    static boolean can(Activity a) { return Build.VERSION.SDK_INT >= 33 && SpeechRecognizer.isRecognitionAvailable(a); }

    private static final Handler UI = new Handler(Looper.getMainLooper()); // not the window's view: this must go on while the app is away
    private final Activity a; private final VoiceBox.Tell page; private final Mouth mouth;
    private volatile boolean on; private Thread thread;
    private SpeechRecognizer rec; private volatile Said now; // main thread
    Ears(Activity a, VoiceBox.Tell page, Mouth mouth) { this.a = a; this.page = page; this.mouth = mouth; }

    /** One stretch of speech. */
    private static final class Said {
        final BlockingQueue<short[]> sound = new LinkedBlockingQueue<>(); final ByteArrayOutputStream all = new ByteArrayOutputStream();
        final boolean over; // you spoke while the answer was being read
        volatile boolean cut, done; volatile String part = ""; ParcelFileDescriptor out, in; volatile boolean broken, ended;
        Said(boolean over) { this.over = over; }
        void add(short[] f) { sound.add(f); if (all.size() < RATE * 2 * 40) for (short s : f) { all.write(s); all.write(s >> 8); } }
    }
    private static final short[] END = new short[0];

    void start(InputStream instead) { if (on) return; on = true; thread = new Thread(() -> run(instead), "ears"); thread.start(); }
    private volatile Said last; // the microphone is closed, but these words are still being recognized
    private boolean gone(Said s) { return !on && s != last; }
    private void forget() { last = null; if (rec != null) { rec.cancel(); rec.destroy(); rec = null; } }
    /** keep: for muting. The microphone closes at once, but what you said before that still counts, down to its last word. Pausing and ending throw it away. */
    void stop(boolean keep) {
        synchronized (this) { on = false; } // from here on, the thread can't hold the voice anymore
        Said s = now; now = null;
        if (keep && s != null && !s.done && !s.over) { last = s; s.ended = true; s.sound.add(END); UI.postDelayed(() -> { if (last == s) { late(s); forget(); } }, 2500); return; }
        if (s != null) { s.done = true; s.sound.add(END); shut(s); }
        mouth.resume(); // it may have stopped to hear you out
        a.runOnUiThread(() -> { if (rec != null) { rec.cancel(); rec.destroy(); rec = null; } });
    }
    boolean open() { return on; }

    // ---- finding speech ----
    private void run(InputStream instead) {
        AudioRecord mic = null; AcousticEchoCanceler echo = null; NoiseSuppressor calm = null;
        try {
            if (instead == null) {
                int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, FRAME * 2 * 20));
                if (mic.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("microphone");
                if (AcousticEchoCanceler.isAvailable()) { echo = AcousticEchoCanceler.create(mic.getAudioSessionId()); if (echo != null) echo.setEnabled(true); } // takes the app's own voice out of what it hears
                if (NoiseSuppressor.isAvailable()) { calm = NoiseSuppressor.create(mic.getAudioSessionId()); if (calm != null) calm.setEnabled(true); }
                mic.startRecording();
            }
            double floor = 120, leak = 0, lastOwn = 0; long spokeSince = 0, spokeAt = 0; int told = 0, quiet = 0, length = 0;
            ArrayDeque<short[]> before = new ArrayDeque<>(); ArrayDeque<Boolean> votes = new ArrayDeque<>(); Said s = null;
            byte[] raw = new byte[FRAME * 2];
            while (on) {
                short[] f = new short[FRAME];
                if (mic != null) { int n = mic.read(f, 0, FRAME); if (n < 0) throw new IllegalStateException("microphone " + n); if (n < FRAME) continue; }
                else { int n = instead.readNBytes(raw, 0, raw.length); if (n < raw.length) Arrays.fill(raw, n, raw.length, (byte) 0); for (int i = 0; i < FRAME; i++) f[i] = (short) (raw[2 * i] & 255 | raw[2 * i + 1] << 8); Thread.sleep(20); }
                double sum = 0; for (short x : f) sum += x * (double) x; double loud = Math.sqrt(sum / FRAME), own = mouth.speaking() ? mouth.loud() : 0;
                long t = SystemClock.elapsedRealtime();
                if (own > 0) { lastOwn = own; spokeAt = t; } else if (t - spokeAt < 400 && !mouth.speaking() && s == null) own = lastOwn; // the room and the speaker are still finishing its last word
                if (own > 0) { if (spokeSince == 0) spokeSince = t; if (s == null) { double r = Math.min(1.5, loud / own); leak += (r - leak) * (t - spokeSince < 450 ? .15 : r < leak ? .03 : .008); } } // slowly, so that your voice isn't taken for its own
                else spokeSince = 0;
                if (s == null && own == 0) floor = loud < floor ? floor * .9 + loud * .1 : Math.min(floor * 1.004, 1500);
                // While it speaks, only something clearly louder than its own voice in the microphone counts.
                double need = Math.max(Math.max(floor * 3, 220), own > 0 ? own * leak * 2.2 + floor : 0);
                boolean voice = loud > need && !(own > 0 && t - spokeSince < 450); // it first learns how loud its own voice comes back
                if (++told % 4 == 0) page.tell("loud", String.format(Locale.ROOT, "%.2f", Math.min(1, Math.max(0, (20 * Math.log10(Math.max(1, loud) / Math.max(100, floor)) - 3) / 28))));
                if (s == null) {
                    before.add(f); while (before.size() > (own > 0 ? 48 : 32)) before.poll();
                    votes.add(voice); int most = own > 0 ? 16 : 11; while (votes.size() > most) votes.poll();
                    int yes = 0; for (boolean v : votes) if (v) yes++;
                    if (yes >= (own > 0 ? 9 : 6)) {
                        s = new Said(own > 0 || mouth.busy()); for (short[] b : before) s.add(b);
                        before.clear(); votes.clear(); quiet = 0; length = 0; now = s;
                        synchronized (this) { if (!on) break; if (s.over) mouth.pause(); } // like a person who stops when someone starts to speak
                        Said mine = s; a.runOnUiThread(() -> recognize(mine)); page.tell("speech", "true");
                    }
                } else {
                    s.add(f); length++;
                    quiet = loud > Math.max(floor * 2, 160) ? 0 : quiet + 1;
                    int patience = s.part.isEmpty() ? 45 : ends(s.part) ? 34 : 75; // 0.7 seconds, or 1.5 when the sentence isn't finished yet
                    if (quiet > patience || length > 50 * 45 || s.done) { s.ended = true; s.sound.add(END);  Said mine = s; s = null; page.tell("speech", "false"); a.runOnUiThread(() -> { if (mine.broken) unheard(mine); }); UI.postDelayed(() -> late(mine), 3500); }
                }
            }
        } catch (InterruptedException e) { /* stopped */
        } catch (IOException | RuntimeException e) { if (on) { on = false; page.tell("notHeard", JSONObject.quote("The microphone couldn't start. Another app may be using it. Tap to try again.")); } }
        finally { if (instead != null) try { instead.close(); } catch (IOException ignored) { } if (echo != null) echo.release(); if (calm != null) calm.release(); if (mic != null) { try { mic.stop(); } catch (IllegalStateException ignored) { } mic.release(); } }
    }
    private static boolean ends(String t) { return !t.matches("(?is).*(,|\\b(and|but|or|so|the|a|an|to|of|in|on|at|with|for|from|about|because|if|when|that|is|are|was|i|i'm|my|your|um|uh|like|then|maybe|also))$"); }

    // ---- what was said ----
    private void recognize(Said s) {
        if (gone(s) || s.done) return;
        try {
            ParcelFileDescriptor[] p = ParcelFileDescriptor.createPipe(); s.out = p[1]; s.in = p[0];
            new Thread(() -> { // hands the sound over as it comes in
                try (OutputStream o = new ParcelFileDescriptor.AutoCloseOutputStream(s.out)) {
                    byte[] b = new byte[FRAME * 2];
                    for (;;) { short[] f = s.sound.take(); boolean end = f == END; if (end) f = new short[FRAME]; for (int i = 0; i < FRAME; i++) { b[2 * i] = (byte) f[i]; b[2 * i + 1] = (byte) (f[i] >> 8); } for (int k = 0; k < (end ? 25 : 1); k++) o.write(b); if (end) break; }
                } catch (IOException | InterruptedException ignored) { } // it had heard enough
            }).start();
            if (rec == null) rec = SpeechRecognizer.createSpeechRecognizer(a); else rec.cancel();
            rec.setRecognitionListener(new RecognitionListener() {
                private String text(Bundle b) { ArrayList<String> l = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); return l == null || l.isEmpty() ? "" : l.get(0).trim(); }
                public void onReadyForSpeech(Bundle b) { } public void onBeginningOfSpeech() { } public void onRmsChanged(float r) { } public void onBufferReceived(byte[] b) { } public void onEndOfSpeech() { } public void onEvent(int t, Bundle b) { }
                public void onPartialResults(Bundle b) { String t = text(b); if (s.done || t.isEmpty()) return; s.part = t; if (s.over && !s.cut) { if (cutsIn(t, false)) cut(s); else return; } page.tell("hearing", JSONObject.quote(t)); }
                public void onResults(Bundle b) { String t = text(b); finish(s, t.isEmpty() ? s.part : t, false); }
                public void onError(int e) { android.util.Log.w("BionicPhone", "speech recognition " + e); finish(s, s.part, e != SpeechRecognizer.ERROR_NO_MATCH && e != SpeechRecognizer.ERROR_SPEECH_TIMEOUT); }
            });
            rec.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true).putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, a.getPackageName())
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, p[0]).putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1).putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT).putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE));
        } catch (IOException | RuntimeException e) { finish(s, "", true); }
    }
    private void late(Said s) { if (!gone(s) && !s.done) finish(s, s.part, s.part.isEmpty()); } // it never answered
    private static void shut(Said s) { try { if (s.in != null) s.in.close(); } catch (IOException ignored) { } }
    /** This phone's recognition couldn't do it. The page may know another way to turn the sound into words. */
    private void unheard(Said s) { if (s.done || gone(s)) return; s.done = true; if (s == last) UI.post(this::forget); if (s.over && !s.cut) mouth.resume(); page.tell("sound", JSONObject.quote(android.util.Base64.encodeToString(wav(s.all.toByteArray()), android.util.Base64.NO_WRAP))); }
    private void cut(Said s) { s.cut = true; mouth.hush(); page.tell("interrupted", "null"); }
    private void finish(Said s, String t, boolean broken) {
        if (s.done || gone(s)) return;
        if (t.isEmpty() && broken) { s.broken = true; shut(s); if (s.ended) unheard(s); return; } // first let you finish
        s.done = true; s.sound.add(END); shut(s); if (s == last) UI.post(this::forget);
        if (s.over && !s.cut) { boolean ended = !mouth.busy() || mouth.left() < 900; // you answered just as it finished: then a "yes" is an answer
            if (cutsIn(t, true) || ended && !t.isEmpty() && !echo(split(t), split(mouth.words()), 3)) cut(s); else { mouth.resume(); return; } } // a cough, an "uh-huh", or its own voice: it goes on
        if (!t.isEmpty()) page.tell("heardYou", JSONObject.quote(t));
    }

    // ---- was that meant to interrupt? ----
    private static final Set<String> NOD = new HashSet<>(Arrays.asList("uh", "huh", "uhhuh", "mhm", "mm", "hmm", "hm", "yeah", "yep", "yes", "ok", "okay", "right", "sure", "cool", "nice", "wow", "oh", "ah", "haha", "ha", "true", "great", "good", "ja", "oui", "si", "sí", "wauw"));
    private static final Set<String> HALT = new HashSet<>(Arrays.asList("stop", "wait", "no", "hold", "hey", "pause", "quiet", "enough", "actually", "sorry", "wacht", "halt", "attends", "espera", "para"));
    private static List<String> split(String t) { List<String> l = new ArrayList<>(); for (String w : t.toLowerCase(Locale.ROOT).split("[^\\p{L}\\p{N}']+")) if (!w.isEmpty()) l.add(w); return l; }
    private boolean cutsIn(String t, boolean whole) { return cutsIn(t, whole, mouth.words()); }
    static boolean cutsIn(String t, boolean whole, String spoken) {
        List<String> w = split(t); if (w.isEmpty()) return false;
        List<String> own = split(spoken); int nods = 0; boolean halt = false;
        for (String x : w) { if (NOD.contains(x)) nods++; if (HALT.contains(x) && !own.contains(x)) halt = true; }
        if (halt) return true;
        if (nods == w.size()) return false;                      // "yeah", "uh-huh, right"
        if (echo(w, own, 1)) return false;                       // it heard itself
        return whole || w.size() - nods >= 2;                    // one word may still become something else
    }
    /** Is this what it was saying itself? Then most of the words come in the same order. */
    static boolean echo(List<String> w, List<String> own, int least) {
        if (w.size() < least) return false;
        for (int from = 0; from < own.size(); from++) { int hit = 0, at = from; for (String x : w) for (int k = at; k < Math.min(own.size(), at + 3); k++) if (own.get(k).equals(x)) { hit++; at = k + 1; break; } if (hit >= Math.max(1, Math.ceil(w.size() * .7))) return true; }
        return false;
    }
    private static byte[] wav(byte[] pcm) {
        java.nio.ByteBuffer b = java.nio.ByteBuffer.allocate(44 + pcm.length).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16).put("data".getBytes()).putInt(pcm.length).put(pcm);
        return b.array();
    }
}
