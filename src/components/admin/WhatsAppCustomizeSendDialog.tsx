import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { resolveCustomerSendBrand } from '@/lib/admin-email-sources';
import {
  sendCallingWhatsAppOne,
  sleepMs,
  type CallingDeliveryMode,
} from '@/lib/callingBulkWhatsApp';
import {
  buildCallingOutboundItem,
  callingWhatsAppJobFinished,
  queueCallingWhatsAppJob,
  watchCallingWhatsAppJob,
} from '@/lib/callingWhatsAppBackground';
import {
  buildCallingWhatsAppMessage,
  CALLING_WA_TEMPLATE_META,
  CALLING_WA_TEMPLATE_ORDER,
  callingColdTemplateFor,
  callingColdTemplateNeedsOpenWindow,
  callingContextFromCustomer,
  callingWhenLabelForTemplate,
  type CallingMessageContext,
  type CallingWhatsAppTemplate,
} from '@/lib/calling-whatsapp-templates';
import type { DocumentBrand } from '@/lib/service-brands';
import { getDocumentBrandLabel } from '@/lib/service-brands';
import {
  normalizePhoneDigits,
  resolveWhatsAppPhone,
  type WhatsAppPhoneTarget,
} from '@/lib/whatsappPhoneTarget';
import type { WhatsAppSendSource } from '@/lib/whatsappCrmSettings';
import { useWhatsAppCloudApiGate } from '@/hooks/useWhatsAppCloudApiGate';

export type WhatsAppCustomizeSendDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  customerName: string;
  customerId?: string | null;
  primaryPhone?: string | null;
  alternatePhone?: string | null;
  defaultBrand?: DocumentBrand;
  source: WhatsAppSendSource;
  defaultTemplate?: CallingWhatsAppTemplate;
  templateOptions?: CallingWhatsAppTemplate[];
  messageContext?: CallingMessageContext;
  /** Pre-built message (skips auto template until reset) */
  initialMessage?: string;
  /** Meta cold template var {{2}} for service reminders */
  serviceWhenLabel?: string;
  /** Last completed service date for missed-call cold templates */
  lastServiceDate?: string | null;
  /** Show editable when-label field (service reminders) */
  showWhenLabelField?: boolean;
  /** Calling page: server records WhatsApp in call history after send. */
  recordCalling?: boolean;
  reminderId?: string | null;
  reminderNote?: string | null;
  onSent?: (payload: { phone: string; message: string; via: string }) => void | Promise<void>;
};

