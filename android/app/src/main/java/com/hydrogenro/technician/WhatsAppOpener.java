package com.hydrogenro.technician;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Open a CRM wa.me link in the system "Open with" sheet.
 *
 * https://wa.me is a verified app link. On many phones that sheet then lists
 * only WhatsApp Business and its dual-app clone. Personal WhatsApp
 * (com.whatsapp) and its clone still handle the whatsapp:// scheme and
 * api.whatsapp.com, so those are added as alternate intents. The intents stay
 * implicit (no setPackage) so the system can list each app's clone / dual app.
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

    public static Intent chooserIntent(Uri url) {
        Intent primary = viewIntent(url);
        Intent chooser = Intent.createChooser(primary, "Open with");
        chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        List<Intent> alternates = alternateIntents(url);
        if (!alternates.isEmpty()) {
            chooser.putExtra(
                Intent.EXTRA_ALTERNATE_INTENTS,
                alternates.toArray(new Intent[0])
            );
        }
        return chooser;
    }

    public static boolean open(Context context, Uri url) {
        if (context == null || url == null) return false;
        try {
            context.startActivity(chooserIntent(url));
            return true;
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "No app can open " + url);
            return false;
        }
    }

    private static List<Intent> alternateIntents(Uri original) {
        ArrayList<Intent> out = new ArrayList<>();
        SendTarget target = parseSendTarget(original);
        addAlternate(out, original, toWhatsAppScheme(target));
        addAlternate(out, original, toApiSend(target));
        addAlternate(out, original, toWaMe(target));
        return out;
    }

    private static void addAlternate(List<Intent> out, Uri original, Uri candidate) {
        if (candidate == null || sameLink(original, candidate)) return;
        out.add(viewIntent(candidate));
    }

    private static Intent viewIntent(Uri uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            intent.addFlags(Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER);
        }
        return intent;
    }

    private static boolean sameLink(Uri a, Uri b) {
        return a != null && b != null && a.toString().equals(b.toString());
    }

    private static Uri toWhatsAppScheme(SendTarget target) {
        if (target == null || !target.hasContent()) return null;
        Uri.Builder b = new Uri.Builder().scheme("whatsapp").authority("send");
        if (target.phone != null) b.appendQueryParameter("phone", target.phone);
        if (target.text != null) b.appendQueryParameter("text", target.text);
        return b.build();
    }

    private static Uri toApiSend(SendTarget target) {
        if (target == null || target.phone == null) return null;
        Uri.Builder b = new Uri.Builder()
            .scheme("https")
            .authority("api.whatsapp.com")
            .appendPath("send")
            .appendQueryParameter("phone", target.phone);
        if (target.text != null) b.appendQueryParameter("text", target.text);
        return b.build();
    }

    private static Uri toWaMe(SendTarget target) {
        if (target == null || target.phone == null) return null;
        Uri.Builder b = new Uri.Builder()
            .scheme("https")
            .authority("wa.me")
            .appendPath(target.phone);
        if (target.text != null) b.appendQueryParameter("text", target.text);
        return b.build();
    }

    /** Chat send links only. Group / channel short links stay on their https URL. */
    private static SendTarget parseSendTarget(Uri url) {
        if (url == null) return null;
        String scheme = lower(url.getScheme());
        String host = lower(url.getHost());
        String text = blankToNull(url.getQueryParameter("text"));

        if ("whatsapp".equals(scheme)) {
            return new SendTarget(digits(url.getQueryParameter("phone")), text);
        }
        if (!"https".equals(scheme) && !"http".equals(scheme)) return null;

        if ("wa.me".equals(host)) {
            String segment = firstPath(url);
            if (segment != null && segment.matches("[0-9]+")) {
                return new SendTarget(segment, text);
            }
            if (segment == null || segment.isEmpty() || "send".equalsIgnoreCase(segment)) {
                return new SendTarget(digits(url.getQueryParameter("phone")), text);
            }
            return null;
        }
        if ("api.whatsapp.com".equals(host)) {
            return new SendTarget(digits(url.getQueryParameter("phone")), text);
        }
        return null;
    }

    private static String firstPath(Uri url) {
        List<String> segs = url.getPathSegments();
        if (segs == null || segs.isEmpty()) return null;
        return segs.get(0);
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

    private static final class SendTarget {
        final String phone;
        final String text;

        SendTarget(String phone, String text) {
            this.phone = phone;
            this.text = text;
        }

        boolean hasContent() {
            return phone != null || text != null;
        }
    }
}
