// ALTCHA-gated job creation for public booking (service_role RPC only).
const {
  preflightOrReject,
  rateLimitBooking,
  verifyAltcha,
  getServiceClient,
  normalizePhoneDigits,
  isValidIndianMobile,
  jsonResponse,
  consumeLoginToken,
  getClientIdentifier,
} = require('./booking-guard');
const { sendBookingAdminNotification } = require('./booking-notify');
const { maybeSendOnlineBookingConfirmationWhatsApp } = require('./booking-confirmation-whatsapp-helper');
const { isOtpEnforced, verifyFirebasePhoneToken, warmFirebaseAdmin } = require('./otp-guard');
const { isProduction } = require('./cors-helper');
const { assertBookingRowInServiceHub } = require('./booking-service-hub-helper');
const { isBookingLeaveDate } = require('./booking-leave-dates');

// Trigger the owner notification as a Netlify background function so the booking
// response returns immediately — the (slow) SMTP send no longer blocks the
// customer's confirmation. Netlify returns 202 the instant the background
// invocation is accepted, well before the email actually sends.
//
// Falls back to an inline send only on a fast, definitive failure (e.g. the
// background function isn't available / secret mismatch), so the owner is always
// notified without ever meaningfully delaying the customer.
async function triggerOwnerNotification(event, client, row, phoneNorm, job) {
  const base =
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    process.env.DEPLOY_URL ||
    (event.headers && event.headers.host ? `https://${event.headers.host}` : '');

  if (!base || typeof fetch !== 'function') {
    // No way to reach the background function — send inline as a fallback.
    await notifyOwnerOfBooking(client, row, phoneNorm, job);
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.BOOKING_NOTIFY_SECRET) {
      headers['X-Notify-Secret'] = process.env.BOOKING_NOTIFY_SECRET;
    }
    const res = await fetch(`${base}/.netlify/functions/booking-notify-background`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ row, phoneNorm, job }),
      signal: controller.signal,
    });
    // 202 = background invocation accepted (normal, fast path). Any other 2xx
    // means it ran inline and already sent. A 4xx/5xx is a real failure.
    if (!res.ok && res.status !== 202) {
      throw new Error(`background notify HTTP ${res.status}`);
    }
  } catch (err) {
    // AbortError means we hit the 2s cap waiting for the 202. The request was
    // already sent, so the background work is in flight — do NOT inline-send
    // (that would double-notify and re-add the delay we just removed).
    if (err && err.name === 'AbortError') {
      console.warn('[booking-job-create] owner notify trigger slow; left to run in background');
    } else {
      console.error(
        '[booking-job-create] owner notify trigger failed, sending inline:',
        err && err.message
      );
      try {
        await notifyOwnerOfBooking(client, row, phoneNorm, job);
      } catch (inlineErr) {
        console.error(
          '[booking-job-create] inline notify fallback failed:',
          inlineErr && inlineErr.message
        );
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

// Best-effort internal "new booking" email to the business owner. Never allowed
// to throw or meaningfully delay the booking response.
async function notifyOwnerOfBooking(client, row, phoneNorm, job) {
  try {
    let customerName = '';
    const customerId =
      (job && (job.customer_id || job.customerId)) || row.customer_id || null;
    if (customerId) {
      try {
        const { data: cust } = await client.admin
          .from('customers')
          .select('full_name')
          .eq('id', customerId)
          .maybeSingle();
        customerName = (cust && cust.full_name) || '';
      } catch {
        // name is best-effort; fall through with empty
      }
    }

    const requirements = Array.isArray(row.requirements) ? row.requirements[0] : null;

    await sendBookingAdminNotification({
      customerName,
      phone: phoneNorm,
      brandSource: row.booking_source,
      bookingDomain: row.booking_domain,
      serviceType: row.service_type,
      serviceSubType: row.service_sub_type,
      scheduledDate: row.scheduled_date,
      scheduledTimeSlot: row.scheduled_time_slot,
      customTime: requirements ? requirements.custom_time : null,
      jobNumber: (job && (job.job_number || job.jobNumber)) || row.job_number,
    });

    await maybeSendOnlineBookingConfirmationWhatsApp(client.admin, {
      phone: phoneNorm,
      customerName,
      customerId,
      jobNumber: (job && (job.job_number || job.jobNumber)) || row.job_number,
      scheduledDate: row.scheduled_date,
      scheduledTimeSlot: row.scheduled_time_slot,
      customTime: requirements ? requirements.custom_time : null,
      bookingSource: row.booking_source,
      bookingDomain: row.booking_domain,
    });
  } catch (err) {
    console.error('[booking-job-create] owner notification failed:', err && err.message);
  }
}

function isWebsiteCustomTimeAllowed(value) {
  const raw = String(value || '').trim();
  if (!raw) return true;
  const m = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return false;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return false;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return false;
  const mins = hours * 60 + minutes;
  return mins >= 9 * 60 && mins <= 18 * 60;
}

exports.handler = async (event) => {
  const pre = preflightOrReject(event);
  if (pre.handled) return pre.response;
  const corsHeaders = pre.corsHeaders;

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return jsonResponse(400, corsHeaders, { error: 'Invalid JSON' });
  }

  // Warmup ping (sent when the OTP is dispatched). Spins up the container and
  // preloads heavy deps (Supabase client + firebase-admin) so the real booking
  // hits a warm function. Does no DB/email work and exposes nothing.
  if (body && body.warmup === true) {
    try {
      getServiceClient();
    } catch {
      /* ignore */
    }
    warmFirebaseAdmin();
    return jsonResponse(200, corsHeaders, { warmed: true });
  }

  const phoneNorm = normalizePhoneDigits(body.phone);
  if (!isValidIndianMobile(phoneNorm)) {
    return jsonResponse(400, corsHeaders, { error: 'Invalid phone number' });
  }

  const limited = rateLimitBooking(event, corsHeaders, phoneNorm, 'booking-job-create');
  if (limited) return limited;

  const altcha = verifyAltcha(body, corsHeaders);
  if (!altcha.ok) return altcha.response;

  const wantOtp = process.env.OTP_ENFORCED === 'true';
  const otpEnforced = await isOtpEnforced();
  if (wantOtp && !otpEnforced && isProduction()) {
    console.error(
      '[booking-job-create] OTP_ENFORCED=true but Firebase Admin is not ready — refusing booking'
    );
    return jsonResponse(503, corsHeaders, {
      error: 'Phone verification unavailable',
    });
  }
  if (body.phoneToken && !otpEnforced) {
    console.warn(
      '[booking-job-create] received an OTP phone token but server enforcement is OFF'
    );
  }
  if (otpEnforced) {
    const phoneCheck = await verifyFirebasePhoneToken(body.phoneToken, phoneNorm);
    if (!phoneCheck.ok) {
      return jsonResponse(403, corsHeaders, {
        error: phoneCheck.error || 'Phone verification required',
      });
    }
  }

  const row = body.row;
  if (!row || typeof row !== 'object') {
    return jsonResponse(400, corsHeaders, { error: 'Missing job data' });
  }

  const client = getServiceClient();
  if (client.error) {
    return jsonResponse(500, corsHeaders, { error: client.error });
  }

  try {
    const closed = await isBookingLeaveDate(client.admin, row.scheduled_date);
    if (closed) {
      return jsonResponse(422, corsHeaders, {
        error: 'We are closed that day. Please pick another date.',
        code: 'BOOKING_LEAVE',
      });
    }
  } catch (err) {
    console.warn('[booking-job-create] leave check failed, allowing booking:', err && err.message);
  }

  try {
    const coverage = await assertBookingRowInServiceHub(client.admin, row);
    if (!coverage.ok) {
      return jsonResponse(422, corsHeaders, {
        error: coverage.message || 'We do not currently serve this location.',
        code: coverage.needsPin ? 'BOOKING_PIN_REQUIRED' : 'OUT_OF_SERVICE_AREA',
      });
    }
  } catch (err) {
    console.warn(
      '[booking-job-create] hub check failed, allowing booking:',
      err && err.message
    );
  }

  const requirements = Array.isArray(row.requirements) ? row.requirements[0] : null;
  const customTime = requirements && requirements.custom_time;
  if (customTime && !isWebsiteCustomTimeAllowed(customTime)) {
    return jsonResponse(422, corsHeaders, {
      error: 'Custom time must be between 9:00 AM and 6:00 PM.',
      code: 'BOOKING_TIME_WINDOW',
    });
  }

  const { data, error } = await client.admin.rpc('create_job_for_booking', {
    p_phone: phoneNorm,
    p_row: row,
  });

  if (error) {
    console.error('[booking-job-create]', error.message, { ip: getClientIdentifier(event) });
    return jsonResponse(500, corsHeaders, { error: 'Could not create booking' });
  }

  if (body.consumeToken !== false && altcha.tokenCheck?.consumeKey) {
    consumeLoginToken(altcha.tokenCheck.consumeKey, altcha.tokenCheck.exp);
  }

  // Customer WhatsApp confirmation — soft-fail, independent of owner email /
  // background notify (so a 202 background path can never skip WA).
  try {
    let customerName = '';
    const customerId =
      (data && (data.customer_id || data.customerId)) || row.customer_id || null;
    if (customerId) {
      try {
        const { data: cust } = await client.admin
          .from('customers')
          .select('full_name')
          .eq('id', customerId)
          .maybeSingle();
        customerName = (cust && cust.full_name) || '';
      } catch {
        /* best-effort */
      }
    }
    const requirements = Array.isArray(row.requirements) ? row.requirements[0] : null;
    await maybeSendOnlineBookingConfirmationWhatsApp(client.admin, {
      phone: phoneNorm,
      customerName,
      customerId,
      jobNumber: (data && (data.job_number || data.jobNumber)) || row.job_number,
      scheduledDate: row.scheduled_date,
      scheduledTimeSlot: row.scheduled_time_slot,
      customTime: requirements ? requirements.custom_time : null,
      bookingSource: row.booking_source,
      bookingDomain: row.booking_domain,
    });
  } catch (err) {
    console.error('[booking-job-create] customer WA confirm failed:', err && err.message);
  }

  // Booking succeeded — notify the owner out-of-band so the slow SMTP send never
  // delays the customer's confirmation. Fully fault-tolerant.
  await triggerOwnerNotification(event, client, row, phoneNorm, data);

  // DPDP: persist booking consent evidence (soft-fail).
  try {
    const { recordCustomerConsent, recordSecurityAudit, PRIVACY_NOTICE_VERSION } = require('./privacy-consent-helper');
    const customerId =
      (data && (data.customer_id || data.customerId)) || row.customer_id || null;
    const brandRaw =
      body.brand ||
      (row.booking_source === 'elevenro' ||
      row.booking_source === 'hydrogenro' ||
      row.booking_source === 'trustflow'
        ? row.booking_source
        : null) ||
      process.env.VITE_WEBSITE_BOOKING_SITE_KEY ||
      'hydrogenro';
    const brand = brandRaw;
    const headers = event.headers || {};
    const ip = getClientIdentifier(event);
    const ua = headers['user-agent'] || headers['User-Agent'] || '';
    if (body.acceptLegal === true || body.accept_legal === true) {
      await recordCustomerConsent(client.admin, {
        customerId,
        phone: phoneNorm,
        brand,
        purpose: 'service_booking',
        channel: 'website',
        noticeVersion: body.noticeVersion || PRIVACY_NOTICE_VERSION,
        policyUrl: body.policyUrl || null,
        acceptLegal: true,
        source: 'booking-job-create',
        ip,
        userAgent: ua,
        evidence: { job_number: row.job_number || null },
      });
      await recordCustomerConsent(client.admin, {
        customerId,
        phone: phoneNorm,
        brand,
        purpose: 'service_comms',
        channel: 'website',
        noticeVersion: body.noticeVersion || PRIVACY_NOTICE_VERSION,
        acceptLegal: true,
        source: 'booking-job-create',
        ip,
        userAgent: ua,
        evidence: { job_number: row.job_number || null },
      });
    }
    await recordSecurityAudit(client.admin, {
      eventType: 'booking',
      action: 'job_create',
      result: 'ok',
      targetType: 'job',
      targetId: String((data && (data.id || data.job_number)) || row.job_number || ''),
      ip,
      userAgent: ua,
      meta: { phone_tail: phoneNorm.slice(-4), brand: String(brand).slice(0, 40) },
    });
  } catch (err) {
    console.warn('[booking-job-create] consent/audit soft-fail', err?.message || err);
  }

  return jsonResponse(200, corsHeaders, { data });
};
