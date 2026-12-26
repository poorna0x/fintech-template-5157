import { resolveCustomerSendBrand } from '@/lib/admin-email-sources';
import {
  buildCallingWhatsAppMessage,
  callingColdTemplateFor,
  callingColdTemplateNeedsOpenWindow,
  callingContextFromCustomer,
  callingWhenLabelForTemplate,
  type CallingWhatsAppTemplate,
} from '@/lib/calling-whatsapp-templates';
import {
  fetchApprovedWhatsAppTemplates,
  sendAdminWhatsAppBookNow,
  sendAdminWhatsAppText,
  sendAdminWhatsAppTextWithOptionalTemplate,
} from '@/lib/sendAdminWhatsAppApi';
import type { WhatsAppSendSource } from '@/lib/whatsappCrmSettings';
import { normalizeDocumentBrand, type DocumentBrand } from '@/lib/service-brands';
import { db } from '@/lib/supabase';
import { supabase } from '@/lib/supabaseClient';
import { formatPhoneForWhatsApp } from '@/lib/utils';
import {
  fetchLastInboundAt,
  isCustomerServiceWindowClosed,
} from '@/lib/whatsappInbox';

export type CallingDeliveryMode = 'api' | 'wa_me';
export type CallingBulkBrandMode = 'auto' | DocumentBrand;

export type CallingBulkCustomer = {
  id: string;
  fullName?: string | null;
  name?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  daysSinceService?: number | null;
  lastServiceDate?: string | null;
  lastServiceSubType?: string | null;
  brand?: string | null;
  model?: string | null;
};

export function callingBulkPhone(customer: CallingBulkCustomer): string {
  const primary = String(customer.phone || '').replace(/\D/g, '');
  if (primary.length >= 10) return String(customer.phone || '').trim();
  const alternate = String(customer.alternatePhone || '').replace(/\D/g, '');
  if (alternate.length >= 10) return String(customer.alternatePhone || '').trim();
  return '';
}

export function personalizeCallingBulkDraft(
  draft: string,
  customerName: string,
  sampleName?: string
): string {
  const name = (customerName || 'Customer').trim() || 'Customer';
  let text = draft;
  if (text.includes('{name}')) {
    text = text.split('{name}').join(name);
  }
  const sample = (sampleName || '').trim();
  if (sample && sample !== name && text.includes(sample)) {
    text = text.replace(sample, name);
  }
  return text;
}

export async function resolveCallingBulkBrand(
  customerId: string,
  mode: CallingBulkBrandMode
): Promise<DocumentBrand> {
  if (mode === 'hydrogenro' || mode === 'elevenro') return mode;
  try {
    const { sendBrand } = await resolveCustomerSendBrand(customerId);
    return sendBrand;
  } catch {
    return 'hydrogenro';
  }
}

export async function resolveCallingBulkBrands(
  customerIds: string[],
  mode: CallingBulkBrandMode
): Promise<Record<string, DocumentBrand>> {
  const out: Record<string, DocumentBrand> = {};
  if (mode === 'hydrogenro' || mode === 'elevenro') {
    for (const id of customerIds) out[id] = mode;
    return out;
  }
  try {
    const { data } = await db.jobs.getLastServiceBrandByCustomerIds(customerIds);
    for (const id of customerIds) {
      out[id] = normalizeDocumentBrand(data?.[id]) || 'elevenro';
    }
  } catch {
    for (const id of customerIds) out[id] = 'hydrogenro';
  }
  return out;
}

export function buildCallingBulkMessage(opts: {
  customer: CallingBulkCustomer;
  template: CallingWhatsAppTemplate;
  brand: DocumentBrand;
  draftTouched: boolean;
  draftText: string;
  sampleName?: string;
}): string {
  const customerName =
    String(opts.customer.fullName || opts.customer.name || 'Customer').trim() || 'Customer';
  if (opts.draftTouched) {
    return personalizeCallingBulkDraft(opts.draftText, customerName, opts.sampleName).trim();
  }
  return buildCallingWhatsAppMessage(
    callingContextFromCustomer(opts.customer as any),
    opts.template,
    opts.brand
  ).trim();
}

export type CallingSendOneResult =
  | { ok: true; via: 'api' | 'wa_me'; usedTemplate?: boolean }
  | { ok: false; error: string; skipped?: boolean; needsWindowOrTemplate?: boolean };

