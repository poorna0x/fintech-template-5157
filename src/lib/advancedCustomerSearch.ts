/**
 * Advanced customer search powering Settings → Advanced customer search dialog.
 *
 * Job-side filters (completed_by / lead_source / service_sub_type / service_type /
 * payment or actual_cost range) collapse into ONE jobs query; the resulting
 * customer-id set is then intersected via `customers.id IN (...)` to keep egress tight.
 *
 * Nearby (Maps link + radius) uses admin-only RPC `search_customers_near_point`
 * (Haversine on stored JSONB coords) — no Distance Matrix, no full location dump.
 */
import { supabase } from './supabaseClient';
import { completedJobLeadSourceContainVariants } from './adminUtils';
import { escapeForLike, normalizePhoneForSearch } from './utils';
import { locationPlaceGroups, tokenizeLocationQuery, isHouseNumberToken } from './locationSearch';

/**
 * Slim column set returned to the dialog. Trimmed aggressively to keep response
 * bytes low — notes / GST stay server-side (free-text still matches them).
 * `customer_since` + `created_at` are needed so Newest customer sort works after
 * id-chunk merges (PostgREST can ORDER BY unselected columns, the client cannot).
 */
const SLIM_COLS = [
  'id',
  'customer_id',
  'full_name',
  'phone',
  'email',
  'visible_address',
  'address',
  'service_type',
  'brand',
  'model',
  'last_service_date',
  'customer_since',
  'created_at',
  'status',
  'has_prefilter',
  'has_google_review',
  'raw_water_tds',
].join(', ');

export type AdvancedSearchFilters = {
  /** Free-text matched against id / name / phone / email / notes / address / brand / model / GST. */
  freeText?: string;
  /**
   * all: every word of a name or place must match (Search).
   * any: any word matches, including a short prefix for a near-miss spelling (Approx).
   */
  matchMode?: 'all' | 'any';
  brandContains?: string;
  /** Where to look for brand matches. Default 'either'. */
  brandSource?: 'customer' | 'jobs' | 'either';
  /** Model on the customer profile or past jobs (OR). */
  modelContains?: string;
  /** Area text. A comma means either place. Words in one place must all match
   * (so "Rohan Upavan" is that society). Filler words are ignored, and a long
   * name also matches a short prefix so a near-miss spelling still hits. */
  locationContains?: string;
  serviceType?: 'RO' | 'SOFTENER' | '';
  status?: 'ACTIVE' | 'INACTIVE' | 'BLOCKED' | '';
  hasPrefilter?: 'yes' | 'no' | '';
  hasGoogleReview?: 'yes' | 'no' | '';
  /** Active AMC contract check. 'yes' = has at least one active row. */
  hasAMC?: 'yes' | 'no' | '';
  /** YYYY-MM-DD inclusive */
  lastServiceFrom?: string;
  /** YYYY-MM-DD inclusive */
  lastServiceTo?: string;
  /** Customers with no last_service_date after job-history enrich. */
  neverServiced?: 'yes' | '';
  /** YYYY-MM-DD inclusive */
  createdSinceFrom?: string;
  /** YYYY-MM-DD inclusive */
  createdSinceTo?: string;
  /** Job-side: only customers who have a job with this sub-type. */
  serviceSubType?: string;
  /** Job-side: only customers who have a job with this lead_source (exact). */
  leadSource?: string;
  /** Job-side: only customers with a COMPLETED job whose completed_by is this technician id. */
  completedByTechnicianId?: string;
  /** Job-side: only customers whose past job's payment_amount or actual_cost is >= this. */
  billMin?: number | '';
  /** Job-side: only customers whose past job's payment_amount or actual_cost is <= this. */
  billMax?: number | '';
  /** Customer raw water TDS (ppm) >= this. */
  tdsMin?: number | '';
  /** Customer raw water TDS (ppm) <= this. */
  tdsMax?: number | '';
  /**
   * Nearby search center (resolved from a Google Maps link by the dialog).
   * When set with nearRadiusKm, restricts to customers whose map pin is within radius.
   */
  nearLat?: number | null;
  nearLng?: number | null;
  /** Radius in km around nearLat/nearLng. Clamped 0–50 km (RPC). */
  nearRadiusKm?: number | '';
  /** Raw paste / Maps URL kept for UI only (not sent to the RPC). */
  nearMapsLink?: string;
  sort?: 'last_service_desc' | 'created_desc' | 'name_asc' | 'distance_asc';
  limit?: number;
};

export type AdvancedSearchRow = {
  id: string;
  customer_id: string | null;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  visible_address: string | null;
  address: { street?: string; area?: string; city?: string } | null;
  service_type: string | null;
  brand: string | null;
  model: string | null;
  last_service_date: string | null;
  customer_since: string | null;
  created_at: string | null;
  status: string | null;
  has_prefilter: boolean | null;
  has_google_review: boolean | null;
  raw_water_tds: number | null;
  /** Present when nearby filter was used (km from the Maps pin). */
  distance_km?: number | null;
  /** Which stored pin matched: primary | alternate. */
  matched_site?: 'primary' | 'alternate' | string | null;
};

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;
/** Keep PostgREST URLs short — large `in.(uuid,...)` lists cause 414 / network failures. */
const ID_IN_CHUNK = 100;
const FETCH_PAGE_SIZE = 1000;
const MAX_JOB_LOOKUP_ROWS = 20_000;

