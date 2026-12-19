import crypto from 'node:crypto';
import {
  OFFICIAL_PLATFORM_URL,
  buildAssignmentWorkspaceUrl,
  buildDocumentUrl,
  buildProposalUrl,
  buildPublicTaskUrl,
} from '../../src/config/platformIdentity.ts';
import { firebaseConfig } from '../config.ts';
import {
  type AtomicWriteOperation,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreGetDocWithMeta,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  getCachedAdminIdToken,
  triggerAutomaticWorkflowEmail,
} from './messaging.ts';
import { OFFICIAL_PLATFORM_EMAIL } from '../../src/config/platformIdentity.ts';
import {
  ensureEntityUniversalLink,
  resolveEntityTargetAndCanonicalUrl,
} from './universalLinks.ts';

export const CANONICAL_TASK_STATUSES = [
  'draft',
  'published',
  'open_for_proposals',
  'paused',
  'closed_for_applications',
  'under_proposal_review',
  'shortlisted',
  'assigned',
  'in_progress',
  'submitted_for_review',
  'under_review',
  'under_admin_review',
  'corrections_requested',
  'resubmitted',
  'approved',
  'completed',
  'cancelled',
  'disputed',
] as const;

export type CanonicalTaskStatus = (typeof CANONICAL_TASK_STATUSES)[number];

export const ALL_TASK_STATUSES = [
  ...CANONICAL_TASK_STATUSES,
  'pending',
  'active',
  'rejected',
  'reported',
  'removed',
] as const;

export const OPEN_MARKETPLACE_TASK_STATUSES = new Set<string>([
  'published',
  'open_for_proposals',
  'under_proposal_review',
  'shortlisted',
]);

export const PUBLIC_LISTABLE_TASK_STATUSES = new Set<string>([
  'published',
  'open_for_proposals',
]);

export class MarketplaceConflictError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'MarketplaceConflictError';
  }
}

