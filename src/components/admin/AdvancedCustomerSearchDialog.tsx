import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSuspendDialogForPhotoViewer } from '@/lib/suspendDialogForPhotoViewer';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Search,
  Phone,
  Copy,
  ExternalLink,
  Map,
  MapPin,
  RotateCcw,
  ChevronDown,
  ChevronsUpDown,
  Check,
  FileText,
  Image as ImageIcon,
  ArrowLeft,
  ArrowRight,
  Loader2,
  X,
  SlidersHorizontal,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  advancedCustomerSearch,
  type AdvancedSearchFilters,
  type AdvancedSearchRow,
  DEFAULT_NEAR_RADIUS_KM,
  MAX_NEAR_RADIUS_KM,
  NEAR_RADIUS_PRESETS_KM,
  clampNearRadiusKm,
  formatNearbyDistanceLabel,
  formatNearRadiusLabel,
  isNearRadiusDraft,
  parseNearRadiusKm,
} from '@/lib/advancedCustomerSearch';
import { searchMatchAddressLine } from '@/lib/locationSearch';
import { db } from '@/lib/supabase';
import { technicianAccountStatusSuffix } from '@/lib/technicianAccountStatus';
import { cn, formatPhoneForWhatsApp } from '@/lib/utils';
import { WhatsAppIcon } from '@/components/WhatsAppIcon';
import CustomerReportDialog from '@/components/admin/CustomerReportDialog';
import PhotoViewerDialog from '@/components/admin/PhotoViewerDialog';
import type { Customer, Technician } from '@/types';
import { resolveSupabaseAccessTokenForApi } from '@/lib/ensureSupabaseSession';
import { useLeadCatalog } from '@/hooks/useLeadCatalog';
import {
  LEGACY_LEAD_SOURCE_LABELS,
  LEGACY_SERVICE_SUB_TYPE_LABELS,
} from '@/lib/leadCatalog';
import {
  extractMapsUrlFromText,
  isGoogleMapsUrl,
  resolveGoogleMapsInputToCoords,
} from '@/lib/googleMapsLink';

interface AdvancedCustomerSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const EMPTY_FILTERS: AdvancedSearchFilters = {
  freeText: '',
  matchMode: 'all',
  brandContains: '',
  brandSource: 'either',
  modelContains: '',
  locationContains: '',
  nearMapsLink: '',
  nearRadiusKm: DEFAULT_NEAR_RADIUS_KM,
  nearLat: null,
  nearLng: null,
  serviceType: '',
  status: '',
  hasPrefilter: '',
  hasGoogleReview: '',
  hasAMC: '',
  lastServiceFrom: '',
  lastServiceTo: '',
  neverServiced: '',
  createdSinceFrom: '',
  createdSinceTo: '',
  serviceSubType: '',
  leadSource: '',
  completedByTechnicianId: '',
  billMin: '',
  billMax: '',
  tdsMin: '',
  tdsMax: '',
  sort: 'last_service_desc',
  limit: 200,
};

const FILTERS_STORAGE_KEY = 'hro-adv-customer-search-v2';

function searchFingerprint(filters: AdvancedSearchFilters): string {
  const { nearLat: _lat, nearLng: _lng, ...rest } = filters;
  return JSON.stringify(rest);
}

function loadPersistedFilters(): AdvancedSearchFilters {
  try {
    const raw = sessionStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_FILTERS };
    const parsed = JSON.parse(raw) as Partial<AdvancedSearchFilters>;
    const brandSource =
      parsed.brandSource === 'customer' || parsed.brandSource === 'jobs' ? parsed.brandSource : 'either';
    const sort =
      parsed.sort === 'created_desc' ||
      parsed.sort === 'name_asc' ||
      parsed.sort === 'distance_asc' ||
      parsed.sort === 'last_service_desc'
        ? parsed.sort
        : 'last_service_desc';
    const limit =
      typeof parsed.limit === 'number' && Number.isFinite(parsed.limit)
        ? Math.min(Math.max(Math.round(parsed.limit), 1), 500)
        : 200;
    const savedRadius = parsed.nearRadiusKm;
    const untouchedOldDefault =
      !String(parsed.nearMapsLink ?? '').trim() &&
      (savedRadius == null || savedRadius === '' || savedRadius === 2);
    return {
      ...EMPTY_FILTERS,
      ...parsed,
      brandSource,
      sort,
      limit,
      nearRadiusKm: untouchedOldDefault ? DEFAULT_NEAR_RADIUS_KM : savedRadius,
      neverServiced: parsed.neverServiced === 'yes' ? 'yes' : '',
      matchMode: parsed.matchMode === 'any' ? 'any' : 'all',
      nearLat: null,
      nearLng: null,
    };
  } catch {
    return { ...EMPTY_FILTERS };
  }
}

function structuredFiltersActive(f: AdvancedSearchFilters): boolean {
  return Boolean(
    f.brandContains?.trim() ||
      f.modelContains?.trim() ||
      (f.brandSource && f.brandSource !== 'either') ||
      f.locationContains?.trim() ||
      f.nearMapsLink?.trim() ||
      f.serviceType ||
      f.hasAMC ||
      moreFiltersActive(f)
  );
}

function moreFiltersActive(f: AdvancedSearchFilters): boolean {
  return Boolean(
    f.status ||
      f.hasPrefilter ||
      f.hasGoogleReview ||
      f.serviceSubType ||
      f.leadSource ||
      f.completedByTechnicianId ||
      (f.billMin !== '' && f.billMin != null) ||
      (f.billMax !== '' && f.billMax != null) ||
      (f.tdsMin !== '' && f.tdsMin != null) ||
      (f.tdsMax !== '' && f.tdsMax != null) ||
      f.lastServiceFrom ||
      f.lastServiceTo ||
      f.neverServiced === 'yes' ||
      f.createdSinceFrom ||
      f.createdSinceTo ||
      (f.limit != null && f.limit !== 200)
  );
}

/** Fallback if catalog cache is empty (pre-migration / offline). */
const FALLBACK_LEAD_SOURCES = [...LEGACY_LEAD_SOURCE_LABELS];
const FALLBACK_SERVICE_SUB_TYPES = LEGACY_SERVICE_SUB_TYPE_LABELS.filter(
  (s) => s !== 'Other'
);

const FIELD_CONTROL = 'h-11 text-base sm:text-sm';
const TAP =
  'cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2';

const formatLocation = (row: AdvancedSearchRow): string => {
  if (row.visible_address && row.visible_address.trim()) return row.visible_address.trim();
  const a = row.address;
  if (a) {
    const parts = [a.area, a.city].filter(Boolean) as string[];
    if (parts.length > 0) return parts.join(', ');
    if (a.street) return a.street.length > 50 ? a.street.slice(0, 50) + '…' : a.street;
  }
  return '—';
};

const formatLastService = (raw: string | null): string => {
  if (!raw) return 'Never serviced';
  try {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return raw;
  }
};

type TechOption = { id: string; label: string };
type TechRow = {
  id: string;
  full_name?: string;
  fullName?: string;
  phone?: string;
  employee_id?: string;
  employeeId?: string;
  account_status?: string;
};

function technicianPickerLabel(tech: TechRow): string {
  const name = String(tech.full_name || '').trim();
  const employee = tech.employee_id ? ` (${tech.employee_id})` : '';
  return `${name}${employee}${technicianAccountStatusSuffix(tech)}`;
}

