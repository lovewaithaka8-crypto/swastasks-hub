export type UnifiedBidStatus =
  | 'Draft'
  | 'Submitted'
  | 'Under Review'
  | 'More Information Required'
  | 'Approved'
  | 'Rejected'
  | 'Allocated'
  | 'In Progress'
  | 'Completed';

export const UNIFIED_BID_STATUSES: UnifiedBidStatus[] = [
  'Draft',
  'Submitted',
  'Under Review',
  'More Information Required',
  'Approved',
  'Rejected',
  'Allocated',
  'In Progress',
  'Completed',
];

export type AdminBidDecisionAction = 'start_review' | 'request_info' | 'approve' | 'reject';

export interface BidWorkflowTaskLike {
  status?: string;
  jobSource?: string;
  clientBidStage?: string;
  clientAllocationStage?: string;
  clientVerifiedAt?: string;
  infoRequestMessage?: string;
  approvedAt?: string;
  assignedWorkerUid?: string;
  applicationsPaused?: boolean;
  applicationsClosed?: boolean;
}

export interface BidWorkflowAssignmentLike {
  status?: string;
  supervisionStatus?: string;
  startedAt?: string;
}

export function resolveUnifiedBidStatus(
  task: BidWorkflowTaskLike | null | undefined,
  activeAssignment?: BidWorkflowAssignmentLike | null
): UnifiedBidStatus {
  const rawTaskStatus = String(task?.status || '').trim().toLowerCase();
  const stage = String(task?.clientBidStage || '').trim().toLowerCase();
  const allocStage = String(task?.clientAllocationStage || '').trim().toLowerCase();
  const asgStatus = String(activeAssignment?.status || '').trim().toLowerCase();
  const asgSupervision = String(activeAssignment?.supervisionStatus || '').trim().toLowerCase();

  // Assignment lifecycle takes precedence once allocated (unless cancelled/removed).
  if (rawTaskStatus === 'completed' || asgStatus === 'completed' || asgStatus === 'approved') {
    return 'Completed';
  }
  if (rawTaskStatus === 'rejected') {
    return 'Rejected';
  }
  if (activeAssignment && asgStatus !== 'cancelled') {
    if (
      asgStatus === 'in_progress' ||
      asgStatus === 'submitted' ||
      asgStatus === 'under_admin_review' ||
      asgStatus === 'revision_requested' ||
      asgStatus === 'disputed' ||
      Boolean(activeAssignment.startedAt) ||
      asgSupervision === 'in_progress' ||
      asgSupervision === 'corrections_requested' ||
      asgSupervision === 'client_approved'
    ) {
      return 'In Progress';
    }
    return 'Allocated';
  }

  // Client task allocation stages take precedence over generic `paused` checks.
  if (rawTaskStatus === 'cancelled' || allocStage === 'cancelled') {
    return 'Rejected';
  }
  if (
    allocStage === 'pending_client_verification' ||
    allocStage === 'awaiting_client_verification' ||
    allocStage === 'allocated' ||
    allocStage === 'clarification_requested' ||
    allocStage === 'client_declined' ||
    allocStage === 'reassignment_required'
  ) {
    return 'Allocated';
  }
  if (allocStage === 'client_verified' || allocStage === 'ready_for_work') {
    return 'Approved';
  }

  if (rawTaskStatus === 'draft') return 'Draft';
  if (
    rawTaskStatus === 'corrections_requested' ||
    stage === 'more_info_required' ||
    (rawTaskStatus === 'paused' && Boolean(task?.infoRequestMessage) && !task?.approvedAt)
  ) {
    return 'More Information Required';
  }
  if (
    rawTaskStatus === 'in_progress' ||
    rawTaskStatus === 'submitted_for_review' ||
    rawTaskStatus === 'under_admin_review'
  ) {
    return 'In Progress';
  }
  if (rawTaskStatus === 'assigned' || (rawTaskStatus === 'active' && Boolean(task?.assignedWorkerUid))) {
    return 'Allocated';
  }
  if (
    rawTaskStatus === 'approved' ||
    rawTaskStatus === 'published' ||
    rawTaskStatus === 'open_for_proposals' ||
    rawTaskStatus === 'closed_for_applications' ||
    (rawTaskStatus === 'active' && !task?.assignedWorkerUid)
  ) {
    return 'Approved';
  }
  if (
    rawTaskStatus === 'under_review' ||
    rawTaskStatus === 'under_proposal_review' ||
    rawTaskStatus === 'shortlisted' ||
    stage === 'under_review'
  ) {
    return 'Under Review';
  }
  if (rawTaskStatus === 'pending' || rawTaskStatus === 'submitted' || rawTaskStatus === 'resubmitted') {
    return 'Submitted';
  }
  if (rawTaskStatus === 'paused') {
    return task?.approvedAt ? 'Approved' : 'Under Review';
  }
  return 'Submitted';
}

