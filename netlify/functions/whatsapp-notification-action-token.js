// HMAC token for Admin APK WhatsApp notification Reply / Mark as read.
// Bound to one phone. No session — the killed app cannot attach an admin JWT.

const crypto = require('crypto');
const { requirePushHmacSecret, verifyPushHmacHex } = require('./push-hmac-secret');

const ACTION_TTL_MS = 24 * 60 * 60 * 1000;

function digitsPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10) digits = `91${digits}`;
  return digits;
}

function makeWhatsAppNotificationActionToken(phoneE164) {
  const got = requirePushHmacSecret();
  if (!got.ok) throw new Error(got.error);
  const phone = digitsPhone(phoneE164);
  if (phone.length < 10) throw new Error('phone required');
  const exp = String(Date.now() + ACTION_TTL_MS);
  const payload = `${phone}.${exp}`;
  const sig = crypto.createHmac('sha256', got.secret).update(payload).digest('hex').slice(0, 32);
  return `${phone}.${exp}.${sig}`;
}

/**
 * @returns {{ ok: true, phone: string } | { ok: false, error: string }}
 */
function verifyWhatsAppNotificationActionToken(token) {
  const got = requirePushHmacSecret();
  if (!got.ok) return { ok: false, error: got.error };

  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3) return { ok: false, error: 'Invalid token' };

  const [phone, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!/^\d{10,15}$/.test(phone) || !Number.isFinite(exp)) {
    return { ok: false, error: 'Invalid token' };
  }
  if (Date.now() > exp) return { ok: false, error: 'This notification action expired' };

  const payload = `${phone}.${expStr}`;
  if (!verifyPushHmacHex(payload, sig, 32)) {
    return { ok: false, error: 'Invalid token' };
  }
  return { ok: true, phone };
}

module.exports = {
  ACTION_TTL_MS,
  digitsPhone,
  makeWhatsAppNotificationActionToken,
  verifyWhatsAppNotificationActionToken,
};
