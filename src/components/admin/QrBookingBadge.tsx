/** Small mark on a job that was booked from the printed QR sticker. */
export function QrBookingBadge() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded bg-sky-100 px-1.5 py-0.5 align-middle text-[10px] font-semibold leading-none tracking-wide text-sky-800">
      QR
    </span>
  );
}

/** Small mark on a job that was booked from the public website. */
export function WebsiteBookingBadge() {
  return (
    <span className="ml-1.5 inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 align-middle text-[10px] font-semibold leading-none tracking-wide text-emerald-800">
      Website
    </span>
  );
}

export function BookingViaBadge({ via }: { via: 'website' | 'qr' | null | undefined }) {
  if (via === 'qr') return <QrBookingBadge />;
  if (via === 'website') return <WebsiteBookingBadge />;
  return null;
}
