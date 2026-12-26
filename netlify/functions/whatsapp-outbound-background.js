/**
 * Queue Calling WhatsApp and keep sending after the app closes.
 * Netlify treats *-background as async (202 immediately, work continues).
 */
const { authorizeAdminRequest } = require('./admin-auth-guard');
const { getCorsHeaders, shouldRejectMissingOrigin } = require('./cors-helper');
const { checkRateLimit } = require('./rate-limiter');
const { getServiceSupabase } = require('./whatsapp-helper');
const { MAX_ITEMS, runWhatsAppOutboundJob, cleanTemplateName } = require('./whatsapp-outbound-run');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(status, headers, body) {
  return {
    statusCode: status,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function sanitizeItem(raw, source) {
  const phone = String(raw?.phone || '').replace(/\D/g, '');
  const message = String(raw?.message || '').trim().slice(0, 4000);
  const coldName = cleanTemplateName(raw?.coldTemplate?.name);
  return {
    customerId: UUID_RE.test(String(raw?.customerId || '')) ? String(raw.customerId) : null,
    customerName: String(raw?.customerName || 'Customer').trim().slice(0, 120) || 'Customer',
    phone,
    message,
    template: String(raw?.template || 'water_filter').trim().slice(0, 40),
    source,
    needsOpenWindow: Boolean(raw?.needsOpenWindow),
    seedPendingAction: raw?.seedPendingAction === 'book_service' ? 'book_service' : null,
    coldTemplate: coldName
      ? {
          name: coldName,
          languageCode: String(raw?.coldTemplate?.languageCode || 'en').slice(0, 12),
          bodyParams: Array.isArray(raw?.coldTemplate?.bodyParams)
            ? raw.coldTemplate.bodyParams.map((p) => String(p ?? '').slice(0, 200)).slice(0, 8)
            : [],
        }
      : null,
  };
}

exports.handler = async (event) => {
  const corsHeaders = getCorsHeaders(event.headers?.origin || event.headers?.Origin);
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'POST') return json(405, corsHeaders, { error: 'Method not allowed' });
  if (shouldRejectMissingOrigin(event)) return json(403, corsHeaders, { error: 'Forbidden' });

  const auth = await authorizeAdminRequest(event);
  if (!auth.ok) return json(401, corsHeaders, { error: auth.error || 'Unauthorized' });

  const rateLimit = checkRateLimit(event, {
    maxRequests: 20,
    windowMs: 60_000,
    endpoint: `whatsapp-outbound:${auth.userId || 'admin'}`,
  });
  if (!rateLimit.allowed) {
    return json(429, corsHeaders, { error: 'Too many WhatsApp jobs. Wait a minute and try again.' });
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, corsHeaders, { error: 'Invalid JSON' });
  }

  const jobId = String(body.jobId || '').trim();
  if (!UUID_RE.test(jobId)) return json(400, corsHeaders, { error: 'Invalid job id' });

  const db = getServiceSupabase();
  if (!db) return json(500, corsHeaders, { error: 'Server misconfigured' });

  const { data: existing } = await db
    .from('whatsapp_outbound_jobs')
    .select('id, created_by, status')
    .eq('id', jobId)
    .maybeSingle();
  if (existing) {
    if (existing.created_by && auth.userId && existing.created_by !== auth.userId) {
      return json(403, corsHeaders, { error: 'Forbidden' });
    }
    if (existing.status === 'done' || existing.status === 'cancelled' || existing.status === 'failed') {
      return json(409, corsHeaders, { error: 'This send is already finished' });
    }
    try {
      await runWhatsAppOutboundJob(jobId);
      return json(200, corsHeaders, { accepted: true, jobId, resumed: true });
    } catch (err) {
      console.error('[whatsapp-outbound-background]', err?.message || err);
      return json(500, corsHeaders, { accepted: true, jobId, error: err?.message || 'Send failed' });
    }
  }

  const source = String(body.source || 'calling').trim().slice(0, 40) || 'calling';
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) return json(400, corsHeaders, { error: 'No customers to send' });
  if (rawItems.length > MAX_ITEMS) {
    return json(400, corsHeaders, { error: `Send at most ${MAX_ITEMS} customers at a time` });
  }

  const items = rawItems.map((row) => sanitizeItem(row, source));
  const results = items.map((item) => ({
    customerId: item.customerId || '',
    name: item.customerName,
    status: 'pending',
    detail: '',
  }));

  const reminderId = UUID_RE.test(String(body.reminderId || '')) ? String(body.reminderId) : null;
  const { error } = await db.from('whatsapp_outbound_jobs').insert({
    id: jobId,
    created_by: auth.userId || null,
    status: 'queued',
    source,
    record_calling: body.recordCalling === true,
    reminder_id: reminderId,
    reminder_note: body.reminderNote == null ? null : String(body.reminderNote).slice(0, 400),
    items,
    results,
  });
  if (error) {
    if (/duplicate|unique/i.test(error.message || '')) {
      return json(409, corsHeaders, { error: 'This send is already queued' });
    }
    console.error('[whatsapp-outbound-background] insert', error.message);
    return json(500, corsHeaders, { error: 'Could not queue WhatsApp send' });
  }

  try {
    await runWhatsAppOutboundJob(jobId);
    return json(200, corsHeaders, { accepted: true, jobId });
  } catch (err) {
    console.error('[whatsapp-outbound-background]', err?.message || err);
    await db
      .from('whatsapp_outbound_jobs')
      .update({
        status: 'failed',
        error: String(err?.message || 'Send failed').slice(0, 240),
        updated_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
      })
      .eq('id', jobId);
    return json(500, corsHeaders, { accepted: true, jobId, error: err?.message || 'Send failed' });
  }
};
