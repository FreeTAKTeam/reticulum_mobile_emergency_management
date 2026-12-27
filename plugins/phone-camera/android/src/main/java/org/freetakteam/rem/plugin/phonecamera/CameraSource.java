package org.freetakteam.rem.plugin.phonecamera;

import android.annotation.SuppressLint;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;
import android.util.Range;
import android.util.Size;
import android.view.Surface;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * One open camera: always to the preview, and to an encoder while a video is sent. Its methods can
 * be called on any thread; the work runs on one thread for all cameras, so that a camera has let go
 * of the preview before the next one takes it.
 */
final class CameraSource {
    interface Listener {
        /** The camera can't be used, or another app took it. Called on the camera's thread. */
        void onCameraLost();
    }

    private static final class Work {
        static final Handler HANDLER;

        static {
            final HandlerThread thread = new HandlerThread("rem-camera");
            thread.start();
            HANDLER = new Handler(thread.getLooper());
        }
    }

    private static final String TAG = "REM.PhoneCamera";

    private final CameraManager manager;
    private final String cameraId;
    private final Surface preview;
    private final Listener listener;
    private final Handler handler = Work.HANDLER;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private volatile H264Encoder encoder;
    private boolean closed;

    CameraSource(CameraManager manager, String cameraId, Surface preview, Listener listener) {
        this.manager = manager;
        this.cameraId = cameraId;
        this.preview = preview;
        this.listener = listener;
        handler.post(this::open);
    }

    /** Sizes that both the preview and an encoder can take. */
    static List<PictureGeometry.Dimensions> sizes(CameraCharacteristics characteristics) {
        final List<PictureGeometry.Dimensions> sizes = new ArrayList<>();
        final StreamConfigurationMap map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        final Size[] offered = map == null ? null : map.getOutputSizes(ImageFormat.PRIVATE);
        for (Size size : offered == null ? new Size[0] : offered) {
            sizes.add(new PictureGeometry.Dimensions(size.getWidth(), size.getHeight()));
        }
        return sizes;
    }

    void startEncoding(PictureGeometry.Dimensions size, VideoQuality quality, H264Encoder.Output output) {
        handler.post(() -> {
            if (closed) return;
            stopEncoder();
            try {
                encoder = new H264Encoder(size, quality, output);
                configure();
            } catch (IOException unsupported) {
                Log.w(TAG, "No encoder", unsupported);
                lose();
            }
        });
    }

    void stopEncoding() {
        handler.post(() -> {
            if (closed || encoder == null) return;
            stopEncoder();
            configure();
        });
    }

    void requestKeyframe() {
        final H264Encoder current = encoder;
        if (current != null) current.requestKeyframe();
    }

    void close() {
        handler.post(this::shut);
    }

    private void shut() {
        if (closed) return;
        closed = true;
        stopEncoder();
        if (camera != null) camera.close();
        camera = null;
    }

    private void lose() {
        if (closed) return;
        shut();
        listener.onCameraLost();
    }

    private void stopEncoder() {
        endSession();
        final H264Encoder current = encoder;
        encoder = null;
        if (current != null) current.close();
    }

    private void endSession() {
        final CameraCaptureSession current = session;
        session = null;
        if (current == null) return;
        try {
            current.stopRepeating();
        } catch (CameraAccessException | IllegalStateException ended) {
            Log.d(TAG, "The camera session had ended", ended);
        }
        current.close();
    }

    @SuppressLint("MissingPermission")
    private void open() {
        if (closed) return;
        try {
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice opened) {
                    if (closed) {
                        opened.close();
                        return;
                    }
                    camera = opened;
                    configure();
                }

                @Override
                public void onDisconnected(CameraDevice device) {
                    device.close();
                    lose();
                }

                @Override
                public void onError(CameraDevice device, int error) {
                    Log.w(TAG, "Camera error " + error);
                    device.close();
                    lose();
                }
            }, handler);
        } catch (CameraAccessException | SecurityException | IllegalArgumentException unavailable) {
            Log.w(TAG, "The camera can't be opened", unavailable);
            lose();
        }
    }

    /** Starts a session with what is wanted now. Before the camera is open that waits for it. */
    @SuppressWarnings("deprecation") // The replacement needs API 28.
    private void configure() {
        if (camera == null) return;
        endSession();
        final H264Encoder current = encoder;
        final List<Surface> outputs = new ArrayList<>();
        outputs.add(preview);
        if (current != null) outputs.add(current.surface);
        try {
            final CaptureRequest.Builder request = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
            for (Surface output : outputs) request.addTarget(output);
            final Range<Integer> frameRate = frameRate();
            if (frameRate != null) request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, frameRate);
            camera.createCaptureSession(outputs, new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession configured) {
                    if (closed || encoder != current) {
                        configured.close();
                        return;
                    }
                    session = configured;
                    try {
                        configured.setRepeatingRequest(request.build(), null, handler);
                    } catch (CameraAccessException | IllegalStateException failed) {
                        Log.w(TAG, "The camera did not start", failed);
                        lose();
                    }
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession failed) {
                    Log.w(TAG, "The camera does not take these outputs");
                    if (encoder == current) lose();
                }
            }, handler);
        } catch (CameraAccessException | IllegalStateException | IllegalArgumentException failed) {
            Log.w(TAG, "The camera session failed", failed);
            lose();
        }
    }

    /** Full speed in daylight, and longer exposures in the dark where the camera has a range for it. */
    private Range<Integer> frameRate() throws CameraAccessException {
        final Range<Integer>[] offered = manager.getCameraCharacteristics(cameraId)
            .get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        Range<Integer> best = null;
        for (Range<Integer> range : offered == null ? new Range[0] : offered) {
            if (range.getUpper() == VideoQuality.FRAMES_PER_SECOND
                && (best == null || range.getLower() < best.getLower())) {
                best = range;
            }
        }
        return best;
    }
}
