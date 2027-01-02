package app.bionicphone;

import android.app.Activity;
import android.content.*;
import android.media.*;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.*;
import android.speech.tts.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONObject;

/** Speaks and listens. Parts are read one after another, in the order they come. */
final class VoiceBox {
    private static final Handler UI = new Handler(Looper.getMainLooper()); // not the window's view: callbacks must go on while the app is away
    interface Tell { void tell(String kind, String json); }
    private final Activity a; private final SharedPreferences prefs; private final Tell page;
    private final AudioManager sound; private AudioFocusRequest focus;
    VoiceBox(Activity a, SharedPreferences prefs, Tell page) { this.a = a; this.prefs = prefs; this.page = page; sound = a.getSystemService(AudioManager.class); }
    private void said(String id) { page.tell("said", JSONObject.quote(id)); }

    // ---- speaking ----
    private static final class Part { String id, text, voice; boolean pc; Pcs.One from; int round, rate = 24000; BlockingQueue<byte[]> pcm = new LinkedBlockingQueue<>(); volatile boolean failed; }
    private static final byte[] END = new byte[0];
    private volatile int round; private volatile boolean closed; private ExecutorService fetch, play; private volatile AudioTrack track; private volatile boolean held;
    private volatile String reading = ""; private volatile int waiting; // parts not read yet. Changed on the main thread only
    private volatile int whole; // how many frames the part being read has, once all of it is there
    private final ArrayDeque<int[]> levels = new ArrayDeque<>(); // [frame, loudness] of what is being played, so the ears know what is its own voice

    /** voice "": the phone's own. Otherwise one of Gemini's, through the computer's key or the phone's. */
    void say(String id, String text, String voice, Pcs.One pc, boolean throughPc) {
        a.runOnUiThread(() -> {
            if (closed) return;
            hold(); waiting++;
            Part p = new Part(); p.id = id; p.text = text; p.voice = voice; p.pc = throughPc; p.from = pc; p.round = round;
            if (fetch == null) { fetch = Executors.newFixedThreadPool(2); play = Executors.newSingleThreadExecutor(); } // the next part is already on its way while one is read
            fetch.execute(() -> fetch(p)); play.execute(() -> play(p));
        });
    }
    void hush() { round++; held = false; reading = ""; a.runOnUiThread(() -> { waiting = 0; AudioTrack t = track; if (t != null) try { t.pause(); t.flush(); } catch (IllegalStateException ignored) { } release(); }); }
    void close() { closed = true; hush(); if (listens != null) listens.stop(false); a.runOnUiThread(() -> { if (tts != null) tts.shutdown(); tts = null; if (fetch != null) { fetch.shutdownNow(); play.shutdownNow(); fetch = play = null; } if (ears != null) ears.destroy(); ears = null; }); }
    private void done(Part p) { a.runOnUiThread(() -> { if (p.round != round) return; if (--waiting <= 0) release(); said(p.id); }); }
    private void hold() { if (focus != null) return; focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(kind()).setOnAudioFocusChangeListener(c -> { if (c == AudioManager.AUDIOFOCUS_LOSS) hush(); }).build(); sound.requestAudioFocus(focus); }
    private void release() { if (focus != null) sound.abandonAudioFocusRequest(focus); focus = null; }
    private static AudioAttributes kind() { return new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(); }
    /** What the ears need to know about the mouth. */
    final Ears.Mouth mouth = new Ears.Mouth() {
        public boolean speaking() { return track != null && !held; }
        public boolean busy() { return waiting > 0; }
        public long left() { AudioTrack t = track; int w = whole; if (waiting > 1 || t == null || w == 0) return Long.MAX_VALUE; try { return Math.max(0, w - t.getPlaybackHeadPosition()) * 1000L / t.getSampleRate(); } catch (IllegalStateException e) { return 0; } }
        public double loud() { AudioTrack t = track; if (t == null) return 0; int at; try { at = t.getPlaybackHeadPosition(); } catch (IllegalStateException e) { return 0; } double most = 1; synchronized (levels) { for (int[] l : levels) if (l[0] > at - t.getSampleRate() * 9 / 20 && l[0] < at + t.getSampleRate() / 10) most = Math.max(most, l[1]); } return most; }
        public void pause() { synchronized (levels) { held = true; AudioTrack t = track; if (t != null) try { t.pause(); } catch (IllegalStateException ignored) { } } }
        public void resume() { synchronized (levels) { boolean was = held; held = false; AudioTrack t = track; if (was && t != null) try { t.play(); } catch (IllegalStateException ignored) { } } }
        public void hush() { VoiceBox.this.hush(); }
        public String words() { return reading; }
    };

