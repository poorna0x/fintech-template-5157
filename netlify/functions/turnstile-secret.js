/** Resolve the Turnstile secret from Netlify env, then app_secrets. Never expose to the client. */
const { createClient } = require('@supabase/supabase-js');

let cachedSecret = '';
let cachedAt = 0;
const CACHE_MS = 5 * 60 * 1000;

function serviceClient() {
  const url = String(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function getTurnstileSecret() {
  const envSecret = String(process.env.TURNSTILE_SECRET_KEY || '').trim();
  if (envSecret) return envSecret;
  if (cachedSecret && Date.now() - cachedAt < CACHE_MS) return cachedSecret;

  const db = serviceClient();
  if (!db) return '';
  const { data, error } = await db
    .from('app_secrets')
    .select('value')
    .eq('key', 'turnstile_secret_key')
    .maybeSingle();
  if (error || !data || !data.value) return '';
  cachedSecret = String(data.value).trim();
  cachedAt = Date.now();
  return cachedSecret;
}

module.exports = { getTurnstileSecret };
