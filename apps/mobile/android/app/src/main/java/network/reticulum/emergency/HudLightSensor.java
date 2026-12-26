package network.reticulum.emergency;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Handler;
import android.os.Looper;

/** Tells night, daylight and direct sun apart, ignoring street lights and short shadows. Main thread only. */
final class HudLightSensor implements SensorEventListener {
    static final int NIGHT = 0;
    static final int DAYLIGHT = 1;
    static final int SUN = 2;

    interface Listener {
        void onLevel(int level);
    }

    private static final float DAYLIGHT_LUX = 800f;
    private static final float DAYLIGHT_END_LUX = 300f;
    /** Above this, Android's own automatic brightness exceeds what an app may request. */
    private static final float SUN_LUX = 6_000f;
    private static final float SUN_END_LUX = 5_000f;
    private static final long BRIGHTER_DELAY_MS = 2_000L;
    private static final long DARKER_DELAY_MS = 5_000L;

    private final SensorManager sensors;
    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int level = NIGHT;
    private int pending = NIGHT;
    private boolean measured;

    HudLightSensor(Context context, Listener listener) {
        this.sensors = (SensorManager) context.getSystemService(Context.SENSOR_SERVICE);
        this.listener = listener;
    }

    void start() {
        final Sensor sensor = sensors == null ? null : sensors.getDefaultSensor(Sensor.TYPE_LIGHT);
        if (sensor != null) {
            sensors.registerListener(this, sensor, SensorManager.SENSOR_DELAY_NORMAL);
        }
    }

    void stop() {
        if (sensors != null) {
            sensors.unregisterListener(this);
        }
        handler.removeCallbacksAndMessages(null);
        pending = level;
        measured = false;
    }

    static int levelFor(float lux, int current) {
        if (lux >= SUN_LUX || (current == SUN && lux >= SUN_END_LUX)) {
            return SUN;
        }
        return lux >= DAYLIGHT_LUX || (current >= DAYLIGHT && lux >= DAYLIGHT_END_LUX) ? DAYLIGHT : NIGHT;
    }

    void onLux(float lux) {
        final int next = levelFor(lux, level);
        if (!measured) {
            measured = true;
            pending = next;
            apply();
        } else if (next != pending) {
            // The sensor reports changes only, so steady light must be confirmed by a timer.
            pending = next;
            handler.removeCallbacksAndMessages(null);
            if (next != level) {
                handler.postDelayed(this::apply, next > level ? BRIGHTER_DELAY_MS : DARKER_DELAY_MS);
            }
        }
    }

    private void apply() {
        level = pending;
        listener.onLevel(level);
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        onLux(event.values[0]);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // Not needed: the thresholds are coarse.
    }
}
