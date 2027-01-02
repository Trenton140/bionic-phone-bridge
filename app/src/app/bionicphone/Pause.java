package app.bionicphone;

/** How long a silence has to last before you're done. In steps of 20 ms. No Android in here, so app/test can try every case. */
final class Pause {
    static final int ASK = 10;             // 0.2 seconds of silence: then Smart Turn listens to how you said it
    static final int CLOSE = 30;           // 0.6 seconds: what was said so far is put into words, whether you go on or not
    static final double DONE = .7, OPEN = .35;
    static final int SOON = 40, LONG = 125; // 0.8 and 2.5 seconds. Not sooner: with 0.4, people were cut off at the breath between two sentences far more often than without Smart Turn (docs/DEVELOPMENT.md)
    private Pause() { }

    /** Judged by the words alone: 0.7 seconds, 0.9 without any words yet, or 1.5 when the sentence isn't finished. */
    static int words(String t) { return t.isEmpty() ? 45 : ends(t) ? 34 : 75; }
    /**
     * @param how  how sure Smart Turn is that you're done, from 0 to 1. NaN: it isn't there, it failed, or it is still busy. Then the words decide alone.
     * @param held the answer is on hold because it heard something, maybe only a cough. That may never take longer than it did.
     */
    static int patience(String t, double how, boolean held) {
        int plain = words(t);
        if (Double.isNaN(how) || held) return plain;
        if (how < OPEN) return LONG;
        return how < DONE || ends(t) ? Math.max(SOON, plain) : 45; // it sounded done, but the last word says otherwise: a little longer
    }
    /** You're still in the middle of something, or Smart Turn is still thinking about it, so the recognition may not decide that you're done. */
    static boolean open(double how, int quiet, boolean held) { return !held && (Double.isNaN(how) ? quiet <= ASK + 15 : how < OPEN); }
    /** One stretch can't go on forever: 45 seconds, or 3 minutes for as long as new words keep coming. */
    static boolean tooLong(int length, int sinceWords, boolean unheard) { return length > 50 * (unheard ? 39 : 45) && (unheard || sinceWords > 200) || length > 50 * 180; }
    static boolean ends(String t) { return !t.matches("(?is).*(,|\\b(and|but|or|so|the|a|an|to|of|in|on|at|with|for|from|about|because|if|when|that|is|are|was|i|i'm|my|your|um|uh|like|then|maybe|also))$"); }
    /** Google's recognition can forget what came before a silence and begin again at nothing. Then what it said last has to be kept. Gives whether that happened. */
    static boolean forgot(String was, String now) {
        String[] w = was.trim().toLowerCase(java.util.Locale.ROOT).split("\\s+"), n = now.trim().toLowerCase(java.util.Locale.ROOT).split("\\s+");
        return w.length >= 3 && !now.trim().isEmpty() && n.length <= w.length / 2 && !n[0].equals(w[0]) && !(w[0] + w[1]).startsWith(n[0]);
    }
    /** How loud a steady noise around you is while you speak: the softest moment of the last second and a half. Between words, a voice falls far below this; a fan or a car doesn't. */
    static final class Room { private final double[] last = new double[75]; private int n; void clear() { n = 0; } double add(double loud) { last[n++ % last.length] = loud; if (n < last.length) return 0; double min = loud; for (double v : last) min = Math.min(min, v); return min; } }
    static String join(String a, String b) { a = a.trim(); b = b.trim(); return a.isEmpty() ? b : b.isEmpty() ? a : a + " " + b; }
}
