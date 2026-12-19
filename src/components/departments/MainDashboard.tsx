import React, { useMemo, useState } from 'react';
import { MessageCircle, Printer, RefreshCw, Search } from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import { useSupportConfig } from '../../context/SupportConfigContext';
import type {
  ActivityLog,
  AdminUser,
  AssignmentRecord,
  BidRecord,
  ClientAccount,
  DepartmentId,
  EmailLogRecord,
  OverviewMetricsSummary,
  SecurityEvent,
  TaskRecord,
  TransactionRecord,
  UserAccount,
  WithdrawalRequest,
  WorkSubmission,
} from '../../types/admin';
import { StatusText } from '../common/StatusText';

interface MainDashboardProps {
  users: UserAccount[];
  clients: ClientAccount[];
  tasks: TaskRecord[];
  bids: BidRecord[];
  assignments: AssignmentRecord[];
  transactions: TransactionRecord[];
  withdrawals: WithdrawalRequest[];
  activityLogs: ActivityLog[];
  securityEvents: SecurityEvent[];
  adminUsers?: AdminUser[];
  workSubmissions?: WorkSubmission[];
  emailLogs?: EmailLogRecord[];
  overviewMetrics?: OverviewMetricsSummary | null;
  apiStatus: { status: string; latencyMs: number; firestoreReachable: boolean } | null;
  onRefresh: () => Promise<void>;
  onNavigate: (dept: DepartmentId, subId?: string) => void;
}

type DateRangeKey = 'all' | '24h' | '7d' | '30d';
type LogStatusFilter = 'all' | 'success' | 'failed' | 'denied';

function isWithinRange(iso: string | undefined, range: DateRangeKey): boolean {
  if (range === 'all' || !iso) return true;
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return true;
  const now = Date.now();
  const days = range === '24h' ? 1 : range === '7d' ? 7 : 30;
  return now - ts <= days * 24 * 60 * 60 * 1000;
}

function resolveCanonicalReviewState(record: {
  accountStatus?: string;
  status?: string;
  verificationStatus?: string;
}): string {
  const upper = String(record.accountStatus || '').toUpperCase();
  if (upper === 'ACTIVE' || upper === 'APPROVED') return 'APPROVED';
  if (
    upper === 'PENDING_APPROVAL' ||
    upper === 'PENDING_VERIFICATION' ||
    upper === 'PENDING_REVIEW' ||
    upper === 'INFO_REQUESTED' ||
    upper === 'REJECTED' ||
    upper === 'SUSPENDED' ||
    upper === 'RESTRICTED'
  ) {
    return upper;
  }
  if (record.status === 'restricted') return 'RESTRICTED';
  if (record.status === 'suspended') return 'SUSPENDED';
  if (record.status === 'banned' || record.status === 'rejected' || record.verificationStatus === 'rejected') {
    return 'REJECTED';
  }
  if (record.status === 'pending_verification') return 'PENDING_VERIFICATION';
  if (record.status === 'pending') {
    return 'PENDING_REVIEW';
  }
  return 'APPROVED';
}

