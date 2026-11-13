package com.hydrogenro.technician;

import android.content.Context;
import android.util.Log;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.animation.Animation;
import android.view.animation.AnimationUtils;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Cold open: splash logo → same-size boot overlay + bounce → login/dashboard.
 * Also tunes the Capacitor WebView so Cloudflare Turnstile can complete
 * (third-party cookies + DOM storage per Cloudflare mobile docs), and injects
 * a native FCM token fallback when the Capacitor push plugin event is missed.
 *
 * Offline chrome-error pages stay stuck after data returns — we watch the
 * network and reload https://…/technician automatically.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "HRO-Main";
    private static final long BOOT_LOADER_MAX_MS = 20_000L;
    private static final long READY_POLL_MS = 200L;
    private static final int READY_POLL_MAX = 80;
    private static final long AUTO_RELOAD_COOLDOWN_MS = 2_500L;

    private View bootLoader;
    private final AtomicBoolean pageReady = new AtomicBoolean(false);
    private final AtomicBoolean watchingReady = new AtomicBoolean(false);
    private final AtomicBoolean bootUiReady = new AtomicBoolean(false);
    private final AtomicBoolean needsReloadWhenOnline = new AtomicBoolean(false);
    private volatile long lastAutoReloadAtMs = 0L;
    private ConnectivityManager.NetworkCallback networkCallback;
    private volatile String cachedFcmToken = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RecentCallPlugin.class);
        registerPlugin(PdfSavePlugin.class);
        registerPlugin(DevicePrefsPlugin.class);
        registerPlugin(CallerDirectoryPlugin.class);
        registerPlugin(LocationRiskPlugin.class);
        registerPlugin(WhatsAppLinkPlugin.class);
        final SplashScreen splash = SplashScreen.installSplashScreen(this);
        splash.setKeepOnScreenCondition(() -> !bootUiReady.get() && !pageReady.get());
        // No fade-out — cut straight to our boot overlay (logo already on splash).
        splash.setOnExitAnimationListener(SplashScreenViewProvider::remove);

        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    markAppPageLoadedIfHttps(view);
                    hardenWebViewForTurnstile(view);
                    injectNativeFcmToken(view);
                    beginReadyWatch();
                }

                @Override
                public void onPageLoaded(WebView webView) {
                    markAppPageLoadedIfHttps(webView);
                    hardenWebViewForTurnstile(webView);
                    injectNativeFcmToken(webView);
                    beginReadyWatch();
                }

                @Override
                public void onReceivedError(WebView webView) {
                    dismissBootLoader();
                    // Capacitor fires for any resource error — only arm reload for
                    // the stuck "Webpage not available" chrome-error document.
                    webView.post(() -> maybeArmOfflineReload(webView));
                }
            }
        );

        super.onCreate(savedInstanceState);
        NotificationChannels.ensureJobAlerts(this);
        try {
            LocalGpsSampler.cancel(this);
        } catch (Throwable t) {
            Log.w(TAG, "local gps cancel failed", t);
        }
        deliverCallerSearchIfNeeded(getIntent());

        // Bridge WebView exists after super.onCreate — configure as early as possible.
        hardenWebViewForTurnstile(webViewOrNull());
        fetchNativeFcmToken();
        requestCallAlertPermissions();
        registerNetworkReloadWatcher();

        attachBootLoader();
        releaseSplashWhenBootDrawn();

        getWindow()
            .getDecorView()
            .postDelayed(this::dismissBootLoader, BOOT_LOADER_MAX_MS);
        // After boot settles, ask once for draw-over-apps (assign/reassign cards).
        getWindow()
            .getDecorView()
            .postDelayed(this::maybePromptOverlayPermission, 3_500L);
        getWindow()
            .getDecorView()
            .postDelayed(this::maybePromptBatteryUnrestricted, 8_000L);
        getWindow()
            .getDecorView()
            .postDelayed(
                () -> new Thread(() -> CallLogStore.refresh(getApplicationContext()), "hro-call-log").start(),
                6_000L
            );
    }

    @Override
    public void onResume() {
        super.onResume();
        // Backup path if NetworkCallback was missed while backgrounded.
        tryReloadIfOnline();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        deliverCallerSearchIfNeeded(intent);
    }

    /** Open on the caller card searches that phone in Search Customer. */
    private void deliverCallerSearchIfNeeded(Intent intent) {
        if (intent == null) return;
        if (!"caller_search".equals(intent.getStringExtra("type"))) return;
        String phone = CallerDirectoryDb.phoneKey(intent.getStringExtra("phone"));
        if (phone.isEmpty()) return;

        try {
            NotificationManagerCompat.from(this).cancel(CallerBanner.NOTIFICATION_ID);
        } catch (Throwable ignored) {
            /* */
        }

        intent.removeExtra("type");
        intent.removeExtra("phone");
        setIntent(intent);

        final String safePhone = phone;
        final int[] attempts = { 0 };
        final Runnable[] injectHolder = new Runnable[1];
        injectHolder[0] = () -> {
            attempts[0] += 1;
            WebView webView = webViewOrNull();
            if (webView == null) {
                if (attempts[0] < 8) {
                    getWindow().getDecorView().postDelayed(injectHolder[0], 400);
                }
                return;
            }
            String js =
                "(function(){try{"
                    + "var phone="
                    + jsonString(safePhone)
                    + ";"
                    + "var key='hro_tech_caller_search';"
                    + "if(sessionStorage.getItem(key)===phone && location.search.indexOf('search='+phone)>=0)return;"
                    + "sessionStorage.setItem(key,phone);"
                    + "location.replace('/technician?search='+encodeURIComponent(phone));"
                    + "}catch(e){}})();";
            webView.evaluateJavascript(js, null);
        };
        getWindow().getDecorView().post(injectHolder[0]);
    }

    private static String jsonString(String raw) {
        if (raw == null) return "''";
        return "'"
            + raw.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "")
            + "'";
    }

    @Override
    public void onDestroy() {
        unregisterNetworkReloadWatcher();
        super.onDestroy();
    }

    /**
     * After a cold-open offline error, reload the Capacitor server URL once
     * the phone has a validated internet connection again.
     */
    private void registerNetworkReloadWatcher() {
        if (networkCallback != null) return;
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return;
        networkCallback =
            new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    // Validation often lags a beat after the link is up.
                    getWindow().getDecorView().post(MainActivity.this::tryReloadIfOnline);
                    getWindow()
                        .getDecorView()
                        .postDelayed(MainActivity.this::tryReloadIfOnline, 1_200L);
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    if (caps != null
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                        tryReloadIfOnline();
                    }
                }
            };
        try {
            NetworkRequest req =
                new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build();
            cm.registerNetworkCallback(req, networkCallback);
        } catch (Exception e) {
            android.util.Log.w(TAG, "Network reload watcher failed: " + e.getMessage());
            networkCallback = null;
        }
    }

    private void unregisterNetworkReloadWatcher() {
        if (networkCallback == null) return;
        try {
            ConnectivityManager cm =
                (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) cm.unregisterNetworkCallback(networkCallback);
        } catch (Exception ignored) {
            /* already unregistered */
        }
        networkCallback = null;
    }

    private void maybeArmOfflineReload(WebView webView) {
        if (webView == null) return;
        if (looksLikeOfflineErrorPage(webView)) {
            needsReloadWhenOnline.set(true);
            tryReloadIfOnline();
        }
    }

    private static boolean looksLikeOfflineErrorPage(WebView webView) {
        String url = webView.getUrl();
        if (url != null) {
            String lower = url.toLowerCase();
            if (lower.startsWith("chrome-error://")
                || lower.startsWith("data:")
                || lower.equals("about:blank")) {
                return true;
            }
        }
        String title = webView.getTitle();
        if (title == null) return false;
        String t = title.toLowerCase();
        return t.contains("webpage not available")
            || t.contains("web page not available")
            || t.contains("err_internet")
            || t.contains("err_name_not_resolved")
            || t.contains("err_connection")
            || t.contains("no internet");
    }

    private void markAppPageLoadedIfHttps(WebView webView) {
        if (webView == null) return;
        String url = webView.getUrl();
        if (url != null && url.startsWith("https://")) {
            needsReloadWhenOnline.set(false);
        }
    }

    private boolean isNetworkUsable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network net = cm.getActiveNetwork();
        if (net == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(net);
        if (caps == null) return false;
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false;
        // Prefer validated, but allow plain INTERNET so we retry while DNS catches up.
        return true;
    }

    private void tryReloadIfOnline() {
        if (!needsReloadWhenOnline.get()) return;
        if (!isNetworkUsable()) return;
        long now = SystemClock.elapsedRealtime();
        if (now - lastAutoReloadAtMs < AUTO_RELOAD_COOLDOWN_MS) return;
        lastAutoReloadAtMs = now;

        runOnUiThread(
            () -> {
                if (!needsReloadWhenOnline.get()) return;
                WebView wv = webViewOrNull();
                if (wv == null) return;
                String appUrl = null;
                try {
                    if (getBridge() != null) appUrl = getBridge().getAppUrl();
                } catch (Exception ignored) {
                    /* bridge not ready */
                }
                android.util.Log.i(TAG, "Network restored — reloading app WebView");
                if (appUrl != null && !appUrl.isEmpty()) {
                    wv.loadUrl(appUrl);
                } else {
                    wv.reload();
                }
            }
        );
    }

    /**
     * CallAlertReceiver needs READ_PHONE_STATE + READ_CALL_LOG to get the
     * incoming number. One system prompt; Android suppresses repeats after a
     * permanent denial.
     */
    private void requestCallAlertPermissions() {
        try {
            String[] perms = {
                android.Manifest.permission.READ_PHONE_STATE,
                android.Manifest.permission.READ_CALL_LOG,
            };
            java.util.List<String> missing = new java.util.ArrayList<>();
            for (String p : perms) {
                if (
                    androidx.core.content.ContextCompat.checkSelfPermission(this, p) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    missing.add(p);
                }
            }
            if (!missing.isEmpty()) {
                androidx.core.app.ActivityCompat.requestPermissions(
                    this,
                    missing.toArray(new String[0]),
                    9451
                );
            }
        } catch (Exception e) {
            android.util.Log.w("HRO-Main", "Call permission request failed: " + e.getMessage());
        }
    }

    /**
     * One-time prompt for SYSTEM_ALERT_WINDOW so assign/reassign cards can
     * appear over Instagram/WhatsApp like Truecaller. Android requires the
     * user to toggle it in system settings — we cannot grant it ourselves.
     */
    private void maybePromptOverlayPermission() {
        try {
            if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M) return;
            if (JobAlertOverlay.canDraw(this)) return;
            android.content.SharedPreferences prefs =
                getSharedPreferences("hro_tech_prefs", MODE_PRIVATE);
            if (prefs.getBoolean("overlay_permission_prompted", false)) return;
            prefs.edit().putBoolean("overlay_permission_prompted", true).apply();

            new android.app.AlertDialog.Builder(this)
                .setTitle("Never miss a job assign")
                .setMessage(
                    "Allow HydrogenRO to display over other apps so new job assigns "
                        + "and reassigns pop up on your screen even when you are in WhatsApp or Instagram."
                )
                .setPositiveButton(
                    "Allow",
                    (d, w) -> {
                        try {
                            android.content.Intent intent =
                                new android.content.Intent(
                                    android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                    android.net.Uri.parse("package:" + getPackageName())
                                );
                            startActivity(intent);
                        } catch (Exception e) {
                            android.util.Log.w(
                                "HRO-Main", "Open overlay settings failed: " + e.getMessage());
                        }
                    }
                )
                .setNegativeButton("Not now", null)
                .setCancelable(true)
                .show();
        } catch (Exception e) {
            android.util.Log.w("HRO-Main", "Overlay permission prompt failed: " + e.getMessage());
        }
    }

    /**
     * Samsung (and some other OEMs) delay or drop FCM while the app is in
     * "sleeping apps" / battery optimization. Ask once to ignore optimizations
     * so job-assign alerts arrive immediately.
     */
    private void maybePromptBatteryUnrestricted() {
        try {
            if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M) return;
            android.os.PowerManager pm =
                (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) return;

            android.content.SharedPreferences prefs =
                getSharedPreferences("hro_tech_prefs", MODE_PRIVATE);
            if (prefs.getBoolean("battery_unrestricted_prompted", false)) return;
            prefs.edit().putBoolean("battery_unrestricted_prompted", true).apply();

            String mfr = android.os.Build.MANUFACTURER == null
                ? ""
                : android.os.Build.MANUFACTURER.toLowerCase();
            boolean samsung = mfr.contains("samsung");
            String message = samsung
                ? "Samsung can delay job alerts when this app is sleeping. "
                    + "Tap Allow, then also check Settings → Battery → Background usage limits "
                    + "and add HydrogenRO to Never sleeping apps."
                : "Allow unrestricted battery so new job assigns arrive immediately even when the phone is idle.";

            new android.app.AlertDialog.Builder(this)
                .setTitle("Job alerts may be delayed")
                .setMessage(message)
                .setPositiveButton(
                    "Allow",
                    (d, w) -> {
                        try {
                            android.content.Intent intent =
                                new android.content.Intent(
                                    android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                    android.net.Uri.parse("package:" + getPackageName())
                                );
                            startActivity(intent);
                        } catch (Exception e) {
                            try {
                                startActivity(
                                    new android.content.Intent(
                                        android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                            } catch (Exception e2) {
                                android.util.Log.w(
                                    "HRO-Main",
                                    "Open battery settings failed: " + e2.getMessage());
                            }
                        }
                    }
                )
                .setNegativeButton("Not now", null)
                .setCancelable(true)
                .show();
        } catch (Exception e) {
            android.util.Log.w("HRO-Main", "Battery prompt failed: " + e.getMessage());
        }
    }

    /**
     * Capacitor PushNotifications.register() can miss the JS "registration"
     * event (plugin instance race). Fetch the token natively and expose it on
     * window.__HRO_NATIVE_FCM_TOKEN for the web app to save.
     */
    private void fetchNativeFcmToken() {
        try {
            FirebaseMessaging.getInstance()
                .getToken()
                .addOnSuccessListener(
                    token -> {
                        if (token == null || token.length() < 20) return;
                        cachedFcmToken = token;
                        DevicePrefsPlugin.saveFcmToken(MainActivity.this, token);
                        android.util.Log.i("HRO-Main", "Native FCM token ready (len=" + token.length() + ")");
                        injectNativeFcmToken(webViewOrNull());
                    }
                )
                .addOnFailureListener(
                    e -> android.util.Log.w("HRO-Main", "Native FCM getToken failed: " + e.getMessage())
                );
        } catch (Exception e) {
            android.util.Log.w("HRO-Main", "Native FCM fetch threw: " + e.getMessage());
        }
    }

    private void injectNativeFcmToken(WebView webView) {
        final String token = cachedFcmToken;
        if (webView == null || token == null || token.length() < 20) return;
        final String escaped =
            token
                .replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "")
                .replace("\r", "");
        webView.post(
            () ->
                webView.evaluateJavascript(
                    "(function(){"
                        + "window.__HRO_NATIVE_FCM_TOKEN='"
                        + escaped
                        + "';"
                        + "try{window.dispatchEvent(new CustomEvent('hro-native-fcm',"
                        + "{detail:{token:window.__HRO_NATIVE_FCM_TOKEN}}));}catch(e){}"
                        + "})();",
                    null
                )
        );
    }

    /**
     * Cloudflare Turnstile in Android WebView needs third-party cookies + DOM
     * storage. Apps targeting Lollipop+ disable third-party cookies by default,
     * which makes the checkbox challenge fail to verify.
     * @see https://developers.cloudflare.com/turnstile/get-started/mobile-implementation/
     */
    private void hardenWebViewForTurnstile(WebView webView) {
        if (webView == null) return;
        try {
            CookieManager cookies = CookieManager.getInstance();
            cookies.setAcceptCookie(true);
            cookies.setAcceptThirdPartyCookies(webView, true);
            // Persist cookie store so Cloudflare challenge state survives brief pauses.
            cookies.flush();

            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setLoadWithOverviewMode(true);
            settings.setUseWideViewPort(true);
            settings.setAllowFileAccess(true);
            settings.setAllowContentAccess(true);
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            // Keep the default UA — changing mid-session breaks Turnstile.
        } catch (Exception e) {
            android.util.Log.w("HRO-Main", "Turnstile WebView harden failed: " + e.getMessage());
        }
    }

    /** Keep system splash until boot overlay has actually drawn (no blank gap). */
    private void releaseSplashWhenBootDrawn() {
        if (bootLoader == null) {
            bootUiReady.set(true);
            return;
        }
        bootLoader
            .getViewTreeObserver()
            .addOnPreDrawListener(
                new ViewTreeObserver.OnPreDrawListener() {
                    @Override
                    public boolean onPreDraw() {
                        bootLoader.getViewTreeObserver().removeOnPreDrawListener(this);
                        bootUiReady.set(true);
                        return true;
                    }
                }
            );
    }

    private void attachBootLoader() {
        ViewGroup content = findViewById(android.R.id.content);
        if (content == null || bootLoader != null) return;

        bootLoader = getLayoutInflater().inflate(R.layout.boot_loader, content, false);
        content.addView(
            bootLoader,
            new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        startBounceDots(bootLoader);
    }

    private void startBounceDots(View root) {
        int[] ids = { R.id.boot_dot_1, R.id.boot_dot_2, R.id.boot_dot_3 };
        for (int i = 0; i < ids.length; i++) {
            View dot = root.findViewById(ids[i]);
            if (dot == null) continue;
            Animation bounce = AnimationUtils.loadAnimation(this, R.anim.boot_dot_bounce);
            bounce.setStartOffset(i * 150L);
            dot.startAnimation(bounce);
        }
    }

    private void beginReadyWatch() {
        if (pageReady.get() || !watchingReady.compareAndSet(false, true)) return;
        pollUntilPageReady(0);
    }

    private WebView webViewOrNull() {
        try {
            return getBridge() != null ? getBridge().getWebView() : null;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void pollUntilPageReady(int attempt) {
        if (pageReady.get()) return;
        if (attempt >= READY_POLL_MAX) {
            dismissBootLoader();
            return;
        }

        WebView webView = webViewOrNull();
        if (webView == null) {
            getWindow()
                .getDecorView()
                .postDelayed(() -> pollUntilPageReady(attempt + 1), READY_POLL_MS);
            return;
        }

        // Dismiss only when login/dashboard is ready (not when web loader paints —
        // swapping to the web logo caused a size jump).
        webView.evaluateJavascript(
            "(function(){"
                + "if(window.__hroBootReady===true)return 'ready';"
                + "if(document.documentElement.getAttribute('data-hro-boot-ready')==='1')return 'ready';"
                + "return 'wait';"
                + "})();",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (pageReady.get()) return;
                    if ("\"ready\"".equals(value)) {
                        dismissBootLoader();
                    } else {
                        webView.postDelayed(
                            () -> pollUntilPageReady(attempt + 1),
                            READY_POLL_MS
                        );
                    }
                }
            }
        );
    }

    private void dismissBootLoader() {
        if (pageReady.getAndSet(true)) return;
        bootUiReady.set(true);
        runOnUiThread(() -> {
            if (bootLoader == null) return;
            clearBounceDots(bootLoader);
            ViewGroup parent = (ViewGroup) bootLoader.getParent();
            if (parent != null) parent.removeView(bootLoader);
            bootLoader = null;
        });
    }

    private void clearBounceDots(View root) {
        int[] ids = { R.id.boot_dot_1, R.id.boot_dot_2, R.id.boot_dot_3 };
        for (int id : ids) {
            View dot = root.findViewById(id);
            if (dot != null) dot.clearAnimation();
        }
    }
}
