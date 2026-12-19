import crypto from 'node:crypto';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import { triggerAutomaticWorkflowEmail } from './messaging.ts';
import { ensureClientReferralProfile } from './referrals.ts';

export type CanonicalAccountReviewStatus =
  | 'ACTIVE'
  | 'PENDING_APPROVAL'
  | 'PENDING_VERIFICATION'
  | 'PENDING_REVIEW'
  | 'INFO_REQUESTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'RESTRICTED';

export type AccountReviewAction = 'approve' | 'reject' | 'request_info' | 'suspend' | 'reactivate';

export function resolveCanonicalAccountStatus(
  doc?: Record<string, unknown> | null
): CanonicalAccountReviewStatus {
  if (!doc) return 'PENDING_APPROVAL';
  const rawAcctStatus = String(doc.accountStatus || '').trim().toUpperCase();
  const rawStatus = String(doc.status || '').trim().toLowerCase();
  const rawVerif = String(doc.verificationStatus || '').trim().toLowerCase();

  if (rawAcctStatus === 'INFO_REQUESTED') return 'INFO_REQUESTED';
  if (rawAcctStatus === 'RESTRICTED' || rawStatus === 'restricted') return 'RESTRICTED';
  if (
    rawAcctStatus === 'REJECTED' ||
    rawStatus === 'banned' ||
    rawStatus === 'rejected' ||
    (rawStatus !== 'active' && rawVerif === 'rejected')
  ) {
    return 'REJECTED';
  }
  if (rawAcctStatus === 'SUSPENDED' || rawStatus === 'suspended') {
    return 'SUSPENDED';
  }
  if (rawAcctStatus === 'PENDING_VERIFICATION' || rawStatus === 'pending_verification') {
    return 'PENDING_VERIFICATION';
  }
  if (rawAcctStatus === 'PENDING_APPROVAL') return 'PENDING_APPROVAL';
  if (rawAcctStatus === 'PENDING_REVIEW' || rawStatus === 'pending') {
    return 'PENDING_REVIEW';
  }
  if (rawAcctStatus === 'ACTIVE') {
    return rawStatus === 'suspended' || rawStatus === 'restricted' ? 'SUSPENDED' : 'ACTIVE';
  }
  if (rawStatus === 'active' || rawAcctStatus === 'APPROVED') {
    return 'APPROVED';
  }
  return 'PENDING_APPROVAL';
}

export function isApprovedAccountDoc(doc?: Record<string, unknown> | null): boolean {
  if (!doc) return false;
  const rawStatus = String(doc.status || '').trim().toLowerCase();
  if (rawStatus !== 'active') return false;
  const rawAcctStatus = String(doc.accountStatus || '').trim();
  if (!rawAcctStatus) return true; // Legacy active accounts without accountStatus
  const normalized = rawAcctStatus.toUpperCase();
  return normalized === 'ACTIVE' || normalized === 'APPROVED';
}

export async function recordWorkflowAudit(params: {
  idToken: string;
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
  actorId: string;
  actorEmail?: string;
  actorRole: string;
  actorType?: 'human' | 'automation';
  department?: string;
  action: string;
  affectedRecord: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  result: 'success' | 'denied' | 'failed';
  correlationId?: string;
  metadata?: Record<string, unknown>;
}): Promise<string | null> {
  const eventId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  try {
    await firestoreSetDoc(
      'activity_logs',
      eventId,
      {
        eventId,
        category: params.category,
        actorId: params.actorId,
        actorEmail: params.actorEmail || '',
        actorRole: params.actorRole,
        actorType: params.actorType || 'human',
        ...(params.department ? { department: params.department } : {}),
        action: params.action,
        affectedRecord: params.affectedRecord,
        ...(params.previousStatus ? { previousStatus: params.previousStatus } : {}),
        ...(params.newStatus ? { newStatus: params.newStatus } : {}),
        ...(params.reason ? { reason: params.reason.slice(0, 500) } : {}),
        result: params.result,
        correlationId: params.correlationId || crypto.randomUUID(),
        metadata: {
          ...(params.metadata || {}),
          ...(params.previousStatus ? { previousStatus: params.previousStatus } : {}),
          ...(params.newStatus ? { newStatus: params.newStatus } : {}),
          ...(params.reason ? { reason: params.reason.slice(0, 500) } : {}),
          actorType: params.actorType || 'human',
        },
        createdAt: now,
      },
      params.idToken
    );
    return eventId;
  } catch (err) {
    console.error('Workflow audit write failed:', err);
    return null;
  }
}

