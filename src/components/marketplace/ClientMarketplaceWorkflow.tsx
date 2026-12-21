import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  FileCheck2,
  Gavel,
  Play,
  Send,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import {
  startAssignmentWork,
  submitAssignmentWork,
  submitWorkerBid,
  uploadMarketplaceDocumentFile,
} from '../../services/firestoreService';
import type {
  AssignmentRecord,
  BidRecord,
  TaskProposal,
  TaskRecord,
  WorkSubmission,
} from '../../types/admin';

type WorkflowMode =
  | 'marketplace'
  | 'my_bids'
  | 'approved_tasks'
  | 'active_tasks'
  | 'my_submissions'
  | 'completed';

interface ClientMarketplaceWorkflowProps {
  mode: WorkflowMode;
  uid: string;
  marketplaceTasks: TaskRecord[];
  myBids: BidRecord[];
  myProposals: TaskProposal[];
  myAssignments: AssignmentRecord[];
  mySubmissions: WorkSubmission[];
  onSwitchTab: (tab: string) => void;
  onFeedback: (fb: { type: 'ok' | 'err'; text: string }) => void;
}

function formatKes(amount: number | undefined | null): string {
  return `KES ${Number(amount || 0).toLocaleString('en-KE')}`;
}

function formatDate(val?: string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: 'numeric' });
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

function parseDeadlineEndMs(deadline?: string): number | null {
  if (!deadline) return null;
  const trimmed = deadline.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T23:59:59.999Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function useNowTick(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);
  return nowMs;
}

