import crypto from 'node:crypto';
import {
  findEmailEventDefinition,
  getEmailPreferenceCategory,
  isMandatoryEmailEvent,
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_PLATFORM_URL,
  OFFICIAL_SENDER_DISPLAY_NAME,
  type EmailPreferenceCategory,
} from '../../src/config/platformIdentity.ts';
import type { EmailSummaryDetailRow, WhatsAppSupportEmailConfig } from '../../src/lib/swasEmailBuilder.ts';
import { serverConfig } from '../config.ts';
import { tryGetOrganizationGmailAccessToken } from './aiMailGmail.ts';
import {
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreGetDocWithMeta,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';

export type EmailQueueStatus =
  | 'pending'
  | 'processing'
  | 'sent'
  | 'retry_scheduled'
  | 'failed'
  | 'dead_letter'
  | 'cancelled'
  | 'skipped_by_preference';

export interface EmailQueueJobRecord {
  queueId: string;
  eventId: string;
  idempotencyKey: string;
  eventType: string;
  preferenceCategory: EmailPreferenceCategory;
  scope: 'public_website' | 'control_centre';
  department: string;
  kind: 'automatic' | 'manual' | 'scheduled' | 'bulk';
  toEmail: string;
  recipientName?: string;
  recipientUid?: string;
  recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  title: string;
  greeting?: string;
  bodyText: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  categoryLabel?: string;
  securityNote?: string;
  footerText?: string;
  detailRows?: EmailSummaryDetailRow[];
  vars?: Record<string, string | number | undefined | null>;
  campaignId?: string;
  batchId?: string;
  sourceRecord?: string;
  status: EmailQueueStatus;
  attempts: number;
  maxRetries: number;
  nextRetryAt: string;
  scheduledFor?: string;
  lockedBy?: string;
  lockedUntil?: string;
  lastError?: string;
  lastProvider?: string;
  providerMessageId?: string;
  emailLogId?: string;
  sentAt?: string;
  triggeredByUid: string;
  triggeredByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailDeliveryRuntimeSettings {
  senderDisplayName: string;
  officialEmail: string;
  replyToEmail: string;
  maxRetries: number;
  backoffBaseSeconds: number;
  lockTtlSeconds: number;
  queueBatchSize: number;
  hourlyLimit: number;
  dailyLimit: number;
  updatedAt?: string;
}

export interface EmailPreferenceState {
  uid: string;
  email: string;
  mandatoryEnabled: true;
  taskRecommendations: boolean;
  platformAnnouncements: boolean;
  promotionalEmails: boolean;
  updatedAt: string;
}

let cachedWhatsAppSupport: { value: WhatsAppSupportEmailConfig | undefined; fetchedAtMs: number } | null = null;
let cachedServerGmailToken: { accessToken: string; expiresAtMs: number } | null = null;

export function computeRetryDelaySeconds(attemptNumber: number, baseSeconds = 60): number {
  const safeBase = Math.min(600, Math.max(15, Math.round(baseSeconds)));
  const safeAttempt = Math.max(1, Math.round(attemptNumber));
  return Math.min(3600, safeBase * Math.pow(2, safeAttempt - 1));
}

export function buildDeterministicQueueId(idempotencyKey?: string): string {
  if (idempotencyKey && idempotencyKey.trim()) {
    const hash = crypto.createHash('sha256').update(idempotencyKey.trim()).digest('hex').slice(0, 28);
    return `eq_${hash}`;
  }
  return `eq_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
}

export async function loadWhatsAppSupportFooterConfig(
  idToken?: string
): Promise<WhatsAppSupportEmailConfig | undefined> {
  if (cachedWhatsAppSupport && Date.now() - cachedWhatsAppSupport.fetchedAtMs < 60_000) {
    return cachedWhatsAppSupport.value;
  }
  try {
    const [portalDoc, legacyDoc] = await Promise.all([
      firestoreGetDoc('support_settings', 'default', idToken).catch(() => null),
      firestoreGetDoc('systemSettings', 'support', idToken).catch(() => null),
    ]);
    const doc = portalDoc || legacyDoc;
    if (!doc) {
      const fallback: WhatsAppSupportEmailConfig = {
        enabled: true,
        whatsappLink: 'https://wa.me/254743631804',
        whatsappNumber: '+254743631804',
        supportHours: 'Mon - Sat · 08:00 - 18:00 EAT',
        availabilityStatus: 'online',
      };
      cachedWhatsAppSupport = { value: fallback, fetchedAtMs: Date.now() };
      return fallback;
    }
    const enabled = doc.whatsappEnabled !== false;
    const whatsappLink =
      typeof doc.whatsappLink === 'string' && doc.whatsappLink.trim()
        ? doc.whatsappLink.trim()
        : 'https://wa.me/254743631804';
    const whatsappNumber =
      typeof doc.whatsappNumber === 'string' && doc.whatsappNumber.trim()
        ? doc.whatsappNumber.trim()
        : '+254743631804';
    const supportHours = typeof doc.supportHours === 'string' ? doc.supportHours.trim() : '';
    const availabilityStatus =
      typeof doc.availabilityStatus === 'string' ? doc.availabilityStatus.trim() : '';
    const value: WhatsAppSupportEmailConfig | undefined =
      enabled && (whatsappLink || whatsappNumber)
        ? {
            enabled: true,
            ...(whatsappLink ? { whatsappLink } : {}),
            ...(whatsappNumber ? { whatsappNumber } : {}),
            ...(supportHours ? { supportHours } : {}),
            ...(availabilityStatus ? { availabilityStatus } : {}),
          }
        : undefined;
    cachedWhatsAppSupport = { value, fetchedAtMs: Date.now() };
    return value;
  } catch {
    return undefined;
  }
}

export function invalidateWhatsAppSupportFooterCache(): void {
  cachedWhatsAppSupport = null;
}

export async function resolveServerGmailAccessToken(explicitToken?: string): Promise<string | undefined> {
  if (explicitToken && explicitToken.trim()) {
    return explicitToken.trim();
  }
  const orgOAuth = await tryGetOrganizationGmailAccessToken().catch(() => null);
  if (orgOAuth?.accessToken) {
    return orgOAuth.accessToken;
  }
  if (!serverConfig.gmailClientId || !serverConfig.gmailClientSecret || !serverConfig.gmailRefreshToken) {
    return undefined;
  }
  if (cachedServerGmailToken && cachedServerGmailToken.expiresAtMs - Date.now() > 60_000) {
    return cachedServerGmailToken.accessToken;
  }
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: serverConfig.gmailClientId,
        client_secret: serverConfig.gmailClientSecret,
        refresh_token: serverConfig.gmailRefreshToken,
        grant_type: 'refresh_token',
      }).toString(),
    });
    if (!res.ok) return undefined;
    const json = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) return undefined;
    const ttlMs = Math.max(120, Number(json.expires_in || 3500)) * 1000;
    cachedServerGmailToken = {
      accessToken: json.access_token,
      expiresAtMs: Date.now() + ttlMs,
    };
    return json.access_token;
  } catch {
    return undefined;
  }
}

export async function loadEmailDeliverySettings(idToken?: string): Promise<EmailDeliveryRuntimeSettings> {
  const defaults: EmailDeliveryRuntimeSettings = {
    senderDisplayName: serverConfig.emailSenderName || OFFICIAL_SENDER_DISPLAY_NAME,
    officialEmail: serverConfig.officialPlatformEmail || OFFICIAL_PLATFORM_EMAIL,
    replyToEmail: serverConfig.emailReplyTo || OFFICIAL_PLATFORM_EMAIL,
    maxRetries: serverConfig.emailMaxRetries || 4,
    backoffBaseSeconds: serverConfig.emailBackoffBaseSeconds || 60,
    lockTtlSeconds: 120,
    queueBatchSize: serverConfig.emailQueueBatchSize || 20,
    hourlyLimit: 500,
    dailyLimit: 2500,
  };

  try {
    const [settingsDoc, legacyDoc] = await Promise.all([
      firestoreGetDoc('emailSettings', 'default', idToken).catch(() => null),
      firestoreGetDoc('platform_settings', 'email_configuration', idToken).catch(() => null),
    ]);
    const legacyCfg =
      legacyDoc?.config && typeof legacyDoc.config === 'object'
        ? (legacyDoc.config as Record<string, unknown>)
        : {};
    const senderDisplayName =
      typeof settingsDoc?.senderDisplayName === 'string' && settingsDoc.senderDisplayName.trim()
        ? settingsDoc.senderDisplayName.trim()
        : typeof legacyDoc?.senderDisplayName === 'string' && legacyDoc.senderDisplayName.trim()
        ? legacyDoc.senderDisplayName.trim()
        : defaults.senderDisplayName;
    const replyToEmail =
      typeof settingsDoc?.replyToEmail === 'string' && settingsDoc.replyToEmail.trim()
        ? settingsDoc.replyToEmail.trim().toLowerCase()
        : typeof legacyDoc?.replyToEmail === 'string' && legacyDoc.replyToEmail.trim()
        ? legacyDoc.replyToEmail.trim().toLowerCase()
        : defaults.replyToEmail;

    return {
      senderDisplayName,
      officialEmail: defaults.officialEmail,
      replyToEmail,
      maxRetries:
        typeof settingsDoc?.maxRetries === 'number' && settingsDoc.maxRetries >= 1
          ? Math.min(10, Math.round(settingsDoc.maxRetries))
          : defaults.maxRetries,
      backoffBaseSeconds:
        typeof settingsDoc?.backoffBaseSeconds === 'number' && settingsDoc.backoffBaseSeconds >= 15
          ? Math.min(600, Math.round(settingsDoc.backoffBaseSeconds))
          : defaults.backoffBaseSeconds,
      lockTtlSeconds:
        typeof settingsDoc?.lockTtlSeconds === 'number' && settingsDoc.lockTtlSeconds >= 30
          ? Math.min(600, Math.round(settingsDoc.lockTtlSeconds))
          : defaults.lockTtlSeconds,
      queueBatchSize:
        typeof settingsDoc?.queueBatchSize === 'number' && settingsDoc.queueBatchSize >= 1
          ? Math.min(100, Math.round(settingsDoc.queueBatchSize))
          : defaults.queueBatchSize,
      hourlyLimit:
        typeof settingsDoc?.hourlyLimit === 'number' && settingsDoc.hourlyLimit > 0
          ? Math.min(10000, Math.round(settingsDoc.hourlyLimit))
          : typeof legacyCfg.hourlyLimit === 'number' && legacyCfg.hourlyLimit > 0
          ? Math.min(10000, Math.round(legacyCfg.hourlyLimit))
          : defaults.hourlyLimit,
      dailyLimit:
        typeof settingsDoc?.dailyLimit === 'number' && settingsDoc.dailyLimit > 0
          ? Math.min(50000, Math.round(settingsDoc.dailyLimit))
          : typeof legacyCfg.dailyLimit === 'number' && legacyCfg.dailyLimit > 0
          ? Math.min(50000, Math.round(legacyCfg.dailyLimit))
          : defaults.dailyLimit,
      updatedAt:
        typeof settingsDoc?.updatedAt === 'string' ? settingsDoc.updatedAt : undefined,
    };
  } catch {
    return defaults;
  }
}

export async function saveEmailDeliverySettings(
  updates: Partial<EmailDeliveryRuntimeSettings>,
  updatedByUid: string,
  idToken: string
): Promise<EmailDeliveryRuntimeSettings> {
  const current = await loadEmailDeliverySettings(idToken);
  const now = new Date().toISOString();
  const next: EmailDeliveryRuntimeSettings = {
    senderDisplayName: (updates.senderDisplayName ?? current.senderDisplayName).trim().slice(0, 120) || OFFICIAL_SENDER_DISPLAY_NAME,
    officialEmail: current.officialEmail,
    replyToEmail: (updates.replyToEmail ?? current.replyToEmail).trim().toLowerCase().slice(0, 254) || OFFICIAL_PLATFORM_EMAIL,
    maxRetries: Math.min(10, Math.max(1, Math.round(updates.maxRetries ?? current.maxRetries))),
    backoffBaseSeconds: Math.min(600, Math.max(15, Math.round(updates.backoffBaseSeconds ?? current.backoffBaseSeconds))),
    lockTtlSeconds: Math.min(600, Math.max(30, Math.round(updates.lockTtlSeconds ?? current.lockTtlSeconds))),
    queueBatchSize: Math.min(100, Math.max(1, Math.round(updates.queueBatchSize ?? current.queueBatchSize))),
    hourlyLimit: Math.min(10000, Math.max(10, Math.round(updates.hourlyLimit ?? current.hourlyLimit))),
    dailyLimit: Math.min(50000, Math.max(10, Math.round(updates.dailyLimit ?? current.dailyLimit))),
    updatedAt: now,
  };

  await firestoreSetDoc(
    'emailSettings',
    'default',
    {
      settingsId: 'default',
      ...next,
      updatedByUid,
    },
    idToken
  );

  // Sync key fields into legacy platform_settings/email_configuration so existing settings tabs stay aligned
  const legacyDoc = await firestoreGetDoc('platform_settings', 'email_configuration', idToken).catch(() => null);
  if (legacyDoc) {
    const legacyCfg =
      legacyDoc.config && typeof legacyDoc.config === 'object'
        ? { ...(legacyDoc.config as Record<string, unknown>) }
        : {};
    legacyCfg.senderName = next.senderDisplayName;
    legacyCfg.replyToEmail = next.replyToEmail;
    legacyCfg.hourlyLimit = next.hourlyLimit;
    legacyCfg.dailyLimit = next.dailyLimit;
    await firestorePatchFields(
      'platform_settings',
      'email_configuration',
      {
        senderDisplayName: next.senderDisplayName,
        replyToEmail: next.replyToEmail,
        config: legacyCfg,
        updatedBy: updatedByUid,
        updatedAt: now,
      },
      idToken
    ).catch(() => undefined);
  }

  return next;
}

export async function getUserEmailPreferences(
  uid: string,
  email: string,
  idToken?: string
): Promise<EmailPreferenceState> {
  const existing = await firestoreGetDoc('emailPreferences', uid, idToken).catch(() => null);
  const now = new Date().toISOString();
  if (!existing) {
    return {
      uid,
      email: email.trim().toLowerCase(),
      mandatoryEnabled: true,
      taskRecommendations: true,
      platformAnnouncements: true,
      promotionalEmails: false,
      updatedAt: now,
    };
  }
  return {
    uid,
    email: typeof existing.email === 'string' && existing.email ? existing.email : email.trim().toLowerCase(),
    mandatoryEnabled: true,
    taskRecommendations: existing.taskRecommendations !== false,
    platformAnnouncements: existing.platformAnnouncements !== false,
    promotionalEmails: existing.promotionalEmails === true,
    updatedAt: typeof existing.updatedAt === 'string' ? existing.updatedAt : now,
  };
}

export async function saveUserEmailPreferences(
  params: {
    uid: string;
    email: string;
    taskRecommendations?: boolean;
    platformAnnouncements?: boolean;
    promotionalEmails?: boolean;
  },
  idToken: string
): Promise<EmailPreferenceState> {
  const current = await getUserEmailPreferences(params.uid, params.email, idToken);
  const now = new Date().toISOString();
  const next: EmailPreferenceState = {
    uid: params.uid,
    email: params.email.trim().toLowerCase(),
    mandatoryEnabled: true, // Locked on — transactional & security notifications cannot be opted out
    taskRecommendations: params.taskRecommendations ?? current.taskRecommendations,
    platformAnnouncements: params.platformAnnouncements ?? current.platformAnnouncements,
    promotionalEmails: params.promotionalEmails ?? current.promotionalEmails,
    updatedAt: now,
  };
  await firestoreSetDoc('emailPreferences', params.uid, next as unknown as Record<string, unknown>, idToken);
  return next;
}

export async function checkRecipientEmailPreference(params: {
  eventType: string;
  recipientUid?: string;
  recipientEmail: string;
  idToken?: string;
}): Promise<{ allowed: boolean; category: EmailPreferenceCategory; reason?: string }> {
  const category = getEmailPreferenceCategory(params.eventType);
  if (category === 'mandatory' || isMandatoryEmailEvent(params.eventType)) {
    return { allowed: true, category: 'mandatory' };
  }
  if (!params.recipientUid) {
    // No uid bound (e.g. promotional/custom email without user profile): default-allow Announcements, default-deny Promotions unless explicit
    if (category === 'promotionalEmails') {
      return {
        allowed: false,
        category,
        reason: 'Promotional emails require explicit user opt-in on an authenticated SWAS TASKS account.',
      };
    }
    return { allowed: true, category };
  }
  const prefs = await getUserEmailPreferences(
    params.recipientUid,
    params.recipientEmail,
    params.idToken
  );
  if (category === 'taskRecommendations' && !prefs.taskRecommendations) {
    return { allowed: false, category, reason: 'Recipient disabled optional Task Recommendation alerts.' };
  }
  if (category === 'platformAnnouncements' && !prefs.platformAnnouncements) {
    return { allowed: false, category, reason: 'Recipient disabled optional Platform Announcements.' };
  }
  if (category === 'promotionalEmails' && !prefs.promotionalEmails) {
    return { allowed: false, category, reason: 'Recipient has not opted in to Promotional emails.' };
  }
  return { allowed: true, category };
}

export async function incrementDailyDeliveryReport(params: {
  outcome: 'queued' | 'sent' | 'retried' | 'failed' | 'dead_letter' | 'skipped';
  eventType?: string;
  idToken: string;
}): Promise<void> {
  const dateKey = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  try {
    const existing = await firestoreGetDoc('emailDeliveryReports', dateKey, params.idToken).catch(() => null);
    const totalQueued = Number(existing?.totalQueued || 0) + (params.outcome === 'queued' ? 1 : 0);
    const totalSent = Number(existing?.totalSent || 0) + (params.outcome === 'sent' ? 1 : 0);
    const totalRetried = Number(existing?.totalRetried || 0) + (params.outcome === 'retried' ? 1 : 0);
    const totalFailed = Number(existing?.totalFailed || 0) + (params.outcome === 'failed' ? 1 : 0);
    const totalDeadLetter = Number(existing?.totalDeadLetter || 0) + (params.outcome === 'dead_letter' ? 1 : 0);
    const totalSkipped = Number(existing?.totalSkipped || 0) + (params.outcome === 'skipped' ? 1 : 0);
    await firestoreSetDoc(
      'emailDeliveryReports',
      dateKey,
      {
        reportId: dateKey,
        date: dateKey,
        totalQueued,
        totalSent,
        totalRetried,
        totalFailed,
        totalDeadLetter,
        totalSkipped,
        lastEventType: (params.eventType || '').slice(0, 64),
        updatedAt: now,
      },
      params.idToken
    );
  } catch {
    // Non-blocking report metric sync
  }
}

export async function recordEmailEvent(params: {
  eventType: string;
  department: string;
  recipientEmail: string;
  recipientUid?: string;
  sourceRecord?: string;
  idempotencyKey?: string;
  queueId: string;
  triggeredByUid: string;
  idToken: string;
}): Promise<string> {
  const eventId = `emevt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  await firestoreSetDoc(
    'emailEvents',
    eventId,
    {
      eventId,
      queueId: params.queueId,
      eventType: params.eventType.slice(0, 64),
      preferenceCategory: getEmailPreferenceCategory(params.eventType),
      department: params.department.slice(0, 64),
      recipientEmail: params.recipientEmail.trim().toLowerCase().slice(0, 254),
      ...(params.recipientUid ? { recipientUid: params.recipientUid.slice(0, 128) } : {}),
      ...(params.sourceRecord ? { sourceRecord: params.sourceRecord.slice(0, 200) } : {}),
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey.slice(0, 160) } : {}),
      triggeredByUid: params.triggeredByUid.slice(0, 128),
      createdAt: now,
    },
    params.idToken
  ).catch(() => undefined);
  return eventId;
}