/** 100 m. Nearby search starts here until the user picks another radius. */
export const DEFAULT_NEAR_RADIUS_KM = 0.1;
export const MAX_NEAR_RADIUS_KM = 50;
/** 50 m, 100 m, 200 m, then km steps. */
export const NEAR_RADIUS_PRESETS_KM = [0.05, 0.1, 0.2, 0.5, 1, 2, 3, 5, 10] as const;

/** Parse "50m", "200 m", "0.05", "2km". Bare numbers are kilometres. */
export function parseNearRadiusKm(raw: string): number | null {
  const t = raw.trim().toLowerCase().replace(/,/g, '');
  if (!t) return null;
  const m = t.match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|km|kilometer|kilometers|kilometre|kilometres)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  const unit = m[2] || 'km';
  const km = unit === 'km' || unit.startsWith('kilo') ? n : n / 1000;
  return km;
}

export function clampNearRadiusKm(raw: number, fallback = DEFAULT_NEAR_RADIUS_KM): number {
  if (!Number.isFinite(raw)) return fallback;
  const rounded = Math.round(raw * 1000) / 1000;
  return Math.min(Math.max(rounded, 0), MAX_NEAR_RADIUS_KM);
}

export function formatNearRadiusLabel(km: number): string {
  const rounded = Math.round(km * 1000) / 1000;
  if (rounded > 0 && rounded < 1) {
    const metres = Math.round(rounded * 1000);
    return `${metres} m`;
  }
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : String(rounded).replace(/\.?0+$/, '');
  return `${text} km`;
}

/** Distance badge on a result row (0 m, 80 m, 2 km). */
export function formatNearbyDistanceLabel(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return '0 m';
  if (km < 1) return `${Math.round(km * 1000).toLocaleString('en-IN')} m`;
  return formatNearRadiusLabel(km);
}

function customerBrandOrClause(brand: string, mode: 'all' | 'any' = 'all'): string {
  return columnTokenOr(['brand', 'alternate_brand'], brand, mode);
}

function searchTokens(input: string): string[] {
  const tokens = tokenizeLocationQuery(input);
  if (tokens.length > 0) return tokens.slice(0, 6);
  const raw = input.trim().toLowerCase();
  return raw ? [raw] : [];
}

function columnTokenOr(columns: string[], input: string, mode: 'all' | 'any'): string {
  const tokens = mode === 'any' ? searchTokens(input) : [input.trim()];
  return tokens
    .flatMap((token) => {
      const e = escapeForLike(token);
      return columns.map((column) => `${column}.ilike.%${e}%`);
    })
    .join(',');
}

const PROFILE_EQUIPMENT_COLUMNS = ['brand', 'alternate_brand', 'model', 'alternate_model'] as const;
const JOB_EQUIPMENT_COLUMNS = ['brand', 'model'] as const;

const MODEL_GLUE_SUFFIXES = ['smart', 'pure', 'guard', 'grand', 'fresh', 'pearl', 'copper', 'plus'];

/** "aquasmart" also matches "Aqua Smart" via aqua%smart. */
function modelPatternBodies(token: string): string[] {
  const bodies = new Set<string>([token]);
  const lower = token.toLowerCase();
  for (const suffix of MODEL_GLUE_SUFFIXES) {
    if (lower.length <= suffix.length + 2 || !lower.endsWith(suffix)) continue;
    const prefix = lower.slice(0, -suffix.length);
    if (prefix.length >= 3) bodies.add(`${prefix}%${suffix}`);
  }
  return [...bodies];
}

function equipmentIlike(column: string, patternBody: string): string {
  const escaped = patternBody.split('%').map((part) => escapeForLike(part)).join('%');
  return `${column}.ilike.%${escaped}%`;
}

function equipmentVariantOr(columns: readonly string[], variants: string[]): string {
  const parts = variants.flatMap((variant) =>
    modelPatternBodies(variant).flatMap((body) => columns.map((column) => equipmentIlike(column, body)))
  );
  return parts.length === 1 ? parts[0] : `or(${parts.join(',')})`;
}

/**
 * Model box is typed as people see it ("Hydrogen RO - AquaSmart") while the
 * row stores brand and model apart.
 * all: every word must hit brand or model.
 * any: any word hits brand or model.
 */
export function buildEquipmentFilterExpression(
  input: string,
  columns: readonly string[],
  mode: 'all' | 'any'
): string | null {
  const trimmed = input.trim();
  if (!trimmed || columns.length === 0) return null;
  const groups = locationPlaceGroups(trimmed);
  if (groups.length === 0) return equipmentVariantOr(columns, [trimmed]);
  if (mode === 'any') {
    const tokens = [...new Set(groups.flat(2))].slice(0, 8);
    return tokens
      .flatMap((token) =>
        modelPatternBodies(token).flatMap((body) => columns.map((column) => equipmentIlike(column, body)))
      )
      .join(',');
  }
  const segmentSql = groups.map((words) => {
    const wordSql = words.map((variants) => equipmentVariantOr(columns, variants));
    return wordSql.length === 1 ? wordSql[0] : `and(${wordSql.join(',')})`;
  });
  const allWords = segmentSql.length === 1 ? segmentSql[0] : `or(${segmentSql.join(',')})`;
  const phrase = equipmentVariantOr(columns, [trimmed]);
  return `or(${allWords},${phrase})`;
}

function newestCustomerStamp(row: AdvancedSearchRow): string {
  return row.created_at || row.customer_since || '';
}

