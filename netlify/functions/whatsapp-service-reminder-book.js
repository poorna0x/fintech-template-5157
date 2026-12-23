/**
 * Water-filter service reminder: Book now → next-day job.
 * Only runs after we sent that reminder to the same WhatsApp number.
 */
const {
  normalizePhoneE164,
  callWhatsAppApi,
  insertWhatsAppMessage,
  findCustomerIdByPhone,
} = require('./whatsapp-helper');
const { findCustomerByPhoneDigits } = require('./customer-phone-lookup');
const { loadBookingLeaveDateSet } = require('./booking-leave-dates');

const CUSTOMER_SELECT =
  'id,customer_id,full_name,phone,alternate_phone,address,location,visible_address,brand,model,service_type';
const JOB_DESCRIPTION = 'Water filter service booked from WhatsApp';
const REMINDER_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const OPEN_JOB_STATUSES = ['PENDING', 'ASSIGNED', 'EN_ROUTE', 'IN_PROGRESS', 'RESCHEDULED', 'FOLLOW_UP'];

function normalizeLabel(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function extractInteractiveReply(msg) {
  if (String(msg?.type) === 'interactive') {
    const reply = msg.interactive?.button_reply || msg.interactive?.list_reply;
    if (reply) {
      return {
        id: String(reply.id || '').trim(),
        title: String(reply.title || reply.id || '').trim(),
      };
    }
  }
  if (String(msg?.type) === 'button') {
    return {
      id: String(msg.button?.payload || msg.button?.text || '').trim(),
      title: String(msg.button?.text || msg.button?.payload || '').trim(),
    };
  }
  return null;
}

function isBookNowReply(reply) {
  if (!reply) return false;
  const id = normalizeLabel(reply.id);
  const title = normalizeLabel(reply.title);
  if (id.startsWith('preview_book_') || id.startsWith('svc_wf_book_')) return true;
  return title === 'book now' || id === 'book now';
}

function isServiceReminderBody(body) {
  const text = String(body || '').toLowerCase();
  if (!text.includes('book now')) return false;
  return (
    text.includes('water filter service') ||
    text.includes('last ro service') ||
    text.includes('since your last')
  );
}

function istDateIso(date = new Date()) {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function addDaysIso(dateIso, days) {
  const [y, m, d] = String(dateIso).split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d + days);
  return new Date(utc).toISOString().slice(0, 10);
}

function formatVisitDate(dateIso) {
  const [y, m, d] = String(dateIso).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 6, 0, 0));
  return dt.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

function generateJobNumber() {
  const year = new Date().getFullYear();
  const timestamp = Date.now().toString().slice(-6);
  return `RO-${year}-${timestamp}`;
}

function phone10(phoneE164) {
  return String(phoneE164 || '').replace(/\D/g, '').slice(-10);
}

function buildServiceAddress(customer) {
  const a = customer?.address && typeof customer.address === 'object' ? customer.address : {};
  return {
    street: a.street || customer?.visible_address || '',
    area: a.area || customer?.visible_address || '',
    city: a.city || 'Bangalore',
    state: a.state || 'Karnataka',
    pincode: a.pincode || '',
    landmark: a.landmark || '',
  };
}

function buildServiceLocation(customer) {
  const loc = customer?.location && typeof customer.location === 'object' ? customer.location : {};
  if (loc.latitude != null && loc.longitude != null) {
    return {
      latitude: Number(loc.latitude),
      longitude: Number(loc.longitude),
      formattedAddress: loc.formattedAddress || customer?.visible_address || '',
      googleLocation: loc.googleLocation || null,
    };
  }
  return {
    latitude: 0,
    longitude: 0,
    formattedAddress: customer?.visible_address || '',
    googleLocation: null,
  };
}

async function sendText({ db, accessToken, phoneNumberId, to, text, customerId }) {
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: false, body: String(text || '').slice(0, 4096) },
  };
  const result = await callWhatsAppApi(phoneNumberId, accessToken, payload);
  const waId = result.data?.messages?.[0]?.id || null;
  await insertWhatsAppMessage(db, {
    wa_message_id: waId,
    direction: 'outbound',
    phone_e164: to,
    customer_id: customerId || null,
    msg_type: 'text',
    body: String(text || '').slice(0, 500),
    status: result.ok ? 'sent' : 'failed',
    error_message: result.data?.error?.message || null,
  });
  return { ok: result.ok };
}

