import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { z } from 'zod';
import {
  OFFICIAL_PLATFORM_URL,
  buildAssignmentWorkspaceUrl,
  buildDocumentUrl,
  buildProposalUrl,
  buildPublicTaskUrl,
} from '../../src/config/platformIdentity.ts';
import { verifyFirebaseIdToken } from '../firebaseAuth.ts';
import {
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  hasJobPermission,
  requireAdminAuth,
  requireJobPermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  OPEN_MARKETPLACE_TASK_STATUSES,
  PAYMENT_ARRANGEMENTS,
  computeMarketplaceMonitoring,
  computeMarketplacePaymentTerms,
  dispatchDeadlineReminders,
  getConfiguredMaxDocSizeBytes,
  isTrustedFirebaseStorageUrl,
  logTaskActivity,
  lookupUserEmailAndName,
  notifyTaskPublishedWorkflow,
  pushTaskNotification,
  queryRelatedTaskDocs,
  sanitizeDocumentFileName,
  sanitizePublicTaskRecord,
  sanitizeReferenceAttachmentMeta,
  validateMagicHeaderHex,
  validateMimeForExtension,
} from '../services/marketplace.ts';
import {
  getCachedAdminIdToken,
  triggerAutomaticWorkflowEmail,
} from '../services/messaging.ts';
import { processReferralQualificationReward } from '../services/referrals.ts';
import {
  ensureEntityUniversalLink,
  listUniversalLinks,
  resolveUniversalLink,
  revokeUniversalLink,
} from '../services/universalLinks.ts';

export const marketplaceRouter = express.Router();

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function validateSafeId(id: string): boolean {
  return SAFE_ID_REGEX.test(id);
}

interface VerifiedCaller {
  uid: string;
  email: string;
  role: 'client' | 'worker' | 'super_admin' | 'staff';
  isAdmin: boolean;
  fullName: string;
  idToken: string;
  userDoc?: Record<string, unknown> | null;
  adminDoc?: Record<string, unknown> | null;
}

async function authenticateCaller(
  req: express.Request,
  required = true
): Promise<
  | { ok: true; caller: VerifiedCaller | null }
  | { ok: false; status: number; error: string }
> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    if (!required) return { ok: true, caller: null };
    return { ok: false, status: 401, error: 'Missing Bearer authorization token.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    if (!required) return { ok: true, caller: null };
    return { ok: false, status: 401, error: 'Empty authorization token.' };
  }

  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const adminDoc = await firestoreGetDoc('admin_users', decoded.uid, idToken).catch(() => null);
    if (
      adminDoc &&
      adminDoc.status === 'active' &&
      adminDoc.accessStatus !== 'inactive' &&
      adminDoc.accessStatus !== 'blocked'
    ) {
      const role: 'super_admin' | 'staff' =
        adminDoc.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff';
      return {
        ok: true,
        caller: {
          uid: decoded.uid,
          email: (decoded.email || String(adminDoc.email || '')).toLowerCase(),
          role,
          isAdmin: true,
          fullName: String(adminDoc.displayName || decoded.name || 'Administrator'),
          idToken,
          adminDoc,
        },
      };
    }

    const userDoc = await firestoreGetDoc('users', decoded.uid, idToken).catch(() => null);
    if (!userDoc) {
      if (!required) return { ok: true, caller: null };
      return { ok: false, status: 403, error: 'Account profile not found.' };
    }
    if (String(userDoc.status || '') !== 'active') {
      return {
        ok: false,
        status: 403,
        error: `Account status is '${String(userDoc.status)}'. Action not permitted.`,
      };
    }

    const role: 'client' | 'worker' = userDoc.accountType === 'client' ? 'client' : 'worker';
    return {
      ok: true,
      caller: {
        uid: decoded.uid,
        email: (decoded.email || String(userDoc.email || '')).toLowerCase(),
        role,
        isAdmin: false,
        fullName: String(userDoc.fullName || decoded.name || 'SWAS Member'),
        idToken,
        userDoc,
      },
    };
  } catch (err) {
    if (!required) return { ok: true, caller: null };
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid authorization token.',
    };
  }
}

async function resolveAssignmentParticipantAccess(
  assignmentId: string,
  caller: VerifiedCaller
): Promise<{
  allowed: boolean;
  assignment: Record<string, unknown> | null;
  task: Record<string, unknown> | null;
}> {
  const asg =
    (await firestoreGetDoc('assignments', assignmentId, caller.idToken).catch(() => null)) ||
    (await firestoreGetDoc('task_assignments', assignmentId, caller.idToken).catch(() => null));
  if (!asg) return { allowed: false, assignment: null, task: null };

  const taskId = String(asg.taskId || '');
  const task = taskId
    ? await firestoreGetDoc('tasks', taskId, caller.idToken).catch(() => null)
    : null;

  if (caller.isAdmin) {
    return { allowed: true, assignment: asg, task };
  }
  const isClientOwner = String(asg.clientId || '') === caller.uid || String(task?.clientId || '') === caller.uid;
  const isTeamMember =
    Array.isArray(asg.teamMemberUids) && asg.teamMemberUids.includes(caller.uid);
  const isAssignedWorker = String(asg.workerUid || '') === caller.uid || isTeamMember;
  return { allowed: isClientOwner || isAssignedWorker, assignment: asg, task };
}

// ---------------------------------------------------------------------------
// 1. UNIVERSAL LINK MANAGER ENDPOINTS
// ---------------------------------------------------------------------------

marketplaceRouter.get('/universal-links/resolve', async (req, res: Response) => {
  const shortCode = typeof req.query.code === 'string' ? req.query.code.trim() : undefined;
  const linkId = typeof req.query.linkId === 'string' ? req.query.linkId.trim() : undefined;
  const entityTypeRaw =
    typeof req.query.entityType === 'string' ? req.query.entityType.trim() : undefined;
  const entityId = typeof req.query.entityId === 'string' ? req.query.entityId.trim() : undefined;

  if (!shortCode && !linkId && !(entityTypeRaw && entityId)) {
    res.status(400).json({ error: 'Provide code, linkId, or entityType & entityId.' });
    return;
  }

  const callerRes = await authenticateCaller(req, false);
  const caller = callerRes.ok ? callerRes.caller : null;
  const browserLabel = String(req.headers['user-agent'] || '').slice(0, 120);

  try {
    const resolved = await resolveUniversalLink({
      shortCode,
      linkId,
      entityType: entityTypeRaw as Parameters<typeof resolveUniversalLink>[0]['entityType'],
      entityId,
      browserLabel,
      idToken: caller?.idToken,
      trackOpen: true,
    });

    if (!resolved.ok) {
      res.status(resolved.status).json({
        ok: false,
        code: resolved.code,
        error: resolved.error,
        link: resolved.link || null,
      });
      return;
    }

    const link = resolved.link;
    const requiresSignIn =
      link.accessScope !== 'public' && link.accessScope !== 'invite_token' && !caller;

    res.json({
      ok: true,
      link,
      requiresSignIn,
      authenticated: Boolean(caller),
      viewerRole: caller?.role || null,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to resolve Universal Link.',
    });
  }
});

const createUniversalLinkSchema = z.object({
  entityType: z.enum([
    'task',
    'proposal',
    'assignment',
    'document',
    'dispute',
    'withdrawal',
    'invitation',
    'admin_route',
    'password_reset',
    'email_verification',
  ]),
  entityId: z.string().trim().min(1).max(128),
  targetPath: z.string().trim().max(260).optional(),
  title: z.string().trim().max(180).optional(),
  accessScope: z
    .enum(['public', 'authenticated', 'client_owner', 'assigned_worker', 'participants', 'admin', 'invite_token'])
    .optional(),
  singleUse: z.boolean().optional(),
  expiresAt: z.string().trim().max(64).optional(),
});

marketplaceRouter.post('/universal-links', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const parsed = createUniversalLinkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Universal Link payload.', details: parsed.error.flatten() });
    return;
  }

  try {
    const scope =
      parsed.data.accessScope ||
      (parsed.data.entityType === 'task'
        ? 'public'
        : parsed.data.entityType === 'admin_route' || parsed.data.entityType === 'withdrawal'
        ? 'admin'
        : 'participants');

    if ((scope === 'admin' || parsed.data.entityType === 'admin_route') && !caller.isAdmin) {
      res.status(403).json({ error: 'Administrator privileges required to issue admin links.' });
      return;
    }

    const link = await ensureEntityUniversalLink({
      entityType: parsed.data.entityType,
      entityId: parsed.data.entityId,
      targetPath: parsed.data.targetPath,
      title: parsed.data.title,
      accessScope: scope,
      singleUse: parsed.data.singleUse,
      expiresAt: parsed.data.expiresAt,
      createdByUid: caller.uid,
      idToken: caller.idToken,
    });

    res.status(201).json({ link });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to create Universal Link.',
    });
  }
});

marketplaceRouter.get(
  '/admin/universal-links',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const links = await listUniversalLinks(req.admin!.idToken, 250);
      res.json({ links });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list Universal Links.',
      });
    }
  }
);

