import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Banknote,
  Bell,
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Download,
  ExternalLink,
  FileBarChart2,
  FileCheck2,
  Gavel,
  Mail,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import {
  allocateAdminJob,
  decideAdminProposal,
  exportRecordsToCsv,
  fetchMarketplaceDocuments,
  fetchMarketplaceProposals,
  fetchWorkerWorkload,
  reassignAdminAssignment,
  releaseAssignmentPayment,
  resolveDisputeRecord,
  reviewBidDecision,
  reviewWorkSubmission,
  subscribeCollection,
  submitWorkspaceReview,
  superviseAdminAssignment,
  triggerDeadlineRemindersApi,
  updateAssignmentStatus,
  type WorkerWorkloadRow,
} from '../../services/firestoreService';
import type {
  AssignmentRecord,
  BidRecord,
  ClientAccount,
  DisputeRecord,
  EmailTemplateRecord,
  JobFundingRecord,
  PaymentArrangement,
  TaskDocumentRecord,
  TaskProposal,
  TaskRecord,
  TeamMemberAllocation,
  TransactionRecord,
  UserAccount,
  WalletRecord,
  WorkSubmission,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { DocumentManagerPanel } from '../marketplace/DocumentManagerPanel';
import { TaskWorkspaceView } from '../marketplace/TaskWorkspaceView';
import { DepartmentEmailModal, type DepartmentEmailTarget } from './DepartmentEmailModal';

interface BidsAssignmentsViewProps {
  subId: string;
  onSelectSub: (subId: string) => void;
  bids: BidRecord[];
  assignments: AssignmentRecord[];
  workSubmissions: WorkSubmission[];
  disputes: DisputeRecord[];
  tasks?: TaskRecord[];
  jobFundingRecords?: JobFundingRecord[];
  wallets?: WalletRecord[];
  transactions?: TransactionRecord[];
  users?: UserAccount[];
  clients?: ClientAccount[];
  emailTemplates?: EmailTemplateRecord[];
}

function formatArrangementLabel(arr?: PaymentArrangement): string {
  if (arr === 'advance_before_work') return 'Advance Before Work';
  if (arr === 'advance_and_balance') return 'Advance + Balance';
  return 'After Completion & Approval';
}

export function BidsAssignmentsView({
  subId,
  onSelectSub,
  bids,
  assignments,
  workSubmissions,
  disputes,
  tasks = [],
  wallets = [],
  users = [],
  clients = [],
  emailTemplates = [],
}: BidsAssignmentsViewProps) {
  const { adminProfile, hasAction, hasEmailPermission, hasJobPermission } = useAuth();
  const canEmail = hasEmailPermission('email.compose');
  const canAllocate = hasJobPermission('job.allocate');
  const canSupervise = hasJobPermission('job.supervise');
  const canApprove = hasJobPermission('job.approve');
  const canPay = hasJobPermission('job.pay');

  const [emailTarget, setEmailTarget] = useState<DepartmentEmailTarget | null>(null);
  const [emailSubjectDefault, setEmailSubjectDefault] = useState('');
  const subdepartments =
    EIGHT_DEPARTMENTS.find((d) => d.id === 'bids_assignments')?.subdepartments || [];

  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Allocate Job State
  const [allocTaskId, setAllocTaskId] = useState('');
  const [allocType, setAllocType] = useState<'individual' | 'team'>('individual');
  const [allocWorkerUid, setAllocWorkerUid] = useState('');
  const [allocTeamName, setAllocTeamName] = useState('');
  const [allocTeamMembers, setAllocTeamMembers] = useState<TeamMemberAllocation[]>([]);
  const [allocAgreedKes, setAllocAgreedKes] = useState('');
  const [allocArrangement, setAllocArrangement] = useState<PaymentArrangement>('post_approval');
  const [allocAdvanceKes, setAllocAdvanceKes] = useState('0');
  const [allocApprovalReq, setAllocApprovalReq] = useState(true);
  const [allocConditions, setAllocConditions] = useState('');
  const [allocDeadline, setAllocDeadline] = useState('');
  const [allocNote, setAllocNote] = useState('');
  const [allocBusy, setAllocBusy] = useState(false);

  // Reassign Modal State
  const [reassignTarget, setReassignTarget] = useState<AssignmentRecord | null>(null);
  const [reassignType, setReassignType] = useState<'individual' | 'team'>('individual');
  const [reassignWorkerUid, setReassignWorkerUid] = useState('');
  const [reassignTeamName, setReassignTeamName] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);

  // Supervision Modal State
  const [superviseTarget, setSuperviseTarget] = useState<AssignmentRecord | null>(null);
  const [superviseDecision, setSuperviseDecision] = useState<
    'approved' | 'corrections_requested' | 'rejected'
  >(canApprove ? 'approved' : 'corrections_requested');
  const [superviseNote, setSuperviseNote] = useState('');
  const [superviseBusy, setSuperviseBusy] = useState(false);

  // Live Workload State
  const [liveWorkload, setLiveWorkload] = useState<WorkerWorkloadRow[] | null>(null);
  const [workloadLoading, setWorkloadLoading] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    danger: boolean;
    requireReason: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);

  const [structuredProposals, setStructuredProposals] = useState<TaskProposal[]>([]);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [proposalActionTarget, setProposalActionTarget] = useState<{
    proposal: TaskProposal;
    decision: 'under_review' | 'shortlist' | 'request_clarification' | 'reject' | 'approve_allocate';
  } | null>(null);
  const [proposalReason, setProposalReason] = useState('');
  const [proposalAgreedKes, setProposalAgreedKes] = useState('');
  const [proposalDeadline, setProposalDeadline] = useState('');
  const [proposalBusy, setProposalBusy] = useState(false);
  const [inspectProposal, setInspectProposal] = useState<TaskProposal | null>(null);
  const [inspectProposalDocs, setInspectProposalDocs] = useState<TaskDocumentRecord[]>([]);
  const [workspaceAssignmentId, setWorkspaceAssignmentId] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const activeWorkers = useMemo(
    () =>
      users.filter(
        (u) => u.status === 'active' && (u.accountType === 'worker' || u.accountType === 'hybrid')
      ),
    [users]
  );

  const fallbackWorkload = useMemo<WorkerWorkloadRow[]>(() => {
    const walletMap = new Map<string, WalletRecord>();
    for (const w of wallets) walletMap.set(w.ownerUid || w.walletId, w);

    return activeWorkers.map((w) => {
      const workerAsgs = assignments.filter(
        (a) => a.workerUid === w.uid || (a.teamMemberUids && a.teamMemberUids.includes(w.uid))
      );
      const activeAsgs = workerAsgs.filter((a) =>
        ['active', 'submitted', 'revision_requested'].includes(a.status)
      );
      const pendingCorrections = workerAsgs.filter(
        (a) => a.status === 'revision_requested' || a.supervisionStatus === 'corrections_requested'
      );
      const completedAsgs = workerAsgs.filter(
        (a) => a.status === 'completed' || a.status === 'approved'
      );
      const activeValueKes = activeAsgs.reduce((s, a) => s + Number(a.agreedAmountKes || 0), 0);
      const advancePaidTotal = activeAsgs.reduce((s, a) => s + Number(a.advancePaidKes || 0), 0);
      const wallet = walletMap.get(w.uid);

      return {
        uid: w.uid,
        fullName: w.fullName,
        email: w.email,
        status: w.status,
        verificationStatus: w.verificationStatus,
        skills: w.skills || [],
        activeCount: activeAsgs.length,
        pendingCorrectionsCount: pendingCorrections.length,
        completedCount: completedAsgs.length,
        activeValueKes,
        advancePaidTotal,
        walletAvailableKes: Number(wallet?.availableBalanceKes || 0),
        workloadBand:
          activeAsgs.length === 0 ? 'available' : activeAsgs.length <= 2 ? 'balanced' : 'high',
      };
    });
  }, [activeWorkers, assignments, wallets]);

  const workloadRows = liveWorkload || fallbackWorkload;

  const loadWorkload = useCallback(async () => {
    setWorkloadLoading(true);
    try {
      const rows = await fetchWorkerWorkload();
      setLiveWorkload(rows);
    } catch {
      // keep fallback computed rows
    } finally {
      setWorkloadLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subId === 'workload_monitoring' || subId === 'allocate_reassign') {
      void loadWorkload();
    }
  }, [subId, loadWorkload]);

  const loadStructuredProposals = useCallback(async () => {
    setProposalLoading(true);
    try {
      const list = await fetchMarketplaceProposals();
      setStructuredProposals(list);
    } catch {
      // keep existing state
    } finally {
      setProposalLoading(false);
    }
  }, []);

  const isBidSub = [
    'all_bids',
    'pending_bids',
    'accepted_bids',
    'rejected_bids',
    'withdrawn_bids',
  ].includes(subId);

  useEffect(() => {
    if (!isBidSub && subId !== 'dashboard') return;
    void loadStructuredProposals();
    const unsub = subscribeCollection<TaskProposal>(
      'task_proposals',
      (rows) => {
        setStructuredProposals([...rows].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
      },
      () => undefined
    );
    return () => unsub();
  }, [isBidSub, subId, loadStructuredProposals]);

  useEffect(() => {
    let active = true;
    if (!inspectProposal) {
      setInspectProposalDocs([]);
      return;
    }
    fetchMarketplaceDocuments({
      proposalId: inspectProposal.proposalId,
      taskId: inspectProposal.taskId,
    })
      .then((docs) => {
        if (active) setInspectProposalDocs(docs);
      })
      .catch(() => {
        if (active) setInspectProposalDocs([]);
      });
    return () => {
      active = false;
    };
  }, [inspectProposal]);

  const handleRunDeadlineReminders = async () => {
    setFeedback(null);
    setReminderBusy(true);
    try {
      const res = await triggerDeadlineRemindersApi();
      setFeedback({
        type: 'ok',
        text: `Deadline check complete: ${res.checked} active assignments checked, ${res.dueSoonCount} due within 24h, ${res.overdueCount} overdue, ${res.remindersSent} reminders sent.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to run deadline reminder sweep.',
      });
    } finally {
      setReminderBusy(false);
    }
  };

  const handleProposalDecisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!proposalActionTarget) return;
    setFeedback(null);
    setProposalBusy(true);
    try {
      const { proposal, decision } = proposalActionTarget;
      const res = await decideAdminProposal(proposal.proposalId, {
        decision,
        reason: decision === 'reject' ? proposalReason.trim() : undefined,
        clarificationMessage:
          decision === 'request_clarification' ? proposalReason.trim() : undefined,
        agreedAmountKes:
          decision === 'approve_allocate' && proposalAgreedKes
            ? Math.round(Number(proposalAgreedKes))
            : undefined,
        deadline:
          decision === 'approve_allocate' && proposalDeadline ? proposalDeadline : undefined,
      });
      setFeedback({
        type: 'ok',
        text:
          decision === 'approve_allocate'
            ? `Proposal approved and task allocated to ${proposal.workerName} (${res.assignment?.assignmentId || 'Assigned'}).`
            : `Proposal status updated (${res.status || decision.replace(/_/g, ' ')}).`,
      });
      setProposalActionTarget(null);
      setProposalReason('');
      setProposalAgreedKes('');
      setProposalDeadline('');
      await loadStructuredProposals();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update proposal decision.',
      });
    } finally {
      setProposalBusy(false);
    }
  };

  const allocatableTasks = useMemo(
    () =>
      tasks.filter(
        (t) => t.status !== 'removed' && t.status !== 'rejected' && t.status !== 'completed'
      ),
    [tasks]
  );

  const handleSelectAllocTask = (taskId: string) => {
    setAllocTaskId(taskId);
    const t = tasks.find((item) => item.taskId === taskId);
    if (!t) return;
    setAllocAgreedKes(String(t.budgetKes || 0));
    const arr = t.paymentArrangement || 'post_approval';
    setAllocArrangement(arr);
    setAllocAdvanceKes(String(t.advanceAmountKes ?? (arr === 'advance_before_work' ? t.budgetKes : 0)));
    setAllocApprovalReq(t.approvalRequired !== false);
    setAllocConditions(t.paymentConditions || '');
    setAllocDeadline(t.deadline ? t.deadline.slice(0, 10) : '');
    if (t.allocationMode === 'team') {
      setAllocType('team');
      setAllocTeamName(t.assignedTeamName || '');
    }
  };

  const handleAddTeamMember = (uid: string) => {
    const worker = activeWorkers.find((w) => w.uid === uid);
    if (!worker) return;
    if (allocTeamMembers.some((m) => m.uid === uid)) return;
    setAllocTeamMembers((prev) => [
      ...prev,
      {
        uid: worker.uid,
        name: worker.fullName,
        role: prev.length === 0 ? 'Team Lead' : 'Contributor',
        sharePercent: prev.length === 0 ? 100 : 25,
      },
    ]);
  };

  const handleAllocateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocTaskId || !allocWorkerUid) return;
    setFeedback(null);
    setAllocBusy(true);
    try {
      const lead = activeWorkers.find((w) => w.uid === allocWorkerUid);
      let finalMembers: TeamMemberAllocation[] = [];
      if (allocType === 'team') {
        const list = [...allocTeamMembers];
        if (!list.some((m) => m.uid === allocWorkerUid) && lead) {
          list.unshift({
            uid: lead.uid,
            name: lead.fullName,
            role: 'Team Lead',
            sharePercent: list.length === 0 ? 100 : 50,
          });
        }
        finalMembers = list;
      }

      const res = await allocateAdminJob(allocTaskId, {
        allocationType: allocType,
        workerUid: allocWorkerUid,
        teamName: allocType === 'team' ? allocTeamName.trim() || undefined : undefined,
        teamMembers: allocType === 'team' ? finalMembers : undefined,
        agreedAmountKes: allocAgreedKes ? Math.round(Number(allocAgreedKes)) : undefined,
        paymentArrangement: allocArrangement,
        advanceAmountKes:
          allocArrangement === 'post_approval' ? 0 : Math.round(Number(allocAdvanceKes || 0)),
        paymentConditions: allocConditions.trim() || undefined,
        approvalRequired: allocApprovalReq,
        deadline: allocDeadline || undefined,
        note: allocNote.trim() || undefined,
      });

      setFeedback({
        type: 'ok',
        text: `Job allocated to ${res.assignment.workerName} (${res.assignment.assignmentId}).`,
      });
      setAllocTaskId('');
      setAllocTeamName('');
      setAllocTeamMembers([]);
      setAllocNote('');
      void loadWorkload();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Allocation failed.' });
    } finally {
      setAllocBusy(false);
    }
  };

  const handleReassignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignTarget || !reassignWorkerUid) return;
    setFeedback(null);
    setReassignBusy(true);
    try {
      const targetWorker = activeWorkers.find((w) => w.uid === reassignWorkerUid);
      const res = await reassignAdminAssignment(reassignTarget.assignmentId, {
        workerUid: reassignWorkerUid,
        allocationType: reassignType,
        teamName: reassignType === 'team' ? reassignTeamName.trim() || undefined : undefined,
        teamMembers:
          reassignType === 'team' && targetWorker
            ? [{ uid: targetWorker.uid, name: targetWorker.fullName, role: 'Team Lead', sharePercent: 100 }]
            : undefined,
        reason: reassignReason.trim(),
      });
      setFeedback({
        type: 'ok',
        text: `Reassigned "${res.assignment.taskTitle || res.assignment.assignmentId}" to ${
          res.assignment.workerName
        }.`,
      });
      setReassignTarget(null);
      setReassignReason('');
      void loadWorkload();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Reassignment failed.' });
    } finally {
      setReassignBusy(false);
    }
  };

  const handleSuperviseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!superviseTarget) return;
    setFeedback(null);
    setSuperviseBusy(true);
    try {
      await superviseAdminAssignment(superviseTarget.assignmentId, {
        decision: superviseDecision,
        note: superviseNote.trim() || undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Supervision decision '${superviseDecision.replace(/_/g, ' ')}' recorded for ${
          superviseTarget.taskTitle || superviseTarget.assignmentId
        }.`,
      });
      setSuperviseTarget(null);
      setSuperviseNote('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Supervision update failed.' });
    } finally {
      setSuperviseBusy(false);
    }
  };

  const handleQuickPay = (a: AssignmentRecord, paymentType: 'advance' | 'balance') => {
    const label = paymentType === 'advance' ? 'Release Advance Payment' : 'Release Balance Payment';
    const amountPreview =
      paymentType === 'advance'
        ? Number(a.advanceAmountKes || 0)
        : Math.max(0, Number(a.agreedAmountKes || 0) - Number(a.advancePaidKes || 0) - Number(a.finalPaidKes || 0));

    setConfirmState({
      open: true,
      title: `${label} · KES ${amountPreview.toLocaleString()}`,
      description: `Credit KES ${amountPreview.toLocaleString()} to ${
        a.allocationType === 'team' ? `${a.teamName || 'team members'}` : a.workerName || a.workerUid
      }'s verified wallet?`,
      danger: false,
      requireReason: true,
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          await releaseAssignmentPayment(a.assignmentId, {
            paymentType,
            provider: 'wallet_escrow',
            note: reason,
          });
          setFeedback({
            type: 'ok',
            text: `${label} completed (KES ${amountPreview.toLocaleString()}) for ${
              a.taskTitle || a.assignmentId
            }.`,
          });
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Payment release failed.' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const isBidView = [
    'all_bids',
    'pending_bids',
    'accepted_bids',
    'rejected_bids',
    'withdrawn_bids',
  ].includes(subId);

  const filteredBids = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bids.filter((b) => {
      if (subId === 'pending_bids' && b.status !== 'pending') return false;
      if (subId === 'accepted_bids' && b.status !== 'accepted') return false;
      if (subId === 'rejected_bids' && b.status !== 'rejected') return false;
      if (subId === 'withdrawn_bids' && b.status !== 'withdrawn') return false;
      if (!q) return true;
      return (
        (b.taskTitle || b.taskId).toLowerCase().includes(q) ||
        (b.workerName || b.workerUid).toLowerCase().includes(q)
      );
    });
  }, [bids, subId, search]);

  const filteredStructuredProposals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return structuredProposals.filter((p) => {
      const st = (p.status || '').toLowerCase();
      if (
        subId === 'pending_bids' &&
        !['submitted', 'pending', 'under_review', 'shortlisted', 'clarification_requested'].includes(st)
      ) {
        return false;
      }
      if (subId === 'accepted_bids' && st !== 'accepted') return false;
      if (subId === 'rejected_bids' && st !== 'rejected') return false;
      if (subId === 'withdrawn_bids' && st !== 'withdrawn') return false;
      if (!q) return true;
      return (
        (p.taskTitle || p.taskId).toLowerCase().includes(q) ||
        (p.workerName || p.workerUid).toLowerCase().includes(q) ||
        (p.proposedApproach || '').toLowerCase().includes(q)
      );
    });
  }, [structuredProposals, subId, search]);

  const adminReviewQueue = useMemo(() => {
    const q = search.trim().toLowerCase();
    const seenAsgIds = new Set<string>();
    const items: Array<{
      submission: WorkSubmission | null;
      assignment: AssignmentRecord | undefined;
      assignmentId: string;
      taskTitle: string;
      workerName: string;
      clientApprovedAt?: string;
      reviewDeadlineAt?: string;
    }> = [];

    for (const s of workSubmissions) {
      if (s.status !== 'under_admin_review') continue;
      const asg = assignments.find((a) => a.assignmentId === s.assignmentId);
      if (asg?.status === 'completed' || asg?.status === 'approved') continue;
      seenAsgIds.add(s.assignmentId);
      const deadlineAt =
        s.reviewDeadlineAt ||
        (s.clientApprovedAt
          ? new Date(new Date(s.clientApprovedAt).getTime() + 90 * 60 * 1000).toISOString()
          : undefined);
      items.push({
        submission: s,
        assignment: asg,
        assignmentId: s.assignmentId,
        taskTitle: s.taskTitle || asg?.taskTitle || s.assignmentId,
        workerName: s.workerName || asg?.workerName || s.workerUid,
        clientApprovedAt: s.clientApprovedAt || asg?.clientApprovedAt,
        reviewDeadlineAt: deadlineAt,
      });
    }

    for (const a of assignments) {
      if (seenAsgIds.has(a.assignmentId)) continue;
      if (a.supervisionStatus !== 'client_approved' && a.status !== 'under_admin_review') continue;
      if (a.status === 'completed' || a.status === 'approved') continue;
      const latestSub = [...workSubmissions]
        .filter((s) => s.assignmentId === a.assignmentId)
        .sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0] || null;
      const approvedAt = a.clientApprovedAt || latestSub?.clientApprovedAt;
      const deadlineAt =
        latestSub?.reviewDeadlineAt ||
        (approvedAt ? new Date(new Date(approvedAt).getTime() + 90 * 60 * 1000).toISOString() : undefined);
      items.push({
        submission: latestSub,
        assignment: a,
        assignmentId: a.assignmentId,
        taskTitle: a.taskTitle || a.assignmentId,
        workerName: a.workerName || a.workerUid,
        clientApprovedAt: approvedAt,
        reviewDeadlineAt: deadlineAt,
      });
    }

    return items
      .filter((item) => {
        if (!q) return true;
        return (
          item.taskTitle.toLowerCase().includes(q) ||
          item.workerName.toLowerCase().includes(q) ||
          item.assignmentId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (a.reviewDeadlineAt || '9999').localeCompare(b.reviewDeadlineAt || '9999'));
  }, [workSubmissions, assignments, search]);

  const filteredAssignments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments.filter((a) => {
      if (subId === 'active_assignments' && !['active', 'in_progress'].includes(a.status)) return false;
      if (subId === 'work_submissions' && a.status !== 'submitted') return false;
      if (subId === 'revision_requests' && a.status !== 'revision_requested') return false;
      if (subId === 'assignment_approvals' && a.status !== 'approved' && a.status !== 'completed') {
        return false;
      }
      if (subId === 'dispute_management' && a.status !== 'disputed') return false;
      if (!q) return true;
      return (
        (a.taskTitle || a.taskId).toLowerCase().includes(q) ||
        (a.workerName || a.workerUid).toLowerCase().includes(q) ||
        (a.teamName || '').toLowerCase().includes(q)
      );
    });
  }, [assignments, subId, search]);

  const filteredSubmissions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workSubmissions.filter((s) => {
      if (!q) return true;
      return (
        (s.taskTitle || s.taskId).toLowerCase().includes(q) ||
        (s.workerName || s.workerUid).toLowerCase().includes(q)
      );
    });
  }, [workSubmissions, search]);

  const filteredDisputes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return disputes.filter((d) => {
      if (!q) return true;
      return (
        (d.taskTitle || d.taskId).toLowerCase().includes(q) ||
        d.reason.toLowerCase().includes(q) ||
        d.openedByUid.toLowerCase().includes(q)
      );
    });
  }, [disputes, search]);

  const workerPerformanceRows = useMemo(() => {
    const map = new Map<
      string,
      { workerName: string; total: number; completed: number; disputed: number; totalKes: number }
    >();
    for (const a of assignments) {
      const existing = map.get(a.workerUid) || {
        workerName: a.workerName || a.workerUid,
        total: 0,
        completed: 0,
        disputed: 0,
        totalKes: 0,
      };
      existing.total += 1;
      if (a.status === 'completed' || a.status === 'approved') {
        existing.completed += 1;
        existing.totalKes += Number(a.agreedAmountKes || 0);
      }
      if (a.status === 'disputed') existing.disputed += 1;
      map.set(a.workerUid, existing);
    }
    return Array.from(map.entries()).map(([uid, row]) => ({ uid, ...row }));
  }, [assignments]);

  const bidsPagination = usePaginatedList(filteredBids, 15);
  const assignmentsPagination = usePaginatedList(filteredAssignments, 15);
  const submissionsPagination = usePaginatedList(filteredSubmissions, 15);
  const disputesPagination = usePaginatedList(filteredDisputes, 15);
  const perfPagination = usePaginatedList(workerPerformanceRows, 15);

  const handleAssignmentAction = (
    assignment: AssignmentRecord,
    nextStatus: AssignmentRecord['status'],
    label: string,
    danger = false
  ) => {
    if (!adminProfile) return;
    setConfirmState({
      open: true,
      title: `${label} · ${assignment.taskTitle || assignment.assignmentId}`,
      description:
        'Agreed task price remains locked. This status change and your mandatory justification note will be permanently logged.',
      danger,
      requireReason: true,
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          await updateAssignmentStatus(adminProfile, assignment.assignmentId, nextStatus, reason);
          setFeedback({ type: 'ok', text: `Assignment ${assignment.assignmentId} updated to ${nextStatus}.` });
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleBidReview = (bid: BidRecord, decision: 'accepted' | 'rejected') => {
    setConfirmState({
      open: true,
      title: `${decision === 'accepted' ? 'Accept' : 'Reject'} Bid · KES ${Number(bid.amountKes).toLocaleString()}`,
      description: `Confirm ${decision} decision for bid ${bid.bidId} on "${bid.taskTitle || bid.taskId}".`,
      danger: decision === 'rejected',
      requireReason: false,
      onConfirm: async () => {
        setFeedback(null);
        try {
          await reviewBidDecision(bid.bidId, decision);
          setFeedback({ type: 'ok', text: `Bid ${bid.bidId} marked ${decision}.` });
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Bid review failed' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleSubmissionReview = (
    sub: WorkSubmission,
    nextStatus: WorkSubmission['status'],
    label: string,
    danger = false
  ) => {
    if (!adminProfile) return;
    setConfirmState({
      open: true,
      title: `${label} · ${sub.taskTitle || sub.submissionId}`,
      description: 'Update work submission status and notify the assignment lifecycle.',
      danger,
      requireReason: true,
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          await reviewWorkSubmission(adminProfile, sub.submissionId, nextStatus, reason);
          setFeedback({ type: 'ok', text: `Submission ${sub.submissionId} updated to ${nextStatus}.` });
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Submission review failed' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleAdminReviewDecision = (
    assignmentId: string,
    submissionId: string | undefined,
    taskTitle: string,
    decision: 'approve' | 'corrections_requested' | 'reject',
    label: string
  ) => {
    const requireReason = decision !== 'approve';
    setConfirmState({
      open: true,
      title: `${label} · ${taskTitle}`,
      description:
        decision === 'approve'
          ? 'Confirm final Administrative QA approval. This marks the assignment & job Completed/Approved, triggers any referral bonus, and unlocks Finance Control payout release.'
          : 'Provide clear quality notes for the worker and client before returning this submission.',
      danger: decision === 'reject',
      requireReason,
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          const res = await submitWorkspaceReview({
            assignmentId,
            submissionId,
            decision,
            notes: reason.trim() || undefined,
          });
          setFeedback({
            type: 'ok',
            text:
              decision === 'approve'
                ? `Final Admin QA approved (${res.assignmentStatus}). Job completed and payout unlocked in Finance Control.`
                : `Admin review recorded (${res.assignmentStatus.replace(/_/g, ' ')}).`,
          });
        } catch (err) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Administrative review action failed.',
          });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleDisputeDecision = (
    dispute: DisputeRecord,
    nextStatus: 'under_review' | 'resolved_client' | 'resolved_worker' | 'dismissed',
    label: string
  ) => {
    setConfirmState({
      open: true,
      title: `${label} · ${dispute.taskTitle || dispute.disputeId}`,
      description: 'Record official administrative dispute resolution in Cloud Firestore.',
      danger: nextStatus === 'dismissed',
      requireReason: true,
      onConfirm: async (reason) => {
        setFeedback(null);
        try {
          await resolveDisputeRecord(dispute.disputeId, nextStatus, reason);
          setFeedback({ type: 'ok', text: `Dispute ${dispute.disputeId} updated to ${nextStatus}.` });
        } catch (err) {
          setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Dispute update failed' });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const handleExportReport = () => {
    exportRecordsToCsv(
      `swas-bids-assignments-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Assignment ID',
        'Task Title',
        'Allocation Type',
        'Worker / Team',
        'Agreed KES',
        'Payment Arrangement',
        'Advance Paid KES',
        'Final Paid KES',
        'Supervision Status',
        'Status',
        'Created At',
      ],
      assignments.map((a) => [
        a.assignmentId,
        a.taskTitle || a.taskId,
        a.allocationType || 'client_bid',
        a.teamName ? `${a.teamName} (${a.workerName || a.workerUid})` : a.workerName || a.workerUid,
        a.agreedAmountKes,
        a.paymentArrangement || 'post_approval',
        a.advancePaidKes || 0,
        a.finalPaidKes || 0,
        a.supervisionStatus || 'pending_start',
        a.status,
        a.createdAt,
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">
            Job Allocation, Supervision &amp; Assignments
          </h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Allocate individual or team jobs, monitor worker workloads, supervise deliverables, and manage bids and disputes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {(canSupervise || canApprove || canAllocate || hasAction('update')) ? (
            <button
              type="button"
              onClick={() => void handleRunDeadlineReminders()}
              disabled={reminderBusy}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md whitespace-nowrap disabled:opacity-60"
            >
              <Bell className="w-3.5 h-3.5 text-[#1265C8]" />
              {reminderBusy ? 'Checking...' : 'Check Deadlines & Reminders'}
            </button>
          ) : null}
          {canAllocate ? (
            <button
              type="button"
              onClick={() => onSelectSub('allocate_reassign')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md whitespace-nowrap"
            >
              <UserPlus className="w-4 h-4" />
              Allocate Job
            </button>
          ) : null}
          {hasAction('export') ? (
            <button
              type="button"
              onClick={handleExportReport}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export Assignments CSV
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Total Bids &amp; Proposals</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">{bids.length}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Active Assignments</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#1265C8]">
            {assignments.filter((a) => ['active', 'in_progress'].includes(a.status)).length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Admin QA Queue (90m SLA)</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#E6A23C]">
            {adminReviewQueue.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Open Disputes</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#D34552]">
            {
              disputes.filter((d) => d.status === 'open' || d.status === 'under_review').length ||
              assignments.filter((a) => a.status === 'disputed').length
            }
          </p>
        </div>
      </div>

      {subId === 'allocate_reassign' ? (
        <div className="space-y-6">
          {canAllocate ? (
            <form
              onSubmit={handleAllocateSubmit}
              className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
            >
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Allocate Job to Individual Worker or Team
                </h2>
                <p className="typo-meta text-[#75869D] mt-0.5">
                  Assign a job directly, monitor current worker load, and confirm flexible payment terms.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Select Job</label>
                  <select
                    required
                    value={allocTaskId}
                    onChange={(e) => handleSelectAllocTask(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Choose a job...</option>
                    {allocatableTasks.map((t) => (
                      <option key={t.taskId} value={t.taskId}>
                        {t.title} — KES {Number(t.budgetKes).toLocaleString()} ({t.fundingStatus || 'unfunded'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Allocation Type</label>
                  <select
                    value={allocType}
                    onChange={(e) => setAllocType(e.target.value as 'individual' | 'team')}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="individual">Individual Worker</option>
                    <option value="team">Team Allocation (Multi-Worker Split)</option>
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    {allocType === 'team' ? 'Team Lead Worker' : 'Assigned Worker'}
                  </label>
                  <select
                    required
                    value={allocWorkerUid}
                    onChange={(e) => setAllocWorkerUid(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select active worker...</option>
                    {activeWorkers.map((w) => {
                      const row = workloadRows.find((r) => r.uid === w.uid);
                      return (
                        <option key={w.uid} value={w.uid}>
                          {w.fullName} — {row ? `${row.activeCount} active` : '0 active'} ({w.email})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Agreed Amount (KES)</label>
                  <input
                    type="number"
                    required
                    min={50}
                    value={allocAgreedKes}
                    onChange={(e) => setAllocAgreedKes(e.target.value)}
                    className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                  />
                </div>

                {allocType === 'team' ? (
                  <div className="md:col-span-2 p-4 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block typo-label text-[#172B46] mb-1">Team Name</label>
                        <input
                          type="text"
                          value={allocTeamName}
                          onChange={(e) => setAllocTeamName(e.target.value)}
                          placeholder="e.g. Delivery Squad Alpha"
                          className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                        />
                      </div>
                      <div>
                        <label className="block typo-label text-[#172B46] mb-1">Add Team Member</label>
                        <div className="flex gap-2">
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              if (e.target.value) {
                                handleAddTeamMember(e.target.value);
                                e.target.value = '';
                              }
                            }}
                            className="flex-1 px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">+ Add worker to team...</option>
                            {activeWorkers.map((w) => (
                              <option key={w.uid} value={w.uid}>
                                {w.fullName}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {allocTeamMembers.length > 0 ? (
                      <div className="space-y-2">
                        {allocTeamMembers.map((member, idx) => (
                          <div
                            key={member.uid}
                            className="flex flex-wrap items-center gap-2 bg-white p-2 rounded border border-slate-200 typo-meta"
                          >
                            <span className="font-medium text-[#172B46] flex-1 min-w-[140px]">
                              {member.name}
                            </span>
                            <input
                              type="text"
                              value={member.role || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setAllocTeamMembers((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, role: val } : m))
                                );
                              }}
                              placeholder="Role"
                              className="px-2 py-1 border border-slate-300 rounded text-xs w-32"
                            />
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={1}
                                max={100}
                                value={member.sharePercent ?? 50}
                                onChange={(e) => {
                                  const val = Number(e.target.value || 1);
                                  setAllocTeamMembers((prev) =>
                                    prev.map((m, i) =>
                                      i === idx ? { ...m, sharePercent: val } : m
                                    )
                                  );
                                }}
                                className="px-2 py-1 border border-slate-300 rounded text-xs w-16 tabular-nums"
                              />
                              <span className="text-xs text-[#75869D]">%</span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setAllocTeamMembers((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-[#D34552] hover:opacity-80 p-1"
                              aria-label="Remove member"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Payment Arrangement</label>
                  <select
                    value={allocArrangement}
                    onChange={(e) => {
                      const next = e.target.value as PaymentArrangement;
                      setAllocArrangement(next);
                      const agreed = Math.round(Number(allocAgreedKes || 0));
                      if (next === 'post_approval') setAllocAdvanceKes('0');
                      else if (next === 'advance_before_work') setAllocAdvanceKes(String(agreed));
                      else setAllocAdvanceKes(String(Math.round(agreed * 0.4)));
                    }}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="post_approval">Payment After Work Completion &amp; Approval</option>
                    <option value="advance_before_work">Advance Payment Before Work Begins</option>
                    <option value="advance_and_balance">Advance + Post-Approval Balance</option>
                  </select>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Advance Amount (KES)</label>
                  <input
                    type="number"
                    min={0}
                    disabled={allocArrangement === 'post_approval'}
                    value={allocArrangement === 'post_approval' ? '0' : allocAdvanceKes}
                    onChange={(e) => setAllocAdvanceKes(e.target.value)}
                    className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Target Deadline</label>
                  <input
                    type="date"
                    value={allocDeadline}
                    onChange={(e) => setAllocDeadline(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <label className="flex items-center gap-2 pt-5 cursor-pointer typo-meta text-[#172B46]">
                  <input
                    type="checkbox"
                    checked={allocApprovalReq}
                    onChange={(e) => setAllocApprovalReq(e.target.checked)}
                  />
                  <span>Require work approval before final balance disbursement</span>
                </label>

                <div className="md:col-span-2">
                  <label className="block typo-label text-[#172B46] mb-1">
                    Payment &amp; Execution Conditions
                  </label>
                  <input
                    type="text"
                    value={allocConditions}
                    onChange={(e) => setAllocConditions(e.target.value)}
                    placeholder="Optional milestone criteria or kickoff terms..."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-2 border-t border-slate-200">
                <button
                  type="submit"
                  disabled={allocBusy || !allocTaskId || !allocWorkerUid}
                  className="inline-flex items-center gap-2 px-5 py-2.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
                >
                  <Plus className="w-4 h-4" />
                  {allocBusy ? 'Allocating...' : 'Confirm Job Allocation'}
                </button>
              </div>
            </form>
          ) : (
            <div className="p-4 rounded-md bg-amber-50 border border-amber-200 typo-meta text-[#B7791F]">
              Job allocation controls require <code>job.allocate</code> permission.
            </div>
          )}

          {/* Managed Assignments Overview Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="typo-card-heading text-[#172B46]">
                Active Allocations, Reassignment &amp; Supervision Tracking
              </h2>
            </div>
            {assignmentsPagination.pagedItems.length === 0 ? (
              <EmptyState
                title="No Job Assignments Yet"
                description="Allocate a job above or accept a bid to track worker execution, supervision, and payments."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-4 py-3 font-medium">Job &amp; Allocation</th>
                        <th className="px-4 py-3 font-medium">Payment &amp; Funding</th>
                        <th className="px-4 py-3 font-medium">Supervision</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {assignmentsPagination.pagedItems.map((a) => {
                        const isSettled = a.status === 'completed' || Boolean(a.finalTxId);
                        const canPayAdvance =
                          canPay &&
                          a.status !== 'cancelled' &&
                          a.paymentArrangement !== 'post_approval' &&
                          !a.advanceTxId &&
                          Number(a.advanceAmountKes || 0) > 0;
                        const isWorkApproved =
                          a.supervisionStatus === 'approved' ||
                          a.status === 'approved' ||
                          a.status === 'completed';
                        const canPayBalance =
                          canPay &&
                          a.status !== 'cancelled' &&
                          !a.finalTxId &&
                          (!a.approvalRequired || isWorkApproved) &&
                          Number(a.agreedAmountKes || 0) -
                            Number(a.advancePaidKes || 0) -
                            Number(a.finalPaidKes || 0) >
                            0;

                        return (
                          <tr key={a.assignmentId} className="hover:bg-slate-50">
                            <td className="px-4 py-3">
                              <p className="font-medium text-[#172B46]">
                                {a.taskTitle || a.assignmentId}
                              </p>
                              <p className="typo-small text-[#75869D]">
                                {a.allocationType === 'team' ? (
                                  <span className="inline-flex items-center gap-1 text-[#1265C8] font-medium">
                                    <Users className="w-3 h-3" />
                                    {a.teamName || 'Team'} ({a.teamMembers?.length || 1}) · Lead:{' '}
                                    {a.workerName}
                                  </span>
                                ) : (
                                  a.workerName || a.workerUid
                                )}
                                {a.reassignmentCount ? ` · Reassigned ${a.reassignmentCount}x` : ''}
                              </p>
                            </td>
                            <td className="px-4 py-3 typo-meta">
                              <p className="font-medium text-[#172B46] tabular-nums">
                                KES {Number(a.agreedAmountKes).toLocaleString()} ·{' '}
                                {formatArrangementLabel(a.paymentArrangement)}
                              </p>
                              <p className="typo-small text-[#75869D] tabular-nums">
                                Adv Paid: KES {Number(a.advancePaidKes || 0).toLocaleString()} · Final Paid: KES{' '}
                                {Number(a.finalPaidKes || 0).toLocaleString()}
                              </p>
                              <StatusText status={a.fundingStatus || 'unfunded'} />
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={a.supervisionStatus || 'pending_start'} />
                              {a.correctionNotes ? (
                                <p className="typo-small text-[#75869D] max-w-[180px] truncate mt-0.5">
                                  {a.correctionNotes}
                                </p>
                              ) : null}
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={a.status} />
                            </td>
                            <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setWorkspaceAssignmentId(a.assignmentId)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                              >
                                <ClipboardList className="w-3 h-3" />
                                Open Workspace
                              </button>
                              {canAllocate && !isSettled ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReassignTarget(a);
                                    setReassignType(a.allocationType === 'team' ? 'team' : 'individual');
                                    setReassignWorkerUid(activeWorkers[0]?.uid || a.workerUid);
                                    setReassignTeamName(a.teamName || '');
                                  }}
                                  className="text-xs font-medium text-[#1265C8] hover:underline"
                                >
                                  Reassign
                                </button>
                              ) : null}
                              {(canSupervise || canApprove) && a.status !== 'cancelled' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSuperviseTarget(a);
                                    setSuperviseDecision(
                                      canApprove ? 'approved' : 'corrections_requested'
                                    );
                                    setSuperviseNote('');
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                                >
                                  <ClipboardCheck className="w-3 h-3" />
                                  Supervise
                                </button>
                              ) : null}
                              {canPayAdvance ? (
                                <button
                                  type="button"
                                  onClick={() => handleQuickPay(a, 'advance')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  <Banknote className="w-3 h-3" />
                                  Pay Advance
                                </button>
                              ) : null}
                              {canPayBalance ? (
                                <button
                                  type="button"
                                  onClick={() => handleQuickPay(a, 'balance')}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  <Banknote className="w-3 h-3" />
                                  Pay Balance
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <TablePagination
                  page={assignmentsPagination.page}
                  pageSize={assignmentsPagination.pageSize}
                  totalItems={assignmentsPagination.totalItems}
                  totalPages={assignmentsPagination.totalPages}
                  onPageChange={assignmentsPagination.setPage}
                  onPageSizeChange={assignmentsPagination.setPageSize}
                />
              </>
            )}
          </div>
        </div>
      ) : subId === 'workload_monitoring' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5 text-[#1265C8]" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Live Worker Workload &amp; Capacity Monitor
                </h2>
                <p className="typo-meta text-[#75869D]">
                  Active assignments, pending corrections, active KES exposure, and available wallet balances.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadWorkload()}
              disabled={workloadLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${workloadLoading ? 'animate-spin' : ''}`} />
              Refresh Load
            </button>
          </div>
          {workloadRows.length === 0 ? (
            <EmptyState
              title="No Active Workers Registered"
              description="Registered and active workers appear here with real-time assignment load."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Worker</th>
                    <th className="px-4 py-3 font-medium text-right">Active Jobs</th>
                    <th className="px-4 py-3 font-medium text-right">Corrections</th>
                    <th className="px-4 py-3 font-medium text-right">Completed</th>
                    <th className="px-4 py-3 font-medium text-right">Active Value (KES)</th>
                    <th className="px-4 py-3 font-medium text-right">Wallet Available</th>
                    <th className="px-4 py-3 font-medium">Capacity</th>
                    {canAllocate ? <th className="px-4 py-3 font-medium text-right">Assign</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {workloadRows.map((row) => (
                    <tr key={row.uid} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#172B46]">{row.fullName}</p>
                        <p className="typo-small text-[#75869D]">{row.email}</p>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold text-[#172B46]">
                        {row.activeCount}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#E6A23C]">
                        {row.pendingCorrectionsCount}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#15966B]">
                        {row.completedCount}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        KES {Number(row.activeValueKes).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-[#75869D]">
                        KES {Number(row.walletAvailableKes).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">
                        <StatusText status={row.workloadBand} />
                      </td>
                      {canAllocate ? (
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setAllocWorkerUid(row.uid);
                              onSelectSub('allocate_reassign');
                            }}
                            className="text-xs font-medium text-[#1265C8] hover:underline"
                          >
                            Allocate Job →
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : subId === 'dashboard' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h2 className="typo-card-heading text-[#172B46]">Workforce Operational Queues</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'admin_reviews',
                  label: 'Administrative Reviews (90m SLA)',
                  count: adminReviewQueue.length,
                  icon: ShieldCheck,
                },
                {
                  id: 'allocate_reassign',
                  label: 'Allocate & Reassign Jobs',
                  count: assignments.filter((a) => ['active', 'in_progress'].includes(a.status)).length,
                  icon: UserPlus,
                },
                {
                  id: 'workload_monitoring',
                  label: 'Worker Workload Monitor',
                  count: activeWorkers.length,
                  icon: Activity,
                },
                {
                  id: 'pending_bids',
                  label: 'Pending Bids & Proposals',
                  count: structuredProposals.filter((p) =>
                    ['submitted', 'pending', 'under_review', 'shortlisted', 'clarification_requested'].includes((p.status || '').toLowerCase())
                  ).length || bids.filter((b) => b.status === 'pending').length,
                  icon: Briefcase,
                },
                {
                  id: 'work_submissions',
                  label: 'Submissions Review',
                  count: workSubmissions.filter((s) => s.status === 'submitted').length,
                  icon: FileCheck2,
                },
                {
                  id: 'dispute_management',
                  label: 'Dispute Resolution',
                  count: disputes.filter((d) => d.status === 'open' || d.status === 'under_review').length,
                  icon: Gavel,
                },
                {
                  id: 'assignment_approvals',
                  label: 'Completed Approvals',
                  count: assignments.filter((a) => a.status === 'approved' || a.status === 'completed').length,
                  icon: CheckCircle2,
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
                        <p className="typo-meta text-[#75869D]">Open workspace</p>
                      </div>
                    </div>
                    <span className="tabular-nums text-lg font-semibold text-[#172B46]">
                      {card.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="typo-card-heading text-[#172B46]">Active Disputes Summary</h2>
              <button
                type="button"
                onClick={() => onSelectSub('dispute_management')}
                className="typo-meta font-medium text-[#1265C8] hover:underline"
              >
                Manage Disputes
              </button>
            </div>
            {disputes.length === 0 ? (
              <p className="typo-meta text-[#75869D]">No disputes recorded in Cloud Firestore.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {disputes.slice(0, 5).map((d) => (
                  <div key={d.disputeId} className="py-2.5 flex items-center justify-between gap-2 typo-meta">
                    <div className="min-w-0">
                      <p className="font-medium text-[#172B46] truncate">
                        {d.taskTitle || d.assignmentId}
                      </p>
                      <p className="text-[#75869D] truncate">{d.reason}</p>
                    </div>
                    <StatusText status={d.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subId === 'reports' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <FileBarChart2 className="w-5 h-5 text-[#1265C8]" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Workforce Completion &amp; Dispute Report
                </h2>
                <p className="typo-meta text-[#75869D]">
                  Calculated from verified Firestore bids, assignments, submissions, and disputes.
                </p>
              </div>
            </div>
            {hasAction('export') ? (
              <button
                type="button"
                onClick={handleExportReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-white bg-[#1265C8] rounded-md"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 typo-body">
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Bid Acceptance Rate</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {bids.length
                  ? `${Math.round((bids.filter((b) => b.status === 'accepted').length / bids.length) * 100)}%`
                  : '0%'}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Completed / Approved Assignments</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#15966B]">
                {assignments.filter((a) => a.status === 'completed' || a.status === 'approved').length} /{' '}
                {assignments.length}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Total Agreed Escrow Value</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                KES{' '}
                {assignments
                  .reduce((acc, a) => acc + Number(a.agreedAmountKes || 0), 0)
                  .toLocaleString()}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by task title, worker, team, or ID..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          {subId === 'worker_performance' ? (
            workerPerformanceRows.length === 0 ? (
              <EmptyState
                title="No Worker Performance Data Yet"
                description="Performance summaries are calculated strictly from completed and disputed Firestore assignments."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Worker</th>
                      <th className="px-4 py-3 font-medium text-right">Assignments</th>
                      <th className="px-4 py-3 font-medium text-right">Completed</th>
                      <th className="px-4 py-3 font-medium text-right">Disputes</th>
                      <th className="px-4 py-3 font-medium text-right">Completed Value (KES)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {perfPagination.pagedItems.map((row) => (
                      <tr key={row.uid}>
                        <td className="px-4 py-3 font-medium text-[#172B46]">{row.workerName}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.total}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-[#15966B]">
                          {row.completed}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-[#D34552]">
                          {row.disputed}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          KES {row.totalKes.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <TablePagination
                  page={perfPagination.page}
                  pageSize={perfPagination.pageSize}
                  totalItems={perfPagination.totalItems}
                  totalPages={perfPagination.totalPages}
                  onPageChange={perfPagination.setPage}
                  onPageSizeChange={perfPagination.setPageSize}
                />
              </div>
            )
          ) : subId === 'work_submissions' ? (
            filteredSubmissions.length === 0 && filteredAssignments.length === 0 ? (
              <EmptyState
                title="No Work Submissions Recorded"
                description="Deliverables submitted by workers via the public website appear here for supervision and review."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Task / Assignment</th>
                      <th className="px-4 py-3 font-medium">Worker</th>
                      <th className="px-4 py-3 font-medium">Deliverable</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Supervision</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {submissionsPagination.pagedItems.map((s) => (
                      <tr key={s.submissionId} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{s.taskTitle || s.assignmentId}</p>
                          {s.summary ? (
                            <p className="text-xs text-[#75869D] line-clamp-1">{s.summary}</p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-[#75869D]">{s.workerName || s.workerUid}</td>
                        <td className="px-4 py-3 text-xs">
                          {s.deliverableUrl ? (
                            <a
                              href={s.deliverableUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#1265C8] hover:underline font-mono"
                            >
                              Deliverable
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <span className="text-[#75869D]">No file link</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={s.status} />
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          {canApprove && s.status !== 'approved' ? (
                            <button
                              type="button"
                              onClick={() => handleSubmissionReview(s, 'approved', 'Approve Submission')}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Approve
                            </button>
                          ) : null}
                          {canSupervise && s.status === 'submitted' ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleSubmissionReview(s, 'revision_requested', 'Request Corrections')
                              }
                              className="text-xs font-medium text-[#E6A23C] hover:underline"
                            >
                              Request Corrections
                            </button>
                          ) : null}
                          {canSupervise && s.status !== 'rejected' ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleSubmissionReview(s, 'rejected', 'Reject Submission', true)
                              }
                              className="text-xs font-medium text-[#D34552] hover:underline"
                            >
                              Reject
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                    {filteredSubmissions.length === 0 &&
                      assignmentsPagination.pagedItems.map((a) => (
                        <tr key={a.assignmentId} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-medium text-[#172B46]">
                            {a.taskTitle || a.assignmentId}
                          </td>
                          <td className="px-4 py-3 text-[#75869D]">{a.workerName || a.workerUid}</td>
                          <td className="px-4 py-3 text-xs text-[#75869D]">
                            {a.submissionUrl || 'Submitted assignment'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={a.status} />
                          </td>
                          <td className="px-4 py-3 text-right space-x-2">
                            {canSupervise || canApprove ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSuperviseTarget(a);
                                  setSuperviseDecision(
                                    canApprove ? 'approved' : 'corrections_requested'
                                  );
                                }}
                                className="text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                Supervise
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
                </div>
                <TablePagination
                  page={submissionsPagination.page}
                  pageSize={submissionsPagination.pageSize}
                  totalItems={submissionsPagination.totalItems}
                  totalPages={submissionsPagination.totalPages}
                  onPageChange={submissionsPagination.setPage}
                  onPageSizeChange={submissionsPagination.setPageSize}
                />
              </div>
            )
          ) : subId === 'admin_reviews' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-[#F3F6FA] border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-[#1265C8] shrink-0 mt-0.5" />
                  <div>
                    <h2 className="typo-card-heading text-[#172B46]">
                      Administrative Quality Assurance Queue (90-Minute SLA)
                    </h2>
                    <p className="typo-meta text-[#75869D]">
                      Submissions approved by clients enter this gate for administrative verification. Finalizing approval marks the job Completed and unlocks Finance Control payout release.
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded bg-white border border-slate-200 font-mono text-xs font-semibold text-[#172B46]">
                  {adminReviewQueue.length} awaiting review
                </span>
              </div>

              {adminReviewQueue.length === 0 ? (
                <EmptyState
                  title="No Submissions Pending Administrative Review"
                  description="Client-approved deliverables awaiting the 90-minute administrative quality gate appear here automatically."
                />
              ) : (
                <div className="space-y-3">
                  {adminReviewQueue.map((item) => {
                    const deadlineMs = item.reviewDeadlineAt
                      ? new Date(item.reviewDeadlineAt).getTime()
                      : NaN;
                    const diffMin = Number.isFinite(deadlineMs)
                      ? Math.round((deadlineMs - nowMs) / 60000)
                      : null;
                    const isOverdue = diffMin !== null && diffMin <= 0;
                    const isUrgent = diffMin !== null && diffMin > 0 && diffMin <= 20;
                    const slaLabel =
                      diffMin === null
                        ? '90m SLA active'
                        : isOverdue
                        ? `SLA overdue by ${Math.abs(diffMin)}m`
                        : `${diffMin}m remaining in 90m SLA`;

                    return (
                      <div
                        key={item.assignmentId}
                        className={`bg-white border rounded-lg p-5 space-y-3 ${
                          isOverdue ? 'border-red-300' : isUrgent ? 'border-amber-300' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="typo-section-heading text-[#172B46]">
                                {item.submission?.title || item.taskTitle}
                              </h3>
                              {item.submission?.version ? (
                                <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-xs font-semibold text-[#172B46]">
                                  v{item.submission.version}
                                </span>
                              ) : null}
                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-xs font-semibold ${
                                  isOverdue
                                    ? 'bg-red-50 border-red-200 text-[#D34552]'
                                    : isUrgent
                                    ? 'bg-amber-50 border-amber-200 text-[#B7791F]'
                                    : 'bg-blue-50 border-blue-200 text-[#1265C8]'
                                }`}
                              >
                                <Clock className="w-3 h-3" />
                                {slaLabel}
                              </span>
                            </div>
                            <p className="typo-meta text-[#75869D] mt-1">
                              Task: <strong className="text-[#172B46]">{item.taskTitle}</strong> &middot; Worker:{' '}
                              <strong className="text-[#172B46]">{item.workerName}</strong> &middot; Value:{' '}
                              <strong className="font-mono text-[#172B46]">
                                KES {Number(item.assignment?.agreedAmountKes || 0).toLocaleString()}
                              </strong>
                              {item.clientApprovedAt
                                ? ` · Client Approved ${new Date(item.clientApprovedAt).toLocaleString()}`
                                : ''}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setWorkspaceAssignmentId(item.assignmentId)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md"
                            >
                              <ClipboardList className="w-3.5 h-3.5 text-[#1265C8]" />
                              Inspect Workspace
                            </button>
                            {(canApprove || hasAction('approve')) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  handleAdminReviewDecision(
                                    item.assignmentId,
                                    item.submission?.submissionId,
                                    item.taskTitle,
                                    'approve',
                                    'Final Admin Approve & Complete'
                                  )
                                }
                                className="inline-flex items-center gap-1 px-3 py-1.5 typo-button text-white bg-[#15966B] hover:bg-emerald-700 rounded-md"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Final Approve &amp; Complete
                              </button>
                            ) : null}
                            {(canSupervise || canApprove) ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAdminReviewDecision(
                                      item.assignmentId,
                                      item.submission?.submissionId,
                                      item.taskTitle,
                                      'corrections_requested',
                                      'Request Corrections'
                                    )
                                  }
                                  className="px-3 py-1.5 typo-button text-[#B7791F] bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md"
                                >
                                  Request Corrections
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAdminReviewDecision(
                                      item.assignmentId,
                                      item.submission?.submissionId,
                                      item.taskTitle,
                                      'reject',
                                      'Reject Deliverable'
                                    )
                                  }
                                  className="px-3 py-1.5 typo-button text-[#D34552] bg-red-50 border border-red-200 hover:bg-red-100 rounded-md"
                                >
                                  Reject
                                </button>
                              </>
                            ) : null}
                          </div>
                        </div>

                        {item.submission?.summary ? (
                          <p className="typo-meta text-[#172B46] bg-[#F3F6FA] border border-slate-200 rounded p-3 whitespace-pre-line">
                            {item.submission.summary}
                          </p>
                        ) : null}
                        {item.submission?.deliverableUrl ? (
                          <a
                            href={item.submission.deliverableUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-mono text-[#1265C8] hover:underline"
                          >
                            Open External Deliverable URL <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : subId === 'dispute_management' ? (
            filteredDisputes.length === 0 && filteredAssignments.length === 0 ? (
              <EmptyState
                title="No Disputes in Queue"
                description="Disputes escalated by clients or workers appear here for evidence review and binding resolution."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Dispute / Task</th>
                      <th className="px-4 py-3 font-medium">Opened By</th>
                      <th className="px-4 py-3 font-medium">Reason</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium text-right">Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {disputesPagination.pagedItems.map((d) => (
                      <tr key={d.disputeId} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{d.taskTitle || d.assignmentId}</p>
                          <p className="typo-small font-mono text-[#75869D]">{d.disputeId}</p>
                        </td>
                        <td className="px-4 py-3 capitalize typo-meta text-[#75869D]">
                          {d.openedByRole} ({d.openedByUid})
                        </td>
                        <td className="px-4 py-3 typo-meta text-[#172B46] max-w-xs truncate">
                          {d.reason}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={d.status} />
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          {hasAction('edit') && d.status === 'open' ? (
                            <button
                              type="button"
                              onClick={() => handleDisputeDecision(d, 'under_review', 'Mark Under Review')}
                              className="text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              Review
                            </button>
                          ) : null}
                          {hasAction('approve') && (d.status === 'open' || d.status === 'under_review') ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleDisputeDecision(d, 'resolved_worker', 'Resolve for Worker')}
                                className="text-xs font-medium text-[#15966B] hover:underline"
                              >
                                Worker Wins
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDisputeDecision(d, 'resolved_client', 'Resolve for Client')}
                                className="text-xs font-medium text-[#E6A23C] hover:underline"
                              >
                                Client Wins
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDisputeDecision(d, 'dismissed', 'Dismiss Dispute')}
                                className="text-xs font-medium text-[#D34552] hover:underline"
                              >
                                Dismiss
                              </button>
                            </>
                          ) : null}
                          {canEmail
                            ? (() => {
                                const party =
                                  users.find((u) => u.uid === d.openedByUid) ||
                                  clients.find(
                                    (c) => c.clientId === d.openedByUid || c.ownerUid === d.openedByUid
                                  );
                                const partyEmail = party?.email;
                                if (!partyEmail) return null;
                                const partyName = 'fullName' in party ? party.fullName : party.name;
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEmailSubjectDefault(
                                        `SWAS TASKS – Dispute Notice (${d.disputeId})`
                                      );
                                      setEmailTarget({
                                        name: partyName,
                                        email: partyEmail,
                                        uid: d.openedByUid,
                                        recipientType: d.openedByRole === 'client' ? 'client' : 'worker',
                                        sourceRecord: `disputes/${d.disputeId}`,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                                  >
                                    <Mail className="w-3 h-3" />
                                    Email
                                  </button>
                                );
                              })()
                            : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <TablePagination
                  page={disputesPagination.page}
                  pageSize={disputesPagination.pageSize}
                  totalItems={disputesPagination.totalItems}
                  totalPages={disputesPagination.totalPages}
                  onPageChange={disputesPagination.setPage}
                  onPageSizeChange={disputesPagination.setPageSize}
                />
              </div>
            )
          ) : isBidView ? (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="typo-card-heading text-[#172B46]">
                      Structured Task Proposals ({filteredStructuredProposals.length})
                    </h2>
                    <p className="typo-meta text-[#75869D]">
                      Full worker proposals with delivery estimates, skill matches, attachments, and one-click allocation.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadStructuredProposals()}
                    disabled={proposalLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-[#172B46] bg-[#F3F6FA] border border-slate-200 hover:bg-[#E9F2FF] rounded-md"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${proposalLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
                {filteredStructuredProposals.length === 0 ? (
                  <EmptyState
                    title="No Structured Proposals in This Filter"
                    description="Workers applying via the structured proposal workflow will appear here with full execution plans."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full typo-table">
                      <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                        <tr>
                          <th className="px-4 py-3 font-medium">Task &amp; Approach</th>
                          <th className="px-4 py-3 font-medium">Worker &amp; Skills</th>
                          <th className="px-4 py-3 font-medium text-right">Amount &amp; ETA</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium text-right">Proposal Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredStructuredProposals.map((p) => {
                          const pst = (p.status || '').toLowerCase();
                          const isActionable = ['submitted', 'pending', 'under_review', 'shortlisted', 'clarification_requested'].includes(pst);
                          return (
                            <tr key={p.proposalId} className="hover:bg-slate-50">
                              <td className="px-4 py-3 max-w-xs">
                                <p className="font-medium text-[#172B46]">{p.taskTitle || p.taskId}</p>
                                <p className="typo-small text-[#75869D] line-clamp-2 mt-0.5">
                                  {p.proposedApproach}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <p className="font-medium text-[#172B46]">{p.workerName || p.workerUid}</p>
                                {p.matchingSkills?.length ? (
                                  <p className="typo-small text-[#75869D] mt-0.5">
                                    Skills: {p.matchingSkills.slice(0, 4).join(', ')}
                                  </p>
                                ) : null}
                              </td>
                              <td className="px-4 py-3 text-right tabular-nums">
                                <p className="font-semibold text-[#172B46]">
                                  KES {Number(p.amountKes || 0).toLocaleString()}
                                </p>
                                <p className="typo-small text-[#75869D]">
                                  {p.estimatedDeliveryTime || `${p.estimatedDeliveryDays || '-'}d`}
                                </p>
                              </td>
                              <td className="px-4 py-3">
                                <StatusText status={p.status} />
                              </td>
                              <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setInspectProposal(p)}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                                >
                                  <Paperclip className="w-3 h-3" />
                                  Inspect / Files
                                </button>
                                {(canSupervise || canApprove || hasAction('approve')) && isActionable ? (
                                  <>
                                    {pst !== 'under_review' ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setProposalActionTarget({ proposal: p, decision: 'under_review' });
                                          setProposalReason('');
                                        }}
                                        className="text-xs font-medium text-[#1265C8] hover:underline"
                                      >
                                        Review
                                      </button>
                                    ) : null}
                                    {pst !== 'shortlisted' ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setProposalActionTarget({ proposal: p, decision: 'shortlist' });
                                          setProposalReason('');
                                        }}
                                        className="text-xs font-medium text-[#1265C8] hover:underline"
                                      >
                                        Shortlist
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setProposalActionTarget({
                                          proposal: p,
                                          decision: 'request_clarification',
                                        });
                                        setProposalReason('');
                                      }}
                                      className="text-xs font-medium text-[#B7791F] hover:underline"
                                    >
                                      Clarify
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setProposalActionTarget({ proposal: p, decision: 'reject' });
                                        setProposalReason('');
                                      }}
                                      className="text-xs font-medium text-[#D34552] hover:underline"
                                    >
                                      Reject
                                    </button>
                                  </>
                                ) : null}
                                {(canAllocate || hasAction('approve')) && isActionable ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setProposalActionTarget({ proposal: p, decision: 'approve_allocate' });
                                      setProposalAgreedKes(String(p.amountKes || 0));
                                      setProposalDeadline('');
                                      setProposalReason('');
                                    }}
                                    className="text-xs font-semibold text-[#15966B] hover:underline"
                                  >
                                    Approve &amp; Allocate
                                  </button>
                                ) : null}
                                {p.assignmentId ? (
                                  <button
                                    type="button"
                                    onClick={() => setWorkspaceAssignmentId(p.assignmentId || null)}
                                    className="text-xs font-medium text-[#102B50] hover:underline"
                                  >
                                    Workspace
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

              {filteredBids.length === 0 ? (
                <EmptyState
                  title="No Legacy Bids Found"
                  description="Worker bids submitted on published SWAS TASKS will appear here in real time."
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-5 py-3 border-b border-slate-200">
                    <h3 className="typo-card-heading text-[#172B46]">Marketplace Bid Ledger</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full typo-table">
                    <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                      <tr>
                        <th className="px-4 py-3 font-medium">Task</th>
                        <th className="px-4 py-3 font-medium">Worker</th>
                        <th className="px-4 py-3 font-medium text-right">Bid Amount</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium text-right">Submitted / Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {bidsPagination.pagedItems.map((b) => (
                        <tr key={b.bidId} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-medium text-[#172B46]">
                            {b.taskTitle || b.taskId}
                          </td>
                          <td className="px-4 py-3 text-[#75869D]">{b.workerName || b.workerUid}</td>
                          <td className="px-4 py-3 text-right tabular-nums">
                            KES {Number(b.amountKes).toLocaleString()}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={b.status} />
                          </td>
                          <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                            {hasAction('approve') && b.status === 'pending' ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleBidReview(b, 'accepted')}
                                  className="text-xs font-medium text-[#15966B] hover:underline"
                                >
                                  Accept
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleBidReview(b, 'rejected')}
                                  className="text-xs font-medium text-[#D34552] hover:underline"
                                >
                                  Reject
                                </button>
                              </>
                            ) : (
                              <span className="tabular-nums typo-meta text-[#75869D]">
                                {new Date(b.createdAt).toLocaleDateString()}
                              </span>
                            )}
                            {canEmail
                              ? (() => {
                                  const worker = users.find((u) => u.uid === b.workerUid);
                                  if (!worker?.email) return null;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEmailSubjectDefault(
                                          `SWAS TASKS – Bid Update: ${b.taskTitle || b.taskId}`
                                        );
                                        setEmailTarget({
                                          name: worker.fullName,
                                          email: worker.email,
                                          uid: worker.uid,
                                          recipientType: 'worker',
                                          sourceRecord: `bids/${b.bidId}`,
                                        });
                                      }}
                                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                                    >
                                      <Mail className="w-3 h-3" />
                                      Email
                                    </button>
                                  );
                                })()
                              : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                  <TablePagination
                    page={bidsPagination.page}
                    pageSize={bidsPagination.pageSize}
                    totalItems={bidsPagination.totalItems}
                    totalPages={bidsPagination.totalPages}
                    onPageChange={bidsPagination.setPage}
                    onPageSizeChange={bidsPagination.setPageSize}
                  />
                </div>
              )}
            </div>
          ) : filteredAssignments.length === 0 ? (
            <EmptyState
              title="No Assignments in This View"
              description="Awarded or allocated assignments, work submissions, and supervision outcomes stored in Firestore will appear here."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Assignment / Task</th>
                    <th className="px-4 py-3 font-medium">Worker / Team</th>
                    <th className="px-4 py-3 font-medium">Payment Terms</th>
                    <th className="px-4 py-3 font-medium">Supervision &amp; Status</th>
                    <th className="px-4 py-3 font-medium text-right">Governance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {assignmentsPagination.pagedItems.map((a) => {
                    const isSettled = a.status === 'completed' || Boolean(a.finalTxId);
                    return (
                      <tr key={a.assignmentId} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{a.taskTitle || a.assignmentId}</p>
                          {a.disputeReason ? (
                            <p className="typo-meta text-[#D34552] mt-0.5">{a.disputeReason}</p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-[#75869D]">
                          {a.allocationType === 'team' ? (
                            <span>
                              {a.teamName || 'Team'} ({a.workerName || a.workerUid})
                            </span>
                          ) : (
                            a.workerName || a.workerUid
                          )}
                        </td>
                        <td className="px-4 py-3 tabular-nums typo-meta">
                          <p className="font-medium text-[#172B46]">
                            KES {Number(a.agreedAmountKes).toLocaleString()}
                          </p>
                          <p className="typo-small text-[#75869D]">
                            {formatArrangementLabel(a.paymentArrangement)}
                          </p>
                        </td>
                        <td className="px-4 py-3 space-y-1">
                          <div>
                            <StatusText status={a.status} />
                          </div>
                          {a.supervisionStatus ? (
                            <div>
                              <StatusText status={a.supervisionStatus} />
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setWorkspaceAssignmentId(a.assignmentId)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#102B50] hover:underline"
                          >
                            <ClipboardList className="w-3 h-3" />
                            Open Workspace
                          </button>
                          {canAllocate && !isSettled ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReassignTarget(a);
                                setReassignType(a.allocationType === 'team' ? 'team' : 'individual');
                                setReassignWorkerUid(activeWorkers[0]?.uid || a.workerUid);
                                setReassignTeamName(a.teamName || '');
                              }}
                              className="text-xs font-medium text-[#1265C8] hover:underline"
                            >
                              Reassign
                            </button>
                          ) : null}
                          {(canSupervise || canApprove) && a.status !== 'cancelled' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSuperviseTarget(a);
                                setSuperviseDecision(
                                  canApprove ? 'approved' : 'corrections_requested'
                                );
                              }}
                              className="text-xs font-medium text-[#15966B] hover:underline"
                            >
                              Supervise
                            </button>
                          ) : null}
                          {hasAction('update') && a.status === 'disputed' ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleAssignmentAction(a, 'cancelled', 'Resolve & Cancel', true)
                              }
                              className="text-xs font-medium text-[#D34552] hover:underline"
                            >
                              Cancel
                            </button>
                          ) : null}
                          {canEmail
                            ? (() => {
                                const worker = users.find((u) => u.uid === a.workerUid);
                                if (!worker?.email) return null;
                                return (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEmailSubjectDefault(
                                        `SWAS TASKS – Assignment Update: ${a.taskTitle || a.assignmentId}`
                                      );
                                      setEmailTarget({
                                        name: worker.fullName,
                                        email: worker.email,
                                        uid: worker.uid,
                                        recipientType: 'worker',
                                        sourceRecord: `assignments/${a.assignmentId}`,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                                  >
                                    <Mail className="w-3 h-3" />
                                    Email
                                  </button>
                                );
                              })()
                            : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
              <TablePagination
                page={assignmentsPagination.page}
                pageSize={assignmentsPagination.pageSize}
                totalItems={assignmentsPagination.totalItems}
                totalPages={assignmentsPagination.totalPages}
                onPageChange={assignmentsPagination.setPage}
                onPageSizeChange={assignmentsPagination.setPageSize}
              />
            </div>
          )}
        </>
      )}

      {/* Reassign Assignment Modal (job.allocate Only) */}
      {reassignTarget && canAllocate ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleReassignSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">Reassign Job Assignment</h3>
              <button
                type="button"
                onClick={() => setReassignTarget(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-0.5">
              <p className="font-semibold text-[#172B46]">
                {reassignTarget.taskTitle || reassignTarget.assignmentId}
              </p>
              <p className="text-[#75869D]">
                Current Assignee: {reassignTarget.workerName || reassignTarget.workerUid}
              </p>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Allocation Mode</label>
              <select
                value={reassignType}
                onChange={(e) => setReassignType(e.target.value as 'individual' | 'team')}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="individual">Individual Worker</option>
                <option value="team">Team Allocation</option>
              </select>
            </div>
            {reassignType === 'team' ? (
              <div>
                <label className="block typo-label text-[#172B46] mb-1">Team Name</label>
                <input
                  type="text"
                  value={reassignTeamName}
                  onChange={(e) => setReassignTeamName(e.target.value)}
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>
            ) : null}
            <div>
              <label className="block typo-label text-[#172B46] mb-1">New Assigned Worker / Lead</label>
              <select
                required
                value={reassignWorkerUid}
                onChange={(e) => setReassignWorkerUid(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                {activeWorkers.map((w) => (
                  <option key={w.uid} value={w.uid}>
                    {w.fullName} ({w.email})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                Mandatory Reassignment Reason
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Explain why this assignment is being transferred..."
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setReassignTarget(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reassignBusy || reassignReason.trim().length < 3}
                className="px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {reassignBusy ? 'Reassigning...' : 'Confirm Reassignment'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Work Supervision & Review Modal */}
      {superviseTarget && (canSupervise || canApprove) ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSuperviseSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">Work Supervision &amp; Review</h3>
              <button
                type="button"
                onClick={() => setSuperviseTarget(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const latestSub = [...workSubmissions]
                .filter((s) => s.assignmentId === superviseTarget.assignmentId)
                .sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
              return (
                <div className="p-3.5 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-1.5">
                  <p className="font-semibold text-[#172B46]">
                    {superviseTarget.taskTitle || superviseTarget.assignmentId}
                  </p>
                  <p className="text-[#75869D]">
                    Worker: {superviseTarget.workerName || superviseTarget.workerUid} · Agreed: KES{' '}
                    {Number(superviseTarget.agreedAmountKes).toLocaleString()}
                  </p>
                  {latestSub ? (
                    <div className="pt-1 border-t border-slate-200 space-y-1">
                      <p className="text-[#172B46]">{latestSub.summary || 'Deliverable submitted.'}</p>
                      {latestSub.deliverableUrl ? (
                        <a
                          href={latestSub.deliverableUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#1265C8] hover:underline font-mono text-xs"
                        >
                          Open Deliverable Link <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-[#75869D]">
                      {superviseTarget.submissionUrl
                        ? `Submission URL: ${superviseTarget.submissionUrl}`
                        : 'No formal deliverable attachment yet — supervisor review applies directly to assignment.'}
                    </p>
                  )}
                </div>
              );
            })()}

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Supervision Decision</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {canApprove ? (
                  <button
                    type="button"
                    onClick={() => setSuperviseDecision('approved')}
                    className={`p-2.5 rounded-md border text-xs font-semibold ${
                      superviseDecision === 'approved'
                        ? 'border-[#15966B] bg-emerald-50 text-[#15966B]'
                        : 'border-slate-200 text-[#172B46]'
                    }`}
                  >
                    Approve Work
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setSuperviseDecision('corrections_requested')}
                  className={`p-2.5 rounded-md border text-xs font-semibold ${
                    superviseDecision === 'corrections_requested'
                      ? 'border-[#B7791F] bg-amber-50 text-[#B7791F]'
                      : 'border-slate-200 text-[#172B46]'
                  }`}
                >
                  Request Corrections
                </button>
                <button
                  type="button"
                  onClick={() => setSuperviseDecision('rejected')}
                  className={`p-2.5 rounded-md border text-xs font-semibold ${
                    superviseDecision === 'rejected'
                      ? 'border-[#D34552] bg-red-50 text-[#D34552]'
                      : 'border-slate-200 text-[#172B46]'
                  }`}
                >
                  Reject Work
                </button>
              </div>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                Supervisor Feedback{' '}
                {superviseDecision === 'approved' ? '(Optional)' : '(Required)'}
              </label>
              <textarea
                rows={3}
                required={superviseDecision !== 'approved'}
                minLength={superviseDecision !== 'approved' ? 3 : 0}
                value={superviseNote}
                onChange={(e) => setSuperviseNote(e.target.value)}
                placeholder="Provide clear quality feedback, correction checklist, or sign-off notes..."
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setSuperviseTarget(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  superviseBusy ||
                  (superviseDecision !== 'approved' && superviseNote.trim().length < 3)
                }
                className="px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {superviseBusy ? 'Recording...' : 'Submit Supervision Decision'}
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
          requireReason={confirmState.requireReason}
          reasonLabel="Audited authorization note"
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
        />
      ) : null}

      <DepartmentEmailModal
        open={Boolean(emailTarget)}
        onClose={() => setEmailTarget(null)}
        department="bids_assignments"
        initialRecipient={emailTarget}
        defaultSubject={emailSubjectDefault}
        templates={emailTemplates}
      />

      {inspectProposal ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="typo-section-heading text-[#172B46]">
                  Proposal Details · {inspectProposal.taskTitle || inspectProposal.taskId}
                </h3>
                <p className="typo-meta text-[#75869D]">
                  Submitted by {inspectProposal.workerName} · KES{' '}
                  {Number(inspectProposal.amountKes || 0).toLocaleString()} ·{' '}
                  {inspectProposal.estimatedDeliveryTime || `${inspectProposal.estimatedDeliveryDays || '-'} days`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectProposal(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 typo-meta">
              <div>
                <p className="font-semibold text-[#172B46]">Proposed Approach</p>
                <p className="text-[#75869D] whitespace-pre-wrap mt-0.5">
                  {inspectProposal.proposedApproach}
                </p>
              </div>
              {inspectProposal.relevantExperience ? (
                <div>
                  <p className="font-semibold text-[#172B46]">Relevant Experience</p>
                  <p className="text-[#75869D] whitespace-pre-wrap mt-0.5">
                    {inspectProposal.relevantExperience}
                  </p>
                </div>
              ) : null}
              {inspectProposal.comments ? (
                <div>
                  <p className="font-semibold text-[#172B46]">Additional Notes</p>
                  <p className="text-[#75869D] whitespace-pre-wrap mt-0.5">
                    {inspectProposal.comments}
                  </p>
                </div>
              ) : null}
              {inspectProposal.clarificationNote ? (
                <div className="p-3 rounded bg-amber-50 border border-amber-200 space-y-1">
                  <p className="font-semibold text-[#B7791F]">Clarification Requested</p>
                  <p className="text-[#172B46] whitespace-pre-wrap">{inspectProposal.clarificationNote}</p>
                  {inspectProposal.clarificationResponse ? (
                    <p className="text-[#15966B] pt-1 border-t border-amber-200">
                      <strong>Worker Response:</strong> {inspectProposal.clarificationResponse}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <DocumentManagerPanel
              taskId={inspectProposal.taskId}
              proposalId={inspectProposal.proposalId}
              category="proposal_attachment"
              documents={inspectProposalDocs}
              canUpload={false}
              canReplace={false}
              title="Proposal & Task Reference Attachments"
              onDocumentsChange={setInspectProposalDocs}
            />
          </div>
        </div>
      ) : null}

      {proposalActionTarget ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleProposalDecisionSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="typo-section-heading text-[#172B46]">
                {proposalActionTarget.decision === 'approve_allocate'
                  ? 'Approve Proposal & Allocate Task'
                  : proposalActionTarget.decision === 'request_clarification'
                  ? 'Request Proposal Clarification'
                  : proposalActionTarget.decision === 'reject'
                  ? 'Reject Proposal'
                  : proposalActionTarget.decision === 'shortlist'
                  ? 'Shortlist Proposal'
                  : 'Mark Proposal Under Review'}
              </h3>
              <button
                type="button"
                onClick={() => setProposalActionTarget(null)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded bg-[#F3F6FA] border border-slate-200 typo-meta space-y-0.5">
              <p className="font-semibold text-[#172B46]">
                {proposalActionTarget.proposal.taskTitle || proposalActionTarget.proposal.taskId}
              </p>
              <p className="text-[#75869D]">
                Worker: {proposalActionTarget.proposal.workerName} · Proposed KES{' '}
                {Number(proposalActionTarget.proposal.amountKes || 0).toLocaleString()}
              </p>
            </div>
            {proposalActionTarget.decision === 'approve_allocate' ? (
              <>
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Agreed Assignment Amount (KES)
                  </label>
                  <input
                    type="number"
                    required
                    min={50}
                    value={proposalAgreedKes}
                    onChange={(e) => setProposalAgreedKes(e.target.value)}
                    className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Delivery Deadline (Optional)
                  </label>
                  <input
                    type="date"
                    value={proposalDeadline}
                    onChange={(e) => setProposalDeadline(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>
              </>
            ) : proposalActionTarget.decision === 'request_clarification' ||
              proposalActionTarget.decision === 'reject' ? (
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  {proposalActionTarget.decision === 'reject'
                    ? 'Rejection Reason (Required)'
                    : 'Clarification Message (Required)'}
                </label>
                <textarea
                  rows={3}
                  required
                  minLength={3}
                  value={proposalReason}
                  onChange={(e) => setProposalReason(e.target.value)}
                  placeholder="Provide clear details for the specialist..."
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>
            ) : (
              <p className="typo-meta text-[#75869D]">
                Confirm updating this proposal status to{' '}
                <strong>{proposalActionTarget.decision.replace(/_/g, ' ')}</strong>.
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setProposalActionTarget(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={proposalBusy}
                className="px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
              >
                {proposalBusy ? 'Saving...' : 'Confirm Decision'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {workspaceAssignmentId ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[#F7F9FC] border border-slate-200 rounded-xl w-full max-w-5xl max-h-[90vh] overflow-y-auto p-5">
            <TaskWorkspaceView
              assignmentId={workspaceAssignmentId}
              viewerRoleOverride="staff"
              onBack={() => setWorkspaceAssignmentId(null)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
