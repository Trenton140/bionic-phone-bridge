package app.bionicphone;

import ai.onnxruntime.*;
import java.io.Closeable;
import java.nio.FloatBuffer;
import java.util.*;
import java.util.function.ToDoubleFunction;

/**
 * The only class that touches ONNX Runtime. Turn loads it with a class loader of its own, which looks for the library among the downloaded files:
 * Android's ordinary one only looks inside the app. So both sides know each other only by classes that are part of Java itself.
 */
final class TurnModel implements ToDoubleFunction<FloatBuffer>, Closeable {
    private final OrtSession model;
    TurnModel(String file) throws OrtException {
        try (OrtSession.SessionOptions o = new OrtSession.SessionOptions()) {
            o.setIntraOpNumThreads(2); o.setInterOpNumThreads(1); o.setCPUArenaAllocator(false); o.addConfigEntry("session.intra_op.allow_spinning", "0"); // no waiting at full speed: it works a moment and then rests
            model = OrtEnvironment.getEnvironment().createSession(file, o);
        }
    }
    public double applyAsDouble(FloatBuffer picture) {
        try (OnnxTensor in = OnnxTensor.createTensor(OrtEnvironment.getEnvironment(), picture, new long[]{1, Mel.TONES, Mel.TIMES}); OrtSession.Result out = model.run(Collections.singletonMap("input_features", in))) { return ((OnnxTensor) out.get(0)).getFloatBuffer().get(0); }
        catch (OrtException e) { throw new IllegalStateException(e); }
    }
    public void close() { try { model.close(); } catch (OrtException e) { throw new IllegalStateException(e); } }
}
