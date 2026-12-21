export type ClientAllocationStatus =
  | 'Awaiting Admin Allocation'
  | 'Allocated'
  | 'Pending Client Verification'
  | 'Client Verified'
  | 'Client Declined'
  | 'Clarification Requested'
  | 'Reassignment Required'
  | 'Ready for Work'
  | 'In Progress'
  | 'Completed'
  | 'Cancelled';

export const CLIENT_ALLOCATION_STATUSES: ClientAllocationStatus[] = [
  'Awaiting Admin Allocation',
  'Allocated',
  'Pending Client Verification',
  'Client Verified',
  'Client Declined',
  'Clarification Requested',
  'Reassignment Required',
  'Ready for Work',
  'In Progress',
  'Completed',
  'Cancelled',
];

export interface ClientAllocationTaskLike {
  taskId?: string;
  allocationId?: string;
  clientId?: string;
  status?: string;
  clientAllocationStage?: string;
  clientVerificationStatus?: string;
  clientAllocatedAt?: string;
  clientVerifiedAt?: string;
  clientDeclinedAt?: string;
  clientDeclineReason?: string;
  clarificationRequestedAt?: string;
  clarificationMessage?: string;
  cancellationReason?: string;
  cancelledAt?: string;
  assignedWorkerUid?: string;
  approvedAt?: string;
}

