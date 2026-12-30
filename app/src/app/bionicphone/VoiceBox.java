package app.bionicphone;

import android.app.Activity;
import android.content.*;
import android.media.*;
import android.os.Bundle;
import android.speech.*;
import android.speech.tts.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Speaks and listens. Parts are read one after another, in the order they come. */
final class VoiceBox {
    interface Tell { void tell(String kind, String json); }
    private final Activity a; private final SharedPreferences prefs; private final Tell page;
    private final AudioManager sound; private AudioFocusRequest focus;
    VoiceBox(Activity a, SharedPreferences prefs, Tell page) { this.a = a; this.prefs = prefs; this.page = page; sound = a.getSystemService(AudioManager.class); }
    private void said(String id) { page.tell("said", JSONObject.quote(id)); }

    // ---- speaking ----
    private static final class Part { String id, text, voice; boolean pc; Pcs.One from; int round; BlockingQueue<byte[]> pcm = new LinkedBlockingQueue<>(); volatile boolean failed; }
    private static final byte[] END = new byte[0];
    private TextToSpeech tts; private boolean ttsReady; private final List<Part> early = new ArrayList<>();
    private volatile int round; private ExecutorService fetch, play; private volatile AudioTrack track;
    private int waiting; // parts not read yet. Main thread only

    /** voice "": the phone's own. Otherwise one of Gemini's, through the computer's key or the phone's. */
    void say(String id, String text, String voice, Pcs.One pc, boolean throughPc) {
        a.runOnUiThread(() -> {
            hold(); waiting++;
            Part p = new Part(); p.id = id; p.text = text; p.voice = voice; p.pc = throughPc; p.from = pc; p.round = round;
            if (voice.isEmpty()) { own(p); return; }
            if (fetch == null) { fetch = Executors.newFixedThreadPool(2); play = Executors.newSingleThreadExecutor(); } // the next part is already on its way while one is read
            fetch.execute(() -> fetch(p)); play.execute(() -> play(p));
        });
    }
    void hush() { round++; a.runOnUiThread(() -> { waiting = 0; if (tts != null) tts.stop(); early.clear(); AudioTrack t = track; if (t != null) try { t.pause(); t.flush(); } catch (IllegalStateException ignored) { } release(); }); }
    void close() { hush(); a.runOnUiThread(() -> { if (tts != null) tts.shutdown(); tts = null; if (fetch != null) { fetch.shutdownNow(); play.shutdownNow(); fetch = play = null; } if (ears != null) ears.destroy(); ears = null; }); }
    private void done(Part p) { a.runOnUiThread(() -> { if (p.round != round) return; if (--waiting <= 0) release(); said(p.id); }); }
    private void hold() { if (focus != null) return; focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(kind()).setOnAudioFocusChangeListener(c -> { if (c == AudioManager.AUDIOFOCUS_LOSS) hush(); }).build(); sound.requestAudioFocus(focus); }
    private void release() { if (focus != null) sound.abandonAudioFocusRequest(focus); focus = null; }
    private static AudioAttributes kind() { return new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(); }

    private void own(Part p) {
        if (tts == null) {
            early.add(p);
            tts = new TextToSpeech(a, ok -> a.runOnUiThread(() -> {
                ttsReady = ok == TextToSpeech.SUCCESS && tts != null;
                if (ttsReady) { tts.setAudioAttributes(kind()); tts.setOnUtteranceProgressListener(new UtteranceProgressListener() { public void onStart(String i) { } public void onDone(String i) { end(i); } public void onError(String i) { end(i); } }); }
                else { page.tell("toast", "\"Reading aloud isn't set up on this phone\""); tts = null; }
                List<Part> l = new ArrayList<>(early); early.clear(); for (Part x : l) if (ttsReady) read(x); else done(x);
            }));
        } else if (!ttsReady) early.add(p); else read(p);
    }
    private final Map<String, Part> reading = new ConcurrentHashMap<>();
    private void read(Part p) {
        if (p.round != round) return;
        String t = p.text; int n = 0;
        for (int at = 0; at < t.length(); n++) {
            int end = Math.min(t.length(), at + 3500);
            if (end < t.length()) { int dot = t.lastIndexOf(". ", end); if (dot > at) end = dot + 1; }
            String key = p.round + "|" + p.id + "|" + n + (end >= t.length() ? "|last" : ""); reading.put(key, p);
            tts.speak(t.substring(at, end), TextToSpeech.QUEUE_ADD, null, key); at = end;
        }
        if (n == 0) done(p);
    }
    private void end(String key) { Part p = reading.remove(key); if (p != null && key.endsWith("|last")) done(p); }

    private void fetch(Part p) {
        try {
            if (p.round != round) return;
            Gemini.Piece take = (b, t) -> { p.pcm.add(b); return p.round == round; };
            if (!p.pc) Gemini.speak(prefs, "say" + p.round + p.id, p.text, p.voice, take);
            else {
                HttpsURLConnection c = Pc.speak(prefs, p.from, new JSONObject().put("text", p.text).put("voice", p.voice).toString());
                try (InputStream in = c.getInputStream()) { byte[] b = new byte[4800]; int have = 0; for (int k; (k = in.read(b, have, b.length - have)) > 0; ) { have += k; int even = have & ~1; if (even >= 2400) { p.pcm.add(Arrays.copyOf(b, even)); if (have > even) b[0] = b[even]; have -= even; } if (p.round != round) break; } if (have > 1) p.pcm.add(Arrays.copyOf(b, have & ~1)); } finally { c.disconnect(); }
            }
        } catch (Exception e) { p.failed = true; String why = e instanceof Gemini.Trouble || e instanceof Pc.Refused ? e.getMessage() : "google"; if (p.round == round) page.tell("voiceProblem", JSONObject.quote(why)); }
        finally { p.pcm.add(END); }
    }
    private void play(Part p) {
        int written = 0; AudioTrack t = null;
        try {
            for (;;) {
                byte[] b = p.pcm.poll(45, TimeUnit.SECONDS);
                if (p.round != round) return;
                if (b == null || b == END) break;
                if (t == null) { // a new one for each part, so interrupting is instant
                    int min = AudioTrack.getMinBufferSize(24000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    t = track = new AudioTrack.Builder().setAudioAttributes(kind()).setAudioFormat(new AudioFormat.Builder().setSampleRate(24000).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).setBufferSizeInBytes(Math.max(min, 24000)).build();
                    t.play();
                }
                for (int at = 0; at < b.length && p.round == round; ) { int k = t.write(b, at, b.length - at); if (k <= 0) break; at += k; written += k; }
            }
            if (written == 0) { if (p.failed && p.round == round) { a.runOnUiThread(() -> own(p)); return; } } // read it with the phone's voice instead
            else { // a little silence pushes the last words out of the buffer. Then wait until they were really heard
                int frames = written / 2; byte[] calm = new byte[4800]; long end = System.nanoTime() + (frames / 24 + 1500) * 1_000_000L;
                while (p.round == round && t.getPlaybackHeadPosition() < frames && System.nanoTime() < end) { t.write(calm, 0, calm.length, AudioTrack.WRITE_NON_BLOCKING); Thread.sleep(30); }
            }
            done(p);
        } catch (InterruptedException | IllegalStateException e) { if (p.round == round) done(p); }
        finally { if (t != null) { track = null; t.release(); } }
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
                    if (passing && partial.isEmpty() && ++hiccups <= 3) { listening = true; a.getWindow().getDecorView().postDelayed(() -> { if (ears == mine && listening) listen0(); }, 350L * hiccups); return; }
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
