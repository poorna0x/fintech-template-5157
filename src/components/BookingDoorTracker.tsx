import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import {
  capturePublicBookingVia,
  markPublicSiteVisit,
  markQrBookDoor,
} from '@/lib/websiteBookingDoor';

/** Remember whether this tab started on the website or opened /book directly. */
export function BookingDoorTracker() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    const path = pathname.replace(/\/+$/, '') || '/';
    if (
      path.startsWith('/admin') ||
      path.startsWith('/technician') ||
      path.startsWith('/settings')
    ) {
      return;
    }
    const params = new URLSearchParams(search);
    const from = (params.get('from') || params.get('via') || params.get('src') || '')
      .trim()
      .toLowerCase();
    if (from === 'qr' || from === 'sticker' || path === '/qr' || path === '/go' || path === '/go2') {
      markQrBookDoor();
    }
    if (path === '/book' || path === '/qr') {
      capturePublicBookingVia();
      return;
    }
    markPublicSiteVisit();
  }, [pathname, search]);

  return null;
}
