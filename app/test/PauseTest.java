package app.bionicphone;

/** The rules for how long a silence has to last. Runs on the computer that builds the app. */
final class PauseTest {
    private static int ran;
    private static void is(Object got, Object want, String what) { ran++; if (!got.equals(want)) throw new AssertionError(what + ": " + got + " instead of " + want); }
    public static void main(String[] a) {
        double none = Double.NaN;
        // without Smart Turn everything stays as it was
        is(Pause.patience("", none, false), 45, "no words"); is(Pause.patience("what time is it", none, false), 34, "a whole sentence"); is(Pause.patience("i want to go to the", none, false), 75, "an open end"); is(Pause.patience("apples, pears,", none, false), 75, "a comma");
        is(Pause.patience("do you understand", none, false), 34, "a word that only ends in 'and'");
        // sounds done
        is(Pause.patience("what time is it", .95, false), 40, "done"); is(Pause.patience("what time is it", .7, false), 40, "just done"); is(Pause.patience("", 1, false), 45, "done, words still coming"); is(Pause.patience("i want to go to the", .99, false), 45, "sounds done, but the words aren't");
        // sounds open
        is(Pause.patience("i want to book a flight", .02, false), 125, "thinking"); is(Pause.patience("i want to book a flight", .349, false), 125, "just thinking"); is(Pause.patience("", 0, false), 125, "a long uh");
        // not sure: as before
        is(Pause.patience("i want to book a flight", .5, false), 40, "unsure"); is(Pause.patience("and", .5, false), 75, "unsure, open end"); is(Pause.patience("hello", .35, false), 40, "edge");
        // never sooner than without it
        for (double how : new double[]{0, .2, .35, .5, .7, .9, 1}) for (String w : new String[]{"", "yes", "what time is it"}) is(Pause.patience(w, how, false) >= Pause.words(w), true, "sooner " + how + " " + w);
        // an answer that is on hold never waits longer than before
        for (double how : new double[]{none, 0, .1, .34, .35, .5, .69, .7, 1}) for (String t : new String[]{"", "uh huh", "stop", "and the"}) is(Pause.patience(t, how, true) <= Pause.words(t), true, "held " + how + " " + t);
        // the recognition may not decide while you pause
        is(Pause.open(none, 0, false), true, "speaking"); is(Pause.open(none, 20, false), true, "still asking"); is(Pause.open(none, 30, false), false, "no answer came"); is(Pause.open(.1, 100, false), true, "thinking"); is(Pause.open(.9, 15, false), false, "done"); is(Pause.open(.5, 15, false), false, "unsure"); is(Pause.open(.1, 15, true), false, "on hold"); is(Pause.open(none, 0, true), false, "on hold, speaking");
        // it ends at some point
        is(Pause.tooLong(50 * 44, 9999, false), false, "44 s"); is(Pause.tooLong(50 * 45 + 1, 201, false), true, "a radio"); is(Pause.tooLong(50 * 100, 30, false), false, "a long story"); is(Pause.tooLong(50 * 180 + 1, 0, false), true, "3 minutes"); is(Pause.tooLong(50 * 39 + 1, 0, true), true, "sound that is sent elsewhere");
        is(Pause.join("", " hi "), "hi", "join"); is(Pause.join("i want", ""), "i want", "join"); is(Pause.join("i want", "to go"), "i want to go", "join");
        // the recognition that begins again at nothing
        is(Pause.forgot("i want to book a flight", "to"), true, "forgot"); is(Pause.forgot("i want to book a flight", "tokyo next"), true, "forgot, two words"); is(Pause.forgot("i want to book a flight", "i want to book a fly"), false, "corrected"); is(Pause.forgot("i want to book a flight", "i want"), false, "taken back"); is(Pause.forgot("hello there", "hi"), false, "too short to tell"); is(Pause.forgot("", "hi"), false, "the first words"); is(Pause.forgot("i want to go", ""), false, "nothing"); is(Pause.forgot("every one is here now", "everyone"), false, "two words became one");
        // noise around you
        Pause.Room room = new Pause.Room(); double at = 0; for (int i = 0; i < 74; i++) at = Math.max(at, room.add(400)); is(at, 0.0, "it listens for a while first"); is(room.add(390), 390.0, "a fan"); for (int i = 0; i < 100; i++) at = room.add(i % 20 == 0 ? 90 : 3000); is(at, 90.0, "a voice"); room.clear(); is(room.add(500), 0.0, "anew");
        // the picture of the sound: any length, and never something that isn't a number
        for (int n : new int[]{0, 1, 319, 16000, Mel.SOUND - 1, Mel.SOUND, Mel.SOUND + 1, 300000}) for (int kind = 0; kind < 3; kind++) { short[] s = new short[n]; for (int i = 0; i < n; i++) s[i] = (short) (kind == 0 ? 0 : kind == 1 ? (i % 2 == 0 ? 32767 : -32768) : 6000 * Math.sin(i * .2)); float[] m = Mel.of(s); is(m.length, 64000, "size"); for (float v : m) if (Float.isNaN(v) || Float.isInfinite(v)) throw new AssertionError("not a number, " + n + " " + kind); ran++; }
        short[] tone = new short[Mel.SOUND + 5000], end = new short[Mel.SOUND]; for (int i = 0; i < tone.length; i++) tone[i] = (short) (9000 * Math.sin(i * i * 1e-6)); System.arraycopy(tone, 5000, end, 0, end.length); is(java.util.Arrays.equals(Mel.of(tone), Mel.of(end)), true, "only the last 8 seconds count");
        System.out.println(ran + " checks of the pauses passed");
    }
}