async function recentReminderSent(db, phone) {
  const since = new Date(Date.now() - REMINDER_LOOKBACK_MS).toISOString();
  const { data, error } = await db
    .from('whatsapp_messages')
    .select('body,created_at')
    .eq('phone_e164', phone)
    .eq('direction', 'outbound')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(12);
  if (error) {
    console.warn('[whatsapp-service-reminder-book] reminder lookup failed', error.message);
    return false;
  }
  return (data || []).some((row) => isServiceReminderBody(row.body));
}

async function loadCustomer(db, phone) {
  const id = await findCustomerIdByPhone(db, phone);
  if (id) {
    const { data } = await db.from('customers').select(CUSTOMER_SELECT).eq('id', id).maybeSingle();
    if (data?.id) return data;
  }
  const row = await findCustomerByPhoneDigits(db, phone10(phone), CUSTOMER_SELECT);
  if (!row?.id) return null;
  const { data } = await db.from('customers').select(CUSTOMER_SELECT).eq('id', row.id).maybeSingle();
  return data || null;
}

async function ensureCustomer(db, phone, profileName) {
  const existing = await loadCustomer(db, phone);
  if (existing?.id) return existing;

  const name = String(profileName || '').trim().slice(0, 80) || 'Customer';
  const { data, error } = await db.rpc('create_customer_for_booking', {
    p_row: {
      full_name: name,
      phone: phone10(phone),
      email: '',
      address: {},
      location: {},
      service_type: 'RO',
      brand: 'Not specified',
      model: 'Not specified',
      status: 'ACTIVE',
      preferred_language: 'ENGLISH',
    },
  });
  if (error) {
    if (/already exists/i.test(error.message || '')) return loadCustomer(db, phone);
    console.error('[whatsapp-service-reminder-book] customer create failed', error.message);
    return null;
  }
  const created = Array.isArray(data) ? data[0] : data;
  if (created?.id) {
    const { data: full } = await db
      .from('customers')
      .select(CUSTOMER_SELECT)
      .eq('id', created.id)
      .maybeSingle();
    return full || created;
  }
  return loadCustomer(db, phone);
}

async function nextVisitDate(db) {
  const leave = await loadBookingLeaveDateSet(db);
  let day = addDaysIso(istDateIso(), 1);
  for (let i = 0; i < 14; i += 1) {
    if (!leave.has(day)) return day;
    day = addDaysIso(day, 1);
  }
  return addDaysIso(istDateIso(), 1);
}

