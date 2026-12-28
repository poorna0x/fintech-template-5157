import React, { useState, useEffect } from 'react';
import { NumberFlowGroup } from '@number-flow/react';
import { FlipNumber } from '@/components/admin/FlipNumber';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { DatePicker } from '@/components/ui/date-picker';
import { db } from '@/lib/supabase';
import { toast } from 'sonner';
import { DollarSign, QrCode, TrendingUp, User, Calendar, Filter } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  isJobCompletedInRange,
  resolveJobBillingAmount,
  resolveJobBillingTechnicianId,
  resolveJobPaymentBreakdown,
} from '@/lib/jobAnalytics';
import { getLeadSourceFromJob, normalizeLeadType } from '@/lib/adminUtils';
import { isZeroCommissionCompletedJob } from '@/lib/adminCompletedJobProfit';

interface QRCodeBilling {
  qrCodeName: string;
  totalAmount: number;
  jobCount: number;
  jobs: Array<{
    jobNumber: string;
    amount: number;
    customer: {
      id: string;
      customer_id: string;
      full_name: string;
    };
  }>;
}

interface TechnicianBilling {
  technicianId: string;
  technicianName: string;
  employeeId: string;
  totalBilling: number;
  cashAmount: number;
  qrAmount: number;
  otherAmount: number;
  jobCount: number;
}

interface LeadTypeBilling {
  leadType: string;
  totalAmount: number;
  jobCount: number;
}

type DateFilter = 'today' | 'thismonth' | 'previousmonth' | 'custommonth' | 'last30days' | 'year' | 'all' | 'range';

