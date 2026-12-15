import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  FileCheck2,
  MessageSquare,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { buildAssignmentWorkspaceUrl } from '../../config/platformIdentity';
import { copyUniversalLinkToClipboard } from '../../lib/universalLinks';
import {
  fetchAssignmentWorkspace,
  postWorkspaceComment,
  startAssignmentWork,
  submitAssignmentWork,
  submitWorkspaceReview,
  updateAssignmentWorkspaceStatus,
  type AssignmentWorkspaceResponse,
} from '../../services/firestoreService';
import type { TaskDocumentRecord } from '../../types/admin';
import { DocumentManagerPanel } from './DocumentManagerPanel';

interface TaskWorkspaceViewProps {
  assignmentId: string;
  viewerRoleOverride?: 'client' | 'worker' | 'super_admin' | 'staff';
  onBack?: () => void;
  onNavigate?: (path: string) => void;
  onStatusChanged?: () => void;
}

function formatDateTime(iso?: string): string {
  if (!iso) return 'Not scheduled';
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

function computeCountdownLabel(targetIso?: string, nowMs = Date.now()): {
  label: string;
  overdue: boolean;
} | null {
  if (!targetIso) return null;
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  const absMin = Math.floor(Math.abs(diffMs) / 60000);
  const days = Math.floor(absMin / 1440);
  const hours = Math.floor((absMin % 1440) / 60);
  const mins = absMin % 60;
  const parts = [days > 0 ? `${days}d` : '', hours > 0 ? `${hours}h` : '', `${mins}m`]
    .filter(Boolean)
    .join(' ');
  return diffMs >= 0
    ? { label: `${parts} remaining`, overdue: false }
    : { label: `Overdue by ${parts}`, overdue: true };
}

export function TaskWorkspaceView({
  assignmentId,
  viewerRoleOverride,
  onBack,
  onStatusChanged,
}: TaskWorkspaceViewProps) {
  const [workspace, setWorkspace] = useState<AssignmentWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedLink, setCopiedLink] = useState(false);

  // Worker submission state
  const [submissionTitle, setSubmissionTitle] = useState('');
  const [submissionSummary, setSubmissionSummary] = useState('');
  const [deliverableUrl, setDeliverableUrl] = useState('');
  const [pendingDeliverableDocs, setPendingDeliverableDocs] = useState<TaskDocumentRecord[]>([]);
  const [submittingWork, setSubmittingWork] = useState(false);
  const [workNotice, setWorkNotice] = useState<string | null>(null);

  // Worker progress tracking state
  const [progressPercentDraft, setProgressPercentDraft] = useState<number>(0);
  const [progressNoteDraft, setProgressNoteDraft] = useState<string>('');
  const [progressBusy, setProgressBusy] = useState(false);

  // Comment state
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);

  // Review state
  const [reviewNotes, setReviewNotes] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  // Dispute modal/panel state
  const [showDisputeBox, setShowDisputeBox] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAssignmentWorkspace(assignmentId);
      setWorkspace(data);
      setProgressPercentDraft(Number(data.assignment?.progressPercent ?? 0));
      setProgressNoteDraft(data.assignment?.progressNote || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Task Delivery Workspace.');
    } finally {
      setLoading(false);
    }
  }, [assignmentId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const role = viewerRoleOverride || workspace?.viewerRole || 'worker';
  const isWorker = role === 'worker';
  const isAdminViewer = role === 'super_admin' || role === 'staff';
  const isClientOrAdmin = role === 'client' || isAdminViewer;

  const assignment = workspace?.assignment;
  const task = workspace?.task;

  const referenceDocs = useMemo(
    () => (workspace?.documents || []).filter((d) => d.category === 'task_reference'),
    [workspace?.documents]
  );

  const deliverableDocs = useMemo(() => {
    const serverDocs = (workspace?.documents || []).filter(
      (d) => d.category !== 'task_reference'
    );
    const map = new Map<string, TaskDocumentRecord>();
    for (const d of serverDocs) map.set(d.docId, d);
    for (const d of pendingDeliverableDocs) map.set(d.docId, d);
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [workspace?.documents, pendingDeliverableDocs]);

  const deadlineState = computeCountdownLabel(assignment?.deadline || task?.deadline, nowMs);
  const slaReviewState = computeCountdownLabel(assignment?.reviewDeadlineAt, nowMs);

  const handleCopyWorkspaceLink = async () => {
    const url =
      workspace?.universalLink?.canonicalUrl || buildAssignmentWorkspaceUrl(assignmentId);
    const ok = await copyUniversalLinkToClipboard(url);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const handleStartWork = async () => {
    setStatusBusy(true);
    setError(null);
    try {
      await startAssignmentWork(assignmentId);
      setWorkNotice('Work officially started and timestamp recorded. Assignment is now In Progress.');
      await loadWorkspace();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start work on this assignment.');
    } finally {
      setStatusBusy(false);
    }
  };

  const handleSaveProgress = async (e: React.FormEvent) => {
    e.preventDefault();
    setProgressBusy(true);
    setError(null);
    try {
      await updateAssignmentWorkspaceStatus(
        assignmentId,
        'in_progress',
        undefined,
        progressPercentDraft,
        progressNoteDraft.trim() || undefined
      );
      setWorkNotice(`Progress updated to ${progressPercentDraft}%.`);
      await loadWorkspace();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update progress.');
    } finally {
      setProgressBusy(false);
    }
  };

  const handleSubmitDeliverables = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!submissionSummary.trim()) {
      setError('Please enter a delivery summary explaining the completed work.');
      return;
    }
    setSubmittingWork(true);
    setError(null);
    setWorkNotice(null);
    try {
      const docIds = pendingDeliverableDocs.map((d) => d.docId);
      await submitAssignmentWork({
        assignmentId,
        ...(submissionTitle.trim() ? { title: submissionTitle.trim() } : {}),
        summary: submissionSummary.trim(),
        ...(deliverableUrl.trim() ? { deliverableUrl: deliverableUrl.trim() } : {}),
        ...(docIds.length > 0 ? { documentIds: docIds } : {}),
      });
      setSubmissionTitle('');
      setSubmissionSummary('');
      setDeliverableUrl('');
      setPendingDeliverableDocs([]);
      setWorkNotice('Deliverables submitted cleanly. Review notifications and SLA timer started.');
      await loadWorkspace();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit deliverables.');
    } finally {
      setSubmittingWork(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentBody.trim() || !assignment) return;
    setPostingComment(true);
    setError(null);
    try {
      await postWorkspaceComment({
        taskId: assignment.taskId,
        assignmentId: assignment.assignmentId,
        body: commentBody.trim(),
      });
      setCommentBody('');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post message.');
    } finally {
      setPostingComment(false);
    }
  };

  const handleReviewDecision = async (
    decision: 'approve' | 'corrections_requested' | 'reject' | 'mark_completed'
  ) => {
    if ((decision === 'corrections_requested' || decision === 'reject') && !reviewNotes.trim()) {
      setError('Please enter reviewer notes explaining what requires correction or rejection.');
      return;
    }
    setSubmittingReview(true);
    setError(null);
    setWorkNotice(null);
    try {
      await submitWorkspaceReview({
        assignmentId,
        decision,
        notes: reviewNotes.trim(),
      });
      setReviewNotes('');
      setWorkNotice(`Workspace updated: ${decision.replace(/_/g, ' ')}.`);
      await loadWorkspace();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record review decision.');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleRaiseDispute = async () => {
    if (!disputeReason.trim()) {
      setError('Please explain why you are raising a dispute.');
      return;
    }
    setStatusBusy(true);
    setError(null);
    try {
      await updateAssignmentWorkspaceStatus(assignmentId, 'disputed', disputeReason.trim());
      setShowDisputeBox(false);
      setDisputeReason('');
      setWorkNotice('Dispute logged and routed to Control Centre supervision.');
      await loadWorkspace();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open dispute.');
    } finally {
      setStatusBusy(false);
    }
  };

  if (loading && !workspace) {
    return (
      <div className="bg-white border border-[#dce4ef] rounded-lg p-8 text-center space-y-2.5">
        <div className="w-7 h-7 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-xs text-[#5d6f87]">Loading Task Delivery Workspace...</p>
      </div>
    );
  }

  if (error && !workspace) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 space-y-3">
        <div className="flex items-center gap-2 text-red-700 font-semibold text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Workspace Access Notice</span>
        </div>
        <p className="text-xs text-[#43556d]">{error}</p>
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="px-3 py-1.5 rounded border border-[#d6e0ec] text-xs font-medium text-[#273852]"
            >
              Go Back
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="px-3 py-1.5 rounded bg-[#1265c8] text-white text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!workspace || !assignment) return null;

  const sortedSubmissions = [...(workspace.submissions || [])].sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  const latestSubmission = sortedSubmissions[0] || null;
  const nextSubmissionVersion =
    (workspace.submissions?.reduce(
      (max, s) => Math.max(max, Number(s.version || s.revisionCount || 0)),
      0
    ) || 0) + 1;

  const hasActivePendingSubmission =
    Boolean(
      latestSubmission &&
        ['submitted', 'under_admin_review'].includes(String(latestSubmission.status).toLowerCase())
    ) &&
    assignment.status !== 'revision_requested' &&
    assignment.supervisionStatus !== 'corrections_requested';

  const canWorkerSubmit =
    isWorker &&
    assignment.status !== 'completed' &&
    assignment.status !== 'cancelled' &&
    assignment.status !== 'approved';

  const canReviewDeliverables =
    isClientOrAdmin &&
    assignment.status !== 'cancelled' &&
    assignment.status !== 'completed' &&
    (workspace.submissions.length > 0 || assignment.status === 'submitted');

  const isClientApprovedAwaitingAdmin =
    assignment.supervisionStatus === 'client_approved' ||
    latestSubmission?.status === 'under_admin_review';

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="bg-white border border-[#dce4ef] rounded-lg px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="mt-0.5 p-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-[#273852] shrink-0"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[#142235] truncate">
              {assignment.taskTitle || task?.title || 'Task Delivery Workspace'}
            </h2>
            <p className="text-xs text-[#5d6f87] mt-0.5 tabular-nums">
              Assignment {assignment.assignmentId} · Status:{' '}
              <span className="font-semibold text-[#18263a] uppercase">
                {String(assignment.supervisionStatus || assignment.status || 'active').replace(
                  /_/g,
                  ' '
                )}
              </span>{' '}
              · Agreed KES {Number(assignment.agreedAmountKes || 0).toLocaleString()}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopyWorkspaceLink()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-xs font-medium text-[#273852] whitespace-nowrap shrink-0"
          >
            {copiedLink ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                Universal Link Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Workspace Link
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#d6e0ec] bg-white hover:bg-[#f2f6fb] text-xs font-medium text-[#273852] whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          {assignment.status !== 'completed' &&
            assignment.status !== 'cancelled' &&
            assignment.status !== 'disputed' && (
              <button
                type="button"
                onClick={() => setShowDisputeBox((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-red-200 bg-white hover:bg-red-50 text-xs font-medium text-red-700 whitespace-nowrap shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Raise Dispute
              </button>
            )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">
          {error}
        </div>
      )}
      {workNotice && (
        <div className="px-4 py-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">
          {workNotice}
        </div>
      )}

      {showDisputeBox && (
        <div className="bg-white border border-red-200 rounded-lg p-4 space-y-3">
          <h3 className="text-xs font-bold text-red-800 uppercase tracking-wide">
            Escalate Assignment to Dispute Resolution
          </h3>
          <textarea
            rows={3}
            value={disputeReason}
            onChange={(e) => setDisputeReason(e.target.value)}
            placeholder="Describe the exact deliverable or payment issue requiring Control Centre review..."
            className="w-full rounded border border-[#cfd9e6] px-3 py-2 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowDisputeBox(false)}
              className="px-3 py-1.5 rounded border border-[#d6e0ec] text-xs font-medium text-[#3c4d66]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={statusBusy}
              onClick={() => void handleRaiseDispute()}
              className="px-3.5 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-60"
            >
              {statusBusy ? 'Submitting...' : 'Submit Dispute'}
            </button>
          </div>
        </div>
      )}

      {/* Key Workspace Metrics & Brief */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white border border-[#dce4ef] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-[#edf2f8] pb-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[#556780]">
              Task Brief & Deliverable Requirements
            </span>
            <span className="text-xs font-medium text-[#1265c8]">
              {task?.category || 'General Task'}
            </span>
          </div>

          <p className="text-xs text-[#22334b] leading-relaxed whitespace-pre-line">
            {task?.description || 'Detailed brief stored on this task record.'}
          </p>

          {(task?.expectedDeliveryFormat || task?.additionalInstructions) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#edf2f8]">
              {task.expectedDeliveryFormat && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5d6f87]">
                    Expected Delivery Format
                  </p>
                  <p className="text-xs text-[#162538] mt-0.5">{task.expectedDeliveryFormat}</p>
                </div>
              )}
              {task.additionalInstructions && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5d6f87]">
                    Additional Instructions
                  </p>
                  <p className="text-xs text-[#162538] mt-0.5 whitespace-pre-line">
                    {task.additionalInstructions}
                  </p>
                </div>
              )}
            </div>
          )}

          {assignment.correctionNotes && (
            <div className="p-3 rounded border border-amber-200 bg-amber-50 text-xs text-amber-900">
              <p className="font-semibold">Latest Review Feedback / Corrections Required</p>
              <p className="mt-1 whitespace-pre-line">{assignment.correctionNotes}</p>
            </div>
          )}

          {/* Live Work Progress Tracker */}
          <div className="pt-3 border-t border-[#edf2f8] space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#162538]">
                Work Execution Progress
              </span>
              <span className="font-mono font-bold text-[#1265c8] tabular-nums">
                {Math.min(100, Math.max(0, Number(assignment.progressPercent ?? 0)))}%
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-[#e9f0f8] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#1265c8] transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(0, Number(assignment.progressPercent ?? 0)))}%`,
                }}
              />
            </div>
            {assignment.progressNote ? (
              <p className="text-[11px] text-[#4c5f78]">
                <strong>Latest Milestone Note:</strong> {assignment.progressNote}
              </p>
            ) : null}

            {canWorkerSubmit && (
              <form
                onSubmit={(e) => void handleSaveProgress(e)}
                className="pt-2 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center"
              >
                <div className="sm:col-span-4 flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={progressPercentDraft}
                    onChange={(e) => setProgressPercentDraft(Number(e.target.value))}
                    className="w-full accent-[#1265c8]"
                    aria-label="Work completion percentage"
                  />
                  <span className="text-xs font-mono font-semibold text-[#1265c8] w-10 text-right tabular-nums">
                    {progressPercentDraft}%
                  </span>
                </div>
                <input
                  type="text"
                  value={progressNoteDraft}
                  onChange={(e) => setProgressNoteDraft(e.target.value)}
                  placeholder="Milestone update note (optional)..."
                  className="sm:col-span-5 rounded border border-[#cfd9e6] px-2.5 py-1.5 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
                />
                <button
                  type="submit"
                  disabled={progressBusy}
                  className="sm:col-span-3 px-3 py-1.5 rounded bg-[#102b50] hover:bg-[#1265c8] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {progressBusy ? 'Saving...' : 'Update Progress'}
                </button>
              </form>
            )}
          </div>
        </div>

        <div className="bg-white border border-[#dce4ef] rounded-lg p-4 space-y-3">
          <div className="border-b border-[#edf2f8] pb-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[#556780]">
              Participants & Schedule
            </span>
          </div>

          <dl className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#5d6f87]">Assigned Specialist</dt>
              <dd className="font-semibold text-[#162538] text-right">
                {assignment.workerName || assignment.workerUid}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#5d6f87]">Client Owner</dt>
              <dd className="font-semibold text-[#162538] text-right">
                {assignment.clientName || assignment.clientId}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#5d6f87]">Started At</dt>
              <dd className="font-medium text-[#162538] tabular-nums text-right">
                {assignment.startedAt ? formatDateTime(assignment.startedAt) : 'Pending Worker Start'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#5d6f87]">Payment Arrangement</dt>
              <dd className="font-medium text-[#162538] text-right">
                {String(assignment.paymentArrangement || 'post_approval').replace(/_/g, ' ')}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-[#5d6f87]">Deadline</dt>
              <dd className="font-medium text-[#162538] tabular-nums text-right">
                {formatDateTime(assignment.deadline || task?.deadline)}
              </dd>
            </div>
            {deadlineState && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#5d6f87]">Delivery Timer</dt>
                <dd
                  className={`font-semibold tabular-nums text-right ${
                    deadlineState.overdue ? 'text-red-700' : 'text-[#1265c8]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {deadlineState.label}
                  </span>
                </dd>
              </div>
            )}
            {slaReviewState &&
              (assignment.status === 'submitted' ||
                isClientApprovedAwaitingAdmin ||
                task?.status === 'under_admin_review') && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[#5d6f87]">90-Min Admin QA SLA</dt>
                  <dd
                    className={`font-semibold tabular-nums text-right ${
                      slaReviewState.overdue ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {slaReviewState.label}
                  </dd>
                </div>
              )}
          </dl>

          {isWorker &&
            !assignment.startedAt &&
            (assignment.status === 'active' || assignment.supervisionStatus === 'pending_start') && (
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => void handleStartWork()}
                className="w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                {statusBusy ? 'Starting...' : 'Confirm & Start Work'}
              </button>
            )}
        </div>
      </div>

      {/* Reference Files attached by Client / Admin */}
      <DocumentManagerPanel
        taskId={assignment.taskId}
        assignmentId={assignment.assignmentId}
        category="task_reference"
        documents={referenceDocs}
        canUpload={isClientOrAdmin}
        canReplace={isClientOrAdmin}
        title="Task Reference Attachments"
        subtitle="Brief documents, templates, and datasets attached to the task"
        emptyLabel="No client reference attachments were attached to this task."
        onDocumentsChange={() => void loadWorkspace()}
      />

      {/* Deliverable Upload & Submission Form (Worker) */}
      {canWorkerSubmit && (
        <div className="bg-white border border-[#dce4ef] rounded-lg p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf2f8] pb-2.5">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#18263a]">
              <FileCheck2 className="w-4 h-4 text-[#1265c8]" />
              <span>
                {assignment.status === 'revision_requested'
                  ? 'Resubmit Corrected Deliverables'
                  : 'Upload & Submit Deliverables'}
              </span>
              {!hasActivePendingSubmission && (
                <span className="px-2 py-0.5 rounded bg-[#e9f2ff] text-[#1265c8] font-mono text-[11px] normal-case">
                  Version v{nextSubmissionVersion}
                </span>
              )}
            </div>
            <span className="text-[11px] text-[#60728a]">
              90-minute Administrative QA SLA timer activates upon submission/approval
            </span>
          </div>

          <DocumentManagerPanel
            taskId={assignment.taskId}
            assignmentId={assignment.assignmentId}
            category="deliverable_submission"
            documents={deliverableDocs}
            canUpload={!hasActivePendingSubmission}
            canReplace={!hasActivePendingSubmission}
            title="Deliverable Files (Versioned)"
            subtitle="Upload PDFs, Word documents, spreadsheets, images, or ZIP archives directly to secure storage"
            emptyLabel="Upload your deliverable files above before submitting."
            onDocumentUploaded={(doc) => {
              setPendingDeliverableDocs((prev) => [
                doc,
                ...prev.filter((p) => p.docId !== doc.docId),
              ]);
            }}
            onDocumentsChange={() => void loadWorkspace()}
          />

          {hasActivePendingSubmission && latestSubmission ? (
            <div className="p-3.5 rounded-lg border border-blue-200 bg-blue-50 text-xs text-blue-900 space-y-1">
              <p className="font-semibold">
                Submission v{latestSubmission.version || latestSubmission.revisionCount || 1} is
                currently under review ({latestSubmission.status.replace(/_/g, ' ').toUpperCase()})
              </p>
              <p>
                Duplicate concurrent submissions are locked while reviewers inspect your current
                deliverable. If corrections are requested, resubmission unlocks automatically.
              </p>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmitDeliverables(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#22334b] mb-1">
                  Deliverable Title
                </label>
                <input
                  type="text"
                  value={submissionTitle}
                  onChange={(e) => setSubmissionTitle(e.target.value)}
                  placeholder={`e.g. Completed Deliverable v${nextSubmissionVersion}`}
                  className="w-full rounded border border-[#cfd9e6] px-3 py-2 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22334b] mb-1">
                  Delivery Summary &amp; Handover Notes *
                </label>
                <textarea
                  rows={3}
                  required
                  value={submissionSummary}
                  onChange={(e) => setSubmissionSummary(e.target.value)}
                  placeholder="Summarize completed deliverables, methodology, and verification checks..."
                  className="w-full rounded border border-[#cfd9e6] px-3 py-2 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#22334b] mb-1">
                  Optional External Reference URL (e.g. Figma, Repository, Live Preview)
                </label>
                <input
                  type="url"
                  value={deliverableUrl}
                  onChange={(e) => setDeliverableUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded border border-[#cfd9e6] px-3 py-2 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submittingWork}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {submittingWork
                    ? 'Submitting...'
                    : assignment.status === 'revision_requested'
                    ? `Resubmit v${nextSubmissionVersion} for Review`
                    : `Submit v${nextSubmissionVersion} for Review`}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Client / Admin Uploaded Deliverables View (when worker uploader is hidden) */}
      {!canWorkerSubmit && (
        <DocumentManagerPanel
          taskId={assignment.taskId}
          assignmentId={assignment.assignmentId}
          category="deliverable_submission"
          documents={deliverableDocs}
          canUpload={isAdminViewer}
          canReplace={false}
          title="Submitted Deliverable Files"
          subtitle="All files uploaded by the assigned specialist for inspection and sign-off"
          emptyLabel="The assigned specialist has not uploaded deliverable files yet."
          onDocumentsChange={() => void loadWorkspace()}
        />
      )}

      {/* Deliverable Review Controls (Client & Authorized Admins) */}
      {canReviewDeliverables && (
        <div className="bg-white border border-[#dce4ef] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf2f8] pb-2.5">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#18263a]">
              <ShieldCheck className="w-4 h-4 text-[#1265c8]" />
              <span>
                {isAdminViewer
                  ? 'Administrative Verification & Final Sign-Off'
                  : 'Client Deliverable Review'}
              </span>
            </div>
            <span className="text-[11px] text-[#60728a]">
              {isAdminViewer
                ? 'Final admin approval marks the job completed and unlocks Finance Control payout release'
                : 'Client approval routes the deliverable to 90-minute Administrative Verification before final payout'}
            </span>
          </div>

          {!isAdminViewer && isClientApprovedAwaitingAdmin ? (
            <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-900 space-y-1">
              <p className="font-semibold">
                Client Approval Recorded — Under Administrative Verification (90-Min SLA)
              </p>
              <p>
                Authorized SWAS TASKS administrators are reviewing the approved submission for final
                quality verification and Finance Control payout release.
                {slaReviewState ? ` (${slaReviewState.label})` : ''}
              </p>
            </div>
          ) : (
            <>
              <textarea
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Enter review feedback, approval confirmation, or specific corrections required (required for corrections/rejection)..."
                className="w-full rounded border border-[#cfd9e6] px-3 py-2 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
              />

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => void handleReviewDecision('corrections_requested')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Request Corrections
                </button>
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => void handleReviewDecision('reject')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Reject Deliverable
                </button>
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => void handleReviewDecision('approve')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded border border-emerald-600 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {isAdminViewer
                    ? 'Approve & Finalize'
                    : 'Approve Work (Send to Admin Review)'}
                </button>
                {isAdminViewer && (
                  <button
                    type="button"
                    disabled={submittingReview}
                    onClick={() => void handleReviewDecision('mark_completed')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Mark Task Completed
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Submission Versions & Review History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#dce4ef] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#e5ecf5] bg-[#f9fbfd] text-xs font-bold uppercase tracking-wider text-[#556780]">
            Submission History ({sortedSubmissions.length})
          </div>
          {sortedSubmissions.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#697b93]">
              No work submissions recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-[#edf2f8]">
              {sortedSubmissions.map((sub, idx) => (
                <div key={sub.submissionId} className="px-4 py-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#162538] tabular-nums">
                      {sub.title ? `${sub.title} · ` : ''}v
                      {sub.revisionCount || sub.version || sortedSubmissions.length - idx} ·{' '}
                      {sub.status.replace(/_/g, ' ').toUpperCase()}
                    </span>
                    <span className="text-[11px] text-[#60728a] tabular-nums">
                      {formatDateTime(sub.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#2b3c54] whitespace-pre-line">{sub.summary}</p>
                  {sub.clientReviewStatus === 'approved' && (
                    <p className="text-[11px] text-emerald-700 font-medium">
                      Client Approved{' '}
                      {sub.clientApprovedAt ? `on ${formatDateTime(sub.clientApprovedAt)}` : ''}
                      {sub.adminApprovedAt
                        ? ` · Admin Verified on ${formatDateTime(sub.adminApprovedAt)}`
                        : ' · Awaiting Admin Verification'}
                    </p>
                  )}
                  {sub.deliverableUrl && (
                    <a
                      href={sub.deliverableUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block text-xs text-[#1265c8] hover:underline break-all"
                    >
                      {sub.deliverableUrl}
                    </a>
                  )}
                  {sub.reviewerNote && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 px-2.5 py-1.5 rounded border border-amber-200">
                      Reviewer Note: {sub.reviewerNote}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Interactive Workspace Comments Thread */}
        <div className="bg-white border border-[#dce4ef] rounded-lg flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-[#e5ecf5] bg-[#f9fbfd] flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#556780]">
            <MessageSquare className="w-3.5 h-3.5 text-[#1265c8]" />
            <span>Workspace Comments ({workspace.comments.length})</span>
          </div>

          <div className="flex-1 max-h-72 overflow-y-auto divide-y divide-[#edf2f8]">
            {workspace.comments.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-[#697b93]">
                No comments yet. Discuss deliverables, clarifications, or timeline updates here.
              </div>
            ) : (
              workspace.comments.map((c) => (
                <div key={c.commentId} className="px-4 py-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-[#162538]">
                      {c.authorName} · {c.authorRole.replace(/_/g, ' ')}
                    </span>
                    <span className="text-[#697b93] tabular-nums">
                      {formatDateTime(c.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#273852] whitespace-pre-line">{c.body}</p>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => void handlePostComment(e)}
            className="p-3 border-t border-[#e5ecf5] bg-[#f9fbfd] flex items-center gap-2"
          >
            <input
              type="text"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder="Write a workspace message..."
              className="flex-1 rounded border border-[#cfd9e6] bg-white px-3 py-1.5 text-xs text-[#18263a] focus:outline-none focus:border-[#1265c8]"
            />
            <button
              type="submit"
              disabled={postingComment || !commentBody.trim()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#1265c8] hover:bg-[#0d54aa] text-white text-xs font-semibold disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              Post
            </button>
          </form>
        </div>
      </div>

      {/* Review & Activity Audit Trail */}
      {workspace.activityLogs.length > 0 && (
        <div className="bg-white border border-[#dce4ef] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#e5ecf5] bg-[#f9fbfd] text-xs font-bold uppercase tracking-wider text-[#556780]">
            Workspace Activity Log
          </div>
          <div className="divide-y divide-[#edf2f8] max-h-56 overflow-y-auto">
            {workspace.activityLogs.map((log) => (
              <div
                key={log.logId}
                className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
              >
                <span className="text-[#1f2e43]">{log.summary}</span>
                <span className="text-[11px] text-[#697b93] tabular-nums shrink-0">
                  {log.actorRole} · {formatDateTime(log.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
