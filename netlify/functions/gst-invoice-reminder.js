// Scheduled: 9:00 AM IST on the 1st and the 8th (03:30 UTC — see netlify.toml).
// If any GST tax invoice was issued last calendar month, remind admins to pay
// GST before the 10th. No push when last month had zero invoices.

const { createClient } = require('@supabase/supabase-js');
const { getMessaging, getAdminFcmTokens, sendAdminMulticast } = require('./fcm-helper');
const { assertScheduledInvoke } = require('./schedule-guard');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const REMINDER_DAYS = new Set([1, 8]);

function istParts(now = Date.now()) {
  const ist = new Date(now + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
  };
}

function previousMonthWindow(now = Date.now()) {
  const today = istParts(now);
  const year = today.month === 1 ? today.year - 1 : today.year;
  const month = today.month === 1 ? 12 : today.month - 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  const label = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return {
    start: `${year}-${mm}-01`,
    end: `${year}-${mm}-${String(last).padStart(2, '0')}`,
    label,
    day: today.day,
  };
}

function rupees(n) {
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

exports.handler = async (event) => {
  const cron = assertScheduledInvoke(event);
  if (!cron.ok) {
    return { statusCode: cron.statusCode, body: cron.body };
  }

  const window = previousMonthWindow();
  if (!REMINDER_DAYS.has(window.day)) {
    return {
      statusCode: 200,
      body: JSON.stringify({ sent: 0, reason: 'not_reminder_day', day: window.day }),
    };
  }

  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) {
    console.error('[gst-invoice-reminder] missing Supabase env');
    return { statusCode: 500, body: 'Server misconfigured' };
  }

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: rows, error, count } = await db
    .from('tax_invoices')
    .select('total_tax', { count: 'exact' })
    .gte('invoice_date', window.start)
    .lte('invoice_date', window.end)
    .limit(2000);

  if (error) {
    console.error('[gst-invoice-reminder] tax_invoices query failed', error.message);
    return { statusCode: 500, body: 'Query failed' };
  }

  const invoiceCount = count ?? (rows || []).length;
  if (invoiceCount <= 0) {
    console.log(`[gst-invoice-reminder] no GST invoices in ${window.label}`);
    return {
      statusCode: 200,
      body: JSON.stringify({ sent: 0, reason: 'none', month: window.label }),
    };
  }

  const tokens = await getAdminFcmTokens(db, 'gst_payment');
  if (tokens.length === 0) {
    return {
      statusCode: 200,
      body: JSON.stringify({
        sent: 0,
        reason: 'no_tokens',
        month: window.label,
        invoices: invoiceCount,
      }),
    };
  }

  const listed = rows || [];
  const truncated = invoiceCount > listed.length;
  let tax = 0;
  for (const row of listed) {
    const n = Number(row.total_tax);
    if (Number.isFinite(n) && n > 0) tax += n;
  }

  const noun = invoiceCount === 1 ? 'invoice' : 'invoices';
  const title = 'GST bill was issued last month';
  const taxBit = !truncated && tax > 0 ? ` · GST ${rupees(tax)}` : '';
  const body = `${window.label} · ${invoiceCount} ${noun}${taxBit}. Pay GST before the 10th.`;

  let messaging;
  try {
    messaging = await getMessaging(db);
  } catch (err) {
    console.error('[gst-invoice-reminder] FCM init failed', err?.message || err);
    return { statusCode: 500, body: 'FCM init failed' };
  }

  const res = await sendAdminMulticast(db, messaging, {
    tokens,
    notification: { title, body },
    data: {
      type: 'gst_payment',
      title,
      body,
      month: window.start.slice(0, 7),
    },
    android: {
      priority: 'high',
      notification: {
        channelId: 'job_alerts_v2',
        defaultSound: true,
        color: '#0369A1',
        tag: `gst-payment-${window.start.slice(0, 7)}`,
      },
    },
  });

  console.log(
    `[gst-invoice-reminder] ${window.label}: ${invoiceCount} invoice(s) → ${res.successCount} phone(s)`
  );
  return {
    statusCode: 200,
    body: JSON.stringify({
      sent: res.successCount,
      month: window.label,
      invoices: invoiceCount,
      tax: Math.round(tax),
    }),
  };
};

module.exports.previousMonthWindow = previousMonthWindow;
module.exports.REMINDER_DAYS = REMINDER_DAYS;
