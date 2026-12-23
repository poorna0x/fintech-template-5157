import type { DocumentBrand } from '@/lib/service-brands';
import { getCompanyInfoForBrand, getDocumentBrandLabel } from '@/lib/service-brands';
import { WA_COLD } from '@/lib/whatsappColdTemplates';
import { resolveBookingCta } from '@/lib/whatsappBookingCtaTemplates';
import { brandContactLines, brandExistingCustomerBookLines, brandLetterClosingLines, brandPrimaryVoicePhone, resolveBrandLetterTemplateName } from '@/lib/whatsappBrandContact';
import {
  waBrandBookingUrl,
  waBrandWebsiteUrl,
  waLabeledLink,
  waLabeledValue,
} from '@/lib/whatsappMessageFormat';
import { formatLastServiceDateLabel, resolveColdMissedCall } from '@/lib/whatsappUtilityTemplates';
import { whatsappGreetingName } from '@/lib/whatsappGreetingName';

export type CallingWhatsAppTemplate =
  | 'water_filter'
  | 'filter_due'
  | 'service_due'
  | 'easy_booking'
  | 'missed_call'
  | 'follow_up'
  | 'contact'
  | 'website'
  | 'custom';

/** Calling WhatsApp button sends only this reminder. */
export const CALLING_WA_REMINDER_TEMPLATES: CallingWhatsAppTemplate[] = ['water_filter'];

export const CALLING_WA_TEMPLATE_ORDER: CallingWhatsAppTemplate[] = [
  'filter_due',
  'service_due',
  'easy_booking',
  'missed_call',
  'follow_up',
  'contact',
  'website',
  'custom',
];

export const CALLING_WA_TEMPLATE_META: Record<
  CallingWhatsAppTemplate,
  { label: string; description: string }
> = {
  water_filter: {
    label: 'Water filter service',
    description: 'Service reminder with Book now',
  },
  filter_due: {
    label: 'Filter due',
    description: 'Names the filter that is due from the last visit',
  },
  service_due: {
    label: 'Service due',
    description: 'Friendly reminder when service is due',
  },
  easy_booking: {
    label: 'Book online',
    description: 'Quick booking link + reply option',
  },
  missed_call: {
    label: 'Missed call',
    description: 'Callback after a missed customer call',
  },
  follow_up: {
    label: 'Follow up',
    description: 'Check in after a visit',
  },
  contact: {
    label: 'General',
    description: 'Offer help and support',
  },
  website: {
    label: 'Website',
    description: 'Share site and contact numbers',
  },
  custom: {
    label: 'Custom',
    description: 'Edit the message below',
  },
};

export type CallingMessageContext = {
  fullName: string;
  daysSinceService?: number | null;
  lastServiceSubType?: string | null;
  deviceBrand?: string | null;
  deviceModel?: string | null;
};

function formatDaysAgo(days: number): string {
  if (days < 30) return `${days} day${days === 1 ? '' : 's'}`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `${months} month${months === 1 ? '' : 's'}`;
  }
  const years = Math.floor(days / 365);
  const remMonths = Math.floor((days % 365) / 30);
  if (remMonths > 0) {
    return `${years} year${years === 1 ? '' : 's'} ${remMonths} month${remMonths === 1 ? '' : 's'}`;
  }
  return `${years} year${years === 1 ? '' : 's'}`;
}

function isMeaningfulEquipment(val?: string | null): boolean {
  if (!val) return false;
  const t = val.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  return lower !== 'not specified' && lower !== 'n/a' && lower !== 'na';
}

function firstEquipmentPart(value?: string | null): string | null {
  if (!isMeaningfulEquipment(value)) return null;
  const part = (value || '').split(',')[0]?.trim();
  return isMeaningfulEquipment(part) ? part : null;
}

export function callingContextFromCustomer(customer: {
  fullName?: string;
  name?: string | null;
  brand?: string;
  model?: string;
  daysSinceService?: number | null;
  lastServiceSubType?: string | null;
}): CallingMessageContext {
  return {
    fullName: whatsappGreetingName(customer.fullName || customer.name, 'there'),
    daysSinceService: customer.daysSinceService ?? null,
    lastServiceSubType: customer.lastServiceSubType ?? null,
    deviceBrand: firstEquipmentPart(customer.brand),
    deviceModel: firstEquipmentPart(customer.model),
  };
}

