const DOOR_KEY = 'hro_book_door';
const SITE_VISIT_KEY = 'hro_site_visit';

export type PublicBookingVia = 'website' | 'qr';

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

function qrAlreadyMarked(): boolean {
  return readSession(DOOR_KEY) === 'qr' || queryMarksQr();
}

/** Call this when a person taps Book on the website, before opening /book. */
export function markWebsiteBookDoor(): void {
  if (qrAlreadyMarked()) {
    writeSession(DOOR_KEY, 'qr');
    return;
  }
  writeSession(DOOR_KEY, 'site');
}

/** Old /go stickers land on the homepage with from=qr. Keep that mark for this tab. */
export function markQrBookDoor(): void {
  writeSession(DOOR_KEY, 'qr');
}

/** Any public page other than /book means this session started on the website. */
export function markPublicSiteVisit(): void {
  if (qrAlreadyMarked()) {
    writeSession(DOOR_KEY, 'qr');
    return;
  }
  writeSession(SITE_VISIT_KEY, '1');
}

function queryMarksQr(): boolean {
  try {
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/qr') return true;
    const q = new URLSearchParams(window.location.search);
    const raw = (q.get('from') || q.get('via') || q.get('src') || '').trim().toLowerCase();
    return raw === 'qr' || raw === 'sticker';
  } catch {
    return false;
  }
}

function queryMarksWebsite(): boolean {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('gclid') || q.get('fbclid') || q.get('utm_source') || q.get('utm_medium')) {
      return true;
    }
    const raw = (q.get('from') || q.get('via') || q.get('src') || '').trim().toLowerCase();
    return raw === 'website' || raw === 'site' || raw === 'web';
  } catch {
    return false;
  }
}

function referrerBookingVia(): PublicBookingVia | null {
  try {
    const ref = document.referrer;
    if (!ref) return null;
    const url = new URL(ref);
    if (url.host === window.location.host) return 'website';
    const host = url.hostname.toLowerCase();
    if (
      /(^|\.)google\./.test(host) ||
      host.includes('bing.') ||
      host.includes('yahoo.') ||
      host.includes('duckduckgo.') ||
      host.includes('facebook.') ||
      host.includes('instagram.') ||
      host.includes('youtube.') ||
      host.includes('whatsapp.') ||
      host === 'wa.me' ||
      host === 'l.wl.co' ||
      host.endsWith('.whatsapp.net')
    ) {
      return 'website';
    }
    return null;
  } catch {
    return null;
  }
}

function detectPublicBookingVia(): PublicBookingVia {
  if (queryMarksQr()) return 'qr';
  if (queryMarksWebsite()) return 'website';

  const door = readSession(DOOR_KEY);
  if (door === 'site') return 'website';
  if (door === 'qr') return 'qr';

  if (readSession(SITE_VISIT_KEY) === '1') return 'website';

  const fromReferrer = referrerBookingVia();
  if (fromReferrer) return fromReferrer;

  try {
    const ua = navigator.userAgent || '';
    if (/WhatsApp|Instagram|FBAN|FBAV|Line\//i.test(ua)) return 'website';
  } catch {
    /* ignore */
  }

  // Printed QR stickers open /book with no site visit and no referrer.
  return 'qr';
}

/** Freeze website vs QR for this tab as soon as /book opens. */
export function capturePublicBookingVia(): PublicBookingVia {
  const via = detectPublicBookingVia();
  writeSession(DOOR_KEY, via === 'website' ? 'site' : 'qr');
  return via;
}

/**
 * Public /book submit. Uses the frozen door when present, otherwise detects
 * from the current page, referrer, and whether this tab already visited the site.
 */
export function publicBookingVia(): PublicBookingVia {
  return detectPublicBookingVia();
}

function requirementRows(requirements: unknown): Array<Record<string, unknown>> {
  let value = requirements;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (Array.isArray(value)) {
    return value.filter((row) => row && typeof row === 'object') as Array<Record<string, unknown>>;
  }
  if (value && typeof value === 'object') return [value as Record<string, unknown>];
  return [];
}

export function jobBookingVia(requirements: unknown): PublicBookingVia | null {
  for (const row of requirementRows(requirements)) {
    const via = String(row.booking_via || '')
      .trim()
      .toLowerCase();
    if (via === 'qr' || via === 'website') return via;
  }
  return null;
}

/** True only when this public booking was opened from the sticker / QR path. */
export function jobBookedViaQr(requirements: unknown): boolean {
  return jobBookingVia(requirements) === 'qr';
}

export function jobBookedViaWebsite(requirements: unknown): boolean {
  return jobBookingVia(requirements) === 'website';
}

export function normalizeBookingVia(raw: unknown): PublicBookingVia | null {
  const via = String(raw || '')
    .trim()
    .toLowerCase();
  if (via === 'qr' || via === 'website') return via;
  return null;
}
