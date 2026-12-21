import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  declineClientAllocation,
  fetchClientAllocations,
  getProtectedDocumentDownloadUrl,
  requestClientAllocationClarification,
  verifyClientAllocation,
  type ClientPendingAllocationRow,
} from '../../services/firestoreService';
import {
  getClientAllocationStatusBadgeClass,
  type ClientAllocationStatus,
} from '../../lib/clientAllocationWorkflow';

interface ClientPendingVerificationsProps {
  compactWhenEmpty?: boolean;
  onActionComplete?: (message: string) => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ClientPendingVerifications({
  compactWhenEmpty = false,
  onActionComplete,
}: ClientPendingVerificationsProps) {
  const [rows, setRows] = useState<ClientPendingAllocationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [localMsg, setLocalMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleOpenAttachment = async (docId: string, fileName: string) => {
    try {
      const { downloadUrl } = await getProtectedDocumentDownloadUrl(docId);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setLocalMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to open attachment.',
      });
    }
  };

  const [reviewRow, setReviewRow] = useState<ClientPendingAllocationRow | null>(null);
  const [responseMode, setResponseMode] = useState<'none' | 'confirm_verify' | 'decline' | 'clarification'>('none');
  const [responseText, setResponseText] = useState('');

  const loadAllocations = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchClientAllocations();
      setRows(res.allocations || []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllocations();
  }, [loadAllocations]);

  const pendingRows = rows.filter(
    (r) =>
      r.allocationStatus === 'Pending Client Verification' ||
      r.allocationStatus === 'Allocated' ||
      r.allocationStatus === 'Clarification Requested'
  );

  if (compactWhenEmpty && !loading && pendingRows.length === 0) {
    return null;
  }
  if (!compactWhenEmpty && !loading && rows.length === 0) {
    return null;
  }

  const handleConfirmVerify = async (row: ClientPendingAllocationRow) => {
    setBusyTaskId(row.task.taskId);
    setLocalMsg(null);
    try {
      const res = await verifyClientAllocation(row.allocationId || row.task.taskId);
      const text = `Task ${row.referenceCode} verified and accepted! Status is now "${res.allocationStatus}". The administrator in charge has been notified.`;
      setLocalMsg({ type: 'ok', text });
      onActionComplete?.(text);
      setReviewRow(null);
      setResponseMode('none');
      setResponseText('');
      await loadAllocations();
    } catch (err) {
      setLocalMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to verify allocation.',
      });
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleSubmitSecondary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewRow || (responseMode !== 'decline' && responseMode !== 'clarification')) return;
    if (responseText.trim().length < 3) return;
    setBusyTaskId(reviewRow.task.taskId);
    setLocalMsg(null);
    const idParam = reviewRow.allocationId || reviewRow.task.taskId;
    try {
      if (responseMode === 'decline') {
        await declineClientAllocation(idParam, responseText.trim());
        const text = `You declined allocation ${reviewRow.referenceCode}. The administrator has been notified to reassign it.`;
        setLocalMsg({ type: 'ok', text });
        onActionComplete?.(text);
      } else {
        await requestClientAllocationClarification(idParam, responseText.trim());
        const text = `Clarification request sent for ${reviewRow.referenceCode}. The administrator in charge has been notified.`;
        setLocalMsg({ type: 'ok', text });
        onActionComplete?.(text);
      }
      setReviewRow(null);
      setResponseMode('none');
      setResponseText('');
      await loadAllocations();
    } catch (err) {
      setLocalMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to submit response.',
      });
    } finally {
      setBusyTaskId(null);
    }
  };

  const displayList = compactWhenEmpty ? pendingRows : rows;

  return (
    <div className="swas-card rounded-[14px] p-5 border border-[#bfdbfe] bg-[#f8fbff] space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#1265c8] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Pending Task Verification</span>
          </p>
          <h3 className="swas-heading-section text-[#172b46] mt-0.5">
            {pendingRows.length > 0
              ? `${pendingRows.length} allocated task${pendingRows.length === 1 ? '' : 's'} awaiting your verification`
              : 'Administrator-Allocated Tasks'}
          </h3>
          <p className="swas-meta mt-0.5">
            Review the allocated task details below and confirm acceptance. Tasks cannot enter Ready for Work until you verify them.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAllocations()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] border border-[#dce5f0] bg-white text-[12px] font-semibold text-[#172b46] hover:bg-[#f3f6fa] cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {localMsg ? (
        <div
          className={`rounded-[9px] p-3 text-[12px] border ${
            localMsg.type === 'ok'
              ? 'bg-[#eaf8f2] border-[#bce8d4] text-[#15966b]'
              : 'bg-[#fff0f0] border-[#f1c7c7] text-[#d34552]'
          }`}
        >
          {localMsg.text}
        </div>
      ) : null}

      <div className="grid gap-3">
        {displayList.map((row) => {
          const isAwaiting =
            row.allocationStatus === 'Pending Client Verification' ||
            row.allocationStatus === 'Allocated' ||
            row.allocationStatus === 'Clarification Requested';
          const isBusy = busyTaskId === row.task.taskId;
          return (
            <div
              key={row.task.taskId}
              className="rounded-[11px] bg-white border border-[#dce5f0] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-[#5b6d85]">{row.referenceCode}</span>
                    <span className="text-[11px] text-[#1265c8] font-medium">{row.task.category}</span>
                    <span
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${getClientAllocationStatusBadgeClass(
                        row.allocationStatus as ClientAllocationStatus
                      )}`}
                    >
                      {row.allocationStatus}
                    </span>
                  </div>
                  <h4 className="text-[15px] font-semibold text-[#172b46] mt-1">{row.task.title}</h4>
                  <p className="text-[12px] text-[#5b6d85] mt-0.5">
                    Allocated {formatDateTime(row.clientAllocatedAt)} · Admin in charge:{' '}
                    <strong className="text-[#172b46]">{row.adminInChargeName}</strong> · Main Admin:{' '}
                    {row.mainAdminName}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-[15px] font-bold text-[#102b50]">
                    KES {Number(row.task.approvedBudgetKes ?? row.task.budgetKes).toLocaleString()}
                  </p>
                  {row.task.deadline ? (
                    <p className="text-[11px] text-[#5b6d85]">Due {row.task.deadline.slice(0, 10)}</p>
                  ) : null}
                </div>
              </div>

              {row.task.description ? (
                <p className="text-[13px] text-[#42556f] line-clamp-2">{row.task.description}</p>
              ) : null}

              {row.task.allocationNote ? (
                <div className="rounded-[8px] bg-[#f3f6fa] border border-[#dce5f0] px-3 py-2 text-[12px] text-[#42556f]">
                  <strong className="text-[#172b46]">Admin Note:</strong> {row.task.allocationNote}
                </div>
              ) : null}

              {row.clarificationMessage ? (
                <div className="rounded-[8px] bg-indigo-50 border border-indigo-200 px-3 py-2 text-[12px] text-[#3b5bdb]">
                  <strong>Your clarification request ({formatDateTime(row.clarificationRequestedAt)}):</strong>{' '}
                  {row.clarificationMessage}
                </div>
              ) : null}

              {row.clientVerifiedAt ? (
                <p className="text-[12px] text-[#15966b] flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4" />
                  Verified &amp; accepted on {formatDateTime(row.clientVerifiedAt)}
                </p>
              ) : row.clientDeclineReason ? (
                <p className="text-[12px] text-[#d34552] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Declined: {row.clientDeclineReason}
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e8eef7]">
                  <span className="text-[12px] text-[#b7791f] inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    Action required before Ready for Work
                  </span>
                  {isAwaiting ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setReviewRow(row);
                          setResponseMode('none');
                          setResponseText('');
                        }}
                        className="px-3 py-1.5 rounded-[8px] border border-[#dce5f0] bg-white text-[12px] font-semibold text-[#172b46] hover:bg-[#f3f6fa] cursor-pointer"
                      >
                        Review Full Details
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setReviewRow(row);
                          setResponseMode('confirm_verify');
                          setResponseText('');
                        }}
                        className="px-3.5 py-1.5 rounded-[8px] bg-[#15966b] hover:bg-[#117a57] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        VERIFY AND ACCEPT TASK
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setReviewRow(row);
                          setResponseMode('clarification');
                          setResponseText('');
                        }}
                        className="px-3 py-1.5 rounded-[8px] border border-[#f1c7c7] text-[#d34552] hover:bg-[#fff0f0] text-[12px] font-semibold cursor-pointer"
                      >
                        DECLINE / REQUEST CLARIFICATION
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Full Review + Explicit Verification Confirmation / Decline / Clarification Modal */}
      {reviewRow ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-[#dce5f0] rounded-[13px] w-full max-w-lg p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[11px] text-[#5b6d85]">
                  {reviewRow.referenceCode} · {reviewRow.task.category}
                </p>
                <h3 className="swas-heading-section text-[#172b46]">{reviewRow.task.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReviewRow(null);
                  setResponseMode('none');
                  setResponseText('');
                }}
                className="p-1 text-[#5b6d85] hover:text-[#172b46] cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-[9px] bg-[#f9fbfe] border border-[#dce5f0] p-3.5 space-y-2 text-[12px] text-[#42556f]">
              <p className="whitespace-pre-wrap">{reviewRow.task.description || 'No description provided.'}</p>
              {reviewRow.task.additionalInstructions ? (
                <p className="pt-2 border-t border-[#e8eef7]">
                  <strong className="text-[#172b46]">Instructions / Requirements:</strong>{' '}
                  {reviewRow.task.additionalInstructions}
                </p>
              ) : null}
              {reviewRow.task.referenceAttachments && reviewRow.task.referenceAttachments.length > 0 ? (
                <div className="pt-2 border-t border-[#e8eef7] space-y-1">
                  <p className="font-semibold text-[#172b46]">Supporting Attachments</p>
                  <div className="flex flex-wrap gap-2">
                    {reviewRow.task.referenceAttachments.map((att, idx) => (
                      <button
                        key={`${att.docId || att.fileName}-${idx}`}
                        type="button"
                        onClick={() => void handleOpenAttachment(att.docId, att.fileName)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-[#dce5f0] text-[#1265c8] hover:underline cursor-pointer"
                      >
                        <Paperclip className="w-3 h-3" />
                        {att.fileName}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#e8eef7]">
                <div>
                  <span className="text-[#5b6d85] block text-[11px]">Approved Budget</span>
                  <strong className="font-mono text-[#15966b]">
                    KES {Number(reviewRow.task.approvedBudgetKes ?? reviewRow.task.budgetKes).toLocaleString()}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5b6d85] block text-[11px]">Deadline</span>
                  <strong className="text-[#172b46]">
                    {reviewRow.task.deadline ? reviewRow.task.deadline.slice(0, 10) : 'Not set'}
                  </strong>
                </div>
                <div>
                  <span className="text-[#5b6d85] block text-[11px]">Admin in Charge</span>
                  <strong className="text-[#172b46]">{reviewRow.adminInChargeName}</strong>
                </div>
                <div>
                  <span className="text-[#5b6d85] block text-[11px]">Allocated On</span>
                  <strong className="text-[#172b46]">{formatDateTime(reviewRow.clientAllocatedAt)}</strong>
                </div>
              </div>
            </div>

            {responseMode === 'confirm_verify' ? (
              <div className="rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] p-3.5 space-y-3">
                <p className="text-[12px] text-[#15966b] font-semibold">
                  Confirm Task Verification &amp; Acceptance
                </p>
                <p className="text-[12px] text-[#172b46]">
                  By confirming, you verify that you have reviewed the task title, description, approved budget, deadline, and attachments and accept this allocation under your verified account. Status will update to <strong>Client Verified</strong> and notify the administrator in charge.
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResponseMode('none')}
                    className="px-3.5 py-2 text-[12px] font-semibold text-[#172b46] bg-white border border-[#dce5f0] rounded-[9px] cursor-pointer"
                  >
                    Go Back
                  </button>
                  <button
                    type="button"
                    disabled={busyTaskId === reviewRow.task.taskId}
                    onClick={() => void handleConfirmVerify(reviewRow)}
                    className="px-4 py-2 rounded-[9px] bg-[#15966b] hover:bg-[#117a57] text-white text-[12px] font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {busyTaskId === reviewRow.task.taskId ? 'Confirming...' : 'Confirm & Verify Task'}
                  </button>
                </div>
              </div>
            ) : responseMode === 'none' ? (
              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#e1e8f2]">
                <button
                  type="button"
                  onClick={() => setResponseMode('clarification')}
                  className="px-3.5 py-2 rounded-[9px] border border-[#dce5f0] text-[12px] font-semibold text-[#172b46] cursor-pointer"
                >
                  Request Clarification
                </button>
                <button
                  type="button"
                  onClick={() => setResponseMode('decline')}
                  className="px-3.5 py-2 rounded-[9px] border border-[#f1c7c7] text-[12px] font-semibold text-[#d34552] hover:bg-[#fff0f0] cursor-pointer"
                >
                  Decline Allocation
                </button>
                <button
                  type="button"
                  disabled={busyTaskId === reviewRow.task.taskId}
                  onClick={() => setResponseMode('confirm_verify')}
                  className="px-4 py-2 rounded-[9px] bg-[#15966b] hover:bg-[#117a57] text-white text-[12px] font-semibold disabled:opacity-60 cursor-pointer"
                >
                  VERIFY AND ACCEPT TASK
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSubmitSecondary(e)} className="space-y-3 pt-2 border-t border-[#e1e8f2]">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setResponseMode('clarification')}
                    className={`px-3 py-1 rounded-[7px] text-[12px] font-semibold cursor-pointer ${
                      responseMode === 'clarification'
                        ? 'bg-[#1265c8] text-white'
                        : 'bg-[#f3f6fa] text-[#42556f]'
                    }`}
                  >
                    Request Clarification
                  </button>
                  <button
                    type="button"
                    onClick={() => setResponseMode('decline')}
                    className={`px-3 py-1 rounded-[7px] text-[12px] font-semibold cursor-pointer ${
                      responseMode === 'decline'
                        ? 'bg-[#d34552] text-white'
                        : 'bg-[#f3f6fa] text-[#42556f]'
                    }`}
                  >
                    Decline Allocation
                  </button>
                </div>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  value={responseText}
                  onChange={(e) => setResponseText(e.target.value)}
                  placeholder={
                    responseMode === 'decline'
                      ? 'Explain why you are declining this allocation (required)...'
                      : 'Describe the clarification you need from the administrator (required)...'
                  }
                  className="w-full px-3 py-2 text-[13px] border border-[#dce5f0] rounded-[9px]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResponseMode('none')}
                    className="px-3.5 py-2 text-[12px] font-semibold text-[#172b46] bg-[#f3f6fa] rounded-[9px] cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={busyTaskId === reviewRow.task.taskId || responseText.trim().length < 3}
                    className={`px-4 py-2 text-[12px] font-semibold text-white rounded-[9px] disabled:opacity-60 cursor-pointer ${
                      responseMode === 'decline' ? 'bg-[#d34552] hover:bg-[#b42318]' : 'bg-[#1265c8] hover:bg-[#102b50]'
                    }`}
                  >
                    {busyTaskId === reviewRow.task.taskId
                      ? 'Submitting...'
                      : responseMode === 'decline'
                      ? 'Submit Decline'
                      : 'Send Clarification Request'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
