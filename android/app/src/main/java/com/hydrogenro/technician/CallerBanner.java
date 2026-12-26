package com.hydrogenro.technician;

import android.Manifest;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.os.Build;
import android.provider.CallLog;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

/**
 * Heads-up banner for a known caller. Does not write call prefs or notify
 * the office — those stay in {@link CallAlertReceiver}.
 */
public final class CallerBanner {

    private static final String TAG = "HroCallerBanner";
    static final int NOTIFICATION_ID = 0x0C411;
    private static final int REPORTS_REQUEST = 0x0C412;

    private CallerBanner() {}

    private static final long RESHOW_GAP_MS = 12_000L;
    private static String lastShownKey = "";
    private static long lastShownAt = 0L;

    /** Returns immediately. Lookup and the card run off the call-state path. */
    public static void showIfKnown(Context context, String rawNumber) {
        if (context == null || rawNumber == null || rawNumber.trim().isEmpty()) return;
        final Context app = context.getApplicationContext();
        final String number = rawNumber.trim();
        new Thread(() -> lookupAndShow(app, number), "hro-caller-banner").start();
    }

    /** Lookup and show on this thread. Call from a background thread that holds the process. */
    public static void showIfKnownNow(Context context, String rawNumber) {
        if (context == null || rawNumber == null || rawNumber.trim().isEmpty()) return;
        lookupAndShow(context.getApplicationContext(), rawNumber.trim());
    }

    /**
     * Truecaller and some phones hide the number on the first ring.
     * Keep checking this ring until the number appears or the call ends.
     */
    public static String waitForRingNumber(Context context, long ringAt) {
        if (context == null || ringAt <= 0L) return null;
        Context app = context.getApplicationContext();
        long[] waits = { 0L, 350L, 500L, 700L, 900L, 1200L, 1600L };
        for (long wait : waits) {
            if (wait > 0L) {
                try {
                    Thread.sleep(wait);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    return cachedRingNumber(app, ringAt);
                }
            }
            String cached = cachedRingNumber(app, ringAt);
            if (cached != null) return cached;
            String fromLog = CallLogHelper.numberForCurrentRing(app, ringAt);
            if (fromLog != null) return fromLog;
            if (!stillInIncomingCall(app)) return CallLogHelper.numberForCurrentRing(app, ringAt);
        }
        String cached = cachedRingNumber(app, ringAt);
        return cached != null ? cached : CallLogHelper.numberForCurrentRing(app, ringAt);
    }

    private static boolean stillInIncomingCall(Context app) {
        SharedPreferences prefs = app.getSharedPreferences(CallAlertReceiver.PREFS, Context.MODE_PRIVATE);
        return prefs.getBoolean(CallAlertReceiver.KEY_IN_CALL, false)
            && prefs.getBoolean(CallAlertReceiver.KEY_HAD_INCOMING_RING, false);
    }

    private static String cachedRingNumber(Context app, long ringAt) {
        SharedPreferences prefs = app.getSharedPreferences(CallAlertReceiver.PREFS, Context.MODE_PRIVATE);
        if (prefs.getLong(CallAlertReceiver.KEY_SESSION_NUMBER_RING, 0L) != ringAt) return null;
        String cached = prefs.getString(CallAlertReceiver.KEY_PENDING_NUMBER, null);
        if (cached == null || cached.trim().isEmpty()) return null;
        return cached.trim();
    }

    private static void lookupAndShow(Context app, String rawNumber) {
        String key = CallerDirectoryDb.phoneKey(rawNumber);
        if (key.isEmpty()) return;
        CallerDirectoryDb.Match match;
        CallerDirectoryDb db = new CallerDirectoryDb(app);
        try {
            match = db.findByNumber(rawNumber);
        } catch (Exception e) {
            Log.w(TAG, "lookup failed: " + e.getMessage());
            return;
        } finally {
            db.close();
        }
        if (match == null) return;
        long now = System.currentTimeMillis();
        synchronized (CallerBanner.class) {
            if (key.equals(lastShownKey) && now - lastShownAt < RESHOW_GAP_MS) return;
            lastShownKey = key;
            lastShownAt = now;
        }
        show(app, match, rawNumber);
        RingAlert.send(app, match.name, rawNumber, false);
    }

