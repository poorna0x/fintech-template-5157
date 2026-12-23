// Shared push category keys — mirrored in src/lib/pushNotificationPrefs.ts

/** @typedef {import('./push-prefs-helper').AdminPushCategory} AdminPushCategory */
/** @typedef {import('./push-prefs-helper').TechPushCategory} TechPushCategory */

const ADMIN_PUSH_CATEGORIES = [
  'whatsapp_inbound',
  'job_status',
  'customer_calls',
  'wrong_line',
  'tech_search',
  'tech_messages',
  'tech_dismiss_acks',
  'reminders',
  'cash_check',
  'expense_technician',
  'expense_business',
  'day_summary',
  'new_booking',
  'parts_reminder',
  'privacy_request',
  'job_application',
  'gst_payment',
  'document_share',
];

const TECH_PUSH_CATEGORIES = [
  'job_assigned',
  'job_unassigned',
  'job_nudges',
  'office_messages',
  'otp_request',
  'location_ping',
  'parts_reminder',
  'bill_reminders',
  'cash_handover',
  'wrong_line',
  'pay_qr_screenshot',
  'worked_hours',
  'job_reviews',
];

const DEFAULT_ADMIN_PREFS = Object.fromEntries(ADMIN_PUSH_CATEGORIES.map((k) => [k, true]));
const DEFAULT_TECH_PREFS = Object.fromEntries(TECH_PUSH_CATEGORIES.map((k) => [k, true]));

function isCategoryEnabled(pushPrefs, category) {
  if (!category) return true;
  const prefs = pushPrefs && typeof pushPrefs === 'object' ? pushPrefs : null;
  if (!prefs) return true;
  // Expense checks used to share the cash-handover switch. A phone that never
  // set the new keys still follows that older switch.
  if (
    (category === 'expense_technician' || category === 'expense_business') &&
    prefs[category] !== true &&
    prefs[category] !== false
  ) {
    return prefs.cash_check !== false;
  }
  if (prefs[category] === false) return false;
  return true;
}

/** True when push_enabled column is missing or explicitly enabled. */
function isPushEnabledRow(row) {
  return row?.push_enabled !== false;
}

/**
 * All FCM device tokens for admin phones, optionally filtered by notification category.
 * @param skipIfViewingPhone digits — skip devices currently open on that WhatsApp chat (≤2 min).
 */
async function getAdminFcmTokens(db, category = null, skipIfViewingPhone = null) {
  const skipPhone = String(skipIfViewingPhone || '').replace(/\D/g, '');
  let rows = [];
  let error = null;
  if (skipPhone) {
    const first = await db
      .from('admin_push_tokens')
      .select('token, push_enabled, push_prefs, viewing_whatsapp_phone, viewing_whatsapp_at');
    error = first.error;
    rows = first.data || [];
    if (error && /viewing_whatsapp/i.test(error.message || '')) {
      const fallback = await db
        .from('admin_push_tokens')
        .select('token, push_enabled, push_prefs');
      error = fallback.error;
      rows = fallback.data || [];
    }
  } else {
    const first = await db
      .from('admin_push_tokens')
      .select('token, push_enabled, push_prefs');
    error = first.error;
    rows = first.data || [];
  }
  if (error) {
    console.warn('[fcm-helper] admin_push_tokens lookup failed:', error.message);
    return [];
  }
  const now = Date.now();
  const VIEWING_MAX_MS = 2 * 60 * 1000;
  // Unique tokens — duplicate rows (reinstall / race) were causing 2 alerts on one phone.
  return [...new Set(
    (rows || [])
      .filter((r) => {
        if (!r.token || !isPushEnabledRow(r) || !isCategoryEnabled(r.push_prefs, category)) {
          return false;
        }
        if (!skipPhone) return true;
        const viewing = String(r.viewing_whatsapp_phone || '').replace(/\D/g, '');
        const sameChat =
          viewing === skipPhone ||
          (viewing.length >= 10 &&
            skipPhone.length >= 10 &&
            viewing.slice(-10) === skipPhone.slice(-10));
        if (!sameChat) return true;
        const at = r.viewing_whatsapp_at ? new Date(r.viewing_whatsapp_at).getTime() : 0;
        if (Number.isFinite(at) && now - at < VIEWING_MAX_MS) return false;
        return true;
      })
      .map((r) => r.token)
  )];
}

