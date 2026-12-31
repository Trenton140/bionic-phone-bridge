package app.bionicphone;

import android.app.Activity;
import android.content.Context;
import android.graphics.*;
import android.hardware.camera2.*;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.*;
import android.os.*;
import android.util.Size;
import android.view.*;
import java.nio.ByteBuffer;
import java.util.*;

/** The camera, looking for the QR code that the bridge shows. Pictures are only looked at, never kept. */
final class Scan extends TextureView implements TextureView.SurfaceTextureListener {
    interface Done { void read(String text); void failed(); }
    private final Activity a; private final Done done;
    private volatile CameraDevice camera; private Surface show; private ImageReader reader; private HandlerThread thread; private Handler work;
    private Size size; private int turn; private volatile boolean over;

    Scan(Activity a, Done done) { super(a); this.a = a; this.done = done; setSurfaceTextureListener(this); }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture s, int w, int h) { open(s); fit(); }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture s, int w, int h) { fit(); }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture s) { close(); return true; }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture s) { }

    private void open(SurfaceTexture tex) {
        try {
            CameraManager m = a.getSystemService(CameraManager.class);
            String id = null;
            for (String x : m.getCameraIdList()) { Integer f = m.getCameraCharacteristics(x).get(CameraCharacteristics.LENS_FACING); if (id == null || f != null && f == CameraCharacteristics.LENS_FACING_BACK) { id = x; if (f != null && f == CameraCharacteristics.LENS_FACING_BACK) break; } }
            if (id == null) { fail(); return; }
            CameraCharacteristics c = m.getCameraCharacteristics(id);
            turn = Optional.ofNullable(c.get(CameraCharacteristics.SENSOR_ORIENTATION)).orElse(90);
            StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            size = new Size(1280, 720); long best = Long.MAX_VALUE;
            for (Size s : map.getOutputSizes(ImageFormat.YUV_420_888)) { long off = Math.abs((long) s.getWidth() * s.getHeight() - 1280L * 960); if (off < best) { best = off; size = s; } }
            thread = new HandlerThread("scan"); thread.start(); work = new Handler(thread.getLooper());
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(r -> { try (Image i = r.acquireLatestImage()) { if (i != null && !over) look(i); } catch (RuntimeException ignored) { } }, work);
            tex.setDefaultBufferSize(size.getWidth(), size.getHeight());
            show = new Surface(tex);
            Surface preview = show;
            m.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice d) {
                    synchronized (Scan.this) {
                        if (over) { d.close(); return; }
                        camera = d;
                    }
                    try {
                        CaptureRequest.Builder b = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        b.addTarget(preview); b.addTarget(reader.getSurface());
                        b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                        d.createCaptureSession(Arrays.asList(preview, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                            @Override public void onConfigured(CameraCaptureSession s) { try { if (!over) s.setRepeatingRequest(b.build(), null, work); } catch (CameraAccessException | IllegalStateException e) { fail(); } }
                            @Override public void onConfigureFailed(CameraCaptureSession s) { fail(); }
                        }, work);
                    } catch (CameraAccessException | IllegalStateException e) { fail(); }
                }
                @Override public void onDisconnected(CameraDevice d) { synchronized (Scan.this) { if (camera == d) camera = null; } d.close(); fail(); }
                @Override public void onError(CameraDevice d, int e) { synchronized (Scan.this) { if (camera == d) camera = null; } d.close(); fail(); }
            }, work);
        } catch (CameraAccessException | SecurityException | IllegalArgumentException | NullPointerException e) { fail(); }
    }
    private void look(Image i) {
        Image.Plane p = i.getPlanes()[0]; ByteBuffer b = p.getBuffer(); int w = i.getWidth(), h = i.getHeight(), row = p.getRowStride(), step = p.getPixelStride();
        byte[] g = new byte[w * h], line = new byte[row];
        for (int y = 0; y < h; y++) { b.position(y * row); int n = Math.min(row, b.remaining()); b.get(line, 0, n); for (int x = 0; x < w && x * step < n; x++) g[y * w + x] = line[x * step]; }
        String t = QrReader.read(g, w, h);
        if (t != null && t.startsWith("BIONICPHONE:1:") && !over) { over = true; a.runOnUiThread(() -> done.read(t)); }
    }
    private void fail() { if (!over) { over = true; a.runOnUiThread(done::failed); } }
    synchronized void close() {
        over = true;
        if (camera != null) { camera.close(); camera = null; }
        if (show != null) { show.release(); show = null; }
        if (reader != null) { reader.close(); reader = null; }
        if (thread != null) { thread.quitSafely(); thread = null; }
    }
    /** Fills the view without stretching, whichever way the phone is held. */
    private void fit() {
        if (size == null || getWidth() == 0) return;
        int screen = a.getWindowManager().getDefaultDisplay().getRotation() * 90; float w = getWidth(), h = getHeight(); boolean side = (turn - screen + 360) % 180 != 0;
        float pw = side ? size.getHeight() : size.getWidth(), ph = side ? size.getWidth() : size.getHeight(), k = Math.max(w / pw, h / ph);
        Matrix m = new Matrix(); m.setScale(pw * k / w, ph * k / h, w / 2, h / 2);
        if (screen == 90 || screen == 270) { m.reset(); RectF view = new RectF(0, 0, w, h), buf = new RectF(0, 0, size.getHeight(), size.getWidth()); buf.offset(w / 2 - buf.centerX(), h / 2 - buf.centerY()); m.setRectToRect(view, buf, Matrix.ScaleToFit.FILL); float z = Math.max(h / size.getHeight(), w / size.getWidth()); m.postScale(z, z, w / 2, h / 2); m.postRotate(90 * (screen / 90 - 2), w / 2, h / 2); }
        setTransform(m);
    }
}