    /** Missed call for a saved customer. Push the local name; do not look it up. */
    public static void notifyMissedIfKnown(Context context, String rawNumber) {
        if (context == null || rawNumber == null || rawNumber.trim().isEmpty()) return;
        final Context app = context.getApplicationContext();
        final String number = rawNumber.trim();
        new Thread(() -> notifyMissedNow(app, number), "hro-caller-missed").start();
    }

    /** Same lookup, on the caller's thread. True when a local missed push was sent. */
    static boolean notifyMissedNow(Context context, String rawNumber) {
        if (context == null || rawNumber == null || rawNumber.trim().isEmpty()) return false;
        CallerDirectoryDb.Match match;
        CallerDirectoryDb db = new CallerDirectoryDb(context.getApplicationContext());
        try {
            match = db.findByNumber(rawNumber);
        } catch (Exception e) {
            Log.w(TAG, "missed lookup failed: " + e.getMessage());
            return false;
        } finally {
            db.close();
        }
        if (match == null) return false;
        RingAlert.send(context.getApplicationContext(), match.name, rawNumber, true);
        return RingAlert.alreadySent(CallerDirectoryDb.phoneKey(rawNumber), true);
    }

    /** OEM rings sometimes omit the number. Look at the latest incoming row only. */
    public static void showFromRecentCallLog(Context context) {
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            String number = latestIncomingNumber(app, System.currentTimeMillis() - 20_000L);
            if (number == null || number.isEmpty()) return;
            lookupAndShow(app, number);
        }, "hro-caller-banner").start();
    }

    private static void show(Context context, CallerDirectoryDb.Match match, String rawNumber) {
        if (CallerOverlay.canDraw(context)) {
            CallerOverlay.showAndWait(context, match.name, rawNumber);
            return;
        }
        showTray(context, match, rawNumber);
    }

    static void showTray(Context context, CallerDirectoryDb.Match match, String rawNumber) {
        if (Build.VERSION.SDK_INT >= 33) {
            if (
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED
            ) {
                return;
            }
        }
        NotificationChannels.ensureCallerBanner(context);

        String phone = CallerDirectoryDb.phoneKey(rawNumber);
        Intent search = new Intent(context, MainActivity.class);
        search.setAction("com.hydrogenro.technician.CALLER_SEARCH");
        search.setFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
        );
        search.putExtra("type", "caller_search");
        search.putExtra("phone", phone);
        PendingIntent searchPi = PendingIntent.getActivity(
            context,
            REPORTS_REQUEST,
            search,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
            context,
            NotificationChannels.CALLER_BANNER
        )
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle(match.name)
            .setContentText("Incoming call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setContentIntent(searchPi)
            .addAction(0, "Open", searchPi);

        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException e) {
            Log.w(TAG, "notify blocked: " + e.getMessage());
        }
    }

    private static String latestIncomingNumber(Context context, long sinceEpochMs) {
        if (
            ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALL_LOG)
                != PackageManager.PERMISSION_GRANTED
        ) {
            return null;
        }
        Cursor cursor = null;
        try {
            cursor =
                context
                    .getContentResolver()
                    .query(
                        CallLog.Calls.CONTENT_URI,
                        new String[] { CallLog.Calls.NUMBER },
                        CallLog.Calls.DATE + ">=? AND " + CallLog.Calls.TYPE + "=?",
                        new String[] {
                            String.valueOf(sinceEpochMs),
                            String.valueOf(CallLog.Calls.INCOMING_TYPE),
                        },
                        CallLog.Calls.DATE + " DESC"
                    );
            if (cursor == null || !cursor.moveToFirst()) return null;
            String number = cursor.getString(0);
            return number == null ? null : number.trim();
        } catch (Exception e) {
            Log.w(TAG, "CallLog peek failed: " + e.getMessage());
            return null;
        } finally {
            if (cursor != null) cursor.close();
        }
    }
}
