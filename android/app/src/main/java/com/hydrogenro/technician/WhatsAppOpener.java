package com.hydrogenro.technician;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.UserHandle;
import android.util.Log;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.TextView;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * CRM Open WhatsApp sheet: personal WhatsApp, WhatsApp Business, and the
 * dual-app clone of each.
 *
 * The system sheet cannot show all four at once. An https://wa.me link is
 * captured by WhatsApp Business, so Xiaomi/Oppo/Vivo only add that app's
 * clone. A generic chooser lists one icon per package and drops clones.
 */
public final class WhatsAppOpener {
    private static final String TAG = "HroWhatsAppOpener";
    private static final int DUAL_USER_ID = 999;
    private static final String[] PREFERRED = {"com.whatsapp", "com.whatsapp.w4b"};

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

    /** Notification path. Leave https://wa.me alone so the phone can add its clone. */
    public static Intent viewIntent(Uri url) {
        return new Intent(Intent.ACTION_VIEW, url);
    }

    public static boolean open(Context context, Uri url) {
        if (context == null || url == null) return false;
        // Default: phone sheet with WhatsApp Business and its clone.
        if (!DevicePrefsPlugin.whatsAppOpenAllApps(context) || !(context instanceof Activity)) {
            return start(context, viewIntent(url));
        }
        Activity activity = (Activity) context;
        SendTarget target = parseSendTarget(url);
        List<Choice> choices = choices(activity.getPackageManager(), target);
        if (choices.isEmpty()) {
            return start(activity, viewIntent(url));
        }
        if (choices.size() == 1) {
            launch(activity, choices.get(0), target, url);
            return true;
        }
        showPicker(activity, choices, target, url);
        return true;
    }

    private static void showPicker(Activity activity, List<Choice> choices, SendTarget target, Uri original) {
        ChoiceAdapter adapter = new ChoiceAdapter(activity, choices);
        new AlertDialog.Builder(activity)
            .setTitle("Open with")
            .setAdapter(adapter, (dialog, which) -> launch(activity, choices.get(which), target, original))
            .setNegativeButton(android.R.string.cancel, null)
            .show();
    }

    private static void launch(Context context, Choice choice, SendTarget target, Uri original) {
        Uri scheme = toWhatsAppScheme(target);
        Intent intent = new Intent(Intent.ACTION_VIEW, scheme != null ? scheme : original);
        intent.setPackage(choice.packageName);
        if (!choice.clone) {
            // Skip Xiaomi's second "original or clone" prompt and open the main app.
            intent.putExtra("android.intent.extra.xspace_userid_selected", true);
            if (!start(context, intent)) {
                start(context, new Intent(Intent.ACTION_VIEW, original).setPackage(choice.packageName));
            }
            return;
        }
        intent.putExtra("userId", DUAL_USER_ID);
        if (startAsUser(context, intent, DUAL_USER_ID)) return;
        // https is what makes this phone offer the clone. whatsapp:// does not.
        Uri https = toHttps(target);
        Intent fallback = new Intent(Intent.ACTION_VIEW, https != null ? https : original);
        fallback.setPackage(choice.packageName);
        if (!start(context, fallback)) {
            start(context, new Intent(Intent.ACTION_VIEW, original));
        }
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

    private static boolean startAsUser(Context context, Intent intent, int userId) {
        HiddenApi.allow();
        try {
            if (!(context instanceof Activity)) {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            Object user = UserHandle.class.getMethod("of", int.class).invoke(null, userId);
            Method method = Context.class.getMethod("startActivityAsUser", Intent.class, UserHandle.class);
            method.invoke(context, intent, user);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "Could not open cloned app directly");
            return false;
        }
    }

    private static List<Choice> choices(PackageManager pm, SendTarget target) {
        HiddenApi.allow();
        Map<String, ResolveInfo> main = new LinkedHashMap<>();
        collect(pm, main, probeIntents(target), 0);
        List<ResolveInfo> clones = collectClones(pm, probeIntents(target));
        boolean cloneQueryFailed = clones == null;

        List<String> packages = new ArrayList<>();
        for (String pkg : PREFERRED) {
            if (main.containsKey(pkg)) packages.add(pkg);
        }
        for (String pkg : main.keySet()) {
            if (!packages.contains(pkg)) packages.add(pkg);
        }

        List<Choice> out = new ArrayList<>();
        for (String pkg : packages) {
            ResolveInfo info = main.get(pkg);
            if (info == null) continue;
            CharSequence label = info.loadLabel(pm);
            String name = label == null ? pkg : label.toString();
            Drawable icon = info.loadIcon(pm);
            out.add(new Choice(pkg, name, icon, false));
            if (hasClone(pkg, clones, cloneQueryFailed)) {
                out.add(new Choice(pkg, name + " clone", icon, true));
            }
        }
        return out;
    }

    private static boolean hasClone(String pkg, List<ResolveInfo> clones, boolean cloneQueryFailed) {
        if (clones != null) {
            for (ResolveInfo info : clones) {
                if (info.activityInfo != null && pkg.equals(info.activityInfo.packageName)) return true;
            }
            return false;
        }
        return "com.whatsapp".equals(pkg) || "com.whatsapp.w4b".equals(pkg);
    }

    private static void collect(PackageManager pm, Map<String, ResolveInfo> into, List<Intent> probes, int userId) {
        for (Intent probe : probes) {
            List<ResolveInfo> found = query(pm, probe, userId);
            if (found == null) continue;
            for (ResolveInfo info : found) {
                if (info.activityInfo == null || info.activityInfo.packageName == null) continue;
                into.putIfAbsent(info.activityInfo.packageName, info);
            }
        }
    }

    /** Null means the dual-app user could not be queried. */
    private static List<ResolveInfo> collectClones(PackageManager pm, List<Intent> probes) {
        List<ResolveInfo> all = new ArrayList<>();
        boolean any = false;
        for (Intent probe : probes) {
            List<ResolveInfo> found = query(pm, probe, DUAL_USER_ID);
            if (found == null) continue;
            any = true;
            all.addAll(found);
        }
        return any ? all : null;
    }

    @SuppressWarnings("unchecked")
    private static List<ResolveInfo> query(PackageManager pm, Intent intent, int userId) {
        try {
            if (userId == 0) {
                return pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY);
            }
            Method method = PackageManager.class.getMethod(
                "queryIntentActivitiesAsUser",
                Intent.class,
                int.class,
                int.class
            );
            Object result = method.invoke(pm, intent, PackageManager.MATCH_DEFAULT_ONLY, userId);
            if (result instanceof List) return (List<ResolveInfo>) result;
        } catch (Throwable t) {
            Log.w(TAG, "Query user " + userId + " failed");
        }
        return null;
    }

