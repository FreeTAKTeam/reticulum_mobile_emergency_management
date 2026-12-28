package org.freetakteam.rem.plugin.phonecamera;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.List;
import java.util.Map;
import network.reticulum.emergency.plugin.video.VideoBroadcast;
import network.reticulum.emergency.plugin.video.VideoHost;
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
    // REM's colors: see LiveVideoPlayer.vue, styles.css and design.md
    private static final int SURFACE = 0xff020710, BAR = 0xeb06142d;
    private static final int TITLE = 0xffe2f2ff, COPY = 0xff90a9d2;
    private static final int ACTION = 0xff8fdbff, DANGER = 0xffffb4ab, ON_PRIMARY = 0xff03192f, PRESSED = 0xff042541;
    private static final int LIVE = 0xff8ff0bd, WAITING = 0xffa9c4ea, TROUBLE = 0xffffd68a;
    // useTeamDirectory.ts
    private static final Map<String, Integer> TEAMS = Map.ofEntries(
        Map.entry("YELLOW", 0xffffd22e), Map.entry("RED", 0xffff4d57), Map.entry("BLUE", 0xff39a8ff),
        Map.entry("ORANGE", 0xffff9d38), Map.entry("MAGENTA", 0xffee65c5), Map.entry("MAROON", 0xffa95367),
        Map.entry("PURPLE", 0xff9d72ff), Map.entry("DARK_BLUE", 0xff4576c9), Map.entry("CYAN", 0xff37d5e8),
        Map.entry("TEAL", 0xff3bc4af), Map.entry("GREEN", 0xff55d879), Map.entry("DARK_GREEN", 0xff3a9c5a),
        Map.entry("BROWN", 0xffa8794f)
    );

    private SharedPreferences settings;
    private SurfaceView preview;
    private TextView title;
    private TextView status;
    private TextView badge;
    private TextView team;
    private Button send;
    private Button quality;
    private ImageButton flip;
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
            say("Allow the camera for REM Phone Camera in Android's settings.");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQUEST_CAMERA || results.length == 0) return;
        if (results[0] == PackageManager.PERMISSION_GRANTED) {
            chooseCamera();
        } else {
            say("Without the camera there is nothing to send.");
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
                say("This phone has no camera that apps can use.");
                return;
            }
            final CameraCharacteristics chosen = cameras.getCameraCharacteristics(cameraId);
            sizes = CameraSource.sizes(chosen);
            previewSize = PictureGeometry.choose(sizes, PREVIEW_HEIGHT);
            final Integer facing = chosen.get(CameraCharacteristics.LENS_FACING);
            title.setText(facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT ? "Front cam" : "Back cam");
            holdUpright(chosen);
        } catch (CameraAccessException | IllegalArgumentException unavailable) {
            Log.w(TAG, "The cameras can't be read", unavailable);
            cameraId = null;
            say("The camera can't be used now.");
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
        say("Not sending. Press Send to show this camera to your team.");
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
                say(lost);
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
                        if (video == started[0]) show(state);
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

    private void show(VideoBroadcast.State state) {
        switch (state) {
            case ASKING: say("Asking the hub…", "Asking", WAITING); break;
            case CONNECTING: say("Connecting to the video server…", "Connecting", WAITING); break;
            case LIVE:
                say("", "Live", LIVE);
                showTeam(video.team());
                break;
            default: say("Connection lost. Trying again…", "Reconnecting", TROUBLE);
        }
    }

    private void stopVideo(String why) {
        if (video == null) return;
        video.stop();
        video = null;
        if (source != null) source.stopEncoding();
        say(why);
        showControls();
    }

    // Screen

    private VideoQuality chosenQuality() {
        return VideoQuality.named(settings.getString(QUALITY, null));
    }

    /** The bar has one row, so a message takes the place of the title. */
    private void say(String text) {
        status.setText(text);
        title.setVisibility(text.isEmpty() ? View.VISIBLE : View.GONE);
        team.setVisibility(View.GONE);
        badge.setVisibility(View.GONE);
    }

    private void say(String text, String word, int color) {
        say(text);
        fill(badge, word, color);
    }

    private void showTeam(VideoHost.Team watching) {
        final int color = TEAMS.getOrDefault(watching.color, 0xff7fcfff);
        team.setCompoundDrawableTintList(ColorStateList.valueOf(color));
        team.setContentDescription("Team " + watching.name + " can watch.");
        fill(team, watching.name, color);
    }

    private void fill(TextView bubble, String word, int color) {
        bubble.setText(word);
        bubble.setTextColor(color);
        bubble.setBackground(shape(Color.TRANSPARENT, Color.TRANSPARENT, color & 0xffffff | 0x99000000, 999));
        bubble.setVisibility(View.VISIBLE);
    }

    private void showControls() {
        final boolean sending = video != null;
        final VideoQuality chosen = chosenQuality();
        send.setText(sending ? "Stop" : "Send");
        if (sending) look(send, R.drawable.ic_stop, DANGER, 0xe00a2348, 0xeb061836, 0x8cffb4ab);
        else look(send, R.drawable.ic_broadcast, ON_PRIMARY, 0xff64beff, 0xff179ce8, 0xc2d6f8ff);
        send.setEnabled(source != null);
        quality.setText(chosen.label + " · " + chosen.megabytesPerHour() + " MB/h");
        quality.setContentDescription("Quality " + chosen.label + ", about " + chosen.megabytesPerHour()
            + " megabytes an hour. Press to change.");
        quality.setEnabled(!sending);
        flip.setEnabled(!sending);
        for (View control : new View[] {send, quality, flip}) control.setAlpha(control.isEnabled() ? 1 : 0.5f);
    }

    /** The picture with a bar below, as in REM's own video player. */
    private View createView() {
        final FrameLayout picture = new FrameLayout(this);
        picture.setBackgroundColor(Color.BLACK);
        preview = new SurfaceView(this);
        picture.addView(preview, new FrameLayout.LayoutParams(1, 1, Gravity.CENTER));
        picture.addOnLayoutChangeListener((view, left, t, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (right - left != oldRight - oldLeft || bottom - t != oldBottom - oldTop) view.post(this::layoutPreview);
        });

        title = new TextView(this);
        title.setTextSize(16);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(TITLE);
        title.setMaxLines(1);
        badge = bubble();
        team = bubble();
        team.setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.ic_users_three, 0, 0, 0);
        team.setCompoundDrawablePadding(dp(6));
        team.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status = new TextView(this);
        status.setTextSize(13);
        status.setTextColor(COPY);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        final LinearLayout words = new LinearLayout(this);
        words.setGravity(Gravity.CENTER_VERTICAL);
        words.setBaselineAligned(false);
        for (View part : new View[] {title, badge, team}) {
            final LinearLayout.LayoutParams place = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            place.setMarginEnd(dp(8));
            words.addView(part, place);
        }
        words.addView(status, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));

        quality = button(() -> {
            settings.edit().putString(QUALITY, chosenQuality().next().name()).apply();
            showControls();
        });
        look(quality, R.drawable.ic_gauge, ACTION, 0xe00a2348, 0xeb061836, 0x734a85cf);
        flip = new ImageButton(this);
        flip.setImageResource(R.drawable.ic_camera_rotate);
        flip.setImageTintList(pressable(ACTION));
        flip.setBackground(background(0xe00a2348, 0xeb061836, 0x734a85cf, 12));
        flip.setContentDescription("Other camera");
        flip.setOnClickListener(view -> {
            settings.edit().putBoolean(FRONT, !settings.getBoolean(FRONT, false)).apply();
            chooseCamera();
        });
        flip.setVisibility(View.GONE);
        send = button(() -> {
            if (video == null) startVideo();
            else stopVideo("Your video ended.");
        });
        send.setMinWidth(dp(120));

        final LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(BAR);
        bar.setPadding(dp(12), dp(4), dp(4), dp(4));
        bar.addView(words, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        for (View control : new View[] {quality, flip, send}) {
            final LinearLayout.LayoutParams place = new LinearLayout.LayoutParams(
                control == flip ? dp(48) : LinearLayout.LayoutParams.WRAP_CONTENT, dp(48));
            place.setMarginEnd(dp(8));
            bar.addView(control, place);
        }

        final LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setBackgroundColor(SURFACE);
        screen.addView(picture, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        screen.addView(bar, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        // Android 15 draws apps behind the system bars and the camera hole.
        screen.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        return screen;
    }

    private TextView bubble() {
        final TextView bubble = new TextView(this);
        bubble.setTextSize(12);
        bubble.setTypeface(Typeface.DEFAULT_BOLD);
        bubble.setAllCaps(true);
        bubble.setLetterSpacing(0.06f);
        bubble.setMaxLines(1);
        bubble.setEllipsize(TextUtils.TruncateAt.END);
        bubble.setGravity(Gravity.CENTER_VERTICAL);
        bubble.setPadding(dp(10), dp(4), dp(10), dp(4));
        bubble.setVisibility(View.GONE);
        return bubble;
    }

    private Button button(Runnable action) {
        final Button button = new Button(this);
        button.setTextSize(13);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setLetterSpacing(0.08f);
        button.setCompoundDrawablePadding(dp(8));
        button.setStateListAnimator(null);
        button.setOnClickListener(view -> action.run());
        return button;
    }

    private void look(Button button, int icon, int color, int top, int bottom, int border) {
        button.setCompoundDrawablesRelativeWithIntrinsicBounds(icon, 0, 0, 0);
        button.setCompoundDrawableTintList(pressable(color));
        button.setTextColor(pressable(color));
        button.setBackground(background(top, bottom, border, 999));
        button.setPadding(dp(16), 0, dp(18), 0);
    }

    private static ColorStateList pressable(int color) {
        return new ColorStateList(new int[][] {{android.R.attr.state_pressed}, {}}, new int[] {PRESSED, color});
    }

    private Drawable background(int top, int bottom, int border, int radius) {
        final StateListDrawable background = new StateListDrawable();
        final Drawable bright = shape(0xf5c4f0ff, 0xf076d4ff, 0xdbe0f8ff, radius);
        background.addState(new int[] {android.R.attr.state_pressed}, bright);
        background.addState(new int[] {android.R.attr.state_focused}, shape(top, bottom, 0xdbe0f8ff, radius));
        background.addState(new int[0], shape(top, bottom, border, radius));
        return background;
    }

    private Drawable shape(int top, int bottom, int border, int radius) {
        final GradientDrawable shape = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM, new int[] {top, bottom});
        shape.setCornerRadius(dp(radius));
        shape.setStroke(dp(1), border);
        return shape;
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
