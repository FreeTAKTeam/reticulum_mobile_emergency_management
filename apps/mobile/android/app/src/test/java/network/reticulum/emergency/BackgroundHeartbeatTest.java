package network.reticulum.emergency;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlarmManager;
import org.robolectric.shadows.ShadowPowerManager;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, manifest = Config.NONE)
public final class BackgroundHeartbeatTest {
    private final Context context = RuntimeEnvironment.getApplication();
    private final ShadowAlarmManager alarms =
        Shadows.shadowOf(context.getSystemService(AlarmManager.class));

    @Test
    public void aBeatHoldsTheCpuOnlyWhileItWorksAndSchedulesTheNext() throws Exception {
        final CountDownLatch started = new CountDownLatch(1);
        final CountDownLatch finish = new CountDownLatch(1);
        try (BackgroundHeartbeat heartbeat = new BackgroundHeartbeat(context, () -> true, () -> {
            started.countDown();
            await(finish);
            throw new IllegalStateException("a failed beat must still let the CPU sleep");
        })) {
            Thread.setDefaultUncaughtExceptionHandler((thread, error) -> { });
            heartbeat.schedule();
            final ShadowAlarmManager.ScheduledAlarm alarm = alarms.getNextScheduledAlarm();
            assertTrue("must fire in Doze", alarm.allowWhileIdle);
            assertEquals(AlarmManager.ELAPSED_REALTIME_WAKEUP, alarm.type);
            assertEquals(
                SystemClock.elapsedRealtime() + BackgroundHeartbeat.INTERVAL_MS,
                alarm.triggerAtTime
            );

            fire();
            assertTrue(started.await(5, TimeUnit.SECONDS));
            final PowerManager.WakeLock wakeLock = ShadowPowerManager.getLatestWakeLock();
            assertTrue(wakeLock.isHeld());
            assertTrue(alarms.getNextScheduledAlarm() != null);

            finish.countDown();
            for (int tries = 0; wakeLock.isHeld() && tries < 100; tries += 1) {
                Thread.sleep(20);
            }
            assertFalse(wakeLock.isHeld());
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(null);
        }
        assertNull("closing cancels the alarm", alarms.peekNextScheduledAlarm());
    }

    @Test
    public void aStoppedNodeIsNotWoken() {
        final AtomicBoolean worked = new AtomicBoolean();
        try (BackgroundHeartbeat ignored =
                 new BackgroundHeartbeat(context, () -> false, () -> worked.set(true))) {
            fire();
            assertFalse(worked.get());
            assertNull(alarms.peekNextScheduledAlarm());
        }
    }

    private void fire() {
        context.sendBroadcast(
            new Intent(BackgroundHeartbeat.ACTION).setPackage(context.getPackageName())
        );
        Shadows.shadowOf(Looper.getMainLooper()).idle();
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }
}