export async function enqueueEmailJob(params: {
  toEmail: string;
  recipientName?: string;
  recipientUid?: string;
  recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
  ccEmails?: string[];
  bccEmails?: string[];
  scope: 'public_website' | 'control_centre';
  department: string;
  kind?: 'automatic' | 'manual' | 'scheduled' | 'bulk';
  eventType: string;
  subject: string;
  title: string;
  greeting?: string;
  bodyText: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  categoryLabel?: string;
  securityNote?: string;
  footerText?: string;
  detailRows?: EmailSummaryDetailRow[];
  vars?: Record<string, string | number | undefined | null>;
  campaignId?: string;
  batchId?: string;
  sourceRecord?: string;
  idempotencyKey?: string;
  scheduledFor?: string;
  triggeredByUid: string;
  triggeredByEmail?: string;
  idToken: string;
}): Promise<{ queued: boolean; deduplicated: boolean; job: EmailQueueJobRecord }> {
  const settings = await loadEmailDeliverySettings(params.idToken);
  const now = new Date().toISOString();
  const idempotencyKey =
    (params.idempotencyKey || '').trim() ||
    `auto_${params.eventType}_${params.toEmail.trim().toLowerCase()}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const queueId = buildDeterministicQueueId(params.idempotencyKey ? idempotencyKey : undefined);
  const eventDef = findEmailEventDefinition(params.eventType);
  const category = getEmailPreferenceCategory(params.eventType);

  const job: EmailQueueJobRecord = {
    queueId,
    eventId: '',
    idempotencyKey: idempotencyKey.slice(0, 160),
    eventType: params.eventType.slice(0, 64),
    preferenceCategory: category,
    scope: params.scope || eventDef?.scope || 'public_website',
    department: (params.department || 'platform_settings').slice(0, 64),
    kind: params.kind || 'automatic',
    toEmail: params.toEmail.trim().toLowerCase().slice(0, 254),
    ...(params.recipientName ? { recipientName: params.recipientName.slice(0, 140) } : {}),
    ...(params.recipientUid ? { recipientUid: params.recipientUid.slice(0, 128) } : {}),
    ...(params.recipientType ? { recipientType: params.recipientType } : {}),
    ...(params.ccEmails && params.ccEmails.length > 0 ? { ccEmails: params.ccEmails.slice(0, 20) } : {}),
    ...(params.bccEmails && params.bccEmails.length > 0 ? { bccEmails: params.bccEmails.slice(0, 50) } : {}),
    subject: params.subject.slice(0, 240),
    title: params.title.slice(0, 240),
    ...(params.greeting ? { greeting: params.greeting.slice(0, 200) } : {}),
    bodyText: params.bodyText.slice(0, 16000),
    ...(params.bodyHtml ? { bodyHtml: params.bodyHtml.slice(0, 32000) } : {}),
    ...(params.ctaLabel ? { ctaLabel: params.ctaLabel.slice(0, 80) } : {}),
    ...(params.ctaUrl ? { ctaUrl: params.ctaUrl.slice(0, 500) } : {}),
    ...(params.categoryLabel ? { categoryLabel: params.categoryLabel.slice(0, 80) } : {}),
    ...(params.securityNote ? { securityNote: params.securityNote.slice(0, 1000) } : {}),
    ...(params.footerText ? { footerText: params.footerText.slice(0, 1000) } : {}),
    ...(params.detailRows && params.detailRows.length > 0 ? { detailRows: params.detailRows.slice(0, 10) } : {}),
    ...(params.vars ? { vars: params.vars } : {}),
    ...(params.campaignId ? { campaignId: params.campaignId.slice(0, 128) } : {}),
    ...(params.batchId ? { batchId: params.batchId.slice(0, 128) } : {}),
    ...(params.sourceRecord ? { sourceRecord: params.sourceRecord.slice(0, 200) } : {}),
    status: 'pending',
    attempts: 0,
    maxRetries: settings.maxRetries,
    nextRetryAt: params.scheduledFor && new Date(params.scheduledFor).getTime() > Date.now()
      ? new Date(params.scheduledFor).toISOString()
      : now,
    ...(params.scheduledFor ? { scheduledFor: params.scheduledFor } : {}),
    triggeredByUid: (params.triggeredByUid || 'system').slice(0, 128),
    ...(params.triggeredByEmail ? { triggeredByEmail: params.triggeredByEmail.slice(0, 254) } : {}),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await firestoreCommitWrites(
      [
        {
          collection: 'emailQueue',
          docId: queueId,
          payload: job as unknown as Record<string, unknown>,
          currentDocument: { exists: false },
        },
      ],
      params.idToken
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const status = (err as { status?: number } | null)?.status;
    const isDuplicateCandidate =
      status === 409 ||
      status === 403 ||
      msg.includes('ALREADY_EXISTS') ||
      msg.includes('409') ||
      msg.includes('FAILED_PRECONDITION') ||
      msg.includes('PERMISSION_DENIED') ||
      msg.includes('(403)');
    if (isDuplicateCandidate) {
      const existing = await firestoreGetDoc('emailQueue', queueId, params.idToken).catch(() => null);
      if (existing) {
        return {
          queued: false,
          deduplicated: true,
          job: existing as unknown as EmailQueueJobRecord,
        };
      }
    }
    throw err;
  }

  const eventId = await recordEmailEvent({
    eventType: job.eventType,
    department: job.department,
    recipientEmail: job.toEmail,
    recipientUid: job.recipientUid,
    sourceRecord: job.sourceRecord,
    idempotencyKey: job.idempotencyKey,
    queueId,
    triggeredByUid: job.triggeredByUid,
    idToken: params.idToken,
  });
  job.eventId = eventId;
  await firestorePatchFields('emailQueue', queueId, { eventId }, params.idToken).catch(() => undefined);
  await incrementDailyDeliveryReport({
    outcome: 'queued',
    eventType: job.eventType,
    idToken: params.idToken,
  });

  return { queued: true, deduplicated: false, job };
}

export async function claimQueueJobLease(
  queueId: string,
  lockOwner: string,
  lockTtlSeconds: number,
  idToken: string
): Promise<EmailQueueJobRecord | null> {
  const meta = await firestoreGetDocWithMeta('emailQueue', queueId, idToken).catch(() => null);
  if (!meta || !meta.updateTime) return null;
  const doc = meta.data as unknown as EmailQueueJobRecord;
  const status = String(doc.status || '');
  if (status !== 'pending' && status !== 'retry_scheduled') {
    if (status === 'processing' && doc.lockedUntil && Date.parse(doc.lockedUntil) > Date.now()) {
      return null;
    }
    if (status !== 'processing') {
      return null;
    }
  }
  const nowMs = Date.now();
  const nextRetryMs = doc.nextRetryAt ? Date.parse(doc.nextRetryAt) : 0;
  if (Number.isFinite(nextRetryMs) && nextRetryMs > nowMs + 1000 && status === 'retry_scheduled') {
    return null;
  }

  const nowIso = new Date(nowMs).toISOString();
  const lockedUntil = new Date(nowMs + Math.max(30, lockTtlSeconds) * 1000).toISOString();

  try {
    await firestoreCommitWrites(
      [
        {
          collection: 'emailQueue',
          docId: queueId,
          payload: {
            status: 'processing',
            lockedBy: lockOwner,
            lockedUntil,
            updatedAt: nowIso,
          },
          updateMaskFields: ['status', 'lockedBy', 'lockedUntil', 'updatedAt'],
          currentDocument: { updateTime: meta.updateTime },
        },
      ],
      idToken
    );
    return {
      ...doc,
      status: 'processing',
      lockedBy: lockOwner,
      lockedUntil,
      updatedAt: nowIso,
    };
  } catch {
    // Lost optimistic concurrency race — another worker owns this item
    return null;
  }
}

export interface QueueDispatchExecutorResult {
  sent: boolean;
  status: string;
  provider: string;
  providerMessageId?: string;
  detail: string;
  error?: string;
  sentAt?: string;
  emailLogId?: string;
}

export async function executeQueuedEmailJob(params: {
  queueId: string;
  idToken: string;
  gmailAccessToken?: string;
  lockOwner?: string;
  ignoreScheduleWait?: boolean;
  transportFn: (job: EmailQueueJobRecord, effectiveGmailToken?: string) => Promise<QueueDispatchExecutorResult>;
}): Promise<{
  outcome: 'sent' | 'retry_scheduled' | 'dead_letter' | 'skipped_by_preference' | 'locked_or_unavailable';
  job: EmailQueueJobRecord | null;
}> {
  const settings = await loadEmailDeliverySettings(params.idToken);
  const lockOwner = params.lockOwner || `srv_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;

  if (params.ignoreScheduleWait) {
    await firestorePatchFields(
      'emailQueue',
      params.queueId,
      { nextRetryAt: new Date().toISOString(), status: 'pending', lockedUntil: '' },
      params.idToken
    ).catch(() => undefined);
  }

  const claimed = await claimQueueJobLease(
    params.queueId,
    lockOwner,
    settings.lockTtlSeconds,
    params.idToken
  );
  if (!claimed) {
    return { outcome: 'locked_or_unavailable', job: null };
  }

  // Enforce user notification preferences before dispatching
  const prefCheck = await checkRecipientEmailPreference({
    eventType: claimed.eventType,
    recipientUid: claimed.recipientUid,
    recipientEmail: claimed.toEmail,
    idToken: params.idToken,
  });

  if (!prefCheck.allowed) {
    const now = new Date().toISOString();
    const updated = await firestorePatchFields(
      'emailQueue',
      params.queueId,
      {
        status: 'skipped_by_preference',
        lastError: prefCheck.reason || 'Skipped due to user preference opt-out.',
        lockedBy: '',
        lockedUntil: '',
        updatedAt: now,
      },
      params.idToken
    );
    await incrementDailyDeliveryReport({
      outcome: 'skipped',
      eventType: claimed.eventType,
      idToken: params.idToken,
    });
    return {
      outcome: 'skipped_by_preference',
      job: updated as unknown as EmailQueueJobRecord,
    };
  }

  const resolvedGmailToken = await resolveServerGmailAccessToken(params.gmailAccessToken);
  const delivery = await params.transportFn(claimed, resolvedGmailToken);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (delivery.sent || delivery.status === 'duplicate_blocked') {
    const updated = await firestorePatchFields(
      'emailQueue',
      params.queueId,
      {
        status: 'sent',
        lastProvider: delivery.provider.slice(0, 80),
        providerMessageId: (delivery.providerMessageId || '').slice(0, 160),
        ...(delivery.emailLogId ? { emailLogId: delivery.emailLogId } : {}),
        sentAt: delivery.sentAt || nowIso,
        lastError: '',
        lockedBy: '',
        lockedUntil: '',
        updatedAt: nowIso,
      },
      params.idToken
    );
    await incrementDailyDeliveryReport({
      outcome: 'sent',
      eventType: claimed.eventType,
      idToken: params.idToken,
    });
    return { outcome: 'sent', job: updated as unknown as EmailQueueJobRecord };
  }

  const nextAttempts = Number(claimed.attempts || 0) + 1;
  const maxRetries = Math.max(1, Number(claimed.maxRetries || settings.maxRetries));
  const isPermanentRejection = delivery.status === 'rejected';
  const errSummary = (delivery.error || delivery.detail || 'Email delivery failed').slice(0, 800);

  if (!isPermanentRejection && nextAttempts < maxRetries) {
    const delaySec = computeRetryDelaySeconds(nextAttempts, settings.backoffBaseSeconds);
    const nextRetryAt = new Date(nowMs + delaySec * 1000).toISOString();
    const updated = await firestorePatchFields(
      'emailQueue',
      params.queueId,
      {
        status: 'retry_scheduled',
        attempts: nextAttempts,
        nextRetryAt,
        lastError: errSummary,
        lastProvider: delivery.provider.slice(0, 80),
        ...(delivery.emailLogId ? { emailLogId: delivery.emailLogId } : {}),
        lockedBy: '',
        lockedUntil: '',
        updatedAt: nowIso,
      },
      params.idToken
    );
    await incrementDailyDeliveryReport({
      outcome: nextAttempts > 1 ? 'retried' : 'failed',
      eventType: claimed.eventType,
      idToken: params.idToken,
    });
    return { outcome: 'retry_scheduled', job: updated as unknown as EmailQueueJobRecord };
  }

  // Max retries exhausted or permanent rejection -> Dead-Letter + Failure Record
  const failureId = `fail_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const updated = await firestorePatchFields(
    'emailQueue',
    params.queueId,
    {
      status: 'dead_letter',
      attempts: nextAttempts,
      lastError: errSummary,
      lastProvider: delivery.provider.slice(0, 80),
      ...(delivery.emailLogId ? { emailLogId: delivery.emailLogId } : {}),
      lockedBy: '',
      lockedUntil: '',
      updatedAt: nowIso,
    },
    params.idToken
  );

  await firestoreSetDoc(
    'notificationFailures',
    failureId,
    {
      failureId,
      queueId: params.queueId,
      idempotencyKey: claimed.idempotencyKey,
      eventType: claimed.eventType,
      department: claimed.department,
      recipientEmail: claimed.toEmail,
      recipientUid: claimed.recipientUid || '',
      subject: claimed.subject,
      attempts: nextAttempts,
      maxRetries,
      lastError: errSummary,
      lastProvider: delivery.provider.slice(0, 80),
      sourceRecord: claimed.sourceRecord || '',
      resolved: false,
      createdAt: nowIso,
    },
    params.idToken
  ).catch(() => undefined);

  await incrementDailyDeliveryReport({
    outcome: 'dead_letter',
    eventType: claimed.eventType,
    idToken: params.idToken,
  });

  // Notify Super Admins about the dead-lettered item (guard against recursion on admin_dead_letter_alert itself)
  if (claimed.eventType !== 'admin_dead_letter_alert' && delivery.status !== 'not_configured') {
    void notifyAdminsDeadLetterFailure({
      queueId: params.queueId,
      failureId,
      eventType: claimed.eventType,
      recipientEmail: claimed.toEmail,
      errorMessage: errSummary,
      idToken: params.idToken,
      gmailAccessToken: resolvedGmailToken,
      transportFn: params.transportFn,
    }).catch(() => undefined);
  }

  return { outcome: 'dead_letter', job: updated as unknown as EmailQueueJobRecord };
}

async function notifyAdminsDeadLetterFailure(params: {
  queueId: string;
  failureId: string;
  eventType: string;
  recipientEmail: string;
  errorMessage: string;
  idToken: string;
  gmailAccessToken?: string;
  transportFn: (job: EmailQueueJobRecord, effectiveGmailToken?: string) => Promise<QueueDispatchExecutorResult>;
}): Promise<void> {
  const admins = await firestoreListCollection('admin_users', params.idToken, 50).catch(() => []);
  const superAdmins = admins.filter(
    (a) => a.status === 'active' && a.role === 'SUPER_ADMIN' && typeof a.email === 'string' && a.email.includes('@')
  );
  for (const sa of superAdmins.slice(0, 3)) {
    const email = String(sa.email).trim().toLowerCase();
    const syntheticJob: EmailQueueJobRecord = {
      queueId: `dl_alert_${params.failureId}`,
      eventId: params.failureId,
      idempotencyKey: `dl_alert_${params.failureId}_${email}`,
      eventType: 'admin_dead_letter_alert',
      preferenceCategory: 'mandatory',
      scope: 'control_centre',
      department: 'email_centre',
      kind: 'automatic',
      toEmail: email,
      recipientName: String(sa.displayName || 'Super Administrator'),
      recipientUid: String(sa.uid || ''),
      recipientType: 'admin',
      subject: `SWAS TASKS Alert – Automated Notification Dead-Lettered (${params.eventType})`,
      title: 'SWAS MAIL Dead-Letter Failure Alert',
      greeting: `Hello ${String(sa.displayName || 'Super Administrator')},`,
      bodyText: `Automated email job ${params.queueId} (${params.eventType}) to ${params.recipientEmail} failed after max retries and moved to Dead-Letter Queue (${params.failureId}). Error: ${params.errorMessage}`,
      ctaLabel: 'INSPECT SWAS MAIL QUEUE →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/control-centre#/email_centre/failed`,
      status: 'pending',
      attempts: 0,
      maxRetries: 1,
      nextRetryAt: new Date().toISOString(),
      triggeredByUid: 'system',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await params.transportFn(syntheticJob, params.gmailAccessToken).catch(() => undefined);
  }
}

