import type { Bill } from '@/types';
import type { DocumentBrand } from '@/lib/service-brands';
import { resolveSupabaseAccessTokenForApi } from '@/lib/ensureSupabaseSession';
import { generateDocumentPdfVerifyCode } from '@/lib/documentPdfAuthenticity';
import { withDocumentAcceptPreviewWatermark } from '@/lib/documentAcceptPreview';
import {
  buildGeneratorEmailPayload,
  buildGeneratorPdfHtml,
  type GeneratorDocumentEmailKind,
} from '@/lib/send-generator-document-email';

export type DocumentShareChannel = 'email' | 'whatsapp' | 'both';

export async function queueDocumentShare(opts: {
  channel: DocumentShareChannel;
  kind: GeneratorDocumentEmailKind;
  bill: Bill;
  brand: DocumentBrand;
  emails: string[];
  phones: string[];
  caption?: string;
  emailMessage?: string;
  dueDateIso?: string;
  documentLabel: string;
  customerName: string;
  customerLabel: string;
  requireAccept?: boolean;
  preferCold?: boolean;
}): Promise<{ ok: true; jobId?: string } | { ok: false; error: string }> {
  const verifyCode = generateDocumentPdfVerifyCode();
  const original = buildGeneratorPdfHtml(opts.kind, opts.bill, verifyCode);
  let previewHtml = '';
  let previewVerifyCode = '';
  if (opts.requireAccept) {
    previewVerifyCode = generateDocumentPdfVerifyCode();
    const preview = buildGeneratorPdfHtml(opts.kind, opts.bill, previewVerifyCode);
    previewHtml = withDocumentAcceptPreviewWatermark(preview.html);
  }

  const wantEmail = opts.channel === 'email' || opts.channel === 'both';
  const email = wantEmail
    ? buildGeneratorEmailPayload({
        kind: opts.kind,
        bill: opts.bill,
        brand: opts.brand,
        recipientEmails: opts.emails,
        customMessage: opts.emailMessage,
        dueDateIso: opts.dueDateIso,
        filename: original.filename,
      })
    : null;
  if (wantEmail && !opts.requireAccept && !email) {
    return { ok: false, error: 'Add at least one valid email address' };
  }

  const token = await resolveSupabaseAccessTokenForApi();
  if (!token) return { ok: false, error: 'Could not verify your session. Please try again.' };

  const res = await fetch('/.netlify/functions/document-share-background', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      channel: opts.channel,
      kind: opts.kind,
      brand: opts.brand,
      filename: original.filename,
      pdfHtml: original.html,
      previewHtml,
      requireAccept: Boolean(opts.requireAccept),
      verifyCode,
      previewVerifyCode,
      emails: opts.emails,
      phones: opts.phones,
      caption: opts.caption || '',
      preferCold: Boolean(opts.preferCold),
      customerId: opts.bill.customer?.id || null,
      customerName: opts.customerName,
      customerLabel: opts.customerLabel,
      documentRef: opts.bill.billNumber,
      documentLabel: opts.documentLabel,
      email,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (res.status === 202 || res.ok) {
    return { ok: true, jobId: data.jobId };
  }
  return { ok: false, error: data.error || 'Could not start the send' };
}
