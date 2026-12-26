/**
 * Pause, resume, or stop a background WhatsApp job.
 */
const { authorizeAdminRequest } = require('./admin-auth-guard');
const { getCorsHeaders, shouldRejectMissingOrigin } = require('./cors-helper');
const { getServiceSupabase } = require('./whatsapp-helper');

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(status, headers, body) {
  return {
    statusCode: status,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

exports.handler = async (event) => {
  const corsHeaders = getCorsHeaders(event.headers?.origin || event.headers?.Origin);
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }
  if (event.httpMethod !== 'POST') return json(405, corsHeaders, { error: 'Method not allowed' });
  if (shouldRejectMissingOrigin(event)) return json(403, corsHeaders, { error: 'Forbidden' });
  const auth = await authorizeAdminRequest(event);
  if (!auth.ok) return json(401, corsHeaders, { error: auth.error || 'Unauthorized' });

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, corsHeaders, { error: 'Invalid JSON' });
  }

  const jobId = String(body.jobId || '').trim();
  const action = String(body.action || '').trim();
  if (!UUID_RE.test(jobId)) return json(400, corsHeaders, { error: 'Invalid job id' });
  if (!['pause', 'resume', 'stop'].includes(action)) {
    return json(400, corsHeaders, { error: 'action must be pause, resume, or stop' });
  }

  const db = getServiceSupabase();
  if (!db) return json(500, corsHeaders, { error: 'Server misconfigured' });

  const patch = { updated_at: new Date().toISOString() };
  if (action === 'pause') {
    patch.pause_requested = true;
    patch.status = 'paused';
  } else if (action === 'resume') {
    patch.pause_requested = false;
  } else {
    patch.stop_requested = true;
    patch.pause_requested = false;
  }

  let query = db
    .from('whatsapp_outbound_jobs')
    .update(patch)
    .eq('id', jobId)
    .in('status', ['queued', 'running', 'paused']);
  if (auth.userId) query = query.eq('created_by', auth.userId);
  const { data, error } = await query
    .select('id, status, pause_requested, stop_requested')
    .maybeSingle();
  if (error) return json(500, corsHeaders, { error: 'Could not update the send' });
  if (!data) return json(404, corsHeaders, { error: 'Send is already finished' });
  return json(200, corsHeaders, { ok: true, job: data });
};