marketplaceRouter.post(
  '/admin/universal-links/:linkId/revoke',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const linkId = String(req.params.linkId || '').trim();
    if (!validateSafeId(linkId)) {
      res.status(400).json({ error: 'Invalid link ID.' });
      return;
    }
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 240)
        : 'Revoked by administrator';
    try {
      const updated = await revokeUniversalLink({
        linkId,
        adminUid: req.admin!.uid,
        reason,
        idToken: req.admin!.idToken,
      });
      if (!updated) {
        res.status(404).json({ error: 'Universal link not found.' });
        return;
      }
      res.json({ link: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to revoke Universal Link.',
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 2. EXTENDED CLIENT TASKS (EDIT BEFORE ASSIGNMENT, PUBLISH DRAFT, DETAIL)
// ---------------------------------------------------------------------------

const attachmentMetaSchema = z.object({
  docId: z.string().trim().min(1).max(128),
  fileName: z.string().trim().min(1).max(180),
  extension: z.string().trim().min(1).max(16),
  sizeBytes: z.number().min(0),
  mimeType: z.string().trim().max(120).optional().default('application/octet-stream'),
  category: z.string().trim().max(64).optional().default('task_reference'),
});

const patchTaskSchema = z.object({
  title: z.string().trim().min(4).max(200).optional(),
  description: z.string().trim().min(10).max(5000).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  budgetKes: z.number().min(100).max(50000000).optional(),
  deadline: z.string().trim().max(64).optional(),
  expectedDeliveryFormat: z.string().trim().max(240).optional(),
  additionalInstructions: z.string().trim().max(3000).optional(),
  referenceAttachments: z.array(attachmentMetaSchema).max(20).optional(),
  status: z
    .enum(['draft', 'published', 'open_for_proposals', 'cancelled'])
    .optional(),
});

marketplaceRouter.patch('/marketplace/tasks/:taskId', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const taskId = String(req.params.taskId || '').trim();
  if (!validateSafeId(taskId)) {
    res.status(400).json({ error: 'Invalid task ID.' });
    return;
  }
  const parsed = patchTaskSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid task update payload.', details: parsed.error.flatten() });
    return;
  }

  try {
    const existing = await firestoreGetDoc('tasks', taskId, caller.idToken);
    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (!caller.isAdmin && String(existing.clientId || '') !== caller.uid) {
      res.status(403).json({ error: 'Only the task owner client or an administrator can modify this task.' });
      return;
    }

    const currentStatus = String(existing.status || '').toLowerCase();
    const lockedAfterAssignment = new Set([
      'assigned',
      'in_progress',
      'submitted_for_review',
      'under_review',
      'corrections_requested',
      'resubmitted',
      'approved',
      'completed',
      'active',
    ]);
    if (lockedAfterAssignment.has(currentStatus) && !caller.isAdmin) {
      res.status(409).json({
        error: `Task cannot be edited after worker assignment (current status: ${currentStatus}). Use Assignment Workspace comments or request revisions instead.`,
      });
      return;
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { updatedAt: now };

    if (parsed.data.title !== undefined) patch.title = parsed.data.title;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.category !== undefined) patch.category = parsed.data.category;
    if (parsed.data.skills !== undefined) patch.skills = parsed.data.skills;
    if (parsed.data.budgetKes !== undefined) {
      patch.budgetKes = Math.round(parsed.data.budgetKes);
      if (Number(existing.fundedAmountKes || 0) === 0) {
        patch.remainingBalanceKes = Math.round(parsed.data.budgetKes);
      }
    }
    if (parsed.data.deadline !== undefined) patch.deadline = parsed.data.deadline;
    if (parsed.data.expectedDeliveryFormat !== undefined) {
      patch.expectedDeliveryFormat = parsed.data.expectedDeliveryFormat;
    }
    if (parsed.data.additionalInstructions !== undefined) {
      patch.additionalInstructions = parsed.data.additionalInstructions;
    }
    if (parsed.data.referenceAttachments !== undefined) {
      patch.referenceAttachments = sanitizeReferenceAttachmentMeta(parsed.data.referenceAttachments);
    }

    let newlyPublished = false;
    if (parsed.data.status !== undefined) {
      const targetStatus = parsed.data.status;
      if ((targetStatus === 'published' || targetStatus === 'open_for_proposals') && currentStatus === 'draft') {
        const publicSettings = await firestoreGetDoc('platform_settings', 'public', caller.idToken).catch(() => null);
        const requireModeration = publicSettings?.requireTaskModeration === true && !caller.isAdmin;
        patch.status = requireModeration ? 'pending' : targetStatus;
        if (!requireModeration) {
          patch.publishedAt = now;
          patch.publishedByUid = caller.uid;
          newlyPublished = true;
        }
      } else {
        patch.status = targetStatus;
      }
    }

    const updated = await firestorePatchFields('tasks', taskId, patch, caller.idToken);

    const link = await ensureEntityUniversalLink({
      entityType: 'task',
      entityId: taskId,
      title: String(updated.title || existing.title || 'Task'),
      accessScope:
        String(updated.status || '') === 'draft' || String(updated.status || '') === 'cancelled'
          ? 'client_owner'
          : 'public',
      createdByUid: caller.uid,
      idToken: caller.idToken,
    }).catch(() => null);

    await logTaskActivity({
      taskId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: newlyPublished ? 'TASK_PUBLISHED' : 'TASK_UPDATED',
      summary: newlyPublished
        ? `Task "${String(updated.title || taskId)}" published live.`
        : `Task "${String(updated.title || taskId)}" brief updated.`,
      metadata: { status: updated.status },
      idToken: caller.idToken,
    });

    if (newlyPublished && !caller.isAdmin) {
      void notifyTaskPublishedWorkflow({
        task: updated,
        clientUid: caller.uid,
        clientEmail: caller.email,
        clientName: caller.fullName,
        idToken: caller.idToken,
      }).catch(() => undefined);
    }

    res.json({ task: updated, universalLink: link });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to update task.',
    });
  }
});

marketplaceRouter.get('/marketplace/tasks/:taskId/detail', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, false);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const caller = authRes.caller;
  const taskId = String(req.params.taskId || '').trim();
  if (!validateSafeId(taskId)) {
    res.status(400).json({ error: 'Invalid task ID.' });
    return;
  }

  try {
    const task = await firestoreGetDoc('tasks', taskId, caller?.idToken).catch(() => null);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const status = String(task.status || '').toLowerCase();
    const isOwner = caller && String(task.clientId || '') === caller.uid;
    const isAdmin = caller?.isAdmin === true;
    const isPubliclyVisible = status === 'published' || status === 'open_for_proposals';

    if (!isOwner && !isAdmin && !isPubliclyVisible) {
      // Allow assigned worker to view their task even after status moves past open_for_proposals
      let isAssignedWorker = false;
      if (caller) {
        const asgs = await queryRelatedTaskDocs('assignments', 'taskId', taskId, caller.idToken);
        isAssignedWorker = asgs.some(
          (a) =>
            String(a.workerUid || '') === caller.uid ||
            (Array.isArray(a.teamMemberUids) && a.teamMemberUids.includes(caller.uid))
        );
      }
      if (!isAssignedWorker) {
        res.status(caller ? 403 : 401).json({
          error: caller
            ? 'You do not have permission to view this private task.'
            : 'Sign in to access this task.',
        });
        return;
      }
    }

    const [proposalsDocs, legacyBidsDocs, docsList, universalLinkRes] = await Promise.all([
      caller
        ? queryRelatedTaskDocs('task_proposals', 'taskId', taskId, caller.idToken)
        : Promise.resolve([]),
      caller
        ? queryRelatedTaskDocs('bids', 'taskId', taskId, caller.idToken)
        : Promise.resolve([]),
      caller
        ? queryRelatedTaskDocs('task_documents', 'taskId', taskId, caller.idToken)
        : Promise.resolve([]),
      resolveUniversalLink({
        entityType: 'task',
        entityId: taskId,
        idToken: caller?.idToken,
        trackOpen: false,
      }).catch(() => null),
    ]);

    const mergedProposalsMap = new Map<string, Record<string, unknown>>();
    for (const b of legacyBidsDocs) {
      mergedProposalsMap.set(String(b.bidId || b.id || ''), b);
    }
    for (const p of proposalsDocs) {
      mergedProposalsMap.set(String(p.proposalId || p.id || ''), p);
    }
    const allProposals = Array.from(mergedProposalsMap.values());

    const visibleProposals = isOwner || isAdmin
      ? allProposals
      : caller
      ? allProposals.filter((p) => String(p.workerUid || '') === caller.uid)
      : [];

    const visibleDocuments = isOwner || isAdmin
      ? docsList
      : caller
      ? docsList.filter(
          (d) =>
            String(d.category || '') === 'task_reference' ||
            String(d.uploadedByUid || '') === caller.uid
        )
      : [];

    const taskPayload =
      isOwner || isAdmin
        ? task
        : sanitizePublicTaskRecord(task, {
            proposalCount: Math.max(Number(task.proposalCount || 0), allProposals.length),
            shortUrl: universalLinkRes && universalLinkRes.ok ? universalLinkRes.link.shortUrl : undefined,
          });

    res.json({
      task: taskPayload,
      proposals: visibleProposals,
      documents: visibleDocuments,
      universalLink: universalLinkRes && universalLinkRes.ok ? universalLinkRes.link : null,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load task details.',
    });
  }
});

// ---------------------------------------------------------------------------
// 3. STRUCTURED WORKER PROPOSALS & ADMIN PROPOSAL ALLOCATION
// ---------------------------------------------------------------------------

marketplaceRouter.get('/marketplace/proposals', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const taskIdFilter =
    typeof req.query.taskId === 'string' && req.query.taskId.trim()
      ? req.query.taskId.trim()
      : '';

  try {
    let proposals: Array<Record<string, unknown>> = [];
    let legacyBids: Array<Record<string, unknown>> = [];

    if (caller.isAdmin) {
      [proposals, legacyBids] = await Promise.all([
        taskIdFilter
          ? queryRelatedTaskDocs('task_proposals', 'taskId', taskIdFilter, caller.idToken)
          : firestoreListCollection('task_proposals', caller.idToken, 300),
        taskIdFilter
          ? queryRelatedTaskDocs('bids', 'taskId', taskIdFilter, caller.idToken)
          : firestoreListCollection('bids', caller.idToken, 300),
      ]);
    } else if (caller.role === 'client') {
      [proposals, legacyBids] = await Promise.all([
        queryRelatedTaskDocs('task_proposals', 'clientId', caller.uid, caller.idToken),
        queryRelatedTaskDocs('bids', 'clientId', caller.uid, caller.idToken),
      ]);
    } else {
      [proposals, legacyBids] = await Promise.all([
        queryRelatedTaskDocs('task_proposals', 'workerUid', caller.uid, caller.idToken),
        queryRelatedTaskDocs('bids', 'workerUid', caller.uid, caller.idToken),
      ]);
    }

    const merged = new Map<string, Record<string, unknown>>();
    for (const b of legacyBids) {
      const id = String(b.bidId || b.id || '');
      if (id) {
        merged.set(id, {
          ...b,
          proposalId: id,
          proposedApproach: b.proposal || '',
          canonicalUrl: buildProposalUrl(id),
        });
      }
    }
    for (const p of proposals) {
      const id = String(p.proposalId || p.id || '');
      if (id) {
        merged.set(id, {
          ...p,
          canonicalUrl: p.canonicalUrl || buildProposalUrl(id),
        });
      }
    }

    const list = Array.from(merged.values())
      .filter((p) => !taskIdFilter || String(p.taskId || '') === taskIdFilter)
      .sort((a, b) =>
        String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
      );

    res.json({ proposals: list });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load proposals.',
    });
  }
});

