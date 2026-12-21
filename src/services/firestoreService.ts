import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  type QueryConstraint,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  classifyConnectivityError,
  reportNetworkFailure,
  reportNetworkSuccess,
} from '../lib/connectivity';
import {
  sanitizeUploadFileName,
  uploadPlatformFile,
  type UploadModuleCategory,
} from './fileUploadService';
import { buildCorporateEmailHtml } from '../lib/swasEmailBuilder';
import {
  getActiveGmailAccessToken,
  getGmailAccessTokenForEmail,
  markGmailAccountAuthError,
} from './gmailOAuth';
import type {
  AccountResolutionResponse,
  AccountReviewDecisionRecord,
  AdminAction,
  AdminRoleId,
  AdminUser,
  AssignmentRecord,
  AuthorizedWithdrawalDestination,
  BidRecord,
  CanonicalAccountReviewStatus,
  ClientAccount,
  ClientPayoutMethodRecord,
  ClientWithdrawalRequest,
  DepartmentId,
  DisputeRecord,
  EightDepartmentId,
  EmailAttachmentMeta,
  EmailCampaignRecord,
  EmailDraftRecord,
  EmailLogRecord,
  EmailRecipientOption,
  EmailTemplateCategory,
  EmailTemplateRecord,
  FinancialAuditLog,
  FinancialLedgerEntry,
  FinancialSettingsConfig,
  GatewayLogRecord,
  JobFundingRecord,
  MailAccountRecord,
  MailAuditLogRecord,
  MailInboxDetail,
  MailInboxMessage,
  MailSettingsRecord,
  MarketplaceMessage,
  MarketplaceMonitoringSnapshot,
  OverviewMetricsSummary,
  PaymentArrangement,
  PaymentGatewayRecord,
  PaymentTransactionRecord,
  PayoutInstitutionRecord,
  SupportAnnouncementItem,
  SupportAvailabilityStatus,
  SupportFaqItem,
  SupportMessageRecord,
  SupportStaffMember,
  SupportTicket,
  SupportTicketStatus,
  SystemSupportSettings,
  SystemSyncReport,
  TaskActivityLogRecord,
  TaskAttachmentMeta,
  TaskCategory,
  TaskCommentRecord,
  TaskDocumentCategory,
  TaskDocumentRecord,
  TaskProposal,
  TaskRecord,
  TaskReviewRecord,
  TeamMemberAllocation,
  TransactionRecord,
  UniversalLinkAccessScope,
  UniversalLinkEntityType,
  UniversalLinkRecord,
  UserAccount,
  WalletRecord,
  WithdrawalRequest,
  WorkSubmission,
} from '../types/admin';

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function truncateStr(val: string, maxLen: number): string {
  return val.trim().slice(0, maxLen);
}

export function subscribeCollection<T>(
  collectionName: string,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 200
): Unsubscribe {
  const q = query(collection(db, collectionName), limit(maxLimit));
  return onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.metadata.fromCache) {
        reportNetworkSuccess('firebase');
      }
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      reportNetworkFailure(error, 'firebase');
      try {
        handleFirestoreError(error, OperationType.LIST, collectionName);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribeDepartmentMessages<T>(
  department: EightDepartmentId | null,
  isSuperAdmin: boolean,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 200
): Unsubscribe {
  const q = isSuperAdmin
    ? query(collection(db, 'department_messages'), limit(maxLimit))
    : query(
        collection(db, 'department_messages'),
        where('department', '==', department || ''),
        limit(maxLimit)
      );

  return onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.metadata.fromCache) {
        reportNetworkSuccess('firebase');
      }
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      reportNetworkFailure(error, 'firebase');
      try {
        handleFirestoreError(error, OperationType.LIST, 'department_messages');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribeDepartmentInvitations<T>(
  department: EightDepartmentId | null,
  isGlobal: boolean,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 200
): Unsubscribe {
  const q = isGlobal
    ? query(collection(db, 'staff_invitations'), limit(maxLimit))
    : query(
        collection(db, 'staff_invitations'),
        where('department', '==', department || ''),
        limit(maxLimit)
      );

  return onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.metadata.fromCache) {
        reportNetworkSuccess('firebase');
      }
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      reportNetworkFailure(error, 'firebase');
      try {
        handleFirestoreError(error, OperationType.LIST, 'staff_invitations');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribeOwnLoginHistory<T>(
  uid: string,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 100
): Unsubscribe {
  const q = query(
    collection(db, 'staff_login_history'),
    where('uid', '==', uid),
    limit(maxLimit)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.metadata.fromCache) {
        reportNetworkSuccess('firebase');
      }
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      reportNetworkFailure(error, 'firebase');
      try {
        handleFirestoreError(error, OperationType.LIST, 'staff_login_history');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribeDepartmentEmailCollection<T>(
  collectionName: 'email_logs' | 'email_templates' | 'email_drafts' | 'email_campaigns',
  scopeMode: 'all' | 'dept' | 'templates_dept' | 'owner',
  scopeValue: string | null,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 200
): Unsubscribe {
  let q = query(collection(db, collectionName), limit(maxLimit));
  if (scopeMode === 'dept') {
    q = query(
      collection(db, collectionName),
      where('department', '==', scopeValue || ''),
      limit(maxLimit)
    );
  } else if (scopeMode === 'templates_dept') {
    q = query(
      collection(db, collectionName),
      where('department', 'in', scopeValue ? ['all', scopeValue] : ['all']),
      limit(maxLimit)
    );
  } else if (scopeMode === 'owner') {
    q = query(
      collection(db, collectionName),
      where('createdByUid', '==', scopeValue || ''),
      limit(maxLimit)
    );
  }

  return onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.metadata.fromCache) {
        reportNetworkSuccess('firebase');
      }
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      reportNetworkFailure(error, 'firebase');
      try {
        handleFirestoreError(error, OperationType.LIST, collectionName);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json');
  if (user && !headers.has('Authorization')) {
    const token = await user.getIdToken();
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (
    !headers.has('X-Gmail-Access-Token') &&
    (path.startsWith('/api/v1/admin/email') ||
      path.startsWith('/api/v1/admin/invitations') ||
      path.startsWith('/api/v1/admin/staff'))
  ) {
    const gmailToken = getActiveGmailAccessToken();
    if (gmailToken) {
      headers.set('X-Gmail-Access-Token', gmailToken);
    }
  }
  const controller = new AbortController();
  let timedOut = false;
  const timeoutTimer =
    typeof window !== 'undefined' && !init.signal
      ? window.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, 20_000)
      : undefined;

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      signal: init.signal || controller.signal,
    });
  } catch (err) {
    if (timeoutTimer) window.clearTimeout(timeoutTimer);
    if (init.signal?.aborted) {
      throw err;
    }
    const rawErr = timedOut
      ? new Error('Request timed out.')
      : err instanceof Error
      ? err
      : new Error('Unable to reach server.');
    const classified = timedOut
      ? classifyConnectivityError(rawErr, { source: 'api' })
      : reportNetworkFailure(rawErr, 'api');
    throw new ApiError(classified.message, timedOut ? 504 : 0, {
      kind: classified.kind,
      retryable: classified.retryable,
    });
  } finally {
    if (timeoutTimer) window.clearTimeout(timeoutTimer);
  }

  if (response.status < 500 && response.status !== 429) {
    // Receiving any non-5xx/429 HTTP response proves the internet and API are reachable.
    reportNetworkSuccess('api', response.status);
  }

  const text = await response.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: text };
    }
  }
  if (!response.ok) {
    const obj = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
    let baseMessage =
      'error' in obj && obj.error
        ? String(obj.error).trim()
        : 'message' in obj && obj.message
        ? String(obj.message).trim()
        : `Request failed (${response.status})`;
    if (
      baseMessage.startsWith('<!DOCTYPE') ||
      baseMessage.startsWith('<html') ||
      baseMessage.includes('FUNCTION_INVOCATION_FAILED')
    ) {
      baseMessage =
        response.status >= 500
          ? `SWAS TASKS server is temporarily unavailable (HTTP ${response.status}). Your internet is connected — please retry shortly.`
          : `Request failed (${response.status}). The server could not process this request.`;
    }
    const errCode = typeof obj.code === 'string' ? obj.code : '';
    const isScopedServiceNotice =
      obj.iamRequired === true ||
      errCode === 'EMAIL_SERVICE_UNAVAILABLE' ||
      errCode === 'FIREBASE_ADMIN_IAM_REQUIRED' ||
      errCode === 'FIRESTORE_PERMISSION_DENIED';
    const classified = isScopedServiceNotice
      ? {
          kind: 'server_error' as const,
          message: baseMessage,
          retryable: false,
          httpStatus: response.status,
        }
      : reportNetworkFailure(new Error(baseMessage), 'api', response.status);
    if (!('error' in obj && obj.error) && !('message' in obj && obj.message)) {
      baseMessage = classified.message;
    }
    const details =
      obj.details && typeof obj.details === 'object'
        ? (obj.details as { formErrors?: unknown[]; fieldErrors?: Record<string, unknown[]> })
        : null;
    const fieldMessages: string[] = [];
    if (details?.formErrors && Array.isArray(details.formErrors)) {
      for (const msg of details.formErrors) {
        if (typeof msg === 'string' && msg.trim()) fieldMessages.push(msg.trim());
      }
    }
    if (details?.fieldErrors && typeof details.fieldErrors === 'object') {
      for (const [field, errs] of Object.entries(details.fieldErrors)) {
        if (Array.isArray(errs) && errs.length > 0 && typeof errs[0] === 'string') {
          fieldMessages.push(`${field}: ${errs[0]}`);
        }
      }
    }
    const detailSuffix =
      fieldMessages.length > 0 && !baseMessage.includes(fieldMessages[0])
        ? ` (${fieldMessages.slice(0, 3).join('; ')})`
        : '';
    throw new ApiError(`${baseMessage}${detailSuffix}`, response.status, {
      ...obj,
      kind: classified.kind,
      retryable: classified.retryable,
    });
  }
  return json as T;
}