/** Remove stale admin device tokens. */
async function pruneAdminFcmTokens(db, staleTokens) {
  if (!staleTokens || staleTokens.length === 0) return;
  try {
    await db.from('admin_push_tokens').delete().in('token', staleTokens);
  } catch {
    /* table may not exist yet */
  }
}

async function getAdminTokenPlatforms(db, tokens) {
  const map = new Map();
  const list = [...new Set((tokens || []).filter(Boolean))];
  if (list.length === 0) return map;
  try {
    const { data: rows } = await db
      .from('admin_push_tokens')
      .select('token, platform')
      .in('token', list);
    for (const r of rows || []) {
      if (!r?.token) continue;
      map.set(r.token, r.platform === 'web' ? 'web' : 'android');
    }
  } catch (e) {
    console.warn('[fcm-helper] admin platform lookup failed:', e?.message || e);
  }
  return map;
}

/**
 * Browser / iOS Home Screen needs a visible `notification` (+ webpush link).
 * Android APK stays on the original payload (data-only Reply UI, tray clear, etc.).
 */
function adaptAdminMessageForWeb(message) {
  const data = stringifyFcmData(message.data);
  const title =
    message.notification?.title ||
    data.msgTitle ||
    data.title ||
    data.Title ||
    'Hydrogen RO';
  const body =
    message.notification?.body ||
    data.msgBody ||
    data.body ||
    data.Body ||
    data.message ||
    'Open admin app';
  const tag = data.tag ? String(data.tag).slice(0, 32) : undefined;
  const safeTopic = tag ? tag.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) : undefined;

  return {
    token: message.token,
    data,
    notification: {
      title: String(title).slice(0, 120),
      body: String(body || ' ').slice(0, 240),
    },
    webpush: {
      headers: {
        Urgency: 'high',
        TTL: '86400',
        ...(safeTopic ? { Topic: safeTopic } : {}),
      },
      notification: {
        title: String(title).slice(0, 120),
        body: String(body || ' ').slice(0, 240),
        icon: '/favicon-32x32.png',
        badge: '/favicon-32x32.png',
        ...(tag ? { tag, renotify: true } : {}),
      },
      fcmOptions: { link: `${siteBaseUrl()}/admin` },
    },
  };
}

function shouldSkipAdminWebPush(opts) {
  if (opts?.skipWeb || opts?.silentWeb) return true;
  const data = opts?.data || {};
  const type = String(data.type || '');
  if (type === 'whatsapp_tray_clear') return true;
  if (data.silent === '1' || data.silent === 'true') return true;
  return false;
}

/**
 * Fan-out one FCM payload to admin tokens. Splits android vs web so APKs keep
 * data-only/Reply behavior while PWA/iOS get a visible notification.
 *
 * @returns {{ successCount: number, failureCount: number, stale: string[] }}
 */
