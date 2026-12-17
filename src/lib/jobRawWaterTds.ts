/** Raw water TDS in ppm (not tax TDS). */

export function parsePositiveTdsPpm(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

/** Value to persist on a job at complete time. Softener visits store null. */
export function rawWaterTdsForJobComplete(isSoftener: boolean, input: string): number | null {
  if (isSoftener) return null;
  const n = parseInt(String(input || '').trim(), 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

export function isSoftenerJobVisit(job: {
  service_type?: unknown;
  serviceType?: unknown;
  service_sub_type?: unknown;
  serviceSubType?: unknown;
} | null | undefined): boolean {
  if (!job) return false;
  const serviceType = String(job.service_type || job.serviceType || '').toUpperCase();
  const serviceSubType = String(job.service_sub_type || job.serviceSubType || '').toUpperCase();
  return (
    serviceType === 'SOFTENER' ||
    serviceType.includes('SOFTENER') ||
    serviceSubType.includes('SOFTENER') ||
    serviceSubType.includes('SOFTNER')
  );
}

function visitTdsFieldWasStored(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * TDS saved on this visit only. customers.raw_water_tds is the latest reading
 * and changes on the next completion, so it must not be shown on older jobs.
 * Softener visits and jobs with no stored reading show nothing.
 */
export function jobVisitRawWaterTdsPpm(job: {
  raw_water_tds?: unknown;
  rawWaterTds?: unknown;
  service_type?: unknown;
  serviceType?: unknown;
  service_sub_type?: unknown;
  serviceSubType?: unknown;
  customer?: { raw_water_tds?: unknown; rawWaterTds?: unknown } | null;
} | null | undefined): number | null {
  if (!job || isSoftenerJobVisit(job)) return null;
  const own = job.raw_water_tds !== undefined && job.raw_water_tds !== null ? job.raw_water_tds : job.rawWaterTds;
  if (!visitTdsFieldWasStored(own)) return null;
  return parsePositiveTdsPpm(own);
}

/** Prefill for completed-job edit. Only the number stored on this job. */
export function rawWaterTdsEditInput(job: {
  raw_water_tds?: unknown;
  rawWaterTds?: unknown;
  service_type?: unknown;
  serviceType?: unknown;
  service_sub_type?: unknown;
  serviceSubType?: unknown;
  customer?: { raw_water_tds?: unknown; rawWaterTds?: unknown } | null;
} | null | undefined): string {
  if (!job || isSoftenerJobVisit(job)) return '';
  const own = job.raw_water_tds !== undefined && job.raw_water_tds !== null ? job.raw_water_tds : job.rawWaterTds;
  if (!visitTdsFieldWasStored(own)) return '';
  const n = parseInt(String(own).trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return '';
  return String(n);
}
