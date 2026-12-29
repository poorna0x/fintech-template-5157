import type { Bill } from '@/types';
import type { DocumentBrand } from '@/lib/service-brands';
import { resolveSupabaseAccessTokenForApi } from '@/lib/ensureSupabaseSession';
import { generateDocumentPdfVerifyCode, todayYmdIst } from '@/lib/documentPdfAuthenticity';
import { withDocumentAcceptPreviewWatermark } from '@/lib/documentAcceptPreview';
import {
  buildGeneratorEmailPayload,
  buildGeneratorPdfHtml,
  type GeneratorDocumentEmailKind,
} from '@/lib/send-generator-document-email';
import {
  buildAdminEmail,
  createEmptyBookingForm,
  getDefaultDocumentMessage,
  type AdminDocumentEmailData,
} from '@/lib/admin-email-templates';
import { formatRecipientsForEmailApi, normalizeRecipientList } from '@/lib/email-recipients';
import { billToAmcPdfData, generateAMCHTML, type AMCPDFOptions } from '@/lib/amc-pdf-generator';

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

function formatAmcInrAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return `₹${amount.toLocaleString('en-IN')}`;
}

function buildAmcEmailPayload(opts: {
  bill: Bill;
  brand: DocumentBrand;
  emails: string[];
  customMessage?: string;
  endDateIso: string;
  filename: string;
}): { to: string; subject: string; html: string; text: string; templateType: 'amc_document' } | null {
  const recipients = normalizeRecipientList(opts.emails);
  const to = formatRecipientsForEmailApi(recipients);
  if (!to) return null;
  const message = (opts.customMessage || getDefaultDocumentMessage('amc_document')).trim();
  const documentData: AdminDocumentEmailData = {
    documentBrand: opts.brand,
    customerName: opts.bill.customer?.name || opts.bill.customer?.fullName || 'Customer',
    documentRef: opts.bill.billNumber,
    amount: formatAmcInrAmount(opts.bill.totalAmount),
    dueDate: opts.endDateIso,
    message,
    customSubject: '',
  };
  const emailPreview = buildAdminEmail('amc_document', createEmptyBookingForm(opts.brand), documentData, {
    attachmentNames: [opts.filename],
  });
  return {
    to,
    subject: emailPreview.subject,
    html: emailPreview.html,
    text: emailPreview.text,
    templateType: 'amc_document',
  };
}

export async function queueAmcShare(opts: {
  channel: DocumentShareChannel;
  bill: Bill;
  brand: DocumentBrand;
  emails: string[];
  phones: string[];
  caption?: string;
  emailMessage?: string;
  endDateIso: string;
  pdfOptions?: AMCPDFOptions;
  customerName: string;
  customerLabel: string;
  requireAccept?: boolean;
  preferCold?: boolean;
}): Promise<{ ok: true; jobId?: string } | { ok: false; error: string }> {
  const verifyCode = generateDocumentPdfVerifyCode();
  const generatedOnYmd = todayYmdIst();
  const filename = `AMC_${String(opts.bill.billNumber || 'agreement').replace(/\s+/g, '_')}.pdf`;
  const pdfHtml = generateAMCHTML(billToAmcPdfData(opts.bill), {
    ...opts.pdfOptions,
    authenticityVerifyCode: verifyCode,
    authenticityGeneratedOnYmd: generatedOnYmd,
  });
  let previewHtml = '';
  let previewVerifyCode = '';
  if (opts.requireAccept) {
    previewVerifyCode = generateDocumentPdfVerifyCode();
    previewHtml = withDocumentAcceptPreviewWatermark(
      generateAMCHTML(billToAmcPdfData(opts.bill), {
        ...opts.pdfOptions,
        authenticityVerifyCode: previewVerifyCode,
        authenticityGeneratedOnYmd: generatedOnYmd,
      })
    );
  }

  const wantEmail = opts.channel === 'email' || opts.channel === 'both';
  const email = wantEmail
    ? buildAmcEmailPayload({
        bill: opts.bill,
        brand: opts.brand,
        emails: opts.emails,
        customMessage: opts.emailMessage,
        endDateIso: opts.endDateIso,
        filename,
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
      kind: 'amc',
      brand: opts.brand,
      filename,
      pdfHtml,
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
      documentLabel: 'AMC agreement',
      email,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (res.status === 202 || res.ok) {
    return { ok: true, jobId: data.jobId };
  }
  return { ok: false, error: data.error || 'Could not start the send' };
}
