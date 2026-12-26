import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { 
  Phone, 
  ArrowLeft,
  ArrowRight,
  Search, 
  Filter,
  X,
  Calendar,
  CheckCircle2,
  XCircle,
  Lock,
  Camera,
  FileText,
  Loader2,
  Users,
  MoreHorizontal,
  CalendarPlus,
} from 'lucide-react';

// WhatsApp Icon Component
const WhatsAppIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893A11.821 11.821 0 0020.885 3.488"/>
  </svg>
);
import { toast } from 'sonner';
import { registerAdminPWA } from '@/lib/pwa';
import { db, supabase, type CallingPageRpcRow } from '@/lib/supabase';
import { Customer } from '@/types';
import { customerNameClassName } from '@/lib/customerDisplay';
import CustomerPhotoGalleryDialog from '@/components/admin/CustomerPhotoGalleryDialog';
import { stickerPhotoUrlsFromJob } from '@/lib/brandSticker';
import CustomerReportDialog from '@/components/admin/CustomerReportDialog';
import PhotoViewerDialog from '@/components/admin/PhotoViewerDialog';
import CallingBulkWhatsAppDialog from '@/components/admin/CallingBulkWhatsAppDialog';
import { WhatsAppCustomizeSendDialog } from '@/components/admin/WhatsAppCustomizeSendDialog';
import NewJobDialog from '@/components/admin/NewJobDialog';
import { Checkbox } from '@/components/ui/checkbox';
import { useSuspendDialogForPhotoViewer } from '@/lib/suspendDialogForPhotoViewer';
import { transformCustomerData } from '@/lib/adminDashboardTransforms';
import { callingBulkPhone } from '@/lib/callingBulkWhatsApp';
import {
  callingContextFromCustomer,
  CALLING_WA_REMINDER_TEMPLATES,
  suggestCallingFilterDue,
} from '@/lib/calling-whatsapp-templates';

interface CallHistory {
  id: string;
  customer_id: string;
  contact_type: 'CALL' | 'WHATSAPP' | 'SMS' | 'EMAIL';
  phone_number: string;
  message_sent?: string;
  status: string;
  notes?: string;
  contacted_at: string;
}

interface CustomerWithHistory extends Customer {
  lastServiceDate?: string;
  daysSinceService?: number;
  lastServiceSubType?: string | null;
  lastServiceType?: string | null;
  lastContacted?: string;
  daysSinceContact?: number;
  lastContactStatus?: string;
  lastContactType?: string | null;
  lastWhatsAppAt?: string;
  daysSinceWhatsApp?: number;
  lastWhatsAppStatus?: string | null;
  lastContactNotes?: string | null;
  hasPrefilter?: boolean | null;
  rawWaterTds?: number;
  callHistory?: CallHistory[];
}

interface CallingPageProps {
  hideHeader?: boolean;
  onBack?: () => void;
}

function mapCallingRowToCustomer(row: CallingPageRpcRow): CustomerWithHistory {
  return {
    id: row.id,
    customerId: row.customer_id,
    fullName: row.full_name,
    phone: row.phone,
    alternatePhone: row.alternate_phone ?? undefined,
    email: row.email ?? undefined,
    address: { street: '', area: '', city: '', state: '', pincode: '' },
    location: { latitude: 0, longitude: 0, formattedAddress: '' },
    serviceType: row.service_type as Customer['serviceType'],
    brand: row.brand,
    model: row.model,
    status: row.status as Customer['status'],
    hasPrefilter: row.has_prefilter ?? null,
    rawWaterTds: row.raw_water_tds ?? 0,
    lastServiceDate: row.last_service_at ?? undefined,
    daysSinceService:
      row.days_since_service != null ? Math.floor(Number(row.days_since_service)) : undefined,
    lastServiceSubType: row.last_service_sub_type ?? null,
    lastServiceType: row.last_service_type ?? null,
    lastContacted: row.last_contacted_at ?? undefined,
    daysSinceContact:
      row.days_since_contact != null ? Math.floor(Number(row.days_since_contact)) : undefined,
    lastContactStatus: row.last_contact_status ?? undefined,
    lastContactType: row.last_contact_type ?? null,
    lastContactNotes: row.last_contact_notes ?? null,
    lastWhatsAppAt: row.last_whatsapp_at ?? undefined,
    daysSinceWhatsApp:
      row.days_since_whatsapp != null ? Math.floor(Number(row.days_since_whatsapp)) : undefined,
    lastWhatsAppStatus: row.last_whatsapp_status ?? null,
    callHistory: [],
    customer_tier: row.customer_tier ?? undefined,
  } as CustomerWithHistory;
}

/** DB call_history.status allows: COMPLETED, FAILED, NO_ANSWER, BUSY */
function normalizeCallHistoryStatus(status: string): string {
  switch (status) {
    case 'ANSWERED':
    case 'DELIVERED':
    case 'SENT':
    case 'READ':
    case 'sent':
    case 'delivered':
    case 'read':
      return 'COMPLETED';
    case 'NOT_DELIVERED':
    case 'failed':
    case 'undelivered':
      return 'FAILED';
    default:
      return status;
  }
}

const CALL_OUTCOMES = [
  { id: 'interested', label: 'Interested', status: 'COMPLETED' },
  { id: 'book_later', label: 'Book later', status: 'COMPLETED' },
  { id: 'no_answer', label: 'No answer', status: 'NO_ANSWER' },
  { id: 'busy', label: 'Busy', status: 'BUSY' },
  { id: 'not_interested', label: 'Not interested', status: 'FAILED' },
] as const;

