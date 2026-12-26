package network.reticulum.emergency;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;

import java.util.function.BooleanSupplier;

/** Wakes the CPU now and then: the node's own timers stop while Android suspends it. */
final class BackgroundHeartbeat implements AutoCloseable {
    static final String ACTION = "network.reticulum.emergency.action.HEARTBEAT";
    /** Doze lets an app fire about one alarm every nine minutes. */
    static final long INTERVAL_MS = 10 * 60_000L;
    /** Slightly longer than the native heartbeat timeout; normally released within seconds. */
    private static final long MAX_AWAKE_MS = 35_000L;

    private final Context context;
    private final BooleanSupplier nodeWanted;
    private final Runnable work;
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context ignored, Intent intent) {
            if (nodeWanted.getAsBoolean()) {
                schedule();
                beat();
            }
        }
    };

    BackgroundHeartbeat(Context context, BooleanSupplier nodeWanted, Runnable work) {
        this.context = context;
        this.nodeWanted = nodeWanted;
        this.work = work;
        ContextCompat.registerReceiver(
            context,
            receiver,
            new IntentFilter(ACTION),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
    }

    void schedule() {
        context.getSystemService(AlarmManager.class).setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + INTERVAL_MS,
            alarmIntent()
        );
    }

    private void beat() {
        final PowerManager.WakeLock wakeLock = context.getSystemService(PowerManager.class)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "REM:heartbeat");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire(MAX_AWAKE_MS);
        new Thread(() -> {
            try {
                work.run();
            } finally {
                wakeLock.release();
            }
        }, "rem-heartbeat").start();
    }

    private PendingIntent alarmIntent() {
        return PendingIntent.getBroadcast(
            context,
            0,
            new Intent(ACTION).setPackage(context.getPackageName()),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    @Override
    public void close() {
        context.getSystemService(AlarmManager.class).cancel(alarmIntent());
        context.unregisterReceiver(receiver);
    }
}
