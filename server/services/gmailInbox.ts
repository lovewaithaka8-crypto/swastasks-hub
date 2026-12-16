import crypto from 'node:crypto';
import type {
  MailAccountRecord,
  MailAuditLogRecord,
  MailInboxAttachment,
  MailInboxDetail,
  MailInboxMessage,
  MailSettingsRecord,
} from '../../src/types/admin.ts';
import { OFFICIAL_PLATFORM_EMAIL } from '../../src/config/platformIdentity.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  extractPlainText,
  inspectGmailOAuthToken,
  normalizeEmailAddress,
  sanitizeEmailHtml,
  sendPlatformEmail,
} from './messaging.ts';

export function buildMailAccountId(email: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(normalizeEmailAddress(email))
    .digest('hex')
    .slice(0, 20);
  return `macc_${digest}`;
}

export function buildMailInboxDocId(accountId: string, gmailMessageId: string): string {
  const cleanMsg = gmailMessageId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return `${accountId}__${cleanMsg}`;
}

export async function recordMailAuditLog(
  entry: Omit<MailAuditLogRecord, 'auditId' | 'createdAt'>,
  idToken: string
): Promise<void> {
  const auditId = `maud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const doc: MailAuditLogRecord = {
    auditId,
    ...entry,
    createdAt: new Date().toISOString(),
  };
  await firestoreSetDoc(
    'mail_audit_logs',
    auditId,
    doc as unknown as Record<string, unknown>,
    idToken
  ).catch(() => undefined);
}

export async function loadMailSettings(idToken?: string): Promise<MailSettingsRecord> {
  const existing = await firestoreGetDoc('mail_settings', 'default', idToken).catch(() => null);
  if (existing) {
    return {
      settingId: 'default',
      defaultSenderAccountId:
        typeof existing.defaultSenderAccountId === 'string'
          ? existing.defaultSenderAccountId
          : undefined,
      defaultSenderEmail:
        typeof existing.defaultSenderEmail === 'string'
          ? normalizeEmailAddress(existing.defaultSenderEmail)
          : undefined,
      departmentDefaultAccountMap:
        existing.departmentDefaultAccountMap &&
        typeof existing.departmentDefaultAccountMap === 'object'
          ? (existing.departmentDefaultAccountMap as Record<string, string>)
          : {},
      autoSyncInbox: existing.autoSyncInbox !== false,
      syncIntervalMinutes:
        typeof existing.syncIntervalMinutes === 'number'
          ? existing.syncIntervalMinutes
          : 5,
      updatedAt: String(existing.updatedAt || ''),
      updatedByUid:
        typeof existing.updatedByUid === 'string' ? existing.updatedByUid : undefined,
    };
  }
  return {
    settingId: 'default',
    departmentDefaultAccountMap: {},
    autoSyncInbox: true,
    syncIntervalMinutes: 5,
    updatedAt: '',
  };
}

export async function syncDefaultSettingsForAccountList(
  idToken: string,
  actorUid: string,
  overrideDefaultAccount?: MailAccountRecord
): Promise<MailSettingsRecord> {
  const accountsRaw = await firestoreListCollection('mail_accounts', idToken, 100).catch(() => []);
  const accounts = accountsRaw as unknown as MailAccountRecord[];
  const currentSettings = await loadMailSettings(idToken);

  const deptMap: Record<string, string> = {};
  for (const acc of accounts) {
    if (acc.status === 'disconnected') continue;
    for (const dept of acc.departments || []) {
      deptMap[dept] = acc.email;
    }
  }

  let defaultAcc =
    overrideDefaultAccount ||
    accounts.find((a) => a.isDefault && a.status !== 'disconnected') ||
    accounts.find((a) => a.status === 'connected') ||
    accounts.find((a) => a.status !== 'disconnected');

  const nextSettings: MailSettingsRecord = {
    settingId: 'default',
    ...(defaultAcc ? { defaultSenderAccountId: defaultAcc.accountId } : {}),
    ...(defaultAcc ? { defaultSenderEmail: defaultAcc.email } : {}),
    departmentDefaultAccountMap: deptMap,
    autoSyncInbox: currentSettings.autoSyncInbox,
    syncIntervalMinutes: currentSettings.syncIntervalMinutes,
    updatedAt: new Date().toISOString(),
    updatedByUid: actorUid,
  };

  await firestoreSetDoc(
    'mail_settings',
    'default',
    nextSettings as unknown as Record<string, unknown>,
    idToken
  );

  return nextSettings;
}

export async function registerConnectedGoogleAccount(params: {
  accessToken: string;
  actor: { uid: string; email: string; idToken: string };
  label?: string;
  setAsDefault?: boolean;
  departments?: string[];
  displayNameHint?: string;
  photoUrlHint?: string;
}): Promise<{
  account: MailAccountRecord;
  settings: MailSettingsRecord;
  verification: Awaited<ReturnType<typeof inspectGmailOAuthToken>>;
}> {
  const verification = await inspectGmailOAuthToken(params.accessToken);
  if (!verification.authorized || !verification.connectedEmail) {
    throw new Error(
      verification.error || 'Google OAuth authorization could not be verified.'
    );
  }
  if (!verification.hasGmailSendScope) {
    throw new Error(
      verification.error ||
        'Google sign-in did not grant Gmail permissions. Grant Gmail access when connecting.'
    );
  }

  const email = normalizeEmailAddress(verification.connectedEmail);
  const accountId = buildMailAccountId(email);
  const now = new Date().toISOString();

  const allExistingRaw = await firestoreListCollection('mail_accounts', params.actor.idToken, 100).catch(
    () => []
  );
  const allExisting = allExistingRaw as unknown as MailAccountRecord[];
  const existing = allExisting.find((a) => a.accountId === accountId) || null;
  const activeCount = allExisting.filter((a) => a.status !== 'disconnected').length;

  const isOfficial = email === normalizeEmailAddress(OFFICIAL_PLATFORM_EMAIL);
  const shouldBeDefault =
    Boolean(params.setAsDefault) ||
    existing?.isDefault === true ||
    activeCount === 0;

  if (shouldBeDefault) {
    for (const acc of allExisting) {
      if (acc.accountId !== accountId && acc.isDefault) {
        await firestorePatchFields(
          'mail_accounts',
          acc.accountId,
          { isDefault: false, updatedAt: now },
          params.actor.idToken
        ).catch(() => undefined);
      }
    }
  }

  const defaultLabel =
    params.label?.trim() ||
    existing?.label ||
    (isOfficial ? 'SWAS TASKS Official' : verification.displayName || email.split('@')[0]);

  const record: MailAccountRecord = {
    accountId,
    email,
    displayName:
      verification.displayName ||
      params.displayNameHint?.trim() ||
      existing?.displayName ||
      defaultLabel,
    ...(verification.photoUrl || params.photoUrlHint || existing?.photoUrl
      ? { photoUrl: verification.photoUrl || params.photoUrlHint || existing?.photoUrl }
      : {}),
    label: defaultLabel.slice(0, 80),
    provider: 'google_oauth',
    status: 'connected',
    isDefault: shouldBeDefault,
    isOfficialDefault: isOfficial,
    departments:
      Array.isArray(params.departments) && params.departments.length > 0
        ? params.departments.slice(0, 12)
        : existing?.departments || [],
    scopes: verification.scopes,
    inboxSyncEnabled: verification.inboxReadSupported !== false,
    ...(verification.historyId ? { historyId: verification.historyId } : existing?.historyId ? { historyId: existing.historyId } : {}),
    ...(typeof verification.messagesTotal === 'number'
      ? { messagesTotal: verification.messagesTotal }
      : {}),
    ...(typeof verification.threadsTotal === 'number'
      ? { threadsTotal: verification.threadsTotal }
      : {}),
    ...(existing?.lastSyncedAt ? { lastSyncedAt: existing.lastSyncedAt } : {}),
    connectedByUid: existing?.connectedByUid || params.actor.uid,
    connectedByEmail: params.actor.email,
    lastError: '',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  // Security check: NO accessToken or refreshToken ever written to Firestore.
  await firestoreSetDoc(
    'mail_accounts',
    accountId,
    record as unknown as Record<string, unknown>,
    params.actor.idToken
  );

  const settings = await syncDefaultSettingsForAccountList(
    params.actor.idToken,
    params.actor.uid,
    shouldBeDefault ? record : undefined
  );

  await recordMailAuditLog(
    {
      action: existing ? 'ACCOUNT_RECONNECTED' : 'ACCOUNT_CONNECTED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      accountId,
      accountEmail: email,
      detail: `${existing ? 'Reconnected' : 'Connected'} Google account ${email} via OAuth 2.0.`,
      metadata: {
        isDefault: record.isDefault,
        departments: record.departments,
        scopesCount: record.scopes.length,
      },
    },
    params.actor.idToken
  );

  return { account: record, settings, verification };
}

export async function disconnectMailAccountRecord(params: {
  accountId: string;
  actor: { uid: string; email: string; idToken: string };
  accessTokenToRevoke?: string;
}): Promise<{ account: MailAccountRecord; settings: MailSettingsRecord }> {
  const existingRaw = await firestoreGetDoc('mail_accounts', params.accountId, params.actor.idToken);
  if (!existingRaw) {
    throw new Error('Mail account not found.');
  }

  if (params.accessTokenToRevoke && params.accessTokenToRevoke.trim()) {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: params.accessTokenToRevoke.trim() }).toString(),
    }).catch(() => undefined);
  }

  const now = new Date().toISOString();
  const updatedRaw = await firestorePatchFields(
    'mail_accounts',
    params.accountId,
    {
      status: 'disconnected',
      isDefault: false,
      lastError: '',
      updatedAt: now,
    },
    params.actor.idToken
  );

  const updated = updatedRaw as unknown as MailAccountRecord;
  const settings = await syncDefaultSettingsForAccountList(params.actor.idToken, params.actor.uid);

  await recordMailAuditLog(
    {
      action: 'ACCOUNT_DISCONNECTED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      accountId: params.accountId,
      accountEmail: updated.email,
      detail: `Disconnected Google account ${updated.email}.`,
    },
    params.actor.idToken
  );

  return { account: updated, settings };
}

export class GmailSessionAuthError extends Error {
  statusCode: number;
  authStatus: 'expired' | 'revoked';
  accountEmail: string;
  constructor(message: string, statusCode: number, authStatus: 'expired' | 'revoked', accountEmail: string) {
    super(message);
    this.statusCode = statusCode;
    this.authStatus = authStatus;
    this.accountEmail = accountEmail;
  }
}

async function verifyTokenMatchesAccount(params: {
  accountEmail: string;
  accessToken?: string;
  actor: { uid: string; email: string; idToken: string };
}): Promise<MailAccountRecord> {
  const email = normalizeEmailAddress(params.accountEmail);
  const accountId = buildMailAccountId(email);
  const accRaw = await firestoreGetDoc('mail_accounts', accountId, params.actor.idToken).catch(() => null);
  if (!accRaw) {
    throw new Error(`Google account ${email} is not connected in SWAS MAIL.`);
  }
  const acc = accRaw as unknown as MailAccountRecord;

  if (!params.accessToken || !params.accessToken.trim()) {
    throw new GmailSessionAuthError(
      `Browser Google OAuth session missing or expired for ${email}. Click Reconnect Google Account to sync or read inbox.`,
      401,
      'expired',
      email
    );
  }

  const check = await inspectGmailOAuthToken(params.accessToken);
  if (!check.authorized) {
    await firestorePatchFields(
      'mail_accounts',
      accountId,
      {
        status: 'expired',
        lastError: check.error || 'OAuth session expired.',
        updatedAt: new Date().toISOString(),
      },
      params.actor.idToken
    ).catch(() => undefined);
    throw new GmailSessionAuthError(
      check.error || `Google OAuth session expired for ${email}.`,
      401,
      'expired',
      email
    );
  }

  if (normalizeEmailAddress(check.connectedEmail) !== email) {
    throw new GmailSessionAuthError(
      `Active Google token belongs to ${check.connectedEmail || 'another account'}, not ${email}. Reconnect ${email} directly.`,
      403,
      'revoked',
      email
    );
  }

  if (!check.inboxReadSupported && !check.hasGmailModifyScope) {
    throw new GmailSessionAuthError(
      `Google permissions for ${email} do not include Gmail inbox access (gmail.modify). Reconnect and approve Gmail inbox permissions.`,
      403,
      'revoked',
      email
    );
  }

  return acc;
}

interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { size?: number; data?: string; attachmentId?: string };
  parts?: GmailMessagePart[];
}

interface GmailMessageApiPayload {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  historyId?: string;
  payload?: GmailMessagePart;
}

function getHeader(headers: Array<{ name?: string; value?: string }> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  const match = headers.find((h) => String(h.name || '').toLowerCase() === target);
  return match?.value ? String(match.value).trim() : '';
}

function parseAddressList(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function splitSenderHeader(raw: string): { fromName: string; fromEmail: string } {
  const cleaned = raw.trim();
  const angleMatch = cleaned.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (angleMatch) {
    return {
      fromName: (angleMatch[1] || '').trim(),
      fromEmail: normalizeEmailAddress(angleMatch[2]),
    };
  }
  return {
    fromName: cleaned,
    fromEmail: normalizeEmailAddress(cleaned),
  };
}

function decodeBase64UrlUtf8(encoded?: string): string {
  if (!encoded) return '';
  try {
    return Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return '';
  }
}

function extractMessageContent(rootPart?: GmailMessagePart): {
  textBody: string;
  htmlBody: string;
  attachments: MailInboxAttachment[];
} {
  let plainText = '';
  let htmlRaw = '';
  const attachments: MailInboxAttachment[] = [];

  const walk = (part?: GmailMessagePart) => {
    if (!part) return;
    const mime = String(part.mimeType || '').toLowerCase();
    const filename = String(part.filename || '').trim();
    const attId = part.body?.attachmentId;

    if (attId && filename) {
      const contentId = getHeader(part.headers, 'Content-ID').replace(/[<>]/g, '');
      const disp = getHeader(part.headers, 'Content-Disposition').toLowerCase();
      attachments.push({
        attachmentId: attId,
        filename: filename.slice(0, 200),
        mimeType: mime || 'application/octet-stream',
        sizeBytes: Number(part.body?.size || 0),
        ...(contentId ? { contentId } : {}),
        isInline: disp.startsWith('inline'),
      });
    } else if (mime === 'text/plain' && part.body?.data && !plainText) {
      plainText = decodeBase64UrlUtf8(part.body.data);
    } else if (mime === 'text/html' && part.body?.data && !htmlRaw) {
      htmlRaw = decodeBase64UrlUtf8(part.body.data);
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  };

  walk(rootPart);
  const sanitizedHtml = htmlRaw ? sanitizeEmailHtml(htmlRaw) : '';
  const finalText = plainText || (sanitizedHtml ? extractPlainText(sanitizedHtml) : '');
  return {
    textBody: finalText,
    htmlBody: sanitizedHtml,
    attachments,
  };
}

function toInboxSummary(
  account: MailAccountRecord,
  msg: GmailMessageApiPayload,
  nowIso: string
): MailInboxMessage {
  const headers = msg.payload?.headers;
  const fromRaw = getHeader(headers, 'From');
  const { fromName, fromEmail } = splitSenderHeader(fromRaw);
  const toList = parseAddressList(getHeader(headers, 'To'));
  const ccList = parseAddressList(getHeader(headers, 'Cc'));
  const labelIds = Array.isArray(msg.labelIds) ? msg.labelIds : [];
  const extracted = extractMessageContent(msg.payload);

  return {
    inboxId: buildMailInboxDocId(account.accountId, msg.id),
    accountId: account.accountId,
    accountEmail: account.email,
    gmailMessageId: msg.id,
    threadId: msg.threadId || msg.id,
    rfcMessageId: getHeader(headers, 'Message-ID') || undefined,
    referencesHeader: getHeader(headers, 'References') || undefined,
    from: fromRaw || account.email,
    fromEmail: fromEmail || '',
    fromName: fromName || fromEmail || 'Sender',
    to: toList,
    ...(ccList.length > 0 ? { cc: ccList } : {}),
    ...(getHeader(headers, 'Reply-To') ? { replyTo: getHeader(headers, 'Reply-To') } : {}),
    subject: (getHeader(headers, 'Subject') || '(No Subject)').slice(0, 300),
    snippet: String(msg.snippet || '').slice(0, 400),
    dateHeader: getHeader(headers, 'Date') || undefined,
    internalDateMs: Number(msg.internalDate || 0) || Date.now(),
    labelIds,
    isUnread: labelIds.includes('UNREAD'),
    isStarred: labelIds.includes('STARRED'),
    isSent: labelIds.includes('SENT'),
    isTrash: labelIds.includes('TRASH'),
    hasAttachments: extracted.attachments.length > 0,
    ...(extracted.attachments.length > 0 ? { attachments: extracted.attachments } : {}),
    syncedAt: nowIso,
    updatedAt: nowIso,
  };
}

async function handleGmailApiFailure(
  res: globalThis.Response,
  account: MailAccountRecord,
  actor: { uid: string; email: string; idToken: string }
): Promise<never> {
  const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  const msg = errBody?.error?.message || `Gmail API error ${res.status}`;
  if (res.status === 401 || res.status === 403) {
    const authStatus: 'expired' | 'revoked' = res.status === 401 ? 'expired' : 'revoked';
    await firestorePatchFields(
      'mail_accounts',
      account.accountId,
      { status: authStatus, lastError: msg, updatedAt: new Date().toISOString() },
      actor.idToken
    ).catch(() => undefined);
    await recordMailAuditLog(
      {
        action: 'AUTH_ERROR',
        actorUid: actor.uid,
        actorEmail: actor.email,
        accountId: account.accountId,
        accountEmail: account.email,
        detail: `${authStatus.toUpperCase()}: ${msg}`,
      },
      actor.idToken
    );
    throw new GmailSessionAuthError(
      `Google authorization ${authStatus} for ${account.email}: ${msg}`,
      res.status,
      authStatus,
      account.email
    );
  }
  throw new Error(msg);
}

export async function syncGmailAccountInbox(params: {
  accountEmail: string;
  accessToken?: string;
  maxResults?: number;
  query?: string;
  labelId?: string;
  actor: { uid: string; email: string; idToken: string };
}): Promise<{
  account: MailAccountRecord;
  syncedCount: number;
  messages: MailInboxMessage[];
  historyId?: string;
}> {
  const account = await verifyTokenMatchesAccount({
    accountEmail: params.accountEmail,
    accessToken: params.accessToken,
    actor: params.actor,
  });

  const maxResults = Math.min(40, Math.max(5, params.maxResults || 25));
  const qs = new URLSearchParams({ maxResults: String(maxResults) });
  if (params.query && params.query.trim()) {
    qs.set('q', params.query.trim());
  }
  if (params.labelId && params.labelId !== 'ALL') {
    qs.append('labelIds', params.labelId);
  }

  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${qs.toString()}`,
    {
      headers: { Authorization: `Bearer ${params.accessToken!.trim()}` },
    }
  );
  if (!listRes.ok) {
    await handleGmailApiFailure(listRes, account, params.actor);
  }

  const listJson = (await listRes.json().catch(() => ({}))) as {
    messages?: Array<{ id: string; threadId?: string }>;
  };
  const stubs = Array.isArray(listJson.messages) ? listJson.messages : [];
  const nowIso = new Date().toISOString();
  const synced: MailInboxMessage[] = [];
  let latestHistoryId = account.historyId;

  const batch = stubs.slice(0, maxResults);
  const fetched = await Promise.all(
    batch.map(async (stub) => {
      const mRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(stub.id)}?format=full`,
        {
          headers: { Authorization: `Bearer ${params.accessToken!.trim()}` },
        }
      );
      if (!mRes.ok) return null;
      return (await mRes.json().catch(() => null)) as GmailMessageApiPayload | null;
    })
  );

  for (const msg of fetched) {
    if (!msg || !msg.id) continue;
    if (msg.historyId) latestHistoryId = String(msg.historyId);
    const summary = toInboxSummary(account, msg, nowIso);
    synced.push(summary);
    await firestoreSetDoc(
      'mail_inbox',
      summary.inboxId,
      summary as unknown as Record<string, unknown>,
      params.actor.idToken
    ).catch(() => undefined);
  }

  const patchedAccountRaw = await firestorePatchFields(
    'mail_accounts',
    account.accountId,
    {
      status: 'connected',
      lastError: '',
      lastSyncedAt: nowIso,
      ...(latestHistoryId ? { historyId: latestHistoryId } : {}),
      updatedAt: nowIso,
    },
    params.actor.idToken
  );

  await recordMailAuditLog(
    {
      action: 'INBOX_SYNCED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      accountId: account.accountId,
      accountEmail: account.email,
      detail: `Synced ${synced.length} message(s) for ${account.email}.`,
    },
    params.actor.idToken
  );

  synced.sort((a, b) => b.internalDateMs - a.internalDateMs);

  return {
    account: patchedAccountRaw as unknown as MailAccountRecord,
    syncedCount: synced.length,
    messages: synced,
    historyId: latestHistoryId,
  };
}

export async function listStoredMailInbox(params: {
  idToken: string;
  accountEmail?: string;
  folder?: string;
  search?: string;
}): Promise<MailInboxMessage[]> {
  const rows = params.accountEmail
    ? await firestoreQueryByField(
        'mail_inbox',
        'accountEmail',
        'EQUAL',
        normalizeEmailAddress(params.accountEmail),
        params.idToken,
        200
      )
    : await firestoreListCollection('mail_inbox', params.idToken, 200);

  let messages = rows as unknown as MailInboxMessage[];
  const folder = String(params.folder || 'INBOX').toUpperCase();
  if (folder === 'INBOX') {
    messages = messages.filter((m) => m.labelIds?.includes('INBOX') && !m.isTrash);
  } else if (folder === 'UNREAD') {
    messages = messages.filter((m) => m.isUnread && !m.isTrash);
  } else if (folder === 'STARRED') {
    messages = messages.filter((m) => m.isStarred && !m.isTrash);
  } else if (folder === 'SENT') {
    messages = messages.filter((m) => m.isSent && !m.isTrash);
  } else if (folder === 'TRASH') {
    messages = messages.filter((m) => m.isTrash);
  }

  const q = String(params.search || '').trim().toLowerCase();
  if (q) {
    messages = messages.filter(
      (m) =>
        m.subject.toLowerCase().includes(q) ||
        m.from.toLowerCase().includes(q) ||
        m.snippet.toLowerCase().includes(q) ||
        m.accountEmail.toLowerCase().includes(q)
    );
  }

  messages.sort((a, b) => Number(b.internalDateMs || 0) - Number(a.internalDateMs || 0));
  return messages;
}

export async function fetchGmailMessageDetail(params: {
  accountEmail: string;
  gmailMessageId: string;
  accessToken?: string;
  actor: { uid: string; email: string; idToken: string };
}): Promise<MailInboxDetail> {
  const account = await verifyTokenMatchesAccount({
    accountEmail: params.accountEmail,
    accessToken: params.accessToken,
    actor: params.actor,
  });

  const mRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
      params.gmailMessageId
    )}?format=full`,
    {
      headers: { Authorization: `Bearer ${params.accessToken!.trim()}` },
    }
  );
  if (!mRes.ok) {
    await handleGmailApiFailure(mRes, account, params.actor);
  }

  const msg = (await mRes.json()) as GmailMessageApiPayload;
  const nowIso = new Date().toISOString();
  const summary = toInboxSummary(account, msg, nowIso);
  const content = extractMessageContent(msg.payload);

  await firestoreSetDoc(
    'mail_inbox',
    summary.inboxId,
    summary as unknown as Record<string, unknown>,
    params.actor.idToken
  ).catch(() => undefined);

  return {
    ...summary,
    textBody: content.textBody || msg.snippet || '',
    sanitizedHtmlBody: content.htmlBody,
    attachments: content.attachments,
  };
}

