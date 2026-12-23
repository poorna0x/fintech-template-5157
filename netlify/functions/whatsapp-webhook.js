/**
 * WhatsApp Cloud API webhook — Meta verification (GET) + inbound persist (POST).
 * Phase 2: write messages/statuses to whatsapp_messages; media → Cloudinary when possible.
 * Still keeps a short in-memory buffer for /whatsapp-test.
 */
const { pushEvent } = require('./whatsapp-event-store');
const {
  getServiceSupabase,
  getWhatsAppCredentials,
  verifyWhatsAppSignature,
  isWhatsAppMasterEnabled,
  insertWhatsAppMessage,
  updateWhatsAppMessageStatus,
  findCustomerIdByPhone,
  resolveInboundMedia,
  extractInboundBody,
  inboundUnsupportedError,
  upgradePlaceholderInboundMessage,
  normalizePhoneE164,
} = require('./whatsapp-helper');
const {
  handleBookingBotInbound,
  getBookingState,
  shouldSuppressAdminInboundAlert,
  BOOKING_FLOW_ALERT_MARKER,
  isBookingBotEnabled,
} = require('./whatsapp-booking-bot');
const { handleUnsolicitedInboundMedia } = require('./whatsapp-unsolicited-media');
const { handlePayQrWatchInbound } = require('./whatsapp-pay-qr-helper');
const { handlePdfAuthenticityOtpInbound } = require('./whatsapp-pdf-authenticity-otp');
const { handleDocumentAcceptInbound } = require('./document-accept-inbound');
const {
  handleServiceReminderBookNow,
  shouldSkipAdminAlertForServiceReminderBook,
} = require('./whatsapp-service-reminder-book');
const { handleDocumentShareDelivery } = require('./document-share-delivery');

function readRawBody(event) {
  if (!event.body) return '';
  if (event.isBase64Encoded) {
    return Buffer.from(event.body, 'base64').toString('utf8');
  }
  return String(event.body);
}

