// ALTCHA-gated booking abandonment capture. Anon clients must not write this table.
const {
  preflightOrReject,
  verifyAltcha,
  getServiceClient,
  normalizePhoneDigits,
  isValidIndianMobile,
  jsonResponse,
} = require('./booking-guard');
const { checkRateLimit, checkRateLimitForKey } = require('./rate-limiter');

function todayBucket() {
  return new Date().toISOString().slice(0, 10);
}

exports.handler = async (event) => {
  const pre = preflightOrReject(event);
  if (pre.handled) return pre.response;
  const corsHeaders = pre.corsHeaders;

  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, corsHeaders, { error: 'Method not allowed' });
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return jsonResponse(400, corsHeaders, { error: 'Invalid JSON' });
  }

  const altcha = verifyAltcha(body, corsHeaders);
  if (!altcha.ok) return altcha.response;

  const phoneNorm = normalizePhoneDigits(body.phone || body.phone_normalized);
  if (!isValidIndianMobile(phoneNorm)) {
    return jsonResponse(400, corsHeaders, { error: 'Invalid phone number' });
  }

  const fullName = String(body.full_name || '').trim();
  if (fullName.length < 2 || fullName.length > 200) {
    return jsonResponse(400, corsHeaders, { error: 'Invalid name' });
  }

  const step = Number(body.step_reached);
  if (!Number.isInteger(step) || step < 1 || step > 5) {
    return jsonResponse(400, corsHeaders, { error: 'Invalid step' });
  }

  const ipLimit = checkRateLimit(event, {
    maxRequests: 20,
    windowMs: 3_600_000,
    endpoint: 'booking-abandonment',
  });
  if (!ipLimit.allowed) {
    return jsonResponse(429, corsHeaders, { error: 'Too many requests' });
  }
  const phoneLimit = checkRateLimitForKey(phoneNorm, {
    maxRequests: 8,
    windowMs: 3_600_000,
    endpoint: 'booking-abandonment-phone',
  });
  if (!phoneLimit.allowed) {
    return jsonResponse(429, corsHeaders, { error: 'Too many requests' });
  }

  const client = getServiceClient();
  if (client.error) {
    return jsonResponse(500, corsHeaders, { error: client.error });
  }

  const bucket =
    typeof body.bucket_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.bucket_date)
      ? body.bucket_date
      : todayBucket();

  const { error } = await client.admin.from('booking_abandonments').upsert(
    {
      full_name: fullName,
      phone: String(body.phone || phoneNorm).slice(0, 20),
      phone_normalized: phoneNorm,
      step_reached: step,
      bucket_date: bucket,
      dismissed_at: null,
    },
    { onConflict: 'phone_normalized,bucket_date' }
  );

  if (error) {
    console.error('[booking-abandonment]', error.message);
    return jsonResponse(500, corsHeaders, { error: 'Could not save abandonment' });
  }

  return jsonResponse(200, corsHeaders, { ok: true });
};