const CallingPage = ({ hideHeader = false, onBack }: CallingPageProps = {}) => {
  const navigate = useNavigate();
  const { user, isAdmin, authInitializing } = useAuth();
  const [pageRows, setPageRows] = useState<CustomerWithHistory[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [stats, setStats] = useState({ overOneYear: 0, sixToTwelve: 0 });
  const [listLoading, setListLoading] = useState(true);
  const [serverPaginated, setServerPaginated] = useState(true);
  const [fallbackLoadProgress, setFallbackLoadProgress] = useState(0);
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [searchNonce, setSearchNonce] = useState(0);
  const [serviceFilter, setServiceFilter] = useState<string>('due');
  const [serviceHistoryFilter, setServiceHistoryFilter] = useState<string>('all'); // 'all', 'serviced', 'never'
  const [serviceSubTypeFilter, setServiceSubTypeFilter] = useState<string>('all'); // 'all', specific last service_sub_type
  const [showRecentlyContacted, setShowRecentlyContacted] = useState(false);
  const [recentContactDays, setRecentContactDays] = useState(7); // Don't show if contacted within 7 days
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [prefilterFilter, setPrefilterFilter] = useState<string>('all'); // 'all', 'yes', 'no', 'unknown'
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [isMdUp, setIsMdUp] = useState(false);
  const filterSignature = useMemo(
    () =>
      JSON.stringify({
        submittedSearch,
        searchNonce,
        serviceFilter,
        serviceHistoryFilter,
        serviceSubTypeFilter,
        showRecentlyContacted,
        recentContactDays,
        statusFilter,
        prefilterFilter,
      }),
    [
      submittedSearch,
      searchNonce,
      serviceFilter,
      serviceHistoryFilter,
      serviceSubTypeFilter,
      showRecentlyContacted,
      recentContactDays,
      statusFilter,
      prefilterFilter,
    ]
  );
  const prevFilterSignatureRef = useRef(filterSignature);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const sync = () => setIsMdUp(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (submittedSearch.trim()) n++;
    if (serviceFilter !== 'due') n++;
    if (serviceHistoryFilter !== 'all') n++;
    if (serviceSubTypeFilter !== 'all') n++;
    if (showRecentlyContacted) n++;
    if (statusFilter !== 'all') n++;
    if (prefilterFilter !== 'all') n++;
    return n;
  }, [
    submittedSearch,
    serviceFilter,
    serviceHistoryFilter,
    serviceSubTypeFilter,
    showRecentlyContacted,
    statusFilter,
    prefilterFilter,
  ]);
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [pendingContact, setPendingContact] = useState<{
    customerId: string;
    contactType: 'CALL' | 'WHATSAPP' | 'SMS' | 'EMAIL';
    phoneNumber?: string;
    message?: string;
  } | null>(null);
  const [contactStatus, setContactStatus] = useState<string>('COMPLETED');
  const [contactOutcome, setContactOutcome] = useState<string>('no_answer');
  const [contactNotes, setContactNotes] = useState('');
  const [bookPromptIds, setBookPromptIds] = useState<Set<string>>(() => new Set());
  const [newJobDialogOpen, setNewJobDialogOpen] = useState(false);
  const [selectedCustomerForJob, setSelectedCustomerForJob] = useState<Customer | null>(null);
  const [bookingCustomerId, setBookingCustomerId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [whatsappDialogOpen, setWhatsappDialogOpen] = useState(false);
  const [selectedCustomerForWhatsApp, setSelectedCustomerForWhatsApp] = useState<CustomerWithHistory | null>(null);
  const [selectedBulk, setSelectedBulk] = useState<Map<string, CustomerWithHistory>>(
    () => new Map()
  );
  const [selectingMatching, setSelectingMatching] = useState(false);
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);
  const [bulkQueue, setBulkQueue] = useState<CustomerWithHistory[]>([]);
  const [customerPhotoGalleryOpen, setCustomerPhotoGalleryOpen] = useState(false);
  const [selectedCustomerForPhotos, setSelectedCustomerForPhotos] = useState<Customer | null>(null);
  const [customerPhotos, setCustomerPhotos] = useState<string[]>([]);
  const [isLoadingPhotos, setIsLoadingPhotos] = useState(false);
  const [customerReportDialogOpen, setCustomerReportDialogOpen] = useState(false);
  const [selectedCustomerForReport, setSelectedCustomerForReport] = useState<Customer | null>(null);
  const [technicians, setTechnicians] = useState<any[]>([]);
  const [reportPhotoViewerOpen, setReportPhotoViewerOpen] = useState(false);
  const [reportSelectedPhoto, setReportSelectedPhoto] = useState<{ url: string; index: number; total: number } | null>(null);
  const [reportSelectedBillPhotos, setReportSelectedBillPhotos] = useState<string[] | null>(null);
  const {
    suspendedRef: reportPhotoSuspendRef,
    openSuspendedViewer,
    closeSuspendedViewer,
    ignoreParentDismissWhileSuspended,
  } = useSuspendDialogForPhotoViewer();

  useEffect(() => {
    if (!hideHeader) {
      registerAdminPWA();
    }
  }, [hideHeader]);

  // Redirect to admin login if not authenticated or not admin (only if standalone page)
  useEffect(() => {
    if (!hideHeader && !authInitializing) {
      if (!user || !isAdmin) {
        toast.error('Access denied. Admin authentication required.');
        navigate('/admin');
      }
    }
  }, [user, isAdmin, authInitializing, navigate, hideHeader]);

  const searchingAllCustomers = submittedSearch.trim().length > 0;

  const callingListParams = useCallback(
    () =>
      searchingAllCustomers
        ? {
            search: submittedSearch,
            serviceFilter: 'all',
            serviceHistoryFilter: 'all',
            serviceSubTypeFilter: 'all',
            showRecentlyContacted: true,
            recentContactDays,
            statusFilter: 'all',
            prefilterFilter: 'all',
          }
        : {
            search: '',
            serviceFilter,
            serviceHistoryFilter,
            serviceSubTypeFilter,
            showRecentlyContacted,
            recentContactDays,
            statusFilter,
            prefilterFilter,
          },
    [
      searchingAllCustomers,
      submittedSearch,
      serviceFilter,
      serviceHistoryFilter,
      serviceSubTypeFilter,
      showRecentlyContacted,
      recentContactDays,
      statusFilter,
      prefilterFilter,
    ]
  );

  const submitSearch = () => {
    const next = searchTerm.trim();
    setSearchTerm(next);
    setSubmittedSearch(next);
    setCurrentPage(1);
    setSearchNonce((n) => n + 1);
  };

  const clearSearch = () => {
    setSearchTerm('');
    setSubmittedSearch('');
    setCurrentPage(1);
    setSearchNonce((n) => n + 1);
  };

  const fetchPage = useCallback(async (pageOverride?: number) => {
    const filtersChanged = prevFilterSignatureRef.current !== filterSignature;
    if (filtersChanged) {
      prevFilterSignatureRef.current = filterSignature;
      if (currentPage !== 1) {
        setCurrentPage(1);
        return;
      }
    }

    const pageToLoad = pageOverride ?? currentPage;

    try {
      setListLoading(true);
      const { data, error } = await db.calling.getPage({
        page: pageToLoad,
        limit: itemsPerPage,
        ...callingListParams(),
        onFallbackProgress: setFallbackLoadProgress,
      });

      if (error || !data) {
        throw error ?? new Error('No data returned');
      }

      setServerPaginated(data.server_paginated);
      setTotalCount(data.total);
      setStats({
        overOneYear: data.stats.over_one_year,
        sixToTwelve: data.stats.six_to_twelve,
      });
      setPageRows((data.rows ?? []).map(mapCallingRowToCustomer));
    } catch (error) {
      console.error('Error loading calling page:', error);
      toast.error('Failed to load customers');
      setPageRows([]);
      setTotalCount(0);
      setStats({ overOneYear: 0, sixToTwelve: 0 });
    } finally {
      setListLoading(false);
      setFallbackLoadProgress(0);
    }
  }, [
    currentPage,
    itemsPerPage,
    filterSignature,
    callingListParams,
  ]);

  useEffect(() => {
    // Filters change who is in the list — drop the previous WhatsApp queue.
    // Keep ticks when only the page number changes so you can pick across pages.
    setSelectedBulk(new Map());
  }, [filterSignature]);

  useEffect(() => {
    setSelectedBulk((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map(prev);
      for (const customer of pageRows) {
        if (!next.has(customer.id)) continue;
        next.set(customer.id, customer);
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [pageRows]);

  useEffect(() => {
    if (hideHeader || (!authInitializing && user && isAdmin)) {
      void fetchPage();
    }
  }, [fetchPage, hideHeader, authInitializing, user, isAdmin]);

  // Lazy-load technicians only when report or new-job dialog is opened
  useEffect(() => {
    if ((!customerReportDialogOpen && !newJobDialogOpen) || technicians.length > 0) return;
    const loadTechnicians = async () => {
      const { data, error } = await db.technicians.getList(500, { activeRosterOnly: false });
      if (!error && data) setTechnicians(data);
    };
    loadTechnicians();
  }, [customerReportDialogOpen, newJobDialogOpen, technicians.length]);

  const recordCall = async (
    customerId: string,
    contactType: 'CALL' | 'WHATSAPP' | 'SMS' | 'EMAIL',
    phoneNumber?: string,
    message?: string,
    status?: string,
    notes?: string,
    options?: { quiet?: boolean }
  ) => {
    try {
      const dbStatus = normalizeCallHistoryStatus(status || 'COMPLETED');
      const { error } = await db.callHistory.create({
        customer_id: customerId,
        contact_type: contactType,
        phone_number: phoneNumber,
        message_sent: message,
        status: dbStatus,
        notes: notes
      });

      if (error) throw error;

      const now = new Date().toISOString();
      setPageRows(prev => prev.map(c => {
        if (c.id !== customerId) return c;
        if (contactType === 'WHATSAPP') {
          return {
            ...c,
            lastWhatsAppAt: now,
            daysSinceWhatsApp: 0,
            lastWhatsAppStatus: dbStatus,
          };
        }
        if (contactType === 'CALL') {
          return {
            ...c,
            lastContacted: now,
            daysSinceContact: 0,
            lastContactStatus: dbStatus,
            lastContactType: 'CALL',
            lastContactNotes: notes?.trim() || c.lastContactNotes,
          };
        }
        return c;
      }));
      if (!options?.quiet) {
        toast.success('Contact recorded');
      }
    } catch (error) {
      console.error('Error recording call:', error);
      toast.error('Failed to save contact to database');
    }
  };

  const handleStatusDialogClose = () => {
    setStatusDialogOpen(false);
    setPendingContact(null);
    setContactStatus('COMPLETED');
    setContactOutcome('no_answer');
    setContactNotes('');
  };

  const handleStatusSubmit = async () => {
    if (!pendingContact) return;

    const outcome = CALL_OUTCOMES.find((item) => item.id === contactOutcome);
    const status = pendingContact.contactType === 'CALL' ? outcome?.status || contactStatus : contactStatus;
    const noteParts = [
      pendingContact.contactType === 'CALL' ? outcome?.label : null,
      contactNotes.trim() || null,
    ].filter(Boolean);
    const notes = noteParts.join(' — ') || undefined;

    await recordCall(
      pendingContact.customerId,
      pendingContact.contactType,
      pendingContact.phoneNumber,
      pendingContact.message,
      status,
      notes
    );

    if (pendingContact.contactType === 'CALL' && contactOutcome === 'interested') {
      setBookPromptIds((prev) => new Set(prev).add(pendingContact.customerId));
    }

    handleStatusDialogClose();
  };

  const openStatusDialog = (customer: CustomerWithHistory, contactType: 'CALL' | 'WHATSAPP' | 'SMS' | 'EMAIL', phoneNumber?: string, message?: string) => {
    setPendingContact({
      customerId: customer.id,
      contactType,
      phoneNumber,
      message
    });
    setContactStatus(contactType === 'CALL' ? 'NO_ANSWER' : 'COMPLETED');
    setContactOutcome('no_answer');
    setContactNotes('');
    setStatusDialogOpen(true);
  };

  const handleCall = (customer: CustomerWithHistory, phone?: string) => {
    const phoneNumber = (phone || customer.phone || '').replace(/\D/g, '');
    if (phoneNumber) {
      window.open(`tel:${phoneNumber}`, '_self');
      setTimeout(() => {
        openStatusDialog(customer, 'CALL', phone || customer.phone);
      }, 500);
    }
  };

  const handleBook = async (customer: CustomerWithHistory) => {
    setBookingCustomerId(customer.id);
    try {
      const { data, error } = await db.customers.getById(customer.id);
      if (error || !data) {
        toast.error('Could not load customer for booking');
        return;
      }
      setSelectedCustomerForJob(transformCustomerData(data));
      setNewJobDialogOpen(true);
    } catch {
      toast.error('Could not load customer for booking');
    } finally {
      setBookingCustomerId(null);
    }
  };

  const waMessageContext = useMemo(
    () =>
      selectedCustomerForWhatsApp
        ? callingContextFromCustomer(selectedCustomerForWhatsApp)
        : null,
    [selectedCustomerForWhatsApp]
  );

  const handleWhatsApp = (customer: CustomerWithHistory) => {
    if (!customer.phone?.replace(/\D/g, '') && !customer.alternatePhone?.replace(/\D/g, '')) {
      toast.error('Phone number not available');
      return;
    }
    setSelectedCustomerForWhatsApp(customer);
    setWhatsappDialogOpen(true);
  };

  const pageSelectableIds = useMemo(
    () =>
      pageRows
        .filter((c) => callingBulkPhone(c).replace(/\D/g, '').length >= 10)
        .map((c) => c.id),
    [pageRows]
  );

  const allPageSelected =
    pageSelectableIds.length > 0 && pageSelectableIds.every((id) => selectedBulk.has(id));

  const selectedBulkCount = selectedBulk.size;
  const CALLING_WA_SELECT_CAP = 100;

  const toggleBulkCustomer = (customer: CustomerWithHistory, checked: boolean) => {
    setSelectedBulk((prev) => {
      const next = new Map(prev);
      if (checked) next.set(customer.id, customer);
      else next.delete(customer.id);
      return next;
    });
  };

  const toggleSelectAllPage = (checked: boolean) => {
    setSelectedBulk((prev) => {
      const next = new Map(prev);
      for (const customer of pageRows) {
        if (callingBulkPhone(customer).replace(/\D/g, '').length < 10) continue;
        if (checked) next.set(customer.id, customer);
        else next.delete(customer.id);
      }
      return next;
    });
  };

  const openBulkWhatsApp = (queue = Array.from(selectedBulk.values())) => {
    const withPhone = queue.filter(
      (c) => callingBulkPhone(c).replace(/\D/g, '').length >= 10
    );
    if (!withPhone.length) {
      toast.error('Select at least one customer with a phone number');
      return;
    }
    setBulkQueue(withPhone);
    setBulkDialogOpen(true);
  };

  const selectMatchingFilters = async () => {
    if (totalCount === 0) {
      toast.info('No customers match these filters');
      return;
    }
    setSelectingMatching(true);
    try {
      const { data, error } = await db.calling.getPage({
        page: 1,
        limit: CALLING_WA_SELECT_CAP,
        ...callingListParams(),
      });
      if (error || !data) {
        throw error ?? new Error('Could not load matching customers');
      }
      const rows = (data.rows ?? []).map(mapCallingRowToCustomer);
      setSelectedBulk((prev) => {
        const next = new Map(prev);
        for (const customer of rows) {
          if (callingBulkPhone(customer).replace(/\D/g, '').length < 10) continue;
          next.set(customer.id, customer);
        }
        return next;
      });
      const withPhone = rows.filter(
        (c) => callingBulkPhone(c).replace(/\D/g, '').length >= 10
      ).length;
      if (data.total > CALLING_WA_SELECT_CAP) {
        toast.message(
          `Selected the first ${withPhone} matching customers (cap ${CALLING_WA_SELECT_CAP}). Narrow filters or tick more on later pages.`
        );
      } else {
        toast.success(`Selected ${withPhone} matching customer${withPhone === 1 ? '' : 's'}`);
      }
    } catch (err) {
      console.error('Select matching calling customers', err);
      toast.error('Could not select matching customers');
    } finally {
      setSelectingMatching(false);
    }
  };

  // Handle viewing photos
  const handleViewPhotos = async (customer: CustomerWithHistory) => {
    setSelectedCustomerForPhotos(customer);
    setCustomerPhotoGalleryOpen(true);
    // Always reload customer photos to get the latest data
    const customerId = customer.customer_id || customer.customerId;
    await loadCustomerPhotos(customerId);
  };

  // Load customer photos
  const loadCustomerPhotos = async (customerId: string) => {
    setIsLoadingPhotos(true);
    try {
      if (!customerId) {
        throw new Error('Customer ID is required but not provided');
      }
      
      // First, find the customer by customer_id to get their UUID
      const { data: customer, error: customerError } = await db.customers.getByCustomerId(customerId);
      
      if (customerError || !customer) {
        throw new Error(`Customer not found: ${customerError?.message || 'Unknown error'}`);
      }
      
      // Egress optimization: fetch only columns needed for photo extraction (avoid jobs.select('*')).
      const { data: jobs, error } = await supabase
        .from('jobs')
        .select('id, job_number, before_photos, after_photos, requirements, created_at, completed_at')
        .eq('customer_id', customer.id)
        .order('created_at', { ascending: false });
      
      if (error) {
        throw error;
      }
      
      // Extract all photos from ALL jobs
      const photoSet = new Set<string>();
      
      const extractPhotoUrls = (photos: any[]): string[] => {
        if (!Array.isArray(photos)) return [];
        return photos.map(photo => {
          if (typeof photo === 'string' && photo.trim() !== '') {
            const trimmed = photo.trim();
            if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
              return trimmed;
            }
            return null;
          } else if (photo && typeof photo === 'object') {
            if (photo.secure_url && typeof photo.secure_url === 'string') {
              return photo.secure_url.trim();
            } else if (photo.url && typeof photo.url === 'string') {
              return photo.url.trim();
            }
          }
          return null;
        }).filter((url): url is string => {
          return url !== null && url !== '' && (url.startsWith('http://') || url.startsWith('https://'));
        });
      };
      
      if (jobs && jobs.length > 0) {
        jobs.forEach((job: any) => {
          const jobBeforePhotos = Array.isArray(job.before_photos || job.beforePhotos) 
            ? (job.before_photos || job.beforePhotos) 
            : [];
          extractPhotoUrls(jobBeforePhotos).forEach(url => photoSet.add(url));
          
          const jobAfterPhotos = Array.isArray(job.after_photos || job.afterPhotos) 
            ? (job.after_photos || job.afterPhotos) 
            : [];
          extractPhotoUrls(jobAfterPhotos).forEach(url => photoSet.add(url));
          
          if (job.requirements) {
            try {
              const requirements = typeof job.requirements === 'string' 
                ? JSON.parse(job.requirements) 
                : job.requirements;
              
              if (Array.isArray(requirements)) {
                requirements.forEach((req: any) => {
                  if (req.bill_photos && Array.isArray(req.bill_photos)) {
                    extractPhotoUrls(req.bill_photos).forEach(url => photoSet.add(url));
                  }
                  if (req.payment_photos && Array.isArray(req.payment_photos)) {
                    extractPhotoUrls(req.payment_photos).forEach(url => photoSet.add(url));
                  }
                });
              } else if (typeof requirements === 'object' && requirements !== null) {
                if (requirements.bill_photos && Array.isArray(requirements.bill_photos)) {
                  extractPhotoUrls(requirements.bill_photos).forEach(url => photoSet.add(url));
                }
                if (requirements.payment_photos && Array.isArray(requirements.payment_photos)) {
                  extractPhotoUrls(requirements.payment_photos).forEach(url => photoSet.add(url));
                }
              }
            } catch (e) {
              console.error('Error parsing requirements:', e);
            }
          }
          for (const url of stickerPhotoUrlsFromJob(job)) photoSet.add(url);
        });
      }
      
      const uniquePhotos = Array.from(photoSet);
      setCustomerPhotos(uniquePhotos);
    } catch (error) {
      console.error('Error loading customer photos:', error);
      toast.error('Failed to load photos');
      setCustomerPhotos([]);
    } finally {
      setIsLoadingPhotos(false);
    }
  };


  const formatDate = (dateString?: string) => {
    if (!dateString) return 'Never';
    return new Date(dateString).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  };

  /** Format days as "3 months 10 days" (< 12 months) or "1 year 2 months" (>= 12 months) */
  const formatDaysAgo = (days: number): string => {
    if (days < 30) {
      return days === 1 ? '1 day' : `${days} days`;
    }
    if (days < 365) {
      const months = Math.floor(days / 30);
      const rem = days % 30;
      const m = months === 1 ? 'month' : 'months';
      if (rem === 0) return `${months} ${m}`;
      const d = rem === 1 ? 'day' : 'days';
      return `${months} ${m} ${rem} ${d}`;
    }
    const years = Math.floor(days / 365);
    const rem = days % 365;
    const months = Math.floor(rem / 30);
    const y = years === 1 ? 'year' : 'years';
    if (months === 0) return `${years} ${y}`;
    const m = months === 1 ? 'month' : 'months';
    return `${years} ${y} ${months} ${m}`;
  };

  const formatShortDate = (dateString?: string) => {
    if (!dateString) return '—';
    const date = new Date(dateString);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  };

  /** Compact duration for narrow screens (e.g. 6mo 18d). */
  const formatDaysAgoCompact = (days: number): string => {
    if (days === 0) return 'today';
    if (days < 30) return `${days}d`;
    if (days < 365) {
      const months = Math.floor(days / 30);
      const rem = days % 30;
      return rem === 0 ? `${months}mo` : `${months}mo ${rem}d`;
    }
    const years = Math.floor(days / 365);
    const months = Math.floor((days % 365) / 30);
    return months === 0 ? `${years}y` : `${years}y ${months}mo`;
  };

  const renderTouchHistoryMeta = (
    dateString?: string,
    status?: string | null,
    emptyLabel = 'Never',
    contactType: 'CALL' | 'WHATSAPP' = 'CALL'
  ) => {
    if (!dateString) {
      return <span className="text-muted-foreground">{emptyLabel}</span>;
    }
    return (
      <span className="inline-flex items-center justify-end gap-1 min-w-0 max-w-[62%] sm:max-w-none">
        <span className="font-medium text-foreground truncate">
          <span className="sm:hidden">{formatShortDate(dateString)}</span>
          <span className="hidden sm:inline">{formatDate(dateString)}</span>
        </span>
        {status ? getStatusBadge(status, true, contactType) : null}
      </span>
    );
  };

  const getServiceBadgeColor = (days?: number | null) => {
    if (!days) return 'bg-muted/400';
    if (days < 90) return 'bg-green-500';
    if (days < 180) return 'bg-yellow-500';
    if (days < 365) return 'bg-orange-500';
    return 'bg-red-500';
  };

  const getStatusBadge = (
    status?: string | null,
    compact = false,
    contactType: 'CALL' | 'WHATSAPP' = 'CALL'
  ) => {
    if (!status) return null;

    const normalized = normalizeCallHistoryStatus(status);
    const statusConfig: Record<string, { label: string; className: string; icon: React.ReactNode }> = {
      'COMPLETED': {
        label: contactType === 'WHATSAPP' ? 'Sent' : 'Answered',
        className: 'bg-green-100 text-green-800',
        icon: <CheckCircle2 className="w-2.5 h-2.5 mr-0.5" />,
      },
      'NO_ANSWER': { label: 'No answer', className: 'bg-yellow-100 text-yellow-800', icon: <XCircle className="w-2.5 h-2.5 mr-0.5" /> },
      'BUSY': { label: 'Busy', className: 'bg-orange-100 text-orange-800', icon: <Phone className="w-2.5 h-2.5 mr-0.5" /> },
      'FAILED': {
        label: contactType === 'WHATSAPP' ? 'Failed' : 'Not interested',
        className: 'bg-red-100 text-red-800',
        icon: <XCircle className="w-2.5 h-2.5 mr-0.5" />,
      },
    };

    const config = statusConfig[normalized] || { label: status, className: 'bg-gray-100 text-foreground', icon: null };

    if (compact) {
      return (
        <span className={`inline-flex shrink-0 items-center rounded px-1 py-0 text-[9px] font-medium leading-tight whitespace-nowrap ${config.className}`}>
          {config.label}
        </span>
      );
    }
    
    return (
      <Badge className={config.className}>
        {config.icon}
        {config.label}
      </Badge>
    );
  };

  const callingTotalPages = Math.max(1, Math.ceil(totalCount / itemsPerPage));
  const initialLoading = listLoading && pageRows.length === 0;

  // Show loading while checking auth or loading first page
  if (authInitializing || initialLoading) {
    return (
      <div className="min-h-screen bg-muted/40 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900 mx-auto mb-3"></div>
          <p className="text-muted-foreground">
            {authInitializing
              ? 'Checking authentication...'
              : !serverPaginated && fallbackLoadProgress > 0
                ? `Loading all customers… ${fallbackLoadProgress.toLocaleString()} loaded`
                : 'Loading customers...'}
          </p>
        </div>
      </div>
    );
  }

  // Show access denied if not admin (only if standalone page)
  if (!hideHeader && (!user || !isAdmin)) {
    return (
      <div className="min-h-screen bg-muted/40 flex items-center justify-center">
        <div className="text-center max-w-md mx-auto p-6">
          <Lock className="w-16 h-16 text-red-500 mx-auto mb-4" />
          <h2 className="text-2xl font-bold text-foreground mb-2">Access Denied</h2>
          <p className="text-muted-foreground mb-4">
            This page is restricted to administrators only. Please log in with an admin account to access this feature.
          </p>
          <Button onClick={() => navigate('/admin')} className="">
            Go to Admin Login
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-muted/40">
      {/* Header - only show if not embedded */}
      {!hideHeader && (
        <div className="bg-card border-b border-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 py-4 sm:py-0 sm:h-16">
              <div className="flex items-center">
                <Phone className="w-6 h-6 sm:w-8 sm:h-8 text-blue-600 mr-2 sm:mr-3 shrink-0" />
                <div>
                  <h1 className="text-lg sm:text-xl font-bold text-foreground">Calling</h1>
                  <p className="text-xs sm:text-sm text-muted-foreground">Remind due customers and book visits</p>
                </div>
              </div>
              
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onBack || (() => navigate('/admin'))}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="w-4 h-4 mr-1" />
                  Back to Home
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-6 lg:py-8 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mb-3 space-y-2">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground/70" />
              <Input
                id="search"
                placeholder="Search any customer name, phone, ID..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitSearch();
                  }
                }}
                className="h-11 pl-8"
              />
            </div>
            <Button
              type="button"
              className="h-11 shrink-0 px-3"
              onClick={submitSearch}
              disabled={!searchTerm.trim()}
            >
              {listLoading && searchingAllCustomers ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              <span className="ml-1.5">Search</span>
            </Button>
            {searchTerm || submittedSearch ? (
              <Button
                type="button"
                variant="outline"
                className="h-11 shrink-0 px-3"
                onClick={clearSearch}
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-11 shrink-0 px-3 md:hidden"
              onClick={() => setFiltersOpen(true)}
            >
              <Filter className="w-4 h-4 mr-1.5" />
              Filters
              {activeFilterCount > 0 ? (
                <Badge variant="secondary" className="ml-1.5 h-5 px-1.5 text-[10px] font-semibold">
                  {activeFilterCount}
                </Badge>
              ) : null}
            </Button>
            {searchingAllCustomers ? (
              <p className="min-w-0 text-xs text-muted-foreground">
                Showing every customer matching “{submittedSearch}”. Queues apply again after you clear search.
              </p>
            ) : (
              <p className="min-w-0 text-xs text-muted-foreground md:hidden">
                Search finds any customer, including those not due.
              </p>
            )}
          </div>
        </div>

        <Card className="mb-3 hidden rounded-xl overflow-hidden md:block">
          <CardContent className="pt-4 pb-4 sm:pb-6">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-muted-foreground" />
                <span className="font-semibold text-sm">Filters</span>
              </div>
              {activeFilterCount > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 text-xs"
                  onClick={() => {
                    setSearchTerm('');
                    setSubmittedSearch('');
                    setServiceFilter('due');
                    setServiceHistoryFilter('all');
                    setServiceSubTypeFilter('all');
                    setShowRecentlyContacted(false);
                    setStatusFilter('all');
                    setPrefilterFilter('all');
                  }}
                >
                  Reset to Due now
                </Button>
              ) : null}
            </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div>
                <Label htmlFor="serviceFilter">Last Service</Label>
                <Select value={serviceFilter} onValueChange={setServiceFilter}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="due">Due now (3+ months)</SelectItem>
                    <SelectItem value="all">All Customers</SelectItem>
                    <SelectItem value="3months">3-6 Months Ago</SelectItem>
                    <SelectItem value="6months">6-12 Months Ago</SelectItem>
                    <SelectItem value="1year">1+ Year Ago</SelectItem>
                    <SelectItem value="never">Never Serviced</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label htmlFor="serviceHistoryFilter">Service History</Label>
                <Select value={serviceHistoryFilter} onValueChange={setServiceHistoryFilter}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Customers</SelectItem>
                    <SelectItem value="serviced">Customers we have serviced</SelectItem>
                    <SelectItem value="never">Never serviced (no completed job)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label htmlFor="serviceSubTypeFilter">Last Job Type</Label>
                <Select value={serviceSubTypeFilter} onValueChange={setServiceSubTypeFilter}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Types</SelectItem>
                    <SelectItem value="Service">Service</SelectItem>
                    <SelectItem value="Installation">Installation</SelectItem>
                    <SelectItem value="Reinstallation">Reinstallation</SelectItem>
                    <SelectItem value="Return Complaint">Return Complaint</SelectItem>
                    <SelectItem value="Return Service">Return Service</SelectItem>
                    <SelectItem value="AMC Service">AMC Service</SelectItem>
                    <SelectItem value="New Purifier Installation">New Purifier Installation</SelectItem>
                    <SelectItem value="New Softener Installation">New Softener Installation</SelectItem>
                    <SelectItem value="Un-Installation">Un-Installation</SelectItem>
                    <SelectItem value="Repair">Repair</SelectItem>
                    <SelectItem value="Maintenance">Maintenance</SelectItem>
                    <SelectItem value="Replacement">Replacement</SelectItem>
                    <SelectItem value="Inspection">Inspection</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label htmlFor="recentContact">Show Recently Contacted</Label>
                <Select 
                  value={showRecentlyContacted ? 'show' : 'hide'} 
                  onValueChange={(value) => setShowRecentlyContacted(value === 'show')}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hide">Hide if called or WhatsApped within {recentContactDays} days</SelectItem>
                    <SelectItem value="show">Show All</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label htmlFor="recentDays">Recent Contact Days</Label>
                <Input
                  id="recentDays"
                  type="number"
                  value={recentContactDays}
                  onChange={(e) => setRecentContactDays(parseInt(e.target.value) || 7)}
                  min="1"
                  max="30"
                />
              </div>

              <div>
                <Label htmlFor="statusFilter">Contact Status</Label>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="never">Never Contacted</SelectItem>
                    <SelectItem value="COMPLETED">Completed / Sent</SelectItem>
                    <SelectItem value="NO_ANSWER">No Answer</SelectItem>
                    <SelectItem value="BUSY">Busy</SelectItem>
                    <SelectItem value="FAILED">Failed</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label htmlFor="prefilterFilter">Prefilter</Label>
                <Select value={prefilterFilter} onValueChange={setPrefilterFilter}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="yes">Has Prefilter</SelectItem>
                    <SelectItem value="no">No Prefilter</SelectItem>
                    <SelectItem value="unknown">Unknown</SelectItem>
                  </SelectContent>
                </Select>
              </div>

            </div>
          </CardContent>
        </Card>

        <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
          {(
            [
              { id: 'due', label: 'Due now', hint: '3+ months', on: !searchingAllCustomers && serviceFilter === 'due' && statusFilter === 'all' },
              { id: '6months', label: '6–12 months', hint: stats.sixToTwelve.toLocaleString(), on: !searchingAllCustomers && serviceFilter === '6months' },
              { id: '1year', label: '1+ year', hint: stats.overOneYear.toLocaleString(), on: !searchingAllCustomers && serviceFilter === '1year' },
              { id: 'never', label: 'Never contacted', hint: 'No call yet', on: !searchingAllCustomers && statusFilter === 'never' },
            ] as const
          ).map((queue) => (
            <button
              key={queue.id}
              type="button"
              onClick={() => {
                if (searchTerm || submittedSearch) clearSearch();
                if (queue.id === 'never') {
                  setStatusFilter('never');
                  setServiceFilter('all');
                } else {
                  setStatusFilter('all');
                  setServiceFilter(queue.id);
                }
                setCurrentPage(1);
              }}
              className={cn(
                'rounded-xl border px-3 py-2.5 text-left touch-manipulation min-h-[44px]',
                queue.on
                  ? 'border-foreground bg-foreground text-background'
                  : 'border-border bg-card text-foreground hover:bg-muted/60'
              )}
            >
              <div className="text-sm font-semibold leading-tight">{queue.label}</div>
              <div className={cn('mt-0.5 text-[11px]', queue.on ? 'text-background/80' : 'text-muted-foreground')}>
                {queue.id === 'due' && queue.on ? `${totalCount.toLocaleString()} to remind` : queue.hint}
              </div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5 pb-3 sm:pb-4">
          {(
            [
              { id: 'due', label: 'Due now' },
              { id: '3months', label: 'Prefilter due' },
              { id: '6months', label: 'Carbon due' },
              { id: '1year', label: 'Membrane due' },
            ] as const
          ).map((chip) => {
            const on = !searchingAllCustomers && serviceFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => {
                  if (searchTerm || submittedSearch) clearSearch();
                  setStatusFilter('all');
                  setServiceFilter(on && chip.id !== 'due' ? 'due' : chip.id);
                  setCurrentPage(1);
                }}
                className={cn(
                  'h-11 shrink-0 rounded-full border px-3 text-xs font-medium touch-manipulation',
                  on
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/70'
                )}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* Customer List */}
        <div className="space-y-2 sm:space-y-3">
          {totalCount === 0 && !listLoading ? (
            <Card>
              <CardContent className="p-8 text-center">
                <p className="text-muted-foreground">
                  {searchingAllCustomers
                    ? `No customer found for “${submittedSearch}”.`
                    : 'No customers found matching your filters.'}
                </p>
                <p className="text-sm text-muted-foreground/70 mt-2">
                  {searchingAllCustomers
                    ? 'Search looks through every customer by name, phone, alternate number, ID, or email.'
                    : 'Try Due now, or show recently contacted customers.'}
                </p>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Results toolbar — sticky on mobile */}
              <div className="sticky top-0 z-10 -mx-3 px-3 py-2 mb-2 sm:static sm:mx-0 sm:px-0 sm:py-0 sm:mb-4 bg-muted/80 backdrop-blur-md sm:bg-transparent sm:backdrop-blur-none border-b border-border/40 sm:border-0">
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="text-[11px] sm:text-sm text-muted-foreground leading-tight min-w-0">
                      <span className="font-medium text-foreground tabular-nums">
                        {totalCount === 0 ? 0 : ((currentPage - 1) * itemsPerPage) + 1}–{Math.min(currentPage * itemsPerPage, totalCount)}
                      </span>
                      <span className="hidden sm:inline"> of {totalCount.toLocaleString()}</span>
                      <span className="sm:hidden"> / {totalCount.toLocaleString()}</span>
                    </div>
                    <div className="flex items-center gap-1.5 sm:hidden">
                      {listLoading && (
                        <div className="w-3.5 h-3.5 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
                      )}
                      <Select value={itemsPerPage.toString()} onValueChange={(value) => {
                        setItemsPerPage(parseInt(value));
                        setCurrentPage(1);
                      }}>
                        <SelectTrigger id="itemsPerPageMobile" className="h-9 w-[4.5rem] text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="10">10</SelectItem>
                          <SelectItem value="20">20</SelectItem>
                          <SelectItem value="50">50</SelectItem>
                          <SelectItem value="100">100</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
                    {listLoading && (
                      <div className="hidden sm:block w-3.5 h-3.5 border-2 border-gray-400 border-t-transparent rounded-full animate-spin" />
                    )}
                    <label className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-[11px] sm:h-8 sm:border-0 sm:bg-transparent sm:px-0 sm:text-xs text-muted-foreground cursor-pointer select-none">
                      <Checkbox
                        checked={allPageSelected}
                        onCheckedChange={(v) => toggleSelectAllPage(v === true)}
                        disabled={pageSelectableIds.length === 0}
                        aria-label="Select all on this page"
                      />
                      <span className="hidden sm:inline">This page</span>
                      <span className="sm:hidden">This page</span>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-9 w-full text-xs sm:h-8 sm:w-auto"
                      disabled={listLoading || selectingMatching || totalCount === 0}
                      onClick={() => void selectMatchingFilters()}
                    >
                      {selectingMatching ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      ) : null}
                      <span className="hidden sm:inline">
                        Select matching
                        {totalCount > CALLING_WA_SELECT_CAP ? ` (${CALLING_WA_SELECT_CAP})` : ''}
                      </span>
                      <span className="sm:hidden">Match</span>
                    </Button>
                    {selectedBulkCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-9 w-full text-xs sm:h-8 sm:w-auto"
                        onClick={() => setSelectedBulk(new Map())}
                      >
                        Clear
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={cn(
                        'h-9 w-full text-xs sm:h-8 sm:w-auto',
                        selectedBulkCount === 0 && 'col-span-2 sm:col-span-1'
                      )}
                      disabled={selectedBulkCount === 0}
                      onClick={() => openBulkWhatsApp()}
                    >
                      <Users className="w-3.5 h-3.5 mr-1.5" />
                      Bulk WA
                      {selectedBulkCount > 0 ? ` (${selectedBulkCount})` : ''}
                    </Button>
                    <Select value={itemsPerPage.toString()} onValueChange={(value) => {
                      setItemsPerPage(parseInt(value));
                      setCurrentPage(1);
                    }}>
                      <SelectTrigger id="itemsPerPage" className="hidden h-9 w-[4.5rem] text-sm sm:flex">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="10">10</SelectItem>
                        <SelectItem value="20">20</SelectItem>
                        <SelectItem value="50">50</SelectItem>
                        <SelectItem value="100">100</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {selectedBulkCount > 0 ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {selectedBulkCount} selected for WhatsApp. Ticks stay when you change page.
                    {totalCount > itemsPerPage
                      ? ' Use Match to take the first 100 of this filter, or tick more on other pages.'
                      : ''}
                  </p>
                ) : (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    Tick customers, or Match this filter, then Bulk WA. One customer: the green
                    WhatsApp button. Sends the purifier service due reminder with Book now.
                  </p>
                )}
              </div>

              {pageRows.map((customer) => {
                const serviceDays = customer.daysSinceService;
                const filterDue = suggestCallingFilterDue(serviceDays);
                const lastTouchDays = [customer.daysSinceContact, customer.daysSinceWhatsApp]
                  .filter((value): value is number => value != null)
                  .sort((a, b) => a - b)[0];
                const recentlyContacted =
                  lastTouchDays != null && lastTouchDays < recentContactDays;
                const offerBook = bookPromptIds.has(customer.id);

                return (
              <Card
                key={customer.id}
                className="overflow-hidden border-border/60 shadow-none sm:shadow-sm rounded-xl"
              >
                <CardContent className="p-0">
                  <div className="flex items-start gap-2 px-3 pt-3 pb-2">
                    <Checkbox
                      checked={selectedBulk.has(customer.id)}
                      disabled={callingBulkPhone(customer).replace(/\D/g, '').length < 10}
                      onCheckedChange={(v) => toggleBulkCustomer(customer, v === true)}
                      aria-label={`Select ${customer.fullName}`}
                      className="mt-1 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3
                          className={`min-w-0 flex-1 text-sm font-semibold leading-tight truncate ${
                            customerNameClassName(customer) || 'text-foreground'
                          }`}
                        >
                          {customer.fullName}
                        </h3>
                        {filterDue.badge ? (
                          <span className="shrink-0 rounded bg-violet-600 px-1.5 py-0.5 text-[10px] font-medium text-white whitespace-nowrap">
                            {filterDue.badge}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{customer.customerId}</p>
                    </div>
                    {recentlyContacted && lastTouchDays != null ? (
                      <span className="shrink-0 text-[10px] text-amber-700 font-medium">
                        {formatDaysAgo(lastTouchDays)} ago
                      </span>
                    ) : null}
                  </div>

                  <div className="px-3 pb-2 space-y-1.5">
                    <button
                      type="button"
                      className="flex min-h-[44px] w-full items-center gap-2 text-sm text-foreground touch-manipulation text-left"
                      onClick={() => handleCall(customer)}
                    >
                      <Phone className="w-4 h-4 text-blue-600 shrink-0" />
                      <span className="truncate font-medium">{customer.phone || 'No primary phone'}</span>
                    </button>
                    {customer.alternatePhone ? (
                      <button
                        type="button"
                        className="flex min-h-[44px] w-full items-center gap-2 text-sm text-foreground touch-manipulation text-left"
                        onClick={() => handleCall(customer, customer.alternatePhone)}
                      >
                        <Phone className="w-4 h-4 text-blue-600 shrink-0" />
                        <span className="truncate font-medium">{customer.alternatePhone}</span>
                        <span className="text-[11px] text-muted-foreground">Alternate</span>
                      </button>
                    ) : null}

                    <div className="rounded-lg border border-border/50 bg-muted/20 text-[11px] divide-y divide-border/40">
                      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                        <span className="text-muted-foreground flex items-center gap-1 shrink-0">
                          <Calendar className="w-3 h-3" />
                          Last service
                        </span>
                        <span className="inline-flex items-center justify-end gap-1 min-w-0 max-w-[68%] sm:max-w-none">
                          <span className="font-medium text-foreground truncate whitespace-nowrap">
                            <span className="sm:hidden">{formatShortDate(customer.lastServiceDate)}</span>
                            <span className="hidden sm:inline">{formatDate(customer.lastServiceDate)}</span>
                          </span>
                          {serviceDays != null && (
                            <span
                              className={`shrink-0 rounded px-1 py-px text-[9px] font-medium text-white whitespace-nowrap ${getServiceBadgeColor(serviceDays)}`}
                            >
                              <span className="sm:hidden">{formatDaysAgoCompact(serviceDays)}</span>
                              <span className="hidden sm:inline">{formatDaysAgo(serviceDays)}</span>
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                        <span className="text-muted-foreground flex items-center gap-1 shrink-0">
                          <Phone className="w-3 h-3 text-blue-600" />
                          Last call
                        </span>
                        {renderTouchHistoryMeta(customer.lastContacted, customer.lastContactStatus)}
                      </div>

                      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                        <span className="text-muted-foreground flex items-center gap-1 shrink-0">
                          <WhatsAppIcon className="w-3 h-3 text-green-600" />
                          Last WhatsApp
                        </span>
                        {renderTouchHistoryMeta(customer.lastWhatsAppAt, customer.lastWhatsAppStatus, '—', 'WHATSAPP')}
                      </div>
                    </div>
                    {customer.lastContactNotes ? (
                      <p className="text-[11px] text-muted-foreground leading-snug">
                        Note: <span className="text-foreground">{customer.lastContactNotes}</span>
                      </p>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 px-2.5 py-2 border-t border-border/40 bg-muted/10">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleCall(customer)}
                      className="h-11 px-1 touch-manipulation flex flex-col items-center justify-center gap-0.5 rounded-lg text-blue-700 hover:bg-blue-50 hover:text-blue-800"
                    >
                      <Phone className="w-4 h-4 shrink-0" />
                      <span className="text-[10px] font-medium">Call</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleWhatsApp(customer)}
                      className="h-11 px-1 touch-manipulation flex flex-col items-center justify-center gap-0.5 rounded-lg text-green-700 hover:bg-green-50 hover:text-green-800"
                    >
                      <WhatsAppIcon className="w-4 h-4 shrink-0" />
                      <span className="text-[10px] font-medium">WhatsApp</span>
                    </Button>
                    <Button
                      size="sm"
                      variant={offerBook ? 'default' : 'ghost'}
                      onClick={() => void handleBook(customer)}
                      disabled={bookingCustomerId === customer.id}
                      className={cn(
                        'h-11 px-1 touch-manipulation flex flex-col items-center justify-center gap-0.5 rounded-lg',
                        offerBook
                          ? 'bg-blue-600 text-white hover:bg-blue-700'
                          : 'text-foreground hover:bg-muted/60'
                      )}
                    >
                      {bookingCustomerId === customer.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CalendarPlus className="w-4 h-4 shrink-0" />
                      )}
                      <span className="text-[10px] font-medium">Book</span>
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-11 px-1 touch-manipulation flex flex-col items-center justify-center gap-0.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60"
                        >
                          <MoreHorizontal className="w-4 h-4 shrink-0" />
                          <span className="text-[10px] font-medium">More</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => void handleViewPhotos(customer)}>
                          <Camera className="w-4 h-4 mr-2" />
                          Photos
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => {
                            setSelectedCustomerForReport(customer);
                            setCustomerReportDialogOpen(true);
                          }}
                        >
                          <FileText className="w-4 h-4 mr-2" />
                          Report
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </CardContent>
              </Card>
                );
              })}

              {/* Pagination — compact, wraps on small screens (matches admin completed jobs) */}
              {callingTotalPages > 1 && (
                <div className="mt-6 w-full min-w-0 max-w-full px-1">
                  <div className="flex flex-col items-center gap-2">
                    <div className="flex flex-wrap items-center justify-center gap-2 w-full max-w-full">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 shrink-0 touch-manipulation"
                        disabled={currentPage <= 1}
                        onClick={() => {
                          if (currentPage > 1) {
                            setCurrentPage(currentPage - 1);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }
                        }}
                      >
                        <ArrowLeft className="h-4 w-4 sm:mr-1" />
                        <span className="hidden sm:inline">Previous</span>
                      </Button>
                      <span className="text-sm text-foreground/90 dark:text-gray-300 tabular-nums px-2 text-center min-w-[5.5rem]">
                        {currentPage} / {callingTotalPages}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 shrink-0 touch-manipulation"
                        disabled={currentPage >= callingTotalPages}
                        onClick={() => {
                          if (currentPage < callingTotalPages) {
                            setCurrentPage(currentPage + 1);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }
                        }}
                      >
                        <span className="hidden sm:inline">Next</span>
                        <ArrowRight className="h-4 w-4 sm:ml-1" />
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {selectedCustomerForWhatsApp && (
        <WhatsAppCustomizeSendDialog
          open={whatsappDialogOpen}
          onOpenChange={(open) => {
            setWhatsappDialogOpen(open);
            if (!open) setSelectedCustomerForWhatsApp(null);
          }}
          title="Calling — WhatsApp"
          customerName={selectedCustomerForWhatsApp.fullName || 'Customer'}
          customerId={selectedCustomerForWhatsApp.id}
          primaryPhone={selectedCustomerForWhatsApp.phone}
          alternatePhone={selectedCustomerForWhatsApp.alternatePhone}
          source="calling"
          defaultTemplate="water_filter"
          templateOptions={CALLING_WA_REMINDER_TEMPLATES}
          lastServiceDate={selectedCustomerForWhatsApp.lastServiceDate}
          messageContext={waMessageContext || undefined}
          recordCalling
          onSent={async ({ phone, message, via }) => {
            const customerId = selectedCustomerForWhatsApp.id;
            if (via === 'wa_me') {
              await recordCall(customerId, 'WHATSAPP', phone, message, 'COMPLETED', undefined, {
                quiet: true,
              });
            } else {
              const now = new Date().toISOString();
              setPageRows((prev) =>
                prev.map((c) =>
                  c.id === customerId
                    ? { ...c, lastWhatsAppAt: now, daysSinceWhatsApp: 0, lastWhatsAppStatus: 'COMPLETED' }
                    : c
                )
              );
            }
            setBookPromptIds((prev) => new Set(prev).add(customerId));
          }}
        />
      )}

      <CallingBulkWhatsAppDialog
        open={bulkDialogOpen}
        onOpenChange={(open) => {
          setBulkDialogOpen(open);
          if (!open) setBulkQueue([]);
        }}
        customers={bulkQueue}
        defaultTemplate="water_filter"
        onRecordSent={async (customerId, phone, message, via) => {
          if (via === 'wa_me') {
            await recordCall(customerId, 'WHATSAPP', phone, message, 'COMPLETED', undefined, {
              quiet: true,
            });
          } else {
            const now = new Date().toISOString();
            setPageRows((prev) =>
              prev.map((c) =>
                c.id === customerId
                  ? { ...c, lastWhatsAppAt: now, daysSinceWhatsApp: 0, lastWhatsAppStatus: 'COMPLETED' }
                  : c
              )
            );
          }
          setBookPromptIds((prev) => new Set(prev).add(customerId));
        }}
      />

      <Sheet open={statusDialogOpen} onOpenChange={(open) => { if (!open) handleStatusDialogClose(); }}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SheetHeader>
            <SheetTitle>Call outcome</SheetTitle>
            <SheetDescription>Save what happened on this call. Interested customers can be booked next.</SheetDescription>
          </SheetHeader>
          <div className="mt-4 grid grid-cols-2 gap-2">
            {CALL_OUTCOMES.map((outcome) => (
              <button
                key={outcome.id}
                type="button"
                onClick={() => setContactOutcome(outcome.id)}
                className={cn(
                  'min-h-[44px] rounded-lg border px-3 py-2 text-sm font-medium touch-manipulation',
                  contactOutcome === outcome.id
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border bg-card hover:bg-muted/60'
                )}
              >
                {outcome.label}
              </button>
            ))}
          </div>
          <div className="mt-4 space-y-2">
            <Label htmlFor="contactNotes">Note</Label>
            <Textarea
              id="contactNotes"
              value={contactNotes}
              onChange={(e) => setContactNotes(e.target.value)}
              placeholder="Optional short note"
              rows={3}
            />
          </div>
          <SheetFooter className="mt-4 gap-2">
            <Button variant="outline" className="h-11" onClick={handleStatusDialogClose}>
              Cancel
            </Button>
            <Button className="h-11" onClick={() => void handleStatusSubmit()}>
              Save outcome
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Sheet open={filtersOpen && !isMdUp} onOpenChange={setFiltersOpen}>
        <SheetContent side="bottom" className="max-h-[88vh] overflow-y-auto rounded-t-2xl pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SheetHeader>
            <SheetTitle>Filters</SheetTitle>
            <SheetDescription>Due now hides customers called or WhatsApped in the last {recentContactDays} days.</SheetDescription>
          </SheetHeader>
          <div className="mt-4 grid grid-cols-1 gap-3">
            <div>
              <Label htmlFor="serviceFilterMobile">Last Service</Label>
              <Select value={serviceFilter} onValueChange={setServiceFilter}>
                <SelectTrigger id="serviceFilterMobile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="due">Due now (3+ months)</SelectItem>
                  <SelectItem value="all">All Customers</SelectItem>
                  <SelectItem value="3months">3-6 Months Ago</SelectItem>
                  <SelectItem value="6months">6-12 Months Ago</SelectItem>
                  <SelectItem value="1year">1+ Year Ago</SelectItem>
                  <SelectItem value="never">Never Serviced</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="serviceHistoryFilterMobile">Service History</Label>
              <Select value={serviceHistoryFilter} onValueChange={setServiceHistoryFilter}>
                <SelectTrigger id="serviceHistoryFilterMobile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Customers</SelectItem>
                  <SelectItem value="serviced">Customers we have serviced</SelectItem>
                  <SelectItem value="never">Never serviced (no completed job)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="recentContactMobile">Recently contacted</Label>
              <Select
                value={showRecentlyContacted ? 'show' : 'hide'}
                onValueChange={(value) => setShowRecentlyContacted(value === 'show')}
              >
                <SelectTrigger id="recentContactMobile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="hide">Hide if called or WhatsApped within {recentContactDays} days</SelectItem>
                  <SelectItem value="show">Show All</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="recentDaysMobile">Recent Contact Days</Label>
              <Input
                id="recentDaysMobile"
                type="number"
                value={recentContactDays}
                onChange={(e) => setRecentContactDays(parseInt(e.target.value) || 7)}
                min="1"
                max="30"
              />
            </div>
            <div>
              <Label htmlFor="statusFilterMobile">Contact Status</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger id="statusFilterMobile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Status</SelectItem>
                  <SelectItem value="never">Never Contacted</SelectItem>
                  <SelectItem value="COMPLETED">Completed / Sent</SelectItem>
                  <SelectItem value="NO_ANSWER">No Answer</SelectItem>
                  <SelectItem value="BUSY">Busy</SelectItem>
                  <SelectItem value="FAILED">Failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="prefilterFilterMobile">Prefilter</Label>
              <Select value={prefilterFilter} onValueChange={setPrefilterFilter}>
                <SelectTrigger id="prefilterFilterMobile">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="yes">Has Prefilter</SelectItem>
                  <SelectItem value="no">No Prefilter</SelectItem>
                  <SelectItem value="unknown">Unknown</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <SheetFooter className="mt-4 gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                setServiceFilter('due');
                setServiceHistoryFilter('all');
                setServiceSubTypeFilter('all');
                setShowRecentlyContacted(false);
                setStatusFilter('all');
                setPrefilterFilter('all');
              }}
            >
              Reset to Due now
            </Button>
            <Button className="h-11" onClick={() => setFiltersOpen(false)}>
              Show list
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {selectedCustomerForJob && (
        <NewJobDialog
          open={newJobDialogOpen}
          onOpenChange={(open) => {
            setNewJobDialogOpen(open);
            if (!open) setSelectedCustomerForJob(null);
          }}
          customer={selectedCustomerForJob}
          technicians={technicians}
          onJobCreated={(job) => {
            toast.success(
              job?.job_number ? `Job ${job.job_number} booked` : 'Job booked'
            );
          }}
        />
      )}

      {/* Customer Photo Gallery Dialog */}
      {selectedCustomerForPhotos && (
        <CustomerPhotoGalleryDialog
          open={customerPhotoGalleryOpen}
          onOpenChange={(open) => {
            setCustomerPhotoGalleryOpen(open);
            if (!open) {
              setSelectedCustomerForPhotos(null);
              setCustomerPhotos([]);
            }
          }}
          customer={selectedCustomerForPhotos}
          customerPhotos={{
            [selectedCustomerForPhotos.customer_id || selectedCustomerForPhotos.customerId || '']: customerPhotos
          }}
          uploadingThumbnails={{}}
          isUploadingPhoto={false}
          isLoadingPhotos={isLoadingPhotos}
          isDragOverPhotos={false}
          isCompressingImage={false}
          onPhotoUpload={() => {}}
          onCameraCapture={() => {}}
          onDragOver={() => {}}
          onDragLeave={() => {}}
          onDrop={() => {}}
          onPhotoClick={(photo, index, total) => {
            const list = customerPhotos.length > 0 ? customerPhotos : [photo];
            const safeIndex = Math.min(Math.max(0, index), list.length - 1);
            setReportSelectedBillPhotos(list);
            setReportSelectedPhoto({
              url: list[safeIndex] || photo,
              index: safeIndex,
              total: total || list.length,
            });
            setReportPhotoViewerOpen(true);
          }}
          onDeletePhoto={() => {
            // Disable delete in calling page
          }}
        />
      )}

      {/* Customer Report Dialog — suspend while photo viewer open for pinch/zoom */}
      {selectedCustomerForReport && (
        <CustomerReportDialog
          open={customerReportDialogOpen}
          photoViewerOpen={reportPhotoViewerOpen}
          preserveDataRef={reportPhotoSuspendRef}
          customer={selectedCustomerForReport}
          technicians={technicians}
          onOpenChange={(open) => {
            if (!open && ignoreParentDismissWhileSuspended()) return;
            setCustomerReportDialogOpen(open);
            if (!open) {
              setSelectedCustomerForReport(null);
              setReportPhotoViewerOpen(false);
            }
          }}
          onPhotoClick={(url, index, total, photos) => {
            const list = photos && photos.length > 0 ? photos : [url];
            const safeIndex = Math.min(Math.max(0, index), list.length - 1);
            openSuspendedViewer(
              () => setCustomerReportDialogOpen(false),
              () => {
                setReportSelectedBillPhotos(list);
                setReportSelectedPhoto({
                  url: list[safeIndex] || url,
                  index: safeIndex,
                  total: list.length || total,
                });
                setReportPhotoViewerOpen(true);
              }
            );
          }}
          onBillPhotosClick={(photos, index) => {
            if (!photos.length) return;
            const safeIndex = Math.min(Math.max(0, index), photos.length - 1);
            openSuspendedViewer(
              () => setCustomerReportDialogOpen(false),
              () => {
                setReportSelectedBillPhotos(photos);
                setReportSelectedPhoto({
                  url: photos[safeIndex],
                  index: safeIndex,
                  total: photos.length,
                });
                setReportPhotoViewerOpen(true);
              }
            );
          }}
        />
      )}

      {/* Photo viewer for report images (payment/bill click-to-view) */}
      {reportPhotoViewerOpen && (
        <PhotoViewerDialog
          open={reportPhotoViewerOpen}
          onOpenChange={(open) => {
            if (open) {
              setReportPhotoViewerOpen(true);
              return;
            }
            closeSuspendedViewer(
              () => setCustomerReportDialogOpen(true),
              () => {
                setReportPhotoViewerOpen(false);
                setReportSelectedPhoto(null);
                setReportSelectedBillPhotos(null);
              }
            );
          }}
          selectedPhoto={reportSelectedPhoto}
          selectedBillPhotos={reportSelectedBillPhotos}
          selectedJobPhotos={null}
          showNavigation={Boolean(reportSelectedBillPhotos && reportSelectedBillPhotos.length > 1)}
          onPrevious={() => {
            if (!reportSelectedPhoto || !reportSelectedBillPhotos || reportSelectedBillPhotos.length <= 1) return;
            const newIndex = reportSelectedPhoto.index > 0 ? reportSelectedPhoto.index - 1 : reportSelectedBillPhotos.length - 1;
            setReportSelectedPhoto({
              url: reportSelectedBillPhotos[newIndex],
              index: newIndex,
              total: reportSelectedBillPhotos.length
            });
          }}
          onNext={() => {
            if (!reportSelectedPhoto || !reportSelectedBillPhotos || reportSelectedBillPhotos.length <= 1) return;
            const newIndex = reportSelectedPhoto.index < reportSelectedBillPhotos.length - 1 ? reportSelectedPhoto.index + 1 : 0;
            setReportSelectedPhoto({
              url: reportSelectedBillPhotos[newIndex],
              index: newIndex,
              total: reportSelectedBillPhotos.length
            });
          }}
          onDownload={(photoUrl, photoIndex) => {
            const link = document.createElement('a');
            link.href = photoUrl;
            link.download = `photo-${photoIndex + 1}.jpg`;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.click();
          }}
          onClose={() => {
            closeSuspendedViewer(
              () => setCustomerReportDialogOpen(true),
              () => {
                setReportPhotoViewerOpen(false);
                setReportSelectedPhoto(null);
                setReportSelectedBillPhotos(null);
              }
            );
          }}
        />
      )}
    </div>
  );
};

export default CallingPage;