function brandFooter(brand: DocumentBrand): string {
  const contact = brandContactLines(brand);
  return [
    '—',
    `${contact.brandLabel} Team`,
    waLabeledValue('📞', 'Call (main)', contact.voice.display),
    waLabeledLink('🌐', 'Website', contact.website),
    waLabeledLink('📅', 'Book online', waBrandBookingUrl(getCompanyInfoForBrand(brand).website)),
  ].join('\n');
}

function deviceLine(ctx: CallingMessageContext): string | null {
  if (ctx.deviceBrand && ctx.deviceModel) {
    return `Your purifier: ${ctx.deviceBrand} — ${ctx.deviceModel}`;
  }
  if (ctx.deviceBrand) return `Your purifier: ${ctx.deviceBrand}`;
  return null;
}

function serviceTypeLabel(ctx: CallingMessageContext): string {
  const sub = ctx.lastServiceSubType?.trim();
  if (sub && sub.toLowerCase() !== 'service') return sub;
  return 'RO service';
}

/** 1-year copy from about 11 months; otherwise the 6-month reminder. */
export function waterFilterReminderPeriod(daysSinceService?: number | null): '6m' | '1y' {
  if (daysSinceService != null && daysSinceService >= 330) return '1y';
  return '6m';
}

export function waterFilterServiceColdTemplateName(
  documentBrand: DocumentBrand,
  daysSinceService?: number | null
): string {
  const period = waterFilterReminderPeriod(daysSinceService);
  const suffix = documentBrand === 'elevenro' ? 'ero' : 'hro';
  return `svc_wf_service_${period}_${suffix}_v1`;
}

export function buildWaterFilterServiceReminder(
  ctx: CallingMessageContext,
  documentBrand: DocumentBrand
): string {
  const brandName = getDocumentBrandLabel(documentBrand);
  const period = waterFilterReminderPeriod(ctx.daysSinceService);
  const age = period === '1y' ? '1 year' : '6 months';
  const detail =
    period === '1y'
      ? '💧 For safe drinking water, your water filter needs a service once a year. Filters and the membrane work every day, and yearly service keeps the water clean.'
      : '💧 A 6-month checkup helps keep your drinking water safe. It is a good time to check filters, flow, and taste before the yearly full service.';
  return [
    `Hi ${ctx.fullName} 👋`,
    '',
    `This is ${brandName}. It has been about ${age} since your last water filter service.`,
    '',
    detail,
    '',
    '✨ Ready for clean, safe drinking water? Tap Book now and we will book your water filter service.',
  ].join('\n');
}

/** Which consumable is likely due from days since the last completed visit. */
export function suggestCallingFilterDue(days?: number | null): {
  due: boolean;
  part: string;
  whenLabel: string;
  badge: string;
} {
  if (days == null || days < 90) {
    return { due: false, part: 'service', whenLabel: 'your next RO service', badge: '' };
  }
  if (days >= 365) {
    return { due: true, part: 'RO membrane', whenLabel: 'RO membrane service', badge: 'Membrane due' };
  }
  if (days >= 180) {
    return {
      due: true,
      part: 'carbon filter',
      whenLabel: 'carbon filter service',
      badge: 'Carbon due',
    };
  }
  return { due: true, part: 'prefilter', whenLabel: 'prefilter replacement', badge: 'Prefilter due' };
}

export function filterDueColdTemplateName(documentBrand: DocumentBrand): string {
  return documentBrand === 'elevenro' ? 'filter_due_notice_ero_v1' : 'filter_due_notice_hro_v1';
}