export function isTaskDeadlineExpired(deadline: unknown, nowMs = Date.now()): boolean {
  if (typeof deadline !== 'string' || !deadline.trim()) return false;
  const trimmed = deadline.trim();
  const parsedMs = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T23:59:59.999Z`)
    : Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return false;
  return parsedMs < nowMs;
}

export function isTaskOpenForApplications(
  taskDoc: Record<string, unknown>,
  nowMs = Date.now()
): boolean {
  const statusStr = String(taskDoc.status || '').toLowerCase();
  if (!OPEN_MARKETPLACE_TASK_STATUSES.has(statusStr)) return false;
  if (taskDoc.applicationsPaused === true || taskDoc.applicationsClosed === true) return false;
  if (isTaskDeadlineExpired(taskDoc.deadline, nowMs)) return false;
  return true;
}

export function isTaskPubliclyListable(
  taskDoc: Record<string, unknown>,
  nowMs = Date.now()
): boolean {
  const statusStr = String(taskDoc.status || '').toLowerCase();
  if (!PUBLIC_LISTABLE_TASK_STATUSES.has(statusStr)) return false;
  if (taskDoc.applicationsPaused === true || taskDoc.applicationsClosed === true) return false;
  if (isTaskDeadlineExpired(taskDoc.deadline, nowMs)) return false;
  return true;
}

const VALID_TASK_TRANSITIONS: Record<string, Set<string>> = {
  draft: new Set(['pending', 'published', 'open_for_proposals', 'cancelled']),
  pending: new Set(['published', 'open_for_proposals', 'rejected', 'cancelled']),
  published: new Set([
    'open_for_proposals',
    'paused',
    'closed_for_applications',
    'under_proposal_review',
    'shortlisted',
    'assigned',
    'active',
    'cancelled',
  ]),
  open_for_proposals: new Set([
    'paused',
    'closed_for_applications',
    'under_proposal_review',
    'shortlisted',
    'assigned',
    'active',
    'cancelled',
  ]),
  paused: new Set(['published', 'open_for_proposals', 'closed_for_applications', 'cancelled']),
  closed_for_applications: new Set(['published', 'open_for_proposals', 'assigned', 'cancelled']),
  under_proposal_review: new Set(['published', 'open_for_proposals', 'paused', 'closed_for_applications', 'shortlisted', 'assigned', 'cancelled']),
  shortlisted: new Set(['assigned', 'paused', 'closed_for_applications', 'cancelled']),
  assigned: new Set(['in_progress', 'submitted_for_review', 'disputed', 'cancelled']),
  active: new Set(['in_progress', 'submitted_for_review', 'under_admin_review', 'corrections_requested', 'approved', 'completed', 'disputed', 'cancelled']),
  in_progress: new Set(['submitted_for_review', 'disputed', 'cancelled']),
  submitted_for_review: new Set(['under_review', 'under_admin_review', 'corrections_requested', 'approved', 'completed', 'disputed']),
  under_review: new Set(['under_admin_review', 'corrections_requested', 'approved', 'completed', 'disputed']),
  under_admin_review: new Set(['corrections_requested', 'approved', 'completed', 'disputed']),
  corrections_requested: new Set(['resubmitted', 'submitted_for_review', 'disputed', 'cancelled']),
  resubmitted: new Set(['under_review', 'under_admin_review', 'corrections_requested', 'approved', 'completed', 'disputed']),
  approved: new Set(['completed', 'disputed']),
  completed: new Set(['completed']),
  cancelled: new Set([]),
  disputed: new Set(['in_progress', 'completed', 'cancelled']),
};

export function isValidTaskStatusTransition(fromStatus: string, toStatus: string): boolean {
  const from = fromStatus.trim().toLowerCase();
  const to = toStatus.trim().toLowerCase();
  if (!from || from === to) return true;
  const allowed = VALID_TASK_TRANSITIONS[from];
  return allowed ? allowed.has(to) : true;
}

export const PAYMENT_ARRANGEMENTS = [
  'advance_before_work',
  'post_approval',
  'advance_and_balance',
] as const;

export function computeMarketplacePaymentTerms(
  totalKes: number,
  arrangement: (typeof PAYMENT_ARRANGEMENTS)[number],
  requestedAdvanceKes?: number
): { advanceAmountKes: number; remainingBalanceKes: number } {
  const safeTotal = Math.max(0, Math.round(totalKes));
  if (arrangement === 'post_approval') {
    return { advanceAmountKes: 0, remainingBalanceKes: safeTotal };
  }
  if (arrangement === 'advance_before_work') {
    const adv =
      requestedAdvanceKes !== undefined && Number.isFinite(requestedAdvanceKes)
        ? Math.min(safeTotal, Math.max(0, Math.round(requestedAdvanceKes)))
        : safeTotal;
    return { advanceAmountKes: adv, remainingBalanceKes: Math.max(0, safeTotal - adv) };
  }
  const defaultAdv = Math.round(safeTotal * 0.4);
  const adv =
    requestedAdvanceKes !== undefined && Number.isFinite(requestedAdvanceKes)
      ? Math.min(safeTotal, Math.max(0, Math.round(requestedAdvanceKes)))
      : defaultAdv;
  return { advanceAmountKes: adv, remainingBalanceKes: Math.max(0, safeTotal - adv) };
}

export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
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

export const DEFAULT_MAX_DOCUMENT_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

const ALLOWED_EXTENSION_MIME_PREFIXES: Record<string, string[]> = {
  pdf: ['application/pdf'],
  doc: ['application/msword', 'application/octet-stream'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ],
  xls: ['application/vnd.ms-excel', 'application/octet-stream'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ],
  ppt: ['application/vnd.ms-powerpoint', 'application/octet-stream'],
  pptx: [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
  ],
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  txt: ['text/plain'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  webp: ['image/webp'],
  zip: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
};

export function sanitizeDocumentFileName(rawName: string): {
  safeName: string;
  extension: string;
} {
  const base = rawName.split(/[\\/]/).pop() || 'document';
  const cleaned = base
    .replace(/[\r\n\0<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const dotIdx = cleaned.lastIndexOf('.');
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx + 1).toLowerCase() : '';
  return { safeName: cleaned || 'document', extension: ext };
}

export function validateMagicHeaderHex(extension: string, headerHex?: string): boolean {
  if (!headerHex) return true;
  const normalized = headerHex.trim().toLowerCase();
  if (!/^[0-9a-f]{4,32}$/.test(normalized)) return false;

  if (extension === 'pdf') return normalized.startsWith('25504446'); // %PDF
  if (extension === 'png') return normalized.startsWith('89504e47'); // .PNG
  if (extension === 'jpg' || extension === 'jpeg') return normalized.startsWith('ffd8ff');
  if (extension === 'webp') return normalized.startsWith('52494646'); // RIFF
  if (extension === 'zip' || extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    return normalized.startsWith('504b0304') || normalized.startsWith('504b0506');
  }
  if (extension === 'doc' || extension === 'xls' || extension === 'ppt') {
    return normalized.startsWith('d0cf11e0') || normalized.startsWith('504b0304');
  }
  if (extension === 'txt' || extension === 'csv') {
    // Reject obvious binary executables (MZ, ELF)
    return !normalized.startsWith('4d5a') && !normalized.startsWith('7f454c46');
  }
  return true;
}

export function isTrustedFirebaseStorageUrl(rawUrl: string): boolean {
  if (!rawUrl || !/^https:\/\//i.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const bucket = (firebaseConfig.storageBucket || '').toLowerCase();
    if (host === 'firebasestorage.googleapis.com') {
      return (
        !bucket ||
        parsed.pathname.toLowerCase().includes(`/b/${bucket}/`) ||
        parsed.pathname.toLowerCase().includes('/b/distributed-boulder-n4dh4')
      );
    }
    if (host === 'storage.googleapis.com') {
      return !bucket || parsed.pathname.toLowerCase().startsWith(`/${bucket}/`);
    }
    return false;
  } catch {
    return false;
  }
}

export async function getConfiguredMaxDocSizeBytes(idToken?: string): Promise<number> {
  try {
    const settings = await firestoreGetDoc('platform_settings', 'public', idToken).catch(() => null);
    const mb = Number(settings?.maxDocumentSizeMb || 15);
    if (Number.isFinite(mb) && mb >= 1 && mb <= 100) {
      return Math.round(mb * 1024 * 1024);
    }
  } catch {
    // ignore
  }
  return DEFAULT_MAX_DOCUMENT_SIZE_BYTES;
}

export function validateMimeForExtension(extension: string, mimeType: string): boolean {
  const allowedMimes = ALLOWED_EXTENSION_MIME_PREFIXES[extension];
  if (!allowedMimes) return false;
  const cleanMime = mimeType.toLowerCase().split(';')[0].trim();
  if (!cleanMime) return true;
  return allowedMimes.includes(cleanMime);
}

export function sanitizeReferenceAttachmentMeta(raw: unknown): Array<{
  docId: string;
  fileName: string;
  extension: string;
  sizeBytes: number;
  mimeType: string;
  category: string;
}> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .slice(0, 20)
    .map((item) => ({
      docId: String(item.docId || item.id || ''),
      fileName: String(item.fileName || item.name || 'Attachment'),
      extension: String(item.extension || ''),
      sizeBytes: Math.max(0, Number(item.sizeBytes || 0)),
      mimeType: String(item.mimeType || 'application/octet-stream'),
      category: String(item.category || 'task_reference'),
    }))
    .filter((item) => Boolean(item.docId && item.fileName));
}

export function sanitizePublicTaskRecord(
  t: Record<string, unknown>,
  extra?: { proposalCount?: number; shortUrl?: string }
) {
  const taskId = String(t.taskId || t.id || '');
  const statusStr = String(t.status || 'published').toLowerCase();
  const normalizedStatus = PUBLIC_LISTABLE_TASK_STATUSES.has(statusStr) ? statusStr : 'published';
  const quals = Array.isArray(t.requiredQualifications)
    ? (t.requiredQualifications as unknown[]).map((q) => String(q)).filter(Boolean)
    : typeof t.requiredQualifications === 'string' && t.requiredQualifications.trim()
    ? t.requiredQualifications.trim()
    : undefined;

  return {
    taskId,
    title: String(t.title || ''),
    description: String(t.description || ''),
    category: String(t.category || ''),
    skills: Array.isArray(t.skills) ? (t.skills as string[]) : [],
    budgetKes: Number(t.budgetKes || 0),
    status: normalizedStatus,
    deadline: typeof t.deadline === 'string' ? t.deadline : undefined,
    expectedCompletionPeriod:
      typeof t.expectedCompletionPeriod === 'string' && t.expectedCompletionPeriod.trim()
        ? t.expectedCompletionPeriod.trim()
        : undefined,
    ...(quals ? { requiredQualifications: quals } : {}),
    applicationsPaused: t.applicationsPaused === true,
    applicationsClosed: t.applicationsClosed === true,
    paymentArrangement:
      typeof t.paymentArrangement === 'string' && t.paymentArrangement.trim()
        ? t.paymentArrangement.trim()
        : 'post_approval',
    expectedDeliveryFormat:
      typeof t.expectedDeliveryFormat === 'string' && t.expectedDeliveryFormat.trim()
        ? t.expectedDeliveryFormat.trim()
        : undefined,
    additionalInstructions:
      typeof t.additionalInstructions === 'string' && t.additionalInstructions.trim()
        ? t.additionalInstructions.trim()
        : undefined,
    referenceAttachments: sanitizeReferenceAttachmentMeta(t.referenceAttachments),
    proposalCount:
      typeof extra?.proposalCount === 'number'
        ? extra.proposalCount
        : Math.max(0, Number(t.proposalCount || 0)),
    universalUrl: buildPublicTaskUrl(taskId),
    ...(extra?.shortUrl ? { shortUrl: extra.shortUrl } : {}),
    clientId: typeof t.clientId === 'string' ? t.clientId : undefined,
    clientName:
      typeof t.clientName === 'string' && t.clientName.trim()
        ? t.clientName
        : 'Verified Client',
    publishedAt: typeof t.publishedAt === 'string' && t.publishedAt ? t.publishedAt : undefined,
    createdAt: String(t.createdAt || ''),
    updatedAt: String(t.updatedAt || ''),
  };
}

export async function logTaskActivity(params: {
  taskId: string;
  assignmentId?: string;
  proposalId?: string;
  documentId?: string;
  actorUid: string;
  actorEmail: string;
  actorRole: 'client' | 'worker' | 'super_admin' | 'staff' | 'system';
  action: string;
  summary: string;
  metadata?: Record<string, unknown>;
  idToken?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const logId = `tact_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const token = params.idToken || getCachedAdminIdToken();
  if (!token) return;

  await firestoreSetDoc(
    'task_activity_logs',
    logId,
    {
      logId,
      taskId: params.taskId,
      ...(params.assignmentId ? { assignmentId: params.assignmentId } : {}),
      ...(params.proposalId ? { proposalId: params.proposalId } : {}),
      ...(params.documentId ? { documentId: params.documentId } : {}),
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.action.slice(0, 80),
      summary: params.summary.slice(0, 500),
      metadata: params.metadata || {},
      createdAt: now,
    },
    token
  ).catch(() => undefined);

  const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await firestoreSetDoc(
    'activity_logs',
    evtId,
    {
      eventId: evtId,
      category:
        params.actorRole === 'client'
          ? 'client'
          : params.actorRole === 'worker'
          ? 'worker'
          : 'admin',
      actorId: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.action.slice(0, 80),
      affectedRecord: params.assignmentId
        ? `assignments/${params.assignmentId}`
        : `tasks/${params.taskId}`,
      result: 'success',
      metadata: {
        taskId: params.taskId,
        ...(params.assignmentId ? { assignmentId: params.assignmentId } : {}),
        ...(params.proposalId ? { proposalId: params.proposalId } : {}),
        ...(params.metadata || {}),
      },
      createdAt: now,
    },
    token
  ).catch(() => undefined);
}

