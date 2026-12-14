import { startTransition, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import type { AdminDashboardSnapshot, AdminStatusFilter } from '@/lib/adminDashboardCache';
import {
  rememberAdminHomeChrome,
  setModuleOngoingJobsSnapshot,
  writeAdminDashboardCache,
} from '@/lib/adminDashboardCache';
import { transformTechnicianData } from '@/lib/adminDashboardTransforms';
import { ensureAdminSupabaseSession } from '@/lib/auth';
import type { LoadFilteredJobsOptions } from '@/lib/adminLoadFilteredJobs';
import { fetchCustomerIdsWithCompletedJobsMap, db, supabase } from '@/lib/supabase';
import {
  buildCustomerAmcIndicatorMaps,
  type CustomerAmcIndicatorRow,
} from '@/lib/customerAmcIndicator';
import { getTodayLocalDate } from '@/lib/adminDashboardDateHelpers';
import type { Job, Technician } from '@/types';

export type LoadFilteredJobsFn = (
  filter: AdminStatusFilter,
  page?: number,
  opts?: LoadFilteredJobsOptions
) => Promise<void>;

export function applyAdminDashboardSnapshot(
  snap: AdminDashboardSnapshot,
  handlers: {
    setJobs: Dispatch<SetStateAction<Job[]>>;
    setTotalCount: Dispatch<SetStateAction<number>>;
    setTotalPages: Dispatch<SetStateAction<number>>;
    setTechnicians: Dispatch<SetStateAction<Technician[]>>;
    setJobCounts: Dispatch<SetStateAction<any>>;
    setJobCountsKnown?: Dispatch<SetStateAction<boolean>>;
    setCustomerAMCStatus?: Dispatch<SetStateAction<Record<string, boolean>>>;
    setCustomerExpiredAmcStatus?: Dispatch<SetStateAction<Record<string, boolean>>>;
    setCustomerPriorServiceStatus?: Dispatch<SetStateAction<Record<string, boolean>>>;
    setAllFollowUpJobs?: Dispatch<SetStateAction<Job[]>>;
    ongoingJobsSnapshotRef: MutableRefObject<Job[]>;
    techniciansRef: MutableRefObject<Technician[]>;
  }
) {
  const jobList = (snap.jobs as Job[]) ?? [];
  handlers.setJobs(jobList);
  handlers.ongoingJobsSnapshotRef.current = jobList;
  setModuleOngoingJobsSnapshot(jobList);
  handlers.setTotalCount(jobList.length);
  handlers.setTotalPages(1);
  const transformed = (snap.technicianRows as any[]).map(transformTechnicianData);
  handlers.techniciansRef.current = transformed;
  handlers.setTechnicians(transformed);
  if (snap.jobCounts) {
    rememberAdminHomeChrome({ jobCounts: snap.jobCounts });
    handlers.setJobCounts(snap.jobCounts);
    handlers.setJobCountsKnown?.(true);
  }
  if (snap.customerAmcStatus) handlers.setCustomerAMCStatus?.(snap.customerAmcStatus);
  if (snap.customerExpiredAmcStatus) {
    handlers.setCustomerExpiredAmcStatus?.(snap.customerExpiredAmcStatus);
  }
  if (snap.customerPriorServiceStatus) {
    handlers.setCustomerPriorServiceStatus?.(snap.customerPriorServiceStatus);
  }
  if (snap.followUpGlowJobs) {
    handlers.setAllFollowUpJobs?.(snap.followUpGlowJobs as Job[]);
  }
}

/** Page past the default 1000-row cap so a later contract is not dropped. */
export async function fetchAmcIndicatorContractRows(): Promise<{
  data: CustomerAmcIndicatorRow[] | null;
  error: { message?: string } | null;
}> {
  const pageSize = 1000;
  const rows: CustomerAmcIndicatorRow[] = [];
  for (let from = 0; from < 8000; from += pageSize) {
    const { data, error } = await supabase
      .from('amc_contracts')
      .select('customer_id, status, end_date')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    const page = (data || []) as CustomerAmcIndicatorRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return { data: rows, error: null };
}

export async function loadAdminDashboardSecondary(handlers: {
  setCustomerAMCStatus: Dispatch<SetStateAction<Record<string, boolean>>>;
  setCustomerExpiredAmcStatus: Dispatch<SetStateAction<Record<string, boolean>>>;
  setCustomerPriorServiceStatus: Dispatch<SetStateAction<Record<string, boolean>>>;
  setTechniciansForReports: Dispatch<SetStateAction<Technician[]>>;
  setAllFollowUpJobs: Dispatch<SetStateAction<Job[]>>;
  loadBrandsAndModels: () => void | Promise<void>;
  markAmcColorsReady?: () => void;
  markPriorServiceReady?: () => void;
  markFollowUpGlowReady?: () => void;
}) {
  try {
    const [techniciansAllResult, amcContractsResult, priorCompletedMap] =
      await Promise.all([
        db.technicians.getList(500, { activeRosterOnly: false }),
        fetchAmcIndicatorContractRows(),
        fetchCustomerIdsWithCompletedJobsMap(),
      ]);

    const amcIndicators = buildCustomerAmcIndicatorMaps(
      amcContractsResult.data,
      getTodayLocalDate()
    );
    if (amcContractsResult.error) {
      console.warn('[AdminDashboard] AMC indicators failed:', amcContractsResult.error);
    } else {
      handlers.setCustomerAMCStatus(amcIndicators.active);
      handlers.setCustomerExpiredAmcStatus(amcIndicators.expired);
      handlers.markAmcColorsReady?.();
    }
    handlers.setCustomerPriorServiceStatus((prev) => ({
      ...prev,
      ...priorCompletedMap,
    }));
    handlers.markPriorServiceReady?.();

    if (techniciansAllResult?.data) {
      handlers.setTechniciansForReports(
        techniciansAllResult.data.map(transformTechnicianData)
      );
    }

    void handlers.loadBrandsAndModels();
    void db.jobs
      .getFollowUpForGlow()
      .then(({ data }) => {
        if (data) {
          handlers.setAllFollowUpJobs(data as Job[]);
          handlers.markFollowUpGlowReady?.();
        }
      })
      .catch(() => undefined);
  } catch (e) {
    console.warn('[AdminDashboard] Secondary load failed:', e);
  }
}

export async function loadAdminDashboardData(
  options: {
    silent?: boolean;
    skipOngoingFetch?: boolean;
    skipTechniciansFetch?: boolean;
    bypassCountsCache?: boolean;
  } | undefined,
  ctx: {
    statusFilter: AdminStatusFilter;
    currentPage: number;
    scheduleAmcJobCreation: () => void;
    scheduleFollowUpPromotion: () => void;
    loadFilteredJobs: LoadFilteredJobsFn;
    loadDashboardSecondary: () => void;
    techniciansRef: MutableRefObject<Technician[]>;
    ongoingJobsSnapshotRef: MutableRefObject<Job[]>;
    setLoading: Dispatch<SetStateAction<boolean>>;
    setJobCounts: Dispatch<SetStateAction<any>>;
    setJobCountsKnown?: Dispatch<SetStateAction<boolean>>;
    setTechnicians: Dispatch<SetStateAction<Technician[]>>;
    setJobs: Dispatch<SetStateAction<Job[]>>;
    setTotalCount: Dispatch<SetStateAction<number>>;
    setTotalPages: Dispatch<SetStateAction<number>>;
  }
) {
  const silent = options?.silent === true;
  const skipOngoingFetch = options?.skipOngoingFetch === true;
  const skipTechniciansFetch = options?.skipTechniciansFetch === true;

  try {
    if (!silent) {
      ctx.setLoading(true);
    }

    if (!silent) {
      const sessionReady = await ensureAdminSupabaseSession();
      if (!sessionReady) {
        console.warn('[AdminDashboard] Skipping load — admin Supabase session not ready yet');
        return;
      }
    }

    ctx.scheduleAmcJobCreation();
    ctx.scheduleFollowUpPromotion();

    const [techniciansResult, jobCountsResult, ongoingResult] = await Promise.all([
      skipTechniciansFetch
        ? Promise.resolve({ data: null as Technician[] | null, error: null })
        : db.technicians.getAllForDashboard(100),
      db.jobs.getCounts(
        options?.bypassCountsCache ? { bypassCache: true } : undefined
      ),
      skipOngoingFetch && ctx.statusFilter === 'ONGOING'
        ? Promise.resolve({ data: null as Job[] | null, error: null })
        : ctx.statusFilter === 'ONGOING'
          ? db.jobs.getOngoing(100)
          : Promise.resolve({ data: null, error: null }),
    ]);

    if (jobCountsResult.data && !jobCountsResult.error) {
      rememberAdminHomeChrome({ jobCounts: jobCountsResult.data });
      const applyCounts = () => {
        ctx.setJobCounts(jobCountsResult.data);
        ctx.setJobCountsKnown?.(true);
      };
      if (silent) startTransition(applyCounts);
      else applyCounts();
    }

    if (techniciansResult.data) {
      const transformedTechnicians = techniciansResult.data.map(transformTechnicianData);
      ctx.techniciansRef.current = transformedTechnicians;
      ctx.setTechnicians(transformedTechnicians);
    } else if (techniciansResult.error) {
      console.error('Failed to load technicians:', techniciansResult.error);
      if (!ctx.techniciansRef.current.length) {
        ctx.techniciansRef.current = [];
        ctx.setTechnicians([]);
      }
    }

    if (!skipOngoingFetch && ctx.statusFilter === 'ONGOING' && ongoingResult) {
      if (ongoingResult.error) {
        console.warn('[admin] kept the ongoing list because the refresh failed', ongoingResult.error);
        const keep = ctx.ongoingJobsSnapshotRef.current;
        if (keep.length) ctx.setJobs(keep);
      } else {
        const list = ongoingResult.data || [];
        const applyList = () => {
          ctx.setJobs(list);
          ctx.setTotalCount(list.length);
          ctx.setTotalPages(1);
        };
        ctx.ongoingJobsSnapshotRef.current = list;
        setModuleOngoingJobsSnapshot(list);
        if (silent) startTransition(applyList);
        else applyList();
      }
    } else if (!skipOngoingFetch && ctx.statusFilter !== 'ONGOING') {
      await ctx.loadFilteredJobs(ctx.statusFilter, ctx.currentPage, { silent: true });
    }

    const jobsForCache =
      skipOngoingFetch && ctx.statusFilter === 'ONGOING'
        ? undefined
        : ctx.statusFilter === 'ONGOING'
          ? ongoingResult?.data ?? []
          : undefined;

    if (jobsForCache && techniciansResult.data) {
      writeAdminDashboardCache({
        savedAt: Date.now(),
        jobs: jobsForCache,
        technicianRows: techniciansResult.data,
        jobCounts: jobCountsResult.data ?? {
          ongoing: 0,
          followup: 0,
          denied: 0,
          completed: 0,
        },
      });
    }

    ctx.loadDashboardSecondary();
  } catch (error) {
    if (!silent) {
      toast.error(
        `Failed to load dashboard data: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  } finally {
    if (!silent) {
      ctx.setLoading(false);
    }
  }
}