function formatRemaining(deadline: string | undefined, nowMs: number): {
  label: string;
  overdue: boolean;
  urgent: boolean;
} {
  const endMs = parseDeadlineEndMs(deadline);
  if (endMs === null) return { label: 'No deadline set', overdue: false, urgent: false };
  const diff = endMs - nowMs;
  if (diff <= 0) {
    const overHours = Math.max(1, Math.floor(Math.abs(diff) / 3600000));
    const overDays = Math.floor(overHours / 24);
    return {
      label: overDays >= 1 ? `Overdue by ${overDays}d ${overHours % 24}h` : `Overdue by ${overHours}h`,
      overdue: true,
      urgent: true,
    };
  }
  const totalMins = Math.floor(diff / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  return {
    label: days >= 1 ? `${days}d ${hours}h remaining` : `${hours}h ${mins}m remaining`,
    overdue: false,
    urgent: diff < 24 * 3600000,
  };
}

function bidStatusStyle(status: string): { label: string; cls: string } {
  switch (status.toLowerCase()) {
    case 'accepted':
      return { label: 'Approved', cls: 'bg-[#eaf8f2] text-[#15966b] border-[#bce8d4]' };
    case 'rejected':
      return { label: 'Rejected', cls: 'bg-[#fff1f2] text-[#d34552] border-[#fecdd3]' };
    case 'clarification_requested':
      return { label: 'Corrections Requested', cls: 'bg-[#fef7e6] text-[#b7791f] border-[#f6dfa2]' };
    case 'under_review':
    case 'shortlisted':
      return { label: 'Under Admin Review', cls: 'bg-[#eef2ff] text-[#3b5bdb] border-[#c7d2fe]' };
    case 'withdrawn':
      return { label: 'Withdrawn', cls: 'bg-slate-100 text-[#5b6d85] border-slate-200' };
    default:
      return { label: 'Pending Admin Approval', cls: 'bg-[#e9f2ff] text-[#1265c8] border-[#bfd8fb]' };
  }
}

export function ClientMarketplaceWorkflow({
  mode,
  uid,
  marketplaceTasks,
  myBids,
  myProposals,
  myAssignments,
  mySubmissions,
  onSwitchTab,
  onFeedback,
}: ClientMarketplaceWorkflowProps) {
  const nowMs = useNowTick();

  const [selectedTask, setSelectedTask] = useState<TaskRecord | null>(null);
  const [bidAmount, setBidAmount] = useState('');
  const [bidDuration, setBidDuration] = useState('5 days');
  const [bidProposedDeadline, setBidProposedDeadline] = useState('');
  const [bidProposal, setBidProposal] = useState('');
  const [bidBusy, setBidBusy] = useState(false);

  const [startingId, setStartingId] = useState<string | null>(null);

  const [selectedAsgId, setSelectedAsgId] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [subSummary, setSubSummary] = useState('');
  const [subUrl, setSubUrl] = useState('');
  const [subFiles, setSubFiles] = useState<Array<{ docId: string; fileName: string }>>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [subBusy, setSubBusy] = useState(false);

  const proposalByBidId = useMemo(() => {
    const map = new Map<string, TaskProposal>();
    for (const p of myProposals) {
      map.set(p.bidId || p.proposalId, p);
    }
    return map;
  }, [myProposals]);

  const activeBidTaskIds = useMemo(() => {
    const set = new Set<string>();
    for (const b of myBids) {
      const st = String(b.status || '').toLowerCase();
      if (st !== 'withdrawn' && st !== 'rejected') {
        set.add(b.taskId);
      }
    }
    return set;
  }, [myBids]);

  const approvedUnstarted = useMemo(
    () =>
      myAssignments.filter((a) => {
        const st = String(a.status || '').toLowerCase();
        return (
          (st === 'active' || st === 'assigned') &&
          !a.startedAt &&
          (Boolean(a.adminApprovedAt) || a.allocationType !== 'client_bid')
        );
      }),
    [myAssignments]
  );

  const activeStarted = useMemo(
    () =>
      myAssignments.filter((a) => {
        const st = String(a.status || '').toLowerCase();
        if (st === 'completed' || st === 'cancelled') return false;
        return Boolean(a.startedAt) || st === 'in_progress' || st === 'submitted' || st === 'under_admin_review' || st === 'revision_requested' || st === 'disputed';
      }),
    [myAssignments]
  );

  const submittableAssignments = useMemo(
    () =>
      myAssignments.filter((a) => {
        const st = String(a.status || '').toLowerCase();
        return (st === 'in_progress' && Boolean(a.startedAt)) || st === 'revision_requested';
      }),
    [myAssignments]
  );

  const completedList = useMemo(
    () => myAssignments.filter((a) => String(a.status || '').toLowerCase() === 'completed'),
    [myAssignments]
  );

  useEffect(() => {
    if (mode === 'my_submissions' && !selectedAsgId && submittableAssignments.length > 0) {
      setSelectedAsgId(submittableAssignments[0].assignmentId);
    }
  }, [mode, selectedAsgId, submittableAssignments]);

  const openTaskModal = (task: TaskRecord) => {
    setSelectedTask(task);
    setBidAmount(String(task.budgetKes || ''));
    setBidDuration(task.expectedCompletionPeriod || '5 days');
    setBidProposedDeadline(task.deadline ? task.deadline.slice(0, 10) : '');
    setBidProposal('');
  };

  const handlePlaceBid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTask) return;
    const amountNum = Number(bidAmount);
    if (!Number.isFinite(amountNum) || amountNum < 50) {
      onFeedback({ type: 'err', text: 'Proposed price must be at least KES 50.' });
      return;
    }
    if (bidProposal.trim().length < 10) {
      onFeedback({ type: 'err', text: 'Proposal description must be at least 10 characters.' });
      return;
    }
    setBidBusy(true);
    try {
      await submitWorkerBid({
        taskId: selectedTask.taskId,
        amountKes: Math.round(amountNum),
        proposal: bidProposal.trim(),
        estimatedDeliveryDuration: bidDuration.trim() || 'As scheduled',
        proposedDeadline: bidProposedDeadline.trim() || undefined,
      });
      onFeedback({
        type: 'ok',
        text: 'Bid submitted and sent to Admin Bids Workplace for review. You can start only after admin approval.',
      });
      setSelectedTask(null);
      onSwitchTab('my_bids');
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to submit bid.' });
    } finally {
      setBidBusy(false);
    }
  };

  const handleStartTask = async (asg: AssignmentRecord) => {
    setStartingId(asg.assignmentId);
    try {
      await startAssignmentWork(asg.assignmentId);
      onFeedback({
        type: 'ok',
        text: `Started "${asg.taskTitle || asg.taskId}". Server timestamp recorded and deadline countdown is now active.`,
      });
      onSwitchTab('active_tasks');
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to start task.' });
    } finally {
      setStartingId(null);
    }
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetAsg = submittableAssignments.find((a) => a.assignmentId === selectedAsgId);
    if (!file || !targetAsg) return;
    setUploadingFile(true);
    setUploadError(null);
    try {
      const res = await uploadMarketplaceDocumentFile({
        file,
        category: 'deliverable_submission',
        taskId: targetAsg.taskId,
        assignmentId: targetAsg.assignmentId,
      });
      const docId = res.document?.docId || '';
      if (docId) {
        setSubFiles((prev) => [...prev, { docId, fileName: file.name }]);
      }
      onFeedback({ type: 'ok', text: `Attached "${file.name}".` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'File upload failed.';
      setUploadError(msg);
      onFeedback({ type: 'err', text: msg });
    } finally {
      setUploadingFile(false);
      e.target.value = '';
    }
  };

  const handleSubmitWork = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetAsg = submittableAssignments.find((a) => a.assignmentId === selectedAsgId);
    if (!targetAsg) return;
    if (subSummary.trim().length < 5) {
      onFeedback({ type: 'err', text: 'Provide a written description of your completed work.' });
      return;
    }
    setSubBusy(true);
    try {
      await submitAssignmentWork({
        assignmentId: targetAsg.assignmentId,
        title: subTitle.trim() || undefined,
        summary: subSummary.trim(),
        deliverableUrl: subUrl.trim() || undefined,
        documentIds: subFiles.map((f) => f.docId),
      });
      setSubTitle('');
      setSubSummary('');
      setSubUrl('');
      setSubFiles([]);
      onFeedback({
        type: 'ok',
        text: 'Work submitted with verified server timestamp and queued for administrator review.',
      });
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Submission failed.' });
    } finally {
      setSubBusy(false);
    }
  };

  // --- 1. CLIENT MARKETPLACE ---
  if (mode === 'marketplace') {
    const biddable = marketplaceTasks.filter((t) => t.clientId !== uid);
    return (
      <div className="space-y-4">
        <div className="swas-card rounded-[13px] p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-bold text-[#172b46]">Open Marketplace Tasks</h3>
            <p className="text-[12px] text-[#5b6d85]">
              Place a bid with your proposed price, duration, and deadline. An administrator must approve your bid before you can start.
            </p>
          </div>
          <span className="px-3 py-1 rounded border border-[#bfd8fb] bg-[#e9f2ff] text-[12px] font-semibold text-[#1265c8]">
            {biddable.length} Open
          </span>
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          {biddable.map((t) => {
            const bidCutoff = (t as TaskRecord & { bidDeadline?: string }).bidDeadline || t.deadline;
            const bidRem = formatRemaining(bidCutoff, nowMs);
            const alreadyBid = activeBidTaskIds.has(t.taskId);
            return (
              <div key={t.taskId} className="swas-card rounded-[13px] p-5 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#1265c8]">{t.category}</span>
                    <span className="font-mono text-[14px] font-bold text-[#102b50]">{formatKes(t.budgetKes)}</span>
                  </div>
                  <h4 className="swas-heading-card mt-1.5">{t.title}</h4>
                  <p className="swas-desc mt-2 line-clamp-3">{t.description}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] bg-[#f8fafc] border border-[#e1e8f2] rounded-lg p-2.5">
                    <div>
                      <span className="block text-[#75869d]">Bid Submission Deadline</span>
                      <span className={`font-semibold ${bidRem.overdue ? 'text-[#d34552]' : 'text-[#172b46]'}`}>
                        {formatDate(bidCutoff)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[#75869d]">Task Completion Deadline</span>
                      <span className="font-semibold text-[#172b46]">{formatDate(t.deadline)}</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#e1e8f2]">
                  <span className="swas-meta">Posted by {t.clientName || 'Verified Client'}</span>
                  {alreadyBid ? (
                    <button
                      type="button"
                      onClick={() => onSwitchTab('my_bids')}
                      className="px-3.5 py-2 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[#15966b] text-[12px] font-semibold cursor-pointer"
                    >
                      Bid Submitted · View
                    </button>
                  ) : bidRem.overdue ? (
                    <span className="px-3 py-1.5 rounded-[8px] bg-slate-100 text-[#75869d] text-[12px] font-semibold">
                      Bidding Closed
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openTaskModal(t)}
                      className="px-4 py-2 rounded-[9px] swas-btn-primary text-[12px] font-semibold cursor-pointer flex items-center gap-1.5"
                    >
                      <Gavel className="w-3.5 h-3.5" /> View &amp; Place Bid
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {biddable.length === 0 ? (
            <div className="md:col-span-2 swas-card rounded-[13px] p-10 text-center swas-desc">
              No open marketplace tasks available for bidding right now.
            </div>
          ) : null}
        </div>

        {selectedTask ? (
          <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-xl border border-slate-200">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#1265c8]">
                    {selectedTask.category}
                  </p>
                  <h3 className="text-[18px] font-bold text-[#172b46] mt-0.5">{selectedTask.title}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="p-1.5 rounded-lg hover:bg-slate-100 text-[#5b6d85] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[13px] text-[#42556f] whitespace-pre-wrap">{selectedTask.description}</p>
              <div className="grid grid-cols-3 gap-2 text-[12px] bg-[#f3f6fa] border border-[#e1e8f2] rounded-lg p-3">
                <div>
                  <span className="block text-[#75869d]">Budget</span>
                  <strong className="text-[#102b50] font-mono">{formatKes(selectedTask.budgetKes)}</strong>
                </div>
                <div>
                  <span className="block text-[#75869d]">Bid Deadline</span>
                  <strong className="text-[#172b46]">
                    {formatDate((selectedTask as TaskRecord & { bidDeadline?: string }).bidDeadline || selectedTask.deadline)}
                  </strong>
                </div>
                <div>
                  <span className="block text-[#75869d]">Task Deadline</span>
                  <strong className="text-[#172b46]">{formatDate(selectedTask.deadline)}</strong>
                </div>
              </div>
              <form onSubmit={handlePlaceBid} className="space-y-3 pt-2 border-t border-slate-200">
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Proposed Price (KES)</label>
                    <input
                      type="number"
                      min={50}
                      required
                      value={bidAmount}
                      onChange={(e) => setBidAmount(e.target.value)}
                      className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Estimated Delivery Duration</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. 5 days"
                      value={bidDuration}
                      onChange={(e) => setBidDuration(e.target.value)}
                      className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Proposed Completion Deadline</label>
                  <input
                    type="date"
                    required
                    value={bidProposedDeadline}
                    onChange={(e) => setBidProposedDeadline(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Proposal Description</label>
                  <textarea
                    required
                    minLength={10}
                    rows={4}
                    placeholder="Explain how you will complete this task, your approach, and relevant experience..."
                    value={bidProposal}
                    onChange={(e) => setBidProposal(e.target.value)}
                    className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                  />
                </div>
                <p className="text-[11px] text-[#5b6d85] bg-[#fef7e6] border border-[#f6dfa2] rounded-lg px-3 py-2">
                  Strict Workflow: After placing your bid, an administrator must approve it before you can start work.
                </p>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSelectedTask(null)}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] font-semibold text-[#42556f] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bidBusy}
                    className="px-4 py-2 rounded-lg swas-btn-primary text-[13px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {bidBusy ? 'Submitting...' : 'Submit Bid for Admin Approval'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // --- 2. MY BIDS ---
  if (mode === 'my_bids') {
    return (
      <div className="space-y-4">
        <div className="swas-card rounded-[13px] p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-bold text-[#172b46]">My Placed Bids</h3>
            <p className="text-[12px] text-[#5b6d85]">
              Track administrator review status, feedback, and approved pricing/deadlines. Only approved bids move to Approved Tasks.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onSwitchTab('jobs')}
            className="px-3.5 py-2 rounded-[9px] swas-btn-primary text-[12px] font-semibold cursor-pointer"
          >
            Browse Marketplace
          </button>
        </div>

        <div className="space-y-3">
          {myBids.map((b) => {
            const p = proposalByBidId.get(b.bidId) as (TaskProposal & {
              proposedDeadline?: string;
              approvedDeadline?: string;
              approvedAmountKes?: number;
              adminComment?: string;
              reviewedAt?: string;
            }) | undefined;
            const badge = bidStatusStyle(b.status);
            return (
              <div key={b.bidId} className="swas-card rounded-[13px] p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-[15px] font-bold text-[#172b46]">{b.taskTitle || b.taskId}</h4>
                    <p className="swas-meta mt-0.5">
                      Bid ID: {b.bidId} · Submitted {formatDateTime(b.createdAt)}
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded border text-[11px] font-semibold ${badge.cls}`}>
                    {badge.label}
                  </span>
                </div>
                <div className="grid sm:grid-cols-3 gap-3 text-[12px] bg-[#f8fafc] border border-[#e1e8f2] rounded-lg p-3">
                  <div>
                    <span className="block text-[#75869d]">Proposed Price</span>
                    <strong className="font-mono text-[#102b50]">{formatKes(b.amountKes)}</strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Est. Delivery</span>
                    <strong className="text-[#172b46]">{p?.estimatedDeliveryTime || b.estimatedDeliveryDuration || 'As scheduled'}</strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Proposed Deadline</span>
                    <strong className="text-[#172b46]">{formatDate(p?.proposedDeadline || b.proposedDeadline)}</strong>
                  </div>
                </div>
                {b.proposal ? <p className="text-[13px] text-[#42556f]">{b.proposal}</p> : null}
                {(b.rejectionReason || b.clarificationNote || p?.adminComment) ? (
                  <div className="text-[12px] rounded-lg border border-[#f6dfa2] bg-[#fef7e6] p-3 text-[#7a500c]">
                    <strong>Admin Feedback:</strong> {b.rejectionReason || b.clarificationNote || p?.adminComment}
                    {p?.reviewedAt ? <span className="ml-2 text-[#9a6b1b]">({formatDateTime(p.reviewedAt)})</span> : null}
                  </div>
                ) : null}
                {b.status === 'accepted' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#e1e8f2]">
                    <span className="text-[12px] font-semibold text-[#15966b]">
                      Approved Price: {formatKes(p?.approvedAmountKes ?? b.amountKes)}
                      {p?.approvedDeadline ? ` · Official Deadline: ${formatDate(p.approvedDeadline)}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSwitchTab('approved_tasks')}
                      className="px-3.5 py-1.5 rounded-[8px] bg-[#15966b] text-white text-[12px] font-semibold cursor-pointer"
                    >
                      Open Approved Tasks
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {myBids.length === 0 ? (
            <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
              You have not placed any marketplace bids yet.
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // --- 3. APPROVED TASKS (Awaiting Start Task) ---
  if (mode === 'approved_tasks') {
    return (
      <div className="space-y-4">
        <div className="swas-card rounded-[13px] p-4">
          <h3 className="text-[15px] font-bold text-[#172b46]">Approved Tasks — Ready to Start</h3>
          <p className="text-[12px] text-[#5b6d85]">
            Only bids approved by an administrator appear here. Clicking Start Task records a verified server timestamp and activates your deadline countdown.
          </p>
        </div>
        <div className="space-y-3">
          {approvedUnstarted.map((a) => {
            const officialDeadline = a.approvedDeadline || a.deadline;
            return (
              <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-[15px] font-bold text-[#172b46]">{a.taskTitle || a.taskId}</h4>
                    <p className="swas-meta mt-0.5">
                      Approved {a.adminApprovedAt ? formatDateTime(a.adminApprovedAt) : formatDateTime(a.createdAt)}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded border text-[11px] font-semibold bg-[#eaf8f2] text-[#15966b] border-[#bce8d4]">
                    Admin Approved · Not Started
                  </span>
                </div>
                <div className="grid sm:grid-cols-3 gap-3 text-[12px] bg-[#f8fafc] border border-[#e1e8f2] rounded-lg p-3">
                  <div>
                    <span className="block text-[#75869d]">Approved Price</span>
                    <strong className="font-mono text-[#102b50]">{formatKes(a.agreedAmountKes)}</strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Official Task Deadline</span>
                    <strong className="text-[#172b46]">{formatDate(officialDeadline)}</strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Countdown</span>
                    <strong className="text-[#5b6d85]">Starts when you click Start Task</strong>
                  </div>
                </div>
                <div className="flex justify-end pt-2 border-t border-[#e1e8f2]">
                  <button
                    type="button"
                    disabled={startingId === a.assignmentId}
                    onClick={() => handleStartTask(a)}
                    className="px-4 py-2 rounded-[9px] bg-[#15966b] hover:bg-[#107d58] text-white text-[13px] font-semibold cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {startingId === a.assignmentId ? 'Starting...' : 'Start Task'}
                  </button>
                </div>
              </div>
            );
          })}
          {approvedUnstarted.length === 0 ? (
            <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
              No approved tasks waiting to start. Approved bids from administrators appear here automatically.
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // --- 4. ACTIVE TASKS ---
  if (mode === 'active_tasks') {
    return (
      <div className="space-y-4">
        <div className="swas-card rounded-[13px] p-4">
          <h3 className="text-[15px] font-bold text-[#172b46]">Active Tasks</h3>
          <p className="text-[12px] text-[#5b6d85]">
            Tasks you have started with live deadline countdowns. Submit completed work before the deadline passes.
          </p>
        </div>
        <div className="space-y-3">
          {activeStarted.map((a) => {
            const officialDeadline = a.approvedDeadline || a.deadline;
            const rem = formatRemaining(officialDeadline, nowMs);
            const canSubmit = a.status === 'in_progress' || a.status === 'revision_requested';
            return (
              <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-[15px] font-bold text-[#172b46]">{a.taskTitle || a.taskId}</h4>
                    <p className="swas-meta mt-0.5">
                      Started (server): {a.startedAt ? formatDateTime(a.startedAt) : '—'} · Status: {a.status.replace('_', ' ')}
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded border text-[11px] font-semibold flex items-center gap-1 ${
                      rem.overdue
                        ? 'bg-[#fff1f2] text-[#d34552] border-[#fecdd3]'
                        : rem.urgent
                        ? 'bg-[#fef7e6] text-[#b7791f] border-[#f6dfa2]'
                        : 'bg-[#e9f2ff] text-[#1265c8] border-[#bfd8fb]'
                    }`}
                  >
                    {rem.overdue ? <AlertTriangle className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                    {rem.label}
                  </span>
                </div>
                <div className="grid sm:grid-cols-3 gap-3 text-[12px] bg-[#f8fafc] border border-[#e1e8f2] rounded-lg p-3">
                  <div>
                    <span className="block text-[#75869d]">Approved Price</span>
                    <strong className="font-mono text-[#102b50]">{formatKes(a.agreedAmountKes)}</strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Official Deadline</span>
                    <strong className={rem.overdue ? 'text-[#d34552]' : 'text-[#172b46]'}>
                      {formatDate(officialDeadline)}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[#75869d]">Deadline Extensions</span>
                    <strong className="text-[#172b46]">{Number(a.deadlineExtensionCount || 0)}</strong>
                  </div>
                </div>
                {a.correctionNotes ? (
                  <div className="text-[12px] rounded-lg border border-[#f6dfa2] bg-[#fef7e6] p-3 text-[#7a500c]">
                    <strong>Admin Review Notes:</strong> {a.correctionNotes}
                  </div>
                ) : null}
                {canSubmit ? (
                  <div className="flex justify-end pt-2 border-t border-[#e1e8f2]">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAsgId(a.assignmentId);
                        onSwitchTab('my_submissions');
                      }}
                      className="px-4 py-2 rounded-[9px] swas-btn-primary text-[12px] font-semibold cursor-pointer flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {rem.overdue ? 'Deadline Passed — View Status' : 'Submit Completed Work'}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {activeStarted.length === 0 ? (
            <div className="swas-card rounded-[13px] p-10 text-center swas-desc">
              No active tasks in progress. Start an approved task from Approved Tasks to begin.
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // --- 5. TASK SUBMISSIONS ---
  if (mode === 'my_submissions') {
    const selectedAsg = submittableAssignments.find((a) => a.assignmentId === selectedAsgId);
    const rem = selectedAsg
      ? formatRemaining(selectedAsg.approvedDeadline || selectedAsg.deadline, nowMs)
      : null;
    const isBlockedByDeadline = Boolean(rem?.overdue);

    return (
      <div className="space-y-5">
        <div className="swas-card rounded-[13px] p-5 space-y-4">
          <div>
            <h3 className="text-[16px] font-bold text-[#172b46]">Submit Completed Work</h3>
            <p className="text-[12px] text-[#5b6d85]">
              Submissions are stamped by the server clock and blocked after the deadline unless an administrator grants an extension.
            </p>
          </div>
          {submittableAssignments.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-[13px] text-[#5b6d85]">
              No started tasks are currently ready for submission. Start an approved task first.
            </div>
          ) : (
            <form onSubmit={handleSubmitWork} className="space-y-3">
              <div>
                <label className="block text-[12px] font-semibold text-[#172b46] mb-1">Active Task</label>
                <select
                  value={selectedAsgId}
                  onChange={(e) => setSelectedAsgId(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
                >
                  {submittableAssignments.map((a) => (
                    <option key={a.assignmentId} value={a.assignmentId}>
                      {a.taskTitle || a.taskId} — Due {formatDate(a.approvedDeadline || a.deadline)} ({a.status.replace('_', ' ')})
                    </option>
                  ))}
                </select>
              </div>
              {selectedAsg && rem ? (
                <div
                  className={`flex items-center gap-2 text-[12px] font-semibold rounded-lg border px-3 py-2 ${
                    rem.overdue
                      ? 'bg-[#fff1f2] text-[#d34552] border-[#fecdd3]'
                      : 'bg-[#e9f2ff] text-[#1265c8] border-[#bfd8fb]'
                  }`}
                >
                  {rem.overdue ? <AlertTriangle className="w-4 h-4" /> : <Calendar className="w-4 h-4" />}
                  {rem.overdue
                    ? `Overdue (${rem.label}). Submission is locked until an administrator extends the deadline.`
                    : `Deadline status: ${rem.label} (Official due date: ${formatDate(selectedAsg.approvedDeadline || selectedAsg.deadline)})`}
                </div>
              ) : null}
              <input
                type="text"
                placeholder="Submission title (optional)"
                value={subTitle}
                onChange={(e) => setSubTitle(e.target.value)}
                disabled={isBlockedByDeadline}
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
              <textarea
                required
                minLength={5}
                rows={4}
                disabled={isBlockedByDeadline}
                placeholder="Describe your completed deliverable, verification notes, and key outcomes..."
                value={subSummary}
                onChange={(e) => setSubSummary(e.target.value)}
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
              <div className="grid sm:grid-cols-2 gap-3">
                <input
                  type="url"
                  disabled={isBlockedByDeadline}
                  placeholder="Optional deliverable link (Drive/GitHub/Docs URL)"
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg disabled:bg-slate-100"
                />
                <label
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-[12px] font-semibold ${
                    isBlockedByDeadline || uploadingFile
                      ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                      : 'bg-white text-[#1265c8] border-[#bfd8fb] hover:bg-[#e9f2ff] cursor-pointer'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadingFile ? 'Uploading...' : 'Attach Deliverable File'}
                  <input
                    type="file"
                    className="hidden"
                    disabled={isBlockedByDeadline || uploadingFile}
                    onChange={handleFileAttach}
                  />
                </label>
              </div>
              {uploadError ? (
                <div className="flex items-start gap-2 rounded-lg border border-[#fecdd3] bg-[#fff1f2] px-3 py-2 text-[12px] text-[#b42318]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{uploadError}</span>
                </div>
              ) : null}
              {subFiles.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {subFiles.map((f) => (
                    <span
                      key={f.docId}
                      className="px-2.5 py-1 rounded bg-[#e9f2ff] text-[#1265c8] text-[11px] font-semibold"
                    >
                      {f.fileName}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={subBusy || isBlockedByDeadline}
                  className="px-4 py-2 rounded-[9px] swas-btn-primary text-[13px] font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {subBusy ? 'Submitting...' : 'Submit for Admin Review'}
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="swas-card rounded-[13px] p-5 space-y-3">
          <h4 className="text-[14px] font-bold text-[#172b46]">Submission History</h4>
          {mySubmissions.map((s) => (
            <div key={s.submissionId} className="border border-[#e1e8f2] rounded-lg p-3.5 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-[13px] text-[#172b46]">{s.title || s.taskTitle || s.submissionId}</strong>
                <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-[#42556f]">
                  {s.status.replace('_', ' ')}
                </span>
              </div>
              <p className="text-[12px] text-[#5b6d85]">Submitted {formatDateTime(s.createdAt)}</p>
              {s.summary ? <p className="text-[12px] text-[#42556f]">{s.summary}</p> : null}
              {s.reviewerNote ? (
                <p className="text-[12px] text-[#7a500c] bg-[#fef7e6] border border-[#f6dfa2] rounded px-2.5 py-1.5">
                  <strong>Admin Review:</strong> {s.reviewerNote}
                </p>
              ) : null}
              {s.status === 'approved' ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {s.walletCreditStatus === 'credited' ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#15966b] bg-[#eaf8f2] border border-[#bce8d4] rounded px-2 py-0.5">
                      <Wallet className="w-3.5 h-3.5" />
                      Wallet Automatically Credited
                      {s.walletCreditRef ? ` · Ref ${s.walletCreditRef}` : ''}
                    </span>
                  ) : s.walletCreditStatus === 'credit_failed' ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#b7791f] bg-[#fef7e6] border border-[#f6dfa2] rounded px-2 py-0.5">
                      <Clock className="w-3.5 h-3.5" />
                      Credit Pending Admin Retry
                    </span>
                  ) : (
                    <span className="text-[11px] text-[#5b6d85]">Awaiting wallet credit settlement</span>
                  )}
                  {s.walletCreditStatus === 'credited' ? (
                    <button
                      type="button"
                      onClick={() => onSwitchTab('withdraw')}
                      className="text-[12px] font-semibold text-[#1265c8] hover:underline cursor-pointer"
                    >
                      Withdraw Funds →
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
          {mySubmissions.length === 0 ? (
            <p className="text-[12px] text-[#5b6d85]">No submissions yet.</p>
          ) : null}
        </div>
      </div>
    );
  }

  // --- 6. COMPLETED TASKS ---
  return (
    <div className="space-y-4">
      <div className="swas-card rounded-[13px] p-4">
        <h3 className="text-[15px] font-bold text-[#172b46]">Completed Tasks (Approved Work)</h3>
        <p className="text-[12px] text-[#5b6d85]">
          Tasks whose submissions were reviewed and approved by an administrator. Approved payments are credited automatically to your SWAS wallet.
        </p>
      </div>
      <div className="space-y-3">
        {completedList.map((a) => {
          const isCredited = a.walletCreditStatus === 'credited' || Boolean(a.finalTxId);
          const isCreditFailed = a.walletCreditStatus === 'credit_failed';
          return (
            <div key={a.assignmentId} className="swas-card rounded-[13px] p-5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h4 className="text-[14px] font-bold text-[#172b46]">{a.taskTitle || a.taskId}</h4>
                <p className="swas-meta">
                  Approved Fee: {formatKes(a.walletCreditAmountKes || a.agreedAmountKes)} · Completed{' '}
                  {formatDateTime(a.completedAt || a.updatedAt)}
                </p>
                {isCredited ? (
                  <p className="text-[12px] text-[#15966b] font-medium flex items-center gap-1.5">
                    <Wallet className="w-3.5 h-3.5" />
                    Credited to SWAS Wallet{a.walletCreditRef ? ` · Ref ${a.walletCreditRef}` : ''}
                  </p>
                ) : isCreditFailed ? (
                  <p className="text-[12px] text-[#b7791f] font-medium flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Approved — Wallet Credit Pending Finance Retry
                  </p>
                ) : (
                  <p className="text-[12px] text-[#5b6d85] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Approved — Awaiting Wallet Credit Settlement
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isCredited ? (
                  <button
                    type="button"
                    onClick={() => onSwitchTab('withdraw')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] swas-btn-primary text-[12px] font-semibold cursor-pointer"
                  >
                    <Wallet className="w-3.5 h-3.5" /> Withdraw Funds
                  </button>
                ) : null}
                <span className="px-2.5 py-1 rounded border text-[11px] font-semibold bg-[#eaf8f2] text-[#15966b] border-[#bce8d4] flex items-center gap-1">
                  <FileCheck2 className="w-3.5 h-3.5" /> Completed
                </span>
              </div>
            </div>
          );
        })}
        {completedList.length === 0 ? (
          <div className="swas-card rounded-[13px] p-10 text-center swas-desc flex flex-col items-center gap-2">
            <CheckCircle2 className="w-6 h-6 text-[#94a3b8]" />
            <span>No completed marketplace tasks yet.</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
