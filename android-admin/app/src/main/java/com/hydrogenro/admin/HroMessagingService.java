package com.hydrogenro.admin;

import androidx.annotation.NonNull;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/**
 * Replaces the Capacitor push service (declared in AndroidManifest.xml) so
 * the nightly cash-check push is handled NATIVELY — it arrives as a
 * data-only message and must become a notification with Yes/No buttons even
 * when the app is killed. Extending the Capacitor service keeps normal
 * (job started/completed) push behavior intact.
 *
 * Also handles technician replies to office messages (inline Reply back).
 * Standard FCM notification payloads are re-posted to the tray while the
 * app is in the foreground (FCM would otherwise skip the system tray).
 */
public class HroMessagingService extends com.capacitorjs.plugins.pushnotifications.MessagingService {

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        Map<String, String> data = remoteMessage.getData();
        if ("cash_check".equals(data.get("type"))) {
            CashCheckReceiver.showCashCheckNotification(getApplicationContext(), data);
            return;
        }
        if ("parts_check".equals(data.get("type"))) {
            PartsCheckReceiver.showPartsCheckNotification(getApplicationContext(), data);
            return;
        }
        if ("expense_review".equals(data.get("type"))) {
            ExpenseReviewReceiver.showExpenseReviewNotification(getApplicationContext(), data);
            return;
        }
        if ("admin_reminder".equals(data.get("type"))) {
            ReminderPushReceiver.showReminderNotification(getApplicationContext(), data);
            return;
        }
        if ("document_share_failed".equals(data.get("type"))) {
            DocumentShareRetryReceiver.show(getApplicationContext(), data);
            return;
        }
        if ("document_share_sent".equals(data.get("type"))) {
            boolean systemAlreadyShowing =
                remoteMessage.getNotification() != null && !MainActivity.isInForeground();
            if (!systemAlreadyShowing) {
                ForegroundPushNotifier.showIfPresent(getApplicationContext(), remoteMessage);
            }
            return;
        }
        if ("tech_message_reply".equals(data.get("type"))) {
            TechMessageReplyReceiver.showTechReplyNotification(getApplicationContext(), data);
            return;
        }
        if ("tech_push_dismissed".equals(data.get("type"))
            || "tech_message_opened".equals(data.get("type"))) {
            TechPushAckNotifier.show(getApplicationContext(), data);
            return;
        }
        if ("device_prefs".equals(data.get("type"))) {
            boolean enabled = !"false".equalsIgnoreCase(String.valueOf(data.get("callAlertsEnabled")));
            DevicePrefsPlugin.applyCallAlertsEnabled(getApplicationContext(), enabled);
            return;
        }
        if ("tech_call".equals(data.get("type")) || "wrong_line_call".equals(data.get("type"))) {
            // Save caller number even when admin APK is closed/killed (data-only FCM).
            TechCallAlertStore.remember(getApplicationContext(), data);
            // A notification payload is already on the system tray while the app
            // is closed. Drawing again here stacked a second alert.
            boolean systemAlreadyShowing =
                remoteMessage.getNotification() != null && !MainActivity.isInForeground();
            if (!systemAlreadyShowing) {
                ForegroundPushNotifier.showIfPresent(getApplicationContext(), remoteMessage);
            }
            if (MainActivity.isInForeground()) {
                super.onMessageReceived(remoteMessage);
            }
            return;
        }
        if ("whatsapp_tray_clear".equals(data.get("type"))) {
            String phone = data.get("phone");
            if (phone == null || phone.isEmpty()) phone = data.get("phone_e164");
            String waMessageId = data.get("waMessageId");
            if (waMessageId != null && !waMessageId.trim().isEmpty()) {
                DevicePrefsPlugin.clearWhatsAppTrayMessage(getApplicationContext(), phone, waMessageId);
            } else {
                DevicePrefsPlugin.clearWhatsAppTrayNotification(getApplicationContext(), phone);
            }
            return;
        }
        if ("whatsapp_inbound".equals(data.get("type"))) {
            WhatsAppInboundReceiver.show(getApplicationContext(), data);
            if (MainActivity.isInForeground()) {
                super.onMessageReceived(remoteMessage);
            }
            return;
        }
        // Foreground: FCM won't auto-display notification payloads — show ourselves.
        ForegroundPushNotifier.showIfPresent(getApplicationContext(), remoteMessage);
        super.onMessageReceived(remoteMessage);
    }
}