export function buildCallingWhatsAppMessage(
  ctx: CallingMessageContext,
  template: CallingWhatsAppTemplate,
  documentBrand: DocumentBrand
): string {
  const brandName = getDocumentBrandLabel(documentBrand);
  const info = getCompanyInfoForBrand(documentBrand);
  const website = waBrandWebsiteUrl(info.website);
  const bookingUrl = waBrandBookingUrl(info.website);
  const name = ctx.fullName;
  const device = deviceLine(ctx);

  switch (template) {
    case 'water_filter':
      return buildWaterFilterServiceReminder(ctx, documentBrand);

    case 'filter_due': {
      const due = suggestCallingFilterDue(ctx.daysSinceService);
      const lines = [
        `Hi ${name},`,
        `This is an update from ${brandName} regarding your water purifier.`,
        '',
        `Your ${due.part} is due.`,
      ];
      if (ctx.daysSinceService != null && ctx.daysSinceService > 0) {
        lines.push(
          `It's been about ${formatDaysAgo(ctx.daysSinceService)} since your last ${serviceTypeLabel(ctx).toLowerCase()}.`
        );
      }
      lines.push(
        '',
        'Changing it on time keeps the water safe and protects the purifier.',
        ...(device ? ['', device] : []),
        '',
        ...brandExistingCustomerBookLines(documentBrand),
        '',
        ...brandLetterClosingLines(documentBrand, { skipChatHint: true })
      );
      return lines.join('\n');
    }

    case 'service_due': {
      const lines = [
        `Hi ${name},`,
        `This is an update from ${brandName} regarding your water purifier service schedule.`,
        '',
      ];
      if (ctx.daysSinceService != null && ctx.daysSinceService > 0) {
        lines.push(
          `It's been about ${formatDaysAgo(ctx.daysSinceService)} since your last ${serviceTypeLabel(ctx).toLowerCase()}.`,
          ''
        );
      }
      lines.push(
        'Your water purifier service is due. Regular service keeps water safe and the unit running well.',
        ...(device ? ['', device] : []),
        '',
        ...brandExistingCustomerBookLines(documentBrand),
        '',
        ...brandLetterClosingLines(documentBrand, { skipChatHint: true })
      );
      return lines.join('\n');
    }

    case 'easy_booking': {
      const contact = brandContactLines(documentBrand);
      return [
        `Hi ${name},`,
        '',
        `Book your next service with ${brandName}:`,
        '',
        '💬 Reply *BOOK* on this chat — we will ask date & time step by step.',
        waLabeledLink('📅', 'Book online', bookingUrl),
        '',
        ...(device ? [device, ''] : []),
        waLabeledValue('📞', 'Call (main)', contact.voice.display),
        waLabeledLink('🌐', 'Website', contact.website),
        '',
        brandFooter(documentBrand),
      ].join('\n');
    }

    case 'missed_call': {
      const fromLabel =
        documentBrand === 'elevenro' ? 'Eleven RO' : 'Water Filter Service';
      // Same Call us line for both brands (Eleven …3311).
      const callUs = brandPrimaryVoicePhone('elevenro').display;
      return [
        `Hi ${name}, 👋`,
        '',
        `Sorry we missed your call — this is a message from ${fromLabel}.`,
        '',
        'Please reply here to request a callback and we will call you back shortly.',
        '',
        waLabeledValue('📞', 'Call us', callUs),
        `💬 Reply on this chat`,
        '',
        brandFooter(documentBrand),
      ].join('\n');
    }

    case 'follow_up':
      return [
        `Hi ${name},`,
        '',
        `Hope you're doing well! This is ${brandName} checking in after your recent service.`,
        '',
        'Is everything working fine with your water purifier?',
        'Any questions or issues — we’re happy to help.',
        '',
        waLabeledValue('📞', 'Phone', info.phone),
        `💬 Reply to this message`,
        '',
        `Thank you for choosing ${brandName}!`,
        '',
        brandFooter(documentBrand),
      ].join('\n');

    case 'contact':
      return [
        `Hi ${name},`,
        '',
        `This is ${brandName}. We wanted to check if you need any help with your water purifier.`,
        ...(device ? ['', device] : []),
        '',
        'For service, spare parts, or questions:',
        waLabeledValue('📞', 'Phone', info.phone),
        `💬 Reply to this message`,
        waLabeledLink('📅', 'Book online', bookingUrl),
        '',
        brandFooter(documentBrand),
      ].join('\n');

    case 'website':
      return [
        `Hi ${name},`,
        '',
        `Thank you for being a valued ${brandName} customer!`,
        '',
        waLabeledLink('🌐', 'Website', website),
        waLabeledLink('📅', 'Book service', bookingUrl),
        '',
        'For support or inquiries:',
        waLabeledValue('📞', 'Phone', info.phone),
        `💬 WhatsApp: reply here`,
        '',
        brandFooter(documentBrand),
      ].join('\n');

    case 'custom':
    default:
      return [
        `Hi ${name},`,
        '',
        `This is ${brandName}. How can we help you today?`,
        '',
        waLabeledValue('📞', 'Phone', info.phone),
        waLabeledLink('📅', 'Book online', bookingUrl),
        `💬 Reply to this message`,
        '',
        brandFooter(documentBrand),
      ].join('\n');
  }
}

