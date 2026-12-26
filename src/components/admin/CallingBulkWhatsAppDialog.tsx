import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pause, Play, Send, Square } from 'lucide-react';
import { toast } from 'sonner';

import { WhatsAppIcon } from '@/components/WhatsAppIcon';
import { useWhatsAppCloudApiGate } from '@/hooks/useWhatsAppCloudApiGate';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  buildCallingBulkMessage,
  callingBulkPhone,
  loadApprovedWhatsAppTemplateNameSet,
  resolveCallingBulkBrands,
  sendCallingWhatsAppOne,
  sleepMs,
  type CallingBulkBrandMode,
  type CallingBulkCustomer,
} from '@/lib/callingBulkWhatsApp';
import {
  buildCallingOutboundItem,
  callingWhatsAppJobFinished,
  controlCallingWhatsAppJob,
  queueCallingWhatsAppJob,
  readCallingWhatsAppJob,
} from '@/lib/callingWhatsAppBackground';
import {
  buildCallingWhatsAppMessage,
  callingContextFromCustomer,
  type CallingWhatsAppTemplate,
} from '@/lib/calling-whatsapp-templates';
import { getDocumentBrandLabel } from '@/lib/service-brands';

type BulkPhase = 'setup' | 'running' | 'paused' | 'done';

type RowResult = {
  id: string;
  name: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  detail?: string;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customers: CallingBulkCustomer[];
  defaultTemplate?: CallingWhatsAppTemplate;
  onRecordSent: (
    customerId: string,
    phone: string,
    message: string,
    via: 'api' | 'wa_me'
  ) => Promise<void>;
};

const API_DELAY_MS = 1100;

