package network.reticulum.emergency;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Build;
import android.provider.Settings;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * Screen state of the Vehicle HUD. Everything is set on REM's own window, so the phone's
 * system brightness and rotation settings are never touched and end with the app at the latest.
 * Main thread only.
 */
final class HudWindow {
    private final Activity activity;
    private boolean active;
    private float brightness;
    private int lightLevel;
    private int savedOrientation;
    private float savedBrightness;
    private int savedCutoutMode;
    private boolean savedKeepScreenOn;

    HudWindow(Activity activity) {
        this.activity = activity;
    }

    void enter(float requestedBrightness) {
        brightness = Math.max(0.01f, Math.min(1f, requestedBrightness));
        final Window window = activity.getWindow();
        final WindowManager.LayoutParams attributes = window.getAttributes();
        if (!active) {
            active = true;
            savedOrientation = activity.getRequestedOrientation();
            savedBrightness = attributes.screenBrightness;
            savedKeepScreenOn = (attributes.flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                savedCutoutMode = attributes.layoutInDisplayCutoutMode;
            }
        }
        attributes.screenBrightness = effectiveBrightness();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            attributes.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        window.setAttributes(attributes);
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        final WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
    }

    void setLightLevel(int level) {
        lightLevel = level;
        if (active) {
            final WindowManager.LayoutParams attributes = activity.getWindow().getAttributes();
            attributes.screenBrightness = effectiveBrightness();
            activity.getWindow().setAttributes(attributes);
        }
    }

    /**
     * An app may request only the normal maximum. The panel's extra sunlight range is reserved for
     * Android's automatic brightness, so in direct sun the control goes back to Android.
     */
    private float effectiveBrightness() {
        if (lightLevel == HudLightSensor.NIGHT) {
            return brightness;
        }
        final boolean automatic = Settings.System.getInt(activity.getContentResolver(),
            Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
            == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC;
        return lightLevel == HudLightSensor.SUN && automatic
            ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL;
    }

    void exit() {
        if (!active) {
            return;
        }
        active = false;
        lightLevel = HudLightSensor.NIGHT;
        final Window window = activity.getWindow();
        final WindowManager.LayoutParams attributes = window.getAttributes();
        attributes.screenBrightness = savedBrightness;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            attributes.layoutInDisplayCutoutMode = savedCutoutMode;
        }
        window.setAttributes(attributes);
        if (!savedKeepScreenOn) {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        activity.setRequestedOrientation(savedOrientation);
        WindowCompat.getInsetsController(window, window.getDecorView()).show(WindowInsetsCompat.Type.systemBars());
    }

    boolean isActive() {
        return active;
    }
}
