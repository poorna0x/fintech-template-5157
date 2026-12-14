/**
 * Admin pushes for a background document share.
 * Kept out of document-share-run.js so the WhatsApp webhook can send
 * them without loading Puppeteer.
 */
const crypto = require('crypto');
const { getMessaging, getAdminFcmTokens, sendAdminMulticast } = require('./fcm-helper');
const { getCashCheckSignSecret } = require('./cash-check-hmac');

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
      return { successCount: 0, failureCount: 0 };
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
    return sent;
  } catch (err) {
    console.error('[document-share] success push failed', err?.message || err);
    return { successCount: 0, failureCount: 0, error: err?.message || String(err) };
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
      return { successCount: 0, failureCount: 0 };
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
    return sent;
  } catch (err) {
    console.error('[document-share] failure push failed', err?.message || err);
    return { successCount: 0, failureCount: 0, error: err?.message || String(err) };
  }
}

module.exports = {
  signJob,
  verifyJobSig,
  notifySuccess,
  notifyFailure,
};
