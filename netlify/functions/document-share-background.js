/**
 * Accepts a document share and keeps sending after the phone leaves.
 * Netlify treats *-background as async (202 immediately, work continues).
 */
const crypto = require('crypto');
const { authorizeStaffAmcEmailRequest } = require('./admin-auth-guard');
const { getCorsHeaders } = require('./cors-helper');
const { putWhatsAppShareJob, runDocumentShare } = require('./document-share-run');

const MAX_HTML = 3 * 1024 * 1024;

function json(status, body) {
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    const cors = getCorsHeaders(event.headers?.origin || event.headers?.Origin);
    return { statusCode: 204, headers: cors, body: '' };
  }
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const auth = await authorizeStaffAmcEmailRequest(event);
  if (!auth.ok) return json(401, { error: auth.error || 'Unauthorized' });

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON' });
  }

  const channel = String(body.channel || '').trim();
  if (channel !== 'email' && channel !== 'whatsapp' && channel !== 'both') {
    return json(400, { error: 'channel must be email, whatsapp, or both' });
  }
  const kind = String(body.kind || 'service_bill').slice(0, 40);
  if (auth.role === 'technician' && kind !== 'amc') {
    return json(403, { error: 'Technicians can only send AMC documents' });
  }
  const pdfHtml = String(body.pdfHtml || '');
  if (!pdfHtml.trim()) return json(400, { error: 'Missing PDF HTML' });
  if (Buffer.byteLength(pdfHtml, 'utf8') > MAX_HTML) return json(413, { error: 'PDF HTML too large' });
  if (body.previewHtml && Buffer.byteLength(String(body.previewHtml), 'utf8') > MAX_HTML) {
    return json(413, { error: 'Preview HTML too large' });
  }

  const job = {
    id: crypto.randomUUID(),
    channel,
    kind,
    brand: String(body.brand || 'hydrogenro').slice(0, 20),
    filename: String(body.filename || 'document.pdf').slice(0, 180),
    pdfHtml,
    previewHtml: body.previewHtml ? String(body.previewHtml) : '',
    requireAccept: Boolean(body.requireAccept),
    verifyCode: String(body.verifyCode || '').slice(0, 8),
    previewVerifyCode: String(body.previewVerifyCode || '').slice(0, 8),
    emails: Array.isArray(body.emails) ? body.emails.map(String).slice(0, 8) : [],
    phones: Array.isArray(body.phones) ? body.phones.map(String).slice(0, 4) : [],
    caption: String(body.caption || '').slice(0, 1024),
    preferCold: Boolean(body.preferCold),
    customerId: body.customerId || null,
    customerName: String(body.customerName || '').slice(0, 120),
    customerLabel: String(body.customerLabel || body.customerName || '').slice(0, 160),
    documentRef: String(body.documentRef || '').slice(0, 80),
    documentLabel: String(body.documentLabel || '').slice(0, 80),
    email: body.email && typeof body.email === 'object' ? body.email : null,
    sentByUserId: auth.userId || null,
    createdAt: new Date().toISOString(),
  };

  const stored = await putWhatsAppShareJob(job.id, job);
  if (!stored) {
    return json(500, { error: 'Could not store the send. Try again.' });
  }

  try {
    const result = await runDocumentShare(job);
    return json(result.ok ? 200 : 502, { accepted: true, jobId: job.id, ...result });
  } catch (err) {
    console.error('[document-share-background]', err?.message || err);
    return json(500, { accepted: true, jobId: job.id, ok: false, error: err?.message || 'Send failed' });
  }
};
