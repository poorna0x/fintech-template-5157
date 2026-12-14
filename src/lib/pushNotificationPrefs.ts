export const ADMIN_PUSH_CATEGORIES = [
  'whatsapp_inbound',
  'job_status',
  'customer_calls',
  'wrong_line',
  'tech_search',
  'mock_location',
  'tech_messages',
  'tech_dismiss_acks',
  'reminders',
  'cash_check',
  'expense_technician',
  'expense_business',
  'day_summary',
  'new_booking',
  'parts_reminder',
  'privacy_request',
  'job_application',
  'gst_payment',
  'document_share',
] as const;

export const TECH_PUSH_CATEGORIES = [
  'job_assigned',
  'job_unassigned',
  'job_nudges',
  'office_messages',
  'otp_request',
  'location_ping',
  'parts_reminder',
  'bill_reminders',
  'cash_handover',
  'wrong_line',
  'pay_qr_screenshot',
  'worked_hours',
  'job_reviews',
] as const;

/** Scheduled evening / morning messages, per admin phone. */
export const ADMIN_NIGHT_ROUTINE_CATEGORIES = [
  'cash_check',
  'expense_technician',
  'expense_business',
  'day_summary',
  'parts_reminder',
] as const satisfies readonly AdminPushCategory[];

/** Scheduled evening / morning messages, per technician phone. */
export const TECH_NIGHT_ROUTINE_CATEGORIES = [
  'worked_hours',
  'cash_handover',
  'parts_reminder',
] as const satisfies readonly TechPushCategory[];

export type AdminPushCategory = (typeof ADMIN_PUSH_CATEGORIES)[number];
export type TechPushCategory = (typeof TECH_PUSH_CATEGORIES)[number];

export type AdminPushPrefs = Record<AdminPushCategory, boolean>;
export type TechPushPrefs = Record<TechPushCategory, boolean>;

export const ADMIN_PUSH_LABELS: Record<AdminPushCategory, { label: string; description: string }> = {
  whatsapp_inbound: {
    label: 'WhatsApp inbox',
    description:
      'When a customer sends a WhatsApp message (Admin APK push). Off = this phone stays quiet for WhatsApp; other phones still get it if their toggle is on.',
  },
  job_status: {
    label: 'Job status updates',
    description:
      'On the way, completed, OTP entered, bill missing, brand sticker skipped, late bill/payment photos, tech-created jobs.',
  },
  customer_calls: {
    label: 'Customer call alerts (incl. missed)',
    description:
      'Push when a customer rings a tech/admin phone, or an admin misses a known customer call. Keep this ON for call alerts. If no phone has it on, search-alert phones are used as a fallback.',
  },
  wrong_line: {
    label: 'Wrong company-line calls',
    description:
      'Push when a technician dials a known customer from a non-company SIM. Off = this admin phone stops those alerts.',
  },
  tech_search: {
    label: 'Technician customer search',
    description: 'When a technician searches customers in the app. Separate from customer call alerts.',
  },
  mock_location: {
    label: 'Mock location',
    description: 'When a technician phone reports a mock location. The live map keeps the last genuine pin.',
  },
  tech_messages: {
    label: 'Technician message replies & opens',
    description:
      'When a technician replies to an office message, or taps open a Message technician alert.',
  },
  tech_dismiss_acks: {
    label: 'Technician saw notification',
    description:
      'Silent (no sound) ping when a technician clears a push (“saw the notification”). Off = this phone stops those acks.',
  },
  reminders: {
    label: 'Reminders & pending payments',
    description: 'Daily reminder and pending payment due alerts.',
  },
  cash_check: {
    label: 'Cash handover questions',
    description: '9:00 PM and next-morning Yes/No: has this technician handed over the cash?',
  },
  expense_technician: {
    label: 'Technician expense check',
    description: '9:15 PM: were all technician expenses for today added in Payments?',
  },
  expense_business: {
    label: 'Business expense check',
    description: '9:15 PM: were all business expenses for today added in Payments?',
  },
  day_summary: {
    label: 'Evening day summary',
    description: '10:00 PM: jobs completed, collections, and open jobs count.',
  },
  new_booking: {
    label: 'New booking',
    description: 'Instant alert when someone books on the website or WhatsApp.',
  },
  parts_reminder: {
    label: 'Parts check',
    description: '10:10 PM Yes/No: were today\'s parts logged? No asks once more the next morning.',
  },
  job_application: {
    label: 'Job applications',
    description: 'When someone applies on the Eleven RO careers page.',
  },
  privacy_request: {
    label: 'Privacy / data requests',
    description:
      'When a customer submits access, delete, correction, or grievance via /privacy-request.',
  },
  gst_payment: {
    label: 'GST payment reminder',
    description:
      '9:00 AM on the 1st and 8th, only if a GST invoice was issued last month. Pay GST before the 10th.',
  },
  document_share: {
    label: 'Document send failed',
    description: 'When a bill, quotation, or invoice fails to send on email or WhatsApp, with Retry on the notification.',
  },
};

