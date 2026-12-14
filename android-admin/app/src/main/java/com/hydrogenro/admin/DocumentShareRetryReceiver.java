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
        String who = data.get("customerName");
        String line = who != null && !who.isEmpty() ? who : "Tap Retry to send it again";
        showCard(context, notificationId, title, line, body, COLOR_FAIL, true, jobId, sig, replyUrl);
    }

    private static void showCard(
        Context context,
        int notificationId,
        String title,
        String line,
        String detail,
        int color,
        boolean showRetry,
        String jobId,
        String sig,
        String replyUrl
    ) {
        NotificationChannels.ensureJobAlerts(context);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(color)
            .setContentTitle(title)
            .setContentText(line)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(detail != null && !detail.isEmpty() ? detail : line))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_ERROR)
            .setDefaults(Notification.DEFAULT_ALL)
            .setAutoCancel(false)
            .setOnlyAlertOnce(false);

        if (showRetry && jobId != null && sig != null && replyUrl != null) {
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
            builder.addAction(new NotificationCompat.Action.Builder(
                0,
                "Retry",
                retryPending
            ).build());
        }

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build());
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

        showCard(context, notificationId, "Retrying send…", "Sending again", "Sending again", COLOR_FAIL, false, jobId, sig, replyUrl);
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
                showCard(context, notificationId, "Document sent", "Sent", "Sent", COLOR_OK, false, null, null, null);
            } else {
                showCard(context, notificationId, "Document send failed", "Tap Retry", error, COLOR_FAIL, true, jobId, sig, replyUrl);
            }
            pending.finish();
        }).start();
    }

}
