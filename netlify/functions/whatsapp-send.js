/**
 * WhatsApp Cloud API — send text / PDF (document) / template.
 * Auth: admin JWT (CRM) OR local WHATSAPP_POC_SECRET for /whatsapp-test.
 * Credentials: env or app_secrets via whatsapp-helper.
 * Persists outbound rows to whatsapp_messages (long retention; manual timeline delete).
 * Media previews on private Cloudflare R2 (r2: keys).
 */
const { getCorsHeaders, shouldRejectMissingOrigin, isLocalDev } = require('./cors-helper');
const { authorizeAdminRequest, authorizeStaffRequest } = require('./admin-auth-guard');
const { checkRateLimit } = require('./rate-limiter');
const { technicianCanMessageCustomer } = require('./staff-access');
const {
  digitsOnly,
  normalizePhoneE164,
  getServiceSupabase,
  getWhatsAppCredentials,
  callWhatsAppApi,
  insertWhatsAppMessage,
  findCustomerIdByPhone,
  uploadOutboundPdfToWhatsAppMedia,
  uploadOutboundFileToWhatsAppMedia,
  normalizeOutboundImageForWhatsApp,
  uploadOutboundMediaToCloudinary,
  pdfBase64ToBuffer,
  fileBase64ToBuffer,
} = require('./whatsapp-helper');
const {
  stampAwaitingMediaIfAsking,
  stampPayQrAwaitingMedia,
} = require('./whatsapp-unsolicited-media');
const {
  resolveWaTemplateName,
} = require('./whatsapp-template-resolve');
const { sendTemplateWithColdFallbacks } = require('./whatsapp-cold-fallback');
const { compressChromiumPdfForStorage } = require('./ilovepdf-compress-helper');
const { seedAdminPendingAction } = require('./whatsapp-booking-bot');

const MAX_OUTBOUND_BYTES = 4.5 * 1024 * 1024;

async function shrinkPdfBeforeStore(buf, filename) {
  try {
    return await compressChromiumPdfForStorage(buf, filename);
  } catch (err) {
    console.warn('[whatsapp-send] pdf compress skipped', err?.message || err);
    return buf;
  }
}

function isImageMime(mime) {
  return /^image\/(jpeg|jpg|png|webp)$/i.test(String(mime || ''));
}

/** Meta Cloud API document MIME types (official list). */
const WHATSAPP_DOCUMENT_MIME_BY_EXT = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const WHATSAPP_DOCUMENT_MIMES = new Set(Object.values(WHATSAPP_DOCUMENT_MIME_BY_EXT));

function fileExt(filename) {
  const base = String(filename || '')
    .trim()
    .split(/[/\\]/)
    .pop();
  if (!base) return '';
  const i = base.lastIndexOf('.');
  if (i <= 0 || i === base.length - 1) return '';
  return base.slice(i + 1).toLowerCase();
}

function isPdfMime(mime, filename) {
  const m = String(mime || '').toLowerCase();
  return m === 'application/pdf' || fileExt(filename) === 'pdf';
}

function resolveWhatsAppDocumentMime(mimeHint, filename) {
  const hint = String(mimeHint || '')
    .trim()
    .toLowerCase();
  if (hint && WHATSAPP_DOCUMENT_MIMES.has(hint)) return hint;
  const ext = fileExt(filename);
  if (ext && WHATSAPP_DOCUMENT_MIME_BY_EXT[ext]) return WHATSAPP_DOCUMENT_MIME_BY_EXT[ext];
  return hint || 'application/octet-stream';
}