/**
 * Strictly separates Approval from Allocation:
 * only explicitly Approved tasks (or legacy published/open_for_proposals marketplace tasks,
 * or internally created admin_staff jobs) are eligible for allocation.
 */
export function isTaskApprovedForAllocation(
  task: BidWorkflowTaskLike | null | undefined,
  activeAssignment?: BidWorkflowAssignmentLike | null
): boolean {
  if (!task) return false;
  const unified = resolveUnifiedBidStatus(task, activeAssignment);
  if (unified !== 'Approved') return false;
  const raw = String(task.status || '').trim().toLowerCase();
  if (['cancelled', 'removed', 'reported', 'rejected', 'draft', 'pending'].includes(raw)) {
    return false;
  }
  return true;
}

export function getAllocationEligibilityError(
  task: BidWorkflowTaskLike | null | undefined,
  activeAssignment?: BidWorkflowAssignmentLike | null
): string | null {
  if (!task) return 'Task record does not exist.';
  const raw = String(task.status || '').trim().toLowerCase();
  if (raw === 'removed' || raw === 'cancelled') {
    return `Cannot allocate a ${raw} task.`;
  }
  if (raw === 'rejected') {
    return 'Rejected bids cannot be allocated. Client must submit a new request.';
  }
  if (activeAssignment && String(activeAssignment.status || '').toLowerCase() !== 'cancelled') {
    return 'This task already has an active assignment. Use Reassign or Cancel Allocation instead of creating a duplicate allocation.';
  }
  const unified = resolveUnifiedBidStatus(task, activeAssignment);
  if (unified === 'Draft') {
    return 'Draft client requests have not been submitted or approved yet.';
  }
  if (unified === 'Submitted' || unified === 'Under Review' || unified === 'More Information Required') {
    return `Bid status is "${unified}". Admin must APPROVE this bid in the Bids Workplace before it can be allocated.`;
  }
  if (unified === 'Allocated' || unified === 'In Progress') {
    return `Task is already "${unified}". Use Reassign to change workers.`;
  }
  if (unified === 'Completed') {
    return 'Completed tasks cannot be allocated again.';
  }
  return null;
}

export function validateBidDecisionTransition(
  unifiedStatus: UnifiedBidStatus,
  decision: AdminBidDecisionAction
): string | null {
  if (unifiedStatus === 'Completed') {
    return 'Completed tasks cannot be reviewed or changed.';
  }
  if (unifiedStatus === 'Allocated' || unifiedStatus === 'In Progress') {
    return `Task is already "${unifiedStatus}". Manage changes from Task Allocation or Reassign.`;
  }
  if (decision === 'approve') {
    if (unifiedStatus === 'Approved') {
      return 'This bid has already been approved (duplicate approval blocked). Forward it to Task Allocation instead.';
    }
    if (unifiedStatus === 'Draft') {
      return 'Draft requests cannot be approved until submitted by the client.';
    }
    if (unifiedStatus === 'Rejected') {
      return 'Rejected bids cannot be directly approved. Ask the client to submit a revised request.';
    }
    return null;
  }
  if (decision === 'reject') {
    if (unifiedStatus === 'Rejected') {
      return 'This bid is already rejected.';
    }
    if (unifiedStatus === 'Approved') {
      return 'Approved bids awaiting allocation should be cancelled or returned for review rather than directly rejected.';
    }
    return null;
  }
  if (decision === 'request_info') {
    if (unifiedStatus === 'Draft') {
      return 'Draft requests have not been submitted yet.';
    }
    if (unifiedStatus === 'Approved' || unifiedStatus === 'Rejected') {
      return `Cannot request more information for a "${unifiedStatus}" bid.`;
    }
    return null;
  }
  if (decision === 'start_review') {
    if (unifiedStatus !== 'Submitted' && unifiedStatus !== 'More Information Required') {
      return `Cannot move a "${unifiedStatus}" bid to Under Review.`;
    }
    return null;
  }
  return 'Unsupported bid decision.';
}

export function getBidStatusBadgeClass(status: UnifiedBidStatus): string {
  switch (status) {
    case 'Approved':
      return 'bg-emerald-50 border-emerald-200 text-[#15966B]';
    case 'Completed':
      return 'bg-emerald-50 border-emerald-200 text-[#0f7653]';
    case 'Allocated':
    case 'In Progress':
      return 'bg-blue-50 border-blue-200 text-[#1265C8]';
    case 'Under Review':
      return 'bg-indigo-50 border-indigo-200 text-[#3b5bdb]';
    case 'More Information Required':
      return 'bg-amber-50 border-amber-200 text-[#B7791F]';
    case 'Rejected':
      return 'bg-red-50 border-red-200 text-[#D34552]';
    case 'Draft':
      return 'bg-slate-50 border-slate-200 text-[#5B6D85]';
    case 'Submitted':
    default:
      return 'bg-sky-50 border-sky-200 text-[#0c639c]';
  }
}
