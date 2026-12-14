import React, { useState, useEffect, useRef } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DatePicker } from '@/components/ui/date-picker';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import ImageUpload from '@/components/ImageUpload';
import { Job, Technician } from '@/types';
import { db, supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { CommonQrCode, isDynamicUpiQr, isDynamicUpiTechnician, technicianHasPaymentQr } from '@/lib/qrCodeManager';
import { isSuspendedTechnicianAccount } from '@/lib/technicianAccountStatus';
import { fetchUpiPaymentAccounts, type UpiPaymentAccount } from '@/lib/upiPaymentAccounts';
import DynamicUpiQrDisplay from '@/components/DynamicUpiQrDisplay';
import { useAuth } from '@/contexts/AuthContext';
import { RefreshCw } from 'lucide-react';
import { customerNameClassName } from '@/lib/customerDisplay';
import { broadcastTechnicianJobListRefreshForJob } from '@/lib/technicianJobListSync';
import { parseJobRequirements } from '@/lib/adminUtils';
import { rawWaterTdsForJobComplete } from '@/lib/jobRawWaterTds';
import { billPhotosRequirement, type PhotoCaptureSource } from '@/lib/billPhotoCapture';
import { getStoredOtpFromRequirements } from '@/lib/technicianOtpRequests';
import PendingPaymentFields from '@/components/job/PendingPaymentFields';
import {
  type PaidTodayMode,
  validatePendingPaymentInputs,
  resolveDbPaymentMethodFromUi,
  resolveJobCustomerPaymentStatus,
  computePendingBalance,
  upsertPendingPaymentInRequirements,
  createPendingPaymentReminderFromJob,
} from '@/lib/jobPendingPayment';

function sanitizeMoneyInput(raw: string): string {
  if (raw == null) return '';
  let cleaned = String(raw).replace(/[^0-9.]/g, '');
  const firstDot = cleaned.indexOf('.');
  if (firstDot !== -1) {
    cleaned =
      cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
  }
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1 && cleaned.length - dotIdx - 1 > 2) {
    cleaned = cleaned.slice(0, dotIdx + 3);
  }
  return cleaned;
}

function parseMoneyAmount(raw: string): number {
  if (raw == null) return NaN;
  const trimmed = String(raw).trim();
  if (trimmed === '') return NaN;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return n;
}

interface CompleteJobDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: Job | null;
  technicians: Technician[];
  commonQrCodes: CommonQrCode[];
  onLoadQrCodes: (force?: boolean) => Promise<void>;
  selectedTechnicianId?: string; // Technician who completed the job (from admin page)
  onJobCompleted: (completedJobId?: string) => void;
}

// Helper function to get today's date in local timezone (YYYY-MM-DD format)
const getTodayLocalDate = () => {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

type ServiceBrand = 'elevenro' | 'hydrogenro';

const normalizeServiceBrand = (value: unknown): ServiceBrand | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'elevenro' || normalized === 'hydrogenro') return normalized;
  return null;
};

const getServiceBrandLabel = (brand: ServiceBrand) => (brand === 'elevenro' ? 'ElevenRO' : 'HydrogenRO');

/** Remote URL / Cloudinary — local placeholders are not persisted until upload finishes. */
const isUploadedMediaUrl = (u: unknown): u is string =>
  typeof u === 'string' &&
  u.trim().length > 0 &&
  (u.startsWith('http://') || u.startsWith('https://') || u.includes('cloudinary.com'));

const hasPendingLocalOrUploadingPhoto = (u: unknown) =>
  typeof u === 'string' && u.trim() !== '' && !isUploadedMediaUrl(u);