export default function CallingBulkWhatsAppDialog({
  open,
  onOpenChange,
  customers,
  defaultTemplate = 'water_filter',
  onRecordSent,
}: Props) {
  const { cloudApiOn } = useWhatsAppCloudApiGate('calling');
  const [template] = useState<CallingWhatsAppTemplate>('water_filter');
  const [brandMode, setBrandMode] = useState<CallingBulkBrandMode>('auto');
  const [draft, setDraft] = useState('');
  const [draftTouched, setDraftTouched] = useState(false);
  const [phase, setPhase] = useState<BulkPhase>('setup');
  const [rows, setRows] = useState<RowResult[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);

  const pauseRef = useRef(false);
  const stopRef = useRef(false);
  const runTokenRef = useRef(0);
  const jobIdRef = useRef<string | null>(null);
  const recordedRef = useRef(new Set<string>());

  const sample = customers[0] || null;
  const sampleName =
    String(sample?.fullName || sample?.name || 'Customer').trim() || 'Customer';

  const previewBrandLabel =
    brandMode === 'auto' ? 'Auto per customer' : getDocumentBrandLabel(brandMode);

  useEffect(() => {
    if (!open) {
      setPhase('setup');
      setRows([]);
      setCurrentIndex(0);
      setDraftTouched(false);
      setBrandMode('auto');
      recordedRef.current = new Set();
      runTokenRef.current += 1;
      return;
    }
    if (!sample) return;
    if (draftTouched) return;
    const brand = brandMode === 'auto' ? 'hydrogenro' : brandMode;
    setDraft(
      buildCallingWhatsAppMessage(
        callingContextFromCustomer({
          fullName: sample.fullName || sample.name || undefined,
          brand: sample.brand || undefined,
          model: sample.model || undefined,
          daysSinceService: sample.daysSinceService,
          lastServiceDate: sample.lastServiceDate,
          lastServiceSubType: sample.lastServiceSubType,
        }),
        template,
        brand
      )
    );
  }, [open, sample, template, brandMode, draftTouched, defaultTemplate]);

  const selectableWithPhone = useMemo(
    () => customers.filter((c) => callingBulkPhone(c).replace(/\D/g, '').length >= 10),
    [customers]
  );

  const counts = useMemo(() => {
    const sent = rows.filter((r) => r.status === 'sent').length;
    const failed = rows.filter((r) => r.status === 'failed').length;
    const skipped = rows.filter((r) => r.status === 'skipped').length;
    const pending = rows.filter((r) => r.status === 'pending').length;
    return { sent, failed, skipped, pending, total: rows.length };
  }, [rows]);

  const patchRow = (id: string, patch: Partial<RowResult>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const resetToSetup = () => {
    runTokenRef.current += 1;
    pauseRef.current = false;
    stopRef.current = false;
    setPhase('setup');
    setRows([]);
    setCurrentIndex(0);
  };

  const processFrom = async (startIndex: number, token: number) => {
    setPhase('running');
    const approvedNames = await loadApprovedWhatsAppTemplateNameSet();
    if (token !== runTokenRef.current) return;
    const brands = await resolveCallingBulkBrands(
      customers.map((customer) => customer.id),
      brandMode
    );
    if (token !== runTokenRef.current) return;

    for (let i = startIndex; i < customers.length; i++) {
      if (token !== runTokenRef.current) return;
      if (stopRef.current) {
        setPhase('done');
        toast.message('Bulk WhatsApp stopped');
        return;
      }
      while (pauseRef.current && !stopRef.current) {
        setPhase('paused');
        await sleepMs(200);
        if (token !== runTokenRef.current) return;
      }
      if (stopRef.current) {
        setPhase('done');
        return;
      }
      setPhase('running');
      setCurrentIndex(i);

      const customer = customers[i];

      const sendPhone = callingBulkPhone(customer);
      const phoneDigits = sendPhone.replace(/\D/g, '');
      if (phoneDigits.length < 10) {
        patchRow(customer.id, { status: 'skipped', detail: 'No phone' });
        continue;
      }

      const brand = brands[customer.id] || 'hydrogenro';
      if (token !== runTokenRef.current) return;

      const message = buildCallingBulkMessage({
        customer,
        template,
        brand,
        draftTouched,
        draftText: draft,
        sampleName,
      });

      const result = await sendCallingWhatsAppOne({
        customer,
        toPhone: sendPhone,
        message,
        template,
        brand,
        deliveryMode: cloudApiOn ? 'api' : 'wa_me',
        approvedTemplateNames: approvedNames,
        lastServiceDate: customer.lastServiceDate,
      });
      if (!result.ok) {
        patchRow(customer.id, {
          status: result.skipped ? 'skipped' : 'failed',
          detail: result.error,
        });
      } else {
        try {
          await onRecordSent(customer.id, sendPhone, message, result.via);
          const viaLabel =
            result.via === 'wa_me'
              ? 'wa.me'
              : result.usedTemplate
                ? 'API template'
                : 'WhatsApp API';
          patchRow(customer.id, {
            status: 'sent',
            detail: viaLabel,
          });
        } catch {
          patchRow(customer.id, {
            status: 'failed',
            detail: result.via === 'wa_me' ? 'wa.me opened but history save failed' : 'API ok but history save failed',
          });
        }
      }

      if (i < customers.length - 1 && !stopRef.current) {
        await sleepMs(API_DELAY_MS);
      }
    }

    if (token === runTokenRef.current) {
      setPhase('done');
      setRows((latest) => {
        const sent = latest.filter((r) => r.status === 'sent').length;
        const failed = latest.filter((r) => r.status === 'failed').length;
        const skipped = latest.filter((r) => r.status === 'skipped').length;
        if (sent === 0 && failed + skipped > 0) {
          toast.error(
            `Bulk finished — none sent (${failed} failed, ${skipped} skipped). Often 24h window closed and cold template not APPROVED yet.`
          );
        } else if (failed > 0) {
          toast.message(`Bulk finished — ${sent} sent, ${failed} failed, ${skipped} skipped`);
        } else {
          toast.success(
            cloudApiOn
              ? `Bulk finished — ${sent} sent via WhatsApp API`
              : `Bulk finished — ${sent} opened via wa.me`
          );
        }
        return latest;
      });
    }
  };

  const applyJobProgress = async (jobId: string, token: number) => {
    const job = await readCallingWhatsAppJob(jobId);
    if (!job || token !== runTokenRef.current) return job;
    setCurrentIndex(Math.max(0, job.current_index - (callingWhatsAppJobFinished(job.status) ? 0 : 1)));
    setRows(
      customers.map((customer, idx) => {
        const row = job.results[idx];
        return {
          id: customer.id,
          name: String(customer.fullName || customer.name || 'Customer'),
          status: row?.status || 'pending',
          detail: row?.detail,
        };
      })
    );
    for (let idx = 0; idx < customers.length; idx++) {
      const row = job.results[idx];
      const customer = customers[idx];
      if (row?.status !== 'sent' || recordedRef.current.has(customer.id)) continue;
      recordedRef.current.add(customer.id);
      const sendPhone = callingBulkPhone(customer);
      const brand = brandMode === 'auto' ? 'hydrogenro' : brandMode;
      const message = buildCallingBulkMessage({
        customer,
        template,
        brand,
        draftTouched,
        draftText: draft,
        sampleName,
      });
      try {
        await onRecordSent(customer.id, sendPhone, message, 'api');
      } catch {
        /* history is saved by the server */
      }
    }
    if (job.status === 'paused') setPhase('paused');
    else if (callingWhatsAppJobFinished(job.status)) setPhase('done');
    else setPhase('running');
    return job;
  };

  const watchBackgroundJob = async (jobId: string, token: number) => {
    for (;;) {
      if (token !== runTokenRef.current) return;
      const job = await applyJobProgress(jobId, token);
      if (!job) {
        await sleepMs(1200);
        continue;
      }
      if (callingWhatsAppJobFinished(job.status)) {
        const sent = job.sent_count;
        const failed = job.failed_count;
        const skipped = job.skipped_count;
        if (job.status === 'cancelled') toast.message('Bulk WhatsApp stopped');
        else if (sent === 0 && failed + skipped > 0) {
          toast.error(`Bulk finished — none sent (${failed} failed, ${skipped} skipped).`);
        } else if (failed > 0) {
          toast.message(`Bulk finished — ${sent} sent, ${failed} failed, ${skipped} skipped`);
        } else {
          toast.success(`Bulk finished — ${sent} sent via WhatsApp API`);
        }
        return;
      }
      await sleepMs(1200);
    }
  };

  const startBackgroundBulk = async () => {
    const token = ++runTokenRef.current;
    const queueCustomers = customers.slice();
    const queueDraft = draft;
    const queueDraftTouched = draftTouched;
    const queueBrandMode = brandMode;
    const queueSampleName = sampleName;
    setPhase('running');
    toast.success('Bulk WhatsApp is sending. You can close the app.');
    const items = [];
    const brands = await resolveCallingBulkBrands(
      queueCustomers.map((customer) => customer.id),
      queueBrandMode
    );
    for (const customer of queueCustomers) {
      const sendPhone = callingBulkPhone(customer);
      const brand = brands[customer.id] || 'hydrogenro';
      const message = buildCallingBulkMessage({
        customer,
        template,
        brand,
        draftTouched: queueDraftTouched,
        draftText: queueDraft,
        sampleName: queueSampleName,
      });
      items.push(
        buildCallingOutboundItem({
          customerId: customer.id,
          customerName: String(customer.fullName || customer.name || 'Customer'),
          phone: sendPhone,
          message,
          template,
          brand,
          daysSinceService: customer.daysSinceService,
          lastServiceDate: customer.lastServiceDate,
        })
      );
    }
    const queued = await queueCallingWhatsAppJob({
      items,
      source: 'calling',
      recordCalling: true,
    });
    if (queued.ok === false) {
      if (token === runTokenRef.current) setPhase('setup');
      toast.error(queued.error);
      return;
    }
    jobIdRef.current = queued.jobId;
    if (stopRef.current) void controlCallingWhatsAppJob(queued.jobId, 'stop');
    else if (pauseRef.current) void controlCallingWhatsAppJob(queued.jobId, 'pause');
    if (token === runTokenRef.current) void watchBackgroundJob(queued.jobId, token);
  };

  const startBulk = () => {
    if (!customers.length) {
      toast.error('No customers selected');
      return;
    }
    if (!draft.trim() && draftTouched) {
      toast.error('Message is empty');
      return;
    }
    pauseRef.current = false;
    stopRef.current = false;
    recordedRef.current = new Set();
    setRows(
      customers.map((c) => ({
        id: c.id,
        name: String(c.fullName || c.name || 'Customer'),
        status: 'pending' as const,
      }))
    );
    setCurrentIndex(0);
    if (cloudApiOn) {
      void startBackgroundBulk();
      return;
    }
    const token = ++runTokenRef.current;
    void processFrom(0, token);
  };

  const handlePause = () => {
    pauseRef.current = true;
    setPhase('paused');
    if (jobIdRef.current) void controlCallingWhatsAppJob(jobIdRef.current, 'pause');
  };

  const handleResume = () => {
    if (phase !== 'paused') return;
    pauseRef.current = false;
    setPhase('running');
    if (jobIdRef.current) void controlCallingWhatsAppJob(jobIdRef.current, 'resume');
  };

  const handleStop = () => {
    stopRef.current = true;
    pauseRef.current = false;
    setPhase('done');
    if (jobIdRef.current) void controlCallingWhatsAppJob(jobIdRef.current, 'stop');
  };

  const busy = phase === 'running' || phase === 'paused';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy && !cloudApiOn) {
          toast.message('Stop the bulk send before closing');
          return;
        }
        if (!next && busy && cloudApiOn) {
          toast.message('Bulk WhatsApp keeps sending on the server.');
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex w-[calc(100vw-1rem)] max-w-2xl min-w-0 max-h-[min(92dvh,900px)] flex-col gap-3 overflow-hidden rounded-xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-h-[90vh] sm:w-full sm:rounded-lg sm:p-6 max-sm:!bottom-0 max-sm:!left-0 max-sm:!right-0 max-sm:!top-auto max-sm:!h-auto max-sm:!max-h-[min(92dvh,100dvh)] max-sm:!w-full max-sm:!max-w-none max-sm:!translate-x-0 max-sm:!translate-y-0 max-sm:!rounded-b-none max-sm:!rounded-t-2xl">
        <DialogHeader className="shrink-0 space-y-1 pr-10 text-left">
          <DialogTitle className="flex items-center gap-2 text-base sm:text-lg">
            <WhatsAppIcon className="h-5 w-5 shrink-0 text-green-600" />
            <span className="min-w-0 break-words">{cloudApiOn ? 'Bulk WhatsApp' : 'Bulk WhatsApp (wa.me)'}</span>
          </DialogTitle>
          <DialogDescription className="break-words">
            {cloudApiOn
              ? `Sends the purifier service due reminder with Book now, one by one, to ${customers.length} selected customer${customers.length === 1 ? '' : 's'}.`
              : `Cloud API is off — opens phone WhatsApp for ${customers.length} selected customer${customers.length === 1 ? '' : 's'}.`}
            {selectableWithPhone.length < customers.length
              ? ` ${customers.length - selectableWithPhone.length} missing phone.`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {phase === 'setup' ? (
          <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden py-0.5 sm:space-y-4">
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              {cloudApiOn ? (
                <>
                  Inside 24 hours, each customer gets this reminder with a Book now button. Outside
                  24 hours, the matching approved template is used. Sending continues if you close
                  this or the app. Pause or stop anytime.
                </>
              ) : (
                <>
                  Cloud API is off — each send opens phone WhatsApp one by one. Pause or stop
                  anytime.
                </>
              )}
            </p>

            {customers.length > 0 ? (
              <div className="space-y-1.5">
                <Label>Selected customers ({customers.length})</Label>
                <div className="max-h-36 overflow-y-auto rounded-lg border divide-y text-sm sm:max-h-28">
                  {customers.map((c) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <span className="min-w-0 truncate font-medium">
                        {String(c.fullName || c.name || 'Customer')}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {callingBulkPhone(c).replace(/\D/g, '').slice(-10) || 'no phone'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <Label>Brand</Label>
              <Select
                value={brandMode}
                onValueChange={(v) => {
                  setBrandMode(v as CallingBulkBrandMode);
                  setDraftTouched(false);
                }}
              >
                <SelectTrigger className="h-11 w-full min-w-0 sm:h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto per customer (last service)</SelectItem>
                  <SelectItem value="hydrogenro">Force Hydrogen RO</SelectItem>
                  <SelectItem value="elevenro">Force Eleven RO</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground break-words">
                Preview uses {previewBrandLabel}.
                {brandMode === 'auto' ? ' Brand is chosen per customer when sending.' : ''}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="calling-bulk-wa-message">Message</Label>
              <Textarea
                id="calling-bulk-wa-message"
                value={draft}
                readOnly
                rows={6}
                className="min-h-[7.5rem] max-h-[28vh] w-full min-w-0 resize-none text-base leading-relaxed sm:max-h-none sm:min-h-[180px] sm:resize-y sm:text-sm"
              />
              <p className="text-[11px] leading-snug text-muted-foreground">
                Each customer gets this same purifier service due reminder, with their name, brand, and a Book now button.
              </p>
              {sample && (
                <p className="text-xs text-muted-foreground">
                  Preview recipient: <span className="font-medium text-foreground">{sampleName}</span>
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden py-0.5">
            <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
              <div className="font-medium">
                {phase === 'done' ? 'Finished' : phase === 'paused' ? 'Paused' : 'Sending…'} ·{' '}
                {Math.min(currentIndex + 1, counts.total)}/{counts.total}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                Sent {counts.sent} · Failed {counts.failed} · Skipped {counts.skipped} · Pending{' '}
                {counts.pending}
              </div>
            </div>

            <div className="max-h-[40vh] overflow-y-auto rounded-lg border divide-y text-sm sm:max-h-56">
              {rows.map((r, idx) => (
                <div
                  key={r.id}
                  className={`flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-2 ${
                    idx === currentIndex && phase !== 'done' ? 'bg-emerald-50/80' : ''
                  }`}
                >
                  <span className="min-w-0 truncate font-medium">{r.name}</span>
                  <span
                    className={
                      r.status === 'sent'
                        ? 'break-words text-xs text-emerald-700 sm:max-w-[55%] sm:text-right'
                        : r.status === 'failed'
                          ? 'break-words text-xs text-red-600 sm:max-w-[55%] sm:text-right'
                          : r.status === 'skipped'
                            ? 'break-words text-xs text-amber-700 sm:max-w-[55%] sm:text-right'
                            : 'break-words text-xs text-muted-foreground sm:max-w-[55%] sm:text-right'
                    }
                  >
                    {r.status}
                    {r.detail ? ` · ${r.detail}` : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <DialogFooter className="shrink-0 gap-2 border-t pt-3 sm:gap-0">
          {phase === 'setup' ? (
            <>
              <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                className="h-11 w-full bg-green-600 text-white hover:bg-green-700 sm:h-10 sm:w-auto"
                onClick={startBulk}
                disabled={!customers.length}
              >
                <Send className="w-4 h-4 mr-2" />
                {cloudApiOn ? 'Start WhatsApp bulk' : 'Start wa.me bulk'}
              </Button>
            </>
          ) : (
            <>
              {phase === 'running' && (
                <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={handlePause}>
                  <Pause className="w-4 h-4 mr-2" />
                  Pause
                </Button>
              )}
              {phase === 'paused' && (
                <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={handleResume}>
                  <Play className="w-4 h-4 mr-2" />
                  Resume
                </Button>
              )}
              {phase !== 'done' && (
                <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={handleStop}>
                  <Square className="w-4 h-4 mr-2" />
                  Stop
                </Button>
              )}
              {phase === 'done' && (
                <>
                  <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={resetToSetup}>
                    Back to setup
                  </Button>
                  <Button type="button" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => onOpenChange(false)}>
                    Done
                  </Button>
                </>
              )}
              {phase === 'running' && cloudApiOn && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 w-full sm:h-10 sm:w-auto"
                  onClick={() => onOpenChange(false)}
                >
                  Close
                </Button>
              )}
              {phase === 'running' && (
                <span className="inline-flex w-full items-center justify-center text-xs text-muted-foreground sm:ml-auto sm:w-auto">
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Sending…
                </span>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
