package com.hydrogenro.admin;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.util.Map;
import java.util.UUID;

/**
 * Morning reminder / pending-payment pushes (admin-reminders-push Netlify cron).
 * Tap or Open opens Settings on that reminder. No WhatsApp action on the card.
 */
public class ReminderPushReceiver extends BroadcastReceiver {

    private static final String TAG = "HroReminderPush";
    private static final String CHANNEL_ID = NotificationChannels.JOB_ALERTS;
    private static final int COLOR_GENERAL = Color.parseColor("#D97706");
    private static final int COLOR_PENDING = Color.parseColor("#2563EB");

    public static void showReminderNotification(Context context, Map<String, String> data) {
        if (data == null) return;
        String reminderId = data.get("reminderId");
        String title = firstNonEmpty(data.get("msgTitle"), data.get("title"));
        String body = firstNonEmpty(data.get("msgBody"), data.get("body"));
        if (reminderId == null || title == null || title.isEmpty()) return;
        if (body == null) body = "";

        NotificationChannels.ensureJobAlerts(context);

        String kind = data.get("kind");
        String tag = data.get("tag");
        if (tag == null || tag.isEmpty()) tag = "admin_reminder_" + reminderId;

        int color = COLOR_GENERAL;
        String colorHex = data.get("color");
        if (colorHex != null && colorHex.matches("#[0-9a-fA-F]{6}")) {
            try {
                color = Color.parseColor(colorHex);
            } catch (IllegalArgumentException ignored) {
                if ("pending_payment".equals(kind)) color = COLOR_PENDING;
            }
        } else if ("pending_payment".equals(kind)) {
            color = COLOR_PENDING;
        }

        String messageId = "reminder-" + reminderId + "-" + UUID.randomUUID();

        PendingIntent openPending = PendingIntent.getActivity(
            context,
            reminderId.hashCode(),
            buildOpenIntent(context, data, messageId),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(color)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
            .setContentIntent(openPending)
            .setAutoCancel(true)
            .addAction(new NotificationCompat.Action.Builder(
                R.drawable.ic_stat_notify,
                "Open",
                openPending
            ).build());

        try {
            NotificationManagerCompat.from(context).notify(tag, 0, builder.build());
        } catch (SecurityException e) {
            Log.w(TAG, "Notifications not permitted", e);
        }
    }

    private static String firstNonEmpty(String primary, String fallback) {
        if (primary != null && !primary.trim().isEmpty()) return primary;
        return fallback;
    }

    private static Intent buildOpenIntent(Context context, Map<String, String> data, String messageId) {
        Intent intent = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("google.message_id", messageId);
        if (data != null) {
            for (Map.Entry<String, String> e : data.entrySet()) {
                if (e.getKey() != null && e.getValue() != null) {
                    intent.putExtra(e.getKey(), e.getValue());
                }
            }
        }
        return intent;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        Log.d(TAG, "onReceive ignored action=" + (intent != null ? intent.getAction() : null));
    }
}