/** Load APPROVED Meta template names (lowercase) for cold-fallback gating. */
export async function loadApprovedWhatsAppTemplateNameSet(): Promise<Set<string>> {
  try {
    const res = await fetchApprovedWhatsAppTemplates();
    if (!res.ok) return new Set();
    return new Set(
      (res.templates || [])
        .map((t) => String(t.name || '').trim().toLowerCase())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

/** Send one customizable WhatsApp (API or wa.me). Does not record call history. */
export async function sendCallingWhatsAppOne(opts: {
  customer: CallingBulkCustomer;
  message: string;
  template: CallingWhatsAppTemplate;
  brand: DocumentBrand;
  deliveryMode: CallingDeliveryMode;
  /** Override phone (digits). Defaults to customer.phone */
  toPhone?: string;
  source?: WhatsAppSendSource;
  /** Cold template {{2}} for service_due / visit reminder */
  serviceWhenLabel?: string;
  /** Last completed service date, used by the missed-call cold template. */
  lastServiceDate?: string | null;
  /** When set (even empty), only attempt cold template if name is in the APPROVED set. Omit to always try cold + server fallback. */
  approvedTemplateNames?: Set<string>;
}): Promise<CallingSendOneResult> {
  const phone = String(opts.toPhone || callingBulkPhone(opts.customer) || opts.customer.phone || '').trim();
  const to = formatPhoneForWhatsApp(phone);
  if (!to || to.length < 10) {
    return { ok: false, error: 'No phone', skipped: true };
  }
  const message = opts.message.trim();
  if (!message) {
    return { ok: false, error: 'Empty message', skipped: true };
  }

  const customerName =
    String(opts.customer.fullName || opts.customer.name || 'Customer').trim() || 'Customer';

  const source = opts.source || 'calling';

  if (opts.deliveryMode === 'wa_me') {
    const result = await sendAdminWhatsAppText({
      to,
      text: message,
      customerId: opts.customer.id,
      source,
      forceWaMe: true,
      fallbackWaMe: false,
    });
    if (!result.ok) return { ok: false, error: result.error || 'Could not open WhatsApp' };
    return { ok: true, via: 'wa_me' };
  }

  const whenLabel =
    String(opts.serviceWhenLabel || '').trim() ||
    callingWhenLabelForTemplate(opts.template, opts.customer.daysSinceService);
  const cold = callingColdTemplateFor(
    opts.template,
    customerName,
    message,
    opts.brand,
    whenLabel,
    opts.lastServiceDate ?? opts.customer.lastServiceDate,
    opts.customer.daysSinceService
  );
  const coldName = String(cold?.name || '').trim();
  const approved = opts.approvedTemplateNames;
  const suffix = opts.brand === 'elevenro' ? 'ero' : 'hro';
  const serviceDueFallbacks = [
    `svc_service_due_letter_${suffix}_v4`,
    `svc_service_due_letter_${suffix}_v3`,
    `svc_service_due_letter_${suffix}_v2`,
    `svc_service_due_letter_${suffix}`,
    `svc_service_due_${suffix}_cta_v2`,
    `svc_service_due_${suffix}_cta`,
    `existing_service_schedule_${suffix}_cta_v3`,
    `existing_service_schedule_${suffix}_cta_v2`,
    `existing_service_schedule_${suffix}_cta`,
    'svc_visit_reminder',
    'svc_smoke_update',
  ];
  const waterFilterFallbacks = [
    `svc_wf_service_${suffix}_v8`,
    `svc_wf_service_${suffix}_v7`,
    `svc_wf_service_${suffix}_v6`,
    `svc_wf_service_${suffix}_v5`,
    `svc_wf_service_${suffix}_v4`,
    `svc_wf_service_${suffix}_v3`,
  ];
  const coldApproved =
    Boolean(coldName) &&
    (approved == null ||
      approved.size === 0 ||
      approved.has(coldName.toLowerCase()) ||
      (opts.template === 'water_filter' &&
        waterFilterFallbacks.some((n) => approved.has(n.toLowerCase()))) ||
      ((opts.template === 'service_due' || opts.template === 'filter_due') &&
        serviceDueFallbacks.some((n) => approved.has(n.toLowerCase()))));

  const seedPending =
    opts.template === 'service_due' || opts.template === 'easy_booking' || opts.template === 'filter_due'
      ? 'book_service'
      : null;
  const inboundAt = await fetchLastInboundAt(to, supabase);
  const windowClosed = isCustomerServiceWindowClosed(inboundAt);
  if (opts.template === 'water_filter' && !windowClosed) {
    const bookNow = await sendAdminWhatsAppBookNow({
      to,
      text: message,
      buttonId: 'svc_wf_book',
      customerId: opts.customer.id,
      customerName,
      source,
    });
    if (!bookNow.ok || bookNow.via !== 'api') {
      return {
        ok: false,
        error: bookNow.error || 'WhatsApp API send failed',
        needsWindowOrTemplate: bookNow.needsWindowOrTemplate,
      };
    }
    return { ok: true, via: 'api' };
  }
  if (windowClosed && callingColdTemplateNeedsOpenWindow(opts.template)) {
    return {
      ok: false,
      error:
        '24h window closed — this message type has no matching cold template. Ask the customer to message first, or send Filter due / Service due.',
      needsWindowOrTemplate: true,
    };
  }

  const result = await sendAdminWhatsAppTextWithOptionalTemplate({
    to,
    text: message,
    customerId: opts.customer.id,
    customerName,
    source,
    fallbackWaMe: false,
    preferColdTemplate: windowClosed,
    seedPendingAction: seedPending,
    coldTemplate: coldApproved
      ? {
          name: coldName,
          languageCode: cold.languageCode,
          bodyParams: cold.bodyParams,
        }
      : null,
  });

  if (!result.ok || result.via !== 'api') {
    if (result.needsWindowOrTemplate || approved != null) {
      const hint = coldName
        ? coldApproved
          ? result.error ||
            `24h window closed — template "${coldName}" failed (not approved yet?)`
          : `24h window closed — "${coldName}" is not APPROVED in Meta yet. Customer must message first, or approve that template.`
        : result.error ||
          '24h window closed — no cold template. Customer must message first.';
      return {
        ok: false,
        error: hint,
        needsWindowOrTemplate: true,
      };
    }
    return {
      ok: false,
      error: result.error || 'WhatsApp API send failed',
      needsWindowOrTemplate: result.needsWindowOrTemplate,
    };
  }

  return {
    ok: true,
    via: 'api',
    usedTemplate: result.usedTemplate,
  };
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
