import { resolveSupabaseAccessTokenForApi } from '@/lib/ensureSupabaseSession';
import {
  callingColdTemplateFor,
  callingColdTemplateNeedsOpenWindow,
  callingWhenLabelForTemplate,
  type CallingWhatsAppTemplate,
} from '@/lib/calling-whatsapp-templates';
import type { DocumentBrand } from '@/lib/service-brands';
import { supabase } from '@/lib/supabaseClient';
import type { WhatsAppSendSource } from '@/lib/whatsappCrmSettings';
import { formatPhoneForWhatsApp } from '@/lib/utils';

export type CallingOutboundItem = {
  customerId?: string | null;
  customerName: string;
  phone: string;
  message: string;
  template: CallingWhatsAppTemplate;
  needsOpenWindow?: boolean;
  seedPendingAction?: 'book_service' | null;
  coldTemplate?: { name: string; languageCode: string; bodyParams: string[] } | null;
};

export type CallingOutboundJobResult = {
  customerId: string;
  name: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  detail?: string;
};

export type CallingOutboundJob = {
  id: string;
  status: 'queued' | 'running' | 'paused' | 'done' | 'cancelled' | 'failed';
  current_index: number;
  results: CallingOutboundJobResult[];
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  error?: string | null;
};

export function buildCallingOutboundItem(opts: {
  customerId?: string | null;
  customerName: string;
  phone: string;
  message: string;
  template: CallingWhatsAppTemplate;
  brand: DocumentBrand;
  daysSinceService?: number | null;
  lastServiceDate?: string | null;
  serviceWhenLabel?: string;
}): CallingOutboundItem {
  const customerName = String(opts.customerName || 'Customer').trim() || 'Customer';
  const whenLabel =
    String(opts.serviceWhenLabel || '').trim() ||
    callingWhenLabelForTemplate(opts.template, opts.daysSinceService);
  const cold = callingColdTemplateFor(
    opts.template,
    customerName,
    opts.message,
    opts.brand,
    whenLabel,
    opts.lastServiceDate,
    opts.daysSinceService
  );
  const seedPending =
    opts.template === 'service_due' || opts.template === 'easy_booking' || opts.template === 'filter_due'
      ? 'book_service'
      : null;
  return {
    customerId: opts.customerId || null,
    customerName,
    phone: formatPhoneForWhatsApp(opts.phone),
    message: opts.message.trim(),
    template: opts.template,
    needsOpenWindow: callingColdTemplateNeedsOpenWindow(opts.template),
    seedPendingAction: seedPending,
    coldTemplate: cold?.name
      ? {
          name: cold.name,
          languageCode: cold.languageCode || 'en',
          bodyParams: cold.bodyParams || [],
        }
      : null,
  };
}

export async function queueCallingWhatsAppJob(opts: {
  items: CallingOutboundItem[];
  source?: WhatsAppSendSource;
  recordCalling?: boolean;
  reminderId?: string | null;
  reminderNote?: string | null;
}): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const token = await resolveSupabaseAccessTokenForApi();
  if (!token) return { ok: false, error: 'Could not verify your session. Please try again.' };
  const jobId = crypto.randomUUID();
  const res = await fetch('/.netlify/functions/whatsapp-outbound-background', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jobId,
      source: opts.source || 'calling',
      recordCalling: Boolean(opts.recordCalling),
      reminderId: opts.reminderId || null,
      reminderNote: opts.reminderNote ?? null,
      items: opts.items,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!(res.status === 202 || res.ok)) {
    return { ok: false, error: data.error || 'Could not start the WhatsApp send' };
  }
  return { ok: true, jobId };
}

export async function watchCallingWhatsAppJob(
  jobId: string,
  onUpdate?: (job: CallingOutboundJob) => void
): Promise<CallingOutboundJob | null> {
  let seen = false;
  for (let i = 0; i < 180; i++) {
    const job = await readCallingWhatsAppJob(jobId);
    if (job) {
      seen = true;
      onUpdate?.(job);
      if (callingWhatsAppJobFinished(job.status)) return job;
    } else if (!seen && i >= 40) {
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return seen ? await readCallingWhatsAppJob(jobId) : null;
}

async function resumeCallingWhatsAppJob(jobId: string): Promise<void> {
  const token = await resolveSupabaseAccessTokenForApi();
  if (!token) return;
  await fetch('/.netlify/functions/whatsapp-outbound-background', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jobId }),
  }).catch(() => undefined);
}

export async function controlCallingWhatsAppJob(
  jobId: string,
  action: 'pause' | 'resume' | 'stop'
): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = await resolveSupabaseAccessTokenForApi();
  if (!token) return { ok: false, error: 'Could not verify your session. Please try again.' };
  const res = await fetch('/.netlify/functions/whatsapp-outbound-control', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jobId, action }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'Could not update the send' };
  if (action === 'resume') await resumeCallingWhatsAppJob(jobId);
  return { ok: true };
}

export async function readCallingWhatsAppJob(jobId: string): Promise<CallingOutboundJob | null> {
  const { data, error } = await supabase
    .from('whatsapp_outbound_jobs')
    .select(
      'id, status, current_index, results, sent_count, failed_count, skipped_count, error'
    )
    .eq('id', jobId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: String(data.id),
    status: data.status,
    current_index: Number(data.current_index || 0),
    results: Array.isArray(data.results) ? data.results : [],
    sent_count: Number(data.sent_count || 0),
    failed_count: Number(data.failed_count || 0),
    skipped_count: Number(data.skipped_count || 0),
    error: data.error || null,
  };
}

export function callingWhatsAppJobFinished(status: string | undefined): boolean {
  return status === 'done' || status === 'cancelled' || status === 'failed';
}