// Helper function to get today's date in local timezone (YYYY-MM-DD format)
const getTodayLocalDate = () => {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// Helper function to format currency with commas and without .00 when it's zero
const formatCurrency = (amount: number): string => {
  const formatted = amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return formatted.endsWith('.00') ? formatted.slice(0, -3) : formatted;
};

const BillingStats = () => {
  const [dateFilter, setDateFilter] = useState<DateFilter>('today');
  const [selectedDate, setSelectedDate] = useState(() => getTodayLocalDate());
  const [startDate, setStartDate] = useState(() => getTodayLocalDate());
  const [endDate, setEndDate] = useState(() => getTodayLocalDate());
  const [customMonthValue, setCustomMonthValue] = useState<string>(''); // YYYY-MM for Custom month
  const [qrCodeBilling, setQrCodeBilling] = useState<QRCodeBilling[]>([]);
  const [technicianBilling, setTechnicianBilling] = useState<TechnicianBilling[]>([]);
  const [leadTypeBilling, setLeadTypeBilling] = useState<LeadTypeBilling[]>([]);
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<{
    revenue: number;
    leadCost: number;
    sparePartsCost: number;
    commission10: number;
    profit: number;
    completedJobs: number;
  }>({ revenue: 0, leadCost: 0, sparePartsCost: 0, commission10: 0, profit: 0, completedJobs: 0 });

  useEffect(() => {
    loadBillingStats();
  }, [dateFilter, selectedDate, startDate, endDate, customMonthValue]);

  const getDateRange = (): { startDate: Date; endDate: Date } => {
    let end = new Date();
    end.setHours(23, 59, 59, 999);
    
    let start = new Date();
    
    switch (dateFilter) {
      case 'today':
        start = new Date(selectedDate);
        start.setHours(0, 0, 0, 0);
        end.setTime(start.getTime());
        end.setHours(23, 59, 59, 999);
        break;
      case 'thismonth':
        start = new Date(end.getFullYear(), end.getMonth(), 1);
        start.setHours(0, 0, 0, 0);
        end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
        end.setHours(23, 59, 59, 999);
        break;
      case 'previousmonth':
        start = new Date(end.getFullYear(), end.getMonth() - 1, 1);
        start.setHours(0, 0, 0, 0);
        end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
        end.setHours(23, 59, 59, 999);
        break;
      case 'custommonth':
        if (customMonthValue) {
          const [y, m] = customMonthValue.split('-').map(Number);
          if (y && m) {
            start = new Date(y, m - 1, 1);
            start.setHours(0, 0, 0, 0);
            end = new Date(y, m, 0);
            end.setHours(23, 59, 59, 999);
          }
        } else {
          start = new Date(end.getFullYear(), end.getMonth(), 1);
          start.setHours(0, 0, 0, 0);
          end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
          end.setHours(23, 59, 59, 999);
        }
        break;
      case 'last30days':
        start.setDate(start.getDate() - 30);
        start.setHours(0, 0, 0, 0);
        break;
      case 'year':
        start = new Date(end.getFullYear(), 0, 1);
        start.setHours(0, 0, 0, 0);
        break;
      case 'range':
        start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        break;
      case 'all':
        start = new Date(2020, 0, 1); // Start from a very early date
        start.setHours(0, 0, 0, 0);
        break;
    }
    
    return { startDate: start, endDate: end };
  };

  const loadBillingStats = async () => {
    try {
      setLoading(true);
      
      const { startDate, endDate } = getDateRange();

      const { data, error } = await db.jobs.getCompletedJobsForBillingInRange(startDate, endDate);
      
      if (error) {
        console.error('Error loading billing:', error);
        toast.error('Failed to load billing stats');
        return;
      }

      const jobs = (data || []).filter((job: any) =>
        isJobCompletedInRange(job, startDate, endDate)
      );

      // Names for completer when completed_by ≠ assigned (team jobs).
      const { data: techRows } = await db.technicians.getList(500, { activeRosterOnly: false });
      const techById = new Map<string, { full_name?: string; fullName?: string; employee_id?: string; employeeId?: string }>();
      (techRows || []).forEach((t: any) => {
        if (t?.id) techById.set(String(t.id), t);
      });
      
      // Group by technician (completer, else assignee — not every team member)
      const techTotals: Record<string, TechnicianBilling> = {};
      const qrTotals: Record<string, QRCodeBilling> = {};
      const leadTotals: Record<string, LeadTypeBilling> = {};
      
      jobs.forEach((job: any) => {
        const techId = resolveJobBillingTechnicianId(job);
        const paymentMethod = job.payment_method || 'OTHER';
        const { total: amount, cash: cashAmount, qr: qrAmount, other: otherAmount } =
          resolveJobPaymentBreakdown(job);

        // Technician billing
        if (techId) {
          if (!techTotals[techId]) {
            const fromList = techById.get(techId);
            const fromEmbed =
              job.assigned_technician_id === techId || job.technician?.id === techId
                ? job.technician
                : null;
            techTotals[techId] = {
              technicianId: techId,
              technicianName:
                fromList?.full_name ||
                fromList?.fullName ||
                fromEmbed?.full_name ||
                'Unknown',
              employeeId:
                fromList?.employee_id ||
                fromList?.employeeId ||
                fromEmbed?.employee_id ||
                '',
              totalBilling: 0,
              cashAmount: 0,
              qrAmount: 0,
              otherAmount: 0,
              jobCount: 0
            };
          }
          
          techTotals[techId].totalBilling += amount;
          techTotals[techId].jobCount += 1;
          techTotals[techId].cashAmount += cashAmount;
          techTotals[techId].qrAmount += qrAmount;
          techTotals[techId].otherAmount += otherAmount;
        }
        
        // QR Code billing
        try {
          const requirements = typeof job.requirements === 'string' 
            ? JSON.parse(job.requirements) 
            : job.requirements || [];
          
          const qrPhotos = requirements.find((r: any) => r?.qr_photos);
          const qrCodeName = qrPhotos?.qr_photos?.selected_qr_code_name;
          
          // Only add to QR totals if QR code name exists (for PARTIAL, add only online amount to QR)
          if (qrCodeName) {
            if (!qrTotals[qrCodeName]) {
              qrTotals[qrCodeName] = {
                qrCodeName,
                totalAmount: 0,
                jobCount: 0,
                jobs: []
              };
            }
            const amountForQr = paymentMethod === 'PARTIAL' ? qrAmount : amount;
            qrTotals[qrCodeName].totalAmount += amountForQr;
            qrTotals[qrCodeName].jobCount += 1;
            qrTotals[qrCodeName].jobs.push({
              jobNumber: job.job_number,
              amount: amountForQr,
              customer: job.customer
            });
          }
          
          // Lead Type billing — same canonical labels as Analytics (merge casing variants).
          const leadSource =
            normalizeLeadType(getLeadSourceFromJob(job)) || 'Direct call';
          
          if (!leadTotals[leadSource]) {
            leadTotals[leadSource] = {
              leadType: leadSource,
              totalAmount: 0,
              jobCount: 0
            };
          }
          
          leadTotals[leadSource].totalAmount += amount;
          leadTotals[leadSource].jobCount += 1;
        } catch (e) {
          // Skip jobs with invalid requirements
        }
      });
      
      setTechnicianBilling(Object.values(techTotals));
      setQrCodeBilling(Object.values(qrTotals));
      setLeadTypeBilling(Object.values(leadTotals));

      // Summary: revenue - (commission + spare parts + lead cost) = profit
      const revenue = jobs.reduce(
        (sum: number, j: any) => sum + resolveJobBillingAmount(j.payment_amount, j.actual_cost),
        0
      );
      const leadCost = jobs.reduce((sum: number, j: any) => sum + (Number(j.lead_cost) || 0), 0);
      const sparePartsCost = jobs.reduce((sum: number, j: any) => sum + (Number(j.parts_cost_total) || 0), 0);
      const commission10 = jobs.reduce((sum: number, j: any) => {
        if (isZeroCommissionCompletedJob(j, (techRows || []) as any[], [])) return sum;
        const amt = resolveJobBillingAmount(j.payment_amount, j.actual_cost);
        return sum + amt * 0.1;
      }, 0);
      const profit = revenue - commission10 - sparePartsCost - leadCost;
      setSummary({ revenue, leadCost, sparePartsCost, commission10, profit, completedJobs: jobs.length });
    } catch (error: any) {
      console.error('Error loading billing stats:', error);
      toast.error('Failed to load billing stats: ' + error.message);
    } finally {
      setLoading(false);
    }
  };


  const totalBilling = summary.revenue;
  const totalCash = technicianBilling.reduce((sum, item) => sum + item.cashAmount, 0);
  const totalQR = qrCodeBilling.reduce((sum, item) => sum + item.totalAmount, 0);
  const totalJobs = summary.completedJobs;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900 mx-auto mb-3"></div>
          <p className="text-gray-600">Loading billing stats...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 mb-2">Billing Statistics</h2>
          <p className="text-gray-600">View billing breakdown by technician and QR code</p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-gray-500" />
            <Select value={dateFilter} onValueChange={(value: DateFilter) => setDateFilter(value)}>
              <SelectTrigger className="w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="thismonth">This Month</SelectItem>
                <SelectItem value="previousmonth">Previous Month</SelectItem>
                <SelectItem value="custommonth">Custom month</SelectItem>
                <SelectItem value="last30days">Last 30 Days</SelectItem>
                <SelectItem value="year">This Year</SelectItem>
                <SelectItem value="range">Date Range</SelectItem>
                <SelectItem value="all">All Time</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {dateFilter === 'today' && (
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-gray-500" />
              <DatePicker
                value={selectedDate}
                onChange={(v) => v && setSelectedDate(v)}
                placeholder="Pick date"
                className="w-auto min-w-[140px]"
              />
            </div>
          )}
          {dateFilter === 'range' && (
            <div className="flex items-center gap-2 flex-wrap">
              <Calendar className="w-4 h-4 text-gray-500" />
              <div className="flex items-center gap-2">
                <DatePicker
                  value={startDate}
                  onChange={(v) => v && setStartDate(v)}
                  placeholder="Start date"
                  className="w-auto min-w-[140px]"
                />
                <span className="text-gray-500">to</span>
                <DatePicker
                  value={endDate}
                  onChange={(v) => v && setEndDate(v)}
                  placeholder="End date"
                  className="w-auto min-w-[140px]"
                />
              </div>
            </div>
          )}
          {dateFilter === 'custommonth' && (
            <Input
              type="month"
              value={customMonthValue}
              onChange={(e) => setCustomMonthValue(e.target.value)}
              className="w-[160px]"
              max={new Date().toISOString().slice(0, 7)}
            />
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <NumberFlowGroup>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <DollarSign className="w-4 h-4" />
              Total Billing
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-purple-600">
              <FlipNumber value={totalBilling} currency fractionDigits={0} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-green-600" />
              Total Cash
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600">
              <FlipNumber value={totalCash} currency fractionDigits={0} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <QrCode className="w-4 h-4" />
              Total QR Payments
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600">
              <FlipNumber value={totalQR} currency fractionDigits={0} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <TrendingUp className="w-4 h-4" />
              Total Jobs
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-gray-900">
              <FlipNumber value={totalJobs} />
            </div>
          </CardContent>
        </Card>
      </div>
      </NumberFlowGroup>


      {/* Technician Billing */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="w-5 h-5" />
            Billing by Technician
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Technician</TableHead>
                  <TableHead className="text-right">Total Billing</TableHead>
                  <TableHead className="text-right">Cash</TableHead>
                  <TableHead className="text-right">QR/UPI/Card</TableHead>
                  <TableHead className="text-right">Jobs</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {technicianBilling.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-gray-500 py-8">
                      No billing data found for {
                        dateFilter === 'today' 
                          ? new Date(selectedDate).toLocaleDateString()
                          : dateFilter === 'thismonth'
                          ? 'this month'
                          : dateFilter === 'last30days'
                          ? 'the last 30 days'
                          : dateFilter === 'year'
                          ? `year ${new Date().getFullYear()}`
                          : dateFilter === 'range'
                          ? `${new Date(startDate).toLocaleDateString()} to ${new Date(endDate).toLocaleDateString()}`
                          : 'all time'
                      }
                    </TableCell>
                  </TableRow>
                ) : (
                  technicianBilling
                    .sort((a, b) => b.totalBilling - a.totalBilling)
                    .map((item) => (
                      <TableRow key={item.technicianId}>
                        <TableCell className="font-medium">{item.technicianName}</TableCell>
                        <TableCell className="text-right font-semibold">
                          ₹ {formatCurrency(item.totalBilling)}
                        </TableCell>
                        <TableCell className="text-right text-green-600">
                          ₹ {formatCurrency(item.cashAmount)}
                        </TableCell>
                        <TableCell className="text-right text-blue-600">
                          ₹ {formatCurrency(item.qrAmount)}
                        </TableCell>
                        <TableCell className="text-right">{item.jobCount}</TableCell>
                      </TableRow>
                    ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* QR Code Billing */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <QrCode className="w-5 h-5" />
            Billing by QR Code
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>QR Code Name</TableHead>
                  <TableHead className="text-right">Total Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {qrCodeBilling.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={2} className="text-center text-gray-500 py-8">
                      No QR code billing data found for {
                        dateFilter === 'today' 
                          ? new Date(selectedDate).toLocaleDateString()
                          : dateFilter === 'thismonth'
                          ? 'this month'
                          : dateFilter === 'last30days'
                          ? 'the last 30 days'
                          : dateFilter === 'year'
                          ? `year ${new Date().getFullYear()}`
                          : dateFilter === 'range'
                          ? `${new Date(startDate).toLocaleDateString()} to ${new Date(endDate).toLocaleDateString()}`
                          : 'all time'
                      }
                    </TableCell>
                  </TableRow>
                ) : (
                  qrCodeBilling
                    .sort((a, b) => b.totalAmount - a.totalAmount)
                    .map((item, index) => (
                      <TableRow key={item.qrCodeName || index}>
                        <TableCell className="font-medium">
                          {item.qrCodeName}
                        </TableCell>
                        <TableCell className="text-right font-semibold">
                          ₹ {formatCurrency(item.totalAmount)}
                        </TableCell>
                      </TableRow>
                    ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Lead Type Billing */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="w-5 h-5" />
            Billing by Lead Type
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Lead Type</TableHead>
                  <TableHead className="text-right">Total Amount</TableHead>
                  <TableHead className="text-right">Jobs</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leadTypeBilling.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={3} className="text-center text-gray-500 py-8">
                      No lead type billing data found for {
                        dateFilter === 'today' 
                          ? new Date(selectedDate).toLocaleDateString()
                          : dateFilter === 'thismonth'
                          ? 'this month'
                          : dateFilter === 'last30days'
                          ? 'the last 30 days'
                          : dateFilter === 'year'
                          ? `year ${new Date().getFullYear()}`
                          : dateFilter === 'range'
                          ? `${new Date(startDate).toLocaleDateString()} to ${new Date(endDate).toLocaleDateString()}`
                          : 'all time'
                      }
                    </TableCell>
                  </TableRow>
                ) : (
                  leadTypeBilling
                    .sort((a, b) => b.totalAmount - a.totalAmount)
                    .map((item, index) => (
                      <TableRow key={item.leadType || index}>
                        <TableCell className="font-medium">
                          {item.leadType}
                        </TableCell>
                        <TableCell className="text-right font-semibold">
                          ₹ {formatCurrency(item.totalAmount)}
                        </TableCell>
                        <TableCell className="text-right">{item.jobCount}</TableCell>
                      </TableRow>
                    ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default BillingStats;

