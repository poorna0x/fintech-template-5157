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
  return true;
}

function phoneVariants(phone) {
  const tail = String(phone || '').slice(-10);
  return [...new Set([phone, tail, `91${tail}`].filter(Boolean))];
}

async function loadInboundMessage(db, phone, waMessageId) {
  const id = String(waMessageId || '').trim();
  if (!id) return null;
  const { data, error } = await db
    .from('whatsapp_messages')
    .select('wa_message_id, phone_e164, direction, created_at')
    .eq('wa_message_id', id)
    .maybeSingle();
  if (error) {
    console.warn('[whatsapp-notification-action] message lookup failed', error.message);
    return null;
  }
  if (!data || data.direction !== 'inbound') return null;
  const rowPhone = normalizePhoneE164(data.phone_e164);
  if (!rowPhone || !phoneVariants(phone).includes(rowPhone)) return null;
  return data;
}

async function ackNotificationMessage(db, phone, waMessageId, action) {
  const { error } = await db.from('whatsapp_notification_acks').upsert(
    {
      wa_message_id: waMessageId,
      phone_e164: phone,
      acked_at: new Date().toISOString(),
      action,
    },
    { onConflict: 'wa_message_id' }
  );
  if (error) {
    console.warn('[whatsapp-notification-action] ack failed', error.message);
    return false;
  }
  return true;
}

/** True when every countable inbound after the thread watermark has been acked. */
async function threadHasNoUnreadLeft(db, phone) {
  const { data: readRow } = await db
    .from('whatsapp_inbox_read')
    .select('read_at')
    .eq('phone_e164', phone)
    .maybeSingle();
  let query = db
    .from('whatsapp_messages')
    .select('wa_message_id, body, template_name, created_at')
    .eq('direction', 'inbound')
    .in('phone_e164', phoneVariants(phone))
    .order('created_at', { ascending: false })
    .limit(80);
  if (readRow?.read_at) query = query.gt('created_at', readRow.read_at);
  const { data: rows, error } = await query;
  if (error) {
    console.warn('[whatsapp-notification-action] unread check failed', error.message);
    return false;
  }
  // A full page may hide older unreplied messages — don't mark the thread read.
  if ((rows || []).length >= 80) return false;
  const ids = [];
  for (const row of rows || []) {
    const body = String(row.body || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    if (String(row.template_name || '') === 'crm_bot_flow' || body === 'book now') continue;
    const id = String(row.wa_message_id || '').trim();
    if (!id) return false;
    ids.push(id);
  }
  if (!ids.length) return true;
  const { data: acks, error: ackErr } = await db
    .from('whatsapp_notification_acks')
    .select('wa_message_id')
    .in('wa_message_id', ids);
  if (ackErr) {
    console.warn('[whatsapp-notification-action] ack lookup failed', ackErr.message);
    return false;
  }
  const acked = new Set((acks || []).map((row) => row.wa_message_id));
  return ids.every((id) => acked.has(id));
}

async function clearHandledTray(db, phone, waMessageId, clearWholeThread) {
  try {
    await pushWhatsAppTrayClearToAdmins(db, phone, clearWholeThread ? null : waMessageId);
  } catch (err) {
    console.warn('[whatsapp-notification-action] tray clear failed', err?.message || err);
  }
}

/**
 * Ack only this notification's message. Mark the whole thread read only when
 * nothing unreplied remains, so later messages still alert.
 */
async function settleNotificationAction(db, phone, waMessageId, action) {
  const message = await loadInboundMessage(db, phone, waMessageId);
  if (!message?.wa_message_id) return { ok: false, error: 'Message not found' };
  const acked = await ackNotificationMessage(db, phone, message.wa_message_id, action);
  if (!acked) return { ok: false, error: 'Could not update this message' };
  const clearWholeThread = await threadHasNoUnreadLeft(db, phone);
  if (clearWholeThread) {
    const marked = await markThreadRead(db, phone);
    if (!marked) return { ok: false, error: 'Could not mark as read' };
  }
  await clearHandledTray(db, phone, message.wa_message_id, clearWholeThread);
  return { ok: true, clearedThread: clearWholeThread };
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

  const waMessageId = String(body.waMessageId || '').trim();

  if (action === 'read') {
    // Older APKs omit waMessageId and still mark the whole chat read.
    if (!waMessageId) {
      const ok = await markThreadRead(db, phone);
      if (!ok) return json(500, { error: 'Could not mark as read' });
      await clearHandledTray(db, phone, null, true);
      return json(200, { ok: true, action: 'read', clearedThread: true });
    }
    const settled = await settleNotificationAction(db, phone, waMessageId, 'read');
    if (!settled.ok) return json(500, { error: settled.error || 'Could not mark as read' });
    return json(200, { ok: true, action: 'read', clearedThread: settled.clearedThread });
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

  if (!waMessageId) {
    const marked = await markThreadRead(db, phone);
    if (marked) await clearHandledTray(db, phone, null, true);
    return json(200, { ok: true, action: 'reply', clearedThread: marked });
  }

  const settled = await settleNotificationAction(db, phone, waMessageId, 'reply');
  if (!settled.ok) {
    // Reply already reached the customer. Still report success so the tray can clear this one alert.
    console.warn('[whatsapp-notification-action] reply sent but ack failed', settled.error);
  }
  return json(200, { ok: true, action: 'reply', clearedThread: Boolean(settled.clearedThread) });
};