export function isNearRadiusDraft(raw: string): boolean {
  const t = raw.trim();
  return t === '' || t === '.' || /^\d+\.$/.test(t);
}

/** PostgREST `or=` clause for jobs.service_type (SOFTENER matches RO_SOFTENER too). */
export function jobServiceTypeOrClause(type: 'RO' | 'SOFTENER'): string {
  if (type === 'SOFTENER') {
    return 'service_type.eq.SOFTENER,service_type.eq.RO_SOFTENER,service_type.ilike.%SOFT%';
  }
  return 'service_type.eq.RO,service_type.eq.RO_SOFTENER';
}

export function customerServiceTypeOrClause(type: 'RO' | 'SOFTENER'): string {
  return jobServiceTypeOrClause(type);
}

/** Match bill min/max on payment_amount OR actual_cost (same bounds). */
export function billAmountOrClause(min: number | null, max: number | null): string | null {
  if (min == null && max == null) return null;
  const pay: string[] = [];
  const act: string[] = [];
  if (min != null) {
    pay.push(`payment_amount.gte.${min}`);
    act.push(`actual_cost.gte.${min}`);
  }
  if (max != null) {
    pay.push(`payment_amount.lte.${max}`);
    act.push(`actual_cost.lte.${max}`);
  }
  return `and(${pay.join(',')}),and(${act.join(',')})`;
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function postgrestEqValue(value: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

function formatSearchError(error: unknown): string {
  const msg =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: string }).message)
      : error instanceof Error
        ? error.message
        : 'Search failed';
  const lower = msg.toLowerCase();
  if (lower.includes('abort') || lower.includes('timeout')) {
    return 'Search timed out — try fewer filters or a smaller max results';
  }
  if (lower.includes('414') || lower.includes('uri') || lower.includes('too long')) {
    return 'Search query too large — try fewer location terms or narrower filters';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Network error — check your connection and try again';
  }
  return msg || 'Search failed';
}

function billBounds(filters: AdvancedSearchFilters) {
  return {
    min: typeof filters.billMin === 'number' ? filters.billMin : null,
    max: typeof filters.billMax === 'number' ? filters.billMax : null,
  };
}

function tdsBounds(filters: AdvancedSearchFilters) {
  return {
    min: typeof filters.tdsMin === 'number' ? filters.tdsMin : null,
    max: typeof filters.tdsMax === 'number' ? filters.tdsMax : null,
  };
}

/** Technician / lead / sub-type / bill / job service type — must not be bypassed by brand "either". */
function hasRestrictiveJobFilter(filters: AdvancedSearchFilters): boolean {
  const { min, max } = billBounds(filters);
  return !!(
    filters.serviceType ||
    filters.serviceSubType ||
    filters.leadSource ||
    filters.completedByTechnicianId ||
    min != null ||
    max != null
  );
}

function unionSets(...sets: Array<Set<string> | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const s of sets) {
    if (!s) continue;
    for (const id of s) out.add(id);
  }
  return out;
}

function sortRows(rows: AdvancedSearchRow[], sort: AdvancedSearchFilters['sort']): void {
  const mode = sort ?? 'last_service_desc';
  if (mode === 'distance_asc') {
    rows.sort((a, b) => {
      const ad = a.distance_km;
      const bd = b.distance_km;
      if (ad == null && bd == null) return (a.full_name ?? '').localeCompare(b.full_name ?? '');
      if (ad == null) return 1;
      if (bd == null) return -1;
      if (ad !== bd) return ad - bd;
      return (a.full_name ?? '').localeCompare(b.full_name ?? '');
    });
    return;
  }
  if (mode === 'created_desc') {
    rows.sort((a, b) => {
      const cmp = newestCustomerStamp(b).localeCompare(newestCustomerStamp(a));
      if (cmp !== 0) return cmp;
      return (a.full_name ?? '').localeCompare(b.full_name ?? '', 'en', { sensitivity: 'base' });
    });
    return;
  }
  if (mode === 'name_asc') {
    rows.sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? '', 'en', { sensitivity: 'base' }));
    return;
  }
  rows.sort((a, b) => {
    const at = a.last_service_date ? new Date(a.last_service_date).getTime() : 0;
    const bt = b.last_service_date ? new Date(b.last_service_date).getTime() : 0;
    return bt - at;
  });
}

function nearBounds(filters: AdvancedSearchFilters): {
  lat: number;
  lng: number;
  radiusKm: number;
} | null {
  const lat = filters.nearLat;
  const lng = filters.nearLng;
  const km =
    typeof filters.nearRadiusKm === 'number' && Number.isFinite(filters.nearRadiusKm)
      ? filters.nearRadiusKm
      : null;
  if (
    lat == null ||
    lng == null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    km == null ||
    km <= 0
  ) {
    return null;
  }
  // 0–50 km (matches RPC clamp)
  const radiusKm = Math.min(Math.max(km, 0), 50);
  return { lat, lng, radiusKm };
}

/**
 * Admin RPC: customers within radius of a Maps pin. Returns id → distance map.
 * Empty map = none in range. null = RPC unavailable / auth error (caller surfaces message).
 */
async function fetchNearbyCustomerDistances(
  lat: number,
  lng: number,
  radiusKm: number,
  limit: number
): Promise<
  | { ok: true; byId: Map<string, { distance_km: number; matched_site: string | null }> }
  | { ok: false; error: string }
