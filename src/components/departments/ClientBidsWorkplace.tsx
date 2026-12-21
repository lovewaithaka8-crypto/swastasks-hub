import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  Eye,
  Paperclip,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  decideAdminClientBid,
  exportRecordsToCsv,
  fetchAdminClientBids,
  type AdminClientBidRow,
} from '../../services/firestoreService';
import {
  UNIFIED_BID_STATUSES,
  getBidStatusBadgeClass,
  validateBidDecisionTransition,
  type AdminBidDecisionAction,
  type UnifiedBidStatus,
} from '../../lib/bidWorkflow';
import { EmptyState } from '../common/EmptyState';

interface ClientBidsWorkplaceProps {
  canReview: boolean;
  canAllocate: boolean;
  onForwardToAllocation: (taskId: string) => void;
}

export function ClientBidsWorkplace({
  canReview,
  canAllocate,
  onForwardToAllocation,
}: ClientBidsWorkplaceProps) {
  const [rows, setRows] = useState<AdminClientBidRow[]>([]);
  const [summary, setSummary] = useState({
    total: 0,
    pendingOrUnderReview: 0,
    moreInfoRequired: 0,
    approved: 0,
    rejected: 0,
    awaitingAllocation: 0,
    allocated: 0,
    inProgress: 0,
    completed: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const [selectedRow, setSelectedRow] = useState<AdminClientBidRow | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [approvedBudgetInput, setApprovedBudgetInput] = useState('');
  const [approvedDeadlineInput, setApprovedDeadlineInput] = useState('');
  const [actionBusy, setActionBusy] = useState<AdminBidDecisionAction | null>(null);

  const loadBids = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAdminClientBids({
        q: query.trim() || undefined,
        status: statusFilter,
      });
      setRows(res.bids || []);
      if (res.summary) setSummary(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load client bids.');
    } finally {
      setLoading(false);
    }
  }, [query, statusFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadBids();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [loadBids]);

  const openReviewModal = (row: AdminClientBidRow) => {
    setSelectedRow(row);
    setDecisionNote('');
    setApprovedBudgetInput(String(row.task.approvedBudgetKes ?? row.task.budgetKes ?? ''));
    setApprovedDeadlineInput(row.task.deadline ? row.task.deadline.slice(0, 10) : '');
    setFeedback(null);
  };

  const handleDecision = async (decision: AdminBidDecisionAction) => {
    if (!selectedRow) return;
    const trimmed = decisionNote.trim();
    if ((decision === 'reject' || decision === 'request_info') && trimmed.length < 3) {
      setFeedback({
        type: 'err',
        text:
          decision === 'reject'
            ? 'Please enter a rejection reason (at least 3 characters).'
            : 'Please describe what additional information is required.',
      });
      return;
    }

    setActionBusy(decision);
    setFeedback(null);
    try {
      const parsedBudget =
        decision === 'approve' && approvedBudgetInput.trim()
          ? Math.round(Number(approvedBudgetInput))
          : undefined;
      await decideAdminClientBid(selectedRow.task.taskId, {
        decision,
        reason: decision === 'reject' ? trimmed : undefined,
        note: decision !== 'reject' ? trimmed : undefined,
        approvedBudgetKes:
          parsedBudget && Number.isFinite(parsedBudget) && parsedBudget >= 50
            ? parsedBudget
            : undefined,
        deadline:
          decision === 'approve' && approvedDeadlineInput ? approvedDeadlineInput : undefined,
      });

      const label =
        decision === 'approve'
          ? 'Approved — now eligible for Task Allocation (not yet active).'
          : decision === 'reject'
          ? 'Bid rejected and client notified.'
          : decision === 'request_info'
          ? 'Returned to client for more information.'
          : 'Bid marked Under Review.';
      setFeedback({ type: 'ok', text: label });
      setSelectedRow(null);
      setDecisionNote('');
      await loadBids();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to apply bid decision.',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleExportCsv = () => {
    exportRecordsToCsv(
      `swas-client-bids-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Reference',
        'Task ID',
        'Title',
        'Category',
        'Client Name',
        'Username',
        'Client Email',
        'Proposed Budget KES',
        'Approved Budget KES',
        'Deadline',
        'Status',
        'Assigned Worker',
        'Submitted At',
      ],
      rows.map((r) => [
        r.referenceCode,
        r.task.taskId,
        r.task.title,
        r.task.category,
        r.client.fullName,
        `@${r.client.username}`,
        r.client.email,
        r.task.budgetKes,
        r.task.approvedBudgetKes ?? '',
        r.task.deadline ?? '',
        r.unifiedStatus,
        r.activeAssignment?.workerName || '',
        r.task.createdAt,
      ])
    );
  };

  const summaryCards = useMemo(
    () => [
      { label: 'Total Client Bids', value: summary.total, tone: 'text-[#172B46]' },
      { label: 'Pending / Review', value: summary.pendingOrUnderReview, tone: 'text-[#1265C8]' },
      { label: 'More Info', value: summary.moreInfoRequired, tone: 'text-[#B7791F]' },
      { label: 'Awaiting Allocation', value: summary.awaitingAllocation, tone: 'text-[#15966B]' },
      { label: 'Rejected', value: summary.rejected, tone: 'text-[#D34552]' },
      { label: 'Allocated / Active', value: summary.allocated + summary.inProgress, tone: 'text-[#1265C8]' },
      { label: 'Completed', value: summary.completed, tone: 'text-[#0f7653]' },
    ],
    [summary]
  );

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="typo-section-heading text-[#172B46]">Admin Client Bids Workplace</h2>
          <p className="typo-meta text-[#75869D] mt-0.5">
            Review, approve, reject, or request details on client task requests. Approving a bid makes it eligible for allocation — it does not create an active job until allocated.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadBids()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={rows.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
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

      {error ? (
        <div className="p-3 rounded-md bg-red-50 border border-red-200 typo-meta text-[#D34552]">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {summaryCards.map((c) => (
          <div key={c.label} className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-[#75869D] leading-tight">{c.label}</p>
            <p className={`mt-1 text-lg font-semibold tabular-nums ${c.tone}`}>{c.value}</p>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row gap-3 md:items-center md:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by client name, @username, email, title, or ref..."
              className="w-full pl-9 pr-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
            aria-label="Filter bids by status"
          >
            <option value="all">All Statuses</option>
            <option value="awaiting_allocation">Awaiting Allocation (Approved)</option>
            {UNIFIED_BID_STATUSES.map((st) => (
              <option key={st} value={st.toLowerCase()}>
                {st}
              </option>
            ))}
          </select>
        </div>

        {loading && rows.length === 0 ? (
          <div className="p-10 text-center typo-meta text-[#75869D]">Loading client bids...</div>
        ) : rows.length === 0 ? (
          <EmptyState
            title="No Client Bids Match Your Filters"
            description="Submitted client task requests will appear here for review before they can be allocated."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Ref &amp; Task</th>
                  <th className="px-4 py-3 font-medium">Client</th>
                  <th className="px-4 py-3 font-medium">Budget &amp; Deadline</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Assignment</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => {
                  const status = row.unifiedStatus as UnifiedBidStatus;
                  const attachCount = Array.isArray(row.task.referenceAttachments)
                    ? row.task.referenceAttachments.length
                    : 0;
                  return (
                    <tr key={row.task.taskId} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#172B46]">{row.task.title}</p>
                        <p className="typo-small text-[#75869D]">
                          <span className="font-mono">#{row.referenceCode}</span> · {row.task.category}
                          {attachCount > 0 ? (
                            <span className="inline-flex items-center gap-0.5 ml-1.5 text-[#1265C8]">
                              <Paperclip className="w-3 h-3" />
                              {attachCount}
                            </span>
                          ) : null}
                        </p>
                      </td>
                      <td className="px-4 py-3 typo-meta">
                        <p className="font-medium text-[#172B46] flex items-center gap-1">
                          {row.client.verificationStatus === 'verified' ? (
                            <ShieldCheck className="w-3.5 h-3.5 text-[#15966B] shrink-0" />
                          ) : null}
                          <span>{row.client.fullName}</span>
                          <span className="font-normal text-[#75869D]">@{row.client.username}</span>
                        </p>
                        <p className="text-[11px] text-[#75869D]">{row.client.email || row.client.uid}</p>
                      </td>
                      <td className="px-4 py-3 typo-meta tabular-nums">
                        <p className="font-medium text-[#172B46]">
                          KES {Number(row.task.approvedBudgetKes ?? row.task.budgetKes ?? 0).toLocaleString()}
                        </p>
                        <p className="text-[11px] text-[#75869D]">
                          {row.task.deadline
                            ? `Due ${String(row.task.deadline).slice(0, 10)}`
                            : `Submitted ${String(row.task.createdAt || '').slice(0, 10)}`}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap ${getBidStatusBadgeClass(
                            status
                          )}`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="px-4 py-3 typo-small text-[#42556f]">
                        {row.activeAssignment ? (
                          <div>
                            <p className="font-medium text-[#172B46]">
                              {row.activeAssignment.workerName}
                            </p>
                            <p className="text-[11px] text-[#75869D]">
                              {row.activeAssignment.allocatedByEmail
                                ? `By ${row.activeAssignment.allocatedByEmail}`
                                : row.activeAssignment.status}
                            </p>
                          </div>
                        ) : row.eligibleForAllocation ? (
                          <span className="text-[#15966B] font-medium">Ready to allocate</span>
                        ) : (
                          <span className="text-[#75869D]">Not allocated</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => openReviewModal(row)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Review
                        </button>
                        {canAllocate && row.eligibleForAllocation ? (
                          <button
                            type="button"
                            onClick={() => onForwardToAllocation(row.task.taskId)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#1265C8] hover:underline"
                          >
                            Allocate
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Review Bid Modal */}
      {selectedRow ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3 gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs text-[#75869D]">#{selectedRow.referenceCode}</span>
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${getBidStatusBadgeClass(
                      selectedRow.unifiedStatus as UnifiedBidStatus
                    )}`}
                  >
                    {selectedRow.unifiedStatus}
                  </span>
                </div>
                <h3 className="typo-section-heading text-[#172B46] mt-1">{selectedRow.task.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                className="text-[#75869D] hover:text-[#172B46]"
                aria-label="Close review modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 p-3 rounded-md bg-[#F3F6FA] border border-slate-200 typo-meta">
              <div>
                <p className="text-[11px] text-[#75869D]">Client</p>
                <p className="font-semibold text-[#172B46]">
                  {selectedRow.client.fullName} (@{selectedRow.client.username})
                </p>
                <p className="text-[11px] text-[#42556f]">{selectedRow.client.email}</p>
                <p className="text-[10px] font-mono text-[#75869D]">UID: {selectedRow.client.uid}</p>
              </div>
              <div>
                <p className="text-[11px] text-[#75869D]">Category &amp; Proposed Budget</p>
                <p className="font-semibold text-[#172B46]">{selectedRow.task.category}</p>
                <p className="font-mono text-[#102B50]">
                  KES {Number(selectedRow.task.budgetKes || 0).toLocaleString()}
                </p>
                <p className="text-[11px] text-[#75869D]">
                  Submitted: {String(selectedRow.task.createdAt || '').slice(0, 10)}
                </p>
              </div>
            </div>

            <div>
              <p className="typo-label text-[#172B46] mb-1">Description</p>
              <p className="typo-body text-[#42556f] whitespace-pre-wrap bg-slate-50 border border-slate-200 rounded-md p-3">
                {selectedRow.task.description || 'No description provided.'}
              </p>
            </div>

            {Array.isArray(selectedRow.task.referenceAttachments) &&
            selectedRow.task.referenceAttachments.length > 0 ? (
              <div>
                <p className="typo-label text-[#172B46] mb-1">Attachments</p>
                <ul className="space-y-1">
                  {selectedRow.task.referenceAttachments.map((att) => (
                    <li
                      key={att.docId}
                      className="text-xs text-[#42556f] flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-[#1265C8]" />
                      <span className="truncate">{att.fileName}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {(selectedRow.task.rejectionReason || selectedRow.task.infoRequestMessage) ? (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-[#7a4f0c] space-y-1">
                {selectedRow.task.infoRequestMessage ? (
                  <p>
                    <strong>Last info request:</strong> {selectedRow.task.infoRequestMessage}
                  </p>
                ) : null}
                {selectedRow.task.rejectionReason ? (
                  <p>
                    <strong>Rejection reason:</strong> {selectedRow.task.rejectionReason}
                  </p>
                ) : null}
              </div>
            ) : null}

            {canReview ? (
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">
                      Confirmed / Approved Budget (KES)
                    </label>
                    <input
                      type="number"
                      min={50}
                      value={approvedBudgetInput}
                      onChange={(e) => setApprovedBudgetInput(e.target.value)}
                      className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">
                      Confirmed Deadline
                    </label>
                    <input
                      type="date"
                      value={approvedDeadlineInput}
                      onChange={(e) => setApprovedDeadlineInput(e.target.value)}
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Review Note / Reason (required for Reject or Request More Info)
                  </label>
                  <textarea
                    rows={3}
                    value={decisionNote}
                    onChange={(e) => setDecisionNote(e.target.value)}
                    placeholder="Provide feedback, approval notes, or what information the client must supply..."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {validateBidDecisionTransition(
                    selectedRow.unifiedStatus as UnifiedBidStatus,
                    'start_review'
                  ) === null ? (
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => void handleDecision('start_review')}
                      className="px-3.5 py-2 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md disabled:opacity-50"
                    >
                      {actionBusy === 'start_review' ? 'Updating...' : 'Mark Under Review'}
                    </button>
                  ) : null}
                  {validateBidDecisionTransition(
                    selectedRow.unifiedStatus as UnifiedBidStatus,
                    'request_info'
                  ) === null ? (
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => void handleDecision('request_info')}
                      className="px-3.5 py-2 typo-button text-[#B7791F] bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md disabled:opacity-50"
                    >
                      {actionBusy === 'request_info' ? 'Sending...' : 'Request More Info'}
                    </button>
                  ) : null}
                  {validateBidDecisionTransition(
                    selectedRow.unifiedStatus as UnifiedBidStatus,
                    'reject'
                  ) === null ? (
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => void handleDecision('reject')}
                      className="px-3.5 py-2 typo-button text-white bg-[#D34552] hover:opacity-90 rounded-md disabled:opacity-50"
                    >
                      {actionBusy === 'reject' ? 'Rejecting...' : 'Reject Bid'}
                    </button>
                  ) : null}
                  {validateBidDecisionTransition(
                    selectedRow.unifiedStatus as UnifiedBidStatus,
                    'approve'
                  ) === null ? (
                    <button
                      type="button"
                      disabled={actionBusy !== null}
                      onClick={() => void handleDecision('approve')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 typo-button text-white bg-[#15966B] hover:opacity-90 rounded-md disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {actionBusy === 'approve' ? 'Approving...' : 'Approve for Allocation'}
                    </button>
                  ) : null}
                  {canAllocate && selectedRow.eligibleForAllocation ? (
                    <button
                      type="button"
                      onClick={() => {
                        const id = selectedRow.task.taskId;
                        setSelectedRow(null);
                        onForwardToAllocation(id);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                    >
                      Forward to Task Allocation
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="typo-meta text-[#75869D] border-t border-slate-200 pt-3">
                Review actions require bid supervision/edit permissions.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