async function sendAdminMulticast(db, messaging, opts = {}) {
  const tokens = [...new Set((opts.tokens || []).filter(Boolean))];
  if (tokens.length === 0) {
    return { successCount: 0, failureCount: 0, stale: [] };
  }

  const platformByToken = await getAdminTokenPlatforms(db, tokens);
  const webTokens = tokens.filter((t) => platformByToken.get(t) === 'web');
  const androidTokens = tokens.filter((t) => platformByToken.get(t) !== 'web');

  let successCount = 0;
  let failureCount = 0;
  const stale = [];
  /** @type {Map<string, { success: boolean, error?: unknown }>} */
  const resultByToken = new Map();

  const data = opts.data ? stringifyFcmData(opts.data) : undefined;
  // POCO / Xiaomi / Samsung batch "high" FCM that has no ttl. Same urgent
  // shape the technician app uses so the tray is not held until the screen wakes.
  const urgentAndroid = {
    priority: 'high',
    ttl: 60 * 60 * 1000,
    directBootOk: true,
    ...(opts.android || {}),
  };
  if (opts.notification || urgentAndroid.notification) {
    urgentAndroid.notification = {
      notificationPriority: 'PRIORITY_MAX',
      visibility: 'public',
      defaultVibrateTimings: true,
      ...(urgentAndroid.notification || {}),
    };
  }
  const androidNotification = opts.androidDataOnly ? undefined : opts.notification;
  const androidConfig = opts.androidDataOnly
    ? {
        priority: 'high',
        ttl: 60 * 60 * 1000,
        directBootOk: true,
        ...(opts.android || {}),
      }
    : urgentAndroid;
  if (opts.androidDataOnly && androidConfig.notification) {
    delete androidConfig.notification;
  }
  const androidPayload = {
    tokens: androidTokens,
    ...(androidNotification ? { notification: androidNotification } : {}),
    ...(data ? { data } : {}),
    android: androidConfig,
    ...(opts.apns ? { apns: opts.apns } : {}),
  };

  if (androidTokens.length > 0) {
    const res = await messaging.sendEachForMulticast(androidPayload);
    (res.responses || []).forEach((r, i) => {
      const token = androidTokens[i];
      resultByToken.set(token, r);
      if (r.success) successCount += 1;
      else {
        failureCount += 1;
        if (isStaleTokenError(r.error)) stale.push(token);
      }
    });
  }

  if (!shouldSkipAdminWebPush(opts) && webTokens.length > 0) {
    for (const token of webTokens) {
      const adapted = adaptAdminMessageForWeb({
        token,
        notification: opts.notification,
        data,
      });
      const result = await sendFcmWithRetry(messaging, adapted);
      if (result.ok) {
        successCount += 1;
        resultByToken.set(token, { success: true });
      } else {
        failureCount += 1;
        resultByToken.set(token, { success: false, error: result.err });
        if (result.stale) stale.push(token);
      }
    }
  } else if (webTokens.length > 0) {
    // Skipped web (silent / tray clear) — count as delivered so callers don't prune.
    for (const token of webTokens) {
      successCount += 1;
      resultByToken.set(token, { success: true });
    }
  }

  if (stale.length > 0) {
    await pruneAdminFcmTokens(db, stale);
  }

  // Keep response order aligned with the original `tokens` array for callers.
  const responses = tokens.map(
    (t) => resultByToken.get(t) || { success: false, error: new Error('not_sent') }
  );

  return { successCount, failureCount, stale, responses };
}

async function getTechnicianTokensWithPlatforms(db, technicianId, category = null) {
  const tokens = new Set();
  const knownDeviceTokens = new Set();
  const platformByToken = new Map();

  const { data: rows, error: tableErr } = await db
    .from('technician_push_tokens')
    .select('token, push_enabled, push_prefs, platform')
    .eq('technician_id', technicianId);
  if (tableErr) {
    console.warn('[fcm-helper] technician_push_tokens lookup failed:', tableErr.message);
  }
  for (const r of rows || []) {
    if (!r.token) continue;
    knownDeviceTokens.add(r.token);
    platformByToken.set(r.token, r.platform === 'web' ? 'web' : 'android');
    if (isPushEnabledRow(r) && isCategoryEnabled(r.push_prefs, category)) {
      tokens.add(r.token);
    }
  }

  // Already have multi-device rows — do not add a second round-trip for the
  // legacy live_locations.fcm_token (it cannot bypass per-device mute anyway).
  if (knownDeviceTokens.size > 0) {
    return { tokens: [...tokens], platformByToken };
  }

  const { data: legacy, error: legacyErr } = await db
    .from('technician_live_locations')
    .select('fcm_token')
    .eq('technician_id', technicianId)
    .maybeSingle();
  if (legacyErr && tokens.size === 0 && knownDeviceTokens.size === 0) {
    throw new Error(`token lookup failed: ${legacyErr.message}`);
  }
  // Legacy column has no push_enabled / push_prefs. Never use it to bypass Device
  // Tracker mute: if this FCM token already has a push_tokens row, prefs above
  // already decided. Only fall back when the tech has no multi-device rows yet.
  if (legacy?.fcm_token && !knownDeviceTokens.has(legacy.fcm_token) && knownDeviceTokens.size === 0) {
    tokens.add(legacy.fcm_token);
    platformByToken.set(legacy.fcm_token, 'android');
  }

  return { tokens: [...tokens], platformByToken };
}

async function getTechnicianFcmTokens(db, technicianId, category = null) {
  const { tokens } = await getTechnicianTokensWithPlatforms(db, technicianId, category);
  return tokens;
}