    private static List<Intent> probeIntents(SendTarget target) {
        List<Intent> probes = new ArrayList<>();
        Uri scheme = toWhatsAppScheme(target);
        if (scheme != null) probes.add(new Intent(Intent.ACTION_VIEW, scheme));
        Uri https = toHttps(target);
        if (https != null) probes.add(new Intent(Intent.ACTION_VIEW, https));
        if (probes.isEmpty()) {
            probes.add(new Intent(Intent.ACTION_VIEW, Uri.parse("whatsapp://send")));
            probes.add(new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/")));
        }
        return probes;
    }

    private static Uri toWhatsAppScheme(SendTarget target) {
        if (target == null || !target.hasContent()) return null;
        Uri.Builder builder = new Uri.Builder().scheme("whatsapp").authority("send");
        if (target.phone != null) builder.appendQueryParameter("phone", target.phone);
        if (target.text != null) builder.appendQueryParameter("text", target.text);
        return builder.build();
    }

    private static Uri toHttps(SendTarget target) {
        if (target == null || target.phone == null) return null;
        Uri.Builder builder = new Uri.Builder().scheme("https").authority("wa.me").appendPath(target.phone);
        if (target.text != null) builder.appendQueryParameter("text", target.text);
        return builder.build();
    }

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
            if (segment != null && segment.matches("[0-9]+")) return new SendTarget(segment, text);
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

    private static final class Choice {
        final String packageName;
        final String label;
        final Drawable icon;
        final boolean clone;

        Choice(String packageName, String label, Drawable icon, boolean clone) {
            this.packageName = packageName;
            this.label = label;
            this.icon = icon;
            this.clone = clone;
        }
    }

    private static final class ChoiceAdapter extends ArrayAdapter<Choice> {
        ChoiceAdapter(Context context, List<Choice> choices) {
            super(context, android.R.layout.select_dialog_item, choices);
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            TextView text = (TextView) (convertView != null
                ? convertView
                : LayoutInflater.from(parent.getContext()).inflate(android.R.layout.select_dialog_item, parent, false));
            Choice choice = getItem(position);
            if (choice == null) return text;
            text.setText(choice.label);
            Drawable icon = choice.icon == null ? null : choice.icon.mutate();
            if (icon != null) {
                int size = (int) (40 * text.getResources().getDisplayMetrics().density);
                icon.setBounds(0, 0, size, size);
            }
            text.setCompoundDrawables(icon, null, null, null);
            text.setCompoundDrawablePadding((int) (16 * text.getResources().getDisplayMetrics().density));
            return text;
        }
    }

    /** Lets this sideloaded app call the hidden dual-app user APIs. */
    private static final class HiddenApi {
        private static boolean done;

        static void allow() {
            if (done) return;
            done = true;
            try {
                Method forName = Class.class.getDeclaredMethod("forName", String.class);
                Method getDeclaredMethod = Class.class.getDeclaredMethod(
                    "getDeclaredMethod",
                    String.class,
                    Class[].class
                );
                Class<?> vmRuntime = (Class<?>) forName.invoke(null, "dalvik.system.VMRuntime");
                Method getRuntime = (Method) getDeclaredMethod.invoke(vmRuntime, "getRuntime", null);
                Method setHiddenApiExemptions = (Method) getDeclaredMethod.invoke(
                    vmRuntime,
                    "setHiddenApiExemptions",
                    new Class[] {String[].class}
                );
                Object runtime = getRuntime.invoke(null);
                setHiddenApiExemptions.invoke(runtime, (Object) new String[] {"L"});
            } catch (Throwable ignored) {
                // Query of the main user still works.
            }
        }
    }
}
