import React, { useEffect, useRef, useState } from 'react';
import { NumberFlowGroup } from '@number-flow/react';
import { FlipNumber } from '@/components/admin/FlipNumber';
import { Card } from '@/components/ui/card';
import { Wrench, CalendarPlus, XCircle, CheckCircle } from 'lucide-react';
import { Job } from '@/types';
import { useFollowUpGlowEnabled } from '@/hooks/useFollowUpGlowEnabled';
import {
  markAdminHomeCountFlipPlayed,
  shouldPlayAdminHomeCountFlip,
} from '@/lib/adminHomeCountFlip';

const ZERO_COUNTS = {
  ongoing: 0,
  followup: 0,
  denied: 0,
  completed: 0,
};

interface StatsCardsProps {
  statusFilter: string;
  onFilterChange: (filter: string) => void;
  jobCounts: {
    ongoing: number;
    followup: number;
    denied: number;
    completed: number;
  };
  pendingJobs: Job[];
  inProgressJobs: Job[];
  allJobs?: Job[]; // All jobs to check for follow-up dates
  countsKnown?: boolean;
  countFlipKey?: number;
}

export const StatsCards: React.FC<StatsCardsProps> = ({
  statusFilter,
  onFilterChange,
  jobCounts,
  pendingJobs,
  inProgressJobs,
  allJobs = [],
  countsKnown = true,
  countFlipKey = 0,
}) => {
  const playIntro = shouldPlayAdminHomeCountFlip();
  const [shownCounts, setShownCounts] = useState(() =>
    playIntro || !countsKnown ? ZERO_COUNTS : jobCounts
  );
  const [countsAnimated, setCountsAnimated] = useState(!playIntro);
  const introPendingRef = useRef(playIntro);
  const jobCountsRef = useRef(jobCounts);
  jobCountsRef.current = jobCounts;

  useEffect(() => {
    const shouldIntro = shouldPlayAdminHomeCountFlip();
    if (!shouldIntro) {
      introPendingRef.current = false;
      setCountsAnimated(true);
      if (countsKnown) setShownCounts(jobCountsRef.current);
      return;
    }

    introPendingRef.current = true;
    setCountsAnimated(false);
    setShownCounts(ZERO_COUNTS);
    if (!countsKnown) return;

    const snapTimer = window.setTimeout(() => {
      setCountsAnimated(true);
    }, 80);
    const playTimer = window.setTimeout(() => {
      introPendingRef.current = false;
      setShownCounts(jobCountsRef.current);
      markAdminHomeCountFlipPlayed();
    }, 140);

    return () => {
      window.clearTimeout(snapTimer);
      window.clearTimeout(playTimer);
    };
  }, [countsKnown, countFlipKey]);

  useEffect(() => {
    if (!countsKnown || introPendingRef.current) return;
    setShownCounts(jobCounts);
  }, [countsKnown, jobCounts]);

  const countText = (shown: number) => (
    <FlipNumber
      value={shown}
      ready={countsKnown}
      introFromZero={false}
      animated={countsAnimated}
    />
  );
  const followUpGlowEnabled = useFollowUpGlowEnabled();

  // Helper: format date as local YYYY-MM-DD (avoid UTC/toISOString mismatch)
  const toLocalDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Check for follow-ups scheduled for today or tomorrow
  const getFollowUpGlowClass = () => {
    if (!allJobs || allJobs.length === 0) return '';
    
    const now = new Date();
    const todayStr = toLocalDateStr(now);
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = toLocalDateStr(tomorrow);
    
    const followUpJobs = allJobs.filter(job => {
      if (!['FOLLOW_UP', 'RESCHEDULED'].includes(job.status)) return false;
      const followUpDate = job.followUpDate || (job as any).follow_up_date;
      if (!followUpDate) return false;
      let dateStr: string;
      if (followUpDate.includes('T')) {
        const date = new Date(followUpDate);
        dateStr = toLocalDateStr(date);
      } else {
        dateStr = followUpDate.split('T')[0].trim();
      }
      return dateStr === todayStr || dateStr === tomorrowStr;
    });
    
    if (followUpJobs.length === 0) return '';
    
    // Check if any are for today
    const todayFollowUps = followUpJobs.filter(job => {
      const followUpDate = job.followUpDate || (job as any).follow_up_date;
      if (!followUpDate) return false;
      let dateStr: string;
      if (followUpDate.includes('T')) {
        const date = new Date(followUpDate);
        dateStr = toLocalDateStr(date);
      } else {
        dateStr = followUpDate.split('T')[0].trim();
      }
      return dateStr === todayStr;
    });
    
    // If there are follow-ups for today, use red glow
    if (todayFollowUps.length > 0) {
      return 'ring-4 ring-red-400 ring-opacity-75 shadow-lg shadow-red-200';
    }
    
    // If there are follow-ups for tomorrow, use yellow glow
    return 'ring-4 ring-yellow-400 ring-opacity-75 shadow-lg shadow-yellow-200';
  };
  
  const followUpGlowClass = followUpGlowEnabled ? getFollowUpGlowClass() : '';
  return (
    <NumberFlowGroup>
      <div className="grid grid-cols-2 gap-3 mb-6 sm:grid-cols-4 sm:gap-6">
      <Card 
        className={`border-2 p-3 sm:p-6 cursor-pointer transition-all hover:shadow-md select-none touch-manipulation [-webkit-tap-highlight-color:transparent] ${
          statusFilter === 'ONGOING' 
            ? 'bg-blue-50 border-blue-500 shadow-md' 
            : 'bg-white border-gray-200 hover:border-gray-300'
        }`}
        role="button"
        tabIndex={0}
        onClick={() => onFilterChange('ONGOING')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFilterChange('ONGOING');
          }
        }}
      >
        <div className="flex items-center justify-between mb-2">
          <Wrench className={`h-5 w-5 sm:h-4 sm:w-4 ${statusFilter === 'ONGOING' ? 'text-blue-600' : 'text-blue-600'}`} />
          <div className="text-right">
            <div className={`text-lg font-bold sm:text-2xl ${statusFilter === 'ONGOING' ? 'text-blue-900' : 'text-gray-900'}`}>
              {countText(shownCounts.ongoing)}
            </div>
            <p className="text-xs text-gray-500">Ongoing</p>
          </div>
        </div>
        <p className="text-xs text-gray-500">
            {countsKnown
              ? `${pendingJobs.length} pending, ${inProgressJobs.length} in progress`
              : '\u00a0'}
          </p>
      </Card>

      <Card 
        className={`border-2 p-3 sm:p-6 cursor-pointer transition-all hover:shadow-md select-none touch-manipulation [-webkit-tap-highlight-color:transparent] ${followUpGlowClass} ${
          statusFilter === 'RESCHEDULED' 
            ? 'bg-indigo-50 border-indigo-500 shadow-md' 
            : 'bg-white border-gray-200 hover:border-gray-300'
        }`}
        role="button"
        tabIndex={0}
        onClick={() => onFilterChange('RESCHEDULED')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFilterChange('RESCHEDULED');
          }
        }}
      >
        <div className="flex items-center justify-between mb-2">
          <CalendarPlus className={`h-5 w-5 sm:h-4 sm:w-4 ${statusFilter === 'RESCHEDULED' ? 'text-indigo-600' : 'text-indigo-600'}`} />
          <div className="text-right">
            <div className={`text-lg font-bold sm:text-2xl ${statusFilter === 'RESCHEDULED' ? 'text-indigo-900' : 'text-gray-900'}`}>
              {countText(shownCounts.followup)}
            </div>
            <p className="text-xs text-gray-500">Followup</p>
          </div>
        </div>
        <p className="text-xs text-gray-500">
            Jobs requiring follow-up
          </p>
      </Card>

      <Card 
        className={`border-2 p-3 sm:p-6 cursor-pointer transition-all hover:shadow-md select-none touch-manipulation [-webkit-tap-highlight-color:transparent] ${
          statusFilter === 'CANCELLED' 
            ? 'bg-red-50 border-red-500 shadow-md' 
            : 'bg-white border-gray-200 hover:border-gray-300'
        }`}
        role="button"
        tabIndex={0}
        onClick={() => onFilterChange('CANCELLED')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFilterChange('CANCELLED');
          }
        }}
      >
        <div className="flex items-center justify-between mb-2">
          <XCircle className={`h-5 w-5 sm:h-4 sm:w-4 ${statusFilter === 'CANCELLED' ? 'text-red-600' : 'text-red-600'}`} />
          <div className="text-right">
            <div className={`text-lg font-bold sm:text-2xl ${statusFilter === 'CANCELLED' ? 'text-red-900' : 'text-gray-900'}`}>
              {countText(shownCounts.denied)}
            </div>
            <p className="text-xs text-gray-500">Denied</p>
          </div>
        </div>
        <p className="text-xs text-gray-500">
            Cancelled or denied jobs
          </p>
      </Card>

      <Card 
        className={`border-2 p-3 sm:p-6 cursor-pointer transition-all hover:shadow-md select-none touch-manipulation [-webkit-tap-highlight-color:transparent] ${
          statusFilter === 'COMPLETED' 
            ? 'bg-green-50 border-green-500 shadow-md' 
            : 'bg-white border-gray-200 hover:border-gray-300'
        }`}
        role="button"
        tabIndex={0}
        onClick={() => onFilterChange('COMPLETED')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onFilterChange('COMPLETED');
          }
        }}
      >
        <div className="flex items-center justify-between mb-2">
          <CheckCircle className={`h-5 w-5 sm:h-4 sm:w-4 ${statusFilter === 'COMPLETED' ? 'text-green-600' : 'text-green-600'}`} />
          <div className="text-right">
            <div className={`text-lg font-bold sm:text-2xl ${statusFilter === 'COMPLETED' ? 'text-green-900' : 'text-gray-900'}`}>
              {countText(shownCounts.completed)}
            </div>
            <p className="text-xs text-gray-500">Completed</p>
          </div>
        </div>
        <p className="text-xs text-gray-500">
            Successfully completed jobs
          </p>
      </Card>
      </div>
    </NumberFlowGroup>
  );
};

