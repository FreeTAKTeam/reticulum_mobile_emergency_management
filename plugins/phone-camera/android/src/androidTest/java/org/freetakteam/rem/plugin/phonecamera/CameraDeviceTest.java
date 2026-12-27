package org.freetakteam.rem.plugin.phonecamera;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraManager;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.TextView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import network.reticulum.emergency.plugin.video.VideoReason;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/** What only a device shows: its camera, its encoder and the screen. */
@RunWith(AndroidJUnit4.class)
public final class CameraDeviceTest {
    @Rule
    public final GrantPermissionRule permission = GrantPermissionRule.grant(Manifest.permission.CAMERA);

    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();

    @Test
    public void aCameraGivesH264FromAKeyframeOnInOrder() throws Exception {
        final Context context = instrumentation.getTargetContext();
        final CameraManager cameras = context.getSystemService(CameraManager.class);
        final String camera = cameras.getCameraIdList()[0];
        final PictureGeometry.Dimensions size = PictureGeometry.choose(
            CameraSource.sizes(cameras.getCameraCharacteristics(camera)), VideoQuality.LOW.height
        );
        final BlockingQueue<byte[]> buffers = new LinkedBlockingQueue<>();
        final BlockingQueue<Long> times = new LinkedBlockingQueue<>();
        final BlockingQueue<String> lost = new LinkedBlockingQueue<>();
        // Stands in for the screen: a preview that nobody empties would stop the camera.
        try (ImageReader preview = ImageReader.newInstance(size.width, size.height, ImageFormat.PRIVATE, 3)) {
            preview.setOnImageAvailableListener(reader -> {
                final Image image = reader.acquireLatestImage();
                if (image != null) image.close();
            }, new Handler(Looper.getMainLooper()));
            final CameraSource source = new CameraSource(
                cameras, camera, preview.getSurface(), () -> lost.add("lost")
            );
            try {
                source.startEncoding(size, VideoQuality.LOW, (data, time) -> {
                    buffers.add(data);
                    times.add(time);
                });
                boolean parameters = false;
                boolean keyframe = false;
                for (int index = 0; index < 40; index++) {
                    final byte[] buffer = buffers.poll(20, TimeUnit.SECONDS);
                    assertNotNull("no picture " + index + " at " + size + ", camera " + lost, buffer);
                    parameters |= contains(buffer, 7) && contains(buffer, 8);
                    keyframe |= contains(buffer, 5);
                    assertTrue("a picture came before what decodes it", parameters);
                }
                assertTrue("no keyframe", keyframe);
                assertTrue("pictures are out of order: " + times, inOrder(times));
                source.stopEncoding();
                Thread.sleep(1_000);
                buffers.clear();
                assertEquals("the encoder goes on", null, buffers.poll(1, TimeUnit.SECONDS));
            } finally {
                source.close();
            }
        }
        assertTrue(lost.isEmpty());
    }

    /** The first buffer holds no picture, so its time means nothing. */
    private static boolean inOrder(Iterable<Long> times) {
        long before = Long.MIN_VALUE;
        int index = 0;
        for (long time : times) {
            if (index++ > 0 && time <= before) return false;
            if (index > 1) before = time;
        }
        return true;
    }

    /** Whether a unit of this type follows a start code. */
    private static boolean contains(byte[] data, int type) {
        for (int index = 0; index + 3 < data.length; index++) {
            if (data[index] == 0 && data[index + 1] == 0 && data[index + 2] == 1 && (data[index + 3] & 0x1f) == type) {
                return true;
            }
        }
        return false;
    }

    @Test
    public void theScreenShowsTheCameraAndSendsNothingWithoutRem() throws Exception {
        final Activity screen = instrumentation.startActivitySync(
            new Intent(instrumentation.getTargetContext(), CameraActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        );
        try {
            waitFor(screen, "Not sending. Press Send to show this camera to your team.");
            final Button send = waitFor(screen, () -> {
                final TextView found = find(screen.getWindow().getDecorView(), "Send");
                return found != null && found.isEnabled() ? (Button) found : null;
            });
            instrumentation.runOnMainSync(send::performClick);
            waitFor(screen, VideoReason.explain(VideoReason.NO_HOST));
            assertNotNull(find(screen.getWindow().getDecorView(), "Send"));
        } finally {
            instrumentation.runOnMainSync(screen::finish);
        }
    }

    private void waitFor(Activity screen, String text) throws InterruptedException {
        waitFor(screen, () -> find(screen.getWindow().getDecorView(), text));
    }

    private <T> T waitFor(Activity screen, Supplier<T> look) throws InterruptedException {
        final Object[] found = new Object[1];
        for (int turn = 0; turn < 100; turn++) {
            instrumentation.runOnMainSync(() -> found[0] = look.get());
            if (found[0] != null) {
                @SuppressWarnings("unchecked") final T result = (T) found[0];
                return result;
            }
            Thread.sleep(200);
        }
        throw new AssertionError("The screen says: " + allText(screen.getWindow().getDecorView()));
    }

    private static TextView find(View view, String text) {
        if (view instanceof TextView && text.contentEquals(((TextView) view).getText())) return (TextView) view;
        if (view instanceof ViewGroup) {
            for (int index = 0; index < ((ViewGroup) view).getChildCount(); index++) {
                final TextView found = find(((ViewGroup) view).getChildAt(index), text);
                if (found != null) return found;
            }
        }
        return null;
    }

    private static String allText(View view) {
        if (view instanceof TextView) return ((TextView) view).getText() + " | ";
        final StringBuilder all = new StringBuilder();
        if (view instanceof ViewGroup) {
            for (int index = 0; index < ((ViewGroup) view).getChildCount(); index++) {
                all.append(allText(((ViewGroup) view).getChildAt(index)));
            }
        }
        return all.toString();
    }
}
