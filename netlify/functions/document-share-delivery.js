/**
 * WhatsApp tells us later whether a number can actually receive the PDF.
 * Accepted-by-API is not delivery.
 */
const {
  getShareJobIdByWaMessage,
  getWhatsAppShareJob,
  putWhatsAppShareJob,
  deleteR2Object,
  shareWaIndexKey,
} = require('./r2-helper');
const { friendlyWhatsAppDeliveryError } = require('./whatsapp-error-copy');
const { notifyFailure, notifySuccess } = require('./document-share-push');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleDocumentShareDelivery(db, statusEvent) {
  const waMessageId = String(statusEvent?.waMessageId || '').trim();
  const status = String(statusEvent?.status || '').toLowerCase();
  if (!waMessageId || !status) return;

  // The status webhook can beat the message-id index by a second or two.
  let jobId = await getShareJobIdByWaMessage(waMessageId);
  if (!jobId && (status === 'failed' || status === 'delivered' || status === 'read')) {
    for (const delay of [1000, 2000, 3000]) {
      await sleep(delay);
      jobId = await getShareJobIdByWaMessage(waMessageId);
      if (jobId) break;
    }
  }
  if (!jobId) return;
  const job = await getWhatsAppShareJob(jobId);
  if (!job) return;

  if (status === 'failed') {
    if (job.deliveryFailed) return;
    job.deliveryFailed = true;
    job.lastError = friendlyWhatsAppDeliveryError(
      statusEvent.errorMessage,
      statusEvent.recipient,
      statusEvent.errorCode
    );
    await putWhatsAppShareJob(job.id, job);
    await notifyFailure(db, job, `WhatsApp: ${job.lastError}`);
    return;
  }

  // "sent" only means WhatsApp accepted the file. A number with no WhatsApp
  // stays here, then comes back "failed". Confirm only after it is delivered.
  if (status !== 'delivered' && status !== 'read') return;
  if (job.deliveryFailed || job.successPushed) {
    if ((status === 'delivered' || status === 'read') && job.successPushed) {
      await deleteR2Object(`whatsapp/share-jobs/${job.id}.json`);
      await deleteR2Object(shareWaIndexKey(waMessageId));
    }
    return;
  }

  job.successPushed = true;
  await putWhatsAppShareJob(job.id, job);
  await notifySuccess(db, job);
  if (status === 'delivered' || status === 'read') {
    await deleteR2Object(`whatsapp/share-jobs/${job.id}.json`);
    await deleteR2Object(shareWaIndexKey(waMessageId));
  }
}

module.exports = { handleDocumentShareDelivery };