> {
  const { data, error } = await supabase.rpc('search_customers_near_point', {
    p_lat: lat,
    p_lng: lng,
    p_radius_km: radiusKm,
    p_limit: limit,
  });

  if (error) {
    const msg = error.message || 'Nearby search failed';
    const lower = msg.toLowerCase();
    if (
      lower.includes('could not find the function') ||
      lower.includes('schema cache') ||
      lower.includes('pgrst202') ||
      lower.includes('404')
    ) {
      return {
        ok: false,
        error:
          'Nearby search is not set up yet — run scripts/search-customers-near-point-rpc.sql in Supabase SQL Editor, then try again.',
      };
    }
    if (lower.includes('42501') || lower.includes('insufficient') || lower.includes('not authorized')) {
      return { ok: false, error: 'Nearby search requires an admin account' };
    }
    return { ok: false, error: formatSearchError(error) };
  }

  const byId = new Map<string, { distance_km: number; matched_site: string | null }>();
  for (const row of (data ?? []) as Array<{
    customer_id?: string;
    distance_km?: number | string | null;
    matched_site?: string | null;
  }>) {
    const id = row.customer_id;
    if (!id) continue;
    const dist = typeof row.distance_km === 'number' ? row.distance_km : Number(row.distance_km);
    if (!Number.isFinite(dist)) continue;
    const existing = byId.get(id);
    if (!existing || dist < existing.distance_km) {
      byId.set(id, {
        distance_km: dist,
        matched_site: row.matched_site ?? null,
      });
    }
  }
  return { ok: true, byId };
}

function intersectIdLists(a: string[] | null, b: string[]): string[] {
  if (!a) return b;
  if (a.length === 0 || b.length === 0) return [];
  const setB = new Set(b);
  return a.filter((id) => setB.has(id));
}

function applyLeadSourceJobFilter(q: ReturnType<typeof supabase.from>, leadSource: string) {
  const variants = completedJobLeadSourceContainVariants(leadSource);
  if (variants.length === 0) return q;
  if (variants.length === 1) {
    const v = variants[0];
    return q.or(
      `lead_source.eq.${postgrestEqValue(v)},requirements.cs.${JSON.stringify([{ lead_source: v }])}`
    );
  }
  const orParts = variants.flatMap((v) => [
    `lead_source.eq.${postgrestEqValue(v)}`,
    `requirements.cs.${JSON.stringify([{ lead_source: v }])}`,
  ]);
  return q.or(orParts.join(','));
}

async function paginateJobCustomerIds(
  build: (from: number, to: number) => ReturnType<ReturnType<typeof supabase.from>['select']>
): Promise<{ ids: Set<string>; error: unknown | null }> {
  const ids = new Set<string>();
  let from = 0;
  while (from < MAX_JOB_LOOKUP_ROWS) {
    const to = from + FETCH_PAGE_SIZE - 1;
    const { data, error } = await build(from, to);
    if (error) return { ids: new Set(), error };
    const page = data ?? [];
    for (const row of page) {
      const cid =
        (row as { customer_id?: string | null }).customer_id ||
        (row as { id?: string | null }).id;
      if (cid) ids.add(cid);
    }
    if (page.length < FETCH_PAGE_SIZE) break;
    from += FETCH_PAGE_SIZE;
  }
  return { ids, error: null };
}

/**
 * Fetch customer ids that match ALL provided job-side filters (single query).
 * Returns null if no job-side filter is active (caller skips the constraint).
 */
async function fetchCustomerIdsForJobFilters(
  filters: AdvancedSearchFilters,
  jobBrandIfAny: string | null,
  options?: { applyJobBrand?: boolean }
): Promise<Set<string> | null> {
  const { min: billMin, max: billMax } = billBounds(filters);
  const applyJobBrand = options?.applyJobBrand !== false && !!jobBrandIfAny;
  const hasJobFilter =
    !!filters.serviceType ||
    !!filters.serviceSubType ||
    !!filters.leadSource ||
    !!filters.completedByTechnicianId ||
    billMin != null ||
    billMax != null ||
    applyJobBrand;
  if (!hasJobFilter) return null;

  const billOr = billAmountOrClause(billMin, billMax);
  const { ids, error } = await paginateJobCustomerIds((from, to) => {
    let q = supabase.from('jobs').select('customer_id').range(from, to);
    if (filters.serviceType === 'SOFTENER') q = q.ilike('service_type', '%SOFT%');
    else if (filters.serviceType === 'RO') q = q.in('service_type', ['RO', 'RO_SOFTENER']);
    if (filters.serviceSubType) q = q.eq('service_sub_type', filters.serviceSubType);
    if (filters.completedByTechnicianId) {
      q = q.eq('completed_by', filters.completedByTechnicianId).eq('status', 'COMPLETED');
    }
    if (filters.leadSource) {
      q = applyLeadSourceJobFilter(q, filters.leadSource);
      if (billMin != null) q = q.gte('payment_amount', billMin);
      if (billMax != null) q = q.lte('payment_amount', billMax);
    } else if (billOr) {
      q = q.or(billOr);
    }
    if (applyJobBrand && jobBrandIfAny) {
      const mode = filters.matchMode === 'any' ? 'any' : 'all';
      if (billOr) q = q.ilike('brand', `%${escapeForLike(jobBrandIfAny)}%`);
      else q = q.or(columnTokenOr(['brand', 'service_brand'], jobBrandIfAny, mode));
    }
    return q;
  });

  if (error) {
    console.warn('[advancedCustomerSearch] job-filter fetch failed', error);
    return new Set();
  }

  const onlyServiceType =
    !!filters.serviceType &&
    !filters.serviceSubType &&
    !filters.leadSource &&
    !filters.completedByTechnicianId &&
    billMin == null &&
    billMax == null &&
    !applyJobBrand;
  if (onlyServiceType && filters.serviceType) {
    const profileIds = await fetchCustomerIdsForProfileServiceType(filters.serviceType);
    return unionSets(ids, profileIds);
  }
  return ids;
}

