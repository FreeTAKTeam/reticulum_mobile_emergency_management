package network.reticulum.emergency;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.view.Surface;
import android.view.WindowManager;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, manifest = Config.NONE)
public class VehicleHudDeviceTest {
    private static boolean keepsScreenOn(Activity activity) {
        return (activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
    }

    @Test
    public void exitRestoresTheScreenAfterRepeatedEntry() {
        final Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
        activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        final WindowManager.LayoutParams before = activity.getWindow().getAttributes();
        before.screenBrightness = 0.3f;
        activity.getWindow().setAttributes(before);
        final int cutout = before.layoutInDisplayCutoutMode;
        final HudWindow hud = new HudWindow(activity);

        hud.enter(1f);
        hud.enter(0.6f);
        assertEquals(0.6f, activity.getWindow().getAttributes().screenBrightness, 0.001f);
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, activity.getRequestedOrientation());
        assertTrue(keepsScreenOn(activity));

        hud.exit();
        assertEquals(0.3f, activity.getWindow().getAttributes().screenBrightness, 0.001f);
        assertEquals(cutout, activity.getWindow().getAttributes().layoutInDisplayCutoutMode);
        assertEquals(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, activity.getRequestedOrientation());
        assertFalse(keepsScreenOn(activity));
        assertFalse(hud.isActive());
    }

    @Test
    public void exitKeepsAScreenOnFlagThatWasAlreadySet() {
        final Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        final HudWindow hud = new HudWindow(activity);
        hud.enter(1f);
        hud.exit();
        assertTrue(keepsScreenOn(activity));
    }

    private static float brightness(Activity activity) {
        return activity.getWindow().getAttributes().screenBrightness;
    }

    @Test
    public void daylightRaisesBrightnessAndDirectSunHandsItToAndroid() {
        final Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
        final HudWindow hud = new HudWindow(activity);
        hud.enter(0.4f);
        hud.setLightLevel(HudLightSensor.DAYLIGHT);
        assertEquals(1f, brightness(activity), 0.001f);

        Settings.System.putInt(activity.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE,
            Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
        hud.setLightLevel(HudLightSensor.SUN);
        assertEquals(1f, brightness(activity), 0.001f);
        Settings.System.putInt(activity.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE,
            Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC);
        hud.setLightLevel(HudLightSensor.SUN);
        assertEquals(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE, brightness(activity), 0.001f);

        hud.setLightLevel(HudLightSensor.NIGHT);
        assertEquals(0.4f, brightness(activity), 0.001f);
    }

    @Test
    public void lightLevelIgnoresShortChangesAndHasHysteresis() {
        final List<Integer> levels = new ArrayList<>();
        final HudLightSensor light = new HudLightSensor(Robolectric.buildActivity(Activity.class).get(), levels::add);
        light.onLux(20f);
        light.onLux(3_000f);
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1));
        light.onLux(20f);
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(10));
        assertEquals(Collections.singletonList(HudLightSensor.NIGHT), levels);

        light.onLux(20_000f);
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(3));
        light.onLux(100f);
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(6));
        assertEquals(Arrays.asList(HudLightSensor.NIGHT, HudLightSensor.SUN, HudLightSensor.NIGHT), levels);

        assertEquals(HudLightSensor.DAYLIGHT, HudLightSensor.levelFor(500f, HudLightSensor.DAYLIGHT));
        assertEquals(HudLightSensor.NIGHT, HudLightSensor.levelFor(500f, HudLightSensor.NIGHT));
        assertEquals(HudLightSensor.SUN, HudLightSensor.levelFor(5_500f, HudLightSensor.SUN));
    }

    /** Row-major device-to-world matrix from the world (east, north, up) directions of the device axes. */
    private static float[] matrix(double[] x, double[] y, double[] z) {
        final float[] result = new float[9];
        for (int row = 0; row < 3; row += 1) {
            result[row * 3] = (float) x[row];
            result[row * 3 + 1] = (float) y[row];
            result[row * 3 + 2] = (float) z[row];
        }
        return result;
    }

    @Test
    public void headingIsTheSameForFlatTiltedAndUprightLandscapeMounts() {
        // Vehicle facing east. In ROTATION_90 the display's top edge is the device's +x side.
        for (int tilt = 0; tilt <= 90; tilt += 15) {
            final double angle = Math.toRadians(tilt);
            final double[] top = {Math.cos(angle), 0, Math.sin(angle)};
            final double[] screen = {-Math.sin(angle), 0, Math.cos(angle)};
            final double[] left = {0, 1, 0};
            assertEquals(90.0, HudCompassSensor.forwardHeading(matrix(top, left, screen), Surface.ROTATION_90), 0.01);
            final double[] topReversed = {-top[0], 0, -top[2]};
            assertEquals(90.0, HudCompassSensor.forwardHeading(
                matrix(topReversed, new double[] {0, -1, 0}, screen), Surface.ROTATION_270), 0.01);
        }
    }

    @Test
    public void headingCoversPortraitAndRejectsAFaceDownVerticalAmbiguity() {
        final float[] flatNorth = matrix(new double[] {1, 0, 0}, new double[] {0, 1, 0}, new double[] {0, 0, 1});
        assertEquals(0.0, HudCompassSensor.forwardHeading(flatNorth, Surface.ROTATION_0), 0.01);
        assertEquals(180.0, HudCompassSensor.forwardHeading(flatNorth, Surface.ROTATION_180), 0.01);
        final double half = Math.sqrt(0.5);
        final float[] ambiguous = matrix(new double[] {1, 0, 0}, new double[] {0, half, -half}, new double[] {0, half, half});
        assertTrue(Double.isNaN(HudCompassSensor.forwardHeading(ambiguous, Surface.ROTATION_0)));
    }

    private static Voice voice(String name, Locale locale, boolean network, Set<String> features) {
        return new Voice(name, locale, Voice.QUALITY_NORMAL, Voice.LATENCY_NORMAL, network, features);
    }

    @Test
    public void onlyInstalledVoicesThatWorkOfflineAreUsed() {
        assertTrue(HudSpeaker.isOffline(voice("local", Locale.UK, false, Collections.emptySet())));
        assertFalse(HudSpeaker.isOffline(voice("cloud", Locale.UK, true, Collections.emptySet())));
        assertFalse(HudSpeaker.isOffline(voice("missing", Locale.UK, false,
            Collections.singleton(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))));
    }

    @Test
    public void voiceFollowsTheChoiceThenThePhoneLanguage() {
        final List<Voice> voices = Arrays.asList(
            voice("us", Locale.US, false, Collections.emptySet()),
            voice("uk", Locale.UK, false, Collections.emptySet()),
            voice("it", Locale.ITALY, false, Collections.emptySet()));
        assertEquals("it", HudSpeaker.pickVoice(voices, "it", Locale.UK).getName());
        assertEquals("uk", HudSpeaker.pickVoice(voices, "", Locale.UK).getName());
        assertEquals("us", HudSpeaker.pickVoice(voices, "gone", Locale.CANADA).getName());
        assertNull(HudSpeaker.pickVoice(voices, "", Locale.JAPAN));
        assertNotEquals("us", HudSpeaker.pickVoice(voices, "", Locale.ITALY).getName());
    }
}