/** Cold {{2}} for a service-due reminder: last visit age, or a generic RO service label. */
export function callingServiceDueWhenLabel(daysSinceService?: number | null): string {
  if (daysSinceService != null && daysSinceService > 0) {
    return `${formatDaysAgo(daysSinceService)} since last service`;
  }
  return 'your RO service';
}

export function callingWhenLabelForTemplate(
  template: CallingWhatsAppTemplate,
  daysSinceService?: number | null
): string {
  if (template === 'filter_due') return suggestCallingFilterDue(daysSinceService).whenLabel;
  if (template === 'service_due') return callingServiceDueWhenLabel(daysSinceService);
  return '';
}

/** General / website / custom copy has no matching Meta template. Cold send would be unrelated. */
export function callingColdTemplateNeedsOpenWindow(template: CallingWhatsAppTemplate): boolean {
  return template === 'contact' || template === 'website' || template === 'custom';
}

/** Meta cold template when Calling free-form fails outside the 24h window. */
export function callingColdTemplateFor(
  template: CallingWhatsAppTemplate,
  customerName: string,
  freeformMessage: string,
  documentBrand: DocumentBrand = 'hydrogenro',
  whenLabel?: string,
  lastServiceDate?: string | null,
  daysSinceService?: number | null
): { name: string; languageCode: string; bodyParams: string[] } {
  const name = whatsappGreetingName(customerName, 'there');
  const when =
    String(whenLabel || '').trim() ||
    'your RO service';
  if (template === 'water_filter') {
    return {
      name: waterFilterServiceColdTemplateName(documentBrand, daysSinceService),
      languageCode: 'en',
      bodyParams: [name],
    };
  }
  if (template === 'filter_due') {
    const part = String(whenLabel || '').trim() || 'filter replacement';
    return {
      name: filterDueColdTemplateName(documentBrand),
      languageCode: 'en',
      bodyParams: [name, part],
    };
  }
  if (template === 'service_due') {
    // Prefer letter v4 (Book now QR) → v3 → … via cold fallback.
    return {
      name: resolveBrandLetterTemplateName('service_due', documentBrand, 'v4'),
      languageCode: 'en',
      bodyParams: [name, when],
    };
  }
  if (template === 'follow_up') {
    return {
      name: WA_COLD.service_reminder.name,
      languageCode: WA_COLD.service_reminder.language,
      bodyParams: WA_COLD.service_reminder.bodyParams(name, 'after your recent service'),
    };
  }
  if (template === 'easy_booking') {
    // Dual-brand booking CTA (*_ero_cta / *_hro_cta). Falls back if not yet APPROVED at send time.
    const booking = resolveBookingCta('book_existing_customer', documentBrand, name);
    return {
      name: booking.name,
      languageCode: booking.language,
      bodyParams: booking.bodyParams,
    };
  }
  if (template === 'missed_call') {
    const cold = resolveColdMissedCall(
      name,
      documentBrand,
      formatLastServiceDateLabel(lastServiceDate)
    );
    return {
      name: cold.name,
      languageCode: cold.languageCode,
      bodyParams: cold.bodyParams,
    };
  }
  if (template === 'contact' || template === 'website') {
    return {
      name: WA_COLD.general_notice.name,
      languageCode: WA_COLD.general_notice.language,
      bodyParams: WA_COLD.general_notice.bodyParams(name),
    };
  }
  const notice =
    String(freeformMessage || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'please reply on this chat';
  return {
    name: WA_COLD.general_notice.name,
    languageCode: WA_COLD.general_notice.language,
    bodyParams: WA_COLD.general_notice.bodyParams(name, notice),
  };
}
