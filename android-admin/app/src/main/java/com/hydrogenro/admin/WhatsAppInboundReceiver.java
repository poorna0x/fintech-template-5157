package com.hydrogenro.admin;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.json.JSONObject;

/**
 * WhatsApp inbound tray on the Admin APK. Data-only FCM so Reply and
 * Mark as read work even when the app is killed.
 */
public class WhatsAppInboundReceiver extends BroadcastReceiver {

    private static final String TAG = "HroWaInbound";
    private static final String CHANNEL_ID = NotificationChannels.JOB_ALERTS;
    private static final int COLOR_WA = Color.parseColor("#25D366");
    private static final int COLOR_OK = Color.parseColor("#16A34A");
    private static final int REPLY_MAX = 1000;

    public static final String ACTION_REPLY = "com.hydrogenro.admin.WA_INBOUND_REPLY";
    public static final String ACTION_READ = "com.hydrogenro.admin.WA_INBOUND_READ";
    public static final String KEY_REPLY = "wa_reply_text";

    public static final String EXTRA_TOKEN = "replyToken";
    public static final String EXTRA_ACTION_URL = "actionUrl";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";
    public static final String EXTRA_TAG = "tag";
    public static final String EXTRA_PHONE = "phone";
    public static final String EXTRA_WA_MESSAGE_ID = "waMessageId";
    public static final String EXTRA_NOTIFICATION_ID = "notificationId";

    public static void show(Context context, Map<String, String> data) {
        if (data == null) return;
        String phone = firstNonEmpty(data.get("phone"), data.get("phone_e164"));
        if (phone == null) return;
        phone = phone.replaceAll("\\D", "");
        if (phone.isEmpty()) return;

        if (MainActivity.isInForeground()) {
            Log.i(TAG, "Skip WhatsApp tray — app open");
            return;
        }
        if (DevicePrefsPlugin.isViewingWhatsAppPhone(context, phone)) {
            Log.i(TAG, "Skip WhatsApp tray — already in that chat");
            return;
        }

        NotificationChannels.ensureJobAlerts(context);

        String title = firstNonEmpty(data.get("title"), data.get("msgTitle"));
        if (title == null) title = "WhatsApp";
        String body = firstNonEmpty(data.get("body"), data.get("msgBody"));
        if (body == null) body = "";
        String tag = data.get("tag");
        if (tag == null || tag.isEmpty()) tag = DevicePrefsPlugin.whatsAppTrayTag(phone);
        String token = data.get("replyToken");
        String actionUrl = data.get("actionUrl");
        String waMessageId = data.get("waMessageId");
        int notificationId = notificationIdFor(tag, waMessageId);

        Intent openIntent = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        openIntent.putExtra("google.message_id", "wa-" + notificationId);
        openIntent.putExtra("type", "whatsapp_inbound");
        openIntent.putExtra("phone", phone);
        openIntent.putExtra("panel", "whatsapp-inbox");
        openIntent.putExtra("tag", tag);
        PendingIntent openPending = PendingIntent.getActivity(
            context,
            notificationId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_whatsapp)
            .setColor(COLOR_WA)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
            .setContentIntent(openPending)
            .setAutoCancel(true);

        if (token != null && !token.isEmpty() && actionUrl != null && !actionUrl.isEmpty()) {
            builder.addAction(replyAction(context, notificationId, token, actionUrl, title, body, tag, phone, waMessageId));
            builder.addAction(readAction(context, notificationId, token, actionUrl, tag, phone, waMessageId));
        }

        try {
            NotificationManagerCompat.from(context).notify(tag, notificationId, builder.build());
            Log.i(TAG, "Posted WhatsApp tray tag=" + tag);
        } catch (SecurityException e) {
            Log.w(TAG, "Notifications not permitted", e);
        }
    }