    private void fetch(Part p) {
        try {
            if (p.round != round) return;
            if (p.voice.isEmpty()) { own(p); return; }
            Gemini.Piece take = (b, t) -> { p.pcm.add(b); return p.round == round; };
            if (!p.pc) Gemini.speak(prefs, "say" + p.round + p.id, p.text, p.voice, take);
            else {
                try (InputStream in = Pc.speakStream(prefs, p.from, new JSONObject().put("text", p.text).put("voice", p.voice).toString())) { byte[] b = new byte[4800]; int have = 0; for (int k; (k = in.read(b, have, b.length - have)) > 0; ) { have += k; int even = have & ~1; if (even >= 2400) { p.pcm.add(Arrays.copyOf(b, even)); if (have > even) b[0] = b[even]; have -= even; } if (p.round != round) break; } if (have > 1) p.pcm.add(Arrays.copyOf(b, have & ~1)); }
            }
        } catch (Exception e) {
            String why = e instanceof Gemini.Trouble || e instanceof Pc.Refused ? e.getMessage() : "google";
            if (p.round == round && !p.voice.isEmpty()) { page.tell("voiceProblem", JSONObject.quote(why)); if (p.pcm.isEmpty()) try { own(p); } catch (Exception x) { p.failed = true; } } // read it with the phone's voice instead
            else p.failed = true;
        } finally { p.pcm.add(END); }
    }

