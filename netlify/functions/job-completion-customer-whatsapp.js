/**
 * Customer completion WhatsApp after a technician finishes a job.
 * Called from notify-admins. Reads the Settings toggle with the service role.
 * Never returns copy to the technician app.
 */
const crypto = require('crypto');

const WINDOW_MS = 24 * 60 * 60 * 1000;

function parseRequirements(raw) {
  try {
    if (typeof raw === 'string') {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
    }
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') return [raw];
  } catch {
    /* ignore */
  }
  return [];
}

function flatReqs(raw) {
  return parseRequirements(raw)
    .flat()
    .filter((row) => row && typeof row === 'object');
}

function hasBillPhoto(reqs) {
  for (const row of reqs) {
    if (!Array.isArray(row.bill_photos)) continue;
    for (const photo of row.bill_photos) {
      const url =
        typeof photo === 'string'
          ? photo
          : photo && typeof photo === 'object'
            ? String(photo.url || photo.secure_url || photo.src || '')
            : '';
      if (url.trim().startsWith('http')) return true;
    }
  }
  return false;
}

function phoneE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return '';
}

function greetingName(raw) {
  const name = String(raw || '').trim();
  if (!name) return 'there';
  const digits = name.replace(/\D/g, '');
  if (digits.length >= 8 && digits.length / name.length >= 0.55) return 'there';
  return name;
}

function rupees(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return '₹0';
  return `₹${n.toLocaleString('en-IN')}`;
}

function amountDigits(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return String(Math.round(n * 100) / 100).replace(/\.0+$/, '');
}

function brandBits(brand) {
  if (brand === 'elevenro') {
    return {
      label: 'Eleven RO',
      phone: '9880693311',
      email: 'mail@elevenro.com',
      host: 'elevenro.com',
      suffix: 'ero',
    };
  }
  return {
    label: 'Hydrogen RO',
    phone: '9886944288',
    email: 'mail@hydrogenro.com',
    host: 'hydrogenro.com',
    suffix: 'hro',
  };
}

function reviewUrl(brand, token) {
  const host = brand === 'elevenro' ? 'elevenro.com' : 'hydrogenro.com';
  return `https://${host}/review/${encodeURIComponent(token)}`;
}

function newReviewToken() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function completionText({ name, brand, collected, pending, due, jobNumber, serviceType, withReview }) {
  const bits = brandBits(brand);
  const product = String(serviceType || '').toUpperCase().includes('SOFTENER')
    ? 'water softener service'
    : 'water purifier service';
  const lines = [
    `Hi ${name}, 👋`,
    `This is an update from ${bits.label} regarding your completed ${product}. ✅`,
    '',
  ];
  if (pending > 0) {
    lines.push(`💰 Amount collected today: ${rupees(collected)}`);
    lines.push(
      due
        ? `⏳ Balance pending: ${rupees(pending)} (due ${due})`
        : `⏳ Balance pending: ${rupees(pending)}`
    );
  } else {
    lines.push(`💰 Amount collected: ${rupees(collected)}`);
  }
  if (jobNumber) lines.push(`🧾 Invoice / Job: ${jobNumber}`);
  lines.push(
    '',
    `Thank you for choosing ${bits.label}.`,
    `Call:\n${bits.phone}`,
    `Email:\n${bits.email}`,
    `Website:\n${bits.host}`,
    '',
    pending > 0
      ? '💬 Reply on this chat if you need any help or if you have already paid.'
      : '💬 Reply on this chat if you need any help.'
  );
  if (withReview) lines.push('', 'Tap Review us below if you have a minute.');
  return lines.join('\n');
}

async function callWhatsApp(body) {
  const { handler } = require('./whatsapp-send');
  const result = await handler({
    httpMethod: 'POST',
    headers: { origin: 'http://localhost:8080' },
    internalTrust: true,
    body: JSON.stringify(body),
  });
  let data = {};
  try {
    data = JSON.parse(result?.body || '{}');
  } catch {
    data = {};
  }
  const ok = result.statusCode >= 200 && result.statusCode < 300 && data.success !== false && !data.error;
  return { ok, error: data.error || (!ok ? `WhatsApp HTTP ${result.statusCode}` : '') };
}

async function windowOpen(db, phone) {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data } = await db
    .from('whatsapp_messages')
    .select('created_at')
    .eq('phone_e164', phone)
    .eq('direction', 'in')
    .gte('created_at', since)
    .limit(1);
  return Array.isArray(data) && data.length > 0;
}

async function ensureReviewToken(db, job, brand) {
  const { data: existing } = await db
    .from('job_reviews')
    .select('id, token, status, expires_at')
    .eq('job_id', job.id)
    .maybeSingle();
  if (existing?.status === 'submitted') return null;
  if (existing?.token && existing.token.length >= 12 && existing.token.length <= 16) {
    const expiresAt = existing.expires_at ? new Date(existing.expires_at).getTime() : 0;
    if (expiresAt > Date.now()) return existing.token;
  }
  const token = newReviewToken();
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const technicianId = job.completed_by || job.assigned_technician_id || null;
  if (existing?.id) {
    const { data: updated } = await db
      .from('job_reviews')
      .update({
        token,
        technician_id: technicianId,
        customer_id: job.customer_id,
        brand,
        status: 'pending',
        expires_at: expiresAt,
      })
      .eq('id', existing.id)
      .select('token')
      .maybeSingle();
    return updated?.token || null;
  }
  const { data: inserted } = await db
    .from('job_reviews')
    .insert({
      token,
      job_id: job.id,
      customer_id: job.customer_id,
      technician_id: technicianId,
      brand,
      expires_at: expiresAt,
    })
    .select('token')
    .maybeSingle();
  return inserted?.token || null;
}

