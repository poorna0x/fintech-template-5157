/**
 * Soft-fail helper: send missed-call callback WhatsApp template to a customer.
 * Used from tech-call-customer-alert when auto_send_missed_call_whatsapp is ON
 * (admin phone or technician phone missed a known customer).
 */
const {
  getWhatsAppCredentials,
  insertWhatsAppMessage,
  normalizePhoneE164,
  findCustomerIdByPhone,
} = require('./whatsapp-helper');
const { sendTemplateWithColdFallbacks } = require('./whatsapp-cold-fallback');

const DEDUPE_HOURS = 6;
const MISSED_CALL_TEMPLATE_NAMES = [
  'svc_missed_call',
  'svc_missed_call_v2',
  'svc_missed_call_v3',
  'missed_call_callback_ero_cta',
  'missed_call_callback_hro_cta',
  'missed_call_callback_ero_cta_v2',
  'missed_call_callback_hro_cta_v2',
  'missed_call_callback_ero_cta_v3',
  'missed_call_callback_hro_cta_v3',
  'missed_call_callback_ero_cta_v4',
  'missed_call_callback_hro_cta_v4',
  'missed_call_callback_ero_cta_v5',
  'missed_call_callback_hro_cta_v5',
  'missed_call_callback_ero_cta_v6',
  'missed_call_callback_hro_cta_v6',
  'missed_call_callback_ero_cta_v7',
  'missed_call_callback_hro_cta_v7',
];

function brandSuffix(brand) {
  return String(brand || '').toLowerCase() === 'hydrogenro' ? 'hro' : 'ero';
}

function normalizeServiceBrand(raw) {
  const value = String(raw || '').toLowerCase();
  if (value.includes('eleven')) return 'elevenro';
  if (value.includes('hydrogen')) return 'hydrogenro';
  return null;
}

function formatLastServiceDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return 'not on file yet';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return 'not on file yet';
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

/** Latest completion timestamp among COMPLETED job rows (completed_at, else end_time). */
function pickLastCompletedServiceAt(jobs) {
  let best = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const row of jobs || []) {
    const raw = String(row?.completed_at || row?.end_time || '').trim();
    if (!raw) continue;
    const ms = new Date(raw).getTime();
    if (Number.isNaN(ms) || ms < bestMs) continue;
    bestMs = ms;
    best = raw;
  }
  return best;
}

function pickLatestServiceBrand(jobs) {
  for (const row of jobs || []) {
    const brand = normalizeServiceBrand(row?.service_brand);
    if (brand) return brand;
  }
  return null;
}

async function loadMissedCallFacts(db, phone, opts) {
  let customerId = opts.customerId ? String(opts.customerId) : null;
  let customerName = String(opts.customerName || '').trim();
  let brand = 'elevenro';

  if (!customerId) {
    customerId = (await findCustomerIdByPhone(db, phone)) || null;
  }
  if (!customerId) {
    return {
      customerId: null,
      customerName,
      brand,
      lastServiceDate: formatLastServiceDate(null),
    };
  }

  const jobsQuery = db
    .from('jobs')
    .select('completed_at, end_time, service_brand')
    .eq('customer_id', customerId)
    .eq('status', 'COMPLETED')
    .order('completed_at', { ascending: false, nullsFirst: false })
    .limit(40);

  const [{ data: customer }, { data: completedJobs }] = await Promise.all([
    customerName
      ? Promise.resolve({ data: null })
      : db.from('customers').select('full_name').eq('id', customerId).maybeSingle(),
    jobsQuery,
  ]);

  if (customer) {
    customerName = customerName || String(customer.full_name || '').trim();
  }
  const fromJob = pickLatestServiceBrand(completedJobs || []);
  if (fromJob) brand = fromJob;
  // Same source as Reports: COMPLETED jobs only. Ignore customers.last_service_date.
  const lastServiceRaw = pickLastCompletedServiceAt(completedJobs || []);

  return {
    customerId,
    customerName,
    brand,
    lastServiceDate: formatLastServiceDate(lastServiceRaw),
  };
}

async function findRecentMissedCallSend(db, phone, sinceIso) {
  const [{ data: recentTpl }, { data: recentBody }] = await Promise.all([
    db
      .from('whatsapp_messages')
      .select('id')
      .eq('phone_e164', phone)
      .eq('direction', 'outbound')
      .in('template_name', MISSED_CALL_TEMPLATE_NAMES)
      .gte('created_at', sinceIso)
      .limit(1)
      .maybeSingle(),
    db
      .from('whatsapp_messages')
      .select('id')
      .eq('phone_e164', phone)
      .eq('direction', 'outbound')
      .ilike('body', 'Missed-call callback%')
      .gte('created_at', sinceIso)
      .limit(1)
      .maybeSingle(),
  ]);
  return recentTpl?.id ? recentTpl : recentBody?.id ? recentBody : null;
}

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} db
 * @param {{ phone: string, customerId?: string|null, customerName?: string|null, force?: boolean }} opts
 */
