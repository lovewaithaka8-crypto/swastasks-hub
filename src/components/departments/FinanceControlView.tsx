import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileBarChart2,
  Mail,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import {
  apiFetch,
  exportRecordsToCsv,
  fetchAdminPaymentTransactions,
  fundAdminJob,
  releaseAssignmentPayment,
  retryAssignmentAutoCredit,
  reviewWithdrawalRequest,
  toggleTransactionReconciled,
} from '../../services/firestoreService';
import type {
  ActivityLog,
  AssignmentRecord,
  ClientAccount,
  EmailTemplateRecord,
  JobFundingRecord,
  PaymentArrangement,
  PaymentGatewayStatus,
  PaymentTransactionRecord,
  TaskRecord,
  TransactionRecord,
  UserAccount,
  WalletRecord,
  WithdrawalRequest,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { ClientWithdrawalsControlPanel } from './ClientWithdrawalsControlPanel';
import { DepartmentEmailModal, type DepartmentEmailTarget } from './DepartmentEmailModal';
import { FeesChargesManagerPanel } from './FeesChargesManagerPanel';
import { PaymentGatewayManagerPanel } from './PaymentGatewayManagerPanel';
import { PaystackActivationPaymentsPanel } from './PaystackActivationPaymentsPanel';

interface FinanceControlViewProps {
  subId: string;
  onSelectSub: (subId: string) => void;
  wallets: WalletRecord[];
  transactions: TransactionRecord[];
  withdrawals: WithdrawalRequest[];
  tasks?: TaskRecord[];
  assignments?: AssignmentRecord[];
  jobFundingRecords?: JobFundingRecord[];
  clients?: ClientAccount[];
  activityLogs: ActivityLog[];
  users?: UserAccount[];
  emailTemplates?: EmailTemplateRecord[];
}

function formatKes(value: number): string {
  return `KES ${Number(value || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatArrangementLabel(arr?: PaymentArrangement): string {
  if (arr === 'advance_before_work') return 'Advance Before Work';
  if (arr === 'advance_and_balance') return 'Advance + Balance';
  return 'After Completion & Approval';
}

export function FinanceControlView({
  subId,
  onSelectSub,
  wallets,
  transactions,
  withdrawals,
  tasks = [],
  assignments = [],
  jobFundingRecords = [],
  activityLogs,
  users = [],
  emailTemplates = [],
}: FinanceControlViewProps) {
  const { adminProfile, hasAction, hasEmailPermission, hasJobPermission } = useAuth();
  const canEmail = hasEmailPermission('email.send') || hasEmailPermission('email.send_bulk');
  const canFundJob = hasJobPermission('job.fund');
  const canPayJob = hasJobPermission('job.pay');

  const subdepartments =
    EIGHT_DEPARTMENTS.find((d) => d.id === 'finance_control')?.subdepartments || [];

  const [search, setSearch] = useState('');
  const [gatewayStatus, setGatewayStatus] = useState<PaymentGatewayStatus | null>(null);
  const [paymentTransactions, setPaymentTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [emailTarget, setEmailTarget] = useState<DepartmentEmailTarget | null>(null);
  const [emailDefaults, setEmailDefaults] = useState<{ subject: string; body: string }>({
    subject: '',
    body: '',
  });

  // Fund Job Modal State
  const [fundingTask, setFundingTask] = useState<TaskRecord | null>(null);
  const [fundAmountKes, setFundAmountKes] = useState('');
  const [fundSource, setFundSource] = useState<
    'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer'
  >('platform_reserve');
  const [fundPayerName, setFundPayerName] = useState('');
  const [fundProviderRef, setFundProviderRef] = useState('');
  const [fundNote, setFundNote] = useState('');
  const [fundBusy, setFundBusy] = useState(false);

  // Release Payment Modal State
  const [payoutTarget, setPayoutTarget] = useState<{
    assignment: AssignmentRecord;
    paymentType: 'advance' | 'balance';
  } | null>(null);
  const [payoutAmountKes, setPayoutAmountKes] = useState('');
  const [payoutProvider, setPayoutProvider] = useState<'wallet_escrow' | 'mpesa' | 'bank_transfer'>(
    'wallet_escrow'
  );
  const [payoutRef, setPayoutRef] = useState('');
  const [payoutNote, setPayoutNote] = useState('');
  const [payoutBusy, setPayoutBusy] = useState(false);
  const [retryingCreditId, setRetryingCreditId] = useState<string | null>(null);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    danger: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);

  const userByUid = useMemo(() => {
    const map = new Map<string, UserAccount>();
    for (const u of users) {
      map.set(u.uid, u);
    }
    return map;
  }, [users]);

  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of tasks) map.set(t.taskId, t);
    return map;
  }, [tasks]);

  useEffect(() => {
    if (subId === 'payment_gateway' || subId === 'dashboard') {
      apiFetch<{ paymentGateway: PaymentGatewayStatus }>('/api/v1/system/gateway-status')
        .then((res) => setGatewayStatus(res.paymentGateway))
        .catch(() => undefined);
    }
    if (subId === 'transactions' || subId === 'reconciliation' || subId === 'financial_reports') {
      fetchAdminPaymentTransactions()
        .then((rows) => setPaymentTransactions(rows))
        .catch(() => undefined);
    }
  }, [subId]);

  const summary = useMemo(() => {
    const verifiedTx = transactions.filter((t) => t.status === 'verified');
    const verifiedVolume = verifiedTx.reduce((acc, t) => acc + Number(t.amountKes || 0), 0);
    const platformFees = verifiedTx.reduce((acc, t) => acc + Number(t.platformFeeKes || 0), 0);
    const pendingWithdrawalKes = withdrawals
      .filter((w) => w.status === 'pending')
      .reduce((acc, w) => acc + Number(w.amountKes || 0), 0);
    const approvedWithdrawalKes = withdrawals
      .filter((w) => w.status === 'approved' || w.status === 'paid')
      .reduce((acc, w) => acc + Number(w.amountKes || 0), 0);
    const totalWalletBalances = wallets.reduce(
      (acc, w) => acc + Number(w.availableBalanceKes || 0),
      0
    );
    const totalJobFundedKes = tasks.reduce((acc, t) => acc + Number(t.fundedAmountKes || 0), 0);
    const totalAdvancesPaid = assignments.reduce((acc, a) => acc + Number(a.advancePaidKes || 0), 0);
    const totalBalancesPaid = assignments.reduce((acc, a) => acc + Number(a.finalPaidKes || 0), 0);
    const unreconciledCount = verifiedTx.filter((t) => !t.reconciled).length;
    return {
      verifiedVolume,
      platformFees,
      pendingWithdrawalKes,
      approvedWithdrawalKes,
      totalWalletBalances,
      totalJobFundedKes,
      totalAdvancesPaid,
      totalBalancesPaid,
      unreconciledCount,
    };
  }, [transactions, withdrawals, wallets, tasks, assignments]);

  const filteredTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      if (subId === 'client_payments' && t.type !== 'client_payment') return false;
      if (subId === 'deposits' && t.type !== 'deposit') return false;
      if (subId === 'platform_earnings' && t.type !== 'platform_fee' && !t.platformFeeKes) {
        return false;
      }
      if (subId === 'reconciliation' && t.status !== 'verified') return false;
      if (!q) return true;
      return (
        t.transactionId.toLowerCase().includes(q) ||
        t.userId.toLowerCase().includes(q) ||
        (t.providerRef || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, subId, search]);

  const filteredPaymentTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return paymentTransactions.filter((pt) => {
      if (!q) return true;
      return (
        pt.transactionId.toLowerCase().includes(q) ||
        pt.withdrawalId.toLowerCase().includes(q) ||
        pt.clientUid.toLowerCase().includes(q) ||
        (pt.clientName || '').toLowerCase().includes(q) ||
        pt.institutionName.toLowerCase().includes(q) ||
        (pt.providerReference || '').toLowerCase().includes(q)
      );
    });
  }, [paymentTransactions, search]);

  const filteredWithdrawals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return withdrawals.filter((w) => {
      if (subId === 'approved_withdrawals' && w.status !== 'approved' && w.status !== 'paid') {
        return false;
      }
      if (subId === 'pending_withdrawals' && w.status !== 'pending') return false;
      if (subId === 'rejected_withdrawals' && w.status !== 'rejected') return false;
      if (!q) return true;
      return (
        w.withdrawalId.toLowerCase().includes(q) ||
        (w.workerName || w.workerUid).toLowerCase().includes(q)
      );
    });
  }, [withdrawals, subId, search]);

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...tasks]
      .filter((t) => {
        if (t.status === 'removed') return false;
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          (t.clientName || t.clientId).toLowerCase().includes(q) ||
          t.taskId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  }, [tasks, search]);

  const filteredPayoutAssignments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...assignments]
      .filter((a) => {
        if (a.status === 'cancelled') return false;
        if (!q) return true;
        return (
          (a.taskTitle || a.taskId).toLowerCase().includes(q) ||
          (a.workerName || a.workerUid).toLowerCase().includes(q) ||
          a.assignmentId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  }, [assignments, search]);

  const financeLogs = useMemo(
    () =>
      [...activityLogs]
        .filter((l) => l.category === 'financial')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 6),
    [activityLogs]
  );

  const txPagination = usePaginatedList(filteredTransactions, 15);
  const wdPagination = usePaginatedList(filteredWithdrawals, 15);
  const walletPagination = usePaginatedList(wallets, 15);
  const jobsPagination = usePaginatedList(filteredJobs, 12);
  const payoutsPagination = usePaginatedList(filteredPayoutAssignments, 12);

  const handleFundJobSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fundingTask) return;
    setFeedback(null);
    setFundBusy(true);
    try {
      const amount = Math.round(Number(fundAmountKes || 0));
      if (amount < 1 || !fundProviderRef.trim()) {
        throw new Error('Provide a valid funding amount and payment reference.');
      }
      const res = await fundAdminJob(fundingTask.taskId, {
        amountKes: amount,
        fundingSource: fundSource,
        payerName: fundPayerName.trim() || fundingTask.clientName || adminProfile?.displayName,
        providerRef: fundProviderRef.trim(),
        note: fundNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Job "${res.task.title}" funded KES ${amount.toLocaleString()} (Ref: ${res.fundingRecord.providerRef}).`,
      });
      setFundingTask(null);
      setFundAmountKes('');
      setFundProviderRef('');
      setFundNote('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Job funding failed.' });
    } finally {
      setFundBusy(false);
    }
  };

  const handleReleasePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutTarget) return;
    setFeedback(null);
    setPayoutBusy(true);
    try {
      const { assignment, paymentType } = payoutTarget;
      const amount = Math.round(Number(payoutAmountKes || 0));
      if (amount < 1) {
        throw new Error('Payout amount must be at least KES 1.');
      }
      const res = await releaseAssignmentPayment(assignment.assignmentId, {
        paymentType,
        amountKes: amount,
        provider: payoutProvider,
        providerRef: payoutRef.trim() || undefined,
        note: payoutNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `${
          paymentType === 'advance' ? 'Advance' : 'Final balance'
        } payment released (${formatKes(amount)}) across ${res.transactions.length} wallet transaction(s).`,
      });
      setPayoutTarget(null);
      setPayoutRef('');
      setPayoutNote('');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to release worker payment.',
      });
    } finally {
      setPayoutBusy(false);
    }
  };

  const approvedAutoCreditAssignments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments
      .filter((a) => {
        const isApproved =
          a.supervisionStatus === 'approved' ||
          a.status === 'approved' ||
          a.status === 'completed';
        const needsAttention =
          a.walletCreditStatus === 'credit_failed' ||
          a.walletCreditStatus === 'pending_credit' ||
          (isApproved && !a.finalTxId && Number(a.agreedAmountKes || 0) > Number(a.advancePaidKes || 0) + Number(a.finalPaidKes || 0));
        const isCredited = a.walletCreditStatus === 'credited';
        if (!needsAttention && !isCredited) return false;
        if (!q) return true;
        return [
          a.assignmentId,
          a.taskId,
          a.taskTitle || '',
          a.workerName || '',
          a.workerUid || '',
          a.walletCreditRef || '',
          a.walletCreditTxId || '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const aFailed = a.walletCreditStatus === 'credit_failed' ? 0 : a.walletCreditStatus === 'credited' ? 2 : 1;
        const bFailed = b.walletCreditStatus === 'credit_failed' ? 0 : b.walletCreditStatus === 'credited' ? 2 : 1;
        if (aFailed !== bFailed) return aFailed - bFailed;
        return String(b.walletCreditedAt || b.approvedAt || b.updatedAt || '').localeCompare(
          String(a.walletCreditedAt || a.approvedAt || a.updatedAt || '')
        );
      });
  }, [assignments, search]);

  const handleRetryAutoCredit = async (assignment: AssignmentRecord) => {
    setFeedback(null);
    setRetryingCreditId(assignment.assignmentId);
    try {
      const res = await retryAssignmentAutoCredit(assignment.assignmentId);
      setFeedback({
        type: 'ok',
        text: `Wallet credited automatically (${formatKes(Number(res.walletCredit.amountKes || 0))}, Ref: ${
          res.walletCredit.providerRef || res.walletCredit.transactionId || 'verified'
        }).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to retry automatic wallet credit.',
      });
    } finally {
      setRetryingCreditId(null);
    }
  };

  const handleWithdrawalDecision = (
    wd: WithdrawalRequest,
    decision: 'approved' | 'rejected'
  ) => {
    if (!adminProfile) return;
    setConfirmState({
      open: true,
      title: `${decision === 'approved' ? 'Approve' : 'Reject'} Withdrawal · ${formatKes(wd.amountKes)}`,
      description: `Confirm ${decision} decision for ${wd.workerName || wd.workerUid}. Server-side idempotency prevents duplicate processing and records an immutable financial audit entry.`,
      danger: decision === 'rejected',
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          await reviewWithdrawalRequest(adminProfile, wd.withdrawalId, decision, reason);
          setFeedback({
            type: 'ok',
            text: `Withdrawal ${wd.withdrawalId} processed (${decision}).`,
          });
        } catch (err) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Failed to process withdrawal',
          });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleExportCsv = () => {
    exportRecordsToCsv(
      `swas-tasks-financial-report-${new Date().toISOString().slice(0, 10)}.csv`,
      ['TransactionID', 'UserID', 'Type', 'AmountKES', 'FeeKES', 'Status', 'ProviderRef', 'Reconciled', 'CreatedAt'],
      transactions.map((t) => [
        t.transactionId,
        t.userId,
        t.type,
        t.amountKes,
        t.platformFeeKes || 0,
        t.status,
        t.providerRef || '',
        Boolean(t.reconciled),
        t.createdAt,
      ])
    );
  };

  const isWithdrawalView = [
    'withdrawal_requests',
    'approved_withdrawals',
    'pending_withdrawals',
    'rejected_withdrawals',
  ].includes(subId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">Finance Control (KES)</h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Job funding reserves, flexible advance &amp; balance payouts, verified KES ledger, worker wallets, and reconciliation.
          </p>
        </div>

        <div className="no-print flex items-center gap-2">
          {hasAction('export') ? (
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-white bg-[#102B50] hover:bg-[#172B46] rounded-md whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Financial Report
          </button>
        </div>
      </div>

      <div className="no-print flex items-center gap-1.5 overflow-x-auto pb-1">
        {subdepartments.map((sub) => (
          <button
            key={sub.id}
            type="button"
            onClick={() => onSelectSub(sub.id)}
            className={`px-3 py-1.5 typo-nav rounded-md whitespace-nowrap transition-colors shrink-0 ${
              subId === sub.id
                ? 'bg-[#1265C8] text-white'
                : 'bg-white border border-slate-200 text-[#172B46] hover:bg-[#E9F2FF]'
            }`}
          >
            {sub.label}
          </button>
        ))}
      </div>

      {feedback ? (
        <div
          className={`p-3 rounded-md typo-meta border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {[
        'financial_overview',
        'client_withdrawals',
        'pending_client_reviews',
        'approved_client_withdrawals',
        'rejected_client_withdrawals',
        'processing_client_payments',
        'completed_client_payments',
        'failed_client_payments',
        'client_wallets',
        'client_payout_methods',
      ].includes(subId) ? (
        <ClientWithdrawalsControlPanel subId={subId} wallets={wallets} />
      ) : subId === 'paystack_activations' ? (
        <PaystackActivationPaymentsPanel />
      ) : subId === 'fees_charges' ? (
        <FeesChargesManagerPanel />
      ) : [
          'payment_gateways',
          'reconciliation_runs',
          'gateway_logs',
          'audit_logs',
          'financial_settings',
        ].includes(subId) ? (
        <PaymentGatewayManagerPanel subId={subId} />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Verified Payment Volume</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {formatKes(summary.verifiedVolume)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Job Reserves Funded</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#1265C8]">
                {formatKes(summary.totalJobFundedKes)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Advances / Balances Disbursed</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#15966B]">
                {formatKes(summary.totalAdvancesPaid + summary.totalBalancesPaid)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Pending Withdrawals</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#E6A23C]">
                {formatKes(summary.pendingWithdrawalKes)}
              </p>
            </div>
          </div>

          {subId === 'job_funding' ? (
        <div className="space-y-6">
          <div className="no-print bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search jobs by title, client, or ID..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="typo-card-heading text-[#172B46]">Job Funding Control &amp; Payment Terms</h2>
                <p className="typo-meta text-[#75869D]">
                  Verify funding reserves against job budgets before advances or final balances are released.
                </p>
              </div>
              {!canFundJob ? (
                <span className="typo-small text-[#B7791F]">Read-only (requires job.fund)</span>
              ) : null}
            </div>
            {jobsPagination.pagedItems.length === 0 ? (
              <EmptyState
                title="No Jobs Available"
                description="Jobs created by clients or administrators will appear here for funding and reconciliation."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-4 py-3 font-medium">Job &amp; Payer</th>
                        <th className="px-4 py-3 font-medium">Payment Arrangement</th>
                        <th className="px-4 py-3 font-medium text-right">Budget</th>
                        <th className="px-4 py-3 font-medium text-right">Funded</th>
                        <th className="px-4 py-3 font-medium">Funding Status</th>
                        <th className="px-4 py-3 font-medium text-right">Funding Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {jobsPagination.pagedItems.map((t) => {
                        const rem = Math.max(0, Number(t.budgetKes || 0) - Number(t.fundedAmountKes || 0));
                        return (
                          <tr key={t.taskId} className="hover:bg-slate-50">
                            <td className="px-4 py-3">
                              <p className="font-medium text-[#172B46]">{t.title}</p>
                              <p className="typo-small text-[#75869D]">
                                {t.clientName || t.clientId} · <span className="font-mono">{t.taskId}</span>
                              </p>
                            </td>
                            <td className="px-4 py-3 typo-meta">
                              <p className="font-medium text-[#172B46]">
                                {formatArrangementLabel(t.paymentArrangement)}
                              </p>
                              <p className="typo-small text-[#75869D] tabular-nums">
                                Adv: KES {Number(t.advanceAmountKes || 0).toLocaleString()} · Bal: KES{' '}
                                {Number(t.remainingBalanceKes ?? t.budgetKes).toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums font-medium text-[#172B46]">
                              {formatKes(t.budgetKes)}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-[#15966B]">
                              {formatKes(t.fundedAmountKes || 0)}
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={t.fundingStatus || 'unfunded'} />
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              {canFundJob ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFundingTask(t);
                                    setFundAmountKes(String(rem > 0 ? rem : t.budgetKes));
                                    setFundPayerName(t.clientName || 'SWAS TASKS Reserve');
                                    setFundProviderRef(`FND-${Date.now().toString().slice(-6)}`);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-[#15966B] hover:bg-[#102B50] rounded"
                                >
                                  <Banknote className="w-3.5 h-3.5" />
                                  {rem > 0 ? 'Fund Job' : 'Add Funding'}
                                </button>
                              ) : (
                                <span className="typo-small text-[#75869D]">Restricted</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  page={jobsPagination.page}
                  pageSize={jobsPagination.pageSize}
                  totalItems={jobsPagination.totalItems}
                  totalPages={jobsPagination.totalPages}
                  onPageChange={jobsPagination.setPage}
                  onPageSizeChange={jobsPagination.setPageSize}
                />
              </>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="typo-card-heading text-[#172B46]">Verified Job Funding Records</h3>
            </div>
            {jobFundingRecords.length === 0 ? (
              <EmptyState
                title="No Job Funding Records Yet"
                description="Verified job funding entries appear here with immutable payment references."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Funding ID / Ref</th>
                      <th className="px-4 py-3 font-medium">Job</th>
                      <th className="px-4 py-3 font-medium">Source &amp; Payer</th>
                      <th className="px-4 py-3 font-medium text-right">Amount</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Recorded</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...jobFundingRecords]
                      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
                      .slice(0, 20)
                      .map((rec) => (
                        <tr key={rec.fundingId}>
                          <td className="px-4 py-3 font-mono typo-meta text-[#172B46]">
                            <p>{rec.fundingId}</p>
                            <p className="typo-small text-[#75869D]">{rec.providerRef}</p>
                          </td>
                          <td className="px-4 py-3 font-medium text-[#172B46]">{rec.taskTitle}</td>
                          <td className="px-4 py-3 typo-meta text-[#75869D]">
                            <span className="capitalize">{rec.fundingSource.replace(/_/g, ' ')}</span> ·{' '}
                            {rec.payerName}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums font-medium text-[#15966B]">
                            {formatKes(rec.amountKes)}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={rec.status} />
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums typo-meta text-[#75869D]">
                            {new Date(rec.createdAt).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : subId === 'advance_balance_payouts' ? (
        <div className="space-y-4">
          <div className="no-print bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search assignments by job title, worker, or ID..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          {approvedAutoCreditAssignments.length > 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="typo-card-heading text-[#172B46]">
                    Automatic Task Approval Wallet Credits ({approvedAutoCreditAssignments.length})
                  </h2>
                  <p className="typo-meta text-[#75869D]">
                    Approved tasks auto-credit the recipient&apos;s SWAS wallet once without duplicates. Failed credits retain approval and can be retried safely.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Task / Recipient</th>
                      <th className="px-4 py-3 font-medium">Reference / Tx</th>
                      <th className="px-4 py-3 font-medium text-right">Amount</th>
                      <th className="px-4 py-3 font-medium">Credit Status</th>
                      <th className="px-4 py-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {approvedAutoCreditAssignments.slice(0, 20).map((a) => {
                      const parentTask = taskById.get(a.taskId);
                      const creditAmt =
                        a.walletCreditAmountKes ||
                        Math.max(
                          0,
                          Number(a.agreedAmountKes || parentTask?.budgetKes || 0) -
                            Number(a.advancePaidKes || 0) -
                            Number(a.finalPaidKes || 0)
                        );
                      const isCredited = a.walletCreditStatus === 'credited';
                      const isFailed = a.walletCreditStatus === 'credit_failed';
                      return (
                        <tr key={`ac_${a.assignmentId}`} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <p className="font-medium text-[#172B46]">{a.taskTitle || a.assignmentId}</p>
                            <p className="typo-small text-[#75869D]">
                              {a.workerName || a.workerUid}
                              {a.allocationType === 'client_bid' ? ' · Client Bidder' : ''}
                            </p>
                          </td>
                          <td className="px-4 py-3 font-mono typo-meta text-[#1265C8]">
                            <p>{a.walletCreditRef || '—'}</p>
                            {a.walletCreditTxId ? (
                              <p className="typo-small text-[#75869D]">{a.walletCreditTxId}</p>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums font-medium text-[#172B46]">
                            {formatKes(creditAmt)}
                          </td>
                          <td className="px-4 py-3">
                            {isCredited ? (
                              <span className="text-[11px] font-semibold text-[#15966B]">
                                Credited {a.walletCreditedAt ? `· ${new Date(a.walletCreditedAt).toLocaleDateString()}` : ''}
                              </span>
                            ) : isFailed ? (
                              <div>
                                <span className="text-[11px] font-semibold text-[#C63D3D]">Credit Failed</span>
                                {a.walletCreditError ? (
                                  <p className="text-[11px] text-[#75869D] max-w-[260px] truncate" title={a.walletCreditError}>
                                    {a.walletCreditError}
                                  </p>
                                ) : null}
                              </div>
                            ) : (
                              <span className="text-[11px] font-semibold text-[#B7791F]">Pending Auto-Credit</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {!isCredited && canPayJob ? (
                              <button
                                type="button"
                                disabled={retryingCreditId === a.assignmentId}
                                onClick={() => void handleRetryAutoCredit(a)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-[#1265C8] text-white text-[12px] font-semibold hover:bg-[#0f54a8] cursor-pointer disabled:opacity-50"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${retryingCreditId === a.assignmentId ? 'animate-spin' : ''}`} />
                                {retryingCreditId === a.assignmentId ? 'Crediting...' : 'Retry Auto-Credit'}
                              </button>
                            ) : isCredited ? (
                              <span className="text-[11px] text-[#75869D]">Verified</span>
                            ) : (
                              <span className="text-[11px] text-[#75869D]">Requires job.pay</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Advance &amp; Post-Approval Balance Disbursements
                </h2>
                <p className="typo-meta text-[#75869D]">
                  Payouts enforce job funding coverage, payment arrangement rules, and supervisor approval gates.
                </p>
              </div>
              {!canPayJob ? (
                <span className="typo-small text-[#B7791F]">Read-only (requires job.pay)</span>
              ) : null}
            </div>
            {payoutsPagination.pagedItems.length === 0 ? (
              <EmptyState
                title="No Assignments Ready for Payout"
                description="Allocated worker or team assignments appear here for advance and final balance settlement."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-4 py-3 font-medium">Assignment / Recipient</th>
                        <th className="px-4 py-3 font-medium">Payment Terms</th>
                        <th className="px-4 py-3 font-medium">Supervision &amp; Funding</th>
                        <th className="px-4 py-3 font-medium text-right">Paid / Remaining</th>
                        <th className="px-4 py-3 font-medium text-right">Disburse</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {payoutsPagination.pagedItems.map((a) => {
                        const parentTask = taskById.get(a.taskId);
                        const taskFunded = Number(
                          parentTask?.fundedAmountKes ?? a.fundedAmountKes ?? 0
                        );
                        const advPaid = Number(a.advancePaidKes || 0);
                        const finalPaid = Number(a.finalPaidKes || 0);
                        const remaining = Math.max(0, Number(a.agreedAmountKes || 0) - advPaid - finalPaid);
                        const advConfigured = Number(
                          a.advanceAmountKes ?? parentTask?.advanceAmountKes ?? 0
                        );
                        const isApproved =
                          a.supervisionStatus === 'approved' ||
                          a.status === 'approved' ||
                          a.status === 'completed';
                        const approvalGateMet = !a.approvalRequired || isApproved;

                        const showAdvanceBtn =
                          canPayJob &&
                          a.paymentArrangement !== 'post_approval' &&
                          !a.advanceTxId &&
                          advConfigured > 0;
                        const showBalanceBtn = canPayJob && !a.finalTxId && remaining > 0;

                        return (
                          <tr key={a.assignmentId} className="hover:bg-slate-50">
                            <td className="px-4 py-3">
                              <p className="font-medium text-[#172B46]">
                                {a.taskTitle || a.assignmentId}
                              </p>
                              <p className="typo-small text-[#75869D]">
                                {a.allocationType === 'team'
                                  ? `${a.teamName || 'Team'} (${a.teamMembers?.length || 1} members)`
                                  : a.workerName || a.workerUid}
                              </p>
                            </td>
                            <td className="px-4 py-3 typo-meta">
                              <p className="font-medium text-[#172B46]">
                                {formatArrangementLabel(a.paymentArrangement)}
                              </p>
                              <p className="typo-small text-[#75869D] tabular-nums">
                                Agreed: KES {Number(a.agreedAmountKes).toLocaleString()} · Adv Target: KES{' '}
                                {advConfigured.toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3 space-y-1">
                              <div>
                                <StatusText status={a.supervisionStatus || 'pending_start'} />
                              </div>
                              <p className="typo-small text-[#75869D] tabular-nums">
                                Job Funded: KES {taskFunded.toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums typo-meta">
                              <p className="text-[#15966B]">
                                Paid: KES {(advPaid + finalPaid).toLocaleString()}
                              </p>
                              <p className="text-[#172B46] font-medium">
                                Rem: KES {remaining.toLocaleString()}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                              {showAdvanceBtn ? (
                                <button
                                  type="button"
                                  disabled={taskFunded < advPaid + finalPaid + advConfigured}
                                  title={
                                    taskFunded < advPaid + finalPaid + advConfigured
                                      ? 'Fund the job reserve before releasing advance'
                                      : 'Release advance payment'
                                  }
                                  onClick={() => {
                                    setPayoutTarget({ assignment: a, paymentType: 'advance' });
                                    setPayoutAmountKes(String(advConfigured));
                                    setPayoutRef(`ADV-${Date.now().toString().slice(-6)}`);
                                  }}
                                  className="px-2.5 py-1 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded disabled:opacity-40"
                                >
                                  Release Advance
                                </button>
                              ) : null}
                              {showBalanceBtn ? (
                                <button
                                  type="button"
                                  disabled={
                                    !approvalGateMet || taskFunded < advPaid + finalPaid + remaining
                                  }
                                  title={
                                    !approvalGateMet
                                      ? 'Work completion approval required before balance payout'
                                      : taskFunded < advPaid + finalPaid + remaining
                                      ? 'Fund the job reserve before releasing final balance'
                                      : 'Release remaining balance'
                                  }
                                  onClick={() => {
                                    setPayoutTarget({ assignment: a, paymentType: 'balance' });
                                    setPayoutAmountKes(String(remaining));
                                    setPayoutRef(`BAL-${Date.now().toString().slice(-6)}`);
                                  }}
                                  className="px-2.5 py-1 text-xs font-semibold text-white bg-[#15966B] hover:bg-[#102B50] rounded disabled:opacity-40"
                                >
                                  Release Balance
                                </button>
                              ) : null}
                              {!showAdvanceBtn && !showBalanceBtn ? (
                                <StatusText status={a.fundingStatus || (remaining === 0 ? 'settled' : 'unfunded')} />
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  page={payoutsPagination.page}
                  pageSize={payoutsPagination.pageSize}
                  totalItems={payoutsPagination.totalItems}
                  totalPages={payoutsPagination.totalPages}
                  onPageChange={payoutsPagination.setPage}
                  onPageSizeChange={payoutsPagination.setPageSize}
                />
              </>
            )}
          </div>
        </div>
      ) : subId === 'dashboard' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h2 className="typo-card-heading text-[#172B46]">Treasury &amp; Payout Review Queues</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'job_funding',
                  label: 'Job Funding & Reserves',
                  value: `${tasks.filter((t) => (t.fundingStatus || 'unfunded') !== 'settled').length} active`,
                  icon: Banknote,
                },
                {
                  id: 'advance_balance_payouts',
                  label: 'Advance & Balance Payouts',
                  value: `${assignments.filter((a) => a.status !== 'cancelled' && !a.finalTxId).length} open`,
                  icon: CreditCard,
                },
                {
                  id: 'pending_withdrawals',
                  label: 'Pending Withdrawals',
                  value: `${withdrawals.filter((w) => w.status === 'pending').length}`,
                  icon: Clock,
                },
                {
                  id: 'reconciliation',
                  label: 'Unreconciled Verified Tx',
                  value: `${summary.unreconciledCount}`,
                  icon: CheckCircle2,
                },
                {
                  id: 'worker_wallets',
                  label: 'Active Worker Wallets',
                  value: `${wallets.length}`,
                  icon: Wallet,
                },
                {
                  id: 'payment_gateway',
                  label: 'M-Pesa Daraja Gateway',
                  value: gatewayStatus?.mpesaConfigured ? 'Configured' : 'Not Configured',
                  icon: ShieldCheck,
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onSelectSub(card.id)}
                    className="p-4 rounded-md border border-slate-200 hover:border-[#1265C8] hover:bg-[#E9F2FF]/40 text-left flex items-center justify-between transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <Icon className="w-4 h-4 text-[#1265C8]" />
                      <div>
                        <p className="typo-body font-medium text-[#172B46]">{card.label}</p>
                        <p className="typo-meta text-[#75869D]">Open panel</p>
                      </div>
                    </div>
                    <span className="tabular-nums typo-body font-semibold text-[#172B46]">
                      {card.value}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h2 className="typo-card-heading text-[#172B46]">Recent Financial Audits</h2>
            {financeLogs.length === 0 ? (
              <p className="typo-meta text-[#75869D]">No financial review audits recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {financeLogs.map((l) => (
                  <div key={l.eventId} className="py-2.5 typo-meta">
                    <p className="font-medium text-[#172B46]">{l.action}</p>
                    <p className="font-mono text-[#75869D] truncate">{l.affectedRecord}</p>
                    <p className="typo-small tabular-nums text-[#75869D] mt-0.5">
                      {new Date(l.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subId === 'financial_reports' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileBarChart2 className="w-5 h-5 text-[#1265C8]" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  KES Financial &amp; Reconciliation Report
                </h2>
                <p className="typo-meta text-[#75869D]">
                  Verified ledger totals computed strictly from Cloud Firestore records.
                </p>
              </div>
            </div>
            <div className="no-print flex items-center gap-2">
              {hasAction('export') ? (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-white bg-[#1265C8] rounded-md"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Ledger CSV
                </button>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 typo-body">
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Verified Inflow Volume</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {formatKes(summary.verifiedVolume)}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Approved / Paid Withdrawals</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#15966B]">
                {formatKes(summary.approvedWithdrawalKes)}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Unreconciled Verified Entries</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#E6A23C]">
                {summary.unreconciledCount}
              </p>
            </div>
          </div>
        </div>
      ) : subId === 'payment_gateway' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#1265C8] shrink-0 mt-0.5" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Payment Gateway Integration (Safaricom M-Pesa Daraja)
                </h2>
                <p className="mt-1 typo-body text-[#75869D]">
                  Unverified payments are never marked successful. Daraja Consumer Key, Consumer Secret,
                  Shortcode, Passkey, and Callback URL must be set in server-side environment variables
                  before enabling live STK Push or B2C disbursements.
                </p>
              </div>
            </div>
            <StatusText
              status={gatewayStatus?.mpesaConfigured ? 'active' : 'warning'}
              label={gatewayStatus?.mpesaConfigured ? 'Configured' : 'Not Configured'}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200 typo-meta">
            <div className="p-3.5 rounded-md bg-[#F3F6FA] border border-slate-200">
              <p className="font-semibold text-[#172B46]">Provider &amp; Environment</p>
              <p className="mt-1 text-[#75869D]">
                {gatewayStatus?.mpesaProvider || 'Safaricom M-Pesa Daraja'} (
                <span className="font-mono">{gatewayStatus?.mpesaEnvironment || 'sandbox'}</span>)
              </p>
            </div>
            <div className="p-3.5 rounded-md bg-[#F3F6FA] border border-slate-200">
              <p className="font-semibold text-[#172B46]">Settlement Currency</p>
              <p className="mt-1 text-[#75869D]">
                {gatewayStatus?.currency || 'KES'} (Kenyan Shillings)
              </p>
            </div>
            <div className="p-3.5 rounded-md bg-[#F3F6FA] border border-slate-200">
              <p className="font-semibold text-[#172B46]">Wallet Mutation Protection</p>
              <p className="mt-1 text-[#15966B] font-medium">
                Direct admin balance editing blocked by Firestore rules
              </p>
            </div>
          </div>
        </div>
      ) : subId === 'worker_wallets' ? (
        wallets.length === 0 ? (
          <EmptyState
            title="No Worker Wallets Recorded"
            description="Worker KES wallet ledgers appear automatically when workers register and earn verified payouts."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Worker</th>
                  <th className="px-4 py-3 font-medium text-right">Available (KES)</th>
                  <th className="px-4 py-3 font-medium text-right">Pending Escrow (KES)</th>
                  <th className="px-4 py-3 font-medium text-right">Total Earned (KES)</th>
                  <th className="px-4 py-3 font-medium text-right">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {walletPagination.pagedItems.map((w) => (
                  <tr key={w.walletId}>
                    <td className="px-4 py-3 font-medium text-[#172B46]">{w.ownerName || w.ownerUid}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatKes(w.availableBalanceKes)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-[#75869D]">
                      {formatKes(w.pendingEscrowKes)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-[#15966B]">
                      {formatKes(w.totalEarnedKes)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums typo-meta text-[#75869D]">
                      {new Date(w.updatedAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <TablePagination
              page={walletPagination.page}
              pageSize={walletPagination.pageSize}
              totalItems={walletPagination.totalItems}
              totalPages={walletPagination.totalPages}
              onPageChange={walletPagination.setPage}
              onPageSizeChange={walletPagination.setPageSize}
            />
          </div>
        )
      ) : isWithdrawalView ? (
        <div className="space-y-4">
          <div className="no-print bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search withdrawals by ID or worker..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>
          {filteredWithdrawals.length === 0 ? (
            <EmptyState
              title="No Withdrawal Requests"
              description="Worker KES withdrawal requests matching this filter will appear here for authorized review."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Request ID</th>
                    <th className="px-4 py-3 font-medium">Worker</th>
                    <th className="px-4 py-3 font-medium">Destination</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {wdPagination.pagedItems.map((wd) => (
                    <tr key={wd.withdrawalId}>
                      <td className="px-4 py-3 font-mono typo-meta text-[#172B46]">{wd.withdrawalId}</td>
                      <td className="px-4 py-3 font-medium text-[#172B46]">
                        {wd.workerName || wd.workerUid}
                      </td>
                      <td className="px-4 py-3 typo-meta text-[#75869D] uppercase">
                        {wd.destinationType} {wd.destinationMasked ? `· ${wd.destinationMasked}` : ''}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatKes(wd.amountKes)}</td>
                      <td className="px-4 py-3">
                        <StatusText status={wd.status} />
                      </td>
                      <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        {hasAction('approve') && wd.status === 'pending' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleWithdrawalDecision(wd, 'approved')}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => handleWithdrawalDecision(wd, 'rejected')}
                              className="text-xs font-medium text-[#D34552] hover:underline"
                            >
                              Reject
                            </button>
                          </>
                        ) : (
                          <span className="typo-meta text-[#75869D]">
                            {wd.reviewedBy ? 'Reviewed' : 'Locked'}
                          </span>
                        )}
                        {(() => {
                          const worker = userByUid.get(wd.workerUid);
                          if (!canEmail || !worker?.email) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setEmailDefaults({
                                  subject: `Withdrawal Request Update (${wd.withdrawalId})`,
                                  body: `Hello ${worker.fullName},\n\nRegarding your withdrawal request ${wd.withdrawalId} for ${formatKes(
                                    wd.amountKes
                                  )} (status: ${wd.status}):\n\n`,
                                });
                                setEmailTarget({
                                  name: worker.fullName,
                                  email: worker.email,
                                  uid: worker.uid,
                                  recipientType: 'worker',
                                  sourceRecord: `withdrawals/${wd.withdrawalId}`,
                                  vars: {
                                    client_name: worker.fullName,
                                    first_name: worker.fullName.split(' ')[0] || worker.fullName,
                                    email: worker.email,
                                    account_id: worker.uid,
                                    account_status: wd.status,
                                  },
                                });
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              <Mail className="w-3 h-3" />
                              Email
                            </button>
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <TablePagination
                page={wdPagination.page}
                pageSize={wdPagination.pageSize}
                totalItems={wdPagination.totalItems}
                totalPages={wdPagination.totalPages}
                onPageChange={wdPagination.setPage}
                onPageSizeChange={wdPagination.setPageSize}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="no-print bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search KES transactions by ID, user, or provider reference..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          {subId === 'transactions' && approvedAutoCreditAssignments.length > 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <h2 className="typo-card-heading text-[#172B46]">
                  Automatic Task Approval Credits ({approvedAutoCreditAssignments.length})
                </h2>
                <button
                  type="button"
                  onClick={() => onSelectSub('advance_balance_payouts')}
                  className="text-[12px] font-semibold text-[#1265C8] hover:underline cursor-pointer"
                >
                  Open Payout &amp; Retry Queue
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Task / Recipient</th>
                      <th className="px-4 py-2.5 font-medium">Reference</th>
                      <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {approvedAutoCreditAssignments.slice(0, 10).map((a) => {
                      const isCredited = a.walletCreditStatus === 'credited';
                      const isFailed = a.walletCreditStatus === 'credit_failed';
                      return (
                        <tr key={`tx_ac_${a.assignmentId}`} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5">
                            <p className="font-medium text-[#172B46]">{a.taskTitle || a.assignmentId}</p>
                            <p className="typo-small text-[#75869D]">{a.workerName || a.workerUid}</p>
                          </td>
                          <td className="px-4 py-2.5 font-mono typo-meta text-[#1265C8]">
                            {a.walletCreditRef || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums font-medium text-[#15966B]">
                            {formatKes(Number(a.walletCreditAmountKes || a.agreedAmountKes || 0))}
                          </td>
                          <td className="px-4 py-2.5">
                            {isCredited ? (
                              <span className="text-[11px] font-semibold text-[#15966B]">Wallet Credited</span>
                            ) : isFailed ? (
                              <span className="text-[11px] font-semibold text-[#C63D3D]">Retry Needed</span>
                            ) : (
                              <span className="text-[11px] font-semibold text-[#B7791F]">Pending Credit</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {subId === 'transactions' && filteredPaymentTransactions.length > 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="typo-card-heading text-[#172B46]">Client Payout Settlements ({filteredPaymentTransactions.length})</h2>
                <span className="typo-meta text-[#75869D]">Verified Gateway &amp; Finance Payout Transactions</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Transaction / Request</th>
                      <th className="px-4 py-3 font-medium">Client</th>
                      <th className="px-4 py-3 font-medium">Institution</th>
                      <th className="px-4 py-3 font-medium">Provider Ref</th>
                      <th className="px-4 py-3 font-medium text-right">Net Payout</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPaymentTransactions.slice(0, 30).map((pt) => (
                      <tr key={pt.transactionId} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-mono typo-meta text-[#172B46]">
                          <p>{pt.transactionId}</p>
                          <p className="typo-small text-[#75869D]">{pt.withdrawalId}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{pt.clientName || pt.clientUid}</p>
                          <p className="font-mono text-[11px] text-[#75869D]">{pt.clientUid}</p>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <p className="font-medium text-[#172B46]">{pt.institutionName}</p>
                          <p className="font-mono text-[11px] text-[#75869D]">{pt.destinationMasked}</p>
                        </td>
                        <td className="px-4 py-3 font-mono typo-meta text-[#1265C8]">
                          {pt.providerReference || '—'}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium text-[#15966B]">
                          {formatKes(pt.netAmountKes)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={pt.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {filteredTransactions.length === 0 && (subId !== 'transactions' || filteredPaymentTransactions.length === 0) ? (
            <EmptyState
              title="No Financial Transactions Recorded"
              description="Verified KES job fundings, advance payments, balance settlements, and deposits will appear here."
            />
          ) : filteredTransactions.length > 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Transaction ID</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Provider Ref</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Reconciled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {txPagination.pagedItems.map((t) => (
                    <tr key={t.transactionId}>
                      <td className="px-4 py-3 font-mono typo-meta text-[#172B46]">{t.transactionId}</td>
                      <td className="px-4 py-3 capitalize text-[#172B46]">{t.type.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-3 font-mono typo-meta text-[#75869D]">{t.providerRef || '—'}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatKes(t.amountKes)}</td>
                      <td className="px-4 py-3">
                        <StatusText status={t.status} />
                      </td>
                      <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                        {adminProfile && hasAction('update') && t.status === 'verified' ? (
                          <button
                            type="button"
                            onClick={() =>
                              void toggleTransactionReconciled(
                                adminProfile,
                                t.transactionId,
                                !t.reconciled
                              )
                            }
                            className={`text-xs font-medium hover:underline ${
                              t.reconciled ? 'text-[#15966B]' : 'text-[#1265C8]'
                            }`}
                          >
                            {t.reconciled ? 'Reconciled' : 'Mark Reconciled'}
                          </button>
                        ) : (
                          <span className="text-xs text-[#75869D]">{t.reconciled ? 'Yes' : 'No'}</span>
                        )}
                        {(() => {
                          const user = userByUid.get(t.userId);
                          if (!canEmail || !user?.email) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setEmailDefaults({
                                  subject: `Transaction Notice (${t.transactionId})`,
                                  body: `Hello ${user.fullName},\n\nThis is a finance update regarding transaction ${
                                    t.transactionId
                                  } (${formatKes(t.amountKes)}, status: ${t.status}):\n\n`,
                                });
                                setEmailTarget({
                                  name: user.fullName,
                                  email: user.email,
                                  uid: user.uid,
                                  recipientType: user.role === 'client' ? 'client' : 'worker',
                                  sourceRecord: `transactions/${t.transactionId}`,
                                  vars: {
                                    client_name: user.fullName,
                                    first_name: user.fullName.split(' ')[0] || user.fullName,
                                    email: user.email,
                                    account_id: user.uid,
                                    account_status: t.status,
                                  },
                                });
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              <Mail className="w-3 h-3" />
                              Email
                            </button>
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <TablePagination
                page={txPagination.page}
                pageSize={txPagination.pageSize}
                totalItems={txPagination.totalItems}
                totalPages={txPagination.totalPages}
                onPageChange={txPagination.setPage}
                onPageSizeChange={txPagination.setPageSize}
              />
            </div>
          ) : null}
        </div>
      )}
        </>
      )}

      {/* Fund Job Modal (job.fund Only) */}
      {fundingTask && canFundJob ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleFundJobSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">Record Verified Job Funding</h3>
              <button
                type="button"
                onClick={() => setFundingTask(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-0.5">
              <p className="font-semibold text-[#172B46]">{fundingTask.title}</p>
              <p className="text-[#75869D]">
                Budget: {formatKes(fundingTask.budgetKes)} · Funded: {formatKes(fundingTask.fundedAmountKes || 0)}
              </p>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Amount (KES)</label>
              <input
                type="number"
                required
                min={1}
                value={fundAmountKes}
                onChange={(e) => setFundAmountKes(e.target.value)}
                className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Funding Source</label>
              <select
                value={fundSource}
                onChange={(e) =>
                  setFundSource(
                    e.target.value as 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer'
                  )
                }
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="platform_reserve">Platform Reserve</option>
                <option value="client_wallet">Client Wallet</option>
                <option value="mpesa">M-Pesa</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Payer Name</label>
              <input
                type="text"
                required
                value={fundPayerName}
                onChange={(e) => setFundPayerName(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Provider / Ledger Reference</label>
              <input
                type="text"
                required
                value={fundProviderRef}
                onChange={(e) => setFundProviderRef(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Note (Optional)</label>
              <input
                type="text"
                value={fundNote}
                onChange={(e) => setFundNote(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setFundingTask(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={fundBusy}
                className="px-4 py-2 typo-button text-white bg-[#15966B] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {fundBusy ? 'Recording...' : 'Confirm Funding'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Release Advance / Balance Payment Modal (job.pay Only) */}
      {payoutTarget && canPayJob ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleReleasePaymentSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">
                {payoutTarget.paymentType === 'advance'
                  ? 'Release Worker Advance Payment'
                  : 'Release Post-Approval Balance'}
              </h3>
              <button
                type="button"
                onClick={() => setPayoutTarget(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-1">
              <p className="font-semibold text-[#172B46]">
                {payoutTarget.assignment.taskTitle || payoutTarget.assignment.assignmentId}
              </p>
              <p className="text-[#75869D]">
                Recipient:{' '}
                {payoutTarget.assignment.allocationType === 'team'
                  ? `${payoutTarget.assignment.teamName || 'Team'} (${
                      payoutTarget.assignment.teamMembers?.length || 1
                    } workers)`
                  : payoutTarget.assignment.workerName || payoutTarget.assignment.workerUid}
              </p>
              {payoutTarget.assignment.allocationType === 'team' &&
              payoutTarget.assignment.teamMembers &&
              payoutTarget.assignment.teamMembers.length > 1 ? (
                <div className="pt-1 border-t border-slate-200 text-xs text-[#1265C8]">
                  Split across {payoutTarget.assignment.teamMembers.length} team wallets automatically.
                </div>
              ) : null}
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Disbursement Amount (KES)</label>
              <input
                type="number"
                required
                min={1}
                value={payoutAmountKes}
                onChange={(e) => setPayoutAmountKes(e.target.value)}
                className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Disbursement Channel</label>
              <select
                value={payoutProvider}
                onChange={(e) =>
                  setPayoutProvider(e.target.value as 'wallet_escrow' | 'mpesa' | 'bank_transfer')
                }
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="wallet_escrow">Worker Wallet Settlement</option>
                <option value="mpesa">M-Pesa + Wallet Ledger</option>
                <option value="bank_transfer">Bank Transfer + Wallet Ledger</option>
              </select>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Reference</label>
              <input
                type="text"
                value={payoutRef}
                onChange={(e) => setPayoutRef(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Settlement Note</label>
              <input
                type="text"
                value={payoutNote}
                onChange={(e) => setPayoutNote(e.target.value)}
                placeholder="Authorized payout note..."
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setPayoutTarget(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={payoutBusy}
                className="px-4 py-2 typo-button text-white bg-[#15966B] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {payoutBusy ? 'Disbursing...' : 'Authorize & Credit Wallet'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {confirmState ? (
        <ConfirmModal
          open={confirmState.open}
          title={confirmState.title}
          description={confirmState.description}
          danger={confirmState.danger}
          requireReason
          reasonLabel="Financial review note"
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
        />
      ) : null}

      <DepartmentEmailModal
        open={Boolean(emailTarget)}
        onClose={() => setEmailTarget(null)}
        department="finance_control"
        initialRecipient={emailTarget}
        templates={emailTemplates}
        defaultSubject={emailDefaults.subject}
        defaultBody={emailDefaults.body}
      />
    </div>
  );
}