export const CompleteJobDialog: React.FC<CompleteJobDialogProps> = ({
  open,
  onOpenChange,
  job,
  technicians,
  commonQrCodes,
  onLoadQrCodes,
  selectedTechnicianId,
  onJobCompleted
}) => {
  const { user } = useAuth();
  const [completionNotes, setCompletionNotes] = useState('');
  const [completeJobStep, setCompleteJobStep] = useState<1 | 2 | 3 | 4 | 5 | 6 | 7>(1);
  const completeJobScrollRef = useRef<HTMLDivElement>(null);
  const [billAmount, setBillAmount] = useState<string>('');
  const [billPhotos, setBillPhotos] = useState<string[]>([]);
  const [billPhotoSources, setBillPhotoSources] = useState<Record<string, PhotoCaptureSource>>({});
  const [amcDateGiven, setAmcDateGiven] = useState<string>('');
  const [amcEndDate, setAmcEndDate] = useState<string>('');
  const [amcYears, setAmcYears] = useState<number>(0);
  const [amcIncludesPrefilter, setAmcIncludesPrefilter] = useState<boolean>(false);
  const [amcAdditionalInfo, setAmcAdditionalInfo] = useState<string>('');
  const [amcServicePeriodKind, setAmcServicePeriodKind] = useState<'4' | '6' | 'custom' | 'no_auto'>(() => {
    if (typeof window === 'undefined') return '4';
    const stored = localStorage.getItem('amc_default_service_period_months');
    if (stored === null || stored === '') return '4';
    const n = parseInt(stored, 10);
    if (Number.isNaN(n) || n <= 0) return 'no_auto';
    if (n === 4) return '4';
    if (n === 6) return '6';
    return 'custom';
  });
  const [amcServicePeriodCustomMonths, setAmcServicePeriodCustomMonths] = useState<number>(() => {
    if (typeof window === 'undefined') return 4;
    const stored = localStorage.getItem('amc_default_service_period_months');
    if (stored === null || stored === '') return 4;
    const n = parseInt(stored, 10);
    return Number.isNaN(n) ? 4 : Math.max(1, n);
  });
  const [hasAMC, setHasAMC] = useState<boolean | null>(null);
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'ONLINE' | 'PARTIAL' | 'PENDING_PAYMENT' | ''>('');
  const [partialCashAmount, setPartialCashAmount] = useState<string>('');
  const [partialOnlineAmount, setPartialOnlineAmount] = useState<string>('');
  const [pendingPaidTodayEnabled, setPendingPaidTodayEnabled] = useState(false);
  const [pendingPaidTodayMode, setPendingPaidTodayMode] = useState<PaidTodayMode | ''>('');
  const [pendingPaidTodayAmount, setPendingPaidTodayAmount] = useState('');
  const [promisedPaymentDate, setPromisedPaymentDate] = useState('');
  const [billAmountConfirmOpen, setBillAmountConfirmOpen] = useState(false);
  const [customerHasPrefilter, setCustomerHasPrefilter] = useState<boolean | null>(null);
  const [rawWaterTds, setRawWaterTds] = useState<string>('');
  const [qrCodeType, setQrCodeType] = useState<string>('');
  const [selectedQrCodeId, setSelectedQrCodeId] = useState<string>('');
  const [paymentScreenshot, setPaymentScreenshot] = useState<string>('');
  const [localCommonQrCodes, setLocalCommonQrCodes] = useState<CommonQrCode[]>(commonQrCodes);
  const [upiAccounts, setUpiAccounts] = useState<UpiPaymentAccount[]>([]);
  const [isSubmittingJobCompletion, setIsSubmittingJobCompletion] = useState(false);
  const [isBillPhotosUploading, setIsBillPhotosUploading] = useState(false);
  const [isPaymentScreenshotUploading, setIsPaymentScreenshotUploading] = useState(false);
  const [otpInput, setOtpInput] = useState<string[]>(['', '', '', '']);
  const [otpError, setOtpError] = useState<string>('');
  const [serviceBrand, setServiceBrand] = useState<ServiceBrand | null>(null);
  const [lastServiceBrand, setLastServiceBrand] = useState<ServiceBrand | null>(null);
  const [isLoadingServiceBrand, setIsLoadingServiceBrand] = useState(false);
  const [askForReview, setAskForReview] = useState(true);
  const otpInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Helper functions
  const isBillAmountZero = (): boolean => {
    const billAmountNum = parseFloat(billAmount);
    return billAmount === '' || isNaN(billAmountNum) || billAmountNum === 0;
  };

  const isSoftenerService = (): boolean => {
    if (!job) return false;
    const serviceType = ((job as any).service_type || job.serviceType || '').toUpperCase();
    const serviceSubType = ((job as any).service_sub_type || job.serviceSubType || '').toUpperCase();
    return serviceType === 'SOFTENER' || 
           serviceSubType.includes('SOFTENER') || 
           serviceSubType.includes('SOFTNER');
  };

  // Check if job requires OTP verification
  const requiresOtp = (): boolean => {
    if (!job) return false;
    return parseJobRequirements(job.requirements).some((req: any) => req?.require_otp === true);
  };

  // Get OTP code from job requirements
  const getOtpCode = (): string | null => {
    if (!job) return null;
    const otpReq = parseJobRequirements(job.requirements).find((req: any) => req?.require_otp === true);
    return otpReq?.otp_code || null;
  };

  // Skip the OTP step when the code was already captured (technician entered
  // it at Start Work, or it arrived via an office OTP request).
  const needsOtpStep = (): boolean => {
    if (!requiresOtp()) return false;
    return !getStoredOtpFromRequirements(job?.requirements);
  };

  // Calculate AMC end date: agreement date + years - 1 day
  const calculateAMCEndDate = (agreementDate: string, years: number) => {
    if (!agreementDate) return;
    const startDate = new Date(agreementDate);
    const endDate = new Date(startDate);
    endDate.setFullYear(endDate.getFullYear() + years);
    // Subtract 1 day (AMC covers up to that date - 1 day)
    endDate.setDate(endDate.getDate() - 1);
    setAmcEndDate(endDate.toISOString().split('T')[0]);
  };

  // Load QR codes when dialog opens (always refresh — stale cache hides newly added codes)
  useEffect(() => {
    if (open && job) {
      onLoadQrCodes(true)
        .catch((err) => console.error('Error loading QR codes:', err));
    }
  }, [open, job, onLoadQrCodes]);

  // Initialize form when dialog opens
  useEffect(() => {
    let cancelled = false;

    if (open && job) {
      setCompletionNotes('');
      setCompleteJobStep(1);
      setBillAmount('');
      setAskForReview(true);
      setBillPhotos([]);
      setBillPhotoSources({});
      const today = getTodayLocalDate();
      setAmcDateGiven(today);
      setAmcYears(0);
      setAmcEndDate('');
      setAmcIncludesPrefilter(false);
      setAmcAdditionalInfo('');
      setHasAMC(null);
      setPaymentMode('');
      setPartialCashAmount('');
      setPartialOnlineAmount('');
      setPendingPaidTodayEnabled(false);
      setPendingPaidTodayMode('');
      setPendingPaidTodayAmount('');
      setPromisedPaymentDate('');
      const customerPrefilter = job.customer 
        ? ((job.customer as any).has_prefilter ?? (job.customer as any).hasPrefilter ?? null)
        : null;
      setCustomerHasPrefilter(customerPrefilter);
      // Each visit has its own TDS. Do not copy the customer number — that was the last visit, not this one.
      const jobTds = (job as any).raw_water_tds ?? (job as any).rawWaterTds;
      setRawWaterTds(jobTds != null && Number(jobTds) > 0 ? String(Math.round(Number(jobTds))) : '');
      setQrCodeType('');
      setSelectedQrCodeId('');
      setPaymentScreenshot('');
      setIsSubmittingJobCompletion(false);
      setIsBillPhotosUploading(false);
      setIsPaymentScreenshotUploading(false);
      setOtpInput(['', '', '', '']);
      setOtpError('');
      setServiceBrand(null);
      setLastServiceBrand(null);
      setIsLoadingServiceBrand(false);
      otpInputRefs.current = [];

      const customerId =
        (job.customer as any)?.id ||
        job.customer?.id ||
        (job as any)?.customer_id ||
        (job as any)?.customerId ||
        job.customer_id;

      if (customerId) {
        setIsLoadingServiceBrand(true);
        (async () => {
          const { data, error } = await supabase
            .from('jobs')
            .select('service_brand, completed_at, end_time, created_at')
            .eq('customer_id', customerId)
            .eq('status', 'COMPLETED')
            .not('service_brand', 'is', null)
            .order('completed_at', { ascending: false, nullsFirst: false })
            .order('end_time', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(1);

          if (cancelled) return;
          setIsLoadingServiceBrand(false);

          if (error) {
            console.warn('[CompleteJobDialog] Failed to load last service brand:', error);
            return;
          }

          const latest = data?.[0];
          const normalized = normalizeServiceBrand((latest as any)?.service_brand);
          if (normalized) {
            setLastServiceBrand(normalized);
            setServiceBrand(normalized);
          }
        })();
      }
    }

    return () => {
      cancelled = true;
    };
  }, [open, job]);

  // Always show AMC question first when entering step 3
  useEffect(() => {
    if (completeJobStep === 3) {
      setHasAMC(null);
    }
  }, [completeJobStep]);

  // Scroll to top when step changes (fixes iOS scrolling issue)
  useEffect(() => {
    if (open && completeJobScrollRef.current) {
      setTimeout(() => {
        if (completeJobScrollRef.current) {
          completeJobScrollRef.current.scrollTop = 0;
        }
      }, 100);
    }
  }, [completeJobStep, open]);

  // Sync commonQrCodes prop with local state
  useEffect(() => {
    setLocalCommonQrCodes(commonQrCodes);
  }, [commonQrCodes]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchUpiPaymentAccounts()
      .then(({ accounts }) => {
        if (!cancelled) setUpiAccounts(accounts);
      })
      .catch(() => {
        if (!cancelled) setUpiAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleClose = () => {
    setCompleteJobStep(1);
    setBillAmount('');
    setAskForReview(true);
    setBillPhotos([]);
    setBillPhotoSources({});
    const today = getTodayLocalDate();
    setAmcDateGiven(today);
    setAmcEndDate('');
    setAmcYears(0);
    setAmcIncludesPrefilter(false);
    setAmcAdditionalInfo('');
    setHasAMC(null);
    setPaymentMode('');
    setPartialCashAmount('');
    setPartialOnlineAmount('');
    setCustomerHasPrefilter(null);
    setRawWaterTds('');
    setQrCodeType('');
    setSelectedQrCodeId('');
    setPaymentScreenshot('');
    setCompletionNotes('');
    setIsSubmittingJobCompletion(false);
    setIsBillPhotosUploading(false);
    setIsPaymentScreenshotUploading(false);
    setOtpInput(['', '', '', '']);
    setOtpError('');
    setServiceBrand(null);
    setLastServiceBrand(null);
    setIsLoadingServiceBrand(false);
    otpInputRefs.current = [];
    onOpenChange(false);
  };

  // Extract submission logic to a separate function so it can be called directly
  const performJobSubmission = async () => {
    if (!job) return;

    // If softener service, customerHasPrefilter should be null (not applicable)
    if (isSoftenerService()) {
      setCustomerHasPrefilter(null);
    } else {
      // Raw water TDS is required for RO jobs
      if (!rawWaterTds.trim()) {
        toast.error('Please enter Raw water TDS (ppm)');
        return;
      }
    }
    
    if (
      isBillPhotosUploading ||
      isPaymentScreenshotUploading ||
      billPhotos.some(hasPendingLocalOrUploadingPhoto) ||
      (typeof paymentScreenshot === 'string' &&
        paymentScreenshot.trim() !== '' &&
        !isUploadedMediaUrl(paymentScreenshot))
    ) {
      toast.error('Photos are still uploading. Please wait before completing.');
      return;
    }

    const uploadedBillPhotos = billPhotos.filter(isUploadedMediaUrl);

    // Determine payment mode - if bill is zero, payment mode should be empty
    const finalPaymentMode = isBillAmountZero()
      ? ''
      : (paymentMode as 'CASH' | 'ONLINE' | 'PARTIAL' | 'PENDING_PAYMENT' | '');
    const finalPaymentScreenshot = isBillAmountZero()
      ? ''
      : isUploadedMediaUrl(paymentScreenshot)
        ? paymentScreenshot
        : '';
    const finalQrCodeType = isBillAmountZero() ? '' : qrCodeType;
    const finalSelectedQrCodeId = isBillAmountZero() ? '' : selectedQrCodeId;
    
    setIsSubmittingJobCompletion(true);
    
    try {
      let dbPaymentMethod: 'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'PARTIAL' | null = null;
      let paymentAmount = parseFloat(billAmount) || 0;
      let paidTodayForPending = 0;
      if (!isBillAmountZero()) {
        if (finalPaymentMode === 'CASH') {
          dbPaymentMethod = 'CASH';
        } else if (finalPaymentMode === 'ONLINE') {
          dbPaymentMethod = 'UPI';
        } else if (finalPaymentMode === 'PARTIAL') {
          dbPaymentMethod = 'PARTIAL';
          const cash = parseFloat(partialCashAmount) || 0;
          const online = parseFloat(partialOnlineAmount) || 0;
          paymentAmount = cash + online;
        } else if (finalPaymentMode === 'PENDING_PAYMENT') {
          paidTodayForPending =
            pendingPaidTodayEnabled && pendingPaidTodayMode === 'PARTIAL'
              ? (parseMoneyAmount(partialCashAmount) || 0) + (parseMoneyAmount(partialOnlineAmount) || 0)
              : pendingPaidTodayEnabled
                ? parseMoneyAmount(pendingPaidTodayAmount) || 0
                : 0;
          dbPaymentMethod = resolveDbPaymentMethodFromUi(
            'PENDING_PAYMENT',
            pendingPaidTodayMode || null,
            paidTodayForPending
          );
          paymentAmount = parseFloat(billAmount) || 0;
        }
      }
      
      // Determine who completed the job. "office" means no technician — keep
      // completed_by null (uuid column) and tag requirements with completed_by_office.
      const isOfficeCompletion = selectedTechnicianId === 'office';
      const completedByTechnicianId = isOfficeCompletion
        ? null
        : (selectedTechnicianId || user?.technicianId || user?.id || null);
      
      // Debug logging
      console.log('🔍 [CompleteJobDialog] Submitting job completion:', {
        jobId: job.id,
        selectedTechnicianId,
        userTechnicianId: user?.technicianId,
        userId: user?.id,
        completedByTechnicianId,
        billAmount,
        paymentMode: finalPaymentMode,
        isBillAmountZero: isBillAmountZero(),
        isSoftener: isSoftenerService()
      });
    
      const updateData: any = {
        status: 'COMPLETED',
        end_time: new Date().toISOString(),
        completion_notes: completionNotes.trim(),
        completed_by: completedByTechnicianId,
        completed_at: new Date().toISOString(),
        service_brand: serviceBrand,
        actual_cost: parseFloat(billAmount) || 0,
        payment_amount: paymentAmount,
        payment_method:
          dbPaymentMethod ||
          (isBillAmountZero() ? null : finalPaymentMode === 'PENDING_PAYMENT' ? null : 'CASH'),
        payment_status: resolveJobCustomerPaymentStatus({
          billAmount: parseFloat(billAmount) || 0,
          mode: (finalPaymentMode || '') as any,
          paidTodayAmount: paidTodayForPending,
        }),
        raw_water_tds: rawWaterTdsForJobComplete(isSoftenerService(), rawWaterTds),
      };

      // If completing from admin page with selected technician, ensure job is assigned to that technician
      if (selectedTechnicianId && !isOfficeCompletion) {
        // Validate technician ID format before adding to update
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (uuidRegex.test(selectedTechnicianId)) {
          updateData.assigned_technician_id = selectedTechnicianId;
          console.log('✅ [CompleteJobDialog] Valid technician ID, adding to update:', selectedTechnicianId);
        } else {
          console.error('❌ [CompleteJobDialog] Invalid technician ID format:', selectedTechnicianId);
          toast.error('Invalid technician ID. Please try again.');
          setIsSubmittingJobCompletion(false);
          return;
        }
      } else if (isOfficeCompletion) {
        // Office completion: no technician is credited. Clear any prior assignment so
        // analytics (which attribute by assigned_technician_id) don't count it for a tech.
        updateData.assigned_technician_id = null;
        console.log('🏢 [CompleteJobDialog] Office completion — clearing assigned_technician_id');
      }
      
      console.log('📤 [CompleteJobDialog] Update payload:', updateData);

      // Handle requirements
      const currentRequirements = job.requirements || [];
      let requirements: any[] = [];
      
      if (Array.isArray(currentRequirements)) {
        requirements = [...currentRequirements];
      } else if (typeof currentRequirements === 'string') {
        try {
          requirements = JSON.parse(currentRequirements);
          if (!Array.isArray(requirements)) {
            requirements = [];
          }
        } catch {
          requirements = [];
        }
      }

      // Update OTP verification status if OTP was entered (any 4 digits)
      const otpValue = otpInput.join('');
      if (requiresOtp() && otpValue && otpValue.length === 4) {
        const otpReq = requirements.find((req: any) => req?.require_otp === true);
        if (otpReq) {
          otpReq.otp_verified = true;
          otpReq.otp_verified_at = new Date().toISOString();
          otpReq.otp_entered = otpValue; // Store the entered OTP for manual verification
        }
      }

      requirements = requirements.filter(
        (req: any) =>
          !req.bill_photos &&
          !req.payment_photos &&
          !req.qr_photos &&
          !req.amc_info &&
          req.partial_cash_amount === undefined &&
          req.partial_online_amount === undefined &&
          !req.pending_payment
      );

      // Tag office completions (no field technician) so reports can show "Office".
      requirements = requirements.filter((req: any) => !req.completed_by_office && !req.skip_review);
      if (isOfficeCompletion) {
        requirements.push({ completed_by_office: true });
      }
      if (!askForReview || isOfficeCompletion) {
        requirements.push({ skip_review: true });
      }

      if (uploadedBillPhotos.length > 0) {
        requirements.push(billPhotosRequirement(uploadedBillPhotos, billPhotoSources));
      }

      const allAfterPhotos = [...uploadedBillPhotos];
      if (finalPaymentScreenshot) {
        const normalizedPayment = finalPaymentScreenshot.split('?')[0].split('#')[0].trim().toLowerCase();
        const alreadyIncluded = allAfterPhotos.some(
          (url) => (url || '').split('?')[0].split('#')[0].trim().toLowerCase() === normalizedPayment
        );
        if (!alreadyIncluded) {
          allAfterPhotos.push(finalPaymentScreenshot);
        }
      }
      if (allAfterPhotos.length > 0) {
        updateData.after_photos = allAfterPhotos;
      }

      const pendingNeedsQr =
        finalPaymentMode === 'PENDING_PAYMENT' &&
        pendingPaidTodayEnabled &&
        (pendingPaidTodayMode === 'ONLINE' ||
          (pendingPaidTodayMode === 'PARTIAL' && (parseMoneyAmount(partialOnlineAmount) || 0) > 0));

      if (
        !isBillAmountZero() &&
        (finalPaymentMode === 'ONLINE' ||
          (finalPaymentMode === 'PARTIAL' && finalSelectedQrCodeId) ||
          (pendingNeedsQr && finalSelectedQrCodeId)) &&
        finalSelectedQrCodeId
      ) {
        const qrPhotos: any = {
          qr_code_type: finalQrCodeType,
          selected_qr_code_id: finalSelectedQrCodeId,
          payment_screenshot: finalPaymentScreenshot || null
        };
        
        if (finalSelectedQrCodeId.startsWith('common_')) {
          const qrId = finalSelectedQrCodeId.replace('common_', '');
          const selectedQr =
            localCommonQrCodes.find((qr) => qr.id === qrId) || commonQrCodes.find((qr) => qr.id === qrId);
          if (selectedQr) {
            qrPhotos.selected_qr_code_url = selectedQr.qrCodeUrl;
            qrPhotos.selected_qr_code_name = selectedQr.name;
            if (isDynamicUpiQr(selectedQr)) {
              qrPhotos.dynamic_upi = true;
              qrPhotos.upi_id = selectedQr.upiId;
              qrPhotos.payee_name = selectedQr.payeeName || selectedQr.name;
              if (selectedQr.phone) qrPhotos.phone = selectedQr.phone;
            }
          } else {
            qrPhotos.selected_qr_code_name = `Common QR (${qrId.slice(0, 8)}…)`;
          }
        } else if (finalSelectedQrCodeId.startsWith('technician_')) {
          const techId = finalSelectedQrCodeId.replace('technician_', '');
          const selectedTech = technicians.find((t) => t.id === techId);
          if (selectedTech) {
            if ((selectedTech as any).qrCode) {
              qrPhotos.selected_qr_code_url = (selectedTech as any).qrCode;
            }
            qrPhotos.selected_qr_code_name = `${selectedTech.fullName || 'Technician'}'s QR`;
            if (isDynamicUpiTechnician(selectedTech as any)) {
              qrPhotos.dynamic_upi = true;
              qrPhotos.upi_id = (selectedTech as any).upiId;
              qrPhotos.payee_name =
                (selectedTech as any).payeeName || selectedTech.fullName;
              if ((selectedTech as any).upiPhone) {
                qrPhotos.phone = (selectedTech as any).upiPhone;
              }
            }
          }
        } else if (finalSelectedQrCodeId.startsWith('upi_')) {
          const upiAccountId = finalSelectedQrCodeId.replace('upi_', '');
          const selectedAccount = upiAccounts.find((a) => a.id === upiAccountId);
          if (selectedAccount) {
            if (selectedAccount.qrCodeUrl) {
              qrPhotos.selected_qr_code_url = selectedAccount.qrCodeUrl;
            }
            qrPhotos.selected_qr_code_name = selectedAccount.label || 'UPI Account';
            if (selectedAccount.dynamicUpiEnabled !== false && selectedAccount.upiId) {
              qrPhotos.dynamic_upi = true;
              qrPhotos.upi_id = selectedAccount.upiId;
              qrPhotos.payee_name = selectedAccount.payeeName || selectedAccount.label;
              if (selectedAccount.phone) qrPhotos.phone = selectedAccount.phone;
            }
          }
        }

        requirements.push({ qr_photos: qrPhotos });
      }

      if (
        finalPaymentMode === 'PARTIAL' ||
        (finalPaymentMode === 'PENDING_PAYMENT' &&
          pendingPaidTodayEnabled &&
          pendingPaidTodayMode === 'PARTIAL')
      ) {
        const cash = parseFloat(partialCashAmount) || 0;
        const online = parseFloat(partialOnlineAmount) || 0;
        requirements.push({ partial_cash_amount: cash, partial_online_amount: online });
      }

      if (finalPaymentMode === 'PENDING_PAYMENT') {
        const bill = parseFloat(billAmount) || 0;
        const balance = computePendingBalance(bill, paidTodayForPending);
        const customerId =
          (job as any).customer_id ||
          (job as any).customerId ||
          job.customer?.id ||
          (job.customer as any)?.id;
        let reminderId: string | null = null;
        if (customerId && balance > 0) {
          const { id, error: remErr } = await createPendingPaymentReminderFromJob({
            customerId: String(customerId),
            jobId: job.id,
            jobNumber: (job as any).job_number || job.jobNumber,
            amountPending: balance,
            promisedDate: promisedPaymentDate,
          });
          if (remErr) {
            console.error('[pending-payment] reminder create failed', remErr);
            toast.error('Job will save, but pending payment reminder failed — add it in Settings.');
          } else {
            reminderId = id;
          }
        }
        requirements = upsertPendingPaymentInRequirements(requirements, {
          promised_date: promisedPaymentDate,
          amount_pending: balance,
          paid_today: paidTodayForPending,
          paid_today_mode: pendingPaidTodayEnabled
            ? (pendingPaidTodayMode as PaidTodayMode) || null
            : null,
          reminder_id: reminderId,
        });
      }

      // Only add AMC if it was actually set (hasAMC === true and years > 0)
      const effectiveHasAMC = hasAMC === true && amcYears > 0;
      if (effectiveHasAMC && amcDateGiven && amcEndDate) {
        const servicePeriodMonths =
          amcServicePeriodKind === 'no_auto' ? 0
            : amcServicePeriodKind === '4' ? 4
            : amcServicePeriodKind === '6' ? 6
            : Math.max(1, amcServicePeriodCustomMonths);
        requirements.push({ 
          amc_info: {
            date_given: amcDateGiven,
            end_date: amcEndDate,
            years: amcYears,
            includes_prefilter: amcIncludesPrefilter,
            additional_info: amcAdditionalInfo || null,
            service_period_months: amcServicePeriodKind === 'no_auto' ? 0 : servicePeriodMonths
          }
        });
      }

      updateData.requirements = JSON.stringify(requirements);

      console.log('🚀 [CompleteJobDialog] Calling db.jobs.update with:', {
        jobId: job.id,
        updateData,
        updateDataKeys: Object.keys(updateData)
      });
      
      const { data: updatedJob, error } = await db.jobs.update(job.id, updateData);

      if (error) {
        console.error('❌ [CompleteJobDialog] Update error:', {
          error,
          errorMessage: error.message,
          errorDetails: error.details,
          errorHint: error.hint,
          errorCode: error.code,
          jobId: job.id,
          updateData
        });
        throw new Error(error.message || `Failed to update job: ${error.code || 'Unknown error'}`);
      }

      console.log('✅ [CompleteJobDialog] Job updated successfully:', updatedJob);
      
      // Update customer's has_prefilter and raw_water_tds (same as technician dashboard)
      if ((customerHasPrefilter !== null || (rawWaterTds !== '' && !isSoftenerService())) && !isSoftenerService()) {
        try {
          // Get customer UUID from job - prioritize customer.id (UUID) over customer_id
          const customerId = 
            (job.customer as any)?.id ||  // UUID from joined customer object (most reliable)
            job.customer?.id ||           // UUID from customer object
            job.customer_id ||            // UUID from job's customer_id field
            (job as any).customer_id;     // Alternative field name
          
          if (customerId) {
            const updatePayload: Record<string, any> = {};
            if (customerHasPrefilter !== null) updatePayload.has_prefilter = customerHasPrefilter;
            const tdsVal = parseInt(rawWaterTds, 10);
            if (!isNaN(tdsVal) && tdsVal >= 0) {
              updatePayload.raw_water_tds = tdsVal;
            } else if (rawWaterTds === '') {
              updatePayload.raw_water_tds = 0;
            }
            if (Object.keys(updatePayload).length > 0) {
            console.log('🔄 [CompleteJobDialog] Updating customer prefilter/raw_water_tds:', {
              customerId,
              hasPrefilter: customerHasPrefilter,
              raw_water_tds: updatePayload.raw_water_tds,
              jobId: job.id
            });
            
            const { error: customerUpdateError } = await db.customers.update(customerId, updatePayload);
            
            if (customerUpdateError) {
              console.error('❌ [CompleteJobDialog] Failed to update customer prefilter status:', {
                error: customerUpdateError,
                customerId,
                hasPrefilter: customerHasPrefilter,
                errorMessage: customerUpdateError.message,
                errorCode: customerUpdateError.code
              });
              // Don't fail the job completion if customer update fails - just log it
            } else {
              console.log('✅ [CompleteJobDialog] Customer prefilter status updated successfully');
            }
            }
          } else {
            console.warn('⚠️ [CompleteJobDialog] Could not find customer ID to update prefilter status');
          }
        } catch (error: any) {
          console.error('❌ [CompleteJobDialog] Exception updating customer prefilter:', {
            error,
            errorMessage: error?.message,
            errorStack: error?.stack,
            hasPrefilter: customerHasPrefilter
          });
          // Don't fail the job completion if customer update fails - just log it
        }
      }

      broadcastTechnicianJobListRefreshForJob({
        ...job,
        assigned_technician_id:
          updateData.assigned_technician_id ??
          (job as any).assigned_technician_id ??
          job.assignedTechnicianId,
        completed_by: completedByTechnicianId,
        team_members: (job as any).team_members,
      });

      toast.success('Job completed successfully');
      // Brand completion WhatsApp when auto-send is ON (creates the review invite + link).
      // Refresh again after a successful send so "Message Sent" updates on the completed card.
      void import('@/lib/jobCompletionWhatsApp').then(({ queueJobCompletionWhatsAppAutoSend }) => {
        queueJobCompletionWhatsAppAutoSend(
          {
            ...(job as Record<string, unknown>),
            id: job.id,
            status: 'COMPLETED',
            actual_cost: parseFloat(billAmount) || (job as any).actual_cost,
            payment_amount: parseFloat(billAmount) || (job as any).payment_amount,
            service_brand: serviceBrand || (job as any).service_brand,
            completed_by: completedByTechnicianId,
            assigned_technician_id: updateData.assigned_technician_id ?? (job as any).assigned_technician_id,
            requirements: updateData.requirements,
            after_photos: updateData.after_photos,
            lead_source: (job as any).lead_source,
          },
          {
            onResult: (result) => {
              if (result === 'sent') onJobCompleted(job?.id);
            },
          }
        );
      });
      onJobCompleted(job?.id);
      handleClose();
    } catch (error: any) {
      console.error('❌ [CompleteJobDialog] Exception during job completion:', {
        error,
        errorMessage: error?.message,
        errorStack: error?.stack,
        jobId: job?.id
      });
      toast.error(`Failed to complete job: ${error?.message || 'Unknown error'}`);
      setIsSubmittingJobCompletion(false);
    }
  };

  const handleSubmit = async () => {
    if (!job) return;

    // Step 1: Bill Amount - validate and show confirmation
    if (completeJobStep === 1) {
      if (!serviceBrand) {
        toast.error('Please select service brand');
        return;
      }
      const billAmountNum = parseFloat(billAmount);
      if (!billAmount || isNaN(billAmountNum) || billAmountNum < 0) {
        toast.error('Please enter a valid bill amount');
        return;
      }
      // Show confirmation dialog
      setBillAmountConfirmOpen(true);
      return;
    }

    // Step 2: Bill Photo (optional) - move to next step
    if (completeJobStep === 2) {
      if (isBillPhotosUploading || billPhotos.some(hasPendingLocalOrUploadingPhoto)) {
        toast.error(
          isBillPhotosUploading
            ? 'Bill photo(s) are still uploading.'
            : 'Bill photo(s) must finish uploading before continuing.'
        );
        return;
      }

      // Check if we should skip AMC step (step 3)
      const billIsZero = isBillAmountZero();
      const isSoftener = isSoftenerService();
      const shouldSkipAMC = billIsZero || isSoftener;
      const needsOtp = needsOtpStep();
      
      // Determine next step:
      // - If should skip AMC: go directly to step 4 (payment) or step 7 (OTP) or step 6 (prefilter/submit)
      // - If not skipping AMC: go to step 3 (AMC)
      let nextStep: 3 | 4 | 6 | 7 = 3;
      if (shouldSkipAMC) {
        if (billIsZero) {
          // Skip AMC and payment steps
          // If OTP required, go to step 7, otherwise go to prefilter (step 6) or submit if softener
          nextStep = needsOtp ? 7 : 6;
        } else {
          // Skip AMC but go to payment step (step 4)
          nextStep = 4;
        }
      }
      
      // If skipping AMC and bill is zero and softener, check OTP first
      if (shouldSkipAMC && billIsZero && isSoftener) {
        setHasAMC(false);
        setCustomerHasPrefilter(null);
        if (needsOtp) {
          setCompleteJobStep(7);
          return;
        } else {
          setCompleteJobStep(6);
          // Directly call submission for softener with zero bill
          await performJobSubmission();
          return;
        }
      } else {
        setCompleteJobStep(nextStep);
        return;
      }
    }

    // Step 3: AMC Information (optional, can skip) - move to next step
    if (completeJobStep === 3) {
      // Skip AMC step if bill is zero or service is softener (shouldn't reach here, but safety check)
      const billIsZeroStep3 = isBillAmountZero();
      const isSoftenerStep3 = isSoftenerService();
      if (billIsZeroStep3 || isSoftenerStep3) {
        // Auto-skip AMC and proceed
        setHasAMC(false);
        const nextStep = billIsZeroStep3 ? 6 : 4;
        if (billIsZeroStep3 && isSoftenerStep3) {
          setCustomerHasPrefilter(null);
          setCompleteJobStep(6);
          // Directly call submission for softener with zero bill
          await performJobSubmission();
          return;
        } else {
          setCompleteJobStep(nextStep);
          return;
        }
      }
      
      // Only allow proceeding if hasAMC is not null (question has been answered)
      if (hasAMC === null) {
        toast.error('Please answer whether the customer needs AMC or not');
          return;
        }
      
      // If years is 0, treat it as no AMC
      const effectiveHasAMC = hasAMC === true && amcYears > 0;
      
      // Check if bill amount is zero - if so, skip payment steps (4 and 5)
      const billIsZeroStep3Continue = isBillAmountZero();
      const needsOtp = needsOtpStep();
      
      // Determine next step:
      // - If bill is zero: skip to step 7 (OTP) if required, or step 6 (prefilter) or submit if softener
      // - If bill is not zero: go to step 4 (payment mode)
      let nextStep: 4 | 6 | 7 = 4;
      const billIsZeroStep3Final = billIsZeroStep3Continue;
      if (billIsZeroStep3Final) {
        // Skip payment steps, check if OTP is required
        nextStep = needsOtp ? 7 : 6;
      }
      
      // If bill is zero and service is softener, check OTP first
      if (billIsZeroStep3Final && isSoftenerService()) {
        // Set customerHasPrefilter to null (not applicable for softener)
        setCustomerHasPrefilter(null);
        if (needsOtp) {
          setCompleteJobStep(7);
          return;
        } else {
          setCompleteJobStep(6);
          // Directly call submission for softener with zero bill
          await performJobSubmission();
          return;
        }
      } else {
        setCompleteJobStep(nextStep);
        return;
      }
    }

    // Step 4: Payment Mode - validate and move to step 5
    if (completeJobStep === 4) {
      // Skip payment step if bill amount is zero (shouldn't reach here, but safety check)
      if (isBillAmountZero()) {
        // Skip to step 7 (OTP) if required, or step 6 (prefilter) or submit if softener
        const isSoftener = isSoftenerService();
        const needsOtp = needsOtpStep();
        if (needsOtp) {
          setCompleteJobStep(7);
          return;
        }
        if (isSoftener) {
          setCustomerHasPrefilter(null);
          setCompleteJobStep(6);
          // Directly call submission for softener with zero bill
          await performJobSubmission();
          return;
        } else {
          setCompleteJobStep(6);
          return;
        }
      }
      
      // Validate payment mode only if bill amount is not zero
      if (!paymentMode) {
        toast.error('Please select a payment mode');
        return;
      }
      // If Online, need to check QR code selection first
      if (paymentMode === 'ONLINE') {
        if (!selectedQrCodeId) {
          toast.error('Please select a QR code');
          return;
        }
      }
      // If Partial, validate cash + online and QR when online part > 0
      if (paymentMode === 'PARTIAL') {
        const cash = parseFloat(partialCashAmount) || 0;
        const online = parseFloat(partialOnlineAmount) || 0;
        const bill = parseFloat(billAmount) || 0;
        if (cash + online <= 0) {
          toast.error('Please enter cash and/or online amount');
          return;
        }
        const sum = Math.round((cash + online) * 100) / 100;
        const billRounded = Math.round(bill * 100) / 100;
        if (Math.abs(sum - billRounded) > 0.01) {
          toast.error('Cash + Online amount should equal bill amount');
          return;
        }
        if (online > 0 && !selectedQrCodeId) {
          toast.error('Please select a QR code for the online part');
          return;
        }
      }
      if (paymentMode === 'PENDING_PAYMENT') {
        const bill = parseMoneyAmount(billAmount);
        const paidToday =
          pendingPaidTodayEnabled && pendingPaidTodayMode === 'PARTIAL'
            ? (parseMoneyAmount(partialCashAmount) || 0) + (parseMoneyAmount(partialOnlineAmount) || 0)
            : pendingPaidTodayEnabled
              ? parseMoneyAmount(pendingPaidTodayAmount) || 0
              : 0;
        const err = validatePendingPaymentInputs({
          billAmount: bill,
          paidTodayEnabled: pendingPaidTodayEnabled,
          paidTodayMode: pendingPaidTodayMode,
          paidTodayAmount: paidToday,
          partialCash: parseMoneyAmount(partialCashAmount) || 0,
          partialOnline: parseMoneyAmount(partialOnlineAmount) || 0,
          promisedDate: promisedPaymentDate,
        });
        if (err) {
          toast.error(err);
          return;
        }
        const needsQr =
          pendingPaidTodayEnabled &&
          (pendingPaidTodayMode === 'ONLINE' ||
            (pendingPaidTodayMode === 'PARTIAL' && (parseMoneyAmount(partialOnlineAmount) || 0) > 0));
        if (needsQr && !selectedQrCodeId) {
          toast.error('Please select a QR code for today’s online payment');
          return;
        }
      }
      // Move to step 5 (Payment Screenshot)
      setCompleteJobStep(5);
      return;
    }

    // Step 5: Payment Screenshot (optional) - move to step 7 (OTP) if required, or step 6 (Prefilter)
    if (completeJobStep === 5) {
      if (
        isPaymentScreenshotUploading ||
        (typeof paymentScreenshot === 'string' &&
          paymentScreenshot.trim() !== '' &&
          !isUploadedMediaUrl(paymentScreenshot))
      ) {
        toast.error(
          isPaymentScreenshotUploading
            ? 'Payment screenshot is still uploading.'
            : 'Payment screenshot must finish uploading before continuing.'
        );
        return;
      }

      // Check if OTP is required
      const needsOtp = needsOtpStep();
      if (needsOtp) {
        // Go to OTP step (step 7)
        setCompleteJobStep(7);
        return;
      }
      
      // If service is softener, skip prefilter step and submit directly
      if (isSoftenerService()) {
        // Set customerHasPrefilter to null (not applicable for softener)
        setCustomerHasPrefilter(null);
        setCompleteJobStep(6);
        // Directly call submission for softener
        await performJobSubmission();
        return;
      } else {
        setCompleteJobStep(6);
        return;
      }
    }

    // Step 7: OTP Verification (if required)
    if (completeJobStep === 7) {
      // Validate OTP - check all 4 boxes are filled
      const otpValue = otpInput.join('');
      if (otpValue.length !== 4) {
        setOtpError('Please enter all 4 digits');
        return;
      }
      
      // OTP entered (any 4 digits), proceed to prefilter step (step 6) or submit if softener
      setOtpError('');
      if (isSoftenerService()) {
        // Set customerHasPrefilter to null (not applicable for softener)
        setCustomerHasPrefilter(null);
        setCompleteJobStep(6);
        // Directly call submission for softener
        await performJobSubmission();
        return;
      } else {
        setCompleteJobStep(6);
        return;
      }
    }

    // Step 6: Prefilter - submit the form (or submit directly if softener service skipped this step)
    if (completeJobStep === 6) {
      // Call the extracted submission function
      await performJobSubmission();
      return;
    }
  };

  if (!job) return null;

  return (
    <>
      <Dialog open={open} onOpenChange={(open) => {
        if (!open && !isSubmittingJobCompletion) {
          handleClose();
        }
      }}>
        <DialogContent className="w-[95vw] sm:w-[500px] max-w-[500px] h-[85vh] sm:h-[600px] max-h-[85vh] flex flex-col p-0">
          <DialogHeader className="px-6 pt-6 pb-4 flex-shrink-0 border-b">
            <DialogTitle>Complete Job</DialogTitle>
            <DialogDescription>
              {isSubmittingJobCompletion ? (
                <span className="text-blue-600 font-medium">
                  💾 Submitting job completion... Your data is saved safely.
                </span>
              ) : (
                <>
                  {completeJobStep === 1 && 'Enter the bill amount for this job'}
                  {completeJobStep === 2 && 'Upload bill photo (optional)'}
                  {completeJobStep === 3 && 'AMC Information (Optional - Can Skip)'}
                  {completeJobStep === 4 && 'Select payment mode and QR code'}
                  {completeJobStep === 5 && 'Upload payment screenshot (optional)'}
                  {completeJobStep === 7 && 'Enter OTP Verification'}
                  {completeJobStep === 6 && !isSoftenerService() && 'Does the customer have a prefilter?'}
                  {completeJobStep === 6 && isSoftenerService() && 'Complete Job'}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          
          {/* Scrollable Content - iOS Safari fix for scrolling */}
          <div 
            ref={completeJobScrollRef}
            className="flex-1 overflow-y-auto px-6 py-4"
            style={{
              WebkitOverflowScrolling: 'touch',
              touchAction: 'pan-y',
              overscrollBehavior: 'contain',
              minHeight: 0,
              position: 'relative',
            }}
          >
            {job && (
            <div className="p-3 bg-muted/40 rounded-lg mb-4">
              <div className="text-sm font-medium text-foreground">
                Job: {(job as any).job_number || job.jobNumber}
              </div>
              <div className="text-sm text-muted-foreground">
                {(job.serviceType || (job as any).service_type || 'N/A')} - {(job.serviceSubType || (job as any).service_sub_type || 'N/A')}
              </div>
              <div className="text-sm text-muted-foreground">
                Customer:{' '}
                <span className={customerNameClassName(job.customer as any)}>
                  {job.customer?.fullName ||
                    (job.customer as any)?.full_name ||
                    (job.customer as any)?.name ||
                    'Unknown'}
                </span>
              </div>
            </div>
            )}

            {/* Step Indicator - Fixed horizontal scroll and border clipping */}
            <div className="flex items-center justify-center mb-6 overflow-x-auto pb-2 -mx-2 px-2">
              <div className="flex items-center space-x-0.5 sm:space-x-1 min-w-0 flex-shrink-0 py-1">
                {/* Step 1 - Bill Amount */}
                <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                  completeJobStep === 1 ? 'bg-black text-white' : 
                  completeJobStep > 1 ? 'bg-black text-white' : 
                  'bg-gray-200 text-muted-foreground'
                }`}>
                  {completeJobStep === 1 && (
                    <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                  )}
                  <span className="relative z-10">1</span>
                </div>
                <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                  completeJobStep >= 2 ? 'bg-black' : 'bg-gray-200'
                }`}></div>
                
                {/* Step 2 - Bill Photo */}
                <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                  completeJobStep === 2 ? 'bg-black text-white' : 
                  completeJobStep > 2 ? 'bg-black text-white' : 
                  'bg-gray-200 text-muted-foreground'
                }`}>
                  {completeJobStep === 2 && (
                    <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                  )}
                  <span className="relative z-10">2</span>
                </div>
                <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                  completeJobStep >= 3 ? 'bg-black' : 'bg-gray-200'
                }`}></div>
                
                {/* Step 3 - AMC Info */}
                <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                  completeJobStep === 3 ? 'bg-black text-white' : 
                  completeJobStep > 3 ? 'bg-black text-white' : 
                  'bg-gray-200 text-muted-foreground'
                }`}>
                  {completeJobStep === 3 && (
                    <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                  )}
                  <span className="relative z-10">3</span>
                </div>
                <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                  completeJobStep >= 4 ? 'bg-black' : 'bg-gray-200'
                }`}></div>
                
                {/* Step 4 - Payment Mode */}
                <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                  completeJobStep === 4 ? 'bg-black text-white' : 
                  completeJobStep > 4 ? 'bg-black text-white' : 
                  'bg-gray-200 text-muted-foreground'
                }`}>
                  {completeJobStep === 4 && (
                    <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                  )}
                  <span className="relative z-10">4</span>
                </div>
                <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                  completeJobStep >= 5 ? 'bg-black' : 'bg-gray-200'
                }`}></div>
                
                {/* Step 5 - Payment Screenshot */}
                <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                  completeJobStep === 5 ? 'bg-black text-white' : 
                  completeJobStep > 5 ? 'bg-black text-white' : 
                  'bg-gray-200 text-muted-foreground'
                }`}>
                  {completeJobStep === 5 && (
                    <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                  )}
                  <span className="relative z-10">5</span>
                </div>
                <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                  completeJobStep >= (needsOtpStep() ? 7 : 6) ? 'bg-black' : 'bg-gray-200'
                }`}></div>
                
                {/* Step 6 - Prefilter (or Step 7 - OTP if required) */}
                {needsOtpStep() ? (
                  <>
                    {/* Step 7 - OTP Verification */}
                    <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                      completeJobStep === 7 ? 'bg-black text-white' : 
                      completeJobStep > 7 ? 'bg-black text-white' : 
                      'bg-gray-200 text-muted-foreground'
                    }`}>
                      {completeJobStep === 7 && (
                        <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                      )}
                      <span className="relative z-10">7</span>
                    </div>
                    <div className={`w-4 sm:w-6 md:w-8 h-0.5 sm:h-1 transition-colors flex-shrink-0 ${
                      completeJobStep >= 6 ? 'bg-black' : 'bg-gray-200'
                    }`}></div>
                    
                    {/* Step 6 - Prefilter */}
                    <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                      completeJobStep === 6 ? 'bg-black text-white' : 
                      'bg-gray-200 text-muted-foreground'
                    }`}>
                      {completeJobStep === 6 && (
                        <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                      )}
                      <span className="relative z-10">6</span>
                    </div>
                  </>
                ) : (
                  <div className={`flex items-center justify-center w-6 h-6 sm:w-7 sm:h-7 md:w-8 md:h-8 rounded-full text-xs font-medium flex-shrink-0 relative ${
                    completeJobStep === 6 ? 'bg-black text-white' : 
                    'bg-gray-200 text-muted-foreground'
                  }`}>
                    {completeJobStep === 6 && (
                      <div className="absolute inset-0 rounded-full border-2 border-black" style={{ margin: '-2px' }}></div>
                    )}
                    <span className="relative z-10">6</span>
                  </div>
                )}
              </div>
            </div>

            {/* Step 1: Bill Amount */}
            {completeJobStep === 1 && (
              <div className="space-y-4">
                <div className="space-y-3">
                  <Label className="text-base font-semibold">Service brand for this visit *</Label>
                  <p className="text-sm text-muted-foreground">
                    {isLoadingServiceBrand
                      ? 'Checking last completed job...'
                      : lastServiceBrand
                        ? `Last time served as ${getServiceBrandLabel(lastServiceBrand)}`
                        : 'No previous brand history found. Please select the service brand.'}
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() => setServiceBrand('elevenro')}
                      className={`p-4 rounded-lg border-2 transition-all duration-200 ${
                        serviceBrand === 'elevenro'
                          ? 'border-black bg-black text-white shadow-md'
                          : 'border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40'
                      }`}
                    >
                      <span className="font-medium text-sm">ElevenRO</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setServiceBrand('hydrogenro')}
                      className={`p-4 rounded-lg border-2 transition-all duration-200 ${
                        serviceBrand === 'hydrogenro'
                          ? 'border-black bg-black text-white shadow-md'
                          : 'border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40'
                      }`}
                    >
                      <span className="font-medium text-sm">HydrogenRO</span>
                    </button>
                  </div>
                </div>
                <div>
                  <Label htmlFor="bill-amount">Bill Amount *</Label>
                  <Input
                    id="bill-amount"
                    type="number"
                    placeholder="Enter bill amount"
                    value={billAmount}
                    onChange={(e) => {
                      setBillAmount(e.target.value);
                    }}
                    className="mt-1"
                    min="0"
                    step="0.01"
                  />
                  {billAmount && parseFloat(billAmount) > 0 && (
                    <p className="text-sm text-muted-foreground mt-2">
                      Bill Amount: ₹{(() => {
                        const amount = parseFloat(billAmount || '0');
                        const formatted = amount.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
                        return formatted.replace(/\.00$/, '');
                      })()}
                    </p>
                  )}
                </div>
                <div>
                  <Label htmlFor="completion-notes">Completion Notes (Optional)</Label>
                  <Textarea
                    id="completion-notes"
                    placeholder="Add any notes about the job completion..."
                    value={completionNotes}
                    onChange={(e) => setCompletionNotes(e.target.value)}
                    rows={3}
                    className="mt-1"
                  />
                </div>
              </div>
            )}

            {/* Step 2: Bill Photo */}
            {completeJobStep === 2 && (
              <div className="space-y-4">
                <div>
                  <Label>Upload Bill Photo (Optional)</Label>
                  <ImageUpload
                    onImagesChange={(images) => {
                      setBillPhotos(images);
                    }}
                    onCaptureSourcesChange={(sources) =>
                      setBillPhotoSources((prev) => ({ ...prev, ...sources }))
                    }
                    initialImages={billPhotos}
                    onUploadStateChange={setIsBillPhotosUploading}
                    maxImages={5}
                    folder="bills"
                    title=""
                    description=""
                    maxWidth={1024}
                    quality={0.5}
                    aggressiveCompression={true}
                    jobId={job?.id}
                    photoType="bill"
                  />
                </div>
              </div>
            )}

            {/* Step 3: AMC Info */}
            {completeJobStep === 3 && !isBillAmountZero() && !isSoftenerService() && (
              <div className="space-y-4">
                {hasAMC === null ? (
                  <>
                    <div className="space-y-3">
                      <Label className="text-base font-semibold">Does the customer need AMC?</Label>
                      <div className="grid grid-cols-2 gap-4">
                        <button
                          type="button"
                          onClick={() => {
                            setHasAMC(true);
                            const today = getTodayLocalDate();
                            setAmcDateGiven(today);
                            setAmcYears(1);
                            calculateAMCEndDate(today, 1);
                          }}
                          className="p-4 rounded-lg border-2 transition-all duration-200 border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40"
                        >
                          <div className="flex flex-col items-center gap-2">
                            <div className="w-5 h-5 rounded-full border-2 flex items-center justify-center border-gray-400">
                            </div>
                            <span className="font-medium text-sm">Yes</span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setHasAMC(false);
                            setAmcDateGiven('');
                            setAmcEndDate('');
                            setAmcYears(0);
                            setAmcIncludesPrefilter(false);
                            setAmcAdditionalInfo('');
                            // Auto-advance to next step if No
                            setCompleteJobStep(4);
                          }}
                          className="p-4 rounded-lg border-2 transition-all duration-200 border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40"
                        >
                          <div className="flex flex-col items-center gap-2">
                            <div className="w-5 h-5 rounded-full border-2 flex items-center justify-center border-gray-400">
                            </div>
                            <span className="font-medium text-sm">No</span>
                          </div>
                        </button>
                      </div>
                    </div>
                  </>
                ) : hasAMC === true ? (
                  <div className="space-y-4">
                    <div>
                      <Label htmlFor="amc-date-given">AMC Date of Agreement *</Label>
                      <DatePicker
                          value={amcDateGiven || undefined}
                          onChange={(v) => {
                            if (v) {
                              setAmcDateGiven(v);
                              if (amcYears > 0) calculateAMCEndDate(v, amcYears);
                            }
                          }}
                          placeholder="Pick date"
                          className="mt-1"
                        />
                    </div>
                    <div>
                      <Label htmlFor="amc-years">Number of Years *</Label>
                      <Select value={amcYears.toString()} onValueChange={(value) => {
                        const years = parseInt(value);
                        setAmcYears(years);
                        if (amcDateGiven) {
                          calculateAMCEndDate(amcDateGiven, years);
                        }
                      }}>
                        <SelectTrigger className="mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="1">1 Year</SelectItem>
                          <SelectItem value="2">2 Years</SelectItem>
                          <SelectItem value="3">3 Years</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="amc-end-date">AMC End Date *</Label>
                      <DatePicker
                          value={amcEndDate || undefined}
                          onChange={(v) => v && setAmcEndDate(v)}
                          placeholder="Pick date"
                          disabled
                          className="mt-1"
                        />
                    </div>
                    <div className="flex items-center space-x-2">
                      <input
                        type="checkbox"
                        id="amc-prefilter"
                        checked={amcIncludesPrefilter}
                        onChange={(e) => setAmcIncludesPrefilter(e.target.checked)}
                        className="w-4 h-4"
                      />
                      <Label htmlFor="amc-prefilter" className="cursor-pointer">Includes Prefilter</Label>
                    </div>
                    <div>
                      <Label htmlFor="amc-additional-info">Additional Information (Optional)</Label>
                      <Textarea
                        id="amc-additional-info"
                        placeholder="Any additional notes about the AMC..."
                        value={amcAdditionalInfo}
                        onChange={(e) => setAmcAdditionalInfo(e.target.value)}
                        rows={2}
                        className="mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-sm font-medium">AMC service period (auto job creation)</Label>
                      <Select
                        value={amcServicePeriodKind}
                        onValueChange={(v: '4' | '6' | 'custom' | 'no_auto') => setAmcServicePeriodKind(v)}
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="4">Every 4 months</SelectItem>
                          <SelectItem value="6">Every 6 months</SelectItem>
                          <SelectItem value="custom">Custom (months)</SelectItem>
                          <SelectItem value="no_auto">No auto</SelectItem>
                        </SelectContent>
                      </Select>
                      {amcServicePeriodKind === 'custom' && (
                        <Input
                          type="number"
                          min={1}
                          max={24}
                          value={amcServicePeriodCustomMonths}
                          onChange={(e) => setAmcServicePeriodCustomMonths(Math.max(1, parseInt(e.target.value, 10) || 1))}
                          className="mt-1"
                          placeholder="Months"
                        />
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* Step 4: Payment Mode */}
            {completeJobStep === 4 && !isBillAmountZero() && (
              <div className="space-y-4">
                <div>
                  <Label htmlFor="payment-mode">Payment Mode *</Label>
                  <Select 
                    value={paymentMode} 
                    onValueChange={(value: 'CASH' | 'ONLINE' | 'PARTIAL' | 'PENDING_PAYMENT') => {
                      setPaymentMode(value);
                      if (value === 'CASH') {
                        setQrCodeType('');
                        setSelectedQrCodeId('');
                        setPaymentScreenshot('');
                      }
                      if (value === 'PARTIAL') {
                        setPartialCashAmount('');
                        setPartialOnlineAmount('');
                        setQrCodeType('');
                        setSelectedQrCodeId('');
                        setPaymentScreenshot('');
                      }
                      if (value === 'PENDING_PAYMENT') {
                        setPendingPaidTodayEnabled(false);
                        setPendingPaidTodayMode('');
                        setPendingPaidTodayAmount('');
                        setPartialCashAmount('');
                        setPartialOnlineAmount('');
                        setPromisedPaymentDate('');
                        setQrCodeType('');
                        setSelectedQrCodeId('');
                        setPaymentScreenshot('');
                      } else {
                        setPendingPaidTodayEnabled(false);
                        setPendingPaidTodayMode('');
                        setPendingPaidTodayAmount('');
                      }
                    }}
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Select payment mode" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CASH">Cash</SelectItem>
                      <SelectItem value="ONLINE">Online</SelectItem>
                      <SelectItem value="PARTIAL">Partial (Cash + Online)</SelectItem>
                      <SelectItem value="PENDING_PAYMENT">Pending Payment</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {paymentMode === 'PENDING_PAYMENT' && (
                  <PendingPaymentFields
                    billAmount={parseMoneyAmount(billAmount) || 0}
                    paidTodayEnabled={pendingPaidTodayEnabled}
                    onPaidTodayEnabledChange={(v) => {
                      setPendingPaidTodayEnabled(v);
                      if (!v) {
                        setPendingPaidTodayMode('');
                        setPendingPaidTodayAmount('');
                        setPartialCashAmount('');
                        setPartialOnlineAmount('');
                        setQrCodeType('');
                        setSelectedQrCodeId('');
                      }
                    }}
                    paidTodayMode={pendingPaidTodayMode}
                    onPaidTodayModeChange={(v) => {
                      setPendingPaidTodayMode(v);
                      setPendingPaidTodayAmount('');
                      setPartialCashAmount('');
                      setPartialOnlineAmount('');
                      setQrCodeType('');
                      setSelectedQrCodeId('');
                    }}
                    paidTodayAmount={pendingPaidTodayAmount}
                    onPaidTodayAmountChange={setPendingPaidTodayAmount}
                    partialCashAmount={partialCashAmount}
                    onPartialCashAmountChange={setPartialCashAmount}
                    partialOnlineAmount={partialOnlineAmount}
                    onPartialOnlineAmountChange={setPartialOnlineAmount}
                    promisedDate={promisedPaymentDate}
                    onPromisedDateChange={setPromisedPaymentDate}
                    sanitizeMoneyInput={sanitizeMoneyInput}
                    parseMoneyAmount={parseMoneyAmount}
                  />
                )}

                {paymentMode === 'PARTIAL' && (
                  <div className="space-y-3 pl-4 border-l-2 border-border">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor="partial-cash">Cash amount (₹)</Label>
                        <Input
                          id="partial-cash"
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={partialCashAmount}
                          onChange={(e) => {
                            const v = e.target.value;
                            setPartialCashAmount(v);
                            const bill = parseFloat(billAmount) || 0;
                            if (v !== '' && !/^\s*$/.test(v)) {
                              const cash = parseFloat(v.replace(/,/g, '')) || 0;
                              if (!Number.isNaN(cash) && bill >= 0) {
                                const online = Math.max(0, Math.round((bill - cash) * 100) / 100);
                                setPartialOnlineAmount(online === Math.floor(online) ? String(Math.floor(online)) : online.toFixed(2));
                              }
                            }
                          }}
                          className="mt-1"
                        />
                      </div>
                      <div>
                        <Label htmlFor="partial-online">Online amount (₹)</Label>
                        <Input
                          id="partial-online"
                          type="text"
                          inputMode="decimal"
                          placeholder="0"
                          value={partialOnlineAmount}
                          onChange={(e) => {
                            const v = e.target.value;
                            setPartialOnlineAmount(v);
                            const bill = parseFloat(billAmount) || 0;
                            if (v !== '' && !/^\s*$/.test(v)) {
                              const online = parseFloat(v.replace(/,/g, '')) || 0;
                              if (!Number.isNaN(online) && bill >= 0) {
                                const cash = Math.max(0, Math.round((bill - online) * 100) / 100);
                                setPartialCashAmount(cash === Math.floor(cash) ? String(Math.floor(cash)) : cash.toFixed(2));
                              }
                            }
                          }}
                          className="mt-1"
                        />
                      </div>
                    </div>
                  </div>
                )}
                
                {(paymentMode === 'ONLINE' ||
                  paymentMode === 'PARTIAL' ||
                  (paymentMode === 'PENDING_PAYMENT' &&
                    pendingPaidTodayEnabled &&
                    (pendingPaidTodayMode === 'ONLINE' ||
                      (pendingPaidTodayMode === 'PARTIAL' &&
                        (parseMoneyAmount(partialOnlineAmount) || 0) > 0)))) && (
                  <div className="space-y-4 pl-4 border-l-2 border-border">
                    <div>
                      <Label htmlFor="qr-code-type">Select QR Code *</Label>
                      <Select 
                        value={selectedQrCodeId} 
                        onValueChange={(value) => {
                          setSelectedQrCodeId(value);
                          if (value.startsWith('common_')) {
                            setQrCodeType('common');
                          } else if (value.startsWith('technician_')) {
                            setQrCodeType('technician');
                          } else if (value.startsWith('upi_')) {
                            setQrCodeType('upi');
                          }
                        }}
                      >
                        <SelectTrigger className="mt-1">
                          <SelectValue placeholder="Select QR code" />
                        </SelectTrigger>
                        <SelectContent className="!z-[100]">
                          {localCommonQrCodes.length === 0 &&
                          upiAccounts.length === 0 &&
                          technicians.filter((t) => !isSuspendedTechnicianAccount(t) && technicianHasPaymentQr(t as any)).length ===
                            0 ? (
                            <SelectItem value="no-qr" disabled>
                              No QR codes available
                            </SelectItem>
                          ) : (
                            <>
                              {upiAccounts.length > 0 && (
                                <>
                                  {upiAccounts.map((acc) => (
                                    <SelectItem key={`upi_${acc.id}`} value={`upi_${acc.id}`}>
                                      {acc.label}
                                      {acc.dynamicUpiEnabled !== false && acc.upiId
                                        ? ' · Dynamic UPI'
                                        : acc.qrCodeUrl
                                          ? ' · Static QR Photo'
                                          : ''}
                                    </SelectItem>
                                  ))}
                                </>
                              )}
                              {localCommonQrCodes.length > 0 && (
                                <>
                                  {localCommonQrCodes.map((qr) => (
                                    <SelectItem key={`common_${qr.id}`} value={`common_${qr.id}`}>
                                      {qr.name}
                                    </SelectItem>
                                  ))}
                                </>
                              )}
                              {technicians
                                .filter((t) => !isSuspendedTechnicianAccount(t) && technicianHasPaymentQr(t as any))
                                .map((tech) => (
                                  <SelectItem key={`technician_${tech.id}`} value={`technician_${tech.id}`}>
                                    {tech.fullName}'s QR Code
                                  </SelectItem>
                                ))}
                            </>
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    {selectedQrCodeId && (
                      <div className="mt-4 p-4 bg-primary/10 border border-primary rounded-lg">
                        <p className="text-sm font-semibold text-primary mb-3 text-center">
                          QR Code - Show to Customer
                        </p>
                        <div className="flex justify-center">
                          {selectedQrCodeId.startsWith('common_') ? (() => {
                            const qrId = selectedQrCodeId.replace('common_', '');
                            const selectedQr = localCommonQrCodes.find(qr => qr.id === qrId);
                            if (!selectedQr) {
                              return (
                                <div className="text-center p-4">
                                  <p className="text-sm text-red-500">QR code not found</p>
                                </div>
                              );
                            }
                            const onlineAmt = (() => {
                              if (paymentMode === 'PARTIAL') {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'PARTIAL'
                              ) {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'ONLINE'
                              ) {
                                const paid = parseMoneyAmount(pendingPaidTodayAmount);
                                return Number.isFinite(paid) && paid > 0
                                  ? paid
                                  : parseMoneyAmount(billAmount);
                              }
                              return parseMoneyAmount(billAmount);
                            })();
                            if (isDynamicUpiQr(selectedQr)) {
                              return (
                                <DynamicUpiQrDisplay
                                  upiId={selectedQr.upiId || ''}
                                  payeeName={selectedQr.payeeName || selectedQr.name}
                                  amount={onlineAmt}
                                  note={
                                    job?.customer?.fullName ||
                                    (job?.customer as any)?.full_name ||
                                    selectedQr.name
                                  }
                                  phone={selectedQr.phone}
                                  label={selectedQr.name}
                                  fallbackImageUrl={selectedQr.qrCodeUrl}
                                />
                              );
                            }
                            if (!selectedQr.qrCodeUrl) {
                              return (
                                <div className="text-center p-4">
                                  <p className="text-sm text-red-500">
                                    No QR image — enable Dynamic UPI or upload an image in Settings
                                  </p>
                                </div>
                              );
                            }
                            return (
                              <div className="text-center">
                                <p className="text-sm font-medium mb-3 text-foreground/90">{selectedQr.name}</p>
                                <img 
                                  src={selectedQr.qrCodeUrl} 
                                  alt={selectedQr.name}
                                  className="w-64 h-64 object-contain mx-auto border-2 border-primary rounded-lg shadow-lg bg-card p-3"
                                  onError={(e) => {
                                    console.error('Failed to load QR code:', selectedQr.qrCodeUrl);
                                  }}
                                />
                              </div>
                            );
                          })() : selectedQrCodeId.startsWith('technician_') ? (() => {
                            const techId = selectedQrCodeId.replace('technician_', '');
                            const selectedTech = technicians.find(t => t.id === techId);
                            if (!selectedTech || isSuspendedTechnicianAccount(selectedTech) || !technicianHasPaymentQr(selectedTech as any)) {
                              return (
                                <div className="text-center p-4">
                                  <p className="text-sm text-red-500">QR code not found</p>
                                  <p className="text-xs text-muted-foreground mt-1">Technician QR code not available</p>
                                </div>
                              );
                            }
                            const onlineAmt = (() => {
                              if (paymentMode === 'PARTIAL') {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'PARTIAL'
                              ) {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'ONLINE'
                              ) {
                                const paid = parseMoneyAmount(pendingPaidTodayAmount);
                                return Number.isFinite(paid) && paid > 0
                                  ? paid
                                  : parseMoneyAmount(billAmount);
                              }
                              return parseMoneyAmount(billAmount);
                            })();
                            if (isDynamicUpiTechnician(selectedTech as any)) {
                              return (
                                <DynamicUpiQrDisplay
                                  upiId={(selectedTech as any).upiId || ''}
                                  payeeName={
                                    (selectedTech as any).payeeName || selectedTech.fullName
                                  }
                                  amount={onlineAmt}
                                  note={
                                    job?.customer?.fullName ||
                                    (job?.customer as any)?.full_name ||
                                    selectedTech.fullName
                                  }
                                  phone={(selectedTech as any).upiPhone}
                                  label={`${selectedTech.fullName}'s QR`}
                                  fallbackImageUrl={(selectedTech as any).qrCode}
                                />
                              );
                            }
                            return (
                              <div className="text-center">
                                <p className="text-sm font-medium mb-3 text-foreground/90">
                                  {selectedTech.fullName}'s QR Code
                                </p>
                                <img 
                                  src={(selectedTech as any).qrCode} 
                                  alt={`${selectedTech.fullName}'s QR Code`}
                                  className="w-64 h-64 object-contain mx-auto border-2 border-primary rounded-lg shadow-lg bg-card p-3"
                                  onError={(e) => {
                                    console.error('Failed to load technician QR code:', (selectedTech as any).qrCode);
                                  }}
                                />
                              </div>
                            );
                          })() : selectedQrCodeId.startsWith('upi_') ? (() => {
                            const upiAccountId = selectedQrCodeId.replace('upi_', '');
                            const selectedAccount = upiAccounts.find((a) => a.id === upiAccountId);
                            if (!selectedAccount) {
                              return (
                                <div className="text-center p-4">
                                  <p className="text-sm text-red-500">UPI Account not found</p>
                                </div>
                              );
                            }
                            const onlineAmt = (() => {
                              if (paymentMode === 'PARTIAL') {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'PARTIAL'
                              ) {
                                return parseMoneyAmount(partialOnlineAmount);
                              }
                              if (
                                paymentMode === 'PENDING_PAYMENT' &&
                                pendingPaidTodayMode === 'ONLINE'
                              ) {
                                const paid = parseMoneyAmount(pendingPaidTodayAmount);
                                return Number.isFinite(paid) && paid > 0
                                  ? paid
                                  : parseMoneyAmount(billAmount);
                              }
                              return parseMoneyAmount(billAmount);
                            })();
                            if (selectedAccount.dynamicUpiEnabled !== false && selectedAccount.upiId) {
                              return (
                                <DynamicUpiQrDisplay
                                  upiId={selectedAccount.upiId}
                                  payeeName={selectedAccount.payeeName || selectedAccount.label}
                                  amount={onlineAmt}
                                  note={
                                    job?.customer?.fullName ||
                                    (job?.customer as any)?.full_name ||
                                    selectedAccount.label
                                  }
                                  phone={selectedAccount.phone}
                                  label={selectedAccount.label}
                                  fallbackImageUrl={selectedAccount.qrCodeUrl}
                                />
                              );
                            }
                            if (!selectedAccount.qrCodeUrl) {
                              return (
                                <div className="text-center p-4">
                                  <p className="text-sm text-red-500">
                                    No QR photo uploaded for this account in Settings
                                  </p>
                                </div>
                              );
                            }
                            return (
                              <div className="text-center">
                                <p className="text-sm font-medium mb-3 text-foreground/90">{selectedAccount.label}</p>
                                <img 
                                  src={selectedAccount.qrCodeUrl} 
                                  alt={selectedAccount.label}
                                  className="w-64 h-64 object-contain mx-auto border-2 border-primary rounded-lg shadow-lg bg-card p-3"
                                  onError={() => {
                                    console.error('Failed to load QR code:', selectedAccount.qrCodeUrl);
                                  }}
                                />
                              </div>
                            );
                          })() : null}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Step 5: Payment Screenshot */}
            {completeJobStep === 5 && !isBillAmountZero() && (
              <div className="space-y-4">
                <div>
                  <Label>Payment Screenshot (Optional)</Label>
                  <p className="text-sm text-muted-foreground mb-2">
                    {paymentMode === 'ONLINE' || paymentMode === 'PARTIAL'
                      ? 'Upload payment confirmation screenshot (optional)' 
                      : 'Upload payment receipt (optional)'}
                  </p>
                  <ImageUpload
                    onImagesChange={(images) => {
                      setPaymentScreenshot(images[0] || '');
                    }}
                    initialImages={paymentScreenshot ? [paymentScreenshot] : []}
                    onUploadStateChange={setIsPaymentScreenshotUploading}
                    maxImages={1}
                    folder="payment-receipts"
                    title=""
                    description=""
                    maxWidth={800}
                    quality={0.3}
                    aggressiveCompression={true}
                    useSecondaryAccount={true}
                    jobId={job?.id}
                    photoType="payment"
                  />
                </div>
              </div>
            )}

            {/* Step 7: OTP Verification */}
            {completeJobStep === 7 && needsOtpStep() && (
              <div className="space-y-4">
                <div>
                  <Label>Enter 4-Digit OTP *</Label>
                  <p className="text-sm text-muted-foreground mb-4">
                    Please enter the 4-digit OTP to verify job completion
                  </p>
                  <div className="flex justify-center gap-3">
                    {[0, 1, 2, 3].map((index) => (
                      <Input
                        key={index}
                        ref={(el) => {
                          otpInputRefs.current[index] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={1}
                        value={otpInput[index]}
                        onChange={(e) => {
                          const value = e.target.value.replace(/\D/g, ''); // Only allow digits
                          if (value.length <= 1) {
                            const newOtp = [...otpInput];
                            newOtp[index] = value;
                            setOtpInput(newOtp);
                            setOtpError(''); // Clear error when user types
                            
                            // Auto-focus next box if value entered
                            if (value && index < 3) {
                              otpInputRefs.current[index + 1]?.focus();
                            }
                          }
                        }}
                        onKeyDown={(e) => {
                          // Handle backspace to go to previous box
                          if (e.key === 'Backspace' && !otpInput[index] && index > 0) {
                            otpInputRefs.current[index - 1]?.focus();
                          }
                        }}
                        onPaste={(e) => {
                          e.preventDefault();
                          const pastedData = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 4);
                          if (pastedData.length > 0) {
                            const newOtp = ['', '', '', ''];
                            for (let i = 0; i < pastedData.length && i < 4; i++) {
                              newOtp[i] = pastedData[i];
                            }
                            setOtpInput(newOtp);
                            setOtpError('');
                            // Focus the next empty box or the last box
                            const nextIndex = Math.min(pastedData.length, 3);
                            otpInputRefs.current[nextIndex]?.focus();
                          }
                        }}
                        className="w-14 h-14 text-center text-2xl font-mono border-2 focus:border-black"
                        autoFocus={index === 0}
                      />
                    ))}
                  </div>
                  {otpError && (
                    <p className="text-sm text-red-500 mt-2 text-center">{otpError}</p>
                  )}
                  <p className="text-xs text-muted-foreground mt-2 text-center">
                    The OTP was generated when this job was created
                  </p>
                </div>
              </div>
            )}

            {/* Step 6: Prefilter Question or Softener Complete */}
            {completeJobStep === 6 && isSoftenerService() && (
              <div className="space-y-4">
                <label className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3 py-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={askForReview}
                    onChange={(e) => setAskForReview(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300"
                  />
                  <span>
                    <span className="block text-sm font-medium">Ask customer to review us</span>
                    <span className="block text-xs text-muted-foreground mt-0.5">
                      Sends a review page linked to this technician with the completion WhatsApp.
                    </span>
                  </span>
                </label>
              </div>
            )}

            {completeJobStep === 6 && !isSoftenerService() && (
              <div className="space-y-4">
                <div className="space-y-3">
                  <Label className="text-base font-semibold">Does the customer have a prefilter?</Label>
                  <div className="grid grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() => setCustomerHasPrefilter(true)}
                      className={`p-4 rounded-lg border-2 transition-all duration-200 ${
                        customerHasPrefilter === true
                          ? 'border-black bg-black text-white shadow-md'
                          : 'border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex flex-col items-center gap-2">
                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                          customerHasPrefilter === true
                            ? 'border-white bg-card'
                            : 'border-gray-400'
                        }`}>
                          {customerHasPrefilter === true && (
                            <div className="w-2.5 h-2.5 rounded-full bg-black"></div>
                          )}
                        </div>
                        <span className="font-medium text-sm">Yes</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomerHasPrefilter(false)}
                      className={`p-4 rounded-lg border-2 transition-all duration-200 ${
                        customerHasPrefilter === false
                          ? 'border-black bg-black text-white shadow-md'
                          : 'border-border bg-card text-foreground/90 hover:border-primary/30 hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex flex-col items-center gap-2">
                        <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                          customerHasPrefilter === false
                            ? 'border-white bg-card'
                            : 'border-gray-400'
                        }`}>
                          {customerHasPrefilter === false && (
                            <div className="w-2.5 h-2.5 rounded-full bg-black"></div>
                          )}
                        </div>
                        <span className="font-medium text-sm">No</span>
                      </div>
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label className="text-base font-semibold">Raw water TDS (ppm) <span className="text-red-600">*</span></Label>
                  <Input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 500"
                    value={rawWaterTds}
                    onChange={(e) => setRawWaterTds(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    className="max-w-[140px]"
                    required
                  />
                </div>
                <label className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-3 py-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={askForReview}
                    onChange={(e) => setAskForReview(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-gray-300"
                  />
                  <span>
                    <span className="block text-sm font-medium">Ask customer to review us</span>
                    <span className="block text-xs text-muted-foreground mt-0.5">
                      Sends a review page linked to this technician with the completion WhatsApp.
                    </span>
                  </span>
                </label>
              </div>
            )}
          </div>

          <DialogFooter className="px-6 py-4 flex-shrink-0 border-t">
            <Button
              variant="outline"
              onClick={() => {
                if (completeJobStep > 1) {
                      setCompleteJobStep((prev) => {
                        // If going back from step 6 and OTP is required, go to step 7, not step 5
                        if (prev === 6 && needsOtpStep()) {
                          return 7;
                        }
                        // If going back from step 7, go to step 5
                        if (prev === 7) {
                          return 5;
                        }
                        return (prev - 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7;
                      });
                      setOtpError(''); // Clear OTP error when going back
                      if (completeJobStep === 7) {
                        setOtpInput(['', '', '', '']); // Reset OTP when going back
                      }
                } else {
                  handleClose();
                }
              }}
              disabled={isSubmittingJobCompletion}
            >
              {completeJobStep > 1 ? 'Back' : 'Cancel'}
            </Button>
            {completeJobStep === 2 && (
              <Button
                variant="outline"
                onClick={() => {
                  // Skip bill photo step
                  const billIsZero = isBillAmountZero();
                  const isSoftener = isSoftenerService();
                  const shouldSkipAMC = billIsZero || isSoftener;
                  
                  let nextStep: 3 | 4 | 6 = 3;
                  if (shouldSkipAMC) {
                    if (billIsZero) {
                      nextStep = 6;
                    } else {
                      nextStep = 4;
                    }
                  }
                  
                  if (shouldSkipAMC && billIsZero && isSoftener) {
                    setHasAMC(false);
                    setCustomerHasPrefilter(null);
                    setCompleteJobStep(6);
                  } else {
                    setCompleteJobStep(nextStep);
                  }
                }}
                disabled={
                  isSubmittingJobCompletion ||
                  isBillPhotosUploading ||
                  billPhotos.some(hasPendingLocalOrUploadingPhoto)
                }
              >
                Skip
              </Button>
            )}
            {completeJobStep === 3 && !isBillAmountZero() && !isSoftenerService() && (
              <Button
                variant="outline"
                onClick={() => {
                  // Skip AMC step - go to payment step (step 4)
                  setHasAMC(false);
                  setAmcDateGiven('');
                  setAmcEndDate('');
                  setAmcYears(0);
                  setAmcIncludesPrefilter(false);
                  setAmcAdditionalInfo('');
                  setCompleteJobStep(4);
                }}
                disabled={isSubmittingJobCompletion}
              >
                Skip AMC
              </Button>
            )}
            <Button
              onClick={handleSubmit}
              className="bg-black hover:bg-gray-800 !text-white font-semibold"
              disabled={
                isSubmittingJobCompletion || 
                (completeJobStep === 1 && !serviceBrand) ||
                (completeJobStep === 2 &&
                  (isBillPhotosUploading || billPhotos.some(hasPendingLocalOrUploadingPhoto))) ||
                (completeJobStep === 5 &&
                  (isPaymentScreenshotUploading ||
                    (typeof paymentScreenshot === 'string' &&
                      paymentScreenshot.trim() !== '' &&
                      !isUploadedMediaUrl(paymentScreenshot)))) ||
                (completeJobStep === 6 && (isBillPhotosUploading || isPaymentScreenshotUploading)) ||
                // Step 6 validation: Raw water TDS required for RO jobs
                (completeJobStep === 6 && !isSoftenerService() && !rawWaterTds.trim()) ||
                // Step 4 validation: only require payment mode if bill amount is not zero
                (completeJobStep === 4 && !isBillAmountZero() && !paymentMode) || 
                (completeJobStep === 4 && !isBillAmountZero() && paymentMode === 'ONLINE' && !selectedQrCodeId) ||
                (completeJobStep === 4 && !isBillAmountZero() && paymentMode === 'PARTIAL' && (
                  (parseFloat(partialCashAmount) || 0) + (parseFloat(partialOnlineAmount) || 0) <= 0 ||
                  (parseFloat(partialOnlineAmount) || 0) > 0 && !selectedQrCodeId
                )) ||
                (completeJobStep === 4 &&
                  !isBillAmountZero() &&
                  paymentMode === 'PENDING_PAYMENT' &&
                  (!promisedPaymentDate ||
                    (pendingPaidTodayEnabled &&
                      (!pendingPaidTodayMode ||
                        (pendingPaidTodayMode === 'PARTIAL'
                          ? !(
                              parseMoneyAmount(partialCashAmount) > 0 &&
                              parseMoneyAmount(partialOnlineAmount) > 0
                            )
                          : !(parseMoneyAmount(pendingPaidTodayAmount) > 0)) ||
                        ((pendingPaidTodayMode === 'ONLINE' ||
                          (pendingPaidTodayMode === 'PARTIAL' &&
                            (parseMoneyAmount(partialOnlineAmount) || 0) > 0)) &&
                          !selectedQrCodeId))))) ||
                // Step 7 validation: require OTP if step is 7
                (completeJobStep === 7 && otpInput.join('').length !== 4)
              }
            >
              {isSubmittingJobCompletion ||
              (completeJobStep === 2 &&
                (isBillPhotosUploading || billPhotos.some(hasPendingLocalOrUploadingPhoto))) ||
              (completeJobStep === 5 &&
                (isPaymentScreenshotUploading ||
                  (typeof paymentScreenshot === 'string' &&
                    paymentScreenshot.trim() !== '' &&
                    !isUploadedMediaUrl(paymentScreenshot)))) ||
              (completeJobStep === 6 && (isBillPhotosUploading || isPaymentScreenshotUploading)) ? (
                <>
                  <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                  {isSubmittingJobCompletion ? 'Completing...' : 'Uploading...'}
                </>
              ) : (
                (completeJobStep === 6 || (completeJobStep === 3 && isBillAmountZero() && isSoftenerService()) || (completeJobStep === 5 && isSoftenerService() && !needsOtpStep())) 
                  ? 'Complete Job' 
                  : 'Next'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bill Amount Confirmation Dialog */}
      <AlertDialog open={billAmountConfirmOpen} onOpenChange={setBillAmountConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Bill Amount</AlertDialogTitle>
            <AlertDialogDescription>
              Please confirm the bill amount before proceeding:
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-4">
            <div className="text-center">
              <div className="text-3xl font-bold text-foreground mb-2">
                ₹{(() => {
                  const amount = parseFloat(billAmount || '0');
                  const formatted = amount.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
                  return formatted.replace(/\.00$/, '');
                })()}
              </div>
              <div className="text-sm text-muted-foreground">
                Job: {(job as any).job_number || job.jobNumber}
              </div>
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setBillAmountConfirmOpen(false);
                setCompleteJobStep(2);
              }}
              className="bg-black hover:bg-gray-800 !text-white font-semibold"
            >
              Confirm & Continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