export interface ClientAllocationLogLike {
  action?: string;
  actorUid?: string;
  actorEmail?: string;
  actorRole?: string;
  summary?: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export interface DerivedVerificationState {
  stage:
    | 'awaiting_admin_allocation'
    | 'allocated'
    | 'pending_client_verification'
    | 'client_verified'
    | 'client_declined'
    | 'clarification_requested'
    | 'reassignment_required'
    | 'ready_for_work'
    | 'in_progress'
    | 'completed'
    | 'cancelled';
  clientAllocatedAt?: string;
  clientVerifiedAt?: string;
  clientVerifiedByUid?: string;
  clientDeclinedAt?: string;
  clientDeclineReason?: string;
  clarificationRequestedAt?: string;
  clarificationMessage?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  clientResponse?: 'verified' | 'declined' | 'clarification_requested';
  clientResponseReason?: string;
}

const VERIFICATION_LOG_ACTIONS = new Set([
  'TASK_CLIENT_ALLOCATED',
  'CLIENT_ALLOCATION_VERIFIED',
  'CLIENT_ALLOCATION_DECLINED',
  'CLIENT_ALLOCATION_CLARIFICATION_REQUESTED',
  'CLIENT_ALLOCATION_MARKED_READY',
  'CLIENT_ALLOCATION_CANCELLED',
]);

/**
 * Reconstructs the authoritative client allocation/verification state by merging
 * task fields with the latest immutable `task_activity_logs` events (ordered by time).
 * Supports both `cal_<taskId>` allocation IDs and raw `<taskId>` IDs.
 */
export function resolveTaskIdFromAllocationParam(rawId: string): string {
  const trimmed = rawId.trim();
  return trimmed.startsWith('cal_') ? trimmed.slice(4) : trimmed;
}

export function buildClientAllocationId(taskId: string): string {
  const clean = taskId.trim();
  return clean.startsWith('cal_') ? clean : `cal_${clean}`;
}

export function deriveVerificationState(
  task: ClientAllocationTaskLike | null | undefined,
  logs: ClientAllocationLogLike[] = []
): DerivedVerificationState {
  const rawTaskStage = String(task?.clientAllocationStage || '').trim().toLowerCase();
  const rawVerif = String(task?.clientVerificationStatus || '').trim().toLowerCase();
  const rawStatus = String(task?.status || '').trim().toLowerCase();

  let state: DerivedVerificationState = {
    stage: 'awaiting_admin_allocation',
    clientAllocatedAt: task?.clientAllocatedAt,
    clientVerifiedAt: task?.clientVerifiedAt,
    clientDeclinedAt: task?.clientDeclinedAt,
    clientDeclineReason: task?.clientDeclineReason,
    clarificationRequestedAt: task?.clarificationRequestedAt,
    clarificationMessage: task?.clarificationMessage,
    cancelledAt: task?.cancelledAt,
    cancellationReason: task?.cancellationReason,
  };

  if (rawTaskStage === 'cancelled' || rawStatus === 'cancelled') {
    state.stage = 'cancelled';
  } else if (
    rawTaskStage === 'pending_client_verification' ||
    rawTaskStage === 'awaiting_client_verification' ||
    rawVerif === 'pending_verification'
  ) {
    state.stage = 'pending_client_verification';
  } else if (rawTaskStage === 'allocated') {
    state.stage = 'allocated';
  } else if (rawTaskStage === 'clarification_requested' || rawVerif === 'clarification_requested') {
    state.stage = 'clarification_requested';
    state.clientResponse = 'clarification_requested';
    state.clientResponseReason = task?.clarificationMessage;
  } else if (rawTaskStage === 'client_declined' || rawVerif === 'declined') {
    state.stage = 'client_declined';
    state.clientResponse = 'declined';
    state.clientResponseReason = task?.clientDeclineReason;
  } else if (rawTaskStage === 'reassignment_required') {
    state.stage = 'reassignment_required';
    state.clientResponse = 'declined';
    state.clientResponseReason = task?.clientDeclineReason;
  } else if (rawTaskStage === 'client_verified' || rawVerif === 'verified') {
    state.stage = 'client_verified';
    state.clientResponse = 'verified';
  } else if (rawTaskStage === 'ready_for_work') {
    state.stage = 'ready_for_work';
    state.clientResponse = 'verified';
  } else if (rawTaskStage === 'in_progress') {
    state.stage = 'in_progress';
  } else if (rawTaskStage === 'completed') {
    state.stage = 'completed';
  }

  const relevantLogs = logs
    .filter((l) => l && l.action && VERIFICATION_LOG_ACTIONS.has(String(l.action)))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const baselineAllocMs = task?.clientAllocatedAt ? Date.parse(task.clientAllocatedAt) : 0;

  for (const log of relevantLogs) {
    const logMs = log.createdAt ? Date.parse(log.createdAt) : 0;
    const action = String(log.action);
    const meta = (log.metadata && typeof log.metadata === 'object' ? log.metadata : {}) as Record<
      string,
      unknown
    >;

    if (action === 'TASK_CLIENT_ALLOCATED') {
      if (!baselineAllocMs || logMs >= baselineAllocMs) {
        state = {
          stage: 'pending_client_verification',
          clientAllocatedAt: String(log.createdAt || task?.clientAllocatedAt || ''),
        };
      }
      continue;
    }

    if (baselineAllocMs && logMs && logMs < baselineAllocMs) continue;

    if (action === 'CLIENT_ALLOCATION_VERIFIED') {
      state.stage = 'client_verified';
      state.clientVerifiedAt = String(log.createdAt || '');
      state.clientVerifiedByUid = String(log.actorUid || '');
      state.clientResponse = 'verified';
      state.clientResponseReason = undefined;
      state.clientDeclinedAt = undefined;
      state.clientDeclineReason = undefined;
    } else if (action === 'CLIENT_ALLOCATION_MARKED_READY') {
      state.stage = 'ready_for_work';
      state.clientResponse = 'verified';
    } else if (action === 'CLIENT_ALLOCATION_DECLINED') {
      state.stage = 'reassignment_required';
      state.clientDeclinedAt = String(log.createdAt || '');
      state.clientDeclineReason = String(meta.reason || '');
      state.clientResponse = 'declined';
      state.clientResponseReason = state.clientDeclineReason;
    } else if (action === 'CLIENT_ALLOCATION_CLARIFICATION_REQUESTED') {
      state.stage = 'clarification_requested';
      state.clarificationRequestedAt = String(log.createdAt || '');
      state.clarificationMessage = String(meta.message || meta.reason || '');
      state.clientResponse = 'clarification_requested';
      state.clientResponseReason = state.clarificationMessage;
    } else if (action === 'CLIENT_ALLOCATION_CANCELLED') {
      state.stage = 'cancelled';
      state.cancelledAt = String(log.createdAt || '');
      state.cancellationReason = String(meta.reason || '');
    }
  }

  if (rawStatus === 'completed') {
    state.stage = 'completed';
  } else if (
    rawStatus === 'in_progress' ||
    rawStatus === 'submitted_for_review' ||
    rawStatus === 'under_admin_review'
  ) {
    state.stage = 'in_progress';
  } else if (rawStatus === 'cancelled') {
    state.stage = 'cancelled';
  }

  return state;
}

export function resolveClientAllocationStatus(
  task: ClientAllocationTaskLike | null | undefined,
  activeAssignment?: { status?: string; startedAt?: string } | null,
  logs: ClientAllocationLogLike[] = []
): ClientAllocationStatus {
  const rawStatus = String(task?.status || '').trim().toLowerCase();
  const asgStatus = String(activeAssignment?.status || '').trim().toLowerCase();

  if (rawStatus === 'cancelled') return 'Cancelled';
  if (rawStatus === 'completed' || asgStatus === 'completed' || asgStatus === 'approved') {
    return 'Completed';
  }
  if (
    activeAssignment &&
    asgStatus !== 'cancelled' &&
    (asgStatus === 'in_progress' ||
      asgStatus === 'submitted' ||
      asgStatus === 'under_admin_review' ||
      asgStatus === 'revision_requested' ||
      asgStatus === 'disputed' ||
      Boolean(activeAssignment.startedAt))
  ) {
    return 'In Progress';
  }
  if (
    rawStatus === 'in_progress' ||
    rawStatus === 'submitted_for_review' ||
    rawStatus === 'under_admin_review'
  ) {
    return 'In Progress';
  }

  const derived = deriveVerificationState(task, logs);
  switch (derived.stage) {
    case 'allocated':
      return 'Allocated';
    case 'pending_client_verification':
      return 'Pending Client Verification';
    case 'client_verified':
      return 'Client Verified';
    case 'client_declined':
      return 'Client Declined';
    case 'clarification_requested':
      return 'Clarification Requested';
    case 'reassignment_required':
      return 'Reassignment Required';
    case 'ready_for_work':
      return 'Ready for Work';
    case 'in_progress':
      return 'In Progress';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    case 'awaiting_admin_allocation':
    default:
      return 'Awaiting Admin Allocation';
  }
}

export function isEligibleForClientAllocation(
  task: ClientAllocationTaskLike | null | undefined,
  activeAssignment?: { status?: string } | null,
  logs: ClientAllocationLogLike[] = []
): boolean {
  if (!task) return false;
  if (activeAssignment && String(activeAssignment.status || '').toLowerCase() !== 'cancelled') {
    return false;
  }
  const raw = String(task.status || '').trim().toLowerCase();
  if (['draft', 'pending', 'rejected', 'removed', 'cancelled', 'completed', 'assigned'].includes(raw)) {
    return false;
  }
  const status = resolveClientAllocationStatus(task, activeAssignment, logs);
  return (
    status === 'Awaiting Admin Allocation' ||
    status === 'Client Declined' ||
    status === 'Reassignment Required' ||
    status === 'Clarification Requested'
  );
}

/**
 * Checks whether a task has passed the client verification gate before worker assignment.
 * Legacy approved tasks with no `clientAllocationStage` continue working smoothly.
 */
export function getWorkerAssignmentClientGateError(
  task: ClientAllocationTaskLike | null | undefined,
  logs: ClientAllocationLogLike[] = []
): string | null {
  if (!task) return 'Task record does not exist.';
  const hasClientAllocFlow =
    Boolean(task.clientAllocationStage) ||
    Boolean(task.clientAllocatedAt) ||
    logs.some((l) => l.action === 'TASK_CLIENT_ALLOCATED');
  if (!hasClientAllocFlow) {
    return null;
  }
  const status = resolveClientAllocationStatus(task, null, logs);
  if (status === 'Client Verified' || status === 'Ready for Work') {
    return null;
  }
  return `Client verification required before worker assignment. Current status: "${status}".`;
}

export function getClientAllocationStatusBadgeClass(status: ClientAllocationStatus): string {
  switch (status) {
    case 'Ready for Work':
    case 'Client Verified':
    case 'Completed':
      return 'bg-emerald-50 border-emerald-200 text-[#15966B]';
    case 'Pending Client Verification':
    case 'Allocated':
      return 'bg-amber-50 border-amber-200 text-[#B7791F]';
    case 'Clarification Requested':
      return 'bg-indigo-50 border-indigo-200 text-[#3b5bdb]';
    case 'Client Declined':
    case 'Reassignment Required':
    case 'Cancelled':
      return 'bg-red-50 border-red-200 text-[#D34552]';
    case 'In Progress':
      return 'bg-blue-50 border-blue-200 text-[#1265C8]';
    case 'Awaiting Admin Allocation':
    default:
      return 'bg-sky-50 border-sky-200 text-[#0c639c]';
  }
}
