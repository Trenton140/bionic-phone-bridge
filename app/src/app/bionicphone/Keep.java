package app.bionicphone;

import java.io.*;
import java.util.*;

/** Photos and files that were added to a message and aren't on the PC yet. They stay in the app's own storage until then, so they survive a change of network or a closed app. */
final class Keep {
    static final int PART = 512 * 1024;
    private static final long ALL = 320L * 1024 * 1024, OLD = 7L * 24 * 3600 * 1000;
    private final File dir;
    Keep(File dir) { this.dir = dir; }

    private File at(String id) { return id != null && id.matches("u-[A-Za-z0-9-]{8,60}") ? new File(dir, id) : null; } // nothing outside this folder

    /** Adds one part. Gives how much is kept now, or -1 when it can't be kept. */
    synchronized long add(String id, long from, byte[] part) {
        File f = at(id);
        if (f == null || part == null || part.length > PART || !dir.isDirectory() && !dir.mkdirs()) return -1;
        if (from != f.length()) { if (from != 0) return f.length(); if (f.exists() && !f.delete()) return -1; }
        long all = part.length; File[] l = dir.listFiles(); if (l != null) for (File x : l) all += x.length();
        if (all > ALL) return -1;
        try (FileOutputStream o = new FileOutputStream(f, true)) { o.write(part); } catch (IOException e) { f.delete(); return -1; }
        return f.length();
    }
    /** One part of a kept file. Empty at the end, and also when it isn't kept. */
    synchronized byte[] read(String id, long from) {
        File f = at(id);
        if (f == null || from < 0 || from >= f.length()) return new byte[0];
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            byte[] b = new byte[(int) Math.min(PART, r.length() - from)];
            r.seek(from); r.readFully(b); return b;
        } catch (IOException e) { return new byte[0]; }
    }
    /** Deletes everything that no message needs anymore. */
    synchronized void only(Collection<String> ids) { File[] l = dir.listFiles(); if (l != null) for (File f : l) if (!ids.contains(f.getName())) f.delete(); }
    synchronized void dropOld(long now) { File[] l = dir.listFiles(); if (l != null) for (File f : l) if (now - f.lastModified() > OLD) f.delete(); }
}