export async function pushTaskNotification(params: {
  recipientUid?: string;
  department?: string;
  taskId: string;
  assignmentId?: string;
  proposalId?: string;
  eventType: string;
  title: string;
  message: string;
  actionUrl?: string;
  legacyType?: 'new_task' | 'bid_update' | 'assignment_update' | 'dispute';
  idToken?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const token = params.idToken || getCachedAdminIdToken();
  if (!token) return;

  const tNotifId = `tntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await firestoreSetDoc(
    'task_notifications',
    tNotifId,
    {
      notificationId: tNotifId,
      ...(params.recipientUid ? { recipientUid: params.recipientUid } : {}),
      ...(params.department ? { department: params.department } : {}),
      taskId: params.taskId,
      ...(params.assignmentId ? { assignmentId: params.assignmentId } : {}),
      ...(params.proposalId ? { proposalId: params.proposalId } : {}),
      eventType: params.eventType.slice(0, 64),
      title: params.title.slice(0, 140),
      message: params.message.slice(0, 500),
      ...(params.actionUrl ? { actionUrl: params.actionUrl.slice(0, 320) } : {}),
      read: false,
      createdAt: now,
    },
    token
  ).catch(() => undefined);

  const legacyId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await firestoreSetDoc(
    'notifications',
    legacyId,
    {
      notificationId: legacyId,
      ...(params.recipientUid ? { recipientUid: params.recipientUid } : {}),
      ...(params.department ? { department: params.department } : {}),
      type: params.legacyType || 'assignment_update',
      title: params.title.slice(0, 120),
      message: params.message.slice(0, 480),
      read: false,
      createdAt: now,
    },
    token
  ).catch(() => undefined);
}

export async function lookupUserEmailAndName(
  uid: string,
  idToken?: string
): Promise<{ email?: string; name: string }> {
  const token = idToken || getCachedAdminIdToken();
  if (!uid || uid === 'platform_swas' || uid === 'platform_admin') {
    return { email: undefined, name: 'SWAS TASKS' };
  }
  const userDoc =
    (await firestoreGetDoc('users', uid, token).catch(() => null)) ||
    (await firestoreGetDoc('clients', uid, token).catch(() => null));
  if (!userDoc) return { name: 'SWAS Member' };
  return {
    email: typeof userDoc.email === 'string' ? userDoc.email : undefined,
    name: String(
      userDoc.fullName || userDoc.name || userDoc.companyName || 'SWAS Member'
    ),
  };
}

export async function notifyTaskPublishedWorkflow(params: {
  task: Record<string, unknown>;
  clientUid: string;
  clientEmail: string;
  clientName: string;
  idToken: string;
}): Promise<void> {
  const taskId = String(params.task.taskId || '');
  const taskTitle = String(params.task.title || 'New Task');
  const budgetKes = Number(params.task.budgetKes || 0);
  const deadline = String(params.task.deadline || 'As scheduled');
  const link = await ensureEntityUniversalLink({
    entityType: 'task',
    entityId: taskId,
    title: taskTitle,
    accessScope: 'public',
    createdByUid: params.clientUid,
    idToken: params.idToken,
  }).catch(() => null);
  const taskUrl = link?.canonicalUrl || buildPublicTaskUrl(taskId);

  await pushTaskNotification({
    recipientUid: params.clientUid,
    department: 'task_monitoring',
    taskId,
    eventType: 'task_published',
    title: 'Task Published Live',
    message: `"${taskTitle}" (KES ${budgetKes.toLocaleString()}) is live on SWAS TASKS.`,
    actionUrl: taskUrl,
    legacyType: 'new_task',
    idToken: params.idToken,
  });

  await triggerAutomaticWorkflowEmail({
    toEmail: params.clientEmail,
    recipientName: params.clientName,
    recipientUid: params.clientUid,
    recipientType: 'client',
    department: 'task_monitoring',
    eventType: 'task_published',
    subject: `SWAS TASKS – Task Published Live: ${taskTitle}`,
    title: 'Task Published Live',
    greeting: `Hello ${params.clientName},`,
    bodyText: `Your task "${taskTitle}" (ID: ${taskId}) with a budget of KES ${budgetKes.toLocaleString()} is now published and open for specialist proposals.`,
    ctaLabel: 'View Live Task →',
    ctaUrl: taskUrl,
    vars: {
      DISPLAY_NAME: params.clientName,
      CLIENT_NAME: params.clientName,
      TASK_TITLE: taskTitle,
      TASK_ID: taskId,
      AMOUNT: budgetKes.toLocaleString(),
      CURRENCY: 'KES',
      SUBMISSION_DEADLINE: deadline,
      LINK: taskUrl,
    },
    sourceRecord: `tasks/${taskId}`,
    idempotencyKey: `task_pub_${taskId}_${params.task.updatedAt || ''}`,
    triggeredByUid: params.clientUid,
    triggeredByEmail: params.clientEmail,
    idToken: params.idToken,
  }).catch(() => undefined);

  // Dispatch optional task_created_recommendation alerts to opted-in active workers (bounded batch)
  const taskSkills = Array.isArray(params.task.skills)
    ? params.task.skills.map((s) => String(s).toLowerCase()).filter(Boolean)
    : [];
  const taskCat = String(params.task.category || '').toLowerCase();
  const users = await firestoreListCollection('users', params.idToken, 150).catch(() => []);
  const matchingWorkers = users
    .filter((u) => {
      if (u.status !== 'active' || typeof u.email !== 'string' || !u.email.includes('@')) return false;
      const uid = String(u.uid || u.id || '');
      if (!uid || uid === params.clientUid) return false;
      const acct = String(u.accountType || '');
      if (acct !== 'worker' && acct !== 'hybrid') return false;
      if (taskSkills.length === 0) return true;
      const wSkills = Array.isArray(u.skills) ? u.skills.map((s) => String(s).toLowerCase()) : [];
      const wSpec = String(u.specialization || u.professionalTitle || '').toLowerCase();
      return (
        wSkills.some((ws) => taskSkills.some((ts) => ws.includes(ts) || ts.includes(ws))) ||
        (taskCat && wSpec.includes(taskCat)) ||
        wSkills.length === 0
      );
    })
    .slice(0, 35);

  for (const w of matchingWorkers) {
    const wUid = String(w.uid || w.id || '');
    const wEmail = String(w.email).trim().toLowerCase();
    const wName = String(w.fullName || 'Specialist');
    void triggerAutomaticWorkflowEmail({
      toEmail: wEmail,
      recipientName: wName,
      recipientUid: wUid,
      recipientType: 'worker',
      department: 'task_monitoring',
      eventType: 'task_created_recommendation',
      subject: `SWAS TASKS – New Matching Job: ${taskTitle} (KES ${budgetKes.toLocaleString()})`,
      title: 'New Matching Job Published',
      greeting: `Hello ${wName},`,
      bodyText: `A new task "${taskTitle}" (ID: ${taskId}, Budget: KES ${budgetKes.toLocaleString()}) matching your profile is open for proposals. Submission deadline: ${deadline}.`,
      ctaLabel: 'View Job & Apply →',
      ctaUrl: taskUrl,
      vars: {
        DISPLAY_NAME: wName,
        WORKER_NAME: wName,
        TASK_TITLE: taskTitle,
        TASK_ID: taskId,
        AMOUNT: budgetKes.toLocaleString(),
        CURRENCY: 'KES',
        SUBMISSION_DEADLINE: deadline,
        LINK: taskUrl,
      },
      sourceRecord: `tasks/${taskId}`,
      idempotencyKey: `task_rec_${taskId}_${wUid}`,
      triggeredByUid: params.clientUid,
      triggeredByEmail: params.clientEmail,
      idToken: params.idToken,
    }).catch(() => undefined);
  }
}

export async function notifyPortalStateChangedWorkflow(params: {
  task: Record<string, unknown>;
  portalState: 'opened' | 'paused' | 'closed';
  actorUid: string;
  actorEmail: string;
  idToken: string;
}): Promise<void> {
  const taskId = String(params.task.taskId || params.task.id || '');
  if (!taskId) return;
  const taskTitle = String(params.task.title || taskId);
  const taskUrl = buildPublicTaskUrl(taskId);
  const eventType =
    params.portalState === 'opened'
      ? 'application_portal_opened'
      : params.portalState === 'paused'
      ? 'application_portal_paused'
      : 'application_portal_closed';
  const stateLabel =
    params.portalState === 'opened' ? 'OPEN' : params.portalState === 'paused' ? 'PAUSED' : 'CLOSED';
  const timeBucket = String(params.task.updatedAt || new Date().toISOString()).slice(0, 19);

  const clientId = String(params.task.clientId || '');
  if (clientId && clientId !== 'platform_swas' && clientId !== 'platform_admin') {
    const clientInfo = await lookupUserEmailAndName(clientId, params.idToken);
    if (clientInfo.email) {
      void triggerAutomaticWorkflowEmail({
        toEmail: clientInfo.email,
        recipientName: clientInfo.name,
        recipientUid: clientId,
        recipientType: 'client',
        department: 'task_monitoring',
        eventType,
        subject: `SWAS TASKS – Applications ${stateLabel}: ${taskTitle}`,
        title: `Application Portal ${stateLabel}`,
        greeting: `Hello ${clientInfo.name},`,
        bodyText: `The application portal for your task "${taskTitle}" (${taskId}) is now ${stateLabel}.`,
        ctaLabel: 'Manage Task →',
        ctaUrl: taskUrl,
        vars: {
          DISPLAY_NAME: clientInfo.name,
          TASK_TITLE: taskTitle,
          TASK_ID: taskId,
          LINK: taskUrl,
        },
        sourceRecord: `tasks/${taskId}`,
        idempotencyKey: `portal_${taskId}_${params.portalState}_client_${timeBucket}`,
        triggeredByUid: params.actorUid,
        triggeredByEmail: params.actorEmail,
        idToken: params.idToken,
      }).catch(() => undefined);
    }
  }

  // Notify pending / shortlisted applicants if applications are paused, closed, or reopened
  const [proposals, bids] = await Promise.all([
    firestoreQueryByField('task_proposals', 'taskId', 'EQUAL', taskId, params.idToken, 100).catch(() => []),
    firestoreQueryByField('bids', 'taskId', 'EQUAL', taskId, params.idToken, 100).catch(() => []),
  ]);
  const seenUids = new Set<string>();
  for (const p of [...proposals, ...bids]) {
    const wUid = String(p.workerUid || '');
    const st = String(p.status || '').toLowerCase();
    if (!wUid || seenUids.has(wUid) || st === 'withdrawn' || st === 'rejected') continue;
    seenUids.add(wUid);
    const wInfo = await lookupUserEmailAndName(wUid, params.idToken);
    if (!wInfo.email) continue;
    void triggerAutomaticWorkflowEmail({
      toEmail: wInfo.email,
      recipientName: wInfo.name,
      recipientUid: wUid,
      recipientType: 'worker',
      department: 'task_monitoring',
      eventType,
      subject: `SWAS TASKS – Applications ${stateLabel}: ${taskTitle}`,
      title: `Task Application Portal ${stateLabel}`,
      greeting: `Hello ${wInfo.name},`,
      bodyText: `The application portal for "${taskTitle}" (${taskId}), where you submitted a proposal, is now ${stateLabel}.`,
      ctaLabel: 'Open Proposal Status →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/bids`,
      vars: {
        DISPLAY_NAME: wInfo.name,
        WORKER_NAME: wInfo.name,
        TASK_TITLE: taskTitle,
        TASK_ID: taskId,
        LINK: `${OFFICIAL_PLATFORM_URL}/worker/bids`,
      },
      sourceRecord: `tasks/${taskId}`,
      idempotencyKey: `portal_${taskId}_${params.portalState}_${wUid}_${timeBucket}`,
      triggeredByUid: params.actorUid,
      triggeredByEmail: params.actorEmail,
      idToken: params.idToken,
    }).catch(() => undefined);
  }
}