async function fetchCustomerIdsForProfileServiceType(
  type: 'RO' | 'SOFTENER'
): Promise<Set<string>> {
  const { ids, error } = await paginateJobCustomerIds((from, to) => {
    let q = supabase.from('customers').select('id').range(from, to);
    if (type === 'SOFTENER') q = q.ilike('service_type', '%SOFT%');
    else q = q.in('service_type', ['RO', 'RO_SOFTENER']);
    return q;
  });
  if (error) {
    console.warn('[advancedCustomerSearch] profile service-type fetch failed', error);
    return new Set();
  }
  return ids;
}

async function fetchCustomerIdsForModelContains(
  model: string,
  mode: 'all' | 'any'
): Promise<Set<string>> {
  const profileColumns =
    mode === 'any' ? (['model', 'alternate_model'] as const) : PROFILE_EQUIPMENT_COLUMNS;
  const jobColumns = mode === 'any' ? (['model'] as const) : JOB_EQUIPMENT_COLUMNS;
  const profileOr = buildEquipmentFilterExpression(model, profileColumns, mode);
  const jobOr = buildEquipmentFilterExpression(model, jobColumns, mode);
  if (!profileOr || !jobOr) return new Set();
  const [profile, fromJobs] = await Promise.all([
    paginateJobCustomerIds((from, to) =>
      supabase.from('customers').select('id').or(profileOr).range(from, to)
    ),
    paginateJobCustomerIds((from, to) =>
      supabase.from('jobs').select('customer_id').or(jobOr).range(from, to)
    ),
  ]);
  if (profile.error) {
    console.warn('[advancedCustomerSearch] customer-model fetch failed', profile.error);
  }
  if (fromJobs.error) {
    console.warn('[advancedCustomerSearch] job-model fetch failed', fromJobs.error);
  }
  return unionSets(profile.ids, fromJobs.ids);
}

/** Customers (within base job set) whose profile brand matches — for brand "either" + technician, etc. */
async function fetchCustomerIdsWithProfileBrand(
  baseJobIds: Set<string>,
  brand: string,
  mode: 'all' | 'any' = 'all'
): Promise<Set<string>> {
  const ids = Array.from(baseJobIds);
  if (ids.length === 0) return new Set();
  const out = new Set<string>();
  for (const chunk of chunkArray(ids, ID_IN_CHUNK)) {
    const { data, error } = await supabase
      .from('customers')
      .select('id')
      .in('id', chunk)
      .or(customerBrandOrClause(brand, mode))
      .limit(ID_IN_CHUNK);
    if (error) {
      console.warn('[advancedCustomerSearch] customer-brand fetch failed', error);
      return new Set();
    }
    for (const row of data ?? []) {
      const id = (row as { id?: string | null }).id;
      if (id) out.add(id);
    }
  }
  return out;
}

/**
 * Fill in `last_service_date` for rows where the customers row never had it written
 * (legacy data — only completions since the recent fix populate the column directly).
 */
async function enrichLastServiceDates(rows: AdvancedSearchRow[]): Promise<void> {
  const missingIds = rows.filter((r) => !r.last_service_date && r.id).map((r) => r.id);
  if (missingIds.length === 0) return;

  const latestByCustomer = new Map<string, string>();
  for (const chunk of chunkArray(missingIds, ID_IN_CHUNK)) {
    const { data, error } = await supabase
      .from('jobs')
      .select('customer_id, completed_at, end_time')
      .eq('status', 'COMPLETED')
      .in('customer_id', chunk)
      .limit(FETCH_PAGE_SIZE);
    if (error || !data) continue;

    for (const row of data as Array<{
      customer_id: string;
      completed_at: string | null;
      end_time: string | null;
    }>) {
      const cid = row.customer_id;
      const ts = row.completed_at || row.end_time;
      if (!cid || !ts) continue;
      const existing = latestByCustomer.get(cid);
      if (!existing || new Date(ts).getTime() > new Date(existing).getTime()) {
        latestByCustomer.set(cid, ts);
      }
    }
  }

  for (const r of rows) {
    if (!r.last_service_date && r.id) {
      const ts = latestByCustomer.get(r.id);
      if (ts) r.last_service_date = ts.slice(0, 10);
    }
  }
}

/** Fetch the set of customer ids with at least one active AMC contract. */
async function fetchActiveAMCCustomerIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  let from = 0;
  while (from < MAX_JOB_LOOKUP_ROWS) {
    const to = from + FETCH_PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from('amc_contracts')
      .select('customer_id')
      .eq('status', 'ACTIVE')
      .range(from, to);
    if (error) {
      console.warn('[advancedCustomerSearch] active-AMC fetch failed', error);
      return new Set();
    }
    const page = data ?? [];
    for (const row of page) {
      const cid = (row as { customer_id?: string | null }).customer_id;
      if (cid) ids.add(cid);
    }
    if (page.length < FETCH_PAGE_SIZE) break;
    from += FETCH_PAGE_SIZE;
  }
  return ids;
}

