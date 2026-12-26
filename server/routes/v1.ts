import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { z } from 'zod';
import {
  firebaseConfig,
  getMessagingStatus,
  getPaymentGatewayStatus,
  serverConfig,
} from '../config.ts';
import { getAdminAuthStatus, verifyFirebaseIdToken } from '../firebaseAuth.ts';
import {
  addClientInternalNote,
  getClientVerificationAndActivityHistory,
  resendClientFirebaseVerificationEmail,
  sendClientPasswordResetEmail,
  syncClientAuthStatus,
  updateClientPermittedProfile,
} from '../services/clientAccountService.ts';
import {
  type AtomicWriteOperation,
  FirestoreRestError,
  firestoreCommitWrites,
  firestoreDeleteDoc,
  firestoreGetDoc,
  firestoreGetDocWithMeta,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  EMAIL_PERMISSIONS,
  FINANCE_PERMISSIONS,
  JOB_PERMISSIONS,
  hasEmailPermission,
  hasJobPermission,
  hashApiKey,
  hashInvitationToken,
  isEmailLocked,
  recordFailedAttempt,
  requireAdminAuth,
  requireDeptInvitationManager,
  requireEmailPermission,
  requireJobPermission,
  requirePermission,
  requireStaffManager,
  requireSuperAdmin,
  resolveScopedDepartment,
  type AuthenticatedRequest,
  type JobPermissionKey,
} from '../middleware/auth.ts';
import { authAttemptRateLimiter } from '../middleware/security.ts';
import { openApiSpec } from '../openapi.ts';
import {
  checkEmailDomainAuthentication,
  extractPlainText,
  getCachedAdminIdToken,
  inspectGmailOAuthToken,
  processDueScheduledEmails,
  processSwasMailQueueNow,
  recordWebhookDeliveryEvent,
  rememberAdminSessionToken,
  renderPersonalizedVars,
  resolveEffectiveSenderIdentity,
  retryCampaignFailedEmails,
  retrySwasMailQueueItem,
  runBulkCampaign,
  sanitizeEmailHtml,
  schedulePlatformEmail,
  sendInvitationEmail,
  sendPhoneOtpSms,
  sendPlatformEmail,
  sendStaffVerificationEmail,
  syncBufferedWebhookEvents,
  triggerAutomaticWorkflowEmail,
  type EmailAttachmentInput,
} from '../services/messaging.ts';
import {
  getUserEmailPreferences,
  invalidateWhatsAppSupportFooterCache,
  loadEmailDeliverySettings,
  saveEmailDeliverySettings,
  saveUserEmailPreferences,
} from '../services/emailQueue.ts';
import {
  buildInvitationAcceptUrl,
  CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES,
  findEmailEventDefinition,
  OFFICIAL_PLATFORM_URL,
  PUBLIC_EMAIL_NOTIFICATION_TYPES,
  SUPPORTED_TEMPLATE_PLACEHOLDERS,
} from '../../src/config/platformIdentity.ts';
import { saveClientPayoutSettings } from '../services/clientFinance.ts';
import {
  attributeClientReferral,
  ensureClientReferralProfile,
  listAdminReferrals,
  listClientReferralSummary,
  processReferralQualificationReward,
  settlePendingFxReferral,
  validatePublicReferralCode,
} from '../services/referrals.ts';
import { creditApprovedTaskToWallet } from '../services/taskAutoCredit.ts';
import { clientFinanceRouter } from './clientFinance.ts';
import { marketplaceRouter } from './marketplace.ts';
import { aiMailRouter } from './aiMail.ts';
import { paystackRouter } from './paystack.ts';
import {
  MarketplaceConflictError,
  PUBLIC_LISTABLE_TASK_STATUSES,
  acceptProposalAtomically,
  dispatchDeadlineReminders,
  isTaskDeadlineExpired,
  isTaskOpenForApplications,
  isTaskPubliclyListable,
  logTaskActivity,
  notifyDisputeOpenedWorkflow,
  notifyPortalStateChangedWorkflow,
  notifyTaskPublishedWorkflow,
  pushTaskNotification,
  sanitizePublicTaskRecord as buildSanitizedPublicTask,
  sanitizeReferenceAttachmentMeta,
} from '../services/marketplace.ts';
import fs from 'node:fs';
import path from 'node:path';
import { ensureEntityUniversalLink } from '../services/universalLinks.ts';
import { buildSanitizedSupportSettings, supportRouter } from './support.ts';
import { gmailSyncRouter } from './gmailSync.ts';
import { buildMailAccountId, loadMailSettings } from '../services/gmailInbox.ts';
import { executeVercelRollback, getSystemSyncReport } from '../services/systemSync.ts';
import {
  getAdminReleasesOverview,
  getPublicSystemVersionPayload,
  publishVerifiedRelease,
  recordRollbackInManifest,
  syncReleaseManifestFromVercel,
} from '../services/releaseManager.ts';
import {
  buildSystemBackupSnapshot,
  executeAccountReviewDecision,
  getAccountReviewDecisions,
  isApprovedAccountDoc,
  listActiveReviewAdmins,
  recordAccountReviewDecision,
  recordWorkflowAudit,
  resolveCanonicalAccountStatus,
} from '../services/workflowEngine.ts';
import {
  getAllocationIneligibilityReason,
  matchesAccountSearch,
  toEligibleAccountSummary,
  type AllocationRole,
  type EligibleAccountSummary,
} from '../services/accountEligibility.ts';
import {
  getAllocationEligibilityError,
  isTaskApprovedForAllocation,
  resolveUnifiedBidStatus,
  validateBidDecisionTransition,
  type AdminBidDecisionAction,
  type UnifiedBidStatus,
} from '../../src/lib/bidWorkflow.ts';
import {
  buildClientAllocationId,
  deriveVerificationState,
  getWorkerAssignmentClientGateError,
  isEligibleForClientAllocation,
  resolveClientAllocationStatus,
  resolveTaskIdFromAllocationParam,
  type ClientAllocationLogLike,
} from '../../src/lib/clientAllocationWorkflow.ts';
import { normalizeInternationalPhone } from '../../src/lib/phone.ts';

const SENSITIVE_KEY_PATTERN = /(token|secret|password|apikey|api_key|credential|privatekey|private_key|refresh_token)/i;

function stripSensitiveConfigKeys(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(stripSensitiveConfigKeys);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      out[k] = stripSensitiveConfigKeys(v);
    }
    return out;
  }
  return val;
}

function computeSettingsDiff(
  prevDoc: Record<string, unknown> | null,
  nextDoc: Record<string, unknown>
): { changedFields: string[]; previousValues: Record<string, unknown>; newValues: Record<string, unknown> } {
  const changedFields: string[] = [];
  const previousValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};
  const prev = prevDoc || {};
  for (const key of Object.keys(nextDoc)) {
    if (key === 'updatedAt' || key === 'updatedBy' || key === 'sectionId' || key === 'id') continue;
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (JSON.stringify(prev[key]) !== JSON.stringify(nextDoc[key])) {
      changedFields.push(key);
      previousValues[key] = prev[key] ?? null;
      newValues[key] = nextDoc[key];
    }
  }
  return { changedFields, previousValues, newValues };
}

export const v1Router = express.Router();
v1Router.use(clientFinanceRouter);
v1Router.use(marketplaceRouter);
v1Router.use(supportRouter);
v1Router.use(gmailSyncRouter);
v1Router.use(aiMailRouter);
v1Router.use(paystackRouter);

function extractGmailAccessToken(req: AuthenticatedRequest): string | undefined {
  const raw = req.headers['x-gmail-access-token'];
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return undefined;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

const VALID_DEPARTMENTS = [
  'user_management',
  'client_management',
  'task_monitoring',
  'bids_assignments',
  'finance_control',
  'api_management',
  'activity_logs',
  'platform_settings',
] as const;

const DEPARTMENT_LABELS: Record<string, string> = {
  user_management: 'User Management',
  client_management: 'Client Management',
  task_monitoring: 'Task Monitoring',
  bids_assignments: 'Bids & Assignments',
  finance_control: 'Finance Control',
  api_management: 'API Management',
  activity_logs: 'Activity Logs',
  platform_settings: 'Platform Settings',
};

const VALID_PERMISSIONS = [
  'view',
  'read',
  'create',
  'edit',
  'update',
  'approve',
  'reject',
  'suspend',
  'revoke',
  'export',
  'manage',
  ...EMAIL_PERMISSIONS,
  ...JOB_PERMISSIONS,
  ...FINANCE_PERMISSIONS,
] as const;

const SHORT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const SHORT_CODE_REGEX = /^[A-Za-z0-9_-]{6,32}$/;

const VALID_INVITATION_TYPES = [
  'staff_account',
  'department_member',
  'department_admin',
  'client_account',
  'worker_account',
] as const;

function normalizeInvitationEmailStatus(
  status: string
): 'sent' | 'not_configured' | 'failed' | 'not_sent' {
  if (status === 'sent' || status === 'not_configured' || status === 'not_sent') {
    return status;
  }
  return 'failed';
}

interface SignedInvitationPayload {
  invitationId: string;
  fullName: string;
  email: string;
  phone: string;
  department: (typeof VALID_DEPARTMENTS)[number];
  departmentRole: string;
  permissions: string[];
  exp: number;
  nonce: string;
}

// Tracks invalidated/used/revoked invitation IDs & concurrency locks alongside authoritative Firestore state
const invalidatedInvitationIds = new Set<string>();
const inFlightInvitationRedemptions = new Set<string>();
const openedInvitationTracking = new Map<string, { openedAt: string; openedCount: number }>();
const pendingSmsOtps = new Map<
  string,
  { otpHash: string; phone: string; expiresAtMs: number; verified: boolean }
>();
const loginAlertCooldowns = new Map<string, number>();

function dispatchThrottledLoginAlert(params: {
  uid: string;
  email: string;
  displayName: string;
  recipientType: 'user' | 'client' | 'worker' | 'admin';
  portalUrl: string;
  idToken: string;
}): void {
  if (!params.email) return;
  const nowMs = Date.now();
  const prevMs = loginAlertCooldowns.get(params.uid) || 0;
  if (nowMs - prevMs < 15 * 60 * 1000) return;
  loginAlertCooldowns.set(params.uid, nowMs);
  if (loginAlertCooldowns.size > 2000) {
    for (const [k, ts] of loginAlertCooldowns.entries()) {
      if (nowMs - ts > 15 * 60 * 1000) loginAlertCooldowns.delete(k);
    }
  }
  const timestamp = new Date(nowMs).toUTCString();
  void triggerAutomaticWorkflowEmail({
    toEmail: params.email,
    recipientName: params.displayName,
    recipientUid: params.uid,
    recipientType: params.recipientType,
    department: 'platform_settings',
    eventType: 'login_alert',
    subject: 'SWAS TASKS – New Account Sign-In Alert',
    title: 'New Sign-In Detected',
    greeting: `Hello ${params.displayName},`,
    bodyText: `A new sign-in to your SWAS TASKS account (${params.email}) occurred on ${timestamp}. If this was not you, reset your password immediately or contact sswastasksorg@gmail.com.`,
    ctaLabel: 'Review Security Settings',
    ctaUrl: params.portalUrl,
    detailRows: [
      { label: 'Account Email', value: params.email },
      { label: 'Sign-In Time', value: timestamp },
    ],
    vars: {
      DISPLAY_NAME: params.displayName,
      EMAIL: params.email,
      LINK: params.portalUrl,
    },
    sourceRecord: `auth/${params.uid}`,
    idempotencyKey: `login_${params.uid}_${Math.floor(nowMs / (15 * 60 * 1000))}`,
    triggeredByUid: params.uid,
    triggeredByEmail: params.email,
    idToken: params.idToken,
  }).catch(() => undefined);
}

function generateShortInviteCode(length = 8): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += SHORT_CODE_ALPHABET[crypto.randomInt(0, SHORT_CODE_ALPHABET.length)];
  }
  return out;
}

function resolveRequestOrigin(req: express.Request): string {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const fwdHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
  const host = fwdHost || (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');
  if (host && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))) {
    return `http://${host}`.replace(/\/$/, '');
  }
  if (originHeader && /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(originHeader)) {
    return originHeader.replace(/\/$/, '');
  }
  return OFFICIAL_PLATFORM_URL.replace(/\/$/, '');
}

function buildShortInviteUrl(req: express.Request, shortCode: string): string {
  return buildInvitationAcceptUrl(shortCode, resolveRequestOrigin(req));
}

function canManageInvitationDepartment(
  admin: NonNullable<AuthenticatedRequest['admin']>,
  department: string
): boolean {
  if (admin.role === 'SUPER_ADMIN') return true;
  if (admin.departments.includes('user_management') && admin.actions.includes('manage')) {
    return true;
  }
  return admin.actions.includes('manage') && admin.departments.includes(department);
}

function signInvitationPayload(payload: SignedInvitationPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', serverConfig.invitationSigningSecret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedInvitationToken(rawToken: string): SignedInvitationPayload | null {
  const parts = rawToken.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', serverConfig.invitationSigningSecret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as SignedInvitationPayload;
    if (!decoded.invitationId || !decoded.department || !decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

interface ResolvedPublicInvitation {
  mode: 'short_code' | 'legacy_token';
  codeHash?: string;
  invitationId: string;
  invitationType: string;
  department: string;
  departmentLabel: string;
  departmentRole: string;
  inviterName: string;
  emailRestricted: boolean;
  requiresPhone: boolean;
  singleUse: boolean;
  status: string;
  expiresAt: string;
  legacyPayload?: SignedInvitationPayload;
}

async function resolvePublicInvitation(
  rawCodeOrToken: string
): Promise<{ ok: true; data: ResolvedPublicInvitation } | { ok: false; status: number; error: string }> {
  const trimmed = rawCodeOrToken.trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: 'Missing invitation code.' };
  }

  if (trimmed.includes('.')) {
    const payload = verifySignedInvitationToken(trimmed);
    if (!payload) {
      return { ok: false, status: 400, error: 'Invalid or tampered invitation link.' };
    }
    if (invalidatedInvitationIds.has(payload.invitationId)) {
      return { ok: false, status: 410, error: 'This invitation has already been used or revoked.' };
    }
    if (Date.now() > payload.exp) {
      return {
        ok: false,
        status: 410,
        error: 'This invitation link has expired. Contact an administrator for a new invitation.',
      };
    }
    return {
      ok: true,
      data: {
        mode: 'legacy_token',
        invitationId: payload.invitationId,
        invitationType: 'staff_account',
        department: payload.department,
        departmentLabel: DEPARTMENT_LABELS[payload.department] || payload.department,
        departmentRole: payload.departmentRole,
        inviterName: 'SWAS TASKS Administration',
        emailRestricted: Boolean(payload.email),
        requiresPhone: true,
        singleUse: true,
        status: 'pending',
        expiresAt: new Date(payload.exp).toISOString(),
        legacyPayload: payload,
      },
    };
  }

  if (!SHORT_CODE_REGEX.test(trimmed)) {
    return { ok: false, status: 400, error: 'Invalid invitation link format.' };
  }

  const codeHash = hashInvitationToken(trimmed);
  const linkDoc = await firestoreGetDoc('invitation_links', codeHash);
  if (!linkDoc) {
    return { ok: false, status: 404, error: 'Invitation link was not found or has been deleted.' };
  }

  const invitationId = String(linkDoc.invitationId || '');
  const singleUse = linkDoc.singleUse !== false;
  const status = String(linkDoc.status || 'pending');
  const expiresAt = String(linkDoc.expiresAt || '');

  if (status === 'revoked') {
    return { ok: false, status: 410, error: 'This invitation link has been revoked by an administrator.' };
  }
  if (invalidatedInvitationIds.has(invitationId) || (singleUse && status === 'accepted')) {
    return {
      ok: false,
      status: 410,
      error: 'This single-use invitation link has already been used.',
    };
  }
  if (status === 'expired' || (expiresAt && Date.now() > new Date(expiresAt).getTime())) {
    return {
      ok: false,
      status: 410,
      error: 'This invitation link has expired. Request a new invitation link from your administrator.',
    };
  }
  if (status !== 'pending' && status !== 'opened') {
    return {
      ok: false,
      status: 410,
      error: `This invitation link is no longer active (${status}).`,
    };
  }

  const dept = String(linkDoc.department || '');
  return {
    ok: true,
    data: {
      mode: 'short_code',
      codeHash,
      invitationId,
      invitationType: String(linkDoc.invitationType || 'staff_account'),
      department: dept,
      departmentLabel: String(linkDoc.departmentLabel || DEPARTMENT_LABELS[dept] || dept),
      departmentRole: String(linkDoc.departmentRole || ''),
      inviterName: String(linkDoc.inviterName || 'SWAS TASKS Administration'),
      emailRestricted: linkDoc.emailRestricted === true,
      requiresPhone: linkDoc.requiresPhone === true,
      singleUse,
      status,
      expiresAt,
    },
  };
}

function validateSafeId(id: string): boolean {
  return SAFE_ID_REGEX.test(id);
}

async function appendAuditLog(
  req: AuthenticatedRequest,
  category: string,
  action: string,
  affectedRecord: string,
  result: 'success' | 'denied' | 'failed',
  metadata: Record<string, unknown> = {}
): Promise<void> {
  if (!req.admin) return;
  const eventId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const previousStatus =
    typeof metadata.previousStatus === 'string' ? metadata.previousStatus : undefined;
  const newStatus = typeof metadata.newStatus === 'string' ? metadata.newStatus : undefined;
  const reason = typeof metadata.reason === 'string' ? metadata.reason.slice(0, 500) : undefined;
  try {
    await firestoreSetDoc(
      'activity_logs',
      eventId,
      {
        eventId,
        category,
        actorId: req.admin.uid,
        actorEmail: req.admin.email,
        actorRole: req.admin.role,
        actorType: 'human',
        department: req.admin.primaryDepartment,
        action,
        affectedRecord,
        ...(previousStatus ? { previousStatus } : {}),
        ...(newStatus ? { newStatus } : {}),
        ...(reason ? { reason } : {}),
        result,
        correlationId: req.correlationId || crypto.randomUUID(),
        metadata,
        createdAt: now,
      },
      req.admin.idToken
    );
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

// Public Platform Build Version & Centralized Release Manifest Endpoint
v1Router.get('/system/version', async (_req, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  try {
    const payload = await getPublicSystemVersionPayload();
    res.json(payload);
    return;
  } catch {
    // Fallback to file/env metadata
  }
  try {
    const versionFile = path.resolve(process.cwd(), 'dist', 'version.json');
    if (fs.existsSync(versionFile)) {
      const parsed = JSON.parse(fs.readFileSync(versionFile, 'utf8')) as {
        version?: string;
        builtAt?: string;
        commitSha?: string | null;
        branch?: string;
      };
      res.json({
        version: parsed.version || process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || '1.0.0',
        builtAt: parsed.builtAt || new Date().toISOString(),
        commitSha: parsed.commitSha || process.env.VERCEL_GIT_COMMIT_SHA || null,
        branch: parsed.branch || process.env.VERCEL_GIT_COMMIT_REF || 'main',
        releaseNotes: 'Production build active.',
        deploymentDate: parsed.builtAt || new Date().toISOString(),
        deploymentStatus: 'READY',
        previousVersion: null,
      });
      return;
    }
  } catch {
    // Fallback to environment build version
  }
  const now = new Date().toISOString();
  res.json({
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || process.env.npm_package_version || '1.0.0',
    builtAt: now,
    commitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    branch: process.env.VERCEL_GIT_COMMIT_REF || 'main',
    releaseNotes: 'Production build active.',
    deploymentDate: now,
    deploymentStatus: 'READY',
    previousVersion: null,
  });
});

// Public Platform Health & Connectivity Endpoint
v1Router.get('/platform/status', async (_req, res: Response) => {
  const started = Date.now();
  let firestoreReachable = false;
  let firestoreError: string | null = null;
  try {
    await firestoreGetDoc('test', 'connection');
    firestoreReachable = true;
  } catch (err) {
    firestoreError = err instanceof Error ? err.message : 'Firestore check failed';
  }

  let storageReachable = false;
  let storageHttpStatus: number | null = null;
  let storageMessage: string | null = null;
  if (firebaseConfig.storageBucket) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const storageResp = await fetch(
        `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(firebaseConfig.storageBucket)}/o?maxResults=1`,
        { method: 'GET', signal: controller.signal }
      );
      storageHttpStatus = storageResp.status;
      if (storageResp.status === 200 || storageResp.status === 401 || storageResp.status === 403) {
        storageReachable = true;
        storageMessage =
          storageResp.status === 200
            ? 'Bucket reachable'
            : 'Bucket provisioned (protected by security rules)';
      } else if (storageResp.status === 404) {
        storageReachable = false;
        storageMessage = `Bucket "${firebaseConfig.storageBucket}" returned HTTP 404 (not provisioned in Firebase Storage).`;
      } else {
        storageReachable = false;
        storageMessage = `Storage endpoint returned HTTP ${storageResp.status}.`;
      }
    } catch (err) {
      storageReachable = false;
      storageMessage =
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Storage reachability check timed out.'
            : err.message
          : 'Storage check failed.';
    } finally {
      clearTimeout(timer);
    }
  } else {
    storageMessage = 'Storage bucket is not configured.';
  }

  const adminAuthStatus = getAdminAuthStatus();
  res.json({
    service: 'SWAS TASKS – Central Control Centre API',
    status: firestoreReachable && storageReachable ? 'operational' : 'degraded',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    latencyMs: Date.now() - started,
    messaging: getMessagingStatus(),
    firebase: {
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      storageBucket: firebaseConfig.storageBucket,
      firestoreReachable,
      firestoreError,
      storageReachable,
      storageHttpStatus,
      storageMessage,
      adminAuthConfigured: adminAuthStatus.configured,
      adminAuthMode: adminAuthStatus.mode,
    },
  });
});

// Public Email & SMS Provider Configuration Status (No secrets exposed)
v1Router.get('/system/messaging-status', (_req, res: Response) => {
  res.json(getMessagingStatus());
});

// Public Payment Gateway & Messaging Configuration Status (No secrets exposed)
v1Router.get('/system/gateway-status', (_req, res: Response) => {
  res.json({
    messaging: getMessagingStatus(),
    paymentGateway: getPaymentGatewayStatus(),
  });
});

// Public Website Configuration Endpoint
v1Router.get('/config/public', async (_req, res: Response) => {
  try {
    const [rawPublicSettings, emailSettingsDoc, senderIdentity, supportPortalDoc, supportLegacyDoc] =
      await Promise.all([
        firestoreGetDoc('platform_settings', 'public').catch(() => null),
        firestoreGetDoc('platform_settings', 'email_configuration').catch(() => null),
        resolveEffectiveSenderIdentity(),
        firestoreGetDoc('support_settings', 'default').catch(() => null),
        firestoreGetDoc('systemSettings', 'support').catch(() => null),
      ]);
    const publicSettings = rawPublicSettings
      ? (stripSensitiveConfigKeys(rawPublicSettings) as Record<string, unknown>)
      : null;
    const supportDoc =
      supportPortalDoc || supportLegacyDoc
        ? { ...(supportLegacyDoc || {}), ...(supportPortalDoc || {}) }
        : null;
    const msgStatus = getMessagingStatus();
    const emailCfg =
      emailSettingsDoc?.config && typeof emailSettingsDoc.config === 'object'
        ? (emailSettingsDoc.config as Record<string, unknown>)
        : {};
    const notificationRules =
      emailCfg.notificationRules && typeof emailCfg.notificationRules === 'object'
        ? (emailCfg.notificationRules as Record<string, boolean>)
        : {};

    const registrationOpen = publicSettings?.registrationOpen !== false;
    const allowWorkerRegistration = publicSettings?.allowWorkerRegistration !== false;
    const allowClientRegistration = publicSettings?.allowClientRegistration !== false;
    const maintenanceMode = publicSettings?.maintenanceMode === true;

    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json({
      configured: Boolean(publicSettings),
      registrationPortal: {
        open: registrationOpen && !maintenanceMode,
        registrationOpen,
        allowWorkerRegistration,
        allowClientRegistration,
        maintenanceMode,
        registrationStatusChangedAt:
          typeof publicSettings?.registrationStatusChangedAt === 'string'
            ? publicSettings.registrationStatusChangedAt
            : null,
        registrationStatusChangedByUid:
          typeof publicSettings?.registrationStatusChangedByUid === 'string'
            ? publicSettings.registrationStatusChangedByUid
            : null,
        closedMessage:
          typeof publicSettings?.registrationClosedMessage === 'string'
            ? publicSettings.registrationClosedMessage
            : '',
      },
      emailIdentity: {
        platformName: senderIdentity.platformName,
        officialEmail: senderIdentity.officialEmail,
        senderDisplayName: senderIdentity.senderDisplayName,
        replyToEmail: senderIdentity.replyToEmail,
        emailConfigured: msgStatus.emailConfigured,
        statusLabel: msgStatus.emailStatusLabel,
        publicNotificationEvents: PUBLIC_EMAIL_NOTIFICATION_TYPES.map((evt) => ({
          id: evt.id,
          label: evt.label,
          enabled: notificationRules[evt.id] ?? evt.defaultEnabled,
        })),
      },
      typography: {
        primaryFont: 'Inter',
        headingFont: 'Poppins',
        monoFont: 'JetBrains Mono',
        scale: {
          dashboardHeading: { size: '28px', weight: 600 },
          pageHeading: { size: '24px', weight: 600 },
          sectionHeading: { size: '18px', weight: 600 },
          cardHeading: { size: '16px', weight: 600 },
          navigation: { size: '14px', weight: 500 },
          body: { size: '14px', weight: 400 },
          table: { size: '13px', weight: 400 },
          label: { size: '13px', weight: 500 },
          input: { size: '14px', weight: 400 },
          button: { size: '14px', weight: 600 },
          meta: { size: '12px', weight: 400 },
          smallLabel: { size: '11px', weight: 500 },
        },
      },
      settings: publicSettings || {
        sectionId: 'public',
        platformName: 'SWAS TASKS',
        tagline: 'Skilled Workforce & Task Marketplace',
        officialEmail: senderIdentity.officialEmail,
        maintenanceMode: false,
        registrationOpen: true,
        allowWorkerRegistration: true,
        allowClientRegistration: true,
      },
      support: buildSanitizedSupportSettings(supportDoc),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch public settings';
    res.status(500).json({ error: message });
  }
});

// Public Registration Portal Status Endpoint (used by /register, homepage, and verification checks)
v1Router.get('/auth/registration-status', async (_req, res: Response) => {
  try {
    const publicSettings = await firestoreGetDoc('platform_settings', 'public').catch(() => null);
    const registrationOpen = publicSettings?.registrationOpen !== false;
    const allowWorkerRegistration = publicSettings?.allowWorkerRegistration !== false;
    const allowClientRegistration = publicSettings?.allowClientRegistration !== false;
    const maintenanceMode = publicSettings?.maintenanceMode === true;

    res.json({
      open: registrationOpen && !maintenanceMode,
      registrationOpen,
      allowWorkerRegistration,
      allowClientRegistration,
      maintenanceMode,
      registrationStatusChangedAt:
        typeof publicSettings?.registrationStatusChangedAt === 'string'
          ? publicSettings.registrationStatusChangedAt
          : null,
      registrationStatusChangedByUid:
        typeof publicSettings?.registrationStatusChangedByUid === 'string'
          ? publicSettings.registrationStatusChangedByUid
          : null,
      closedMessage:
        typeof publicSettings?.registrationClosedMessage === 'string'
          ? publicSettings.registrationClosedMessage
          : '',
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to check registration portal status',
    });
  }
});

// OpenAPI JSON Spec
v1Router.get('/openapi.json', (_req, res: Response) => {
  res.json(openApiSpec);
});

// --- Invitation Validation & Staff Registration Endpoints ---
v1Router.get('/invitations/validate', async (req, res: Response) => {
  const rawCode =
    (typeof req.query.code === 'string' && req.query.code.trim()) ||
    (typeof req.query.token === 'string' && req.query.token.trim()) ||
    '';

  try {
    const resolved = await resolvePublicInvitation(rawCode);
    if (!resolved.ok) {
      res.status(resolved.status).json({ valid: false, error: resolved.error });
      return;
    }

    const inv = resolved.data;
    const prevOpen = openedInvitationTracking.get(inv.invitationId);
    openedInvitationTracking.set(inv.invitationId, {
      openedAt: prevOpen?.openedAt || new Date().toISOString(),
      openedCount: (prevOpen?.openedCount || 0) + 1,
    });

    res.json({
      valid: true,
      invitationId: inv.invitationId,
      invitationType: inv.invitationType,
      department: inv.department,
      departmentLabel: inv.departmentLabel,
      departmentRole: inv.departmentRole,
      inviterName: inv.inviterName,
      emailRestricted: inv.emailRestricted,
      requiresPhone: inv.requiresPhone,
      singleUse: inv.singleUse,
      status: prevOpen ? 'opened' : inv.status,
      expiresAt: inv.expiresAt,
      messaging: getMessagingStatus(),
    });
  } catch (err) {
    res.status(500).json({
      valid: false,
      error: err instanceof Error ? err.message : 'Unable to validate invitation link.',
    });
  }
});

v1Router.post('/invitations/send-sms-otp', authAttemptRateLimiter, async (req, res: Response) => {
  const codeOrToken =
    (typeof req.body?.code === 'string' && req.body.code.trim()) ||
    (typeof req.body?.token === 'string' && req.body.token.trim()) ||
    '';
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';

  const resolved = await resolvePublicInvitation(codeOrToken);
  if (!resolved.ok) {
    res.status(resolved.status).json({ error: resolved.error });
    return;
  }

  const msgStatus = getMessagingStatus();
  if (!msgStatus.smsConfigured) {
    res.status(503).json({
      configured: false,
      status: 'not_configured',
      error: 'SMS verification service is Not Configured on this server.',
    });
    return;
  }

  const targetPhone = phone || resolved.data.legacyPayload?.phone || '';
  if (!targetPhone || targetPhone.length < 6) {
    res.status(400).json({ error: 'Valid phone number is required for SMS OTP.' });
    return;
  }

  const otpCode = String(crypto.randomInt(100000, 999999));
  const delivery = await sendPhoneOtpSms({ phone: targetPhone, code: otpCode });
  if (!delivery.sent) {
    res.status(502).json({ configured: true, status: 'failed', error: delivery.detail });
    return;
  }

  const otpHash = crypto
    .createHmac('sha256', serverConfig.invitationSigningSecret)
    .update(`${resolved.data.invitationId}:${otpCode}`)
    .digest('hex');

  pendingSmsOtps.set(resolved.data.invitationId, {
    otpHash,
    phone: targetPhone,
    expiresAtMs: Date.now() + 10 * 60 * 1000,
    verified: false,
  });

  res.json({ configured: true, status: 'sent', detail: delivery.detail });
});

v1Router.post('/invitations/verify-sms-otp', authAttemptRateLimiter, async (req, res: Response) => {
  const codeOrToken =
    (typeof req.body?.code === 'string' && req.body.code.trim()) ||
    (typeof req.body?.token === 'string' && req.body.token.trim()) ||
    '';
  const otp =
    (typeof req.body?.otp === 'string' && req.body.otp.trim()) ||
    (typeof req.body?.smsCode === 'string' && req.body.smsCode.trim()) ||
    '';

  const resolved = await resolvePublicInvitation(codeOrToken);
  if (!resolved.ok) {
    res.status(resolved.status).json({ error: resolved.error });
    return;
  }

  const entry = pendingSmsOtps.get(resolved.data.invitationId);
  if (!entry || Date.now() > entry.expiresAtMs) {
    res.status(400).json({ error: 'OTP expired or not requested.' });
    return;
  }

  const candidateHash = crypto
    .createHmac('sha256', serverConfig.invitationSigningSecret)
    .update(`${resolved.data.invitationId}:${otp}`)
    .digest('hex');

  if (!crypto.timingSafeEqual(Buffer.from(candidateHash), Buffer.from(entry.otpHash))) {
    res.status(400).json({ error: 'Incorrect SMS verification code.' });
    return;
  }

  entry.verified = true;
  pendingSmsOtps.set(resolved.data.invitationId, entry);
  res.json({ verified: true });
});

const acceptInviteSchema = z.object({
  code: z.string().trim().min(6).max(2048).optional(),
  token: z.string().trim().min(6).max(2048).optional(),
  fullName: z.string().trim().min(2).max(140),
  phone: z.string().trim().max(32).optional().default(''),
  companyName: z.string().trim().max(160).optional().default(''),
  accountTier: z.enum(['individual', 'business', 'enterprise']).optional().default('individual'),
  referralCode: z.string().trim().max(64).optional().default(''),
});

v1Router.post('/invitations/accept', authAttemptRateLimiter, async (req, res: Response) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Firebase ID token.' });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();

  const parsed = acceptInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid registration details.', details: parsed.error.flatten() });
    return;
  }

  const codeOrToken = (parsed.data.code || parsed.data.token || '').trim();
  const resolved = await resolvePublicInvitation(codeOrToken);
  if (!resolved.ok) {
    res.status(resolved.status).json({ error: resolved.error });
    return;
  }

  const invMeta = resolved.data;
  if (inFlightInvitationRedemptions.has(invMeta.invitationId)) {
    res.status(409).json({ error: 'This invitation link is currently being redeemed. Please wait.' });
    return;
  }
  inFlightInvitationRedemptions.add(invMeta.invitationId);

  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const authedEmail = (decoded.email || '').toLowerCase();
    if (!authedEmail) {
      res.status(403).json({ error: 'Verified email address is required.' });
      return;
    }

    if (decoded.email_verified !== true) {
      res.status(403).json({
        error: 'Email verification is required before completing invitation registration.',
      });
      return;
    }

    const msgStatus = getMessagingStatus();
    let phoneVerified = false;
    if (msgStatus.smsConfigured && (invMeta.requiresPhone || parsed.data.phone.trim().length > 0)) {
      const otpEntry = pendingSmsOtps.get(invMeta.invitationId);
      if (!otpEntry || !otpEntry.verified) {
        res.status(403).json({
          error: 'Phone SMS verification must be completed before registration.',
        });
        return;
      }
      phoneVerified = true;
    }

    const inviteDoc = await firestoreGetDoc('staff_invitations', invMeta.invitationId, idToken);
    if (!inviteDoc) {
      res.status(404).json({ error: 'Invitation record not found.' });
      return;
    }

    const inviteStatus = String(inviteDoc.status || 'pending');
    const singleUse = inviteDoc.singleUse !== false;
    if (inviteStatus === 'revoked' || (singleUse && inviteStatus === 'accepted')) {
      invalidatedInvitationIds.add(invMeta.invitationId);
      res.status(410).json({
        error: `Invitation cannot be used because its status is '${inviteStatus}'.`,
      });
      return;
    }
    if (inviteStatus !== 'pending' && inviteStatus !== 'opened') {
      res.status(410).json({ error: `Invitation is not active (${inviteStatus}).` });
      return;
    }

    const expectedHash = hashInvitationToken(codeOrToken);
    if (
      (invMeta.mode === 'short_code' && inviteDoc.codeHash !== expectedHash) ||
      (invMeta.mode === 'legacy_token' && inviteDoc.tokenHash !== expectedHash)
    ) {
      res.status(403).json({ error: 'Invitation code hash verification failed.' });
      return;
    }

    const expiresAtStr = String(inviteDoc.expiresAt || '');
    if (expiresAtStr && Date.now() > new Date(expiresAtStr).getTime()) {
      res.status(410).json({ error: 'Invitation has expired.' });
      return;
    }

    const restrictedEmail = String(inviteDoc.email || '').trim().toLowerCase();
    const isEmailRestricted = inviteDoc.emailRestricted === true || Boolean(restrictedEmail);
    if (isEmailRestricted && restrictedEmail && authedEmail !== restrictedEmail) {
      res.status(403).json({
        error: 'Your signed-in email does not match the email address specified on this private invitation.',
      });
      return;
    }

    if (inviteDoc.requiresPhone === true && parsed.data.phone.trim().length < 6) {
      res.status(400).json({ error: 'Phone number is required by this invitation.' });
      return;
    }

    const existingAdminDoc = await firestoreGetDoc('admin_users', decoded.uid, idToken).catch(
      () => null
    );
    if (existingAdminDoc) {
      res.status(409).json({
        error:
          existingAdminDoc.status === 'pending_verification'
            ? 'Your account is already registered and awaiting Super Administrator verification.'
            : 'This user account is already registered in the Control Centre.',
      });
      return;
    }

    // Never trust department/role/permissions from browser — enforce strictly from Firestore invitation!
    const serverDepartment = String(inviteDoc.department);
    const serverRole = String(inviteDoc.departmentRole);
    const serverPermissions = Array.isArray(inviteDoc.permissions)
      ? (inviteDoc.permissions as string[])
      : ['view'];
    const invitationType = String(inviteDoc.invitationType || 'staff_account');
    const now = new Date().toISOString();
    const trimmedName = parsed.data.fullName.trim();
    const resolvedPhone = parsed.data.phone.trim() || String(inviteDoc.phone || '');

    if (invitationType === 'client_account') {
      const [existingUserDoc, existingClientDoc] = await Promise.all([
        firestoreGetDoc('users', decoded.uid, idToken).catch(() => null),
        firestoreGetDoc('clients', decoded.uid, idToken).catch(() => null),
      ]);
      if (existingUserDoc || existingClientDoc) {
        res.status(409).json({
          error: 'An active client or marketplace account already exists for this email login.',
        });
        return;
      }

      const nameParts = trimmedName.split(/\s+/).filter(Boolean);
      const firstName = nameParts[0] || trimmedName;
      const lastName = nameParts.slice(1).join(' ') || 'Client';
      const companyName = parsed.data.companyName.trim();
      const accountTier =
        parsed.data.accountTier || (companyName ? 'business' : 'individual');

      const savedUser = await firestoreSetDoc(
        'users',
        decoded.uid,
        {
          uid: decoded.uid,
          email: authedEmail,
          firstName,
          lastName,
          fullName: trimmedName,
          phone: resolvedPhone,
          country: 'Kenya',
          region: 'Nairobi',
          town: 'Nairobi',
          businessName: companyName,
          accountType: 'client',
          role: 'client',
          status: 'active',
          accountStatus: 'ACTIVE',
          verificationStatus: 'verified',
          rating: 0,
          completedTasks: 0,
          reportCount: 0,
          lastLoginAt: now,
          createdAt: now,
          updatedAt: now,
        },
        idToken
      );

      const savedClient = await firestoreSetDoc(
        'clients',
        decoded.uid,
        {
          clientId: decoded.uid,
          ownerUid: decoded.uid,
          name: trimmedName,
          companyName: companyName || trimmedName,
          email: authedEmail,
          phone: resolvedPhone,
          accountTier,
          status: 'active',
          accountStatus: 'ACTIVE',
          verificationStatus: 'verified',
          totalProjects: 0,
          openComplaints: 0,
          createdAt: now,
          updatedAt: now,
        },
        idToken
      );

      await firestoreSetDoc(
        'wallets',
        decoded.uid,
        {
          walletId: decoded.uid,
          ownerUid: decoded.uid,
          ownerName: trimmedName,
          currency: 'KES',
          availableBalanceKes: 0,
          pendingEscrowKes: 0,
          totalEarnedKes: 0,
          updatedAt: now,
        },
        idToken
      );

      const clientReferralMeta = await ensureClientReferralProfile({
        uid: decoded.uid,
        fullName: trimmedName,
        idToken,
      }).catch(() => null);

      if (parsed.data.referralCode) {
        await attributeClientReferral({
          referredUid: decoded.uid,
          referredEmail: authedEmail,
          referredPhone: resolvedPhone,
          referredName: trimmedName,
          referralCode: parsed.data.referralCode,
          idToken,
        }).catch(() => undefined);
      }

      const nextInviteStatus = singleUse ? 'accepted' : 'opened';
      const nextAcceptedCount = Number(inviteDoc.acceptedCount || 0) + 1;
      await firestorePatchFields(
        'staff_invitations',
        invMeta.invitationId,
        {
          status: nextInviteStatus,
          acceptedByUid: decoded.uid,
          acceptedByEmail: authedEmail,
          acceptedAt: now,
          acceptedCount: nextAcceptedCount,
          updatedAt: now,
        },
        idToken
      );

      void clientReferralMeta;

      if (invMeta.codeHash) {
        await firestorePatchFields(
          'invitation_links',
          invMeta.codeHash,
          {
            status: nextInviteStatus,
            updatedAt: now,
          },
          idToken
        ).catch(() => undefined);
      }

      if (singleUse) {
        invalidatedInvitationIds.add(invMeta.invitationId);
      }
      pendingSmsOtps.delete(invMeta.invitationId);

      const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        notifId,
        {
          notificationId: notifId,
          department: 'client_management',
          type: 'client_registration',
          title: 'Invited Client Registered',
          message: `${trimmedName} (${authedEmail}) activated their Client account via official Client Management invitation.`,
          read: false,
          createdAt: now,
        },
        idToken
      ).catch(() => undefined);

      const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: 'client',
          actorId: decoded.uid,
          actorEmail: authedEmail,
          actorRole: 'client',
          department: 'client_management',
          action: 'CLIENT_INVITATION_ACCEPTED',
          affectedRecord: `clients/${decoded.uid}`,
          result: 'success',
          metadata: {
            invitationId: invMeta.invitationId,
            invitationType: 'client_account',
            accountTier,
            phoneVerified,
          },
          createdAt: now,
        },
        idToken
      ).catch(() => undefined);

      void sendPlatformEmail({
        toEmail: authedEmail,
        recipientName: trimmedName,
        recipientUid: decoded.uid,
        recipientType: 'client',
        scope: 'public_website',
        department: 'client_management',
        kind: 'automatic',
        eventType: 'welcome_user',
        subject: `Welcome to SWAS TASKS, ${firstName}`,
        title: 'Your Client Account Is Active',
        greeting: `Hello ${trimmedName},`,
        bodyText:
          'Your invited SWAS TASKS Client account has been verified and activated. You can now post tasks, review worker bids, and manage project deliverables.',
        ctaLabel: 'Open Client Dashboard',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/dashboard`,
        vars: {
          DISPLAY_NAME: trimmedName,
          CLIENT_NAME: trimmedName,
          EMAIL: authedEmail,
          LINK: `${OFFICIAL_PLATFORM_URL}/client/dashboard`,
        },
        triggeredByUid: decoded.uid,
        idToken,
        persistLog: true,
      }).catch(() => undefined);

      void triggerAutomaticWorkflowEmail({
        toEmail: serverConfig.bootstrapSuperAdminEmail || serverConfig.officialPlatformEmail,
        recipientName: 'SWAS TASKS Operations',
        recipientType: 'admin',
        department: 'client_management',
        eventType: 'invitation_accepted',
        subject: `SWAS TASKS – Client Invitation Accepted: ${trimmedName}`,
        title: 'Client Invitation Accepted',
        greeting: 'Hello SWAS TASKS Team,',
        bodyText: `${trimmedName} (${authedEmail}) has verified their email and activated a Client account via invitation ${invMeta.invitationId}.`,
        ctaLabel: 'Open Client Management',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/#/client_management/clients`,
        vars: {
          DISPLAY_NAME: trimmedName,
          CLIENT_NAME: trimmedName,
          EMAIL: authedEmail,
          INVITATION_ROLE: 'Client Account',
          LINK: `${OFFICIAL_PLATFORM_URL}/#/client_management/clients`,
        },
        sourceRecord: `staff_invitations/${invMeta.invitationId}`,
        idempotencyKey: `inv_acc_${invMeta.invitationId}_${decoded.uid}`,
        triggeredByUid: decoded.uid,
        triggeredByEmail: authedEmail,
        idToken,
      }).catch(() => undefined);

      res.status(201).json({
        registered: true,
        pendingVerification: false,
        accountType: 'client',
        role: 'client',
        status: 'active',
        redirectTo: '/client/dashboard',
        department: 'client_management',
        departmentLabel: 'Client Management',
        departmentRole: 'Client Account',
        profile: savedUser,
        clientProfile: savedClient,
      });
      return;
    }

    if (invitationType === 'worker_account') {
      const existingUserDoc = await firestoreGetDoc('users', decoded.uid, idToken).catch(() => null);
      if (existingUserDoc) {
        res.status(409).json({
          error: 'An active worker or marketplace account already exists for this email login.',
        });
        return;
      }

      const nameParts = trimmedName.split(/\s+/).filter(Boolean);
      const firstName = nameParts[0] || trimmedName;
      const lastName = nameParts.slice(1).join(' ') || 'Worker';

      const savedUser = await firestoreSetDoc(
        'users',
        decoded.uid,
        {
          uid: decoded.uid,
          email: authedEmail,
          firstName,
          lastName,
          fullName: trimmedName,
          phone: resolvedPhone,
          country: 'Kenya',
          region: 'Nairobi',
          town: 'Nairobi',
          professionalTitle: serverRole || 'Platform Specialist',
          experience: 'Invited Worker',
          specialization: 'General Digital & Operational Services',
          accountType: 'worker',
          role: 'worker',
          status: 'active',
          accountStatus: 'ACTIVE',
          verificationStatus: 'verified',
          skills: [],
          rating: 0,
          completedTasks: 0,
          reportCount: 0,
          lastLoginAt: now,
          createdAt: now,
          updatedAt: now,
        },
        idToken
      );

      await firestoreSetDoc(
        'wallets',
        decoded.uid,
        {
          walletId: decoded.uid,
          ownerUid: decoded.uid,
          ownerName: trimmedName,
          currency: 'KES',
          availableBalanceKes: 0,
          pendingEscrowKes: 0,
          totalEarnedKes: 0,
          updatedAt: now,
        },
        idToken
      );

      const nextInviteStatus = singleUse ? 'accepted' : 'opened';
      const nextAcceptedCount = Number(inviteDoc.acceptedCount || 0) + 1;
      await firestorePatchFields(
        'staff_invitations',
        invMeta.invitationId,
        {
          status: nextInviteStatus,
          acceptedByUid: decoded.uid,
          acceptedByEmail: authedEmail,
          acceptedAt: now,
          acceptedCount: nextAcceptedCount,
          updatedAt: now,
        },
        idToken
      );

      if (invMeta.codeHash) {
        await firestorePatchFields(
          'invitation_links',
          invMeta.codeHash,
          {
            status: nextInviteStatus,
            updatedAt: now,
          },
          idToken
        ).catch(() => undefined);
      }

      if (singleUse) {
        invalidatedInvitationIds.add(invMeta.invitationId);
      }
      pendingSmsOtps.delete(invMeta.invitationId);

      const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        notifId,
        {
          notificationId: notifId,
          department: 'user_management',
          type: 'worker_registration',
          title: 'Invited Worker Registered',
          message: `${trimmedName} (${authedEmail}) activated their Worker account via official invitation.`,
          read: false,
          createdAt: now,
        },
        idToken
      ).catch(() => undefined);

      const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: 'worker',
          actorId: decoded.uid,
          actorEmail: authedEmail,
          actorRole: 'worker',
          department: 'user_management',
          action: 'WORKER_INVITATION_ACCEPTED',
          affectedRecord: `users/${decoded.uid}`,
          result: 'success',
          metadata: {
            invitationId: invMeta.invitationId,
            invitationType: 'worker_account',
            phoneVerified,
          },
          createdAt: now,
        },
        idToken
      ).catch(() => undefined);

      void sendPlatformEmail({
        toEmail: authedEmail,
        recipientName: trimmedName,
        recipientUid: decoded.uid,
        recipientType: 'worker',
        scope: 'public_website',
        department: 'user_management',
        kind: 'automatic',
        eventType: 'welcome_user',
        subject: `Welcome to SWAS TASKS, ${firstName}`,
        title: 'Your Worker Account Is Active',
        greeting: `Hello ${trimmedName},`,
        bodyText:
          'Your invited SWAS TASKS Worker account has been verified and activated. You can now browse published tasks, submit bids, and manage your KES wallet.',
        ctaLabel: 'Open Worker Dashboard',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/dashboard`,
        vars: {
          DISPLAY_NAME: trimmedName,
          WORKER_NAME: trimmedName,
          EMAIL: authedEmail,
          LINK: `${OFFICIAL_PLATFORM_URL}/worker/dashboard`,
        },
        triggeredByUid: decoded.uid,
        idToken,
        persistLog: true,
      }).catch(() => undefined);

      void triggerAutomaticWorkflowEmail({
        toEmail: serverConfig.bootstrapSuperAdminEmail || serverConfig.officialPlatformEmail,
        recipientName: 'SWAS TASKS Operations',
        recipientType: 'admin',
        department: 'user_management',
        eventType: 'invitation_accepted',
        subject: `SWAS TASKS – Worker Invitation Accepted: ${trimmedName}`,
        title: 'Worker Invitation Accepted',
        greeting: 'Hello SWAS TASKS Team,',
        bodyText: `${trimmedName} (${authedEmail}) has verified their email and activated a Worker account via invitation ${invMeta.invitationId}.`,
        ctaLabel: 'Open User Management',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/#/user_management/workers`,
        vars: {
          DISPLAY_NAME: trimmedName,
          WORKER_NAME: trimmedName,
          EMAIL: authedEmail,
          INVITATION_ROLE: 'Worker Account',
          LINK: `${OFFICIAL_PLATFORM_URL}/#/user_management/workers`,
        },
        sourceRecord: `staff_invitations/${invMeta.invitationId}`,
        idempotencyKey: `inv_acc_${invMeta.invitationId}_${decoded.uid}`,
        triggeredByUid: decoded.uid,
        triggeredByEmail: authedEmail,
        idToken,
      }).catch(() => undefined);

      res.status(201).json({
        registered: true,
        pendingVerification: false,
        accountType: 'worker',
        role: 'worker',
        status: 'active',
        redirectTo: '/worker/dashboard',
        department: serverDepartment,
        departmentLabel: 'Worker Network',
        departmentRole: 'Worker Account',
        profile: savedUser,
      });
      return;
    }

    const staffAccount = await firestoreSetDoc(
      'admin_users',
      decoded.uid,
      {
        uid: decoded.uid,
        email: authedEmail,
        displayName: trimmedName,
        phone: resolvedPhone,
        emailVerified: true,
        phoneVerified,
        primaryDepartment: serverDepartment,
        role: serverRole,
        status: 'pending_verification',
        verificationStatus: 'pending_verification',
        accessStatus: 'inactive',
        departments: [serverDepartment],
        actions: serverPermissions,
        invitationId: invMeta.invitationId,
        invitationType,
        registeredAt: now,
        createdAt: now,
        updatedAt: now,
        createdBy: String(inviteDoc.createdBy || 'super_admin_invite'),
      },
      idToken
    );

    const nextInviteStatus = singleUse ? 'accepted' : 'opened';
    const nextAcceptedCount = Number(inviteDoc.acceptedCount || 0) + 1;
    await firestorePatchFields(
      'staff_invitations',
      invMeta.invitationId,
      {
        status: nextInviteStatus,
        acceptedByUid: decoded.uid,
        acceptedByEmail: authedEmail,
        acceptedAt: now,
        acceptedCount: nextAcceptedCount,
        updatedAt: now,
      },
      idToken
    );

    if (invMeta.codeHash) {
      await firestorePatchFields(
        'invitation_links',
        invMeta.codeHash,
        {
          status: nextInviteStatus,
          updatedAt: now,
        },
        idToken
      ).catch(() => undefined);
    }

    if (singleUse) {
      invalidatedInvitationIds.add(invMeta.invitationId);
    }
    pendingSmsOtps.delete(invMeta.invitationId);

    const auditId = `sva_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'staff_verification_audits',
      auditId,
      {
        auditId,
        staffUid: decoded.uid,
        staffName: trimmedName,
        staffEmail: authedEmail,
        invitationId: invMeta.invitationId,
        department: serverDepartment,
        assignedRole: serverRole,
        decision: 'registered',
        previousStatus: 'invited',
        newStatus: 'pending_verification',
        decidedByUid: decoded.uid,
        decidedByName: trimmedName,
        decisionReason: 'Completed invitation registration; awaiting Super Admin verification.',
        createdAt: now,
      },
      idToken
    ).catch(() => undefined);

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const deptLabel = DEPARTMENT_LABELS[serverDepartment] || serverDepartment;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: 'staff_management',
        type: 'staff_verification',
        title: 'New Staff Account Pending Verification',
        message: `${trimmedName} (${authedEmail}) registered for ${deptLabel} (${serverRole}) and awaits Super Admin approval.`,
        read: false,
        createdAt: now,
      },
      idToken
    ).catch(() => undefined);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: 'account_change',
        actorId: decoded.uid,
        actorEmail: authedEmail,
        actorRole: serverRole,
        department: serverDepartment,
        action: 'STAFF_INVITATION_ACCEPTED',
        affectedRecord: `admin_users/${decoded.uid}`,
        result: 'success',
        metadata: {
          invitationId: invMeta.invitationId,
          department: serverDepartment,
          phoneVerified,
          verificationStatus: 'pending_verification',
        },
        createdAt: now,
      },
      idToken
    ).catch(() => undefined);

    const origin = resolveRequestOrigin(req);
    void sendStaffVerificationEmail({
      stage: 'registered_pending',
      toEmail: authedEmail,
      staffName: trimmedName,
      staffEmail: authedEmail,
      departmentLabel: deptLabel,
      departmentRole: serverRole,
      triggeredByUid: decoded.uid,
      idToken,
    }).catch(() => undefined);

    if (serverConfig.bootstrapSuperAdminEmail) {
      void sendStaffVerificationEmail({
        stage: 'admin_new_registration',
        toEmail: serverConfig.bootstrapSuperAdminEmail,
        staffName: trimmedName,
        staffEmail: authedEmail,
        departmentLabel: deptLabel,
        departmentRole: serverRole,
        loginUrl: `${origin}/control-centre#/staff_management/staff_verification`,
        triggeredByUid: decoded.uid,
        idToken,
      }).catch(() => undefined);
    }

    void triggerAutomaticWorkflowEmail({
      toEmail: serverConfig.bootstrapSuperAdminEmail || serverConfig.officialPlatformEmail,
      recipientName: 'SWAS TASKS Super Administrator',
      recipientType: 'admin',
      department: serverDepartment,
      eventType: 'invitation_accepted',
      subject: `SWAS TASKS – Staff Invitation Accepted: ${trimmedName}`,
      title: 'Staff Invitation Accepted',
      greeting: 'Hello Super Administrator,',
      bodyText: `${trimmedName} (${authedEmail}) has completed invitation registration for ${deptLabel} (${serverRole}) and is awaiting final verification.`,
      ctaLabel: 'Review Verification Queue',
      ctaUrl: `${origin}/control-centre#/staff_management/staff_verification`,
      vars: {
        DISPLAY_NAME: trimmedName,
        EMAIL: authedEmail,
        INVITATION_ROLE: `${deptLabel} · ${serverRole}`,
        LINK: `${origin}/control-centre#/staff_management/staff_verification`,
      },
      sourceRecord: `staff_invitations/${invMeta.invitationId}`,
      idempotencyKey: `inv_acc_${invMeta.invitationId}_${decoded.uid}`,
      triggeredByUid: decoded.uid,
      triggeredByEmail: authedEmail,
      idToken,
    }).catch(() => undefined);

    res.status(201).json({
      registered: true,
      pendingVerification: true,
      status: 'pending_verification',
      department: serverDepartment,
      departmentLabel: deptLabel,
      departmentRole: serverRole,
      staff: staffAccount,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invitation registration failed';
    res.status(500).json({ error: message });
  } finally {
    inFlightInvitationRedemptions.delete(invMeta.invitationId);
  }
});

// --- Staff Invitation & Verification Governance Endpoints ---
const createInvitationSchema = z
  .object({
    invitationType: z.enum(VALID_INVITATION_TYPES).default('staff_account'),
    fullName: z.string().trim().max(140).optional().default(''),
    email: z
      .string()
      .trim()
      .max(254)
      .optional()
      .default('')
      .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
        message: 'Enter a valid email address or leave blank for an open link.',
      }),
    phone: z.string().trim().max(32).optional().default(''),
    department: z.enum(VALID_DEPARTMENTS).optional(),
    departmentRole: z.string().trim().max(80).optional().default(''),
    permissions: z.array(z.enum(VALID_PERMISSIONS)).max(48).optional().default(['view']),
    expiryHours: z.coerce.number().int().min(1).max(720).default(48),
    singleUse: z.boolean().optional().default(true),
    requiresPhone: z.boolean().optional().default(false),
    shareMessage: z.string().trim().max(1000).optional().default(''),
    sendEmail: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    const isClientOrWorker =
      data.invitationType === 'client_account' || data.invitationType === 'worker_account';
    if (!isClientOrWorker) {
      if (!data.department) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['department'],
          message: 'Department selection is required for staff invitations.',
        });
      }
      if (!data.departmentRole || data.departmentRole.trim().length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['departmentRole'],
          message: 'Select or enter a department role (at least 2 characters).',
        });
      }
      if (!data.permissions || data.permissions.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['permissions'],
          message: 'Select at least one permission.',
        });
      }
    }
  });

v1Router.post(
  '/admin/invitations',
  requireAdminAuth,
  requireDeptInvitationManager,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = createInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      const flat = parsed.error.flatten();
      const issueMessages = parsed.error.issues
        .slice(0, 3)
        .map((issue) => {
          const field = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
          return `${field}${issue.message}`;
        });
      res.status(400).json({
        error:
          issueMessages.length > 0
            ? `Invalid invitation parameters — ${issueMessages.join('; ')}`
            : 'Invalid invitation parameters.',
        details: flat,
      });
      return;
    }

    const isClientInvite = parsed.data.invitationType === 'client_account';
    const isWorkerInvite = parsed.data.invitationType === 'worker_account';
    const targetDepartment =
      parsed.data.department ||
      (isClientInvite ? 'client_management' : isWorkerInvite ? 'user_management' : 'user_management');

    if (isClientInvite && targetDepartment !== 'client_management') {
      res.status(400).json({
        error: 'Client account invitations must belong to the client_management department.',
      });
      return;
    }
    if (isWorkerInvite && targetDepartment !== 'user_management') {
      res.status(400).json({
        error: 'Worker account invitations must belong to the user_management department.',
      });
      return;
    }

    if (!canManageInvitationDepartment(req.admin!, targetDepartment)) {
      res.status(403).json({
        error: `You may only generate invitations for your assigned department (${req.admin!.primaryDepartment}).`,
      });
      return;
    }

    const effectiveDepartmentRole = isClientInvite
      ? 'Client Account'
      : isWorkerInvite
      ? 'Worker Account'
      : parsed.data.departmentRole.trim();
    const effectivePermissions =
      isClientInvite || isWorkerInvite
        ? (['view'] as const)
        : parsed.data.permissions.length > 0
        ? parsed.data.permissions
        : (['view'] as const);

    const invitationId = `inv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const shortCode = generateShortInviteCode(8);
    const codeHash = hashInvitationToken(shortCode);
    const expMs = Date.now() + parsed.data.expiryHours * 60 * 60 * 1000;
    const expiresAt = new Date(expMs).toISOString();
    const now = new Date().toISOString();
    const normalizedEmail = parsed.data.email.trim().toLowerCase();
    const emailRestricted = Boolean(normalizedEmail);
    const departmentLabel = DEPARTMENT_LABELS[targetDepartment] || targetDepartment;
    const inviteUrl = buildShortInviteUrl(req, shortCode);

    const shareMessage =
      parsed.data.shareMessage.trim() ||
      (isClientInvite
        ? `You're invited to create a verified SWAS TASKS Client account. Register using your secure link: ${inviteUrl}`
        : isWorkerInvite
        ? `You're invited to join SWAS TASKS as a verified Worker. Register using your secure link: ${inviteUrl}`
        : `You're invited to join SWAS TASKS (${departmentLabel} – ${effectiveDepartmentRole}). Register using your secure link: ${inviteUrl}`);

    let emailResult: { sent: boolean; status: string; detail: string } = {
      sent: false,
      status: 'not_sent',
      detail: normalizedEmail
        ? 'Created shareable link without sending email immediately.'
        : 'Open shareable invitation link created (no target email entered).',
    };

    if (normalizedEmail && parsed.data.sendEmail) {
      emailResult = await sendInvitationEmail({
        toEmail: normalizedEmail,
        fullName:
          parsed.data.fullName.trim() ||
          (isClientInvite ? 'Valued Client' : isWorkerInvite ? 'Skilled Worker' : 'Team Member'),
        invitationType: parsed.data.invitationType,
        departmentLabel,
        departmentRole: effectiveDepartmentRole,
        inviteUrl,
        expiresAt,
        inviterName: req.admin!.displayName,
        shareMessage: parsed.data.shareMessage.trim(),
        emailRestricted: true,
        triggeredByUid: req.admin!.uid,
        idToken: req.admin!.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
      });
    }

    const persistedDeliveryStatus = normalizeInvitationEmailStatus(emailResult.status);

    try {
      const linkDoc = {
        codeHash,
        invitationId,
        invitationType: parsed.data.invitationType,
        department: targetDepartment,
        departmentLabel,
        departmentRole: effectiveDepartmentRole,
        inviterName: req.admin!.displayName,
        emailRestricted,
        requiresPhone: parsed.data.requiresPhone,
        singleUse: parsed.data.singleUse,
        status: 'pending',
        expiresAt,
        createdAt: now,
        updatedAt: now,
      };
      await firestoreSetDoc('invitation_links', codeHash, linkDoc, req.admin!.idToken);

      const record = await firestoreSetDoc(
        'staff_invitations',
        invitationId,
        {
          invitationId,
          shortCode,
          codeHash,
          tokenHash: codeHash,
          invitationType: parsed.data.invitationType,
          fullName: parsed.data.fullName.trim(),
          email: normalizedEmail,
          emailRestricted,
          phone: parsed.data.phone.trim(),
          requiresPhone: parsed.data.requiresPhone,
          singleUse: parsed.data.singleUse,
          department: targetDepartment,
          departmentRole: effectiveDepartmentRole,
          permissions: effectivePermissions,
          shareMessage,
          inviterName: req.admin!.displayName,
          status: 'pending',
          expiresAt,
          openedCount: 0,
          acceptedCount: 0,
          emailDeliveryStatus: persistedDeliveryStatus,
          createdBy: req.admin!.uid,
          createdAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'account_change',
        isClientInvite
          ? 'CREATE_CLIENT_INVITATION'
          : isWorkerInvite
          ? 'CREATE_WORKER_INVITATION'
          : 'CREATE_STAFF_INVITATION',
        `staff_invitations/${invitationId}`,
        'success',
        {
          email: normalizedEmail || '(open-shareable)',
          invitationType: parsed.data.invitationType,
          department: targetDepartment,
          departmentRole: effectiveDepartmentRole,
          singleUse: parsed.data.singleUse,
          emailDeliveryStatus: persistedDeliveryStatus,
        }
      );

      res.status(201).json({
        invitation: record,
        shortCode,
        inviteUrl,
        shareMessage,
        delivery: emailResult,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to persist invitation',
      });
    }
  }
);

v1Router.post(
  '/admin/invitations/:id/send-email',
  requireAdminAuth,
  requireDeptInvitationManager,
  async (req: AuthenticatedRequest, res: Response) => {
    const invitationId = String(req.params.id || '');
    if (!validateSafeId(invitationId)) {
      res.status(400).json({ error: 'Invalid invitation ID.' });
      return;
    }

    const bodySchema = z.object({
      toEmail: z.string().email().max(254).optional(),
      shareMessage: z.string().max(1000).optional(),
    });
    const parsed = bodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email dispatch payload.' });
      return;
    }

    try {
      const existing = await firestoreGetDoc('staff_invitations', invitationId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      if (!canManageInvitationDepartment(req.admin!, String(existing.department))) {
        res.status(403).json({ error: 'Department scope denied for this invitation.' });
        return;
      }
      if (existing.status === 'revoked' || existing.status === 'accepted') {
        res.status(400).json({ error: `Cannot email a ${String(existing.status)} invitation.` });
        return;
      }

      const targetEmail = (parsed.data.toEmail || String(existing.email || '')).trim().toLowerCase();
      if (!targetEmail) {
        res.status(400).json({ error: 'Enter a recipient email address to send this invitation.' });
        return;
      }

      const shortCode = String(existing.shortCode || '');
      if (!shortCode) {
        res.status(400).json({ error: 'Legacy token invitation must be regenerated to produce a short link.' });
        return;
      }

      const inviteUrl = buildShortInviteUrl(req, shortCode);
      const departmentLabel =
        DEPARTMENT_LABELS[String(existing.department)] || String(existing.department);

      const existingInvType = String(existing.invitationType || 'staff_account');
      const delivery = await sendInvitationEmail({
        toEmail: targetEmail,
        fullName:
          String(existing.fullName || '') ||
          (existingInvType === 'client_account'
            ? 'Valued Client'
            : existingInvType === 'worker_account'
            ? 'Skilled Worker'
            : 'Team Member'),
        invitationType: existingInvType,
        departmentLabel,
        departmentRole: String(existing.departmentRole),
        inviteUrl,
        expiresAt: String(existing.expiresAt),
        inviterName: String(existing.inviterName || req.admin!.displayName),
        shareMessage: parsed.data.shareMessage ?? String(existing.shareMessage || ''),
        emailRestricted: existing.emailRestricted === true,
        triggeredByUid: req.admin!.uid,
        idToken: req.admin!.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
      });

      const updated = await firestorePatchFields(
        'staff_invitations',
        invitationId,
        {
          emailDeliveryStatus: normalizeInvitationEmailStatus(delivery.status),
          updatedAt: new Date().toISOString(),
        },
        req.admin!.idToken
      );

      res.json({ invitation: updated, inviteUrl, delivery });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send invitation email' });
    }
  }
);

async function handleRegenerateOrResendInvitation(req: AuthenticatedRequest, res: Response) {
  const invitationId = String(req.params.id || '');
  if (!validateSafeId(invitationId)) {
    res.status(400).json({ error: 'Invalid invitation ID.' });
    return;
  }

  try {
    const existing = await firestoreGetDoc('staff_invitations', invitationId, req.admin!.idToken);
    if (!existing) {
      res.status(404).json({ error: 'Invitation not found.' });
      return;
    }
    if (!canManageInvitationDepartment(req.admin!, String(existing.department))) {
      res.status(403).json({ error: 'Department scope denied for this invitation.' });
      return;
    }
    if (existing.status === 'accepted' && existing.singleUse !== false) {
      res.status(400).json({ error: 'Accepted single-use invitations cannot be regenerated.' });
      return;
    }

    const expMs = Date.now() + 48 * 60 * 60 * 1000;
    const expiresAt = new Date(expMs).toISOString();
    const now = new Date().toISOString();

    const newInvitationId = `inv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const shortCode = generateShortInviteCode(8);
    const codeHash = hashInvitationToken(shortCode);
    const inviteUrl = buildShortInviteUrl(req, shortCode);
    const department = String(existing.department);
    const departmentLabel = DEPARTMENT_LABELS[department] || department;

    invalidatedInvitationIds.add(invitationId);

    const oldCodeHash = typeof existing.codeHash === 'string' ? existing.codeHash : '';
    if (oldCodeHash) {
      await firestorePatchFields(
        'invitation_links',
        oldCodeHash,
        { status: 'revoked', updatedAt: now },
        req.admin!.idToken
      ).catch(() => undefined);
    }

    await firestorePatchFields(
      'staff_invitations',
      invitationId,
      {
        status: 'revoked',
        revokedBy: req.admin!.uid,
        revokedAt: now,
        revokeReason: 'Regenerated new invitation link',
        updatedAt: now,
      },
      req.admin!.idToken
    );

    const targetEmail = String(existing.email || '').trim().toLowerCase();
    let emailResult: { sent: boolean; status: string; detail: string } = {
      sent: false,
      status: 'not_sent',
      detail: 'New short invitation link generated.',
    };

    const existingInvType = String(existing.invitationType || 'staff_account');
    if (targetEmail) {
      emailResult = await sendInvitationEmail({
        toEmail: targetEmail,
        fullName:
          String(existing.fullName || '') ||
          (existingInvType === 'client_account'
            ? 'Valued Client'
            : existingInvType === 'worker_account'
            ? 'Skilled Worker'
            : 'Team Member'),
        invitationType: existingInvType,
        departmentLabel,
        departmentRole: String(existing.departmentRole),
        inviteUrl,
        expiresAt,
        inviterName: req.admin!.displayName,
        shareMessage: typeof existing.shareMessage === 'string' ? existing.shareMessage : '',
        emailRestricted: existing.emailRestricted === true,
        triggeredByUid: req.admin!.uid,
        idToken: req.admin!.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
      });
    }

    const persistedDeliveryStatus = normalizeInvitationEmailStatus(emailResult.status);

    await firestoreSetDoc(
      'invitation_links',
      codeHash,
      {
        codeHash,
        invitationId: newInvitationId,
        invitationType: existingInvType,
        department,
        departmentLabel,
        departmentRole: String(existing.departmentRole),
        inviterName: req.admin!.displayName,
        emailRestricted: existing.emailRestricted === true || Boolean(targetEmail),
        requiresPhone: existing.requiresPhone === true,
        singleUse: existing.singleUse !== false,
        status: 'pending',
        expiresAt,
        createdAt: now,
        updatedAt: now,
      },
      req.admin!.idToken
    );

    const replacement = await firestoreSetDoc(
      'staff_invitations',
      newInvitationId,
      {
        invitationId: newInvitationId,
        shortCode,
        codeHash,
        tokenHash: codeHash,
        invitationType: existingInvType,
        fullName: String(existing.fullName || ''),
        email: targetEmail,
        emailRestricted: existing.emailRestricted === true || Boolean(targetEmail),
        phone: String(existing.phone || ''),
        requiresPhone: existing.requiresPhone === true,
        singleUse: existing.singleUse !== false,
        department,
        departmentRole: String(existing.departmentRole),
        permissions: Array.isArray(existing.permissions) ? existing.permissions : ['view'],
        shareMessage:
          existingInvType === 'client_account'
            ? `You're invited to create a verified SWAS TASKS Client account. Register using your secure link: ${inviteUrl}`
            : existingInvType === 'worker_account'
            ? `You're invited to join SWAS TASKS as a verified Worker. Register using your secure link: ${inviteUrl}`
            : `You're invited to join SWAS TASKS (${departmentLabel} – ${String(
                existing.departmentRole
              )}). Register using your secure link: ${inviteUrl}`,
        inviterName: req.admin!.displayName,
        status: 'pending',
        expiresAt,
        openedCount: 0,
        acceptedCount: 0,
        emailDeliveryStatus: persistedDeliveryStatus,
        createdBy: req.admin!.uid,
        createdAt: now,
        updatedAt: now,
      },
      req.admin!.idToken
    );

    await appendAuditLog(
      req,
      'account_change',
      'RESEND_STAFF_INVITATION',
      `staff_invitations/${newInvitationId}`,
      'success',
      { replacedInvitationId: invitationId, emailDeliveryStatus: persistedDeliveryStatus }
    );

    res.json({ invitation: replacement, shortCode, inviteUrl, delivery: emailResult });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Regenerate failed' });
  }
}

v1Router.post(
  '/admin/invitations/:id/resend',
  requireAdminAuth,
  requireDeptInvitationManager,
  handleRegenerateOrResendInvitation
);

v1Router.post(
  '/admin/invitations/:id/regenerate',
  requireAdminAuth,
  requireDeptInvitationManager,
  handleRegenerateOrResendInvitation
);

v1Router.post(
  '/admin/invitations/:id/revoke',
  requireAdminAuth,
  requireDeptInvitationManager,
  async (req: AuthenticatedRequest, res: Response) => {
    const invitationId = String(req.params.id || '');
    if (!validateSafeId(invitationId)) {
      res.status(400).json({ error: 'Invalid invitation ID.' });
      return;
    }

    try {
      const existing = await firestoreGetDoc('staff_invitations', invitationId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      if (!canManageInvitationDepartment(req.admin!, String(existing.department))) {
        res.status(403).json({ error: 'Department scope denied for this invitation.' });
        return;
      }

      const now = new Date().toISOString();
      const reason =
        typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : 'Revoked by administrator';

      invalidatedInvitationIds.add(invitationId);
      if (typeof existing.codeHash === 'string' && existing.codeHash) {
        await firestorePatchFields(
          'invitation_links',
          existing.codeHash,
          { status: 'revoked', updatedAt: now },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      const updated = await firestorePatchFields(
        'staff_invitations',
        invitationId,
        {
          status: 'revoked',
          revokedBy: req.admin!.uid,
          revokedAt: now,
          revokeReason: reason,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'security',
        'REVOKE_STAFF_INVITATION',
        `staff_invitations/${invitationId}`,
        'success',
        { email: existing.email || '(open-shareable)', reason }
      );
      res.json({ invitation: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Revoke failed' });
    }
  }
);

v1Router.delete(
  '/admin/invitations/:id',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const invitationId = String(req.params.id || '');
    if (!validateSafeId(invitationId)) {
      res.status(400).json({ error: 'Invalid invitation ID.' });
      return;
    }

    try {
      const existing = await firestoreGetDoc('staff_invitations', invitationId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }
      invalidatedInvitationIds.add(invitationId);
      if (typeof existing.codeHash === 'string' && existing.codeHash) {
        await firestoreDeleteDoc('invitation_links', existing.codeHash, req.admin!.idToken).catch(
          () => undefined
        );
      }
      await firestoreDeleteDoc('staff_invitations', invitationId, req.admin!.idToken);
      await appendAuditLog(
        req,
        'account_change',
        'DELETE_STAFF_INVITATION',
        `staff_invitations/${invitationId}`,
        'success',
        { email: existing.email || '(open-shareable)' }
      );
      res.json({ deleted: true, invitationId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  }
);

// --- Super Admin Staff Account Verification (Two-Step Activation Gate) ---
const approveStaffSchema = z.object({
  department: z.enum(VALID_DEPARTMENTS).optional(),
  role: z.string().min(2).max(80).optional(),
  actions: z.array(z.enum(VALID_PERMISSIONS)).min(1).max(48).optional(),
  note: z.string().max(400).optional(),
});

v1Router.post(
  '/admin/staff/:uid/verify-approve',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const staffUid = String(req.params.uid || '');
    if (!validateSafeId(staffUid)) {
      res.status(400).json({ error: 'Invalid staff UID.' });
      return;
    }

    const parsed = approveStaffSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid approval payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const existing = await firestoreGetDoc('admin_users', staffUid, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Staff account not found.' });
        return;
      }
      if (existing.role === 'SUPER_ADMIN') {
        res.status(400).json({ error: 'Super Administrator accounts cannot be verified via this endpoint.' });
        return;
      }

      // Verify invitation record integrity before activation
      const invitationId = typeof existing.invitationId === 'string' ? existing.invitationId : '';
      let targetDept = parsed.data.department || String(existing.primaryDepartment || '');
      let targetRole = parsed.data.role || String(existing.role || '');
      let targetActions = parsed.data.actions || (Array.isArray(existing.actions) ? (existing.actions as string[]) : ['view']);

      if (invitationId) {
        const invDoc = await firestoreGetDoc('staff_invitations', invitationId, req.admin!.idToken).catch(
          () => null
        );
        if (invDoc && !parsed.data.department && String(invDoc.department) !== targetDept) {
          res.status(409).json({
            error: 'Staff department mismatch against original invitation. Explicit Super Admin override required.',
          });
          return;
        }
        if (invDoc && !parsed.data.role && String(invDoc.departmentRole) !== targetRole) {
          targetRole = String(invDoc.departmentRole);
        }
        if (invDoc && !parsed.data.actions && Array.isArray(invDoc.permissions)) {
          targetActions = invDoc.permissions as string[];
        }
      }

      const now = new Date().toISOString();
      const previousStatus = String(existing.status || 'pending_verification');
      const updated = await firestorePatchFields(
        'admin_users',
        staffUid,
        {
          primaryDepartment: targetDept,
          departments: [targetDept],
          role: targetRole,
          actions: targetActions,
          status: 'active',
          verificationStatus: 'approved',
          accessStatus: 'active',
          approvedBy: req.admin!.uid,
          approvedByName: req.admin!.displayName,
          approvedAt: now,
          rejectionReason: '',
          updatedAt: now,
        },
        req.admin!.idToken
      );

      const auditId = `sva_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'staff_verification_audits',
        auditId,
        {
          auditId,
          staffUid,
          staffName: String(existing.displayName || ''),
          staffEmail: String(existing.email || ''),
          invitationId,
          department: targetDept,
          assignedRole: targetRole,
          decision: 'approved',
          previousStatus,
          newStatus: 'active',
          decidedByUid: req.admin!.uid,
          decidedByName: req.admin!.displayName,
          decisionReason: parsed.data.note?.trim() || 'Verified and approved by Super Administrator.',
          createdAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'account_change',
        'APPROVE_STAFF_VERIFICATION',
        `admin_users/${staffUid}`,
        'success',
        {
          previousStatus,
          newStatus: 'active',
          department: targetDept,
          role: targetRole,
          invitationId,
        }
      );

      const deptLabel = DEPARTMENT_LABELS[targetDept] || targetDept;
      const loginUrl = `${resolveRequestOrigin(req)}/#/${targetDept}`;
      if (typeof existing.email === 'string' && existing.email.includes('@')) {
        void sendStaffVerificationEmail({
          stage: 'approved',
          toEmail: existing.email,
          staffName: String(existing.displayName || existing.email),
          staffEmail: existing.email,
          departmentLabel: deptLabel,
          departmentRole: targetRole,
          loginUrl,
          triggeredByUid: req.admin!.uid,
          idToken: req.admin!.idToken,
          gmailAccessToken: extractGmailAccessToken(req),
        }).catch(() => undefined);
      }

      res.json({ approved: true, staff: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Staff approval failed' });
    }
  }
);

const rejectStaffSchema = z.object({
  reason: z.string().min(3).max(500),
  notifyEmail: z.boolean().default(true),
});

v1Router.post(
  '/admin/staff/:uid/verify-reject',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const staffUid = String(req.params.uid || '');
    if (!validateSafeId(staffUid)) {
      res.status(400).json({ error: 'Invalid staff UID.' });
      return;
    }

    const parsed = rejectStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'A clear rejection reason (minimum 3 characters) is required.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const existing = await firestoreGetDoc('admin_users', staffUid, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Staff account not found.' });
        return;
      }
      if (existing.role === 'SUPER_ADMIN') {
        res.status(403).json({ error: 'Cannot reject a Super Administrator account.' });
        return;
      }

      const now = new Date().toISOString();
      const previousStatus = String(existing.status || 'pending_verification');
      const updated = await firestorePatchFields(
        'admin_users',
        staffUid,
        {
          status: 'rejected',
          verificationStatus: 'rejected',
          accessStatus: 'blocked',
          rejectedBy: req.admin!.uid,
          rejectedByName: req.admin!.displayName,
          rejectedAt: now,
          rejectionReason: parsed.data.reason.trim(),
          sessionRevokedAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      const auditId = `sva_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'staff_verification_audits',
        auditId,
        {
          auditId,
          staffUid,
          staffName: String(existing.displayName || ''),
          staffEmail: String(existing.email || ''),
          invitationId: String(existing.invitationId || ''),
          department: String(existing.primaryDepartment || ''),
          assignedRole: String(existing.role || ''),
          decision: 'rejected',
          previousStatus,
          newStatus: 'rejected',
          decidedByUid: req.admin!.uid,
          decidedByName: req.admin!.displayName,
          decisionReason: parsed.data.reason.trim(),
          createdAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'security',
        'REJECT_STAFF_VERIFICATION',
        `admin_users/${staffUid}`,
        'success',
        {
          previousStatus,
          newStatus: 'rejected',
          reason: parsed.data.reason.trim(),
        }
      );

      const dept = String(existing.primaryDepartment || '');
      const deptLabel = DEPARTMENT_LABELS[dept] || dept;
      if (parsed.data.notifyEmail && typeof existing.email === 'string' && existing.email.includes('@')) {
        void sendStaffVerificationEmail({
          stage: 'rejected',
          toEmail: existing.email,
          staffName: String(existing.displayName || existing.email),
          staffEmail: existing.email,
          departmentLabel: deptLabel,
          departmentRole: String(existing.role || ''),
          rejectionReason: parsed.data.reason.trim(),
          triggeredByUid: req.admin!.uid,
          idToken: req.admin!.idToken,
          gmailAccessToken: extractGmailAccessToken(req),
        }).catch(() => undefined);
      }

      res.json({ rejected: true, staff: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Staff rejection failed' });
    }
  }
);

// Super Admin Staff Governance (Permissions, Department Transfer, Suspend, Deactivate, Revoke Session)
const updateStaffSchema = z.object({
  primaryDepartment: z.enum(VALID_DEPARTMENTS).optional(),
  role: z.string().min(2).max(80).optional(),
  actions: z.array(z.enum(VALID_PERMISSIONS)).min(1).max(48).optional(),
  status: z
    .enum(['pending_verification', 'active', 'rejected', 'suspended', 'deactivated', 'revoked'])
    .optional(),
  reason: z.string().max(400).optional(),
});

v1Router.post(
  '/admin/staff/:uid/update',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const staffUid = String(req.params.uid || '');
    if (!validateSafeId(staffUid)) {
      res.status(400).json({ error: 'Invalid staff UID.' });
      return;
    }
    const parsed = updateStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid staff update payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const existing = await firestoreGetDoc('admin_users', staffUid, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Staff record not found.' });
        return;
      }
      if (existing.role === 'SUPER_ADMIN' && req.admin!.uid !== staffUid) {
        res.status(403).json({ error: 'Cannot alter another Super Administrator account.' });
        return;
      }

      const now = new Date().toISOString();
      const updates: Record<string, unknown> = {
        updatedAt: now,
      };
      if (parsed.data.primaryDepartment) {
        updates.primaryDepartment = parsed.data.primaryDepartment;
        updates.departments = [parsed.data.primaryDepartment];
      }
      if (parsed.data.role) updates.role = parsed.data.role;
      if (parsed.data.actions) updates.actions = parsed.data.actions;
      if (parsed.data.status) {
        updates.status = parsed.data.status;
        if (parsed.data.status === 'active') {
          updates.verificationStatus = 'approved';
          updates.accessStatus = 'active';
          if (!existing.approvedAt) {
            updates.approvedBy = req.admin!.uid;
            updates.approvedByName = req.admin!.displayName;
            updates.approvedAt = now;
          }
        } else if (parsed.data.status === 'pending_verification') {
          updates.verificationStatus = 'pending_verification';
          updates.accessStatus = 'inactive';
          updates.sessionRevokedAt = now;
        } else {
          updates.accessStatus = 'blocked';
          updates.sessionRevokedAt = now;
        }
      }

      const updated = await firestorePatchFields('admin_users', staffUid, updates, req.admin!.idToken);

      if (parsed.data.status && parsed.data.status !== existing.status) {
        const auditId = `sva_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const decision =
          parsed.data.status === 'active'
            ? existing.status === 'pending_verification'
              ? 'approved'
              : 'reactivated'
            : parsed.data.status === 'rejected'
            ? 'rejected'
            : 'suspended';
        await firestoreSetDoc(
          'staff_verification_audits',
          auditId,
          {
            auditId,
            staffUid,
            staffName: String(existing.displayName || ''),
            staffEmail: String(existing.email || ''),
            invitationId: String(existing.invitationId || ''),
            department: String(parsed.data.primaryDepartment || existing.primaryDepartment || ''),
            assignedRole: String(parsed.data.role || existing.role || ''),
            decision,
            previousStatus: String(existing.status || ''),
            newStatus: parsed.data.status,
            decidedByUid: req.admin!.uid,
            decidedByName: req.admin!.displayName,
            decisionReason: parsed.data.reason?.trim() || `Status changed to ${parsed.data.status}`,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      await appendAuditLog(
        req,
        'account_change',
        parsed.data.primaryDepartment ? 'TRANSFER_OR_UPDATE_STAFF' : 'UPDATE_STAFF_PERMISSIONS',
        `admin_users/${staffUid}`,
        'success',
        {
          changes: parsed.data,
          previousDepartment: existing.primaryDepartment,
          previousStatus: existing.status,
        }
      );

      res.json({ staff: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Staff update failed' });
    }
  }
);

v1Router.post(
  '/admin/staff/:uid/revoke-session',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const staffUid = String(req.params.uid || '');
    if (!validateSafeId(staffUid)) {
      res.status(400).json({ error: 'Invalid staff UID.' });
      return;
    }
    try {
      const now = new Date().toISOString();
      const updated = await firestorePatchFields(
        'admin_users',
        staffUid,
        { sessionRevokedAt: now, updatedAt: now },
        req.admin!.idToken
      );

      const loginId = `lgn_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'staff_login_history',
        loginId,
        {
          loginId,
          uid: staffUid,
          email: String(updated.email || ''),
          department: String(updated.primaryDepartment || ''),
          outcome: 'session_revoked',
          detail: `Session revoked by ${req.admin!.email}`,
          createdAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'security',
        'REVOKE_STAFF_SESSION',
        `admin_users/${staffUid}`,
        'success'
      );

      if (typeof updated.email === 'string' && updated.email.includes('@')) {
        void triggerAutomaticWorkflowEmail({
          toEmail: updated.email,
          recipientName: typeof updated.displayName === 'string' ? updated.displayName : undefined,
          recipientUid: staffUid,
          recipientType: 'admin',
          department: 'user_management',
          eventType: 'login_alert',
          subject: 'SWAS TASKS Security Notice – Active Session Revoked',
          title: 'Control Centre Session Revoked',
          greeting: `Hello ${String(updated.displayName || 'Administrator')},`,
          bodyText: `Your active Control Centre session was revoked by ${req.admin!.email} on ${now}. Please sign in again to continue.`,
          sourceRecord: `admin_users/${staffUid}`,
          idempotencyKey: `revoke_session_${staffUid}_${now.slice(0, 16)}`,
          triggeredByUid: req.admin!.uid,
          triggeredByEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
      }

      res.json({ staff: updated, sessionRevokedAt: now });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Session revocation failed' });
    }
  }
);

// Login Attempt Monitoring Endpoint
const authAttemptSchema = z.object({
  email: z.string().email().max(254),
  outcome: z.enum(['check', 'failed']),
});

v1Router.post('/auth/log-attempt', authAttemptRateLimiter, (req, res: Response) => {
  const parsed = authAttemptSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid attempt payload.' });
    return;
  }
  if (parsed.data.outcome === 'check') {
    res.json(isEmailLocked(parsed.data.email));
    return;
  }
  const status = recordFailedAttempt(parsed.data.email);
  res.json(status);
});

// Current Authorized Administrator / Staff Profile
v1Router.get('/admin/me', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  rememberAdminSessionToken(req.admin!);
  const now = new Date().toISOString();
  const loginId = `lgn_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  void firestoreSetDoc(
    'staff_login_history',
    loginId,
    {
      loginId,
      uid: req.admin!.uid,
      email: req.admin!.email,
      department: req.admin!.primaryDepartment,
      outcome: 'success',
      detail: `Verified login (${req.admin!.role})`,
      createdAt: now,
    },
    req.admin!.idToken
  ).catch(() => undefined);

  res.json({
    uid: req.admin!.uid,
    email: req.admin!.email,
    displayName: req.admin!.displayName,
    phone: req.admin!.phone,
    emailVerified: req.admin!.emailVerified,
    phoneVerified: req.admin!.phoneVerified,
    primaryDepartment: req.admin!.primaryDepartment,
    role: req.admin!.role,
    status: req.admin!.status,
    verificationStatus: req.admin!.verificationStatus || 'approved',
    accessStatus: req.admin!.accessStatus || 'active',
    departments: req.admin!.departments,
    actions: req.admin!.actions,
    sessionRevokedAt: req.admin!.sessionRevokedAt,
    lastLoginAt: req.admin!.lastLoginAt || now,
    photoUrl: req.admin!.photoUrl,
    notificationPrefs: req.admin!.notificationPrefs,
  });
});

const updateOwnProfileSchema = z.object({
  displayName: z.string().min(2).max(120).optional(),
  phone: z.string().max(32).optional(),
  photoUrl: z.string().max(500).optional(),
  notificationPrefs: z
    .object({
      emailAlerts: z.boolean().optional(),
      securityAlerts: z.boolean().optional(),
      departmentMentions: z.boolean().optional(),
      dailyDigest: z.boolean().optional(),
    })
    .optional(),
});

v1Router.patch('/admin/me/profile', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = updateOwnProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update payload.', details: parsed.error.flatten() });
    return;
  }

  const now = new Date().toISOString();
  const updates: Record<string, unknown> = { updatedAt: now };
  if (parsed.data.displayName !== undefined) updates.displayName = parsed.data.displayName.trim();
  if (parsed.data.phone !== undefined) updates.phone = parsed.data.phone.trim();
  if (parsed.data.photoUrl !== undefined) updates.photoUrl = parsed.data.photoUrl.trim();
  if (parsed.data.notificationPrefs !== undefined) {
    updates.notificationPrefs = parsed.data.notificationPrefs;
  }

  try {
    const updated = await firestorePatchFields(
      'admin_users',
      req.admin!.uid,
      updates,
      req.admin!.idToken
    );
    await appendAuditLog(req, 'account_change', 'UPDATE_OWN_PROFILE', `admin_users/${req.admin!.uid}`, 'success');
    res.json({ profile: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Profile update failed' });
  }
});

// Main Dashboard Overview (Super Admin Only — 16+ Live Metrics from verified Firestore records)
v1Router.get('/admin/overview', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (req.admin!.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'Central overview is restricted to Super Administrator.' });
    return;
  }
  const token = req.admin!.idToken;
  try {
    const [
      users,
      clients,
      adminUsers,
      tasks,
      bids,
      taskProposals,
      assignments,
      workSubmissions,
      transactions,
      withdrawals,
      clientWithdrawals,
      logs,
      securityEvents,
      emailLogs,
      emailQueue,
      notificationFailures,
    ] = await Promise.all([
      firestoreListCollection('users', token, 500).catch(() => []),
      firestoreListCollection('clients', token, 500).catch(() => []),
      firestoreListCollection('admin_users', token, 200).catch(() => []),
      firestoreListCollection('tasks', token, 500).catch(() => []),
      firestoreListCollection('bids', token, 500).catch(() => []),
      firestoreListCollection('task_proposals', token, 500).catch(() => []),
      firestoreListCollection('assignments', token, 500).catch(() => []),
      firestoreListCollection('work_submissions', token, 500).catch(() => []),
      firestoreListCollection('transactions', token, 500).catch(() => []),
      firestoreListCollection('withdrawals', token, 500).catch(() => []),
      firestoreListCollection('client_withdrawal_requests', token, 500).catch(() => []),
      firestoreListCollection('activity_logs', token, 300).catch(() => []),
      firestoreListCollection('security_events', token, 200).catch(() => []),
      firestoreListCollection('email_logs', token, 300).catch(() => []),
      firestoreListCollection('emailQueue', token, 300).catch(() => []),
      firestoreListCollection('notificationFailures', token, 200).catch(() => []),
    ]);

    const verifiedPaymentsTotalKes = transactions
      .filter((t) => t.status === 'verified')
      .reduce((sum, t) => sum + Number(t.amountKes || 0), 0);

    const pendingRegistrations = users.filter((u) => {
      const c = resolveCanonicalAccountStatus(u);
      return (
        c === 'PENDING_APPROVAL' ||
        c === 'PENDING_VERIFICATION' ||
        c === 'PENDING_REVIEW' ||
        c === 'INFO_REQUESTED'
      );
    }).length;
    const approvedAccounts = users.filter((u) => {
      const c = resolveCanonicalAccountStatus(u);
      return c === 'ACTIVE' || c === 'APPROVED';
    }).length;
    const rejectedAccounts = users.filter((u) => resolveCanonicalAccountStatus(u) === 'REJECTED').length;
    const suspendedAccounts =
      users.filter((u) => {
        const c = resolveCanonicalAccountStatus(u);
        return c === 'SUSPENDED' || c === 'RESTRICTED';
      }).length +
      clients.filter(
        (c) =>
          (c.status === 'suspended' || c.status === 'restricted') &&
          !users.some((u) => u.uid === c.ownerUid)
      ).length;

    const publishedJobs = tasks.filter((t) =>
      ['published', 'open_for_proposals'].includes(String(t.status || ''))
    ).length;
    const pendingTasks = tasks.filter((t) => String(t.status || '') === 'pending').length;
    const activeAssignments = assignments.filter((a) =>
      ['active', 'in_progress', 'submitted', 'revision_requested', 'under_admin_review'].includes(
        String(a.status || '')
      )
    ).length;
    const completedTasks = tasks.filter((t) =>
      ['completed', 'approved'].includes(String(t.status || ''))
    ).length;
    const completedAssignments = assignments.filter((a) =>
      ['completed', 'approved'].includes(String(a.status || ''))
    ).length;

    const pendingBids =
      bids.filter((b) => String(b.status || '') === 'pending').length +
      taskProposals.filter((p) =>
        ['submitted', 'pending', 'under_review', 'shortlisted'].includes(String(p.status || ''))
      ).length;

    const pendingWorkSubmissions = workSubmissions.filter((s) =>
      ['submitted', 'under_review', 'under_admin_review', 'resubmitted'].includes(String(s.status || ''))
    ).length;

    const pendingWithdrawalsCount =
      withdrawals.filter((w) => ['pending', 'approved'].includes(String(w.status || ''))).length +
      clientWithdrawals.filter((w) =>
        ['pending', 'under_review', 'approved', 'processing'].includes(String(w.status || ''))
      ).length;
    const pendingTransactionsCount = transactions.filter((t) => String(t.status || '') === 'pending').length;
    const pendingPayments = pendingWithdrawalsCount + pendingTransactionsCount;

    const emailDeliveryIssues =
      emailLogs.filter((l) => ['failed', 'bounced', 'rejected'].includes(String(l.status || ''))).length +
      emailQueue.filter((q) => String(q.status || '') === 'dead_letter').length +
      notificationFailures.filter((f) => String(f.status || '') === 'dead_letter').length;

    const failedAutomatedOps =
      logs.filter((l) => String(l.result || '') === 'failed').length +
      emailQueue.filter((q) => String(q.status || '') === 'dead_letter').length;

    const recentErrors =
      securityEvents.filter((s) => !s.resolved && s.severity !== 'info').length + failedAutomatedOps;

    const sortedLogs = [...logs].sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

    res.json({
      metrics: {
        totalUsers: users.length,
        totalWorkers: users.filter((u) => u.accountType === 'worker' || u.accountType === 'hybrid').length,
        totalClients: clients.length,
        staffAccounts: adminUsers.length,
        pendingRegistrations,
        approvedAccounts,
        rejectedAccounts,
        suspendedAccounts,
        activeAccounts: approvedAccounts + clients.filter((c) => c.status === 'active').length,
        publishedTasks: publishedJobs,
        publishedJobs,
        pendingTasks,
        activeAssignments,
        completedAssignments,
        completedTasks,
        pendingBids,
        pendingWorkSubmissions,
        pendingPayments,
        verifiedPaymentsTotalKes,
        pendingWithdrawalsCount,
        emailDeliveryIssues,
        failedAutomatedOps,
        recentErrors,
      },
      recentActivity: sortedLogs.slice(0, 15),
      recentSecurityEvents: securityEvents.slice(0, 10),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Overview query failed';
    res.status(500).json({ error: message });
  }
});

// Department Endpoints
v1Router.get(
  '/admin/users',
  requireAdminAuth,
  requirePermission('user_management', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('users', req.admin!.idToken);
      res.json({ users: items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list users' });
    }
  }
);

const accountReviewDecisionSchema = z.object({
  action: z.enum(['approve', 'reject', 'request_info', 'suspend', 'reactivate']),
  reason: z.string().trim().max(600).optional().default(''),
});

function canReviewAccounts(admin: AuthenticatedRequest['admin']): boolean {
  if (!admin) return false;
  if (admin.role === 'SUPER_ADMIN') return true;
  const hasReviewDept =
    admin.departments.includes('user_management') || admin.departments.includes('client_management');
  if (!hasReviewDept) return false;
  return ['view', 'read', 'approve', 'reject', 'edit', 'update', 'suspend', 'manage'].some((a) =>
    admin.actions.includes(a)
  );
}

v1Router.get('/admin/account-reviews', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (!canReviewAccounts(req.admin)) {
    res.status(403).json({ error: 'Insufficient permissions to inspect account approvals.' });
    return;
  }
  const token = req.admin!.idToken;
  try {
    const [users, clients, decisions] = await Promise.all([
      firestoreListCollection('users', token, 500).catch(() => []),
      firestoreListCollection('clients', token, 500).catch(() => []),
      getAccountReviewDecisions(token).catch(() => []),
    ]);
    res.json({ users, clients, decisions });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load account review queue.',
    });
  }
});

v1Router.get(
  '/admin/account-reviews/:uid/history',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    if (!canReviewAccounts(req.admin)) {
      res.status(403).json({ error: 'Insufficient permissions to view review history.' });
      return;
    }
    const uid = String(req.params.uid || '');
    if (!validateSafeId(uid)) {
      res.status(400).json({ error: 'Invalid account UID.' });
      return;
    }
    try {
      const decisions = await getAccountReviewDecisions(req.admin!.idToken, uid);
      res.json({ decisions });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load account decision history.',
      });
    }
  }
);

v1Router.post(
  '/admin/account-reviews/:uid/decision',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin;
    if (
      !admin ||
      !(
        admin.role === 'SUPER_ADMIN' ||
        ((admin.departments.includes('user_management') || admin.departments.includes('client_management')) &&
          ['approve', 'reject', 'suspend', 'edit', 'update', 'manage'].some((a) =>
            admin.actions.includes(a)
          ))
      )
    ) {
      res.status(403).json({ error: 'Insufficient permissions to decide account reviews.' });
      return;
    }
    const targetUid = String(req.params.uid || '');
    if (!validateSafeId(targetUid)) {
      res.status(400).json({ error: 'Invalid target account UID.' });
      return;
    }
    const parsed = accountReviewDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid review decision action.' });
      return;
    }
    try {
      const outcome = await executeAccountReviewDecision({
        targetUid,
        action: parsed.data.action,
        reason: parsed.data.reason,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        actorDepartment: admin.departments.includes('client_management')
          ? 'client_management'
          : 'user_management',
        idToken: admin.idToken,
        correlationId: req.correlationId,
      });
      res.json({
        success: true,
        ...outcome,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Account review decision failed.';
      const status = msg.includes('not found') ? 404 : msg.includes('required') || msg.includes('specify') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  }
);

v1Router.post(
  '/admin/users/:id/suspend',
  requireAdminAuth,
  requirePermission('user_management', 'suspend'),
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.id || '');
    if (!validateSafeId(userId)) {
      res.status(400).json({ error: 'Invalid user ID format.' });
      return;
    }
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 400)
        : 'Administrative compliance suspension';
    try {
      const outcome = await executeAccountReviewDecision({
        targetUid: userId,
        action: 'suspend',
        reason,
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        actorRole: req.admin!.role,
        actorDepartment: 'user_management',
        idToken: req.admin!.idToken,
        correlationId: req.correlationId,
      });
      res.json({ user: outcome.user, client: outcome.client });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Suspend failed';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  }
);

v1Router.post(
  '/admin/users/:id/activate',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('user_management') &&
          ['edit', 'update', 'approve', 'manage'].some((a) => admin.actions.includes(a))))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'user_management:edit' or 'approve'." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.id || '');
    if (!validateSafeId(userId)) {
      res.status(400).json({ error: 'Invalid user ID format.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    try {
      const existing = await firestoreGetDoc('users', userId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }
      const prevCanonical = resolveCanonicalAccountStatus(existing);
      const outcome = await executeAccountReviewDecision({
        targetUid: userId,
        action: prevCanonical === 'PENDING_REVIEW' || prevCanonical === 'INFO_REQUESTED' ? 'approve' : 'reactivate',
        reason,
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        actorRole: req.admin!.role,
        actorDepartment: 'user_management',
        idToken: req.admin!.idToken,
        correlationId: req.correlationId,
      });
      res.json({ user: outcome.user, client: outcome.client });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Activate failed';
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  }
);

const userStatusUpdateSchema = z.object({
  status: z.enum(['pending', 'active', 'suspended', 'banned', 'recovery_requested']).optional(),
  verificationStatus: z.enum(['unverified', 'pending', 'verified', 'rejected']).optional(),
  reason: z.string().max(400).optional(),
});

v1Router.post(
  '/admin/users/:id/status',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('user_management') &&
          ['edit', 'update', 'approve', 'reject', 'suspend', 'manage'].some((a) =>
            admin.actions.includes(a)
          )))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'user_management' update access." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const userId = String(req.params.id || '');
    if (!validateSafeId(userId)) {
      res.status(400).json({ error: 'Invalid user ID format.' });
      return;
    }
    const parsed = userStatusUpdateSchema.safeParse(req.body);
    if (!parsed.success || (!parsed.data.status && !parsed.data.verificationStatus)) {
      res.status(400).json({ error: 'Provide status or verificationStatus update.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('users', userId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }
      const now = new Date().toISOString();
      const prevCanonical = resolveCanonicalAccountStatus(existing);
      const updates: Record<string, unknown> = {
        updatedAt: now,
        reviewedAt: now,
        reviewedByUid: req.admin!.uid,
        reviewedByEmail: req.admin!.email,
      };
      if (parsed.data.status) updates.status = parsed.data.status;
      if (parsed.data.verificationStatus) updates.verificationStatus = parsed.data.verificationStatus;
      if (parsed.data.reason) updates.reviewReason = parsed.data.reason;

      if (parsed.data.status === 'active') {
        updates.accountStatus = 'APPROVED';
        updates.approvedAt = now;
        updates.approvedByUid = req.admin!.uid;
      } else if (parsed.data.verificationStatus === 'rejected') {
        updates.accountStatus = 'REJECTED';
        updates.rejectionReason = parsed.data.reason || 'Verification rejected';
      } else if (parsed.data.status === 'suspended' || parsed.data.status === 'banned') {
        updates.accountStatus = 'SUSPENDED';
      } else if (parsed.data.status === 'pending') {
        updates.accountStatus = 'PENDING_REVIEW';
      }

      const updated = await firestorePatchFields('users', userId, updates, req.admin!.idToken);
      const nextCanonical = resolveCanonicalAccountStatus(updated);

      // Keep linked client profile synchronized when user status changes
      const linkedClient = await firestoreGetDoc('clients', userId, req.admin!.idToken).catch(() => null);
      if (linkedClient) {
        const clientSyncPatch: Record<string, unknown> = {
          updatedAt: now,
          reviewedAt: now,
          reviewedByUid: req.admin!.uid,
          reviewedByEmail: req.admin!.email,
        };
        if (parsed.data.status === 'active') {
          clientSyncPatch.status = 'active';
          clientSyncPatch.accountStatus = 'APPROVED';
          clientSyncPatch.approvedAt = now;
          clientSyncPatch.approvedByUid = req.admin!.uid;
        } else if (parsed.data.status === 'suspended' || parsed.data.status === 'banned') {
          clientSyncPatch.status = 'suspended';
          clientSyncPatch.accountStatus =
            parsed.data.verificationStatus === 'rejected' ? 'REJECTED' : 'SUSPENDED';
        } else if (parsed.data.status === 'pending') {
          clientSyncPatch.status = 'pending';
          clientSyncPatch.accountStatus = 'PENDING_REVIEW';
        }
        if (parsed.data.verificationStatus) {
          clientSyncPatch.verificationStatus = parsed.data.verificationStatus;
        }
        await firestorePatchFields('clients', userId, clientSyncPatch, req.admin!.idToken).catch(() => undefined);
      }

      await appendAuditLog(req, 'admin', 'UPDATE_USER_STATUS', `users/${userId}`, 'success', {
        ...updates,
        previousStatus: prevCanonical,
        newStatus: nextCanonical,
        reason: parsed.data.reason || '',
      });

      if (prevCanonical !== nextCanonical) {
        const targetRole =
          existing.accountType === 'hybrid'
            ? 'hybrid'
            : existing.accountType === 'client'
              ? 'client'
              : 'worker';
        await recordAccountReviewDecision({
          idToken: req.admin!.idToken,
          targetUid: userId,
          targetEmail: String(existing.email || ''),
          targetName: String(existing.fullName || 'Member'),
          targetRole,
          decision:
            nextCanonical === 'APPROVED'
              ? prevCanonical === 'PENDING_REVIEW' || prevCanonical === 'INFO_REQUESTED'
                ? 'approved'
                : 'reactivated'
              : nextCanonical === 'REJECTED'
                ? 'rejected'
                : 'suspended',
          previousStatus: prevCanonical,
          newStatus: nextCanonical,
          reason: parsed.data.reason,
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role,
          actorType: 'human',
        });
      }

      if (typeof existing.email === 'string') {
        const displayName = String(existing.fullName || 'Member');
        const portalUrl = `${OFFICIAL_PLATFORM_URL}/${existing.accountType === 'client' ? 'client' : 'worker'}/dashboard`;
        const isRejectedEvent = parsed.data.verificationStatus === 'rejected';
        const isVerifiedEvent = parsed.data.verificationStatus === 'verified';
        const isSuspendedEvent = parsed.data.status === 'suspended' || parsed.data.status === 'banned';
        const isReactivatedEvent = parsed.data.status === 'active';
        const eventType = isRejectedEvent
          ? 'account_rejected'
          : isSuspendedEvent
            ? 'account_suspended'
            : isVerifiedEvent || (isReactivatedEvent && prevCanonical === 'PENDING_REVIEW')
              ? 'account_approved'
              : isReactivatedEvent
                ? 'account_reactivated'
                : 'account_activated';
        const subject = isRejectedEvent
          ? 'SWAS TASKS – Account Verification Rejected'
          : isVerifiedEvent
            ? 'SWAS TASKS – Identity Verification Approved'
            : isSuspendedEvent
              ? `SWAS TASKS – Account ${parsed.data.status === 'banned' ? 'Banned' : 'Suspended'}`
              : 'SWAS TASKS – Account Status Updated';
        const bodyText = isRejectedEvent
          ? `Your SWAS TASKS account verification was declined.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`
          : isVerifiedEvent
            ? `Your SWAS TASKS account verification has been approved and your account is now verified.`
            : isSuspendedEvent
              ? `Your SWAS TASKS account status has been changed to ${parsed.data.status}.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`
              : `Your SWAS TASKS account has been updated (status: ${String(updated.status)}, verification: ${String(updated.verificationStatus)}).`;

        void triggerAutomaticWorkflowEmail({
          toEmail: existing.email,
          recipientName: displayName,
          recipientUid: userId,
          recipientType: existing.accountType === 'worker' ? 'worker' : 'user',
          department: 'user_management',
          eventType,
          subject,
          title: 'Account Update',
          greeting: `Hello ${displayName},`,
          bodyText,
          ctaLabel: isSuspendedEvent || isRejectedEvent ? 'Contact Support' : 'Open Workspace',
          ctaUrl: isSuspendedEvent || isRejectedEvent ? `${OFFICIAL_PLATFORM_URL}/support-portal` : portalUrl,
          vars: {
            DISPLAY_NAME: displayName,
            EMAIL: existing.email,
            REJECTION_REASON: parsed.data.reason || 'Administrative review update',
            LINK: isSuspendedEvent || isRejectedEvent ? `${OFFICIAL_PLATFORM_URL}/support-portal` : portalUrl,
          },
          sourceRecord: `users/${userId}`,
          idempotencyKey: `user_status_${userId}_${JSON.stringify(updates)}_${now.slice(0, 16)}`,
          triggeredByUid: req.admin!.uid,
          triggeredByEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
      }

      res.json({ user: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'User update failed' });
    }
  }
);

v1Router.get(
  '/admin/clients',
  requireAdminAuth,
  requirePermission('client_management', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('clients', req.admin!.idToken);
      res.json({ clients: items });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to list clients',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

const clientStatusUpdateSchema = z.object({
  status: z.enum(['pending', 'active', 'restricted', 'suspended']).optional(),
  verificationStatus: z.enum(['unverified', 'pending', 'verified', 'rejected']).optional(),
  reason: z.string().max(400).optional(),
});

v1Router.post(
  '/admin/clients/:id/status',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('client_management') &&
          ['edit', 'update', 'approve', 'reject', 'suspend', 'manage'].some((a) =>
            admin.actions.includes(a)
          )))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'client_management' update access." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const parsed = clientStatusUpdateSchema.safeParse(req.body);
    if (!parsed.success || (!parsed.data.status && !parsed.data.verificationStatus)) {
      res.status(400).json({ error: 'Provide status or verificationStatus update.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('clients', clientId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Client record not found.' });
        return;
      }
      const now = new Date().toISOString();
      const prevCanonical = resolveCanonicalAccountStatus(existing);
      const updates: Record<string, unknown> = {
        updatedAt: now,
        reviewedAt: now,
        reviewedByUid: req.admin!.uid,
        reviewedByEmail: req.admin!.email,
      };
      if (parsed.data.status) updates.status = parsed.data.status;
      if (parsed.data.verificationStatus) updates.verificationStatus = parsed.data.verificationStatus;
      if (parsed.data.reason) updates.reviewReason = parsed.data.reason;
      if (parsed.data.status === 'active') {
        updates.accountStatus = 'APPROVED';
        updates.approvedAt = now;
        updates.approvedByUid = req.admin!.uid;
      } else if (parsed.data.verificationStatus === 'rejected') {
        updates.accountStatus = 'REJECTED';
        updates.rejectionReason = parsed.data.reason || 'Client verification rejected';
      } else if (parsed.data.status === 'suspended') {
        updates.accountStatus = 'SUSPENDED';
      } else if (parsed.data.status === 'restricted') {
        updates.accountStatus = 'RESTRICTED';
      } else if (parsed.data.status === 'pending') {
        updates.accountStatus = 'PENDING_REVIEW';
      }

      const updated = await firestorePatchFields('clients', clientId, updates, req.admin!.idToken);
      const nextCanonical = resolveCanonicalAccountStatus(updated);

      // Sync linked user profile when ownerUid matches
      const ownerUid = String(existing.ownerUid || clientId);
      const linkedUser = await firestoreGetDoc('users', ownerUid, req.admin!.idToken).catch(() => null);
      if (linkedUser) {
        const userPatch: Record<string, unknown> = {
          updatedAt: now,
          reviewedAt: now,
          reviewedByUid: req.admin!.uid,
          reviewedByEmail: req.admin!.email,
        };
        if (parsed.data.status === 'active') {
          userPatch.status = 'active';
          userPatch.accountStatus = 'APPROVED';
          userPatch.approvedAt = now;
          userPatch.approvedByUid = req.admin!.uid;
        } else if (parsed.data.status === 'suspended') {
          userPatch.status = 'suspended';
          userPatch.accountStatus =
            parsed.data.verificationStatus === 'rejected' ? 'REJECTED' : 'SUSPENDED';
        } else if (parsed.data.status === 'restricted') {
          userPatch.status = 'restricted';
          userPatch.accountStatus = 'RESTRICTED';
        } else if (parsed.data.status === 'pending') {
          userPatch.status = 'pending';
          userPatch.accountStatus = 'PENDING_REVIEW';
        }
        if (parsed.data.verificationStatus) {
          userPatch.verificationStatus = parsed.data.verificationStatus;
        }
        if (parsed.data.reason) {
          userPatch.reviewReason = parsed.data.reason;
        }
        await firestorePatchFields('users', ownerUid, userPatch, req.admin!.idToken).catch(() => undefined);
      }

      await appendAuditLog(req, 'client', 'UPDATE_CLIENT_STATUS', `clients/${clientId}`, 'success', {
        ...updates,
        previousStatus: prevCanonical,
        newStatus: nextCanonical,
        reason: parsed.data.reason || '',
      });

      if (prevCanonical !== nextCanonical) {
        await recordAccountReviewDecision({
          idToken: req.admin!.idToken,
          targetUid: ownerUid,
          targetEmail: String(existing.email || ''),
          targetName: String(existing.name || existing.companyName || 'Client'),
          targetRole: 'client',
          decision:
            nextCanonical === 'APPROVED'
              ? prevCanonical === 'PENDING_REVIEW' || prevCanonical === 'INFO_REQUESTED'
                ? 'approved'
                : 'reactivated'
              : nextCanonical === 'REJECTED'
                ? 'rejected'
                : 'suspended',
          previousStatus: prevCanonical,
          newStatus: nextCanonical,
          reason: parsed.data.reason,
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role,
          actorType: 'human',
        });
      }

      if (typeof existing.email === 'string') {
        const displayName = String(existing.name || existing.companyName || 'Client');
        const isRejected = parsed.data.verificationStatus === 'rejected';
        const isVerified = parsed.data.verificationStatus === 'verified';
        const isRestricted = parsed.data.status === 'restricted' || parsed.data.status === 'suspended';
        const isReactivated = parsed.data.status === 'active';
        void triggerAutomaticWorkflowEmail({
          toEmail: existing.email,
          recipientName: displayName,
          recipientUid: ownerUid,
          recipientType: 'client',
          department: 'client_management',
          eventType: isRejected
            ? 'account_rejected'
            : isRestricted
              ? 'account_suspended'
              : isVerified || (isReactivated && prevCanonical === 'PENDING_REVIEW')
                ? 'account_approved'
                : isReactivated
                  ? 'account_reactivated'
                  : 'account_activated',
          subject: isRejected
            ? 'SWAS TASKS – Client Account Verification Declined'
            : isVerified
              ? 'SWAS TASKS – Client Account Verified'
              : isRestricted
                ? `SWAS TASKS – Client Account ${parsed.data.status === 'suspended' ? 'Suspended' : 'Restricted'}`
                : 'SWAS TASKS – Client Profile Updated',
          title: 'Client Account Notice',
          greeting: `Hello ${displayName},`,
          bodyText: isRejected
            ? `Your SWAS TASKS client account verification was declined.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`
            : isVerified
              ? 'Your SWAS TASKS client profile has been verified. You can now publish tasks and manage assignments.'
              : isRestricted
                ? `Your SWAS TASKS client account has been placed under '${parsed.data.status}' status.${parsed.data.reason ? ` Note: ${parsed.data.reason}` : ''}`
                : `Your SWAS TASKS client profile status is now '${String(updated.status)}' (verification: ${String(updated.verificationStatus)}).`,
          ctaLabel: isRestricted || isRejected ? 'Contact Support' : 'Open Client Dashboard',
          ctaUrl:
            isRestricted || isRejected
              ? `${OFFICIAL_PLATFORM_URL}/support-portal`
              : `${OFFICIAL_PLATFORM_URL}/client/dashboard`,
          vars: {
            DISPLAY_NAME: displayName,
            CLIENT_NAME: displayName,
            EMAIL: existing.email,
            REJECTION_REASON: parsed.data.reason || 'Administrative review update',
            LINK:
              isRestricted || isRejected
                ? `${OFFICIAL_PLATFORM_URL}/support-portal`
                : `${OFFICIAL_PLATFORM_URL}/client/dashboard`,
          },
          sourceRecord: `clients/${clientId}`,
          idempotencyKey: `client_status_${clientId}_${JSON.stringify(updates)}_${now.slice(0, 16)}`,
          triggeredByUid: req.admin!.uid,
          triggeredByEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
      }

      res.json({ client: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Client update failed' });
    }
  }
);

function requireClientManagementAction(actions: string[]) {
  return (req: express.Request, res: Response, next: express.NextFunction) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('client_management') &&
          actions.some((a) => admin.actions.includes(a))))
    ) {
      next();
      return;
    }
    res.status(403).json({
      error: `Insufficient permissions: requires 'client_management' (${actions.join(' / ')}) permission.`,
    });
  };
}

v1Router.post(
  '/admin/clients/:id/sync-auth-status',
  requireAdminAuth,
  requireClientManagementAction(['view', 'read', 'edit', 'update', 'approve', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    try {
      const result = await syncClientAuthStatus({ clientId, admin: req.admin! });
      if (!result.ok) {
        res.status(result.httpStatus).json({
          error: result.error,
          message: result.error,
          iamRequired: Boolean(result.iamRequired),
          code: result.iamRequired ? 'FIREBASE_ADMIN_IAM_REQUIRED' : 'FIREBASE_AUTH_UNAVAILABLE',
        });
        return;
      }
      res.json(result);
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to sync Firebase Auth status.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

v1Router.post(
  '/admin/clients/:id/resend-verification',
  requireAdminAuth,
  requireClientManagementAction(['edit', 'update', 'approve', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
      const result = await resendClientFirebaseVerificationEmail({
        clientId,
        admin: req.admin!,
        reason,
      });
      res.status(result.httpStatus).json({
        ...result,
        ...(result.ok
          ? {}
          : {
              error: result.message,
              code: result.iamRequired
                ? 'FIREBASE_ADMIN_IAM_REQUIRED'
                : result.httpStatus === 429
                ? 'RATE_LIMITED'
                : result.httpStatus === 409
                ? 'CLIENT_EMAIL_MISMATCH'
                : 'EMAIL_SERVICE_UNAVAILABLE',
            }),
      });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to resend verification email.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

v1Router.post(
  '/admin/clients/:id/send-password-reset',
  requireAdminAuth,
  requireClientManagementAction(['edit', 'update', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
      const result = await sendClientPasswordResetEmail({
        clientId,
        admin: req.admin!,
        reason,
      });
      res.status(result.httpStatus).json({
        ...result,
        ...(result.ok
          ? {}
          : {
              error: result.message,
              code: result.iamRequired ? 'FIREBASE_ADMIN_IAM_REQUIRED' : 'EMAIL_SERVICE_UNAVAILABLE',
            }),
      });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to send password reset email.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

const clientProfileEditSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  companyName: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(32).optional(),
  country: z.string().trim().max(80).optional(),
  region: z.string().trim().max(80).optional(),
  town: z.string().trim().max(80).optional(),
  accountTier: z.enum(['individual', 'business', 'enterprise']).optional(),
  businessDescription: z.string().trim().max(800).optional(),
  reason: z.string().trim().min(3).max(300),
});

v1Router.patch(
  '/admin/clients/:id/profile',
  requireAdminAuth,
  requireClientManagementAction(['edit', 'update', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const parsed = clientProfileEditSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide valid client profile fields and a change reason (min 3 characters).' });
      return;
    }
    try {
      const { reason, ...updates } = parsed.data;
      const client = await updateClientPermittedProfile({
        clientId,
        admin: req.admin!,
        updates,
        reason,
      });
      res.json({ client });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update client profile.' });
    }
  }
);

v1Router.post(
  '/admin/clients/:id/notes',
  requireAdminAuth,
  requireClientManagementAction(['edit', 'update', 'approve', 'reject', 'suspend', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (note.length < 3 || note.length > 1000) {
      res.status(400).json({ error: 'Internal note must be between 3 and 1000 characters.' });
      return;
    }
    try {
      const result = await addClientInternalNote({
        clientId,
        admin: req.admin!,
        note,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save internal note.' });
    }
  }
);

v1Router.get(
  '/admin/clients/:id/history',
  requireAdminAuth,
  requireClientManagementAction(['view', 'read', 'edit', 'update', 'approve', 'manage']),
  async (req: AuthenticatedRequest, res: Response) => {
    const clientId = String(req.params.id || '');
    if (!validateSafeId(clientId)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    try {
      const history = await getClientVerificationAndActivityHistory(clientId, req.admin!.idToken);
      res.json(history);
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to load client history.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

v1Router.get(
  '/admin/tasks',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.primaryDepartment === 'all' ||
        admin.departments.some((d) =>
          ['task_monitoring', 'bids_assignments', 'client_management', 'finance_control'].includes(d)
        ) ||
        ['job.create', 'job.edit', 'job.fund', 'job.allocate', 'job.supervise', 'job.approve', 'job.pay'].some(
          (p) => hasJobPermission(admin, p as JobPermissionKey)
        ))
    ) {
      next();
      return;
    }
    res.status(403).json({
      error: "Insufficient permissions: requires task monitoring, bids/assignments, client management, finance, or job permission.",
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('tasks', req.admin!.idToken);
      res.json({ tasks: items });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to list tasks',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

const moderateTaskSchema = z.object({
  status: z.enum(['pending', 'published', 'active', 'completed', 'rejected', 'reported', 'removed']),
  moderationNotes: z.string().max(1000).optional(),
});

v1Router.post(
  '/admin/tasks/:id/moderate',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('task_monitoring') &&
          ['edit', 'update', 'approve', 'reject', 'suspend', 'manage'].some((a) =>
            admin.actions.includes(a)
          )))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'task_monitoring' moderation access." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.id || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const parsed = moderateTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid moderation payload.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('tasks', taskId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      const now = new Date().toISOString();
      const updates: Record<string, unknown> = {
        status: parsed.data.status,
        updatedAt: now,
      };
      if (parsed.data.moderationNotes !== undefined) {
        updates.moderationNotes = parsed.data.moderationNotes.trim();
      }
      const updated = await firestorePatchFields('tasks', taskId, updates, req.admin!.idToken);
      await appendAuditLog(req, 'admin', `TASK_${parsed.data.status.toUpperCase()}`, `tasks/${taskId}`, 'success', updates);

      if (existing.clientId && (parsed.data.status === 'published' || parsed.data.status === 'rejected' || parsed.data.status === 'removed')) {
        const clientDoc = await firestoreGetDoc('clients', String(existing.clientId), req.admin!.idToken).catch(() => null);
        if (clientDoc && typeof clientDoc.email === 'string') {
          void triggerAutomaticWorkflowEmail({
            toEmail: clientDoc.email,
            recipientName: String(clientDoc.name || existing.clientName || 'Client'),
            recipientUid: String(clientDoc.ownerUid || existing.clientId),
            recipientType: 'client',
            department: 'task_monitoring',
            eventType: parsed.data.status === 'published' ? 'task_posted' : 'task_moderated',
            subject:
              parsed.data.status === 'published'
                ? `SWAS TASKS – Task Published: ${String(existing.title)}`
                : `SWAS TASKS – Task Moderation Notice: ${String(existing.title)}`,
            title: parsed.data.status === 'published' ? 'Task Published' : 'Task Moderation Update',
            greeting: `Hello ${String(clientDoc.name || 'Client')},`,
            bodyText:
              parsed.data.status === 'published'
                ? `Your task "${String(existing.title)}" (KES ${Number(existing.budgetKes || 0).toLocaleString()}) has passed moderation and is now published for worker bidding.`
                : `Your task "${String(existing.title)}" was marked as '${parsed.data.status}' during moderation.${parsed.data.moderationNotes ? ` Notes: ${parsed.data.moderationNotes}` : ''}`,
            sourceRecord: `tasks/${taskId}`,
            idempotencyKey: `task_mod_${taskId}_${parsed.data.status}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
        }
      }

      res.json({ task: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Task moderation failed' });
    }
  }
);

// --- Advanced Job Management, Funding, Allocation, Supervision & Payment Control ---

const PAYMENT_ARRANGEMENTS = [
  'advance_before_work',
  'post_approval',
  'advance_and_balance',
] as const;

function computePaymentTerms(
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

function deriveTaskFundingStatus(
  fundedAmountKes: number,
  budgetKes: number
): 'unfunded' | 'partially_funded' | 'funded' {
  if (fundedAmountKes <= 0) return 'unfunded';
  if (fundedAmountKes >= budgetKes) return 'funded';
  return 'partially_funded';
}

const inFlightJobPaymentKeys = new Set<string>();

async function recordJobFundingOperation(params: {
  req: AuthenticatedRequest;
  taskDoc: Record<string, unknown>;
  amountKes: number;
  fundingSource: 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer';
  payerName: string;
  providerRef: string;
  note?: string;
  assignmentId?: string;
}): Promise<{
  task: Record<string, unknown>;
  fundingRecord: Record<string, unknown>;
  transaction: Record<string, unknown>;
}> {
  const { req, taskDoc, amountKes, fundingSource, payerName, providerRef, note, assignmentId } = params;
  const admin = req.admin!;
  const taskId = String(taskDoc.taskId);
  const now = new Date().toISOString();
  const safeAmount = Math.round(amountKes);
  const budgetKes = Math.max(0, Number(taskDoc.budgetKes || 0));
  const prevFunded = Math.max(0, Number(taskDoc.fundedAmountKes || 0));
  const newFundedTotal = prevFunded + safeAmount;
  const arrangement = (
    PAYMENT_ARRANGEMENTS.includes(String(taskDoc.paymentArrangement) as (typeof PAYMENT_ARRANGEMENTS)[number])
      ? String(taskDoc.paymentArrangement)
      : 'post_approval'
  ) as (typeof PAYMENT_ARRANGEMENTS)[number];

  const advanceTarget = Math.max(0, Number(taskDoc.advanceAmountKes || 0));
  const advanceAllocatedKes = Math.min(safeAmount, advanceTarget);
  const balanceReservedKes = Math.max(0, safeAmount - advanceAllocatedKes);

  const fundingId = `fnd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const transactionId = `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const fundingRecord = await firestoreSetDoc(
    'job_funding_records',
    fundingId,
    {
      fundingId,
      taskId,
      taskTitle: String(taskDoc.title || 'Managed Job'),
      ...(assignmentId ? { assignmentId } : {}),
      ...(taskDoc.clientId ? { clientId: String(taskDoc.clientId) } : {}),
      payerName: payerName.trim(),
      fundingSource,
      amountKes: safeAmount,
      paymentArrangement: arrangement,
      advanceAllocatedKes,
      balanceReservedKes,
      providerRef: providerRef.trim(),
      status: 'verified',
      fundedByUid: admin.uid,
      fundedByEmail: admin.email,
      ...(note ? { note: note.trim().slice(0, 500) } : {}),
      createdAt: now,
      updatedAt: now,
    },
    admin.idToken
  );

  const transaction = await firestoreSetDoc(
    'transactions',
    transactionId,
    {
      transactionId,
      userId: String(taskDoc.clientId || admin.uid),
      type: 'job_funding',
      amountKes: safeAmount,
      platformFeeKes: 0,
      currency: 'KES',
      provider: fundingSource,
      providerRef: providerRef.trim(),
      taskId,
      ...(assignmentId ? { assignmentId } : {}),
      fundingRecordId: fundingId,
      processedByUid: admin.uid,
      processedByEmail: admin.email,
      note: `Job funding recorded for "${String(taskDoc.title || taskId)}" (${fundingSource})`,
      status: 'verified',
      reconciled: true,
      createdAt: now,
    },
    admin.idToken
  );

  const nextTaskFundingStatus = deriveTaskFundingStatus(newFundedTotal, budgetKes);
  const updatedTask = await firestorePatchFields(
    'tasks',
    taskId,
    {
      fundedAmountKes: newFundedTotal,
      fundingStatus: nextTaskFundingStatus,
      fundedByUid: admin.uid,
      fundedAt: now,
      fundingReference: providerRef.trim(),
      updatedAt: now,
    },
    admin.idToken
  );

  if (assignmentId) {
    const asgDoc = await firestoreGetDoc('assignments', assignmentId, admin.idToken).catch(() => null);
    if (asgDoc) {
      const agreed = Math.max(0, Number(asgDoc.agreedAmountKes || 0));
      const adv = Math.max(0, Number(asgDoc.advanceAmountKes || 0));
      const asgFundingStatus =
        asgDoc.finalTxId
          ? 'settled'
          : newFundedTotal >= agreed
          ? 'fully_funded'
          : adv > 0 && newFundedTotal >= adv
          ? 'advance_funded'
          : 'unfunded';
      await firestorePatchFields(
        'assignments',
        assignmentId,
        {
          fundedAmountKes: newFundedTotal,
          fundingStatus: asgFundingStatus,
          updatedAt: now,
        },
        admin.idToken
      ).catch(() => undefined);
    }
  }

  await appendAuditLog(
    req,
    'financial',
    'ADMIN_JOB_FUNDED',
    `tasks/${taskId}`,
    'success',
    {
      fundingId,
      transactionId,
      amountKes: safeAmount,
      newFundedTotal,
      fundingSource,
      providerRef: providerRef.trim(),
    }
  );

  const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await firestoreSetDoc(
    'notifications',
    notifId,
    {
      notificationId: notifId,
      department: 'bids_assignments',
      type: 'job_funding',
      title: `Job Funded: KES ${safeAmount.toLocaleString()}`,
      message: `${admin.displayName} funded "${String(taskDoc.title || taskId)}" via ${fundingSource.replace('_', ' ')} (Total funded: KES ${newFundedTotal.toLocaleString()}).`,
      read: false,
      createdAt: now,
    },
    admin.idToken
  ).catch(() => undefined);

  const clientId = typeof taskDoc.clientId === 'string' ? taskDoc.clientId : '';
  if (clientId && clientId !== 'platform_swas' && clientId !== 'platform_admin') {
    const clientDoc =
      (await firestoreGetDoc('clients', clientId, admin.idToken).catch(() => null)) ||
      (await firestoreGetDoc('users', clientId, admin.idToken).catch(() => null));
    if (clientDoc && typeof clientDoc.email === 'string') {
      const clientName = String(clientDoc.name || clientDoc.fullName || clientDoc.companyName || 'Client');
      void triggerAutomaticWorkflowEmail({
        toEmail: clientDoc.email,
        recipientName: clientName,
        recipientUid: clientId,
        recipientType: 'client',
        department: 'finance_control',
        eventType: 'deposit_confirmation',
        subject: `SWAS TASKS – Escrow Deposit Confirmed: KES ${safeAmount.toLocaleString()}`,
        title: 'Escrow Deposit Confirmed',
        greeting: `Hello ${clientName},`,
        bodyText: `Escrow funding of KES ${safeAmount.toLocaleString()} for "${String(taskDoc.title || taskId)}" has been verified (Reference: ${providerRef.trim()}, Method: ${fundingSource.replace('_', ' ')}).`,
        ctaLabel: 'View Payments & Escrow',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/payments`,
        vars: {
          DISPLAY_NAME: clientName,
          CLIENT_NAME: clientName,
          AMOUNT: safeAmount.toLocaleString(),
          CURRENCY: 'KES',
          TRANSACTION_REFERENCE: providerRef.trim(),
          TASK_TITLE: String(taskDoc.title || taskId),
          TASK_ID: taskId,
          LINK: `${OFFICIAL_PLATFORM_URL}/client/payments`,
        },
        sourceRecord: `job_funding_records/${fundingId}`,
        idempotencyKey: `deposit_conf_${fundingId}`,
        triggeredByUid: admin.uid,
        triggeredByEmail: admin.email,
        idToken: admin.idToken,
      });
    }
  }

  return { task: updatedTask, fundingRecord, transaction };
}

const adminCreateJobSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(5).max(5000),
  category: z.string().trim().min(2).max(80),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
  budgetKes: z.number().min(50).max(50000000),
  clientId: z.string().trim().max(128).optional().default('platform_swas'),
  clientName: z.string().trim().max(140).optional().default('SWAS TASKS Managed Operations'),
  deadline: z.string().trim().max(64).optional().default(''),
  expectedCompletionPeriod: z.string().trim().max(120).optional().default(''),
  requiredQualifications: z
    .union([z.string().trim().max(1000), z.array(z.string().trim().min(1).max(120)).max(20)])
    .optional(),
  expectedDeliveryFormat: z.string().trim().max(240).optional().default(''),
  additionalInstructions: z.string().trim().max(3000).optional().default(''),
  status: z.enum(['draft', 'pending', 'published', 'open_for_proposals', 'active']).default('published'),
  paymentArrangement: z.enum(PAYMENT_ARRANGEMENTS).default('post_approval'),
  advanceAmountKes: z.number().min(0).max(50000000).optional(),
  paymentConditions: z.string().trim().max(1000).optional().default(''),
  approvalRequired: z.boolean().default(true),
  allocationMode: z.enum(['open_bidding', 'individual', 'team']).default('open_bidding'),
  assignedTeamName: z.string().trim().max(140).optional().default(''),
  fundImmediately: z.boolean().optional().default(false),
  fundedAmountKes: z.number().min(0).max(50000000).optional().default(0),
  fundingSource: z
    .enum(['platform_reserve', 'client_wallet', 'mpesa', 'bank_transfer'])
    .optional()
    .default('platform_reserve'),
  fundingReference: z.string().trim().max(128).optional().default(''),
});

v1Router.post(
  '/admin/jobs',
  requireAdminAuth,
  requireJobPermission('job.create'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = adminCreateJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid job creation payload.', details: parsed.error.flatten() });
      return;
    }

    const d = parsed.data;
    const safeClientId = d.clientId && validateSafeId(d.clientId) ? d.clientId : 'platform_swas';

    if (d.fundImmediately && d.fundedAmountKes > 0 && !hasJobPermission(req.admin!, 'job.fund')) {
      res.status(403).json({
        error: "You have permission to create jobs, but funding requires 'job.fund' or Finance Control approval access.",
      });
      return;
    }

    try {
      let resolvedClientName = d.clientName;
      if (safeClientId !== 'platform_swas') {
        const clientDoc =
          (await firestoreGetDoc('clients', safeClientId, req.admin!.idToken).catch(() => null)) ||
          (await firestoreGetDoc('users', safeClientId, req.admin!.idToken).catch(() => null));
        if (clientDoc) {
          resolvedClientName = String(clientDoc.companyName || clientDoc.name || clientDoc.fullName || resolvedClientName);
        }
      }

      const budgetKes = Math.round(d.budgetKes);
      const { advanceAmountKes, remainingBalanceKes } = computePaymentTerms(
        budgetKes,
        d.paymentArrangement,
        d.advanceAmountKes
      );

      const now = new Date().toISOString();
      const taskId = `tsk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

      const taskDoc = await firestoreSetDoc(
        'tasks',
        taskId,
        {
          taskId,
          clientId: safeClientId,
          clientName: resolvedClientName,
          title: d.title,
          description: d.description,
          category: d.category,
          skills: d.skills,
          budgetKes,
          status: d.status,
          ...(d.deadline ? { deadline: d.deadline } : {}),
          ...(d.expectedCompletionPeriod ? { expectedCompletionPeriod: d.expectedCompletionPeriod } : {}),
          ...(d.requiredQualifications ? { requiredQualifications: d.requiredQualifications } : {}),
          ...(d.expectedDeliveryFormat ? { expectedDeliveryFormat: d.expectedDeliveryFormat } : {}),
          ...(d.additionalInstructions ? { additionalInstructions: d.additionalInstructions } : {}),
          applicationsPaused: false,
          applicationsClosed: false,
          jobSource: 'admin_staff',
          fundingStatus: 'unfunded',
          fundedAmountKes: 0,
          paymentArrangement: d.paymentArrangement,
          advanceAmountKes,
          remainingBalanceKes,
          ...(d.paymentConditions ? { paymentConditions: d.paymentConditions } : {}),
          approvalRequired: d.approvalRequired,
          allocationMode: d.allocationMode,
          ...(d.assignedTeamName ? { assignedTeamName: d.assignedTeamName } : {}),
          createdByUid: req.admin!.uid,
          createdByEmail: req.admin!.email,
          ...(d.status === 'published' || d.status === 'open_for_proposals'
            ? { publishedByUid: req.admin!.uid, publishedAt: now }
            : {}),
          createdAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(req, 'admin', 'ADMIN_JOB_CREATED', `tasks/${taskId}`, 'success', {
        title: d.title,
        budgetKes,
        paymentArrangement: d.paymentArrangement,
        advanceAmountKes,
        remainingBalanceKes,
        status: d.status,
        allocationMode: d.allocationMode,
      });

      let fundingResult: {
        task: Record<string, unknown>;
        fundingRecord: Record<string, unknown>;
        transaction: Record<string, unknown>;
      } | null = null;

      if (d.fundImmediately && d.fundedAmountKes > 0) {
        fundingResult = await recordJobFundingOperation({
          req,
          taskDoc,
          amountKes: d.fundedAmountKes,
          fundingSource: d.fundingSource,
          payerName: resolvedClientName,
          providerRef: d.fundingReference || `FND-${Date.now()}`,
          note: 'Initial funding recorded during job creation',
        });
      }

      res.status(201).json({
        task: fundingResult ? fundingResult.task : taskDoc,
        fundingRecord: fundingResult?.fundingRecord || null,
        transaction: fundingResult?.transaction || null,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create job.' });
    }
  }
);

const adminUpdateJobSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  description: z.string().trim().min(3).max(5000).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  budgetKes: z.number().min(50).max(50000000).optional(),
  clientId: z.string().trim().max(128).optional(),
  clientName: z.string().trim().max(140).optional(),
  deadline: z.string().trim().max(64).optional(),
  expectedCompletionPeriod: z.string().trim().max(120).optional(),
  requiredQualifications: z
    .union([z.string().trim().max(1000), z.array(z.string().trim().min(1).max(120)).max(20)])
    .optional(),
  expectedDeliveryFormat: z.string().trim().max(240).optional(),
  additionalInstructions: z.string().trim().max(3000).optional(),
  applicationsPaused: z.boolean().optional(),
  applicationsClosed: z.boolean().optional(),
  status: z
    .enum([
      'draft',
      'pending',
      'published',
      'open_for_proposals',
      'paused',
      'closed_for_applications',
      'assigned',
      'in_progress',
      'under_admin_review',
      'active',
      'completed',
      'cancelled',
      'rejected',
      'reported',
      'removed',
    ])
    .optional(),
  paymentArrangement: z.enum(PAYMENT_ARRANGEMENTS).optional(),
  advanceAmountKes: z.number().min(0).max(50000000).optional(),
  paymentConditions: z.string().trim().max(1000).optional(),
  approvalRequired: z.boolean().optional(),
  allocationMode: z.enum(['open_bidding', 'individual', 'team']).optional(),
  assignedTeamName: z.string().trim().max(140).optional(),
  moderationNotes: z.string().trim().max(1000).optional(),
});

v1Router.patch(
  '/admin/jobs/:taskId',
  requireAdminAuth,
  requireJobPermission('job.edit', 'job.create'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.taskId || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const parsed = adminUpdateJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid job update payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const existing = await firestoreGetDoc('tasks', taskId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }

      const d = parsed.data;
      const now = new Date().toISOString();
      const targetBudget =
        d.budgetKes !== undefined ? Math.round(d.budgetKes) : Math.round(Number(existing.budgetKes || 0));

      const linkedAssignments = await firestoreQueryByField(
        'assignments',
        'taskId',
        'EQUAL',
        taskId,
        req.admin!.idToken,
        50
      ).catch(() => []);
      const totalDisbursed = linkedAssignments.reduce(
        (acc, a) => acc + Number(a.advancePaidKes || 0) + Number(a.finalPaidKes || 0),
        0
      );
      if (targetBudget < totalDisbursed) {
        res.status(400).json({
          error: `Job budget (KES ${targetBudget.toLocaleString()}) cannot be reduced below already disbursed worker payments (KES ${totalDisbursed.toLocaleString()}).`,
        });
        return;
      }

      const targetArrangement = (d.paymentArrangement ||
        existing.paymentArrangement ||
        'post_approval') as (typeof PAYMENT_ARRANGEMENTS)[number];
      const requestedAdv =
        d.advanceAmountKes !== undefined
          ? d.advanceAmountKes
          : existing.advanceAmountKes !== undefined
          ? Number(existing.advanceAmountKes)
          : undefined;

      const { advanceAmountKes, remainingBalanceKes } = computePaymentTerms(
        targetBudget,
        targetArrangement,
        requestedAdv
      );

      const fundedKes = Math.max(0, Number(existing.fundedAmountKes || 0));
      const updates: Record<string, unknown> = {
        budgetKes: targetBudget,
        paymentArrangement: targetArrangement,
        advanceAmountKes,
        remainingBalanceKes,
        fundingStatus: deriveTaskFundingStatus(fundedKes, targetBudget),
        updatedAt: now,
      };

      if (d.title !== undefined) updates.title = d.title;
      if (d.description !== undefined) updates.description = d.description;
      if (d.category !== undefined) updates.category = d.category;
      if (d.skills !== undefined) updates.skills = d.skills;
      if (d.clientId !== undefined && validateSafeId(d.clientId)) updates.clientId = d.clientId;
      if (d.clientName !== undefined) updates.clientName = d.clientName;
      if (d.deadline !== undefined) updates.deadline = d.deadline;
      if (d.expectedCompletionPeriod !== undefined) updates.expectedCompletionPeriod = d.expectedCompletionPeriod;
      if (d.requiredQualifications !== undefined) updates.requiredQualifications = d.requiredQualifications;
      if (d.expectedDeliveryFormat !== undefined) updates.expectedDeliveryFormat = d.expectedDeliveryFormat;
      if (d.additionalInstructions !== undefined) updates.additionalInstructions = d.additionalInstructions;
      if (d.applicationsPaused !== undefined) {
        updates.applicationsPaused = d.applicationsPaused;
        if (d.status === undefined) {
          updates.status = d.applicationsPaused ? 'paused' : 'published';
        }
      }
      if (d.applicationsClosed !== undefined) {
        updates.applicationsClosed = d.applicationsClosed;
        if (d.status === undefined) {
          updates.status = d.applicationsClosed ? 'closed_for_applications' : 'published';
        }
      }
      if (d.status !== undefined) {
        updates.status = d.status;
        if ((d.status === 'published' || d.status === 'open_for_proposals') && !existing.publishedAt) {
          updates.publishedByUid = req.admin!.uid;
          updates.publishedAt = now;
        }
        if (d.status === 'paused') updates.applicationsPaused = true;
        else if (d.status === 'closed_for_applications') updates.applicationsClosed = true;
        else if (d.status === 'published' || d.status === 'open_for_proposals') {
          updates.applicationsPaused = false;
          updates.applicationsClosed = false;
        }
      }
      if (d.paymentConditions !== undefined) updates.paymentConditions = d.paymentConditions;
      if (d.approvalRequired !== undefined) updates.approvalRequired = d.approvalRequired;
      if (d.allocationMode !== undefined) updates.allocationMode = d.allocationMode;
      if (d.assignedTeamName !== undefined) updates.assignedTeamName = d.assignedTeamName;
      if (d.moderationNotes !== undefined) updates.moderationNotes = d.moderationNotes;

      const updated = await firestorePatchFields('tasks', taskId, updates, req.admin!.idToken);

      if (
        (updates.status === 'published' || updates.status === 'open_for_proposals') &&
        existing.status !== 'published' &&
        existing.status !== 'open_for_proposals' &&
        !existing.publishedAt
      ) {
        void notifyTaskPublishedWorkflow({
          task: updated,
          clientUid: String(updated.clientId || req.admin!.uid),
          clientEmail: String(updated.createdByEmail || req.admin!.email),
          clientName: String(updated.clientName || 'SWAS TASKS Client'),
          idToken: req.admin!.idToken,
        }).catch(() => undefined);
      } else if (updates.applicationsPaused === true && existing.applicationsPaused !== true) {
        void notifyPortalStateChangedWorkflow({
          task: updated,
          portalState: 'paused',
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        }).catch(() => undefined);
      } else if (updates.applicationsClosed === true && existing.applicationsClosed !== true) {
        void notifyPortalStateChangedWorkflow({
          task: updated,
          portalState: 'closed',
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        }).catch(() => undefined);
      } else if (
        (updates.applicationsPaused === false && existing.applicationsPaused === true) ||
        (updates.applicationsClosed === false && existing.applicationsClosed === true)
      ) {
        void notifyPortalStateChangedWorkflow({
          task: updated,
          portalState: 'opened',
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        }).catch(() => undefined);
      }

      await appendAuditLog(req, 'admin', 'ADMIN_JOB_UPDATED', `tasks/${taskId}`, 'success', {
        updatedFields: Object.keys(updates),
        budgetKes: targetBudget,
        paymentArrangement: targetArrangement,
        advanceAmountKes,
        remainingBalanceKes,
      });

      res.json({ task: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update job.' });
    }
  }
);

const fundJobSchema = z.object({
  amountKes: z.number().min(1).max(50000000),
  fundingSource: z
    .enum(['platform_reserve', 'client_wallet', 'mpesa', 'bank_transfer'])
    .default('platform_reserve'),
  payerName: z.string().trim().min(2).max(140).optional(),
  providerRef: z.string().trim().min(2).max(128),
  assignmentId: z.string().trim().max(128).optional(),
  note: z.string().trim().max(500).optional(),
});

v1Router.post(
  '/admin/jobs/:taskId/fund',
  requireAdminAuth,
  requireJobPermission('job.fund'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.taskId || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const parsed = fundJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid job funding payload.', details: parsed.error.flatten() });
      return;
    }

    const refKey = `fund_${taskId}_${parsed.data.providerRef.trim().toLowerCase()}`;
    if (inFlightJobPaymentKeys.has(refKey)) {
      res.status(409).json({ error: 'Duplicate job funding submission blocked.' });
      return;
    }
    inFlightJobPaymentKeys.add(refKey);

    try {
      const taskDoc = await firestoreGetDoc('tasks', taskId, req.admin!.idToken);
      if (!taskDoc) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }

      const existingFundings = await firestoreQueryByField(
        'job_funding_records',
        'taskId',
        'EQUAL',
        taskId,
        req.admin!.idToken,
        50
      ).catch(() => []);
      if (
        existingFundings.some(
          (f) => String(f.providerRef || '').toLowerCase() === parsed.data.providerRef.trim().toLowerCase()
        )
      ) {
        res.status(409).json({
          error: `Funding reference '${parsed.data.providerRef.trim()}' has already been recorded for this job.`,
        });
        return;
      }

      const result = await recordJobFundingOperation({
        req,
        taskDoc,
        amountKes: parsed.data.amountKes,
        fundingSource: parsed.data.fundingSource,
        payerName: parsed.data.payerName || String(taskDoc.clientName || req.admin!.displayName),
        providerRef: parsed.data.providerRef,
        note: parsed.data.note,
        assignmentId:
          parsed.data.assignmentId && validateSafeId(parsed.data.assignmentId)
            ? parsed.data.assignmentId
            : undefined,
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to record job funding.' });
    } finally {
      inFlightJobPaymentKeys.delete(refKey);
    }
  }
);

const teamMemberSchema = z.object({
  uid: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(140),
  role: z.string().trim().max(80).optional(),
  sharePercent: z.number().min(1).max(100).optional(),
});

const allocateJobSchema = z.object({
  allocationType: z.enum(['individual', 'team']).default('individual'),
  workerUid: z.string().trim().min(1).max(128),
  clientUid: z.string().trim().min(1).max(128).optional(),
  teamName: z.string().trim().max(140).optional().default(''),
  teamMembers: z.array(teamMemberSchema).max(20).optional().default([]),
  agreedAmountKes: z.number().min(50).max(50000000).optional(),
  paymentArrangement: z.enum(PAYMENT_ARRANGEMENTS).optional(),
  advanceAmountKes: z.number().min(0).max(50000000).optional(),
  paymentConditions: z.string().trim().max(1000).optional(),
  approvalRequired: z.boolean().optional(),
  deadline: z.string().trim().max(64).optional(),
  note: z.string().trim().max(500).optional(),
});

v1Router.get(
  '/admin/accounts/eligible',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const rawRole = String(req.query.role || '').trim().toLowerCase();
    if (rawRole !== 'worker' && rawRole !== 'client') {
      res.status(400).json({
        error: 'Invalid role query parameter. Use role=worker or role=client.',
        code: 'INVALID_ROLE',
      });
      return;
    }
    const role: AllocationRole = rawRole;
    const query = String(req.query.q || '').trim().slice(0, 120);
    const parsedLimit = Number.parseInt(String(req.query.limit || '25'), 10);
    const limit = Number.isFinite(parsedLimit)
      ? Math.max(1, Math.min(100, parsedLimit))
      : 25;

    const includeStatusBreakdown = String(req.query.includeStatusBreakdown || '').trim().toLowerCase() === 'true';

    try {
      const [userDocs, clientDocs, taskDocs, assignmentDocs] = await Promise.all([
        firestoreListCollection('users', req.admin!.idToken, 500),
        role === 'client'
          ? firestoreListCollection('clients', req.admin!.idToken, 500).catch(() => [])
          : Promise.resolve([]),
        firestoreListCollection('tasks', req.admin!.idToken, 500).catch(() => []),
        firestoreListCollection('assignments', req.admin!.idToken, 500).catch(() => []),
      ]);

      // Count active task allocations per UID (real Firestore records only).
      const activeCountByUid = new Map<string, number>();
      const bumpCount = (uid: string) => {
        if (!uid) return;
        activeCountByUid.set(uid, (activeCountByUid.get(uid) || 0) + 1);
      };
      if (role === 'client') {
        for (const t of taskDocs) {
          const st = String(t.status || '').trim().toLowerCase();
          const allocStage = String(t.clientAllocationStage || '').trim().toLowerCase();
          const cid = String(t.clientId || '').trim();
          if (!cid || cid === 'platform_swas') continue;
          const isActiveClientTask =
            ['assigned', 'active', 'in_progress', 'submitted_for_review', 'under_admin_review'].includes(st) ||
            ['awaiting_client_verification', 'client_verified', 'clarification_requested', 'ready_for_work', 'in_progress'].includes(allocStage);
          if (isActiveClientTask) bumpCount(cid);
        }
      } else {
        for (const a of assignmentDocs) {
          const st = String(a.status || '').trim().toLowerCase();
          if (['cancelled', 'completed', 'approved'].includes(st)) continue;
          const wuid = String(a.workerUid || '').trim();
          if (wuid) bumpCount(wuid);
          if (Array.isArray(a.teamMemberUids)) {
            for (const m of a.teamMemberUids) {
              const ms = String(m || '').trim();
              if (ms && ms !== wuid) bumpCount(ms);
            }
          }
        }
      }

      const classifyAvailability = (
        doc: Record<string, unknown>,
        eligible: boolean,
        activeCount: number
      ): 'available' | 'allocated' | 'unavailable' | 'suspended' => {
        const st = String(doc.status || '').trim().toLowerCase();
        if (['suspended', 'restricted', 'banned', 'deactivated', 'rejected'].includes(st) || doc.authDisabled === true) {
          return 'suspended';
        }
        if (!eligible) return 'unavailable';
        return activeCount > 0 ? 'allocated' : 'available';
      };

      const byUid = new Map<string, EligibleAccountSummary>();
      const unavailableByUid = new Map<string, EligibleAccountSummary>();
      // Track every UID present in `users` so an ineligible `users/{uid}` (e.g., suspended/pending)
      // cannot be bypassed by a stale record in `clients/{uid}`.
      const seenUserUids = new Set<string>();

      const processDoc = (
        doc: Record<string, unknown>,
        source: 'users' | 'clients',
        uid: string
      ) => {
        const reason = getAllocationIneligibilityReason(doc, role, source);
        const summary = toEligibleAccountSummary(doc, role, source);
        const activeAllocationCount = activeCountByUid.get(uid) || 0;
        const eligible = reason === null;
        const enriched: EligibleAccountSummary = {
          ...summary,
          activeAllocationCount,
          availabilityStatus: classifyAvailability(doc, eligible, activeAllocationCount),
          eligible,
          ...(reason ? { ineligibilityReason: reason } : {}),
        };
        if (!matchesAccountSearch(enriched, query)) return;
        if (eligible) {
          byUid.set(uid, enriched);
        } else if (includeStatusBreakdown) {
          const acctType = String(doc.accountType || doc.role || (source === 'clients' ? 'client' : '')).toLowerCase();
          const roleRelevant =
            role === 'client'
              ? acctType === 'client' || acctType === 'hybrid' || source === 'clients'
              : acctType === 'worker' || acctType === 'hybrid';
          if (roleRelevant) unavailableByUid.set(uid, enriched);
        }
      };

      for (const doc of userDocs) {
        const uid = String(doc.uid || doc.id || '').trim();
        if (!uid) continue;
        seenUserUids.add(uid);
        processDoc(doc, 'users', uid);
      }

      if (role === 'client') {
        for (const doc of clientDocs) {
          const uid = String(doc.ownerUid || doc.clientId || doc.id || '').trim();
          if (!uid || seenUserUids.has(uid) || byUid.has(uid) || unavailableByUid.has(uid)) continue;
          processDoc(doc, 'clients', uid);
        }
      }

      const accounts = Array.from(byUid.values())
        .sort((a, b) => a.fullName.localeCompare(b.fullName))
        .slice(0, limit);

      const payload: Record<string, unknown> = {
        role,
        query,
        count: accounts.length,
        accounts,
      };
      if (includeStatusBreakdown) {
        payload.unavailableAccounts = Array.from(unavailableByUid.values())
          .sort((a, b) => a.fullName.localeCompare(b.fullName))
          .slice(0, limit);
      }

      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load eligible accounts.',
      });
    }
  }
);

v1Router.post(
  '/admin/jobs/:taskId/allocate',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.taskId || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const parsed = allocateJobSchema.safeParse(req.body);
    if (!parsed.success || !validateSafeId(parsed.data.workerUid)) {
      res.status(400).json({ error: 'Invalid job allocation payload.', details: parsed.error?.flatten() });
      return;
    }

    const d = parsed.data;
    if (d.clientUid && !validateSafeId(d.clientUid)) {
      res.status(400).json({ error: 'Invalid client UID.', code: 'CLIENT_NOT_ELIGIBLE' });
      return;
    }

    try {
      const [taskDoc, existingAssignments, leadWorkerDoc, selectedClientUserDoc, selectedClientDoc] = await Promise.all([
        firestoreGetDoc('tasks', taskId, req.admin!.idToken),
        firestoreQueryByField('assignments', 'taskId', 'EQUAL', taskId, req.admin!.idToken).catch(() => []),
        firestoreGetDoc('users', d.workerUid, req.admin!.idToken),
        d.clientUid
          ? firestoreGetDoc('users', d.clientUid, req.admin!.idToken)
          : Promise.resolve(null),
        d.clientUid
          ? firestoreGetDoc('clients', d.clientUid, req.admin!.idToken).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!taskDoc) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }

      const clientGateLogs = (await firestoreQueryByField(
        'task_activity_logs',
        'taskId',
        'EQUAL',
        taskId,
        req.admin!.idToken
      ).catch(() => [])) as ClientAllocationLogLike[];
      const clientGateError = getWorkerAssignmentClientGateError(taskDoc, clientGateLogs);
      if (clientGateError) {
        res.status(409).json({
          error: clientGateError,
          code: 'CLIENT_VERIFICATION_REQUIRED',
        });
        return;
      }

      const activeAssignment =
        existingAssignments.find((a) => String(a.status || '').toLowerCase() !== 'cancelled') || null;
      const taskAllocError = getAllocationEligibilityError(taskDoc, activeAssignment);
      if (taskAllocError) {
        const isAlreadyAllocated =
          Boolean(activeAssignment) ||
          ['Allocated', 'In Progress'].includes(resolveUnifiedBidStatus(taskDoc, activeAssignment));
        res.status(409).json({
          error: taskAllocError,
          code: isAlreadyAllocated ? 'ALREADY_ALLOCATED' : 'TASK_NOT_APPROVED',
        });
        return;
      }

      const leadIneligibility = getAllocationIneligibilityReason(leadWorkerDoc, 'worker', 'users');
      if (leadIneligibility) {
        res.status(400).json({
          error: leadIneligibility,
          code: 'WORKER_NOT_ELIGIBLE',
          workerUid: d.workerUid,
          reason: leadIneligibility,
        });
        return;
      }
      const verifiedLeadWorkerDoc = leadWorkerDoc!;

      let resolvedClientId = String(taskDoc.clientId || 'platform_swas');
      let resolvedClientName = String(taskDoc.clientName || 'SWAS TASKS');
      if (d.clientUid) {
        // Prefer users/{uid} when present so an ineligible users record cannot be bypassed by clients/{uid}.
        const clientSourceDoc = selectedClientUserDoc || selectedClientDoc;
        const clientSourceCol = selectedClientUserDoc ? 'users' : 'clients';
        const clientIneligibility = getAllocationIneligibilityReason(
          clientSourceDoc,
          'client',
          clientSourceCol
        );
        if (clientIneligibility) {
          res.status(400).json({
            error: clientIneligibility,
            code: 'CLIENT_NOT_ELIGIBLE',
            clientUid: d.clientUid,
            reason: clientIneligibility,
          });
          return;
        }
        const verifiedClientSummary = toEligibleAccountSummary(
          clientSourceDoc!,
          'client',
          clientSourceCol
        );
        resolvedClientId = d.clientUid;
        resolvedClientName = verifiedClientSummary.fullName;
      }

      const validatedTeamMembers: { uid: string; name: string; role?: string; sharePercent?: number }[] = [];
      const teamMemberUids: string[] = [];
      if (d.allocationType === 'team') {
        const rawMembers = d.teamMembers.length > 0
          ? d.teamMembers
          : [{ uid: d.workerUid, name: String(verifiedLeadWorkerDoc.fullName || verifiedLeadWorkerDoc.email), role: 'Team Lead', sharePercent: 100 }];

        for (const m of rawMembers) {
          if (!validateSafeId(m.uid)) {
            res.status(400).json({
              error: `Invalid team member UID (${m.uid}).`,
              code: 'WORKER_NOT_ELIGIBLE',
              memberUid: m.uid,
            });
            return;
          }
          const memberDoc =
            m.uid === d.workerUid
              ? verifiedLeadWorkerDoc
              : await firestoreGetDoc('users', m.uid, req.admin!.idToken).catch(() => null);
          const memberIneligibility = getAllocationIneligibilityReason(memberDoc, 'worker', 'users');
          if (memberIneligibility) {
            res.status(400).json({
              error: `Team member ${m.name} (${m.uid}): ${memberIneligibility}`,
              code: 'WORKER_NOT_ELIGIBLE',
              memberUid: m.uid,
              reason: memberIneligibility,
            });
            return;
          }
          if (!teamMemberUids.includes(m.uid)) {
            teamMemberUids.push(m.uid);
            validatedTeamMembers.push({
              uid: m.uid,
              name: String(memberDoc!.fullName || memberDoc!.email || m.name),
              ...(m.role ? { role: m.role } : {}),
              ...(m.sharePercent !== undefined ? { sharePercent: m.sharePercent } : {}),
            });
          }
        }
        if (!teamMemberUids.includes(d.workerUid)) {
          teamMemberUids.unshift(d.workerUid);
          validatedTeamMembers.unshift({
            uid: d.workerUid,
            name: String(verifiedLeadWorkerDoc.fullName || verifiedLeadWorkerDoc.email || d.workerUid),
            role: 'Team Lead',
          });
        }
      }

      const agreedAmountKes = Math.round(
        d.agreedAmountKes !== undefined ? d.agreedAmountKes : Number(taskDoc.budgetKes || 0)
      );
      const paymentArrangement = (d.paymentArrangement ||
        taskDoc.paymentArrangement ||
        'post_approval') as (typeof PAYMENT_ARRANGEMENTS)[number];
      const requestedAdv =
        d.advanceAmountKes !== undefined
          ? d.advanceAmountKes
          : taskDoc.advanceAmountKes !== undefined
          ? Number(taskDoc.advanceAmountKes)
          : undefined;
      const { advanceAmountKes, remainingBalanceKes } = computePaymentTerms(
        agreedAmountKes,
        paymentArrangement,
        requestedAdv
      );

      const fundedAmountKes = Math.max(0, Number(taskDoc.fundedAmountKes || 0));
      const fundingStatus =
        fundedAmountKes >= agreedAmountKes
          ? 'fully_funded'
          : advanceAmountKes > 0 && fundedAmountKes >= advanceAmountKes
          ? 'advance_funded'
          : 'unfunded';

      const approvalRequired =
        d.approvalRequired !== undefined
          ? d.approvalRequired
          : taskDoc.approvalRequired !== false;
      const paymentConditions =
        d.paymentConditions !== undefined
          ? d.paymentConditions
          : typeof taskDoc.paymentConditions === 'string'
          ? taskDoc.paymentConditions
          : '';
      const deadline =
        d.deadline !== undefined
          ? d.deadline
          : typeof taskDoc.deadline === 'string'
          ? taskDoc.deadline
          : '';

      const now = new Date().toISOString();
      const assignmentId = `asg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const assignment = await firestoreSetDoc(
        'assignments',
        assignmentId,
        {
          assignmentId,
          taskId,
          taskTitle: String(taskDoc.title || 'Managed Job'),
          workerUid: d.workerUid,
          workerName: String(verifiedLeadWorkerDoc.fullName || verifiedLeadWorkerDoc.email),
          clientId: resolvedClientId,
          clientName: resolvedClientName,
          agreedAmountKes,
          status: 'active',
          ...(deadline ? { deadline } : {}),
          allocationType: d.allocationType,
          ...(d.allocationType === 'team' ? { teamName: d.teamName || `${String(taskDoc.title).slice(0, 40)} Team` } : {}),
          ...(d.allocationType === 'team' ? { teamMemberUids, teamMembers: validatedTeamMembers } : {}),
          paymentArrangement,
          advanceAmountKes,
          remainingBalanceKes,
          advancePaidKes: 0,
          finalPaidKes: 0,
          ...(paymentConditions ? { paymentConditions } : {}),
          approvalRequired,
          fundingStatus,
          fundedAmountKes,
          supervisionStatus: 'pending_start',
          ...(d.note ? { allocationNote: d.note } : {}),
          allocatedByUid: req.admin!.uid,
          allocatedByEmail: req.admin!.email,
          allocatedAt: now,
          reassignmentCount: 0,
          createdAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      const updatedTask = await firestorePatchFields(
        'tasks',
        taskId,
        {
          status: 'assigned',
          allocationMode: d.allocationType,
          assignedWorkerUid: d.workerUid,
          assignedWorkerName: String(verifiedLeadWorkerDoc.fullName || verifiedLeadWorkerDoc.email),
          assignedAt: now,
          ...(d.allocationType === 'team' && d.teamName ? { assignedTeamName: d.teamName } : {}),
          updatedAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(req, 'admin', 'JOB_ALLOCATED', `assignments/${assignmentId}`, 'success', {
        taskId,
        workerUid: d.workerUid,
        ...(d.clientUid ? { clientUid: d.clientUid } : {}),
        allocationType: d.allocationType,
        teamMemberCount: teamMemberUids.length,
        agreedAmountKes,
        paymentArrangement,
        advanceAmountKes,
        note: d.note || '',
      });

      const notifyTargets = d.allocationType === 'team' ? validatedTeamMembers : [{ uid: d.workerUid, name: String(verifiedLeadWorkerDoc.fullName || 'Worker') }];
      for (const target of notifyTargets) {
        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: target.uid,
            type: 'assignment_update',
            title: 'New Job Allocated to You',
            message: `You were assigned "${String(taskDoc.title)}" (KES ${agreedAmountKes.toLocaleString()} · ${paymentArrangement.replace(/_/g, ' ')}).`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      if (resolvedClientId && resolvedClientId !== 'platform_swas') {
        const clientNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          clientNtfId,
          {
            notificationId: clientNtfId,
            recipientUid: resolvedClientId,
            type: 'assignment_update',
            title: 'Your Approved Job Has Been Allocated',
            message: `"${String(taskDoc.title)}" was allocated to ${String(verifiedLeadWorkerDoc.fullName || 'a verified worker')} (KES ${agreedAmountKes.toLocaleString()}). Monitor progress in Assigned Workers.`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      if (typeof verifiedLeadWorkerDoc.email === 'string') {
        const workerName = String(verifiedLeadWorkerDoc.fullName || 'Worker');
        void triggerAutomaticWorkflowEmail({
          toEmail: verifiedLeadWorkerDoc.email,
          recipientName: workerName,
          recipientUid: d.workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: 'new_task_assignment',
          subject: `SWAS TASKS – Job Allocated: ${String(taskDoc.title)}`,
          title: 'New Job Assignment Allocated',
          greeting: `Hello ${workerName},`,
          bodyText: `You have been allocated "${String(taskDoc.title)}" for KES ${agreedAmountKes.toLocaleString()}. Payment arrangement: ${paymentArrangement.replace(/_/g, ' ')}${advanceAmountKes > 0 ? ` (Advance: KES ${advanceAmountKes.toLocaleString()}, Balance: KES ${remainingBalanceKes.toLocaleString()})` : ''}.${paymentConditions ? ` Conditions: ${paymentConditions}` : ''}`,
          ctaLabel: 'Open Worker Assignments',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          vars: {
            DISPLAY_NAME: workerName,
            WORKER_NAME: workerName,
            TASK_TITLE: String(taskDoc.title || assignmentId),
            TASK_ID: taskId,
            AMOUNT: agreedAmountKes.toLocaleString(),
            CURRENCY: 'KES',
            SUBMISSION_DEADLINE: typeof taskDoc.deadline === 'string' && taskDoc.deadline ? taskDoc.deadline : 'As agreed',
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          },
          sourceRecord: `assignments/${assignmentId}`,
          idempotencyKey: `job_alloc_${assignmentId}_${d.workerUid}`,
          triggeredByUid: req.admin!.uid,
          triggeredByEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
      }

      res.status(201).json({ assignment, task: updatedTask });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to allocate job.' });
    }
  }
);

const reassignAssignmentSchema = z.object({
  workerUid: z.string().trim().min(1).max(128),
  allocationType: z.enum(['individual', 'team']).optional(),
  teamName: z.string().trim().max(140).optional(),
  teamMembers: z.array(teamMemberSchema).max(20).optional(),
  reason: z.string().trim().min(3).max(500),
});

v1Router.post(
  '/admin/assignments/:assignmentId/reassign',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const parsed = reassignAssignmentSchema.safeParse(req.body);
    if (!parsed.success || !validateSafeId(parsed.data.workerUid)) {
      res.status(400).json({ error: 'Invalid reassignment payload.', details: parsed.error?.flatten() });
      return;
    }

    try {
      const [existing, newWorkerDoc] = await Promise.all([
        firestoreGetDoc('assignments', assignmentId, req.admin!.idToken),
        firestoreGetDoc('users', parsed.data.workerUid, req.admin!.idToken),
      ]);
      if (!existing) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      if (existing.status === 'completed' || existing.finalTxId) {
        res.status(409).json({ error: 'Settled/completed assignments cannot be reassigned.' });
        return;
      }
      const workerIneligibility = getAllocationIneligibilityReason(newWorkerDoc, 'worker', 'users');
      if (workerIneligibility) {
        res.status(400).json({
          error: workerIneligibility,
          code: 'WORKER_NOT_ELIGIBLE',
          workerUid: parsed.data.workerUid,
          reason: workerIneligibility,
        });
        return;
      }
      const verifiedNewWorkerDoc = newWorkerDoc!;

      const prevWorkerUid = String(existing.workerUid || '');
      const now = new Date().toISOString();
      const allocType = parsed.data.allocationType || (existing.allocationType as 'individual' | 'team' | 'client_bid') || 'individual';
      const updates: Record<string, unknown> = {
        workerUid: parsed.data.workerUid,
        workerName: String(verifiedNewWorkerDoc.fullName || verifiedNewWorkerDoc.email),
        allocationType: allocType === 'team' ? 'team' : 'individual',
        reassignmentCount: Number(existing.reassignmentCount || 0) + 1,
        lastReassignedByUid: req.admin!.uid,
        lastReassignedByEmail: req.admin!.email,
        lastReassignedAt: now,
        lastReassignmentReason: parsed.data.reason.trim(),
        allocatedByUid: req.admin!.uid,
        allocatedByEmail: req.admin!.email,
        allocatedAt: now,
        status: 'active',
        supervisionStatus: 'pending_start',
        updatedAt: now,
      };

      if (allocType === 'team') {
        const rawMembers =
          parsed.data.teamMembers && parsed.data.teamMembers.length > 0
            ? parsed.data.teamMembers
            : [{ uid: parsed.data.workerUid, name: String(verifiedNewWorkerDoc.fullName || verifiedNewWorkerDoc.email), role: 'Team Lead', sharePercent: 100 }];
        const validatedMembers: { uid: string; name: string; role?: string; sharePercent?: number }[] = [];
        const validatedUids: string[] = [];
        for (const m of rawMembers) {
          if (!validateSafeId(m.uid)) {
            res.status(400).json({
              error: `Invalid team member UID (${m.uid}).`,
              code: 'WORKER_NOT_ELIGIBLE',
              memberUid: m.uid,
            });
            return;
          }
          const memberDoc =
            m.uid === parsed.data.workerUid
              ? verifiedNewWorkerDoc
              : await firestoreGetDoc('users', m.uid, req.admin!.idToken).catch(() => null);
          const memberIneligibility = getAllocationIneligibilityReason(memberDoc, 'worker', 'users');
          if (memberIneligibility) {
            res.status(400).json({
              error: `Team member ${m.name} (${m.uid}): ${memberIneligibility}`,
              code: 'WORKER_NOT_ELIGIBLE',
              memberUid: m.uid,
              reason: memberIneligibility,
            });
            return;
          }
          if (!validatedUids.includes(m.uid)) {
            validatedUids.push(m.uid);
            validatedMembers.push({
              uid: m.uid,
              name: String(memberDoc!.fullName || memberDoc!.email || m.name),
              ...(m.role ? { role: m.role } : {}),
              ...(m.sharePercent !== undefined ? { sharePercent: m.sharePercent } : {}),
            });
          }
        }
        if (!validatedUids.includes(parsed.data.workerUid)) {
          validatedUids.unshift(parsed.data.workerUid);
          validatedMembers.unshift({
            uid: parsed.data.workerUid,
            name: String(verifiedNewWorkerDoc.fullName || verifiedNewWorkerDoc.email || parsed.data.workerUid),
            role: 'Team Lead',
          });
        }
        updates.teamName = parsed.data.teamName || String(existing.teamName || 'Assigned Team');
        updates.teamMemberUids = validatedUids;
        updates.teamMembers = validatedMembers;
      } else {
        updates.teamMemberUids = [];
        updates.teamMembers = [];
        updates.teamName = '';
      }

      const updated = await firestorePatchFields('assignments', assignmentId, updates, req.admin!.idToken);

      await appendAuditLog(req, 'admin', 'ASSIGNMENT_REASSIGNED', `assignments/${assignmentId}`, 'success', {
        previousWorkerUid: prevWorkerUid,
        newWorkerUid: parsed.data.workerUid,
        reason: parsed.data.reason.trim(),
        reassignmentCount: updates.reassignmentCount,
      });

      if (prevWorkerUid && prevWorkerUid !== parsed.data.workerUid) {
        const prevNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          prevNtfId,
          {
            notificationId: prevNtfId,
            recipientUid: prevWorkerUid,
            type: 'assignment_update',
            title: 'Assignment Reassigned',
            message: `"${String(existing.taskTitle || assignmentId)}" was reassigned. Reason: ${parsed.data.reason.trim()}`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      const newNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        newNtfId,
        {
          notificationId: newNtfId,
          recipientUid: parsed.data.workerUid,
          type: 'assignment_update',
          title: 'Job Reassigned to You',
          message: `You are now assigned to "${String(existing.taskTitle || assignmentId)}".`,
          read: false,
          createdAt: now,
        },
        req.admin!.idToken
      ).catch(() => undefined);

      if (typeof verifiedNewWorkerDoc.email === 'string') {
        const workerName = String(verifiedNewWorkerDoc.fullName || 'Worker');
        void triggerAutomaticWorkflowEmail({
          toEmail: verifiedNewWorkerDoc.email,
          recipientName: workerName,
          recipientUid: parsed.data.workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: 'new_task_assignment',
          subject: `SWAS TASKS – Assignment Reassigned to You: ${String(existing.taskTitle || assignmentId)}`,
          title: 'New Assignment Reallocation',
          greeting: `Hello ${workerName},`,
          bodyText: `You have been assigned to "${String(existing.taskTitle || assignmentId)}" (Agreed KES ${Number(existing.agreedAmountKes || 0).toLocaleString()}). Note: ${parsed.data.reason.trim()}`,
          ctaLabel: 'Open Worker Assignments',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          vars: {
            DISPLAY_NAME: workerName,
            WORKER_NAME: workerName,
            TASK_TITLE: String(existing.taskTitle || assignmentId),
            TASK_ID: String(existing.taskId || assignmentId),
            AMOUNT: Number(existing.agreedAmountKes || 0).toLocaleString(),
            CURRENCY: 'KES',
            SUBMISSION_DEADLINE: typeof existing.deadline === 'string' && existing.deadline ? existing.deadline : 'As scheduled',
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          },
          sourceRecord: `assignments/${assignmentId}`,
          idempotencyKey: `reassign_${assignmentId}_${parsed.data.workerUid}_${now.slice(0, 16)}`,
          triggeredByUid: req.admin!.uid,
          triggeredByEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
      }

      res.json({ assignment: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to reassign assignment.' });
    }
  }
);

const cancelAssignmentSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

v1Router.post(
  '/admin/assignments/:assignmentId/cancel',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const parsed = cancelAssignmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a cancellation reason (at least 3 characters).' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      if (existing.status === 'completed' || existing.finalTxId) {
        res.status(409).json({ error: 'Settled/completed assignments cannot be cancelled.' });
        return;
      }
      if (existing.status === 'cancelled') {
        res.status(409).json({ error: 'Assignment is already cancelled.' });
        return;
      }

      const now = new Date().toISOString();
      const updatedAsg = await firestorePatchFields(
        'assignments',
        assignmentId,
        {
          status: 'cancelled',
          cancelledByUid: req.admin!.uid,
          cancelledByEmail: req.admin!.email,
          cancelledAt: now,
          cancellationReason: parsed.data.reason,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      let updatedTask: Record<string, unknown> | null = null;
      const taskId = String(existing.taskId || '');
      if (taskId) {
        const taskDoc = await firestoreGetDoc('tasks', taskId, req.admin!.idToken).catch(() => null);
        if (taskDoc && !['completed', 'rejected', 'removed', 'cancelled'].includes(String(taskDoc.status || ''))) {
          updatedTask = await firestorePatchFields(
            'tasks',
            taskId,
            {
              status: 'approved',
              assignedWorkerUid: '',
              assignedWorkerName: '',
              updatedAt: now,
            },
            req.admin!.idToken
          ).catch(() => null);
        }
      }

      await appendAuditLog(req, 'admin', 'ASSIGNMENT_CANCELLED', `assignments/${assignmentId}`, 'success', {
        taskId,
        previousWorkerUid: String(existing.workerUid || ''),
        reason: parsed.data.reason,
      });

      const workerUid = String(existing.workerUid || '');
      if (workerUid) {
        const wNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          wNtfId,
          {
            notificationId: wNtfId,
            recipientUid: workerUid,
            type: 'assignment_update',
            title: 'Assignment Cancelled',
            message: `Assignment "${String(existing.taskTitle || assignmentId)}" was cancelled by administration. Reason: ${parsed.data.reason}`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }
      const clientId = String(existing.clientId || '');
      if (clientId && clientId !== 'platform_swas') {
        const cNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          cNtfId,
          {
            notificationId: cNtfId,
            recipientUid: clientId,
            type: 'assignment_update',
            title: 'Task Allocation Cancelled — Returned to Approved Queue',
            message: `Allocation for "${String(existing.taskTitle || assignmentId)}" was cancelled (${parsed.data.reason}). Your approved task awaits re-allocation.`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      res.json({ assignment: updatedAsg, task: updatedTask });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to cancel assignment.' });
    }
  }
);

v1Router.get(
  '/admin/client-bids',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.departments.includes('bids_assignments') ||
        admin.departments.includes('task_monitoring') ||
        ['job.allocate', 'job.supervise', 'job.approve', 'job.edit'].some((p) =>
          admin.actions.includes(p)
        ))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'Insufficient permissions to view client bids.' });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || '').trim().toLowerCase();
    try {
      const [tasks, users, clients, assignments] = await Promise.all([
        firestoreListCollection('tasks', req.admin!.idToken, 500),
        firestoreListCollection('users', req.admin!.idToken, 500).catch(() => []),
        firestoreListCollection('clients', req.admin!.idToken, 500).catch(() => []),
        firestoreListCollection('assignments', req.admin!.idToken, 500).catch(() => []),
      ]);

      const userByUid = new Map<string, Record<string, unknown>>();
      for (const u of users) {
        const uid = String(u.uid || u.id || '').trim();
        if (uid) userByUid.set(uid, u);
      }
      const clientByUid = new Map<string, Record<string, unknown>>();
      for (const c of clients) {
        const uid = String(c.ownerUid || c.clientId || c.id || '').trim();
        if (uid) clientByUid.set(uid, c);
      }
      const activeAsgByTask = new Map<string, Record<string, unknown>>();
      for (const a of assignments) {
        const tid = String(a.taskId || '').trim();
        if (!tid || String(a.status || '').toLowerCase() === 'cancelled') continue;
        if (!activeAsgByTask.has(tid)) {
          activeAsgByTask.set(tid, a);
        }
      }

      const summary = {
        total: 0,
        pendingOrUnderReview: 0,
        moreInfoRequired: 0,
        approved: 0,
        rejected: 0,
        awaitingAllocation: 0,
        allocated: 0,
        inProgress: 0,
        completed: 0,
      };

      const rows = tasks
        .filter((t) => String(t.status || '').toLowerCase() !== 'removed')
        .map((t) => {
          const taskId = String(t.taskId || t.id || '');
          const clientUid = String(t.clientId || '');
          const userDoc = userByUid.get(clientUid);
          const clientDoc = clientByUid.get(clientUid);
          const email = String(userDoc?.email || clientDoc?.email || '').trim().toLowerCase();
          const fullName = String(
            userDoc?.fullName || clientDoc?.name || t.clientName || email || clientUid
          ).trim();
          const explicitUsername = String(userDoc?.username || clientDoc?.username || '').trim();
          const username = explicitUsername
            ? explicitUsername.replace(/^@+/, '').toLowerCase()
            : email.includes('@')
            ? email.split('@')[0]
            : clientUid;
          const activeAsg = activeAsgByTask.get(taskId) || null;
          const unifiedStatus: UnifiedBidStatus = resolveUnifiedBidStatus(t, activeAsg);
          const eligibleForAllocation = isTaskApprovedForAllocation(t, activeAsg);

          summary.total += 1;
          if (unifiedStatus === 'Submitted' || unifiedStatus === 'Under Review') {
            summary.pendingOrUnderReview += 1;
          } else if (unifiedStatus === 'More Information Required') {
            summary.moreInfoRequired += 1;
          } else if (unifiedStatus === 'Approved') {
            summary.approved += 1;
            if (eligibleForAllocation) summary.awaitingAllocation += 1;
          } else if (unifiedStatus === 'Rejected') {
            summary.rejected += 1;
          } else if (unifiedStatus === 'Allocated') {
            summary.allocated += 1;
          } else if (unifiedStatus === 'In Progress') {
            summary.inProgress += 1;
          } else if (unifiedStatus === 'Completed') {
            summary.completed += 1;
          }

          return {
            task: t,
            client: {
              uid: clientUid,
              fullName,
              email,
              username,
              verificationStatus: String(
                userDoc?.verificationStatus || clientDoc?.verificationStatus || 'unverified'
              ).toLowerCase(),
              accountStatus: resolveCanonicalAccountStatus(userDoc || clientDoc || null),
            },
            unifiedStatus,
            referenceCode:
              typeof t.universalLinkCode === 'string' && t.universalLinkCode
                ? t.universalLinkCode
                : taskId.slice(-8).toUpperCase(),
            eligibleForAllocation,
            activeAssignment: activeAsg
              ? {
                  assignmentId: String(activeAsg.assignmentId || ''),
                  workerUid: String(activeAsg.workerUid || ''),
                  workerName: String(activeAsg.workerName || activeAsg.workerUid || ''),
                  status: String(activeAsg.status || ''),
                  supervisionStatus:
                    typeof activeAsg.supervisionStatus === 'string'
                      ? activeAsg.supervisionStatus
                      : undefined,
                  agreedAmountKes: Number(activeAsg.agreedAmountKes || 0),
                  allocatedByEmail:
                    typeof activeAsg.allocatedByEmail === 'string'
                      ? activeAsg.allocatedByEmail
                      : undefined,
                  allocatedAt:
                    typeof activeAsg.allocatedAt === 'string' ? activeAsg.allocatedAt : undefined,
                }
              : null,
          };
        })
        .filter((row) => {
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'awaiting_allocation') {
              if (!row.eligibleForAllocation) return false;
            } else if (row.unifiedStatus.toLowerCase() !== statusFilter) {
              return false;
            }
          }
          if (!q) return true;
          const qNoAt = q.startsWith('@') ? q.slice(1) : q;
          return (
            row.client.fullName.toLowerCase().includes(q) ||
            row.client.email.toLowerCase().includes(q) ||
            row.client.username.toLowerCase().includes(qNoAt) ||
            String(row.task.title || '').toLowerCase().includes(q) ||
            row.referenceCode.toLowerCase().includes(q) ||
            String(row.task.createdAt || '').toLowerCase().includes(q)
          );
        })
        .sort((a, b) =>
          String(b.task.updatedAt || b.task.createdAt || '').localeCompare(
            String(a.task.updatedAt || a.task.createdAt || '')
          )
        );

      res.json({ count: rows.length, summary, bids: rows });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to list client bids.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

const clientBidDecisionSchema = z.object({
  decision: z.enum(['start_review', 'request_info', 'approve', 'reject']),
  reason: z.string().trim().max(1000).optional().default(''),
  note: z.string().trim().max(1000).optional().default(''),
  approvedBudgetKes: z.number().min(50).max(50000000).optional(),
  deadline: z.string().trim().max(64).optional(),
});

v1Router.post(
  '/admin/client-bids/:taskId/decision',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.actions.includes('job.edit') ||
        admin.actions.includes('job.approve') ||
        admin.actions.includes('job.supervise') ||
        (admin.departments.includes('task_monitoring') &&
          ['edit', 'update', 'approve', 'reject', 'manage'].some((a) =>
            admin.actions.includes(a)
          )) ||
        (admin.departments.includes('bids_assignments') &&
          ['edit', 'update', 'approve', 'reject', 'manage'].some((a) =>
            admin.actions.includes(a)
          )))
    ) {
      next();
      return;
    }
    res.status(403).json({
      error: 'Insufficient permissions to review client bids.',
    });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.taskId || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid task/bid ID.' });
      return;
    }
    const parsed = clientBidDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid bid review payload.', details: parsed.error.flatten() });
      return;
    }
    const { decision, reason, note, approvedBudgetKes, deadline } = parsed.data;
    const detailText = (reason || note).trim();
    if ((decision === 'reject' || decision === 'request_info') && detailText.length < 3) {
      res.status(400).json({
        error:
          decision === 'reject'
            ? 'Provide a rejection reason (at least 3 characters).'
            : 'Provide details describing the additional information required.',
      });
      return;
    }

    try {
      const [taskDoc, existingAssignments] = await Promise.all([
        firestoreGetDoc('tasks', taskId, req.admin!.idToken),
        firestoreQueryByField('assignments', 'taskId', 'EQUAL', taskId, req.admin!.idToken).catch(() => []),
      ]);
      if (!taskDoc) {
        res.status(404).json({ error: 'Client bid/task not found.' });
        return;
      }

      const activeAsg =
        existingAssignments.find((a) => String(a.status || '').toLowerCase() !== 'cancelled') || null;
      const currentUnified = resolveUnifiedBidStatus(taskDoc, activeAsg);
      const transitionErr = validateBidDecisionTransition(
        currentUnified,
        decision as AdminBidDecisionAction
      );
      if (transitionErr) {
        res.status(409).json({
          error: transitionErr,
          code: 'INVALID_BID_TRANSITION',
          currentStatus: currentUnified,
        });
        return;
      }

      const now = new Date().toISOString();
      const admin = req.admin!;
      const canFullTaskEdit =
        admin.role === 'SUPER_ADMIN' ||
        admin.actions.includes('job.edit') ||
        admin.actions.includes('job.create') ||
        (admin.departments.includes('task_monitoring') &&
          ['create', 'update', 'edit', 'approve', 'reject', 'manage'].some((a) =>
            admin.actions.includes(a)
          ));

      // On request_info we set status='paused' (with clientBidStage='more_info_required')
      // so the client owner can legally edit & resubmit under existing firestore.rules!
      const nextTaskStatus =
        decision === 'approve'
          ? 'approved'
          : decision === 'reject'
          ? 'rejected'
          : decision === 'request_info'
          ? 'paused'
          : 'under_review';
      const nextStage =
        decision === 'approve'
          ? 'approved'
          : decision === 'reject'
          ? 'rejected'
          : decision === 'request_info'
          ? 'more_info_required'
          : 'under_review';

      const basePatch: Record<string, unknown> = {
        status: nextTaskStatus,
        ...(decision === 'approve' ? { approvedAt: now } : {}),
        updatedAt: now,
      };
      const extendedPatch: Record<string, unknown> = canFullTaskEdit
        ? {
            ...basePatch,
            clientBidStage: nextStage,
            ...(decision === 'approve'
              ? {
                  approvedByUid: admin.uid,
                  approvedByEmail: admin.email,
                  ...(approvedBudgetKes !== undefined
                    ? {
                        approvedBudgetKes: Math.round(approvedBudgetKes),
                        budgetKes: Math.round(approvedBudgetKes),
                        remainingBalanceKes: Math.max(
                          0,
                          Math.round(approvedBudgetKes) - Number(taskDoc.fundedAmountKes || 0)
                        ),
                      }
                    : {}),
                  ...(deadline ? { deadline } : {}),
                }
              : {}),
            ...(decision === 'reject' ? { rejectionReason: detailText } : {}),
            ...(decision === 'request_info' ? { infoRequestMessage: detailText } : {}),
          }
        : basePatch;

      const updatedTask = await firestorePatchFields(
        'tasks',
        taskId,
        extendedPatch,
        admin.idToken
      );

      await appendAuditLog(
        req,
        'admin',
        `CLIENT_BID_${decision.toUpperCase()}`,
        `tasks/${taskId}`,
        'success',
        {
          previousStatus: currentUnified,
          nextStatus: nextTaskStatus,
          reason: detailText,
          ...(approvedBudgetKes !== undefined ? { approvedBudgetKes: Math.round(approvedBudgetKes) } : {}),
          ...(deadline ? { deadline } : {}),
        }
      );

      await logTaskActivity({
        taskId,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
        action: `CLIENT_BID_${decision.toUpperCase()}`,
        summary:
          decision === 'approve'
            ? `Admin approved bid "${String(taskDoc.title)}" (eligible for allocation).`
            : decision === 'reject'
            ? `Admin rejected bid "${String(taskDoc.title)}". Reason: ${detailText}`
            : decision === 'request_info'
            ? `Admin requested more information for "${String(taskDoc.title)}": ${detailText}`
            : `Admin started reviewing "${String(taskDoc.title)}".`,
        metadata: {
          previousStatus: currentUnified,
          nextTaskStatus,
          reason: detailText,
          ...(approvedBudgetKes !== undefined ? { approvedBudgetKes: Math.round(approvedBudgetKes) } : {}),
          ...(deadline ? { deadline } : {}),
        },
        idToken: admin.idToken,
      }).catch(() => undefined);

      const clientUid = String(taskDoc.clientId || '');
      if (clientUid && clientUid !== 'platform_swas') {
        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const ntfTitle =
          decision === 'approve'
            ? 'Your Bid Was Approved — Awaiting Allocation'
            : decision === 'reject'
            ? 'Your Bid Was Rejected'
            : decision === 'request_info'
            ? 'More Information Required on Your Bid'
            : 'Your Bid Is Under Review';
        const ntfMsg =
          decision === 'approve'
            ? `"${String(taskDoc.title)}" has been approved and queued for verified worker allocation.`
            : decision === 'reject'
            ? `"${String(taskDoc.title)}" was rejected. Reason: ${detailText}`
            : decision === 'request_info'
            ? `Admin requested more details for "${String(taskDoc.title)}": ${detailText}`
            : `An administrator is reviewing "${String(taskDoc.title)}".`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: clientUid,
            type: 'bid_update',
            title: ntfTitle,
            message: ntfMsg,
            read: false,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);
      }

      res.json({
        task: updatedTask,
        unifiedStatus: resolveUnifiedBidStatus(updatedTask, activeAsg),
        decision,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process bid decision.' });
    }
  }
);

// --- Smart Client Task Allocation & Client Verification Gate ---

function normalizeReferenceCode(taskDoc: Record<string, unknown>, taskId: string): string {
  const existing = typeof taskDoc.referenceCode === 'string' ? taskDoc.referenceCode.trim() : '';
  if (existing) return existing;
  return `SWAS-${taskId.replace(/^task_/, '').slice(0, 8).toUpperCase()}`;
}

async function resolveAdminDirectory(idToken: string): Promise<{
  admins: Array<{
    uid: string;
    email: string;
    displayName: string;
    role: string;
    primaryDepartment: string;
  }>;
  mainAdmin: {
    uid: string;
    email: string;
    displayName: string;
    role: string;
    primaryDepartment: string;
  } | null;
}> {
  const rawAdmins = await firestoreListCollection('admin_users', idToken, 200).catch(() => []);
  const admins = rawAdmins
    .filter((a) => String(a.status || '').toLowerCase() === 'active' && a.accessStatus !== 'blocked' && a.accessStatus !== 'inactive')
    .map((a) => ({
      uid: String(a.uid || a.id || '').trim(),
      email: String(a.email || '').trim().toLowerCase(),
      displayName: String(a.displayName || a.name || a.email || 'Administrator').trim(),
      role: String(a.role || 'STAFF').trim(),
      primaryDepartment: String(a.primaryDepartment || 'bids_assignments').trim(),
    }))
    .filter((a) => Boolean(a.uid));
  const mainAdmin =
    admins.find((a) => a.role === 'SUPER_ADMIN') ||
    admins[0] ||
    null;
  return { admins, mainAdmin };
}

v1Router.get(
  '/admin/staff-directory',
  requireAdminAuth,
  requireJobPermission('job.allocate', 'job.supervise', 'job.edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { admins, mainAdmin } = await resolveAdminDirectory(req.admin!.idToken);
      res.json({ admins, mainAdmin });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load administrators.' });
    }
  }
);

const allocateClientSchema = z.object({
  clientUid: z.string().trim().min(1).max(128),
  adminInChargeUid: z.string().trim().min(1).max(128).optional(),
  note: z.string().trim().max(1000).optional(),
});

v1Router.post(
  '/admin/tasks/:taskId/allocate-client',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = String(req.params.taskId || '');
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const parsed = allocateClientSchema.safeParse(req.body);
    if (!parsed.success || !validateSafeId(parsed.data.clientUid)) {
      res.status(400).json({ error: 'Valid clientUid is required.', code: 'CLIENT_NOT_ELIGIBLE' });
      return;
    }
    if (parsed.data.adminInChargeUid && !validateSafeId(parsed.data.adminInChargeUid)) {
      res.status(400).json({ error: 'Invalid adminInChargeUid.' });
      return;
    }

    const admin = req.admin!;
    const canEditTaskMetadata =
      admin.role === 'SUPER_ADMIN' ||
      hasJobPermission(admin, 'job.edit') ||
      hasJobPermission(admin, 'job.create');

    try {
      const [taskDoc, existingAssignments, taskLogsRaw, clientUserDoc, clientRecordDoc, directory] =
        await Promise.all([
          firestoreGetDoc('tasks', taskId, admin.idToken),
          firestoreQueryByField('assignments', 'taskId', 'EQUAL', taskId, admin.idToken).catch(() => []),
          firestoreQueryByField('task_activity_logs', 'taskId', 'EQUAL', taskId, admin.idToken).catch(() => []),
          firestoreGetDoc('users', parsed.data.clientUid, admin.idToken),
          firestoreGetDoc('clients', parsed.data.clientUid, admin.idToken).catch(() => null),
          resolveAdminDirectory(admin.idToken),
        ]);

      if (!taskDoc) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      const activeAsg =
        existingAssignments.find((a) => String(a.status || '').toLowerCase() !== 'cancelled') || null;
      const taskLogs = taskLogsRaw as ClientAllocationLogLike[];

      if (!isEligibleForClientAllocation(taskDoc, activeAsg, taskLogs)) {
        const currentStatus = resolveClientAllocationStatus(taskDoc, activeAsg, taskLogs);
        res.status(409).json({
          error: `Task cannot be allocated to a client in status "${currentStatus}". Only Approved unallocated or Reassignment Required tasks are eligible.`,
          code: 'TASK_NOT_ELIGIBLE_FOR_CLIENT_ALLOCATION',
          currentStatus,
        });
        return;
      }

      const changingClient = String(taskDoc.clientId || '') !== parsed.data.clientUid;
      const changingAdminInCharge =
        Boolean(parsed.data.adminInChargeUid) &&
        parsed.data.adminInChargeUid !== String(taskDoc.adminInChargeUid || admin.uid);

      if ((changingClient || changingAdminInCharge) && !canEditTaskMetadata) {
        res.status(403).json({
          error:
            "Changing the allocated client or administrator in charge requires 'job.edit' or Super Admin permission.",
          code: 'PERMISSION_DENIED_ADMIN_METADATA',
        });
        return;
      }

      // Enforce client eligibility server-side using shared helper (never bypass ineligible users doc).
      const clientSourceDoc = clientUserDoc || clientRecordDoc;
      const clientSourceCol = clientUserDoc ? 'users' : 'clients';
      const clientIneligibility = getAllocationIneligibilityReason(
        clientSourceDoc,
        'client',
        clientSourceCol
      );
      if (clientIneligibility) {
        res.status(400).json({
          error: clientIneligibility,
          code: 'CLIENT_NOT_ELIGIBLE',
          clientUid: parsed.data.clientUid,
          reason: clientIneligibility,
        });
        return;
      }
      const verifiedClient = toEligibleAccountSummary(clientSourceDoc!, 'client', clientSourceCol);

      const selectedAdminInCharge =
        (parsed.data.adminInChargeUid
          ? directory.admins.find((a) => a.uid === parsed.data.adminInChargeUid)
          : null) || {
          uid: admin.uid,
          email: admin.email,
          displayName: admin.displayName || admin.email,
          role: admin.role,
          primaryDepartment: admin.primaryDepartment,
        };
      const mainAdmin = directory.mainAdmin || selectedAdminInCharge;

      const now = new Date().toISOString();
      const allocationId = buildClientAllocationId(taskId);
      const referenceCode = normalizeReferenceCode(taskDoc, taskId);
      const previousClientId = String(taskDoc.clientId || '');
      const originalClientId = String(taskDoc.originalClientId || previousClientId || '');
      const originalClientName = String(taskDoc.originalClientName || taskDoc.clientName || '');
      const isReassignment =
        Boolean(previousClientId) &&
        previousClientId !== 'platform_swas' &&
        previousClientId !== verifiedClient.uid &&
        Boolean(taskDoc.clientAllocationStage);

      // Setting status='paused' + clientAllocationStage='pending_client_verification'
      // keeps the task non-biddable AND allows the selected client owner to verify cleanly
      // under existing firestore.rules even without a cached admin token.
      const taskPatch: Record<string, unknown> = {
        clientAllocationId: allocationId,
        clientId: verifiedClient.uid,
        clientName: verifiedClient.fullName,
        originalClientId,
        originalClientName,
        referenceCode,
        status: 'paused',
        applicationsClosed: true,
        clientAllocationStage: 'pending_client_verification',
        clientVerificationStatus: 'pending_verification',
        clientAllocatedAt: now,
        clientAllocatedByUid: admin.uid,
        clientAllocatedByEmail: admin.email,
        clientVerifiedAt: '',
        clientVerifiedByUid: '',
        clientDeclinedAt: '',
        clientDeclineReason: '',
        clarificationRequestedAt: '',
        clarificationMessage: '',
        cancelledAt: '',
        cancellationReason: '',
        adminInChargeUid: selectedAdminInCharge.uid,
        adminInChargeEmail: selectedAdminInCharge.email,
        adminInChargeName: selectedAdminInCharge.displayName,
        mainAdminUid: mainAdmin.uid,
        mainAdminEmail: mainAdmin.email,
        mainAdminName: mainAdmin.displayName,
        ...(parsed.data.note ? { allocationNote: parsed.data.note } : {}),
        updatedAt: now,
      };

      const updatedTask = await firestorePatchFields('tasks', taskId, taskPatch, admin.idToken);

      await appendAuditLog(req, 'admin', 'TASK_CLIENT_ALLOCATED', `tasks/${taskId}`, 'success', {
        taskId,
        allocationId,
        referenceCode,
        clientUid: verifiedClient.uid,
        clientEmail: verifiedClient.email,
        previousClientId,
        isReassignment,
        adminInChargeUid: selectedAdminInCharge.uid,
        mainAdminUid: mainAdmin.uid,
        note: parsed.data.note || '',
      });

      await logTaskActivity({
        taskId,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
        action: 'TASK_CLIENT_ALLOCATED',
        summary: isReassignment
          ? `Reassigned "${String(taskDoc.title)}" (${referenceCode}) to verified client ${verifiedClient.fullName} (${verifiedClient.uid}). Pending client verification.`
          : `Allocated "${String(taskDoc.title)}" (${referenceCode}) to verified client ${verifiedClient.fullName} (${verifiedClient.uid}). Pending client verification.`,
        metadata: {
          allocationId,
          referenceCode,
          clientUid: verifiedClient.uid,
          clientName: verifiedClient.fullName,
          previousClientId,
          isReassignment,
          adminInChargeUid: selectedAdminInCharge.uid,
          mainAdminUid: mainAdmin.uid,
          note: parsed.data.note || '',
        },
        idToken: admin.idToken,
      }).catch(() => undefined);

      const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        ntfId,
        {
          notificationId: ntfId,
          recipientUid: verifiedClient.uid,
          type: 'assignment_update',
          title: 'Task Allocated – Verification Required',
          message: `An administrator allocated "${String(taskDoc.title)}" (${referenceCode}) to your account. Please open Pending Task Verification in your Client Workplace to verify and accept or request clarification.`,
          read: false,
          createdAt: now,
        },
        admin.idToken
      ).catch(() => undefined);

      if (isReassignment) {
        const prevNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          prevNtfId,
          {
            notificationId: prevNtfId,
            recipientUid: previousClientId,
            type: 'assignment_update',
            title: 'Task Allocation Reassigned',
            message: `Task "${String(taskDoc.title)}" (${referenceCode}) has been reassigned to another verified client by an administrator.`,
            read: false,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);
      }

      res.status(200).json({
        allocationId,
        task: updatedTask,
        allocationStatus: 'Pending Client Verification',
        client: verifiedClient,
        adminInCharge: selectedAdminInCharge,
        mainAdmin,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to allocate task to client.' });
    }
  }
);

v1Router.get(
  '/admin/client-allocations',
  requireAdminAuth,
  requireJobPermission('job.allocate', 'job.supervise', 'job.approve', 'job.edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const isSuper = admin.role === 'SUPER_ADMIN';
    const hasCrossDeptScope =
      isSuper ||
      admin.departments.includes('bids_assignments') ||
      admin.departments.includes('task_monitoring');

    try {
      const [tasks, assignments, logs, directory] = await Promise.all([
        firestoreListCollection('tasks', admin.idToken, 500),
        firestoreListCollection('assignments', admin.idToken, 500).catch(() => []),
        firestoreListCollection('task_activity_logs', admin.idToken, 1000).catch(() => []),
        resolveAdminDirectory(admin.idToken),
      ]);

      const activeAsgByTask = new Map<string, Record<string, unknown>>();
      for (const a of assignments) {
        if (String(a.status || '').toLowerCase() === 'cancelled') continue;
        const tid = String(a.taskId || '').trim();
        if (tid) activeAsgByTask.set(tid, a);
      }

      const logsByTask = new Map<string, ClientAllocationLogLike[]>();
      for (const l of logs) {
        const tid = String(l.taskId || '').trim();
        if (!tid) continue;
        const arr = logsByTask.get(tid) || [];
        arr.push(l as ClientAllocationLogLike);
        logsByTask.set(tid, arr);
      }

      const items = tasks
        .filter((t) => {
          const hasAllocMeta =
            Boolean(t.clientAllocationStage) ||
            Boolean(t.clientAllocatedAt) ||
            isEligibleForClientAllocation(t, activeAsgByTask.get(String(t.taskId || '')) || null, logsByTask.get(String(t.taskId || '')) || []);
          if (!hasAllocMeta) return false;
          if (!hasCrossDeptScope && String(t.adminInChargeUid || '') !== admin.uid) {
            return false;
          }
          return true;
        })
        .map((t) => {
          const taskId = String(t.taskId || '');
          const activeAsg = activeAsgByTask.get(taskId) || null;
          const taskLogs = logsByTask.get(taskId) || [];
          const derived = deriveVerificationState(t, taskLogs);
          const allocationStatus = resolveClientAllocationStatus(t, activeAsg, taskLogs);
          return {
            allocationId: String(t.clientAllocationId || buildClientAllocationId(taskId)),
            task: t,
            referenceCode: normalizeReferenceCode(t, taskId),
            allocationStatus,
            clientVerified: Boolean(derived.clientVerifiedAt) || ['Client Verified', 'Ready for Work', 'In Progress', 'Completed'].includes(allocationStatus),
            clientAllocatedAt: derived.clientAllocatedAt || String(t.clientAllocatedAt || ''),
            clientVerifiedAt: derived.clientVerifiedAt || String(t.clientVerifiedAt || ''),
            clientDeclinedAt: derived.clientDeclinedAt || String(t.clientDeclinedAt || ''),
            clientDeclineReason: derived.clientDeclineReason || String(t.clientDeclineReason || ''),
            clarificationRequestedAt: derived.clarificationRequestedAt || String(t.clarificationRequestedAt || ''),
            clarificationMessage: derived.clarificationMessage || String(t.clarificationMessage || ''),
            cancelledAt: derived.cancelledAt || String(t.cancelledAt || ''),
            cancellationReason: derived.cancellationReason || String(t.cancellationReason || ''),
            clientResponse: derived.clientResponse || '',
            clientResponseReason: derived.clientResponseReason || '',
            eligibleForClientAllocation: isEligibleForClientAllocation(t, activeAsg, taskLogs),
            readyForWorkerAssignment:
              !activeAsg && getWorkerAssignmentClientGateError(t, taskLogs) === null &&
              ['Client Verified', 'Ready for Work'].includes(allocationStatus),
            activeAssignment: activeAsg,
            adminInCharge: {
              uid: String(t.adminInChargeUid || ''),
              email: String(t.adminInChargeEmail || ''),
              displayName: String(t.adminInChargeName || t.adminInChargeEmail || 'Unassigned'),
            },
            mainAdmin: {
              uid: String(t.mainAdminUid || directory.mainAdmin?.uid || ''),
              email: String(t.mainAdminEmail || directory.mainAdmin?.email || ''),
              displayName: String(
                t.mainAdminName || directory.mainAdmin?.displayName || 'Main Administrator'
              ),
            },
          };
        })
        .sort((a, b) =>
          String(b.clientAllocatedAt || b.task.updatedAt || '').localeCompare(
            String(a.clientAllocatedAt || a.task.updatedAt || '')
          )
        );

      res.json({
        count: items.length,
        mainAdmin: directory.mainAdmin,
        allocations: items,
      });
    } catch (err) {
      const status = err instanceof FirestoreRestError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Failed to load client allocations.',
        ...(status === 403 ? { code: 'FIRESTORE_PERMISSION_DENIED' } : {}),
      });
    }
  }
);

v1Router.post(
  '/admin/client-allocations/:allocationId/mark-ready',
  requireAdminAuth,
  requireJobPermission('job.allocate', 'job.supervise', 'job.edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = resolveTaskIdFromAllocationParam(String(req.params.allocationId || ''));
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid allocation/task ID.' });
      return;
    }
    const admin = req.admin!;
    try {
      const [taskDoc, taskLogsRaw] = await Promise.all([
        firestoreGetDoc('tasks', taskId, admin.idToken),
        firestoreQueryByField('task_activity_logs', 'taskId', 'EQUAL', taskId, admin.idToken).catch(() => []),
      ]);
      if (!taskDoc) {
        res.status(404).json({ error: 'Allocated task not found.' });
        return;
      }
      const currentStatus = resolveClientAllocationStatus(taskDoc, null, taskLogsRaw as ClientAllocationLogLike[]);
      if (currentStatus !== 'Client Verified') {
        res.status(409).json({
          error: `Only "Client Verified" tasks can be moved to Ready for Work (current status: "${currentStatus}").`,
          code: 'NOT_CLIENT_VERIFIED',
          currentStatus,
        });
        return;
      }
      const now = new Date().toISOString();
      const referenceCode = normalizeReferenceCode(taskDoc, taskId);
      const updatedTask = await firestorePatchFields(
        'tasks',
        taskId,
        {
          status: 'published',
          clientAllocationStage: 'ready_for_work',
          updatedAt: now,
        },
        admin.idToken
      );

      await appendAuditLog(req, 'admin', 'CLIENT_ALLOCATION_MARKED_READY', `tasks/${taskId}`, 'success', {
        taskId,
        referenceCode,
        previousStatus: currentStatus,
        nextStatus: 'Ready for Work',
      });

      await logTaskActivity({
        taskId,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
        action: 'CLIENT_ALLOCATION_MARKED_READY',
        summary: `Moved verified task "${String(taskDoc.title)}" (${referenceCode}) to Ready for Work.`,
        metadata: { referenceCode, previousStatus: currentStatus },
        idToken: admin.idToken,
      }).catch(() => undefined);

      const clientUid = String(taskDoc.clientId || '');
      if (clientUid && clientUid !== 'platform_swas') {
        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: clientUid,
            type: 'assignment_update',
            title: 'Task Ready for Work',
            message: `Your verified task "${String(taskDoc.title)}" (${referenceCode}) is now marked Ready for Work.`,
            read: false,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);
      }

      res.json({ task: updatedTask, allocationStatus: 'Ready for Work', timestamp: now });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to mark task Ready for Work.' });
    }
  }
);

v1Router.post(
  '/admin/client-allocations/:allocationId/cancel',
  requireAdminAuth,
  requireJobPermission('job.allocate'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = resolveTaskIdFromAllocationParam(String(req.params.allocationId || ''));
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid allocation/task ID.' });
      return;
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Cancellation reason is required (minimum 3 characters).' });
      return;
    }
    const admin = req.admin!;
    try {
      const [taskDoc, existingAssignments] = await Promise.all([
        firestoreGetDoc('tasks', taskId, admin.idToken),
        firestoreQueryByField('assignments', 'taskId', 'EQUAL', taskId, admin.idToken).catch(() => []),
      ]);
      if (!taskDoc) {
        res.status(404).json({ error: 'Allocated task not found.' });
        return;
      }
      const activeAsg = existingAssignments.find(
        (a) => String(a.status || '').toLowerCase() !== 'cancelled'
      );
      if (activeAsg) {
        res.status(409).json({
          error: 'Cancel the active worker assignment first before cancelling this client allocation.',
          code: 'ACTIVE_WORKER_ASSIGNMENT_EXISTS',
        });
        return;
      }
      if (String(taskDoc.status || '').toLowerCase() === 'completed') {
        res.status(409).json({ error: 'Completed tasks cannot be cancelled.' });
        return;
      }

      const now = new Date().toISOString();
      const referenceCode = normalizeReferenceCode(taskDoc, taskId);
      const updatedTask = await firestorePatchFields(
        'tasks',
        taskId,
        {
          status: 'cancelled',
          clientAllocationStage: 'cancelled',
          cancelledAt: now,
          cancellationReason: reason,
          updatedAt: now,
        },
        admin.idToken
      );

      await appendAuditLog(req, 'admin', 'CLIENT_ALLOCATION_CANCELLED', `tasks/${taskId}`, 'success', {
        taskId,
        referenceCode,
        reason,
        clientUid: String(taskDoc.clientId || ''),
      });

      await logTaskActivity({
        taskId,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff',
        action: 'CLIENT_ALLOCATION_CANCELLED',
        summary: `Cancelled allocation for "${String(taskDoc.title)}" (${referenceCode}). Reason: ${reason}`,
        metadata: { referenceCode, reason },
        idToken: admin.idToken,
      }).catch(() => undefined);

      const clientUid = String(taskDoc.clientId || '');
      if (clientUid && clientUid !== 'platform_swas') {
        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: clientUid,
            type: 'assignment_update',
            title: 'Task Allocation Cancelled',
            message: `Allocation of "${String(taskDoc.title)}" (${referenceCode}) was cancelled. Reason: ${reason}`,
            read: false,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);
      }

      res.json({ task: updatedTask, allocationStatus: 'Cancelled', timestamp: now });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to cancel allocation.' });
    }
  }
);

v1Router.get(
  '/admin/client-allocations/:allocationId/history',
  requireAdminAuth,
  requireJobPermission('job.allocate', 'job.supervise', 'job.approve', 'job.edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const taskId = resolveTaskIdFromAllocationParam(String(req.params.allocationId || ''));
    if (!validateSafeId(taskId)) {
      res.status(400).json({ error: 'Invalid allocation/task ID.' });
      return;
    }
    try {
      const logs = await firestoreQueryByField(
        'task_activity_logs',
        'taskId',
        'EQUAL',
        taskId,
        req.admin!.idToken
      ).catch(() => []);
      const events = logs.sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      res.json({ taskId, count: events.length, events });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load allocation history.' });
    }
  }
);

async function authenticateVerifiedClient(
  req: express.Request
): Promise<
  | { ok: true; uid: string; email: string; fullName: string; idToken: string }
  | { ok: false; status: number; error: string; code?: string }
> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authorization token.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { ok: false, status: 401, error: 'Empty authorization token.' };
  }
  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const userDoc = await firestoreGetDoc('users', decoded.uid, idToken).catch(() => null);
    if (!userDoc) {
      return { ok: false, status: 403, error: 'Client account profile not found.' };
    }
    const ineligibility = getAllocationIneligibilityReason(userDoc, 'client', 'users');
    if (ineligibility) {
      return {
        ok: false,
        status: 403,
        error: ineligibility,
        code: 'CLIENT_NOT_ELIGIBLE',
      };
    }
    return {
      ok: true,
      uid: decoded.uid,
      email: (decoded.email || String(userDoc.email || '')).toLowerCase(),
      fullName: String(userDoc.fullName || decoded.name || 'Client'),
      idToken,
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid authorization token.',
    };
  }
}

v1Router.get('/client/allocations', async (req: express.Request, res: Response) => {
  const auth = await authenticateVerifiedClient(req);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error, code: auth.code });
    return;
  }
  try {
    const [clientTasks, myLogs] = await Promise.all([
      firestoreQueryByField('tasks', 'clientId', 'EQUAL', auth.uid, auth.idToken).catch(() => []),
      firestoreQueryByField('task_activity_logs', 'actorUid', 'EQUAL', auth.uid, auth.idToken).catch(() => []),
    ]);

    const adminToken = getCachedAdminIdToken();
    const allocations = [];
    for (const t of clientTasks) {
      const taskId = String(t.taskId || '');
      const hasAllocFlow =
        Boolean(t.clientAllocationStage) ||
        Boolean(t.clientAllocatedAt) ||
        myLogs.some((l) => String(l.taskId || '') === taskId && String(l.action || '').startsWith('CLIENT_ALLOCATION_'));
      if (!hasAllocFlow) continue;

      let logs = myLogs.filter((l) => String(l.taskId || '') === taskId) as ClientAllocationLogLike[];
      if (adminToken) {
        const fullLogs = await firestoreQueryByField('task_activity_logs', 'taskId', 'EQUAL', taskId, adminToken).catch(() => []);
        if (fullLogs.length > 0) logs = fullLogs as ClientAllocationLogLike[];
      }

      const derived = deriveVerificationState(t, logs);
      const allocationStatus = resolveClientAllocationStatus(t, null, logs);
      allocations.push({
        allocationId: String(t.clientAllocationId || buildClientAllocationId(taskId)),
        task: t,
        referenceCode: normalizeReferenceCode(t, taskId),
        allocationStatus,
        clientAllocatedAt: derived.clientAllocatedAt || String(t.clientAllocatedAt || ''),
        clientVerifiedAt: derived.clientVerifiedAt || String(t.clientVerifiedAt || ''),
        clientDeclinedAt: derived.clientDeclinedAt || String(t.clientDeclinedAt || ''),
        clientDeclineReason: derived.clientDeclineReason || String(t.clientDeclineReason || ''),
        clarificationRequestedAt: derived.clarificationRequestedAt || String(t.clarificationRequestedAt || ''),
        clarificationMessage: derived.clarificationMessage || String(t.clarificationMessage || ''),
        adminInChargeName: String(t.adminInChargeName || t.adminInChargeEmail || 'Administrator'),
        mainAdminName: String(t.mainAdminName || 'Main Administrator'),
      });
    }

    allocations.sort((a, b) =>
      String(b.clientAllocatedAt || b.task.updatedAt || '').localeCompare(
        String(a.clientAllocatedAt || a.task.updatedAt || '')
      )
    );

    res.json({ count: allocations.length, allocations });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load client allocations.' });
  }
});

async function handleClientAllocationDecision(
  req: express.Request,
  res: Response,
  action: 'verify' | 'decline' | 'request_clarification'
): Promise<void> {
  const taskId = resolveTaskIdFromAllocationParam(String(req.params.taskId || ''));
  if (!validateSafeId(taskId)) {
    res.status(400).json({ error: 'Invalid allocation/task ID.' });
    return;
  }
  const auth = await authenticateVerifiedClient(req);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error, code: auth.code });
    return;
  }

  const rawText = String(req.body?.reason || req.body?.message || req.body?.note || '').trim();
  if ((action === 'decline' || action === 'request_clarification') && rawText.length < 3) {
    res.status(400).json({
      error:
        action === 'decline'
          ? 'Please provide a reason (at least 3 characters) for declining this allocation.'
          : 'Please describe the clarification needed (at least 3 characters).',
    });
    return;
  }

  try {
    const adminToken = getCachedAdminIdToken();
    const taskDoc = await firestoreGetDoc('tasks', taskId, auth.idToken);
    if (!taskDoc) {
      res.status(404).json({ error: 'Allocated task not found.' });
      return;
    }

    // Strict UID ownership check: block cross-client verification.
    if (String(taskDoc.clientId || '') !== auth.uid) {
      res.status(403).json({
        error: 'Only the client UID allocated to this task can verify, decline, or request clarification.',
        code: 'CROSS_CLIENT_FORBIDDEN',
      });
      return;
    }

    const logReadToken = adminToken || auth.idToken;
    const rawLogs = await firestoreQueryByField(
      'task_activity_logs',
      'taskId',
      'EQUAL',
      taskId,
      logReadToken
    ).catch(() =>
      firestoreQueryByField('task_activity_logs', 'actorUid', 'EQUAL', auth.uid, auth.idToken)
        .then((rows) => rows.filter((r) => String(r.taskId || '') === taskId))
        .catch(() => [])
    );
    const derived = deriveVerificationState(taskDoc, rawLogs as ClientAllocationLogLike[]);
    const currentStatus = resolveClientAllocationStatus(taskDoc, null, rawLogs as ClientAllocationLogLike[]);

    if (
      action === 'verify' &&
      (Boolean(derived.clientVerifiedAt) ||
        ['Client Verified', 'Ready for Work', 'In Progress', 'Completed'].includes(currentStatus))
    ) {
      res.status(409).json({
        error: 'This allocation has already been verified (duplicate verification blocked).',
        code: 'DUPLICATE_VERIFICATION',
        allocationStatus: currentStatus,
      });
      return;
    }
    if (
      action === 'decline' &&
      (currentStatus === 'Client Declined' || currentStatus === 'Reassignment Required')
    ) {
      res.status(409).json({
        error: 'This allocation has already been declined.',
        code: 'ALREADY_DECLINED',
      });
      return;
    }
    if (
      currentStatus !== 'Pending Client Verification' &&
      currentStatus !== 'Allocated' &&
      currentStatus !== 'Clarification Requested'
    ) {
      res.status(409).json({
        error: `Cannot perform "${action}" when allocation status is "${currentStatus}".`,
        code: 'NOT_AWAITING_VERIFICATION',
      });
      return;
    }

    const now = new Date().toISOString();
    const referenceCode = normalizeReferenceCode(taskDoc, taskId);
    const logAction =
      action === 'verify'
        ? 'CLIENT_ALLOCATION_VERIFIED'
        : action === 'decline'
        ? 'CLIENT_ALLOCATION_DECLINED'
        : 'CLIENT_ALLOCATION_CLARIFICATION_REQUESTED';

    // Always write immutable audit log using the client's own authenticated token.
    await logTaskActivity({
      taskId,
      actorUid: auth.uid,
      actorEmail: auth.email,
      actorRole: 'client',
      action: logAction,
      summary:
        action === 'verify'
          ? `Client ${auth.fullName} verified and accepted "${String(taskDoc.title)}" (${referenceCode}). Status: Client Verified (awaiting Ready for Work transition).`
          : action === 'decline'
          ? `Client ${auth.fullName} declined allocation of "${String(taskDoc.title)}" (${referenceCode}). Reason: ${rawText}`
          : `Client ${auth.fullName} requested clarification for "${String(taskDoc.title)}" (${referenceCode}): ${rawText}`,
      metadata: {
        referenceCode,
        clientUid: auth.uid,
        previousStatus: currentStatus,
        ...(action === 'decline' ? { reason: rawText } : {}),
        ...(action === 'request_clarification' ? { message: rawText } : {}),
      },
      idToken: auth.idToken,
    });

    // Explicitly transition to Client Verified first (admin marks Ready for Work explicitly).
    const fullPatch: Record<string, unknown> =
      action === 'verify'
        ? {
            status: 'paused',
            clientAllocationStage: 'client_verified',
            clientVerificationStatus: 'verified',
            clientVerifiedAt: now,
            clientVerifiedByUid: auth.uid,
            updatedAt: now,
          }
        : action === 'decline'
        ? {
            status: 'paused',
            clientAllocationStage: 'reassignment_required',
            clientVerificationStatus: 'declined',
            clientDeclinedAt: now,
            clientDeclineReason: rawText,
            updatedAt: now,
          }
        : {
            status: 'paused',
            clientAllocationStage: 'clarification_requested',
            clientVerificationStatus: 'clarification_requested',
            clarificationRequestedAt: now,
            clarificationMessage: rawText,
            updatedAt: now,
          };

    let updatedTask = taskDoc;
    if (adminToken) {
      updatedTask = await firestorePatchFields('tasks', taskId, fullPatch, adminToken).catch(
        () =>
          firestorePatchFields('tasks', taskId, { status: 'paused', updatedAt: now }, auth.idToken)
      );
    } else {
      updatedTask = await firestorePatchFields(
        'tasks',
        taskId,
        { status: 'paused', updatedAt: now },
        auth.idToken
      ).catch(() => taskDoc);
    }

    // Notify Administrator in Charge & Main Administrator.
    const notifyAdminUids = Array.from(
      new Set(
        [String(taskDoc.adminInChargeUid || ''), String(taskDoc.mainAdminUid || '')].filter(Boolean)
      )
    );
    const ntfTitle =
      action === 'verify'
        ? 'Client Verified Allocated Task'
        : action === 'decline'
        ? 'Client Declined Task Allocation'
        : 'Client Requested Allocation Clarification';
    const ntfMsg =
      action === 'verify'
        ? `${auth.fullName} verified "${String(taskDoc.title)}" (${referenceCode}). Open Allocation Monitoring to mark Ready for Work or assign a worker.`
        : action === 'decline'
        ? `${auth.fullName} declined "${String(taskDoc.title)}" (${referenceCode}). Reason: ${rawText}`
        : `${auth.fullName} requested clarification on "${String(taskDoc.title)}" (${referenceCode}): ${rawText}`;

    for (const recipientUid of notifyAdminUids) {
      const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        ntfId,
        {
          notificationId: ntfId,
          recipientUid,
          department: 'bids_assignments',
          type: 'assignment_update',
          title: ntfTitle,
          message: ntfMsg,
          read: false,
          createdAt: now,
        },
        auth.idToken
      ).catch(() => undefined);
    }

    const nextStatus =
      action === 'verify'
        ? 'Client Verified'
        : action === 'decline'
        ? 'Reassignment Required'
        : 'Clarification Requested';

    res.json({
      task: updatedTask,
      allocationStatus: nextStatus,
      timestamp: now,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process client allocation response.' });
  }
}

v1Router.post('/client/allocations/:taskId/verify', (req, res) => {
  void handleClientAllocationDecision(req, res, 'verify');
});

v1Router.post('/client/allocations/:taskId/decline', (req, res) => {
  void handleClientAllocationDecision(req, res, 'decline');
});

v1Router.post('/client/allocations/:taskId/request-clarification', (req, res) => {
  void handleClientAllocationDecision(req, res, 'request_clarification');
});

const superviseAssignmentSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'corrections_requested']),
  note: z.string().trim().max(1000).optional().default(''),
});

v1Router.post(
  '/admin/assignments/:assignmentId/supervise',
  requireAdminAuth,
  requireJobPermission('job.supervise', 'job.approve'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const parsed = superviseAssignmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid supervision review payload.' });
      return;
    }

    const { decision, note } = parsed.data;
    if (decision === 'approved' && !hasJobPermission(req.admin!, 'job.approve')) {
      res.status(403).json({
        error: "Requesting corrections/review is permitted, but final approval requires 'job.approve' permission.",
      });
      return;
    }
    if ((decision === 'corrections_requested' || decision === 'rejected') && note.length < 3) {
      res.status(400).json({ error: 'Provide clear supervisor feedback (minimum 3 characters) when requesting corrections or rejecting work.' });
      return;
    }

    try {
      const asg = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!asg) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }

      const now = new Date().toISOString();
      const nextAssignmentStatus =
        decision === 'approved'
          ? asg.finalTxId
            ? 'completed'
            : 'approved'
          : decision === 'corrections_requested'
          ? 'revision_requested'
          : 'disputed';

      const updates: Record<string, unknown> = {
        status: nextAssignmentStatus,
        supervisionStatus: decision,
        reviewedByUid: req.admin!.uid,
        reviewedAt: now,
        updatedAt: now,
      };
      if (note) {
        updates.correctionNotes = note;
        updates.adminResolutionNote = note;
        if (decision === 'rejected') updates.disputeReason = note;
      }
      if (decision === 'approved') {
        updates.approvedByUid = req.admin!.uid;
        updates.approvedAt = now;
      }

      const updatedAssignment = await firestorePatchFields('assignments', assignmentId, updates, req.admin!.idToken);
      await firestorePatchFields('task_assignments', assignmentId, updates, req.admin!.idToken).catch(() => undefined);
      if (typeof asg.taskId === 'string' && asg.taskId) {
        const nextTaskSt =
          decision === 'approved'
            ? asg.finalTxId
              ? 'completed'
              : 'approved'
            : decision === 'corrections_requested'
            ? 'corrections_requested'
            : 'disputed';
        await firestorePatchFields('tasks', asg.taskId, { status: nextTaskSt, updatedAt: now }, req.admin!.idToken).catch(
          () => undefined
        );
      }

      // Sync latest linked work_submission if present
      const subs = await firestoreQueryByField(
        'work_submissions',
        'assignmentId',
        'EQUAL',
        assignmentId,
        req.admin!.idToken,
        20
      ).catch(() => []);
      if (subs.length > 0) {
        const sortedSubs = [...subs].sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        );
        const latestSubId = String(sortedSubs[0].submissionId || sortedSubs[0].id || '');
        if (latestSubId) {
          const subStatus =
            decision === 'approved'
              ? 'approved'
              : decision === 'corrections_requested'
              ? 'revision_requested'
              : 'rejected';
          const subPatch = {
            status: subStatus,
            reviewerNote: note || (decision === 'approved' ? 'Approved by supervisor.' : ''),
            ...(decision === 'approved' ? { adminApprovedByUid: req.admin!.uid, adminApprovedAt: now } : {}),
            updatedAt: now,
          };
          await Promise.all([
            firestorePatchFields('work_submissions', latestSubId, subPatch, req.admin!.idToken).catch(() => undefined),
            firestorePatchFields('task_submissions', latestSubId, subPatch, req.admin!.idToken).catch(() => undefined),
          ]);
        }
      }

      await appendAuditLog(
        req,
        'admin',
        `WORK_SUPERVISION_${decision.toUpperCase()}`,
        `assignments/${assignmentId}`,
        'success',
        { decision, note }
      );

      if (asg.workerUid) {
        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: String(asg.workerUid),
            type: 'assignment_update',
            title:
              decision === 'approved'
                ? 'Work Approved by Supervisor'
                : decision === 'corrections_requested'
                ? 'Corrections Requested on Assignment'
                : 'Work Submission Rejected',
            message: `"${String(asg.taskTitle || assignmentId)}" marked ${decision.replace(/_/g, ' ')}.${note ? ` Feedback: ${note}` : ''}`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);

        const workerDoc = await firestoreGetDoc('users', String(asg.workerUid), req.admin!.idToken).catch(() => null);
        if (workerDoc && typeof workerDoc.email === 'string') {
          const workerName = String(workerDoc.fullName || asg.workerName || 'Worker');
          void triggerAutomaticWorkflowEmail({
            toEmail: workerDoc.email,
            recipientName: workerName,
            recipientUid: String(asg.workerUid),
            recipientType: 'worker',
            department: 'bids_assignments',
            eventType: decision === 'approved' ? 'work_approved' : 'correction_requested',
            subject: `SWAS TASKS – Work Supervision (${decision.replace(/_/g, ' ')}): ${String(asg.taskTitle || assignmentId)}`,
            title: decision === 'approved' ? 'Work Submission Approved' : 'Corrections Requested',
            greeting: `Hello ${workerName},`,
            bodyText: `Your work on "${String(asg.taskTitle || assignmentId)}" was reviewed by ${req.admin!.displayName} and marked '${decision.replace(/_/g, ' ')}'.${note ? ` Supervisor feedback: ${note}` : ''}`,
            ctaLabel: 'View Assignment',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
            vars: {
              DISPLAY_NAME: workerName,
              WORKER_NAME: workerName,
              TASK_TITLE: String(asg.taskTitle || assignmentId),
              TASK_ID: String(asg.taskId || assignmentId),
              LINK: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
            },
            sourceRecord: `assignments/${assignmentId}`,
            idempotencyKey: `supervise_${assignmentId}_${decision}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
        }
      }

      let walletCredit: Awaited<ReturnType<typeof creditApprovedTaskToWallet>> | null = null;
      let latestSubIdForCredit: string | undefined;
      if (subs.length > 0) {
        const sortedForCredit = [...subs].sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        );
        const cid = String(sortedForCredit[0].submissionId || sortedForCredit[0].id || '');
        if (cid) latestSubIdForCredit = cid;
      }
      if (decision === 'approved') {
        walletCredit = await creditApprovedTaskToWallet({
          assignmentId,
          submissionId: latestSubIdForCredit,
          taskId: typeof asg.taskId === 'string' ? asg.taskId : undefined,
          actor: {
            uid: req.admin!.uid,
            email: req.admin!.email,
            displayName: req.admin!.displayName,
            role: req.admin!.role,
          },
          idToken: req.admin!.idToken,
        });
      }

      const finalAssignment =
        walletCredit && (walletCredit.status === 'credited' || walletCredit.status === 'already_credited')
          ? {
              ...updatedAssignment,
              status: 'completed',
              walletCreditStatus: 'credited',
              walletCreditTxId: walletCredit.transactionId,
              walletCreditRef: walletCredit.providerRef,
              walletCreditAmountKes: walletCredit.amountKes,
              walletCreditedAt: walletCredit.creditedAt,
            }
          : walletCredit?.status === 'failed'
          ? {
              ...updatedAssignment,
              walletCreditStatus: 'credit_failed',
              walletCreditError: walletCredit.error,
            }
          : updatedAssignment;

      res.json({ assignment: finalAssignment, ...(walletCredit ? { walletCredit } : {}) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Supervision update failed.' });
    }
  }
);

v1Router.post(
  '/admin/assignments/:assignmentId/retry-auto-credit',
  requireAdminAuth,
  requireJobPermission('job.pay'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const lockKey = `autocredit_retry_${assignmentId}`;
    if (inFlightJobPaymentKeys.has(lockKey)) {
      res.status(409).json({ error: 'Automatic wallet credit retry is already in progress for this assignment.' });
      return;
    }
    inFlightJobPaymentKeys.add(lockKey);

    try {
      const asg = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!asg) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      const isApproved =
        asg.supervisionStatus === 'approved' ||
        asg.status === 'approved' ||
        asg.status === 'completed';
      if (!isApproved) {
        res.status(400).json({ error: 'Only admin-approved assignments can be credited to a wallet.' });
        return;
      }
      const walletCredit = await creditApprovedTaskToWallet({
        assignmentId,
        submissionId: typeof asg.latestSubmissionId === 'string' && asg.latestSubmissionId ? asg.latestSubmissionId : undefined,
        taskId: typeof asg.taskId === 'string' && asg.taskId ? asg.taskId : undefined,
        actor: {
          uid: req.admin!.uid,
          email: req.admin!.email,
          displayName: req.admin!.displayName,
          role: req.admin!.role,
        },
        idToken: req.admin!.idToken,
      });

      await appendAuditLog(
        req,
        'admin',
        'TASK_AUTO_CREDIT_RETRY',
        `assignments/${assignmentId}`,
        walletCredit.status === 'failed' ? 'failed' : 'success',
        {
          creditStatus: walletCredit.status,
          transactionId: walletCredit.transactionId || null,
          providerRef: walletCredit.providerRef || null,
          amountKes: walletCredit.amountKes || null,
          error: walletCredit.error || null,
        }
      );

      if (walletCredit.status === 'already_credited') {
        res.status(409).json({
          error: `This assignment was already credited (Ref: ${walletCredit.providerRef || walletCredit.transactionId}).`,
          walletCredit,
        });
        return;
      }
      if (walletCredit.status === 'failed') {
        res.status(500).json({
          error: walletCredit.error || 'Automatic wallet credit failed.',
          walletCredit,
        });
        return;
      }
      res.json({ ok: true, walletCredit });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Retry auto-credit failed.' });
    } finally {
      inFlightJobPaymentKeys.delete(lockKey);
    }
  }
);

const releasePaymentSchema = z.object({
  paymentType: z.enum(['advance', 'balance', 'full']),
  amountKes: z.number().min(1).max(50000000).optional(),
  provider: z.enum(['wallet_escrow', 'mpesa', 'bank_transfer']).default('wallet_escrow'),
  providerRef: z.string().trim().max(128).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
});

v1Router.post(
  '/admin/assignments/:assignmentId/release-payment',
  requireAdminAuth,
  requireJobPermission('job.pay'),
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const parsed = releasePaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payment release payload.', details: parsed.error.flatten() });
      return;
    }

    const { paymentType, provider, providerRef, note } = parsed.data;
    const lockKey = `pay_${assignmentId}_${paymentType === 'advance' ? 'advance' : 'final'}`;
    if (inFlightJobPaymentKeys.has(lockKey)) {
      res.status(409).json({ error: 'Payment release is already in progress for this assignment.' });
      return;
    }
    inFlightJobPaymentKeys.add(lockKey);

    try {
      const asg = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!asg) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      if (asg.status === 'cancelled') {
        res.status(409).json({ error: 'Cannot release payments on a cancelled assignment.' });
        return;
      }

      const taskId = String(asg.taskId || '');
      const taskDoc = taskId
        ? await firestoreGetDoc('tasks', taskId, req.admin!.idToken).catch(() => null)
        : null;

      const agreedKes = Math.max(0, Number(asg.agreedAmountKes || 0));
      const advancePaidKes = Math.max(0, Number(asg.advancePaidKes || 0));
      const finalPaidKes = Math.max(0, Number(asg.finalPaidKes || 0));
      const arrangement = String(asg.paymentArrangement || taskDoc?.paymentArrangement || 'post_approval');
      const configuredAdvanceKes = Math.max(
        0,
        Number(asg.advanceAmountKes !== undefined ? asg.advanceAmountKes : taskDoc?.advanceAmountKes || 0)
      );

      let disburseKes = 0;
      if (paymentType === 'advance') {
        if (arrangement === 'post_approval') {
          res.status(400).json({
            error: "This job uses 'Payment After Work Completion & Approval'. Advance disbursement is disabled under its payment terms.",
          });
          return;
        }
        if (asg.advanceTxId) {
          res.status(409).json({ error: 'Advance payment has already been released for this assignment.' });
          return;
        }
        disburseKes = Math.round(parsed.data.amountKes ?? configuredAdvanceKes);
        if (disburseKes <= 0) {
          res.status(400).json({ error: 'Configured advance amount must be greater than KES 0.' });
          return;
        }
        if (configuredAdvanceKes > 0 && disburseKes > configuredAdvanceKes) {
          res.status(400).json({
            error: `Advance disbursement (KES ${disburseKes.toLocaleString()}) exceeds configured advance terms (KES ${configuredAdvanceKes.toLocaleString()}).`,
          });
          return;
        }
        if (advancePaidKes + finalPaidKes + disburseKes > agreedKes) {
          res.status(400).json({
            error: 'Disbursement exceeds total agreed assignment amount.',
          });
          return;
        }
      } else {
        if (asg.finalTxId) {
          res.status(409).json({ error: 'Final balance payment has already been released for this assignment.' });
          return;
        }
        const approvalRequired =
          asg.approvalRequired !== undefined
            ? asg.approvalRequired === true
            : taskDoc?.approvalRequired !== false;
        const isApproved =
          asg.supervisionStatus === 'approved' ||
          asg.status === 'approved' ||
          asg.status === 'completed';

        if (approvalRequired && !isApproved) {
          res.status(409).json({
            error: 'Work completion approval is required under payment terms before releasing the balance.',
          });
          return;
        }
        const remainingOwed = Math.max(0, agreedKes - advancePaidKes - finalPaidKes);
        disburseKes = Math.round(parsed.data.amountKes ?? remainingOwed);
        if (disburseKes <= 0 || disburseKes > remainingOwed) {
          res.status(400).json({
            error: `Final payout (KES ${disburseKes.toLocaleString()}) must be between KES 1 and remaining balance (KES ${remainingOwed.toLocaleString()}).`,
          });
          return;
        }
      }

      const taskFundedKes = Math.max(
        0,
        Number(taskDoc?.fundedAmountKes !== undefined ? taskDoc.fundedAmountKes : asg.fundedAmountKes || 0)
      );
      const totalAfterDisburse = advancePaidKes + finalPaidKes + disburseKes;
      if (taskFundedKes < totalAfterDisburse) {
        res.status(409).json({
          error: `Insufficient verified job funding (Funded: KES ${taskFundedKes.toLocaleString()}, Required: KES ${totalAfterDisburse.toLocaleString()}). Fund the job before releasing worker payout.`,
        });
        return;
      }

      // Compute team split if applicable, ensuring integer KES total equals disburseKes
      const teamMembers = Array.isArray(asg.teamMembers)
        ? (asg.teamMembers as Array<{ uid: string; name: string; sharePercent?: number }>)
        : [];
      const recipients: Array<{ uid: string; name: string; shareKes: number }> = [];

      if (asg.allocationType === 'team' && teamMembers.length > 1) {
        const totalSharePct = teamMembers.reduce((s, m) => s + Number(m.sharePercent || 0), 0);
        let allocated = 0;
        teamMembers.forEach((m, idx) => {
          const isLast = idx === teamMembers.length - 1;
          const pct =
            totalSharePct > 0
              ? Number(m.sharePercent || 0) / totalSharePct
              : 1 / teamMembers.length;
          const share = isLast ? disburseKes - allocated : Math.round(disburseKes * pct);
          allocated += share;
          if (share > 0) {
            recipients.push({ uid: m.uid, name: m.name, shareKes: share });
          }
        });
      } else {
        recipients.push({
          uid: String(asg.workerUid),
          name: String(asg.workerName || 'Assigned Worker'),
          shareKes: disburseKes,
        });
      }

      const now = new Date().toISOString();
      const createdTransactions: Record<string, unknown>[] = [];
      const updatedWallets: Record<string, unknown>[] = [];
      const txType = paymentType === 'advance' ? 'advance_payment' : 'balance_payment';
      const refValue = providerRef.trim() || `${paymentType === 'advance' ? 'ADV' : 'BAL'}-${Date.now()}`;

      for (const recipient of recipients) {
        const txId = `tx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const existingWallet = await firestoreGetDoc('wallets', recipient.uid, req.admin!.idToken).catch(() => null);
        const nextAvail = Number(existingWallet?.availableBalanceKes || 0) + recipient.shareKes;
        const nextEarned = Number(existingWallet?.totalEarnedKes || 0) + recipient.shareKes;
        const nextEscrow = Math.max(0, Number(existingWallet?.pendingEscrowKes || 0));

        const walletPayload = {
          walletId: recipient.uid,
          ownerUid: recipient.uid,
          ownerName: String(existingWallet?.ownerName || recipient.name),
          currency: 'KES',
          availableBalanceKes: nextAvail,
          pendingEscrowKes: nextEscrow,
          totalEarnedKes: nextEarned,
          updatedAt: now,
        };
        const savedWallet = await firestoreSetDoc('wallets', recipient.uid, walletPayload, req.admin!.idToken);
        updatedWallets.push(savedWallet);

        const txRecord = await firestoreSetDoc(
          'transactions',
          txId,
          {
            transactionId: txId,
            userId: recipient.uid,
            type: txType,
            amountKes: recipient.shareKes,
            platformFeeKes: 0,
            currency: 'KES',
            provider,
            providerRef: refValue,
            ...(taskId ? { taskId } : {}),
            assignmentId,
            processedByUid: req.admin!.uid,
            processedByEmail: req.admin!.email,
            note:
              note ||
              `${paymentType === 'advance' ? 'Advance' : 'Final balance'} payout for "${String(asg.taskTitle || assignmentId)}"`,
            status: 'verified',
            reconciled: true,
            createdAt: now,
          },
          req.admin!.idToken
        );
        createdTransactions.push(txRecord);

        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            recipientUid: recipient.uid,
            type: 'payment_release',
            title:
              paymentType === 'advance'
                ? `Advance Payment Credited: KES ${recipient.shareKes.toLocaleString()}`
                : `Balance Payment Credited: KES ${recipient.shareKes.toLocaleString()}`,
            message: `KES ${recipient.shareKes.toLocaleString()} was credited to your wallet for "${String(asg.taskTitle || assignmentId)}" (Ref: ${refValue}).`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);

        const workerDoc = await firestoreGetDoc('users', recipient.uid, req.admin!.idToken).catch(() => null);
        if (workerDoc && typeof workerDoc.email === 'string') {
          const vars = {
            DISPLAY_NAME: recipient.name,
            WORKER_NAME: recipient.name,
            TASK_TITLE: String(asg.taskTitle || assignmentId),
            TASK_ID: String(asg.taskId || assignmentId),
            AMOUNT: recipient.shareKes.toLocaleString(),
            CURRENCY: 'KES',
            TRANSACTION_REFERENCE: refValue,
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
          };
          void triggerAutomaticWorkflowEmail({
            toEmail: workerDoc.email,
            recipientName: recipient.name,
            recipientUid: recipient.uid,
            recipientType: 'worker',
            department: 'finance_control',
            eventType: 'payment_received',
            subject: `SWAS TASKS – ${paymentType === 'advance' ? 'Advance' : 'Final'} Payment Released: KES ${recipient.shareKes.toLocaleString()}`,
            title: paymentType === 'advance' ? 'Advance Payment Released' : 'Final Balance Payment Released',
            greeting: `Hello ${recipient.name},`,
            bodyText: `A ${paymentType === 'advance' ? 'job advance' : 'final balance'} payment of KES ${recipient.shareKes.toLocaleString()} for "${String(asg.taskTitle || assignmentId)}" has been credited (Reference: ${refValue}). New available wallet balance: KES ${nextAvail.toLocaleString()}.`,
            ctaLabel: 'View Wallet & Transactions',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
            vars,
            sourceRecord: `transactions/${txId}`,
            idempotencyKey: `job_pay_${assignmentId}_${paymentType}_${recipient.uid}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
          if (provider === 'wallet_escrow') {
            void triggerAutomaticWorkflowEmail({
              toEmail: workerDoc.email,
              recipientName: recipient.name,
              recipientUid: recipient.uid,
              recipientType: 'worker',
              department: 'finance_control',
              eventType: 'wallet_credited',
              subject: `SWAS TASKS – Wallet Credited: KES ${recipient.shareKes.toLocaleString()}`,
              title: 'Wallet Balance Credited',
              greeting: `Hello ${recipient.name},`,
              bodyText: `KES ${recipient.shareKes.toLocaleString()} has been credited to your SWAS TASKS wallet for "${String(asg.taskTitle || assignmentId)}" (Ref: ${refValue}). Available balance: KES ${nextAvail.toLocaleString()}.`,
              ctaLabel: 'Open Worker Wallet',
              ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
              vars,
              sourceRecord: `wallets/${recipient.uid}`,
              idempotencyKey: `wallet_crd_${assignmentId}_${paymentType}_${recipient.uid}_${txId}`,
              triggeredByUid: req.admin!.uid,
              triggeredByEmail: req.admin!.email,
              idToken: req.admin!.idToken,
            });
          }
        }
      }

      const primaryTxId = String(createdTransactions[0]?.transactionId || refValue);
      const isNowSettled = totalAfterDisburse >= agreedKes || paymentType !== 'advance';
      const assignmentPatch: Record<string, unknown> = {
        fundedAmountKes: taskFundedKes,
        updatedAt: now,
      };

      if (paymentType === 'advance') {
        assignmentPatch.advancePaidKes = advancePaidKes + disburseKes;
        assignmentPatch.advancePaidAt = now;
        assignmentPatch.advancePaidByUid = req.admin!.uid;
        assignmentPatch.advanceTxId = primaryTxId;
        assignmentPatch.fundingStatus = isNowSettled ? 'settled' : 'advance_paid';
        if (arrangement === 'advance_before_work' && disburseKes >= agreedKes && asg.supervisionStatus === 'approved') {
          assignmentPatch.status = 'completed';
        }
      } else {
        assignmentPatch.finalPaidKes = finalPaidKes + disburseKes;
        assignmentPatch.finalPaidAt = now;
        assignmentPatch.finalPaidByUid = req.admin!.uid;
        assignmentPatch.finalTxId = primaryTxId;
        assignmentPatch.fundingStatus = 'settled';
        assignmentPatch.status = 'completed';
      }

      const updatedAssignment = await firestorePatchFields('assignments', assignmentId, assignmentPatch, req.admin!.idToken);

      if (taskDoc && assignmentPatch.fundingStatus === 'settled') {
        await firestorePatchFields(
          'tasks',
          taskId,
          {
            fundingStatus: 'settled',
            ...(assignmentPatch.status === 'completed' ? { status: 'completed' } : {}),
            updatedAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      if (taskId) {
        const fundings = await firestoreQueryByField(
          'job_funding_records',
          'taskId',
          'EQUAL',
          taskId,
          req.admin!.idToken,
          30
        ).catch(() => []);
        for (const f of fundings) {
          const fId = String(f.fundingId || f.id || '');
          if (fId) {
            await firestorePatchFields(
              'job_funding_records',
              fId,
              {
                status: assignmentPatch.fundingStatus === 'settled' ? 'settled' : 'allocated',
                assignmentId,
                updatedAt: now,
              },
              req.admin!.idToken
            ).catch(() => undefined);
          }
        }
      }

      await appendAuditLog(
        req,
        'financial',
        paymentType === 'advance' ? 'JOB_ADVANCE_PAID' : 'JOB_BALANCE_PAID',
        `assignments/${assignmentId}`,
        'success',
        {
          taskId,
          paymentType,
          disbursedKes: disburseKes,
          recipientsCount: recipients.length,
          transactionIds: createdTransactions.map((t) => t.transactionId),
          provider,
          providerRef: refValue,
        }
      );

      res.json({
        assignment: updatedAssignment,
        transactions: createdTransactions,
        wallets: updatedWallets,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to release job payment.' });
    } finally {
      inFlightJobPaymentKeys.delete(lockKey);
    }
  }
);

v1Router.get(
  '/admin/jobs/workload',
  requireAdminAuth,
  requireJobPermission('job.allocate', 'job.supervise', 'job.approve', 'job.create', 'job.fund', 'job.pay'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [users, assignments, wallets] = await Promise.all([
        firestoreListCollection('users', req.admin!.idToken),
        firestoreListCollection('assignments', req.admin!.idToken),
        firestoreListCollection('wallets', req.admin!.idToken),
      ]);

      const workers = users.filter((u) => u.accountType === 'worker' || u.accountType === 'hybrid');
      const walletMap = new Map<string, Record<string, unknown>>();
      for (const w of wallets) {
        walletMap.set(String(w.ownerUid || w.walletId || ''), w);
      }

      const workload = workers.map((w) => {
        const uid = String(w.uid || '');
        const workerAsgs = assignments.filter(
          (a) =>
            String(a.workerUid) === uid ||
            (Array.isArray(a.teamMemberUids) && a.teamMemberUids.includes(uid))
        );
        const activeAsgs = workerAsgs.filter((a) =>
          ['active', 'submitted', 'revision_requested'].includes(String(a.status || ''))
        );
        const pendingCorrections = workerAsgs.filter(
          (a) => a.status === 'revision_requested' || a.supervisionStatus === 'corrections_requested'
        );
        const completedAsgs = workerAsgs.filter(
          (a) => a.status === 'completed' || a.status === 'approved'
        );
        const activeValueKes = activeAsgs.reduce((s, a) => s + Number(a.agreedAmountKes || 0), 0);
        const advancePaidTotal = activeAsgs.reduce((s, a) => s + Number(a.advancePaidKes || 0), 0);
        const wallet = walletMap.get(uid);

        return {
          uid,
          fullName: String(w.fullName || w.email || uid),
          email: String(w.email || ''),
          status: String(w.status || 'active'),
          verificationStatus: String(w.verificationStatus || 'unverified'),
          skills: Array.isArray(w.skills) ? w.skills : [],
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

      res.json({ workload });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load worker workload.' });
    }
  }
);

v1Router.get(
  '/admin/bids',
  requireAdminAuth,
  requirePermission('bids_assignments', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('bids', req.admin!.idToken);
      res.json({ bids: items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list bids' });
    }
  }
);

v1Router.get(
  '/admin/assignments',
  requireAdminAuth,
  requirePermission('bids_assignments', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('assignments', req.admin!.idToken);
      res.json({ assignments: items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list assignments' });
    }
  }
);

v1Router.get(
  '/admin/transactions',
  requireAdminAuth,
  requirePermission('finance_control', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('transactions', req.admin!.idToken);
      res.json({ transactions: items, currency: 'KES' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list transactions' });
    }
  }
);

v1Router.get(
  '/admin/withdrawals',
  requireAdminAuth,
  requirePermission('finance_control', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('withdrawals', req.admin!.idToken);
      res.json({ withdrawals: items, currency: 'KES' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list withdrawals' });
    }
  }
);

const processedWithdrawalKeys = new Set<string>();
const withdrawalReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  reviewNote: z.string().min(2).max(500),
  providerRef: z.string().max(128).optional(),
});

v1Router.post(
  '/admin/withdrawals/:id/review',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (
      admin.role !== 'SUPER_ADMIN' &&
      (!admin.departments.includes('finance_control') ||
        (!admin.actions.includes('approve') &&
          !admin.actions.includes('reject') &&
          !admin.actions.includes('manage')))
    ) {
      res.status(403).json({ error: 'Insufficient finance_control approval permissions.' });
      return;
    }

    const withdrawalId = String(req.params.id || '');
    if (!validateSafeId(withdrawalId)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }

    const parsed = withdrawalReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid withdrawal review payload.', details: parsed.error.flatten() });
      return;
    }

    const headerKey = req.headers['idempotency-key'];
    const idempotencyKey =
      typeof headerKey === 'string' && headerKey.trim()
        ? headerKey.trim().slice(0, 128)
        : `wd_${withdrawalId}_${parsed.data.decision}`;

    if (processedWithdrawalKeys.has(idempotencyKey)) {
      res.status(409).json({ error: 'Duplicate withdrawal review request blocked by idempotency lock.' });
      return;
    }

    try {
      const existing = await firestoreGetDoc('withdrawals', withdrawalId, admin.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Withdrawal request not found.' });
        return;
      }
      if (existing.status !== 'pending') {
        res.status(409).json({
          error: `Withdrawal already processed with status '${String(existing.status)}'. Duplicate processing is blocked.`,
        });
        return;
      }

      processedWithdrawalKeys.add(idempotencyKey);
      const now = new Date().toISOString();
      const updated = await firestorePatchFields(
        'withdrawals',
        withdrawalId,
        {
          status: parsed.data.decision,
          reviewedBy: admin.uid,
          reviewNote: parsed.data.reviewNote.trim(),
          idempotencyKey,
          providerRef: parsed.data.providerRef?.trim() || '',
          updatedAt: now,
        },
        admin.idToken
      );

      await appendAuditLog(
        req,
        'financial',
        `WITHDRAWAL_${parsed.data.decision.toUpperCase()}`,
        `withdrawals/${withdrawalId}`,
        'success',
        {
          amountKes: existing.amountKes,
          workerUid: existing.workerUid,
          idempotencyKey,
        }
      );

      if (existing.workerUid) {
        const workerDoc = await firestoreGetDoc('users', String(existing.workerUid), admin.idToken).catch(() => null);
        if (workerDoc && typeof workerDoc.email === 'string') {
          const workerName = String(workerDoc.fullName || existing.workerName || 'Worker');
          const approved = parsed.data.decision === 'approved';
          void triggerAutomaticWorkflowEmail({
            toEmail: workerDoc.email,
            recipientName: workerName,
            recipientUid: String(existing.workerUid),
            recipientType: 'worker',
            department: 'finance_control',
            eventType: approved ? 'withdrawal_approved' : 'withdrawal_rejected',
            subject: `SWAS TASKS – Withdrawal ${approved ? 'Approved' : 'Rejected'} (KES ${Number(existing.amountKes || 0).toLocaleString()})`,
            title: `Withdrawal ${approved ? 'Approved' : 'Rejected'}`,
            greeting: `Hello ${workerName},`,
            bodyText: `Your withdrawal request of KES ${Number(existing.amountKes || 0).toLocaleString()} (${String(existing.destinationType).toUpperCase()}) has been ${parsed.data.decision}. Reviewer note: ${parsed.data.reviewNote.trim()}`,
            ctaLabel: 'Open Worker Wallet',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
            vars: {
              DISPLAY_NAME: workerName,
              WORKER_NAME: workerName,
              AMOUNT: Number(existing.amountKes || 0).toLocaleString(),
              CURRENCY: 'KES',
              WITHDRAWAL_STATUS: approved ? 'Approved' : 'Rejected',
              TRANSACTION_REFERENCE: withdrawalId,
              LINK: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
            },
            sourceRecord: `withdrawals/${withdrawalId}`,
            idempotencyKey: `wd_mail_${withdrawalId}_${parsed.data.decision}`,
            triggeredByUid: admin.uid,
            triggeredByEmail: admin.email,
            idToken: admin.idToken,
          });
        }
      }

      res.json({ withdrawal: updated, idempotencyKey });
    } catch (err) {
      processedWithdrawalKeys.delete(idempotencyKey);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Withdrawal review failed' });
    }
  }
);

const bidReviewSchema = z.object({
  status: z.enum(['accepted', 'rejected', 'clarification_requested']),
  comment: z.string().trim().max(1000).optional(),
  rejectionReason: z.string().trim().max(1000).optional(),
  approvedAmountKes: z.number().min(50).max(50000000).optional(),
  approvedDeadline: z.string().trim().max(64).optional(),
});

v1Router.post(
  '/admin/bids/:id/review',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.actions.includes('job.approve') ||
        (admin.departments.includes('bids_assignments') &&
          ['edit', 'update', 'approve', 'reject', 'manage'].some((a) => admin.actions.includes(a))))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'bids_assignments' review access." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const bidId = String(req.params.id || '');
    if (!validateSafeId(bidId)) {
      res.status(400).json({ error: 'Invalid bid ID.' });
      return;
    }
    const parsed = bidReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid bid review payload.' });
      return;
    }
    const { status, approvedAmountKes, approvedDeadline } = parsed.data;
    const noteText = (parsed.data.comment || parsed.data.rejectionReason || '').trim();
    if ((status === 'rejected' || status === 'clarification_requested') && noteText.length < 3) {
      res.status(400).json({
        error:
          status === 'rejected'
            ? 'Please provide a rejection reason (at least 3 characters).'
            : 'Please describe the requested corrections (at least 3 characters).',
      });
      return;
    }
    try {
      const existing = await firestoreGetDoc('bids', bidId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Bid not found.' });
        return;
      }
      const curStatus = String(existing.status || '').toLowerCase();
      if (curStatus === 'accepted' || curStatus === 'withdrawn') {
        res.status(409).json({
          error: `Cannot review a bid that is already '${curStatus}'.`,
        });
        return;
      }
      if (curStatus === 'rejected' && status === 'accepted') {
        res.status(409).json({
          error: 'Rejected bids cannot be approved directly. Ask the bidder to submit a new bid.',
        });
        return;
      }

      const [proposalDoc, taskDoc] = await Promise.all([
        firestoreGetDoc('task_proposals', bidId, req.admin!.idToken).catch(() => null),
        existing.taskId
          ? firestoreGetDoc('tasks', String(existing.taskId), req.admin!.idToken).catch(() => null)
          : Promise.resolve(null),
      ]);

      const now = new Date().toISOString();
      const agreedAmount = Math.round(approvedAmountKes ?? Number(existing.amountKes || 0));
      const officialDeadline =
        (approvedDeadline && approvedDeadline.trim()) ||
        (proposalDoc && typeof proposalDoc.proposedDeadline === 'string' && proposalDoc.proposedDeadline.trim()) ||
        (taskDoc && typeof taskDoc.deadline === 'string' && taskDoc.deadline.trim()) ||
        '';

      let createdAssignment: Record<string, unknown> | null = null;
      let assignmentId = typeof existing.assignmentId === 'string' ? existing.assignmentId : '';

      if (status === 'accepted') {
        const existingAsgs = existing.taskId
          ? await firestoreQueryByField('assignments', 'taskId', 'EQUAL', String(existing.taskId), req.admin!.idToken, 20).catch(() => [])
          : [];
        const activeBidderAsg = existingAsgs.find(
          (a) =>
            String(a.workerUid || '') === String(existing.workerUid || '') &&
            String(a.status || '').toLowerCase() !== 'cancelled'
        );
        if (activeBidderAsg) {
          assignmentId = String(activeBidderAsg.assignmentId || '');
          createdAssignment = activeBidderAsg;
        } else {
          assignmentId = `asg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
          const assignmentPayload: Record<string, unknown> = {
            assignmentId,
            taskId: String(existing.taskId || ''),
            taskTitle: String(existing.taskTitle || taskDoc?.title || existing.taskId || ''),
            bidId,
            workerUid: String(existing.workerUid || ''),
            workerName: String(existing.workerName || 'Approved Bidder'),
            clientId: String(existing.clientId || taskDoc?.clientId || 'platform_swas'),
            clientName: String(taskDoc?.clientName || 'SWAS TASKS'),
            agreedAmountKes: agreedAmount,
            remainingBalanceKes: agreedAmount,
            status: 'active',
            supervisionStatus: 'pending_start',
            allocationType: 'client_bid',
            ...(officialDeadline ? { deadline: officialDeadline, approvedDeadline: officialDeadline } : {}),
            adminApprovedAt: now,
            adminApprovedByUid: req.admin!.uid,
            adminApprovedByEmail: req.admin!.email,
            allocatedByUid: req.admin!.uid,
            allocatedByEmail: req.admin!.email,
            allocatedAt: now,
            progressPercent: 0,
            createdAt: now,
            updatedAt: now,
          };
          createdAssignment = await firestoreSetDoc('assignments', assignmentId, assignmentPayload, req.admin!.idToken);
          await firestoreSetDoc('task_assignments', assignmentId, assignmentPayload, req.admin!.idToken).catch(
            () => undefined
          );
          if (existing.taskId) {
            await firestorePatchFields(
              'tasks',
              String(existing.taskId),
              {
                status: 'assigned',
                assignedWorkerUid: String(existing.workerUid || ''),
                assignedWorkerName: String(existing.workerName || ''),
                assignedAt: now,
                approvedAt: now,
                updatedAt: now,
              },
              req.admin!.idToken
            ).catch(() => undefined);
          }
        }
      }

      // Strictly keep fields allowed by firestore.rules isValidBid
      const bidPatch: Record<string, unknown> = {
        status,
        ...(status === 'accepted' ? { acceptedAt: now, assignmentId } : {}),
        ...(status === 'rejected' ? { rejectionReason: noteText } : {}),
        ...(status === 'clarification_requested' ? { clarificationNote: noteText } : {}),
        updatedAt: now,
      };
      const updated = await firestorePatchFields('bids', bidId, bidPatch, req.admin!.idToken);

      const proposalPatch: Record<string, unknown> = {
        status,
        reviewedByUid: req.admin!.uid,
        reviewedByEmail: req.admin!.email,
        reviewedAt: now,
        adminComment: noteText,
        ...(status === 'accepted'
          ? {
              acceptedAt: now,
              assignmentId,
              approvedAmountKes: agreedAmount,
              ...(officialDeadline ? { approvedDeadline: officialDeadline } : {}),
            }
          : {}),
        ...(status === 'rejected' ? { rejectionReason: noteText } : {}),
        ...(status === 'clarification_requested' ? { clarificationNote: noteText } : {}),
        updatedAt: now,
      };
      await firestorePatchFields('task_proposals', bidId, proposalPatch, req.admin!.idToken).catch(() => undefined);

      await Promise.all([
        appendAuditLog(req, 'admin', `BID_${status.toUpperCase()}`, `bids/${bidId}`, 'success', {
          taskId: String(existing.taskId || ''),
          bidderUid: String(existing.workerUid || ''),
          approvedAmountKes: status === 'accepted' ? agreedAmount : undefined,
          approvedDeadline: status === 'accepted' ? officialDeadline || undefined : undefined,
          assignmentId: assignmentId || undefined,
          comment: noteText,
        }),
        logTaskActivity({
          taskId: String(existing.taskId || ''),
          assignmentId: assignmentId || undefined,
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role === 'super_admin' ? 'super_admin' : 'staff',
          action: `BID_${status.toUpperCase()}`,
          summary: `Admin ${req.admin!.email} marked bid ${bidId} as ${status.replace('_', ' ')}${noteText ? `: ${noteText}` : '.'}`,
          metadata: {
            bidId,
            agreedAmountKes: status === 'accepted' ? agreedAmount : undefined,
            officialDeadline: status === 'accepted' ? officialDeadline || undefined : undefined,
          },
          idToken: req.admin!.idToken,
        }),
      ]);

      if (existing.workerUid) {
        const bidderUid = String(existing.workerUid);
        const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const label =
          status === 'accepted'
            ? 'Bid Approved — Ready to Start'
            : status === 'rejected'
            ? 'Bid Not Selected'
            : 'Bid Corrections Requested';
        const message =
          status === 'accepted'
            ? `Your bid of KES ${agreedAmount.toLocaleString()} for "${String(existing.taskTitle || existing.taskId)}" was approved.${officialDeadline ? ` Official deadline: ${officialDeadline.slice(0, 10)}.` : ''} Open Approved Tasks to click Start Task.`
            : status === 'rejected'
            ? `Your bid for "${String(existing.taskTitle || existing.taskId)}" was rejected. Reason: ${noteText}`
            : `An administrator requested corrections on your bid for "${String(existing.taskTitle || existing.taskId)}": ${noteText}`;

        await firestoreSetDoc(
          'notifications',
          notifId,
          {
            notificationId: notifId,
            recipientUid: bidderUid,
            type: 'bid_update',
            title: label,
            message,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);

        const bidderDoc = await firestoreGetDoc('users', bidderUid, req.admin!.idToken).catch(() => null);
        if (bidderDoc && typeof bidderDoc.email === 'string') {
          const bidderName = String(bidderDoc.fullName || existing.workerName || 'Bidder');
          const accepted = status === 'accepted';
          const isClientBidder = String(proposalDoc?.bidderRole || '') === 'client';
          const ctaUrl = isClientBidder
            ? accepted
              ? `${OFFICIAL_PLATFORM_URL}/client/approved-tasks`
              : `${OFFICIAL_PLATFORM_URL}/client/my-bids`
            : accepted
            ? `${OFFICIAL_PLATFORM_URL}/worker/assignments`
            : `${OFFICIAL_PLATFORM_URL}/worker/tasks`;
          void triggerAutomaticWorkflowEmail({
            toEmail: bidderDoc.email,
            recipientName: bidderName,
            recipientUid: bidderUid,
            recipientType: isClientBidder ? 'client' : 'worker',
            department: 'bids_assignments',
            eventType: accepted ? 'bid_accepted' : status === 'rejected' ? 'bid_rejected' : 'correction_requested',
            subject: `SWAS TASKS – ${label}: ${String(existing.taskTitle || existing.taskId)}`,
            title: label,
            greeting: `Hello ${bidderName},`,
            bodyText: message,
            ctaLabel: accepted ? 'Open Approved Tasks' : 'View My Bids',
            ctaUrl,
            vars: {
              DISPLAY_NAME: bidderName,
              WORKER_NAME: bidderName,
              TASK_TITLE: String(existing.taskTitle || existing.taskId),
              TASK_ID: String(existing.taskId || ''),
              AMOUNT: agreedAmount.toLocaleString(),
              CURRENCY: 'KES',
              LINK: ctaUrl,
            },
            sourceRecord: `bids/${bidId}`,
            idempotencyKey: `bid_mail_${bidId}_${status}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
        }
      }

      res.json({ bid: updated, assignment: createdAssignment });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bid review failed' });
    }
  }
);

const submissionReviewSchema = z.object({
  status: z.enum(['approved', 'revision_requested', 'rejected']),
  reviewerNote: z.string().max(1000).optional(),
});

v1Router.post(
  '/admin/submissions/:id/review',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        (admin.departments.includes('bids_assignments') &&
          ['edit', 'update', 'approve', 'reject', 'manage'].some((a) => admin.actions.includes(a))))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: "Insufficient permissions: requires 'bids_assignments' review access." });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const submissionId = String(req.params.id || '');
    if (!validateSafeId(submissionId)) {
      res.status(400).json({ error: 'Invalid submission ID.' });
      return;
    }
    const parsed = submissionReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid submission review payload.' });
      return;
    }
    if (
      (parsed.data.status === 'revision_requested' || parsed.data.status === 'rejected') &&
      !(parsed.data.reviewerNote || '').trim()
    ) {
      res.status(400).json({
        error: 'Provide clear feedback notes when requesting corrections or rejecting a submission.',
      });
      return;
    }
    try {
      const existing = await firestoreGetDoc('work_submissions', submissionId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Work submission not found.' });
        return;
      }
      const now = new Date().toISOString();
      const reviewNote = (parsed.data.reviewerNote || '').trim();
      const subPatch: Record<string, unknown> = {
        status: parsed.data.status,
        reviewerNote: reviewNote,
        reviewedByUid: req.admin!.uid,
        reviewedAt: now,
        ...(parsed.data.status === 'approved'
          ? { adminApprovedByUid: req.admin!.uid, adminApprovedAt: now }
          : {}),
        updatedAt: now,
      };
      const [updated] = await Promise.all([
        firestorePatchFields('work_submissions', submissionId, subPatch, req.admin!.idToken),
        firestorePatchFields('task_submissions', submissionId, subPatch, req.admin!.idToken).catch(
          () => undefined
        ),
      ]);

      if (existing.assignmentId) {
        const assignmentStatus =
          parsed.data.status === 'approved'
            ? 'completed'
            : parsed.data.status === 'revision_requested'
            ? 'revision_requested'
            : 'disputed';
        const supervisionStatus =
          parsed.data.status === 'approved'
            ? 'approved'
            : parsed.data.status === 'revision_requested'
            ? 'corrections_requested'
            : 'rejected';
        const asgPatch: Record<string, unknown> = {
          status: assignmentStatus,
          supervisionStatus,
          reviewedByUid: req.admin!.uid,
          reviewedAt: now,
          ...(reviewNote ? { correctionNotes: reviewNote, adminResolutionNote: reviewNote } : {}),
          ...(parsed.data.status === 'approved'
            ? { approvedByUid: req.admin!.uid, approvedAt: now, completedAt: now }
            : {}),
          updatedAt: now,
        };
        await Promise.all([
          firestorePatchFields('assignments', String(existing.assignmentId), asgPatch, req.admin!.idToken).catch(
            () => undefined
          ),
          firestorePatchFields('task_assignments', String(existing.assignmentId), asgPatch, req.admin!.idToken).catch(
            () => undefined
          ),
        ]);
      }

      if (existing.taskId) {
        const nextTaskSt =
          parsed.data.status === 'approved'
            ? 'completed'
            : parsed.data.status === 'revision_requested'
            ? 'corrections_requested'
            : 'disputed';
        await firestorePatchFields(
          'tasks',
          String(existing.taskId),
          {
            status: nextTaskSt,
            ...(parsed.data.status === 'approved' ? { completedAt: now } : {}),
            updatedAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);

        if (parsed.data.status === 'approved' && typeof existing.clientId === 'string' && existing.clientId) {
          await processReferralQualificationReward({
            clientUid: existing.clientId,
            taskId: String(existing.taskId),
            taskTitle: String(existing.taskTitle || existing.taskId),
            idToken: req.admin!.idToken,
          }).catch((err) => {
            console.error('Referral qualification processing skipped:', err);
          });
        }
      }

      await Promise.all([
        appendAuditLog(req, 'admin', `SUBMISSION_${parsed.data.status.toUpperCase()}`, `work_submissions/${submissionId}`, 'success', {
          reviewerNote: parsed.data.reviewerNote || '',
          taskId: String(existing.taskId || ''),
          assignmentId: String(existing.assignmentId || ''),
        }),
        logTaskActivity({
          taskId: String(existing.taskId || ''),
          assignmentId: existing.assignmentId ? String(existing.assignmentId) : undefined,
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role === 'super_admin' ? 'super_admin' : 'staff',
          action: `SUBMISSION_${parsed.data.status.toUpperCase()}`,
          summary: `Submission ${submissionId} reviewed as ${parsed.data.status.replace('_', ' ')}${reviewNote ? `: ${reviewNote}` : '.'}`,
          metadata: { submissionId, reviewerNote: reviewNote },
          idToken: req.admin!.idToken,
        }),
      ]);

      if (existing.workerUid) {
        const isApproved = parsed.data.status === 'approved';
        const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          notifId,
          {
            notificationId: notifId,
            recipientUid: String(existing.workerUid),
            type: 'submission_update',
            title: isApproved
              ? 'Task Submission Approved — Completed'
              : parsed.data.status === 'revision_requested'
              ? 'Submission Corrections Requested'
              : 'Submission Rejected',
            message: `Your submission for "${String(existing.taskTitle || existing.taskId)}" was marked ${parsed.data.status.replace('_', ' ')}.${reviewNote ? ` Notes: ${reviewNote}` : ''}`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);

        const workerDoc = await firestoreGetDoc('users', String(existing.workerUid), req.admin!.idToken).catch(() => null);
        if (workerDoc && typeof workerDoc.email === 'string') {
          const workerName = String(workerDoc.fullName || existing.workerName || 'Worker');
          void triggerAutomaticWorkflowEmail({
            toEmail: workerDoc.email,
            recipientName: workerName,
            recipientUid: String(existing.workerUid),
            recipientType: 'worker',
            department: 'bids_assignments',
            eventType: isApproved ? 'work_approved' : 'correction_requested',
            subject: `SWAS TASKS – Deliverable Review (${parsed.data.status.replace('_', ' ')}): ${String(existing.taskTitle || existing.taskId)}`,
            title: isApproved ? 'Work Submission Approved' : 'Corrections Requested',
            greeting: `Hello ${workerName},`,
            bodyText: `Your work submission for "${String(existing.taskTitle || existing.taskId)}" has been marked '${parsed.data.status.replace('_', ' ')}'.${parsed.data.reviewerNote ? ` Reviewer notes: ${parsed.data.reviewerNote}` : ''}`,
            ctaLabel: 'Open Assignments',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
            vars: {
              DISPLAY_NAME: workerName,
              WORKER_NAME: workerName,
              TASK_TITLE: String(existing.taskTitle || existing.taskId),
              TASK_ID: String(existing.taskId || ''),
              LINK: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
            },
            sourceRecord: `work_submissions/${submissionId}`,
            idempotencyKey: `sub_review_${submissionId}_${parsed.data.status}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
        }
      }

      let walletCredit: Awaited<ReturnType<typeof creditApprovedTaskToWallet>> | null = null;
      if (parsed.data.status === 'approved' && existing.assignmentId) {
        walletCredit = await creditApprovedTaskToWallet({
          assignmentId: String(existing.assignmentId),
          submissionId,
          taskId: existing.taskId ? String(existing.taskId) : undefined,
          actor: {
            uid: req.admin!.uid,
            email: req.admin!.email,
            displayName: req.admin!.displayName,
            role: req.admin!.role,
          },
          idToken: req.admin!.idToken,
        });
      }

      const finalSubmission =
        walletCredit && (walletCredit.status === 'credited' || walletCredit.status === 'already_credited')
          ? {
              ...updated,
              walletCreditStatus: 'credited',
              walletCreditTxId: walletCredit.transactionId,
              walletCreditRef: walletCredit.providerRef,
              walletCreditAmountKes: walletCredit.amountKes,
              walletCreditedAt: walletCredit.creditedAt,
            }
          : walletCredit?.status === 'failed'
          ? {
              ...updated,
              walletCreditStatus: 'credit_failed',
              walletCreditError: walletCredit.error,
            }
          : updated;

      res.json({ submission: finalSubmission, ...(walletCredit ? { walletCredit } : {}) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Submission review failed' });
    }
  }
);

const extendDeadlineSchema = z.object({
  newDeadline: z.string().trim().min(8).max(64),
  reason: z.string().trim().min(3).max(600),
});

v1Router.post(
  '/admin/assignments/:assignmentId/extend-deadline',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.actions.includes('job.supervise') ||
        admin.actions.includes('job.edit') ||
        ((admin.departments.includes('bids_assignments') || admin.departments.includes('task_monitoring')) &&
          ['edit', 'update', 'approve', 'manage'].some((a) => admin.actions.includes(a))))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'Insufficient permissions to extend task deadlines.' });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    const parsed = extendDeadlineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid new deadline date and reason (min 3 chars).' });
      return;
    }
    const newDeadlineMs = Date.parse(parsed.data.newDeadline);
    if (!Number.isFinite(newDeadlineMs)) {
      res.status(400).json({ error: 'Invalid deadline date format.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Assignment not found.' });
        return;
      }
      const now = new Date().toISOString();
      const previousDeadline = String(existing.approvedDeadline || existing.deadline || '');
      const prevCount = Number(existing.deadlineExtensionCount || 0);
      const patch: Record<string, unknown> = {
        deadline: parsed.data.newDeadline,
        approvedDeadline: parsed.data.newDeadline,
        deadlineExtendedAt: now,
        deadlineExtendedByUid: req.admin!.uid,
        deadlineExtensionReason: parsed.data.reason,
        deadlineExtensionCount: prevCount + 1,
        updatedAt: now,
      };
      const [updated] = await Promise.all([
        firestorePatchFields('assignments', assignmentId, patch, req.admin!.idToken),
        firestorePatchFields('task_assignments', assignmentId, patch, req.admin!.idToken).catch(() => undefined),
        existing.taskId
          ? firestorePatchFields(
              'tasks',
              String(existing.taskId),
              { deadline: parsed.data.newDeadline, updatedAt: now },
              req.admin!.idToken
            ).catch(() => undefined)
          : Promise.resolve(),
      ]);

      await Promise.all([
        appendAuditLog(req, 'admin', 'DEADLINE_EXTENDED', `assignments/${assignmentId}`, 'success', {
          taskId: String(existing.taskId || ''),
          previousDeadline,
          newDeadline: parsed.data.newDeadline,
          reason: parsed.data.reason,
        }),
        logTaskActivity({
          taskId: String(existing.taskId || ''),
          assignmentId,
          actorUid: req.admin!.uid,
          actorEmail: req.admin!.email,
          actorRole: req.admin!.role === 'super_admin' ? 'super_admin' : 'staff',
          action: 'DEADLINE_EXTENDED',
          summary: `Deadline extended from ${previousDeadline || 'unset'} to ${parsed.data.newDeadline}. Reason: ${parsed.data.reason}`,
          metadata: { previousDeadline, newDeadline: parsed.data.newDeadline, reason: parsed.data.reason },
          idToken: req.admin!.idToken,
        }),
      ]);

      if (existing.workerUid) {
        const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await firestoreSetDoc(
          'notifications',
          notifId,
          {
            notificationId: notifId,
            recipientUid: String(existing.workerUid),
            type: 'assignment_update',
            title: 'Task Deadline Extended',
            message: `Deadline for "${String(existing.taskTitle || existing.taskId)}" has been extended to ${parsed.data.newDeadline.slice(0, 10)}. Reason: ${parsed.data.reason}`,
            read: false,
            createdAt: now,
          },
          req.admin!.idToken
        ).catch(() => undefined);
      }

      res.json({ ok: true, assignment: updated, previousDeadline, newDeadline: parsed.data.newDeadline });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to extend deadline.' });
    }
  }
);

v1Router.post(
  '/admin/assignments/:assignmentId/remind-deadline',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.actions.includes('job.supervise') ||
        admin.departments.includes('bids_assignments') ||
        admin.departments.includes('task_monitoring'))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'Insufficient permissions to send deadline reminders.' });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const assignmentId = String(req.params.assignmentId || '');
    if (!validateSafeId(assignmentId)) {
      res.status(400).json({ error: 'Invalid assignment ID.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('assignments', assignmentId, req.admin!.idToken);
      if (!existing || !existing.workerUid) {
        res.status(404).json({ error: 'Assignment or assignee not found.' });
        return;
      }
      const now = new Date().toISOString();
      const deadlineStr = String(existing.approvedDeadline || existing.deadline || 'upcoming');
      const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        notifId,
        {
          notificationId: notifId,
          recipientUid: String(existing.workerUid),
          type: 'assignment_update',
          title: 'Upcoming Task Deadline Reminder',
          message: `Reminder: Please submit "${String(existing.taskTitle || existing.taskId)}" before ${deadlineStr.slice(0, 10)}.`,
          read: false,
          createdAt: now,
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'admin', 'DEADLINE_REMINDER_SENT', `assignments/${assignmentId}`, 'success', {
        deadline: deadlineStr,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send reminder.' });
    }
  }
);

const disputeResolveSchema = z.object({
  status: z.enum(['under_review', 'resolved_client', 'resolved_worker', 'dismissed']),
  resolutionNote: z.string().min(2).max(1000),
});

v1Router.post(
  '/admin/disputes/:id/resolve',
  requireAdminAuth,
  requirePermission('bids_assignments', 'edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const disputeId = String(req.params.id || '');
    if (!validateSafeId(disputeId)) {
      res.status(400).json({ error: 'Invalid dispute ID.' });
      return;
    }
    const parsed = disputeResolveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid dispute resolution payload.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('disputes', disputeId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Dispute record not found.' });
        return;
      }
      const now = new Date().toISOString();
      const updated = await firestorePatchFields(
        'disputes',
        disputeId,
        {
          status: parsed.data.status,
          resolutionNote: parsed.data.resolutionNote.trim(),
          resolvedBy: req.admin!.uid,
          updatedAt: now,
        },
        req.admin!.idToken
      );
      await appendAuditLog(
        req,
        'admin',
        `DISPUTE_${parsed.data.status.toUpperCase()}`,
        `disputes/${disputeId}`,
        'success',
        { resolutionNote: parsed.data.resolutionNote.trim() }
      );

      const notifyUids = [String(existing.openedByUid || ''), String(existing.againstUid || '')].filter(Boolean);
      for (const targetUid of Array.from(new Set(notifyUids))) {
        const userDoc = await firestoreGetDoc('users', targetUid, req.admin!.idToken).catch(() => null);
        const clientDoc = !userDoc
          ? await firestoreGetDoc('clients', targetUid, req.admin!.idToken).catch(() => null)
          : null;
        const email = typeof userDoc?.email === 'string' ? userDoc.email : typeof clientDoc?.email === 'string' ? clientDoc.email : '';
        const name = String(userDoc?.fullName || clientDoc?.name || 'Member');
        if (email) {
          void triggerAutomaticWorkflowEmail({
            toEmail: email,
            recipientName: name,
            recipientUid: targetUid,
            recipientType: userDoc ? 'worker' : 'client',
            department: 'bids_assignments',
            eventType: 'dispute_update',
            subject: `SWAS TASKS – Dispute Update (${parsed.data.status.replace('_', ' ')}): ${String(existing.taskTitle || existing.assignmentId)}`,
            title: 'Dispute Arbitration Update',
            greeting: `Hello ${name},`,
            bodyText: `Dispute ${disputeId} has been updated to '${parsed.data.status.replace('_', ' ')}'. Arbitration note: ${parsed.data.resolutionNote.trim()}`,
            sourceRecord: `disputes/${disputeId}`,
            idempotencyKey: `dispute_${disputeId}_${parsed.data.status}_${targetUid}_${now.slice(0, 16)}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
        }
      }

      res.json({ dispute: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Dispute resolution failed' });
    }
  }
);

v1Router.get(
  '/admin/activity-logs',
  requireAdminAuth,
  requirePermission('activity_logs', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('activity_logs', req.admin!.idToken);
      res.json({ logs: items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list activity logs' });
    }
  }
);

const announcementSchema = z.object({
  title: z.string().min(2).max(200),
  body: z.string().min(2).max(5000),
  audience: z.enum(['all', 'workers', 'clients', 'admins']).default('all'),
  active: z.boolean().default(true),
  sendEmailBroadcast: z.boolean().optional().default(false),
});

v1Router.post(
  '/admin/announcements',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = announcementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid announcement payload.', details: parsed.error.flatten() });
      return;
    }
    const announcementId = `ann_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    try {
      const created = await firestoreSetDoc(
        'announcements',
        announcementId,
        {
          announcementId,
          title: parsed.data.title,
          body: parsed.data.body,
          audience: parsed.data.audience,
          active: parsed.data.active,
          createdBy: req.admin!.uid,
          createdAt: now,
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'admin', 'PUBLISH_ANNOUNCEMENT', `announcements/${announcementId}`, 'success', {
        audience: parsed.data.audience,
        sendEmailBroadcast: parsed.data.sendEmailBroadcast,
      });

      let emailBroadcastCount = 0;
      if (parsed.data.sendEmailBroadcast && parsed.data.active) {
        const recipients: Array<{ email: string; name: string; uid?: string; type: 'user' | 'client' | 'worker' | 'admin' }> = [];
        const seenEmails = new Set<string>();
        if (parsed.data.audience === 'all' || parsed.data.audience === 'workers' || parsed.data.audience === 'clients') {
          const users = await firestoreListCollection('users', req.admin!.idToken, 200).catch(() => []);
          for (const u of users) {
            if (u.status !== 'active' || typeof u.email !== 'string') continue;
            const role = u.accountType === 'client' ? 'client' : 'worker';
            if (parsed.data.audience === 'workers' && role !== 'worker') continue;
            if (parsed.data.audience === 'clients' && role !== 'client') continue;
            const emailLower = u.email.trim().toLowerCase();
            if (!emailLower || seenEmails.has(emailLower)) continue;
            seenEmails.add(emailLower);
            recipients.push({ email: emailLower, name: String(u.fullName || 'Member'), uid: String(u.uid || ''), type: role });
          }
        }
        if (parsed.data.audience === 'all' || parsed.data.audience === 'admins') {
          const admins = await firestoreListCollection('admin_users', req.admin!.idToken, 100).catch(() => []);
          for (const a of admins) {
            if (a.status !== 'active' || typeof a.email !== 'string') continue;
            const emailLower = a.email.trim().toLowerCase();
            if (!emailLower || seenEmails.has(emailLower)) continue;
            seenEmails.add(emailLower);
            recipients.push({ email: emailLower, name: String(a.displayName || 'Administrator'), uid: String(a.uid || ''), type: 'admin' });
          }
        }
        for (const r of recipients.slice(0, 100)) {
          emailBroadcastCount += 1;
          void triggerAutomaticWorkflowEmail({
            toEmail: r.email,
            recipientName: r.name,
            recipientUid: r.uid,
            recipientType: r.type,
            department: 'platform_settings',
            eventType: 'platform_announcement',
            subject: `SWAS TASKS – ${parsed.data.title}`,
            title: parsed.data.title,
            greeting: `Hello ${r.name},`,
            bodyText: parsed.data.body,
            ctaLabel: 'Open Platform Portal',
            ctaUrl: OFFICIAL_PLATFORM_URL,
            vars: {
              DISPLAY_NAME: r.name,
              EMAIL: r.email,
              LINK: OFFICIAL_PLATFORM_URL,
            },
            sourceRecord: `announcements/${announcementId}`,
            idempotencyKey: `ann_mail_${announcementId}_${r.email}`,
            triggeredByUid: req.admin!.uid,
            triggeredByEmail: req.admin!.email,
            idToken: req.admin!.idToken,
            gmailAccessToken: extractGmailAccessToken(req),
          }).catch(() => undefined);
        }
      }

      res.status(201).json({ announcement: created, emailBroadcastCount });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create announcement' });
    }
  }
);

// Cryptographic API Key Management
const createApiKeySchema = z.object({
  name: z.string().min(2).max(100),
  scopes: z.array(z.string().min(1).max(64)).min(1).max(20),
  rateLimitPerMin: z.number().int().min(1).max(100000).default(120),
  expiresAt: z.string().max(64).optional(),
});

v1Router.post(
  '/admin/api-keys/generate',
  requireAdminAuth,
  requirePermission('api_management', 'create'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = createApiKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid API key payload.', details: parsed.error.flatten() });
      return;
    }
    const keyId = `key_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const rawSecret = `swas_live_${crypto.randomBytes(24).toString('hex')}`;
    const prefix = rawSecret.slice(0, 16);
    const keyHash = hashApiKey(rawSecret);
    const now = new Date().toISOString();

    try {
      const record = await firestoreSetDoc(
        'api_keys',
        keyId,
        {
          keyId,
          name: parsed.data.name,
          prefix,
          keyHash,
          scopes: parsed.data.scopes,
          status: 'active',
          rateLimitPerMin: parsed.data.rateLimitPerMin,
          expiresAt: parsed.data.expiresAt || '',
          createdBy: req.admin!.uid,
          createdAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'api', 'GENERATE_API_KEY', `api_keys/${keyId}`, 'success', {
        name: parsed.data.name,
        scopes: parsed.data.scopes,
      });
      res.status(201).json({
        apiKey: record,
        plaintextSecretOnce: rawSecret,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate API key' });
    }
  }
);

v1Router.post(
  '/admin/api-keys/:id/rotate',
  requireAdminAuth,
  requirePermission('api_management', 'edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const keyId = String(req.params.id || '');
    if (!validateSafeId(keyId)) {
      res.status(400).json({ error: 'Invalid API key ID.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('api_keys', keyId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'API key not found.' });
        return;
      }
      const rawSecret = `swas_live_${crypto.randomBytes(24).toString('hex')}`;
      const prefix = rawSecret.slice(0, 16);
      const keyHash = hashApiKey(rawSecret);
      const updated = await firestorePatchFields(
        'api_keys',
        keyId,
        {
          prefix,
          keyHash,
          status: 'active',
          updatedAt: new Date().toISOString(),
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'api', 'ROTATE_API_KEY', `api_keys/${keyId}`, 'success');
      res.json({ apiKey: updated, plaintextSecretOnce: rawSecret });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to rotate key' });
    }
  }
);

v1Router.post(
  '/admin/api-keys/:id/revoke',
  requireAdminAuth,
  requirePermission('api_management', 'revoke'),
  async (req: AuthenticatedRequest, res: Response) => {
    const keyId = String(req.params.id || '');
    if (!validateSafeId(keyId)) {
      res.status(400).json({ error: 'Invalid API key ID.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('api_keys', keyId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'API key not found.' });
        return;
      }
      const updated = await firestorePatchFields(
        'api_keys',
        keyId,
        {
          status: 'revoked',
          updatedAt: new Date().toISOString(),
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'security', 'REVOKE_API_KEY', `api_keys/${keyId}`, 'success');
      res.json({ apiKey: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to revoke key' });
    }
  }
);

// --- Central Email Service & Notification Endpoints (sswastasksorg@gmail.com) ---
const emailAttachmentSchema = z.object({
  name: z.string().min(1).max(120),
  contentType: z.string().min(3).max(120),
  sizeBytes: z.number().int().min(1).max(serverConfig.maxEmailAttachmentBytes),
  storagePath: z.string().max(400).optional(),
  downloadUrl: z.string().url().max(1000),
});

const TEMPLATE_CATEGORIES = [
  'General Announcements',
  'Account Updates',
  'Welcome Emails',
  'Payment Notifications',
  'Important Notices',
  'Task Notifications',
  'Warnings',
  'Support Responses',
  'Policy Updates',
  'Custom Templates',
] as const;

v1Router.get(
  '/admin/email/status',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    if (
      admin.role !== 'SUPER_ADMIN' &&
      !hasEmailPermission(admin, 'email.view') &&
      !hasEmailPermission(admin, 'email.manage_settings') &&
      !admin.departments.includes('platform_settings') &&
      !admin.departments.includes('user_management')
    ) {
      res.status(403).json({ error: 'Insufficient permissions to inspect email configuration.' });
      return;
    }

    try {
      const gmailToken = extractGmailAccessToken(req);
      const [senderIdentity, baseVerification, gmailAuth, mailAccounts, mailSettings] = await Promise.all([
        resolveEffectiveSenderIdentity(admin.idToken),
        checkEmailDomainAuthentication(serverConfig.officialPlatformEmail),
        gmailToken ? inspectGmailOAuthToken(gmailToken) : Promise.resolve(undefined),
        firestoreListCollection('mail_accounts', admin.idToken, 50).catch(() => []),
        loadMailSettings(admin.idToken).catch(() => null),
      ]);
      const baseMessaging = getMessagingStatus();
      const gmailOAuthActive = Boolean(
        gmailAuth &&
          gmailAuth.authorized &&
          gmailAuth.hasGmailSendScope &&
          gmailAuth.connectedEmail
      );
      const activeOAuthEmail = gmailAuth?.connectedEmail || senderIdentity.officialEmail;
      const messaging = gmailOAuthActive
        ? {
            ...baseMessaging,
            emailConfigured: true,
            emailProvider: `Gmail OAuth API (${activeOAuthEmail})`,
            emailProviderType: 'gmail_oauth' as const,
            emailStatusLabel: 'Connected',
          }
        : baseMessaging;
      const verification = gmailOAuthActive
        ? {
            ...baseVerification,
            providerConnected: true,
            providerType: 'gmail_oauth',
            providerName: `Gmail OAuth API (${activeOAuthEmail})`,
          }
        : baseVerification;

      res.json({
        messaging,
        senderIdentity,
        verification,
        mailAccounts,
        mailSettings,
        ...(gmailAuth ? { gmailAuth } : {}),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect email status',
      });
    }
  }
);

v1Router.post(
  '/admin/email/gmail-auth-check',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    if (
      admin.role !== 'SUPER_ADMIN' &&
      !hasEmailPermission(admin, 'email.view') &&
      !hasEmailPermission(admin, 'email.manage_settings') &&
      !admin.departments.includes('platform_settings') &&
      !admin.departments.includes('user_management')
    ) {
      res.status(403).json({ error: 'Insufficient permissions to verify Gmail authorization.' });
      return;
    }

    try {
      const result = await inspectGmailOAuthToken(extractGmailAccessToken(req));
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to verify Gmail authorization',
      });
    }
  }
);

v1Router.get(
  '/admin/email/recipients',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const token = admin.idToken;
    const isSuper = admin.role === 'SUPER_ADMIN';
    const hasDept = (dept: string) => isSuper || admin.departments.includes(dept);

    try {
      const [users, clients, admins, tasks, withdrawals] = await Promise.all([
        hasDept('user_management') || hasDept('bids_assignments') || hasDept('finance_control')
          ? firestoreListCollection('users', token).catch(() => [])
          : Promise.resolve([]),
        hasDept('client_management') || hasDept('task_monitoring') || hasDept('bids_assignments') || hasDept('finance_control')
          ? firestoreListCollection('clients', token).catch(() => [])
          : Promise.resolve([]),
        isSuper || (hasDept('user_management') && admin.actions.includes('manage')) || hasDept('finance_control')
          ? firestoreListCollection('admin_users', token).catch(() => [])
          : Promise.resolve([]),
        hasDept('task_monitoring') ? firestoreListCollection('tasks', token).catch(() => []) : Promise.resolve([]),
        hasDept('finance_control') ? firestoreListCollection('withdrawals', token).catch(() => []) : Promise.resolve([]),
      ]);

      const map = new Map<string, Record<string, unknown>>();

      for (const u of users) {
        const email = String(u.email || '').trim().toLowerCase();
        if (!email) continue;
        const accountType = String(u.accountType || 'worker');
        const recipientType = accountType === 'client' ? 'client' : accountType === 'worker' || accountType === 'hybrid' ? 'worker' : 'user';
        map.set(`user_${email}`, {
          id: `user_${String(u.uid || u.id || email)}`,
          uid: String(u.uid || u.id || ''),
          name: String(u.fullName || email),
          email,
          phone: typeof u.phone === 'string' ? u.phone : '',
          recipientType,
          role: accountType,
          department: 'user_management',
          isFinanceLinked: false,
          status: String(u.status || 'active'),
          accountStatus: String(u.status || 'active'),
          registrationDate: String(u.createdAt || ''),
          contextLabel: `${accountType} · ${String(u.verificationStatus || 'unverified')}`,
          sourceRecord: `users/${String(u.uid || u.id || '')}`,
        });
      }

      for (const c of clients) {
        const email = String(c.email || '').trim().toLowerCase();
        if (!email) continue;
        const taskCount = tasks.filter((t) => t.clientId === (c.clientId || c.id)).length;
        map.set(`client_${email}`, {
          id: `client_${String(c.clientId || c.id || email)}`,
          uid: String(c.ownerUid || c.clientId || c.id || ''),
          name: String(c.name || email),
          email,
          companyName: typeof c.companyName === 'string' ? c.companyName : '',
          recipientType: 'client',
          role: 'client',
          department: 'client_management',
          isFinanceLinked: false,
          status: String(c.status || 'active'),
          accountStatus: String(c.status || 'active'),
          registrationDate: String(c.createdAt || ''),
          contextLabel: `${String(c.accountTier || 'individual')} client${taskCount > 0 ? ` · ${taskCount} tasks` : ''}`,
          sourceRecord: `clients/${String(c.clientId || c.id || '')}`,
        });
      }

      for (const a of admins) {
        const email = String(a.email || '').trim().toLowerCase();
        if (!email) continue;
        const depts = Array.isArray(a.departments) ? a.departments.map(String) : [];
        const primaryDept = String(a.primaryDepartment || depts[0] || 'platform_settings');
        const isFinanceStaff = primaryDept === 'finance_control' || depts.includes('finance_control');
        map.set(`admin_${email}`, {
          id: `admin_${String(a.uid || a.id || email)}`,
          uid: String(a.uid || a.id || ''),
          name: String(a.displayName || email),
          email,
          phone: typeof a.phone === 'string' ? a.phone : '',
          recipientType: 'admin',
          role: String(a.role || 'STAFF'),
          department: primaryDept,
          isFinanceLinked: isFinanceStaff,
          status: String(a.status || 'active'),
          accountStatus: String(a.status || 'active'),
          registrationDate: String(a.createdAt || ''),
          contextLabel: `${String(a.role || 'Staff')}${isFinanceStaff ? ' · Finance Control' : ''}`,
          sourceRecord: `admin_users/${String(a.uid || a.id || '')}`,
        });
      }

      for (const w of withdrawals) {
        const uid = String(w.workerUid || '');
        const existingUser = Array.from(map.values()).find((r) => r.uid === uid);
        if (existingUser) {
          existingUser.isFinanceLinked = true;
          existingUser.contextLabel = `${String(existingUser.contextLabel)} · Withdrawal KES ${Number(w.amountKes || 0).toLocaleString()}`;
        }
      }

      res.json({ recipients: Array.from(map.values()) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build recipient directory' });
    }
  }
);

v1Router.get(
  '/admin/email/history',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    try {
      await syncBufferedWebhookEvents(admin.idToken).catch(() => 0);
      const canSeeAll =
        admin.role === 'SUPER_ADMIN' ||
        admin.departments.includes('platform_settings') ||
        admin.departments.includes('activity_logs');
      const requestedDept = typeof req.query.department === 'string' ? req.query.department : undefined;
      const scopeDept = canSeeAll
        ? requestedDept && requestedDept !== 'all'
          ? requestedDept
          : 'all'
        : resolveScopedDepartment(admin, requestedDept);

      const logs =
        scopeDept === 'all'
          ? await firestoreListCollection('email_logs', admin.idToken, 500)
          : await firestoreQueryByField('email_logs', 'department', 'EQUAL', scopeDept, admin.idToken, 300);

      logs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ logs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load email history' });
    }
  }
);

v1Router.get(
  '/admin/email/reports',
  requireAdminAuth,
  requireEmailPermission('email.view_reports', 'email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    try {
      await syncBufferedWebhookEvents(admin.idToken).catch(() => 0);
      const canSeeAll =
        admin.role === 'SUPER_ADMIN' ||
        admin.departments.includes('platform_settings') ||
        admin.departments.includes('activity_logs');
      const scopeDept = canSeeAll ? 'all' : resolveScopedDepartment(admin);

      const [logs, campaigns, templates] = await Promise.all([
        scopeDept === 'all'
          ? firestoreListCollection('email_logs', admin.idToken, 500).catch(() => [])
          : firestoreQueryByField('email_logs', 'department', 'EQUAL', scopeDept, admin.idToken, 300).catch(() => []),
        scopeDept === 'all'
          ? firestoreListCollection('email_campaigns', admin.idToken, 200).catch(() => [])
          : firestoreQueryByField('email_campaigns', 'department', 'EQUAL', scopeDept, admin.idToken, 200).catch(() => []),
        scopeDept === 'all'
          ? firestoreListCollection('email_templates', admin.idToken, 200).catch(() => [])
          : firestoreQueryByField('email_templates', 'department', 'IN', ['all', scopeDept], admin.idToken, 200).catch(() => []),
      ]);

      const totalAttempted = logs.length;
      const sentOrAccepted = logs.filter((l) => l.status === 'sent' || l.status === 'accepted').length;
      const confirmedDelivered = logs.filter((l) => l.status === 'delivered').length;
      const failedCount = logs.filter((l) => l.status === 'failed' || l.status === 'rejected').length;
      const notConfiguredCount = logs.filter((l) => l.status === 'not_configured').length;
      const bouncedCount = logs.filter((l) => l.status === 'bounced').length;
      const scheduledCount = logs.filter((l) => l.status === 'scheduled').length;
      const cancelledCount = logs.filter((l) => l.status === 'cancelled').length;

      const denominator = sentOrAccepted + confirmedDelivered + failedCount + bouncedCount;
      const deliverySuccessRate =
        denominator > 0 ? Number((((sentOrAccepted + confirmedDelivered) / denominator) * 100).toFixed(1)) : 0;
      const bounceRate =
        denominator > 0 ? Number(((bouncedCount / denominator) * 100).toFixed(1)) : 0;

      const dailyMap = new Map<string, { date: string; sent: number; failed: number; scheduled: number }>();
      for (const l of logs) {
        const day = String(l.createdAt || '').slice(0, 10) || 'unknown';
        const cur = dailyMap.get(day) || { date: day, sent: 0, failed: 0, scheduled: 0 };
        if (l.status === 'sent' || l.status === 'accepted' || l.status === 'delivered') cur.sent += 1;
        else if (l.status === 'scheduled') cur.scheduled += 1;
        else if (l.status === 'failed' || l.status === 'bounced' || l.status === 'not_configured') cur.failed += 1;
        dailyMap.set(day, cur);
      }

      res.json({
        metrics: {
          totalAttempted,
          sentOrAccepted,
          confirmedDelivered,
          failedCount,
          notConfiguredCount,
          bouncedCount,
          scheduledCount,
          cancelledCount,
          deliverySuccessRate,
          bounceRate,
          campaignCount: campaigns.length,
          templateCount: templates.length,
        },
        volumeByDay: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
        recentCampaigns: campaigns.slice(0, 10),
        templateUsage: templates
          .map((t) => ({
            templateId: t.templateId,
            name: t.name,
            category: t.category,
            usageCount: Number(t.usageCount || 0),
          }))
          .sort((a, b) => b.usageCount - a.usageCount)
          .slice(0, 10),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to compute email reports' });
    }
  }
);

const testEmailSchema = z.object({
  recipientEmail: z.string().email().max(254),
  subject: z.string().min(2).max(200).optional(),
  message: z.string().min(2).max(2000).optional(),
  fromAccountEmail: z.string().email().max(254).optional(),
});

v1Router.post(
  '/admin/email/test',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (
      admin.role !== 'SUPER_ADMIN' &&
      !hasEmailPermission(admin, 'email.manage_settings') &&
      !hasEmailPermission(admin, 'email.send') &&
      !admin.departments.includes('platform_settings')
    ) {
      res.status(403).json({ error: 'Insufficient permissions to send test emails.' });
      return;
    }

    const parsed = testEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid recipient email is required.', details: parsed.error.flatten() });
      return;
    }

    const recipient = parsed.data.recipientEmail.trim().toLowerCase();
    const subject =
      parsed.data.subject?.trim() || 'SWAS TASKS – Official Email Configuration Verification Test';
    const bodyText =
      parsed.data.message?.trim() ||
      `This test message confirms official email delivery from SWAS TASKS (${parsed.data.fromAccountEmail || 'sswastasksorg@gmail.com'}) triggered by ${admin.email} on ${new Date().toUTCString()}.`;

    const fromAccountEmail = parsed.data.fromAccountEmail?.trim().toLowerCase();
    const senderAccountId = fromAccountEmail ? buildMailAccountId(fromAccountEmail) : undefined;

    const { delivery, emailLog } = await sendPlatformEmail({
      toEmail: recipient,
      recipientType: 'admin',
      subject,
      title: 'Email Configuration Test',
      greeting: 'Hello,',
      bodyText,
      scope: 'control_centre',
      department: resolveScopedDepartment(admin),
      kind: 'manual',
      eventType: 'admin_communication',
      triggeredByUid: admin.uid,
      triggeredByEmail: admin.email,
      idToken: admin.idToken,
      gmailAccessToken: extractGmailAccessToken(req),
      fromAccountEmail,
      senderAccountId,
      persistLog: true,
      skipDuplicateGuard: true,
    });

    await appendAuditLog(
      req,
      'system',
      'SEND_TEST_EMAIL',
      emailLog ? `email_logs/${emailLog.emailLogId}` : `email/${recipient}`,
      delivery.sent ? 'success' : 'failed',
      {
        recipientEmail: recipient,
        status: delivery.status,
        provider: delivery.provider,
        detail: delivery.detail,
      }
    );

    res.json({ delivery, emailLog });
  }
);

const recipientEntrySchema = z.object({
  email: z.string().email().max(254),
  name: z.string().max(140).optional(),
  uid: z.string().max(128).optional(),
  recipientType: z.enum(['user', 'worker', 'client', 'admin', 'custom']).optional(),
  vars: z.record(z.string(), z.string()).optional(),
});

const adminDispatchEmailSchema = z.object({
  recipientEmail: z.string().email().max(254).optional(),
  recipientName: z.string().max(140).optional(),
  recipientUid: z.string().max(128).optional(),
  recipientType: z.enum(['user', 'worker', 'client', 'admin', 'custom']).optional(),
  recipients: z.array(recipientEntrySchema).max(200).optional(),
  ccEmails: z.array(z.string().email().max(254)).max(20).optional(),
  bccEmails: z.array(z.string().email().max(254)).max(50).optional(),
  scope: z.enum(['public_website', 'control_centre']).default('control_centre'),
  department: z.string().max(64).optional(),
  eventType: z.string().min(2).max(64).default('admin_communication'),
  subject: z.string().min(1).max(240),
  title: z.string().max(160).optional(),
  greeting: z.string().max(120).optional(),
  bodyText: z.string().max(16000).optional(),
  bodyHtml: z.string().max(32000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z
    .string()
    .url()
    .max(500)
    .refine((val) => /^https?:\/\//i.test(val), 'CTA URL must start with http:// or https://')
    .optional(),
  attachments: z.array(emailAttachmentSchema).max(5).optional(),
  includeSignature: z.boolean().optional(),
  contentMode: z.enum(['html', 'plain']).optional().default('html'),
  templateId: z.string().max(128).optional(),
  sourceRecord: z.string().max(200).optional(),
  fromAccountEmail: z.string().email().max(254).optional(),
  senderDisplayName: z.string().max(120).optional(),
  personalizationVars: z.record(z.string(), z.string()).optional(),
});

v1Router.post(
  '/admin/email/dispatch',
  requireAdminAuth,
  requireEmailPermission('email.compose', 'email.send'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    if (!hasEmailPermission(admin, 'email.send')) {
      res.status(403).json({ error: 'Insufficient permissions: requires email.send.' });
      return;
    }

    const parsed = adminDispatchEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email dispatch payload.', details: parsed.error.flatten() });
      return;
    }

    const targets =
      parsed.data.recipients && parsed.data.recipients.length > 0
        ? parsed.data.recipients
        : parsed.data.recipientEmail
        ? [
            {
              email: parsed.data.recipientEmail,
              name: parsed.data.recipientName || '',
              uid: parsed.data.recipientUid,
              recipientType: parsed.data.recipientType || 'custom',
              vars: parsed.data.personalizationVars || {},
            },
          ]
        : [];

    if (targets.length === 0) {
      res.status(400).json({ error: 'At least one recipient email is required.' });
      return;
    }
    if (targets.length > 1 && !hasEmailPermission(admin, 'email.send_bulk')) {
      res.status(403).json({ error: 'Sending to multiple recipients requires email.send_bulk permission.' });
      return;
    }

    const dept = resolveScopedDepartment(admin, parsed.data.department);
    const rawHtml = parsed.data.bodyHtml ? sanitizeEmailHtml(parsed.data.bodyHtml) : '';
    const rawText = parsed.data.bodyText?.trim() || extractPlainText(rawHtml);

    if (!rawHtml && !rawText) {
      res.status(400).json({ error: 'Email body content cannot be empty.' });
      return;
    }

    const gmailAccessToken = extractGmailAccessToken(req);
    const results: Array<{
      email: string;
      status: string;
      detail: string;
      error?: string;
      emailLogId?: string;
      delivery: { sent: boolean; status: string; provider: string; detail: string; error?: string };
      emailLog: { emailLogId?: string } | null;
    }> = [];

    for (const target of targets) {
      const vars = {
        client_name: target.name || target.email,
        first_name: (target.name || target.email).split(' ')[0] || target.email,
        last_name: (target.name || '').split(' ').slice(1).join(' '),
        email: target.email,
        department: dept,
        support_email: 'sswastasksorg@gmail.com',
        current_date: new Date().toLocaleDateString('en-US', { dateStyle: 'medium' }),
        ...(parsed.data.personalizationVars || {}),
        ...(target.vars || {}),
      };
      const subj = renderPersonalizedVars(parsed.data.subject.trim(), vars, false);
      const pHtml = rawHtml ? renderPersonalizedVars(rawHtml, vars, true) : undefined;
      const pText = renderPersonalizedVars(rawText, vars, false);

      const out = await sendPlatformEmail({
        toEmail: target.email.trim().toLowerCase(),
        recipientName: target.name || undefined,
        recipientUid: target.uid,
        recipientType: target.recipientType || 'custom',
        ccEmails: parsed.data.ccEmails,
        bccEmails: parsed.data.bccEmails,
        subject: subj,
        title: parsed.data.title?.trim() || subj,
        greeting: parsed.data.greeting?.trim(),
        bodyText: pText,
        bodyHtml: pHtml,
        ctaLabel: parsed.data.ctaLabel?.trim(),
        ctaUrl: parsed.data.ctaUrl?.trim(),
        attachments: parsed.data.attachments as EmailAttachmentInput[] | undefined,
        includeSignature: parsed.data.includeSignature,
        contentMode: parsed.data.contentMode,
        scope: parsed.data.scope,
        department: dept,
        kind: targets.length > 1 ? 'bulk' : 'manual',
        eventType: parsed.data.eventType,
        sourceRecord: parsed.data.sourceRecord,
        triggeredByUid: admin.uid,
        triggeredByEmail: admin.email,
        idToken: admin.idToken,
        gmailAccessToken,
        ...(parsed.data.fromAccountEmail
          ? {
              fromAccountEmail: parsed.data.fromAccountEmail.trim().toLowerCase(),
              senderAccountId: buildMailAccountId(parsed.data.fromAccountEmail.trim().toLowerCase()),
            }
          : {}),
        ...(parsed.data.senderDisplayName ? { senderDisplayName: parsed.data.senderDisplayName.trim() } : {}),
        persistLog: true,
      });

      results.push({
        email: target.email.trim().toLowerCase(),
        status: out.delivery.status,
        detail: out.delivery.detail,
        error: out.delivery.error,
        emailLogId: out.emailLog?.emailLogId,
        delivery: out.delivery,
        emailLog: out.emailLog,
      });
    }

    if (parsed.data.templateId && validateSafeId(parsed.data.templateId)) {
      const tpl = await firestoreGetDoc('email_templates', parsed.data.templateId, admin.idToken).catch(() => null);
      if (tpl) {
        await firestorePatchFields(
          'email_templates',
          parsed.data.templateId,
          { usageCount: Number(tpl.usageCount || 0) + 1, updatedAt: new Date().toISOString() },
          admin.idToken
        ).catch(() => undefined);
      }
    }

    const first = results[0];
    const sentCount = results.filter((r) => r.delivery.sent).length;
    const failedResults = results.filter((r) => !r.delivery.sent);
    const failedCount = failedResults.length;

    const aggregatedDelivery =
      results.length === 1
        ? first.delivery
        : failedCount === 0
        ? {
            ...first.delivery,
            sent: true,
            detail: `Dispatched ${sentCount}/${results.length} email(s) successfully via ${first.delivery.provider}.`,
          }
        : {
            ...first.delivery,
            sent: false,
            status: failedResults[0].delivery.status,
            detail: `${sentCount} sent, ${failedCount} failed. ${failedResults
              .slice(0, 3)
              .map((f) => `${f.email}: ${f.error || f.detail}`)
              .join(' | ')}`,
            error: `${sentCount} sent, ${failedCount} failed. ${failedResults
              .slice(0, 3)
              .map((f) => `${f.email}: ${f.error || f.detail}`)
              .join(' | ')}`,
          };

    await appendAuditLog(
      req,
      'admin',
      'DISPATCH_PLATFORM_EMAIL',
      first.emailLog?.emailLogId ? `email_logs/${first.emailLog.emailLogId}` : `email/${targets[0].email}`,
      failedCount === 0 ? 'success' : 'failed',
      {
        recipientCount: targets.length,
        sentCount,
        failedCount,
        department: dept,
        eventType: parsed.data.eventType,
        status: aggregatedDelivery.status,
      }
    );

    res.json({
      delivery: aggregatedDelivery,
      emailLog: first.emailLog,
      sentCount,
      failedCount,
      results,
    });
  }
);

const bulkCampaignSchema = z.object({
  name: z.string().min(2).max(160),
  department: z.string().max(64).optional(),
  audienceFilter: z.string().max(120).default('Selected Recipients'),
  recipients: z.array(recipientEntrySchema).min(1).max(1000),
  subject: z.string().min(2).max(240),
  bodyHtml: z.string().min(1).max(32000),
  bodyText: z.string().max(16000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z.string().url().max(500).optional(),
  attachments: z.array(emailAttachmentSchema).max(5).optional(),
  includeSignature: z.boolean().optional(),
  templateId: z.string().max(128).optional(),
  scheduledFor: z.string().max(64).optional(),
  fromAccountEmail: z.string().email().max(254).optional(),
  senderDisplayName: z.string().max(120).optional(),
});

v1Router.get(
  '/admin/email/campaigns',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    try {
      const canSeeAll = admin.role === 'SUPER_ADMIN' || admin.departments.includes('platform_settings');
      const scopeDept = resolveScopedDepartment(admin);
      const campaigns = canSeeAll
        ? await firestoreListCollection('email_campaigns', admin.idToken, 200)
        : await firestoreQueryByField('email_campaigns', 'department', 'EQUAL', scopeDept, admin.idToken, 200);
      campaigns.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ campaigns });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list campaigns' });
    }
  }
);

v1Router.post(
  '/admin/email/send-bulk',
  requireAdminAuth,
  requireEmailPermission('email.send_bulk'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const parsed = bulkCampaignSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid bulk campaign payload.', details: parsed.error.flatten() });
      return;
    }

    const campaignId = `cmp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const dept = resolveScopedDepartment(admin, parsed.data.department);

    try {
      const result = await runBulkCampaign({
        campaignId,
        name: parsed.data.name.trim(),
        department: dept,
        audienceFilter: parsed.data.audienceFilter,
        recipients: parsed.data.recipients.map((r) => ({
          email: r.email.trim().toLowerCase(),
          name: r.name || r.email,
          uid: r.uid,
          recipientType: r.recipientType || 'custom',
          vars: r.vars,
        })),
        subject: parsed.data.subject.trim(),
        bodyHtml: parsed.data.bodyHtml,
        bodyText: parsed.data.bodyText,
        ctaLabel: parsed.data.ctaLabel,
        ctaUrl: parsed.data.ctaUrl,
        attachments: parsed.data.attachments as EmailAttachmentInput[] | undefined,
        includeSignature: parsed.data.includeSignature,
        templateId: parsed.data.templateId,
        scheduledFor: parsed.data.scheduledFor,
        gmailAccessToken: extractGmailAccessToken(req),
        ...(parsed.data.fromAccountEmail
          ? {
              fromAccountEmail: parsed.data.fromAccountEmail.trim().toLowerCase(),
              senderAccountId: buildMailAccountId(parsed.data.fromAccountEmail.trim().toLowerCase()),
            }
          : {}),
        ...(parsed.data.senderDisplayName ? { senderDisplayName: parsed.data.senderDisplayName.trim() } : {}),
        admin: { uid: admin.uid, email: admin.email, idToken: admin.idToken },
      });

      await appendAuditLog(req, 'admin', 'SEND_BULK_EMAIL_CAMPAIGN', `email_campaigns/${campaignId}`, 'success', {
        recipientCount: parsed.data.recipients.length,
        sentCount: result.sentCount,
        failedCount: result.failedCount,
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk campaign execution failed' });
    }
  }
);

v1Router.post(
  '/admin/email/campaigns/:id/retry',
  requireAdminAuth,
  requireEmailPermission('email.retry_failed'),
  async (req: AuthenticatedRequest, res: Response) => {
    const campaignId = String(req.params.id || '');
    if (!validateSafeId(campaignId)) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    try {
      const outcome = await retryCampaignFailedEmails({
        campaignId,
        gmailAccessToken: extractGmailAccessToken(req),
        admin: { uid: req.admin!.uid, email: req.admin!.email, idToken: req.admin!.idToken },
      });
      await appendAuditLog(req, 'system', 'RETRY_BULK_CAMPAIGN', `email_campaigns/${campaignId}`, 'success', outcome);
      res.json(outcome);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Campaign retry failed' });
    }
  }
);

v1Router.post(
  '/admin/email/campaigns/:id/cancel',
  requireAdminAuth,
  requireEmailPermission('email.schedule'),
  async (req: AuthenticatedRequest, res: Response) => {
    const campaignId = String(req.params.id || '');
    if (!validateSafeId(campaignId)) {
      res.status(400).json({ error: 'Invalid campaign ID.' });
      return;
    }
    try {
      const now = new Date().toISOString();
      const updated = await firestorePatchFields(
        'email_campaigns',
        campaignId,
        { status: 'cancelled', updatedAt: now },
        req.admin!.idToken
      );
      const campaignLogs = await firestoreQueryByField(
        'email_logs',
        'campaignId',
        'EQUAL',
        campaignId,
        req.admin!.idToken,
        500
      );
      for (const log of campaignLogs) {
        if (log.status === 'scheduled') {
          await firestorePatchFields(
            'email_logs',
            String(log.emailLogId || log.id),
            { status: 'cancelled', updatedAt: now },
            req.admin!.idToken
          );
        }
      }
      await appendAuditLog(req, 'admin', 'CANCEL_EMAIL_CAMPAIGN', `email_campaigns/${campaignId}`, 'success');
      res.json({ campaign: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Campaign cancellation failed' });
    }
  }
);

const scheduleEmailSchema = z.object({
  recipients: z.array(recipientEntrySchema).min(1).max(200),
  ccEmails: z.array(z.string().email().max(254)).max(20).optional(),
  bccEmails: z.array(z.string().email().max(254)).max(50).optional(),
  subject: z.string().min(1).max(240),
  bodyHtml: z.string().max(32000).optional(),
  bodyText: z.string().max(16000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z.string().url().max(500).optional(),
  attachments: z.array(emailAttachmentSchema).max(5).optional(),
  scheduledFor: z.string().min(10).max(64),
  department: z.string().max(64).optional(),
  eventType: z.string().max(64).default('scheduled_email'),
  sourceRecord: z.string().max(200).optional(),
});

v1Router.post(
  '/admin/email/schedule',
  requireAdminAuth,
  requireEmailPermission('email.schedule'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const parsed = scheduleEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid schedule payload.', details: parsed.error.flatten() });
      return;
    }

    const scheduledMs = new Date(parsed.data.scheduledFor).getTime();
    if (!Number.isFinite(scheduledMs)) {
      res.status(400).json({ error: 'Invalid scheduledFor date-time.' });
      return;
    }

    const dept = resolveScopedDepartment(admin, parsed.data.department);
    const batchId = parsed.data.recipients.length > 1 ? `batch_${Date.now()}` : undefined;
    const rawHtml = parsed.data.bodyHtml ? sanitizeEmailHtml(parsed.data.bodyHtml) : '';
    const rawText = parsed.data.bodyText?.trim() || extractPlainText(rawHtml);

    try {
      const scheduledLogs = [];
      for (const r of parsed.data.recipients) {
        const vars = {
          client_name: r.name || r.email,
          first_name: (r.name || r.email).split(' ')[0] || r.email,
          last_name: (r.name || '').split(' ').slice(1).join(' '),
          email: r.email,
          department: dept,
          support_email: 'sswastasksorg@gmail.com',
          current_date: new Date().toLocaleDateString('en-US', { dateStyle: 'medium' }),
          ...(r.vars || {}),
        };
        const log = await schedulePlatformEmail({
          toEmail: r.email,
          recipientName: r.name,
          recipientUid: r.uid,
          recipientType: r.recipientType || 'custom',
          ccEmails: parsed.data.ccEmails,
          bccEmails: parsed.data.bccEmails,
          subject: renderPersonalizedVars(parsed.data.subject, vars, false),
          bodyText: renderPersonalizedVars(rawText, vars, false),
          bodyHtml: rawHtml ? renderPersonalizedVars(rawHtml, vars, true) : undefined,
          ctaLabel: parsed.data.ctaLabel,
          ctaUrl: parsed.data.ctaUrl,
          attachments: parsed.data.attachments as EmailAttachmentInput[] | undefined,
          scheduledFor: new Date(scheduledMs).toISOString(),
          department: dept,
          eventType: parsed.data.eventType,
          batchId,
          sourceRecord: parsed.data.sourceRecord,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
        });
        scheduledLogs.push(log);
      }

      await appendAuditLog(req, 'admin', 'SCHEDULE_PLATFORM_EMAIL', `email_logs/${scheduledLogs[0]?.emailLogId}`, 'success', {
        recipientCount: scheduledLogs.length,
        scheduledFor: parsed.data.scheduledFor,
        department: dept,
      });

      res.status(201).json({
        scheduled: scheduledLogs,
        scheduledCount: scheduledLogs.length,
        logs: scheduledLogs,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to schedule email' });
    }
  }
);

v1Router.post(
  '/admin/email/scheduled/:id/cancel',
  requireAdminAuth,
  requireEmailPermission('email.schedule'),
  async (req: AuthenticatedRequest, res: Response) => {
    const emailLogId = String(req.params.id || '');
    if (!validateSafeId(emailLogId)) {
      res.status(400).json({ error: 'Invalid scheduled email ID.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('email_logs', emailLogId, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Scheduled email not found.' });
        return;
      }
      if (existing.status !== 'scheduled') {
        res.status(409).json({ error: `Cannot cancel email with status '${String(existing.status)}'.` });
        return;
      }
      const updated = await firestorePatchFields(
        'email_logs',
        emailLogId,
        {
          status: 'cancelled',
          deliveryStatusDetail: `Cancelled by ${req.admin!.email}`,
          updatedAt: new Date().toISOString(),
        },
        req.admin!.idToken
      );
      await appendAuditLog(req, 'admin', 'CANCEL_SCHEDULED_EMAIL', `email_logs/${emailLogId}`, 'success');
      res.json({ emailLog: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to cancel scheduled email' });
    }
  }
);

v1Router.post(
  '/admin/email/process-scheduled',
  requireAdminAuth,
  requireEmailPermission('email.schedule', 'email.send', 'email.retry_failed'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const canSeeAll = admin.role === 'SUPER_ADMIN' || admin.departments.includes('platform_settings');
    const deptScope = canSeeAll ? 'all' : resolveScopedDepartment(admin);
    try {
      const result = await processDueScheduledEmails(admin.idToken, deptScope);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scheduler run failed' });
    }
  }
);

const STUDIO_TO_FIRESTORE_CATEGORY: Record<string, (typeof TEMPLATE_CATEGORIES)[number]> = {
  'Auth & Security': 'Account Updates',
  'Onboarding & Invitations': 'Welcome Emails',
  'Tasks & Bidding': 'Task Notifications',
  'Deliverables & Review': 'Task Notifications',
  'Finance & Withdrawals': 'Payment Notifications',
  'Account & Announcements': 'General Announcements',
};

const emailTemplateSchema = z.object({
  templateId: z.string().regex(SAFE_ID_REGEX).optional(),
  name: z.string().min(2).max(140),
  category: z.string().min(2).max(80),
  department: z.string().max(64).default('all'),
  heading: z.string().max(240).optional(),
  subject: z.string().min(2).max(240),
  bodyHtml: z.string().max(32000).optional(),
  htmlBody: z.string().max(32000).optional(),
  bodyText: z.string().max(16000).optional(),
  textBody: z.string().max(16000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z.string().max(500).optional(),
  footerText: z.string().max(1000).optional(),
  variables: z.array(z.string().max(64)).max(30).optional(),
  active: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

function normalizeFirestoreTemplateCategory(raw: string): (typeof TEMPLATE_CATEGORIES)[number] {
  if ((TEMPLATE_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as (typeof TEMPLATE_CATEGORIES)[number];
  }
  return STUDIO_TO_FIRESTORE_CATEGORY[raw] || 'Custom Templates';
}

v1Router.get(
  '/admin/email/templates',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose', 'email.manage_templates'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    try {
      const canSeeAll = admin.role === 'SUPER_ADMIN' || admin.departments.includes('platform_settings');
      const scopeDept = resolveScopedDepartment(admin);
      const templates = canSeeAll
        ? await firestoreListCollection('email_templates', admin.idToken, 200)
        : await firestoreQueryByField('email_templates', 'department', 'IN', ['all', scopeDept], admin.idToken, 200);
      templates.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      res.json({ templates });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list templates' });
    }
  }
);

v1Router.post(
  '/admin/email/templates',
  requireAdminAuth,
  requireEmailPermission('email.manage_templates'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = emailTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email template payload.', details: parsed.error.flatten() });
      return;
    }

    const rawBodyHtml = parsed.data.bodyHtml || parsed.data.htmlBody || parsed.data.bodyText || parsed.data.textBody || '';
    if (!rawBodyHtml.trim()) {
      res.status(400).json({ error: 'Template HTML or plain-text content is required.' });
      return;
    }

    const templateId = parsed.data.templateId || `tpl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const dept =
      admin.role === 'SUPER_ADMIN' || admin.departments.includes('platform_settings')
        ? parsed.data.department || 'all'
        : resolveScopedDepartment(admin, parsed.data.department);
    const now = new Date().toISOString();
    const sanitizedHtml = sanitizeEmailHtml(rawBodyHtml);
    const plainText = (parsed.data.bodyText || parsed.data.textBody || '').trim() || extractPlainText(sanitizedHtml);
    const firestoreCategory = normalizeFirestoreTemplateCategory(parsed.data.category);

    try {
      const existing = await firestoreGetDoc('email_templates', templateId, admin.idToken).catch(() => null);
      const docPayload: Record<string, unknown> = {
        templateId,
        name: parsed.data.name.trim(),
        category: firestoreCategory,
        department: dept,
        subject: parsed.data.subject.trim(),
        bodyHtml: sanitizedHtml,
        bodyText: plainText,
        variables: parsed.data.variables || [],
        usageCount: existing ? Number(existing.usageCount || 0) : 0,
        active: parsed.data.active ?? parsed.data.isActive ?? true,
        createdByUid: existing ? String(existing.createdByUid || admin.uid) : admin.uid,
        createdByEmail: existing ? String(existing.createdByEmail || admin.email) : admin.email,
        createdAt: existing ? String(existing.createdAt || now) : now,
        updatedAt: now,
      };
      if (parsed.data.heading?.trim()) docPayload.heading = parsed.data.heading.trim();
      if (parsed.data.ctaLabel?.trim()) docPayload.ctaLabel = parsed.data.ctaLabel.trim();
      if (parsed.data.ctaUrl?.trim()) docPayload.ctaUrl = parsed.data.ctaUrl.trim();
      if (parsed.data.footerText?.trim()) docPayload.footerText = parsed.data.footerText.trim();

      const saved = await firestoreSetDoc('email_templates', templateId, docPayload, admin.idToken);
      await firestoreSetDoc('mail_templates', templateId, docPayload, admin.idToken).catch(() => undefined);
      await appendAuditLog(req, 'admin', existing ? 'UPDATE_EMAIL_TEMPLATE' : 'CREATE_EMAIL_TEMPLATE', `email_templates/${templateId}`, 'success');
      res.status(existing ? 200 : 201).json({ template: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save template' });
    }
  }
);

const testTemplateSchema = z.object({
  recipientEmail: z.string().email().max(254),
  templateId: z.string().min(2).max(140),
  subject: z.string().max(240).optional(),
  heading: z.string().max(240).optional(),
  bodyText: z.string().max(16000).optional(),
  bodyHtml: z.string().max(32000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z.string().max(500).optional(),
  footerText: z.string().max(1000).optional(),
  vars: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

v1Router.post(
  '/admin/email/test-template',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose', 'email.manage_templates', 'email.send'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = testTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid test email payload.', details: parsed.error.flatten() });
      return;
    }

    const eventDef = findEmailEventDefinition(parsed.data.templateId);
    const savedTpl = !eventDef
      ? await firestoreGetDoc('email_templates', parsed.data.templateId, admin.idToken).catch(() => null)
      : null;

    const sampleVars: Record<string, string | number> = {};
    for (const ph of SUPPORTED_TEMPLATE_PLACEHOLDERS) {
      const cleanKey = ph.token.replace(/%/g, '');
      sampleVars[cleanKey] = ph.sampleValue;
    }
    sampleVars.EMAIL = parsed.data.recipientEmail.trim();
    sampleVars.DISPLAY_NAME = admin.displayName || 'SWAS TASKS Admin';
    Object.assign(sampleVars, parsed.data.vars || {});

    const subject =
      parsed.data.subject?.trim() ||
      eventDef?.defaultSubject ||
      (typeof savedTpl?.subject === 'string' ? savedTpl.subject : '') ||
      'SWAS TASKS – Template Test Email';
    const title =
      parsed.data.heading?.trim() ||
      eventDef?.defaultHeading ||
      (typeof savedTpl?.heading === 'string' ? savedTpl.heading : '') ||
      subject;
    const bodyText =
      parsed.data.bodyText?.trim() ||
      eventDef?.defaultBody ||
      (typeof savedTpl?.bodyText === 'string' ? savedTpl.bodyText : '') ||
      'This is a live rendered test of the SWAS TASKS branded corporate email template.';
    const bodyHtml =
      parsed.data.bodyHtml?.trim() ||
      (typeof savedTpl?.bodyHtml === 'string' ? savedTpl.bodyHtml : undefined);
    const ctaLabel =
      parsed.data.ctaLabel?.trim() ||
      eventDef?.defaultCtaLabel ||
      (typeof savedTpl?.ctaLabel === 'string' ? savedTpl.ctaLabel : 'Open SWAS TASKS');
    const ctaUrl =
      parsed.data.ctaUrl?.trim() ||
      (eventDef ? `${OFFICIAL_PLATFORM_URL}${eventDef.defaultCtaPath}` : undefined) ||
      (typeof savedTpl?.ctaUrl === 'string' ? savedTpl.ctaUrl : OFFICIAL_PLATFORM_URL);
    const footerText =
      parsed.data.footerText?.trim() ||
      eventDef?.defaultFooter ||
      (typeof savedTpl?.footerText === 'string' ? savedTpl.footerText : undefined);

    try {
      const { delivery, emailLog } = await sendPlatformEmail({
        toEmail: parsed.data.recipientEmail.trim().toLowerCase(),
        recipientName: admin.displayName,
        recipientUid: admin.uid,
        recipientType: 'admin',
        scope: eventDef?.scope || 'control_centre',
        department: resolveScopedDepartment(admin),
        kind: 'manual',
        eventType: eventDef?.id || parsed.data.templateId,
        sourceRecord: `email_templates/${parsed.data.templateId}`,
        subject: `[TEST] ${subject}`,
        title,
        categoryLabel: eventDef?.category || 'Template Verification',
        bodyText,
        bodyHtml,
        ctaLabel,
        ctaUrl,
        footerText,
        securityNote: eventDef?.securityNote,
        vars: sampleVars,
        useTemplateOverride: false,
        triggeredByUid: admin.uid,
        triggeredByEmail: admin.email,
        idToken: admin.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
        skipDuplicateGuard: true,
      });
      await appendAuditLog(req, 'admin', 'SEND_TEST_TEMPLATE_EMAIL', `email_templates/${parsed.data.templateId}`, delivery.sent ? 'success' : 'failed', {
        recipientEmail: parsed.data.recipientEmail,
        status: delivery.status,
      });
      res.json({ delivery, emailLog });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Test template dispatch failed' });
    }
  }
);

const maintenanceNoticeSchema = z.object({
  audience: z.enum(['all', 'workers', 'clients', 'admins']).default('all'),
  subject: z.string().min(3).max(240).optional(),
  heading: z.string().min(3).max(240).optional(),
  bodyText: z.string().min(5).max(8000).optional(),
  scheduledWindow: z.string().max(160).optional().default('Upcoming maintenance window'),
  ctaUrl: z.string().max(500).optional(),
  recipientEmails: z.array(z.string().email()).max(100).optional(),
});

v1Router.post(
  '/admin/email/maintenance-notice',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = maintenanceNoticeSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid maintenance notice payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const targets: Array<{ email: string; name: string; uid?: string; type: 'user' | 'client' | 'worker' | 'admin' }> = [];
      const seen = new Set<string>();
      if (parsed.data.recipientEmails && parsed.data.recipientEmails.length > 0) {
        for (const e of parsed.data.recipientEmails) {
          const clean = e.trim().toLowerCase();
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            targets.push({ email: clean, name: 'Member', type: 'user' });
          }
        }
      } else {
        if (parsed.data.audience === 'all' || parsed.data.audience === 'workers' || parsed.data.audience === 'clients') {
          const users = await firestoreListCollection('users', admin.idToken, 200).catch(() => []);
          for (const u of users) {
            if (u.status !== 'active' || typeof u.email !== 'string') continue;
            const role = u.accountType === 'client' ? 'client' : 'worker';
            if (parsed.data.audience === 'workers' && role !== 'worker') continue;
            if (parsed.data.audience === 'clients' && role !== 'client') continue;
            const clean = u.email.trim().toLowerCase();
            if (clean && !seen.has(clean)) {
              seen.add(clean);
              targets.push({ email: clean, name: String(u.fullName || 'Member'), uid: String(u.uid || ''), type: role });
            }
          }
        }
        if (parsed.data.audience === 'all' || parsed.data.audience === 'admins') {
          const admins = await firestoreListCollection('admin_users', admin.idToken, 100).catch(() => []);
          for (const a of admins) {
            if (a.status !== 'active' || typeof a.email !== 'string') continue;
            const clean = a.email.trim().toLowerCase();
            if (clean && !seen.has(clean)) {
              seen.add(clean);
              targets.push({ email: clean, name: String(a.displayName || 'Administrator'), uid: String(a.uid || ''), type: 'admin' });
            }
          }
        }
      }

      const subject = parsed.data.subject?.trim() || `SWAS TASKS – Scheduled Maintenance Notice (${parsed.data.scheduledWindow})`;
      const title = parsed.data.heading?.trim() || 'Scheduled Platform Maintenance';
      const bodyText =
        parsed.data.bodyText?.trim() ||
        `SWAS TASKS will undergo scheduled maintenance during ${parsed.data.scheduledWindow}. Active task deadlines and escrow balances remain safely preserved.`;
      const ctaUrl = parsed.data.ctaUrl?.trim() || OFFICIAL_PLATFORM_URL;

      let sentCount = 0;
      let queuedOrLogged = 0;
      for (const t of targets.slice(0, 100)) {
        queuedOrLogged += 1;
        const result = await sendPlatformEmail({
          toEmail: t.email,
          recipientName: t.name,
          recipientUid: t.uid,
          recipientType: t.type,
          scope: 'public_website',
          department: 'platform_settings',
          kind: 'bulk',
          eventType: 'maintenance_notice',
          subject,
          title,
          greeting: `Hello ${t.name},`,
          bodyText,
          ctaLabel: 'Check Platform Status',
          ctaUrl,
          detailRows: [{ label: 'Maintenance Window', value: parsed.data.scheduledWindow }],
          vars: {
            DISPLAY_NAME: t.name,
            EMAIL: t.email,
            LINK: ctaUrl,
          },
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
          gmailAccessToken: extractGmailAccessToken(req),
          skipDuplicateGuard: true,
        }).catch(() => null);
        if (result?.delivery.sent) sentCount += 1;
      }

      await appendAuditLog(req, 'system', 'DISPATCH_MAINTENANCE_NOTICE', 'platform_settings/maintenance', 'success', {
        audience: parsed.data.audience,
        targetedCount: queuedOrLogged,
        sentCount,
      });

      res.json({ targetedCount: queuedOrLogged, sentCount, scheduledWindow: parsed.data.scheduledWindow });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Maintenance notice dispatch failed' });
    }
  }
);

v1Router.delete(
  '/admin/email/templates/:id',
  requireAdminAuth,
  requireEmailPermission('email.manage_templates'),
  async (req: AuthenticatedRequest, res: Response) => {
    const templateId = String(req.params.id || '');
    if (!validateSafeId(templateId)) {
      res.status(400).json({ error: 'Invalid template ID.' });
      return;
    }
    try {
      await firestoreDeleteDoc('email_templates', templateId, req.admin!.idToken);
      await appendAuditLog(req, 'admin', 'DELETE_EMAIL_TEMPLATE', `email_templates/${templateId}`, 'success');
      res.json({ deleted: true, templateId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete template' });
    }
  }
);

const emailDraftSchema = z.object({
  draftId: z.string().regex(SAFE_ID_REGEX).optional(),
  department: z.string().max(64).optional(),
  toEmails: z.array(z.string().max(254)).max(200).optional(),
  ccEmails: z.array(z.string().max(254)).max(20).optional(),
  bccEmails: z.array(z.string().max(254)).max(50).optional(),
  subject: z.string().max(240).optional(),
  bodyHtml: z.string().max(32000).optional(),
  bodyText: z.string().max(16000).optional(),
  attachments: z.array(emailAttachmentSchema).max(5).optional(),
  scheduledFor: z.string().max(64).optional(),
  templateId: z.string().max(128).optional(),
  includeSignature: z.boolean().optional(),
});

v1Router.get(
  '/admin/email/drafts',
  requireAdminAuth,
  requireEmailPermission('email.view', 'email.compose'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    try {
      const drafts =
        admin.role === 'SUPER_ADMIN'
          ? await firestoreListCollection('email_drafts', admin.idToken, 200)
          : await firestoreQueryByField('email_drafts', 'createdByUid', 'EQUAL', admin.uid, admin.idToken, 100);
      drafts.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      res.json({ drafts });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list drafts' });
    }
  }
);

v1Router.post(
  '/admin/email/drafts',
  requireAdminAuth,
  requireEmailPermission('email.compose'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = emailDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid draft payload.', details: parsed.error.flatten() });
      return;
    }
    const draftId = parsed.data.draftId || `drf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const dept = resolveScopedDepartment(admin, parsed.data.department);
    const now = new Date().toISOString();
    const sanitizedHtml = parsed.data.bodyHtml ? sanitizeEmailHtml(parsed.data.bodyHtml) : '';

    try {
      const existing = await firestoreGetDoc('email_drafts', draftId, admin.idToken).catch(() => null);
      const draftPayload = {
        draftId,
        department: dept,
        toEmails: parsed.data.toEmails || [],
        ccEmails: parsed.data.ccEmails || [],
        bccEmails: parsed.data.bccEmails || [],
        subject: (parsed.data.subject || '').trim(),
        bodyHtml: sanitizedHtml,
        bodyText: parsed.data.bodyText?.trim() || extractPlainText(sanitizedHtml),
        attachments: parsed.data.attachments || [],
        ...(parsed.data.scheduledFor ? { scheduledFor: parsed.data.scheduledFor } : {}),
        ...(parsed.data.templateId ? { templateId: parsed.data.templateId } : {}),
        includeSignature: parsed.data.includeSignature ?? true,
        createdByUid: existing ? String(existing.createdByUid || admin.uid) : admin.uid,
        createdByEmail: existing ? String(existing.createdByEmail || admin.email) : admin.email,
        createdAt: existing ? String(existing.createdAt || now) : now,
        updatedAt: now,
      };
      const saved = await firestoreSetDoc('email_drafts', draftId, draftPayload, admin.idToken);
      await firestoreSetDoc('mail_drafts', draftId, draftPayload, admin.idToken).catch(() => undefined);
      res.status(existing ? 200 : 201).json({ draft: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save draft' });
    }
  }
);

v1Router.delete(
  '/admin/email/drafts/:id',
  requireAdminAuth,
  requireEmailPermission('email.compose'),
  async (req: AuthenticatedRequest, res: Response) => {
    const draftId = String(req.params.id || '');
    if (!validateSafeId(draftId)) {
      res.status(400).json({ error: 'Invalid draft ID.' });
      return;
    }
    try {
      await firestoreDeleteDoc('email_drafts', draftId, req.admin!.idToken);
      await firestoreDeleteDoc('mail_drafts', draftId, req.admin!.idToken).catch(() => undefined);
      res.json({ deleted: true, draftId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete draft' });
    }
  }
);

v1Router.post(
  '/admin/email/logs/:id/retry',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    if (
      admin.role !== 'SUPER_ADMIN' &&
      !hasEmailPermission(admin, 'email.retry_failed') &&
      !admin.departments.includes('platform_settings')
    ) {
      res.status(403).json({ error: 'Insufficient permissions: requires email.retry_failed.' });
      return;
    }

    const emailLogId = String(req.params.id || '');
    if (!validateSafeId(emailLogId)) {
      res.status(400).json({ error: 'Invalid email log ID.' });
      return;
    }

    try {
      const existing = await firestoreGetDoc('email_logs', emailLogId, admin.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Email log record not found.' });
        return;
      }

      const currentStatus = String(existing.status || '');
      if (currentStatus === 'sent' || currentStatus === 'delivered' || currentStatus === 'accepted') {
        res.status(409).json({
          error: `Email log '${emailLogId}' already has status '${currentStatus}' and cannot be retried.`,
        });
        return;
      }

      const recipientEmail = String(existing.recipientEmail || '');
      const subject = String(existing.subject || 'SWAS TASKS Notification');
      const bodyText = String(existing.bodyPreview || 'Official communication from SWAS TASKS.');
      const bodyHtml = typeof existing.htmlBody === 'string' ? existing.htmlBody : undefined;
      const scope =
        existing.scope === 'public_website' ? 'public_website' : 'control_centre';
      const eventType = String(existing.eventType || 'admin_communication');

      const { delivery } = await sendPlatformEmail({
        toEmail: recipientEmail,
        recipientName: typeof existing.recipientName === 'string' ? existing.recipientName : undefined,
        ccEmails: Array.isArray(existing.ccEmails) ? (existing.ccEmails as string[]) : undefined,
        bccEmails: Array.isArray(existing.bccEmails) ? (existing.bccEmails as string[]) : undefined,
        subject,
        bodyText,
        bodyHtml,
        attachments: Array.isArray(existing.attachments)
          ? (existing.attachments as EmailAttachmentInput[])
          : undefined,
        scope,
        department: typeof existing.department === 'string' ? existing.department : 'platform_settings',
        kind: (existing.kind as 'automatic' | 'manual' | 'scheduled' | 'bulk') || 'manual',
        eventType,
        triggeredByUid: admin.uid,
        triggeredByEmail: admin.email,
        idToken: admin.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
        persistLog: false,
        skipDuplicateGuard: true,
      });

      const now = new Date().toISOString();
      const updatedLog = await firestorePatchFields(
        'email_logs',
        emailLogId,
        {
          provider: delivery.provider.slice(0, 80),
          providerMessageId: (delivery.providerMessageId || '').slice(0, 160),
          status: delivery.status,
          deliveryStatusDetail: delivery.detail.slice(0, 800),
          errorDetail: delivery.sent ? '' : delivery.detail.slice(0, 800),
          retryCount: Number(existing.retryCount || 0) + 1,
          ...(delivery.sentAt ? { sentAt: delivery.sentAt } : {}),
          updatedAt: now,
        },
        admin.idToken
      );

      await appendAuditLog(
        req,
        'system',
        'RETRY_EMAIL_DELIVERY',
        `email_logs/${emailLogId}`,
        delivery.sent ? 'success' : 'failed',
        { status: delivery.status, recipientEmail }
      );

      res.json({ delivery, emailLog: updatedLog });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Email retry failed' });
    }
  }
);

// SWAS MAIL Durable Queue, Dead-Letter Failures, Runtime Settings, Announcements & Deadline Sweeps
v1Router.get(
  '/admin/email/queue',
  requireAdminAuth,
  requireEmailPermission('email.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    try {
      const [rawQueue, rawFailures, events, rawReports, runtimeSettings] = await Promise.all([
        firestoreListCollection('emailQueue', admin.idToken, 250).catch(() => []),
        firestoreListCollection('notificationFailures', admin.idToken, 150).catch(() => []),
        firestoreListCollection('emailEvents', admin.idToken, 200).catch(() => []),
        firestoreListCollection('emailDeliveryReports', admin.idToken, 60).catch(() => []),
        loadEmailDeliverySettings(admin.idToken),
      ]);

      const queue = rawQueue.map((row) => {
        const rawStatus = String(row.status || 'pending');
        return {
          ...row,
          recipientEmail: String(row.recipientEmail || row.toEmail || ''),
          status: rawStatus === 'skipped_by_preference' ? 'skipped' : rawStatus,
          provider: String(row.provider || row.lastProvider || ''),
        };
      });
      const failures = rawFailures.map((row) => ({
        ...row,
        errorMessage: String(row.errorMessage || row.lastError || 'Unknown delivery error'),
        status: row.status || (row.resolved === true ? 'resolved' : 'dead_letter'),
        updatedAt: String(row.updatedAt || row.createdAt || ''),
      }));
      const reports = rawReports.map((row) => ({
        dateKey: String(row.dateKey || row.date || row.reportId || ''),
        sentCount: Number(row.sentCount ?? row.totalSent ?? 0),
        failedCount: Number(row.failedCount ?? row.totalFailed ?? 0),
        deadLetterCount: Number(row.deadLetterCount ?? row.totalDeadLetter ?? 0),
        skippedCount: Number(row.skippedCount ?? row.totalSkipped ?? 0),
        updatedAt: String(row.updatedAt || ''),
      }));

      queue.sort((a, b) => String((b as Record<string, unknown>).createdAt || '').localeCompare(String((a as Record<string, unknown>).createdAt || '')));
      failures.sort((a, b) => String((b as Record<string, unknown>).createdAt || '').localeCompare(String((a as Record<string, unknown>).createdAt || '')));
      events.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      reports.sort((a, b) => b.dateKey.localeCompare(a.dateKey));

      res.json({
        queue,
        failures,
        events,
        reports,
        runtimeSettings: { settingId: 'default', ...runtimeSettings },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load SWAS MAIL queue diagnostics.',
      });
    }
  }
);

v1Router.post(
  '/admin/email/queue/process',
  requireAdminAuth,
  requireEmailPermission('email.send', 'email.retry_failed', 'email.schedule'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const gmailAccessToken = extractGmailAccessToken(req);
    const batchSize =
      typeof req.body?.batchSize === 'number' && Number.isFinite(req.body.batchSize)
        ? Math.min(100, Math.max(1, Math.floor(req.body.batchSize)))
        : undefined;
    try {
      const [queueResult, scheduledProcessed] = await Promise.all([
        processSwasMailQueueNow({
          idToken: admin.idToken,
          gmailAccessToken,
          limit: batchSize,
        }),
        processDueScheduledEmails(admin.idToken, gmailAccessToken).catch(() => 0),
      ]);
      await appendAuditLog(req, 'system', 'PROCESS_SWAS_MAIL_QUEUE', 'emailQueue', 'success', {
        ...queueResult,
        scheduledProcessed,
      });
      res.json({
        ...queueResult,
        scheduledProcessed,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process SWAS MAIL queue.',
      });
    }
  }
);

v1Router.post(
  '/admin/email/queue/:queueId/retry',
  requireAdminAuth,
  requireEmailPermission('email.retry_failed'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const queueId = String(req.params.queueId || '').trim();
    if (!validateSafeId(queueId)) {
      res.status(400).json({ error: 'Invalid queue job ID.' });
      return;
    }
    try {
      const result = await retrySwasMailQueueItem({
        queueId,
        idToken: admin.idToken,
        gmailAccessToken: extractGmailAccessToken(req),
      });
      await appendAuditLog(
        req,
        'system',
        'RETRY_SWAS_MAIL_JOB',
        `emailQueue/${queueId}`,
        result.outcome === 'sent' ? 'success' : 'failed',
        { outcome: result.outcome, detail: result.job?.lastError || result.outcome }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to retry queued email.',
      });
    }
  }
);

v1Router.post(
  '/admin/email/queue/:queueId/cancel',
  requireAdminAuth,
  requireEmailPermission('email.schedule', 'email.manage_settings'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const queueId = String(req.params.queueId || '').trim();
    if (!validateSafeId(queueId)) {
      res.status(400).json({ error: 'Invalid queue job ID.' });
      return;
    }
    try {
      const existing = await firestoreGetDoc('emailQueue', queueId, admin.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Queued email job not found.' });
        return;
      }
      const status = String(existing.status || '');
      if (!['pending', 'retry_scheduled'].includes(status)) {
        res.status(409).json({
          error: `Only pending or retry_scheduled jobs can be cancelled (current status: '${status}').`,
        });
        return;
      }
      const now = new Date().toISOString();
      const updated = await firestorePatchFields(
        'emailQueue',
        queueId,
        {
          status: 'cancelled',
          lockedBy: '',
          lockedUntil: '',
          updatedAt: now,
        },
        admin.idToken
      );
      await appendAuditLog(req, 'system', 'CANCEL_SWAS_MAIL_JOB', `emailQueue/${queueId}`, 'success');
      res.json({ job: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to cancel queued email.',
      });
    }
  }
);

const runtimeEmailSettingsSchema = z
  .object({
    senderDisplayName: z.string().trim().min(2).max(120).optional(),
    replyToEmail: z.string().trim().email().max(254).optional(),
    maxRetries: z.number().int().min(1).max(10).optional(),
    backoffBaseSeconds: z.number().int().min(10).max(3600).optional(),
    lockTtlSeconds: z.number().int().min(30).max(1800).optional(),
    queueBatchSize: z.number().int().min(1).max(100).optional(),
    hourlyLimit: z.number().int().min(10).max(10000).optional(),
    dailyLimit: z.number().int().min(50).max(100000).optional(),
  })
  .strict();

v1Router.post(
  '/admin/email/settings/runtime',
  requireAdminAuth,
  requireEmailPermission('email.manage_settings'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = runtimeEmailSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid runtime email settings.', details: parsed.error.flatten() });
      return;
    }
    try {
      const saved = await saveEmailDeliverySettings(parsed.data, admin.uid, admin.idToken);
      await appendAuditLog(
        req,
        'system',
        'UPDATE_SWAS_MAIL_RUNTIME_SETTINGS',
        'emailSettings/default',
        'success',
        parsed.data
      );
      res.json({ runtimeSettings: saved });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save SWAS MAIL runtime settings.',
      });
    }
  }
);

const announcementBroadcastSchema = z
  .object({
    audience: z.enum(['all_users', 'all_clients', 'all_workers', 'all_staff', 'super_admins']),
    mandatory: z.boolean().default(false),
    subject: z.string().trim().min(3).max(200),
    title: z.string().trim().min(3).max(160),
    bodyText: z.string().trim().min(10).max(6000),
    ctaLabel: z.string().trim().max(80).optional(),
    ctaUrl: z
      .string()
      .trim()
      .url()
      .max(500)
      .refine((v) => /^https?:\/\//i.test(v), 'CTA URL must start with http:// or https://')
      .optional(),
  })
  .strict();

v1Router.post(
  '/admin/email/announcements',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    if (admin.role !== 'SUPER_ADMIN' && !hasEmailPermission(admin, 'email.send_bulk')) {
      res.status(403).json({
        error: 'Super Admin or email.send_bulk permission is required to send platform announcements.',
      });
      return;
    }

    const parsed = announcementBroadcastSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid announcement payload.', details: parsed.error.flatten() });
      return;
    }

    const { audience, mandatory, subject, title, bodyText, ctaLabel, ctaUrl } = parsed.data;
    const eventType = mandatory ? 'system_announcement' : 'platform_announcement';
    const gmailAccessToken = extractGmailAccessToken(req);

    try {
      const [users, clients, admins] = await Promise.all([
        audience === 'all_users' || audience === 'all_clients' || audience === 'all_workers'
          ? firestoreListCollection('users', admin.idToken, 500).catch(() => [])
          : Promise.resolve([]),
        audience === 'all_users' || audience === 'all_clients'
          ? firestoreListCollection('clients', admin.idToken, 500).catch(() => [])
          : Promise.resolve([]),
        audience === 'all_staff' || audience === 'super_admins'
          ? firestoreListCollection('admin_users', admin.idToken, 200).catch(() => [])
          : Promise.resolve([]),
      ]);

      const targets = new Map<
        string,
        { email: string; name: string; uid?: string; recipientType: 'user' | 'client' | 'worker' | 'admin' }
      >();

      for (const u of users) {
        const email = String(u.email || '').trim().toLowerCase();
        const acct = String(u.accountType || '');
        if (!email || u.status === 'banned' || u.status === 'suspended') continue;
        if (audience === 'all_clients' && acct !== 'client') continue;
        if (audience === 'all_workers' && acct !== 'worker' && acct !== 'hybrid') continue;
        targets.set(email, {
          email,
          name: String(u.fullName || email),
          uid: typeof u.uid === 'string' ? u.uid : undefined,
          recipientType: acct === 'client' ? 'client' : acct === 'worker' || acct === 'hybrid' ? 'worker' : 'user',
        });
      }

      if (audience === 'all_users' || audience === 'all_clients') {
        for (const c of clients) {
          const email = String(c.email || '').trim().toLowerCase();
          if (!email || c.status === 'suspended' || targets.has(email)) continue;
          targets.set(email, {
            email,
            name: String(c.name || email),
            uid: typeof c.ownerUid === 'string' ? c.ownerUid : undefined,
            recipientType: 'client',
          });
        }
      }

      if (audience === 'all_staff' || audience === 'super_admins') {
        for (const a of admins) {
          const email = String(a.email || '').trim().toLowerCase();
          if (!email || a.status !== 'active') continue;
          if (audience === 'super_admins' && a.role !== 'SUPER_ADMIN') continue;
          targets.set(email, {
            email,
            name: String(a.displayName || email),
            uid: typeof a.uid === 'string' ? a.uid : undefined,
            recipientType: 'admin',
          });
        }
      }

      const recipientList = Array.from(targets.values());
      const broadcastId = `ann_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      let sentCount = 0;
      let queuedOrRetryingCount = 0;
      let skippedOptOutCount = 0;
      let failedCount = 0;

      for (const rec of recipientList) {
        const resDispatch = await triggerAutomaticWorkflowEmail({
          eventType,
          toEmail: rec.email,
          recipientName: rec.name,
          recipientUid: rec.uid,
          recipientType: rec.recipientType,
          department: 'platform_settings',
          subjectOverride: subject,
          titleOverride: title,
          bodyOverride: bodyText,
          ctaLabelOverride: ctaLabel,
          ctaUrlOverride: ctaUrl,
          vars: {
            DISPLAY_NAME: rec.name,
            EMAIL: rec.email,
            LINK: ctaUrl || OFFICIAL_PLATFORM_URL,
          },
          sourceRecord: `announcements/${broadcastId}`,
          idempotencyKey: `${broadcastId}_${rec.email}`,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
          gmailAccessToken,
        });

        if (resDispatch.sent) sentCount += 1;
        else if (resDispatch.skipped) skippedOptOutCount += 1;
        else if (resDispatch.queued || resDispatch.status === 'retry_scheduled') queuedOrRetryingCount += 1;
        else failedCount += 1;
      }

      await appendAuditLog(
        req,
        'system',
        'BROADCAST_SWAS_MAIL_ANNOUNCEMENT',
        `announcements/${broadcastId}`,
        'success',
        {
          audience,
          mandatory,
          eventType,
          targetedCount: recipientList.length,
          sentCount,
          queuedOrRetryingCount,
          skippedOptOutCount,
          failedCount,
        }
      );

      res.json({
        broadcastId,
        audience,
        mandatory,
        eventType,
        targetedCount: recipientList.length,
        sentCount,
        queuedOrRetryingCount,
        skippedOptOutCount,
        failedCount,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to broadcast announcement.',
      });
    }
  }
);

v1Router.post(
  '/admin/email/deadlines/sweep',
  requireAdminAuth,
  requireEmailPermission('email.send', 'email.schedule'),
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    rememberAdminSessionToken(admin);
    const withinHours =
      typeof req.body?.withinHours === 'number' && Number.isFinite(req.body.withinHours)
        ? Math.min(168, Math.max(1, Math.floor(req.body.withinHours)))
        : 24;
    try {
      const result = await dispatchDeadlineReminders({
        adminUid: admin.uid,
        adminEmail: admin.email,
        idToken: admin.idToken,
      });
      await appendAuditLog(
        req,
        'system',
        'RUN_DEADLINE_REMINDER_SWEEP',
        'tasks',
        'success',
        { withinHours, ...result }
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to execute deadline reminder sweep.',
      });
    }
  }
);

// Signed Provider Webhook for Authentic Delivery Tracking (delivered / bounced / opened / clicked)
v1Router.post('/webhooks/email-events', async (req, res: Response) => {
  if (!serverConfig.emailWebhookSecret) {
    res.status(503).json({
      error: 'EMAIL_WEBHOOK_SECRET is not configured on the server; unsigned webhook payloads are rejected.',
    });
    return;
  }

  const signatureHeader =
    (typeof req.headers['x-webhook-signature'] === 'string' && req.headers['x-webhook-signature']) ||
    (typeof req.headers['svix-signature'] === 'string' && req.headers['svix-signature']) ||
    '';

  if (!signatureHeader) {
    res.status(401).json({ error: 'Missing webhook signature header.' });
    return;
  }

  const rawBody = JSON.stringify(req.body || {});
  const expectedSig = crypto
    .createHmac('sha256', serverConfig.emailWebhookSecret)
    .update(rawBody)
    .digest('hex');

  const sigClean = signatureHeader.replace(/^sha256=/i, '').trim();
  const sigBuf = Buffer.from(sigClean);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    res.status(403).json({ error: 'Invalid webhook signature.' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const eventType = String(body.type || body.event || '').toLowerCase();
  const dataObj =
    body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : body;
  const providerMessageId = String(
    dataObj.email_id || dataObj.messageId || dataObj.id || ''
  ).trim();

  if (!providerMessageId) {
    res.status(400).json({ error: 'Webhook payload missing provider message ID.' });
    return;
  }

  const now = new Date().toISOString();
  const eventUpdate: {
    providerMessageId: string;
    status?: 'delivered' | 'bounced' | 'deferred' | 'failed';
    detail?: string;
    bounceReason?: string;
    deliveredAt?: string;
    openedAt?: string;
    clickedAt?: string;
    receivedAt: string;
  } = {
    providerMessageId,
    receivedAt: now,
  };

  if (eventType.includes('deliver')) {
    eventUpdate.status = 'delivered';
    eventUpdate.deliveredAt = now;
    eventUpdate.detail = 'Confirmed delivered by provider webhook.';
  } else if (eventType.includes('bounce') || eventType.includes('complain')) {
    eventUpdate.status = 'bounced';
    eventUpdate.bounceReason = String(dataObj.reason || dataObj.bounce_type || eventType).slice(0, 500);
    eventUpdate.detail = `Bounce/complaint reported (${eventUpdate.bounceReason}).`;
  } else if (eventType.includes('defer')) {
    eventUpdate.status = 'deferred';
    eventUpdate.detail = 'Temporarily deferred by recipient mail server.';
  } else if (eventType.includes('open')) {
    eventUpdate.openedAt = now;
  } else if (eventType.includes('click')) {
    eventUpdate.clickedAt = now;
  }

  recordWebhookDeliveryEvent(eventUpdate);
  res.json({ received: true, providerMessageId, eventType });
});

const VALID_PUBLIC_EMAIL_EVENTS = new Set(PUBLIC_EMAIL_NOTIFICATION_TYPES.map((e) => e.id));
const VALID_CC_EMAIL_EVENTS = new Set(CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES.map((e) => e.id));

const publicEmailDispatchSchema = z.object({
  eventType: z.string().min(2).max(64),
  toEmail: z.string().email().max(254),
  subject: z.string().min(2).max(200).optional(),
  title: z.string().max(160).optional(),
  greeting: z.string().max(120).optional(),
  bodyText: z.string().min(2).max(4000).optional(),
  ctaLabel: z.string().max(80).optional(),
  ctaUrl: z
    .string()
    .url()
    .max(500)
    .refine((val) => /^https?:\/\//i.test(val), 'CTA URL must start with http:// or https://')
    .optional(),
});

v1Router.post('/public/email/dispatch', authAttemptRateLimiter, async (req, res: Response) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authorization Bearer token required to dispatch official SWAS TASKS emails.',
    });
    return;
  }

  const parsed = publicEmailDispatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid public email payload.', details: parsed.error.flatten() });
    return;
  }

  const eventDef =
    PUBLIC_EMAIL_NOTIFICATION_TYPES.find((e) => e.id === parsed.data.eventType) ||
    (VALID_CC_EMAIL_EVENTS.has(parsed.data.eventType)
      ? CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES.find((e) => e.id === parsed.data.eventType)
      : undefined);

  if (!eventDef || (!VALID_PUBLIC_EMAIL_EVENTS.has(eventDef.id) && !VALID_CC_EMAIL_EVENTS.has(eventDef.id))) {
    res.status(400).json({ error: 'Unsupported notification eventType.' });
    return;
  }

  try {
    const idToken = authHeader.slice('Bearer '.length).trim();
    const decoded = await verifyFirebaseIdToken(idToken);
    const requestedRecipient = parsed.data.toEmail.trim().toLowerCase();
    const tokenEmail = (decoded.email || '').trim().toLowerCase();

    let isActiveAdmin = false;
    if (!tokenEmail || tokenEmail !== requestedRecipient) {
      const adminDoc = await firestoreGetDoc('admin_users', decoded.uid, idToken).catch(() => null);
      isActiveAdmin = Boolean(adminDoc && adminDoc.status === 'active');
      if (!isActiveAdmin) {
        res.status(403).json({
          error:
            'Forbidden: Authenticated public users may only trigger notifications to their own verified email address.',
        });
        return;
      }
    }

    const emailConfigDoc = await firestoreGetDoc('platform_settings', 'email_configuration').catch(
      () => null
    );
    const cfg =
      emailConfigDoc?.config && typeof emailConfigDoc.config === 'object'
        ? (emailConfigDoc.config as Record<string, unknown>)
        : {};
    const rules =
      cfg.notificationRules && typeof cfg.notificationRules === 'object'
        ? (cfg.notificationRules as Record<string, boolean>)
        : {};

    if (rules[eventDef.id] === false) {
      res.json({
        delivery: {
          sent: false,
          status: 'failed',
          provider: 'Policy Disabled',
          fromAddress: `${serverConfig.emailSenderName} <${serverConfig.officialPlatformEmail}>`,
          replyToAddress: serverConfig.officialPlatformEmail,
          detail: `Notification event '${eventDef.id}' is currently disabled in Central Platform Settings.`,
        },
      });
      return;
    }

    const { delivery } = await sendPlatformEmail({
      toEmail: requestedRecipient,
      subject: parsed.data.subject?.trim() || eventDef.defaultSubject,
      title: parsed.data.title?.trim() || eventDef.label,
      greeting: parsed.data.greeting?.trim(),
      bodyText: parsed.data.bodyText?.trim() || eventDef.defaultBody,
      ctaLabel: parsed.data.ctaLabel?.trim(),
      ctaUrl: parsed.data.ctaUrl?.trim(),
      scope: eventDef.scope,
      department: 'platform_settings',
      kind: 'automatic',
      eventType: eventDef.id,
      triggeredByUid: decoded.uid,
      idToken: isActiveAdmin ? idToken : undefined,
      persistLog: isActiveAdmin,
    });

    res.json({ delivery });
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Unauthorized email dispatch request',
    });
  }
});

const publicSecurityEventSchema = z.object({
  eventType: z.enum(['password_changed', 'email_change', 'login_alert']),
  newEmail: z.string().email().max(254).optional(),
  detail: z.string().max(400).optional(),
});

v1Router.post('/public/security-event', authAttemptRateLimiter, async (req, res: Response) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authorization Bearer token required.' });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  const parsed = publicSecurityEventSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid security event payload.', details: parsed.error.flatten() });
    return;
  }
  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const email = (decoded.email || '').trim().toLowerCase();
    if (!email) {
      res.status(400).json({ error: 'Authenticated account is missing an email address.' });
      return;
    }
    const userDoc = await firestoreGetDoc('users', decoded.uid, idToken).catch(() => null);
    const displayName = String(userDoc?.fullName || decoded.name || 'Member');
    const role: 'client' | 'worker' | 'user' =
      userDoc?.accountType === 'client' ? 'client' : userDoc?.accountType === 'worker' ? 'worker' : 'user';
    const portalUrl =
      role === 'client'
        ? `${OFFICIAL_PLATFORM_URL}/client/profile`
        : `${OFFICIAL_PLATFORM_URL}/worker/profile`;

    const ev = parsed.data.eventType;
    const timestamp = new Date().toUTCString();
    const subject =
      ev === 'password_changed'
        ? 'SWAS TASKS – Your Password Was Changed'
        : ev === 'email_change'
        ? 'SWAS TASKS – Email Address Update Initiated'
        : 'SWAS TASKS – New Account Sign-In Alert';
    const title =
      ev === 'password_changed'
        ? 'Password Security Confirmation'
        : ev === 'email_change'
        ? 'Email Address Update Requested'
        : 'New Sign-In Detected';
    const bodyText =
      ev === 'password_changed'
        ? `Your SWAS TASKS password for ${email} was updated on ${timestamp}.${parsed.data.detail ? ` (${parsed.data.detail})` : ''} If you did not perform this change, reset your password immediately or contact sswastasksorg@gmail.com.`
        : ev === 'email_change'
        ? `An email address change was initiated for ${email}${parsed.data.newEmail ? ` to ${parsed.data.newEmail}` : ''} on ${timestamp}. Follow the verification link sent to confirm the update.`
        : `A sign-in to your SWAS TASKS account (${email}) occurred on ${timestamp}.`;

    await triggerAutomaticWorkflowEmail({
      toEmail: email,
      recipientName: displayName,
      recipientUid: decoded.uid,
      recipientType: role,
      department: 'platform_settings',
      eventType: ev,
      subject,
      title,
      greeting: `Hello ${displayName},`,
      bodyText,
      ctaLabel: 'Open Account Security',
      ctaUrl: portalUrl,
      detailRows: [
        { label: 'Account', value: email },
        ...(parsed.data.newEmail ? [{ label: 'Pending Email', value: parsed.data.newEmail }] : []),
        { label: 'Timestamp', value: timestamp },
      ],
      vars: {
        DISPLAY_NAME: displayName,
        EMAIL: parsed.data.newEmail || email,
        LINK: portalUrl,
      },
      sourceRecord: `users/${decoded.uid}`,
      idempotencyKey: `sec_${ev}_${decoded.uid}_${Math.floor(Date.now() / 60000)}`,
      triggeredByUid: decoded.uid,
      triggeredByEmail: email,
      idToken,
    });

    res.json({ ok: true, queued: true });
  } catch (err) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Unauthorized security event request' });
  }
});

const userEmailPreferencesUpdateSchema = z
  .object({
    taskRecommendations: z.boolean().optional(),
    platformAnnouncements: z.boolean().optional(),
    promotionalEmails: z.boolean().optional(),
  })
  .strict();

v1Router.get('/public/email/preferences', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const preferences = await getUserEmailPreferences(
      authRes.user.uid,
      authRes.user.email,
      authRes.user.idToken
    );
    res.json({ preferences });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load notification preferences.',
    });
  }
});

v1Router.put('/public/email/preferences', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = userEmailPreferencesUpdateSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid notification preference payload.',
      details: parsed.error.flatten(),
    });
    return;
  }
  try {
    const preferences = await saveUserEmailPreferences(
      {
        uid: authRes.user.uid,
        email: authRes.user.email,
        ...parsed.data,
      },
      authRes.user.idToken
    );
    res.json({ preferences });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to save notification preferences.',
    });
  }
});

// Staff Listing Endpoint
v1Router.get(
  '/admin/staff',
  requireAdminAuth,
  requireStaffManager,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const staff = await firestoreListCollection('admin_users', req.admin!.idToken);
      res.json({ staff });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list staff' });
    }
  }
);

// Platform Settings Endpoints
const platformSettingsUpdateSchema = z
  .object({
    platformName: z.string().min(1).max(120).optional(),
    tagline: z.string().max(300).optional(),
    primaryColor: z.string().max(32).optional(),
    accentColor: z.string().max(32).optional(),
    logoUrl: z.string().max(500).optional(),
    maintenanceMode: z.boolean().optional(),
    platformFeePercent: z.number().min(0).max(100).optional(),
    minWithdrawalKes: z.number().min(0).max(10000000).optional(),
    allowWorkerRegistration: z.boolean().optional(),
    allowClientRegistration: z.boolean().optional(),
    registrationOpen: z.boolean().optional(),
    registrationStatusChangedAt: z.string().max(64).optional(),
    registrationStatusChangedByUid: z.string().max(128).optional(),
    registrationClosedMessage: z.string().max(500).optional(),
    requireTaskModeration: z.boolean().optional(),
    termsText: z.string().max(20000).optional(),
    privacyText: z.string().max(20000).optional(),
    officialEmail: z.string().email().max(254).optional(),
    senderDisplayName: z.string().min(1).max(120).optional(),
    replyToEmail: z.string().email().max(254).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

v1Router.get(
  '/admin/platform-settings',
  requireAdminAuth,
  requirePermission('platform_settings', 'view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await firestoreListCollection('platform_settings', req.admin!.idToken);
      res.json({ settings });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load platform settings',
      });
    }
  }
);

v1Router.patch(
  '/admin/platform-settings/:sectionId',
  requireAdminAuth,
  requirePermission('platform_settings', 'edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const sectionId = String(req.params.sectionId || '').trim();
    if (!validateSafeId(sectionId)) {
      res.status(400).json({ error: 'Invalid platform settings sectionId.' });
      return;
    }
    const parsed = platformSettingsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid platform settings payload.',
        details: parsed.error.flatten(),
      });
      return;
    }
    const now = new Date().toISOString();
    try {
      const existing = await firestoreGetDoc('platform_settings', sectionId, req.admin!.idToken);
      const portalChanged =
        typeof parsed.data.registrationOpen === 'boolean' &&
        parsed.data.registrationOpen !== (existing?.registrationOpen !== false);
      const sanitizedPatch = stripSensitiveConfigKeys(parsed.data) as Record<string, unknown>;
      const nextPayload: Record<string, unknown> = {
        ...(existing || {}),
        ...sanitizedPatch,
        ...(portalChanged
          ? {
              registrationStatusChangedAt: now,
              registrationStatusChangedByUid: req.admin!.uid,
            }
          : {}),
        sectionId,
        updatedBy: req.admin!.uid,
        updatedAt: now,
      };
      delete nextPayload.id;
      const diff = computeSettingsDiff(existing, nextPayload);
      const saved = await firestoreSetDoc(
        'platform_settings',
        sectionId,
        nextPayload,
        req.admin!.idToken
      );
      if (sectionId === 'support') {
        invalidateWhatsAppSupportFooterCache();
      }
      await appendAuditLog(
        req,
        'admin',
        portalChanged ? 'UPDATE_REGISTRATION_PORTAL_STATUS' : 'UPDATE_PLATFORM_SETTINGS',
        `platform_settings/${sectionId}`,
        'success',
        {
          changedFields: diff.changedFields,
          previousValues: diff.previousValues,
          newValues: diff.newValues,
          ...(portalChanged
            ? {
                registrationOpen: parsed.data.registrationOpen,
                previousOpen: existing?.registrationOpen !== false,
              }
            : {}),
        }
      );
      res.json({ section: saved, changedFields: diff.changedFields });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update platform settings',
      });
    }
  }
);

const registrationPortalUpdateSchema = z
  .object({
    registrationOpen: z.boolean().optional(),
    allowWorkerRegistration: z.boolean().optional(),
    allowClientRegistration: z.boolean().optional(),
    registrationClosedMessage: z.string().max(500).optional(),
  })
  .strict();

v1Router.patch(
  '/admin/registration-settings',
  requireAdminAuth,
  requirePermission('platform_settings', 'edit'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = registrationPortalUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid registration settings payload.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const now = new Date().toISOString();
    try {
      const existing = await firestoreGetDoc('platform_settings', 'public', req.admin!.idToken).catch(() => null);
      const previousOpen = existing?.registrationOpen !== false;
      const nextOpen =
        typeof parsed.data.registrationOpen === 'boolean'
          ? parsed.data.registrationOpen
          : previousOpen;
      const nextAllowWorker =
        typeof parsed.data.allowWorkerRegistration === 'boolean'
          ? parsed.data.allowWorkerRegistration
          : existing?.allowWorkerRegistration !== false;
      const nextAllowClient =
        typeof parsed.data.allowClientRegistration === 'boolean'
          ? parsed.data.allowClientRegistration
          : existing?.allowClientRegistration !== false;
      const nextClosedMsg =
        typeof parsed.data.registrationClosedMessage === 'string'
          ? parsed.data.registrationClosedMessage.trim()
          : typeof existing?.registrationClosedMessage === 'string'
          ? existing.registrationClosedMessage
          : '';

      const nextPayload: Record<string, unknown> = {
        ...(existing || {}),
        sectionId: 'public',
        platformName: typeof existing?.platformName === 'string' ? existing.platformName : 'SWAS TASKS',
        registrationOpen: nextOpen,
        allowWorkerRegistration: nextAllowWorker,
        allowClientRegistration: nextAllowClient,
        registrationClosedMessage: nextClosedMsg,
        registrationStatusChangedAt: now,
        registrationStatusChangedByUid: req.admin!.uid,
        updatedBy: req.admin!.uid,
        updatedAt: now,
      };
      delete nextPayload.id;

      const saved = await firestoreSetDoc(
        'platform_settings',
        'public',
        nextPayload,
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'admin',
        'UPDATE_REGISTRATION_PORTAL_STATUS',
        'platform_settings/public',
        'success',
        {
          previousOpen,
          registrationOpen: nextOpen,
          allowWorkerRegistration: nextAllowWorker,
          allowClientRegistration: nextAllowClient,
        }
      );

      res.json({
        section: saved,
        registrationPortal: {
          open: nextOpen && existing?.maintenanceMode !== true,
          registrationOpen: nextOpen,
          allowWorkerRegistration: nextAllowWorker,
          allowClientRegistration: nextAllowClient,
          maintenanceMode: existing?.maintenanceMode === true,
          registrationStatusChangedAt: now,
          registrationStatusChangedByUid: req.admin!.uid,
          closedMessage: nextClosedMsg,
          checkedAt: now,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update registration portal settings',
      });
    }
  }
);

// Scheduled Timers Processor (Email Schedule Queue & Maintenance Checks)
v1Router.post(
  '/cron/process-timers',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const emailSummary = await processDueScheduledEmails(req.admin!.idToken, 'all');
      await appendAuditLog(req, 'system', 'PROCESS_TIMERS', 'cron/process-timers', 'success', {
        emailSummary,
      });
      res.json({
        ok: true,
        processedAt: new Date().toISOString(),
        scheduledEmails: emailSummary,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to process scheduled timers',
      });
    }
  }
);

// --- Unified Login Resolution & Public Marketplace Endpoints ---

v1Router.post('/auth/resolve-account', authAttemptRateLimiter, async (req, res: Response) => {
  const rawCid = req.headers['x-correlation-id'];
  const correlationId =
    typeof rawCid === 'string' && /^[a-zA-Z0-9._-]{8,80}$/.test(rawCid)
      ? rawCid
      : crypto.randomUUID();
  res.setHeader('X-Correlation-Id', correlationId);

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      code: 'MISSING_TOKEN',
      error: 'Missing Firebase ID token.',
      correlationId,
    });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({
      success: false,
      code: 'EMPTY_TOKEN',
      error: 'Empty authorization token.',
      correlationId,
    });
    return;
  }

  let decoded: Awaited<ReturnType<typeof verifyFirebaseIdToken>>;
  try {
    decoded = await verifyFirebaseIdToken(idToken);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.';
    console.warn(`[resolve-account] [${correlationId}] step=verify_token status=401`);
    res.status(401).json({
      success: false,
      code: 'INVALID_TOKEN',
      error: `Unauthorized: ${message}`,
      correlationId,
    });
    return;
  }

  try {
    const email = (decoded.email || '').trim().toLowerCase();
    const emailVerified = decoded.email_verified === true;
    const now = new Date().toISOString();

    const readDocForSession = async (
      col: 'admin_users' | 'users' | 'clients',
      allowForbiddenAsNull: boolean
    ): Promise<Record<string, unknown> | null> => {
      try {
        return await firestoreGetDoc(col, decoded.uid, idToken);
      } catch (err) {
        if (allowForbiddenAsNull && err instanceof FirestoreRestError && err.status === 403) {
          return null;
        }
        throw err;
      }
    };

    // 1. Check admin_users first (Super Admin & Departmental Staff)
    let adminDoc = await readDocForSession('admin_users', true);

    if (!adminDoc && email && emailVerified && serverConfig.bootstrapSuperAdminEmails.includes(email)) {
      const bootstrapPayload = {
        uid: decoded.uid,
        email,
        displayName: decoded.name || 'Platform Super Administrator',
        emailVerified: true,
        phoneVerified: false,
        primaryDepartment: 'all',
        role: 'SUPER_ADMIN',
        status: 'active',
        departments: [...VALID_DEPARTMENTS],
        actions: [...VALID_PERMISSIONS],
        mfaEnabled: false,
        failedAttempts: 0,
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
        createdBy: 'system_bootstrap',
      };
      adminDoc = await firestoreSetDoc('admin_users', decoded.uid, bootstrapPayload, idToken).catch(
        () => bootstrapPayload
      );
    }

    if (adminDoc) {
      const adminRole = String(adminDoc.role || '');
      const isSuper = adminRole === 'SUPER_ADMIN';
      const departments = Array.isArray(adminDoc.departments)
        ? (adminDoc.departments as string[])
        : [];
      const primaryDept = isSuper
        ? 'all'
        : String(adminDoc.primaryDepartment || departments[0] || '');
      const permissions = Array.isArray(adminDoc.actions) ? (adminDoc.actions as string[]) : [];
      const accountStatus = String(adminDoc.status || 'inactive');

      if (!emailVerified) {
        res.json({
          success: false,
          role: isSuper ? 'super_admin' : 'staff',
          department: primaryDept,
          permissions,
          accountStatus: 'email_unverified',
          emailVerified: false,
          redirectTo: '/login',
          error: 'Verify your email address before accessing administrator or staff workspaces.',
          profile: adminDoc,
        });
        return;
      }

      if (typeof adminDoc.sessionRevokedAt === 'string' && adminDoc.sessionRevokedAt) {
        const revokedMs = new Date(adminDoc.sessionRevokedAt).getTime();
        const authTimeMs = Number(decoded.auth_time || 0) * 1000;
        if (authTimeMs > 0 && authTimeMs < revokedMs) {
          res.status(401).json({
            success: false,
            code: 'SESSION_REVOKED',
            error: 'Your session was revoked by the Super Administrator. Please sign in again.',
            correlationId,
          });
          return;
        }
      }

      if (accountStatus === 'pending_verification' || adminDoc.accessStatus === 'inactive') {
        res.json({
          success: false,
          role: isSuper ? 'super_admin' : 'staff',
          department: primaryDept,
          permissions,
          accountStatus: 'pending_verification',
          verificationStatus: String(adminDoc.verificationStatus || 'pending_verification'),
          accessStatus: String(adminDoc.accessStatus || 'inactive'),
          emailVerified,
          redirectTo: '/login',
          error: 'Your staff account is pending Super Administrator verification.',
          profile: adminDoc,
        });
        return;
      }

      if (accountStatus !== 'active' || adminDoc.accessStatus === 'blocked') {
        res.json({
          success: false,
          role: isSuper ? 'super_admin' : 'staff',
          department: primaryDept,
          permissions,
          accountStatus,
          verificationStatus:
            typeof adminDoc.verificationStatus === 'string' ? adminDoc.verificationStatus : undefined,
          accessStatus:
            typeof adminDoc.accessStatus === 'string' ? adminDoc.accessStatus : undefined,
          rejectionReason:
            typeof adminDoc.rejectionReason === 'string' ? adminDoc.rejectionReason : undefined,
          emailVerified,
          redirectTo: '/login',
          error:
            accountStatus === 'rejected'
              ? 'Your staff account registration was rejected by the Super Administrator.'
              : `Staff account status is '${accountStatus}'. Access is restricted.`,
          profile: adminDoc,
        });
        return;
      }

      void firestorePatchFields(
        'admin_users',
        decoded.uid,
        { lastLoginAt: now, updatedAt: now },
        idToken
      ).catch(() => undefined);

      dispatchThrottledLoginAlert({
        uid: decoded.uid,
        email,
        displayName: String(adminDoc.displayName || decoded.name || 'Administrator'),
        recipientType: 'admin',
        portalUrl: `${OFFICIAL_PLATFORM_URL}/${isSuper ? 'control-centre' : `staff/${primaryDept}`}`,
        idToken,
      });

      res.json({
        success: true,
        role: isSuper ? 'super_admin' : 'staff',
        department: primaryDept,
        departments,
        permissions,
        accountStatus: 'active',
        emailVerified: true,
        redirectTo: isSuper ? '/control-centre' : `/staff/${primaryDept}`,
        profile: adminDoc,
      });
      return;
    }

    // 2. Check marketplace users collection (Clients, Workers, & Hybrid)
    const userDoc = await readDocForSession('users', false);
    if (userDoc) {
      const rawAccountType = String(userDoc.accountType || userDoc.role || 'worker').toLowerCase();
      const isHybrid = rawAccountType === 'hybrid';
      const role: 'client' | 'worker' = rawAccountType === 'client' ? 'client' : 'worker';
      const canonicalStatus = resolveCanonicalAccountStatus(userDoc);
      const clientDoc =
        role === 'client' || isHybrid
          ? await readDocForSession('clients', true).catch(() => null)
          : null;

      if (!emailVerified) {
        res.json({
          success: false,
          role,
          department: null,
          permissions: [],
          accountStatus: 'email_unverified',
          canonicalStatus,
          requestedAccountType:
            (userDoc.requestedAccountType as 'client' | 'worker' | 'hybrid' | undefined) ||
            (rawAccountType as 'client' | 'worker' | 'hybrid'),
          registrationDate:
            typeof userDoc.registrationDate === 'string'
              ? userDoc.registrationDate
              : String(userDoc.createdAt || ''),
          verificationStatus: String(userDoc.verificationStatus || 'pending'),
          emailVerified: false,
          redirectTo: '/login',
          error: 'Please verify your email address before accessing your workspace.',
          profile: userDoc,
          clientProfile: clientDoc,
        });
        return;
      }

      if (!isApprovedAccountDoc(userDoc)) {
        if (userDoc.emailVerified !== true) {
          void firestorePatchFields(
            'users',
            decoded.uid,
            { emailVerified: true, emailVerifiedSyncedAt: now, updatedAt: now },
            idToken
          ).catch(() => undefined);
        }
        if (clientDoc && clientDoc.emailVerified !== true) {
          void firestorePatchFields(
            'clients',
            decoded.uid,
            { emailVerified: true, emailVerifiedSyncedAt: now, updatedAt: now },
            idToken
          ).catch(() => undefined);
        }
        const statusMsg =
          canonicalStatus === 'PENDING_VERIFICATION'
            ? 'Your account is awaiting email or identity verification before workspace access is enabled.'
            : canonicalStatus === 'PENDING_APPROVAL' || canonicalStatus === 'PENDING_REVIEW'
              ? 'Your registration has been received and is pending administrator approval before workspace access is enabled.'
              : canonicalStatus === 'INFO_REQUESTED'
                ? 'An administrator requested additional information before approving your account.'
                : canonicalStatus === 'RESTRICTED'
                  ? 'Your account currently has limited access while under review. Contact SWAS TASKS support for details.'
                  : canonicalStatus === 'REJECTED'
                    ? 'Your account registration was not approved by administration.'
                    : 'Your account is currently suspended. Contact SWAS TASKS support for assistance.';
        res.json({
          success: false,
          role,
          department: null,
          permissions: [],
          accountStatus: canonicalStatus,
          canonicalStatus,
          requestedAccountType:
            (userDoc.requestedAccountType as 'client' | 'worker' | 'hybrid' | undefined) ||
            (rawAccountType as 'client' | 'worker' | 'hybrid'),
          registrationDate:
            typeof userDoc.registrationDate === 'string'
              ? userDoc.registrationDate
              : String(userDoc.createdAt || ''),
          verificationStatus: String(userDoc.verificationStatus || 'pending'),
          rejectionReason:
            typeof userDoc.rejectionReason === 'string' ? userDoc.rejectionReason : undefined,
          reviewReason:
            typeof userDoc.reviewReason === 'string' ? userDoc.reviewReason : undefined,
          infoRequestMessage:
            typeof userDoc.infoRequestMessage === 'string' ? userDoc.infoRequestMessage : undefined,
          infoResponseMessage:
            typeof userDoc.infoResponseMessage === 'string' ? userDoc.infoResponseMessage : undefined,
          emailVerified,
          redirectTo: '/login',
          error: statusMsg,
          profile: userDoc,
          clientProfile: clientDoc,
        });
        return;
      }

      const userPatch: Record<string, unknown> = {
        lastLoginAt: now,
        updatedAt: now,
        emailVerified: true,
        ...(userDoc.emailVerified !== true ? { emailVerifiedSyncedAt: now } : {}),
      };
      if (userDoc.verificationStatus !== 'verified') {
        userPatch.verificationStatus = 'verified';
      }
      if (!userDoc.accountStatus) {
        userPatch.accountStatus = 'APPROVED';
      }
      void firestorePatchFields('users', decoded.uid, userPatch, idToken).catch(() => undefined);

      if (clientDoc && (clientDoc.verificationStatus !== 'verified' || clientDoc.emailVerified !== true)) {
        void firestorePatchFields(
          'clients',
          decoded.uid,
          {
            verificationStatus: 'verified',
            emailVerified: true,
            ...(clientDoc.emailVerified !== true ? { emailVerifiedSyncedAt: now } : {}),
            updatedAt: now,
          },
          idToken
        ).catch(() => undefined);
      }

      let finalUserDoc = userDoc;
      let finalClientDoc = clientDoc;
      if (role === 'client' || isHybrid) {
        const ensuredRef = await Promise.race([
          ensureClientReferralProfile({
            uid: decoded.uid,
            fullName: String(clientDoc?.name || userDoc.fullName || decoded.name || 'SWAS Client'),
            idToken,
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
        ]).catch(() => null);
        if (ensuredRef) {
          finalUserDoc = { ...userDoc, referralCode: ensuredRef.referralCode };
          if (clientDoc) {
            finalClientDoc = { ...clientDoc, referralCode: ensuredRef.referralCode };
          }
        }
      }

      dispatchThrottledLoginAlert({
        uid: decoded.uid,
        email: email || String(userDoc.email || ''),
        displayName: String(userDoc.fullName || decoded.name || 'Member'),
        recipientType: role,
        portalUrl: `${OFFICIAL_PLATFORM_URL}/${role === 'client' ? 'client' : 'worker'}/dashboard`,
        idToken,
      });

      res.json({
        success: true,
        role,
        department: null,
        permissions: [],
        accountStatus: 'active',
        canonicalStatus: 'APPROVED',
        requestedAccountType:
          (finalUserDoc.requestedAccountType as 'client' | 'worker' | 'hybrid' | undefined) ||
          (rawAccountType as 'client' | 'worker' | 'hybrid'),
        registrationDate:
          typeof finalUserDoc.registrationDate === 'string'
            ? finalUserDoc.registrationDate
            : String(finalUserDoc.createdAt || ''),
        verificationStatus: 'verified',
        emailVerified: true,
        redirectTo: role === 'client' ? '/client/dashboard' : '/worker/dashboard',
        profile: { ...finalUserDoc, verificationStatus: 'verified' },
        clientProfile: finalClientDoc ? { ...finalClientDoc, verificationStatus: 'verified' } : null,
      });
      return;
    }

    // 3. Fallback check clients collection in case a client record exists without users/{uid}
    const orphanClient = await readDocForSession('clients', true);
    if (orphanClient) {
      const canonicalStatus = resolveCanonicalAccountStatus(orphanClient);
      const isApproved = isApprovedAccountDoc(orphanClient);
      if (!emailVerified) {
        res.json({
          success: false,
          role: 'client',
          department: null,
          permissions: [],
          accountStatus: 'email_unverified',
          canonicalStatus,
          requestedAccountType: 'client',
          registrationDate:
            typeof orphanClient.registrationDate === 'string'
              ? orphanClient.registrationDate
              : String(orphanClient.createdAt || ''),
          verificationStatus: String(orphanClient.verificationStatus || 'pending'),
          emailVerified: false,
          redirectTo: '/login',
          error: 'Please verify your email address before accessing your workspace.',
          profile: {
            uid: decoded.uid,
            email: String(orphanClient.email || email),
            fullName: String(orphanClient.name || decoded.name || 'Client'),
            accountType: 'client',
            role: 'client',
            status: String(orphanClient.status || 'pending'),
            accountStatus: canonicalStatus,
            verificationStatus: String(orphanClient.verificationStatus || 'pending'),
            createdAt: String(orphanClient.createdAt || now),
            updatedAt: String(orphanClient.updatedAt || now),
          },
          clientProfile: orphanClient,
        });
        return;
      }

      if (orphanClient.emailVerified !== true || (isApproved && orphanClient.verificationStatus !== 'verified')) {
        void firestorePatchFields(
          'clients',
          decoded.uid,
          {
            emailVerified: true,
            ...(orphanClient.emailVerified !== true ? { emailVerifiedSyncedAt: now } : {}),
            ...(isApproved ? { verificationStatus: 'verified' } : {}),
            updatedAt: now,
          },
          idToken
        ).catch(() => undefined);
      }

      res.json({
        success: isApproved,
        role: 'client',
        department: null,
        permissions: [],
        accountStatus: isApproved ? 'active' : canonicalStatus,
        canonicalStatus,
        requestedAccountType: 'client',
        registrationDate:
          typeof orphanClient.registrationDate === 'string'
            ? orphanClient.registrationDate
            : String(orphanClient.createdAt || ''),
        verificationStatus: isApproved ? 'verified' : String(orphanClient.verificationStatus || 'pending'),
        rejectionReason:
          typeof orphanClient.rejectionReason === 'string' ? orphanClient.rejectionReason : undefined,
        reviewReason:
          typeof orphanClient.reviewReason === 'string' ? orphanClient.reviewReason : undefined,
        infoRequestMessage:
          typeof orphanClient.infoRequestMessage === 'string'
            ? orphanClient.infoRequestMessage
            : undefined,
        infoResponseMessage:
          typeof orphanClient.infoResponseMessage === 'string'
            ? orphanClient.infoResponseMessage
            : undefined,
        emailVerified: true,
        redirectTo: isApproved ? '/client/dashboard' : '/login',
        error: isApproved
          ? undefined
          : canonicalStatus === 'PENDING_REVIEW'
            ? 'Your client registration is pending administrator review.'
            : canonicalStatus === 'INFO_REQUESTED'
              ? 'An administrator requested additional information for your client account.'
              : canonicalStatus === 'REJECTED'
                ? 'Your client account application was rejected.'
                : 'Your client account is currently suspended.',
        profile: {
          uid: decoded.uid,
          email: String(orphanClient.email || email),
          fullName: String(orphanClient.name || decoded.name || 'Client'),
          accountType: 'client',
          role: 'client',
          status: String(orphanClient.status || 'pending'),
          accountStatus: canonicalStatus,
          verificationStatus: isApproved ? 'verified' : String(orphanClient.verificationStatus || 'pending'),
          createdAt: String(orphanClient.createdAt || now),
          updatedAt: String(orphanClient.updatedAt || now),
        },
        clientProfile: orphanClient,
      });
      return;
    }

    // 4. Authenticated in Firebase Auth, no profile yet -> guide to public registration
    res.json({
      success: false,
      code: 'PROFILE_MISSING',
      role: 'unregistered',
      department: null,
      permissions: [],
      accountStatus: 'unregistered',
      emailVerified,
      email,
      displayName: decoded.name || '',
      redirectTo: '/register',
      error: 'No SWAS TASKS profile found for this login. Complete public registration as a Client or Worker.',
      correlationId,
    });
  } catch (err) {
    if (err instanceof FirestoreRestError) {
      if (err.isQuotaExceeded || err.status === 429) {
        console.error(
          `[resolve-account] [${correlationId}] step=firestore_lookup collection=${err.collectionName} status=429 quota_exceeded=true`
        );
        res.status(429).json({
          success: false,
          code: 'FIRESTORE_QUOTA_EXCEEDED',
          retryable: true,
          error: 'Account service is temporarily busy due to database quota limits. Please retry shortly.',
          correlationId,
        });
        return;
      }
      if (err.status === 403) {
        console.error(
          `[resolve-account] [${correlationId}] step=firestore_lookup collection=${err.collectionName} status=403`
        );
        res.status(403).json({
          success: false,
          code: 'FIRESTORE_PERMISSION_DENIED',
          retryable: false,
          error: 'Access to your account profile was denied by database security rules. Contact support if this persists.',
          correlationId,
        });
        return;
      }
      if (err.isTimeout || err.status >= 500) {
        console.error(
          `[resolve-account] [${correlationId}] step=firestore_lookup collection=${err.collectionName} status=${err.status} timeout=${err.isTimeout}`
        );
        res.status(503).json({
          success: false,
          code: err.isTimeout ? 'FIRESTORE_TIMEOUT' : 'SERVICE_UNAVAILABLE',
          retryable: true,
          error: 'Unable to reach account records right now. Please retry in a moment.',
          correlationId,
        });
        return;
      }
    }
    const message = err instanceof Error ? err.message : 'Session verification error.';
    console.error(`[resolve-account] [${correlationId}] step=account_lookup status=503 reason=${message.slice(0, 120)}`);
    res.status(503).json({
      success: false,
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
      error: 'Unable to verify account profile right now. Please retry shortly.',
      correlationId,
    });
  }
});

const publicRegisterSchema = z.object({
  accountType: z.enum(['client', 'worker', 'hybrid']),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(5).max(32),
  phoneNumber: z.string().trim().min(5).max(32).optional(),
  countryCode: z.string().trim().min(1).max(8).optional(),
  country: z.string().trim().min(2).max(80),
  region: z.string().trim().min(1).max(100),
  town: z.string().trim().min(1).max(100),
  businessName: z.string().trim().max(160).optional().default(''),
  businessDescription: z.string().trim().max(1000).optional().default(''),
  accountTier: z.enum(['individual', 'business', 'enterprise']).optional().default('individual'),
  professionalTitle: z.string().trim().max(140).optional().default(''),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
  experience: z.string().trim().max(160).optional().default(''),
  specialization: z.string().trim().max(160).optional().default(''),
  portfolioUrl: z.string().trim().max(500).optional().default(''),
  referralCode: z.string().trim().max(64).optional().default(''),
  acceptedTerms: z.literal(true),
});

v1Router.post('/public/register', authAttemptRateLimiter, async (req, res: Response) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authorization Bearer token required.' });
    return;
  }

  const parsed = publicRegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Please complete all required registration fields and select Client or Worker.',
      details: parsed.error.flatten(),
    });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();

  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const email = (decoded.email || '').trim().toLowerCase();
    if (!email) {
      res.status(400).json({ error: 'Authenticated Firebase user is missing an email address.' });
      return;
    }

    const publicSettings = await firestoreGetDoc('platform_settings', 'public').catch(() => null);
    if (publicSettings?.maintenanceMode === true) {
      res.status(503).json({
        error: 'SWAS TASKS is currently undergoing scheduled maintenance. Registration is temporarily paused.',
        code: 'MAINTENANCE_MODE',
      });
      return;
    }
    if (publicSettings?.registrationOpen === false) {
      const customMsg =
        typeof publicSettings.registrationClosedMessage === 'string' &&
        publicSettings.registrationClosedMessage.trim()
          ? publicSettings.registrationClosedMessage.trim()
          : 'Public account registration is currently closed by SWAS TASKS administration. Existing members and staff can still sign in.';
      res.status(403).json({
        error: customMsg,
        code: 'REGISTRATION_CLOSED',
      });
      return;
    }
    if (parsed.data.accountType === 'client' && publicSettings?.allowClientRegistration === false) {
      res.status(403).json({ error: 'Client registrations are currently paused by administration.' });
      return;
    }
    if (parsed.data.accountType === 'worker' && publicSettings?.allowWorkerRegistration === false) {
      res.status(403).json({ error: 'Worker registrations are currently paused by administration.' });
      return;
    }

    const [existingAdmin, existingUser] = await Promise.all([
      firestoreGetDoc('admin_users', decoded.uid, idToken).catch(() => null),
      firestoreGetDoc('users', decoded.uid, idToken).catch(() => null),
    ]);
    if (existingAdmin) {
      res.status(409).json({
        error: 'This account is already registered as SWAS TASKS administrative staff.',
      });
      return;
    }
    if (existingUser) {
      res.status(409).json({
        error: 'An account already exists for this email. Please sign in instead.',
      });
      return;
    }

    const now = new Date().toISOString();
    const fullName = `${parsed.data.firstName} ${parsed.data.lastName}`.trim().slice(0, 140);
    const verificationStatus = decoded.email_verified ? 'verified' : 'pending';
    const accountType = parsed.data.accountType;

    const normalizedPhone = normalizeInternationalPhone(
      parsed.data.phoneNumber || parsed.data.phone,
      parsed.data.countryCode || '+254'
    );
    if (!normalizedPhone.ok) {
      res.status(400).json({
        error: normalizedPhone.error || 'Please enter a valid international phone number.',
      });
      return;
    }

    const userPayload: Record<string, unknown> = {
      uid: decoded.uid,
      email,
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      fullName,
      phone: normalizedPhone.e164,
      phoneNumber: normalizedPhone.e164,
      countryCode: normalizedPhone.countryCode,
      country: parsed.data.country,
      region: parsed.data.region,
      town: parsed.data.town,
      accountType,
      requestedAccountType: accountType,
      role: accountType,
      status: 'pending',
      accountStatus: 'PENDING_REVIEW',
      verificationStatus,
      emailVerified: Boolean(decoded.email_verified),
      activationStatus: 'pending',
      activationFee: 50,
      activationCurrency: 'KES',
      workplaceAccess: false,
      activationPaymentReference: null,
      registrationDate: now,
      rating: 0,
      completedTasks: 0,
      reportCount: 0,
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    };

    if (accountType === 'client') {
      userPayload.businessName = parsed.data.businessName;
    } else if (accountType === 'hybrid') {
      userPayload.businessName = parsed.data.businessName;
      userPayload.professionalTitle = parsed.data.professionalTitle;
      userPayload.skills = parsed.data.skills;
      userPayload.experience = parsed.data.experience;
      userPayload.specialization = parsed.data.specialization;
      userPayload.portfolioUrl = parsed.data.portfolioUrl;
    } else {
      userPayload.professionalTitle = parsed.data.professionalTitle;
      userPayload.skills = parsed.data.skills;
      userPayload.experience = parsed.data.experience;
      userPayload.specialization = parsed.data.specialization;
      userPayload.portfolioUrl = parsed.data.portfolioUrl;
    }

    let savedUser = await firestoreSetDoc('users', decoded.uid, userPayload, idToken);

    let savedClient: Record<string, unknown> | null = null;
    if (accountType === 'client' || accountType === 'hybrid') {
      savedClient = await firestoreSetDoc(
        'clients',
        decoded.uid,
        {
          clientId: decoded.uid,
          ownerUid: decoded.uid,
          name: fullName,
          companyName: parsed.data.businessName || fullName,
          email,
          phone: normalizedPhone.e164,
          phoneNumber: normalizedPhone.e164,
          countryCode: normalizedPhone.countryCode,
          country: parsed.data.country,
          region: parsed.data.region,
          town: parsed.data.town,
          businessDescription: parsed.data.businessDescription,
          accountTier: parsed.data.businessName ? parsed.data.accountTier : 'individual',
          status: 'pending',
          accountStatus: 'PENDING_REVIEW',
          verificationStatus,
          emailVerified: Boolean(decoded.email_verified),
          activationStatus: 'pending',
          activationFee: 50,
          activationCurrency: 'KES',
          workplaceAccess: false,
          activationPaymentReference: null,
          lastLoginAt: now,
          registrationDate: now,
          totalProjects: 0,
          openComplaints: 0,
          createdAt: now,
          updatedAt: now,
        },
        idToken
      );

      if (parsed.data.referralCode) {
        const attrRes = await attributeClientReferral({
          referredUid: decoded.uid,
          referredEmail: email,
          referredPhone: parsed.data.phone,
          referredName: fullName,
          referralCode: parsed.data.referralCode,
          idToken,
        }).catch(() => null);
        if (attrRes && attrRes.attributed) {
          savedUser = {
            ...savedUser,
            referredByCode: attrRes.referral.referralCode,
            referredByUid: attrRes.referral.referrerUid,
          };
          if (savedClient) {
            savedClient = {
              ...savedClient,
              referredByCode: attrRes.referral.referralCode,
              referredByUid: attrRes.referral.referrerUid,
            };
          }
        }
      }
    }

    await firestoreSetDoc(
      'wallets',
      decoded.uid,
      {
        walletId: decoded.uid,
        ownerUid: decoded.uid,
        ownerName: fullName,
        currency: 'KES',
        availableBalanceKes: 0,
        pendingEscrowKes: 0,
        totalEarnedKes: 0,
        updatedAt: now,
      },
      idToken
    );

    // Deterministic notification ID prevents duplicate registration notifications under concurrent retries
    const notifId = `ntf_reg_${decoded.uid}`;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: accountType === 'client' ? 'client_management' : 'user_management',
        type: accountType === 'client' ? 'client_registration' : 'user_registration',
        title:
          accountType === 'client'
            ? 'New Client Pending Approval'
            : accountType === 'hybrid'
              ? 'New Hybrid Account Pending Approval'
              : 'New Worker Pending Approval',
        message: `${fullName} (${email}) registered as ${accountType} from ${parsed.data.town}, ${parsed.data.country} and is awaiting administrator review.`,
        read: false,
        createdAt: now,
      },
      idToken
    ).catch(() => undefined);

    await recordAccountReviewDecision({
      idToken,
      targetUid: decoded.uid,
      targetEmail: email,
      targetName: fullName,
      targetRole: accountType,
      decision: 'registered',
      previousStatus: 'UNREGISTERED',
      newStatus: 'PENDING_REVIEW',
      reason: `Self-registration submitted (${accountType})`,
      actorUid: decoded.uid,
      actorEmail: email,
      actorRole: accountType,
      actorType: 'human',
    });

    await recordWorkflowAudit({
      idToken,
      category: accountType === 'client' ? 'client' : 'worker',
      actorId: decoded.uid,
      actorEmail: email,
      actorRole: accountType,
      actorType: 'human',
      action: 'PUBLIC_USER_REGISTERED',
      affectedRecord: `users/${decoded.uid}`,
      previousStatus: 'UNREGISTERED',
      newStatus: 'PENDING_REVIEW',
      reason: `Self-registration submitted for ${accountType} account review`,
      result: 'success',
      correlationId: (req as { correlationId?: string }).correlationId,
      metadata: {
        accountType,
        country: parsed.data.country,
        region: parsed.data.region,
        ...(parsed.data.referralCode ? { referralCodeAttempted: parsed.data.referralCode } : {}),
      },
    });

    const emailRecipientType: 'client' | 'worker' = accountType === 'client' ? 'client' : 'worker';

    void triggerAutomaticWorkflowEmail({
      toEmail: email,
      recipientName: fullName,
      recipientUid: decoded.uid,
      recipientType: emailRecipientType,
      department: 'user_management',
      eventType: 'account_pending_review',
      subject: `SWAS TASKS – Registration Received (${parsed.data.firstName})`,
      title: 'Registration Received — Pending Administrator Review',
      greeting: `Hello ${fullName},`,
      bodyText: `Thank you for registering with SWAS TASKS as a ${accountType}. Your account is currently PENDING_REVIEW by our Administration team. You will receive an email update as soon as your account is approved or if additional clarification is requested.`,
      ctaLabel: 'Check Registration Status',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/login`,
      vars: {
        DISPLAY_NAME: fullName,
        EMAIL: email,
        INVITATION_ROLE: accountType,
        LINK: `${OFFICIAL_PLATFORM_URL}/login`,
      },
      sourceRecord: `users/${decoded.uid}`,
      idempotencyKey: `acct_pending_review_${decoded.uid}`,
      triggeredByUid: decoded.uid,
      triggeredByEmail: email,
      idToken,
    }).catch(() => undefined);

    // Notify Super Admins / User Management reviewers if active admin session token is cached
    const cachedToken = getCachedAdminIdToken();
    if (cachedToken) {
      void listActiveReviewAdmins(cachedToken)
        .then((admins) => {
          for (const adm of admins.slice(0, 5)) {
            const adminEmail = typeof adm.email === 'string' ? adm.email : '';
            if (!adminEmail || !adminEmail.includes('@')) continue;
            void triggerAutomaticWorkflowEmail({
              toEmail: adminEmail,
              recipientName: String(adm.displayName || 'Administrator'),
              recipientUid: String(adm.uid || ''),
              recipientType: 'admin',
              department: 'user_management',
              eventType: 'admin_pending_registration_alert',
              subject: `SWAS TASKS Control Centre – New Registration Pending Review (${fullName})`,
              title: 'New Account Awaiting Review',
              greeting: `Hello ${String(adm.displayName || 'Administrator')},`,
              bodyText: `${fullName} (${email}) registered as a ${accountType} from ${parsed.data.town}, ${parsed.data.country} and requires account approval in the Control Centre.`,
              ctaLabel: 'Open Account Approvals',
              ctaUrl: `${OFFICIAL_PLATFORM_URL}/control-centre#/user_management/account_approvals`,
              vars: {
                DISPLAY_NAME: String(adm.displayName || 'Administrator'),
                EMAIL: email,
                INVITATION_ROLE: accountType,
                LINK: `${OFFICIAL_PLATFORM_URL}/control-centre#/user_management/account_approvals`,
              },
              sourceRecord: `users/${decoded.uid}`,
              idempotencyKey: `admin_pending_reg_${decoded.uid}_${String(adm.uid || adminEmail)}`,
              triggeredByUid: decoded.uid,
              triggeredByEmail: email,
              idToken: cachedToken,
            }).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }

    res.status(201).json({
      success: true,
      pendingReview: true,
      accountStatus: 'PENDING_REVIEW',
      role: accountType,
      redirectTo: '/login',
      profile: savedUser,
      clientProfile: savedClient,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Public registration failed.';
    res.status(500).json({ error: message });
  }
});

const reviewResponseSchema = z.object({
  message: z.string().trim().min(5).max(1500),
});

v1Router.post('/auth/submit-review-response', authAttemptRateLimiter, async (req, res: Response) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authorization Bearer token required.' });
    return;
  }
  const parsed = reviewResponseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a clear response message (at least 5 characters).' });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const [userDoc, clientDoc] = await Promise.all([
      firestoreGetDoc('users', decoded.uid, idToken).catch(() => null),
      firestoreGetDoc('clients', decoded.uid, idToken).catch(() => null),
    ]);
    if (!userDoc && !clientDoc) {
      res.status(404).json({ error: 'Account record not found.' });
      return;
    }
    const primary = userDoc || clientDoc;
    const prevStatus = resolveCanonicalAccountStatus(primary);
    if (prevStatus !== 'INFO_REQUESTED' && prevStatus !== 'PENDING_REVIEW') {
      res.status(409).json({
        error: `Account status is currently '${prevStatus}'. Additional information can only be submitted during review.`,
      });
      return;
    }
    const now = new Date().toISOString();
    const patch = {
      status: 'pending',
      accountStatus: 'PENDING_REVIEW',
      infoResponseMessage: parsed.data.message,
      infoRespondedAt: now,
      updatedAt: now,
    };
    const updatedUser = userDoc
      ? await firestorePatchFields('users', decoded.uid, patch, idToken)
      : null;
    const updatedClient = clientDoc
      ? await firestorePatchFields('clients', decoded.uid, patch, idToken).catch(() => null)
      : null;

    const rawAcct = String(
      userDoc?.accountType || userDoc?.role || (clientDoc ? 'client' : 'worker')
    ).toLowerCase();
    const targetRole: 'worker' | 'client' | 'hybrid' =
      rawAcct === 'hybrid' ? 'hybrid' : rawAcct === 'client' ? 'client' : 'worker';
    const email = String(userDoc?.email || clientDoc?.email || decoded.email || '').toLowerCase();
    const fullName = String(userDoc?.fullName || clientDoc?.name || decoded.name || 'Member');

    await recordAccountReviewDecision({
      idToken,
      targetUid: decoded.uid,
      targetEmail: email,
      targetName: fullName,
      targetRole,
      decision: 'info_submitted',
      previousStatus: prevStatus,
      newStatus: 'PENDING_REVIEW',
      messageToUser: parsed.data.message,
      actorUid: decoded.uid,
      actorEmail: email,
      actorRole: targetRole,
      actorType: 'human',
    });

    await recordWorkflowAudit({
      idToken,
      category: targetRole === 'client' ? 'client' : 'user',
      actorId: decoded.uid,
      actorEmail: email,
      actorRole: targetRole,
      actorType: 'human',
      action: 'ACCOUNT_INFO_RESUBMITTED',
      affectedRecord: `users/${decoded.uid}`,
      previousStatus: prevStatus,
      newStatus: 'PENDING_REVIEW',
      reason: parsed.data.message.slice(0, 300),
      result: 'success',
      correlationId: (req as { correlationId?: string }).correlationId,
    });

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: targetRole === 'client' ? 'client_management' : 'user_management',
        type: targetRole === 'client' ? 'client_registration' : 'user_registration',
        title: 'Applicant Submitted Clarification',
        message: `${fullName} (${email}) responded to the additional information request and returned to PENDING_REVIEW.`,
        read: false,
        createdAt: now,
      },
      idToken
    ).catch(() => undefined);

    res.json({
      success: true,
      accountStatus: 'PENDING_REVIEW',
      profile: updatedUser,
      clientProfile: updatedClient,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to submit clarification response.',
    });
  }
});

// Public Published Tasks & Active Categories (Strict published/open_for_proposals only, zero PII, zero fake samples)
v1Router.get('/public/tasks', async (req, res: Response) => {
  try {
    const categoryFilter =
      typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';
    const searchFilter = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const taskIdFilter = typeof req.query.taskId === 'string' ? req.query.taskId.trim() : '';
    const minBudgetRaw = typeof req.query.minBudget === 'string' ? Number(req.query.minBudget) : NaN;
    const maxBudgetRaw = typeof req.query.maxBudget === 'string' ? Number(req.query.maxBudget) : NaN;
    const skillFilterRaw = typeof req.query.skills === 'string' ? req.query.skills.trim().toLowerCase() : '';
    const deadlineBeforeRaw = typeof req.query.deadlineBefore === 'string' ? req.query.deadlineBefore.trim() : '';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort.trim().toLowerCase() : 'newest';

    if (taskIdFilter) {
      if (!validateSafeId(taskIdFilter)) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      const doc = await firestoreGetDoc('tasks', taskIdFilter).catch(() => null);
      if (!doc || !isTaskPubliclyListable(doc)) {
        res.status(404).json({ error: 'Published task not found.' });
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
      res.json({ tasks: [buildSanitizedPublicTask(doc)] });
      return;
    }

    const [publishedTasks, openProposalTasks] = await Promise.all([
      firestoreQueryByField('tasks', 'status', 'EQUAL', 'published', undefined, 100).catch(() => []),
      firestoreQueryByField('tasks', 'status', 'EQUAL', 'open_for_proposals', undefined, 100).catch(() => []),
    ]);

    const deduped = new Map<string, Record<string, unknown>>();
    for (const row of [...publishedTasks, ...openProposalTasks]) {
      const tid = String(row.taskId || row.id || '');
      if (tid) deduped.set(tid, row);
    }

    const requiredSkills = skillFilterRaw
      ? skillFilterRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const deadlineBeforeMs = deadlineBeforeRaw ? Date.parse(deadlineBeforeRaw) : NaN;

    const sanitized = Array.from(deduped.values())
      .filter((t) => isTaskPubliclyListable(t))
      .map((t) => buildSanitizedPublicTask(t))
      .filter((t) => {
        if (!t.taskId || !t.title) return false;
        if (categoryFilter && t.category.toLowerCase() !== categoryFilter) return false;
        if (Number.isFinite(minBudgetRaw) && t.budgetKes < minBudgetRaw) return false;
        if (Number.isFinite(maxBudgetRaw) && maxBudgetRaw > 0 && t.budgetKes > maxBudgetRaw) return false;
        if (requiredSkills.length > 0) {
          const haySkills = `${t.skills.join(' ')} ${t.title} ${t.description}`.toLowerCase();
          if (!requiredSkills.some((sk) => haySkills.includes(sk))) return false;
        }
        if (Number.isFinite(deadlineBeforeMs) && t.deadline) {
          const tMs = Date.parse(t.deadline);
          if (Number.isFinite(tMs) && tMs > deadlineBeforeMs) return false;
        }
        if (searchFilter) {
          const hay = `${t.title} ${t.description} ${t.category} ${t.skills.join(' ')}`.toLowerCase();
          if (!hay.includes(searchFilter)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'budget_high') return b.budgetKes - a.budgetKes;
        if (sortBy === 'budget_low') return a.budgetKes - b.budgetKes;
        if (sortBy === 'deadline_soon') {
          const ad = a.deadline ? Date.parse(a.deadline) : Number.MAX_SAFE_INTEGER;
          const bd = b.deadline ? Date.parse(b.deadline) : Number.MAX_SAFE_INTEGER;
          return (Number.isFinite(ad) ? ad : Number.MAX_SAFE_INTEGER) - (Number.isFinite(bd) ? bd : Number.MAX_SAFE_INTEGER);
        }
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });

    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json({ tasks: sanitized });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load published tasks.',
    });
  }
});

v1Router.get('/public/tasks/:taskId', async (req, res: Response) => {
  const taskId = String(req.params.taskId || '').trim();
  if (!validateSafeId(taskId)) {
    res.status(400).json({ error: 'Invalid task ID.' });
    return;
  }
  try {
    const doc = await firestoreGetDoc('tasks', taskId).catch(() => null);
    if (!doc || !isTaskPubliclyListable(doc)) {
      res.status(404).json({ error: 'Published task not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json({ task: buildSanitizedPublicTask(doc) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load published task.',
    });
  }
});

v1Router.get('/public/categories', async (_req, res: Response) => {
  try {
    const categories = await firestoreQueryByField(
      'task_categories',
      'active',
      'EQUAL',
      true,
      undefined,
      100
    );
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json({ categories });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load task categories.',
    });
  }
});

interface VerifiedPublicPrincipal {
  uid: string;
  email: string;
  role: 'client' | 'worker';
  accountType: 'client' | 'worker' | 'hybrid';
  isClientEligible: boolean;
  isWorkerEligible: boolean;
  fullName: string;
  idToken: string;
  userDoc: Record<string, unknown>;
}

async function authenticatePublicUser(req: express.Request): Promise<
  { ok: true; user: VerifiedPublicPrincipal } | { ok: false; status: number; error: string }
> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authorization token.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { ok: false, status: 401, error: 'Empty authorization token.' };
  }
  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const userDoc = await firestoreGetDoc('users', decoded.uid, idToken);
    if (!userDoc) {
      return { ok: false, status: 403, error: 'Account profile not found. Please register first.' };
    }
    if (String(userDoc.status || '') !== 'active') {
      return {
        ok: false,
        status: 403,
        error: `Account status is '${String(userDoc.status)}'. Action not permitted.`,
      };
    }
    const rawAcct = String(userDoc.accountType || userDoc.role || 'worker').toLowerCase();
    const accountType: 'client' | 'worker' | 'hybrid' =
      rawAcct === 'hybrid' ? 'hybrid' : rawAcct === 'client' ? 'client' : 'worker';
    const role: 'client' | 'worker' = accountType === 'client' ? 'client' : 'worker';
    return {
      ok: true,
      user: {
        uid: decoded.uid,
        email: (decoded.email || String(userDoc.email || '')).toLowerCase(),
        role,
        accountType,
        isClientEligible: accountType === 'client' || accountType === 'hybrid',
        isWorkerEligible: accountType === 'worker' || accountType === 'hybrid',
        fullName: String(userDoc.fullName || decoded.name || 'User'),
        idToken,
        userDoc,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid token',
    };
  }
}

const updatePublicProfileSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  phone: z.string().trim().min(5).max(32).optional(),
  phoneNumber: z.string().trim().min(5).max(32).optional(),
  countryCode: z.string().trim().min(1).max(8).optional(),
  country: z.string().trim().min(2).max(80).optional(),
  region: z.string().trim().min(1).max(100).optional(),
  town: z.string().trim().min(1).max(100).optional(),
  businessName: z.string().trim().max(160).optional(),
  businessDescription: z.string().trim().max(1000).optional(),
  professionalTitle: z.string().trim().max(140).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  experience: z.string().trim().max(160).optional(),
  specialization: z.string().trim().max(160).optional(),
  portfolioUrl: z.string().trim().max(500).optional(),
});

v1Router.patch('/marketplace/profile', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = updatePublicProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update payload.', details: parsed.error.flatten() });
    return;
  }
  const { user } = authRes;
  const now = new Date().toISOString();
  try {
    const first = parsed.data.firstName ?? String(user.userDoc.firstName || '');
    const last = parsed.data.lastName ?? String(user.userDoc.lastName || '');
    const fullName = `${first} ${last}`.trim() || user.fullName;

    const patch: Record<string, unknown> = {
      updatedAt: now,
    };
    if (parsed.data.firstName !== undefined) patch.firstName = parsed.data.firstName;
    if (parsed.data.lastName !== undefined) patch.lastName = parsed.data.lastName;
    if (parsed.data.firstName !== undefined || parsed.data.lastName !== undefined) {
      patch.fullName = fullName.slice(0, 140);
    }

    const rawPhoneInput = parsed.data.phoneNumber ?? parsed.data.phone;
    if (rawPhoneInput !== undefined) {
      const normalized = normalizeInternationalPhone(
        rawPhoneInput,
        parsed.data.countryCode || String(user.userDoc.countryCode || '+254')
      );
      if (!normalized.ok) {
        res.status(400).json({ error: normalized.error || 'Invalid phone number format.' });
        return;
      }
      patch.phone = normalized.e164;
      patch.phoneNumber = normalized.e164;
      patch.countryCode = normalized.countryCode;
    } else if (parsed.data.countryCode !== undefined) {
      patch.countryCode = parsed.data.countryCode;
    }

    if (parsed.data.country !== undefined) patch.country = parsed.data.country;
    if (parsed.data.region !== undefined) patch.region = parsed.data.region;
    if (parsed.data.town !== undefined) patch.town = parsed.data.town;
    if (user.isClientEligible) {
      if (parsed.data.businessName !== undefined) patch.businessName = parsed.data.businessName;
    }
    if (user.isWorkerEligible) {
      if (parsed.data.professionalTitle !== undefined) patch.professionalTitle = parsed.data.professionalTitle;
      if (parsed.data.skills !== undefined) patch.skills = parsed.data.skills;
      if (parsed.data.experience !== undefined) patch.experience = parsed.data.experience;
      if (parsed.data.specialization !== undefined) patch.specialization = parsed.data.specialization;
      if (parsed.data.portfolioUrl !== undefined) patch.portfolioUrl = parsed.data.portfolioUrl;
    }

    const updatedUser = await firestorePatchFields('users', user.uid, patch, user.idToken);
    if (user.isClientEligible) {
      const clientPatch: Record<string, unknown> = { updatedAt: now };
      if (patch.fullName) clientPatch.name = patch.fullName;
      if (parsed.data.businessName !== undefined) clientPatch.companyName = parsed.data.businessName;
      if (parsed.data.businessDescription !== undefined) {
        clientPatch.businessDescription = parsed.data.businessDescription;
      }
      if (patch.phone !== undefined) clientPatch.phone = patch.phone;
      if (patch.phoneNumber !== undefined) clientPatch.phoneNumber = patch.phoneNumber;
      if (patch.countryCode !== undefined) clientPatch.countryCode = patch.countryCode;
      if (parsed.data.country !== undefined) clientPatch.country = parsed.data.country;
      if (parsed.data.region !== undefined) clientPatch.region = parsed.data.region;
      if (parsed.data.town !== undefined) clientPatch.town = parsed.data.town;
      await firestorePatchFields('clients', user.uid, clientPatch, user.idToken).catch(() => undefined);
    }

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: user.role,
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'PUBLIC_PROFILE_UPDATED',
        affectedRecord: `users/${user.uid}`,
        result: 'success',
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    res.json({ profile: updatedUser });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Profile update failed.' });
  }
});

const createTaskSchema = z.object({
  title: z.string().trim().min(4).max(200),
  description: z.string().trim().min(10).max(5000),
  category: z.string().trim().min(2).max(80),
  skills: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
  budgetKes: z.number().min(100).max(50000000),
  deadline: z.string().trim().max(64).optional().default(''),
  expectedCompletionPeriod: z.string().trim().max(120).optional().default(''),
  requiredQualifications: z
    .union([z.string().trim().max(1000), z.array(z.string().trim().min(1).max(120)).max(20)])
    .optional(),
  paymentArrangement: z.enum(PAYMENT_ARRANGEMENTS).optional().default('post_approval'),
  expectedDeliveryFormat: z.string().trim().max(240).optional().default(''),
  additionalInstructions: z.string().trim().max(3000).optional().default(''),
  saveAsDraft: z.boolean().optional().default(false),
  referenceAttachments: z.array(z.record(z.string(), z.unknown())).max(20).optional().default([]),
});

v1Router.post('/marketplace/tasks', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  if (!user.isClientEligible) {
    res.status(403).json({ error: 'Only registered Client accounts can post tasks.' });
    return;
  }
  const parsed = createTaskSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid task details.', details: parsed.error.flatten() });
    return;
  }

  try {
    const [clientDoc, publicSettings] = await Promise.all([
      firestoreGetDoc('clients', user.uid, user.idToken).catch(() => null),
      firestoreGetDoc('platform_settings', 'public').catch(() => null),
    ]);
    if (clientDoc && clientDoc.status !== 'active') {
      res.status(403).json({ error: 'Your client account is not currently cleared to publish tasks.' });
      return;
    }

    const requireModeration = publicSettings?.requireTaskModeration === true;
    const status = parsed.data.saveAsDraft
      ? 'draft'
      : requireModeration
      ? 'pending'
      : 'published';
    const taskId = `tsk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const safeAttachments = sanitizeReferenceAttachmentMeta(parsed.data.referenceAttachments);

    const universalLink = await ensureEntityUniversalLink({
      entityType: 'task',
      entityId: taskId,
      title: parsed.data.title,
      accessScope: status === 'draft' ? 'client_owner' : 'public',
      createdByUid: user.uid,
      idToken: user.idToken,
    }).catch(() => null);

    const task = await firestoreSetDoc(
      'tasks',
      taskId,
      {
        taskId,
        clientId: user.uid,
        createdByUid: user.uid,
        clientName: String(clientDoc?.companyName || clientDoc?.name || user.fullName),
        title: parsed.data.title,
        description: parsed.data.description,
        category: parsed.data.category,
        skills: parsed.data.skills,
        budgetKes: Math.round(parsed.data.budgetKes),
        status,
        ...(parsed.data.deadline ? { deadline: parsed.data.deadline } : {}),
        ...(parsed.data.expectedCompletionPeriod
          ? { expectedCompletionPeriod: parsed.data.expectedCompletionPeriod }
          : {}),
        ...(parsed.data.requiredQualifications
          ? { requiredQualifications: parsed.data.requiredQualifications }
          : {}),
        ...(parsed.data.expectedDeliveryFormat
          ? { expectedDeliveryFormat: parsed.data.expectedDeliveryFormat }
          : {}),
        ...(parsed.data.additionalInstructions
          ? { additionalInstructions: parsed.data.additionalInstructions }
          : {}),
        ...(safeAttachments.length > 0 ? { referenceAttachments: safeAttachments } : {}),
        ...(universalLink?.shortCode ? { universalLinkCode: universalLink.shortCode } : {}),
        applicationsPaused: false,
        applicationsClosed: false,
        proposalCount: 0,
        jobSource: 'client',
        fundingStatus: 'unfunded',
        fundedAmountKes: 0,
        paymentArrangement: parsed.data.paymentArrangement,
        advanceAmountKes: 0,
        remainingBalanceKes: Math.round(parsed.data.budgetKes),
        approvalRequired: true,
        allocationMode: 'open_bidding',
        ...(status === 'published' ? { publishedAt: now, publishedByUid: user.uid } : {}),
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    );

    if (status !== 'draft') {
      const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await firestoreSetDoc(
        'notifications',
        notifId,
        {
          notificationId: notifId,
          department: 'task_monitoring',
          type: 'new_task',
          title: requireModeration ? 'New Task Awaiting Moderation' : 'New Task Published',
          message: `${user.fullName} posted "${parsed.data.title}" (${parsed.data.category}) · KES ${Math.round(parsed.data.budgetKes).toLocaleString()}.`,
          read: false,
          createdAt: now,
        },
        user.idToken
      ).catch(() => undefined);
    }

    await logTaskActivity({
      taskId,
      actorUid: user.uid,
      actorEmail: user.email,
      actorRole: 'client',
      action: status === 'draft' ? 'PUBLIC_TASK_SAVED_DRAFT' : 'PUBLIC_TASK_POSTED',
      summary: `${user.fullName} ${status === 'draft' ? 'saved draft' : 'posted'} "${parsed.data.title}" (KES ${Math.round(parsed.data.budgetKes).toLocaleString()}).`,
      metadata: { status, budgetKes: Math.round(parsed.data.budgetKes) },
      idToken: user.idToken,
    });

    if (status === 'published') {
      void notifyTaskPublishedWorkflow({
        task,
        clientUid: user.uid,
        clientEmail: user.email,
        clientName: user.fullName,
        idToken: user.idToken,
      }).catch(() => undefined);
    }

    res.status(201).json({ task, universalLink });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create task.' });
  }
});

const submitBidSchema = z.object({
  taskId: z.string().trim().min(1).max(128),
  amountKes: z.number().min(50).max(50000000),
  proposal: z.string().trim().min(10).max(3000),
  estimatedDeliveryDuration: z.string().trim().max(120).optional().default(''),
  proposedDeadline: z.string().trim().max(64).optional().default(''),
});

v1Router.post('/marketplace/bids', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  if (!user.isWorkerEligible && !user.isClientEligible) {
    res.status(403).json({ error: 'Only registered Client or Worker accounts can submit bids.' });
    return;
  }
  const parsed = submitBidSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.taskId)) {
    res.status(400).json({ error: 'Invalid bid submission payload.' });
    return;
  }

  try {
    const taskDoc = await firestoreGetDoc('tasks', parsed.data.taskId, user.idToken);
    if (!taskDoc) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (taskDoc.applicationsPaused === true || String(taskDoc.status || '').toLowerCase() === 'paused') {
      res.status(400).json({ error: 'Applications for this job are temporarily paused.' });
      return;
    }
    if (taskDoc.applicationsClosed === true || String(taskDoc.status || '').toLowerCase() === 'closed_for_applications') {
      res.status(400).json({ error: 'Applications for this job have been closed.' });
      return;
    }
    // Separate bid submission deadline from task completion deadline
    const bidCutoff = taskDoc.bidDeadline || taskDoc.applicationDeadline || taskDoc.deadline;
    if (isTaskDeadlineExpired(bidCutoff)) {
      res.status(400).json({ error: 'The bid submission deadline for this task has passed.' });
      return;
    }
    if (!isTaskOpenForApplications(taskDoc)) {
      res.status(400).json({ error: 'Bids can only be submitted on open published tasks.' });
      return;
    }
    if (
      String(taskDoc.clientId || '') === user.uid ||
      String(taskDoc.createdByUid || '') === user.uid
    ) {
      res.status(403).json({ error: 'You cannot bid on a job you created or own.' });
      return;
    }

    const [existingBids, existingProps] = await Promise.all([
      firestoreQueryByField('bids', 'taskId', 'EQUAL', parsed.data.taskId, user.idToken, 100).catch(() => []),
      firestoreQueryByField('task_proposals', 'taskId', 'EQUAL', parsed.data.taskId, user.idToken, 100).catch(
        () => []
      ),
    ]);
    const duplicateActive = [...existingBids, ...existingProps].find(
      (b) =>
        String(b.workerUid || '') === user.uid &&
        String(b.status || '').toLowerCase() !== 'withdrawn' &&
        String(b.status || '').toLowerCase() !== 'rejected'
    );
    if (duplicateActive) {
      res.status(409).json({
        error: 'You already have an active proposal or bid for this task.',
      });
      return;
    }

    const bidId = `bid_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const bidderRole = user.isClientEligible && !user.isWorkerEligible ? 'client' : 'worker';
    const deliveryText = parsed.data.estimatedDeliveryDuration.trim() || 'As scheduled';
    const proposedDeadlineVal = parsed.data.proposedDeadline.trim();

    const bid = await firestoreSetDoc(
      'bids',
      bidId,
      {
        bidId,
        taskId: parsed.data.taskId,
        taskTitle: String(taskDoc.title || ''),
        workerUid: user.uid,
        workerName: user.fullName,
        clientId: String(taskDoc.clientId),
        amountKes: Math.round(parsed.data.amountKes),
        proposal: parsed.data.proposal,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    );
    await firestoreSetDoc(
      'task_proposals',
      bidId,
      {
        proposalId: bidId,
        bidId,
        taskId: parsed.data.taskId,
        taskTitle: String(taskDoc.title || ''),
        clientId: String(taskDoc.clientId || ''),
        clientName: String(taskDoc.clientName || 'Client'),
        workerUid: user.uid,
        workerName: user.fullName,
        workerEmail: user.email,
        bidderRole,
        amountKes: Math.round(parsed.data.amountKes),
        proposedApproach: parsed.data.proposal,
        relevantExperience: '',
        matchingSkills: [],
        estimatedDeliveryTime: deliveryText,
        ...(proposedDeadlineVal ? { proposedDeadline: proposedDeadlineVal } : {}),
        comments: '',
        attachmentIds: [],
        status: 'submitted',
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await Promise.all([
      firestoreSetDoc(
        'notifications',
        notifId,
        {
          notificationId: notifId,
          recipientUid: String(taskDoc.clientId),
          type: 'bid_update',
          title: 'New Bid Received',
          message: `${user.fullName} submitted a bid of KES ${Math.round(parsed.data.amountKes).toLocaleString()} on "${String(taskDoc.title)}".`,
          read: false,
          createdAt: now,
        },
        user.idToken
      ).catch(() => undefined),
      firestoreSetDoc(
        'notifications',
        `ntf_adm_${bidId}`,
        {
          notificationId: `ntf_adm_${bidId}`,
          department: 'bids_assignments',
          type: 'bid_update',
          title: 'New Marketplace Bid Awaiting Approval',
          message: `${user.fullName} (${bidderRole}) bid KES ${Math.round(parsed.data.amountKes).toLocaleString()} on "${String(taskDoc.title)}".`,
          read: false,
          createdAt: now,
        },
        user.idToken
      ).catch(() => undefined),
    ]);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await Promise.all([
      firestoreSetDoc(
        'activity_logs',
        evtId,
        {
          eventId: evtId,
          category: bidderRole,
          actorId: user.uid,
          actorEmail: user.email,
          actorRole: bidderRole,
          action: 'MARKETPLACE_BID_SUBMITTED',
          affectedRecord: `bids/${bidId}`,
          result: 'success',
          metadata: {
            taskId: parsed.data.taskId,
            amountKes: Math.round(parsed.data.amountKes),
            estimatedDeliveryDuration: deliveryText,
            proposedDeadline: proposedDeadlineVal || null,
          },
          createdAt: now,
        },
        user.idToken
      ).catch(() => undefined),
      logTaskActivity({
        taskId: parsed.data.taskId,
        actorUid: user.uid,
        actorEmail: user.email,
        actorRole: bidderRole,
        action: 'BID_PLACED',
        summary: `${user.fullName} (${bidderRole}) placed a bid of KES ${Math.round(parsed.data.amountKes).toLocaleString()} awaiting admin approval.`,
        metadata: { bidId, proposedDeadline: proposedDeadlineVal || null, estimatedDeliveryDuration: deliveryText },
        idToken: user.idToken,
      }),
    ]);

    const adminLookupToken = getCachedAdminIdToken();
    const clientUid = String(taskDoc.clientId || '');
    if (adminLookupToken && clientUid && clientUid !== 'platform_swas' && clientUid !== 'platform_admin') {
      const clientDoc =
        (await firestoreGetDoc('clients', clientUid, adminLookupToken).catch(() => null)) ||
        (await firestoreGetDoc('users', clientUid, adminLookupToken).catch(() => null));
      if (clientDoc && typeof clientDoc.email === 'string') {
        const clientName = String(clientDoc.name || clientDoc.fullName || clientDoc.companyName || 'Client');
        void triggerAutomaticWorkflowEmail({
          toEmail: clientDoc.email,
          recipientName: clientName,
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'bids_assignments',
          eventType: 'new_bid_received',
          subject: `SWAS TASKS – New Bid Received on "${String(taskDoc.title)}"`,
          title: 'New Bid Received',
          greeting: `Hello ${clientName},`,
          bodyText: `${user.fullName} submitted a bid of KES ${Math.round(parsed.data.amountKes).toLocaleString()} for "${String(taskDoc.title)}".`,
          ctaLabel: 'Review Bids',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/tasks`,
          vars: {
            DISPLAY_NAME: clientName,
            CLIENT_NAME: clientName,
            WORKER_NAME: user.fullName,
            TASK_TITLE: String(taskDoc.title || ''),
            TASK_ID: parsed.data.taskId,
            AMOUNT: Math.round(parsed.data.amountKes).toLocaleString(),
            CURRENCY: 'KES',
            LINK: `${OFFICIAL_PLATFORM_URL}/client/tasks`,
          },
          sourceRecord: `bids/${bidId}`,
          idempotencyKey: `bid_recv_${bidId}`,
          triggeredByUid: user.uid,
          triggeredByEmail: user.email,
          idToken: user.idToken,
        }).catch(() => undefined);
      }
    }

    res.status(201).json({ bid });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit bid.' });
  }
});

v1Router.post('/marketplace/bids/:bidId/respond', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  const bidId = String(req.params.bidId || '');
  if (!validateSafeId(bidId)) {
    res.status(400).json({ error: 'Invalid bid ID.' });
    return;
  }

  const actionSchema = z.object({
    action: z.enum(['accept', 'reject', 'withdraw']),
  });
  const parsed = actionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid bid response action.' });
    return;
  }

  try {
    const bidDoc = await firestoreGetDoc('bids', bidId, user.idToken);
    if (!bidDoc) {
      res.status(404).json({ error: 'Bid not found.' });
      return;
    }
    const acceptableBidStatuses = new Set(['pending', 'submitted', 'under_review', 'shortlisted', 'clarification_requested']);
    if (!acceptableBidStatuses.has(String(bidDoc.status || '').toLowerCase())) {
      res.status(409).json({ error: `Bid is already '${String(bidDoc.status)}'.` });
      return;
    }

    const now = new Date().toISOString();
    const action = parsed.data.action;

    if (action === 'withdraw') {
      if (bidDoc.workerUid !== user.uid) {
        res.status(403).json({ error: 'Only the bidding worker can withdraw this bid.' });
        return;
      }
      const [updated] = await Promise.all([
        firestorePatchFields('bids', bidId, { status: 'withdrawn', updatedAt: now }, user.idToken),
        firestorePatchFields('task_proposals', bidId, { status: 'withdrawn', updatedAt: now }, user.idToken).catch(
          () => undefined
        ),
      ]);
      res.json({ bid: updated });
      return;
    }

    if (bidDoc.clientId !== user.uid) {
      res.status(403).json({ error: 'Only the task owner client can accept or reject this bid.' });
      return;
    }

    if (action === 'accept') {
      const result = await acceptProposalAtomically({
        proposalId: bidId,
        actorUid: user.uid,
        actorEmail: user.email,
        actorName: user.fullName,
        actorRole: 'client',
        isAdminOverride: false,
        idToken: user.idToken,
        allocationType: 'client_proposals',
      });
      res.json({
        bid: { ...bidDoc, status: 'accepted', assignmentId: result.assignment.assignmentId, updatedAt: now },
        assignment: result.assignment,
        universalLink: result.universalLink,
      });
      return;
    }

    const [updatedBid] = await Promise.all([
      firestorePatchFields('bids', bidId, { status: 'rejected', updatedAt: now }, user.idToken),
      firestorePatchFields('task_proposals', bidId, { status: 'rejected', updatedAt: now }, user.idToken).catch(
        () => undefined
      ),
    ]);

    const adminLookupToken = getCachedAdminIdToken();
    if (adminLookupToken && bidDoc.workerUid) {
      const wDoc = await firestoreGetDoc('users', String(bidDoc.workerUid), adminLookupToken).catch(() => null);
      if (wDoc && typeof wDoc.email === 'string') {
        const wName = String(wDoc.fullName || bidDoc.workerName || 'Worker');
        void triggerAutomaticWorkflowEmail({
          toEmail: wDoc.email,
          recipientName: wName,
          recipientUid: String(bidDoc.workerUid),
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: 'bid_rejected',
          subject: `SWAS TASKS – Bid Not Selected: ${String(bidDoc.taskTitle || bidDoc.taskId)}`,
          title: 'Bid Not Selected',
          greeting: `Hello ${wName},`,
          bodyText: `Your bid of KES ${Number(bidDoc.amountKes || 0).toLocaleString()} for "${String(bidDoc.taskTitle || bidDoc.taskId)}" was not selected.`,
          ctaLabel: 'Browse Open Tasks',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
          vars: {
            DISPLAY_NAME: wName,
            WORKER_NAME: wName,
            TASK_TITLE: String(bidDoc.taskTitle || bidDoc.taskId),
            TASK_ID: String(bidDoc.taskId || ''),
            AMOUNT: Number(bidDoc.amountKes || 0).toLocaleString(),
            CURRENCY: 'KES',
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/tasks`,
          },
          sourceRecord: `bids/${bidId}`,
          idempotencyKey: `pub_bid_rej_${bidId}`,
          triggeredByUid: user.uid,
          triggeredByEmail: user.email,
          idToken: user.idToken,
        }).catch(() => undefined);
      }
    }

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: 'client',
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: 'client',
        action: 'PUBLIC_BID_RESPONDED',
        affectedRecord: `bids/${bidId}`,
        result: 'success',
        metadata: { action, status: 'rejected' },
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    res.json({ bid: updatedBid, assignment: null });
  } catch (err) {
    if (err instanceof MarketplaceConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    const errStatus = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    res.status(errStatus).json({ error: err instanceof Error ? err.message : 'Failed to process bid decision.' });
  }
});

const submitWorkSchema = z.object({
  assignmentId: z.string().trim().min(1).max(128),
  title: z.string().trim().max(180).optional().default(''),
  summary: z.string().trim().min(5).max(4000),
  deliverableUrl: z.string().trim().max(500).optional().default(''),
  documentIds: z.array(z.string().trim().min(1).max(128)).max(20).optional().default([]),
});

v1Router.post('/marketplace/submissions', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  if (!user.isWorkerEligible && !user.isClientEligible) {
    res.status(403).json({ error: 'Only registered assigned accounts can submit deliverables.' });
    return;
  }
  const parsed = submitWorkSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.assignmentId)) {
    res.status(400).json({ error: 'Invalid work submission details.' });
    return;
  }

  try {
    const asgMeta = await firestoreGetDocWithMeta('assignments', parsed.data.assignmentId, user.idToken);
    if (!asgMeta) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }
    const asg = asgMeta.data;
    const isTeamMember =
      Array.isArray(asg.teamMemberUids) && asg.teamMemberUids.includes(user.uid);
    if (asg.workerUid !== user.uid && !isTeamMember) {
      res.status(403).json({ error: 'You are not assigned to this task.' });
      return;
    }
    if (asg.allocationType === 'client_bid' && !asg.adminApprovedAt) {
      res.status(403).json({ error: 'This task has not been approved by an administrator.' });
      return;
    }
    const curStatus = String(asg.status || '').toLowerCase();
    if (curStatus !== 'in_progress' && curStatus !== 'revision_requested' && !(curStatus === 'active' && asg.allocationType !== 'client_bid')) {
      res.status(409).json({
        error:
          curStatus === 'active'
            ? 'You must click Start Task on this approved task before submitting work.'
            : `Cannot submit deliverables while assignment status is '${curStatus}'.`,
      });
      return;
    }
    if (asg.allocationType === 'client_bid' && !asg.startedAt && curStatus !== 'revision_requested') {
      res.status(409).json({
        error: 'You must start this approved task before submitting completed work.',
      });
      return;
    }

    // Strict server-clock deadline enforcement (unless an admin extended the deadline)
    const effectiveDeadline = asg.approvedDeadline || asg.deadline;
    if (effectiveDeadline && isTaskDeadlineExpired(effectiveDeadline)) {
      res.status(403).json({
        code: 'DEADLINE_EXPIRED',
        error: 'The approved task deadline has passed. Request a deadline extension from an administrator before submitting.',
      });
      return;
    }

    const existingSubs = await firestoreQueryByField(
      'task_submissions',
      'assignmentId',
      'EQUAL',
      parsed.data.assignmentId,
      user.idToken,
      50
    ).catch(() => []);

    // Trusted server timestamp only
    const now = new Date().toISOString();
    const reviewDeadlineAt = new Date(Date.now() + 90 * 60 * 1000).toISOString();
    const isResubmission = curStatus === 'revision_requested';
    const nextVersion = existingSubs.length + 1;
    const submissionId = `sub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const submissionTitle =
      parsed.data.title.trim() || `${String(asg.taskTitle || 'Assignment')} – Submission v${nextVersion}`;

    const legacySubPayload = {
      submissionId,
      assignmentId: parsed.data.assignmentId,
      taskId: String(asg.taskId),
      taskTitle: String(asg.taskTitle || ''),
      workerUid: user.uid,
      workerName: user.fullName,
      clientId: String(asg.clientId),
      title: submissionTitle,
      version: nextVersion,
      summary: parsed.data.summary,
      deliverableUrl: parsed.data.deliverableUrl,
      documentIds: parsed.data.documentIds,
      revisionCount: isResubmission ? Math.max(1, nextVersion - 1) : 0,
      reviewDeadlineAt,
      submittedAt: now,
      status: 'submitted',
      createdAt: now,
      updatedAt: now,
    };

    const asgPatch = {
      status: 'submitted',
      supervisionStatus: 'submitted',
      reviewDeadlineAt,
      latestSubmissionId: submissionId,
      latestSubmissionVersion: nextVersion,
      progressPercent: 100,
      ...(parsed.data.deliverableUrl ? { submissionUrl: parsed.data.deliverableUrl } : {}),
      updatedAt: now,
    };

    const writes: AtomicWriteOperation[] = [
      {
        collection: 'work_submissions',
        docId: submissionId,
        payload: legacySubPayload,
        currentDocument: { exists: false },
      },
      {
        collection: 'task_submissions',
        docId: submissionId,
        payload: legacySubPayload,
        currentDocument: { exists: false },
      },
      {
        collection: 'assignments',
        docId: parsed.data.assignmentId,
        payload: asgPatch,
        updateMaskFields: [
          'status',
          'supervisionStatus',
          'reviewDeadlineAt',
          'latestSubmissionId',
          'latestSubmissionVersion',
          'progressPercent',
          ...(parsed.data.deliverableUrl ? ['submissionUrl'] : []),
          'updatedAt',
        ],
        ...(asgMeta.updateTime ? { currentDocument: { updateTime: asgMeta.updateTime } } : {}),
      },
    ];

    try {
      await firestoreCommitWrites(writes, user.idToken);
    } catch (commitErr) {
      const msg = commitErr instanceof Error ? commitErr.message : String(commitErr);
      if (msg.includes('(409)') || msg.includes('FAILED_PRECONDITION') || msg.includes('ABORTED')) {
        res.status(409).json({
          error: 'A submission was already recorded concurrently for this assignment. Refresh to inspect the current submission.',
        });
        return;
      }
      throw commitErr;
    }

    const submission = legacySubPayload;
    await Promise.all([
      firestorePatchFields('task_assignments', parsed.data.assignmentId, asgPatch, user.idToken).catch(
        () => undefined
      ),
      asg.taskId
        ? firestorePatchFields(
            'tasks',
            String(asg.taskId),
            { status: isResubmission ? 'resubmitted' : 'submitted_for_review', updatedAt: now },
            user.idToken
          ).catch(() => undefined)
        : Promise.resolve(),
    ]);

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const targetIsPlatform = !asg.clientId || asg.clientId === 'platform_admin' || asg.clientId === 'platform_swas';
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        ...(targetIsPlatform
          ? { department: 'bids_assignments' }
          : { recipientUid: String(asg.clientId) }),
        type: 'assignment_update',
        title: isResubmission ? 'Revised Deliverable Submitted' : 'Work Deliverable Submitted',
        message: `${user.fullName} ${isResubmission ? 're-submitted' : 'submitted'} deliverables for "${String(asg.taskTitle || 'Assignment')}". 90-minute review window ends ${new Date(reviewDeadlineAt).toUTCString()}.`,
        read: false,
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: 'worker',
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: 'worker',
        action: isResubmission ? 'PUBLIC_WORK_RESUBMITTED' : 'PUBLIC_WORK_SUBMITTED',
        affectedRecord: `work_submissions/${submissionId}`,
        result: 'success',
        metadata: { assignmentId: parsed.data.assignmentId, reviewDeadlineAt },
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const adminLookupToken = getCachedAdminIdToken();
    let reviewerEmail = '';
    let reviewerName = 'Client Reviewer';
    if (targetIsPlatform) {
      reviewerEmail = serverConfig.officialPlatformEmail;
      reviewerName = 'SWAS TASKS Supervision Team';
    } else if (adminLookupToken && typeof asg.clientId === 'string' && asg.clientId) {
      const clientDoc =
        (await firestoreGetDoc('clients', asg.clientId, adminLookupToken).catch(() => null)) ||
        (await firestoreGetDoc('users', asg.clientId, adminLookupToken).catch(() => null));
      if (clientDoc && typeof clientDoc.email === 'string') {
        reviewerEmail = clientDoc.email;
        reviewerName = String(clientDoc.name || clientDoc.fullName || clientDoc.companyName || 'Client');
      }
    }

    if (reviewerEmail) {
      const reviewUrl = targetIsPlatform
        ? `${OFFICIAL_PLATFORM_URL}/#/bids_assignments/submissions`
        : `${OFFICIAL_PLATFORM_URL}/client/tasks`;
      const reviewDeadlineLabel = new Date(reviewDeadlineAt).toUTCString();
      const vars = {
        DISPLAY_NAME: reviewerName,
        CLIENT_NAME: reviewerName,
        WORKER_NAME: user.fullName,
        TASK_TITLE: String(asg.taskTitle || 'Assignment'),
        TASK_ID: String(asg.taskId || ''),
        REVIEW_DEADLINE: reviewDeadlineLabel,
        LINK: reviewUrl,
      };
      void triggerAutomaticWorkflowEmail({
        toEmail: reviewerEmail,
        recipientName: reviewerName,
        recipientUid: targetIsPlatform ? undefined : String(asg.clientId),
        recipientType: targetIsPlatform ? 'admin' : 'client',
        department: 'bids_assignments',
        eventType: isResubmission ? 'work_resubmitted' : 'work_submitted',
        subject: `SWAS TASKS – ${isResubmission ? 'Revised Deliverable' : 'Deliverable'} Submitted: ${String(asg.taskTitle || 'Assignment')}`,
        title: isResubmission ? 'Work Resubmitted for Review' : 'Deliverable Submitted for Review',
        greeting: `Hello ${reviewerName},`,
        bodyText: `${user.fullName} has ${isResubmission ? 'submitted updated deliverables' : 'submitted completed deliverables'} for "${String(asg.taskTitle || 'Assignment')}". Summary: ${parsed.data.summary.slice(0, 260)}`,
        ctaLabel: 'Review Submission',
        ctaUrl: reviewUrl,
        vars,
        sourceRecord: `work_submissions/${submissionId}`,
        idempotencyKey: `sub_notify_${submissionId}`,
        triggeredByUid: user.uid,
        triggeredByEmail: user.email,
        idToken: user.idToken,
      }).catch(() => undefined);

      void triggerAutomaticWorkflowEmail({
        toEmail: reviewerEmail,
        recipientName: reviewerName,
        recipientUid: targetIsPlatform ? undefined : String(asg.clientId),
        recipientType: targetIsPlatform ? 'admin' : 'client',
        department: 'bids_assignments',
        eventType: 'review_period_90m',
        subject: `SWAS TASKS – 90-Minute Review Window Started: ${String(asg.taskTitle || 'Assignment')}`,
        title: '90-Minute Review Period Active',
        greeting: `Hello ${reviewerName},`,
        bodyText: `Your 90-minute quality review window for "${String(asg.taskTitle || 'Assignment')}" is now active and concludes at ${reviewDeadlineLabel}. Approve the submission or request corrections before the deadline.`,
        ctaLabel: 'Open Review Queue',
        ctaUrl: reviewUrl,
        detailRows: [
          { label: 'Task', value: String(asg.taskTitle || 'Assignment') },
          { label: 'Worker', value: user.fullName },
          { label: 'Review Deadline (90m)', value: reviewDeadlineLabel },
        ],
        vars,
        sourceRecord: `work_submissions/${submissionId}`,
        idempotencyKey: `sub_90m_${submissionId}`,
        triggeredByUid: user.uid,
        triggeredByEmail: user.email,
        idToken: user.idToken,
      }).catch(() => undefined);
    }

    res.status(201).json({ submission });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit deliverables.' });
  }
});

v1Router.post('/marketplace/submissions/:submissionId/review', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  const submissionId = String(req.params.submissionId || '');
  if (!validateSafeId(submissionId)) {
    res.status(400).json({ error: 'Invalid submission ID.' });
    return;
  }

  const reviewSchema = z.object({
    status: z.enum(['approved', 'revision_requested', 'rejected']),
    reviewerNote: z.string().trim().max(1000).optional().default(''),
  });
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid review decision payload.' });
    return;
  }
  if (
    (parsed.data.status === 'revision_requested' || parsed.data.status === 'rejected') &&
    !parsed.data.reviewerNote.trim()
  ) {
    res.status(400).json({
      error: 'Please provide feedback notes when requesting corrections or rejecting deliverables.',
    });
    return;
  }

  try {
    const subDoc = await firestoreGetDoc('work_submissions', submissionId, user.idToken);
    if (!subDoc) {
      res.status(404).json({ error: 'Submission not found.' });
      return;
    }
    if (subDoc.clientId !== user.uid) {
      res.status(403).json({ error: 'Only the task owner client can review this submission.' });
      return;
    }
    if (subDoc.status !== 'submitted') {
      res.status(409).json({ error: `Submission was already reviewed (${String(subDoc.status)}).` });
      return;
    }

    const now = new Date().toISOString();
    const isClientApproved = parsed.data.status === 'approved';
    const nextSubStatus = isClientApproved ? 'under_admin_review' : parsed.data.status;
    const subPatch = {
      status: nextSubStatus,
      reviewerNote: parsed.data.reviewerNote,
      ...(isClientApproved
        ? { clientReviewStatus: 'approved', clientApprovedByUid: user.uid, clientApprovedAt: now }
        : {}),
      updatedAt: now,
    };
    const [updatedSubmission] = await Promise.all([
      firestorePatchFields('work_submissions', submissionId, subPatch, user.idToken),
      firestorePatchFields('task_submissions', submissionId, subPatch, user.idToken).catch(
        () => undefined
      ),
    ]);

    const assignmentId = String(subDoc.assignmentId);
    const nextAssignmentStatus = isClientApproved
      ? 'approved'
      : parsed.data.status === 'revision_requested'
      ? 'revision_requested'
      : 'disputed';
    const nextSupervisionStatus = isClientApproved
      ? 'client_approved'
      : parsed.data.status === 'revision_requested'
      ? 'corrections_requested'
      : 'rejected';

    const asgPatch = {
      status: nextAssignmentStatus,
      supervisionStatus: nextSupervisionStatus,
      ...(parsed.data.reviewerNote ? { correctionNotes: parsed.data.reviewerNote } : {}),
      ...(parsed.data.status === 'rejected' && parsed.data.reviewerNote
        ? { disputeReason: parsed.data.reviewerNote }
        : {}),
      reviewedByUid: user.uid,
      reviewedAt: now,
      ...(isClientApproved
        ? { clientApprovedByUid: user.uid, clientApprovedAt: now }
        : {}),
      updatedAt: now,
    };

    await Promise.all([
      firestorePatchFields('assignments', assignmentId, asgPatch, user.idToken),
      firestorePatchFields('task_assignments', assignmentId, asgPatch, user.idToken).catch(
        () => undefined
      ),
    ]);

    if (typeof subDoc.taskId === 'string' && subDoc.taskId) {
      const nextTaskSt = isClientApproved
        ? 'under_admin_review'
        : parsed.data.status === 'revision_requested'
        ? 'corrections_requested'
        : 'disputed';
      await firestorePatchFields(
        'tasks',
        subDoc.taskId,
        { status: nextTaskSt, updatedAt: now },
        user.idToken
      ).catch(() => undefined);
    }

    if (isClientApproved) {
      await pushTaskNotification({
        department: 'bids_assignments',
        taskId: String(subDoc.taskId || ''),
        assignmentId,
        eventType: 'admin_review_required',
        title: 'Client Approved — Admin Verification Required',
        message: `${user.fullName} approved "${String(subDoc.taskTitle || 'Assignment')}". Complete 90-minute administrative review before Finance payout release.`,
        actionUrl: `${OFFICIAL_PLATFORM_URL}/#/bids_assignments/submissions`,
        legacyType: 'assignment_update',
        idToken: user.idToken,
      });
    }

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        recipientUid: String(subDoc.workerUid),
        type: 'assignment_update',
        title:
          isClientApproved
            ? 'Client Approved — Pending Admin Verification'
            : parsed.data.status === 'revision_requested'
            ? 'Revision Requested'
            : 'Deliverable Rejected',
        message: isClientApproved
          ? `${user.fullName} approved "${String(subDoc.taskTitle || 'Assignment')}". Queued for administrative verification.`
          : `${user.fullName} marked "${String(subDoc.taskTitle || 'Assignment')}" as ${parsed.data.status.replace('_', ' ')}.`,
        read: false,
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: 'client',
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: 'client',
        action: 'PUBLIC_SUBMISSION_REVIEWED',
        affectedRecord: `work_submissions/${submissionId}`,
        result: 'success',
        metadata: { status: parsed.data.status },
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const adminLookupToken = getCachedAdminIdToken();
    if (adminLookupToken && typeof subDoc.workerUid === 'string' && subDoc.workerUid) {
      const workerDoc = await firestoreGetDoc('users', subDoc.workerUid, adminLookupToken).catch(() => null);
      if (workerDoc && typeof workerDoc.email === 'string') {
        const wName = String(workerDoc.fullName || subDoc.workerName || 'Worker');
        const approved = parsed.data.status === 'approved';
        void triggerAutomaticWorkflowEmail({
          toEmail: workerDoc.email,
          recipientName: wName,
          recipientUid: subDoc.workerUid,
          recipientType: 'worker',
          department: 'bids_assignments',
          eventType: approved ? 'work_approved' : 'correction_requested',
          subject: `SWAS TASKS – Deliverable ${approved ? 'Approved' : 'Update'}: ${String(subDoc.taskTitle || 'Assignment')}`,
          title: approved ? 'Work Submission Approved' : 'Corrections Requested on Deliverable',
          greeting: `Hello ${wName},`,
          bodyText: `${user.fullName} marked your submission for "${String(subDoc.taskTitle || 'Assignment')}" as ${parsed.data.status.replace('_', ' ')}.${parsed.data.reviewerNote ? ` Reviewer notes: ${parsed.data.reviewerNote}` : ''}`,
          ctaLabel: 'Open Worker Assignments',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          vars: {
            DISPLAY_NAME: wName,
            WORKER_NAME: wName,
            CLIENT_NAME: user.fullName,
            TASK_TITLE: String(subDoc.taskTitle || 'Assignment'),
            TASK_ID: String(subDoc.taskId || ''),
            LINK: `${OFFICIAL_PLATFORM_URL}/worker/assignments`,
          },
          sourceRecord: `work_submissions/${submissionId}`,
          idempotencyKey: `pub_sub_rev_${submissionId}_${parsed.data.status}`,
          triggeredByUid: user.uid,
          triggeredByEmail: user.email,
          idToken: user.idToken,
        }).catch(() => undefined);
      }
    }

    res.json({ submission: updatedSubmission });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to review submission.' });
  }
});

const withdrawalRequestSchema = z.object({
  amountKes: z.number().min(1).max(10000000),
  destinationType: z.enum(['mpesa', 'bank']),
  destinationMasked: z.string().trim().min(4).max(64),
});

v1Router.post('/marketplace/withdrawals', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  if (!user.isWorkerEligible) {
    res.status(403).json({ error: 'Only registered Worker accounts can request payouts.' });
    return;
  }
  const parsed = withdrawalRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid withdrawal request.', details: parsed.error.flatten() });
    return;
  }

  try {
    const [walletDoc, publicSettings] = await Promise.all([
      firestoreGetDoc('wallets', user.uid, user.idToken),
      firestoreGetDoc('platform_settings', 'public').catch(() => null),
    ]);
    const minKes = Number(publicSettings?.minWithdrawalKes || 500);
    const availableKes = Number(walletDoc?.availableBalanceKes || 0);

    if (parsed.data.amountKes < minKes) {
      res.status(400).json({
        error: `Minimum withdrawal amount is KES ${minKes.toLocaleString()}.`,
      });
      return;
    }
    if (parsed.data.amountKes > availableKes) {
      res.status(400).json({
        error: `Requested amount exceeds your available KES balance (KES ${availableKes.toLocaleString()}).`,
      });
      return;
    }

    const now = new Date().toISOString();
    const withdrawalId = `wd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const withdrawal = await firestoreSetDoc(
      'withdrawals',
      withdrawalId,
      {
        withdrawalId,
        workerUid: user.uid,
        workerName: user.fullName,
        amountKes: Math.round(parsed.data.amountKes),
        currency: 'KES',
        destinationType: parsed.data.destinationType,
        destinationMasked: parsed.data.destinationMasked,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    );

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: 'finance_control',
        type: 'withdrawal',
        title: 'New Worker Withdrawal Request',
        message: `${user.fullName} requested KES ${Math.round(parsed.data.amountKes).toLocaleString()} via ${parsed.data.destinationType.toUpperCase()}.`,
        read: false,
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: 'financial',
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: 'worker',
        action: 'PUBLIC_WITHDRAWAL_REQUESTED',
        affectedRecord: `withdrawals/${withdrawalId}`,
        result: 'success',
        metadata: { amountKes: Math.round(parsed.data.amountKes) },
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    if (user.email) {
      void triggerAutomaticWorkflowEmail({
        toEmail: user.email,
        recipientName: user.fullName,
        recipientUid: user.uid,
        recipientType: 'worker',
        department: 'finance_control',
        eventType: 'withdrawal_requested',
        subject: `SWAS TASKS – Withdrawal Request Received (KES ${Math.round(parsed.data.amountKes).toLocaleString()})`,
        title: 'Withdrawal Request Submitted',
        greeting: `Hello ${user.fullName},`,
        bodyText: `Your withdrawal request of KES ${Math.round(parsed.data.amountKes).toLocaleString()} via ${parsed.data.destinationType.toUpperCase()} (${parsed.data.destinationMasked}) has been queued for Finance Control review.`,
        ctaLabel: 'Open Worker Wallet',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
        detailRows: [
          { label: 'Amount', value: `KES ${Math.round(parsed.data.amountKes).toLocaleString()}` },
          { label: 'Destination', value: `${parsed.data.destinationType.toUpperCase()} · ${parsed.data.destinationMasked}` },
          { label: 'Reference', value: withdrawalId },
          { label: 'Status', value: 'Pending Review' },
        ],
        vars: {
          DISPLAY_NAME: user.fullName,
          WORKER_NAME: user.fullName,
          AMOUNT: Math.round(parsed.data.amountKes).toLocaleString(),
          CURRENCY: 'KES',
          WITHDRAWAL_STATUS: 'Pending Review',
          TRANSACTION_REFERENCE: withdrawalId,
          LINK: `${OFFICIAL_PLATFORM_URL}/worker/wallet`,
        },
        sourceRecord: `withdrawals/${withdrawalId}`,
        idempotencyKey: `pub_wd_req_${withdrawalId}`,
        triggeredByUid: user.uid,
        triggeredByEmail: user.email,
        idToken: user.idToken,
      }).catch(() => undefined);
    }

    res.status(201).json({ withdrawal });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Withdrawal request failed.' });
  }
});

const sendMessageSchema = z.object({
  assignmentId: z.string().trim().min(1).max(128),
  body: z.string().trim().min(1).max(2000),
});

v1Router.post('/marketplace/messages', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.assignmentId)) {
    res.status(400).json({ error: 'Invalid message payload.' });
    return;
  }

  try {
    const asg = await firestoreGetDoc('assignments', parsed.data.assignmentId, user.idToken);
    if (!asg) {
      res.status(404).json({ error: 'Assignment thread not found.' });
      return;
    }
    const isClient = asg.clientId === user.uid;
    const isWorker =
      asg.workerUid === user.uid ||
      (Array.isArray(asg.teamMemberUids) && asg.teamMemberUids.includes(user.uid));
    if (!isClient && !isWorker) {
      res.status(403).json({ error: 'You are not a participant in this assignment.' });
      return;
    }

    const recipientUid = isClient ? String(asg.workerUid) : String(asg.clientId);
    const now = new Date().toISOString();
    const messageId = `msg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const message = await firestoreSetDoc(
      'messages',
      messageId,
      {
        messageId,
        assignmentId: parsed.data.assignmentId,
        taskId: String(asg.taskId || ''),
        senderUid: user.uid,
        recipientUid,
        senderName: user.fullName,
        senderRole: user.role,
        body: parsed.data.body,
        read: false,
        createdAt: now,
      },
      user.idToken
    );

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        recipientUid,
        type: 'message',
        title: `New message from ${user.fullName}`,
        message: parsed.data.body.slice(0, 140),
        read: false,
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    res.status(201).json({ message });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send message.' });
  }
});

const supportTicketSchema = z.object({
  subject: z.string().trim().min(3).max(200),
  description: z.string().trim().min(5).max(4000),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
});

v1Router.post('/marketplace/support-tickets', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  const parsed = supportTicketSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid support ticket details.' });
    return;
  }

  try {
    const now = new Date().toISOString();
    const ticketId = `tkt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const ticket = await firestoreSetDoc(
      'support_tickets',
      ticketId,
      {
        ticketId,
        requesterUid: user.uid,
        requesterType: user.role,
        requesterName: user.fullName,
        subject: parsed.data.subject,
        description: parsed.data.description,
        priority: parsed.data.priority,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    );
    res.status(201).json({ ticket });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit ticket.' });
  }
});

const openDisputeSchema = z.object({
  assignmentId: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(5).max(2000),
  evidenceUrl: z.string().trim().max(500).optional().default(''),
});

v1Router.post('/marketplace/disputes', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { user } = authRes;
  const parsed = openDisputeSchema.safeParse(req.body);
  if (!parsed.success || !validateSafeId(parsed.data.assignmentId)) {
    res.status(400).json({ error: 'Invalid dispute submission details.' });
    return;
  }

  try {
    const asg = await firestoreGetDoc('assignments', parsed.data.assignmentId, user.idToken);
    if (!asg) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }
    const isClient = asg.clientId === user.uid;
    const isWorker =
      asg.workerUid === user.uid ||
      (Array.isArray(asg.teamMemberUids) && asg.teamMemberUids.includes(user.uid));
    if (!isClient && !isWorker) {
      res.status(403).json({ error: 'You are not a participant in this assignment.' });
      return;
    }

    const now = new Date().toISOString();
    const disputeId = `dsp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const againstUid = isClient ? String(asg.workerUid) : String(asg.clientId);

    const dispute = await firestoreSetDoc(
      'disputes',
      disputeId,
      {
        disputeId,
        assignmentId: parsed.data.assignmentId,
        taskId: String(asg.taskId || ''),
        taskTitle: String(asg.taskTitle || ''),
        openedByUid: user.uid,
        openedByRole: user.role,
        againstUid,
        reason: parsed.data.reason,
        ...(parsed.data.evidenceUrl ? { evidenceUrl: parsed.data.evidenceUrl } : {}),
        status: 'open',
        createdAt: now,
        updatedAt: now,
      },
      user.idToken
    );

    await firestorePatchFields(
      'assignments',
      parsed.data.assignmentId,
      {
        status: 'disputed',
        disputeReason: parsed.data.reason.slice(0, 1000),
        updatedAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    const evtId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'activity_logs',
      evtId,
      {
        eventId: evtId,
        category: user.role,
        actorId: user.uid,
        actorEmail: user.email,
        actorRole: user.role,
        action: 'PUBLIC_DISPUTE_OPENED',
        affectedRecord: `disputes/${disputeId}`,
        result: 'success',
        createdAt: now,
      },
      user.idToken
    ).catch(() => undefined);

    void notifyDisputeOpenedWorkflow({
      disputeId,
      taskId: String(asg.taskId || ''),
      taskTitle: String(asg.taskTitle || 'Assignment Dispute'),
      reason: parsed.data.reason,
      clientUid: typeof asg.clientId === 'string' ? asg.clientId : undefined,
      workerUid: typeof asg.workerUid === 'string' ? asg.workerUid : undefined,
      openedByUid: user.uid,
      openedByEmail: user.email,
      idToken: user.idToken,
    }).catch(() => undefined);

    res.status(201).json({ dispute });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to open dispute.' });
  }
});

// --- Client Referral Programme Endpoints ---

v1Router.get('/public/referrals/validate', async (req, res: Response) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  try {
    const result = await validatePublicReferralCode(code);
    if (!result.valid) {
      res.status(404).json(result);
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json({
      valid: true,
      code: result.code,
      referrerFirstName: result.referrerFirstName,
      rewardUsd: 5,
    });
  } catch (err) {
    res.status(500).json({
      valid: false,
      error: err instanceof Error ? err.message : 'Unable to validate referral code.',
    });
  }
});

v1Router.get('/client/referrals', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  if (authRes.user.role !== 'client') {
    res.status(403).json({ error: 'Client Referral Programme is reserved for verified Client accounts.' });
    return;
  }
  try {
    const summary = await listClientReferralSummary({
      uid: authRes.user.uid,
      fullName: authRes.user.fullName,
      idToken: authRes.user.idToken,
    });
    res.json(summary);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load client referral dashboard.',
    });
  }
});

v1Router.post('/client/referrals/ensure', async (req, res: Response) => {
  const authRes = await authenticatePublicUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  if (authRes.user.role !== 'client') {
    res.status(403).json({ error: 'Client referral codes are issued exclusively to Client accounts.' });
    return;
  }
  try {
    const profile = await ensureClientReferralProfile({
      uid: authRes.user.uid,
      fullName: authRes.user.fullName,
      idToken: authRes.user.idToken,
    });
    res.json(profile);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to initialize client referral code.',
    });
  }
});

v1Router.get(
  '/admin/referrals',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.departments.includes('client_management') ||
        admin.departments.includes('finance_control'))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'Requires client_management, finance_control, or Super Admin access.' });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await listAdminReferrals(req.admin!.idToken);
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load referral records.',
      });
    }
  }
);

const referralSettingsSchema = z.object({
  referralProgramEnabled: z.boolean().optional(),
  referralRewardUsd: z.number().min(1).max(500).optional(),
  usdToKesRate: z.number().min(0).max(1000).optional(),
});

v1Router.patch(
  '/admin/referrals/settings',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = referralSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid referral configuration payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const updated = await saveClientPayoutSettings(req.admin!, parsed.data);
      res.json({ settings: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update referral settings.',
      });
    }
  }
);

const referralActionSchema = z.object({
  action: z.enum(['flag', 'unflag', 'suspend', 'settle_fx']),
  reason: z.string().trim().min(2).max(500),
});

v1Router.post(
  '/admin/referrals/:referredUid/action',
  requireAdminAuth,
  (req, res, next) => {
    const admin = (req as AuthenticatedRequest).admin;
    if (
      admin &&
      (admin.role === 'SUPER_ADMIN' ||
        admin.departments.includes('client_management') ||
        admin.departments.includes('finance_control'))
    ) {
      next();
      return;
    }
    res.status(403).json({ error: 'Requires client_management or finance_control access.' });
  },
  async (req: AuthenticatedRequest, res: Response) => {
    const referredUid = String(req.params.referredUid || '').trim();
    if (!validateSafeId(referredUid)) {
      res.status(400).json({ error: 'Invalid referred client UID.' });
      return;
    }
    const parsed = referralActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid referral action and reason are required.' });
      return;
    }

    try {
      if (parsed.data.action === 'settle_fx') {
        const result = await settlePendingFxReferral({
          referredClientUid: referredUid,
          adminUid: req.admin!.uid,
          adminEmail: req.admin!.email,
          idToken: req.admin!.idToken,
        });
        await appendAuditLog(
          req,
          'financial',
          'SETTLE_REFERRAL_FX_REWARD',
          `referrals/${referredUid}`,
          'success',
          { ...result, reason: parsed.data.reason }
        );
        res.json({ settled: true, ...result });
        return;
      }

      const existing = await firestoreGetDoc('referrals', referredUid, req.admin!.idToken);
      if (!existing) {
        res.status(404).json({ error: 'Referral record not found.' });
        return;
      }

      const now = new Date().toISOString();
      const nextStatus =
        parsed.data.action === 'suspend'
          ? 'suspended'
          : parsed.data.action === 'flag'
          ? 'flagged'
          : existing.qualificationStatus === 'qualified'
          ? existing.rewardKes && Number(existing.rewardKes) > 0
            ? 'credited'
            : 'pending_fx'
          : 'registered';
      const nextRewardStatus =
        parsed.data.action === 'suspend' || parsed.data.action === 'flag'
          ? 'blocked'
          : existing.qualificationStatus === 'qualified'
          ? existing.rewardKes && Number(existing.rewardKes) > 0
            ? 'credited'
            : 'pending_fx'
          : 'pending';

      const updated = await firestorePatchFields(
        'referrals',
        referredUid,
        {
          status: nextStatus,
          rewardStatus: nextRewardStatus,
          flagReason: parsed.data.action === 'unflag' ? '' : parsed.data.reason,
          reviewedByUid: req.admin!.uid,
          reviewedByEmail: req.admin!.email,
          reviewedAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );

      await appendAuditLog(
        req,
        'client',
        `REFERRAL_${parsed.data.action.toUpperCase()}`,
        `referrals/${referredUid}`,
        'success',
        { reason: parsed.data.reason, nextStatus }
      );

      res.json({ referral: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update referral record.',
      });
    }
  }
);

// --- Centralized System Sync & Deployment Status (GitHub + Vercel + Firebase + SWAS MAIL) ---
v1Router.get(
  '/admin/system-status',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getSystemSyncReport(req.admin!.idToken);
      res.json({ report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to collect system synchronization report.',
      });
    }
  }
);

const rollbackSchema = z.object({
  deploymentId: z.string().trim().min(6).max(128),
});

v1Router.post(
  '/admin/system-status/rollback',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = rollbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid target Vercel deploymentId is required.' });
      return;
    }
    try {
      const result = await executeVercelRollback({ deploymentId: parsed.data.deploymentId });
      await recordRollbackInManifest({
        adminUid: req.admin!.uid,
        adminEmail: req.admin!.email,
        adminIdToken: req.admin!.idToken,
        deploymentId: result.deploymentId,
        status: result.status,
        note: result.detail,
      }).catch(() => undefined);
      await appendAuditLog(
        req,
        'system',
        'VERCEL_PRODUCTION_ROLLBACK',
        `vercel_deployments/${parsed.data.deploymentId}`,
        'success',
        {
          deploymentId: result.deploymentId,
          promotedUrl: result.targetUrl,
          status: result.status,
        }
      );
      res.json({
        ok: true,
        deploymentId: result.deploymentId,
        promotedUrl: result.targetUrl,
        message: result.detail,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to execute rollback.';
      await appendAuditLog(
        req,
        'system',
        'VERCEL_PRODUCTION_ROLLBACK',
        `vercel_deployments/${parsed.data.deploymentId}`,
        'failed',
        {
          deploymentId: parsed.data.deploymentId,
          error: message,
        }
      );
      res.status(message.includes('VERCEL_TOKEN') ? 503 : 502).json({
        ok: false,
        error: message,
      });
    }
  }
);

// --- Centralized Release Governance & Version Manifest (Super Admin) ---
v1Router.get(
  '/admin/releases',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const overview = await getAdminReleasesOverview(req.admin!.idToken);
      res.json(overview);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load release manifest.',
      });
    }
  }
);

const publishReleaseSchema = z.object({
  version: z.string().trim().min(1).max(64).optional(),
  commitSha: z.string().trim().max(64).nullable().optional(),
  branch: z.string().trim().min(1).max(80).optional(),
  releaseNotes: z.string().trim().min(3).max(1000),
  vercelDeploymentId: z.string().trim().max(128).nullable().optional(),
});

v1Router.post(
  '/admin/releases/publish',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = publishReleaseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Release notes (3-1000 chars) are required to publish a live release update.',
        details: parsed.error.flatten(),
      });
      return;
    }
    try {
      const published = await publishVerifiedRelease({
        adminUid: req.admin!.uid,
        adminEmail: req.admin!.email,
        adminIdToken: req.admin!.idToken,
        version: parsed.data.version,
        commitSha: parsed.data.commitSha,
        branch: parsed.data.branch,
        releaseNotes: parsed.data.releaseNotes,
        vercelDeploymentId: parsed.data.vercelDeploymentId,
        source: 'manual_publish',
      });
      await appendAuditLog(
        req,
        'system',
        'PLATFORM_RELEASE_PUBLISHED',
        `system_releases/${published.release.releaseId}`,
        'success',
        {
          version: published.manifest.currentVersion,
          previousVersion: published.manifest.previousVersion,
          commitSha: published.manifest.commitSha,
        }
      );
      res.status(201).json(published);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to publish release manifest.';
      res.status(msg.includes('Only READY') ? 409 : 500).json({ error: msg });
    }
  }
);

v1Router.post(
  '/admin/releases/sync-vercel',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await syncReleaseManifestFromVercel({
        adminUid: req.admin!.uid,
        adminEmail: req.admin!.email,
        adminIdToken: req.admin!.idToken,
      });
      await appendAuditLog(
        req,
        'system',
        'PLATFORM_RELEASE_SYNCED',
        'platform_settings/release_manifest',
        result.synced ? 'success' : 'failed',
        {
          currentVersion: result.manifest.currentVersion,
          deploymentStatus: result.manifest.deploymentStatus,
          failedCount: result.manifest.failedDeployments.length,
        }
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to synchronize Vercel releases.',
      });
    }
  }
);

// --- Super Admin Sanitized Database Backup Snapshot Export ---
v1Router.get(
  '/admin/system-backup/export',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const snapshot = await buildSystemBackupSnapshot(req.admin!.idToken, req.admin!.email);
      await appendAuditLog(req, 'system', 'SYSTEM_BACKUP_EXPORTED', 'platform_backup/snapshot', 'success', {
        counts: snapshot.counts,
      });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="swas-tasks-backup-${new Date().toISOString().slice(0, 10)}.json"`
      );
      res.json(snapshot);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate database backup snapshot.',
      });
    }
  }
);