export async function notifyDisputeOpenedWorkflow(params: {
  disputeId: string;
  taskId: string;
  taskTitle: string;
  reason: string;
  clientUid?: string;
  workerUid?: string;
  openedByUid: string;
  openedByEmail: string;
  idToken: string;
}): Promise<void> {
  const uids = Array.from(
    new Set([params.clientUid || '', params.workerUid || ''].filter((u) => u && u !== 'platform_swas' && u !== 'platform_admin'))
  );
  for (const uid of uids) {
    const info = await lookupUserEmailAndName(uid, params.idToken);
    if (!info.email) continue;
    void triggerAutomaticWorkflowEmail({
      toEmail: info.email,
      recipientName: info.name,
      recipientUid: uid,
      recipientType: uid === params.clientUid ? 'client' : 'worker',
      department: 'bids_assignments',
      eventType: 'dispute_opened',
      subject: `SWAS TASKS – Formal Dispute Opened: ${params.taskTitle}`,
      title: 'Formal Task Dispute Opened',
      greeting: `Hello ${info.name},`,
      bodyText: `Dispute ${params.disputeId} was opened on "${params.taskTitle}". Reason: ${params.reason}. Funds remain safely safeguarded while SWAS TASKS Arbitration reviews the record.`,
      ctaLabel: 'Review Dispute →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/disputes/${params.disputeId}`,
      vars: {
        DISPLAY_NAME: info.name,
        TASK_TITLE: params.taskTitle,
        TASK_ID: params.taskId,
        LINK: `${OFFICIAL_PLATFORM_URL}/disputes/${params.disputeId}`,
      },
      sourceRecord: `disputes/${params.disputeId}`,
      idempotencyKey: `dispute_open_${params.disputeId}_${uid}`,
      triggeredByUid: params.openedByUid,
      triggeredByEmail: params.openedByEmail,
      idToken: params.idToken,
    }).catch(() => undefined);
  }

  // Notify platform operations desk if configured
  void triggerAutomaticWorkflowEmail({
    toEmail: OFFICIAL_PLATFORM_EMAIL,
    recipientName: 'SWAS TASKS Arbitration Desk',
    recipientType: 'admin',
    department: 'bids_assignments',
    eventType: 'dispute_opened',
    subject: `SWAS TASKS Operations – Dispute Opened (${params.disputeId})`,
    title: 'New Dispute Escalated for Arbitration',
    greeting: 'Hello Arbitration Team,',
    bodyText: `Dispute ${params.disputeId} opened on "${params.taskTitle}" (${params.taskId}) by ${params.openedByEmail}. Reason: ${params.reason}`,
    ctaLabel: 'Open Control Centre →',
    ctaUrl: `${OFFICIAL_PLATFORM_URL}/control-centre#/bids_assignments/dispute_management`,
    sourceRecord: `disputes/${params.disputeId}`,
    idempotencyKey: `dispute_open_${params.disputeId}_ops`,
    triggeredByUid: params.openedByUid,
    triggeredByEmail: params.openedByEmail,
    idToken: params.idToken,
  }).catch(() => undefined);
}