export async function logAdminAction(params: {
  actor: AdminUser;
  category:
    | 'system'
    | 'admin'
    | 'user'
    | 'worker'
    | 'client'
    | 'login'
    | 'security'
    | 'api'
    | 'financial'
    | 'account_change';
  action: string;
  affectedRecord: string;
  result?: 'success' | 'denied' | 'failed';
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const eventId = makeId('evt');
  const now = new Date().toISOString();
  const path = `activity_logs/${eventId}`;
  try {
    await setDoc(doc(db, 'activity_logs', eventId), {
      eventId,
      category: params.category,
      actorId: params.actor.uid,
      actorEmail: truncateStr(params.actor.email, 254),
      actorRole: params.actor.role,
      action: truncateStr(params.action, 160),
      affectedRecord: truncateStr(params.affectedRecord, 200),
      result: params.result || 'success',
      correlationId: makeId('cor'),
      metadata: params.metadata || {},
      createdAt: now,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateUserStatus(
  actor: AdminUser,
  uid: string,
  updates: {
    status?: 'pending' | 'active' | 'suspended' | 'banned' | 'recovery_requested';
    verificationStatus?: 'unverified' | 'pending' | 'verified' | 'rejected';
    role?: string;
    reason?: string;
  },
  actionLabel: string
): Promise<void> {
  if (updates.role && !updates.status && !updates.verificationStatus) {
    const path = `users/${uid}`;
    try {
      await updateDoc(doc(db, 'users', uid), {
        role: updates.role,
        updatedAt: new Date().toISOString(),
      });
      await logAdminAction({
        actor,
        category: 'user',
        action: actionLabel,
        affectedRecord: path,
        metadata: updates,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
    return;
  }

  if (updates.status === 'suspended' && !updates.verificationStatus && !updates.role) {
    await apiFetch(`/api/v1/admin/users/${uid}/suspend`, {
      method: 'POST',
      body: JSON.stringify(updates.reason ? { reason: updates.reason } : {}),
    });
    return;
  }

  if (updates.status === 'active' && !updates.verificationStatus && !updates.role) {
    await apiFetch(`/api/v1/admin/users/${uid}/activate`, {
      method: 'POST',
      body: JSON.stringify(updates.reason ? { reason: updates.reason } : {}),
    });
    return;
  }

  await apiFetch(`/api/v1/admin/users/${uid}/status`, {
    method: 'POST',
    body: JSON.stringify({
      status: updates.status,
      verificationStatus: updates.verificationStatus,
      reason: updates.reason,
    }),
  });
}

export async function updateClientRecord(
  _actor: AdminUser,
  clientId: string,
  updates: {
    status?: 'pending' | 'active' | 'restricted' | 'suspended';
    verificationStatus?: 'unverified' | 'pending' | 'verified' | 'rejected';
    reason?: string;
  },
  _actionLabel: string
): Promise<void> {
  await apiFetch(`/api/v1/admin/clients/${clientId}/status`, {
    method: 'POST',
    body: JSON.stringify({
      status: updates.status,
      verificationStatus: updates.verificationStatus,
      reason: updates.reason,
    }),
  });
}

export async function updateTaskModeration(
  _actor: AdminUser,
  taskId: string,
  updates: {
    status: 'pending' | 'published' | 'active' | 'completed' | 'rejected' | 'reported' | 'removed';
    moderationNotes?: string;
  },
  _actionLabel: string
): Promise<void> {
  await apiFetch(`/api/v1/admin/tasks/${taskId}/moderate`, {
    method: 'POST',
    body: JSON.stringify({
      status: updates.status,
      moderationNotes: updates.moderationNotes,
    }),
  });
}

export async function saveTaskCategory(
  actor: AdminUser,
  category: {
    categoryId?: string;
    name: string;
    slug: string;
    description?: string;
    active: boolean;
    minBudgetKes?: number;
  }
): Promise<void> {
  const categoryId = category.categoryId || makeId('cat');
  const now = new Date().toISOString();
  const path = `task_categories/${categoryId}`;
  try {
    await setDoc(
      doc(db, 'task_categories', categoryId),
      {
        categoryId,
        name: truncateStr(category.name, 80),
        slug: truncateStr(category.slug.toLowerCase().replace(/[^a-z0-9-]/g, '-'), 80),
        description: truncateStr(category.description || '', 500),
        active: Boolean(category.active),
        minBudgetKes: Number(category.minBudgetKes || 0),
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
    await logAdminAction({
      actor,
      category: 'admin',
      action: category.categoryId ? 'UPDATE_TASK_CATEGORY' : 'CREATE_TASK_CATEGORY',
      affectedRecord: path,
      metadata: { name: category.name },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateAssignmentStatus(
  actor: AdminUser,
  assignmentId: string,
  status:
    | 'active'
    | 'in_progress'
    | 'submitted'
    | 'under_admin_review'
    | 'revision_requested'
    | 'approved'
    | 'completed'
    | 'disputed'
    | 'cancelled',
  adminResolutionNote?: string
): Promise<void> {
  const path = `assignments/${assignmentId}`;
  try {
    await updateDoc(doc(db, 'assignments', assignmentId), {
      status,
      adminResolutionNote: truncateStr(adminResolutionNote || '', 1000),
      updatedAt: new Date().toISOString(),
    });
    await logAdminAction({
      actor,
      category: 'admin',
      action: `ASSIGNMENT_${status.toUpperCase()}`,
      affectedRecord: path,
      metadata: { status, adminResolutionNote: adminResolutionNote || '' },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function reviewBidDecision(
  bidId: string,
  status: 'accepted' | 'rejected' | 'clarification_requested',
  options?: {
    comment?: string;
    rejectionReason?: string;
    approvedAmountKes?: number;
    approvedDeadline?: string;
  }
): Promise<{ bid?: BidRecord; assignment?: AssignmentRecord | null }> {
  return apiFetch(`/api/v1/admin/bids/${bidId}/review`, {
    method: 'POST',
    body: JSON.stringify({
      status,
      ...(options?.comment ? { comment: options.comment } : {}),
      ...(options?.rejectionReason ? { rejectionReason: options.rejectionReason } : {}),
      ...(options?.approvedAmountKes ? { approvedAmountKes: options.approvedAmountKes } : {}),
      ...(options?.approvedDeadline ? { approvedDeadline: options.approvedDeadline } : {}),
    }),
  });
}

export async function extendAssignmentDeadline(
  assignmentId: string,
  payload: { newDeadline: string; reason: string }
): Promise<{ ok: boolean; assignment?: AssignmentRecord; previousDeadline?: string; newDeadline?: string }> {
  return apiFetch(`/api/v1/admin/assignments/${encodeURIComponent(assignmentId)}/extend-deadline`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendAssignmentDeadlineReminder(
  assignmentId: string
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/v1/admin/assignments/${encodeURIComponent(assignmentId)}/remind-deadline`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export interface WalletCreditSummary {
  status: 'credited' | 'already_credited' | 'failed';
  transactionId?: string;
  transactionIds?: string[];
  providerRef?: string;
  amountKes?: number;
  recipientUid?: string;
  recipientUids?: string[];
  creditedAt?: string;
  error?: string;
}

export async function reviewWorkSubmission(
  actor: AdminUser,
  submissionId: string,
  status: 'submitted' | 'under_admin_review' | 'revision_requested' | 'approved' | 'rejected',
  reviewerNote?: string
): Promise<{ submission?: WorkSubmission; walletCredit?: WalletCreditSummary } | void> {
  if (status === 'submitted' || status === 'under_admin_review') {
    const path = `work_submissions/${submissionId}`;
    try {
      await updateDoc(doc(db, 'work_submissions', submissionId), {
        status,
        reviewerNote: truncateStr(reviewerNote || '', 1000),
        updatedAt: new Date().toISOString(),
      });
      await logAdminAction({
        actor,
        category: 'admin',
        action: `SUBMISSION_${status.toUpperCase()}`,
        affectedRecord: path,
        metadata: { status, reviewerNote: reviewerNote || '' },
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
    return;
  }

  return apiFetch<{ submission?: WorkSubmission; walletCredit?: WalletCreditSummary }>(
    `/api/v1/admin/submissions/${submissionId}/review`,
    {
      method: 'POST',
      body: JSON.stringify({ status, reviewerNote: reviewerNote || '' }),
    }
  );
}

export async function resolveDisputeRecord(
  disputeId: string,
  status: 'under_review' | 'resolved_client' | 'resolved_worker' | 'dismissed',
  resolutionNote: string
): Promise<void> {
  await apiFetch(`/api/v1/admin/disputes/${disputeId}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ status, resolutionNote }),
  });
}

export async function reviewWithdrawalRequest(
  _actor: AdminUser,
  withdrawalId: string,
  decision: 'approved' | 'rejected',
  reviewNote: string
): Promise<void> {
  const idempotencyKey = `wd_${withdrawalId}_${decision}`;
  await apiFetch(`/api/v1/admin/withdrawals/${withdrawalId}/review`, {
    method: 'POST',
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ decision, reviewNote }),
  });
}

export async function toggleTransactionReconciled(
  actor: AdminUser,
  transactionId: string,
  reconciled: boolean
): Promise<void> {
  const path = `transactions/${transactionId}`;
  try {
    await updateDoc(doc(db, 'transactions', transactionId), {
      reconciled,
    });
    await logAdminAction({
      actor,
      category: 'financial',
      action: reconciled ? 'MARK_TRANSACTION_RECONCILED' : 'UNMARK_TRANSACTION_RECONCILED',
      affectedRecord: path,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveAdminAccount(
  actor: AdminUser,
  payload: {
    uid: string;
    email: string;
    displayName: string;
    role: AdminRoleId;
    status: 'active' | 'suspended' | 'deactivated' | 'revoked';
    departments: DepartmentId[];
    actions: AdminAction[];
    isNew?: boolean;
  }
): Promise<void> {
  const path = `admin_users/${payload.uid}`;
  const now = new Date().toISOString();
  try {
    if (payload.isNew) {
      await setDoc(doc(db, 'admin_users', payload.uid), {
        uid: truncateStr(payload.uid, 128),
        email: truncateStr(payload.email.toLowerCase(), 254),
        displayName: truncateStr(payload.displayName, 120),
        role: payload.role,
        status: payload.status,
        departments: payload.departments,
        actions: payload.actions,
        mfaEnabled: false,
        failedAttempts: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.uid,
      });
    } else {
      await updateDoc(doc(db, 'admin_users', payload.uid), {
        email: truncateStr(payload.email.toLowerCase(), 254),
        displayName: truncateStr(payload.displayName, 120),
        role: payload.role,
        status: payload.status,
        departments: payload.departments,
        actions: payload.actions,
        updatedAt: now,
      });
    }
    await logAdminAction({
      actor,
      category: 'account_change',
      action: payload.isNew ? 'PROVISION_ADMIN_USER' : 'UPDATE_ADMIN_PERMISSIONS',
      affectedRecord: path,
      metadata: { role: payload.role, status: payload.status, departments: payload.departments },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveConnectedApp(
  actor: AdminUser,
  app: {
    appId?: string;
    name: string;
    websiteUrl: string;
    apiBaseUrl?: string;
    allowedOrigins: string[];
    status: 'connected' | 'paused' | 'error';
  }
): Promise<void> {
  const appId = app.appId || makeId('app');
  const path = `connected_apps/${appId}`;
  try {
    await setDoc(
      doc(db, 'connected_apps', appId),
      {
        appId,
        name: truncateStr(app.name, 120),
        websiteUrl: truncateStr(app.websiteUrl, 300),
        apiBaseUrl: truncateStr(app.apiBaseUrl || '', 300),
        allowedOrigins: app.allowedOrigins.slice(0, 25),
        status: app.status,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    await logAdminAction({
      actor,
      category: 'api',
      action: 'SAVE_CONNECTED_APP',
      affectedRecord: path,
      metadata: { websiteUrl: app.websiteUrl, status: app.status },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveWebhookConfig(
  actor: AdminUser,
  webhook: {
    webhookId?: string;
    url: string;
    events: string[];
    active: boolean;
  }
): Promise<void> {
  const webhookId = webhook.webhookId || makeId('whk');
  const now = new Date().toISOString();
  const path = `webhooks/${webhookId}`;
  try {
    await setDoc(
      doc(db, 'webhooks', webhookId),
      {
        webhookId,
        url: truncateStr(webhook.url, 300),
        events: webhook.events.slice(0, 25),
        active: Boolean(webhook.active),
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
    await logAdminAction({
      actor,
      category: 'api',
      action: 'SAVE_WEBHOOK',
      affectedRecord: path,
      metadata: { url: webhook.url, active: webhook.active },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteWebhookConfig(actor: AdminUser, webhookId: string): Promise<void> {
  const path = `webhooks/${webhookId}`;
  try {
    await deleteDoc(doc(db, 'webhooks', webhookId));
    await logAdminAction({
      actor,
      category: 'api',
      action: 'DELETE_WEBHOOK',
      affectedRecord: path,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

const SENSITIVE_SETTINGS_KEY_REGEX =
  /^(.*(token|secret|password|apikey|api_key|credential|privatekey|private_key).*)$/i;

function stripSensitiveSettingsKeys(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(stripSensitiveSettingsKeys);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_SETTINGS_KEY_REGEX.test(k)) continue;
      out[k] = stripSensitiveSettingsKeys(v);
    }
    return out;
  }
  return val;
}

export async function savePlatformSettingsSection(
  actor: AdminUser,
  sectionId: string,
  payload: Record<string, unknown>
): Promise<void> {
  const path = `platform_settings/${sectionId}`;
  try {
    const sanitizedPayload = stripSensitiveSettingsKeys(payload) as Record<string, unknown>;
    const existingSnap = await getDoc(doc(db, 'platform_settings', sectionId)).catch(() => null);
    const prevData = existingSnap?.exists() ? (existingSnap.data() as Record<string, unknown>) : {};
    const changedFields: string[] = [];
    const previousValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};

    for (const [k, nextVal] of Object.entries(sanitizedPayload)) {
      if (k === 'updatedAt' || k === 'updatedBy' || k === 'sectionId') continue;
      const prevVal = prevData[k];
      if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
        changedFields.push(k);
        previousValues[k] = prevVal === undefined ? null : stripSensitiveSettingsKeys(prevVal);
        newValues[k] = nextVal === undefined ? null : nextVal;
      }
    }

    await setDoc(
      doc(db, 'platform_settings', sectionId),
      {
        sectionId,
        ...sanitizedPayload,
        updatedBy: actor.uid,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    await logAdminAction({
      actor,
      category: 'admin',
      action: 'UPDATE_PLATFORM_SETTINGS',
      affectedRecord: path,
      metadata: {
        sectionId,
        changedFields,
        previousValues,
        newValues,
      },
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function uploadPlatformLogo(
  actor: AdminUser,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const { safeName } = sanitizeUploadFileName(file.name);
  const uploaded = await uploadPlatformFile({
    file,
    category: 'platform_branding',
    storagePath: `branding/platform_logo_${Date.now()}_${safeName}`,
    onProgress: onProgress ? (s) => onProgress(s.percent) : undefined,
  });
  await savePlatformSettingsSection(actor, 'public', { logoUrl: uploaded.downloadUrl });
  return uploaded.downloadUrl;
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'notifications', notificationId), { read: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function resolveSecurityEvent(actor: AdminUser, eventId: string): Promise<void> {
  const path = `security_events/${eventId}`;
  try {
    await updateDoc(doc(db, 'security_events', eventId), { resolved: true });
    await logAdminAction({
      actor,
      category: 'security',
      action: 'RESOLVE_SECURITY_EVENT',
      affectedRecord: path,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateSupportTicketStatus(
  actor: AdminUser,
  ticketId: string,
  status: 'open' | 'in_progress' | 'resolved' | 'closed'
): Promise<void> {
  const path = `support_tickets/${ticketId}`;
  try {
    await updateDoc(doc(db, 'support_tickets', ticketId), {
      status,
      assignedAdmin: actor.uid,
      updatedAt: new Date().toISOString(),
    });
    await logAdminAction({
      actor,
      category: 'client',
      action: `SUPPORT_TICKET_${status.toUpperCase()}`,
      affectedRecord: path,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function sendDepartmentMessage(
  actor: AdminUser,
  department: EightDepartmentId,
  body: string
): Promise<void> {
  const messageId = makeId('msg');
  const path = `department_messages/${messageId}`;
  try {
    await setDoc(doc(db, 'department_messages', messageId), {
      messageId,
      department,
      senderUid: actor.uid,
      senderName: truncateStr(actor.displayName || actor.email, 120),
      senderRole: truncateStr(actor.role, 80),
      body: truncateStr(body, 2000),
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function uploadStaffAvatar(
  uid: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const { safeName } = sanitizeUploadFileName(file.name);
  const uploaded = await uploadPlatformFile({
    file,
    category: 'avatar',
    storagePath: `avatars/${uid}/avatar_${Date.now()}_${safeName}`,
    onProgress: onProgress ? (s) => onProgress(s.percent) : undefined,
  });
  return uploaded.downloadUrl;
}

export async function updateMyStaffProfile(payload: {
  displayName?: string;
  phone?: string;
  photoUrl?: string;
  notificationPrefs?: {
    emailAlerts?: boolean;
    securityAlerts?: boolean;
    departmentMentions?: boolean;
    dailyDigest?: boolean;
  };
}): Promise<void> {
  await apiFetch('/api/v1/admin/me/profile', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function exportRecordsToCsv(
  filename: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][]
): void {
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function uploadEmailAttachment(
  uid: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<EmailAttachmentMeta> {
  const { safeName } = sanitizeUploadFileName(file.name);
  const uploaded = await uploadPlatformFile({
    file,
    category: 'email_attachment',
    storagePath: `email_attachments/${uid}/att_${Date.now()}_${safeName}`,
    onProgress: onProgress ? (s) => onProgress(s.percent) : undefined,
  });
  return {
    name: uploaded.originalName.slice(0, 120),
    contentType: uploaded.mimeType,
    sizeBytes: uploaded.sizeBytes,
    storagePath: uploaded.storagePath,
    downloadUrl: uploaded.downloadUrl,
  };
}

export function sanitizeClientHtml(rawHtml: string): string {
  if (typeof window === 'undefined' || !rawHtml) return '';
  const parser = new DOMParser();
  const docHtml = parser.parseFromString(rawHtml, 'text/html');
  const allowedTags = new Set([
    'P',
    'BR',
    'B',
    'STRONG',
    'I',
    'EM',
    'U',
    'S',
    'H1',
    'H2',
    'H3',
    'H4',
    'UL',
    'OL',
    'LI',
    'BLOCKQUOTE',
    'A',
    'SPAN',
    'DIV',
    'HR',
  ]);

  const walk = (node: Node): void => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (!allowedTags.has(el.tagName)) {
          if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(el.tagName)) {
            el.remove();
            continue;
          }
          const span = docHtml.createElement('span');
          span.textContent = el.textContent || '';
          el.replaceWith(span);
          continue;
        }
        const attrs = Array.from(el.attributes);
        for (const attr of attrs) {
          const name = attr.name.toLowerCase();
          if (el.tagName === 'A' && name === 'href') {
            const val = attr.value.trim();
            if (!/^https?:\/\//i.test(val) && !/^mailto:/i.test(val)) {
              el.removeAttribute(attr.name);
            } else {
              el.setAttribute('target', '_blank');
              el.setAttribute('rel', 'noopener noreferrer');
            }
          } else {
            el.removeAttribute(attr.name);
          }
        }
        walk(el);
      }
    }
  };
  walk(docHtml.body);
  return docHtml.body.innerHTML;
}

export function buildEmailPreviewSrcDoc(params: {
  subject: string;
  title?: string;
  heading?: string;
  categoryLabel?: string;
  greeting?: string;
  bodyHtml?: string;
  bodyText?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  signatureHtml?: string;
  footerText?: string;
  securityNote?: string;
  includeSignature?: boolean;
  vars?: Record<string, string | number | undefined | null>;
}): string {
  const rawHtml = (params.bodyHtml || '').trim();
  if (/^\s*(<!doctype|<html)/i.test(rawHtml)) {
    // Stored full corporate email document from email_logs — strip scripts and return safely for sandboxed iframe
    return rawHtml
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  }

  const safeBody = rawHtml ? sanitizeClientHtml(rawHtml) : '';
  const safeSig =
    params.includeSignature !== false && params.signatureHtml
      ? sanitizeClientHtml(params.signatureHtml)
      : undefined;

  return buildCorporateEmailHtml({
    subject: params.subject || '(No Subject)',
    title: params.heading || params.title || params.subject || '(No Subject)',
    categoryLabel: params.categoryLabel,
    greeting: params.greeting,
    bodyHtml: safeBody || undefined,
    bodyText: !safeBody ? params.bodyText || 'No content yet.' : undefined,
    ctaLabel: params.ctaLabel,
    ctaUrl: params.ctaUrl,
    footerText: params.footerText,
    securityNote: params.securityNote,
    signatureHtml: safeSig,
    includeSignature: params.includeSignature,
    vars: params.vars,
  });
}

export async function fetchEmailRecipients(department?: string): Promise<EmailRecipientOption[]> {
  const qs = department ? `?department=${encodeURIComponent(department)}` : '';
  const data = await apiFetch<{ recipients: EmailRecipientOption[] }>(`/api/v1/admin/email/recipients${qs}`);
  return Array.isArray(data.recipients) ? data.recipients : [];
}

export interface EmailReportsResponse {
  metrics: {
    totalAttempted: number;
    sentOrAccepted: number;
    confirmedDelivered: number;
    failedCount: number;
    notConfiguredCount: number;
    bouncedCount: number;
    scheduledCount: number;
    cancelledCount: number;
    deliverySuccessRate: number;
    bounceRate: number;
    campaignCount: number;
    templateCount: number;
  };
  volumeByDay: Array<{ date: string; sent: number; failed: number; scheduled: number }>;
  recentCampaigns: EmailCampaignRecord[];
  templateUsage: Array<{ templateId: string; name: string; category: string; usageCount: number }>;
}

export async function fetchEmailReports(department?: string): Promise<EmailReportsResponse> {
  const qs = department ? `?department=${encodeURIComponent(department)}` : '';
  return apiFetch<EmailReportsResponse>(`/api/v1/admin/email/reports${qs}`);
}

export interface DispatchEmailPayload {
  recipientEmail?: string;
  recipientName?: string;
  recipientUid?: string;
  recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
  recipients?: Array<{
    email: string;
    name?: string;
    uid?: string;
    recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
    vars?: Record<string, string>;
  }>;
  ccEmails?: string[];
  bccEmails?: string[];
  scope?: 'public_website' | 'control_centre';
  department?: string;
  eventType?: string;
  subject: string;
  title?: string;
  greeting?: string;
  bodyText?: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  attachments?: EmailAttachmentMeta[];
  includeSignature?: boolean;
  contentMode?: 'html' | 'plain';
  templateId?: string;
  sourceRecord?: string;
  fromAccountEmail?: string;
  senderDisplayName?: string;
  personalizationVars?: Record<string, string>;
}

export async function dispatchPlatformEmail(payload: DispatchEmailPayload): Promise<{
  delivery: { sent?: boolean; status: string; provider: string; detail?: string; error?: string };
  emailLog?: EmailLogRecord;
  sentCount?: number;
  failedCount?: number;
  results?: Array<{ email: string; status: string; detail?: string; error?: string; emailLogId?: string }>;
}> {
  const headers: Record<string, string> = {};
  if (payload.fromAccountEmail) {
    headers['X-Gmail-Access-Token'] = getGmailAccessTokenForEmail(payload.fromAccountEmail) || '';
  }
  return apiFetch('/api/v1/admin/email/dispatch', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

export async function schedulePlatformEmail(payload: {
  recipients: Array<{
    email: string;
    name?: string;
    uid?: string;
    recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
  }>;
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  attachments?: EmailAttachmentMeta[];
  scheduledFor: string;
  department?: string;
  eventType?: string;
  sourceRecord?: string;
}): Promise<{ scheduledCount: number; logs: EmailLogRecord[] }> {
  return apiFetch('/api/v1/admin/email/schedule', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function cancelScheduledEmail(emailLogId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/email/scheduled/${emailLogId}/cancel`, { method: 'POST' });
}

export async function processDueScheduledEmailsNow(): Promise<{ processed: number }> {
  return apiFetch('/api/v1/admin/email/process-scheduled', { method: 'POST' });
}

export async function sendBulkEmailCampaign(payload: {
  name: string;
  department?: string;
  audienceFilter?: string;
  recipients: Array<{
    email: string;
    name?: string;
    uid?: string;
    recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
    vars?: Record<string, string>;
  }>;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  attachments?: EmailAttachmentMeta[];
  includeSignature?: boolean;
  templateId?: string;
  scheduledFor?: string;
  fromAccountEmail?: string;
  senderDisplayName?: string;
}): Promise<{ campaign: EmailCampaignRecord; results?: unknown[] }> {
  const headers: Record<string, string> = {};
  if (payload.fromAccountEmail) {
    headers['X-Gmail-Access-Token'] = getGmailAccessTokenForEmail(payload.fromAccountEmail) || '';
  }
  return apiFetch('/api/v1/admin/email/send-bulk', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
}

export async function retryEmailCampaign(campaignId: string): Promise<{ campaign: EmailCampaignRecord; retriedCount: number }> {
  return apiFetch(`/api/v1/admin/email/campaigns/${campaignId}/retry`, { method: 'POST' });
}

export async function cancelEmailCampaign(campaignId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/email/campaigns/${campaignId}/cancel`, { method: 'POST' });
}

export async function saveEmailTemplate(payload: {
  templateId?: string;
  name: string;
  category: EmailTemplateCategory | string;
  department: 'all' | EightDepartmentId;
  heading?: string;
  subject: string;
  htmlBody: string;
  textBody?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerText?: string;
  variables?: string[];
  isActive?: boolean;
}): Promise<{ template: EmailTemplateRecord }> {
  return apiFetch('/api/v1/admin/email/templates', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendTemplateTestEmail(payload: {
  recipientEmail: string;
  templateId: string;
  subject?: string;
  heading?: string;
  bodyText?: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerText?: string;
  vars?: Record<string, string | number>;
}): Promise<{
  delivery: { sent?: boolean; status: string; provider: string; detail?: string; error?: string };
  emailLog?: EmailLogRecord;
}> {
  return apiFetch('/api/v1/admin/email/test-template', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendMaintenanceNoticeEmail(payload: {
  audience?: 'all' | 'workers' | 'clients' | 'admins';
  subject?: string;
  heading?: string;
  bodyText?: string;
  scheduledWindow?: string;
  ctaUrl?: string;
  recipientEmails?: string[];
}): Promise<{
  targetedCount: number;
  sentCount: number;
  scheduledWindow: string;
}> {
  return apiFetch('/api/v1/admin/email/maintenance-notice', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteEmailTemplate(templateId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/email/templates/${templateId}`, { method: 'DELETE' });
}

export async function saveEmailDraft(payload: {
  draftId?: string;
  department?: string;
  recipientEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  htmlBody: string;
  textBody?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  templateId?: string;
  attachments?: EmailAttachmentMeta[];
  scheduledFor?: string;
}): Promise<{ draft: EmailDraftRecord }> {
  return apiFetch('/api/v1/admin/email/drafts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteEmailDraft(draftId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/email/drafts/${draftId}`, { method: 'DELETE' });
}

export async function retryEmailLog(emailLogId: string): Promise<{
  delivery: { sent?: boolean; status: string; detail?: string; error?: string };
  emailLog: EmailLogRecord;
}> {
  return apiFetch(`/api/v1/admin/email/logs/${emailLogId}/retry`, { method: 'POST' });
}

export interface SwasMailQueueResponse {
  queue: import('../types/admin').EmailQueueRecord[];
  failures: import('../types/admin').EmailFailureRecord[];
  events: import('../types/admin').EmailEventRecord[];
  reports: import('../types/admin').EmailDeliveryReportRecord[];
  runtimeSettings: import('../types/admin').EmailRuntimeSettingsRecord;
}

export async function fetchSwasMailQueueData(): Promise<SwasMailQueueResponse> {
  return apiFetch<SwasMailQueueResponse>('/api/v1/admin/email/queue');
}

export async function processSwasMailQueue(batchSize?: number): Promise<{
  claimed: number;
  sent: number;
  retrying: number;
  deadLettered: number;
  skipped: number;
  scheduledProcessed: number;
}> {
  return apiFetch('/api/v1/admin/email/queue/process', {
    method: 'POST',
    body: JSON.stringify(batchSize ? { batchSize } : {}),
  });
}

export async function retrySwasMailQueueJob(queueId: string): Promise<{
  status: string;
  detail: string;
  failureId?: string;
}> {
  return apiFetch(`/api/v1/admin/email/queue/${encodeURIComponent(queueId)}/retry`, {
    method: 'POST',
  });
}

export async function cancelSwasMailQueueJob(queueId: string): Promise<{
  job: import('../types/admin').EmailQueueRecord;
}> {
  return apiFetch(`/api/v1/admin/email/queue/${encodeURIComponent(queueId)}/cancel`, {
    method: 'POST',
  });
}

export async function saveSwasMailRuntimeSettings(payload: {
  senderDisplayName?: string;
  replyToEmail?: string;
  maxRetries?: number;
  backoffBaseSeconds?: number;
  lockTtlSeconds?: number;
  queueBatchSize?: number;
  hourlyLimit?: number;
  dailyLimit?: number;
}): Promise<{ runtimeSettings: import('../types/admin').EmailRuntimeSettingsRecord }> {
  return apiFetch('/api/v1/admin/email/settings/runtime', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function broadcastSwasMailAnnouncement(payload: {
  audience: 'all_users' | 'all_clients' | 'all_workers' | 'all_staff' | 'super_admins';
  mandatory: boolean;
  subject: string;
  title: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): Promise<{
  broadcastId: string;
  audience: string;
  mandatory: boolean;
  eventType: string;
  targetedCount: number;
  sentCount: number;
  queuedOrRetryingCount: number;
  skippedOptOutCount: number;
  failedCount: number;
}> {
  return apiFetch('/api/v1/admin/email/announcements', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function triggerDeadlineReminderSweep(withinHours = 24): Promise<{
  checkedAssignments: number;
  dispatched: number;
}> {
  return apiFetch('/api/v1/admin/email/deadlines/sweep', {
    method: 'POST',
    body: JSON.stringify({ withinHours }),
  });
}

export async function fetchUserEmailPreferences(): Promise<{
  preferences: import('../types/admin').EmailPreferenceRecord;
}> {
  return apiFetch('/api/v1/public/email/preferences');
}

export async function updateUserEmailPreferences(payload: {
  taskRecommendations?: boolean;
  platformAnnouncements?: boolean;
  promotionalEmails?: boolean;
}): Promise<{
  preferences: import('../types/admin').EmailPreferenceRecord;
}> {
  return apiFetch('/api/v1/public/email/preferences', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

// --- Unified Marketplace & Public Website Services ---

export interface FilterClause {
  field: string;
  op: '==' | 'in' | 'array-contains';
  value: unknown;
}

export function subscribeFilteredCollection<T>(
  collectionName: string,
  filters: FilterClause[],
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  maxLimit = 100
): Unsubscribe {
  const constraints: QueryConstraint[] = filters.map((f) => where(f.field, f.op, f.value));
  constraints.push(limit(maxLimit));
  const q = query(collection(db, collectionName), ...constraints);
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({ ...d.data(), id: d.id }) as T);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, collectionName);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function resolveAccountBackend(
  forceRefresh = false
): Promise<AccountResolutionResponse> {
  const headers: Record<string, string> = {};
  if (forceRefresh && auth.currentUser) {
    const freshToken = await auth.currentUser.getIdToken(true);
    headers.Authorization = `Bearer ${freshToken}`;
  }
  return apiFetch<AccountResolutionResponse>('/api/v1/auth/resolve-account', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
}

export interface PublicRegisterPayload {
  accountType: 'client' | 'worker';
  firstName: string;
  lastName: string;
  phone: string;
  phoneNumber?: string;
  countryCode?: string;
  country: string;
  region: string;
  town: string;
  businessName?: string;
  businessDescription?: string;
  accountTier?: 'individual' | 'business' | 'enterprise';
  professionalTitle?: string;
  skills?: string[];
  experience?: string;
  specialization?: string;
  portfolioUrl?: string;
  referralCode?: string;
  acceptedTerms: true;
}

export interface RegistrationPortalStatusResponse {
  open: boolean;
  registrationOpen: boolean;
  allowWorkerRegistration: boolean;
  allowClientRegistration: boolean;
  maintenanceMode: boolean;
  registrationStatusChangedAt: string | null;
  registrationStatusChangedByUid: string | null;
  closedMessage: string;
  checkedAt: string;
}

export async function fetchRegistrationStatus(): Promise<RegistrationPortalStatusResponse> {
  return apiFetch<RegistrationPortalStatusResponse>('/api/v1/auth/registration-status');
}

export async function updateRegistrationPortalStatus(payload: {
  registrationOpen?: boolean;
  allowWorkerRegistration?: boolean;
  allowClientRegistration?: boolean;
  registrationClosedMessage?: string;
}): Promise<{
  section: Record<string, unknown>;
  registrationPortal: RegistrationPortalStatusResponse;
}> {
  return apiFetch('/api/v1/admin/registration-settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function registerPublicAccount(payload: PublicRegisterPayload): Promise<{
  success: boolean;
  role: 'client' | 'worker';
  redirectTo: string;
  pendingReview?: boolean;
  accountStatus?: string;
  canonicalStatus?: CanonicalAccountReviewStatus;
  profile: UserAccount;
}> {
  return apiFetch('/api/v1/public/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface PublicMarketplaceTaskFilters {
  q?: string;
  category?: string;
  minBudget?: number;
  maxBudget?: number;
  skills?: string;
  deadlineBefore?: string;
  sort?: 'newest' | 'budget_desc' | 'budget_asc' | 'deadline_asc';
}

export async function fetchPublicMarketplaceTasks(
  qOrFilters?: string | PublicMarketplaceTaskFilters,
  category?: string
): Promise<TaskRecord[]> {
  const params = new URLSearchParams();
  if (typeof qOrFilters === 'object' && qOrFilters !== null) {
    if (qOrFilters.q && qOrFilters.q.trim()) params.set('q', qOrFilters.q.trim());
    if (qOrFilters.category && qOrFilters.category.trim()) {
      params.set('category', qOrFilters.category.trim());
    }
    if (typeof qOrFilters.minBudget === 'number' && Number.isFinite(qOrFilters.minBudget)) {
      params.set('minBudget', String(qOrFilters.minBudget));
    }
    if (typeof qOrFilters.maxBudget === 'number' && Number.isFinite(qOrFilters.maxBudget)) {
      params.set('maxBudget', String(qOrFilters.maxBudget));
    }
    if (qOrFilters.skills && qOrFilters.skills.trim()) {
      params.set('skills', qOrFilters.skills.trim());
    }
    if (qOrFilters.deadlineBefore && qOrFilters.deadlineBefore.trim()) {
      params.set('deadlineBefore', qOrFilters.deadlineBefore.trim());
    }
    if (qOrFilters.sort) params.set('sort', qOrFilters.sort);
  } else {
    if (qOrFilters && qOrFilters.trim()) params.set('q', qOrFilters.trim());
    if (category && category.trim()) params.set('category', category.trim());
  }
  const qs = params.toString();
  const data = await apiFetch<{ tasks: TaskRecord[] }>(`/api/v1/public/tasks${qs ? `?${qs}` : ''}`);
  return Array.isArray(data.tasks) ? data.tasks : [];
}

export async function fetchPublicMarketplaceCategories(): Promise<TaskCategory[]> {
  const data = await apiFetch<{ categories: TaskCategory[] }>('/api/v1/public/categories');
  return Array.isArray(data.categories) ? data.categories : [];
}

export interface ReferralValidationResult {
  valid: boolean;
  code?: string;
  referrerFirstName?: string;
  error?: string;
}

export async function validateReferralCodePublic(
  code: string
): Promise<ReferralValidationResult> {
  const clean = encodeURIComponent(code.trim().toUpperCase());
  return apiFetch<ReferralValidationResult>(`/api/v1/public/referrals/validate?code=${clean}`);
}

export interface ClientReferralSummaryResponse {
  referralCode: string;
  referralLink: string;
  referralProgramEnabled: boolean;
  referralRewardUsd: number;
  usdToKesRate: number;
  referrals: import('../types/admin').ReferralRecord[];
  transactions: import('../types/admin').ReferralTransactionRecord[];
  totals: {
    totalReferred: number;
    qualifiedCount: number;
    pendingCount: number;
    creditedCount: number;
    pendingFxCount: number;
    totalEarnedKes: number;
    totalEarnedUsd: number;
  };
}

export async function fetchClientReferralSummary(): Promise<ClientReferralSummaryResponse> {
  return apiFetch<ClientReferralSummaryResponse>('/api/v1/client/referrals');
}

export interface AdminReferralsResponse {
  referrals: import('../types/admin').ReferralRecord[];
  transactions: import('../types/admin').ReferralTransactionRecord[];
  settings: {
    referralProgramEnabled: boolean;
    referralRewardUsd: number;
    usdToKesRate: number;
    usdToKesUpdatedAt?: string;
  };
  totals: {
    totalReferrals: number;
    qualifiedReferrals: number;
    creditedReferrals: number;
    pendingFxReferrals: number;
    flaggedReferrals: number;
    totalRewardKes: number;
    totalRewardUsd: number;
  };
}

export async function fetchAdminReferrals(): Promise<AdminReferralsResponse> {
  return apiFetch<AdminReferralsResponse>('/api/v1/admin/referrals');
}

export async function updateAdminReferralSettings(payload: {
  referralProgramEnabled?: boolean;
  referralRewardUsd?: number;
  usdToKesRate?: number;
}): Promise<{ settings: AdminReferralsResponse['settings'] }> {
  return apiFetch('/api/v1/admin/referrals/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function actOnAdminReferral(
  referredClientUid: string,
  action: 'flag' | 'unflag' | 'suspend' | 'settle_fx',
  reason?: string
): Promise<{ success: boolean; status?: string; rewardKes?: number }> {
  return apiFetch(`/api/v1/admin/referrals/${encodeURIComponent(referredClientUid)}/action`, {
    method: 'POST',
    body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
  });
}

export async function updatePublicProfile(payload: Record<string, unknown>): Promise<{ profile: UserAccount }> {
  return apiFetch('/api/v1/marketplace/profile', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function createClientTask(payload: {
  title: string;
  description: string;
  category: string;
  skills: string[];
  budgetKes: number;
  deadline?: string;
  expectedCompletionPeriod?: string;
  requiredQualifications?: string | string[];
  paymentArrangement?: PaymentArrangement;
  advanceAmountKes?: number;
  paymentConditions?: string;
  saveAsDraft?: boolean;
  expectedDeliveryFormat?: string;
  additionalInstructions?: string;
  referenceAttachments?: TaskAttachmentMeta[];
}): Promise<{ task: TaskRecord; universalLink?: UniversalLinkRecord | null }> {
  return apiFetch('/api/v1/marketplace/tasks', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function submitWorkerBid(payload: {
  taskId: string;
  amountKes: number;
  proposal: string;
  estimatedDeliveryDuration?: string;
  proposedDeadline?: string;
}): Promise<{ bid: BidRecord }> {
  return apiFetch('/api/v1/marketplace/bids', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function respondToBid(
  bidId: string,
  action: 'accept' | 'reject' | 'withdraw'
): Promise<{ bid: BidRecord; assignment: AssignmentRecord | null }> {
  return apiFetch(`/api/v1/marketplace/bids/${bidId}/respond`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}

export async function submitAssignmentWork(payload: {
  assignmentId: string;
  title?: string;
  summary: string;
  deliverableUrl?: string;
  documentIds?: string[];
}): Promise<{ submission: WorkSubmission }> {
  return apiFetch('/api/v1/marketplace/submissions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function reviewClientSubmission(
  submissionId: string,
  status: 'approved' | 'revision_requested' | 'rejected',
  reviewerNote?: string
): Promise<{ submission: WorkSubmission }> {
  return apiFetch(`/api/v1/marketplace/submissions/${submissionId}/review`, {
    method: 'POST',
    body: JSON.stringify({ status, reviewerNote: reviewerNote || '' }),
  });
}

export async function requestWorkerWithdrawal(payload: {
  amountKes: number;
  destinationType: 'mpesa' | 'bank';
  destinationMasked: string;
}): Promise<{ withdrawal: WithdrawalRequest }> {
  return apiFetch('/api/v1/marketplace/withdrawals', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendMarketplaceMessage(
  assignmentId: string,
  body: string
): Promise<{ message: MarketplaceMessage }> {
  return apiFetch('/api/v1/marketplace/messages', {
    method: 'POST',
    body: JSON.stringify({ assignmentId, body }),
  });
}

export async function submitMarketplaceTicket(payload: {
  subject: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
}): Promise<{ ticket: SupportTicket }> {
  return apiFetch('/api/v1/marketplace/support-tickets', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function openMarketplaceDispute(payload: {
  assignmentId: string;
  reason: string;
  evidenceUrl?: string;
}): Promise<{ dispute: DisputeRecord }> {
  return apiFetch('/api/v1/marketplace/disputes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Advanced Job Management, Funding, Allocation, Supervision & Payment Control ---

export interface WorkerWorkloadRow {
  uid: string;
  fullName: string;
  email: string;
  status: string;
  verificationStatus: string;
  skills: string[];
  activeCount: number;
  pendingCorrectionsCount: number;
  completedCount: number;
  activeValueKes: number;
  advancePaidTotal: number;
  walletAvailableKes: number;
  workloadBand: 'available' | 'balanced' | 'high';
}

export async function createAdminJob(payload: {
  title: string;
  description: string;
  category: string;
  skills?: string[];
  budgetKes: number;
  clientId?: string;
  clientName?: string;
  deadline?: string;
  expectedCompletionPeriod?: string;
  requiredQualifications?: string | string[];
  expectedDeliveryFormat?: string;
  additionalInstructions?: string;
  status?: 'draft' | 'pending' | 'published' | 'open_for_proposals' | 'active';
  paymentArrangement: PaymentArrangement;
  advanceAmountKes?: number;
  paymentConditions?: string;
  approvalRequired?: boolean;
  allocationMode?: 'open_bidding' | 'individual' | 'team';
  assignedTeamName?: string;
  fundImmediately?: boolean;
  fundedAmountKes?: number;
  fundingSource?: 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer';
  fundingReference?: string;
}): Promise<{
  task: TaskRecord;
  fundingRecord: JobFundingRecord | null;
  transaction: TransactionRecord | null;
}> {
  return apiFetch('/api/v1/admin/jobs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminJob(
  taskId: string,
  payload: {
    title?: string;
    description?: string;
    category?: string;
    skills?: string[];
    budgetKes?: number;
    clientId?: string;
    clientName?: string;
    deadline?: string;
    expectedCompletionPeriod?: string;
    requiredQualifications?: string | string[];
    expectedDeliveryFormat?: string;
    additionalInstructions?: string;
    applicationsPaused?: boolean;
    applicationsClosed?: boolean;
    status?: TaskRecord['status'];
    paymentArrangement?: PaymentArrangement;
    advanceAmountKes?: number;
    paymentConditions?: string;
    approvalRequired?: boolean;
    allocationMode?: 'open_bidding' | 'individual' | 'team';
    assignedTeamName?: string;
    moderationNotes?: string;
  }
): Promise<{ task: TaskRecord }> {
  return apiFetch(`/api/v1/admin/jobs/${taskId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function fundAdminJob(
  taskId: string,
  payload: {
    amountKes: number;
    fundingSource: 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer';
    payerName?: string;
    providerRef: string;
    assignmentId?: string;
    note?: string;
  }
): Promise<{
  task: TaskRecord;
  fundingRecord: JobFundingRecord;
  transaction: TransactionRecord;
}> {
  return apiFetch(`/api/v1/admin/jobs/${taskId}/fund`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface EligibleAllocationAccount {
  uid: string;
  email: string;
  fullName: string;
  username: string;
  accountType: 'client' | 'worker' | 'hybrid';
  status: string;
  accountStatus: string;
  verificationStatus: string;
  emailVerified: boolean;
  source: 'users' | 'clients';
  activeAllocationCount?: number;
  availabilityStatus?: 'available' | 'allocated' | 'unavailable' | 'suspended';
  eligible?: boolean;
  ineligibilityReason?: string;
}

export async function searchEligibleAllocationAccounts(
  role: 'worker' | 'client',
  q = '',
  limit = 25,
  includeStatusBreakdown = false
): Promise<{
  role: 'worker' | 'client';
  query: string;
  count: number;
  accounts: EligibleAllocationAccount[];
  unavailableAccounts?: EligibleAllocationAccount[];
}> {
  const params = new URLSearchParams();
  params.set('role', role);
  if (q.trim()) params.set('q', q.trim());
  params.set('limit', String(limit));
  if (includeStatusBreakdown) params.set('includeStatusBreakdown', 'true');
  return apiFetch(`/api/v1/admin/accounts/eligible?${params.toString()}`);
}

export async function allocateAdminJob(
  taskId: string,
  payload: {
    allocationType: 'individual' | 'team';
    workerUid: string;
    clientUid?: string;
    teamName?: string;
    teamMembers?: TeamMemberAllocation[];
    agreedAmountKes?: number;
    paymentArrangement?: PaymentArrangement;
    advanceAmountKes?: number;
    paymentConditions?: string;
    approvalRequired?: boolean;
    deadline?: string;
    note?: string;
  }
): Promise<{ assignment: AssignmentRecord; task: TaskRecord }> {
  return apiFetch(`/api/v1/admin/jobs/${taskId}/allocate`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function reassignAdminAssignment(
  assignmentId: string,
  payload: {
    workerUid: string;
    allocationType?: 'individual' | 'team';
    teamName?: string;
    teamMembers?: TeamMemberAllocation[];
    reason: string;
  }
): Promise<{ assignment: AssignmentRecord }> {
  return apiFetch(`/api/v1/admin/assignments/${assignmentId}/reassign`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface AdminClientBidRow {
  task: TaskRecord;
  client: {
    uid: string;
    fullName: string;
    email: string;
    username: string;
    verificationStatus: string;
    accountStatus: string;
  };
  unifiedStatus: string;
  referenceCode: string;
  eligibleForAllocation: boolean;
  activeAssignment: {
    assignmentId: string;
    workerUid: string;
    workerName: string;
    status: string;
    supervisionStatus?: string;
    agreedAmountKes: number;
    allocatedByEmail?: string;
    allocatedAt?: string;
  } | null;
}

export async function fetchAdminClientBids(params?: {
  q?: string;
  status?: string;
}): Promise<{
  count: number;
  summary: {
    total: number;
    pendingOrUnderReview: number;
    moreInfoRequired: number;
    approved: number;
    rejected: number;
    awaitingAllocation: number;
    allocated: number;
    inProgress: number;
    completed: number;
  };
  bids: AdminClientBidRow[];
}> {
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set('q', params.q.trim());
  if (params?.status?.trim() && params.status !== 'all') qs.set('status', params.status.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiFetch(`/api/v1/admin/client-bids${suffix}`);
}

export async function decideAdminClientBid(
  taskId: string,
  payload: {
    decision: 'start_review' | 'request_info' | 'approve' | 'reject';
    reason?: string;
    note?: string;
    approvedBudgetKes?: number;
    deadline?: string;
  }
): Promise<{
  task: TaskRecord;
  unifiedStatus: string;
  decision: string;
}> {
  return apiFetch(`/api/v1/admin/client-bids/${taskId}/decision`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function cancelAdminAssignment(
  assignmentId: string,
  reason: string
): Promise<{ assignment: AssignmentRecord; task: TaskRecord | null }> {
  return apiFetch(`/api/v1/admin/assignments/${assignmentId}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function resubmitClientTaskBid(
  taskId: string,
  payload: {
    title?: string;
    description?: string;
    category?: string;
    budgetKes?: number;
    deadline?: string;
    additionalInstructions?: string;
    responseMessage: string;
    referenceAttachments?: TaskAttachmentMeta[];
  }
): Promise<{ task: TaskRecord; unifiedStatus: string }> {
  return apiFetch(`/api/v1/marketplace/tasks/${taskId}/resubmit`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface AdminStaffSummary {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  primaryDepartment: string;
}

export interface AdminClientAllocationRow {
  allocationId: string;
  task: TaskRecord;
  referenceCode: string;
  allocationStatus: string;
  clientVerified: boolean;
  clientAllocatedAt: string;
  clientVerifiedAt: string;
  clientDeclinedAt: string;
  clientDeclineReason: string;
  clarificationRequestedAt: string;
  clarificationMessage: string;
  cancelledAt?: string;
  cancellationReason?: string;
  clientResponse?: string;
  clientResponseReason?: string;
  eligibleForClientAllocation: boolean;
  readyForWorkerAssignment: boolean;
  activeAssignment: AssignmentRecord | null;
  adminInCharge: { uid: string; email: string; displayName: string };
  mainAdmin: { uid: string; email: string; displayName: string };
}

export interface ClientPendingAllocationRow {
  allocationId: string;
  task: TaskRecord;
  referenceCode: string;
  allocationStatus: string;
  clientAllocatedAt: string;
  clientVerifiedAt: string;
  clientDeclinedAt: string;
  clientDeclineReason: string;
  clarificationRequestedAt: string;
  clarificationMessage: string;
  adminInChargeName: string;
  mainAdminName: string;
}

export interface ClientAllocationHistoryEvent {
  logId?: string;
  action: string;
  actorUid?: string;
  actorEmail?: string;
  actorRole?: string;
  summary: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export async function fetchAdminStaffDirectory(): Promise<{
  admins: AdminStaffSummary[];
  mainAdmin: AdminStaffSummary | null;
}> {
  return apiFetch('/api/v1/admin/staff-directory');
}

export async function allocateTaskToClient(
  taskId: string,
  payload: { clientUid: string; adminInChargeUid?: string; note?: string }
): Promise<{
  allocationId: string;
  task: TaskRecord;
  allocationStatus: string;
  client: EligibleAllocationAccount;
  adminInCharge: AdminStaffSummary;
  mainAdmin: AdminStaffSummary;
}> {
  return apiFetch(`/api/v1/admin/tasks/${taskId}/allocate-client`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminClientAllocations(): Promise<{
  count: number;
  mainAdmin: AdminStaffSummary | null;
  allocations: AdminClientAllocationRow[];
}> {
  return apiFetch('/api/v1/admin/client-allocations');
}

export async function markClientAllocationReady(
  taskOrAllocationId: string
): Promise<{ task: TaskRecord; allocationStatus: string; timestamp: string }> {
  return apiFetch(`/api/v1/admin/client-allocations/${taskOrAllocationId}/mark-ready`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function cancelClientAllocation(
  taskOrAllocationId: string,
  reason: string
): Promise<{ task: TaskRecord; allocationStatus: string; timestamp: string }> {
  return apiFetch(`/api/v1/admin/client-allocations/${taskOrAllocationId}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function fetchClientAllocationHistory(
  taskOrAllocationId: string
): Promise<{ taskId: string; count: number; events: ClientAllocationHistoryEvent[] }> {
  return apiFetch(`/api/v1/admin/client-allocations/${taskOrAllocationId}/history`);
}

export async function fetchClientAllocations(): Promise<{
  count: number;
  allocations: ClientPendingAllocationRow[];
}> {
  return apiFetch('/api/v1/client/allocations');
}

export async function verifyClientAllocation(allocationOrTaskId: string): Promise<{
  task: TaskRecord;
  allocationStatus: string;
  timestamp: string;
}> {
  return apiFetch(`/api/v1/client/allocations/${allocationOrTaskId}/verify`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function declineClientAllocation(
  allocationOrTaskId: string,
  reason: string
): Promise<{
  task: TaskRecord;
  allocationStatus: string;
  timestamp: string;
}> {
  return apiFetch(`/api/v1/client/allocations/${allocationOrTaskId}/decline`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function requestClientAllocationClarification(
  allocationOrTaskId: string,
  message: string
): Promise<{
  task: TaskRecord;
  allocationStatus: string;
  timestamp: string;
}> {
  return apiFetch(`/api/v1/client/allocations/${allocationOrTaskId}/request-clarification`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

export async function superviseAdminAssignment(
  assignmentId: string,
  payload: {
    decision: 'approved' | 'rejected' | 'corrections_requested';
    note?: string;
  }
): Promise<{ assignment: AssignmentRecord }> {
  return apiFetch(`/api/v1/admin/assignments/${assignmentId}/supervise`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function releaseAssignmentPayment(
  assignmentId: string,
  payload: {
    paymentType: 'advance' | 'balance' | 'full';
    amountKes?: number;
    provider?: 'wallet_escrow' | 'mpesa' | 'bank_transfer';
    providerRef?: string;
    note?: string;
  }
): Promise<{
  assignment: AssignmentRecord;
  transactions: TransactionRecord[];
  wallets: WalletRecord[];
}> {
  return apiFetch(`/api/v1/admin/assignments/${assignmentId}/release-payment`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function retryAssignmentAutoCredit(
  assignmentId: string
): Promise<{ ok: boolean; walletCredit: WalletCreditSummary }> {
  return apiFetch(`/api/v1/admin/assignments/${assignmentId}/retry-auto-credit`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function fetchWorkerWorkload(): Promise<WorkerWorkloadRow[]> {
  const data = await apiFetch<{ workload: WorkerWorkloadRow[] }>('/api/v1/admin/jobs/workload');
  return Array.isArray(data.workload) ? data.workload : [];
}

// --- Client Payouts, Gateways, Review, Execution & Reconciliation APIs ---

export interface ClientFinanceOverviewResponse {
  wallet: WalletRecord;
  countryCode: string;
  countries: Array<{
    code: 'KE' | 'UG' | 'TZ' | 'RW' | 'NG';
    name: string;
    currency: string;
    dialCode: string;
    paystackTransferSupported: boolean;
    flagLabel: string;
  }>;
  settings: FinancialSettingsConfig;
  institutions: PayoutInstitutionRecord[];
  payoutMethods: ClientPayoutMethodRecord[];
  withdrawals: ClientWithdrawalRequest[];
  ledger: FinancialLedgerEntry[];
  receipts: Array<{
    receiptNumber: string;
    withdrawalId: string;
    withdrawalReference?: string;
    institutionName: string;
    destinationMasked: string;
    grossAmountKes: number;
    feeAmountKes: number;
    netAmountKes: number;
    currency: string;
    providerReference: string;
    paidAt: string;
  }>;
}

export async function fetchClientFinanceOverview(
  countryCode?: string
): Promise<ClientFinanceOverviewResponse> {
  const qs = countryCode ? `?country=${encodeURIComponent(countryCode)}` : '';
  return apiFetch<ClientFinanceOverviewResponse>(`/api/v1/client/finance/overview${qs}`);
}

export async function addClientPayoutMethod(payload: {
  countryCode: string;
  institutionId: string;
  identifier: string;
  accountHolderName: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  setAsDefault?: boolean;
}): Promise<{ payoutMethod: ClientPayoutMethodRecord }> {
  return apiFetch('/api/v1/client/payout-methods', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateClientPayoutMethodApi(
  methodId: string,
  payload: {
    accountHolderName?: string;
    identifier?: string;
    bankName?: string;
    bankCode?: string;
    branchCode?: string;
    setAsDefault?: boolean;
    reverificationConfirmed?: boolean;
  }
): Promise<{ payoutMethod: ClientPayoutMethodRecord }> {
  return apiFetch(`/api/v1/client/payout-methods/${methodId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function verifyClientPayoutMethodApi(
  methodId: string
): Promise<{ payoutMethod: ClientPayoutMethodRecord }> {
  return apiFetch(`/api/v1/client/payout-methods/${methodId}/verify`, {
    method: 'POST',
  });
}

export async function deleteClientPayoutMethodApi(methodId: string): Promise<void> {
  await apiFetch(`/api/v1/client/payout-methods/${methodId}`, {
    method: 'DELETE',
  });
}

export async function previewClientWithdrawalFee(payload: {
  institutionId: string;
  countryCode: string;
  grossAmountKes: number;
}): Promise<{
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  currency: string;
  minAmountKes: number;
  maxAmountKes: number;
  availabilityStatus: string;
  canSelectForWithdrawal: boolean;
  availabilityReason: string;
}> {
  return apiFetch('/api/v1/client/withdrawals/preview-fee', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function createClientWithdrawalRequest(payload: {
  payoutMethodId: string;
  grossAmountKes: number;
  idempotencyKey?: string;
}): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch('/api/v1/client/withdrawals', {
    method: 'POST',
    headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
    body: JSON.stringify({
      payoutMethodId: payload.payoutMethodId,
      grossAmountKes: payload.grossAmountKes,
    }),
  });
}

export async function cancelClientWithdrawalRequest(
  withdrawalId: string
): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch(`/api/v1/client/withdrawals/${withdrawalId}/cancel`, {
    method: 'POST',
  });
}

export async function fetchFinanceOverview(): Promise<{
  summary: Record<string, number>;
  gateways: PaymentGatewayRecord[];
  institutions: PayoutInstitutionRecord[];
  settings: FinancialSettingsConfig;
}> {
  return apiFetch('/api/v1/finance/overview');
}

export async function fetchAdminClientWithdrawals(filters?: {
  status?: string;
  country?: string;
  institution?: string;
  search?: string;
}): Promise<ClientWithdrawalRequest[]> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.country) params.set('country', filters.country);
  if (filters?.institution) params.set('institution', filters.institution);
  if (filters?.search) params.set('search', filters.search);
  const qs = params.toString();
  const data = await apiFetch<{ withdrawals: ClientWithdrawalRequest[] }>(
    `/api/v1/finance/withdrawals${qs ? `?${qs}` : ''}`
  );
  return Array.isArray(data.withdrawals) ? data.withdrawals : [];
}

export async function fetchAdminClientWithdrawalDetail(withdrawalId: string): Promise<{
  withdrawal: ClientWithdrawalRequest;
  wallet: WalletRecord | null;
  payoutMethod: ClientPayoutMethodRecord | null;
  priorWithdrawals: ClientWithdrawalRequest[];
  ledgerEntries: FinancialLedgerEntry[];
  paymentTransaction: PaymentTransactionRecord | null;
  gatewayLogs: GatewayLogRecord[];
}> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}`);
}

export async function reviewAdminClientWithdrawal(
  withdrawalId: string,
  payload: {
    action: 'start_review' | 'approve' | 'reject' | 'escalate' | 'note';
    note?: string;
    reason?: string;
  }
): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/review`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminWithdrawalChecklist(
  withdrawalId: string,
  checklist: Partial<import('../types/admin').WithdrawalVerificationChecklist>
): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/checklist`, {
    method: 'PATCH',
    body: JSON.stringify(checklist),
  });
}

export async function triggerVerificationSlaCheck(): Promise<{
  checked: number;
  warningCount: number;
  overdueCount: number;
}> {
  return apiFetch('/api/v1/finance/withdrawals/check-sla', {
    method: 'POST',
  });
}

export async function processAdminClientPayout(
  withdrawalId: string,
  idempotencyKey?: string
): Promise<{ withdrawal: ClientWithdrawalRequest; transaction: PaymentTransactionRecord }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/process-payout`, {
    method: 'POST',
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
  });
}

export async function checkAdminClientPayoutStatus(withdrawalId: string): Promise<{
  withdrawal: ClientWithdrawalRequest;
  providerStatus: string;
  message: string;
}> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/check-status`, {
    method: 'POST',
  });
}

export async function reconcileAdminClientWithdrawal(
  withdrawalId: string,
  payload: {
    resolutionStatus: 'mark_paid_with_evidence' | 'mark_failed_and_release_funds';
    externalReference: string;
    evidenceUrl?: string;
    notes: string;
  }
): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/reconcile`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revealAdminWithdrawalDestination(
  withdrawalId: string
): Promise<{ destination: AuthorizedWithdrawalDestination }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/reveal-destination`, {
    method: 'POST',
  });
}

export async function completeAdminClientPayout(
  withdrawalId: string,
  payload: {
    providerReference: string;
    paymentChannelNote?: string;
  }
): Promise<{ withdrawal: ClientWithdrawalRequest }> {
  return apiFetch(`/api/v1/finance/withdrawals/${withdrawalId}/complete`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminClientPayoutMethods(): Promise<ClientPayoutMethodRecord[]> {
  const data = await apiFetch<{ payoutMethods: ClientPayoutMethodRecord[] }>(
    '/api/v1/finance/client-payout-methods'
  );
  return Array.isArray(data.payoutMethods) ? data.payoutMethods : [];
}

export async function fetchAdminFinancialLedger(): Promise<FinancialLedgerEntry[]> {
  const data = await apiFetch<{ ledger: FinancialLedgerEntry[] }>('/api/v1/finance/ledger');
  return Array.isArray(data.ledger) ? data.ledger : [];
}

export async function fetchAdminPaymentTransactions(): Promise<PaymentTransactionRecord[]> {
  const data = await apiFetch<{ transactions: PaymentTransactionRecord[] }>(
    '/api/v1/finance/transactions'
  );
  return Array.isArray(data.transactions) ? data.transactions : [];
}

export async function fetchAdminGatewayLogs(): Promise<GatewayLogRecord[]> {
  const data = await apiFetch<{ gatewayLogs: GatewayLogRecord[] }>('/api/v1/finance/gateway-logs');
  return Array.isArray(data.gatewayLogs) ? data.gatewayLogs : [];
}

export async function fetchAdminFinancialAuditLogs(): Promise<FinancialAuditLog[]> {
  const data = await apiFetch<{ auditLogs: FinancialAuditLog[] }>('/api/v1/finance/audit-logs');
  return Array.isArray(data.auditLogs) ? data.auditLogs : [];
}

export async function fetchAdminPaymentGateways(): Promise<{
  gateways: PaymentGatewayRecord[];
  institutions: PayoutInstitutionRecord[];
}> {
  return apiFetch('/api/v1/admin/payment-gateways');
}

export async function testAdminPaymentGateway(
  gatewayId: string,
  environment?: 'sandbox' | 'production'
): Promise<{ success: boolean; message: string }> {
  return apiFetch(`/api/v1/admin/payment-gateways/${gatewayId}/test`, {
    method: 'POST',
    body: JSON.stringify(environment ? { environment } : {}),
  });
}

export async function updateAdminPaymentGateway(
  gatewayId: string,
  payload: {
    enabled?: boolean;
    environment?: 'sandbox' | 'production';
    feePercent?: number;
    fixedFeeKes?: number;
    minAmountKes?: number;
    maxAmountKes?: number;
  }
): Promise<{ gateway: PaymentGatewayRecord }> {
  return apiFetch(`/api/v1/admin/payment-gateways/${gatewayId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export interface AdminPayoutInstitutionPayload {
  institutionId?: string;
  name?: string;
  shortName?: string;
  countryCode?: string;
  supportedCountries?: string[];
  category?: 'mobile_money' | 'bank' | 'aggregator';
  gatewayId?: string;
  defaultCurrency?: string;
  active?: boolean;
  feePercent?: number;
  fixedFeeKes?: number;
  minAmountKes?: number;
  maxAmountKes?: number;
  requiresBankName?: boolean;
  requiresBankCode?: boolean;
  requiresBranchCode?: boolean;
  requiresPhone?: boolean;
  requiresAccountNumber?: boolean;
  supportedPaymentMethods?: string[];
  accountHint?: string;
  identifierPattern?: string;
  identifierExample?: string;
  processingEta?: string;
  description?: string;
  logoUrl?: string;
}

export async function createAdminPayoutInstitution(
  payload: AdminPayoutInstitutionPayload & { institutionId: string; name: string }
): Promise<{ institution: Record<string, unknown> }> {
  return apiFetch('/api/v1/admin/payout-institutions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminPayoutInstitution(
  institutionId: string,
  payload: AdminPayoutInstitutionPayload
): Promise<{ institution: Record<string, unknown> }> {
  return apiFetch(`/api/v1/admin/payout-institutions/${institutionId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function uploadAdminInstitutionLogo(
  institutionId: string,
  file: File
): Promise<{ institutionId: string; logoUrl: string; mimeType: string; sizeBytes: number }> {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
  if (!allowed.includes(file.type)) {
    throw new Error('Logo must be PNG, JPEG, WebP, or SVG.');
  }
  if (file.size > 256 * 1024) {
    throw new Error('Logo image must be 256 KB or smaller.');
  }
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected logo file.'));
    reader.readAsDataURL(file);
  });
  return apiFetch('/api/v1/admin/payout-institutions/logo', {
    method: 'POST',
    body: JSON.stringify({
      institutionId,
      fileName: file.name,
      mimeType: file.type,
      dataBase64,
    }),
  });
}

export async function fetchAdminFinanceSettings(): Promise<FinancialSettingsConfig> {
  const data = await apiFetch<{ settings: FinancialSettingsConfig }>(
    '/api/v1/admin/finance-settings'
  );
  return data.settings;
}

export async function updateAdminFinanceSettings(payload: {
  minWithdrawalKes?: number;
  maxWithdrawalKes?: number;
  dailyClientLimitKes?: number;
  defaultFeePercent?: number;
  defaultFixedFeeKes?: number;
  withdrawalsPaused?: boolean;
  emergencyPauseReason?: string;
}): Promise<{ settings: FinancialSettingsConfig }> {
  return apiFetch('/api/v1/admin/finance-settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

// --- Universal Link Manager, Proposals, Direct Document Uploads & Delivery Workspace ---

export const ALLOWED_MARKETPLACE_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'txt',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'zip',
]);

export async function uploadMarketplaceDocumentFile(params: {
  file: File;
  category: TaskDocumentCategory;
  taskId: string;
  proposalId?: string;
  assignmentId?: string;
  submissionId?: string;
  replacesDocId?: string;
  maxSizeBytes?: number;
  onProgress?: (percent: number) => void;
  onTaskCreated?: (cancel: () => void) => void;
}): Promise<{ document: TaskDocumentRecord; universalLink?: UniversalLinkRecord | null }> {
  const {
    file,
    category,
    taskId,
    proposalId,
    assignmentId,
    submissionId,
    replacesDocId,
    onProgress,
    onTaskCreated,
  } = params;

  const { safeName } = sanitizeUploadFileName(file.name);
  const docId = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const folder =
    category === 'deliverable_submission' && assignmentId
      ? `assignments/${assignmentId}/submissions/${docId}`
      : category === 'proposal_attachment' && proposalId
      ? `proposals/${proposalId}/${docId}`
      : category === 'dispute_evidence' && assignmentId
      ? `assignments/${assignmentId}/evidence/${docId}`
      : `tasks/${taskId}/reference/${docId}`;
  const storagePath = `${folder}/${safeName}`;

  const uploadCategory: UploadModuleCategory =
    category === 'deliverable_submission'
      ? 'deliverable_submission'
      : category === 'proposal_attachment'
      ? 'proposal_attachment'
      : category === 'dispute_evidence'
      ? 'dispute_evidence'
      : 'task_reference';

  const uploaded = await uploadPlatformFile({
    file,
    fileId: docId,
    category: uploadCategory,
    storagePath,
    maxSizeBytes: params.maxSizeBytes || 25 * 1024 * 1024,
    customMetadata: {
      category,
      taskId,
      ...(assignmentId ? { assignmentId } : {}),
      ...(proposalId ? { proposalId } : {}),
      ...(submissionId ? { submissionId } : {}),
    },
    onProgress: onProgress ? (snap) => onProgress(snap.percent) : undefined,
    onTaskCreated,
  });

  if (onProgress) onProgress(98);

  const registered = await apiFetch<{
    document: TaskDocumentRecord;
    universalLink?: UniversalLinkRecord | null;
  }>('/api/v1/marketplace/documents', {
    method: 'POST',
    body: JSON.stringify({
      docId,
      category,
      taskId,
      ...(proposalId ? { proposalId } : {}),
      ...(assignmentId ? { assignmentId } : {}),
      ...(submissionId ? { submissionId } : {}),
      ...(replacesDocId ? { replacesDocId } : {}),
      fileName: uploaded.originalName,
      mimeType: uploaded.mimeType,
      sizeBytes: uploaded.sizeBytes,
      storagePath: uploaded.storagePath,
      storageUrl: uploaded.downloadUrl,
      ...(uploaded.sha256 ? { sha256: uploaded.sha256 } : {}),
      ...(uploaded.magicHeaderHex ? { magicHeaderHex: uploaded.magicHeaderHex } : {}),
    }),
  });

  if (onProgress) onProgress(100);
  return registered;
}

export interface UniversalLinkResolveResponse {
  ok: boolean;
  code?: 'invalid' | 'not_found' | 'expired' | 'revoked' | 'consumed';
  error?: string;
  link: UniversalLinkRecord | null;
  requiresSignIn?: boolean;
  authenticated?: boolean;
  viewerRole?: string | null;
}

export async function resolveUniversalLinkApi(params: {
  code?: string;
  linkId?: string;
  entityType?: UniversalLinkEntityType;
  entityId?: string;
}): Promise<UniversalLinkResolveResponse> {
  const qs = new URLSearchParams();
  if (params.code) qs.set('code', params.code);
  if (params.linkId) qs.set('linkId', params.linkId);
  if (params.entityType) qs.set('entityType', params.entityType);
  if (params.entityId) qs.set('entityId', params.entityId);
  return apiFetch<UniversalLinkResolveResponse>(`/api/v1/universal-links/resolve?${qs.toString()}`);
}

export async function createUniversalLinkApi(payload: {
  entityType: UniversalLinkEntityType;
  entityId: string;
  targetPath?: string;
  title?: string;
  accessScope?: UniversalLinkAccessScope;
  singleUse?: boolean;
  expiresAt?: string;
}): Promise<{ link: UniversalLinkRecord }> {
  return apiFetch('/api/v1/universal-links', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminUniversalLinks(): Promise<UniversalLinkRecord[]> {
  const data = await apiFetch<{ links: UniversalLinkRecord[] }>('/api/v1/admin/universal-links');
  return Array.isArray(data.links) ? data.links : [];
}

export async function revokeAdminUniversalLink(
  linkId: string,
  reason?: string
): Promise<{ link: UniversalLinkRecord }> {
  return apiFetch(`/api/v1/admin/universal-links/${encodeURIComponent(linkId)}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason || 'Revoked by administrator' }),
  });
}

export async function updateClientTask(
  taskId: string,
  payload: {
    title?: string;
    description?: string;
    category?: string;
    skills?: string[];
    budgetKes?: number;
    deadline?: string;
    expectedCompletionPeriod?: string;
    requiredQualifications?: string | string[];
    paymentArrangement?: PaymentArrangement;
    advanceAmountKes?: number;
    paymentConditions?: string;
    applicationsPaused?: boolean;
    applicationsClosed?: boolean;
    expectedDeliveryFormat?: string;
    additionalInstructions?: string;
    referenceAttachments?: TaskAttachmentMeta[];
    status?:
      | 'draft'
      | 'published'
      | 'open_for_proposals'
      | 'paused'
      | 'closed_for_applications'
      | 'cancelled';
  }
): Promise<{ task: TaskRecord; universalLink?: UniversalLinkRecord | null }> {
  return apiFetch(`/api/v1/marketplace/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function fetchMarketplaceTaskDetail(taskId: string): Promise<{
  task: TaskRecord;
  proposals: TaskProposal[];
  documents: TaskDocumentRecord[];
  universalLink: UniversalLinkRecord | null;
}> {
  return apiFetch(`/api/v1/marketplace/tasks/${encodeURIComponent(taskId)}/detail`);
}

export async function fetchMarketplaceProposals(
  taskId?: string,
  scope?: 'client' | 'worker'
): Promise<TaskProposal[]> {
  const params = new URLSearchParams();
  if (taskId) params.set('taskId', taskId);
  if (scope) params.set('scope', scope);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const data = await apiFetch<{ proposals: TaskProposal[] }>(`/api/v1/marketplace/proposals${qs}`);
  return Array.isArray(data.proposals) ? data.proposals : [];
}

export async function submitStructuredProposal(payload: {
  taskId: string;
  amountKes: number;
  proposedApproach: string;
  relevantExperience?: string;
  matchingSkills?: string[];
  estimatedDeliveryTime: string;
  estimatedDeliveryDays?: number;
  comments?: string;
  attachmentIds?: string[];
}): Promise<{ proposal: TaskProposal; universalLink?: UniversalLinkRecord | null }> {
  return apiFetch('/api/v1/marketplace/proposals', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStructuredProposal(
  proposalId: string,
  payload: {
    amountKes?: number;
    proposedApproach?: string;
    relevantExperience?: string;
    matchingSkills?: string[];
    estimatedDeliveryTime?: string;
    estimatedDeliveryDays?: number;
    comments?: string;
    clarificationResponse?: string;
    attachmentIds?: string[];
    withdraw?: boolean;
  }
): Promise<{ proposal: TaskProposal }> {
  return apiFetch(`/api/v1/marketplace/proposals/${encodeURIComponent(proposalId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function respondToProposal(
  proposalId: string,
  payload: {
    action: 'accept' | 'reject' | 'shortlist' | 'request_clarification';
    reason?: string;
    clarificationMessage?: string;
    agreedAmountKes?: number;
    deadline?: string;
    paymentArrangement?: PaymentArrangement;
    advanceAmountKes?: number;
    paymentConditions?: string;
  }
): Promise<{
  ok: boolean;
  status?: string;
  proposal?: TaskProposal;
  assignment?: AssignmentRecord | null;
  rejectedCount?: number;
}> {
  return apiFetch(`/api/v1/marketplace/proposals/${encodeURIComponent(proposalId)}/respond`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function decideAdminProposal(
  proposalId: string,
  payload: {
    decision: 'under_review' | 'shortlist' | 'request_clarification' | 'reject' | 'approve_allocate';
    reason?: string;
    clarificationMessage?: string;
    agreedAmountKes?: number;
    deadline?: string;
    paymentArrangement?: PaymentArrangement;
    advanceAmountKes?: number;
    paymentConditions?: string;
  }
): Promise<{
  ok: boolean;
  status?: string;
  assignment?: AssignmentRecord;
  universalLink?: UniversalLinkRecord | null;
  rejectedCount?: number;
}> {
  return apiFetch(`/api/v1/admin/proposals/${encodeURIComponent(proposalId)}/decision`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchMarketplaceDocuments(filters?: {
  taskId?: string;
  assignmentId?: string;
  proposalId?: string;
}): Promise<TaskDocumentRecord[]> {
  const params = new URLSearchParams();
  if (filters?.assignmentId) params.set('assignmentId', filters.assignmentId);
  if (filters?.proposalId) params.set('proposalId', filters.proposalId);
  if (filters?.taskId) params.set('taskId', filters.taskId);
  const qs = params.toString();
  const data = await apiFetch<{ documents: TaskDocumentRecord[] }>(
    `/api/v1/marketplace/documents${qs ? `?${qs}` : ''}`
  );
  return Array.isArray(data.documents) ? data.documents : [];
}

export async function getProtectedDocumentDownloadUrl(docId: string): Promise<{
  document: TaskDocumentRecord;
  downloadUrl: string;
}> {
  return apiFetch(`/api/v1/marketplace/documents/${encodeURIComponent(docId)}/download`);
}

export interface AssignmentWorkspaceResponse {
  assignment: AssignmentRecord;
  task: TaskRecord | null;
  submissions: WorkSubmission[];
  documents: TaskDocumentRecord[];
  reviews: TaskReviewRecord[];
  comments: TaskCommentRecord[];
  activityLogs: TaskActivityLogRecord[];
  universalLink: UniversalLinkRecord | null;
  viewerRole: string;
}

export async function fetchAssignmentWorkspace(
  assignmentId: string
): Promise<AssignmentWorkspaceResponse> {
  return apiFetch(`/api/v1/marketplace/assignments/${encodeURIComponent(assignmentId)}/workspace`);
}

export async function startAssignmentWork(
  assignmentId: string
): Promise<{ ok: boolean; assignment: AssignmentRecord }> {
  return apiFetch(`/api/v1/marketplace/assignments/${encodeURIComponent(assignmentId)}/start`, {
    method: 'POST',
  });
}

export async function updateAssignmentWorkspaceStatus(
  assignmentId: string,
  status: 'in_progress' | 'disputed' | 'cancelled',
  note?: string,
  progressPercent?: number,
  progressNote?: string
): Promise<{ ok: boolean; status: string; progressPercent?: number }> {
  return apiFetch(`/api/v1/marketplace/assignments/${encodeURIComponent(assignmentId)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({
      status,
      ...(note ? { note } : {}),
      ...(progressPercent !== undefined ? { progressPercent } : {}),
      ...(progressNote !== undefined ? { progressNote } : {}),
    }),
  });
}

export async function postWorkspaceComment(payload: {
  taskId: string;
  assignmentId?: string;
  proposalId?: string;
  body: string;
}): Promise<{ comment: TaskCommentRecord }> {
  return apiFetch('/api/v1/marketplace/comments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function submitWorkspaceReview(payload: {
  assignmentId: string;
  submissionId?: string;
  decision: 'approve' | 'corrections_requested' | 'reject' | 'mark_completed';
  notes?: string;
}): Promise<{
  ok: boolean;
  review: TaskReviewRecord;
  assignmentStatus: string;
  supervisionStatus?: string;
  taskStatus: string;
  pendingAdminReview?: boolean;
  walletCredit?: WalletCreditSummary;
}> {
  return apiFetch('/api/v1/marketplace/reviews', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function triggerDeadlineRemindersApi(): Promise<{
  ok: boolean;
  checked: number;
  dueSoonCount: number;
  overdueCount: number;
  remindersSent: number;
}> {
  return apiFetch('/api/v1/marketplace/deadline-reminders', {
    method: 'POST',
  });
}

export async function fetchAdminMarketplaceMonitoring(): Promise<MarketplaceMonitoringSnapshot> {
  return apiFetch('/api/v1/admin/marketplace/monitoring');
}

export async function fetchAdminSystemSyncReport(): Promise<SystemSyncReport> {
  const data = await apiFetch<{ report: SystemSyncReport }>('/api/v1/admin/system-status');
  return data.report;
}

export async function triggerVercelRollback(deploymentId: string): Promise<{
  ok: boolean;
  deploymentId?: string;
  promotedUrl?: string;
  message?: string;
  error?: string;
}> {
  return apiFetch('/api/v1/admin/system-status/rollback', {
    method: 'POST',
    body: JSON.stringify({ deploymentId }),
  });
}

export async function fetchAdminReleases(): Promise<{
  runtime: {
    version: string;
    builtAt: string;
    commitSha: string | null;
    branch: string;
  };
  manifest: import('../types/admin').ReleaseManifestConfig;
  releases: import('../types/admin').SystemReleaseRecord[];
}> {
  return apiFetch('/api/v1/admin/releases');
}

export async function publishPlatformRelease(payload: {
  version?: string;
  commitSha?: string | null;
  branch?: string;
  releaseNotes: string;
  vercelDeploymentId?: string | null;
}): Promise<{
  manifest: import('../types/admin').ReleaseManifestConfig;
  release: import('../types/admin').SystemReleaseRecord;
}> {
  return apiFetch('/api/v1/admin/releases/publish', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function syncPlatformReleasesFromVercel(): Promise<{
  synced: boolean;
  message: string;
  manifest: import('../types/admin').ReleaseManifestConfig;
}> {
  return apiFetch('/api/v1/admin/releases/sync-vercel', {
    method: 'POST',
  });
}

export async function fetchPublicSupportConfig(): Promise<SystemSupportSettings> {
  const data = await apiFetch<{ support: SystemSupportSettings }>('/api/v1/public/support-config');
  return data.support;
}

export async function fetchPublicSupportPortal(): Promise<{
  support: SystemSupportSettings;
  faqs: SupportFaqItem[];
  announcements: SupportAnnouncementItem[];
}> {
  return apiFetch('/api/v1/public/support-portal');
}

export async function fetchAdminSupportPortalData(): Promise<{
  support: SystemSupportSettings;
  canEditGlobalContact: boolean;
  faqs: SupportFaqItem[];
  announcements: SupportAnnouncementItem[];
  staff: SupportStaffMember[];
  auditLogs: import('../types/admin').ActivityLog[];
}> {
  return apiFetch('/api/v1/admin/support-config');
}

export async function uploadSupportPortalAsset(
  actor: AdminUser,
  assetKind: 'logo' | 'background',
  file: File,
  onProgress?: (percent: number) => void
): Promise<string> {
  const { safeName } = sanitizeUploadFileName(file.name);
  const uploaded = await uploadPlatformFile({
    file,
    category: 'support_branding',
    storagePath: `support_branding/${assetKind}_${actor.uid}_${Date.now()}_${safeName}`,
    maxSizeBytes: 5 * 1024 * 1024,
    onProgress: onProgress ? (s) => onProgress(s.percent) : undefined,
  });
  return uploaded.downloadUrl;
}

export async function uploadSupportTicketAttachment(
  uid: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<{ url: string; fileName: string; storagePath: string; sizeBytes: number; mimeType: string }> {
  const { safeName } = sanitizeUploadFileName(file.name);
  const uploaded = await uploadPlatformFile({
    file,
    category: 'support_attachment',
    storagePath: `support_attachments/${uid}/att_${Date.now()}_${safeName}`,
    onProgress: onProgress ? (s) => onProgress(s.percent) : undefined,
  });
  return {
    url: uploaded.downloadUrl,
    fileName: uploaded.originalName.slice(0, 160),
    storagePath: uploaded.storagePath,
    sizeBytes: uploaded.sizeBytes,
    mimeType: uploaded.mimeType,
  };
}

export interface UpdateAdminSupportConfigPayload {
  businessName?: string;
  country?: string;
  whatsappEnabled: boolean;
  whatsappNumber: string;
  supportPhone?: string;
  supportEmail?: string;
  countryCode: string;
  welcomeMessage: string;
  prefilledMessage: string;
  supportHours: string;
  availabilityStatus: SupportAvailabilityStatus;
  portalHeading?: string;
  portalDescription?: string;
  logoUrl?: string;
  backgroundImageUrl?: string;
  themePrimaryColor?: string;
  themeAccentColor?: string;
  themeSurfaceTone?: 'dark_navy_glass' | 'royal_slate' | 'emerald_night';
  autoResponseEnabled?: boolean;
  autoResponseMessage?: string;
  emergencyNoticeEnabled?: boolean;
  emergencyNoticeTitle?: string;
  emergencyNoticeMessage?: string;
  supportInstructions?: string;
  supportCategories?: string[];
}

export async function updateAdminSupportConfig(
  payload: UpdateAdminSupportConfigPayload
): Promise<SystemSupportSettings> {
  const data = await apiFetch<{ support: SystemSupportSettings }>('/api/v1/admin/support-config', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return data.support;
}

export async function updateAdminSupportAgent(
  uid: string,
  payload: {
    supportAgentActive: boolean;
    supportResponsibilities?: string;
    supportSchedule?: string;
    canEditGlobalContact?: boolean;
    roleTitle?: string;
  }
): Promise<{
  staff: AdminUser;
  supportStaffMember?: SupportStaffMember;
  support: SystemSupportSettings;
}> {
  return apiFetch(`/api/v1/admin/support-agents/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function saveAdminSupportFaq(
  payload: {
    question: string;
    answer: string;
    category: string;
    order?: number;
    active?: boolean;
  },
  faqId?: string
): Promise<{ faq: SupportFaqItem }> {
  if (faqId) {
    return apiFetch(`/api/v1/admin/support-faqs/${encodeURIComponent(faqId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  return apiFetch('/api/v1/admin/support-faqs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminSupportFaq(faqId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/support-faqs/${encodeURIComponent(faqId)}`, {
    method: 'DELETE',
  });
}

export async function saveAdminSupportAnnouncement(
  payload: {
    title: string;
    message: string;
    severity?: 'info' | 'warning' | 'critical';
    audience?: 'all' | 'clients' | 'workers' | 'staff';
    active?: boolean;
  },
  announcementId?: string
): Promise<{ announcement: SupportAnnouncementItem }> {
  if (announcementId) {
    return apiFetch(
      `/api/v1/admin/support-announcements/${encodeURIComponent(announcementId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }
  return apiFetch('/api/v1/admin/support-announcements', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteAdminSupportAnnouncement(announcementId: string): Promise<void> {
  await apiFetch(`/api/v1/admin/support-announcements/${encodeURIComponent(announcementId)}`, {
    method: 'DELETE',
  });
}

export async function fetchSupportTicketsApi(
  scope: 'mine' | 'admin' = 'mine',
  ticketId?: string
): Promise<{ tickets: SupportTicket[]; messages: SupportMessageRecord[] }> {
  const qs = new URLSearchParams();
  if (scope === 'admin') qs.set('scope', 'admin');
  if (ticketId) qs.set('ticketId', ticketId);
  const queryStr = qs.toString();
  return apiFetch(`/api/v1/support/tickets${queryStr ? `?${queryStr}` : ''}`);
}

export async function createSupportTicketApi(payload: {
  subject: string;
  description: string;
  category?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  attachmentUrl?: string;
  attachmentName?: string;
}): Promise<{ ticket: SupportTicket }> {
  return apiFetch('/api/v1/support/tickets', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function postSupportTicketReplyApi(
  ticketId: string,
  payload: {
    body: string;
    attachmentUrl?: string;
    attachmentName?: string;
  }
): Promise<{ message: SupportMessageRecord; status: SupportTicketStatus }> {
  return apiFetch(`/api/v1/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAdminSupportTicketApi(
  ticketId: string,
  payload: {
    status?: SupportTicketStatus;
    priority?: 'low' | 'medium' | 'high' | 'urgent';
    assignedOfficerUid?: string;
    assignedOfficerName?: string;
    escalated?: boolean;
    escalatedNote?: string;
  }
): Promise<{ ticket: SupportTicket }> {
  return apiFetch(`/api/v1/admin/support/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function subscribeSupportMessages(
  ticketId: string,
  onData: (messages: SupportMessageRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'support_messages'), where('ticketId', '==', ticketId), limit(150));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => d.data() as SupportMessageRecord)
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'support_messages');
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

function handleMailApiSessionError(err: unknown, fallbackEmail?: string): never {
  if (err instanceof ApiError) {
    const authStatus = err.data?.authStatus;
    const accountEmail =
      typeof err.data?.accountEmail === 'string' && err.data.accountEmail
        ? err.data.accountEmail
        : fallbackEmail;
    if ((authStatus === 'expired' || authStatus === 'revoked') && accountEmail) {
      markGmailAccountAuthError(accountEmail, authStatus, err.message);
    }
  }
  throw err;
}

export async function fetchMailAccountsApi(): Promise<{
  accounts: MailAccountRecord[];
  settings: MailSettingsRecord;
  auditLogs: MailAuditLogRecord[];
}> {
  return apiFetch('/api/v1/admin/email/accounts');
}

export async function updateMailAccountApi(
  accountId: string,
  patch: {
    label?: string;
    isDefault?: boolean;
    departments?: string[];
    inboxSyncEnabled?: boolean;
  }
): Promise<{ account: MailAccountRecord; settings: MailSettingsRecord }> {
  return apiFetch(`/api/v1/admin/email/accounts/${encodeURIComponent(accountId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function fetchMailInboxApi(params?: {
  accountEmail?: string;
  folder?: string;
  q?: string;
}): Promise<{ messages: MailInboxMessage[] }> {
  const qs = new URLSearchParams();
  if (params?.accountEmail) qs.set('accountEmail', params.accountEmail);
  if (params?.folder) qs.set('folder', params.folder);
  if (params?.q) qs.set('q', params.q);
  const queryStr = qs.toString();
  return apiFetch(`/api/v1/admin/email/inbox${queryStr ? `?${queryStr}` : ''}`);
}

export async function syncMailInboxApi(params: {
  accountEmail: string;
  maxResults?: number;
  query?: string;
  labelId?: string;
}): Promise<{
  account: MailAccountRecord;
  syncedCount: number;
  messages: MailInboxMessage[];
}> {
  const token = getGmailAccessTokenForEmail(params.accountEmail) || '';
  try {
    return await apiFetch('/api/v1/admin/email/inbox/sync', {
      method: 'POST',
      headers: {
        'X-Gmail-Access-Token': token,
      },
      body: JSON.stringify(params),
    });
  } catch (err) {
    return handleMailApiSessionError(err, params.accountEmail);
  }
}

export async function fetchMailMessageDetailApi(
  messageId: string,
  accountEmail: string
): Promise<{ message: MailInboxDetail }> {
  const token = getGmailAccessTokenForEmail(accountEmail) || '';
  const qs = new URLSearchParams({ accountEmail });
  try {
    return await apiFetch(`/api/v1/admin/email/inbox/${encodeURIComponent(messageId)}?${qs.toString()}`, {
      headers: {
        'X-Gmail-Access-Token': token,
      },
    });
  } catch (err) {
    return handleMailApiSessionError(err, accountEmail);
  }
}

export async function downloadMailAttachmentApi(params: {
  messageId: string;
  attachmentId: string;
  accountEmail: string;
  filename: string;
  mimeType: string;
}): Promise<void> {
  const user = auth.currentUser;
  const idToken = user ? await user.getIdToken() : '';
  const gmailToken = getGmailAccessTokenForEmail(params.accountEmail) || '';
  const qs = new URLSearchParams({
    accountEmail: params.accountEmail,
    filename: params.filename,
    mimeType: params.mimeType,
  });
  const res = await fetch(
    `/api/v1/admin/email/inbox/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}?${qs.toString()}`,
    {
      headers: {
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        'X-Gmail-Access-Token': gmailToken,
      },
    }
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: string;
      authStatus?: 'expired' | 'revoked';
      accountEmail?: string;
    };
    const msg = errBody.error || `Failed to download attachment (${res.status}).`;
    if ((errBody.authStatus === 'expired' || errBody.authStatus === 'revoked') && (errBody.accountEmail || params.accountEmail)) {
      markGmailAccountAuthError(errBody.accountEmail || params.accountEmail, errBody.authStatus, msg);
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = params.filename || 'attachment';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function replyMailMessageApi(
  messageId: string,
  payload: {
    accountEmail: string;
    toEmail: string;
    ccEmails?: string[];
    subject: string;
    bodyText: string;
    bodyHtml?: string;
  }
): Promise<{ sent: boolean; provider: string; detail: string; messageId?: string; threadId?: string }> {
  const token = getGmailAccessTokenForEmail(payload.accountEmail) || '';
  try {
    return await apiFetch(`/api/v1/admin/email/inbox/${encodeURIComponent(messageId)}/reply`, {
      method: 'POST',
      headers: {
        'X-Gmail-Access-Token': token,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return handleMailApiSessionError(err, payload.accountEmail);
  }
}

export async function forwardMailMessageApi(
  messageId: string,
  payload: {
    accountEmail: string;
    toEmail: string;
    ccEmails?: string[];
    subject: string;
    bodyText: string;
    bodyHtml?: string;
  }
): Promise<{ sent: boolean; provider: string; detail: string; messageId?: string; threadId?: string }> {
  const token = getGmailAccessTokenForEmail(payload.accountEmail) || '';
  try {
    return await apiFetch(`/api/v1/admin/email/inbox/${encodeURIComponent(messageId)}/forward`, {
      method: 'POST',
      headers: {
        'X-Gmail-Access-Token': token,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return handleMailApiSessionError(err, payload.accountEmail);
  }
}

export async function updateMailLabelsApi(
  messageId: string,
  payload: {
    accountEmail: string;
    addLabelIds?: string[];
    removeLabelIds?: string[];
    moveToTrash?: boolean;
  }
): Promise<{ message: MailInboxMessage }> {
  const token = getGmailAccessTokenForEmail(payload.accountEmail) || '';
  try {
    return await apiFetch(`/api/v1/admin/email/inbox/${encodeURIComponent(messageId)}/labels`, {
      method: 'PATCH',
      headers: {
        'X-Gmail-Access-Token': token,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return handleMailApiSessionError(err, payload.accountEmail);
  }
}

export async function submitReviewClarificationResponse(message: string): Promise<{
  success: boolean;
  canonicalStatus: CanonicalAccountReviewStatus;
  user?: UserAccount | null;
  client?: ClientAccount | null;
}> {
  return apiFetch('/api/v1/auth/submit-review-response', {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

export interface AccountReviewQueueResponse {
  users: UserAccount[];
  clients: ClientAccount[];
  decisions: AccountReviewDecisionRecord[];
}

export async function fetchAccountReviews(): Promise<AccountReviewQueueResponse> {
  return apiFetch<AccountReviewQueueResponse>('/api/v1/admin/account-reviews');
}

export async function fetchAccountReviewHistory(
  uid: string
): Promise<{ decisions: AccountReviewDecisionRecord[] }> {
  return apiFetch<{ decisions: AccountReviewDecisionRecord[] }>(
    `/api/v1/admin/account-reviews/${encodeURIComponent(uid)}/history`
  );
}

export async function submitAccountReviewDecision(
  uid: string,
  action: 'approve' | 'reject' | 'request_info' | 'suspend' | 'reactivate',
  reason?: string
): Promise<{
  success: boolean;
  canonicalStatus: CanonicalAccountReviewStatus;
  previousStatus: CanonicalAccountReviewStatus;
  user?: UserAccount | null;
  client?: ClientAccount | null;
  decision?: AccountReviewDecisionRecord;
}> {
  return apiFetch(`/api/v1/admin/account-reviews/${encodeURIComponent(uid)}/decision`, {
    method: 'POST',
    body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
  });
}

export interface AdminOverviewMetricsResponse {
  metrics: OverviewMetricsSummary;
  recentActivity: import('../types/admin').ActivityLog[];
  recentSecurityEvents: import('../types/admin').SecurityEvent[];
}

export async function fetchAdminOverviewMetrics(): Promise<AdminOverviewMetricsResponse> {
  return apiFetch<AdminOverviewMetricsResponse>('/api/v1/admin/overview');
}

export interface SystemBackupSnapshot {
  exportedAt: string;
  exportedBy: string;
  projectId: string;
  counts: Record<string, number>;
  collections: Record<string, unknown[]>;
}

export async function exportSystemBackupSnapshot(): Promise<SystemBackupSnapshot> {
  return apiFetch<SystemBackupSnapshot>('/api/v1/admin/system-backup/export');
}







