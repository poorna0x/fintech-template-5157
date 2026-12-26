/**
 * Server-side Calling WhatsApp send. Used by the background job so a closed
 * app cannot cancel Meta delivery or call-history recording.
 */
const whatsappSend = require('./whatsapp-send');
const { getServiceSupabase } = require('./whatsapp-helper');

const SEND_GAP_MS = 1100;
const MAX_ITEMS = 400;

function digitsOnly(raw) {
  return String(raw || '').replace(/\D/g, '');
}

function phoneKeys(raw) {
  const digits = digitsOnly(raw);
  if (digits.length < 10) return [];
  const last10 = digits.slice(-10);
  return [...new Set([digits, last10, `91${last10}`])];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanTemplateName(name) {
  const value = String(name || '').trim();
  if (!/^[a-z0-9_]{3,80}$/i.test(value)) return '';
  return value;
}

async function lastInboundAt(db, phone) {
  const keys = phoneKeys(phone);
  if (!db || keys.length === 0) return null;
  const { data } = await db
    .from('whatsapp_messages')
    .select('created_at')
    .in('phone_e164', keys)
    .eq('direction', 'inbound')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.created_at || null;
}

function windowClosed(lastInbound) {
  if (!lastInbound) return true;
  const at = new Date(lastInbound).getTime();
  if (!Number.isFinite(at)) return true;
  return Date.now() - at >= 24 * 60 * 60 * 1000;
}

async function invokeSend(userId, payload) {
  const result = await whatsappSend.handler({
    httpMethod: 'POST',
    headers: {
      origin: 'https://hydrogenro.com',
      authorization: 'Bearer internal',
    },
    body: JSON.stringify(payload),
    internalTrust: true,
    internalUserId: userId || null,
  });
  let data = {};
  try {
    data = JSON.parse(result?.body || '{}');
  } catch {
    data = {};
  }
  return {
    ok: Boolean(result && result.statusCode >= 200 && result.statusCode < 300),
    status: result?.statusCode || 500,
    data,
    error: String(data.error || data.meta?.error?.message || '').trim(),
  };
}

function windowError(message) {
  return /24\s*h|re-engagement|window|template/i.test(String(message || ''));
}

async function sendTemplate(userId, item, cold) {
  return invokeSend(userId, {
    to: item.phone,
    type: 'template',
    templateName: cold.name,
    languageCode: cold.languageCode || 'en',
    bodyParams: Array.isArray(cold.bodyParams) ? cold.bodyParams : [],
    customerId: item.customerId || undefined,
    customerName: item.customerName || undefined,
    source: item.source || 'calling',
    ...(item.seedPendingAction ? { seedPendingAction: item.seedPendingAction } : {}),
  });
}

async function sendCallingItem(userId, item) {
  const phone = digitsOnly(item.phone);
  const message = String(item.message || '').trim();
  if (phone.length < 10) return { ok: false, skipped: true, error: 'No phone' };
  if (!message) return { ok: false, skipped: true, error: 'Empty message' };

  const db = getServiceSupabase();
  const closed = windowClosed(await lastInboundAt(db, phone));
  const template = String(item.template || '').trim();
  const coldName = cleanTemplateName(item.coldTemplate?.name);
  const cold = coldName
    ? {
        name: coldName,
        languageCode: String(item.coldTemplate?.languageCode || 'en').slice(0, 12),
        bodyParams: Array.isArray(item.coldTemplate?.bodyParams)
          ? item.coldTemplate.bodyParams.map((p) => String(p ?? '').slice(0, 200)).slice(0, 8)
          : [],
      }
    : null;

  if (template === 'water_filter' && !closed) {
    const bookNow = await invokeSend(userId, {
      to: phone,
      type: 'interactive',
      text: message,
      buttonId: 'svc_wf_book',
      buttonTitle: 'Book now',
      customerId: item.customerId || undefined,
      customerName: item.customerName || undefined,
      source: item.source || 'calling',
    });
    if (bookNow.ok) return { ok: true, via: 'api', usedTemplate: false };
    return { ok: false, error: bookNow.error || 'WhatsApp API send failed' };
  }

  if (closed && item.needsOpenWindow) {
    return {
      ok: false,
      error: '24h window closed — this message type has no matching cold template.',
    };
  }

  if (!closed) {
    const text = await invokeSend(userId, {
      to: phone,
      type: 'text',
      text: message,
      customerId: item.customerId || undefined,
      customerName: item.customerName || undefined,
      source: item.source || 'calling',
      ...(item.seedPendingAction ? { seedPendingAction: item.seedPendingAction } : {}),
    });
    if (text.ok) return { ok: true, via: 'api', usedTemplate: false };
    if (!windowError(text.error) || !cold) {
      return { ok: false, error: text.error || 'WhatsApp API send failed' };
    }
  }

  if (!cold) {
    return { ok: false, error: '24h window closed — no cold template.' };
  }
  const tpl = await sendTemplate(userId, { ...item, phone }, cold);
  if (tpl.ok) return { ok: true, via: 'api', usedTemplate: true };
  return {
    ok: false,
    error: tpl.error || `Template "${cold.name}" could not send`,
  };
}

async function recordCallingHistory(db, item) {
  if (!db || !item.customerId) return;
  const { error } = await db.from('call_history').insert({
    customer_id: item.customerId,
    contact_type: 'WHATSAPP',
    phone_number: digitsOnly(item.phone).slice(-15),
    message_sent: String(item.message || '').slice(0, 4000),
    status: 'COMPLETED',
  });
  if (error) console.warn('[whatsapp-outbound] call history', error.message);
}

async function markReminderWaiting(db, reminderId, note) {
  if (!db || !reminderId) return;
  const updates = {
    service_status: 'waiting',
    last_contacted_at: new Date().toISOString(),
  };
  if (note != null) updates.status_note = note;
  const { error } = await db.from('reminders').update(updates).eq('id', reminderId);
  if (error) console.warn('[whatsapp-outbound] reminder', error.message);
}

async function loadJob(db, jobId) {
  const { data, error } = await db
    .from('whatsapp_outbound_jobs')
    .select(
      'id, created_by, status, source, record_calling, reminder_id, reminder_note, pause_requested, stop_requested, current_index, items, results, sent_count, failed_count, skipped_count, updated_at'
    )
    .eq('id', jobId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function saveJob(db, jobId, patch) {
  const { error } = await db
    .from('whatsapp_outbound_jobs')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', jobId);
  if (error) console.warn('[whatsapp-outbound] job update', error.message);
}

async function runWhatsAppOutboundJob(jobId) {
  const db = getServiceSupabase();
  if (!db) throw new Error('Server misconfigured');
  const job = await loadJob(db, jobId);
  if (!job) throw new Error('Job not found');
  if (job.status === 'done' || job.status === 'cancelled' || job.status === 'failed') return job;
  if (job.status === 'running') {
    const age = Date.now() - new Date(job.updated_at || 0).getTime();
    if (Number.isFinite(age) && age >= 0 && age < 60000) return job;
  }

  const items = Array.isArray(job.items) ? job.items.slice(0, MAX_ITEMS) : [];
  const results = Array.isArray(job.results) ? job.results.slice() : [];
  let sent = Number(job.sent_count || 0);
  let failed = Number(job.failed_count || 0);
  let skipped = Number(job.skipped_count || 0);
  let index = Math.max(0, Number(job.current_index || 0));

  await saveJob(db, jobId, { status: 'running' });

  while (index < items.length) {
    const latest = await loadJob(db, jobId);
    if (!latest) break;
    if (latest.stop_requested) {
      await saveJob(db, jobId, {
        status: 'cancelled',
        current_index: index,
        results,
        sent_count: sent,
        failed_count: failed,
        skipped_count: skipped,
        finished_at: new Date().toISOString(),
      });
      return;
    }
    if (latest.pause_requested) {
      await saveJob(db, jobId, {
        status: 'paused',
        current_index: index,
        results,
        sent_count: sent,
        failed_count: failed,
        skipped_count: skipped,
      });
      return;
    }
    if (latest.status === 'paused') {
      await saveJob(db, jobId, { status: 'running' });
    }

    const item = items[index] || {};
    const resultRow = {
      customerId: String(item.customerId || ''),
      name: String(item.customerName || 'Customer').slice(0, 120),
      status: 'pending',
      detail: '',
    };
    try {
      const sentResult = await sendCallingItem(job.created_by, item);
      if (!sentResult.ok) {
        resultRow.status = sentResult.skipped ? 'skipped' : 'failed';
        resultRow.detail = String(sentResult.error || 'Send failed').slice(0, 240);
        if (sentResult.skipped) skipped += 1;
        else failed += 1;
      } else {
        if (job.record_calling) await recordCallingHistory(db, item);
        resultRow.status = 'sent';
        resultRow.detail = sentResult.usedTemplate ? 'API template' : 'WhatsApp API';
        sent += 1;
      }
    } catch (err) {
      resultRow.status = 'failed';
      resultRow.detail = String(err?.message || 'Send failed').slice(0, 240);
      failed += 1;
    }
    results[index] = resultRow;
    index += 1;
    await saveJob(db, jobId, {
      status: 'running',
      current_index: index,
      results,
      sent_count: sent,
      failed_count: failed,
      skipped_count: skipped,
    });
    if (index < items.length) await sleep(SEND_GAP_MS);
  }

  if (sent > 0 && job.reminder_id) {
    await markReminderWaiting(db, job.reminder_id, job.reminder_note);
  }

  await saveJob(db, jobId, {
    status: 'done',
    current_index: index,
    results,
    sent_count: sent,
    failed_count: failed,
    skipped_count: skipped,
    finished_at: new Date().toISOString(),
  });
}

module.exports = {
  MAX_ITEMS,
  runWhatsAppOutboundJob,
  cleanTemplateName,
};
