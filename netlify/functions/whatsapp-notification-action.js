/**
 * Admin APK WhatsApp notification actions: reply or mark as read.
 * Auth is the HMAC token minted into the inbound push. No browser Origin.
 */
const {
  getServiceSupabase,
  getWhatsAppCredentials,
  callWhatsAppApi,
  insertWhatsAppMessage,
  findCustomerIdByPhone,
  normalizePhoneE164,
} = require('./whatsapp-helper');
const { checkRateLimit } = require('./rate-limiter');
const { verifyWhatsAppNotificationActionToken } = require('./whatsapp-notification-action-token');
const { pushWhatsAppTrayClearToAdmins } = require('./admin-whatsapp-inbound-push');

const REPLY_MAX = 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;

function json(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

async function markThreadRead(db, phone) {
  const readAt = new Date().toISOString();
  const { error } = await db.from('whatsapp_inbox_read').upsert(
    { phone_e164: phone, read_at: readAt, updated_at: readAt },
    { onConflict: 'phone_e164' }
  );
  if (error) {
    console.warn('[whatsapp-notification-action] mark read failed', error.message);
    return false;
  }
  try {
    await pushWhatsAppTrayClearToAdmins(db, phone);
  } catch (err) {
    console.warn('[whatsapp-notification-action] tray clear failed', err?.message || err);
  }
  return true;
}

async function lastInboundAt(db, phone) {
  const tail = phone.slice(-10);
  const variants = [...new Set([phone, tail, `91${tail}`])];
  const { data, error } = await db
    .from('whatsapp_messages')
    .select('created_at, phone_e164')
    .eq('direction', 'inbound')
    .in('phone_e164', variants)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) {
    console.warn('[whatsapp-notification-action] inbound lookup failed', error.message);
    return null;
  }
  return data?.[0]?.created_at || null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  const rate = checkRateLimit(event, {
    maxRequests: 30,
    windowMs: 60_000,
    endpoint: 'whatsapp-notification-action',
  });
  if (!rate.allowed) {
    return json(429, { error: 'Too many notification actions. Wait a minute and try again.' });
  }

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON' });
  }

  const action = String(body.action || '').trim().toLowerCase();
  if (action !== 'reply' && action !== 'read') {
    return json(400, { error: 'action must be reply or read' });
  }

  const verified = verifyWhatsAppNotificationActionToken(body.token || body.replyToken);
  if (!verified.ok) {
    return json(403, { error: verified.error || 'Forbidden' });
  }
  const phone = normalizePhoneE164(verified.phone);
  if (!phone) return json(400, { error: 'Invalid phone' });

  const db = getServiceSupabase();
  if (!db) return json(500, { error: 'Server misconfigured' });

  if (action === 'read') {
    const ok = await markThreadRead(db, phone);
    if (!ok) return json(500, { error: 'Could not mark as read' });
    return json(200, { ok: true, action: 'read' });
  }

  const reply = String(body.reply || '').trim().slice(0, REPLY_MAX);
  if (!reply) return json(400, { error: 'Reply text required' });

  const { data: settings } = await db
    .from('whatsapp_crm_settings')
    .select('enabled, allow_freeform, allow_inbox')
    .eq('id', 1)
    .maybeSingle();
  if (settings?.enabled === false) {
    return json(403, { error: 'WhatsApp Cloud API is disabled' });
  }
  if (settings?.allow_freeform === false || settings?.allow_inbox === false) {
    return json(403, { error: 'WhatsApp inbox replies are disabled' });
  }

  const inboundAt = await lastInboundAt(db, phone);
  const inboundMs = inboundAt ? new Date(inboundAt).getTime() : NaN;
  if (!Number.isFinite(inboundMs) || Date.now() - inboundMs > WINDOW_MS) {
    return json(409, {
      error: '24h window closed. Open the chat and send an approved template.',
    });
  }

  const { accessToken, phoneNumberId } = await getWhatsAppCredentials(db);
  if (!accessToken || !phoneNumberId) {
    return json(500, { error: 'WhatsApp credentials missing' });
  }

  const result = await callWhatsAppApi(phoneNumberId, accessToken, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: phone,
    type: 'text',
    text: { preview_url: false, body: reply },
  });
  const waId = result.data?.messages?.[0]?.id || null;
  const customerId = await findCustomerIdByPhone(db, phone);
  await insertWhatsAppMessage(db, {
    wa_message_id: waId,
    direction: 'outbound',
    phone_e164: phone,
    customer_id: customerId,
    msg_type: 'text',
    body: reply,
    status: result.ok ? 'sent' : 'failed',
    error_message: result.ok ? null : result.data?.error?.message || 'send failed',
  });

  if (!result.ok) {
    return json(502, {
      error: result.data?.error?.message || 'WhatsApp send failed',
    });
  }

  await markThreadRead(db, phone);
  return json(200, { ok: true, action: 'reply' });
};