type CustomerQueryOptions = {
  filters: AdvancedSearchFilters;
  brand: string;
  brandSource: 'customer' | 'jobs' | 'either';
  restrictive: boolean;
  jobIdSet: Set<string> | null;
  activeAMCIds: Set<string>;
  /** When set, restrict to these customer ids (already intersected with job filters). */
  restrictToIds: string[] | null;
  /** Brand-either without restrictive: also match profile brand (second query path). */
  brandProfileMatch?: boolean;
  limit: number;
};

function addressMatchOrParts(tokenE: string): string[] {
  return [
    `visible_address.ilike.%${tokenE}%`,
    `alternate_visible_address.ilike.%${tokenE}%`,
    `address->>street.ilike.%${tokenE}%`,
    `address->>area.ilike.%${tokenE}%`,
    `address->>city.ilike.%${tokenE}%`,
    `address->>landmark.ilike.%${tokenE}%`,
    `address->>pincode.ilike.%${tokenE}%`,
    `address->>houseNumber.ilike.%${tokenE}%`,
    `address->>fullAddress.ilike.%${tokenE}%`,
    `alternate_address->>street.ilike.%${tokenE}%`,
    `alternate_address->>area.ilike.%${tokenE}%`,
    `alternate_address->>landmark.ilike.%${tokenE}%`,
    `alternate_address->>houseNumber.ilike.%${tokenE}%`,
    `alternate_address->>fullAddress.ilike.%${tokenE}%`,
    `location->>formattedAddress.ilike.%${tokenE}%`,
    `alternate_location->>formattedAddress.ilike.%${tokenE}%`,
  ];
}

/** PostgREST logic tree. all: words in one place must all match. any: any word matches. */
export function buildLocationFilterExpression(
  input: string,
  mode: 'all' | 'any' = 'all'
): string | null {
  const groups = locationPlaceGroups(input);
  if (groups.length === 0) return null;
  if (mode === 'any') {
    const tokens = [...new Set(groups.flat(2))].slice(0, 8);
    return tokens.flatMap((token) => addressMatchOrParts(escapeForLike(token))).join(',');
  }
  const groupSql = groups.map((words) => {
    const wordSql = words.map((variants) => {
      const variantSql = variants.map((variant) => {
        const fields = addressMatchOrParts(escapeForLike(variant));
        return fields.length === 1 ? fields[0] : `or(${fields.join(',')})`;
      });
      return variantSql.length === 1 ? variantSql[0] : `or(${variantSql.join(',')})`;
    });
    return wordSql.length === 1 ? wordSql[0] : `and(${wordSql.join(',')})`;
  });
  return groupSql.length === 1 ? groupSql[0] : `or(${groupSql.join(',')})`;
}