    // ---- the phone's own voice. It is written to a file first, so it can be paused and measured like the others ----
    private TextToSpeech tts; private final Object ttsReady = new Object(); private volatile int ttsState; // 0 starting, 1 ready, -1 not there
    private final Map<String, CountDownLatch> writing = new ConcurrentHashMap<>();
    private void own(Part p) throws Exception {
        synchronized (ttsReady) {
            if (tts == null) {
                ttsState = 0;
                a.runOnUiThread(() -> tts = new TextToSpeech(a.getApplicationContext(), ok -> { ttsState = ok == TextToSpeech.SUCCESS && tts != null ? 1 : -1; if (ttsState == 1) { tts.setOnUtteranceProgressListener(new UtteranceProgressListener() { public void onStart(String i) { } public void onDone(String i) { end(i); } public void onError(String i) { end(i); } }); best(); } synchronized (ttsReady) { ttsReady.notifyAll(); } }));
            }
            for (long end = System.nanoTime() + 8_000_000_000L; ttsState == 0 && System.nanoTime() < end; ) ttsReady.wait(500);
        }
        if (ttsState != 1) { page.tell("toast", "\"Reading aloud isn't set up on this phone\""); throw new IOException("no voice"); }
        String t = p.text;
        for (int at = 0, n = 0; at < t.length() && p.round == round; n++) {
            int end = Math.min(t.length(), at + (n == 0 ? 400 : 1200)); // the first piece is short, so it starts soon
            if (end < t.length()) { int dot = t.lastIndexOf(". ", end); if (dot > at) end = dot + 1; }
            File f = File.createTempFile("say", ".wav", a.getCacheDir()); String key = p.round + "|" + p.id + "|" + n; CountDownLatch l = new CountDownLatch(1); writing.put(key, l);
            try {
                if (tts.synthesizeToFile(t.substring(at, end), new Bundle(), f, key) != TextToSpeech.SUCCESS || !l.await(20, TimeUnit.SECONDS)) throw new IOException("voice");
                byte[] b = java.nio.file.Files.readAllBytes(f.toPath()); int data = 12;
                if (b.length < 44) throw new IOException("empty");
                java.nio.ByteBuffer w = java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN);
                while (data + 8 <= b.length && !(b[data] == 'd' && b[data + 1] == 'a')) {
                    if (b[data] == 'f' && b[data + 1] == 'm' && data + 16 <= b.length) p.rate = w.getInt(data + 12);
                    int chunkSize = w.getInt(data + 4);
                    if (chunkSize < 0 || data + 8L + chunkSize > b.length) throw new IOException("bad wav");
                    data += 8 + chunkSize + (chunkSize & 1);
                }
                if (data + 8 > b.length) throw new IOException("bad wav");
                for (int k = data + 8; k + 1 < b.length; k += 4800) p.pcm.add(Arrays.copyOfRange(b, k, Math.min(b.length & ~1, k + 4800)));
            } finally { writing.remove(key); f.delete(); }
            at = end;
        }
    }
    private void end(String key) { CountDownLatch l = writing.get(key); if (l != null) l.countDown(); }
    /** The best voice that is already on the phone, for the phone's language. */
    private void best() {
        try {
            Locale me = Locale.getDefault(); android.speech.tts.Voice top = null; int most = -1;
            for (android.speech.tts.Voice v : tts.getVoices()) {
                if (!v.getLocale().getLanguage().equals(me.getLanguage()) || v.isNetworkConnectionRequired() || v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                int mark = v.getQuality() * 10 + (v.getLocale().getCountry().equals(me.getCountry()) ? 500 : 0) - v.getLatency() / 100;
                if (mark > most) { most = mark; top = v; }
            }
            if (top != null && top.getQuality() > (tts.getVoice() == null ? 0 : tts.getVoice().getQuality())) tts.setVoice(top);
        } catch (RuntimeException ignored) { } // some engines don't list their voices
    }

    private void play(Part p) {
        int written = 0; AudioTrack t = null;
        try {
            for (;;) {
                byte[] b = p.pcm.poll(45, TimeUnit.SECONDS);
                if (p.round != round) return;
                if (b == null || b == END) break;
                if (t == null) { // a new one for each part, so interrupting is instant
                    int min = AudioTrack.getMinBufferSize(p.rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    synchronized (levels) { levels.clear(); } whole = 0;
                    reading = p.text;
                    t = track = new AudioTrack.Builder().setAudioAttributes(kind()).setAudioFormat(new AudioFormat.Builder().setSampleRate(p.rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).setBufferSizeInBytes(Math.max(min, p.rate / 2)).build();
                    synchronized (levels) { if (!held) t.play(); }
                    page.tell("saying", JSONObject.quote(p.id)); AudioTrack shown = t; a.runOnUiThread(() -> show(shown));
                }
                for (int at = 0; at + 1 < b.length; at += 960) { double sum = 0; int n = Math.min(480, (b.length - at) / 2); for (int k = 0; k < n; k++) { int v = (short) (b[at + 2 * k] & 255 | b[at + 2 * k + 1] << 8); sum += (double) v * v; } synchronized (levels) { levels.add(new int[]{(written + at) / 2, (int) Math.sqrt(sum / Math.max(1, n))}); if (levels.size() > 400) levels.poll(); } }
                for (int at = 0; at < b.length && p.round == round; ) { int k = t.write(b, at, b.length - at, AudioTrack.WRITE_NON_BLOCKING); if (k < 0) break; at += k; written += k; if (k == 0) Thread.sleep(15); }
            }
            if (written > 0) { // a little silence pushes the last words out of the buffer. Then wait until they were really heard
                int frames = whole = written / 2; byte[] calm = new byte[p.rate / 5]; long left = frames * 1000L / p.rate + 1500;
                while (p.round == round && t.getPlaybackHeadPosition() < frames && left > 0) { t.write(calm, 0, calm.length & ~1, AudioTrack.WRITE_NON_BLOCKING); Thread.sleep(25); if (!held) left -= 25; }
            }
            done(p);
        } catch (InterruptedException | IllegalStateException e) { if (p.round == round) done(p); }
        finally { if (t != null) { if (track == t) track = null; t.release(); } }
    }

    // ---- a whole conversation with one open microphone ----
    /** Tells the page how loud the voice is right now, for the animation. */
    private void show(AudioTrack t) {
        if (track != t) { if (track == null) page.tell("voice", "0"); return; }
        double most = 0; try { int at = t.getPlaybackHeadPosition(), near = t.getSampleRate() / 25; synchronized (levels) { for (int[] l : levels) if (Math.abs(l[0] - at) < near) most = Math.max(most, l[1]); } } catch (IllegalStateException e) { return; }
        page.tell("voice", held ? "0" : String.format(Locale.ROOT, "%.2f", Math.min(1, Math.sqrt(most / 6500))));
        UI.postDelayed(() -> show(t), 40);
    }
    private Ears listens;
    void smartTurn(boolean on) { Turn.want(on); if (on) turnChanged(); }
    void turnChanged() { if (listens != null && listens.open()) Turn.warm(a); } // also when it arrives in the middle of a conversation
    /** Muting: close the open microphone, but hand over whatever was already heard. */
    void stopConverse(boolean keep) { if (listens != null) { listens.stop(keep); listens = null; } }
    boolean converse(boolean on, InputStream instead) {
        if (!on) { if (listens != null) listens.stop(false); listens = null; return true; }
        if (!Ears.can(a)) return false;
        if (listens == null || !listens.open()) { listens = new Ears(a, page, mouth); listens.start(instead); }
        return true;
    }

    // ---- listening ----
    private SpeechRecognizer ears; private boolean listening; private String partial = "";
    static boolean canListen(Context c) { return SpeechRecognizer.isRecognitionAvailable(c); }
    private int hiccups; // recognition that stopped by itself is tried again before you hear about it
    void listen() { hiccups = 0; listen0(); }
    private void listen0() {
        a.runOnUiThread(() -> {
            if (!canListen(a)) { page.tell("notHeard", "\"This phone has no speech recognition. Install or turn on Google's Speech Services.\""); return; }
            stopNow(); partial = ""; listening = true;
            ears = SpeechRecognizer.createSpeechRecognizer(a);
            SpeechRecognizer mine = ears;
            ears.setRecognitionListener(new RecognitionListener() {
                private String text(Bundle b) { ArrayList<String> l = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); return l == null || l.isEmpty() ? "" : l.get(0); }
                private boolean old() { return ears != mine || !listening; }
                public void onReadyForSpeech(Bundle b) { hiccups = 0; } public void onBeginningOfSpeech() { } public void onBufferReceived(byte[] b) { } public void onEndOfSpeech() { } public void onEvent(int t, Bundle b) { }
                public void onRmsChanged(float db) { if (!old()) page.tell("loud", String.format(Locale.ROOT, "%.2f", Math.max(0, Math.min(1, (db + 2) / 12)))); }
                public void onPartialResults(Bundle b) { String t = text(b); if (!old() && !t.isEmpty()) { partial = t; page.tell("hearing", JSONObject.quote(t)); } }
                public void onResults(Bundle b) { if (old()) return; listening = false; String t = text(b); page.tell("heardYou", JSONObject.quote(t.isEmpty() ? partial : t)); }
                public void onError(int e) {
                    if (old()) return; listening = false;
                    boolean passing = e == SpeechRecognizer.ERROR_CLIENT || e == SpeechRecognizer.ERROR_SERVER || e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || e == 11; // 11: the service restarted
                    if (passing && partial.isEmpty() && ++hiccups <= 3) { listening = true; UI.postDelayed(() -> { if (ears == mine && listening) listen0(); }, 350L * hiccups); return; }
                    if (!partial.isEmpty() && e != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { page.tell("heardYou", JSONObject.quote(partial)); return; }
                    page.tell("notHeard", e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "\"quiet\"" : e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "\"Allow the microphone in Android's settings, then tap to try again.\""
                        : e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT ? "\"Speech recognition needs the internet on this phone. Tap to try again.\"" : e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ? "\"The microphone is busy. Tap to try again.\"" : JSONObject.quote("Speech recognition stopped (" + e + "). Tap to try again."));
                }
            });
            ears.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true).putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, a.getPackageName()));
        });
    }
    /** answer: what was heard so far counts. Otherwise it is forgotten. */
    void stopListening(boolean answer) { a.runOnUiThread(() -> { if (ears == null) return; if (answer && listening) ears.stopListening(); else stopNow(); }); }
    private void stopNow() { listening = false; if (ears != null) { ears.cancel(); ears.destroy(); } ears = null; }
}