export async function dispatchDeadlineReminders(params: {
  adminUid: string;
  adminEmail: string;
  idToken: string;
}): Promise<{ checked: number; reminded: number }> {
  const assignments = await firestoreListCollection('assignments', params.idToken, 300);
  const nowMs = Date.now();
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;
  let checked = 0;
  let reminded = 0;

  for (const asg of assignments) {
    const status = String(asg.status || '');
    if (status !== 'active' && status !== 'revision_requested') continue;
    checked += 1;
    const deadlineRaw = typeof asg.deadline === 'string' ? asg.deadline : '';
    if (!deadlineRaw) continue;
    const deadlineMs = Date.parse(deadlineRaw);
    if (!Number.isFinite(deadlineMs)) continue;

    const deltaMs = deadlineMs - nowMs;
    if (deltaMs > twentyFourHoursMs) continue; // Only notify when <= 24h away or overdue

    const assignmentId = String(asg.assignmentId || asg.id || '');
    const taskId = String(asg.taskId || '');
    const taskTitle = String(asg.taskTitle || 'Assignment');
    const lastReminderAt =
      typeof asg.lastDeadlineReminderAt === 'string'
        ? Date.parse(asg.lastDeadlineReminderAt)
        : 0;
    if (lastReminderAt && nowMs - lastReminderAt < 12 * 60 * 60 * 1000) {
      continue;
    }

    const link = await ensureEntityUniversalLink({
      entityType: 'assignment',
      entityId: assignmentId,
      title: taskTitle,
      accessScope: 'participants',
      createdByUid: params.adminUid,
      idToken: params.idToken,
    }).catch(() => null);
    const workspaceUrl = link?.canonicalUrl || buildAssignmentWorkspaceUrl(assignmentId);
    const isOverdue = deltaMs < 0;
    const workerUid = String(asg.workerUid || '');
    const clientUid = String(asg.clientId || '');

    if (workerUid) {
      const wInfo = await lookupUserEmailAndName(workerUid, params.idToken);
      await pushTaskNotification({
        recipientUid: workerUid,
        taskId,
        assignmentId,
        eventType: 'deadline_reminder',
        title: isOverdue ? 'Assignment Deadline Overdue' : 'Assignment Deadline Approaching',
        message: `"${taskTitle}" submission deadline (${deadlineRaw}) ${isOverdue ? 'has passed' : 'is due within 24 hours'}.`,
        actionUrl: workspaceUrl,
        legacyType: 'assignment_update',
        idToken: params.idToken,
      });
      if (wInfo.email) {
        await triggerAutomaticWorkflowEmail({
          toEmail: wInfo.email,
          recipientName: wInfo.name,
          recipientUid: workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: 'deadline_reminder',
          subject: `SWAS TASKS – ${isOverdue ? 'Overdue' : 'Upcoming'} Deadline: ${taskTitle}`,
          title: isOverdue ? 'Assignment Deadline Overdue' : 'Assignment Deadline Reminder',
          greeting: `Hello ${wInfo.name},`,
          bodyText: `Please review "${taskTitle}" (${assignmentId}). Submission deadline: ${deadlineRaw}. Upload your deliverables in the Delivery Workspace.`,
          ctaLabel: 'Open Delivery Workspace →',
          ctaUrl: workspaceUrl,
          vars: {
            DISPLAY_NAME: wInfo.name,
            WORKER_NAME: wInfo.name,
            TASK_TITLE: taskTitle,
            TASK_ID: taskId,
            SUBMISSION_DEADLINE: deadlineRaw,
            LINK: workspaceUrl,
          },
          sourceRecord: `assignments/${assignmentId}`,
          idempotencyKey: `dl_rem_${assignmentId}_${new Date().toISOString().slice(0, 13)}`,
          triggeredByUid: params.adminUid,
          triggeredByEmail: params.adminEmail,
          idToken: params.idToken,
        }).catch(() => undefined);
      }
    }

    if (clientUid && clientUid !== 'platform_swas' && clientUid !== 'platform_admin') {
      await pushTaskNotification({
        recipientUid: clientUid,
        taskId,
        assignmentId,
        eventType: 'deadline_reminder',
        title: isOverdue ? 'Task Deadline Passed' : 'Task Deadline Within 24 Hours',
        message: `"${taskTitle}" assignment deadline is ${deadlineRaw}.`,
        actionUrl: workspaceUrl,
        legacyType: 'assignment_update',
        idToken: params.idToken,
      });
    }

    await firestorePatchFields(
      'assignments',
      assignmentId,
      { lastDeadlineReminderAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      params.idToken
    ).catch(() => undefined);
    reminded += 1;
  }

  return { checked, reminded };
}

export async function computeMarketplaceMonitoring(idToken: string) {
  const [
    tasks,
    taskProposals,
    bids,
    assignments,
    submissions,
    taskDocuments,
    taskReviews,
    disputes,
    universalLinks,
  ] = await Promise.all([
    firestoreListCollection('tasks', idToken, 400).catch(() => []),
    firestoreListCollection('task_proposals', idToken, 400).catch(() => []),
    firestoreListCollection('bids', idToken, 400).catch(() => []),
    firestoreListCollection('assignments', idToken, 400).catch(() => []),
    firestoreListCollection('work_submissions', idToken, 400).catch(() => []),
    firestoreListCollection('task_documents', idToken, 400).catch(() => []),
    firestoreListCollection('task_reviews', idToken, 400).catch(() => []),
    firestoreListCollection('disputes', idToken, 400).catch(() => []),
    firestoreListCollection('universal_links', idToken, 400).catch(() => []),
  ]);

  const statusBreakdown: Record<string, number> = {};
  for (const status of ALL_TASK_STATUSES) {
    statusBreakdown[status] = 0;
  }
  for (const t of tasks) {
    const st = String(t.status || 'pending').toLowerCase();
    statusBreakdown[st] = (statusBreakdown[st] || 0) + 1;
  }

  const proposalsMap = new Map<string, Record<string, unknown>>();
  for (const b of bids) proposalsMap.set(String(b.bidId || b.id || ''), b);
  for (const p of taskProposals) proposalsMap.set(String(p.proposalId || p.id || ''), p);
  const allProposals = Array.from(proposalsMap.values());

  const proposalCounts = {
    total: allProposals.length,
    awaitingReview: allProposals.filter((p) => {
      const s = String(p.status || '');
      return s === 'submitted' || s === 'pending' || s === 'under_review';
    }).length,
    shortlisted: allProposals.filter((p) => String(p.status || '') === 'shortlisted').length,
    accepted: allProposals.filter((p) => String(p.status || '') === 'accepted').length,
    rejected: allProposals.filter((p) => String(p.status || '') === 'rejected').length,
  };

  const assignmentCounts = {
    total: assignments.length,
    activeOrInProgress: assignments.filter((a) => {
      const s = String(a.status || '');
      return s === 'active' || s === 'in_progress' || s === 'assigned';
    }).length,
    submittedForReview: assignments.filter(
      (a) => String(a.status || '') === 'submitted' || String(a.supervisionStatus || '') === 'submitted'
    ).length,
    correctionsRequested: assignments.filter(
      (a) =>
        String(a.status || '') === 'revision_requested' ||
        String(a.supervisionStatus || '') === 'corrections_requested'
    ).length,
    approved: assignments.filter(
      (a) => String(a.status || '') === 'approved' || String(a.supervisionStatus || '') === 'approved'
    ).length,
    completed: assignments.filter((a) => String(a.status || '') === 'completed').length,
    disputed: assignments.filter((a) => String(a.status || '') === 'disputed').length,
  };

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      tasks: tasks.length,
      draftTasks: statusBreakdown.draft || 0,
      publishedOpenTasks:
        (statusBreakdown.published || 0) + (statusBreakdown.open_for_proposals || 0),
      activeTasks: (statusBreakdown.active || 0) + (statusBreakdown.in_progress || 0) + (statusBreakdown.assigned || 0),
      completedTasks: statusBreakdown.completed || 0,
      disputedTasks: statusBreakdown.disputed || 0,
      documents: taskDocuments.length,
      submissions: submissions.length,
      reviews: taskReviews.length,
      openDisputes: disputes.filter(
        (d) => String(d.status || '') === 'open' || String(d.status || '') === 'under_review'
      ).length,
      activeUniversalLinks: universalLinks.filter((u) => String(u.status || '') === 'active').length,
    },
    statusBreakdown,
    proposalCounts,
    assignmentCounts,
  };
}

