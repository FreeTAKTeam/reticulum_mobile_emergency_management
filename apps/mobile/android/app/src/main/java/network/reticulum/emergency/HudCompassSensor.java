package network.reticulum.emergency;

import android.annotation.SuppressLint;
import android.content.Context;
import android.hardware.GeomagneticField;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.SystemClock;
import android.view.Surface;
import android.view.WindowManager;

/** Vehicle heading from the phone's orientation, for when GPS course is unavailable. */
final class HudCompassSensor implements SensorEventListener {
    interface Listener {
        void onHeading(double trueHeading, boolean reliable);
    }

    private static final long EMIT_INTERVAL_MS = 100L;
    private static final long DECLINATION_RETRY_MS = 10_000L;
    /** Earth's field is about 22 to 67 microtesla; outside that, metal or magnets are nearby. */
    private static final double MIN_FIELD_UT = 20.0;
    private static final double MAX_FIELD_UT = 70.0;
    private static final double MIN_HORIZONTAL = 0.2;

    private final Context context;
    private final SensorManager sensors;
    private final Listener listener;
    private final float[] rotation = new float[9];
    private boolean calibrated;
    private boolean fieldNormal;
    private Float declination;
    private long declinationCheckedAt;
    private long emittedAt;

    HudCompassSensor(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
        this.sensors = (SensorManager) context.getSystemService(Context.SENSOR_SERVICE);
    }

    void start() {
        register(Sensor.TYPE_ROTATION_VECTOR);
        register(Sensor.TYPE_MAGNETIC_FIELD);
    }

    private void register(int type) {
        final Sensor sensor = sensors == null ? null : sensors.getDefaultSensor(type);
        if (sensor != null) {
            sensors.registerListener(this, sensor, SensorManager.SENSOR_DELAY_UI);
        }
    }

    void stop() {
        if (sensors != null) {
            sensors.unregisterListener(this);
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        if (sensor.getType() == Sensor.TYPE_MAGNETIC_FIELD) {
            calibrated = accuracy >= SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM;
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() == Sensor.TYPE_MAGNETIC_FIELD) {
            final double field = Math.sqrt(event.values[0] * event.values[0]
                + event.values[1] * event.values[1] + event.values[2] * event.values[2]);
            fieldNormal = field >= MIN_FIELD_UT && field <= MAX_FIELD_UT;
            calibrated = event.accuracy >= SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM;
            return;
        }
        final long now = SystemClock.elapsedRealtime();
        if (now - emittedAt < EMIT_INTERVAL_MS) {
            return;
        }
        SensorManager.getRotationMatrixFromVector(rotation, event.values);
        final double magnetic = forwardHeading(rotation, displayRotation());
        if (Double.isNaN(magnetic)) {
            return;
        }
        emittedAt = now;
        refreshDeclination(now);
        final double trueHeading = magnetic + (declination == null ? 0f : declination);
        listener.onHeading((trueHeading + 360.0) % 360.0, calibrated && fieldNormal && declination != null);
    }

    /**
     * Heading of the vehicle in degrees from magnetic north, or NaN when it cannot be told.
     * Forward is the display's top edge for a phone lying flat and its back for one standing up.
     * Their sum's horizontal part points forward at every tilt in between, with no switch-over.
     */
    static double forwardHeading(float[] r, int displayRotation) {
        final int axis = displayRotation == Surface.ROTATION_90 || displayRotation == Surface.ROTATION_270 ? 0 : 1;
        final int sign = displayRotation == Surface.ROTATION_180 || displayRotation == Surface.ROTATION_270 ? -1 : 1;
        final double east = sign * r[axis] - r[2];
        final double north = sign * r[3 + axis] - r[5];
        return Math.hypot(east, north) < MIN_HORIZONTAL
            ? Double.NaN
            : (Math.toDegrees(Math.atan2(east, north)) + 360.0) % 360.0;
    }

    @SuppressWarnings("deprecation")
    private int displayRotation() {
        final WindowManager windows = (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
        return windows == null ? Surface.ROTATION_90 : windows.getDefaultDisplay().getRotation();
    }

    /** Marker bearings are from true north; Android's offline field model gives the difference. */
    @SuppressLint("MissingPermission")
    private void refreshDeclination(long now) {
        if (declination != null || (declinationCheckedAt != 0L && now - declinationCheckedAt < DECLINATION_RETRY_MS)) {
            return;
        }
        declinationCheckedAt = now;
        final LocationManager locations = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (locations == null) {
            return;
        }
        try {
            for (String provider : locations.getProviders(true)) {
                final Location location = locations.getLastKnownLocation(provider);
                if (location != null) {
                    declination = new GeomagneticField((float) location.getLatitude(), (float) location.getLongitude(),
                        (float) location.getAltitude(), System.currentTimeMillis()).getDeclination();
                    return;
                }
            }
        } catch (SecurityException ignored) {
            // Without location permission the heading stays marked unreliable.
        }
    }
}
