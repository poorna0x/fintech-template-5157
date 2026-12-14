/**
 * Background document share: render PDF, then email and/or WhatsApp.
 * The phone can leave after the job is accepted. Failures push admins
 * with a Retry action (job JSON stays on private R2).
 */
const { renderHtmlToPdf } = require('./generate-pdf');
const { getServiceSupabase } = require('./whatsapp-helper');
const { putWhatsAppShareJob, getWhatsAppShareJob, deleteR2Object } = require('./r2-helper');
const { recordDocumentPdfAuthenticityServer } = require('./document-pdf-authenticity-record');
const { createAndSendAcceptInvite } = require('./document-accept-helper');
const { createAndSendEmailAcceptInvite } = require('./document-accept-email-helper');
const {
  signJob,
  verifyJobSig,
  notifySuccess,
  notifyFailure,
} = require('./document-share-push');

const WINDOW_ERROR_RE =
  /24\s*hour|customer care window|session|re-?engage|template|131047|131051|132018|outside|expired|business.?initiated|not.?allowed.*session/i;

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

/** Status can land before the WhatsApp id is indexed. Apply it once the index exists. */
async function catchUpWhatsAppDelivery(db, job) {
  const ids = [...new Set((job.waMessageIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!db || !ids.length) return null;
  const { data, error } = await db
    .from('whatsapp_messages')
    .select('wa_message_id, status, error_message')
    .in('wa_message_id', ids);
  if (error || !data?.length) return null;
  const { handleDocumentShareDelivery } = require('./document-share-delivery');
  const failed = data.find((row) => String(row.status || '').toLowerCase() === 'failed');
  if (failed) {
    await handleDocumentShareDelivery(db, {
      waMessageId: failed.wa_message_id,
      status: 'failed',
      errorMessage: failed.error_message,
    });
    return 'failed';
  }
  const ready = ids.every((id) => {
    const row = data.find((item) => item.wa_message_id === id);
    const status = String(row?.status || '').toLowerCase();
    return status === 'delivered' || status === 'read';
  });
  if (!ready) return null;
  const first = data.find((row) => row.wa_message_id === ids[0]);
  await handleDocumentShareDelivery(db, {
    waMessageId: ids[0],
    status: String(first?.status || 'delivered').toLowerCase(),
  });
  return 'sent';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Delivery often arrives a few seconds after Meta accepts the PDF. */
async function waitForWhatsAppSettlement(db, job) {
  const delays = [0, 2000, 2000, 3000, 4000, 5000];
  for (const delay of delays) {
    if (delay) await sleep(delay);
    const settled = await catchUpWhatsAppDelivery(db, job);
    if (settled) return settled;
  }
  return null;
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
  // Push success only after delivered/read, and failure when Meta says the
  // number has no WhatsApp. If that status already arrived, apply it now.
  if (wantWa && waMessageIds.length) {
    const { putShareWaIndex } = require('./r2-helper');
    for (const id of waMessageIds) {
      await putShareWaIndex(id, job.id);
    }
    job.pendingWhatsApp = true;
    job.waMessageIds = waMessageIds;
    await putWhatsAppShareJob(job.id, job);
    const settled = await waitForWhatsAppSettlement(db, job);
    if (settled === 'failed') return { ok: false, error: 'WhatsApp delivery failed' };
    if (settled === 'sent') return { ok: true };
    return { ok: true, pendingDelivery: true };
  }

  await deleteR2Object(`whatsapp/share-jobs/${job.id}.json`);
  await notifySuccess(db, job);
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
