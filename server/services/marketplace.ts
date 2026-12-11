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
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  getCachedAdminIdToken,
  triggerAutomaticWorkflowEmail,
} from './messaging.ts';
import {
  ensureEntityUniversalLink,
  resolveEntityTargetAndCanonicalUrl,
} from './universalLinks.ts';

export const CANONICAL_TASK_STATUSES = [
  'draft',
  'published',
  'open_for_proposals',
  'under_proposal_review',
  'shortlisted',
  'assigned',
  'in_progress',
  'submitted_for_review',
  'under_review',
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
  'csv',
  'txt',
  'jpg',
  'jpeg',
  'png',
  'zip',
]);

export const DEFAULT_MAX_DOCUMENT_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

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
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  txt: ['text/plain'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png'],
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
  if (extension === 'zip' || extension === 'docx' || extension === 'xlsx') {
    return normalized.startsWith('504b0304') || normalized.startsWith('504b0506');
  }
  if (extension === 'doc' || extension === 'xls') {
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

  return {
    taskId,
    title: String(t.title || ''),
    description: String(t.description || ''),
    category: String(t.category || ''),
    skills: Array.isArray(t.skills) ? (t.skills as string[]) : [],
    budgetKes: Number(t.budgetKes || 0),
    status: normalizedStatus,
    deadline: typeof t.deadline === 'string' ? t.deadline : undefined,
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
    clientName:
      typeof t.clientName === 'string' && t.clientName.trim()
        ? t.clientName
        : 'Verified Client',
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