async function findExistingReminderJob(db, customerId, dateIso) {
  const { data } = await db
    .from('jobs')
    .select('id,job_number,scheduled_date,status,description')
    .eq('customer_id', customerId)
    .eq('scheduled_date', dateIso)
    .in('description', [JOB_DESCRIPTION, 'Booked from WhatsApp'])
    .in('status', OPEN_JOB_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data || null;
}

async function createReminderJob(db, { phone, customer, dateIso }) {
  const existing = await findExistingReminderJob(db, customer.id, dateIso);
  if (existing?.job_number) return { ok: true, job: existing, reused: true };

  const jobNumber = generateJobNumber();
  const row = {
    job_number: jobNumber,
    customer_id: customer.id,
    service_type: customer.service_type || 'RO',
    service_sub_type: 'Service',
    brand: customer.brand || 'Not specified',
    model: customer.model || 'Not specified',
    scheduled_date: dateIso,
    scheduled_time_slot: 'MORNING',
    estimated_duration: 120,
    service_address: buildServiceAddress(customer),
    service_location: buildServiceLocation(customer),
    description: JOB_DESCRIPTION,
    requirements: [
      {
        lead_source: 'WhatsApp',
        booking_channel: 'whatsapp_service_reminder',
        service_site: 'primary',
      },
    ],
    estimated_cost: 0,
    payment_status: 'PENDING',
    before_photos: [],
  };

  const { data, error } = await db.rpc('create_job_for_booking', {
    p_phone: phone10(customer.phone) || phone10(phone),
    p_row: row,
  });
  if (error) {
    console.error('[whatsapp-service-reminder-book] job create failed', error.message);
    return { ok: false, error: error.message };
  }
  const job = Array.isArray(data) ? data[0] : data;
  const jobId = job?.id || null;
  if (jobId) {
    try {
      await db.from('jobs').update({ lead_source: 'WhatsApp' }).eq('id', jobId);
    } catch (err) {
      console.warn('[whatsapp-service-reminder-book] lead_source patch skipped', err?.message || err);
    }
  }

  const savedNumber = job?.job_number || jobNumber;
  const { data: saved } = await db
    .from('jobs')
    .select('id,job_number,customer_id,status,scheduled_date,scheduled_time_slot,description')
    .eq('job_number', savedNumber)
    .maybeSingle();
  if (!saved?.id || saved.customer_id !== customer.id || saved.status !== 'PENDING') {
    console.error('[whatsapp-service-reminder-book] job missing after create', savedNumber);
    return { ok: false, error: 'job_not_saved' };
  }
  return { ok: true, job: saved, reused: false };
}

async function notifyAdmins(db, customer, phone, job, dateIso) {
  try {
    const { sendBookingAdminNotification, pushBookingToAdmins } = require('./booking-notify');
    const details = {
      customerName: customer.full_name || 'Customer',
      phone: phone10(phone),
      serviceType: customer.service_type || 'RO',
      serviceSubType: 'Service',
      scheduledDate: dateIso,
      scheduledTimeSlot: 'MORNING',
      jobNumber: job.job_number,
      source: 'whatsapp',
      brandSource: 'hydrogenro',
    };
    await pushBookingToAdmins(db, details);
    await sendBookingAdminNotification(details);
  } catch (err) {
    console.warn('[whatsapp-service-reminder-book] admin notify skipped', err?.message || err);
  }
}

/**
 * @returns {Promise<{ handled: boolean, jobNumber?: string }>}
 */
async function handleServiceReminderBookNow(ctx) {
  const { db, accessToken, phoneNumberId, msg, profileName } = ctx || {};
  if (!db || !accessToken || !phoneNumberId || !msg) return { handled: false };

  const reply = extractInteractiveReply(msg);
  if (!isBookNowReply(reply)) return { handled: false };

  const phone = normalizePhoneE164(msg.from);
  if (!phone) return { handled: false };

  const invited = await recentReminderSent(db, phone);
  if (!invited) return { handled: false };

  const customer = await ensureCustomer(db, phone, profileName);
  if (!customer?.id) {
    await sendText({
      db,
      accessToken,
      phoneNumberId,
      to: phone,
      text: 'We could not book the water filter service just now. Please call us and we will book it for you.',
    });
    return { handled: true };
  }

  const dateIso = await nextVisitDate(db);
  const created = await createReminderJob(db, { phone, customer, dateIso });
  if (!created.ok) {
    await sendText({
      db,
      accessToken,
      phoneNumberId,
      to: phone,
      customerId: customer.id,
      text: 'Booking did not go through. Our team will finish it for you.',
    });
    return { handled: true };
  }

  const jobNumber = created.job?.job_number;
  const visit = formatVisitDate(created.job?.scheduled_date || dateIso);
  const needsAddress = !String(customer.visible_address || '').trim();
  const lines = [
    `✅ Your water filter service is booked for ${visit}.`,
    jobNumber ? `Job number: ${jobNumber}` : null,
    needsAddress ? 'Please share your address or Google Maps location on this chat.' : null,
  ].filter(Boolean);

  await sendText({
    db,
    accessToken,
    phoneNumberId,
    to: phone,
    customerId: customer.id,
    text: lines.join('\n'),
  });

  if (!created.reused) {
    await notifyAdmins(db, customer, phone, created.job || { job_number: jobNumber }, dateIso);
  }

  return { handled: true, jobNumber };
}

module.exports = {
  handleServiceReminderBookNow,
  isBookNowReply,
  isServiceReminderBody,
  extractInteractiveReply,
  JOB_DESCRIPTION,
};