export async function acceptProposalAtomically(params: {
  proposalId: string;
  actorUid: string;
  actorEmail: string;
  actorName: string;
  actorRole: 'client' | 'super_admin' | 'staff';
  isAdminOverride: boolean;
  idToken: string;
  agreedAmountKes?: number;
  deadline?: string;
  paymentArrangement?: (typeof PAYMENT_ARRANGEMENTS)[number];
  advanceAmountKes?: number;
  paymentConditions?: string;
  allocationType?: 'individual' | 'team' | 'client_proposals';
}): Promise<{
  assignment: Record<string, unknown>;
  taskId: string;
  workerUid: string;
  clientUid: string;
  taskTitle: string;
  agreedKes: number;
  deadlineStr: string;
  universalLink: Awaited<ReturnType<typeof ensureEntityUniversalLink>> | null;
  rejectedCount: number;
}> {
  const { proposalId, actorUid, actorEmail, actorName, actorRole, isAdminOverride, idToken } = params;
  const [propMeta, bidMeta] = await Promise.all([
    firestoreGetDocWithMeta('task_proposals', proposalId, idToken).catch(() => null),
    firestoreGetDocWithMeta('bids', proposalId, idToken).catch(() => null),
  ]);

  const primaryMeta = propMeta || bidMeta;
  if (!primaryMeta) {
    throw Object.assign(new Error('Proposal or bid record not found.'), { status: 404 });
  }
  const record = primaryMeta.data;
  const currentStatus = String(record.status || '').toLowerCase();
  const acceptableStatuses = new Set([
    'submitted',
    'pending',
    'under_review',
    'shortlisted',
    'clarification_requested',
  ]);
  if (!acceptableStatuses.has(currentStatus)) {
    throw new MarketplaceConflictError(
      `Proposal cannot be accepted from current status '${currentStatus}'.`
    );
  }

  const taskId = String(record.taskId || '');
  if (!taskId) {
    throw Object.assign(new Error('Proposal is missing an associated task ID.'), { status: 400 });
  }

  const taskMeta = await firestoreGetDocWithMeta('tasks', taskId, idToken);
  if (!taskMeta) {
    throw Object.assign(new Error('Associated task record not found.'), { status: 404 });
  }
  const taskDoc = taskMeta.data;

  const taskClientId = String(taskDoc.clientId || record.clientId || '');
  if (!isAdminOverride && taskClientId !== actorUid && String(taskDoc.createdByUid || '') !== actorUid) {
    throw Object.assign(new Error('Only the job owner client or an authorized administrator can accept this proposal.'), {
      status: 403,
    });
  }

  const taskStatus = String(taskDoc.status || '').toLowerCase();
  if (!OPEN_MARKETPLACE_TASK_STATUSES.has(taskStatus) && taskStatus !== 'closed_for_applications') {
    throw new MarketplaceConflictError(
      `Task is already '${taskStatus}' and can no longer be allocated.`
    );
  }
  if (taskDoc.assignedWorkerUid && String(taskDoc.assignedWorkerUid) !== '') {
    throw new MarketplaceConflictError('This task has already been assigned to a worker.');
  }

  const workerUid = String(record.workerUid || '');
  if (!workerUid) {
    throw Object.assign(new Error('Proposal is missing worker identity.'), { status: 400 });
  }
  if (workerUid === taskClientId || workerUid === String(taskDoc.createdByUid || '')) {
    throw Object.assign(new Error('Job owner cannot be assigned to their own job.'), { status: 403 });
  }

  const now = new Date().toISOString();
  const workerName = String(record.workerName || 'Assigned Specialist');
  const taskTitle = String(record.taskTitle || taskDoc.title || 'Task Assignment');
  const agreedKes = Math.round(
    params.agreedAmountKes ?? Number(record.amountKes || taskDoc.budgetKes || 0)
  );
  const arrangement = (params.paymentArrangement ||
    (PAYMENT_ARRANGEMENTS.includes(
      String(taskDoc.paymentArrangement) as (typeof PAYMENT_ARRANGEMENTS)[number]
    )
      ? String(taskDoc.paymentArrangement)
      : 'post_approval')) as (typeof PAYMENT_ARRANGEMENTS)[number];
  const { advanceAmountKes, remainingBalanceKes } = computeMarketplacePaymentTerms(
    agreedKes,
    arrangement,
    params.advanceAmountKes ??
      (taskDoc.advanceAmountKes !== undefined ? Number(taskDoc.advanceAmountKes) : undefined)
  );
  const fundedAmountKes = Math.max(0, Number(taskDoc.fundedAmountKes || 0));
  const assignmentId = `asg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const deadlineStr =
    params.deadline || (typeof taskDoc.deadline === 'string' ? taskDoc.deadline : '');

  const assignmentPayload: Record<string, unknown> = {
    assignmentId,
    taskId,
    taskTitle,
    bidId: proposalId,
    proposalId,
    workerUid,
    workerName,
    clientId: taskClientId || 'platform_swas',
    ...(taskDoc.clientName ? { clientName: String(taskDoc.clientName) } : {}),
    agreedAmountKes: agreedKes,
    status: 'active',
    allocationType: params.allocationType || (isAdminOverride ? 'individual' : 'client_bid'),
    paymentArrangement: arrangement,
    advanceAmountKes,
    remainingBalanceKes,
    advancePaidKes: 0,
    finalPaidKes: 0,
    ...(params.paymentConditions || taskDoc.paymentConditions
      ? { paymentConditions: String(params.paymentConditions || taskDoc.paymentConditions) }
      : {}),
    approvalRequired: taskDoc.approvalRequired !== false,
    fundedAmountKes,
    fundingStatus:
      fundedAmountKes >= agreedKes
        ? 'fully_funded'
        : advanceAmountKes > 0 && fundedAmountKes >= advanceAmountKes
        ? 'advance_funded'
        : 'unfunded',
    supervisionStatus: 'pending_start',
    progressPercent: 0,
    allocatedByUid: actorUid,
    allocatedByEmail: actorEmail,
    allocatedAt: now,
    acceptedAt: now,
    ...(deadlineStr ? { deadline: deadlineStr } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const { proposalId: _ignoredPropId, ...legacyAsgPayload } = assignmentPayload;
  void _ignoredPropId;

  const writes: AtomicWriteOperation[] = [
    {
      collection: 'assignments',
      docId: assignmentId,
      payload: legacyAsgPayload,
      currentDocument: { exists: false },
    },
    {
      collection: 'task_assignments',
      docId: assignmentId,
      payload: assignmentPayload,
      currentDocument: { exists: false },
    },
    {
      collection: 'tasks',
      docId: taskId,
      payload: {
        status: 'assigned',
        assignedWorkerUid: workerUid,
        assignedWorkerName: workerName,
        assignedAt: now,
        updatedAt: now,
      },
      updateMaskFields: [
        'status',
        'assignedWorkerUid',
        'assignedWorkerName',
        'assignedAt',
        'updatedAt',
      ],
      ...(taskMeta.updateTime ? { currentDocument: { updateTime: taskMeta.updateTime } } : {}),
    },
  ];

  if (propMeta) {
    writes.push({
      collection: 'task_proposals',
      docId: proposalId,
      payload: {
        status: 'accepted',
        assignmentId,
        acceptedAt: now,
        reviewedByUid: actorUid,
        reviewedByEmail: actorEmail,
        reviewedAt: now,
        updatedAt: now,
      },
      updateMaskFields: [
        'status',
        'assignmentId',
        'acceptedAt',
        'reviewedByUid',
        'reviewedByEmail',
        'reviewedAt',
        'updatedAt',
      ],
      ...(propMeta.updateTime ? { currentDocument: { updateTime: propMeta.updateTime } } : {}),
    });
  }
  if (bidMeta) {
    writes.push({
      collection: 'bids',
      docId: proposalId,
      payload: {
        status: 'accepted',
        assignmentId,
        acceptedAt: now,
        updatedAt: now,
      },
      updateMaskFields: ['status', 'assignmentId', 'acceptedAt', 'updatedAt'],
      ...(bidMeta.updateTime ? { currentDocument: { updateTime: bidMeta.updateTime } } : {}),
    });
  }

  try {
    await firestoreCommitWrites(writes, idToken);
  } catch (commitErr) {
    const msg = commitErr instanceof Error ? commitErr.message : String(commitErr);
    if (
      msg.includes('(409)') ||
      msg.includes('FAILED_PRECONDITION') ||
      msg.includes('ABORTED') ||
      msg.includes('ALREADY_EXISTS')
    ) {
      throw new MarketplaceConflictError(
        'Another acceptance or task update completed concurrently. Refresh and inspect the current task status.'
      );
    }
    throw commitErr;
  }

  // Close competing proposals cleanly
  const [otherProps, otherBids] = await Promise.all([
    queryRelatedTaskDocs('task_proposals', 'taskId', taskId, idToken),
    queryRelatedTaskDocs('bids', 'taskId', taskId, idToken),
  ]);

  const competingMap = new Map<string, { id: string; workerUid: string; amountKes: number }>();
  for (const op of [...otherProps, ...otherBids]) {
    const oid = String(op.proposalId || op.bidId || op.id || '');
    const st = String(op.status || '').toLowerCase();
    if (
      oid &&
      oid !== proposalId &&
      (st === 'submitted' ||
        st === 'pending' ||
        st === 'under_review' ||
        st === 'shortlisted' ||
        st === 'clarification_requested')
    ) {
      competingMap.set(oid, {
        id: oid,
        workerUid: String(op.workerUid || ''),
        amountKes: Number(op.amountKes || 0),
      });
    }
  }

  const notifyToken = getCachedAdminIdToken() || idToken;
  for (const [oid, meta] of competingMap.entries()) {
    await Promise.all([
      firestorePatchFields(
        'task_proposals',
        oid,
        {
          status: 'rejected',
          rejectionReason: 'Another qualified proposal was selected for this task.',
          updatedAt: now,
        },
        idToken
      ).catch(() => undefined),
      firestorePatchFields('bids', oid, { status: 'rejected', updatedAt: now }, idToken).catch(
        () => undefined
      ),
    ]);
    if (meta.workerUid) {
      const loseInfo = await lookupUserEmailAndName(meta.workerUid, notifyToken);
      await pushTaskNotification({
        recipientUid: meta.workerUid,
        department: 'bids_assignments',
        taskId,
        proposalId: oid,
        eventType: 'bid_rejected',
        title: 'Task Allocated to Another Specialist',
        message: `Another specialist was selected for "${taskTitle}". Explore more open tasks.`,
        actionUrl: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
        legacyType: 'bid_update',
        idToken,
      });
      if (loseInfo.email) {
        void triggerAutomaticWorkflowEmail({
          toEmail: loseInfo.email,
          recipientName: loseInfo.name,
          recipientUid: meta.workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: 'bid_rejected',
          subject: `SWAS TASKS – Proposal Update: ${taskTitle}`,
          title: 'Proposal Status Update',
          greeting: `Hello ${loseInfo.name},`,
          bodyText: `Another applicant was selected for "${taskTitle}". Browse new open opportunities in your Worker Marketplace.`,
          ctaLabel: 'Browse Open Tasks →',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
          vars: {
            DISPLAY_NAME: loseInfo.name,
            TASK_TITLE: taskTitle,
            TASK_ID: taskId,
            AMOUNT: meta.amountKes.toLocaleString(),
            CURRENCY: 'KES',
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
          },
          sourceRecord: `task_proposals/${oid}`,
          idempotencyKey: `prop_autoclose_${oid}`,
          triggeredByUid: actorUid,
          triggeredByEmail: actorEmail,
          idToken,
        }).catch(() => undefined);
      }
    }
  }

  const workspaceLink = await ensureEntityUniversalLink({
    entityType: 'assignment',
    entityId: assignmentId,
    title: `${taskTitle} – Delivery Workspace`,
    accessScope: 'participants',
    createdByUid: actorUid,
    idToken,
  }).catch(() => null);
  const workspaceUrl = workspaceLink?.canonicalUrl || buildAssignmentWorkspaceUrl(assignmentId);

  const [winInfo, clientInfo] = await Promise.all([
    lookupUserEmailAndName(workerUid, notifyToken),
    lookupUserEmailAndName(taskClientId, notifyToken),
  ]);

  await Promise.all([
    pushTaskNotification({
      recipientUid: workerUid,
      department: 'bids_assignments',
      taskId,
      assignmentId,
      proposalId,
      eventType: 'bid_accepted',
      title: 'Proposal Accepted & Task Assigned',
      message: `Your proposal for "${taskTitle}" (KES ${agreedKes.toLocaleString()}) was accepted. Confirm & click Start Work in your Assignments workspace.`,
      actionUrl: workspaceUrl,
      legacyType: 'assignment_update',
      idToken,
    }),
    taskClientId && taskClientId !== 'platform_swas' && taskClientId !== 'platform_admin'
      ? pushTaskNotification({
          recipientUid: taskClientId,
          department: 'bids_assignments',
          taskId,
          assignmentId,
          proposalId,
          eventType: 'new_task_assignment',
          title: 'Worker Assigned to Your Job',
          message: `${workerName} has been assigned to "${taskTitle}" (KES ${agreedKes.toLocaleString()}).`,
          actionUrl: workspaceUrl,
          legacyType: 'assignment_update',
          idToken,
        })
      : Promise.resolve(),
  ]);

  if (winInfo.email) {
    void triggerAutomaticWorkflowEmail({
      toEmail: winInfo.email,
      recipientName: winInfo.name,
      recipientUid: workerUid,
      recipientType: 'worker',
      department: 'bids_assignments',
      eventType: 'bid_accepted',
      subject: `SWAS TASKS – Proposal Accepted: ${taskTitle}`,
      title: 'Your Proposal Was Accepted',
      greeting: `Hello ${winInfo.name},`,
      bodyText: `Your proposal for "${taskTitle}" (KES ${agreedKes.toLocaleString()}) has been accepted. Open your Delivery Workspace and click Start Work to begin.`,
      ctaLabel: 'Open Delivery Workspace →',
      ctaUrl: workspaceUrl,
      vars: {
        DISPLAY_NAME: winInfo.name,
        WORKER_NAME: winInfo.name,
        CLIENT_NAME: String(taskDoc.clientName || clientInfo.name || actorName),
        TASK_TITLE: taskTitle,
        TASK_ID: taskId,
        AMOUNT: agreedKes.toLocaleString(),
        CURRENCY: 'KES',
        SUBMISSION_DEADLINE: deadlineStr || 'As scheduled',
        LINK: workspaceUrl,
      },
      sourceRecord: `task_proposals/${proposalId}`,
      idempotencyKey: `prop_acc_${proposalId}`,
      triggeredByUid: actorUid,
      triggeredByEmail: actorEmail,
      idToken,
    }).catch(() => undefined);
  }

  if (clientInfo.email && isAdminOverride) {
    void triggerAutomaticWorkflowEmail({
      toEmail: clientInfo.email,
      recipientName: clientInfo.name,
      recipientUid: taskClientId,
      recipientType: 'client',
      department: 'bids_assignments',
      eventType: 'new_task_assignment',
      subject: `SWAS TASKS – Worker Assigned to "${taskTitle}"`,
      title: 'Worker Assigned to Your Task',
      greeting: `Hello ${clientInfo.name},`,
      bodyText: `${workerName} has been officially allocated to "${taskTitle}" at KES ${agreedKes.toLocaleString()}.`,
      ctaLabel: 'Open Delivery Workspace →',
      ctaUrl: workspaceUrl,
      vars: {
        DISPLAY_NAME: clientInfo.name,
        CLIENT_NAME: clientInfo.name,
        WORKER_NAME: workerName,
        TASK_TITLE: taskTitle,
        TASK_ID: taskId,
        AMOUNT: agreedKes.toLocaleString(),
        CURRENCY: 'KES',
        SUBMISSION_DEADLINE: deadlineStr || 'As scheduled',
        LINK: workspaceUrl,
      },
      sourceRecord: `assignments/${assignmentId}`,
      idempotencyKey: `asg_client_${assignmentId}`,
      triggeredByUid: actorUid,
      triggeredByEmail: actorEmail,
      idToken,
    }).catch(() => undefined);
  }

  await logTaskActivity({
    taskId,
    assignmentId,
    proposalId,
    actorUid,
    actorEmail,
    actorRole,
    action: isAdminOverride ? 'ADMIN_PROPOSAL_ALLOCATED' : 'CLIENT_PROPOSAL_ACCEPTED',
    summary: `${actorName} accepted ${workerName}'s proposal for "${taskTitle}" (KES ${agreedKes.toLocaleString()}).`,
    metadata: { assignmentId, workerUid, agreedAmountKes: agreedKes },
    idToken,
  });

  return {
    assignment: assignmentPayload,
    taskId,
    workerUid,
    clientUid: taskClientId,
    taskTitle,
    agreedKes,
    deadlineStr,
    universalLink: workspaceLink,
    rejectedCount: competingMap.size,
  };
}

export async function ensureAllTaskUrls(taskId: string, idToken?: string) {
  const { targetPath, canonicalUrl } = resolveEntityTargetAndCanonicalUrl('task', taskId);
  const link = await ensureEntityUniversalLink({
    entityType: 'task',
    entityId: taskId,
    accessScope: 'public',
    idToken,
  }).catch(() => null);
  return {
    targetPath,
    canonicalUrl: link?.canonicalUrl || canonicalUrl,
    shortUrl: link?.shortUrl,
  };
}

export async function queryRelatedTaskDocs(
  collection: string,
  field: string,
  value: string,
  idToken?: string
): Promise<Array<Record<string, unknown>>> {
  return firestoreQueryByField(collection, field, 'EQUAL', value, idToken, 200).catch(() => []);
}

export { OFFICIAL_PLATFORM_URL, buildProposalUrl, buildDocumentUrl };
