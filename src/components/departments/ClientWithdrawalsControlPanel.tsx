import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Clock,
  Download,
  Eye,
  FileSearch,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  checkAdminClientPayoutStatus,
  completeAdminClientPayout,
  exportRecordsToCsv,
  fetchAdminClientPayoutMethods,
  fetchAdminClientWithdrawalDetail,
  fetchAdminClientWithdrawals,
  fetchFinanceOverview,
  processAdminClientPayout,
  reconcileAdminClientWithdrawal,
  revealAdminWithdrawalDestination,
  reviewAdminClientWithdrawal,
  triggerVerificationSlaCheck,
  updateAdminWithdrawalChecklist,
} from '../../services/firestoreService';
import type {
  AuthorizedWithdrawalDestination,
  ClientPayoutMethodRecord,
  ClientWithdrawalRequest,
  FinancialLedgerEntry,
  GatewayLogRecord,
  PaymentTransactionRecord,
  PayoutInstitutionRecord,
  WalletRecord,
  WithdrawalVerificationChecklist,
} from '../../types/admin';
import { EmptyState } from '../common/EmptyState';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { InstitutionLogo } from '../finance/InstitutionLogo';

interface ClientWithdrawalsControlPanelProps {
  subId: string;
  wallets: WalletRecord[];
}

const CHECKLIST_ITEMS: Array<{
  key: keyof Pick<
    WithdrawalVerificationChecklist,
    | 'confirmClientIdentity'
    | 'verifyAccountHolderDetails'
    | 'checkInstitutionAndDestination'
    | 'verifyAvailableFunds'
    | 'checkDuplicateRequests'
    | 'confirmWithdrawalEligibility'
  >;
  label: string;
}> = [
  { key: 'confirmClientIdentity', label: 'Confirm client identity & registered account email' },
  { key: 'verifyAccountHolderDetails', label: 'Verify account holder full name matches payout destination' },
  { key: 'checkInstitutionAndDestination', label: 'Check financial institution & masked/decrypted account number' },
  { key: 'verifyAvailableFunds', label: 'Verify wallet available balance, reserved funds & fee math' },
  { key: 'checkDuplicateRequests', label: 'Check duplicate, concurrent, or suspicious withdrawal requests' },
  { key: 'confirmWithdrawalEligibility', label: 'Confirm overall withdrawal eligibility & compliance' },
];

const PENDING_VERIFICATION_STATUSES = ['pending', 'pending_verification', 'under_review'];

function countChecklistCompleted(c?: WithdrawalVerificationChecklist): number {
  if (!c) return 0;
  return CHECKLIST_ITEMS.reduce((sum, item) => sum + (c[item.key] ? 1 : 0), 0);
}

