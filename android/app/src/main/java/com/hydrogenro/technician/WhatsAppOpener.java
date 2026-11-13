package com.hydrogenro.technician;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Log;
import java.util.Locale;

/**
 * Hand the wa.me link to the system as a plain view intent.
 *
 * Do not wrap this in {@link Intent#createChooser} or {@code setPackage}.
 * Xiaomi, Samsung, Oppo, and Vivo only add the dual-app / cloned WhatsApp row
 * inside their own resolver. A stock chooser lists one icon per package and
 * drops the clones. Package queries in the manifest make personal WhatsApp
 * visible so that resolver can list it and its clone next to Business.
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
        return new Intent(Intent.ACTION_VIEW, url);
    }

    public static boolean open(Context context, Uri url) {
        if (context == null || url == null) return false;
        Intent intent = viewIntent(url);
        if (!(context instanceof Activity)) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No app can open " + url);
            return false;
        }
    }

    private static String lower(String raw) {
        return raw == null ? "" : raw.toLowerCase(Locale.US);
    }
}