export function WhatsAppCustomizeSendDialog({
  open,
  onOpenChange,
  title = 'Send WhatsApp',
  description,
  customerName,
  customerId,
  primaryPhone,
  alternatePhone,
  defaultBrand = 'hydrogenro',
  source,
  defaultTemplate = 'service_due',
  templateOptions = CALLING_WA_TEMPLATE_ORDER,
  messageContext,
  initialMessage,
  serviceWhenLabel: initialWhenLabel,
  lastServiceDate,
  showWhenLabelField = false,
  recordCalling = false,
  reminderId = null,
  reminderNote = null,
  onSent,
}: WhatsAppCustomizeSendDialogProps) {
  const { cloudApiOn } = useWhatsAppCloudApiGate(source);
  const [brand, setBrand] = useState<DocumentBrand>(defaultBrand);
  const [lastServiceBrand, setLastServiceBrand] = useState<DocumentBrand | null>(null);
  const [brandLoading, setBrandLoading] = useState(false);
  const [phoneTarget, setPhoneTarget] = useState<WhatsAppPhoneTarget>('primary');
  const [customPhone, setCustomPhone] = useState('');
  const [template, setTemplate] = useState<CallingWhatsAppTemplate>(defaultTemplate);
  const [message, setMessage] = useState('');
  const [messageTouched, setMessageTouched] = useState(false);
  const [whenLabel, setWhenLabel] = useState(
    initialWhenLabel || callingWhenLabelForTemplate(defaultTemplate, messageContext?.daysSinceService) || 'your RO service'
  );
  const [whenLabelTouched, setWhenLabelTouched] = useState(false);
  const [deliveryMode, setDeliveryMode] = useState<CallingDeliveryMode>('api');
  const [sending, setSending] = useState(false);

  const ctx = useMemo(
    () =>
      messageContext || {
        fullName: customerName,
      },
    [messageContext, customerName]
  );

  const primaryDigits = normalizePhoneDigits(primaryPhone || '');
  const alternateDigits = normalizePhoneDigits(alternatePhone || '');

  useEffect(() => {
    if (!open) return;
    setTemplate(defaultTemplate);
    setMessageTouched(Boolean(initialMessage?.trim()));
    setMessage(initialMessage?.trim() || '');
    setWhenLabel(
      initialWhenLabel ||
        callingWhenLabelForTemplate(defaultTemplate, messageContext?.daysSinceService) ||
        'your RO service'
    );
    setWhenLabelTouched(false);
    setPhoneTarget(primaryDigits.length >= 10 ? 'primary' : alternateDigits.length >= 10 ? 'alternate' : 'custom');
    setCustomPhone('');
    // Cloud API master off → phone WhatsApp only (same as pre-Cloud CRM).
    setDeliveryMode(cloudApiOn ? 'api' : 'wa_me');
    setBrand(defaultBrand);
  }, [open, defaultTemplate, initialMessage, initialWhenLabel, defaultBrand, primaryDigits, alternateDigits, cloudApiOn]);

  useEffect(() => {
    if (!cloudApiOn && deliveryMode !== 'wa_me') {
      setDeliveryMode('wa_me');
    }
  }, [cloudApiOn, deliveryMode]);

  useEffect(() => {
    if (!open || !customerId) {
      setBrand(defaultBrand);
      setLastServiceBrand(null);
      return;
    }
    let cancelled = false;
    setBrandLoading(true);
    resolveCustomerSendBrand(customerId)
      .then(({ sendBrand, lastServiceBrand: last }) => {
        if (cancelled) return;
        setBrand(sendBrand);
        setLastServiceBrand(last);
      })
      .catch(() => {
        if (!cancelled) setBrand(defaultBrand);
      })
      .finally(() => {
        if (!cancelled) setBrandLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, customerId, defaultBrand]);

  useEffect(() => {
    if (!open || messageTouched) return;
    setMessage(buildCallingWhatsAppMessage(ctx, template, brand));
  }, [open, ctx, template, brand, messageTouched]);

  useEffect(() => {
    if (!open || whenLabelTouched) return;
    const next = callingWhenLabelForTemplate(template, ctx.daysSinceService);
    if (next) setWhenLabel(next);
    else if (initialWhenLabel) setWhenLabel(initialWhenLabel);
  }, [open, template, ctx.daysSinceService, whenLabelTouched, initialWhenLabel]);

  const reminderOnly = templateOptions.length === 1 && templateOptions[0] === 'water_filter';

  const brandHint = useMemo(() => {
    if (brandLoading) return 'Loading last service brand…';
    if (lastServiceBrand) {
      const lastLabel = getDocumentBrandLabel(lastServiceBrand);
      if (brand === lastServiceBrand) {
        return `Using last service brand (${lastLabel}). Change below if needed.`;
      }
      return `Last served: ${lastLabel}. Currently ${getDocumentBrandLabel(brand)}.`;
    }
    return `Sending as ${getDocumentBrandLabel(brand)}. Change brand below.`;
  }, [brandLoading, lastServiceBrand, brand]);

  const coldPreview = useMemo(() => {
    if (callingColdTemplateNeedsOpenWindow(template)) {
      return 'No matching cold template — customer must message first';
    }
    const cold = callingColdTemplateFor(
      template,
      customerName,
      message,
      brand,
      whenLabel,
      lastServiceDate,
      ctx.daysSinceService
    );
    if (!cold.bodyParams.length) return cold.name;
    return `${cold.name}: ${cold.bodyParams.join(' · ')}`;
  }, [template, customerName, message, brand, whenLabel, lastServiceDate]);

  const handleSend = async () => {
    const resolved = resolveWhatsAppPhone({
      primaryPhone,
      alternatePhone,
      target: phoneTarget,
      customPhone,
    });
    if (!resolved.phone) {
      toast.error(resolved.error || 'Invalid phone');
      return;
    }
    const text = message.trim();
    if (!text) {
      toast.error('Message is empty');
      return;
    }

    setSending(true);
    try {
      if (deliveryMode === 'wa_me') {
        const result = await sendCallingWhatsAppOne({
          customer: {
            id: customerId || '',
            fullName: customerName,
            phone: resolved.phone,
            daysSinceService: ctx.daysSinceService,
            lastServiceDate,
          },
          toPhone: resolved.phone,
          message: text,
          template,
          brand,
          deliveryMode,
          source,
          serviceWhenLabel: whenLabel,
          lastServiceDate,
        });
        if (!result.ok) {
          toast.error(result.error || 'Send failed');
          return;
        }
        await onSent?.({
          phone: resolved.phone,
          message: text,
          via: result.via,
        });
        onOpenChange(false);
        toast.success('Opened phone WhatsApp');
        return;
      }

      const notifySent = onSent;
      const sentPhone = resolved.phone;
      const sentText = text;
      onOpenChange(false);
      toast.success('WhatsApp is sending. You can close the app.');
      setSending(false);

      void (async () => {
        const queued = await queueCallingWhatsAppJob({
          source,
          recordCalling,
          reminderId,
          reminderNote,
          items: [
            buildCallingOutboundItem({
              customerId,
              customerName,
              phone: sentPhone,
              message: sentText,
              template,
              brand,
              daysSinceService: ctx.daysSinceService,
              lastServiceDate,
              serviceWhenLabel: whenLabel,
            }),
          ],
        });
        if (queued.ok === false) {
          toast.error(queued.error);
          return;
        }
        const job = await watchCallingWhatsAppJob(queued.jobId);
        if (!job) {
          toast.error('WhatsApp send did not start. Try again.');
          return;
        }
        if (!callingWhatsAppJobFinished(job.status)) {
          toast.message('WhatsApp is still sending on the server.');
          return;
        }
        const row = job.results[0];
        if (row?.status === 'sent') {
          await notifySent?.({
            phone: sentPhone,
            message: sentText,
            via: 'api',
          });
          toast.success(row.detail?.includes('template') ? 'Sent via cold template' : 'Sent via WhatsApp API');
        } else {
          toast.error(row?.detail || job.error || 'WhatsApp send failed');
        }
      })();
      return;
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex w-[calc(100vw-1rem)] max-w-lg min-w-0 max-h-[min(92dvh,900px)] flex-col gap-3 overflow-hidden rounded-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-h-[90vh] sm:w-full sm:rounded-lg sm:p-6 max-sm:!bottom-0 max-sm:!left-0 max-sm:!right-0 max-sm:!top-auto max-sm:!h-auto max-sm:!max-h-[min(92dvh,100dvh)] max-sm:!w-full max-sm:!max-w-none max-sm:!translate-x-0 max-sm:!translate-y-0 max-sm:!rounded-b-none max-sm:!rounded-t-2xl">
        <DialogHeader className="shrink-0 space-y-1 pr-10 text-left">
          <DialogTitle className="text-base sm:text-lg">{title}</DialogTitle>
          <DialogDescription asChild>
            <span className="block break-words">
              {description || (
                <>
                  To <span className="font-medium text-foreground">{customerName}</span>
                  {!cloudApiOn ? (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Cloud API is off — opens phone WhatsApp (wa.me).
                    </span>
                  ) : null}
                </>
              )}
            </span>
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden py-0.5">
          <div className="space-y-2">
            <Label>Send to phone</Label>
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              <button
                type="button"
                disabled={primaryDigits.length < 10}
                className={`min-w-0 rounded-lg border px-1.5 py-2 text-left text-xs sm:px-2 ${
                  phoneTarget === 'primary'
                    ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600/30'
                    : 'border-border hover:bg-muted/40 disabled:opacity-40'
                }`}
                onClick={() => setPhoneTarget('primary')}
              >
                <div className="font-medium">Primary</div>
                <div className="truncate text-[11px] text-muted-foreground sm:text-xs">{primaryPhone || '—'}</div>
              </button>
              <button
                type="button"
                disabled={alternateDigits.length < 10}
                className={`min-w-0 rounded-lg border px-1.5 py-2 text-left text-xs sm:px-2 ${
                  phoneTarget === 'alternate'
                    ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600/30'
                    : 'border-border hover:bg-muted/40 disabled:opacity-40'
                }`}
                onClick={() => setPhoneTarget('alternate')}
              >
                <div className="font-medium">Alternate</div>
                <div className="truncate text-[11px] text-muted-foreground sm:text-xs">{alternatePhone || '—'}</div>
              </button>
              <button
                type="button"
                className={`min-w-0 rounded-lg border px-1.5 py-2 text-left text-xs sm:px-2 ${
                  phoneTarget === 'custom'
                    ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600/30'
                    : 'border-border hover:bg-muted/40'
                }`}
                onClick={() => setPhoneTarget('custom')}
              >
                <div className="font-medium">Other</div>
                <div className="truncate text-[11px] text-muted-foreground sm:text-xs">Type number</div>
              </button>
            </div>
            {phoneTarget === 'custom' && (
              <Input
                type="tel"
                inputMode="tel"
                placeholder="9876543210"
                value={customPhone}
                onChange={(e) => setCustomPhone(e.target.value)}
              />
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <Label>Send as brand</Label>
            <Select value={brand} onValueChange={(v) => setBrand(v as DocumentBrand)} disabled={brandLoading}>
              <SelectTrigger className="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="hydrogenro">Hydrogen RO</SelectItem>
                <SelectItem value="elevenro">Eleven RO</SelectItem>
              </SelectContent>
            </Select>
            <p className="break-words text-xs text-muted-foreground">{brandHint}</p>
          </div>

          <div className="space-y-1.5">
            <Label>How to send</Label>
            {cloudApiOn ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={
                    deliveryMode === 'api'
                      ? 'min-w-0 rounded-lg border-2 border-emerald-600 bg-emerald-50 px-3 py-2.5 text-left text-sm font-medium'
                      : 'min-w-0 rounded-lg border px-3 py-2.5 text-left text-sm hover:bg-muted/40'
                  }
                  onClick={() => setDeliveryMode('api')}
                >
                  Cloud API
                </button>
                <button
                  type="button"
                  className={
                    deliveryMode === 'wa_me'
                      ? 'min-w-0 rounded-lg border-2 border-emerald-600 bg-emerald-50 px-3 py-2.5 text-left text-sm font-medium'
                      : 'min-w-0 rounded-lg border px-3 py-2.5 text-left text-sm hover:bg-muted/40'
                  }
                  onClick={() => setDeliveryMode('wa_me')}
                >
                  Phone wa.me
                </button>
              </div>
            ) : (
              <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                Phone WhatsApp (wa.me) — Cloud API is off in Settings
              </p>
            )}
          </div>

          {!reminderOnly && (
          <div className="space-y-2">
            <Label>Message type</Label>
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
              {templateOptions.map((key) => {
                const meta = CALLING_WA_TEMPLATE_META[key];
                const selected = template === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setTemplate(key);
                      setMessageTouched(false);
                    }}
                    className={`min-w-0 rounded-lg border px-2.5 py-2 text-left ${
                      selected
                        ? 'border-green-600 bg-green-50 ring-1 ring-green-600/30'
                        : 'border-border hover:bg-muted/40'
                    }`}
                  >
                    <div className="text-sm font-medium leading-tight">{meta.label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                      {meta.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
          )}

          {!reminderOnly && (showWhenLabelField || template === 'filter_due' || template === 'service_due') && (
            <div className="space-y-2">
              <Label className="leading-snug">Due part for cold template</Label>
              <Input
                value={whenLabel}
                onChange={(e) => {
                  setWhenLabelTouched(true);
                  setWhenLabel(e.target.value);
                }}
                placeholder={template === 'filter_due' ? 'prefilter replacement' : 'your RO service'}
              />
            </div>
          )}

          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label>Message</Label>
              {!reminderOnly && messageTouched && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 text-xs"
                  onClick={() => setMessageTouched(false)}
                >
                  Reset to template
                </Button>
              )}
            </div>
            <Textarea
              value={message}
              readOnly={reminderOnly}
              onChange={(e) => {
                if (reminderOnly) return;
                setMessageTouched(true);
                setMessage(e.target.value);
              }}
              rows={6}
              className="min-h-[7.5rem] max-h-[28vh] w-full min-w-0 resize-none text-base leading-relaxed sm:max-h-none sm:min-h-[160px] sm:resize-y sm:text-sm"
            />
            {reminderOnly && (
              <p className="text-xs text-muted-foreground">Includes a Book now button.</p>
            )}
          </div>

          {deliveryMode === 'api' && !reminderOnly && (
            <p className="break-words rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              If 24h window is closed, cold send: <span className="font-medium">{coldPreview}</span>
            </p>
          )}
        </div>

        <DialogFooter className="shrink-0 gap-2 border-t pt-3 sm:gap-0">
          <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            className="h-11 w-full bg-green-600 text-white hover:bg-green-700 sm:h-10 sm:w-auto"
            disabled={sending || brandLoading || !message.trim()}
            onClick={() => void handleSend()}
          >
            {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            {deliveryMode === 'wa_me' ? 'Open wa.me' : 'Send'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