function applySharedCustomerFilters(q: ReturnType<typeof supabase.from>, opts: CustomerQueryOptions) {
  const { filters } = opts;

  const mode = filters.matchMode === 'any' ? 'any' : 'all';
  const free = (filters.freeText ?? '').trim();
  if (free) {
    const tokens = mode === 'any' ? searchTokens(free) : [free];
    const orParts: string[] = [];
    for (const token of tokens) {
      const e = escapeForLike(token);
      orParts.push(
        `customer_id.ilike.%${e}%`,
        `full_name.ilike.%${e}%`,
        `email.ilike.%${e}%`,
        `notes.ilike.%${e}%`,
        `brand.ilike.%${e}%`,
        `model.ilike.%${e}%`,
        `alternate_brand.ilike.%${e}%`,
        `alternate_model.ilike.%${e}%`,
        `gst_number.ilike.%${e}%`,
        ...addressMatchOrParts(e)
      );
      const houseLike = isHouseNumberToken(token.toLowerCase()) || /^\d{2,5}$/.test(token);
      if (!houseLike) {
        orParts.push(`phone.ilike.%${e}%`, `alternate_phone.ilike.%${e}%`);
        const norm = normalizePhoneForSearch(token);
        if (norm.length >= 10) {
          orParts.push(`phone.ilike.%${norm}%`, `alternate_phone.ilike.%${norm}%`);
        }
      }
    }
    if (mode === 'all') {
      const placeExpr = buildLocationFilterExpression(free, 'all');
      const placeGroups = locationPlaceGroups(free);
      const multiWordPlace =
        placeGroups.some((words) => words.length >= 2) || placeGroups.length > 1;
      if (placeExpr && multiWordPlace) orParts.push(placeExpr);
      const equipmentExpr = buildEquipmentFilterExpression(free, PROFILE_EQUIPMENT_COLUMNS, 'all');
      if (equipmentExpr && multiWordPlace) orParts.push(equipmentExpr);
    }
    q = q.or(orParts.join(','));
  }

  const locExpr = buildLocationFilterExpression(filters.locationContains ?? '', mode);
  if (locExpr) {
    const locGroups = locationPlaceGroups(filters.locationContains ?? '');
    if (locGroups.length > 6) {
      throw new Error(
        `Too many location terms (${locGroups.length}) — use fewer area names`
      );
    }
    q = q.or(locExpr);
  }

  if ((opts.brandProfileMatch && opts.brand) || (opts.brand && opts.brandSource === 'customer')) {
    q = q.or(customerBrandOrClause(opts.brand, mode));
  }

  if (filters.serviceType && !opts.jobIdSet) {
    if (filters.serviceType === 'SOFTENER') q = q.ilike('service_type', '%SOFT%');
    else q = q.in('service_type', ['RO', 'RO_SOFTENER']);
  }
  if (filters.status) q = q.eq('status', filters.status);

  if (filters.hasPrefilter === 'yes') q = q.eq('has_prefilter', true);
  else if (filters.hasPrefilter === 'no') q = q.or('has_prefilter.is.null,has_prefilter.eq.false');

  if (filters.hasGoogleReview === 'yes') q = q.eq('has_google_review', true);
  else if (filters.hasGoogleReview === 'no')
    q = q.or('has_google_review.is.null,has_google_review.eq.false');

  if (filters.hasAMC === 'yes' && opts.activeAMCIds.size <= ID_IN_CHUNK) {
    const list = Array.from(opts.activeAMCIds);
    if (list.length === 0) return null;
    q = q.in('id', list);
  }

  if (filters.neverServiced === 'yes') {
    q = q.is('last_service_date', null);
  } else {
    if (filters.lastServiceFrom) q = q.gte('last_service_date', filters.lastServiceFrom);
    if (filters.lastServiceTo) q = q.lte('last_service_date', filters.lastServiceTo);
  }
  if (filters.createdSinceFrom) q = q.gte('customer_since', filters.createdSinceFrom);
  if (filters.createdSinceTo) q = q.lte('customer_since', filters.createdSinceTo);

  const { min: tdsMin, max: tdsMax } = tdsBounds(filters);
  if (tdsMin != null) q = q.gte('raw_water_tds', tdsMin);
  if (tdsMax != null) q = q.lte('raw_water_tds', tdsMax);

  if (filters.sort === 'created_desc') {
    q = q.order('created_at', { ascending: false });
  } else if (filters.sort === 'name_asc') {
    q = q.order('full_name', { ascending: true });
  } else {
    q = q
      .order('last_service_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
  }

  return q;
}

async function runCustomerQuery(opts: CustomerQueryOptions): Promise<{
  rows: AdvancedSearchRow[];
  error: { message: string } | null;
}> {
  const { filters, limit, restrictToIds } = opts;
  const amcExcludeClientSide =
    filters.hasAMC === 'no' && opts.activeAMCIds.size > ID_IN_CHUNK;
  const amcIncludeClientSide =
    filters.hasAMC === 'yes' && opts.activeAMCIds.size > ID_IN_CHUNK;
  const fetchLimit =
    amcExcludeClientSide || amcIncludeClientSide
      ? Math.min(Math.max(limit * 3, limit), MAX_LIMIT)
      : limit;

  const runSingle = async (idChunk: string[] | null) => {
    let q = supabase.from('customers').select(SLIM_COLS);
    const built = applySharedCustomerFilters(q, opts);
    if (built === null) return { data: [] as AdvancedSearchRow[], error: null };
    q = built;
    if (idChunk && idChunk.length > 0) q = q.in('id', idChunk);
    q = q.limit(fetchLimit);
    return q;
  };

  let merged = new Map<string, AdvancedSearchRow>();

  if (restrictToIds && restrictToIds.length > 0) {
    for (const chunk of chunkArray(restrictToIds, ID_IN_CHUNK)) {
      const { data, error } = await runSingle(chunk);
      if (error) return { rows: [], error: { message: formatSearchError(error) } };
      for (const row of (data ?? []) as AdvancedSearchRow[]) merged.set(row.id, row);
    }
  } else if (restrictToIds && restrictToIds.length === 0) {
    return { rows: [], error: null };
  } else {
    const { data, error } = await runSingle(null);
    if (error) return { rows: [], error: { message: formatSearchError(error) } };
    for (const row of (data ?? []) as AdvancedSearchRow[]) merged.set(row.id, row);
  }

  let rows = Array.from(merged.values());

  if (filters.hasAMC === 'no') {
    rows = rows.filter((r) => !opts.activeAMCIds.has(r.id));
  } else if (amcIncludeClientSide) {
    rows = rows.filter((r) => opts.activeAMCIds.has(r.id));
  }

  sortRows(rows, filters.sort);
  return { rows: rows.slice(0, limit), error: null };
}

export async function advancedCustomerSearch(
  filters: AdvancedSearchFilters
): Promise<{ data: AdvancedSearchRow[]; error: { message: string } | null }> {
  try {
    const limit = Math.min(Math.max(filters.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const brandSource = filters.brandSource ?? 'either';
    const brand = (filters.brandContains ?? '').trim();
    const modelNeedle = (filters.modelContains ?? '').trim();
    const jobBrandValue =
      brand && (brandSource === 'jobs' || brandSource === 'either') ? brand : null;
    const restrictive = hasRestrictiveJobFilter(filters);
    const needsAmcSet = filters.hasAMC === 'yes' || filters.hasAMC === 'no';
    const near = nearBounds(filters);

    let jobIdSet: Set<string> | null;
    let activeAMCIds: Set<string>;
    let nearbyById: Map<string, { distance_km: number; matched_site: string | null }> | null =
      null;
    let modelIds: Set<string> | null = null;

    const nearbyPromise = near
      ? fetchNearbyCustomerDistances(near.lat, near.lng, near.radiusKm, MAX_LIMIT)
      : Promise.resolve(null);
    const modelPromise = modelNeedle
      ? fetchCustomerIdsForModelContains(modelNeedle, filters.matchMode === 'any' ? 'any' : 'all')
      : Promise.resolve(null);

    if (brand && brandSource === 'either' && restrictive) {
      const [baseJobIds, jobBrandIds, amcIds, nearby, modelHit] = await Promise.all([
        fetchCustomerIdsForJobFilters(filters, jobBrandValue, { applyJobBrand: false }),
        fetchCustomerIdsForJobFilters(filters, jobBrandValue),
        needsAmcSet ? fetchActiveAMCCustomerIds() : Promise.resolve(new Set<string>()),
        nearbyPromise,
        modelPromise,
      ]);
      modelIds = modelHit;
      if (nearby) {
        if (!nearby.ok) return { data: [], error: { message: nearby.error } };
        nearbyById = nearby.byId;
        if (nearbyById.size === 0) return { data: [], error: null };
      }
      const profileBrandIds =
        baseJobIds && baseJobIds.size > 0
          ? await fetchCustomerIdsWithProfileBrand(
              baseJobIds,
              brand,
              filters.matchMode === 'any' ? 'any' : 'all'
            )
          : new Set<string>();
      jobIdSet = unionSets(jobBrandIds, profileBrandIds);
      activeAMCIds = amcIds;
    } else {
      const [fetchedJobIds, amcIds, nearby, modelHit] = await Promise.all([
        fetchCustomerIdsForJobFilters(filters, jobBrandValue),
        needsAmcSet ? fetchActiveAMCCustomerIds() : Promise.resolve(new Set<string>()),
        nearbyPromise,
        modelPromise,
      ]);
      modelIds = modelHit;
      if (nearby) {
        if (!nearby.ok) return { data: [], error: { message: nearby.error } };
        nearbyById = nearby.byId;
        if (nearbyById.size === 0) return { data: [], error: null };
      }
      jobIdSet = fetchedJobIds;
      activeAMCIds = amcIds;
    }

    if (filters.hasAMC === 'yes' && activeAMCIds.size === 0) {
      return { data: [], error: null };
    }
    if (modelNeedle && modelIds && modelIds.size === 0) {
      return { data: [], error: null };
    }

    const brandFoldedIntoOr = brandSource === 'either' && !!brand && !restrictive;
    let restrictFromJobs =
      jobIdSet && !brandFoldedIntoOr ? Array.from(jobIdSet) : null;

    if (nearbyById) {
      restrictFromJobs = intersectIdLists(restrictFromJobs, Array.from(nearbyById.keys()));
    }
    if (modelIds) {
      restrictFromJobs = intersectIdLists(restrictFromJobs, Array.from(modelIds));
    }

    if (restrictFromJobs && restrictFromJobs.length === 0) {
      return { data: [], error: null };
    }

    const effectiveSort: AdvancedSearchFilters['sort'] =
      filters.sort ?? (nearbyById ? 'distance_asc' : 'last_service_desc');

    const baseOpts: CustomerQueryOptions = {
      filters: { ...filters, sort: effectiveSort === 'distance_asc' ? 'name_asc' : effectiveSort },
      brand,
      brandSource,
      restrictive,
      jobIdSet,
      activeAMCIds,
      restrictToIds: restrictFromJobs,
      limit,
    };

    let allRows: AdvancedSearchRow[] = [];

    if (brandFoldedIntoOr && brand) {
      const jobIds = jobIdSet ? Array.from(jobIdSet) : [];
      const restrictProfile = restrictFromJobs;
      const restrictJobBrand = restrictFromJobs
        ? intersectIdLists(jobIds.length > 0 ? jobIds : null, restrictFromJobs)
        : jobIds.length > 0
          ? jobIds
          : [];
      const [profileResult, jobBrandResult] = await Promise.all([
        runCustomerQuery({
          ...baseOpts,
          restrictToIds: restrictProfile,
          brandProfileMatch: true,
        }),
        restrictJobBrand && restrictJobBrand.length > 0
          ? runCustomerQuery({
              ...baseOpts,
              restrictToIds: restrictJobBrand,
              brandProfileMatch: false,
            })
          : Promise.resolve({ rows: [] as AdvancedSearchRow[], error: null }),
      ]);
      if (profileResult.error) return { data: [], error: profileResult.error };
      if (jobBrandResult.error) return { data: [], error: jobBrandResult.error };
      const merged = new Map<string, AdvancedSearchRow>();
      for (const row of [...profileResult.rows, ...jobBrandResult.rows]) merged.set(row.id, row);
      allRows = Array.from(merged.values());
    } else {
      const result = await runCustomerQuery(baseOpts);
      if (result.error) return { data: [], error: result.error };
      allRows = result.rows;
    }

    if (nearbyById) {
      for (const row of allRows) {
        const nearHit = nearbyById.get(row.id);
        if (nearHit) {
          row.distance_km = nearHit.distance_km;
          row.matched_site = nearHit.matched_site;
        }
      }
    }

    await enrichLastServiceDates(allRows);
    if (filters.neverServiced === 'yes') {
      allRows = allRows.filter((r) => !r.last_service_date);
    }
    sortRows(allRows, effectiveSort);
    allRows = allRows.slice(0, limit);

    return { data: allRows, error: null };
  } catch (err) {
    return {
      data: [],
      error: { message: formatSearchError(err) },
    };
  }
}