const createProposalSchema = z.object({
  taskId: z.string().trim().min(1).max(128),
  amountKes: z.number().min(50).max(50000000),
  proposedApproach: z.string().trim().min(15).max(4000),
  relevantExperience: z.string().trim().max(2000).optional().default(''),
  matchingSkills: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
  estimatedDeliveryTime: z.string().trim().min(2).max(120),
  estimatedDeliveryDays: z.number().min(1).max(365).optional(),
  comments: z.string().trim().max(1500).optional().default(''),
  attachmentIds: z.array(z.string().trim().min(1).max(128)).max(10).optional().default([]),
});

marketplaceRouter.post('/marketplace/proposals', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  if (caller.role !== 'worker') {
    res.status(403).json({ error: 'Only verified Worker accounts can submit task proposals.' });
    return;
  }

  const parsed = createProposalSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.taskId)) {
    res.status(400).json({ error: 'Invalid proposal submission payload.', details: parsed.error?.flatten() });
    return;
  }

  try {
    const taskDoc = await firestoreGetDoc('tasks', parsed.data.taskId, caller.idToken);
    if (!taskDoc) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const taskStatus = String(taskDoc.status || '').toLowerCase();
    if (!OPEN_MARKETPLACE_TASK_STATUSES.has(taskStatus)) {
      res.status(400).json({
        error: `Proposals are closed for this task (current status: ${taskStatus}).`,
      });
      return;
    }
    if (String(taskDoc.clientId || '') === caller.uid) {
      res.status(403).json({ error: 'You cannot submit a proposal on your own task.' });
      return;
    }

    // Duplicate prevention check across task_proposals and legacy bids
    const [existingProps, existingBids] = await Promise.all([
      queryRelatedTaskDocs('task_proposals', 'taskId', parsed.data.taskId, caller.idToken),
      queryRelatedTaskDocs('bids', 'taskId', parsed.data.taskId, caller.idToken),
    ]);
    const activeDuplicate = [...existingProps, ...existingBids].find(
      (p) =>
        String(p.workerUid || '') === caller.uid &&
        String(p.status || '') !== 'withdrawn' &&
        String(p.status || '') !== 'rejected'
    );
    if (activeDuplicate) {
      res.status(409).json({
        error: 'You already have an active proposal for this task. Edit your existing proposal instead.',
        existingProposalId: String(activeDuplicate.proposalId || activeDuplicate.bidId || ''),
      });
      return;
    }

    const now = new Date().toISOString();
    const proposalId = `prop_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const workerDoc = caller.userDoc || {};
    const workerTitle = String(workerDoc.professionalTitle || 'Independent Specialist');
    const workerSkills =
      parsed.data.matchingSkills.length > 0
        ? parsed.data.matchingSkills
        : Array.isArray(workerDoc.skills)
        ? (workerDoc.skills as string[])
        : [];
    const workerRating = Number(workerDoc.rating || 0);
    const workerCompletedTasks = Number(workerDoc.completedTasks || 0);

    const link = await ensureEntityUniversalLink({
      entityType: 'proposal',
      entityId: proposalId,
      title: `Proposal for ${String(taskDoc.title || 'Task')}`,
      accessScope: 'participants',
      createdByUid: caller.uid,
      idToken: caller.idToken,
    }).catch(() => null);
    const canonicalUrl = link?.canonicalUrl || buildProposalUrl(proposalId);

    const proposalPayload = {
      proposalId,
      bidId: proposalId,
      taskId: parsed.data.taskId,
      taskTitle: String(taskDoc.title || ''),
      clientId: String(taskDoc.clientId || ''),
      clientName: String(taskDoc.clientName || 'Client'),
      workerUid: caller.uid,
      workerName: caller.fullName,
      workerEmail: caller.email,
      workerTitle,
      workerSkills,
      workerRating,
      workerCompletedTasks,
      amountKes: Math.round(parsed.data.amountKes),
      proposedApproach: parsed.data.proposedApproach,
      relevantExperience: parsed.data.relevantExperience,
      matchingSkills: workerSkills,
      estimatedDeliveryTime: parsed.data.estimatedDeliveryTime,
      ...(parsed.data.estimatedDeliveryDays !== undefined
        ? { estimatedDeliveryDays: Math.round(parsed.data.estimatedDeliveryDays) }
        : {}),
      comments: parsed.data.comments,
      attachmentIds: parsed.data.attachmentIds,
      status: 'submitted',
      canonicalUrl,
      ...(link?.shortUrl ? { shortUrl: link.shortUrl } : {}),
      createdAt: now,
      updatedAt: now,
    };

    const savedProposal = await firestoreSetDoc('task_proposals', proposalId, proposalPayload, caller.idToken);

    // Sync into legacy bids collection for seamless compatibility
    await firestoreSetDoc(
      'bids',
      proposalId,
      {
        bidId: proposalId,
        taskId: parsed.data.taskId,
        taskTitle: String(taskDoc.title || ''),
        workerUid: caller.uid,
        workerName: caller.fullName,
        clientId: String(taskDoc.clientId || ''),
        amountKes: Math.round(parsed.data.amountKes),
        proposal: `${parsed.data.proposedApproach}\n\nEstimated Delivery: ${parsed.data.estimatedDeliveryTime}${
          parsed.data.relevantExperience ? `\nRelevant Experience: ${parsed.data.relevantExperience}` : ''
        }`.slice(0, 3000),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      caller.idToken
    ).catch(() => undefined);

    // Increment proposalCount on task
    const nextProposalCount = Math.max(
      Number(taskDoc.proposalCount || 0) + 1,
      existingProps.length + 1
    );
    await firestorePatchFields(
      'tasks',
      parsed.data.taskId,
      {
        proposalCount: nextProposalCount,
        ...(taskStatus === 'published' ? { status: 'open_for_proposals' } : {}),
        updatedAt: now,
      },
      caller.idToken
    ).catch(() => undefined);

    await logTaskActivity({
      taskId: parsed.data.taskId,
      proposalId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: 'worker',
      action: 'PROPOSAL_SUBMITTED',
      summary: `${caller.fullName} submitted a structured proposal of KES ${Math.round(parsed.data.amountKes).toLocaleString()} (${parsed.data.estimatedDeliveryTime}).`,
      metadata: { amountKes: Math.round(parsed.data.amountKes) },
      idToken: caller.idToken,
    });

    await pushTaskNotification({
      recipientUid: String(taskDoc.clientId || ''),
      department: 'bids_assignments',
      taskId: parsed.data.taskId,
      proposalId,
      eventType: 'new_bid_received',
      title: 'New Proposal Received',
      message: `${caller.fullName} proposed KES ${Math.round(parsed.data.amountKes).toLocaleString()} (${parsed.data.estimatedDeliveryTime}) for "${String(taskDoc.title || '')}".`,
      actionUrl: canonicalUrl,
      legacyType: 'bid_update',
      idToken: caller.idToken,
    });

    // Notify client by email
    const adminToken = getCachedAdminIdToken();
    const clientUid = String(taskDoc.clientId || '');
    if (adminToken && clientUid && clientUid !== 'platform_swas' && clientUid !== 'platform_admin') {
      const clientInfo = await lookupUserEmailAndName(clientUid, adminToken);
      if (clientInfo.email) {
        void triggerAutomaticWorkflowEmail({
          toEmail: clientInfo.email,
          recipientName: clientInfo.name,
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'bids_assignments',
          eventType: 'new_bid_received',
          subject: `SWAS TASKS – New Proposal on "${String(taskDoc.title || '')}"`,
          title: 'New Proposal Received',
          greeting: `Hello ${clientInfo.name},`,
          bodyText: `${caller.fullName} submitted a proposal of KES ${Math.round(parsed.data.amountKes).toLocaleString()} with estimated delivery "${parsed.data.estimatedDeliveryTime}" for "${String(taskDoc.title || '')}".`,
          ctaLabel: 'Inspect Proposal →',
          ctaUrl: canonicalUrl,
          vars: {
            DISPLAY_NAME: clientInfo.name,
            CLIENT_NAME: clientInfo.name,
            WORKER_NAME: caller.fullName,
            TASK_TITLE: String(taskDoc.title || ''),
            TASK_ID: parsed.data.taskId,
            AMOUNT: Math.round(parsed.data.amountKes).toLocaleString(),
            CURRENCY: 'KES',
            LINK: canonicalUrl,
          },
          sourceRecord: `task_proposals/${proposalId}`,
          idempotencyKey: `prop_recv_${proposalId}`,
          triggeredByUid: caller.uid,
          triggeredByEmail: caller.email,
          idToken: caller.idToken,
        }).catch(() => undefined);
      }
    }

    res.status(201).json({ proposal: savedProposal, universalLink: link });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to submit proposal.',
    });
  }
});

const editProposalSchema = z.object({
  amountKes: z.number().min(50).max(50000000).optional(),
  proposedApproach: z.string().trim().min(15).max(4000).optional(),
  relevantExperience: z.string().trim().max(2000).optional(),
  matchingSkills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  estimatedDeliveryTime: z.string().trim().min(2).max(120).optional(),
  estimatedDeliveryDays: z.number().min(1).max(365).optional(),
  comments: z.string().trim().max(1500).optional(),
  attachmentIds: z.array(z.string().trim().min(1).max(128)).max(10).optional(),
  withdraw: z.boolean().optional(),
});

marketplaceRouter.patch('/marketplace/proposals/:proposalId', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const proposalId = String(req.params.proposalId || '').trim();
  if (!validateSafeId(proposalId)) {
    res.status(400).json({ error: 'Invalid proposal ID.' });
    return;
  }
  const parsed = editProposalSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid proposal update.', details: parsed.error.flatten() });
    return;
  }

  try {
    const existingProp = await firestoreGetDoc('task_proposals', proposalId, caller.idToken).catch(() => null);
    const existingBid = await firestoreGetDoc('bids', proposalId, caller.idToken).catch(() => null);
    const existing = existingProp || existingBid;
    if (!existing) {
      res.status(404).json({ error: 'Proposal not found.' });
      return;
    }
    if (String(existing.workerUid || '') !== caller.uid && !caller.isAdmin) {
      res.status(403).json({ error: 'Only the proposal owner can update or withdraw it.' });
      return;
    }
    const status = String(existing.status || '').toLowerCase();
    if (status !== 'submitted' && status !== 'pending') {
      res.status(409).json({
        error: `Proposal cannot be edited once review begins (current status: ${status}).`,
      });
      return;
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { updatedAt: now };
    if (parsed.data.withdraw) {
      patch.status = 'withdrawn';
    } else {
      if (parsed.data.amountKes !== undefined) patch.amountKes = Math.round(parsed.data.amountKes);
      if (parsed.data.proposedApproach !== undefined) patch.proposedApproach = parsed.data.proposedApproach;
      if (parsed.data.relevantExperience !== undefined) patch.relevantExperience = parsed.data.relevantExperience;
      if (parsed.data.matchingSkills !== undefined) patch.matchingSkills = parsed.data.matchingSkills;
      if (parsed.data.estimatedDeliveryTime !== undefined) patch.estimatedDeliveryTime = parsed.data.estimatedDeliveryTime;
      if (parsed.data.estimatedDeliveryDays !== undefined) patch.estimatedDeliveryDays = Math.round(parsed.data.estimatedDeliveryDays);
      if (parsed.data.comments !== undefined) patch.comments = parsed.data.comments;
      if (parsed.data.attachmentIds !== undefined) patch.attachmentIds = parsed.data.attachmentIds;
    }

    const updatedProp = existingProp
      ? await firestorePatchFields('task_proposals', proposalId, patch, caller.idToken)
      : patch;

    if (existingBid) {
      const bidPatch: Record<string, unknown> = { updatedAt: now };
      if (parsed.data.withdraw) bidPatch.status = 'withdrawn';
      if (parsed.data.amountKes !== undefined) bidPatch.amountKes = Math.round(parsed.data.amountKes);
      if (parsed.data.proposedApproach !== undefined) bidPatch.proposal = parsed.data.proposedApproach.slice(0, 3000);
      await firestorePatchFields('bids', proposalId, bidPatch, caller.idToken).catch(() => undefined);
    }

    await logTaskActivity({
      taskId: String(existing.taskId || ''),
      proposalId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: parsed.data.withdraw ? 'PROPOSAL_WITHDRAWN' : 'PROPOSAL_UPDATED',
      summary: parsed.data.withdraw
        ? `${caller.fullName} withdrew their proposal.`
        : `${caller.fullName} revised their proposal details.`,
      idToken: caller.idToken,
    });

    res.json({ proposal: updatedProp });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to update proposal.',
    });
  }
});

const adminProposalDecisionSchema = z.object({
  decision: z.enum(['under_review', 'shortlist', 'request_clarification', 'reject', 'approve_allocate']),
  reason: z.string().trim().max(1500).optional().default(''),
  clarificationMessage: z.string().trim().max(1500).optional().default(''),
  agreedAmountKes: z.number().min(50).max(50000000).optional(),
  deadline: z.string().trim().max(64).optional(),
  paymentArrangement: z.enum(PAYMENT_ARRANGEMENTS).optional(),
  advanceAmountKes: z.number().min(0).max(50000000).optional(),
  paymentConditions: z.string().trim().max(1000).optional(),
});

marketplaceRouter.post(
  '/admin/proposals/:proposalId/decision',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const proposalId = String(req.params.proposalId || '').trim();
    if (!validateSafeId(proposalId)) {
      res.status(400).json({ error: 'Invalid proposal ID.' });
      return;
    }
    const parsed = adminProposalDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid proposal review decision.', details: parsed.error.flatten() });
      return;
    }

    const admin = req.admin!;
    const decision = parsed.data.decision;
    if (decision === 'reject' && !parsed.data.reason.trim()) {
      res.status(400).json({ error: 'Please provide a rejection reason before rejecting a proposal.' });
      return;
    }
    if (decision === 'request_clarification' && !parsed.data.clarificationMessage.trim() && !parsed.data.reason.trim()) {
      res.status(400).json({ error: 'Please enter the clarification question for the worker.' });
      return;
    }

    try {
      const propDoc = await firestoreGetDoc('task_proposals', proposalId, admin.idToken).catch(() => null);
      const bidDoc = await firestoreGetDoc('bids', proposalId, admin.idToken).catch(() => null);
      const record = propDoc || bidDoc;
      if (!record) {
        res.status(404).json({ error: 'Proposal not found.' });
        return;
      }

      const taskId = String(record.taskId || '');
      const taskDoc = await firestoreGetDoc('tasks', taskId, admin.idToken);
      if (!taskDoc) {
        res.status(404).json({ error: 'Associated task record not found.' });
        return;
      }

      const now = new Date().toISOString();
      const workerUid = String(record.workerUid || '');
      const workerName = String(record.workerName || 'Assigned Specialist');
      const taskTitle = String(record.taskTitle || taskDoc.title || 'Task');
      const clientUid = String(record.clientId || taskDoc.clientId || '');

      if (decision === 'under_review' || decision === 'shortlist' || decision === 'request_clarification') {
        const nextProposalStatus = decision === 'shortlist' ? 'shortlisted' : 'under_review';
        if (propDoc) {
          await firestorePatchFields(
            'task_proposals',
            proposalId,
            {
              status: nextProposalStatus,
              reviewedByUid: admin.uid,
              reviewedByEmail: admin.email,
              reviewedAt: now,
              ...(parsed.data.reason ? { adminNote: parsed.data.reason } : {}),
              updatedAt: now,
            },
            admin.idToken
          );
        }

        if (decision === 'shortlist') {
          await firestorePatchFields(
            'tasks',
            taskId,
            { status: 'shortlisted', updatedAt: now },
            admin.idToken
          ).catch(() => undefined);
        } else if (String(taskDoc.status || '') === 'published' || String(taskDoc.status || '') === 'open_for_proposals') {
          await firestorePatchFields(
            'tasks',
            taskId,
            { status: 'under_proposal_review', updatedAt: now },
            admin.idToken
          ).catch(() => undefined);
        }

        const commentText =
          decision === 'request_clarification'
            ? parsed.data.clarificationMessage || parsed.data.reason
            : decision === 'shortlist'
            ? `Proposal shortlisted by ${admin.displayName}.${parsed.data.reason ? ` Note: ${parsed.data.reason}` : ''}`
            : `Proposal moved to review by ${admin.displayName}.`;
        const commentId = `cmt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'task_comments',
          commentId,
          {
            commentId,
            taskId,
            proposalId,
            authorUid: admin.uid,
            authorName: admin.displayName,
            authorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
            body: commentText,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);

        await pushTaskNotification({
          recipientUid: workerUid,
          department: 'bids_assignments',
          taskId,
          proposalId,
          eventType: decision === 'shortlist' ? 'proposal_shortlisted' : 'proposal_clarification',
          title:
            decision === 'shortlist'
              ? 'Proposal Shortlisted'
              : decision === 'request_clarification'
              ? 'Proposal Clarification Requested'
              : 'Proposal Under Review',
          message:
            decision === 'request_clarification'
              ? `Reviewer requested clarification on "${taskTitle}": ${commentText}`
              : `Your proposal for "${taskTitle}" is now ${nextProposalStatus.replace(/_/g, ' ')}.`,
          actionUrl: buildProposalUrl(proposalId),
          legacyType: 'bid_update',
          idToken: admin.idToken,
        });

        const wInfo = await lookupUserEmailAndName(workerUid, admin.idToken);
        if (wInfo.email && decision === 'shortlist') {
          const propUrl = buildProposalUrl(proposalId);
          void triggerAutomaticWorkflowEmail({
            toEmail: wInfo.email,
            recipientName: wInfo.name,
            recipientUid: workerUid,
            recipientType: 'worker',
            department: 'bids_assignments',
            eventType: 'proposal_shortlisted',
            subject: `SWAS TASKS – Proposal Shortlisted: ${taskTitle}`,
            title: 'Your Proposal Was Shortlisted',
            greeting: `Hello ${wInfo.name},`,
            bodyText: `Your proposal for "${taskTitle}" (KES ${Number(record.amountKes || 0).toLocaleString()}) has been shortlisted for final allocation review.`,
            ctaLabel: 'View Proposal →',
            ctaUrl: propUrl,
            vars: {
              DISPLAY_NAME: wInfo.name,
              TASK_TITLE: taskTitle,
              TASK_ID: taskId,
              AMOUNT: Number(record.amountKes || 0).toLocaleString(),
              CURRENCY: 'KES',
              LINK: propUrl,
            },
            sourceRecord: `task_proposals/${proposalId}`,
            idempotencyKey: `prop_short_${proposalId}`,
            triggeredByUid: admin.uid,
            triggeredByEmail: admin.email,
            idToken: admin.idToken,
          }).catch(() => undefined);
        }

        await logTaskActivity({
          taskId,
          proposalId,
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
          action: `ADMIN_PROPOSAL_${decision.toUpperCase()}`,
          summary: `${admin.displayName} marked ${workerName}'s proposal as ${nextProposalStatus}.`,
          idToken: admin.idToken,
        });

        res.json({ ok: true, status: nextProposalStatus, commentId });
        return;
      }

      if (decision === 'reject') {
        if (propDoc) {
          await firestorePatchFields(
            'task_proposals',
            proposalId,
            {
              status: 'rejected',
              rejectionReason: parsed.data.reason,
              reviewedByUid: admin.uid,
              reviewedByEmail: admin.email,
              reviewedAt: now,
              updatedAt: now,
            },
            admin.idToken
          );
        }
        if (bidDoc) {
          await firestorePatchFields(
            'bids',
            proposalId,
            { status: 'rejected', updatedAt: now },
            admin.idToken
          ).catch(() => undefined);
        }

        await pushTaskNotification({
          recipientUid: workerUid,
          department: 'bids_assignments',
          taskId,
          proposalId,
          eventType: 'bid_rejected',
          title: 'Proposal Declined',
          message: `Your proposal for "${taskTitle}" was declined. Reason: ${parsed.data.reason}`,
          actionUrl: buildPublicTaskUrl(taskId),
          legacyType: 'bid_update',
          idToken: admin.idToken,
        });

        const wInfo = await lookupUserEmailAndName(workerUid, admin.idToken);
        if (wInfo.email) {
          void triggerAutomaticWorkflowEmail({
            toEmail: wInfo.email,
            recipientName: wInfo.name,
            recipientUid: workerUid,
            recipientType: 'worker',
            department: 'bids_assignments',
            eventType: 'bid_rejected',
            subject: `SWAS TASKS – Proposal Update: ${taskTitle}`,
            title: 'Proposal Not Selected',
            greeting: `Hello ${wInfo.name},`,
            bodyText: `Your proposal of KES ${Number(record.amountKes || 0).toLocaleString()} for "${taskTitle}" was not selected. Reviewer note: ${parsed.data.reason}`,
            ctaLabel: 'Browse Open Tasks →',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
            vars: {
              DISPLAY_NAME: wInfo.name,
              TASK_TITLE: taskTitle,
              TASK_ID: taskId,
              AMOUNT: Number(record.amountKes || 0).toLocaleString(),
              CURRENCY: 'KES',
              REJECTION_REASON: parsed.data.reason,
              LINK: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
            },
            sourceRecord: `task_proposals/${proposalId}`,
            idempotencyKey: `adm_prop_rej_${proposalId}`,
            triggeredByUid: admin.uid,
            triggeredByEmail: admin.email,
            idToken: admin.idToken,
          }).catch(() => undefined);
        }

        await logTaskActivity({
          taskId,
          proposalId,
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
          action: 'ADMIN_PROPOSAL_REJECTED',
          summary: `${admin.displayName} rejected ${workerName}'s proposal: ${parsed.data.reason}`,
          idToken: admin.idToken,
        });

        res.json({ ok: true, status: 'rejected' });
        return;
      }

      // approve_allocate -> Atomic allocation WITHOUT crediting money!
      const currentPropStatus = String(record.status || '').toLowerCase();
      if (currentPropStatus === 'accepted' || currentPropStatus === 'withdrawn') {
        res.status(409).json({
          error: `Proposal cannot be allocated from status '${currentPropStatus}'.`,
        });
        return;
      }

      const agreedKes = Math.round(parsed.data.agreedAmountKes ?? Number(record.amountKes || taskDoc.budgetKes || 0));
      const arrangement = (parsed.data.paymentArrangement ||
        (PAYMENT_ARRANGEMENTS.includes(String(taskDoc.paymentArrangement) as (typeof PAYMENT_ARRANGEMENTS)[number])
          ? String(taskDoc.paymentArrangement)
          : 'post_approval')) as (typeof PAYMENT_ARRANGEMENTS)[number];
      const { advanceAmountKes, remainingBalanceKes } = computeMarketplacePaymentTerms(
        agreedKes,
        arrangement,
        parsed.data.advanceAmountKes ??
          (taskDoc.advanceAmountKes !== undefined ? Number(taskDoc.advanceAmountKes) : undefined)
      );
      const fundedAmountKes = Math.max(0, Number(taskDoc.fundedAmountKes || 0));
      const assignmentId = `asg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const deadlineStr = parsed.data.deadline || (typeof taskDoc.deadline === 'string' ? taskDoc.deadline : '');

      const assignmentPayload = {
        assignmentId,
        taskId,
        taskTitle,
        bidId: proposalId,
        proposalId,
        workerUid,
        workerName,
        clientId: clientUid || 'platform_swas',
        ...(taskDoc.clientName ? { clientName: String(taskDoc.clientName) } : {}),
        agreedAmountKes: agreedKes,
        status: 'active',
        allocationType: 'individual',
        paymentArrangement: arrangement,
        advanceAmountKes,
        remainingBalanceKes,
        advancePaidKes: 0,
        finalPaidKes: 0,
        ...(parsed.data.paymentConditions || taskDoc.paymentConditions
          ? { paymentConditions: String(parsed.data.paymentConditions || taskDoc.paymentConditions) }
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
        allocatedByUid: admin.uid,
        allocatedByEmail: admin.email,
        allocatedAt: now,
        ...(deadlineStr ? { deadline: deadlineStr } : {}),
        createdAt: now,
        updatedAt: now,
      };

      const { proposalId: _ignoredPropId, ...legacyAsgPayload } = assignmentPayload;
      void _ignoredPropId;
      await Promise.all([
        firestoreSetDoc('assignments', assignmentId, legacyAsgPayload, admin.idToken),
        firestoreSetDoc('task_assignments', assignmentId, assignmentPayload, admin.idToken),
      ]);

      if (propDoc) {
        await firestorePatchFields(
          'task_proposals',
          proposalId,
          {
            status: 'accepted',
            assignmentId,
            reviewedByUid: admin.uid,
            reviewedByEmail: admin.email,
            reviewedAt: now,
            updatedAt: now,
          },
          admin.idToken
        );
      }
      if (bidDoc) {
        await firestorePatchFields(
          'bids',
          proposalId,
          { status: 'accepted', updatedAt: now },
          admin.idToken
        ).catch(() => undefined);
      }

      await firestorePatchFields(
        'tasks',
        taskId,
        {
          status: 'assigned',
          assignedWorkerUid: workerUid,
          assignedWorkerName: workerName,
          assignedAt: now,
          updatedAt: now,
        },
        admin.idToken
      ).catch(() => undefined);

      // Reject competing open proposals on the same task
      const [otherProps, otherBids] = await Promise.all([
        queryRelatedTaskDocs('task_proposals', 'taskId', taskId, admin.idToken),
        queryRelatedTaskDocs('bids', 'taskId', taskId, admin.idToken),
      ]);

      const rejectedWorkers = new Map<string, { id: string; workerUid: string; amountKes: number }>();
      for (const op of [...otherProps, ...otherBids]) {
        const oid = String(op.proposalId || op.bidId || op.id || '');
        const st = String(op.status || '').toLowerCase();
        if (
          oid &&
          oid !== proposalId &&
          (st === 'submitted' || st === 'pending' || st === 'under_review' || st === 'shortlisted')
        ) {
          rejectedWorkers.set(oid, {
            id: oid,
            workerUid: String(op.workerUid || ''),
            amountKes: Number(op.amountKes || 0),
          });
        }
      }

      for (const [oid, meta] of rejectedWorkers.entries()) {
        await Promise.all([
          firestorePatchFields(
            'task_proposals',
            oid,
            {
              status: 'rejected',
              rejectionReason: 'Another qualified proposal was allocated for this task.',
              updatedAt: now,
            },
            admin.idToken
          ).catch(() => undefined),
          firestorePatchFields('bids', oid, { status: 'rejected', updatedAt: now }, admin.idToken).catch(
            () => undefined
          ),
        ]);
        if (meta.workerUid) {
          const loseInfo = await lookupUserEmailAndName(meta.workerUid, admin.idToken);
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
            idToken: admin.idToken,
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
              bodyText: `Another applicant was allocated to "${taskTitle}". Browse new open opportunities in your Worker Marketplace.`,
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
              idempotencyKey: `adm_prop_autoclose_${oid}`,
              triggeredByUid: admin.uid,
              triggeredByEmail: admin.email,
              idToken: admin.idToken,
            }).catch(() => undefined);
          }
        }
      }

      const workspaceLink = await ensureEntityUniversalLink({
        entityType: 'assignment',
        entityId: assignmentId,
        title: `${taskTitle} – Delivery Workspace`,
        accessScope: 'participants',
        createdByUid: admin.uid,
        idToken: admin.idToken,
      }).catch(() => null);
      const workspaceUrl = workspaceLink?.canonicalUrl || buildAssignmentWorkspaceUrl(assignmentId);

      // Notify Winning Worker & Client
      const [winInfo, clientInfo] = await Promise.all([
        lookupUserEmailAndName(workerUid, admin.idToken),
        lookupUserEmailAndName(clientUid, admin.idToken),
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
          message: `You were allocated "${taskTitle}" (KES ${agreedKes.toLocaleString()}). Open the Delivery Workspace to begin.`,
          actionUrl: workspaceUrl,
          legacyType: 'assignment_update',
          idToken: admin.idToken,
        }),
        clientUid && clientUid !== 'platform_swas' && clientUid !== 'platform_admin'
          ? pushTaskNotification({
              recipientUid: clientUid,
              department: 'bids_assignments',
              taskId,
              assignmentId,
              proposalId,
              eventType: 'new_task_assignment',
              title: 'Worker Allocated to Your Task',
              message: `${workerName} has been allocated to "${taskTitle}" (KES ${agreedKes.toLocaleString()}). Track progress in the Delivery Workspace.`,
              actionUrl: workspaceUrl,
              legacyType: 'assignment_update',
              idToken: admin.idToken,
            })
          : Promise.resolve(),
      ]);

      if (winInfo.email) {
        const emailVars = {
          DISPLAY_NAME: winInfo.name,
          WORKER_NAME: winInfo.name,
          CLIENT_NAME: String(taskDoc.clientName || clientInfo.name || 'Client'),
          TASK_TITLE: taskTitle,
          TASK_ID: taskId,
          AMOUNT: agreedKes.toLocaleString(),
          CURRENCY: 'KES',
          SUBMISSION_DEADLINE: deadlineStr || 'As scheduled',
          LINK: workspaceUrl,
        };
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
          bodyText: `Your proposal for "${taskTitle}" (KES ${agreedKes.toLocaleString()}) has been approved and allocated. Open your Delivery Workspace to begin working.`,
          ctaLabel: 'Open Delivery Workspace →',
          ctaUrl: workspaceUrl,
          vars: emailVars,
          sourceRecord: `task_proposals/${proposalId}`,
          idempotencyKey: `adm_prop_acc_${proposalId}`,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
        }).catch(() => undefined);
      }

      if (clientInfo.email) {
        void triggerAutomaticWorkflowEmail({
          toEmail: clientInfo.email,
          recipientName: clientInfo.name,
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'bids_assignments',
          eventType: 'new_task_assignment',
          subject: `SWAS TASKS – Worker Assigned to "${taskTitle}"`,
          title: 'Worker Assigned to Your Task',
          greeting: `Hello ${clientInfo.name},`,
          bodyText: `${workerName} has been officially allocated to "${taskTitle}" at an agreed rate of KES ${agreedKes.toLocaleString()}. Use the Delivery Workspace to inspect progress and uploaded files.`,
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
          idempotencyKey: `adm_asg_client_${assignmentId}`,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
        }).catch(() => undefined);
      }

      await logTaskActivity({
        taskId,
        assignmentId,
        proposalId,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
        action: 'ADMIN_PROPOSAL_ALLOCATED',
        summary: `${admin.displayName} approved proposal and allocated "${taskTitle}" to ${workerName} (KES ${agreedKes.toLocaleString()}).`,
        metadata: { assignmentId, workerUid, agreedAmountKes: agreedKes },
        idToken: admin.idToken,
      });

      res.status(201).json({
        ok: true,
        assignment: assignmentPayload,
        universalLink: workspaceLink,
        rejectedCount: rejectedWorkers.size,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process proposal decision.',
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 4. DOCUMENT METADATA, VERSIONING & PROTECTED DOWNLOADS
// ---------------------------------------------------------------------------

const registerDocumentSchema = z.object({
  docId: z.string().trim().min(4).max(128).optional(),
  category: z.enum([
    'task_reference',
    'proposal_attachment',
    'deliverable_submission',
    'dispute_evidence',
  ]),
  taskId: z.string().trim().min(1).max(128),
  proposalId: z.string().trim().max(128).optional(),
  assignmentId: z.string().trim().max(128).optional(),
  submissionId: z.string().trim().max(128).optional(),
  replacesDocId: z.string().trim().max(128).optional(),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(160).optional().default('application/octet-stream'),
  sizeBytes: z.number().min(1).max(104857600),
  storagePath: z.string().trim().min(3).max(500),
  storageUrl: z.string().trim().min(10).max(2000),
  sha256: z.string().trim().max(128).optional(),
  magicHeaderHex: z.string().trim().max(64).optional(),
});

marketplaceRouter.post('/marketplace/documents', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const parsed = registerDocumentSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.taskId)) {
    res.status(400).json({ error: 'Invalid document upload metadata.', details: parsed.error?.flatten() });
    return;
  }

  const { safeName, extension } = sanitizeDocumentFileName(parsed.data.fileName);
  if (!ALLOWED_DOCUMENT_EXTENSIONS.has(extension)) {
    res.status(400).json({
      error: `Unsupported file type ".${extension || 'unknown'}". Allowed: PDF, DOC, DOCX, XLS, XLSX, CSV, TXT, JPG, PNG, ZIP.`,
    });
    return;
  }
  if (!validateMimeForExtension(extension, parsed.data.mimeType)) {
    res.status(400).json({ error: 'MIME type does not match the uploaded file extension.' });
    return;
  }
  if (!validateMagicHeaderHex(extension, parsed.data.magicHeaderHex)) {
    res.status(400).json({ error: 'File signature failed security validation.' });
    return;
  }
  if (!isTrustedFirebaseStorageUrl(parsed.data.storageUrl)) {
    res.status(400).json({ error: 'Invalid storage host. Documents must reside in SWAS TASKS Firebase Storage.' });
    return;
  }

  try {
    const maxBytes = await getConfiguredMaxDocSizeBytes(caller.idToken);
    if (parsed.data.sizeBytes > maxBytes) {
      res.status(400).json({
        error: `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
      });
      return;
    }

    let version = 1;
    if (parsed.data.replacesDocId && validateSafeId(parsed.data.replacesDocId)) {
      const prevDoc = await firestoreGetDoc('task_documents', parsed.data.replacesDocId, caller.idToken).catch(() => null);
      if (prevDoc) {
        if (!caller.isAdmin && String(prevDoc.uploadedByUid || '') !== caller.uid) {
          res.status(403).json({ error: 'Only the uploader or an admin can replace a document version.' });
          return;
        }
        version = Number(prevDoc.version || 1) + 1;
      }
    }

    const docId =
      parsed.data.docId && validateSafeId(parsed.data.docId)
        ? parsed.data.docId
        : `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();

    const docRecord = {
      docId,
      category: parsed.data.category,
      taskId: parsed.data.taskId,
      ...(parsed.data.proposalId ? { proposalId: parsed.data.proposalId } : {}),
      ...(parsed.data.assignmentId ? { assignmentId: parsed.data.assignmentId } : {}),
      ...(parsed.data.submissionId ? { submissionId: parsed.data.submissionId } : {}),
      ...(parsed.data.replacesDocId ? { replacesDocId: parsed.data.replacesDocId } : {}),
      version,
      fileName: safeName,
      extension,
      mimeType: parsed.data.mimeType,
      sizeBytes: Math.round(parsed.data.sizeBytes),
      storagePath: parsed.data.storagePath.replace(/\.\.+/g, ''),
      storageUrl: parsed.data.storageUrl,
      ...(parsed.data.sha256 ? { sha256: parsed.data.sha256 } : {}),
      uploadedByUid: caller.uid,
      uploadedByName: caller.fullName,
      uploadedByRole: caller.role,
      accessScope:
        parsed.data.category === 'task_reference' ? 'authenticated' : 'participants',
      canonicalUrl: buildDocumentUrl(docId),
      createdAt: now,
      updatedAt: now,
    };

    const saved = await firestoreSetDoc('task_documents', docId, docRecord, caller.idToken);

    if (parsed.data.replacesDocId && validateSafeId(parsed.data.replacesDocId)) {
      await firestorePatchFields(
        'task_documents',
        parsed.data.replacesDocId,
        { replacedByDocId: docId, isSuperseded: true, updatedAt: now },
        caller.idToken
      ).catch(() => undefined);
    }

    const link = await ensureEntityUniversalLink({
      entityType: 'document',
      entityId: docId,
      title: safeName,
      accessScope: 'participants',
      createdByUid: caller.uid,
      idToken: caller.idToken,
    }).catch(() => null);

    await logTaskActivity({
      taskId: parsed.data.taskId,
      assignmentId: parsed.data.assignmentId,
      proposalId: parsed.data.proposalId,
      documentId: docId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: 'DOCUMENT_UPLOADED',
      summary: `${caller.fullName} uploaded ${safeName} (v${version}, ${parsed.data.category.replace(/_/g, ' ')}).`,
      metadata: { sizeBytes: docRecord.sizeBytes, extension, version },
      idToken: caller.idToken,
    });

    res.status(201).json({ document: saved, universalLink: link });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to register document metadata.',
    });
  }
});

async function authorizeDocumentAccess(
  docRecord: Record<string, unknown>,
  caller: VerifiedCaller
): Promise<boolean> {
  if (caller.isAdmin) return true;
  if (String(docRecord.uploadedByUid || '') === caller.uid) return true;

  const taskId = String(docRecord.taskId || '');
  const task = taskId
    ? await firestoreGetDoc('tasks', taskId, caller.idToken).catch(() => null)
    : null;
  if (task && String(task.clientId || '') === caller.uid) return true;

  const category = String(docRecord.category || '');
  if (
    category === 'task_reference' &&
    task &&
    OPEN_MARKETPLACE_TASK_STATUSES.has(String(task.status || '').toLowerCase())
  ) {
    return true;
  }

  const assignmentId = String(docRecord.assignmentId || '');
  if (assignmentId) {
    const asg =
      (await firestoreGetDoc('assignments', assignmentId, caller.idToken).catch(() => null)) ||
      (await firestoreGetDoc('task_assignments', assignmentId, caller.idToken).catch(() => null));
    if (asg) {
      if (
        String(asg.workerUid || '') === caller.uid ||
        String(asg.clientId || '') === caller.uid ||
        (Array.isArray(asg.teamMemberUids) && asg.teamMemberUids.includes(caller.uid))
      ) {
        return true;
      }
    }
  }

  const proposalId = String(docRecord.proposalId || '');
  if (proposalId) {
    const prop =
      (await firestoreGetDoc('task_proposals', proposalId, caller.idToken).catch(() => null)) ||
      (await firestoreGetDoc('bids', proposalId, caller.idToken).catch(() => null));
    if (
      prop &&
      (String(prop.workerUid || '') === caller.uid || String(prop.clientId || '') === caller.uid)
    ) {
      return true;
    }
  }

  return false;
}

marketplaceRouter.get('/marketplace/documents', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const assignmentId = typeof req.query.assignmentId === 'string' ? req.query.assignmentId.trim() : '';
  const proposalId = typeof req.query.proposalId === 'string' ? req.query.proposalId.trim() : '';
  const taskId = typeof req.query.taskId === 'string' ? req.query.taskId.trim() : '';

  try {
    let rawDocs: Array<Record<string, unknown>> = [];
    if (assignmentId) {
      rawDocs = await queryRelatedTaskDocs('task_documents', 'assignmentId', assignmentId, caller.idToken);
    } else if (proposalId) {
      rawDocs = await queryRelatedTaskDocs('task_documents', 'proposalId', proposalId, caller.idToken);
    } else if (taskId) {
      rawDocs = await queryRelatedTaskDocs('task_documents', 'taskId', taskId, caller.idToken);
    } else if (caller.isAdmin) {
      rawDocs = await firestoreListCollection('task_documents', caller.idToken, 200);
    } else {
      rawDocs = await queryRelatedTaskDocs('task_documents', 'uploadedByUid', caller.uid, caller.idToken);
    }

    const authorized: Array<Record<string, unknown>> = [];
    for (const d of rawDocs) {
      if (await authorizeDocumentAccess(d, caller)) {
        authorized.push(d);
      }
    }
    authorized.sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    res.json({ documents: authorized });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to list documents.',
    });
  }
});

marketplaceRouter.get('/marketplace/documents/:docId', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const docId = String(req.params.docId || '').trim();
  if (!validateSafeId(docId)) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }

  try {
    const docRecord = await firestoreGetDoc('task_documents', docId, caller.idToken);
    if (!docRecord) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const allowed = await authorizeDocumentAccess(docRecord, caller);
    if (!allowed) {
      res.status(403).json({ error: 'You do not have permission to view or download this document.' });
      return;
    }
    res.json({ document: docRecord });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to inspect document.',
    });
  }
});

marketplaceRouter.get('/marketplace/documents/:docId/download', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const docId = String(req.params.docId || '').trim();
  if (!validateSafeId(docId)) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }

  try {
    const docRecord = await firestoreGetDoc('task_documents', docId, caller.idToken);
    if (!docRecord) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const allowed = await authorizeDocumentAccess(docRecord, caller);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied for this document.' });
      return;
    }
    const url = String(docRecord.storageUrl || '');
    if (!isTrustedFirebaseStorageUrl(url)) {
      res.status(400).json({ error: 'Document storage location is invalid.' });
      return;
    }
    res.json({
      document: docRecord,
      downloadUrl: url,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to prepare document download.',
    });
  }
});

// ---------------------------------------------------------------------------
// 5. TASK DELIVERY WORKSPACE, COMMENTS & CLIENT / ADMIN REVIEWS
// ---------------------------------------------------------------------------

marketplaceRouter.get('/marketplace/assignments/:assignmentId/workspace', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const assignmentId = String(req.params.assignmentId || '').trim();
  if (!validateSafeId(assignmentId)) {
    res.status(400).json({ error: 'Invalid assignment ID.' });
    return;
  }

  try {
    const access = await resolveAssignmentParticipantAccess(assignmentId, caller);
    if (!access.assignment) {
      res.status(404).json({ error: 'Assignment workspace not found.' });
      return;
    }
    if (!access.allowed) {
      res.status(403).json({
        error: 'Only the assigned worker, task owner client, or authorized administrators can access this workspace.',
      });
      return;
    }

    const taskId = String(access.assignment.taskId || '');
    const [
      submissionsLegacy,
      submissionsCanonical,
      asgDocs,
      taskDocs,
      reviews,
      comments,
      activityLogs,
      universalLinkRes,
    ] = await Promise.all([
      queryRelatedTaskDocs('work_submissions', 'assignmentId', assignmentId, caller.idToken),
      queryRelatedTaskDocs('task_submissions', 'assignmentId', assignmentId, caller.idToken),
      queryRelatedTaskDocs('task_documents', 'assignmentId', assignmentId, caller.idToken),
      taskId ? queryRelatedTaskDocs('task_documents', 'taskId', taskId, caller.idToken) : Promise.resolve([]),
      queryRelatedTaskDocs('task_reviews', 'assignmentId', assignmentId, caller.idToken),
      queryRelatedTaskDocs('task_comments', 'assignmentId', assignmentId, caller.idToken),
      queryRelatedTaskDocs('task_activity_logs', 'assignmentId', assignmentId, caller.idToken),
      resolveUniversalLink({
        entityType: 'assignment',
        entityId: assignmentId,
        idToken: caller.idToken,
        trackOpen: false,
      }).catch(() => null),
    ]);

    const mergedSubMap = new Map<string, Record<string, unknown>>();
    for (const s of submissionsLegacy) mergedSubMap.set(String(s.submissionId || s.id || ''), s);
    for (const s of submissionsCanonical) mergedSubMap.set(String(s.submissionId || s.id || ''), s);
    const submissions = Array.from(mergedSubMap.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

    const docMap = new Map<string, Record<string, unknown>>();
    for (const d of [...taskDocs, ...asgDocs]) {
      if (
        String(d.assignmentId || '') === assignmentId ||
        String(d.category || '') === 'task_reference' ||
        caller.isAdmin ||
        String(d.uploadedByUid || '') === caller.uid
      ) {
        docMap.set(String(d.docId || d.id || ''), d);
      }
    }

    res.json({
      assignment: access.assignment,
      task: access.task,
      submissions,
      documents: Array.from(docMap.values()).sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      ),
      reviews: reviews.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
      comments: comments.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))),
      activityLogs: activityLogs.sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      ),
      universalLink: universalLinkRes && universalLinkRes.ok ? universalLinkRes.link : null,
      viewerRole: caller.role,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load assignment workspace.',
    });
  }
});

const workspaceStatusSchema = z.object({
  status: z.enum(['in_progress', 'disputed', 'cancelled']),
  note: z.string().trim().max(1000).optional().default(''),
});

marketplaceRouter.patch('/marketplace/assignments/:assignmentId/status', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const assignmentId = String(req.params.assignmentId || '').trim();
  if (!validateSafeId(assignmentId)) {
    res.status(400).json({ error: 'Invalid assignment ID.' });
    return;
  }
  const parsed = workspaceStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status update payload.' });
    return;
  }

  try {
    const access = await resolveAssignmentParticipantAccess(assignmentId, caller);
    if (!access.assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }
    if (!access.allowed) {
      res.status(403).json({ error: 'Not authorized to update this assignment.' });
      return;
    }

    const asg = access.assignment;
    const now = new Date().toISOString();
    const target = parsed.data.status;

    if (target === 'in_progress') {
      if (caller.role !== 'worker' && !caller.isAdmin) {
        res.status(403).json({ error: 'Only the assigned worker can mark work in progress.' });
        return;
      }
      await Promise.all([
        firestorePatchFields(
          'assignments',
          assignmentId,
          { supervisionStatus: 'in_progress', updatedAt: now },
          caller.idToken
        ),
        firestorePatchFields(
          'task_assignments',
          assignmentId,
          { supervisionStatus: 'in_progress', updatedAt: now },
          caller.idToken
        ).catch(() => undefined),
        asg.taskId
          ? firestorePatchFields(
              'tasks',
              String(asg.taskId),
              { status: 'in_progress', updatedAt: now },
              caller.idToken
            ).catch(() => undefined)
          : Promise.resolve(),
      ]);
    } else if (target === 'disputed') {
      if (!parsed.data.note.trim()) {
        res.status(400).json({ error: 'Please explain the reason for opening a dispute.' });
        return;
      }
      const disputeId = `dsp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await Promise.all([
        firestorePatchFields(
          'assignments',
          assignmentId,
          { status: 'disputed', disputeReason: parsed.data.note, updatedAt: now },
          caller.idToken
        ),
        firestorePatchFields(
          'task_assignments',
          assignmentId,
          { status: 'disputed', disputeReason: parsed.data.note, updatedAt: now },
          caller.idToken
        ).catch(() => undefined),
        asg.taskId
          ? firestorePatchFields(
              'tasks',
              String(asg.taskId),
              { status: 'disputed', updatedAt: now },
              caller.idToken
            ).catch(() => undefined)
          : Promise.resolve(),
        firestoreSetDoc(
          'disputes',
          disputeId,
          {
            disputeId,
            assignmentId,
            taskId: String(asg.taskId || ''),
            taskTitle: String(asg.taskTitle || ''),
            openedByUid: caller.uid,
            openedByRole: caller.role === 'client' ? 'client' : 'worker',
            reason: parsed.data.note,
            status: 'open',
            createdAt: now,
            updatedAt: now,
          },
          caller.idToken
        ).catch(() => undefined),
      ]);
      await ensureEntityUniversalLink({
        entityType: 'dispute',
        entityId: disputeId,
        title: `Dispute – ${String(asg.taskTitle || assignmentId)}`,
        accessScope: 'participants',
        createdByUid: caller.uid,
        idToken: caller.idToken,
      }).catch(() => undefined);
    } else if (target === 'cancelled') {
      if (caller.role !== 'client' && !caller.isAdmin) {
        res.status(403).json({ error: 'Only the client or an administrator can cancel an assignment.' });
        return;
      }
      await Promise.all([
        firestorePatchFields(
          'assignments',
          assignmentId,
          { status: 'cancelled', updatedAt: now },
          caller.idToken
        ),
        firestorePatchFields(
          'task_assignments',
          assignmentId,
          { status: 'cancelled', updatedAt: now },
          caller.idToken
        ).catch(() => undefined),
        asg.taskId
          ? firestorePatchFields(
              'tasks',
              String(asg.taskId),
              { status: 'cancelled', updatedAt: now },
              caller.idToken
            ).catch(() => undefined)
          : Promise.resolve(),
      ]);
    }

    await logTaskActivity({
      taskId: String(asg.taskId || ''),
      assignmentId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: `ASSIGNMENT_STATUS_${target.toUpperCase()}`,
      summary: `${caller.fullName} updated assignment status to ${target.replace(/_/g, ' ')}.${parsed.data.note ? ` Note: ${parsed.data.note}` : ''}`,
      idToken: caller.idToken,
    });

    res.json({ ok: true, status: target });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to update assignment status.',
    });
  }
});

