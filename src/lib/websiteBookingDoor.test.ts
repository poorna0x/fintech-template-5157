import { beforeEach, describe, expect, it } from 'vitest';
import {
  capturePublicBookingVia,
  jobBookedViaQr,
  jobBookedViaWebsite,
  jobBookingVia,
  markPublicSiteVisit,
  markWebsiteBookDoor,
  publicBookingVia,
} from './websiteBookingDoor';

describe('website booking door', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/book');
    Object.defineProperty(document, 'referrer', { configurable: true, get: () => '' });
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0',
    });
  });

  it('treats a direct open of /book as a sticker', () => {
    expect(publicBookingVia()).toBe('qr');
  });

  it('treats a site Book tap as the website', () => {
    markWebsiteBookDoor();
    expect(publicBookingVia()).toBe('website');
  });

  it('treats a prior website page visit as the website', () => {
    markPublicSiteVisit();
    expect(publicBookingVia()).toBe('website');
  });

  it('treats a Google referrer as the website', () => {
    Object.defineProperty(document, 'referrer', {
      configurable: true,
      get: () => 'https://www.google.com/',
    });
    expect(publicBookingVia()).toBe('website');
  });

  it('treats a WhatsApp in-app browser as the website', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 WhatsApp/2.24.1',
    });
    expect(publicBookingVia()).toBe('website');
  });

  it('treats from=qr as a sticker even after a site visit', () => {
    markPublicSiteVisit();
    window.history.replaceState({}, '', '/book?from=qr');
    expect(publicBookingVia()).toBe('qr');
  });

  it('keeps an old /go homepage scan as QR after Book now', () => {
    window.history.replaceState({}, '', '/?from=qr');
    markPublicSiteVisit();
    markWebsiteBookDoor();
    window.history.replaceState({}, '', '/book');
    expect(publicBookingVia()).toBe('qr');
  });

  it('freezes the first /book classification for the tab', () => {
    expect(capturePublicBookingVia()).toBe('qr');
    markPublicSiteVisit();
    expect(publicBookingVia()).toBe('qr');
  });

  it('shows QR only when the saved booking says qr', () => {
    expect(
      jobBookedViaQr([{ lead_source: 'Website (HydrogenRO)', booking_via: 'qr' }])
    ).toBe(true);
    expect(
      jobBookedViaQr([{ lead_source: 'Website (ElevenRO)', booking_via: 'website' }])
    ).toBe(false);
    expect(jobBookedViaQr([{ lead_source: 'Website (HydrogenRO)' }])).toBe(false);
    expect(
      jobBookedViaQr('[{"lead_source":"Website (HydrogenRO)","booking_via":"qr"}]')
    ).toBe(true);
    expect(
      jobBookedViaWebsite([{ lead_source: 'Website (HydrogenRO)', booking_via: 'website' }])
    ).toBe(true);
    expect(jobBookingVia([{ booking_via: 'website' }])).toBe('website');
  });
});