/** Remove stale device tokens (FCM reported them dead) so we stop sending to them. */
async function pruneTechnicianFcmTokens(db, technicianId, staleTokens) {
  if (!staleTokens || staleTokens.length === 0) return;
  try {
    await db.from('technician_push_tokens').delete().in('token', staleTokens);
  } catch {
    /* table may not exist yet */
  }
  await db
    .from('technician_live_locations')
    .update({ fcm_token: null })
    .eq('technician_id', technicianId)
    .in('fcm_token', staleTokens);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isStaleTokenError(err) {
  const code = err?.errorInfo?.code || err?.code || '';
  return String(code).includes('registration-token-not-registered');
}

/** FCM blips (quota, 503, timeout) — retry once; do not treat as a dead token. */
function isTransientFcmError(err) {
  const code = String(err?.errorInfo?.code || err?.code || '').toLowerCase();
  const msg = String(err?.message || '');
  return (
    code.includes('unavailable') ||
    code.includes('internal-error') ||
    code.includes('internal') ||
    code.includes('deadline-exceeded') ||
    code.includes('resource-exhausted') ||
    code.includes('too-many-messages') ||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|503|429/i.test(msg)
  );
}

async function sendFcmWithRetry(messaging, message, delayMs = 250) {
  try {
    await messaging.send(message);
    return { ok: true };
  } catch (err) {
    if (isStaleTokenError(err)) return { ok: false, stale: true, err };
    if (!isTransientFcmError(err)) {
      console.error('[fcm-helper] send failed', err?.message || err);
      return { ok: false, stale: false, err };
    }
    await sleep(Math.max(0, Number(delayMs) || 0));
    try {
      await messaging.send(message);
      return { ok: true, retried: true };
    } catch (err2) {
      if (isStaleTokenError(err2)) return { ok: false, stale: true, err: err2 };
      console.error('[fcm-helper] send retry failed', err2?.message || err2);
      return { ok: false, stale: false, err: err2 };
    }
  }
}

function siteBaseUrl() {
  return String(process.env.URL || process.env.DEPLOY_PRIME_URL || 'https://hydrogenro.com').replace(
    /\/$/,
    ''
  );
}

function stringifyFcmData(data) {
  const out = {};
  if (!data || typeof data !== 'object') return out;
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === 'string' ? v : String(v);
  }
  return out;
}

function messageHasNotification(message) {
  return Boolean(message?.notification?.title || message?.notification?.body);
}

function shouldSkipTechnicianWebPush(data) {
  const type = String(data?.type || '').trim();
  if (type === 'clear_notifications') return true;
  if (type === 'location_ping') return true;
  if (type === 'call_log_request') return true;
  if (data?.silent === '1' || data?.silent === 'true') return true;
  return false;
}

/**
 * Browser / iOS Home Screen needs a visible `notification` (+ webpush link).
 * Android APK stays on data-only so native Java can build Reply actions.
 */
function adaptTechnicianMessageForWeb(message) {
  const data = stringifyFcmData(message.data);
  const title =
    message.notification?.title || data.msgTitle || data.title || 'Hydrogen RO';
  const body =
    message.notification?.body ||
    data.msgBody ||
    data.body ||
    data.message ||
    'Open technician app';
  const tag = data.tag ? String(data.tag).slice(0, 32) : undefined;
  const safeTopic = tag ? tag.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) : undefined;

  return {
    token: message.token,
    data,
    notification: {
      title: String(title).slice(0, 120),
      body: String(body || ' ').slice(0, 240),
    },
    webpush: {
      headers: {
        Urgency: 'high',
        TTL: '86400',
        ...(safeTopic ? { Topic: safeTopic } : {}),
      },
      notification: {
        title: String(title).slice(0, 120),
        body: String(body || ' ').slice(0, 240),
        icon: '/favicon-32x32.png',
        badge: '/favicon-32x32.png',
        ...(tag ? { tag, renotify: true } : {}),
      },
      fcmOptions: { link: `${siteBaseUrl()}/technician` },
    },
  };
}

async function getTechnicianTokenPlatforms(db, technicianId) {
  const { platformByToken } = await getTechnicianTokensWithPlatforms(db, technicianId, null);
  return platformByToken;
}

/**
 * Send one or more FCM payloads to every device of a technician.
 * Builders run sequentially per token (OS tray first, then data-only overlay)
 * so Samsung/Doze wakes on the visible notification before the overlay.
 * Web/PWA tokens get a single visible notification payload (iOS cannot rely on data-only).
 */
