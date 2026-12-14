/**
 * Background document share: render PDF, then email and/or WhatsApp.
 * The phone can leave after the job is accepted. Failures push admins
 * with a Retry action (job JSON stays on private R2).
 */
const { renderHtmlToPdf } = require('./generate-pdf');
const { getServiceSupabase } = require('./whatsapp-helper');
const { putWhatsAppShareJob, getWhatsAppShareJob, deleteR2Object } = require('./r2-helper');
const { getMessaging, getAdminFcmTokens, sendAdminMulticast } = require('./fcm-helper');
const { recordDocumentPdfAuthenticityServer } = require('./document-pdf-authenticity-record');
const { createAndSendAcceptInvite } = require('./document-accept-helper');
const { createAndSendEmailAcceptInvite } = require('./document-accept-email-helper');
const { getCashCheckSignSecret } = require('./cash-check-hmac');
const crypto = require('crypto');

const WINDOW_ERROR_RE =
  /24\s*hour|customer care window|session|re-?engage|template|131047|131051|132018|outside|expired|business.?initiated|not.?allowed.*session/i;

function signJob(jobId) {
  const secret = getCashCheckSignSecret();
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update(`document-share|${jobId}`).digest('hex');
}

function verifyJobSig(jobId, sig) {
  const expected = signJob(jobId);
  const provided = String(sig || '').trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function localRetryBase() {
  const os = require('os');
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      const family = net.family === 4 || net.family === 'IPv4';
      if (family && !net.internal && net.address) {
        return `http://${net.address}:8888`;
      }
    }
  }
  return 'http://127.0.0.1:8888';
}

function retryEndpoint() {
  const explicit = String(process.env.DOCUMENT_SHARE_RETRY_URL || '').trim();
  if (explicit) return explicit;
  const site = String(process.env.URL || process.env.DEPLOY_PRIME_URL || '').trim();
  if (site && !/localhost|127\.0\.0\.1/.test(site)) {
    return `${site.replace(/\/$/, '')}/.netlify/functions/document-share-retry`;
  }
  return `${localRetryBase()}/.netlify/functions/document-share-retry`;
}

function parseHandlerBody(result) {
  try {
    return JSON.parse(result?.body || '{}');
  } catch {
    return {};
  }
}

async function callWhatsApp(body, userId) {
  const { handler } = require('./whatsapp-send');
  const result = await handler({
    httpMethod: 'POST',
    headers: { origin: 'http://localhost:8080' },
    internalTrust: true,
    internalUserId: userId || null,
    body: JSON.stringify(body),
  });
  const data = parseHandlerBody(result);
  const ok = result.statusCode >= 200 && result.statusCode < 300 && data.success !== false && !data.error;
  const waMessageId =
    data.meta?.messages?.[0]?.id || data.messages?.[0]?.id || '';
  return {
    ok,
    error: data.error || (!ok ? `WhatsApp HTTP ${result.statusCode}` : ''),
    needsWindow: WINDOW_ERROR_RE.test(String(data.error || '')),
    waMessageId: String(waMessageId || ''),
  };
}

async function callEmail(body, userId) {
  const { handler } = require('./send-email-preview');
  const result = await handler({
    httpMethod: 'POST',
    headers: { origin: 'http://localhost:8080' },
    internalTrust: true,
    internalUserId: userId || null,
    body: JSON.stringify(body),
  });
  const data = parseHandlerBody(result);
  const ok = result.statusCode >= 200 && result.statusCode < 300 && data.ok !== false && !data.error;
  return { ok, error: data.error || (!ok ? `Email HTTP ${result.statusCode}` : '') };
}

const PDF_ASSET_ORIGIN = 'https://hydrogenro.com';