export async function processDueEmailQueueBatch(params: {
  idToken: string;
  gmailAccessToken?: string;
  limit?: number;
  transportFn: (job: EmailQueueJobRecord, effectiveGmailToken?: string) => Promise<QueueDispatchExecutorResult>;
}): Promise<{ processed: number; sent: number; retried: number; deadLettered: number; skipped: number }> {
  const settings = await loadEmailDeliverySettings(params.idToken);
  const batchLimit = Math.min(100, Math.max(1, params.limit || settings.queueBatchSize));
  const [pendingDocs, retryDocs] = await Promise.all([
    firestoreQueryByField('emailQueue', 'status', 'EQUAL', 'pending', params.idToken, batchLimit).catch(() => []),
    firestoreQueryByField('emailQueue', 'status', 'EQUAL', 'retry_scheduled', params.idToken, batchLimit).catch(() => []),
  ]);

  const nowMs = Date.now();
  const dueJobs = [...pendingDocs, ...retryDocs]
    .filter((d) => {
      const nextMs = typeof d.nextRetryAt === 'string' ? Date.parse(d.nextRetryAt) : 0;
      return !nextMs || nextMs <= nowMs;
    })
    .slice(0, batchLimit);

  let processed = 0;
  let sent = 0;
  let retried = 0;
  let deadLettered = 0;
  let skipped = 0;

  for (const row of dueJobs) {
    const queueId = String(row.queueId || row.id || '');
    if (!queueId) continue;
    const res = await executeQueuedEmailJob({
      queueId,
      idToken: params.idToken,
      gmailAccessToken: params.gmailAccessToken,
      transportFn: params.transportFn,
    });
    if (res.outcome === 'locked_or_unavailable') continue;
    processed += 1;
    if (res.outcome === 'sent') sent += 1;
    else if (res.outcome === 'retry_scheduled') retried += 1;
    else if (res.outcome === 'dead_letter') deadLettered += 1;
    else if (res.outcome === 'skipped_by_preference') skipped += 1;
  }

  return { processed, sent, retried, deadLettered, skipped };
}
