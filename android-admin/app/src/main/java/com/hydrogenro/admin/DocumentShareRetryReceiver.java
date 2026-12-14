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
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * Failed bill / quotation / invoice send. Retry runs on the server even if
 * the admin app is closed.
 */
public class DocumentShareRetryReceiver extends BroadcastReceiver {

    private static final String TAG = "HroDocShare";
    private static final String CHANNEL_ID = NotificationChannels.JOB_ALERTS;
    private static final int COLOR_FAIL = Color.parseColor("#DC2626");
    private static final int COLOR_OK = Color.parseColor("#16A34A");
    private static final String ACTION_RETRY = "com.hydrogenro.admin.DOCUMENT_SHARE_RETRY";

    public static void show(Context context, Map<String, String> data) {
        if (data == null) return;
        String jobId = data.get("jobId");
        String sig = data.get("sig");
        String replyUrl = data.get("replyUrl");
        String title = data.get("title");
        String body = data.get("body");
        if (jobId == null || sig == null || replyUrl == null) return;
        if (title == null || title.isEmpty()) title = "Document send failed";
        if (body == null) body = "Tap Retry to send it again.";

        NotificationChannels.ensureJobAlerts(context);
        int notificationId = 0x0D0C ^ jobId.hashCode();

        Intent retry = new Intent(context, DocumentShareRetryReceiver.class)
            .setAction(ACTION_RETRY)
            .putExtra("jobId", jobId)
            .putExtra("sig", sig)
            .putExtra("replyUrl", replyUrl)
            .putExtra("notificationId", notificationId);
        PendingIntent retryPending = PendingIntent.getBroadcast(
            context,
            notificationId,
            retry,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(COLOR_FAIL)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
            .setAutoCancel(true)
            .addAction(new NotificationCompat.Action.Builder(
                R.drawable.ic_stat_notify,
                "Retry",
                retryPending
            ).build())
            .build();

        try {
            NotificationManagerCompat.from(context).notify(notificationId, notification);
        } catch (SecurityException e) {
            Log.w(TAG, "Notifications not permitted", e);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_RETRY.equals(intent.getAction())) return;
        String jobId = intent.getStringExtra("jobId");
        String sig = intent.getStringExtra("sig");
        String replyUrl = intent.getStringExtra("replyUrl");
        int notificationId = intent.getIntExtra("notificationId", 0);
        if (jobId == null || sig == null || replyUrl == null) return;

        showStatus(context, notificationId, "Retrying send…", COLOR_FAIL, false);
        final PendingResult pending = goAsync();
        new Thread(() -> {
            boolean ok = false;
            String error = "Retry failed";
            HttpURLConnection conn = null;
            try {
                String payload = "{\"jobId\":\"" + jobId + "\",\"sig\":\"" + sig + "\"}";
                conn = (HttpURLConnection) new URL(replyUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setDoOutput(true);
                conn.setConnectTimeout(20_000);
                conn.setReadTimeout(120_000);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload.getBytes(StandardCharsets.UTF_8));
                }
                int code = conn.getResponseCode();
                ok = code >= 200 && code < 300;
                if (!ok) {
                    Log.w(TAG, "Retry rejected HTTP " + code);
                    error = "Retry failed (HTTP " + code + ")";
                }
            } catch (Exception e) {
                Log.w(TAG, "Retry failed", e);
                error = "Retry failed. Check your connection.";
            } finally {
                if (conn != null) conn.disconnect();
            }
            if (ok) {
                showStatus(context, notificationId, "Document sent", COLOR_OK, true);
            } else {
                showStatus(context, notificationId, error, COLOR_FAIL, true);
            }
            pending.finish();
        }).start();
    }

    private static void showStatus(Context context, int notificationId, String text, int color, boolean done) {
        NotificationChannels.ensureJobAlerts(context);
        Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(color)
            .setContentTitle(done && color == COLOR_OK ? "Document sent" : "Document send")
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(done)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(notificationId, notification);
        } catch (SecurityException e) {
            Log.w(TAG, "Notifications not permitted", e);
        }
    }
}
