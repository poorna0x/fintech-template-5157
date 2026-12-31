/**
 * Netlify treats *-background as async (202 immediately, work continues).
 * Sends the missed-call callback WhatsApp after a technician phone reports a miss.
 * Auth: technician FCM device token (same as tech-call-ring-alert).
 */
const { createClient } = require('@supabase/supabase-js');
const { checkRateLimitForKey } = require('./rate-limiter');
const { maybeSendMissedCallCallbackWhatsApp } = require('./missed-call-whatsapp-helper');

const HEADERS = { 'Content-Type': 'application/json' };

function json(status, body) {
  return { statusCode: status, headers: HEADERS, body: JSON.stringify(body) };
}

function normalizePhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 12 && digits.startsWith('91')) digits = digits.slice(2);
  digits = digits.replace(/^0+/, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON' });
  }

  if (body.missed !== true) return json(200, { sent: false, reason: 'not_missed' });

  const phone = normalizePhone(body.number);
  const deviceToken = String(body.token || '').trim();
  const name = String(body.name || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!phone) return json(200, { sent: false, reason: 'bad_number' });
  if (deviceToken.length < 20) return json(401, { error: 'Unauthorized' });

  const tokenLimit = checkRateLimitForKey(deviceToken, {
    maxRequests: 20,
    windowMs: 60 * 60 * 1000,
    endpoint: 'missed-call-wa-bg',
  });
  if (!tokenLimit.allowed) return json(200, { sent: false, reason: 'throttled' });

  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) return json(500, { error: 'Server misconfigured' });

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: tokenRow } = await db
    .from('technician_push_tokens')
    .select('technician_id, call_alerts_enabled')
    .eq('token', deviceToken)
    .maybeSingle();

  let technicianId = tokenRow?.technician_id || null;
  if (technicianId && tokenRow?.call_alerts_enabled === false) {
    return json(200, { sent: false, reason: 'call_detect_off' });
  }
  if (!technicianId) {
    const { data: legacyRow } = await db
      .from('technician_live_locations')
      .select('technician_id')
      .eq('fcm_token', deviceToken)
      .maybeSingle();
    technicianId = legacyRow?.technician_id || null;
  }
  if (!technicianId) return json(401, { error: 'Unauthorized' });

  const whatsapp = await maybeSendMissedCallCallbackWhatsApp(db, {
    phone,
    customerName: name || null,
  });
  return json(200, { ok: true, whatsapp });
};