export async function downloadGmailAttachment(params: {
  accountEmail: string;
  gmailMessageId: string;
  attachmentId: string;
  accessToken?: string;
  actor: { uid: string; email: string; idToken: string };
}): Promise<{ dataBuffer: Buffer; size: number }> {
  const account = await verifyTokenMatchesAccount({
    accountEmail: params.accountEmail,
    accessToken: params.accessToken,
    actor: params.actor,
  });

  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
      params.gmailMessageId
    )}/attachments/${encodeURIComponent(params.attachmentId)}`,
    {
      headers: { Authorization: `Bearer ${params.accessToken!.trim()}` },
    }
  );
  if (!res.ok) {
    await handleGmailApiFailure(res, account, params.actor);
  }

  const json = (await res.json()) as { data?: string; size?: number };
  const buf = Buffer.from(json.data || '', 'base64url');
  return { dataBuffer: buf, size: json.size || buf.length };
}

export async function modifyGmailMessageLabels(params: {
  accountEmail: string;
  gmailMessageId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
  moveToTrash?: boolean;
  accessToken?: string;
  actor: { uid: string; email: string; idToken: string };
}): Promise<MailInboxMessage> {
  const account = await verifyTokenMatchesAccount({
    accountEmail: params.accountEmail,
    accessToken: params.accessToken,
    actor: params.actor,
  });

  const endpoint = params.moveToTrash
    ? `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
        params.gmailMessageId
      )}/trash`
    : `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
        params.gmailMessageId
      )}/modify`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken!.trim()}`,
      'Content-Type': 'application/json',
    },
    body: params.moveToTrash
      ? JSON.stringify({})
      : JSON.stringify({
          addLabelIds: params.addLabelIds || [],
          removeLabelIds: params.removeLabelIds || [],
        }),
  });
  if (!res.ok) {
    await handleGmailApiFailure(res, account, params.actor);
  }

  const updatedGmail = (await res.json().catch(() => ({}))) as { labelIds?: string[] };
  const labels = Array.isArray(updatedGmail.labelIds) ? updatedGmail.labelIds : [];
  const inboxId = buildMailInboxDocId(account.accountId, params.gmailMessageId);
  const existing = await firestoreGetDoc('mail_inbox', inboxId, params.actor.idToken).catch(() => null);
  const now = new Date().toISOString();

  const patch = {
    labelIds: labels,
    isUnread: labels.includes('UNREAD'),
    isStarred: labels.includes('STARRED'),
    isSent: labels.includes('SENT'),
    isTrash: labels.includes('TRASH'),
    updatedAt: now,
  };

  if (existing) {
    await firestorePatchFields('mail_inbox', inboxId, patch, params.actor.idToken);
  }

  await recordMailAuditLog(
    {
      action: 'MESSAGE_LABELED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      accountId: account.accountId,
      accountEmail: account.email,
      targetMessageId: params.gmailMessageId,
      detail: params.moveToTrash
        ? `Moved Gmail message ${params.gmailMessageId} to Trash.`
        : `Updated labels on Gmail message ${params.gmailMessageId}.`,
    },
    params.actor.idToken
  );

  return {
    ...(existing as unknown as MailInboxMessage),
    ...patch,
    inboxId,
    accountId: account.accountId,
    accountEmail: account.email,
    gmailMessageId: params.gmailMessageId,
  };
}