function tsToIso(unixSeconds) {
  const n = Number(unixSeconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

async function persistInboundMessages(db, accessToken, phoneNumberId, value, summaries) {
  const messages = value?.messages || [];
  const bookingBotOn = await isBookingBotEnabled(db);
  for (const msg of messages) {
    const phone = normalizePhoneE164(msg.from || value?.contacts?.[0]?.wa_id);
    const msgType = String(msg.type || 'unknown');
    const needsMedia = ['image', 'document', 'audio', 'video', 'sticker', 'voice'].includes(msgType);

    let media = { media_url: null, media_mime: null, filename: null };
    if (needsMedia && accessToken) {
      media = await resolveInboundMedia(msg, accessToken);
    }

    const customerId = await findCustomerIdByPhone(db, phone);
    const reactionTarget =
      msgType === 'reaction' ? String(msg.reaction?.message_id || '').trim() : '';
    const reactionEmoji =
      msgType === 'reaction' ? String(msg.reaction?.emoji || '').trim() : '';
    if (msgType === 'reaction' && reactionTarget) {
      await db
        .from('whatsapp_messages')
        .delete()
        .eq('phone_e164', phone)
        .eq('msg_type', 'reaction')
        .eq('template_name', `reaction:${reactionTarget}`);
      if (!reactionEmoji) continue;
    }
    const body = extractInboundBody(msg);
    const unsupportedError =
      msgType === 'unsupported' || msgType === 'unknown' ? inboundUnsupportedError(msg) : null;
    let priorBotState = null;
    try {
      priorBotState = await getBookingState(db, phone);
    } catch {
      priorBotState = null;
    }
    let skipReminderBookAlert = false;
    try {
      skipReminderBookAlert = await shouldSkipAdminAlertForServiceReminderBook(db, msg);
    } catch {
      skipReminderBookAlert = false;
    }
    const skipBotFlowAlert =
      skipReminderBookAlert ||
      (bookingBotOn && shouldSuppressAdminInboundAlert(msg, priorBotState));

    const inserted = await insertWhatsAppMessage(db, {
      wa_message_id: msg.id || null,
      direction: 'inbound',
      phone_e164: phone,
      customer_id: customerId,
      msg_type: msgType,
      body,
      media_url: media.media_url,
      media_mime: media.media_mime,
      filename: media.filename || msg.document?.filename || null,
      status: 'received',
      created_at: tsToIso(msg.timestamp),
      ...(unsupportedError ? { error_message: unsupportedError } : {}),
      ...(msgType === 'reaction' && reactionTarget
        ? { template_name: `reaction:${reactionTarget}` }
        : skipBotFlowAlert
          ? { template_name: BOOKING_FLOW_ALERT_MARKER }
          : {}),
    });
    if (!inserted && msg.id && msgType !== 'unsupported' && msgType !== 'unknown') {
      await upgradePlaceholderInboundMessage(db, msg.id, {
        msg_type: msgType,
        body,
        media_url: media.media_url,
        media_mime: media.media_mime,
        filename: media.filename || msg.document?.filename || null,
      });
    }

    summaries.push({
      from: phone,
      type: msgType,
      text: body,
      media_url: media.media_url,
      timestamp: msg.timestamp,
      wa_message_id: msg.id || null,
    });

    // Technician pay-QR watch: forward inbound photos for 30 minutes.
    let payQrWatchHandled = false;
    if (accessToken && phoneNumberId) {
      try {
        const watchResult = await handlePayQrWatchInbound({
          db,
          accessToken,
          phoneNumberId,
          msg,
          media,
        });
        payQrWatchHandled = Boolean(watchResult?.handled);
      } catch (err) {
        console.warn('[whatsapp-webhook] pay-qr watch error', err?.message || err);
      }
    }

    // Unsolicited photo/video/file → redirect to Eleven RO main WA (unless we asked for media).
    let skipBookingBot = payQrWatchHandled;
    if (accessToken && phoneNumberId && !payQrWatchHandled) {
      try {
        const unsolicitedResult = await handleUnsolicitedInboundMedia({
          db,
          accessToken,
          phoneNumberId,
          msg,
        });
        // Do not also run booking bot on unsolicited uploads (avoids double reply).
        if (unsolicitedResult?.handled) {
          skipBookingBot = true;
        }
      } catch (err) {
        console.warn('[whatsapp-webhook] unsolicited media handler error', err?.message || err);
      }
    }

    // Public PDF authenticity OTP (VERIFY keyword) — before booking bot.
    let authenticityOtpHandled = false;
    if (accessToken && phoneNumberId) {
      try {
        const otpResult = await handlePdfAuthenticityOtpInbound({
          db,
          accessToken,
          phoneNumberId,
          msg,
        });
        authenticityOtpHandled = Boolean(otpResult?.handled);
      } catch (err) {
        console.warn('[whatsapp-webhook] pdf authenticity otp error', err?.message || err);
      }
    }

    // Document Accept — WhatsApp I Accept button (before booking bot).
    let documentAcceptHandled = false;
    if (!authenticityOtpHandled && accessToken && phoneNumberId) {
      try {
        const acceptResult = await handleDocumentAcceptInbound({
          db,
          accessToken,
          phoneNumberId,
          msg,
        });
        documentAcceptHandled = Boolean(acceptResult?.handled);
      } catch (err) {
        console.warn('[whatsapp-webhook] document accept error', err?.message || err);
      }
    }

    // Water-filter reminder Book now → next-day job (before booking bot).
    let serviceReminderBookHandled = false;
    if (!authenticityOtpHandled && !documentAcceptHandled && accessToken && phoneNumberId) {
      try {
        const contactName = String(value?.contacts?.[0]?.profile?.name || '').trim();
        const bookResult = await handleServiceReminderBookNow({
          db,
          accessToken,
          phoneNumberId,
          msg,
          profileName: contactName,
        });
        serviceReminderBookHandled = Boolean(bookResult?.handled);
      } catch (err) {
        console.warn('[whatsapp-webhook] service reminder book error', err?.message || err);
      }
    }

    // 24h-window booking bot (reply buttons). Failures must not break webhook ACK.
    if (
      msgType !== 'reaction' &&
      !authenticityOtpHandled &&
      !documentAcceptHandled &&
      !serviceReminderBookHandled &&
      !skipBookingBot &&
      accessToken &&
      phoneNumberId
    ) {
      try {
        await handleBookingBotInbound({
          db,
          accessToken,
          phoneNumberId,
          msg,
          inboundMedia: media,
          preloadedState: priorBotState,
        });
      } catch (err) {
        console.warn('[whatsapp-webhook] booking bot error', err?.message || err);
      }
    }

    const skipAdminPush =
      authenticityOtpHandled ||
      skipBotFlowAlert ||
      serviceReminderBookHandled ||
      msgType === 'reaction';
    if (!skipAdminPush) {
      const { pushWhatsAppInboundToAdmins } = require('./admin-whatsapp-inbound-push');
      try {
        // Must await — Netlify freezes the isolate when the handler returns,
        // so a fire-and-forget FCM send often lands on the *next* inbound.
        await pushWhatsAppInboundToAdmins(db, {
          phoneE164: phone,
          body: documentAcceptHandled
            ? 'I Accept — original document requested'
            : body,
          msgType,
          filename: media.filename || msg.document?.filename || null,
          mediaUrl: media.media_url,
          mediaMime: media.media_mime,
          customerId,
          waMessageId: msg.id || null,
        });
      } catch (err) {
        console.warn('[whatsapp-webhook] admin inbound push failed', err?.message || err);
      }
    }
  }
}

async function persistStatuses(db, value, summaries) {
  const statuses = value?.statuses || [];
  for (const st of statuses) {
    const status = String(st.status || '').toLowerCase();
    const errors = st.errors || [];
    const errMsg = errors[0]?.title || errors[0]?.message || errors[0]?.error_data?.details || null;
    const errCode = errors[0]?.code || null;
    if (st.id) {
      await updateWhatsAppMessageStatus(db, st.id, status, errMsg);
      try {
        await handleDocumentShareDelivery(db, {
          waMessageId: st.id,
          status,
          errorMessage: errMsg,
          errorCode: errCode,
          recipient: st.recipient_id,
        });
      } catch (err) {
        console.warn('[whatsapp-webhook] document share delivery', err?.message || err);
      }
    }
    summaries.push({
      status,
      id: st.id,
      recipient_id: st.recipient_id,
      timestamp: st.timestamp,
    });
  }
}

exports.handler = async (event) => {
  const method = event.httpMethod || 'GET';

  // Meta webhook verification
  if (method === 'GET') {
    const params = event.queryStringParameters || {};
    const mode = params['hub.mode'];
    const token = params['hub.verify_token'];
    const challenge = params['hub.challenge'];
    const db = getServiceSupabase();
    const { verifyToken } = await getWhatsAppCredentials(db);

    if (mode === 'subscribe' && verifyToken && token === verifyToken) {
      console.log('[whatsapp-webhook] verified');
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'text/plain' },
        body: challenge || '',
      };
    }
    console.warn('[whatsapp-webhook] verification failed', {
      mode,
      tokenMatch: token === verifyToken,
    });
    return { statusCode: 403, body: 'Forbidden' };
  }

  if (method === 'POST') {
    const rawBody = readRawBody(event);
    const db = getServiceSupabase();
    const { accessToken, appSecret, phoneNumberId } = await getWhatsAppCredentials(db);

    const sigHeader =
      event.headers['x-hub-signature-256'] ||
      event.headers['X-Hub-Signature-256'] ||
      '';
    if (!appSecret) {
      console.error(
        '[whatsapp-webhook] whatsapp_app_secret missing — refusing inbound (set app_secrets.whatsapp_app_secret)'
      );
    }
    const sig = verifyWhatsAppSignature(rawBody, sigHeader, appSecret);
    if (!sig.ok) {
      console.warn('[whatsapp-webhook] signature rejected', sig.error);
      return { statusCode: 401, body: 'Invalid signature' };
    }
    if (sig.skipped) {
      console.warn('[whatsapp-webhook] HMAC skipped (local/dev only)');
    }

    // Master off: ACK Meta (avoid retries) but do not persist, download media, or send.
    const masterOn = await isWhatsAppMasterEnabled(db);
    if (!masterOn) {
      console.log('[whatsapp-webhook] skipped — Cloud API disabled in settings');
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: true, skipped: 'disabled' }),
      };
    }

    let payload = {};
    try {
      payload = JSON.parse(rawBody || '{}');
    } catch {
      payload = { raw: rawBody };
    }

    // Do not log full payloads in production (PII). Slim log only.
    const entries = payload?.entry || [];
    console.log('[whatsapp-webhook] inbound entries', entries.length);

    const summaries = [];
    try {
      for (const entry of entries) {
        for (const change of entry.changes || []) {
          if (change.field && change.field !== 'messages') continue;
          const value = change.value || {};
          await persistInboundMessages(db, accessToken, phoneNumberId, value, summaries);
          await persistStatuses(db, value, summaries);
        }
      }
    } catch (err) {
      console.error('[whatsapp-webhook] persist failed', err?.message || err);
    }

    const stored = pushEvent({
      summaries,
      // Keep payload only in local memory POC — not written to DB
      payload: process.env.CONTEXT === 'production' ? undefined : payload,
    });
    if (summaries.length) {
      stored.summaries = summaries;
      console.log('[whatsapp-webhook] summaries', JSON.stringify(summaries));
    }

    // Meta expects 200 quickly
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: true, stored: summaries.length }),
    };
  }

  return { statusCode: 405, body: 'Method not allowed' };
};