async function maybeSendMissedCallCallbackWhatsApp(db, opts) {
  try {
    if (!db) return { sent: false, reason: 'no_db' };
    const phone = normalizePhoneE164(opts.phone);
    if (!phone) return { sent: false, reason: 'no_phone' };

    const sinceIso = new Date(Date.now() - DEDUPE_HOURS * 3600_000).toISOString();
    const [{ data: settings }, recent, facts, creds] = await Promise.all([
      db
        .from('whatsapp_crm_settings')
        .select('enabled, allow_calling, allow_cold_templates, auto_send_missed_call_whatsapp')
        .eq('id', 1)
        .maybeSingle(),
      findRecentMissedCallSend(db, phone, sinceIso),
      loadMissedCallFacts(db, phone, opts),
      getWhatsAppCredentials(db),
    ]);

    if (settings?.enabled === false) return { sent: false, reason: 'wa_master_off' };
    if (settings?.allow_calling === false) return { sent: false, reason: 'calling_off' };
    if (settings?.allow_cold_templates === false) {
      return { sent: false, reason: 'cold_templates_off' };
    }
    if (!opts.force && settings?.auto_send_missed_call_whatsapp !== true) {
      return { sent: false, reason: 'auto_off' };
    }
    if (recent?.id) return { sent: false, reason: 'deduped' };

    const name = facts.customerName || 'there';
    const templateName = `missed_call_callback_${brandSuffix(facts.brand)}_cta_v7`;
    const bodyParams = [name, facts.lastServiceDate];

    const accessToken = creds?.accessToken;
    const phoneNumberId = creds?.phoneNumberId;
    if (!accessToken || !phoneNumberId) {
      return { sent: false, reason: 'no_credentials' };
    }

    const sendResult = await sendTemplateWithColdFallbacks({
      phoneNumberId,
      accessToken,
      to: phone,
      templateName,
      languageCode: 'en',
      bodyParams,
      headerComponents: [],
      enableFallback: true,
    });

    const usedName = sendResult.templateName || templateName;
    const result = sendResult.result;

    const waId = result?.data?.messages?.[0]?.id || null;
    await insertWhatsAppMessage(db, {
      wa_message_id: waId,
      direction: 'outbound',
      phone_e164: phone,
      customer_id: facts.customerId,
      msg_type: 'template',
      body: `Missed-call callback (${usedName})`,
      template_name: usedName,
      status: result.ok ? 'sent' : 'failed',
      error_message: result.ok
        ? null
        : JSON.stringify(result.data?.error || result.data || {}).slice(0, 500),
    });

    if (!result.ok) {
      console.warn(
        '[missed-call-whatsapp] send failed',
        result.data?.error?.message || result.status
      );
      return { sent: false, reason: 'api_failed' };
    }
    return { sent: true, waId, templateName: usedName, brand: facts.brand };
  } catch (err) {
    console.warn('[missed-call-whatsapp] error', err?.message || err);
    return { sent: false, reason: 'error' };
  }
}

function missedCallWhatsAppBaseUrl(event) {
  const fromEnv = String(
    process.env.URL || process.env.DEPLOY_PRIME_URL || process.env.DEPLOY_URL || ''
  )
    .trim()
    .replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  const host = String(event?.headers?.host || event?.headers?.Host || '').trim();
  if (host) {
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    return `${local ? 'http' : 'https'}://${host}`;
  }
  if (process.env.NETLIFY_DEV === 'true' || process.env.CONTEXT === 'dev') {
    return 'http://127.0.0.1:8888';
  }
  return 'https://hydrogenro.com';
}

/**
 * Start missed-call WhatsApp without holding the admin push response.
 * Background 202 is the fast path; inline send is the fallback.
 */
async function queueMissedCallCallbackWhatsApp(db, event, opts) {
  const base = missedCallWhatsAppBaseUrl(event);
  const token = String(opts?.token || '').trim();
  const phone = String(opts?.phone || '').trim();
  if (!base || typeof fetch !== 'function' || token.length < 20 || !phone) {
    return maybeSendMissedCallCallbackWhatsApp(db, opts);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${base}/.netlify/functions/missed-call-whatsapp-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        number: phone,
        name: String(opts?.customerName || '').trim(),
        missed: true,
      }),
      signal: controller.signal,
    });
    if (res.status === 202 || res.ok) return { sent: false, queued: true };
    throw new Error(`background missed-call WhatsApp HTTP ${res.status}`);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      console.warn('[missed-call-whatsapp] background trigger slow; left in flight');
      return { sent: false, queued: true };
    }
    console.warn('[missed-call-whatsapp] background trigger failed, sending inline', err?.message || err);
    return maybeSendMissedCallCallbackWhatsApp(db, opts);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  maybeSendMissedCallCallbackWhatsApp,
  queueMissedCallCallbackWhatsApp,
  formatLastServiceDate,
  normalizeServiceBrand,
  pickLastCompletedServiceAt,
  loadMissedCallFacts,
};