/** Puppeteer loads HTML as about:blank, so /fulllogo.webp never resolves. */
function withAbsoluteAssetUrls(html) {
  return String(html || '')
    .replace(/\bsrc="\//g, `src="${PDF_ASSET_ORIGIN}/`)
    .replace(/\bhref="\//g, `href="${PDF_ASSET_ORIGIN}/`)
    .replace(/\burl\(\//g, `url(${PDF_ASSET_ORIGIN}/`);
}

async function renderPdf(html, filename) {
  const buf = await renderHtmlToPdf(withAbsoluteAssetUrls(html), PDF_ASSET_ORIGIN, { filename });
  return Buffer.from(buf);
}

function directTemplate(brand) {
  return String(brand || '').toLowerCase() === 'elevenro'
    ? 'svc_doc_direct_ero_v1'
    : 'svc_doc_direct_hro_v1';
}

async function sendWhatsAppPdf(job, pdfBase64, userId) {
  const phones = Array.isArray(job.phones) ? job.phones : [];
  const errors = [];
  const waMessageIds = [];
  let sent = 0;
  for (const to of phones) {
    const base = {
      to,
      pdfBase64,
      filename: job.filename,
      customerId: job.customerId || null,
      source: 'documents',
    };
    let result;
    if (job.preferCold) {
      result = await callWhatsApp(
        {
          type: 'template',
          ...base,
          templateName: directTemplate(job.brand),
          languageCode: 'en',
          bodyParams: [job.customerName || 'Customer', job.documentLabel || 'document'],
          headerDocument: { pdfBase64, filename: job.filename },
        },
        userId
      );
    } else {
      result = await callWhatsApp(
        {
          type: 'document',
          caption: job.caption || '',
          ...base,
        },
        userId
      );
      if (!result.ok && result.needsWindow) {
        result = await callWhatsApp(
          {
            type: 'template',
            ...base,
            templateName: directTemplate(job.brand),
            languageCode: 'en',
            bodyParams: [job.customerName || 'Customer', job.documentLabel || 'document'],
            headerDocument: { pdfBase64, filename: job.filename },
          },
          userId
        );
      }
    }
    if (result.ok) {
      sent += 1;
      if (result.waMessageId) waMessageIds.push(result.waMessageId);
    } else errors.push(`${to}: ${result.error || 'failed'}`);
  }
  if (!phones.length) return { ok: false, error: 'No WhatsApp number', waMessageIds };
  if (sent === 0) return { ok: false, error: errors.join(' · ') || 'WhatsApp failed', waMessageIds };
  if (errors.length) return { ok: false, error: `Sent ${sent}, failed ${errors.join(' · ')}`, waMessageIds };
  return { ok: true, error: '', waMessageIds };
}

function sentLine(job) {
  const who = job.customerLabel || job.customerName || 'Customer';
  const raw = String(job.documentLabel || job.kind || 'Document').trim() || 'Document';
  const what = raw.charAt(0).toUpperCase() + raw.slice(1);
  return `${what} sent to ${who}`;
}

async function notifySuccess(db, job) {
  const title = 'Document sent';
  const body = sentLine(job);
  try {
    const messaging = await getMessaging(db);
    const tokens = await getAdminFcmTokens(db, 'document_share');
    if (!tokens.length) {
      console.warn('[document-share] no admin tokens for success push');
      return;
    }
    const sent = await sendAdminMulticast(db, messaging, {
      tokens,
      notification: { title, body },
      data: {
        type: 'document_share_sent',
        title,
        body,
        msgTitle: title,
        msgBody: body,
        jobId: job.id,
        channel: job.channel || '',
        customerName: job.customerLabel || job.customerName || '',
        documentRef: job.documentRef || '',
        tag: `doc-share-${job.id}`.slice(0, 32),
        channelId: 'job_alerts_v2',
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'job_alerts_v2',
          tag: `doc-share-${job.id}`.slice(0, 32),
        },
      },
    });
    console.info('[document-share] success push', {
      success: sent?.successCount || 0,
      failed: sent?.failureCount || 0,
    });
  } catch (err) {
    console.error('[document-share] success push failed', err?.message || err);
  }
}

async function notifyFailure(db, job, errorText) {
  const title = 'Document send failed';
  const who = job.customerLabel || job.customerName || 'Customer';
  const what = job.documentLabel || job.kind || 'document';
  const body = `${what} to ${who} failed. ${String(errorText || 'Unknown error').slice(0, 180)}`;
  const sig = signJob(job.id);
  try {
    const messaging = await getMessaging(db);
    const tokens = await getAdminFcmTokens(db, 'document_share');
    if (!tokens.length) {
      console.warn('[document-share] no admin tokens for failure push');
      return;
    }
    const sent = await sendAdminMulticast(db, messaging, {
      tokens,
      data: {
        type: 'document_share_failed',
        title,
        body,
        msgTitle: title,
        msgBody: body,
        jobId: job.id,
        sig,
        replyUrl: retryEndpoint(),
        channel: job.channel || '',
        customerName: who,
        documentRef: job.documentRef || '',
        tag: `doc-share-${job.id}`.slice(0, 32),
      },
      android: { priority: 'high' },
    });
    console.info('[document-share] failure push', {
      success: sent?.successCount || 0,
      failed: sent?.failureCount || 0,
    });
  } catch (err) {
    console.error('[document-share] failure push failed', err?.message || err);
  }
}

async function runDocumentShare(job) {
  const db = getServiceSupabase();
  const userId = job.sentByUserId || null;
  const failures = [];
  const channel = job.channel;
  const wantEmail = channel === 'email' || channel === 'both';
  const wantWa = channel === 'whatsapp' || channel === 'both';

  let pdfBase64 = '';
  let previewBase64 = '';
  let waMessageIds = [];
  try {
    const pdfBuf = await renderPdf(job.pdfHtml, job.filename);
    pdfBase64 = pdfBuf.toString('base64');
    if (db && job.verifyCode) {
      await recordDocumentPdfAuthenticityServer(db, {
        docType: job.kind,
        sourceKey: job.documentRef || job.filename,
        verifyCode: job.verifyCode,
        pdfBuffer: pdfBuf,
        filename: job.filename,
        customerId: job.customerId,
        documentRef: job.documentRef,
        createdBy: userId,
      }).catch((err) => console.warn('[document-share] fingerprint', err?.message || err));
    }
    if (job.requireAccept && job.previewHtml) {
      const previewBuf = await renderPdf(job.previewHtml, `PREVIEW_${job.filename}`);
      previewBase64 = previewBuf.toString('base64');
    }
  } catch (err) {
    const error = err?.message || 'PDF generation failed';
    await notifyFailure(db, job, error);
    return { ok: false, error };
  }

  if (wantEmail) {
    if (job.requireAccept) {
      const emails = Array.isArray(job.emails) ? job.emails : [];
      const emailErrors = [];
      for (const to of emails) {
        const invite = await createAndSendEmailAcceptInvite({
          to,
          brand: job.brand,
          docType: job.kind,
          documentLabel: job.documentLabel,
          documentRef: job.documentRef,
          sourceKey: job.documentRef,
          customerId: job.customerId,
          customerName: job.customerName,
          filename: job.filename,
          verifyCode: job.verifyCode,
          previewVerifyCode: job.previewVerifyCode,
          originalPdfBase64: pdfBase64,
          previewPdfBase64: previewBase64,
          createdBy: userId,
        });
        if (!invite?.ok) emailErrors.push(`${to}: ${invite?.error || 'failed'}`);
      }
      if (!emails.length) emailErrors.push('No email address');
      if (emailErrors.length) failures.push(`Email: ${emailErrors.join(' · ')}`);
    } else if (job.email) {
      const sent = await callEmail(
        {
          purpose: 'admin_composer',
          documentBrand: job.brand,
          to: job.email.to,
          subject: job.email.subject,
          html: job.email.html,
          text: job.email.text,
          templateType: job.email.templateType,
          customerId: job.customerId || undefined,
          attachments: [
            {
              filename: job.filename,
              contentType: 'application/pdf',
              content: pdfBase64,
            },
          ],
        },
        userId
      );
      if (!sent.ok) failures.push(`Email: ${sent.error || 'failed'}`);
    } else {
      failures.push('Email: missing message');
    }
  }

  if (wantWa) {
    if (job.requireAccept) {
      const phones = Array.isArray(job.phones) ? job.phones : [];
      const waErrors = [];
      for (const to of phones) {
        const invite = await createAndSendAcceptInvite({
          to,
          phoneE164: to,
          brand: job.brand,
          docType: job.kind,
          documentLabel: job.documentLabel,
          documentRef: job.documentRef,
          sourceKey: job.documentRef,
          customerId: job.customerId,
          customerName: job.customerName,
          filename: job.filename,
          verifyCode: job.verifyCode,
          previewVerifyCode: job.previewVerifyCode,
          originalPdfBase64: pdfBase64,
          previewPdfBase64: previewBase64,
          preferColdTemplate: Boolean(job.preferCold),
          createdBy: userId,
        });
        if (!invite?.ok) waErrors.push(`${to}: ${invite?.error || 'failed'}`);
      }
      if (!phones.length) waErrors.push('No WhatsApp number');
      if (waErrors.length) failures.push(`WhatsApp: ${waErrors.join(' · ')}`);
    } else {
      const sent = await sendWhatsAppPdf(job, pdfBase64, userId);
      if (!sent.ok) failures.push(`WhatsApp: ${sent.error}`);
      else waMessageIds = sent.waMessageIds || [];
    }
  }

  if (failures.length) {
    const error = failures.join(' | ');
    job.lastError = error;
    await putWhatsAppShareJob(job.id, job);
    await notifyFailure(db, job, error);
    return { ok: false, error };
  }

  // WhatsApp's API says "accepted" before it knows the number has WhatsApp.
  // Hold the success push until the delivery webhook says sent, or fail it
  // when Meta reports the number is not on WhatsApp.
  if (wantWa && waMessageIds.length) {
    const { putShareWaIndex } = require('./r2-helper');
    for (const id of waMessageIds) {
      await putShareWaIndex(id, job.id);
    }
    job.pendingWhatsApp = true;
    job.waMessageIds = waMessageIds;
    await putWhatsAppShareJob(job.id, job);
    return { ok: true, pendingDelivery: true };
  }

  await deleteR2Object(`whatsapp/share-jobs/${job.id}.json`);
  if (!job.retry) await notifySuccess(db, job);
  return { ok: true };
}

async function loadShareJob(jobId) {
  return getWhatsAppShareJob(jobId);
}

module.exports = {
  signJob,
  verifyJobSig,
  runDocumentShare,
  loadShareJob,
  putWhatsAppShareJob,
  notifyFailure,
  notifySuccess,
};