function formatDurationMs(ms: number): string {
  const absSec = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const hours = Math.floor(absSec / 3600);
  const mins = Math.floor((absSec % 3600) / 60);
  const secs = absSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function getVerificationSlaState(w: ClientWithdrawalRequest, nowMs: number) {
  const submittedIso = w.submittedAt || w.createdAt;
  const submittedMs = new Date(submittedIso).getTime();
  const fallbackDeadlineMs = Number.isFinite(submittedMs) ? submittedMs + 2 * 60 * 60 * 1000 : nowMs;
  const deadlineIso = w.verificationDeadlineAt || new Date(fallbackDeadlineMs).toISOString();
  const deadlineMs = new Date(deadlineIso).getTime();
  const msRemaining = Number.isFinite(deadlineMs) ? deadlineMs - nowMs : 0;
  const isActivePending = PENDING_VERIFICATION_STATUSES.includes(w.status);
  const isOverdue = Boolean(w.overdue) || (isActivePending && msRemaining <= 0);
  const isWarning = isActivePending && !isOverdue && msRemaining <= 30 * 60 * 1000;
  const countdownLabel = isOverdue
    ? `OVERDUE by ${formatDurationMs(msRemaining)}`
    : `${formatDurationMs(msRemaining)} remaining`;

  return {
    submittedIso,
    deadlineIso,
    deadlineMs,
    msRemaining,
    isActivePending,
    isOverdue,
    isWarning,
    countdownLabel,
  };
}

function formatMoney(amount: number | undefined | null, currency = 'KES'): string {
  return `${currency} ${Number(amount || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateTime(val?: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleString('en-KE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
    case 'pending_verification':
      return 'Pending Verification';
    case 'under_review':
      return 'Under Verification';
    case 'approved':
      return 'Approved – Payment Processing';
    case 'processing':
      return 'Payment Processing';
    case 'paid':
      return 'Paid';
    case 'rejected':
      return 'Rejected';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return status.replace(/_/g, ' ');
  }
}

function statusBadge(status: string): string {
  switch (status) {
    case 'paid':
      return 'bg-emerald-50 text-[#00875A] border-emerald-200';
    case 'approved':
      return 'bg-blue-50 text-[#1265C8] border-blue-200';
    case 'processing':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'pending':
    case 'pending_verification':
    case 'under_review':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'rejected':
    case 'failed':
      return 'bg-red-50 text-[#D34552] border-red-200';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export const ClientWithdrawalsControlPanel: React.FC<ClientWithdrawalsControlPanelProps> = ({
  subId,
  wallets,
}) => {
  const { adminProfile, hasFinancePermission } = useAuth();
  const canReview = hasFinancePermission('finance.review');
  const canApprove = hasFinancePermission('finance.approve');
  const canReject = hasFinancePermission('finance.reject');
  const canEscalate = hasFinancePermission('finance.escalate');
  const canProcessPayout = hasFinancePermission('finance.process_payout');
  const canReconcile = hasFinancePermission('finance.reconcile');
  const canExport = hasFinancePermission('finance.export');

  const [withdrawals, setWithdrawals] = useState<ClientWithdrawalRequest[]>([]);
  const [payoutMethods, setPayoutMethods] = useState<ClientPayoutMethodRecord[]>([]);
  const [institutionsById, setInstitutionsById] = useState<Record<string, PayoutInstitutionRecord>>({});
  const [overviewSummary, setOverviewSummary] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [countryFilter, setCountryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('all');

  // Detail Drawer
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<{
    withdrawal: ClientWithdrawalRequest;
    wallet: WalletRecord | null;
    payoutMethod: ClientPayoutMethodRecord | null;
    priorWithdrawals: ClientWithdrawalRequest[];
    ledgerEntries: FinancialLedgerEntry[];
    paymentTransaction: PaymentTransactionRecord | null;
    gatewayLogs: GatewayLogRecord[];
  } | null>(null);
  const [revealedDest, setRevealedDest] = useState<AuthorizedWithdrawalDestination | null>(null);
  const [revealBusy, setRevealBusy] = useState(false);

  // Action Inputs
  const [actionNote, setActionNote] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [escalateReason, setEscalateReason] = useState('');
  const [completeRef, setCompleteRef] = useState('');
  const [completeNote, setCompleteNote] = useState('');
  const [reconcileRef, setReconcileRef] = useState('');
  const [reconcileNotes, setReconcileNotes] = useState('');
  const [reconcileMode, setReconcileMode] = useState<'mark_paid_with_evidence' | 'mark_failed_and_release_funds'>('mark_paid_with_evidence');
  const [actionBusy, setActionBusy] = useState(false);
  const [slaBusy, setSlaBusy] = useState(false);
  const [checklistBusyKey, setChecklistBusyKey] = useState<string | null>(null);
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasActivePending = useMemo(
    () => withdrawals.some((w) => PENDING_VERIFICATION_STATUSES.includes(w.status)),
    [withdrawals]
  );

  useEffect(() => {
    if (!hasActivePending && !selectedId) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActivePending, selectedId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [list, ov, methods] = await Promise.all([
        fetchAdminClientWithdrawals(),
        fetchFinanceOverview().catch(() => ({ summary: {}, institutions: [] as PayoutInstitutionRecord[] })),
        subId === 'client_payout_methods'
          ? fetchAdminClientPayoutMethods().catch(() => [])
          : Promise.resolve([]),
      ]);
      setWithdrawals(list);
      setOverviewSummary(ov.summary || {});
      const instMap: Record<string, PayoutInstitutionRecord> = {};
      for (const inst of ov.institutions || []) {
        instMap[inst.institutionId] = inst;
      }
      setInstitutionsById(instMap);
      if (methods.length > 0) setPayoutMethods(methods);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load client payouts data.',
      });
    } finally {
      setLoading(false);
    }
  }, [subId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runSlaScan = async () => {
    setSlaBusy(true);
    setFeedback(null);
    try {
      const res = await triggerVerificationSlaCheck();
      setFeedback({
        type: res.overdueCount > 0 ? 'err' : 'ok',
        text: `2-hour SLA check complete: ${res.checked} pending scanned · ${res.warningCount} approaching (<30m) · ${res.overdueCount} overdue (>2h).`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to scan 2-hour verification SLAs.',
      });
    } finally {
      setSlaBusy(false);
    }
  };

  const openDetail = async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    setRevealedDest(null);
    setApproveConfirmOpen(false);
    setActionNote('');
    setRejectReason('');
    setEscalateReason('');
    setCompleteRef('');
    setCompleteNote('');
    setReconcileRef('');
    setReconcileNotes('');
    try {
      const detail = await fetchAdminClientWithdrawalDetail(id);
      setDetailData(detail);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load details.' });
      setSelectedId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const toggleChecklistItem = async (
    key: keyof Pick<
      WithdrawalVerificationChecklist,
      | 'confirmClientIdentity'
      | 'verifyAccountHolderDetails'
      | 'checkInstitutionAndDestination'
      | 'verifyAvailableFunds'
      | 'checkDuplicateRequests'
      | 'confirmWithdrawalEligibility'
    >
  ) => {
    if (!detailData || checklistBusyKey) return;
    const current = Boolean(detailData.withdrawal.verificationChecklist?.[key]);
    setChecklistBusyKey(key);
    try {
      const res = await updateAdminWithdrawalChecklist(detailData.withdrawal.withdrawalId, {
        [key]: !current,
      });
      setDetailData((prev) => (prev ? { ...prev, withdrawal: res.withdrawal } : prev));
      setWithdrawals((prev) =>
        prev.map((item) => (item.withdrawalId === res.withdrawal.withdrawalId ? res.withdrawal : item))
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update verification checklist item.',
      });
    } finally {
      setChecklistBusyKey(null);
    }
  };

  const runReviewAction = async (
    action: 'start_review' | 'approve' | 'reject' | 'escalate' | 'note',
    noteOrReason?: string
  ) => {
    if (!detailData) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      await reviewAdminClientWithdrawal(detailData.withdrawal.withdrawalId, {
        action,
        note: noteOrReason,
        reason: noteOrReason,
      });
      setApproveConfirmOpen(false);
      setFeedback({
        type: 'ok',
        text: `Action '${action.replace('_', ' ')}' recorded on ${detailData.withdrawal.withdrawalReference || detailData.withdrawal.withdrawalId}.`,
      });
      await loadAll();
      await openDetail(detailData.withdrawal.withdrawalId);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const runExecutePayout = async () => {
    if (!detailData) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const res = await processAdminClientPayout(detailData.withdrawal.withdrawalId);
      setFeedback({
        type: res.withdrawal.status === 'failed' ? 'err' : 'ok',
        text:
          res.withdrawal.status === 'failed'
            ? `Gateway payout failed: ${res.withdrawal.failureReason || 'See gateway logs.'}`
            : `Submitted to payment gateway (${res.transaction.transactionId}). Status: ${res.withdrawal.status}.`,
      });
      await loadAll();
      await openDetail(detailData.withdrawal.withdrawalId);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Payout execution failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const runStatusCheck = async () => {
    if (!detailData) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const res = await checkAdminClientPayoutStatus(detailData.withdrawal.withdrawalId);
      setFeedback({ type: 'ok', text: `Provider check: ${res.message}` });
      await loadAll();
      await openDetail(detailData.withdrawal.withdrawalId);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Status check failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const runReconciliation = async () => {
    if (!detailData) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      await reconcileAdminClientWithdrawal(detailData.withdrawal.withdrawalId, {
        resolutionStatus: reconcileMode,
        externalReference: reconcileRef,
        notes: reconcileNotes,
      });
      setFeedback({
        type: 'ok',
        text: `Reconciliation applied to ${detailData.withdrawal.withdrawalId}.`,
      });
      await loadAll();
      await openDetail(detailData.withdrawal.withdrawalId);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Reconciliation failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const runRevealDestination = async () => {
    if (!detailData) return;
    setRevealBusy(true);
    setFeedback(null);
    try {
      const res = await revealAdminWithdrawalDestination(detailData.withdrawal.withdrawalId);
      setRevealedDest(res.destination);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reveal destination details.',
      });
    } finally {
      setRevealBusy(false);
    }
  };

  const runCompleteManualPayout = async () => {
    if (!detailData) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      await completeAdminClientPayout(detailData.withdrawal.withdrawalId, {
        providerReference: completeRef.trim(),
        paymentChannelNote: completeNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Payout ${detailData.withdrawal.withdrawalId} confirmed as paid (Ref: ${completeRef.trim()}). Client receipt & notification sent.`,
      });
      await loadAll();
      await openDetail(detailData.withdrawal.withdrawalId);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to confirm payout settlement.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const countryOptions = useMemo(() => {
    const base = new Set(['KE', 'UG', 'TZ', 'RW', 'NG']);
    for (const w of withdrawals) {
      if (w.countryCode) base.add(w.countryCode);
    }
    for (const inst of Object.values(institutionsById)) {
      if (inst.countryCode) base.add(inst.countryCode);
      for (const c of inst.supportedCountries || []) base.add(c);
    }
    return Array.from(base).sort();
  }, [withdrawals, institutionsById]);

  const slaStats = useMemo(() => {
    const active = withdrawals.filter((w) => PENDING_VERIFICATION_STATUSES.includes(w.status));
    let overdue = 0;
    let warning = 0;
    for (const w of active) {
      const sla = getVerificationSlaState(w, nowMs);
      if (sla.isOverdue) overdue += 1;
      else if (sla.isWarning) warning += 1;
    }
    return { activeCount: active.length, overdue, warning };
  }, [withdrawals, nowMs]);

  const filteredList = useMemo(() => {
    const list = withdrawals.filter((w) => {
      if (subId === 'pending_client_reviews' && !PENDING_VERIFICATION_STATUSES.includes(w.status)) return false;
      if (subId === 'approved_client_withdrawals' && w.status !== 'approved') return false;
      if (subId === 'rejected_client_withdrawals' && w.status !== 'rejected') return false;
      if (subId === 'processing_client_payments' && w.status !== 'processing') return false;
      if (subId === 'completed_client_payments' && w.status !== 'paid') return false;
      if (subId === 'failed_client_payments' && w.status !== 'failed') return false;
      if (subId === 'client_withdrawals' && statusFilter !== 'all') {
        if (statusFilter === 'pending') {
          if (!['pending', 'pending_verification'].includes(w.status)) return false;
        } else if (w.status !== statusFilter) {
          return false;
        }
      }
      if (countryFilter !== 'ALL' && w.countryCode !== countryFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${w.withdrawalReference || ''} ${w.withdrawalId} ${w.clientUid} ${w.clientName} ${w.clientEmail} ${w.institutionName} ${w.destinationMasked} ${w.providerReference || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (subId === 'pending_client_reviews') {
      list.sort((a, b) => {
        const da = getVerificationSlaState(a, nowMs).deadlineMs;
        const db = getVerificationSlaState(b, nowMs).deadlineMs;
        return da - db;
      });
    }
    return list;
  }, [withdrawals, subId, statusFilter, countryFilter, search, nowMs]);

  const pagination = usePaginatedList(filteredList, 12);

  if (subId === 'financial_overview') {
    return (
      <div className="space-y-6">
        {(slaStats.overdue > 0 || slaStats.warning > 0) ? (
          <div className={`p-3.5 rounded-lg border flex flex-wrap items-center justify-between gap-3 text-xs ${
            slaStats.overdue > 0
              ? 'bg-red-50 border-red-200 text-[#D34552]'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}>
            <div className="flex items-center gap-2 font-semibold">
              <Clock className="w-4 h-4 shrink-0" />
              <span>
                2-Hour Verification SLA Monitor: {slaStats.overdue} overdue (&gt;2h) · {slaStats.warning} approaching (&lt;30m) · {slaStats.activeCount} total awaiting verification.
              </span>
            </div>
            <button
              type="button"
              disabled={slaBusy}
              onClick={() => void runSlaScan()}
              className="px-2.5 py-1 bg-white border border-current rounded font-semibold hover:opacity-90"
            >
              {slaBusy ? 'Scanning...' : 'Scan 2h SLA'}
            </button>
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="typo-meta text-[#75869D]">Pending Verification (2h SLA)</p>
            <p className="mt-1 text-xl font-bold text-amber-700 tabular-nums">
              {overviewSummary.pendingCount ?? slaStats.activeCount} ({formatMoney(overviewSummary.pendingVolumeKes)})
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="typo-meta text-[#75869D]">Approved Awaiting Payout</p>
            <p className="mt-1 text-xl font-bold text-[#1265C8] tabular-nums">
              {overviewSummary.approvedCount ?? 0} ({formatMoney(overviewSummary.approvedVolumeKes)})
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="typo-meta text-[#75869D]">Completed Client Payouts</p>
            <p className="mt-1 text-xl font-bold text-[#15966B] tabular-nums">
              {overviewSummary.paidCount ?? 0} ({formatMoney(overviewSummary.paidVolumeKes)})
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="typo-meta text-[#75869D]">Reserved Client Funds</p>
            <p className="mt-1 text-xl font-bold text-[#172B46] tabular-nums">
              {formatMoney(overviewSummary.totalReservedBalanceKes)}
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="typo-card-heading text-[#172B46]">Recent Client Withdrawal Activity</h3>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="px-3 py-1.5 border border-slate-200 rounded-md text-xs font-medium text-[#172B46] flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          {withdrawals.length === 0 ? (
            <EmptyState
              title="No Client Withdrawals Yet"
              description="Client payout requests submitted from the Client Workspace will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-2.5">Reference &amp; Client</th>
                    <th className="px-4 py-2.5">Institution</th>
                    <th className="px-4 py-2.5 text-right">Gross</th>
                    <th className="px-4 py-2.5 text-right">Net</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {withdrawals.slice(0, 8).map((w) => (
                    <tr key={w.withdrawalId} className="hover:bg-[#F9FBFE]">
                      <td className="px-4 py-3 font-medium text-[#172B46]">
                        <span className="font-mono text-xs text-[#1265C8] block">
                          {w.withdrawalReference || w.withdrawalId}
                        </span>
                        {w.clientName}
                        <span className="block text-[11px] text-[#75869D]">{w.clientEmail}</span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <InstitutionLogo
                            institutionId={w.institutionId}
                            logoUrl={institutionsById[w.institutionId]?.logoUrl}
                            name={w.institutionName}
                            size="sm"
                          />
                          <span>{w.institutionName} ({w.destinationMasked})</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMoney(w.grossAmountKes)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#15966B]">{formatMoney(w.netAmountKes)}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${statusBadge(w.status)}`}>
                          {formatStatusLabel(w.status)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void openDetail(w.withdrawalId)}
                          className="text-[#1265C8] font-semibold text-xs hover:underline"
                        >
                          Open Drawer
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (subId === 'client_wallets') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="typo-card-heading text-[#172B46]">Client &amp; Workspace Wallets (Available vs Reserved)</h2>
        </div>
        {wallets.length === 0 ? (
          <EmptyState title="No Wallets Found" description="Active wallets appear here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full typo-table text-left">
              <thead className="bg-[#F3F6FA] text-[#75869D]">
                <tr>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3 text-right">Available</th>
                  <th className="px-4 py-3 text-right">Reserved Payouts</th>
                  <th className="px-4 py-3 text-right">Escrow</th>
                  <th className="px-4 py-3 text-right">Total Withdrawn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {wallets.map((w) => (
                  <tr key={w.walletId}>
                    <td className="px-4 py-3 font-medium text-[#172B46]">
                      {w.ownerName || w.ownerUid}
                      <span className="block text-[11px] font-mono text-[#75869D]">{w.ownerUid}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#15966B]">{formatMoney(w.availableBalanceKes)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#1265C8]">{formatMoney(w.reservedBalanceKes)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#E6A23C]">{formatMoney(w.pendingEscrowKes)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMoney(w.totalWithdrawnKes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  if (subId === 'client_payout_methods') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="typo-card-heading text-[#172B46]">Saved Client Payout Methods (Masked)</h2>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-1.5 border border-slate-200 rounded text-xs font-medium text-[#172B46]"
          >
            Refresh
          </button>
        </div>
        {payoutMethods.length === 0 ? (
          <EmptyState
            title="No Client Payout Methods"
            description="Verified and saved client mobile money and bank payout channels appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full typo-table text-left">
              <thead className="bg-[#F3F6FA] text-[#75869D]">
                <tr>
                  <th className="px-4 py-3">Client</th>
                  <th className="px-4 py-3">Institution</th>
                  <th className="px-4 py-3">Country</th>
                  <th className="px-4 py-3">Masked Account</th>
                  <th className="px-4 py-3">Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {payoutMethods.map((m) => (
                  <tr key={m.methodId}>
                    <td className="px-4 py-3">
                      <span className="font-medium text-[#172B46]">{m.accountHolderName}</span>
                      <span className="block text-[11px] text-[#75869D]">{m.clientEmail || m.clientUid}</span>
                      <span className="block text-[10px] font-mono text-[#75869D]">UID: {m.clientUid}</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <InstitutionLogo
                          institutionId={m.institutionId}
                          logoUrl={institutionsById[m.institutionId]?.logoUrl}
                          name={m.institutionName}
                          size="sm"
                        />
                        <span>{m.institutionName}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono">{m.countryCode} ({m.currency})</td>
                    <td className="px-4 py-3 font-mono">{m.maskedIdentifier}</td>
                    <td className="px-4 py-3 capitalize">{m.verificationStatus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {feedback ? (
        <div
          className={`p-3 rounded-md typo-meta border flex items-center justify-between ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)}><X className="w-4 h-4" /></button>
        </div>
      ) : null}

      {(subId === 'pending_client_reviews' || subId === 'client_withdrawals') ? (
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#172B46] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#1265C8]" />
              {subId === 'pending_client_reviews'
                ? 'Two-Hour Administrative Verification & Approval Queue'
                : 'All Client Withdrawal Requests'}
            </h2>
            <p className="text-xs text-[#5b6d85] mt-0.5">
              Submitting a request reserves client funds for a 2-hour verification window without executing transfer. Overdue requests trigger alerts only and still require manual Admin decision.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded border border-amber-200 bg-amber-50 text-amber-800 font-semibold">
              {slaStats.activeCount} Pending Verification
            </span>
            {slaStats.warning > 0 ? (
              <span className="px-2.5 py-1 rounded border border-orange-200 bg-orange-50 text-orange-800 font-semibold">
                {slaStats.warning} Approaching (&lt;30m)
              </span>
            ) : null}
            {slaStats.overdue > 0 ? (
              <span className="px-2.5 py-1 rounded border border-red-200 bg-red-50 text-[#D34552] font-semibold">
                {slaStats.overdue} Overdue (&gt;2h)
              </span>
            ) : null}
            <button
              type="button"
              disabled={slaBusy}
              onClick={() => void runSlaScan()}
              className="px-2.5 py-1 border border-slate-200 rounded font-semibold text-[#172B46] hover:bg-slate-50 inline-flex items-center gap-1"
            >
              <Clock className="w-3.5 h-3.5 text-[#1265C8]" />
              {slaBusy ? 'Scanning...' : 'Scan 2h SLA'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[180px] sm:min-w-[220px]">
            <Search className="w-4 h-4 text-[#75869D] absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SWAS-WD ref, client name, email, institution..."
              className="w-full pl-9 pr-3 py-1.5 border border-slate-200 rounded-md text-xs text-[#172B46]"
            />
          </div>
          <select
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-md text-xs bg-white"
          >
            <option value="ALL">All Countries</option>
            {countryOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          {subId === 'client_withdrawals' ? (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-200 rounded-md text-xs bg-white"
            >
              <option value="all">All Statuses</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="pending">Pending (All Unreviewed)</option>
              <option value="under_review">Under Verification</option>
              <option value="approved">Approved – Payment Processing</option>
              <option value="processing">Processing</option>
              <option value="paid">Paid</option>
              <option value="rejected">Rejected</option>
              <option value="failed">Failed</option>
            </select>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {canExport ? (
            <button
              type="button"
              onClick={() =>
                exportRecordsToCsv(
                  'swas-client-withdrawals.csv',
                  [
                    'Withdrawal Reference',
                    'Withdrawal ID',
                    'Client Name',
                    'Client Email',
                    'Country',
                    'Institution',
                    'Destination',
                    'Gross (KES)',
                    'Fee (KES)',
                    'Net (KES)',
                    'Status',
                    'Verification Deadline',
                    'Provider Ref',
                    'Created At',
                  ],
                  filteredList.map((w) => [
                    w.withdrawalReference || w.withdrawalId,
                    w.withdrawalId,
                    w.clientName,
                    w.clientEmail,
                    w.countryCode,
                    w.institutionName,
                    w.destinationMasked,
                    w.grossAmountKes,
                    w.feeAmountKes,
                    w.netAmountKes,
                    formatStatusLabel(w.status),
                    w.verificationDeadlineAt || '',
                    w.providerReference || '',
                    w.submittedAt || w.createdAt,
                  ])
                )
              }
              className="px-3 py-1.5 border border-slate-200 rounded-md text-xs font-medium text-[#172B46] flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-1.5 bg-[#1265C8] text-white rounded-md text-xs font-medium flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {filteredList.length === 0 ? (
          <EmptyState
            title="No Client Withdrawal Requests Match"
            description="Requests in this lifecycle queue will appear automatically when submitted."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full typo-table text-left">
                <thead className="bg-[#F3F6FA] text-[#75869D]">
                  <tr>
                    <th className="px-4 py-3">Reference &amp; Submitted</th>
                    <th className="px-4 py-3">Client</th>
                    <th className="px-4 py-3">Institution</th>
                    <th className="px-4 py-3 text-right">Gross / Fee</th>
                    <th className="px-4 py-3 text-right">Net Payout</th>
                    <th className="px-4 py-3">Status &amp; 2h SLA</th>
                    <th className="px-4 py-3 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {pagination.pagedItems.map((w) => {
                    const sla = getVerificationSlaState(w, nowMs);
                    const checksDone = countChecklistCompleted(w.verificationChecklist);
                    return (
                      <tr key={w.withdrawalId} className="hover:bg-[#F9FBFE]">
                        <td className="px-4 py-3">
                          <span className="font-mono text-xs font-bold text-[#1265C8] block">
                            {w.withdrawalReference || w.withdrawalId}
                          </span>
                          {w.withdrawalReference ? (
                            <span className="block text-[10px] font-mono text-[#75869D]">{w.withdrawalId}</span>
                          ) : null}
                          <span className="block text-[11px] text-[#75869D]">{formatDateTime(w.submittedAt || w.createdAt)}</span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-medium text-[#172B46]">{w.clientName}</span>
                          <span className="block text-[11px] text-[#75869D]">{w.clientEmail}</span>
                          <span className="block text-[10px] font-mono text-[#75869D]">UID: {w.clientUid}</span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <InstitutionLogo
                              institutionId={w.institutionId}
                              logoUrl={institutionsById[w.institutionId]?.logoUrl}
                              name={w.institutionName}
                              size="sm"
                            />
                            <div>
                              <span className="font-medium text-[#172B46]">{w.institutionName}</span>
                              <span className="block text-[11px] font-mono text-[#75869D]">
                                {w.countryCode} · {w.destinationMasked}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          <span>{formatMoney(w.grossAmountKes)}</span>
                          <span className="block text-[11px] text-[#75869D]">Fee: {formatMoney(w.feeAmountKes)}</span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#15966B]">
                          {formatMoney(w.netAmountKes)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col items-start gap-1">
                            <span className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${statusBadge(w.status)}`}>
                              {formatStatusLabel(w.status)}
                            </span>
                            {sla.isActivePending ? (
                              <span
                                className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border inline-flex items-center gap-1 ${
                                  sla.isOverdue
                                    ? 'bg-red-50 text-[#D34552] border-red-200'
                                    : sla.isWarning
                                      ? 'bg-orange-50 text-orange-800 border-orange-200'
                                      : 'bg-blue-50 text-[#1265C8] border-blue-200'
                                }`}
                              >
                                <Clock className="w-3 h-3" />
                                {sla.countdownLabel}
                              </span>
                            ) : null}
                            {sla.isActivePending ? (
                              <span className="text-[10px] text-[#5b6d85]">
                                Checklist: {checksDone}/6 verified
                              </span>
                            ) : null}
                            {w.escalated ? (
                              <span className="text-[10px] font-semibold text-red-700 bg-red-50 px-1.5 py-0.5 rounded border border-red-200">
                                Escalated
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void openDetail(w.withdrawalId)}
                            className="px-2.5 py-1 border border-slate-200 rounded text-xs font-semibold text-[#1265C8] hover:bg-blue-50 inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" /> Inspect
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <TablePagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              totalItems={filteredList.length}
              pageSize={pagination.pageSize}
              onPageChange={pagination.setPage}
              onPageSizeChange={pagination.setPageSize}
            />
          </>
        )}
      </div>

      {/* WITHDRAWAL DETAIL & SEPARATION-OF-POWERS DRAWER */}
      {selectedId ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto p-6 space-y-5 shadow-2xl border-l border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-mono font-bold text-[#1265C8]">
                  {detailData?.withdrawal.withdrawalReference || selectedId}
                </p>
                {detailData?.withdrawal.withdrawalReference ? (
                  <p className="text-[10px] font-mono text-[#75869D]">Record ID: {selectedId}</p>
                ) : null}
                <h3 className="text-lg font-bold text-[#172B46]">Client Withdrawal Verification &amp; Inspection</h3>
              </div>
              <button type="button" onClick={() => setSelectedId(null)} className="p-1.5 text-[#75869D] hover:text-[#172B46]">
                <X className="w-5 h-5" />
              </button>
            </div>

            {detailLoading || !detailData ? (
              <p className="py-10 text-center text-sm text-[#75869D]">Loading audit dossier...</p>
            ) : (
              (() => {
                const detailSla = getVerificationSlaState(detailData.withdrawal, nowMs);
                const checklist = detailData.withdrawal.verificationChecklist;
                const checklistCompleted = countChecklistCompleted(checklist);
                const duplicateRecent = (detailData.priorWithdrawals || []).filter((pw) => {
                  const isActive = PENDING_VERIFICATION_STATUSES.includes(pw.status) || ['approved', 'processing'].includes(pw.status);
                  const ageMs = nowMs - new Date(pw.submittedAt || pw.createdAt).getTime();
                  return isActive || (Number.isFinite(ageMs) && ageMs <= 24 * 60 * 60 * 1000);
                });

                return (
              <>
                {/* 2-HOUR SLA COUNTDOWN BANNER */}
                <div
                  className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                    detailSla.isActivePending
                      ? detailSla.isOverdue
                        ? 'bg-red-50 border-red-200 text-[#D34552]'
                        : detailSla.isWarning
                          ? 'bg-orange-50 border-orange-200 text-orange-900'
                          : 'bg-blue-50 border-blue-200 text-[#172B46]'
                      : 'bg-slate-50 border-slate-200 text-[#42556f]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <Clock className="w-4 h-4" />
                      {detailSla.isActivePending
                        ? detailSla.isOverdue
                          ? 'OVERDUE — Exceeded 2-Hour Verification Window'
                          : '2-Hour Administrative Verification Window'
                        : `Current Status: ${formatStatusLabel(detailData.withdrawal.status)}`}
                    </span>
                    {detailSla.isActivePending ? (
                      <span className="font-mono font-bold px-2 py-0.5 rounded bg-white/80 border border-current">
                        {detailSla.countdownLabel}
                      </span>
                    ) : null}
                  </div>
                  <div className="grid sm:grid-cols-2 gap-2 text-[11px]">
                    <p>Submitted At: <strong>{formatDateTime(detailSla.submittedIso)}</strong></p>
                    <p>2h SLA Deadline: <strong>{formatDateTime(detailSla.deadlineIso)}</strong></p>
                  </div>
                  {detailSla.isOverdue ? (
                    <p className="text-[11px] font-medium">
                      This request passed its 2-hour review SLA. Manual Admin verification &amp; decision is still required — expired requests never auto-approve or auto-reject.
                    </p>
                  ) : null}
                </div>
                <div className="grid sm:grid-cols-2 gap-4 bg-[#F3F6FA] p-4 rounded-lg border border-slate-200 text-xs">
                  <div className="space-y-1">
                    <p className="font-bold text-[#172B46]">Client &amp; Wallet State</p>
                    <p>Name: <strong>{detailData.withdrawal.clientName}</strong></p>
                    <p>Email: {detailData.withdrawal.clientEmail}</p>
                    <p>Client UID: <span className="font-mono text-[#172B46]">{detailData.withdrawal.clientUid}</span></p>
                    <p>Available Now: <strong className="font-mono">{formatMoney(detailData.wallet?.availableBalanceKes)}</strong></p>
                    <p>Reserved Now: <strong className="font-mono text-[#1265C8]">{formatMoney(detailData.wallet?.reservedBalanceKes)}</strong></p>
                  </div>
                  <div className="space-y-1.5">
                    <p className="font-bold text-[#172B46]">Destination &amp; Breakdown</p>
                    <div className="flex items-center gap-2">
                      <InstitutionLogo
                        institutionId={detailData.withdrawal.institutionId}
                        logoUrl={institutionsById[detailData.withdrawal.institutionId]?.logoUrl}
                        name={detailData.withdrawal.institutionName}
                        size="sm"
                      />
                      <span><strong>{detailData.withdrawal.institutionName}</strong> ({detailData.withdrawal.countryCode})</span>
                    </div>
                    <p>Masked Destination: <strong className="font-mono">{detailData.withdrawal.destinationMasked}</strong></p>
                    <p>Account Holder: <strong>{detailData.withdrawal.accountHolderName}</strong></p>
                    <p>Verification: <strong className="capitalize">{detailData.payoutMethod?.verificationStatus || 'unverified'}</strong></p>
                    <p>Gross / Fee / Net: <strong className="font-mono">{formatMoney(detailData.withdrawal.grossAmountKes)} / {formatMoney(detailData.withdrawal.feeAmountKes)} / {formatMoney(detailData.withdrawal.netAmountKes)}</strong></p>
                    {(canReview || canProcessPayout) ? (
                      <div className="pt-1.5">
                        {!revealedDest ? (
                          <button
                            type="button"
                            disabled={revealBusy}
                            onClick={() => void runRevealDestination()}
                            className="px-2.5 py-1 bg-white border border-slate-300 rounded text-[11px] font-semibold text-[#1265C8] hover:bg-blue-50 inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {revealBusy ? 'Decrypting...' : 'View Full Payout Destination'}
                          </button>
                        ) : (
                          <div className="p-2.5 bg-white border border-blue-200 rounded space-y-1 text-[11px]">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-[#1265C8]">Authorized Payout Destination</span>
                              <button
                                type="button"
                                onClick={() => setRevealedDest(null)}
                                className="text-[#75869D] hover:text-[#172B46] underline"
                              >
                                Hide
                              </button>
                            </div>
                            <p>Account / Mobile: <strong className="font-mono text-[#172B46]">{revealedDest.identifier}</strong></p>
                            <p>Recipient Name: <strong>{revealedDest.accountHolderName}</strong></p>
                            {revealedDest.bankName ? <p>Bank: {revealedDest.bankName}</p> : null}
                            {revealedDest.bankCode || revealedDest.branchCode ? (
                              <p className="font-mono">
                                {revealedDest.bankCode ? `Bank Code: ${revealedDest.bankCode}` : ''}
                                {revealedDest.bankCode && revealedDest.branchCode ? ' · ' : ''}
                                {revealedDest.branchCode ? `Branch: ${revealedDest.branchCode}` : ''}
                              </p>
                            ) : null}
                            <p className="text-[10px] text-[#75869D]">
                              Audit-logged view. Gateway credentials remain server-side only.
                            </p>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>

                {duplicateRecent.length > 0 ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-1.5">
                    <p className="font-bold flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4" /> Duplicate / Concurrent Withdrawal Activity ({duplicateRecent.length})
                    </p>
                    <p className="text-[11px]">
                      Other active or 24-hour requests from this client exist. Confirm this is not a duplicate submission before approving:
                    </p>
                    <div className="space-y-1">
                      {duplicateRecent.slice(0, 4).map((pw) => (
                        <div key={pw.withdrawalId} className="flex items-center justify-between font-mono text-[11px] bg-white/70 px-2 py-1 rounded border border-amber-200">
                          <span>{pw.withdrawalReference || pw.withdrawalId} · {pw.institutionName}</span>
                          <span>{formatMoney(pw.grossAmountKes)} · {formatStatusLabel(pw.status)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {detailData.withdrawal.riskFlags && detailData.withdrawal.riskFlags.length > 0 ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                    <p className="font-bold flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" /> Risk Indicators</p>
                    <p className="mt-1 font-mono">{detailData.withdrawal.riskFlags.join(' · ')}</p>
                  </div>
                ) : null}

                {/* 6-POINT ADMINISTRATIVE VERIFICATION CHECKLIST */}
                <div className="border border-slate-200 rounded-lg p-4 space-y-2.5 bg-white">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#172B46] flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-[#1265C8]" /> 6-Point Verification Checklist
                    </p>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                        checklistCompleted === 6
                          ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                          : 'bg-slate-100 text-[#42556f] border-slate-200'
                      }`}
                    >
                      {checklistCompleted} / 6 Verified
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {CHECKLIST_ITEMS.map((item) => {
                      const checked = Boolean(checklist?.[item.key]);
                      const isEditable = canReview && detailSla.isActivePending;
                      const isBusy = checklistBusyKey === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={!isEditable || Boolean(checklistBusyKey)}
                          onClick={() => void toggleChecklistItem(item.key)}
                          className={`w-full text-left px-3 py-2 rounded border text-xs flex items-center gap-2.5 transition-colors ${
                            checked
                              ? 'bg-emerald-50/70 border-emerald-200 text-[#172B46]'
                              : 'bg-slate-50/60 border-slate-200 text-[#42556f]'
                          } ${isEditable ? 'hover:bg-blue-50/50 cursor-pointer' : 'cursor-default opacity-80'}`}
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-[#15966B] shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-[#75869D] shrink-0" />
                          )}
                          <span className="flex-1">{item.label}</span>
                          {isBusy ? <span className="text-[10px] text-[#1265C8]">Saving...</span> : null}
                        </button>
                      );
                    })}
                  </div>
                  {checklist?.updatedAt ? (
                    <p className="text-[10px] text-[#75869D]">
                      Last verified update by {checklist.updatedByEmail || 'Admin'} at {formatDateTime(checklist.updatedAt)}
                    </p>
                  ) : null}
                </div>

                {/* Review / Approval / Rejection / Escalation Actions */}
                <div className="border border-slate-200 rounded-lg p-4 space-y-3">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#75869D]">
                    Review &amp; Authorization Controls (Role: {adminProfile?.role})
                  </p>

                  <div className="flex flex-wrap gap-2">
                    {canReview && ['pending', 'pending_verification'].includes(detailData.withdrawal.status) ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void runReviewAction('start_review', actionNote || 'Administrative verification opened')}
                        className="px-3 py-1.5 bg-amber-600 text-white rounded text-xs font-semibold"
                      >
                        Start Verification
                      </button>
                    ) : null}

                    {canApprove && PENDING_VERIFICATION_STATUSES.includes(detailData.withdrawal.status) && !approveConfirmOpen ? (
                      <button
                        type="button"
                        disabled={actionBusy || (Boolean(detailData.withdrawal.escalated) && adminProfile?.role !== 'SUPER_ADMIN')}
                        onClick={() => setApproveConfirmOpen(true)}
                        className="px-3 py-1.5 bg-[#1265C8] text-white rounded text-xs font-semibold disabled:bg-slate-300"
                      >
                        Approve Withdrawal
                      </button>
                    ) : null}

                    {canProcessPayout && ['approved', 'failed'].includes(detailData.withdrawal.status) ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void runExecutePayout()}
                        className="px-3 py-1.5 bg-[#15966B] text-white rounded text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <Send className="w-3.5 h-3.5" /> Execute Real Gateway Payout
                      </button>
                    ) : null}

                    {(canProcessPayout || canReconcile) && ['processing', 'failed'].includes(detailData.withdrawal.status) ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void runStatusCheck()}
                        className="px-3 py-1.5 border border-slate-300 text-[#172B46] rounded text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <FileSearch className="w-3.5 h-3.5" /> Check Provider Status
                      </button>
                    ) : null}
                  </div>

                  {approveConfirmOpen && canApprove && PENDING_VERIFICATION_STATUSES.includes(detailData.withdrawal.status) ? (
                    <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 space-y-2 text-xs text-[#172B46]">
                      <p className="font-bold text-[#1265C8]">Confirm Withdrawal Approval</p>
                      <p className="text-[11px] text-[#42556f]">
                        Approving changes status to <strong>Approved – Payment Processing</strong> and sends Email 2 informing the client that payment is being processed (not yet received). Funds remain reserved until payout settlement is confirmed.
                      </p>
                      {checklistCompleted < 6 ? (
                        <p className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-1 rounded">
                          Checklist notice: {checklistCompleted} of 6 verification checks are checked.
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() =>
                            void runReviewAction(
                              'approve',
                              actionNote || '2-hour verification checks completed; approved for payment processing'
                            )
                          }
                          className="px-3 py-1.5 bg-[#1265C8] text-white rounded text-xs font-semibold"
                        >
                          {actionBusy ? 'Approving...' : 'Confirm & Approve Withdrawal'}
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => setApproveConfirmOpen(false)}
                          className="px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-medium text-[#42556f]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {canReview ? (
                    <div className="flex gap-2 pt-2 border-t border-slate-100">
                      <input
                        type="text"
                        value={actionNote}
                        onChange={(e) => setActionNote(e.target.value)}
                        placeholder="Add internal audit note..."
                        className="flex-1 px-3 py-1.5 border border-slate-200 rounded text-xs"
                      />
                      <button
                        type="button"
                        disabled={actionBusy || !actionNote.trim()}
                        onClick={() => void runReviewAction('note', actionNote)}
                        className="px-3 py-1.5 bg-slate-800 text-white rounded text-xs font-semibold disabled:bg-slate-300"
                      >
                        Save Note
                      </button>
                    </div>
                  ) : null}

                  {canReject && ['pending', 'pending_verification', 'under_review', 'approved', 'failed'].includes(detailData.withdrawal.status) ? (
                    <div className="flex gap-2 pt-2 border-t border-slate-100">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Mandatory rejection reason (restores client balance)..."
                        className="flex-1 px-3 py-1.5 border border-red-200 rounded text-xs"
                      />
                      <button
                        type="button"
                        disabled={actionBusy || rejectReason.trim().length < 3}
                        onClick={() => void runReviewAction('reject', rejectReason)}
                        className="px-3 py-1.5 bg-[#D34552] text-white rounded text-xs font-semibold disabled:bg-slate-300"
                      >
                        Reject &amp; Release Funds
                      </button>
                    </div>
                  ) : null}

                  {canEscalate && !['paid', 'rejected', 'cancelled'].includes(detailData.withdrawal.status) ? (
                    <div className="flex gap-2 pt-2 border-t border-slate-100">
                      <input
                        type="text"
                        value={escalateReason}
                        onChange={(e) => setEscalateReason(e.target.value)}
                        placeholder="Escalation reason to Super Admin..."
                        className="flex-1 px-3 py-1.5 border border-amber-200 rounded text-xs"
                      />
                      <button
                        type="button"
                        disabled={actionBusy || escalateReason.trim().length < 3}
                        onClick={() => void runReviewAction('escalate', escalateReason)}
                        className="px-3 py-1.5 bg-amber-700 text-white rounded text-xs font-semibold disabled:bg-slate-300"
                      >
                        Escalate
                      </button>
                    </div>
                  ) : null}

                  {(canProcessPayout || canReconcile) && ['approved', 'processing', 'failed'].includes(detailData.withdrawal.status) ? (
                    <div className="pt-3 border-t border-slate-200 space-y-2 bg-emerald-50/50 p-3 rounded border border-emerald-200">
                      <p className="text-xs font-bold text-[#172B46] flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-[#15966B]" />
                        Record External Payment Reference &amp; Confirm Paid
                      </p>
                      <p className="text-[11px] text-[#42556f]">
                        Use this once the bank, mobile-money, or gateway transfer has actually settled externally. This records the transaction, debits reserved funds permanently, issues a payment receipt, and notifies the client.
                      </p>
                      <div className="grid sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={completeRef}
                          onChange={(e) => setCompleteRef(e.target.value)}
                          placeholder="External M-Pesa / Bank Transaction Reference *"
                          className="px-2.5 py-1.5 border border-emerald-200 rounded text-xs bg-white font-mono"
                        />
                        <input
                          type="text"
                          value={completeNote}
                          onChange={(e) => setCompleteNote(e.target.value)}
                          placeholder="Optional settlement channel note..."
                          className="px-2.5 py-1.5 border border-emerald-200 rounded text-xs bg-white"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={actionBusy || completeRef.trim().length < 3}
                        onClick={() => void runCompleteManualPayout()}
                        className="px-3 py-1.5 bg-[#15966B] hover:bg-[#0f7653] text-white rounded text-xs font-semibold disabled:bg-slate-300"
                      >
                        Confirm Settlement &amp; Mark Paid
                      </button>
                    </div>
                  ) : null}

                  {canReconcile && ['processing', 'failed', 'approved'].includes(detailData.withdrawal.status) ? (
                    <div className="pt-3 border-t border-slate-200 space-y-2 bg-slate-50 p-3 rounded">
                      <p className="text-xs font-bold text-[#172B46]">Super Admin Manual Reconciliation (Evidence Required)</p>
                      <div className="grid sm:grid-cols-2 gap-2">
                        <select
                          value={reconcileMode}
                          onChange={(e) => setReconcileMode(e.target.value as 'mark_paid_with_evidence' | 'mark_failed_and_release_funds')}
                          className="px-2.5 py-1.5 border border-slate-200 rounded text-xs bg-white"
                        >
                          <option value="mark_paid_with_evidence">Confirm Settled Paid (Bank/Provider Ref)</option>
                          <option value="mark_failed_and_release_funds">Confirm Failed &amp; Restore Funds</option>
                        </select>
                        <input
                          type="text"
                          value={reconcileRef}
                          onChange={(e) => setReconcileRef(e.target.value)}
                          placeholder="External Bank / M-Pesa Reference"
                          className="px-2.5 py-1.5 border border-slate-200 rounded text-xs"
                        />
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={reconcileNotes}
                          onChange={(e) => setReconcileNotes(e.target.value)}
                          placeholder="Detailed reconciliation evidence notes..."
                          className="flex-1 px-2.5 py-1.5 border border-slate-200 rounded text-xs"
                        />
                        <button
                          type="button"
                          disabled={actionBusy || reconcileRef.trim().length < 3 || reconcileNotes.trim().length < 5}
                          onClick={() => void runReconciliation()}
                          className="px-3 py-1.5 bg-[#102b50] text-white rounded text-xs font-semibold disabled:bg-slate-300"
                        >
                          Apply Reconciliation
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Timeline & Linked Ledger */}
                <div className="space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#75869D]">Timeline &amp; Audit History</p>
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                    {(detailData.withdrawal.timeline || []).map((ev, idx) => (
                      <div key={idx} className="p-3 flex justify-between gap-2">
                        <div>
                          <p className="font-semibold text-[#172B46]">{ev.label}</p>
                          {ev.note ? <p className="text-[#42556f]">{ev.note}</p> : null}
                          <p className="text-[11px] text-[#75869D]">{ev.actorEmail || ev.actorRole}</p>
                        </div>
                        <span className="text-[11px] text-[#75869D] whitespace-nowrap">{formatDateTime(ev.timestamp)}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {detailData.ledgerEntries.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#75869D]">Linked Ledger Entries</p>
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                      {detailData.ledgerEntries.map((l) => (
                        <div key={l.entryId} className="p-3 flex justify-between gap-2">
                          <div>
                            <p className="font-semibold capitalize">{l.entryType.replace(/_/g, ' ')}</p>
                            <p className="text-[#42556f]">{l.description}</p>
                          </div>
                          <span className="font-mono font-semibold whitespace-nowrap">{formatMoney(l.grossAmountKes)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {detailData.paymentTransaction ? (
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#75869D]">Payment Gateway Transaction</p>
                    <div className="border border-slate-200 rounded-lg p-3 text-xs space-y-1.5 bg-[#FCFDFF]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#172B46]">{detailData.paymentTransaction.transactionId}</span>
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold uppercase ${statusBadge(detailData.paymentTransaction.status)}`}>
                          {detailData.paymentTransaction.status}
                        </span>
                      </div>
                      <p className="text-[#42556f]">
                        Gateway: <strong>{detailData.paymentTransaction.gatewayId}</strong> ({detailData.paymentTransaction.environment}) ·
                        Net Disbursed: <strong className="font-mono">{formatMoney(detailData.paymentTransaction.netAmountKes)}</strong>
                      </p>
                      {detailData.paymentTransaction.providerReference ? (
                        <p className="text-[#42556f]">
                          Provider Ref: <span className="font-mono text-[#172B46]">{detailData.paymentTransaction.providerReference}</span>
                        </p>
                      ) : null}
                      {detailData.paymentTransaction.providerMessage ? (
                        <p className="text-[#5b6d85]">{detailData.paymentTransaction.providerMessage}</p>
                      ) : null}
                      <p className="text-[11px] text-[#75869D]">
                        Initiated by {detailData.paymentTransaction.initiatedByEmail || 'System'} · {formatDateTime(detailData.paymentTransaction.createdAt)}
                      </p>
                    </div>
                  </div>
                ) : null}

                {detailData.gatewayLogs.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#75869D]">Gateway API Call Logs</p>
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                      {detailData.gatewayLogs.map((log) => (
                        <div key={log.logId} className="p-3 flex items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold text-[#172B46]">
                              {log.httpMethod} {log.operation} ({log.environment})
                            </p>
                            <p className="font-mono text-[11px] text-[#5b6d85]">
                              {log.endpoint} {log.httpStatus ? `· HTTP ${log.httpStatus}` : ''}
                            </p>
                            {log.errorMessage ? (
                              <p className="text-[#D34552] mt-0.5">{log.errorMessage}</p>
                            ) : null}
                          </div>
                          <div className="text-right shrink-0">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${log.success ? 'bg-emerald-50 text-[#00875A]' : 'bg-red-50 text-[#D34552]'}`}>
                              {log.success ? 'OK' : 'ERR'}
                            </span>
                            <p className="text-[11px] text-[#75869D] mt-1">{formatDateTime(log.createdAt)}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
                );
              })()
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};