/** Build a Customer-shaped object the existing CustomerReportDialog can consume from a slim row. */
function rowToReportCustomer(row: AdvancedSearchRow): Customer {
  return {
    id: row.id,
    customer_id: row.customer_id ?? '',
    customerId: row.customer_id ?? '',
    full_name: row.full_name ?? '',
    fullName: row.full_name ?? '',
    phone: row.phone ?? '',
    email: row.email ?? '',
    visible_address: row.visible_address ?? '',
    address: row.address ?? undefined,
    service_type: row.service_type ?? '',
    brand: row.brand ?? '',
    model: row.model ?? '',
    raw_water_tds: row.raw_water_tds ?? 0,
    has_prefilter: row.has_prefilter ?? null,
    last_service_date: row.last_service_date ?? null,
  } as unknown as Customer;
}

const AdvancedCustomerSearchDialog: React.FC<AdvancedCustomerSearchDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const navigate = useNavigate();
  const [filters, setFilters] = useState<AdvancedSearchFilters>(loadPersistedFilters);
  const { sources, subTypes } = useLeadCatalog();
  const leadSourceOptions = useMemo(() => {
    const labels = sources.length
      ? sources.map((s) => s.label)
      : FALLBACK_LEAD_SOURCES;
    if (filters.leadSource && !labels.includes(filters.leadSource)) {
      return [...labels, filters.leadSource];
    }
    return labels;
  }, [sources, filters.leadSource]);
  const serviceSubTypeOptions = useMemo(() => {
    const labels = subTypes.length
      ? subTypes.map((s) => s.label)
      : FALLBACK_SERVICE_SUB_TYPES;
    if (filters.serviceSubType && !labels.includes(filters.serviceSubType)) {
      return [...labels, filters.serviceSubType];
    }
    return labels;
  }, [subTypes, filters.serviceSubType]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [lastSearchFingerprint, setLastSearchFingerprint] = useState<string | null>(null);
  const [results, setResults] = useState<AdvancedSearchRow[]>([]);
  const [showMore, setShowMore] = useState(() => moreFiltersActive(loadPersistedFilters()));
  const [showFilters, setShowFilters] = useState(() =>
    structuredFiltersActive(loadPersistedFilters())
  );
  const [technicians, setTechnicians] = useState<TechOption[]>([]);
  const [technicianRows, setTechnicianRows] = useState<TechRow[]>([]);
  const [techsLoaded, setTechsLoaded] = useState(false);
  const [reportDialogOpen, setReportDialogOpen] = useState(false);
  const [reportCustomer, setReportCustomer] = useState<Customer | null>(null);
  const [reportTechniciansLoading, setReportTechniciansLoading] = useState(false);
  // Photo viewer state for clicking bill/payment images inside the Report dialog.
  const [reportPhotoViewerOpen, setReportPhotoViewerOpen] = useState(false);
  const {
    openSuspendedViewer,
    closeSuspendedViewer,
    ignoreParentDismissWhileSuspended,
  } = useSuspendDialogForPhotoViewer();
  const [reportSelectedPhoto, setReportSelectedPhoto] = useState<{
    url: string;
    index: number;
    total: number;
  } | null>(null);
  const [reportSelectedBillPhotos, setReportSelectedBillPhotos] = useState<string[] | null>(null);
  // Client-side pagination over the already-fetched result set. Avoids
  // re-querying Supabase per page and respects the user's "less egress" ask.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [nearResolvedLabel, setNearResolvedLabel] = useState<string | null>(null);
  const [isResolvingNear, setIsResolvingNear] = useState(false);
  /** Local draft so backspace / "0." work without snapping to the min. */
  const [radiusKmDraft, setRadiusKmDraft] = useState<string | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const resultsAnchorRef = useRef<HTMLElement>(null);
  const scrollToResultsAfterSearchRef = useRef(false);
  const searchGenRef = useRef(0);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  /** Load slim technician list once. Used by both the "Completed by" filter and the Report dialog. */
  const ensureTechniciansLoaded = async (): Promise<TechRow[]> => {
    if (techsLoaded) return technicianRows;
    setReportTechniciansLoading(true);
    try {
      const { data } = await db.technicians.getList(1000, { activeRosterOnly: false });
      const rows = ((data || []).filter((t: any) => t && t.id && t.full_name) as TechRow[]).sort(
        (a, b) =>
          String(a.full_name || '').localeCompare(String(b.full_name || ''), undefined, {
            sensitivity: 'base',
          })
      );
      const opts = rows.map((t) => ({
        id: t.id,
        label: technicianPickerLabel(t),
      }));
      setTechnicianRows(rows);
      setTechnicians(opts);
      setTechsLoaded(true);
      return rows;
    } finally {
      setReportTechniciansLoading(false);
    }
  };

  // Lazy-load technicians when the user expands More filters (kept egress-light).
  useEffect(() => {
    if (!open || !showMore || techsLoaded) return;
    let active = true;
    void (async () => {
      try {
        await ensureTechniciansLoaded();
      } catch {
        if (active) toast.error("Couldn't load technicians");
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showMore, techsLoaded]);

  const update = <K extends keyof AdvancedSearchFilters>(
    key: K,
    value: AdvancedSearchFilters[K]
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleReset = () => {
    searchGenRef.current += 1;
    setFilters(EMPTY_FILTERS);
    setResults([]);
    setHasSearched(false);
    setLastSearchFingerprint(null);
    setPage(1);
    setNearResolvedLabel(null);
    setRadiusKmDraft(null);
    setShowMore(false);
    setShowFilters(false);
    try {
      sessionStorage.removeItem(FILTERS_STORAGE_KEY);
    } catch {
      /* ignore quota / private mode */
    }
  };

  useEffect(() => {
    try {
      const toStore: AdvancedSearchFilters = {
        ...filters,
        nearLat: null,
        nearLng: null,
      };
      sessionStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(toStore));
    } catch {
      /* ignore quota / private mode */
    }
  }, [filters]);

  const handleSearch = async (opts?: { radiusKm?: number; matchMode?: 'all' | 'any' }) => {
    const filters = filtersRef.current;
    const matchMode = opts?.matchMode ?? filters.matchMode ?? 'all';
    if (matchMode !== filters.matchMode) update('matchMode', matchMode);
    const gen = ++searchGenRef.current;

    let committedRadiusKm = DEFAULT_NEAR_RADIUS_KM;
    if (typeof opts?.radiusKm === 'number' && Number.isFinite(opts.radiusKm)) {
      committedRadiusKm = clampNearRadiusKm(opts.radiusKm);
      update('nearRadiusKm', committedRadiusKm);
      setRadiusKmDraft(null);
    } else if (radiusKmDraft != null) {
      const parsed = parseNearRadiusKm(radiusKmDraft);
      committedRadiusKm = clampNearRadiusKm(
        parsed != null ? parsed : DEFAULT_NEAR_RADIUS_KM
      );
      update('nearRadiusKm', committedRadiusKm);
      setRadiusKmDraft(null);
    } else {
      committedRadiusKm = clampNearRadiusKm(
        typeof filters.nearRadiusKm === 'number' ? filters.nearRadiusKm : DEFAULT_NEAR_RADIUS_KM
      );
    }

    setIsSearching(true);
    try {
      let searchFilters: AdvancedSearchFilters = {
        ...filters,
        matchMode,
        nearRadiusKm: committedRadiusKm,
        nearLat: null,
        nearLng: null,
      };

      const mapsPaste = (filters.nearMapsLink ?? '').trim();
      if (mapsPaste) {
        const existingLat = filters.nearLat;
        const existingLng = filters.nearLng;
        const canReusePin =
          existingLat != null &&
          existingLng != null &&
          Number.isFinite(existingLat) &&
          Number.isFinite(existingLng);

        let resolvedLat = existingLat;
        let resolvedLng = existingLng;
        let placeLabel: string | null = null;
        let didExpandShortLink = false;

        if (canReusePin) {
          resolvedLat = existingLat;
          resolvedLng = existingLng;
        } else {
          const mapsUrl = extractMapsUrlFromText(mapsPaste) || mapsPaste;
          if (!isGoogleMapsUrl(mapsUrl)) {
            toast.error('Paste a valid Google Maps link (maps.app.goo.gl or google.com/maps)');
            setIsSearching(false);
            return;
          }

          setIsResolvingNear(true);
          const token = await resolveSupabaseAccessTokenForApi();
          if (gen !== searchGenRef.current) return;
          const resolved = await resolveGoogleMapsInputToCoords(mapsUrl, {
            shareText: mapsPaste,
            accessToken: token,
          });
          if (gen !== searchGenRef.current) return;
          setIsResolvingNear(false);

          if (!resolved.ok) {
            toast.error(resolved.error || 'Could not resolve that Maps link');
            setIsSearching(false);
            return;
          }

          resolvedLat = resolved.coords.latitude;
          resolvedLng = resolved.coords.longitude;
          placeLabel = resolved.placeHintUsed || null;
          didExpandShortLink = Boolean(resolved.didExpandShortLink);
        }

        if (resolvedLat == null || resolvedLng == null) {
          setIsSearching(false);
          return;
        }

        const radiusKm = committedRadiusKm;

        searchFilters = {
          ...searchFilters,
          nearLat: resolvedLat,
          nearLng: resolvedLng,
          nearRadiusKm: radiusKm,
          sort:
            filters.sort === 'last_service_desc' || !filters.sort
              ? 'distance_asc'
              : filters.sort,
        };

        const label =
          placeLabel ||
          (canReusePin
            ? nearResolvedLabel?.split(' · within ')[0] ||
              `${resolvedLat.toFixed(5)}, ${resolvedLng.toFixed(5)}`
            : `${resolvedLat.toFixed(5)}, ${resolvedLng.toFixed(5)}`);
        setNearResolvedLabel(
          `${label} · within ${formatNearRadiusLabel(radiusKm)}${didExpandShortLink ? ' (short link resolved)' : ''}`
        );
        setFilters((prev) => ({
          ...prev,
          nearLat: resolvedLat,
          nearLng: resolvedLng,
          nearRadiusKm: radiusKm,
        }));
        setRadiusKmDraft(null);
      } else {
        setNearResolvedLabel(null);
      }

      const { data, error } = await advancedCustomerSearch(searchFilters);
      if (gen !== searchGenRef.current) return;
      if (error) {
        toast.error(error.message || 'Search failed');
        setResults([]);
      } else {
        setResults(data);
        if (data.length === 0) toast.info('No customers matched these filters');
      }
      setHasSearched(true);
      setLastSearchFingerprint(searchFingerprint(searchFilters));
      setPage(1);
      scrollToResultsAfterSearchRef.current = true;
    } catch (err) {
      if (gen !== searchGenRef.current) return;
      toast.error(err instanceof Error ? err.message : 'Search failed');
      setResults([]);
      setHasSearched(true);
      setPage(1);
      scrollToResultsAfterSearchRef.current = true;
    } finally {
      if (gen === searchGenRef.current) {
        setIsResolvingNear(false);
        setIsSearching(false);
      }
    }
  };

  const searchNearbyAfterRadiusChange = (radiusKm: number) => {
    if (!(filtersRef.current.nearMapsLink ?? '').trim()) return;
    void handleSearch({ radiusKm });
  };

  const handleCopyPhone = async (phone: string | null) => {
    if (!phone) return;
    try {
      await navigator.clipboard.writeText(phone);
      toast.success('Phone copied');
    } catch {
      toast.error("Couldn't copy");
    }
  };

  const handleOpenInAdmin = (row: AdvancedSearchRow, action?: 'photos') => {
    const term = row.phone || row.customer_id || '';
    if (!term) {
      toast.error('No phone or customer ID to open');
      return;
    }
    onOpenChange(false);
    const params = new URLSearchParams({ search: term });
    if (action) params.set('action', action);
    navigate(`/admin?${params.toString()}`);
  };

  const handleOpenReport = async (row: AdvancedSearchRow) => {
    // Technicians list is needed inside the report dialog to resolve completed_by names.
    // Load it on demand the first time Report is clicked.
    try {
      await ensureTechniciansLoaded();
    } catch {
      toast.error("Couldn't load technicians for report");
    }
    setReportCustomer(rowToReportCustomer(row));
    setReportDialogOpen(true);
  };

  const handleOpenMap = (row: AdvancedSearchRow) => {
    const a = row.address;
    const text = [a?.street, a?.area, a?.city].filter(Boolean).join(', ');
    if (!text) {
      toast.info('No address on this customer');
      return;
    }
    const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const totalResults = results.length;
  const totalPages = Math.max(1, Math.ceil(totalResults / pageSize));
  // Clamp the current page if results shrink (e.g. user changes pageSize or
  // a stale page index outlives a filter change). Runs as a derived value so
  // we never render an out-of-range slice.
  const safePage = Math.min(Math.max(1, page), totalPages);
  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  // After Search finishes, bring the results block into view (filters sit above it).
  useEffect(() => {
    if (!hasSearched || isSearching || isResolvingNear) return;
    if (!scrollToResultsAfterSearchRef.current) return;
    scrollToResultsAfterSearchRef.current = false;

    const scrollToResults = () => {
      const anchor = resultsAnchorRef.current;
      const scroller = scrollBodyRef.current;
      if (!anchor || !scroller) return;
      const top =
        anchor.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop -
        8;
      scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    };

    const frame = window.requestAnimationFrame(() => {
      scrollToResults();
      // Layout can settle one frame later once result cards mount.
      window.requestAnimationFrame(scrollToResults);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hasSearched, isSearching, isResolvingNear, results]);

  const sliceStart = (safePage - 1) * pageSize;
  const sliceEnd = Math.min(sliceStart + pageSize, totalResults);
  const pageRows = useMemo(
    () => results.slice(sliceStart, sliceEnd),
    [results, sliceStart, sliceEnd]
  );

  const headerStats = useMemo(() => {
    if (!hasSearched) return null;
    if (totalResults === 0) return 'No matches';
    return `${sliceStart + 1}–${sliceEnd} of ${totalResults}`;
  }, [hasSearched, totalResults, sliceStart, sliceEnd]);

  const resultsStale = Boolean(
    hasSearched && lastSearchFingerprint && lastSearchFingerprint !== searchFingerprint(filters)
  );

  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; clear: () => void }[] = [];
    const clearKey = <K extends keyof AdvancedSearchFilters>(key: K, empty: AdvancedSearchFilters[K]) => {
      update(key, empty);
    };

    if (filters.matchMode === 'any') {
      chips.push({
        key: 'approx',
        label: 'Approximate',
        clear: () => clearKey('matchMode', 'all'),
      });
    }
    if (filters.freeText?.trim()) {
      chips.push({
        key: 'free',
        label: `“${filters.freeText.trim().slice(0, 28)}${filters.freeText.trim().length > 28 ? '…' : ''}”`,
        clear: () => clearKey('freeText', ''),
      });
    }
    if (filters.brandContains?.trim()) {
      chips.push({
        key: 'brand',
        label: `Brand: ${filters.brandContains.trim()}`,
        clear: () => {
          clearKey('brandContains', '');
          clearKey('brandSource', 'either');
        },
      });
    }
    if (filters.modelContains?.trim()) {
      chips.push({
        key: 'model',
        label: `Model: ${filters.modelContains.trim()}`,
        clear: () => clearKey('modelContains', ''),
      });
    }
    if (filters.locationContains?.trim()) {
      chips.push({
        key: 'loc',
        label: `Area: ${filters.locationContains.trim().slice(0, 24)}`,
        clear: () => clearKey('locationContains', ''),
      });
    }
    if (filters.nearMapsLink?.trim()) {
      const r =
        typeof filters.nearRadiusKm === 'number'
          ? formatNearRadiusLabel(filters.nearRadiusKm)
          : formatNearRadiusLabel(DEFAULT_NEAR_RADIUS_KM);
      chips.push({
        key: 'near',
        label: `Near · ${r}`,
        clear: () => {
          setFilters((prev) => ({
            ...prev,
            nearMapsLink: '',
            nearLat: null,
            nearLng: null,
            nearRadiusKm: DEFAULT_NEAR_RADIUS_KM,
          }));
          setNearResolvedLabel(null);
          setRadiusKmDraft(null);
        },
      });
    }
    if (filters.serviceType) {
      chips.push({
        key: 'svc',
        label: filters.serviceType === 'RO' ? 'RO' : 'Softener',
        clear: () => clearKey('serviceType', ''),
      });
    }
    if (filters.hasAMC) {
      chips.push({
        key: 'amc',
        label: filters.hasAMC === 'yes' ? 'AMC yes' : 'AMC no',
        clear: () => clearKey('hasAMC', ''),
      });
    }
    if (filters.neverServiced === 'yes') {
      chips.push({
        key: 'never',
        label: 'Never serviced',
        clear: () => clearKey('neverServiced', ''),
      });
    }
    if (filters.status) {
      chips.push({
        key: 'status',
        label: filters.status,
        clear: () => clearKey('status', ''),
      });
    }
    if (filters.hasPrefilter) {
      chips.push({
        key: 'pref',
        label: filters.hasPrefilter === 'yes' ? 'Pre-filter' : 'No pre-filter',
        clear: () => clearKey('hasPrefilter', ''),
      });
    }
    if (filters.hasGoogleReview) {
      chips.push({
        key: 'rev',
        label: filters.hasGoogleReview === 'yes' ? 'Has review' : 'No review',
        clear: () => clearKey('hasGoogleReview', ''),
      });
    }
    if (filters.serviceSubType) {
      chips.push({
        key: 'sub',
        label: filters.serviceSubType,
        clear: () => clearKey('serviceSubType', ''),
      });
    }
    if (filters.leadSource) {
      chips.push({
        key: 'lead',
        label: filters.leadSource,
        clear: () => clearKey('leadSource', ''),
      });
    }
    if (filters.completedByTechnicianId) {
      const tech = technicians.find((t) => t.id === filters.completedByTechnicianId);
      chips.push({
        key: 'tech',
        label: tech?.label || 'Technician',
        clear: () => clearKey('completedByTechnicianId', ''),
      });
    }
    if (filters.billMin !== '' && filters.billMin != null) {
      chips.push({
        key: 'billMin',
        label: `Bill ≥ ₹${filters.billMin}`,
        clear: () => clearKey('billMin', ''),
      });
    }
    if (filters.billMax !== '' && filters.billMax != null) {
      chips.push({
        key: 'billMax',
        label: `Bill ≤ ₹${filters.billMax}`,
        clear: () => clearKey('billMax', ''),
      });
    }
    if (filters.tdsMin !== '' && filters.tdsMin != null) {
      chips.push({
        key: 'tdsMin',
        label: `TDS ≥ ${filters.tdsMin}`,
        clear: () => clearKey('tdsMin', ''),
      });
    }
    if (filters.tdsMax !== '' && filters.tdsMax != null) {
      chips.push({
        key: 'tdsMax',
        label: `TDS ≤ ${filters.tdsMax}`,
        clear: () => clearKey('tdsMax', ''),
      });
    }
    if (filters.lastServiceFrom || filters.lastServiceTo) {
      chips.push({
        key: 'lastSvc',
        label: `Last service ${filters.lastServiceFrom || '…'} → ${filters.lastServiceTo || '…'}`,
        clear: () => {
          clearKey('lastServiceFrom', '');
          clearKey('lastServiceTo', '');
        },
      });
    }
    if (filters.createdSinceFrom || filters.createdSinceTo) {
      chips.push({
        key: 'since',
        label: `Since ${filters.createdSinceFrom || '…'} → ${filters.createdSinceTo || '…'}`,
        clear: () => {
          clearKey('createdSinceFrom', '');
          clearKey('createdSinceTo', '');
        },
      });
    }
    return chips;
  }, [filters, technicians]);

  const moreFilterCount = useMemo(() => {
    let n = 0;
    if (filters.status) n += 1;
    if (filters.hasPrefilter) n += 1;
    if (filters.hasGoogleReview) n += 1;
    if (filters.serviceSubType) n += 1;
    if (filters.leadSource) n += 1;
    if (filters.completedByTechnicianId) n += 1;
    if (filters.billMin !== '' && filters.billMin != null) n += 1;
    if (filters.billMax !== '' && filters.billMax != null) n += 1;
    if (filters.tdsMin !== '' && filters.tdsMin != null) n += 1;
    if (filters.tdsMax !== '' && filters.tdsMax != null) n += 1;
    if (filters.lastServiceFrom || filters.lastServiceTo) n += 1;
    if (filters.neverServiced === 'yes') n += 1;
    if (filters.createdSinceFrom || filters.createdSinceTo) n += 1;
    if (filters.limit != null && filters.limit !== 200) n += 1;
    return n;
  }, [filters]);

  const narrowCount = useMemo(() => {
    let n = moreFilterCount;
    if (filters.brandContains?.trim()) n += 1;
    if (filters.modelContains?.trim()) n += 1;
    if (filters.brandSource && filters.brandSource !== 'either') n += 1;
    if (filters.locationContains?.trim()) n += 1;
    if (filters.nearMapsLink?.trim()) n += 1;
    if (filters.serviceType) n += 1;
    if (filters.hasAMC) n += 1;
    return n;
  }, [filters, moreFilterCount]);

  const canReset =
    activeChips.length > 0 ||
    hasSearched ||
    (filters.sort != null && filters.sort !== 'last_service_desc');

  const busy = isSearching || isResolvingNear;

  const radiusValue =
    typeof filters.nearRadiusKm === 'number' ? filters.nearRadiusKm : DEFAULT_NEAR_RADIUS_KM;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[100dvh] max-h-[100dvh] w-full max-w-[100vw] flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[min(92dvh,820px)] sm:max-h-[92dvh] sm:w-[min(96vw,40rem)] sm:max-w-[40rem] sm:rounded-xl"
        onPointerDownOutside={(e) => {
          const t = e.target as HTMLElement | null;
          if (
            t?.closest?.(
              '[data-radix-select-viewport], [role="listbox"], [role="option"], [data-radix-popper-content-wrapper], [data-radix-popover-content]'
            )
          ) {
            e.preventDefault();
          }
        }}
        onInteractOutside={(e) => {
          const t = e.target as HTMLElement | null;
          if (
            t?.closest?.(
              '[data-radix-select-viewport], [role="listbox"], [role="option"], [data-radix-popper-content-wrapper], [data-radix-popover-content]'
            )
          ) {
            e.preventDefault();
          }
        }}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b px-4 pb-3 pr-14 pt-[max(0.85rem,env(safe-area-inset-top))] text-left sm:px-5 sm:pt-4">
          <DialogTitle className="text-lg font-semibold tracking-tight">Find customers</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Name, phone, area, brand, or model.
          </DialogDescription>
        </DialogHeader>

        <div className="shrink-0 space-y-3 border-b bg-background px-4 py-3 sm:px-5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="adv_free"
              aria-label="Search customers"
              placeholder="Name, phone, or area"
              value={filters.freeText ?? ''}
              onChange={(e) => update('freeText', e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSearch();
              }}
              className="h-12 pl-10 text-base"
              autoFocus={false}
            />
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              onClick={() => void handleSearch()}
              disabled={busy}
              className="h-12 flex-1 bg-sky-700 text-base font-medium text-white hover:bg-sky-800"
            >
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}
              {isResolvingNear ? 'Finding place…' : isSearching ? 'Searching…' : 'Search'}
            </Button>
            {canReset && (
              <Button
                type="button"
                variant="outline"
                onClick={handleReset}
                disabled={busy}
                className="h-12 shrink-0 px-3"
                title="Clear search"
              >
                <RotateCcw className="h-4 w-4 sm:mr-2" />
                <span className="hidden sm:inline">Clear</span>
                <span className="sr-only sm:hidden">Clear</span>
              </Button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSearch({ matchMode: 'all' })}
              className={cn(
                'h-10 rounded-lg text-sm font-medium transition-colors',
                TAP,
                (filters.matchMode ?? 'all') === 'all'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              All words
            </button>
            <button
              type="button"
              disabled={busy}
              title="Matches any word, including a close spelling"
              onClick={() => void handleSearch({ matchMode: 'any' })}
              className={cn(
                'h-10 rounded-lg text-sm font-medium transition-colors',
                TAP,
                filters.matchMode === 'any'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Any word
            </button>
          </div>
          {filters.matchMode === 'any' && (
            <p className="text-xs text-muted-foreground">Matches any word, including a close spelling.</p>
          )}

          {activeChips.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {activeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.clear}
                  className={cn(
                    'inline-flex min-h-9 items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-3 text-xs font-medium text-sky-900 transition-colors hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100 dark:hover:bg-sky-900',
                    TAP
                  )}
                  title="Remove filter"
                >
                  <span className="max-w-[14rem] truncate">{chip.label}</span>
                  <X className="h-3.5 w-3.5 shrink-0 opacity-70" />
                </button>
              ))}
            </div>
          )}

          {resultsStale && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950/50 dark:text-amber-100">
              Filters changed. Search again to refresh the list.
            </p>
          )}

          <button
            type="button"
            aria-expanded={showFilters}
            onClick={() => {
              setShowFilters((v) => !v);
              scrollBodyRef.current?.scrollTo({ top: 0 });
            }}
            className={cn(
              'flex h-12 w-full items-center justify-between rounded-xl border px-3.5 text-sm font-medium transition-colors',
              TAP,
              showFilters || narrowCount > 0
                ? 'border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-50'
                : 'bg-background text-foreground hover:bg-muted/60'
            )}
          >
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4" />
              Filters
              {narrowCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-sky-700 px-1.5 text-[11px] font-semibold text-white">
                  {narrowCount}
                </span>
              )}
            </span>
            <ChevronDown className={cn('h-4 w-4 transition-transform duration-200', showFilters && 'rotate-180')} />
          </button>
        </div>

        <div
          ref={scrollBodyRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y"
          style={{
            overscrollBehavior: 'contain',
            WebkitOverflowScrolling: 'touch',
            touchAction: 'pan-y',
          }}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="space-y-4 px-4 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-5">
            {showFilters && (
              <section className="space-y-4 rounded-2xl border bg-muted/30 p-3.5 sm:p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Brand">
                    <Input
                      id="adv_brand"
                      placeholder="Livpure"
                      value={filters.brandContains ?? ''}
                      onChange={(e) => update('brandContains', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSearch();
                      }}
                      className={FIELD_CONTROL}
                    />
                  </Field>
                  <Field label="Model">
                    <Input
                      id="adv_model"
                      placeholder="Grand Plus"
                      value={filters.modelContains ?? ''}
                      onChange={(e) => update('modelContains', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSearch();
                      }}
                      className={FIELD_CONTROL}
                      title="Matches brand and model together"
                    />
                  </Field>
                </div>

                {filters.brandContains?.trim() ? (
                  <PillGroup
                    label="Brand is on"
                    value={filters.brandSource ?? 'either'}
                    options={[
                      { value: 'either', label: 'Anywhere' },
                      { value: 'customer', label: 'Customer' },
                      { value: 'jobs', label: 'Past jobs' },
                    ]}
                    onChange={(v) => update('brandSource', v)}
                  />
                ) : null}

                <Field label="Area or address">
                  <Input
                    id="adv_location"
                    placeholder="Kasavanahalli, or a flat number"
                    value={filters.locationContains ?? ''}
                    onChange={(e) => update('locationContains', e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSearch();
                    }}
                    className={FIELD_CONTROL}
                    title="A comma means either place. Words in one name must all match."
                  />
                </Field>

                <PillGroup
                  label="Service"
                  value={filters.serviceType || 'any'}
                  options={[
                    { value: 'any', label: 'Any' },
                    { value: 'RO', label: 'RO' },
                    { value: 'SOFTENER', label: 'Softener' },
                  ]}
                  onChange={(v) => update('serviceType', v === 'any' ? '' : v)}
                />
                <PillGroup
                  label="AMC"
                  value={filters.hasAMC || 'any'}
                  options={[
                    { value: 'any', label: 'Any' },
                    { value: 'yes', label: 'Active' },
                    { value: 'no', label: 'No AMC' },
                  ]}
                  onChange={(v) => update('hasAMC', v === 'any' ? '' : v)}
                />
                <PillGroup
                  label="History"
                  value={filters.neverServiced === 'yes' ? 'yes' : 'any'}
                  options={[
                    { value: 'any', label: 'Any' },
                    { value: 'yes', label: 'Never serviced' },
                  ]}
                  onChange={(v) => {
                    if (v === 'yes') {
                      setFilters((prev) => ({
                        ...prev,
                        neverServiced: 'yes',
                        lastServiceFrom: '',
                        lastServiceTo: '',
                      }));
                    } else {
                      update('neverServiced', '');
                    }
                  }}
                />

                <div className="space-y-2.5 border-t pt-4">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <MapPin className="h-4 w-4 text-sky-700" />
                    Near a Maps pin
                  </p>
                  <Input
                    id="adv_near_maps"
                    aria-label="Google Maps link"
                    placeholder="Paste a Google Maps link"
                    value={filters.nearMapsLink ?? ''}
                    onChange={(e) => {
                      const value = e.target.value;
                      setFilters((prev) => ({
                        ...prev,
                        nearMapsLink: value,
                        nearLat: null,
                        nearLng: null,
                      }));
                      setNearResolvedLabel(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSearch();
                    }}
                    className={FIELD_CONTROL}
                  />
                  <div className="relative">
                    <Input
                      id="adv_near_radius_km"
                      aria-label="Search radius"
                      type="text"
                      inputMode="text"
                      placeholder="100 m"
                      value={
                        radiusKmDraft != null
                          ? radiusKmDraft
                          : filters.nearRadiusKm === '' || filters.nearRadiusKm == null
                            ? ''
                            : formatNearRadiusLabel(Number(filters.nearRadiusKm))
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw !== '' && !/^[\d.\s]*[a-zA-Z]*$/.test(raw)) return;
                        setRadiusKmDraft(raw);
                        if (isNearRadiusDraft(raw)) {
                          update('nearRadiusKm', '');
                          return;
                        }
                        const parsed = parseNearRadiusKm(raw);
                        if (parsed == null) return;
                        update('nearRadiusKm', Math.min(parsed, MAX_NEAR_RADIUS_KM));
                      }}
                      onBlur={() => {
                        const hadDraft = radiusKmDraft != null;
                        const parsed =
                          radiusKmDraft != null
                            ? parseNearRadiusKm(radiusKmDraft)
                            : typeof filters.nearRadiusKm === 'number'
                              ? filters.nearRadiusKm
                              : DEFAULT_NEAR_RADIUS_KM;
                        const clamped = clampNearRadiusKm(
                          parsed != null && Number.isFinite(parsed) ? parsed : DEFAULT_NEAR_RADIUS_KM
                        );
                        update('nearRadiusKm', clamped);
                        setRadiusKmDraft(null);
                        if (hadDraft) searchNearbyAfterRadiusChange(clamped);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSearch();
                      }}
                      className={cn(FIELD_CONTROL, 'pr-16')}
                    />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                      m or km
                    </span>
                  </div>
                  <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                    {NEAR_RADIUS_PRESETS_KM.map((km) => {
                      const active = radiusValue === km && radiusKmDraft == null;
                      return (
                        <button
                          key={km}
                          type="button"
                          onClick={() => {
                            const alreadyActive = radiusValue === km && radiusKmDraft == null;
                            update('nearRadiusKm', km);
                            setRadiusKmDraft(null);
                            if (alreadyActive && hasSearched) return;
                            searchNearbyAfterRadiusChange(km);
                          }}
                          className={cn(
                            'h-11 shrink-0 rounded-full px-3.5 text-sm font-medium transition-colors',
                            TAP,
                            active
                              ? 'bg-sky-700 text-white'
                              : 'bg-background text-foreground ring-1 ring-border hover:bg-muted'
                          )}
                        >
                          {formatNearRadiusLabel(km)}
                        </button>
                      );
                    })}
                  </div>
                  {nearResolvedLabel ? (
                    <p className="truncate text-sm text-muted-foreground">{nearResolvedLabel}</p>
                  ) : null}
                </div>

                <div className="border-t pt-3">
                  <button
                    type="button"
                    aria-expanded={showMore}
                    onClick={() => setShowMore((v) => !v)}
                    className={cn(
                      'flex h-11 w-full items-center justify-between rounded-xl px-1 text-sm font-medium text-foreground',
                      TAP
                    )}
                  >
                    <span className="flex items-center gap-2">
                      More filters
                      {moreFilterCount > 0 && (
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-sky-700 px-1.5 text-[11px] font-semibold text-white">
                          {moreFilterCount}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={cn('h-4 w-4 transition-transform duration-200', showMore && 'rotate-180')}
                    />
                  </button>

                  {showMore && (
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <PillGroup
                          label="Status"
                          value={filters.status || 'any'}
                          options={[
                            { value: 'any', label: 'Any' },
                            { value: 'ACTIVE', label: 'Active' },
                            { value: 'INACTIVE', label: 'Inactive' },
                            { value: 'BLOCKED', label: 'Blocked' },
                          ]}
                          onChange={(v) => update('status', v === 'any' ? '' : v)}
                        />
                      </div>
                      <PillGroup
                        label="Pre-filter"
                        value={filters.hasPrefilter || 'any'}
                        options={[
                          { value: 'any', label: 'Any' },
                          { value: 'yes', label: 'Yes' },
                          { value: 'no', label: 'No' },
                        ]}
                        onChange={(v) => update('hasPrefilter', v === 'any' ? '' : v)}
                      />
                      <PillGroup
                        label="Google review"
                        value={filters.hasGoogleReview || 'any'}
                        options={[
                          { value: 'any', label: 'Any' },
                          { value: 'yes', label: 'Yes' },
                          { value: 'no', label: 'No' },
                        ]}
                        onChange={(v) => update('hasGoogleReview', v === 'any' ? '' : v)}
                      />
                      <Field label="Service sub-type">
                        <Select
                          value={filters.serviceSubType || 'any'}
                          onValueChange={(v) => update('serviceSubType', v === 'any' ? '' : v)}
                        >
                          <SelectTrigger className={FIELD_CONTROL}>
                            <SelectValue placeholder="Any" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="any">Any</SelectItem>
                            {serviceSubTypeOptions.map((s) => (
                              <SelectItem key={s} value={s}>
                                {s}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field label="Lead source">
                        <Select
                          value={filters.leadSource || 'any'}
                          onValueChange={(v) => update('leadSource', v === 'any' ? '' : v)}
                        >
                          <SelectTrigger className={FIELD_CONTROL}>
                            <SelectValue placeholder="Any" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="any">Any</SelectItem>
                            {leadSourceOptions.map((s) => (
                              <SelectItem key={s} value={s}>
                                {s}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field label="Completed by">
                        <CompletedByTechnicianPicker
                          value={filters.completedByTechnicianId}
                          options={technicians}
                          loading={!techsLoaded && reportTechniciansLoading}
                          onChange={(id) => update('completedByTechnicianId', id)}
                        />
                      </Field>
                      <Field label="Max results">
                        <Input
                          id="adv_limit"
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={500}
                          value={filters.limit ?? 200}
                          onChange={(e) =>
                            update('limit', Math.min(Math.max(parseInt(e.target.value || '0', 10) || 0, 1), 500))
                          }
                          className={FIELD_CONTROL}
                        />
                      </Field>
                      <Field label="Bill from (₹)">
                        <Input
                          id="adv_bill_min"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          placeholder="Any"
                          value={filters.billMin === '' || filters.billMin == null ? '' : filters.billMin}
                          onChange={(e) => {
                            const raw = e.target.value;
                            update('billMin', raw === '' ? '' : Math.max(0, Number(raw) || 0));
                          }}
                          className={FIELD_CONTROL}
                        />
                      </Field>
                      <Field label="Bill to (₹)">
                        <Input
                          id="adv_bill_max"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          placeholder="Any"
                          value={filters.billMax === '' || filters.billMax == null ? '' : filters.billMax}
                          onChange={(e) => {
                            const raw = e.target.value;
                            update('billMax', raw === '' ? '' : Math.max(0, Number(raw) || 0));
                          }}
                          className={FIELD_CONTROL}
                        />
                      </Field>
                      <Field label="TDS from">
                        <Input
                          id="adv_tds_min"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          placeholder="Any"
                          value={filters.tdsMin === '' || filters.tdsMin == null ? '' : filters.tdsMin}
                          onChange={(e) => {
                            const raw = e.target.value;
                            update('tdsMin', raw === '' ? '' : Math.max(0, Number(raw) || 0));
                          }}
                          className={FIELD_CONTROL}
                        />
                      </Field>
                      <Field label="TDS to">
                        <Input
                          id="adv_tds_max"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          placeholder="Any"
                          value={filters.tdsMax === '' || filters.tdsMax == null ? '' : filters.tdsMax}
                          onChange={(e) => {
                            const raw = e.target.value;
                            update('tdsMax', raw === '' ? '' : Math.max(0, Number(raw) || 0));
                          }}
                          className={FIELD_CONTROL}
                        />
                      </Field>
                      <Field label="Last service from">
                        <DatePicker
                          className={cn('w-full', FIELD_CONTROL)}
                          value={filters.lastServiceFrom || undefined}
                          onChange={(v) => {
                            update('lastServiceFrom', v || '');
                            if (v) update('neverServiced', '');
                          }}
                          placeholder="Any date"
                        />
                      </Field>
                      <Field label="Last service to">
                        <DatePicker
                          className={cn('w-full', FIELD_CONTROL)}
                          value={filters.lastServiceTo || undefined}
                          onChange={(v) => {
                            update('lastServiceTo', v || '');
                            if (v) update('neverServiced', '');
                          }}
                          placeholder="Any date"
                        />
                      </Field>
                      <Field label="Customer since">
                        <DatePicker
                          className={cn('w-full', FIELD_CONTROL)}
                          value={filters.createdSinceFrom || undefined}
                          onChange={(v) => update('createdSinceFrom', v || '')}
                          placeholder="From"
                        />
                      </Field>
                      <Field label="Customer until">
                        <DatePicker
                          className={cn('w-full', FIELD_CONTROL)}
                          value={filters.createdSinceTo || undefined}
                          onChange={(v) => update('createdSinceTo', v || '')}
                          placeholder="To"
                        />
                      </Field>
                    </div>
                  )}
                </div>
              </section>
            )}

            {!hasSearched && !showFilters && (
              <p className="px-2 py-10 text-center text-sm leading-relaxed text-muted-foreground">
                Search by name or phone. Open Filters for brand, area, AMC, or a nearby Maps pin.
              </p>
            )}

            {hasSearched && (
              <section ref={resultsAnchorRef} className="scroll-mt-2 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h3 className="text-sm font-semibold">Results</h3>
                    {headerStats && <p className="text-xs text-muted-foreground">{headerStats}</p>}
                  </div>
                  <Select
                    value={filters.sort ?? 'last_service_desc'}
                    onValueChange={(v) => update('sort', v as AdvancedSearchFilters['sort'])}
                  >
                    <SelectTrigger className={cn(FIELD_CONTROL, 'w-full sm:w-44')} aria-label="Sort results">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="last_service_desc">Last service</SelectItem>
                      <SelectItem value="created_desc">Newest customer</SelectItem>
                      <SelectItem value="name_asc">Name A–Z</SelectItem>
                      <SelectItem value="distance_asc">Nearest first</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {results.length === 0 ? (
                  <div className="rounded-2xl border border-dashed px-4 py-12 text-center">
                    <p className="text-sm font-medium">No customers matched</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Remove a filter, or switch to Any word for a looser match.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-3">
                      {pageRows.map((row) => (
                        <ResultRow
                          key={row.id}
                          row={row}
                          query={[filters.freeText, filters.locationContains].filter(Boolean).join(' ')}
                          onOpen={() => handleOpenInAdmin(row)}
                          onCopyPhone={() => handleCopyPhone(row.phone)}
                          onMap={() => handleOpenMap(row)}
                          onReport={() => handleOpenReport(row)}
                          onPhotos={() => handleOpenInAdmin(row, 'photos')}
                          reportLoading={
                            reportTechniciansLoading && reportCustomer?.id === row.id && !reportDialogOpen
                          }
                        />
                      ))}
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <Select
                        value={String(pageSize)}
                        onValueChange={(v) => {
                          const size = Number(v) as 25 | 50 | 100;
                          if (pageSize === size) return;
                          const firstVisibleIndex = sliceStart;
                          setPageSize(size);
                          setPage(Math.floor(firstVisibleIndex / size) + 1);
                        }}
                        disabled={busy}
                      >
                        <SelectTrigger className={cn(FIELD_CONTROL, 'w-[8.5rem]')} aria-label="Results per page">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="25">25 / page</SelectItem>
                          <SelectItem value="50">50 / page</SelectItem>
                          <SelectItem value="100">100 / page</SelectItem>
                        </SelectContent>
                      </Select>

                      {totalPages > 1 && (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="h-11 w-11 p-0"
                            disabled={safePage <= 1 || busy}
                            aria-label="Previous page"
                            onClick={() => {
                              if (safePage > 1) setPage(safePage - 1);
                            }}
                          >
                            <ArrowLeft className="h-4 w-4" />
                          </Button>
                          <span className="min-w-[3.25rem] text-center text-sm tabular-nums text-muted-foreground">
                            {safePage} / {totalPages}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            className="h-11 w-11 p-0"
                            disabled={safePage >= totalPages || busy}
                            aria-label="Next page"
                            onClick={() => {
                              if (safePage < totalPages) setPage(safePage + 1);
                            }}
                          >
                            <ArrowRight className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}
          </div>
        </div>
      </DialogContent>

      {/* Lazy-mounted Customer Report dialog. CustomerReportDialog itself only fetches
          jobs in its useEffect when `open` flips to true, so this stays egress-light. */}
      {reportCustomer && (
        <CustomerReportDialog
          open={reportDialogOpen}
          photoViewerOpen={reportPhotoViewerOpen}
          onOpenChange={(o) => {
            if (!o && ignoreParentDismissWhileSuspended()) return;
            setReportDialogOpen(o);
            if (!o) {
              setReportCustomer(null);
              setReportPhotoViewerOpen(false);
            }
          }}
          customer={reportCustomer}
          technicians={technicianRows as unknown as Technician[]}
          onPhotoClick={(url, index, total, photos) => {
            const list = photos && photos.length > 0 ? photos : [url];
            const safeIndex = Math.min(Math.max(0, index), list.length - 1);
            openSuspendedViewer(
              () => setReportDialogOpen(false),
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
              () => setReportDialogOpen(false),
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

      {/* Photo viewer for bill/payment images opened from the Report dialog. */}
      {reportPhotoViewerOpen && (
        <PhotoViewerDialog
          open={reportPhotoViewerOpen}
          onOpenChange={(open) => {
            if (open) {
              setReportPhotoViewerOpen(true);
              return;
            }
            closeSuspendedViewer(
              () => setReportDialogOpen(true),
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
            if (
              !reportSelectedPhoto ||
              !reportSelectedBillPhotos ||
              reportSelectedBillPhotos.length <= 1
            ) {
              return;
            }
            const newIndex =
              reportSelectedPhoto.index > 0
                ? reportSelectedPhoto.index - 1
                : reportSelectedBillPhotos.length - 1;
            setReportSelectedPhoto({
              url: reportSelectedBillPhotos[newIndex],
              index: newIndex,
              total: reportSelectedBillPhotos.length,
            });
          }}
          onNext={() => {
            if (
              !reportSelectedPhoto ||
              !reportSelectedBillPhotos ||
              reportSelectedBillPhotos.length <= 1
            ) {
              return;
            }
            const newIndex =
              reportSelectedPhoto.index < reportSelectedBillPhotos.length - 1
                ? reportSelectedPhoto.index + 1
                : 0;
            setReportSelectedPhoto({
              url: reportSelectedBillPhotos[newIndex],
              index: newIndex,
              total: reportSelectedBillPhotos.length,
            });
          }}
          onDownload={(photoUrl) => {
            const link = document.createElement('a');
            link.href = photoUrl;
            link.download = `photo-${Date.now()}.jpg`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
          }}
          onClose={() => {
            closeSuspendedViewer(
              () => setReportDialogOpen(true),
              () => {
                setReportPhotoViewerOpen(false);
                setReportSelectedPhoto(null);
                setReportSelectedBillPhotos(null);
              }
            );
          }}
        />
      )}
    </Dialog>
  );
};


function CompletedByTechnicianPicker({
  value,
  options,
  loading,
  onChange,
}: {
  value: string;
  options: TechOption[];
  loading: boolean;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((tech) => tech.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="h-11 w-full justify-between px-3 text-base font-normal sm:text-sm"
        >
          <span className="truncate text-left">
            {selected?.label || (loading ? 'Loading…' : 'Any')}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] p-0"
        align="start"
      >
        <Command>
          <CommandInput placeholder="Search technician" className="h-11" />
          <CommandList className="max-h-[min(24rem,60vh)]">
            <CommandEmpty>No technician found</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="any technician"
                onSelect={() => {
                  onChange('');
                  setOpen(false);
                }}
              >
                <Check className={cn('mr-2 h-4 w-4', value ? 'opacity-0' : 'opacity-100')} />
                Any
              </CommandItem>
              {options.map((tech) => (
                <CommandItem
                  key={tech.id}
                  value={`${tech.label} ${tech.id}`}
                  onSelect={() => {
                    onChange(tech.id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      'mr-2 h-4 w-4',
                      value === tech.id ? 'opacity-100' : 'opacity-0'
                    )}
                  />
                  {tech.label}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function PillGroup<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={cn(
                'h-11 rounded-full px-3.5 text-sm font-medium transition-colors',
                TAP,
                active
                  ? 'bg-sky-700 text-white hover:bg-sky-800'
                  : 'bg-background text-foreground ring-1 ring-border hover:bg-muted'
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ResultRowProps {
  row: AdvancedSearchRow;
  query?: string;
  onOpen: () => void;
  onCopyPhone: () => void;
  onMap: () => void;
  onReport: () => void;
  onPhotos: () => void;
  reportLoading?: boolean;
}

const ResultRow: React.FC<ResultRowProps> = ({
  row,
  query = '',
  onOpen,
  onCopyPhone,
  onMap,
  onReport,
  onPhotos,
  reportLoading,
}) => {
  const phone = row.phone || '';
  const waUrl = phone ? `https://wa.me/${formatPhoneForWhatsApp(phone)}` : null;
  const callUrl = phone ? `tel:${phone}` : null;
  const tds =
    row.raw_water_tds != null && row.raw_water_tds > 0 ? `${row.raw_water_tds} ppm` : null;
  const facts = [
    row.service_type || null,
    row.brand || null,
    row.model || null,
    row.last_service_date ? formatLastService(row.last_service_date) : 'Never serviced',
    tds ? `TDS ${tds}` : null,
  ].filter((item): item is string => Boolean(item));
  const address = query.trim()
    ? searchMatchAddressLine(query, row.visible_address, row.address?.street)
    : formatLocation(row);

  return (
    <article className="space-y-3 rounded-2xl border bg-card p-3.5">
      <button type="button" onClick={onOpen} className={cn('block w-full space-y-1.5 text-left', TAP)}>
        <div className="flex items-start justify-between gap-3">
          <h4 className="text-base font-semibold leading-snug">{row.full_name || 'Unnamed customer'}</h4>
          <span className="shrink-0 pt-0.5 font-mono text-[11px] text-muted-foreground">
            {row.customer_id || '—'}
          </span>
        </div>
        <p className="text-sm tabular-nums text-foreground">{phone || 'No phone'}</p>
        {row.email ? <p className="truncate text-xs text-muted-foreground">{row.email}</p> : null}
        <p className="line-clamp-2 text-sm text-muted-foreground">{address}</p>
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {row.status && row.status !== 'ACTIVE' && (
            <Badge variant="outline" className="h-6 px-2 text-xs font-medium">
              {row.status}
            </Badge>
          )}
          {typeof row.distance_km === 'number' && Number.isFinite(row.distance_km) && (
            <Badge className="h-6 border-transparent bg-sky-100 px-2 text-xs font-medium text-sky-900 hover:bg-sky-100 dark:bg-sky-950 dark:text-sky-100">
              {formatNearbyDistanceLabel(row.distance_km)}
              {row.matched_site === 'alternate' ? ' · other site' : ''}
            </Badge>
          )}
          {facts.map((fact, index) => (
            <span
              key={`${fact}-${index}`}
              title={fact}
              className="inline-block max-w-[16rem] truncate rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground"
            >
              {fact}
            </span>
          ))}
        </div>
      </button>

      <div className="grid grid-cols-3 gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-14 flex-col gap-0.5 px-1 text-xs font-medium"
          disabled={!callUrl}
          onClick={() => {
            if (callUrl) window.location.href = callUrl;
          }}
        >
          <Phone className="h-4 w-4" />
          Call
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-14 flex-col gap-0.5 border-emerald-200 bg-emerald-50 px-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100 dark:hover:bg-emerald-900"
          disabled={!waUrl}
          onClick={() => {
            if (waUrl) window.open(waUrl, '_blank', 'noopener,noreferrer');
          }}
        >
          <WhatsAppIcon className="h-4 w-4" />
          WhatsApp
        </Button>
        <Button
          type="button"
          className="h-14 flex-col gap-0.5 bg-sky-700 px-1 text-xs font-medium text-white hover:bg-sky-800"
          onClick={onOpen}
        >
          <ExternalLink className="h-4 w-4" />
          Open
        </Button>
      </div>

      <div className="grid grid-cols-4 gap-1.5 border-t pt-2">
        <Button type="button" variant="outline" className="h-12 flex-col gap-0.5 px-1 text-[11px] font-medium" onClick={onMap}>
          <Map className="h-4 w-4" />
          Map
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-12 flex-col gap-0.5 px-1 text-[11px] font-medium"
          onClick={onReport}
          disabled={reportLoading}
        >
          {reportLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
          Report
        </Button>
        <Button type="button" variant="outline" className="h-12 flex-col gap-0.5 px-1 text-[11px] font-medium" onClick={onPhotos}>
          <ImageIcon className="h-4 w-4" />
          Photos
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-12 flex-col gap-0.5 px-1 text-[11px] font-medium"
          onClick={onCopyPhone}
          disabled={!phone}
        >
          <Copy className="h-4 w-4" />
          Copy
        </Button>
      </div>
    </article>
  );
};

export default AdvancedCustomerSearchDialog;
