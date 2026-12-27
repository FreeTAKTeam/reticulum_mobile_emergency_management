package org.freetakteam.rem.plugin.phonecamera;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.List;
import network.reticulum.emergency.plugin.video.VideoBroadcast;
import network.reticulum.emergency.plugin.video.VideoReason;

/**
 * Shows the camera and sends it when the person presses Send. The video ends when they press Stop or
 * leave this screen, so the camera never runs unseen.
 */
public final class CameraActivity extends Activity implements SurfaceHolder.Callback {
    private static final String TAG = "REM.PhoneCamera";
    private static final int REQUEST_CAMERA = 1;
    private static final int PREVIEW_HEIGHT = 720;
    private static final String QUALITY = "quality", FRONT = "front";
    private static final int LIVE_COLOR = 0xffff5a5a;

    private SharedPreferences settings;
    private SurfaceView preview;
    private TextView status;
    private Button send;
    private Button quality;
    private Button flip;
    private CameraManager cameras;
    private CameraSource source;
    private String cameraId;
    private List<PictureGeometry.Dimensions> sizes;
    private PictureGeometry.Dimensions previewSize;
    private boolean surfaceReady;
    private boolean visible;
    private boolean asked;
    private VideoBroadcast video;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        settings = getSharedPreferences("camera", MODE_PRIVATE);
        cameras = getSystemService(CameraManager.class);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(createView());
        preview.getHolder().addCallback(this);
        showControls();
    }

    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            chooseCamera();
        } else if (!asked) {
            asked = true;
            requestPermissions(new String[] {Manifest.permission.CAMERA}, REQUEST_CAMERA);
        } else {
            say("Allow the camera for REM Phone Camera in Android's settings.", false);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQUEST_CAMERA || results.length == 0) return;
        if (results[0] == PackageManager.PERMISSION_GRANTED) {
            chooseCamera();
        } else {
            say("Without the camera there is nothing to send.", false);
        }
    }

    @Override
    protected void onStop() {
        visible = false;
        stopVideo("Your video ended when you left this screen.");
        closeCamera();
        super.onStop();
    }

    // Camera

    private void chooseCamera() {
        closeCamera();
        final boolean front = settings.getBoolean(FRONT, false);
        try {
            String other = null;
            cameraId = null;
            for (String id : cameras.getCameraIdList()) {
                final Integer facing = cameras.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                final boolean isFront = facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT;
                if (isFront == front && cameraId == null) cameraId = id;
                if (isFront != front && other == null) other = id;
            }
            flip.setVisibility(cameraId != null && other != null ? View.VISIBLE : View.GONE);
            if (cameraId == null) cameraId = other;
            if (cameraId == null) {
                say("This phone has no camera that apps can use.", false);
                return;
            }
            final CameraCharacteristics chosen = cameras.getCameraCharacteristics(cameraId);
            sizes = CameraSource.sizes(chosen);
            previewSize = PictureGeometry.choose(sizes, PREVIEW_HEIGHT);
            holdUpright(chosen);
        } catch (CameraAccessException | IllegalArgumentException unavailable) {
            Log.w(TAG, "The cameras can't be read", unavailable);
            cameraId = null;
            say("The camera can't be used now.", false);
            return;
        }
        surfaceReady = false;
        layoutPreview();
        preview.getHolder().setFixedSize(previewSize.width, previewSize.height);
        // Without a change of size Android does not call surfaceChanged.
        final android.graphics.Rect now = preview.getHolder().getSurfaceFrame();
        if (preview.getHolder().getSurface().isValid()
            && now.width() == previewSize.width && now.height() == previewSize.height) {
            surfaceReady = true;
        }
        say("Not sending. Press Send to show this camera to your team.", false);
        openCamera();
    }

    private void holdUpright(CameraCharacteristics chosen) {
        final Integer sensor = chosen.get(CameraCharacteristics.SENSOR_ORIENTATION);
        final Integer facing = chosen.get(CameraCharacteristics.LENS_FACING);
        final android.content.res.Configuration device = getResources().getConfiguration();
        final int rotation = getWindowManager().getDefaultDisplay().getRotation() * 90;
        // Tablets are often landscape by nature; phones turn 90 degrees for it.
        final boolean landscapeNow = device.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        final boolean naturallyLandscape = landscapeNow == (rotation % 180 == 0);
        final boolean reverse = PictureGeometry.needsReverseLandscape(
            sensor == null ? 90 : sensor,
            facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT,
            naturallyLandscape ? 0 : 90
        );
        setRequestedOrientation(reverse
            ? ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
    }

    private void openCamera() {
        if (!visible || !surfaceReady || cameraId == null || source != null) return;
        final CameraSource[] opened = new CameraSource[1];
        opened[0] = new CameraSource(cameras, cameraId, preview.getHolder().getSurface(),
            () -> runOnUiThread(() -> {
                if (source != opened[0]) return;
                source = null;
                final String lost = "The camera stopped, or another app uses it.";
                stopVideo(lost);
                say(lost, false);
                showControls();
            }));
        source = opened[0];
        showControls();
    }

    private void closeCamera() {
        if (source != null) source.close();
        source = null;
        showControls();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {}

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        surfaceReady = previewSize != null && width == previewSize.width && height == previewSize.height;
        openCamera();
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surfaceReady = false;
        stopVideo("Your video ended when you left this screen.");
        closeCamera();
    }

    // Video

    private void startVideo() {
        final CameraSource camera = source;
        if (camera == null || video != null) return;
        final VideoQuality chosen = chosenQuality();
        final PictureGeometry.Dimensions size = PictureGeometry.choose(sizes, chosen.height);
        final VideoBroadcast[] started = new VideoBroadcast[1];
        started[0] = new VideoBroadcast(
            PhoneCameraPluginService.HOST, "camera", null, size.width, size.height, VideoQuality.FRAMES_PER_SECOND,
            new VideoBroadcast.Listener() {
                @Override
                public void onState(VideoBroadcast.State state) {
                    runOnUiThread(() -> {
                        if (video == started[0]) say(words(state), state == VideoBroadcast.State.LIVE);
                    });
                }

                @Override
                public void onKeyframeNeeded() {
                    camera.requestKeyframe();
                }

                @Override
                public void onEnded(String reason) {
                    runOnUiThread(() -> {
                        if (video == started[0]) stopVideo(VideoReason.explain(reason));
                    });
                }
            }
        );
        video = started[0];
        camera.startEncoding(size, chosen, video::submit);
        video.start();
        showControls();
    }

    private static String words(VideoBroadcast.State state) {
        switch (state) {
            case ASKING: return "Asking the hub…";
            case CONNECTING: return "Connecting to the video server…";
            case LIVE: return "● Live. Your team can watch.";
            default: return "Connection lost. Trying again…";
        }
    }

    private void stopVideo(String why) {
        if (video == null) return;
        video.stop();
        video = null;
        if (source != null) source.stopEncoding();
        say(why, false);
        showControls();
    }

    // Screen

    private VideoQuality chosenQuality() {
        return VideoQuality.named(settings.getString(QUALITY, null));
    }

    private void say(String text, boolean live) {
        status.setText(text);
        status.setTextColor(live ? LIVE_COLOR : Color.WHITE);
    }

    private void showControls() {
        final boolean sending = video != null;
        final VideoQuality chosen = chosenQuality();
        send.setText(sending ? "Stop" : "Send");
        send.setEnabled(source != null);
        quality.setText(chosen.label + " · about " + chosen.megabytesPerHour() + " MB/h");
        quality.setContentDescription("Quality " + chosen.label + ", about " + chosen.megabytesPerHour()
            + " megabytes an hour. Press to change.");
        quality.setEnabled(!sending);
        flip.setEnabled(!sending);
    }

    private View createView() {
        final FrameLayout screen = new FrameLayout(this);
        screen.setBackgroundColor(Color.BLACK);
        preview = new SurfaceView(this);
        screen.addView(preview, new FrameLayout.LayoutParams(1, 1, Gravity.CENTER));

        status = new TextView(this);
        status.setTextSize(18);
        status.setTextColor(Color.WHITE);
        status.setBackgroundColor(0xb0000000);
        status.setPadding(dp(16), dp(10), dp(16), dp(10));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        final FrameLayout.LayoutParams top = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP | Gravity.CENTER_HORIZONTAL
        );
        screen.addView(status, top);

        quality = button(() -> {
            settings.edit().putString(QUALITY, chosenQuality().next().name()).apply();
            showControls();
        });
        send = button(() -> {
            if (video == null) startVideo();
            else stopVideo("Your video ended.");
        });
        flip = button(() -> {
            settings.edit().putBoolean(FRONT, !settings.getBoolean(FRONT, false)).apply();
            chooseCamera();
        });
        flip.setText("Other camera");
        flip.setVisibility(View.GONE);
        final LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER);
        controls.setBackgroundColor(0xb0000000);
        for (Button control : new Button[] {quality, send, flip}) {
            final LinearLayout.LayoutParams place = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            place.setMargins(dp(8), dp(4), dp(8), dp(4));
            controls.addView(control, place);
        }
        screen.addView(controls, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM
        ));
        screen.addOnLayoutChangeListener((view, left, t, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (right - left != oldRight - oldLeft || bottom - t != oldBottom - oldTop) view.post(this::layoutPreview);
        });
        // Android 15 draws apps behind the system bars and the camera hole.
        screen.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        return screen;
    }

    private Button button(Runnable action) {
        final Button button = new Button(this);
        button.setMinimumHeight(dp(56));
        button.setMinimumWidth(dp(120));
        button.setOnClickListener(view -> action.run());
        return button;
    }

    /** As large as fits, in the camera's own shape. */
    private void layoutPreview() {
        final View screen = (View) preview.getParent();
        final int width = screen.getWidth() - screen.getPaddingLeft() - screen.getPaddingRight();
        final int height = screen.getHeight() - screen.getPaddingTop() - screen.getPaddingBottom();
        if (previewSize == null || width <= 0 || height <= 0) return;
        final double scale = Math.min((double) width / previewSize.width, (double) height / previewSize.height);
        final FrameLayout.LayoutParams place = (FrameLayout.LayoutParams) preview.getLayoutParams();
        place.width = (int) (previewSize.width * scale);
        place.height = (int) (previewSize.height * scale);
        preview.setLayoutParams(place);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