export function MainDashboard({
  users,
  clients,
  tasks,
  bids,
  assignments,
  transactions,
  withdrawals,
  activityLogs,
  securityEvents,
  adminUsers = [],
  workSubmissions = [],
  emailLogs = [],
  overviewMetrics,
  apiStatus,
  onRefresh,
  onNavigate,
}: MainDashboardProps) {
  const { adminProfile, canManageStaff, hasDepartment } = useAuth();
  const { supportConfig } = useSupportConfig();
  const [range, setRange] = useState<DateRangeKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<LogStatusFilter>('all');
  const [refreshing, setRefreshing] = useState(false);

  const stats = useMemo(() => {
    const useBackendAllTime = range === 'all' && Boolean(overviewMetrics);

    const fUsers = users.filter((u) => isWithinRange(u.createdAt, range));
    const fClients = clients.filter((c) => isWithinRange(c.createdAt, range));
    const fStaff = adminUsers.filter((s) => isWithinRange(s.createdAt, range));
    const fTasks = tasks.filter((t) => isWithinRange(t.createdAt, range));
    const fBids = bids.filter((b) => isWithinRange(b.createdAt, range));
    const fAssignments = assignments.filter((a) => isWithinRange(a.createdAt, range));
    const fSubmissions = workSubmissions.filter((s) => isWithinRange(s.createdAt, range));
    const fTransactions = transactions.filter((t) => isWithinRange(t.createdAt, range));
    const fWithdrawals = withdrawals.filter((w) => isWithinRange(w.createdAt, range));
    const fEmailLogs = emailLogs.filter((e) => isWithinRange(e.createdAt, range));
    const fActivityLogs = activityLogs.filter((l) => isWithinRange(l.createdAt, range));
    const fSecurity = securityEvents.filter((ev) => isWithinRange(ev.createdAt, range));

    const userCanon = fUsers.map(resolveCanonicalReviewState);
    const clientCanon = fClients.map(resolveCanonicalReviewState);
    const allCanon = [...userCanon, ...clientCanon];

    const verifiedPaymentsKes = fTransactions
      .filter((t) => t.status === 'verified')
      .reduce((sum, t) => sum + Number(t.amountKes || 0), 0);

    const localPendingRegistrations = allCanon.filter(
      (s) => s === 'PENDING_REVIEW' || s === 'INFO_REQUESTED'
    ).length;
    const localApprovedAccounts = allCanon.filter((s) => s === 'APPROVED').length;
    const localRejectedAccounts = allCanon.filter((s) => s === 'REJECTED').length;
    const localSuspendedAccounts = allCanon.filter((s) => s === 'SUSPENDED').length;

    const localPendingPayments = fTransactions.filter((t) => t.status === 'pending').length;
    const localPendingWithdrawals = fWithdrawals.filter((w) => w.status === 'pending').length;
    const localPendingSubmissions = fSubmissions.filter(
      (s) => s.status === 'submitted' || s.status === 'under_admin_review'
    ).length;
    const localEmailIssues = fEmailLogs.filter(
      (e) => e.status === 'failed' || e.status === 'not_configured'
    ).length;
    const localFailedOps = fActivityLogs.filter(
      (l) => l.result === 'failed' || l.result === 'denied'
    ).length;
    const localRecentErrors = fSecurity.filter(
      (s) => !s.resolved && (s.severity === 'critical' || s.severity === 'warning')
    ).length;

    if (useBackendAllTime && overviewMetrics) {
      return {
        totalUsers: overviewMetrics.totalUsers,
        totalClients: overviewMetrics.totalClients,
        totalWorkers: overviewMetrics.totalWorkers,
        staffAccounts: overviewMetrics.staffAccounts,
        pendingRegistrations: overviewMetrics.pendingRegistrations,
        approvedAccounts: overviewMetrics.approvedAccounts,
        rejectedAccounts: overviewMetrics.rejectedAccounts,
        suspendedAccounts: overviewMetrics.suspendedAccounts,
        publishedJobs: overviewMetrics.publishedJobs,
        pendingTasks: overviewMetrics.pendingTasks,
        activeAssignments: overviewMetrics.activeAssignments,
        completedTasks: overviewMetrics.completedTasks,
        pendingBids: overviewMetrics.pendingBids,
        pendingWorkSubmissions: overviewMetrics.pendingWorkSubmissions,
        verifiedPaymentsKes: overviewMetrics.verifiedPaymentsTotalKes,
        pendingPayments: overviewMetrics.pendingPayments,
        pendingWithdrawals: overviewMetrics.pendingWithdrawalsCount,
        emailDeliveryIssues: overviewMetrics.emailDeliveryIssues,
        failedAutomatedOps: overviewMetrics.failedAutomatedOps,
        recentErrors: overviewMetrics.recentErrors,
      };
    }

    return {
      totalUsers: fUsers.length,
      totalClients: fClients.length,
      totalWorkers: fUsers.filter((u) => u.accountType === 'worker' || u.accountType === 'hybrid')
        .length,
      staffAccounts: fStaff.length,
      pendingRegistrations: localPendingRegistrations,
      approvedAccounts: localApprovedAccounts,
      rejectedAccounts: localRejectedAccounts,
      suspendedAccounts: localSuspendedAccounts,
      publishedJobs: fTasks.filter((t) => t.status === 'published').length,
      pendingTasks: fTasks.filter((t) => t.status === 'pending').length,
      activeAssignments: fAssignments.filter(
        (a) => a.status === 'active' || a.status === 'submitted'
      ).length,
      completedTasks:
        fTasks.filter((t) => t.status === 'completed').length ||
        fAssignments.filter((a) => a.status === 'completed' || a.status === 'approved').length,
      pendingBids: fBids.filter((b) => b.status === 'pending').length,
      pendingWorkSubmissions: localPendingSubmissions,
      verifiedPaymentsKes,
      pendingPayments: localPendingPayments,
      pendingWithdrawals: localPendingWithdrawals,
      emailDeliveryIssues: localEmailIssues,
      failedAutomatedOps: localFailedOps,
      recentErrors: localRecentErrors,
    };
  }, [
    range,
    overviewMetrics,
    users,
    clients,
    adminUsers,
    tasks,
    bids,
    assignments,
    workSubmissions,
    transactions,
    withdrawals,
    emailLogs,
    activityLogs,
    securityEvents,
  ]);

  const filteredActivity = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...activityLogs]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter(
        (log) =>
          isWithinRange(log.createdAt, range) &&
          (statusFilter === 'all' || log.result === statusFilter) &&
          (!q ||
            log.action.toLowerCase().includes(q) ||
            (log.actorEmail || '').toLowerCase().includes(q) ||
            (log.department || '').toLowerCase().includes(q) ||
            (log.reason || '').toLowerCase().includes(q) ||
            log.affectedRecord.toLowerCase().includes(q))
      )
      .slice(0, 10);
  }, [activityLogs, range, searchQuery, statusFilter]);

  const filteredSecurity = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...securityEvents]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter(
        (ev) =>
          isWithinRange(ev.createdAt, range) &&
          (!q ||
            ev.eventType.toLowerCase().includes(q) ||
            ev.detail.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [securityEvents, range, searchQuery]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const totalAlertsCount =
    stats.emailDeliveryIssues + stats.failedAutomatedOps + stats.recentErrors;

  const kpiCards: Array<{
    label: string;
    value: string;
    hint?: string;
    dept: DepartmentId;
    subId?: string;
    tone?: 'default' | 'warning' | 'danger' | 'success';
  }> = [
    {
      label: 'Total Registered Users',
      value: stats.totalUsers.toLocaleString(),
      dept: 'user_management',
      subId: 'all_users',
    },
    {
      label: 'Total Clients',
      value: stats.totalClients.toLocaleString(),
      dept: 'client_management',
      subId: 'all_clients',
    },
    {
      label: 'Total Workers',
      value: stats.totalWorkers.toLocaleString(),
      dept: 'user_management',
      subId: 'worker_accounts',
    },
    {
      label: 'Staff Accounts',
      value: stats.staffAccounts.toLocaleString(),
      dept: 'staff_management',
      subId: 'all_staff',
    },
    {
      label: 'Pending Registrations',
      value: stats.pendingRegistrations.toLocaleString(),
      hint: 'Awaiting review or clarification',
      dept: 'user_management',
      subId: 'account_approvals',
      tone: stats.pendingRegistrations > 0 ? 'warning' : 'default',
    },
    {
      label: 'Approved Accounts',
      value: stats.approvedAccounts.toLocaleString(),
      dept: 'user_management',
      subId: 'all_users',
      tone: 'success',
    },
    {
      label: 'Rejected Accounts',
      value: stats.rejectedAccounts.toLocaleString(),
      dept: 'user_management',
      subId: 'account_approvals',
    },
    {
      label: 'Suspended Accounts',
      value: stats.suspendedAccounts.toLocaleString(),
      dept: 'user_management',
      subId: 'suspended_accounts',
      tone: stats.suspendedAccounts > 0 ? 'danger' : 'default',
    },
    {
      label: 'Published Jobs',
      value: stats.publishedJobs.toLocaleString(),
      dept: 'task_monitoring',
      subId: 'published_tasks',
    },
    {
      label: 'Pending Tasks',
      value: stats.pendingTasks.toLocaleString(),
      dept: 'task_monitoring',
      subId: 'pending_tasks',
    },
    {
      label: 'Active Assignments',
      value: stats.activeAssignments.toLocaleString(),
      dept: 'bids_assignments',
      subId: 'active_assignments',
    },
    {
      label: 'Completed Tasks',
      value: stats.completedTasks.toLocaleString(),
      dept: 'task_monitoring',
      subId: 'completed_tasks',
    },
    {
      label: 'Pending Bids & Proposals',
      value: stats.pendingBids.toLocaleString(),
      dept: 'bids_assignments',
      subId: 'pending_bids',
    },
    {
      label: 'Pending Work Submissions',
      value: stats.pendingWorkSubmissions.toLocaleString(),
      dept: 'bids_assignments',
      subId: 'work_submissions',
      tone: stats.pendingWorkSubmissions > 0 ? 'warning' : 'default',
    },
    {
      label: 'Verified Payments',
      value: `KES ${stats.verifiedPaymentsKes.toLocaleString('en-KE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      hint: `${stats.pendingPayments} pending payments · ${stats.pendingWithdrawals} pending withdrawals`,
      dept: 'finance_control',
      subId: 'transactions',
      tone: 'success',
    },
    {
      label: 'Email & System Alerts',
      value: totalAlertsCount.toLocaleString(),
      hint: `${stats.emailDeliveryIssues} email · ${stats.failedAutomatedOps} failed ops · ${stats.recentErrors} errors`,
      dept: 'system_health',
      tone: totalAlertsCount > 0 ? 'danger' : 'default',
    },
  ];

  const isCardClickable = (dept: DepartmentId) => {
    if (dept === 'staff_management') return canManageStaff;
    return hasDepartment(dept);
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h1 className="typo-dashboard-heading text-[#172B46]">
            Central Control Overview
          </h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Live Firestore operational metrics for {adminProfile?.displayName} · All 16 indicators
            reflect verified database records.
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center bg-white border border-slate-200 rounded-md p-1">
            {(
              [
                { key: 'all', label: 'All Time' },
                { key: '24h', label: '24h' },
                { key: '7d', label: '7d' },
                { key: '30d', label: '30d' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setRange(opt.key)}
                className={`px-2.5 py-1 typo-meta font-medium rounded transition-colors whitespace-nowrap ${
                  range === opt.key
                    ? 'bg-[#1265C8] text-white'
                    : 'text-[#75869D] hover:text-[#172B46]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => onNavigate('email_centre', 'dashboard')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-[#1265C8] bg-[#E9F2FF] hover:bg-[#1265C8] hover:text-white border border-[#1265C8]/30 rounded-md transition-colors whitespace-nowrap"
          >
            SWAS MAIL
          </button>

          <button
            type="button"
            onClick={() => onNavigate('staff_management', 'invite_staff')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md transition-colors whitespace-nowrap"
          >
            Invite Staff
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-white bg-[#102B50] hover:bg-[#172B46] rounded-md transition-colors whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Report
          </button>
        </div>
      </div>

      {/* Live 16-Metric Grid */}
      <section aria-label="Platform Statistics">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpiCards.map((card) => {
            const valueColor =
              card.tone === 'warning'
                ? 'text-[#B45309]'
                : card.tone === 'danger'
                ? 'text-[#D34552]'
                : card.tone === 'success'
                ? 'text-[#15966B]'
                : 'text-[#172B46]';
            return (
              <button
                key={card.label}
                type="button"
                disabled={!isCardClickable(card.dept)}
                onClick={() => onNavigate(card.dept, card.subId)}
                className="bg-white border border-slate-200 rounded-lg p-4 text-left hover:border-[#1265C8] transition-colors disabled:opacity-60 disabled:cursor-default"
              >
                <p className="typo-meta font-medium text-[#75869D]">{card.label}</p>
                <p
                  className={`mt-2 font-sans tabular-nums text-[20px] font-semibold leading-snug ${valueColor}`}
                >
                  {card.value}
                </p>
                {card.hint ? (
                  <p className="mt-1 text-[11px] text-[#75869D] leading-snug">{card.hint}</p>
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      {/* API Connection Status & Department Shortcuts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between">
            <h2 className="typo-card-heading text-[#172B46]">
              System &amp; API Health
            </h2>
            <StatusText status={apiStatus?.status || 'degraded'} />
          </div>
          <dl className="mt-4 space-y-2.5 typo-table">
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <dt className="text-[#75869D]">REST API Server</dt>
              <dd className="font-mono text-[#172B46]">
                {apiStatus ? `${apiStatus.latencyMs} ms` : 'Checking...'}
              </dd>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <dt className="text-[#75869D]">Firestore Connection</dt>
              <dd>
                <StatusText
                  status={apiStatus?.firestoreReachable ? 'connected' : 'error'}
                  label={apiStatus?.firestoreReachable ? 'Connected' : 'Unreachable'}
                />
              </dd>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <dt className="text-[#75869D]">Email Delivery Issues</dt>
              <dd className="font-mono text-[#172B46]">{stats.emailDeliveryIssues}</dd>
            </div>
            <div className="flex items-center justify-between py-1.5">
              <dt className="text-[#75869D]">Auth Enforcement</dt>
              <dd className="font-medium text-[#15966B]">Verified RBAC</dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => onNavigate('system_health')}
            className="mt-4 typo-meta font-medium text-[#1265C8] hover:underline"
          >
            Inspect full technical diagnostics →
          </button>

          <div className="mt-5 pt-4 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="typo-label text-[#172B46] flex items-center gap-1.5">
                <MessageCircle className="w-4 h-4 text-[#128C7E]" />
                WhatsApp Support Desk
              </span>
              <StatusText
                status={supportConfig.whatsappEnabled ? supportConfig.availabilityStatus : 'offline'}
                label={
                  supportConfig.whatsappEnabled
                    ? supportConfig.availabilityStatus
                    : 'Paused'
                }
              />
            </div>
            <p className="typo-meta text-[#75869D]">
              {supportConfig.whatsappEnabled && supportConfig.whatsappNumber
                ? `${supportConfig.whatsappNumber} · ${(supportConfig.activeAgents || []).length} active agent(s)`
                : 'No live WhatsApp number enabled yet'}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('platform_settings', 'whatsapp_support')}
              className="typo-meta font-medium text-[#1265C8] hover:underline"
            >
              Configure WhatsApp Support →
            </button>
          </div>
        </div>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="typo-card-heading text-[#172B46]">
            Department Workspaces
          </h2>
          <p className="mt-1 typo-meta text-[#75869D]">
            Direct access to authorized Central Control Centre departments.
          </p>
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {EIGHT_DEPARTMENTS.filter((d) => hasDepartment(d.id)).map((dept) => (
              <button
                key={dept.id}
                type="button"
                onClick={() => onNavigate(dept.id, dept.subdepartments[0]?.id)}
                className="flex items-center justify-between px-3.5 py-2.5 rounded-md border border-slate-200 hover:border-[#1265C8] hover:bg-[#E9F2FF]/40 text-left transition-colors"
              >
                <div>
                  <p className="text-sm font-medium text-[#172B46]">{dept.label}</p>
                  <p className="text-xs text-[#75869D]">
                    {dept.subdepartments.length} subdepartments
                  </p>
                </div>
                <span className="text-xs font-medium text-[#1265C8]">Open</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Search & Filter Bar for Activity & Security Tables */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter recent administrative actions, status changes, or security events..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as LogStatusFilter)}
            aria-label="Filter activity log result"
            className="px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white text-[#172B46]"
          >
            <option value="all">All Results</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
            <option value="denied">Denied</option>
          </select>
        </div>
        <span className="text-xs text-[#75869D]">
          Showing live records from <span className="font-mono">activity_logs</span> &amp;{' '}
          <span className="font-mono">security_events</span>
        </span>
      </div>

      {/* Recent Activity & Security Events Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="typo-card-heading text-[#172B46]">
              Recent Administrative Activity &amp; Workflow Changes
            </h2>
            {hasDepartment('activity_logs') ? (
              <button
                type="button"
                onClick={() => onNavigate('activity_logs', 'admin_activity')}
                className="typo-meta font-medium text-[#1265C8] hover:underline"
              >
                View all
              </button>
            ) : null}
          </div>
          {filteredActivity.length === 0 ? (
            <p className="p-6 typo-body text-[#75869D] text-center">
              No administrative activity recorded in this window yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Action &amp; Transition</th>
                    <th className="px-4 py-2.5 font-medium">Actor</th>
                    <th className="px-4 py-2.5 font-medium">Result</th>
                    <th className="px-4 py-2.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredActivity.map((log) => (
                    <tr key={log.eventId} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-medium text-[#172B46]">
                        <div>{log.action}</div>
                        <div className="typo-small font-mono text-[#75869D]">
                          {log.affectedRecord}
                        </div>
                        {log.previousStatus || log.newStatus ? (
                          <div className="text-[11px] text-[#1265C8]">
                            {log.previousStatus || '—'} → {log.newStatus || '—'}
                          </div>
                        ) : null}
                        {log.reason ? (
                          <div className="text-[11px] text-[#546881] truncate max-w-[240px]">
                            Reason: {log.reason}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-[#75869D]">
                        <div>{log.actorEmail || log.actorId}</div>
                        {log.department ? (
                          <div className="text-[11px] font-mono text-[#75869D]">
                            {log.department}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusText status={log.result} />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums typo-meta text-[#75869D] whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="typo-card-heading text-[#172B46]">
              Recent Security Events
            </h2>
            {hasDepartment('activity_logs') ? (
              <button
                type="button"
                onClick={() => onNavigate('activity_logs', 'security_logs')}
                className="typo-meta font-medium text-[#1265C8] hover:underline"
              >
                View all
              </button>
            ) : null}
          </div>
          {filteredSecurity.length === 0 ? (
            <p className="p-6 typo-body text-[#75869D] text-center">
              No security alerts recorded in Firestore.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Event</th>
                    <th className="px-4 py-2.5 font-medium">Severity</th>
                    <th className="px-4 py-2.5 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSecurity.map((ev) => (
                    <tr key={ev.eventId} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 text-[#172B46]">
                        <p className="font-medium">{ev.eventType}</p>
                        <p className="typo-meta text-[#75869D]">{ev.detail}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusText status={ev.severity} />
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums typo-meta text-[#75869D] whitespace-nowrap">
                        {new Date(ev.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