export const TECH_PUSH_LABELS: Record<TechPushCategory, { label: string; description: string }> = {
  job_assigned: {
    label: 'Job assign / reassign',
    description: 'New job assigned, reassigned to them, or job details updated.',
  },
  job_unassigned: {
    label: 'Job unassign / removed',
    description: 'Job unassigned from them, or moved to another technician.',
  },
  job_nudges: {
    label: 'Job nudges',
    description: '“Are you going?”, “Call customer”, start-job prompts.',
  },
  office_messages: {
    label: 'Office messages',
    description: 'Messages from admin with inline reply.',
  },
  otp_request: {
    label: 'OTP requests',
    description: 'When admin asks for customer OTP at start of work.',
  },
  location_ping: {
    label: 'Location ping',
    description: 'When admin requests live location update.',
  },
  parts_reminder: {
    label: 'Parts reminder',
    description: '10:10 PM reminder to log parts after completing jobs.',
  },
  bill_reminders: {
    label: 'Bill photo reminders',
    description: 'When bill photo is missing after job completion.',
  },
  cash_handover: {
    label: 'Cash handover reminder',
    description: 'Ask this phone to hand cash over to the office (evening No, and the morning reminder).',
  },
  wrong_line: {
    label: 'Wrong company-line reminder',
    description:
      'When this phone dials a customer from a non-company SIM: warn the tech and notify admins. Off = no wrong-line alerts from this phone (still needs “Detect calls” on to detect).',
  },
  pay_qr_screenshot: {
    label: 'Pay QR payment screenshots',
    description:
      'When you send a pay QR on WhatsApp, customer photos for the next 30 minutes are pushed to this phone.',
  },
  worked_hours: {
    label: 'Daily worked hours',
    description:
      '9:00 PM summary: hours from first Start Work to last job completed, driving km, and drive time from last completed job back to office.',
  },
  job_reviews: {
    label: 'Customer reviews',
    description: 'When a customer submits a star rating after your visit.',
  },
};

export function defaultAdminPushPrefs(): AdminPushPrefs {
  return Object.fromEntries(ADMIN_PUSH_CATEGORIES.map((k) => [k, true])) as AdminPushPrefs;
}

export function defaultTechPushPrefs(): TechPushPrefs {
  return Object.fromEntries(TECH_PUSH_CATEGORIES.map((k) => [k, true])) as TechPushPrefs;
}

export function normalizeAdminPushPrefs(raw: unknown): AdminPushPrefs {
  const base = defaultAdminPushPrefs();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of ADMIN_PUSH_CATEGORIES) {
    if (key in (raw as Record<string, unknown>)) {
      base[key] = (raw as Record<string, boolean>)[key] !== false;
    }
  }
  return base;
}

export function normalizeTechPushPrefs(raw: unknown): TechPushPrefs {
  const base = defaultTechPushPrefs();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of TECH_PUSH_CATEGORIES) {
    if (key in (raw as Record<string, unknown>)) {
      base[key] = (raw as Record<string, boolean>)[key] !== false;
    }
  }
  return base;
}

export function countEnabledPrefs(prefs: Record<string, boolean>): number {
  return Object.values(prefs).filter(Boolean).length;
}
