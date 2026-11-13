package com.hydrogenro.technician;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;
import java.util.List;
import java.util.Locale;

/**
 * Open a CRM WhatsApp link on the phone's own app sheet.
 *
 * https://wa.me is a verified link. This phone treats WhatsApp Business as the
 * handler, so that sheet is Business plus the Business clone only.
 * whatsapp://send is not a verified link. Personal WhatsApp, WhatsApp Business,
 * and each dual-app clone all register it.
 *
 * Do not wrap this in {@link Intent#createChooser} or {@code setPackage}.
 * The stock chooser lists one icon per package and drops the clones. The phone
 * resolver adds the clone rows only for a plain view intent.
 */
public final class WhatsAppOpener {
    private static final String TAG = "HroWhatsAppOpener";

    private WhatsAppOpener() {}

    public static boolean isWhatsAppLink(Uri url) {
        if (url == null) return false;
        String scheme = lower(url.getScheme());
        if ("whatsapp".equals(scheme)) return true;
        if (!"https".equals(scheme) && !"http".equals(scheme)) return false;
        String host = lower(url.getHost());
        return "wa.me".equals(host)
            || "api.whatsapp.com".equals(host)
            || "chat.whatsapp.com".equals(host);
    }

    public static Intent viewIntent(Uri url) {
        Uri schemeUri = toWhatsAppScheme(url);
        return new Intent(Intent.ACTION_VIEW, schemeUri != null ? schemeUri : url);
    }

    public static boolean open(Context context, Uri url) {
        if (context == null || url == null) return false;
        if (start(context, viewIntent(url))) return true;
        if (toWhatsAppScheme(url) != null && start(context, new Intent(Intent.ACTION_VIEW, url))) {
            return true;
        }
        Log.w(TAG, "No app can open " + url);
        return false;
    }

    private static boolean start(Context context, Intent intent) {
        if (!(context instanceof Activity)) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    /** Chat send links become whatsapp://send. Group invites stay on https. */
    private static Uri toWhatsAppScheme(Uri url) {
        if (url == null) return null;
        String scheme = lower(url.getScheme());
        if ("whatsapp".equals(scheme)) return url;
        if (!"https".equals(scheme) && !"http".equals(scheme)) return null;

        String host = lower(url.getHost());
        String text = blankToNull(url.getQueryParameter("text"));
        String phone = null;
        if ("wa.me".equals(host)) {
            String segment = firstPath(url);
            if (segment != null && segment.matches("[0-9]+")) {
                phone = segment;
            } else if (segment == null || segment.isEmpty() || "send".equalsIgnoreCase(segment)) {
                phone = digits(url.getQueryParameter("phone"));
            } else {
                return null;
            }
        } else if ("api.whatsapp.com".equals(host)) {
            phone = digits(url.getQueryParameter("phone"));
        } else {
            return null;
        }
        if (phone == null && text == null) return null;

        Uri.Builder builder = new Uri.Builder().scheme("whatsapp").authority("send");
        if (phone != null) builder.appendQueryParameter("phone", phone);
        if (text != null) builder.appendQueryParameter("text", text);
        return builder.build();
    }

    private static String firstPath(Uri url) {
        List<String> segments = url.getPathSegments();
        if (segments == null || segments.isEmpty()) return null;
        return segments.get(0);
    }

    private static String digits(String raw) {
        if (raw == null) return null;
        String cleaned = raw.replaceAll("\\D", "");
        return cleaned.isEmpty() ? null : cleaned;
    }

    private static String blankToNull(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String lower(String raw) {
        return raw == null ? "" : raw.toLowerCase(Locale.US);
    }
}
