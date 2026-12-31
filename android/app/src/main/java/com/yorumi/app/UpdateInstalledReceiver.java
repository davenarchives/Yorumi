package com.yorumi.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.InstallSourceInfo;
import android.os.Build;
import android.os.SystemClock;
import android.widget.Toast;
import androidx.core.app.NotificationCompat;

/** Only resume a recent user-initiated update, never a routine external install. */
public final class UpdateInstalledReceiver extends BroadcastReceiver {
    private static final String PREFS = "yorumi_update";
    private static final String STARTED = "confirmation_started";
    private static final long REOPEN_WINDOW_MS = 300_000L;
    private static final int NOTICE = 5901;

    static void expectUpdate(Context context) {
        // Use commit() so the marker is guaranteed to hit disk before Android kills this process during replacement.
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong(STARTED, SystemClock.elapsedRealtime()).commit();
    }

    static void clear(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(STARTED).commit();
        dismissNotice(context);
    }

    static void dismissNotice(Context context) {
        // Android may resume the old activity before killing it to replace the APK.
        // Only the replacement broadcast should consume the pending reopen request.
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(NOTICE);
    }

    private static boolean isSelfInstalled(Context context, String packageName) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                InstallSourceInfo info = context.getPackageManager().getInstallSourceInfo(packageName);
                return packageName.equals(info.getInitiatingPackageName())
                    || packageName.equals(info.getInstallingPackageName());
            }
            @SuppressWarnings("deprecation")
            String installer = context.getPackageManager().getInstallerPackageName(packageName);
            return packageName.equals(installer);
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        long started = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(STARTED, 0);
        clear(context);
        long age = SystemClock.elapsedRealtime() - started;
        if (started == 0 || age < 0 || age > REOPEN_WINDOW_MS) return;
        String name = context.getPackageName();
        if (!isSelfInstalled(context, name)) return;

        Intent open = context.getPackageManager().getLaunchIntentForPackage(name);
        if (open == null) {
            open = new Intent(context, MainActivity.class);
        }
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        // Some Android versions silently suppress background launches from BroadcastReceivers.
        // Post a high-priority tap-to-open notice that MainActivity.onResume() dismisses if relaunch succeeds.
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null && manager.areNotificationsEnabled()) {
            String channel = "yorumi_app_updates_v2";
            if (Build.VERSION.SDK_INT >= 26) {
                manager.createNotificationChannel(new NotificationChannel(
                    channel, "App updates", NotificationManager.IMPORTANCE_HIGH));
            }
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent tap = PendingIntent.getActivity(context, NOTICE, open, piFlags);
            manager.notify(NOTICE, new NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_stat_download_done)
                .setContentTitle("Yorumi updated")
                .setContentText("Tap to reopen Yorumi")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(tap).setAutoCancel(true).build());
        } else {
            Toast.makeText(context, "Yorumi updated. Open Yorumi to continue.", Toast.LENGTH_LONG).show();
        }
        try {
            context.startActivity(open);
        } catch (RuntimeException ignored) {
            // The user can tap the notification or launcher icon if the OS blocks background start.
        }
    }
}