const commentSchema = z.object({
  taskId: z.string().trim().min(1).max(128),
  assignmentId: z.string().trim().max(128).optional(),
  proposalId: z.string().trim().max(128).optional(),
  body: z.string().trim().min(1).max(2000),
});

marketplaceRouter.post('/marketplace/comments', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const parsed = commentSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.taskId)) {
    res.status(400).json({ error: 'Invalid comment payload.' });
    return;
  }

  try {
    if (parsed.data.assignmentId) {
      const access = await resolveAssignmentParticipantAccess(parsed.data.assignmentId, caller);
      if (!access.allowed) {
        res.status(403).json({ error: 'Not authorized to comment on this assignment workspace.' });
        return;
      }
    }

    const now = new Date().toISOString();
    const commentId = `cmt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const saved = await firestoreSetDoc(
      'task_comments',
      commentId,
      {
        commentId,
        taskId: parsed.data.taskId,
        ...(parsed.data.assignmentId ? { assignmentId: parsed.data.assignmentId } : {}),
        ...(parsed.data.proposalId ? { proposalId: parsed.data.proposalId } : {}),
        authorUid: caller.uid,
        authorName: caller.fullName,
        authorRole: caller.role,
        body: parsed.data.body,
        createdAt: now,
      },
      caller.idToken
    );

    await logTaskActivity({
      taskId: parsed.data.taskId,
      assignmentId: parsed.data.assignmentId,
      proposalId: parsed.data.proposalId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: 'WORKSPACE_COMMENT_ADDED',
      summary: `${caller.fullName}: ${parsed.data.body.slice(0, 160)}`,
      idToken: caller.idToken,
    });

    res.status(201).json({ comment: saved });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to post workspace comment.',
    });
  }
});

const workspaceReviewSchema = z.object({
  assignmentId: z.string().trim().min(1).max(128),
  submissionId: z.string().trim().max(128).optional(),
  decision: z.enum(['approve', 'corrections_requested', 'reject', 'mark_completed']),
  notes: z.string().trim().max(1500).optional().default(''),
});

marketplaceRouter.post('/marketplace/reviews', async (req, res: Response) => {
  const authRes = await authenticateCaller(req, true);
  if (!authRes.ok || !authRes.caller) {
    res.status(authRes.ok ? 401 : authRes.status).json({ error: authRes.ok ? 'Unauthorized' : authRes.error });
    return;
  }
  const { caller } = authRes;
  const parsed = workspaceReviewSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.assignmentId)) {
    res.status(400).json({ error: 'Invalid review decision payload.' });
    return;
  }

  const { assignmentId, decision, notes } = parsed.data;
  if ((decision === 'corrections_requested' || decision === 'reject') && !notes.trim()) {
    res.status(400).json({ error: 'Reviewer feedback notes are required when requesting corrections or rejecting.' });
    return;
  }

  try {
    const access = await resolveAssignmentParticipantAccess(assignmentId, caller);
    if (!access.assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }
    const asg = access.assignment;
    const isClientOwner = caller.role === 'client' && String(asg.clientId || '') === caller.uid;
    const isAuthorizedAdmin =
      caller.isAdmin &&
      Boolean(
        caller.adminDoc &&
          hasJobPermission(
            caller.adminDoc as unknown as Parameters<typeof hasJobPermission>[0],
            'job.approve'
          )
      );

    if (!isClientOwner && !isAuthorizedAdmin) {
      res.status(403).json({
        error: 'Only the task owner client or an authorized administrator can submit a deliverable review.',
      });
      return;
    }

    const now = new Date().toISOString();
    const taskId = String(asg.taskId || '');
    const taskTitle = String(asg.taskTitle || access.task?.title || 'Task');
    const workerUid = String(asg.workerUid || '');
    const clientUid = String(asg.clientId || '');

    const subs = await queryRelatedTaskDocs('work_submissions', 'assignmentId', assignmentId, caller.idToken);
    subs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const targetSubId =
      parsed.data.submissionId && validateSafeId(parsed.data.submissionId)
        ? parsed.data.submissionId
        : subs[0]
        ? String(subs[0].submissionId || subs[0].id || '')
        : '';

    const reviewId = `rev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const reviewRecord = await firestoreSetDoc(
      'task_reviews',
      reviewId,
      {
        reviewId,
        assignmentId,
        taskId,
        ...(targetSubId ? { submissionId: targetSubId } : {}),
        reviewerUid: caller.uid,
        reviewerName: caller.fullName,
        reviewerRole: caller.role,
        decision,
        notes,
        adminOverride: caller.isAdmin && String(asg.clientId || '') !== caller.uid,
        createdAt: now,
      },
      caller.idToken
    );

    const nextSubStatus =
      decision === 'approve' || decision === 'mark_completed'
        ? 'approved'
        : decision === 'corrections_requested'
        ? 'revision_requested'
        : 'rejected';
    const nextAsgStatus =
      decision === 'mark_completed'
        ? 'completed'
        : decision === 'approve'
        ? 'approved'
        : decision === 'corrections_requested'
        ? 'revision_requested'
        : 'disputed';
    const nextSupervisionStatus =
      decision === 'approve' || decision === 'mark_completed'
        ? 'approved'
        : decision === 'corrections_requested'
        ? 'corrections_requested'
        : 'rejected';
    const nextTaskStatus =
      decision === 'mark_completed'
        ? 'completed'
        : decision === 'approve'
        ? 'approved'
        : decision === 'corrections_requested'
        ? 'corrections_requested'
        : 'disputed';

    if (targetSubId) {
      await Promise.all([
        firestorePatchFields(
          'work_submissions',
          targetSubId,
          { status: nextSubStatus, reviewerNote: notes, updatedAt: now },
          caller.idToken
        ).catch(() => undefined),
        firestorePatchFields(
          'task_submissions',
          targetSubId,
          { status: nextSubStatus, reviewerNote: notes, updatedAt: now },
          caller.idToken
        ).catch(() => undefined),
      ]);
    }

    const asgPatch = {
      status: nextAsgStatus,
      supervisionStatus: nextSupervisionStatus,
      ...(notes ? { correctionNotes: notes } : {}),
      ...(decision === 'reject' ? { disputeReason: notes } : {}),
      reviewedByUid: caller.uid,
      reviewedAt: now,
      ...(decision === 'approve' || decision === 'mark_completed'
        ? { approvedByUid: caller.uid, approvedAt: now }
        : {}),
      updatedAt: now,
    };

    await Promise.all([
      firestorePatchFields('assignments', assignmentId, asgPatch, caller.idToken),
      firestorePatchFields('task_assignments', assignmentId, asgPatch, caller.idToken).catch(
        () => undefined
      ),
      taskId
        ? firestorePatchFields(
            'tasks',
            taskId,
            { status: nextTaskStatus, updatedAt: now },
            caller.idToken
          ).catch(() => undefined)
        : Promise.resolve(),
    ]);

    if (notes.trim()) {
      const commentId = `cmt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'task_comments',
        commentId,
        {
          commentId,
          taskId,
          assignmentId,
          authorUid: caller.uid,
          authorName: caller.fullName,
          authorRole: caller.role,
          body: `[Review · ${decision.replace(/_/g, ' ')}] ${notes}`,
          createdAt: now,
        },
        caller.idToken
      ).catch(() => undefined);
    }

    if ((decision === 'approve' || decision === 'mark_completed') && clientUid && taskId) {
      await processReferralQualificationReward({
        clientUid,
        taskId,
        taskTitle,
        idToken: caller.idToken,
      }).catch(() => undefined);
    }

    const workspaceUrl = buildAssignmentWorkspaceUrl(assignmentId);

    if (workerUid) {
      await pushTaskNotification({
        recipientUid: workerUid,
        department: 'bids_assignments',
        taskId,
        assignmentId,
        eventType:
          decision === 'mark_completed'
            ? 'task_completed'
            : decision === 'approve'
            ? 'work_approved'
            : 'correction_requested',
        title:
          decision === 'mark_completed'
            ? 'Task Completed & Approved'
            : decision === 'approve'
            ? 'Deliverables Approved'
            : decision === 'corrections_requested'
            ? 'Corrections Requested on Deliverables'
            : 'Deliverable Rejected',
        message: `"${taskTitle}" marked ${decision.replace(/_/g, ' ')} by ${caller.fullName}.${notes ? ` Notes: ${notes}` : ''}`,
        actionUrl: workspaceUrl,
        legacyType: 'assignment_update',
        idToken: caller.idToken,
      });

      const adminToken = getCachedAdminIdToken() || (caller.isAdmin ? caller.idToken : undefined);
      const workerInfo = await lookupUserEmailAndName(workerUid, adminToken);
      if (workerInfo.email) {
        const emailEventType =
          decision === 'mark_completed'
            ? 'task_completed'
            : decision === 'approve'
            ? 'work_approved'
            : 'correction_requested';
        void triggerAutomaticWorkflowEmail({
          toEmail: workerInfo.email,
          recipientName: workerInfo.name,
          recipientUid: workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: emailEventType,
          subject: `SWAS TASKS – ${decision === 'mark_completed' ? 'Task Completed' : decision === 'approve' ? 'Deliverable Approved' : 'Revision Requested'}: ${taskTitle}`,
          title:
            decision === 'mark_completed'
              ? 'Task Completed'
              : decision === 'approve'
              ? 'Deliverables Approved'
              : 'Corrections Requested',
          greeting: `Hello ${workerInfo.name},`,
          bodyText: `${caller.fullName} reviewed deliverables for "${taskTitle}" and marked it '${decision.replace(/_/g, ' ')}'.${notes ? ` Feedback: ${notes}` : ''}`,
          ctaLabel: 'Open Delivery Workspace →',
          ctaUrl: workspaceUrl,
          vars: {
            DISPLAY_NAME: workerInfo.name,
            WORKER_NAME: workerInfo.name,
            CLIENT_NAME: String(asg.clientName || caller.fullName),
            TASK_TITLE: taskTitle,
            TASK_ID: taskId,
            AMOUNT: Number(asg.agreedAmountKes || 0).toLocaleString(),
            CURRENCY: 'KES',
            LINK: workspaceUrl,
          },
          sourceRecord: `task_reviews/${reviewId}`,
          idempotencyKey: `wk_rev_${reviewId}`,
          triggeredByUid: caller.uid,
          triggeredByEmail: caller.email,
          idToken: caller.idToken,
        }).catch(() => undefined);
      }
    }

    await logTaskActivity({
      taskId,
      assignmentId,
      actorUid: caller.uid,
      actorEmail: caller.email,
      actorRole: caller.role,
      action: `DELIVERABLE_REVIEW_${decision.toUpperCase()}`,
      summary: `${caller.fullName} marked deliverables as ${decision.replace(/_/g, ' ')}.`,
      metadata: { decision, reviewId },
      idToken: caller.idToken,
    });

    res.json({
      ok: true,
      review: reviewRecord,
      assignmentStatus: nextAsgStatus,
      taskStatus: nextTaskStatus,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to submit deliverable review.',
    });
  }
});

// ---------------------------------------------------------------------------
// 6. DEADLINE REMINDERS & CONTROL CENTRE MARKETPLACE MONITORING (MODULE 13)
// ---------------------------------------------------------------------------

marketplaceRouter.post(
  '/marketplace/deadline-reminders',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const summary = await dispatchDeadlineReminders({
        adminUid: req.admin!.uid,
        adminEmail: req.admin!.email,
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true, ...summary });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process deadline reminders.',
      });
    }
  }
);

marketplaceRouter.get(
  '/admin/marketplace/monitoring',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const snapshot = await computeMarketplaceMonitoring(req.admin!.idToken);
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load marketplace monitoring telemetry.',
      });
    }
  }
);

// Export unused helper cleanly if needed by tests
export { firestoreDeleteDoc, firestoreQueryByField, OFFICIAL_PLATFORM_URL };
