/**
 * Retry a failed document share from the push notification button.
 * Auth: HMAC on the job id (the APK has no admin session when killed).
 */
const { getCorsHeaders } = require('./cors-helper');
const { verifyJobSig, loadShareJob, runDocumentShare } = require('./document-share-run');

function json(status, cors, body) {
  return {
    statusCode: status,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  const cors = getCorsHeaders(event.headers?.origin || event.headers?.Origin || '*');
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  if (event.httpMethod !== 'POST') return json(405, cors, { error: 'Method not allowed' });

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, cors, { error: 'Invalid JSON' });
  }

  const jobId = String(body.jobId || '').trim();
  if (!verifyJobSig(jobId, body.sig)) return json(403, cors, { error: 'Invalid retry' });

  const job = await loadShareJob(jobId);
  if (!job?.pdfHtml) return json(404, cors, { error: 'This send is no longer available to retry' });
  job.retry = true;

  try {
    const result = await runDocumentShare(job);
    return json(result.ok ? 200 : 502, cors, result);
  } catch (err) {
    return json(500, cors, { ok: false, error: err?.message || 'Retry failed' });
  }
};