async function sendToTechnicianDevicesMany(
  db,
  messaging,
  technicianId,
  builders,
  category = null,
  opts = {}
) {
  const list = (Array.isArray(builders) ? builders : [builders]).filter(
    (fn) => typeof fn === 'function'
  );
  const betweenMs = Math.max(0, Number(opts.betweenMs) || 0);

  try {
    const { data: techRow, error: techErr } = await db
      .from('technicians')
      .select('push_notifications_enabled, push_prefs')
      .eq('id', technicianId)
      .maybeSingle();
    if (!techErr && techRow) {
      if (techRow.push_notifications_enabled === false) {
        return { sent: 0, tokens: 0, skipped: true, reason: 'tech_muted' };
      }
      if (category && !isCategoryEnabled(techRow.push_prefs, category)) {
        return { sent: 0, tokens: 0, skipped: true, reason: 'tech_category_off' };
      }
    }
  } catch (e) {
    console.warn('[fcm-helper] push_notifications_enabled check failed:', e?.message || e);
  }

  const { tokens, platformByToken } = await getTechnicianTokensWithPlatforms(
    db,
    technicianId,
    category
  );
  if (tokens.length === 0) return { sent: 0, tokens: 0 };
  if (list.length === 0) return { sent: 0, tokens: tokens.length, reason: 'no_payload' };

  const stale = [];
  let sent = 0;
  let errorCount = 0;
  let staleCount = 0;

  for (const token of tokens) {
    const isWeb = platformByToken.get(token) === 'web';
    let buildersForDevice = list;
    if (isWeb) {
      // One tray alert only — prefer an OS companion builder that already has notification.
      let preferred = null;
      for (const fn of list) {
        try {
          if (messageHasNotification(fn(token))) {
            preferred = fn;
            break;
          }
        } catch {
          /* ignore builder probe errors */
        }
      }
      buildersForDevice = [preferred || list[list.length - 1]];
    }

    let deviceOk = false;
    let deviceStale = false;
    for (let i = 0; i < buildersForDevice.length; i += 1) {
      if (i > 0 && betweenMs > 0) await sleep(betweenMs);
      let payload;
      try {
        payload = buildersForDevice[i](token);
      } catch (e) {
        console.error('[fcm-helper] builder failed', e?.message || e);
        errorCount += 1;
        continue;
      }
      if (isWeb) {
        if (shouldSkipTechnicianWebPush(payload.data)) {
          deviceOk = true;
          continue;
        }
        payload = adaptTechnicianMessageForWeb(payload);
      }
      const result = await sendFcmWithRetry(messaging, payload);
      if (result.ok) {
        deviceOk = true;
      } else if (result.stale) {
        deviceStale = true;
        staleCount += 1;
      } else {
        errorCount += 1;
      }
    }
    if (deviceOk) sent += 1;
    else if (deviceStale) stale.push(token);
  }

  await pruneTechnicianFcmTokens(db, technicianId, stale);
  const failReason =
    sent > 0
      ? undefined
      : stale.length === tokens.length
        ? 'stale_token'
        : errorCount > 0
          ? 'fcm_error'
          : 'stale_token';
  return {
    sent,
    tokens: tokens.length,
    staleCount,
    errorCount,
    ...(failReason ? { reason: failReason } : {}),
  };
}

/**
 * Send one FCM message to every device of a technician. Optional `category`
 * filters by per-technician push_prefs + per-device push_prefs.
 * Skips when technician push_notifications_enabled = false.
 */
async function sendToTechnicianDevices(db, messaging, technicianId, buildMessage, category = null) {
  return sendToTechnicianDevicesMany(db, messaging, technicianId, [buildMessage], category);
}

module.exports = {
  getAdminFcmTokens,
  pruneAdminFcmTokens,
  sendAdminMulticast,
  getTechnicianFcmTokens,
  pruneTechnicianFcmTokens,
  sendToTechnicianDevices,
  sendToTechnicianDevicesMany,
  sendFcmWithRetry,
  isStaleTokenError,
  isTransientFcmError,
  isPushEnabledRow,
  isCategoryEnabled,
  ADMIN_PUSH_CATEGORIES,
  TECH_PUSH_CATEGORIES,
  DEFAULT_ADMIN_PREFS,
  DEFAULT_TECH_PREFS,
  adaptTechnicianMessageForWeb,
  adaptAdminMessageForWeb,
  shouldSkipTechnicianWebPush,
  shouldSkipAdminWebPush,
};