/** Inbox-storable media ref: https (Cloudinary) or r2:key (private R2). */
function isPersistableMediaUrl(link) {
  const raw = String(link || '').trim();
  if (!raw) return false;
  if (/^https:\/\//i.test(raw)) return true;
  if (raw.startsWith('r2:') && raw.includes('whatsapp/')) return true;
  if (raw.startsWith('whatsapp/inbound/') || raw.startsWith('whatsapp/outbound/')) return true;
  return false;
}

function persistMediaUrl(link, mediaId) {
  if (isPersistableMediaUrl(link)) return String(link).trim();
  if (mediaId) return `whatsapp-media:${mediaId}`;
  return null;
}

const WA_SEND_SETTINGS_COLUMNS =
  'enabled, allow_cold_templates, allow_pdf_send, allow_freeform, allow_booking_bot, allow_inbox, allow_calling, allow_service_reminder, allow_pending_payment, allow_documents, allow_composer, allow_tech_assigned, allow_tech_unassigned, allow_job_completion_whatsapp, allow_job_assign_whatsapp';
let waSendSettingsCache = null;
let waSendSettingsCacheAt = 0;
const WA_SEND_SETTINGS_TTL_MS = 20_000;

async function loadWhatsAppSendSettings(db) {
  const now = Date.now();
  if (waSendSettingsCacheAt && now - waSendSettingsCacheAt < WA_SEND_SETTINGS_TTL_MS) {
    return waSendSettingsCache;
  }
  const { data } = await db
    .from('whatsapp_crm_settings')
    .select(WA_SEND_SETTINGS_COLUMNS)
    .eq('id', 1)
    .maybeSingle();
  waSendSettingsCache = data || null;
  waSendSettingsCacheAt = now;
  return waSendSettingsCache;
}

/** Inbox preview text when caption is empty. */
function inboxBodyForOutboundMedia(caption, filename, kind) {
  const cap = String(caption || '').trim();
  if (cap) return cap;
  const name = String(filename || '').trim();
  if (name) return name;
  if (kind === 'image') return 'Photo';
  return 'Document';
}

function brandLabelFromTemplateName(name) {
  if (/_ero(?:_|$)/i.test(name) || /_ero_v\d+/i.test(name)) return 'Eleven RO';
  return 'Hydrogen RO';
}

function fillTemplateSlots(template, params) {
  return String(template).replace(/\{\{(\d+)\}\}/g, (_m, n) => {
    const idx = Math.max(0, Number(n) - 1);
    return params[idx] ?? '';
  });
}

/** Customer-facing inbox body for Meta templates (same wording as WhatsApp). */
function inboxBodyForTemplate(templateName, bodyParams, opts = {}) {
  const name = String(templateName || '').trim();
  const params = Array.isArray(bodyParams) ? bodyParams.map((p) => String(p ?? '').trim()) : [];
  const payCode = String(opts.payCode || '').trim();
  const msgType = String(opts.msgType || 'template');
  const filename = String(opts.filename || '').trim();
  const brand = brandLabelFromTemplateName(name);

  if (/^svc_payment_received_letter_(ero|hro)_v2$/i.test(name)) {
    return fillTemplateSlots(
      [
        'Hi {{1}},',
        '',
        `Thank you. ${brand} has received your payment of INR {{2}} for your water purifier service.`,
        '',
        'This payment is recorded on your service account. Reply on this chat if you need a receipt or any help with this visit.',
      ].join('\n'),
      params
    );
  }
  if (/^svc_payment_received_letter_(ero|hro)_v1$/i.test(name)) {
    return fillTemplateSlots(
      [
        'Hi {{1}}, 👋',
        `This is an update from ${brand} regarding your payment.`,
        '',
        'We have received your payment of INR {{2}}. Thank you. ✅',
        '',
        '💬 Reply on this chat if you need any help.',
      ].join('\n'),
      params
    );
  }
  if (/^svc_payment_received$/i.test(name)) {
    return fillTemplateSlots(
      'Hi {{1}}, we have received payment of INR {{2}} for your service. Reply on this chat for any questions.',
      params
    );
  }

  if (/balance_due/i.test(name)) {
    const [customer, amount, due, invoice] = params;
    const lines = [];
    if (msgType === 'image' || /_img_/i.test(name)) {
      lines.push(filename ? `UPI QR · ${filename}` : 'UPI QR');
    }
    lines.push(`Hi ${customer || 'there'},`);
    lines.push(
      `This is an update from ${brand} regarding your pending payment for water purifier service.`
    );
    lines.push('');
    if (amount) lines.push(`Amount pending: INR ${amount.replace(/[^\d.]/g, '') || amount}`);
    if (due) lines.push(`Due date: ${due}`);
    if (invoice) lines.push(`Invoice / Job: ${invoice}`);
    lines.push('');
    lines.push(payCode ? `Pay now: /p/${payCode}` : 'Tap Pay now below or reply on this chat if you have already paid.');
    return lines.join('\n');
  }

  if ((msgType === 'image' || msgType === 'document') && opts.preservedBody) {
    return String(opts.preservedBody);
  }

  // Prefer plain params only as last resort — UI expands known svc_ bodies on read.
  if (params.length) return `${name}: ${params.join(' · ')}`;
  return name || 'Template';
}

function json(statusCode, headers, payload) {
  return { statusCode, headers, body: JSON.stringify(payload) };
}

/** Client-safe Meta error — never return raw Graph API bodies. */
function clientWhatsAppError(result) {
  const msg =
    result?.data?.error?.message ||
    result?.data?.error?.error_user_msg ||
    'WhatsApp API error';
  return String(msg).slice(0, 280);
}

function slimWhatsAppSuccessMeta(data) {
  if (!data || typeof data !== 'object') return undefined;
  const messages = Array.isArray(data.messages)
    ? data.messages.map((m) => ({ id: m?.id })).filter((m) => m.id)
    : undefined;
  const contacts = Array.isArray(data.contacts)
    ? data.contacts.map((c) => ({ wa_id: c?.wa_id })).filter((c) => c.wa_id)
    : undefined;
  const out = {};
  if (messages?.length) out.messages = messages;
  if (contacts?.length) out.contacts = contacts;
  return Object.keys(out).length ? out : undefined;
}

function isLocalPocAuthorized(body) {
  // Never honor POC secret on Netlify production/preview — admin JWT only.
  if (!isLocalDev()) return false;
  const pocSecret = (process.env.WHATSAPP_POC_SECRET || '').trim();
  if (!pocSecret) return false;
  return String(body.pocSecret || '').trim() === pocSecret;
}

exports.handler = async (event) => {
  const corsHeaders = getCorsHeaders(event.headers.origin || event.headers.Origin);
  const headers = { ...corsHeaders, 'Content-Type': 'application/json' };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return json(405, headers, { error: 'Method not allowed' });
  }
  if (shouldRejectMissingOrigin(event)) {
    return json(403, headers, { error: 'Forbidden' });
  }

  let body = {};
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, headers, { error: 'Invalid JSON' });
  }

  const pocOk = isLocalPocAuthorized(body);
  let auth = { ok: false, userId: null, role: null };
  if (event.internalTrust === true) {
    auth = {
      ok: true,
      userId: event.internalUserId || null,
      role: 'admin',
      via: 'internal',
    };
  } else if (pocOk) {
    auth = { ok: true, userId: null, via: 'poc_secret', role: 'admin' };
  } else {
    // Staff first — technicians fail authorizeAdminRequest with "Forbidden".
    const staff = await authorizeStaffRequest(event);
    if (staff.ok && staff.role === 'technician') {
      const source = String(body.source || body.sendSource || '')
        .trim()
        .toLowerCase();
      const sendType = String(body.type || '').trim().toLowerCase();
      const completionJobId = String(body.jobId || body.job_id || '').trim();
      let completionAutoOn = false;
      if (source === 'job_completion' && completionJobId) {
        const settingsDb = getServiceSupabase();
        if (settingsDb) {
          const { data: wa } = await settingsDb
            .from('whatsapp_crm_settings')
            .select('enabled, allow_job_completion_whatsapp, auto_send_job_completion_whatsapp')
            .eq('id', 1)
            .maybeSingle();
          completionAutoOn = Boolean(
            wa &&
              wa.enabled !== false &&
              wa.allow_job_completion_whatsapp !== false &&
              wa.auto_send_job_completion_whatsapp === true
          );
        }
      }
      const completionSend =
        completionAutoOn &&
        ['text', 'template', 'image', 'cta_url', 'interactive', 'interactive_cta'].includes(sendType);
      if (source === 'job_completion' && !completionSend) {
        return json(403, headers, {
          error: 'Completion WhatsApp auto-send is off in Settings → WhatsApp',
        });
      }
      if (source !== 'documents' && source !== 'pending_payment' && !completionSend) {
        return json(403, headers, {
          error: 'Technicians can only send AMC PDFs and pay QR on WhatsApp',
        });
      }
      if (source === 'documents' && sendType !== 'document' && sendType !== 'template') {
        return json(403, headers, {
          error: 'Technicians can only send AMC PDFs on WhatsApp',
        });
      }
      if (source === 'pending_payment' && sendType !== 'template' && sendType !== 'image') {
        return json(403, headers, {
          error: 'Technicians can only send pay QR on WhatsApp',
        });
      }
      auth = {
        ok: true,
        userId: staff.userId,
        role: 'technician',
        via: staff.via || 'session',
      };
    } else if (staff.ok) {
      auth = {
        ok: true,
        userId: staff.userId,
        role: staff.role || 'admin',
        via: staff.via || 'session',
      };
    } else {
      const admin = await authorizeAdminRequest(event);
      if (!admin.ok) {
        return json(401, headers, {
          error: 'Sign in as a technician or admin to send WhatsApp',
        });
      }
      auth = {
        ok: true,
        userId: admin.userId,
        role: 'admin',
        via: admin.via || 'session',
      };
    }
  }

  const rateLimit = checkRateLimit(event, {
    maxRequests: auth.role === 'technician' ? 20 : 60,
    windowMs: 60_000,
    endpoint: `whatsapp-send:${auth.role || 'staff'}:${auth.userId || 'anon'}`,
  });
  if (!rateLimit.allowed) {
    return json(429, headers, {
      error: 'Too many WhatsApp sends. Wait a minute and try again.',
    });
  }

  const db = getServiceSupabase();
  const settingsPromise = db ? loadWhatsAppSendSettings(db) : Promise.resolve(null);
  const [{ accessToken, phoneNumberId }, waSettings] = await Promise.all([
    getWhatsAppCredentials(db),
    settingsPromise,
  ]);
  if (!accessToken || !phoneNumberId) {
    return json(500, headers, {
      error:
        'Server misconfigured: set WHATSAPP_ACCESS_TOKEN + PHONE_NUMBER_ID (or app_secrets)',
    });
  }

  // CRM settings kill-switch / feature flags (singleton row)
  if (db) {
    if (waSettings) {
      if (waSettings.enabled === false) {
        return json(403, headers, {
          code: 'WHATSAPP_FEATURE_DISABLED',
          feature: 'enabled',
          error: 'WhatsApp Cloud API is disabled in Settings → WhatsApp settings',
        });
      }

      const source = String(body.source || body.sendSource || '')
        .trim()
        .toLowerCase();
      const sourceKeyMap = {
        inbox: 'allow_inbox',
        calling: 'allow_calling',
        service_reminder: 'allow_service_reminder',
        pending_payment: 'allow_pending_payment',
        documents: 'allow_documents',
        composer: 'allow_composer',
        tech_assigned: 'allow_tech_assigned',
        tech_unassigned: 'allow_tech_unassigned',
        job_completion: 'allow_job_completion_whatsapp',
        job_assign_tech: 'allow_job_assign_whatsapp',
        booking_bot: 'allow_booking_bot',
        online_booking: 'allow_online_booking_whatsapp',
      };
      const sourceKey = sourceKeyMap[source];
      if (sourceKey && waSettings[sourceKey] === false) {
        const labels = {
          allow_inbox: 'WhatsApp inbox',
          allow_calling: 'Calling',
          allow_service_reminder: 'Service reminders',
          allow_pending_payment: 'Pending payments',
          allow_documents: 'Document / PDF share',
          allow_composer: 'Customer composer',
          allow_tech_assigned: 'Technician assigned → customer',
          allow_tech_unassigned: 'Technician unassigned → customer',
          allow_job_completion_whatsapp: 'Job completion → customer',
          allow_job_assign_whatsapp: 'Job assign → technician',
          allow_booking_bot: 'Booking bot',
          allow_online_booking_whatsapp: 'Online booking confirmation',
        };
        return json(403, headers, {
          code: 'WHATSAPP_FEATURE_DISABLED',
          feature: source,
          error: `${labels[sourceKey] || source} WhatsApp sends are disabled in Settings → WhatsApp`,
        });
      }

      const sendType = String(body.type || 'text').trim().toLowerCase();
      const headerDocPayload =
        body.headerDocument && typeof body.headerDocument === 'object' ? body.headerDocument : null;
      const isDocumentColdTemplate =
        sendType === 'template' &&
        (headerDocPayload?.pdfBase64 ||
          headerDocPayload?.fileBase64 ||
          headerDocPayload?.mediaId ||
          headerDocPayload?.link ||
          body.headerPdfBase64 ||
          body.pdfBase64);
      const coldBlocked = waSettings.allow_cold_templates === false;
      const documentsAllowed = waSettings.allow_documents !== false;
      const composerAllowed = waSettings.allow_composer !== false;
      const docShareAllowed =
        (source === 'documents' && documentsAllowed) ||
        (source === 'composer' && composerAllowed);
      if (sendType === 'template' && coldBlocked) {
        // Cold PDF for quotations/bills uses DOCUMENT-header template — treat as document/composer share.
        if (!(isDocumentColdTemplate && docShareAllowed)) {
          return json(403, headers, {
            code: 'WHATSAPP_FEATURE_DISABLED',
            feature: 'cold_templates',
            error: 'Cold templates are disabled in WhatsApp settings',
          });
        }
      }
      if (
        (sendType === 'document' || sendType === 'pdf' || sendType === 'image') &&
        waSettings.allow_pdf_send === false
      ) {
        return json(403, headers, {
          code: 'WHATSAPP_FEATURE_DISABLED',
          feature: 'pdf_send',
          error: 'Media / document send is disabled in WhatsApp settings',
        });
      }
      if (
        (sendType === 'text' || sendType === 'cta_url' || sendType === 'interactive') &&
        waSettings.allow_freeform === false
      ) {
        return json(403, headers, {
          code: 'WHATSAPP_FEATURE_DISABLED',
          feature: 'freeform',
          error: 'Free-form text is disabled in WhatsApp settings',
        });
      }
    }
  }

  const to = normalizePhoneE164(body.to || body.phone);
  if (!to || to.length < 10) {
    return json(400, headers, { error: 'Phone required (E.164 digits, e.g. 9198XXXXXXXX)' });
  }

  if (auth.role === 'technician' && db && auth.userId) {
    let customerId = String(body.customerId || body.customer_id || '').trim() || null;
    if (!customerId) {
      customerId = await findCustomerIdByPhone(db, to);
    }
    if (!customerId) {
      return json(403, headers, {
        error: 'Technicians can only message CRM customers on their jobs',
      });
    }
    const jobId = String(body.jobId || body.job_id || '').trim() || null;
    const allowed = await technicianCanMessageCustomer(db, auth.userId, customerId, jobId);
    if (!allowed) {
      return json(403, headers, {
        error: 'Forbidden: customer is not on your assigned jobs',
      });
    }
  }

  const type = String(body.type || 'text').trim().toLowerCase();
  let payload;
  /** @type {{ templateName: string, languageCode: string, bodyParams: string[], headerComponents: object[], enableFallback: boolean } | null} */
  let templateSendOpts = null;
  let persist = {
    direction: 'outbound',
    phone_e164: to,
    msg_type: type === 'pdf' ? 'document' : type,
    body: null,
    media_url: null,
    media_mime: null,
    filename: null,
    template_name: null,
    sent_by_user_id: auth.userId || null,
  };

  if (type === 'text') {
    const text = String(body.text || body.message || '').trim();
    if (!text) {
      return json(400, headers, { error: 'text required' });
    }
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body: text },
    };
    // Keep customer-facing text clean; stamp ask-marker only on DB row for webhook allow-list.
    persist.body = stampAwaitingMediaIfAsking(text);
    persist.msg_type = 'text';
  } else if (type === 'cta_url' || type === 'interactive_cta') {
    const text = String(body.text || body.message || body.bodyText || '').trim();
    const displayText = String(body.displayText || body.buttonText || 'Pay now').trim().slice(0, 20) || 'Pay now';
    const ctaUrl = String(body.url || body.ctaUrl || body.link || '').trim();
    if (!text) {
      return json(400, headers, { error: 'text required for CTA message' });
    }
    if (!ctaUrl || !/^https:\/\//i.test(ctaUrl)) {
      return json(400, headers, { error: 'https url required for CTA Pay now button' });
    }
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'cta_url',
        body: { text: text.slice(0, 1024) },
        action: {
          name: 'cta_url',
          parameters: {
            display_text: displayText,
            url: ctaUrl,
          },
        },
      },
    };
    persist.msg_type = 'interactive';
    persist.body = `${text}\n\n[Pay now → ${ctaUrl}]`;
  } else if (type === 'interactive') {
    const text = String(body.text || body.message || '').trim();
    const buttonTitle = String(body.buttonTitle || 'Book now').trim().slice(0, 20) || 'Book now';
    const buttonId = String(body.buttonId || 'svc_wf_book').trim().slice(0, 256) || 'svc_wf_book';
    if (!text) {
      return json(400, headers, { error: 'text required for Book now message' });
    }
    if (buttonTitle.toLowerCase() !== 'book now') {
      return json(400, headers, { error: 'Only the Book now reply button is allowed' });
    }
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: text.slice(0, 1024) },
        action: {
          buttons: [{ type: 'reply', reply: { id: buttonId, title: buttonTitle } }],
        },
      },
    };
    persist.msg_type = 'interactive';
    persist.body = `${text}\n\n[Book now]`;
  } else if (type === 'document' || type === 'pdf' || type === 'image') {
    let link = String(body.link || body.pdfUrl || body.url || body.mediaUrl || '').trim();
    let mediaId = String(body.mediaId || body.documentId || body.imageId || '').trim();
    const caption = String(body.caption || '').trim();
    const mimeHint = String(body.mimeType || body.mime || '').trim();
    let filename =
      String(body.filename || (type === 'image' ? 'image.jpg' : 'document.pdf')).trim() ||
      (type === 'image' ? 'image.jpg' : 'document.pdf');

    const fileB64 = body.fileBase64 || body.pdfBase64 || body.imageBase64 || '';
    let buf = null;
    if (!mediaId && !link && fileB64) {
      buf = fileBase64ToBuffer(fileB64) || pdfBase64ToBuffer(fileB64);
      if (!buf || buf.length < 32) {
        return json(400, headers, { error: 'Invalid file base64' });
      }
      const looksPdf =
        mimeHint === 'application/pdf' ||
        /\.pdf$/i.test(filename) ||
        buf.slice(0, 5).toString('latin1') === '%PDF-';
      if (looksPdf && !isImageMime(mimeHint)) {
        buf = await shrinkPdfBeforeStore(buf, filename);
      }
      if (buf.length > MAX_OUTBOUND_BYTES) {
        return json(413, headers, { error: 'File too large (max ~4.5MB for WhatsApp send)' });
      }

      const wantImage =
        type === 'image' || isImageMime(mimeHint) || /\.(jpe?g|png|webp)$/i.test(filename);
      let mime = wantImage
        ? mimeHint && isImageMime(mimeHint)
          ? mimeHint
          : /\.png$/i.test(filename)
            ? 'image/png'
            : /\.webp$/i.test(filename)
              ? 'image/webp'
              : 'image/jpeg'
        : resolveWhatsAppDocumentMime(mimeHint, filename);

      // Meta only accepts JPEG/PNG for image messages (WebP → 131053 Media upload error)
      if (wantImage) {
        const normalized = await normalizeOutboundImageForWhatsApp(buf, mime, filename);
        buf = normalized.buffer;
        mime = normalized.mime;
        filename = normalized.filename;
      }

      // Meta media id for delivery
      const uploaded = wantImage
        ? await uploadOutboundFileToWhatsAppMedia(
            phoneNumberId,
            accessToken,
            buf,
            filename,
            mime
          )
        : mime === 'application/pdf'
          ? await uploadOutboundPdfToWhatsAppMedia(phoneNumberId, accessToken, buf, filename)
          : await uploadOutboundFileToWhatsAppMedia(
              phoneNumberId,
              accessToken,
              buf,
              filename,
              mime
            );

      if (!uploaded?.id) {
        return json(502, headers, {
          error: 'Could not upload file to WhatsApp media API',
        });
      }
      mediaId = uploaded.id;
      filename = uploaded.filename || filename;

      // Best-effort Cloudinary copy so inbox can show/open the file (Meta media ids expire)
      const preview = await uploadOutboundMediaToCloudinary(buf, mime, filename);
      if (preview?.url) {
        link = preview.url;
      }
    }

    if (!mediaId && (!link || !/^https:\/\//i.test(link))) {
      return json(400, headers, {
        error: 'Public https URL, mediaId, or fileBase64 / pdfBase64 required',
      });
    }

    const sendAsImage =
      type === 'image' ||
      isImageMime(mimeHint) ||
      (filename && /\.(jpe?g|png|webp)$/i.test(filename) && !isPdfMime(mimeHint, filename));

    if (sendAsImage) {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: {
          ...(mediaId ? { id: mediaId } : { link }),
          ...(caption ? { caption } : {}),
        },
      };
      persist.msg_type = 'image';
      // After normalize, outbound images are jpeg/png only (webp converted server-side)
      persist.media_mime = /\.png$/i.test(filename)
        ? 'image/png'
        : 'image/jpeg';
    } else {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'document',
        document: {
          ...(mediaId ? { id: mediaId } : { link }),
          filename,
          ...(caption ? { caption } : {}),
        },
      };
      persist.msg_type = 'document';
      persist.media_mime = resolveWhatsAppDocumentMime(mimeHint, filename);
    }
    // Prefer R2 / Cloudinary preview URL for CRM; fall back to opaque Meta media ref
    persist.media_url = persistMediaUrl(link, mediaId);
    persist.filename = filename;
    persist.body = stampAwaitingMediaIfAsking(
      inboxBodyForOutboundMedia(caption, filename, sendAsImage ? 'image' : 'document')
    );
  } else if (type === 'template') {
    const templateName = resolveWaTemplateName(String(body.templateName || '').trim());
    if (!templateName) {
      return json(400, headers, { error: 'templateName required' });
    }
    if (templateName === 'hello_world') {
      return json(400, headers, {
        error:
          'hello_world only works on Meta public test numbers — create your own approved template',
      });
    }
    const languageCode = String(body.languageCode || 'en').trim() || 'en';
    const bodyParams = Array.isArray(body.bodyParams) ? body.bodyParams : [];
    const buttonUrlParams = Array.isArray(body.buttonUrlParams)
      ? body.buttonUrlParams
          .map((b) => {
            if (b == null) return null;
            if (typeof b === 'string') return { index: '1', text: b };
            const text = String(b.text ?? '').trim();
            if (!text) return null;
            return { index: String(b.index ?? '1'), text };
          })
          .filter(Boolean)
      : [];
    const components = [];
    let templateHeaderComponents = [];

    // DOCUMENT-header templates (cold PDF): upload pdfBase64 → media id, attach as header
    const headerDoc = body.headerDocument && typeof body.headerDocument === 'object' ? body.headerDocument : null;
    const headerPdfB64 = headerDoc
      ? headerDoc.pdfBase64 || headerDoc.fileBase64 || body.pdfBase64 || ''
      : body.headerPdfBase64 || '';
    // IMAGE-header templates (e.g. pending payment + QR): imageBase64 / link / mediaId
    const headerImg = body.headerImage && typeof body.headerImage === 'object' ? body.headerImage : null;
    const headerImgB64 = headerImg
      ? headerImg.imageBase64 || headerImg.fileBase64 || body.imageBase64 || ''
      : body.headerImageBase64 || '';

    if (headerPdfB64 || headerDoc?.mediaId || headerDoc?.link) {
      let mediaId = String(headerDoc?.mediaId || '').trim();
      let link = String(headerDoc?.link || headerDoc?.url || '').trim();
      let filename =
        String(headerDoc?.filename || body.filename || 'document.pdf').trim() || 'document.pdf';

      if (!mediaId && headerPdfB64) {
        let buf = fileBase64ToBuffer(headerPdfB64) || pdfBase64ToBuffer(headerPdfB64);
        if (!buf || buf.length < 32) {
          return json(400, headers, { error: 'Invalid header PDF base64' });
        }
        buf = await shrinkPdfBeforeStore(buf, filename);
        if (buf.length > MAX_OUTBOUND_BYTES) {
          return json(413, headers, { error: 'File too large (max ~4.5MB for WhatsApp send)' });
        }
        const uploaded = await uploadOutboundPdfToWhatsAppMedia(
          phoneNumberId,
          accessToken,
          buf,
          filename
        );
        if (!uploaded?.id) {
          return json(502, headers, { error: 'Could not upload PDF for template header' });
        }
        mediaId = uploaded.id;
        filename = uploaded.filename || filename;
        const preview = await uploadOutboundMediaToCloudinary(buf, 'application/pdf', filename);
        if (preview?.url) link = preview.url;
      }

      if (!mediaId && (!link || !/^https:\/\//i.test(link))) {
        return json(400, headers, {
          error: 'headerDocument needs mediaId, https link, or pdfBase64',
        });
      }

      components.push({
        type: 'header',
        parameters: [
          {
            type: 'document',
            document: {
              ...(mediaId ? { id: mediaId } : { link }),
              filename,
            },
          },
        ],
      });
      templateHeaderComponents = [...components];
      // Persist as document-like so inbox renders PDF thumbnail + download
      persist.msg_type = 'document';
      persist.media_mime = 'application/pdf';
      persist.filename = filename;
      persist.media_url = persistMediaUrl(link, mediaId);
    } else if (headerImgB64 || headerImg?.mediaId || headerImg?.link || headerImg?.mediaUrl) {
      let mediaId = String(headerImg?.mediaId || '').trim();
      let link = String(headerImg?.link || headerImg?.url || headerImg?.mediaUrl || '').trim();
      let filename =
        String(headerImg?.filename || body.filename || 'image.jpg').trim() || 'image.jpg';
      let mime = String(headerImg?.mimeType || headerImg?.mime || 'image/jpeg').trim() || 'image/jpeg';

      if (!mediaId && headerImgB64) {
        let buf = fileBase64ToBuffer(headerImgB64) || pdfBase64ToBuffer(headerImgB64);
        if (!buf || buf.length < 32) {
          return json(400, headers, { error: 'Invalid header image base64' });
        }
        if (buf.length > MAX_OUTBOUND_BYTES) {
          return json(413, headers, { error: 'File too large (max ~4.5MB for WhatsApp send)' });
        }
        const normalized = await normalizeOutboundImageForWhatsApp(buf, mime, filename);
        buf = normalized.buffer;
        mime = normalized.mime;
        filename = normalized.filename;
        const uploaded = await uploadOutboundFileToWhatsAppMedia(
          phoneNumberId,
          accessToken,
          buf,
          filename,
          mime
        );
        if (!uploaded?.id) {
          return json(502, headers, { error: 'Could not upload image for template header' });
        }
        mediaId = uploaded.id;
        filename = uploaded.filename || filename;
        mime = uploaded.mime || mime;
        const preview = await uploadOutboundMediaToCloudinary(buf, mime, filename);
        if (preview?.url) link = preview.url;
      }

      if (!mediaId && (!link || !/^https:\/\//i.test(link))) {
        return json(400, headers, {
          error: 'headerImage needs mediaId, https link, or imageBase64',
        });
      }

      components.push({
        type: 'header',
        parameters: [
          {
            type: 'image',
            image: {
              ...(mediaId ? { id: mediaId } : { link }),
            },
          },
        ],
      });
      templateHeaderComponents = [...components];
      persist.msg_type = 'image';
      persist.media_mime = mime;
      persist.filename = filename;
      persist.media_url = persistMediaUrl(link, mediaId);
    }

    if (bodyParams.length) {
      components.push({
        type: 'body',
        parameters: bodyParams.map((p) => ({
          type: 'text',
          text: String(p ?? ''),
        })),
      });
    }
    templateSendOpts = {
      templateName,
      languageCode,
      bodyParams,
      headerComponents: templateHeaderComponents,
      buttonUrlParams,
      enableFallback: body.coldFallback !== false,
    };
    if (!persist.msg_type || persist.msg_type === 'template') {
      persist.msg_type = 'template';
    }
    persist.template_name = templateName;
    if (persist.media_url && persist.filename && templateHeaderComponents.length) {
      const tplNote =
        bodyParams.length > 0 ? bodyParams.map(String).join(' · ') : templateName;
      persist.body = inboxBodyForOutboundMedia(
        tplNote,
        persist.filename,
        persist.msg_type === 'image' ? 'image' : 'document'
      );
    } else {
      persist.body =
        bodyParams.length > 0
          ? `${templateName}: ${bodyParams.map(String).join(' · ')}`
          : templateName;
    }
  } else {
    return json(400, headers, { error: 'type must be text, cta_url, document, image, or template' });
  }

  const customerIdRaw =
    (typeof body.customerId === 'string' && body.customerId.trim()) ||
    (typeof body.customer_id === 'string' && body.customer_id.trim()) ||
    '';
  if (customerIdRaw) {
    persist.customer_id = customerIdRaw;
  } else {
    persist.customer_id = await findCustomerIdByPhone(db, to);
  }

  try {
    let result;
    if (templateSendOpts) {
      const sendResult = await sendTemplateWithColdFallbacks({
        phoneNumberId,
        accessToken,
        to,
        ...templateSendOpts,
      });
      result = sendResult.result;
      if (sendResult.ok) {
        persist.template_name = sendResult.templateName;
        if (
          sendResult.usedFallback &&
          templateSendOpts.headerComponents?.length &&
          !sendResult.headerComponents?.length
        ) {
          persist.msg_type = 'template';
          persist.media_url = null;
          persist.media_mime = null;
          persist.filename = null;
        }
        const payCode = Array.isArray(sendResult.buttonUrlParams)
          ? String(sendResult.buttonUrlParams[0]?.text || sendResult.buttonUrlParams[0] || '').trim()
          : Array.isArray(buttonUrlParams)
            ? String(buttonUrlParams[0]?.text || buttonUrlParams[0] || '').trim()
            : '';
        persist.body = inboxBodyForTemplate(sendResult.templateName, sendResult.bodyParams, {
          msgType: persist.msg_type,
          filename: persist.filename,
          payCode,
          preservedBody: persist.body,
        });
        if (sendResult.usedFallback && sendResult.primaryTemplate) {
          console.warn(
            '[whatsapp-send] cold template fallback',
            sendResult.primaryTemplate,
            '→',
            sendResult.templateName
          );
        }
      }
      if (!sendResult.ok) {
        const errMsg = clientWhatsAppError(result);
        console.error('[whatsapp-send] Meta error', result.status, JSON.stringify(result.data));
        await insertWhatsAppMessage(db, {
          ...persist,
          status: 'failed',
          error_message: errMsg,
        });
        return json(result.status >= 400 && result.status < 600 ? result.status : 502, headers, {
          success: false,
          error: errMsg,
        });
      }
    } else {
      result = await callWhatsAppApi(phoneNumberId, accessToken, payload);
      if (!result.ok) {
        const errMsg = clientWhatsAppError(result);
        console.error('[whatsapp-send] Meta error', result.status, JSON.stringify(result.data));
        await insertWhatsAppMessage(db, {
          ...persist,
          status: 'failed',
          error_message: errMsg,
        });
        return json(result.status >= 400 && result.status < 600 ? result.status : 502, headers, {
          success: false,
          error: errMsg,
        });
      }
    }

    const waId =
      result.data?.messages?.[0]?.id ||
      result.data?.messages?.[0]?.message_id ||
      null;

    const watchSource = String(body.source || body.sendSource || '')
      .trim()
      .toLowerCase();
    const watchPhotos = body.watchPhotos === true || body.watch_photos === true;
    const isPayQrOutbound =
      watchPhotos ||
      watchSource === 'pending_payment' ||
      /balance_due/i.test(String(persist.template_name || '')) ||
      /upi qr|pending payment/i.test(String(persist.body || ''));
    if (isPayQrOutbound) {
      persist.body = stampPayQrAwaitingMedia(persist.body);
    }

    const inserted = await insertWhatsAppMessage(db, {
      ...persist,
      wa_message_id: waId,
      status: 'sent',
    });
    if (!inserted?.id) {
      console.warn('[whatsapp-send] Meta sent OK but inbox row missing', {
        to,
        type: persist.msg_type,
        hasMedia: Boolean(persist.media_url),
      });
    }

    // After reminder / book invite: next customer reply resumes booking bot (date/time…).
    const seedPending = String(body.seedPendingAction || body.seed_pending_action || '').trim();
    const templateSeedMap = {
      svc_ask_location: 'request_location',
      svc_ask_location_v2: 'request_location',
      svc_ask_location_v3: 'request_location',
      svc_wfs_ask_loc: 'request_location',
      svc_wfs_ask_loc_hro: 'request_location',
      svc_wfs_ask_loc_ero: 'request_location',
      svc_wfs_ask_loc_v2: 'request_location',
      svc_wfs_ask_loc_hro_v2: 'request_location',
      svc_wfs_ask_loc_ero_v2: 'request_location',
      svc_wfs_ask_loc_v3: 'request_location',
      svc_wfs_ask_loc_hro_v3: 'request_location',
      svc_wfs_ask_loc_ero_v3: 'request_location',
      svc_wfs_ask_loc_simple: 'request_location',
      svc_wfs_ask_loc_simple_hro: 'request_location',
      svc_wfs_ask_loc_simple_ero: 'request_location',
      svc_wfs_ask_loc_simple_v2: 'request_location',
      svc_wfs_ask_loc_simple_hro_v2: 'request_location',
      svc_wfs_ask_loc_simple_ero_v2: 'request_location',
      svc_wfs_ask_loc_simple_v3: 'request_location',
      svc_wfs_ask_loc_simple_hro_v3: 'request_location',
      svc_wfs_ask_loc_simple_ero_v3: 'request_location',
      svc_wfs_ask_loc_from_v1: 'request_location',
      svc_wfs_ask_loc_from_hro_v1: 'request_location',
      svc_wfs_ask_loc_from_ero_v1: 'request_location',
      svc_wfs_ask_loc_flat_photo_v1: 'book_location_photo',
      svc_wfs_ask_loc_flat_photo_hro_v1: 'book_location_photo',
      svc_wfs_ask_loc_flat_photo_ero_v1: 'book_location_photo',
      svc_ask_photo: 'request_photo',
      svc_ask_flat: 'request_building_flat',
      svc_wfs_ask_name_v1: 'request_name',
      svc_wfs_ask_name_v2: 'request_name',
      svc_wfs_ask_name_hro_v1: 'request_name',
      svc_wfs_ask_name_hro_v2: 'request_name',
      svc_wfs_ask_name_ero_v1: 'request_name',
      svc_wfs_ask_name_ero_v2: 'request_name',
      svc_wfs_ask_name_simple_v1: 'request_name',
      svc_wfs_ask_name_simple_v2: 'request_name',
      svc_wfs_ask_name_simple_hro_v1: 'request_name',
      svc_wfs_ask_name_simple_hro_v2: 'request_name',
      svc_wfs_ask_name_simple_ero_v1: 'request_name',
      svc_wfs_ask_name_simple_ero_v2: 'request_name',
      svc_wfs_hello: 'show_menu',
      svc_wfs_hello_v3: 'show_menu',
      svc_wfs_hello_hro_v2: 'show_menu',
      svc_wfs_hello_ero_v2: 'show_menu',
      svc_wfs_hi: 'show_menu',
      svc_wfs_hi_v3: 'show_menu',
      svc_wfs_hi_hro: 'show_menu',
      svc_wfs_hi_ero: 'show_menu',
      svc_wfs_hi_hro_v2: 'show_menu',
      svc_wfs_hi_ero_v2: 'show_menu',
      svc_wfs_just_hi: 'show_menu',
      svc_wfs_just_hi_v3: 'show_menu',
      svc_wfs_just_hi_hro: 'show_menu',
      svc_wfs_just_hi_ero: 'show_menu',
      svc_wfs_just_hi_hro_v3: 'show_menu',
      svc_wfs_just_hi_ero_v3: 'show_menu',
      svc_wfs_hi_from: 'show_menu',
      svc_wfs_hi_from_v3: 'show_menu',
      svc_wfs_hi_from_hro: 'show_menu',
      svc_wfs_hi_from_ero_v2: 'show_menu',
      svc_wfs_hi_from_hro_v3: 'show_menu',
      svc_wfs_hi_from_ero_v3: 'show_menu',
      svc_wfs_collect: 'water_filter_service',
      svc_wfs_collect_hro: 'water_filter_service',
      svc_wfs_collect_ero: 'water_filter_service',
    };
    const tplName = String(templateSendOpts?.templateName || '').trim();
    const resolvedSeed = seedPending || (tplName ? templateSeedMap[tplName] || '' : '');
    const seedBrand = /_ero(_|$)/i.test(tplName)
      ? 'elevenro'
      : /_hro(_|$)/i.test(tplName)
        ? 'hydrogenro'
        : null;
    if (resolvedSeed && db) {
      try {
        const source = String(body.source || '').trim();
        await seedAdminPendingAction(db, to, resolvedSeed, {
          name: String(body.customerName || body.customer_name || '').trim() || undefined,
          customerName: String(body.customerName || body.customer_name || '').trim() || undefined,
          startedByAdmin: true,
          ...(persist.customer_id ? { existingCustomerId: persist.customer_id } : {}),
          leadSource: 'Direct call',
          whatsappLeadLine: '',
          ...(source === 'service_reminder' ? { serviceReminder: true } : {}),
          ...(resolvedSeed === 'water_filter_service' ? { waterFilterService: true } : {}),
          ...(resolvedSeed === 'book_location_photo' ? { locationThenPhoto: true } : {}),
          ...(seedBrand ? { brand: seedBrand } : {}),
        });
      } catch (err) {
        console.warn('[whatsapp-send] seedPendingAction failed', err?.message || err);
      }
    }

    if (
      isPayQrOutbound &&
      (watchPhotos || watchSource === 'pending_payment') &&
      auth.role === 'technician' &&
      auth.userId &&
      db
    ) {
      try {
        const { upsertPayQrWatch } = require('./whatsapp-pay-qr-helper');
        const watchRow = await upsertPayQrWatch(db, {
          phoneE164: to,
          technicianId: auth.userId,
          jobId: body.jobId || body.job_id || null,
          customerName: body.customerName || body.customer_name || null,
        });
        if (watchRow?.id) {
          console.log('[whatsapp-send] pay-qr watch registered', {
            watchId: watchRow.id,
            technicianId: auth.userId,
            phone: to,
            jobId: body.jobId || body.job_id || null,
          });
        } else {
          console.warn('[whatsapp-send] pay-qr watch not registered (insert returned null)');
        }
      } catch (err) {
        console.warn('[whatsapp-send] pay-qr watch failed', err?.message || err);
      }
    }

    return json(200, headers, {
      success: true,
      meta: slimWhatsAppSuccessMeta(result.data),
      phone: to,
      messageId: inserted?.id || null,
      customerId: persist.customer_id || null,
      body: persist.body || null,
      msgType: persist.msg_type || null,
      templateName: persist.template_name || null,
      filename: persist.filename || null,
      mediaUrl: persist.media_url || null,
      mediaMime: persist.media_mime || null,
      seedPendingAction: seedPending || null,
    });
  } catch (err) {
    console.error('[whatsapp-send] failed', err?.message || err);
    await insertWhatsAppMessage(db, {
      ...persist,
      status: 'failed',
      error_message: err?.message || 'Request failed',
    });
    return json(502, headers, { success: false, error: err?.message || 'Request failed' });
  }
};

// re-export for tests / other callers
exports.digitsOnly = digitsOnly;