async function markMessageSent(db, job, reqs) {
  const sentAt = new Date().toISOString();
  const next = reqs.map((row) => ({ ...row }));
  let patched = false;
  for (let i = 0; i < next.length; i++) {
    if (next[i].message_sent !== undefined) {
      next[i] = { ...next[i], message_sent: true, message_sent_at: sentAt };
      patched = true;
      break;
    }
  }
  if (!patched) {
    for (let i = 0; i < next.length; i++) {
      next[i] = { ...next[i], message_sent: true, message_sent_at: sentAt };
      patched = true;
      break;
    }
  }
  if (!patched) next.push({ message_sent: true, message_sent_at: sentAt });
  await db.from('jobs').update({ requirements: next }).eq('id', job.id);
}

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} db
 * @param {string} jobId
 */
async function sendJobCompletionCustomerWhatsApp(db, jobId) {
  const { data: settings } = await db
    .from('whatsapp_crm_settings')
    .select(
      'enabled, allow_job_completion_whatsapp, auto_send_job_completion_whatsapp, completion_skip_dont_send, completion_include_review'
    )
    .eq('id', 1)
    .maybeSingle();
  if (
    !settings ||
    settings.enabled === false ||
    settings.allow_job_completion_whatsapp === false ||
    settings.auto_send_job_completion_whatsapp !== true
  ) {
    return { skipped: 'off' };
  }

  const { data: job, error } = await db
    .from('jobs')
    .select(
      'id, job_number, status, customer_id, service_type, service_sub_type, service_brand, actual_cost, payment_amount, requirements, completed_by, assigned_technician_id, customer:customers(id, full_name, phone)'
    )
    .eq('id', jobId)
    .maybeSingle();
  if (error || !job || String(job.status || '').toUpperCase() !== 'COMPLETED') {
    return { skipped: 'not_completed' };
  }

  const reqs = flatReqs(job.requirements);
  if (settings.completion_skip_dont_send !== false && reqs.some((row) => row.dont_send_message === true)) {
    return { skipped: 'dont_send' };
  }
  if (reqs.some((row) => row.amc_info && typeof row.amc_info === 'object')) {
    return { skipped: 'amc' };
  }
  if (!hasBillPhoto(reqs)) return { skipped: 'no_bill' };
  if (reqs.some((row) => row.message_sent === true || row.message_sent === 'true')) {
    return { skipped: 'already_sent' };
  }

  const phone = phoneE164(job.customer?.phone);
  if (!phone) return { skipped: 'no_phone' };

  const brand = String(job.service_brand || '').toLowerCase() === 'elevenro' ? 'elevenro' : 'hydrogenro';
  const pendingRow = reqs.find((row) => row.pending_payment && typeof row.pending_payment === 'object');
  const pending = pendingRow?.pending_payment;
  const pendingOpen = Boolean(pending && !pending.settled_at && Number(pending.amount_pending) > 0);
  const bill = Number(job.actual_cost) || Number(job.payment_amount) || 0;
  const collected = pendingOpen ? Math.max(0, Number(pending.paid_today) || 0) : bill;
  const pendingAmount = pendingOpen ? Math.max(0, Number(pending.amount_pending) || 0) : 0;
  const name = greetingName(job.customer?.full_name);
  const includeReview = settings.completion_include_review !== false && !reqs.some((row) => row.skip_review === true);

  let token = null;
  if (includeReview) {
    try {
      token = await ensureReviewToken(db, job, brand);
    } catch (err) {
      console.warn('[job-completion-wa] review token', err?.message || err);
    }
  }
  const url = token ? reviewUrl(brand, token) : '';
  const text = completionText({
    name,
    brand,
    collected,
    pending: pendingAmount,
    due: pendingOpen ? String(pending.promised_date || '') : '',
    jobNumber: job.job_number || '',
    serviceType: job.service_type || '',
    withReview: Boolean(url),
  });

  const open = await windowOpen(db, phone);
  let sent = null;
  if (open && url) {
    sent = await callWhatsApp({
      to: phone,
      type: 'cta_url',
      text: text.slice(0, 1024),
      url,
      displayText: 'Review us',
      customerId: job.customer_id,
      customerName: name,
      source: 'job_completion',
      jobId: job.id,
    });
  } else if (open) {
    sent = await callWhatsApp({
      to: phone,
      type: 'text',
      text,
      customerId: job.customer_id,
      customerName: name,
      source: 'job_completion',
      jobId: job.id,
    });
  }
  if (!sent?.ok) {
    const bits = brandBits(brand);
    const templateName = url
      ? `svc_job_done_letter_${bits.suffix}_v5`
      : `svc_job_done_letter_${bits.suffix}_v4`;
    sent = await callWhatsApp({
      to: phone,
      type: 'template',
      templateName,
      languageCode: 'en',
      bodyParams: [name, amountDigits(collected), job.job_number || 'your service visit'],
      ...(url ? { buttonUrlParams: [{ index: '1', text: token }] } : {}),
      customerId: job.customer_id,
      customerName: name,
      source: 'job_completion',
      jobId: job.id,
      coldFallback: true,
    });
  }
  if (!sent?.ok) {
    console.warn('[job-completion-wa] not sent', job.job_number, sent?.error || '');
    return { skipped: 'send_failed' };
  }
  try {
    await markMessageSent(db, job, reqs);
  } catch (err) {
    console.warn('[job-completion-wa] mark sent', err?.message || err);
  }
  return { sent: true };
}

module.exports = { sendJobCompletionCustomerWhatsApp };
