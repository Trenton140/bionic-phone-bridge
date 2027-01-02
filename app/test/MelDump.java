package app.bionicphone;
import java.nio.*; import java.nio.file.*;
/** MelDump in.pcm out.bin: the picture Mel makes, to compare with Whisper's own (docs/DEVELOPMENT.md). */
final class MelDump { public static void main(String[] a) throws Exception { for (int k = 0; k + 1 < a.length; k += 2) { ShortBuffer s = ByteBuffer.wrap(Files.readAllBytes(Path.of(a[k]))).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer(); short[] p = new short[s.remaining()]; s.get(p); long t = System.nanoTime(); float[] m = Mel.of(p); System.out.println((System.nanoTime() - t) / 1000000 + " ms"); ByteBuffer b = ByteBuffer.allocate(m.length * 4).order(ByteOrder.LITTLE_ENDIAN); b.asFloatBuffer().put(m); Files.write(Path.of(a[k + 1]), b.array()); } } }
