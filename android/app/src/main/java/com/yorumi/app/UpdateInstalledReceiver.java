package com.yorumi.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import android.widget.Toast;
import androidx.core.app.NotificationCompat;

/** Only resume a recent user-initiated update, never a routine external install. */
public final class UpdateInstalledReceiver extends BroadcastReceiver {
    private static final String PREFS = "yorumi_update";
    private static final String STARTED = "confirmation_started";
    private static final int NOTICE = 5901;

    static void expectUpdate(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong(STARTED, SystemClock.elapsedRealtime()).apply();
    }

    static void clear(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(STARTED).apply();
        dismissNotice(context);
    }

    static void dismissNotice(Context context) {
        // Android may resume the old activity before killing it to replace the APK.
        // Only the replacement broadcast should consume the pending reopen request.
        context.getSystemService(NotificationManager.class).cancel(NOTICE);
    }

    @Override public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        long started = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(STARTED, 0);
        clear(context);
        long age = SystemClock.elapsedRealtime() - started;
        if (started == 0 || age < 0 || age > 120_000) return;
        String name = context.getPackageName();
        if (!name.equals(context.getPackageManager().getInstallerPackageName(name))) return;

        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        // Some Android versions silently suppress background launches. The
        // notification is cleared in onResume if the activity does open.
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.areNotificationsEnabled()) {
            String channel = "yorumi_app_updates";
            if (Build.VERSION.SDK_INT >= 26) {
                manager.createNotificationChannel(new NotificationChannel(
                    channel, "App updates", NotificationManager.IMPORTANCE_LOW));
            }
            PendingIntent tap = PendingIntent.getActivity(context, NOTICE, open, PendingIntent.FLAG_IMMUTABLE);
            manager.notify(NOTICE, new NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_stat_download_done)
                .setContentTitle("Yorumi updated")
                .setContentText("Tap to reopen Yorumi")
                .setContentIntent(tap).setAutoCancel(true).build());
        } else {
            Toast.makeText(context, "Yorumi updated. Open Yorumi to continue.", Toast.LENGTH_LONG).show();
        }
        try {
            context.startActivity(open);
        } catch (RuntimeException ignored) {
            // The user can still launch Yorumi normally.
        }
    }
}