    private static NotificationCompat.Action replyAction(
        Context context,
        int notificationId,
        String token,
        String actionUrl,
        String title,
        String body,
        String tag,
        String phone,
        String waMessageId
    ) {
        RemoteInput remoteInput = new RemoteInput.Builder(KEY_REPLY).setLabel("Reply").build();
        Intent intent = baseIntent(context, ACTION_REPLY, notificationId, token, actionUrl, tag, phone)
            .putExtra(EXTRA_TITLE, title)
            .putExtra(EXTRA_BODY, body)
            .putExtra(EXTRA_WA_MESSAGE_ID, waMessageId != null ? waMessageId : "");
        PendingIntent pending = PendingIntent.getBroadcast(
            context,
            notificationId ^ 0x51,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT |
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0)
        );
        return new NotificationCompat.Action.Builder(R.drawable.ic_stat_whatsapp, "Reply", pending)
            .addRemoteInput(remoteInput)
            .setAllowGeneratedReplies(false)
            .build();
    }

    private static NotificationCompat.Action readAction(
        Context context,
        int notificationId,
        String token,
        String actionUrl,
        String tag,
        String phone,
        String waMessageId
    ) {
        Intent intent = baseIntent(context, ACTION_READ, notificationId, token, actionUrl, tag, phone)
            .putExtra(EXTRA_WA_MESSAGE_ID, waMessageId != null ? waMessageId : "");
        PendingIntent pending = PendingIntent.getBroadcast(
            context,
            notificationId ^ 0x52,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Action.Builder(
                R.drawable.ic_stat_whatsapp,
                "Mark as read",
                pending
            )
            .build();
    }

    private static Intent baseIntent(
        Context context,
        String action,
        int notificationId,
        String token,
        String actionUrl,
        String tag,
        String phone
    ) {
        return new Intent(context, WhatsAppInboundReceiver.class)
            .setAction(action)
            .putExtra(EXTRA_TOKEN, token)
            .putExtra(EXTRA_ACTION_URL, actionUrl)
            .putExtra(EXTRA_TAG, tag)
            .putExtra(EXTRA_PHONE, phone)
            .putExtra(EXTRA_NOTIFICATION_ID, notificationId);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (!ACTION_REPLY.equals(action) && !ACTION_READ.equals(action)) return;

        String token = intent.getStringExtra(EXTRA_TOKEN);
        String actionUrl = intent.getStringExtra(EXTRA_ACTION_URL);
        String tag = intent.getStringExtra(EXTRA_TAG);
        String phone = intent.getStringExtra(EXTRA_PHONE);
        String waMessageId = intent.getStringExtra(EXTRA_WA_MESSAGE_ID);
        int notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0);
        if (token == null || actionUrl == null) return;
        if (waMessageId == null || waMessageId.trim().isEmpty()) return;

        String reply = "";
        if (ACTION_REPLY.equals(action)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence typed = results != null ? results.getCharSequence(KEY_REPLY) : null;
            reply = typed != null ? typed.toString().trim() : "";
            if (reply.isEmpty()) return;
            if (reply.length() > REPLY_MAX) reply = reply.substring(0, REPLY_MAX);
        }

        final String replyFinal = reply;
        final boolean isReply = ACTION_REPLY.equals(action);
        showStatus(context, tag, notificationId, isReply ? "Sending reply…" : "Marking as read…", false);

        final PendingResult pending = goAsync();
        new Thread(() -> {
            boolean ok = false;
            String error = isReply ? "Couldn't send — try again." : "Couldn't mark as read.";
            HttpURLConnection conn = null;
            try {
                JSONObject payload = new JSONObject();
                payload.put("token", token);
                payload.put("action", isReply ? "reply" : "read");
                payload.put("waMessageId", waMessageId);
                if (isReply) payload.put("reply", replyFinal);
                conn = (HttpURLConnection) new URL(actionUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setDoOutput(true);
                conn.setConnectTimeout(12_000);
                conn.setReadTimeout(12_000);
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                int code = conn.getResponseCode();
                ok = code == 200;
                if (!ok) {
                    Log.w(TAG, "WhatsApp notification action rejected: HTTP " + code);
                    if (code == 409) error = "24h window closed. Open the chat to send a template.";
                }
            } catch (Exception e) {
                Log.w(TAG, "WhatsApp notification action failed", e);
            } finally {
                if (conn != null) conn.disconnect();
            }

            if (ok) {
                if (phone != null) {
                    DevicePrefsPlugin.clearWhatsAppTrayMessage(context, phone, waMessageId);
                } else {
                    NotificationManagerCompat.from(context).cancel(tag, notificationId);
                }
                showStatus(
                    context,
                    statusTag(phone),
                    notificationId,
                    isReply ? "Reply sent" : "Marked as read",
                    true
                );
            } else {
                showStatus(context, tag, notificationId, error, false);
            }
            pending.finish();
        }).start();
    }

    private static String statusTag(String phone) {
        String digits = phone == null ? "" : phone.replaceAll("\\D", "");
        return digits.isEmpty() ? "wa_status" : "wa_status_" + digits;
    }

    private static void showStatus(
        Context context,
        String tag,
        int notificationId,
        String text,
        boolean success
    ) {
        String notifTag = (tag != null && !tag.isEmpty()) ? tag : "whatsapp_inbound";
        Notification notification = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_whatsapp)
            .setColor(success ? COLOR_OK : COLOR_WA)
            .setContentTitle(success ? "WhatsApp" : "WhatsApp")
            .setContentText(text)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setTimeoutAfter(success ? 4000 : 8000)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(notifTag, notificationId, notification);
        } catch (SecurityException e) {
            Log.w(TAG, "Notifications not permitted", e);
        }
    }

    private static int notificationIdFor(String tag, String waMessageId) {
        if (waMessageId != null && !waMessageId.isEmpty()) {
            return Math.abs(waMessageId.hashCode());
        }
        return Math.abs((tag != null ? tag : "whatsapp_inbound").hashCode());
    }

    private static String firstNonEmpty(String a, String b) {
        if (a != null && !a.isEmpty()) return a;
        if (b != null && !b.isEmpty()) return b;
        return null;
    }
}