export async function recordAccountReviewDecision(params: {
  idToken: string;
  targetUid: string;
  targetEmail: string;
  targetName: string;
  targetRole: 'worker' | 'client' | 'hybrid';
  decision:
    | 'registered'
    | 'approved'
    | 'rejected'
    | 'info_requested'
    | 'info_submitted'
    | 'suspended'
    | 'reactivated';
  previousStatus: string;
  newStatus: string;
  reason?: string;
  messageToUser?: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  actorType?: 'human' | 'automation';
}): Promise<Record<string, unknown> | null> {
  const decisionId = `ard_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  try {
    return await firestoreSetDoc(
      'account_review_decisions',
      decisionId,
      {
        decisionId,
        targetUid: params.targetUid,
        targetEmail: params.targetEmail,
        targetName: params.targetName,
        targetRole: params.targetRole,
        decision: params.decision,
        previousStatus: params.previousStatus,
        newStatus: params.newStatus,
        ...(params.reason ? { reason: params.reason.slice(0, 500) } : {}),
        ...(params.messageToUser ? { messageToUser: params.messageToUser.slice(0, 800) } : {}),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail || '',
        actorRole: params.actorRole,
        actorType: params.actorType || 'human',
        createdAt: now,
      },
      params.idToken
    );
  } catch (err) {
    console.error('Account review decision audit write failed:', err);
    return null;
  }
}

export async function executeAccountReviewDecision(params: {
  targetUid: string;
  action: AccountReviewAction;
  reason?: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  actorDepartment?: string;
  idToken: string;
  correlationId?: string;
}): Promise<{
  user: Record<string, unknown> | null;
  client: Record<string, unknown> | null;
  previousStatus: CanonicalAccountReviewStatus;
  newStatus: CanonicalAccountReviewStatus;
  decisionRecord: Record<string, unknown> | null;
}> {
  const { targetUid, action, reason = '', actorUid, actorEmail, actorRole, idToken } = params;
  const trimmedReason = reason.trim();

  if ((action === 'reject' || action === 'request_info' || action === 'suspend') && !trimmedReason) {
    throw new Error(
      action === 'request_info'
        ? 'Please specify the additional information requested from the applicant.'
        : `A clear reason is required to ${action} this account.`
    );
  }

  const [existingUser, existingClient] = await Promise.all([
    firestoreGetDoc('users', targetUid, idToken).catch(() => null),
    firestoreGetDoc('clients', targetUid, idToken).catch(() => null),
  ]);

  if (!existingUser && !existingClient) {
    throw new Error('Target account not found.');
  }

  const primaryDoc = existingUser || existingClient;
  const previousCanonical = resolveCanonicalAccountStatus(primaryDoc);
  const now = new Date().toISOString();

  const rawAcctType = String(
    existingUser?.accountType || existingUser?.role || (existingClient ? 'client' : 'worker')
  ).toLowerCase();
  const targetRole: 'worker' | 'client' | 'hybrid' =
    rawAcctType === 'hybrid' ? 'hybrid' : rawAcctType === 'client' ? 'client' : 'worker';
  const email = String(existingUser?.email || existingClient?.email || '').toLowerCase();
  const fullName = String(
    existingUser?.fullName || existingClient?.name || existingClient?.companyName || 'Member'
  );

  let nextCanonical: CanonicalAccountReviewStatus;
  let nextUserStatus: 'pending' | 'active' | 'suspended';
  let nextClientStatus: 'pending' | 'active' | 'suspended';
  let nextVerif: 'pending' | 'verified' | 'rejected';
  let decisionType:
    | 'approved'
    | 'rejected'
    | 'info_requested'
    | 'suspended'
    | 'reactivated';
  let auditAction: string;

  if (action === 'approve' || action === 'reactivate') {
    nextCanonical = 'APPROVED';
    nextUserStatus = 'active';
    nextClientStatus = 'active';
    nextVerif = existingUser?.emailVerified === false ? 'pending' : 'verified';
    decisionType = action === 'reactivate' || previousCanonical === 'SUSPENDED' ? 'reactivated' : 'approved';
    auditAction = decisionType === 'reactivated' ? 'ACCOUNT_REACTIVATED' : 'ACCOUNT_APPROVED';
  } else if (action === 'request_info') {
    nextCanonical = 'INFO_REQUESTED';
    nextUserStatus = 'pending';
    nextClientStatus = 'pending';
    nextVerif = 'pending';
    decisionType = 'info_requested';
    auditAction = 'ACCOUNT_INFO_REQUESTED';
  } else if (action === 'reject') {
    nextCanonical = 'REJECTED';
    nextUserStatus = 'suspended';
    nextClientStatus = 'suspended';
    nextVerif = 'rejected';
    decisionType = 'rejected';
    auditAction = 'ACCOUNT_REJECTED';
  } else {
    nextCanonical = 'SUSPENDED';
    nextUserStatus = 'suspended';
    nextClientStatus = 'suspended';
    nextVerif =
      String(existingUser?.verificationStatus || existingClient?.verificationStatus || 'verified') === 'rejected'
        ? 'rejected'
        : 'verified';
    decisionType = 'suspended';
    auditAction = 'ACCOUNT_SUSPENDED';
  }

  const userPatch: Record<string, unknown> = {
    status: nextUserStatus,
    accountStatus: nextCanonical,
    verificationStatus: nextVerif,
    reviewedAt: now,
    reviewedByUid: actorUid,
    reviewedByEmail: actorEmail,
    updatedAt: now,
  };
  const clientPatch: Record<string, unknown> = {
    status: nextClientStatus,
    accountStatus: nextCanonical,
    verificationStatus: nextVerif,
    reviewedAt: now,
    reviewedByUid: actorUid,
    reviewedByEmail: actorEmail,
    updatedAt: now,
  };

  if (action === 'approve' || action === 'reactivate') {
    userPatch.approvedAt = now;
    userPatch.approvedByUid = actorUid;
    clientPatch.approvedAt = now;
    clientPatch.approvedByUid = actorUid;
    if (trimmedReason) {
      userPatch.reviewReason = trimmedReason;
      clientPatch.reviewReason = trimmedReason;
    }
  } else if (action === 'request_info') {
    userPatch.infoRequestMessage = trimmedReason;
    userPatch.reviewReason = trimmedReason;
    clientPatch.infoRequestMessage = trimmedReason;
    clientPatch.reviewReason = trimmedReason;
  } else if (action === 'reject') {
    userPatch.rejectionReason = trimmedReason;
    userPatch.reviewReason = trimmedReason;
    clientPatch.rejectionReason = trimmedReason;
    clientPatch.reviewReason = trimmedReason;
  } else {
    userPatch.reviewReason = trimmedReason;
    clientPatch.reviewReason = trimmedReason;
  }

  let updatedUser: Record<string, unknown> | null = existingUser;
  let updatedClient: Record<string, unknown> | null = existingClient;

  if (existingUser) {
    updatedUser = await firestorePatchFields('users', targetUid, userPatch, idToken);
  }
  if (existingClient) {
    updatedClient = await firestorePatchFields('clients', targetUid, clientPatch, idToken);
  }

  // Ensure client referral profile once approved so approved clients have active referral code
  if (
    (action === 'approve' || action === 'reactivate') &&
    (targetRole === 'client' || targetRole === 'hybrid')
  ) {
    await ensureClientReferralProfile({
      uid: targetUid,
      fullName,
      idToken,
    }).catch(() => null);
  }

  const decisionRecord = await recordAccountReviewDecision({
    idToken,
    targetUid,
    targetEmail: email,
    targetName: fullName,
    targetRole,
    decision: decisionType,
    previousStatus: previousCanonical,
    newStatus: nextCanonical,
    reason: trimmedReason || undefined,
    messageToUser: action === 'request_info' ? trimmedReason : undefined,
    actorUid,
    actorEmail,
    actorRole,
    actorType: 'human',
  });

  await recordWorkflowAudit({
    idToken,
    category: targetRole === 'client' ? 'client' : 'admin',
    actorId: actorUid,
    actorEmail,
    actorRole,
    actorType: 'human',
    department: params.actorDepartment || 'user_management',
    action: auditAction,
    affectedRecord: existingUser ? `users/${targetUid}` : `clients/${targetUid}`,
    previousStatus: previousCanonical,
    newStatus: nextCanonical,
    reason: trimmedReason || undefined,
    result: 'success',
    correlationId: params.correlationId,
    metadata: {
      targetUid,
      targetEmail: email,
      targetRole,
      hasClientRecord: Boolean(existingClient),
    },
  });

  // Notify user in-app
  const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const notifTitle =
    decisionType === 'approved'
      ? 'Account Approved'
      : decisionType === 'reactivated'
        ? 'Account Reactivated'
        : decisionType === 'info_requested'
          ? 'Additional Information Requested'
          : decisionType === 'rejected'
            ? 'Registration Application Update'
            : 'Account Suspended';
  const notifMessage =
    decisionType === 'approved' || decisionType === 'reactivated'
      ? `Your SWAS TASKS account (${targetRole}) has been approved. Full workspace access is now enabled.`
      : decisionType === 'info_requested'
        ? `Administrator requested clarification: ${trimmedReason}`
        : `Account status updated to ${nextCanonical}. Reason: ${trimmedReason}`;

  await firestoreSetDoc(
    'notifications',
    notifId,
    {
      notificationId: notifId,
      recipientUid: targetUid,
      department: targetRole === 'client' ? 'client_management' : 'user_management',
      type: targetRole === 'client' ? 'client_registration' : 'user_registration',
      title: notifTitle,
      message: notifMessage.slice(0, 580),
      read: false,
      createdAt: now,
    },
    idToken
  ).catch(() => undefined);

  // Send transactional SWAS MAIL notification
  if (email.includes('@')) {
    const portalPath = targetRole === 'client' ? '/client/dashboard' : '/worker/dashboard';
    const eventType =
      decisionType === 'approved'
        ? 'account_approved'
        : decisionType === 'reactivated'
          ? 'account_reactivated'
          : decisionType === 'info_requested'
            ? 'account_info_requested'
            : decisionType === 'rejected'
              ? 'account_rejected'
              : 'account_suspended';
    const ctaUrl =
      decisionType === 'rejected' || decisionType === 'suspended'
        ? `${OFFICIAL_PLATFORM_URL}/support-portal`
        : `${OFFICIAL_PLATFORM_URL}${decisionType === 'info_requested' ? '/login' : portalPath}`;

    void triggerAutomaticWorkflowEmail({
      toEmail: email,
      recipientName: fullName,
      recipientUid: targetUid,
      recipientType: targetRole === 'client' ? 'client' : 'worker',
      department: targetRole === 'client' ? 'client_management' : 'user_management',
      eventType,
      subject:
        decisionType === 'approved'
          ? 'SWAS TASKS – Your Account Has Been Approved'
          : decisionType === 'reactivated'
            ? 'SWAS TASKS – Account Reactivated'
            : decisionType === 'info_requested'
              ? 'SWAS TASKS – Additional Information Requested'
              : decisionType === 'rejected'
                ? 'SWAS TASKS – Account Registration Not Approved'
                : 'SWAS TASKS – Account Suspended',
      title: notifTitle,
      greeting: `Hello ${fullName},`,
      bodyText: notifMessage,
      ctaLabel:
        decisionType === 'rejected' || decisionType === 'suspended'
          ? 'Contact Support'
          : decisionType === 'info_requested'
            ? 'Submit Clarification'
            : 'Open Workspace',
      ctaUrl,
      vars: {
        DISPLAY_NAME: fullName,
        EMAIL: email,
        INVITATION_ROLE: targetRole,
        REJECTION_REASON: trimmedReason || 'Administrative review complete.',
        LINK: ctaUrl,
      },
      sourceRecord: `users/${targetUid}`,
      idempotencyKey: `acct_review_${targetUid}_${action}_${now.slice(0, 16)}`,
      triggeredByUid: actorUid,
      triggeredByEmail: actorEmail,
      idToken,
    }).catch(() => undefined);
  }

  return {
    user: updatedUser,
    client: updatedClient,
    previousStatus: previousCanonical,
    newStatus: nextCanonical,
    decisionRecord,
  };
}

export async function listActiveReviewAdmins(idToken: string): Promise<Array<Record<string, unknown>>> {
  const admins = await firestoreListCollection('admin_users', idToken, 200).catch(() => []);
  return admins.filter((a) => {
    if (String(a.status || '') !== 'active') return false;
    if (String(a.role || '') === 'SUPER_ADMIN') return true;
    const depts = Array.isArray(a.departments) ? (a.departments as string[]) : [];
    return depts.includes('user_management') || depts.includes('client_management');
  });
}

export async function getAccountReviewDecisions(
  idToken: string,
  targetUid?: string
): Promise<Array<Record<string, unknown>>> {
  const rows = targetUid
    ? await firestoreQueryByField('account_review_decisions', 'targetUid', 'EQUAL', targetUid, idToken, 100).catch(
        () => []
      )
    : await firestoreListCollection('account_review_decisions', idToken, 200).catch(() => []);
  return [...rows].sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}

const SENSITIVE_KEY_PATTERN =
  /(tokenHash|codeHash|keyHash|secretHint|accessToken|refreshToken|idToken|password|oauthSecret|appPassword)/i;

function sanitizeRecordForBackup(record: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      cleaned[key] = '[REDACTED]';
      continue;
    }
    if (Array.isArray(val)) {
      cleaned[key] = val.map((item) =>
        item && typeof item === 'object' ? sanitizeRecordForBackup(item as Record<string, unknown>) : item
      );
    } else if (val && typeof val === 'object') {
      cleaned[key] = sanitizeRecordForBackup(val as Record<string, unknown>);
    } else {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

export async function buildSystemBackupSnapshot(
  idToken: string,
  exportedByEmail: string
): Promise<Record<string, unknown>> {
  const collectionNames = [
    'users',
    'clients',
    'admin_users',
    'tasks',
    'bids',
    'task_proposals',
    'assignments',
    'work_submissions',
    'task_documents',
    'wallets',
    'transactions',
    'withdrawals',
    'client_withdrawal_requests',
    'job_funding_records',
    'financial_ledger',
    'account_review_decisions',
    'activity_logs',
    'platform_settings',
    'support_settings',
    'support_tickets',
    'referrals',
    'referral_transactions',
  ];

  const entries = await Promise.all(
    collectionNames.map(async (name) => {
      const docs = await firestoreListCollection(name, idToken, 500).catch(() => []);
      return [name, docs.map(sanitizeRecordForBackup)] as const;
    })
  );

  const collections: Record<string, Record<string, unknown>[]> = {};
  const counts: Record<string, number> = {};
  for (const [name, docs] of entries) {
    collections[name] = docs;
    counts[name] = docs.length;
  }

  return {
    backupFormat: 'swas-tasks-firestore-snapshot-v1',
    exportedAt: new Date().toISOString(),
    exportedBy: exportedByEmail,
    projectId: 'distributed-boulder-n4dh4',
    counts,
    collections,
  };
}