export async function dispatchReplyOrForward(params: {
  mode: 'reply' | 'forward';
  accountEmail: string;
  gmailMessageId: string;
  toEmail: string;
  ccEmails?: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  accessToken?: string;
  actor: { uid: string; email: string; idToken: string };
}) {
  const detail = await fetchGmailMessageDetail({
    accountEmail: params.accountEmail,
    gmailMessageId: params.gmailMessageId,
    accessToken: params.accessToken,
    actor: params.actor,
  });

  const accountId = buildMailAccountId(params.accountEmail);
  const accRaw = await firestoreGetDoc('mail_accounts', accountId, params.actor.idToken).catch(() => null);
  const senderDisplayName =
    typeof accRaw?.displayName === 'string' && accRaw.displayName.trim()
      ? accRaw.displayName.trim()
      : 'SWAS TASKS';

  const refs = [detail.referencesHeader, detail.rfcMessageId].filter(Boolean).join(' ').trim();

  const result = await sendPlatformEmail({
    toEmail: params.toEmail,
    ccEmails: params.ccEmails,
    subject: params.subject,
    title: params.subject,
    bodyText: params.bodyText,
    bodyHtml: params.bodyHtml,
    scope: 'control_centre',
    department: 'platform_settings',
    kind: 'manual',
    eventType: params.mode === 'reply' ? 'inbox_reply' : 'inbox_forward',
    sourceRecord: `mail_inbox/${detail.inboxId}`,
    triggeredByUid: params.actor.uid,
    triggeredByEmail: params.actor.email,
    idToken: params.actor.idToken,
    gmailAccessToken: params.accessToken,
    fromAccountEmail: params.accountEmail,
    senderDisplayName,
    senderAccountId: accountId,
    ...(params.mode === 'reply' ? { threadId: detail.threadId } : {}),
    ...(params.mode === 'reply' && detail.rfcMessageId ? { inReplyTo: detail.rfcMessageId } : {}),
    ...(params.mode === 'reply' && refs ? { references: refs } : {}),
    persistLog: true,
    skipDuplicateGuard: true,
  });

  await recordMailAuditLog(
    {
      action: params.mode === 'reply' ? 'EMAIL_REPLIED' : 'EMAIL_FORWARDED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      accountId,
      accountEmail: params.accountEmail,
      targetMessageId: params.gmailMessageId,
      detail: `${params.mode === 'reply' ? 'Replied to' : 'Forwarded'} message ${params.gmailMessageId} -> ${params.toEmail} (${result.delivery.status}).`,
    },
    params.actor.idToken
  );

  return result;
}
