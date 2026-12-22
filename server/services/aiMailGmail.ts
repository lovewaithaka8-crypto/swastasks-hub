import crypto from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { firebaseConfig, serverConfig } from '../config.ts';
import { getAdminApp, hasAdminIamCredentials } from '../firebaseAuth.ts';
import type { ConnectionHealthStatus } from './aiMailProviders.ts';
import { buildCorporateEmailHtml } from '../../src/lib/swasEmailBuilder.ts';

export const AI_MAIL_GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const OAUTH_SCOPES = `${AI_MAIL_GMAIL_SEND_SCOPE} openid email`;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_MAX_STATES = 200;
export const OAUTH_NONCE_COOKIE_NAME = 'swas_ai_mail_oauth_nonce';

interface PendingOAuthState {
  nonceHash: string;
  expiresAt: number;
  initiatedByUid: string;
  initiatedByEmail: string;
}

interface EncryptedSecretBlob {
  iv: string;
  tag: string;
  ciphertext: string;
  email: string;
  scope: string;
  authorizedAt: string;
}

export interface GmailOrgStatusSnapshot {
  status: ConnectionHealthStatus;
  connectedEmail: string | null;
  expectedEmail: string;
  matchesExpectedEmail: boolean;
  scope: string;
  authorizedAt: string | null;
  lastSuccessfulSendAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  storageMode: 'firestore_encrypted' | 'memory_encrypted' | 'unconfigured';
  oauthClientConfigured: boolean;
  encryptionKeyConfigured: boolean;
  redirectUri: string;
  sentCountLast24h: number;
}

const g = globalThis as unknown as {
  __swasAiMailOAuthStates?: Map<string, PendingOAuthState>;
  __swasAiMailEncryptedTokenFallback?: EncryptedSecretBlob | null;
  __swasAiMailFallbackKey?: Buffer;
  __swasAiMailAccessTokenCache?: { accessToken: string; email: string; expiresAtMs: number } | null;
};

function getStateMap(): Map<string, PendingOAuthState> {
  if (!g.__swasAiMailOAuthStates) {
    g.__swasAiMailOAuthStates = new Map<string, PendingOAuthState>();
  }
  return g.__swasAiMailOAuthStates;
}

function pruneExpiredStates(): void {
  const now = Date.now();
  const map = getStateMap();
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) {
      map.delete(key);
    }
  }
  if (map.size > OAUTH_MAX_STATES) {
    const oldest = Array.from(map.keys()).slice(0, map.size - OAUTH_MAX_STATES);
    for (const k of oldest) map.delete(k);
  }
}

function deriveTokenEncryptionKey(): Buffer {
  const configured = serverConfig.gmailRefreshTokenEncryptionKey;
  if (configured) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (!g.__swasAiMailFallbackKey) {
    g.__swasAiMailFallbackKey = crypto.randomBytes(32);
  }
  return g.__swasAiMailFallbackKey;
}

export function isEncryptionKeyConfigured(): boolean {
  return Boolean(serverConfig.gmailRefreshTokenEncryptionKey);
}

function encryptRefreshToken(refreshToken: string): { iv: string; tag: string; ciphertext: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveTokenEncryptionKey(), iv);
  const ciphertext = cipher.update(refreshToken, 'utf8', 'base64') + cipher.final('base64');
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext,
  };
}

function decryptRefreshToken(blob: EncryptedSecretBlob): string | null {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveTokenEncryptionKey(),
      Buffer.from(blob.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    return decipher.update(blob.ciphertext, 'base64', 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }
}

function getDatabaseId(): string {
  return firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';
}

function tryGetAdminFirestore() {
  if (!hasAdminIamCredentials()) return null;
  try {
    const app = getAdminApp();
    return app ? getFirestore(app, getDatabaseId()) : null;
  } catch {
    return null;
  }
}

export function resolveAiMailRedirectUri(): string {
  if (serverConfig.googleRedirectUri) {
    return serverConfig.googleRedirectUri;
  }
  if (serverConfig.appUrl) {
    return `${serverConfig.appUrl}/api/v1/ai-mail/gmail/callback`;
  }
  return 'https://swastasks-hub.vercel.app/api/v1/ai-mail/gmail/callback';
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(serverConfig.gmailClientId && serverConfig.gmailClientSecret);
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function createGmailAuthUrl(actor: { uid: string; email: string }): {
  url: string;
  nonce: string;
  redirectUri: string;
} {
  if (!isGoogleOAuthConfigured()) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured on the server before connecting Gmail.');
  }
  pruneExpiredStates();
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const nonceHash = crypto.createHash('sha256').update(nonce).digest('hex');

  getStateMap().set(state, {
    nonceHash,
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    initiatedByUid: actor.uid,
    initiatedByEmail: actor.email,
  });

  const redirectUri = resolveAiMailRedirectUri();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', serverConfig.gmailClientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', OAUTH_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('login_hint', serverConfig.officialPlatformEmail);
  url.searchParams.set('state', state);

  return { url: url.toString(), nonce, redirectUri };
}

export function verifyAndConsumeGmailOAuthState(state: string, nonceCookie?: string): {
  ok: boolean;
  reason?: string;
  actor?: { uid: string; email: string };
} {
  pruneExpiredStates();
  const map = getStateMap();
  const entry = map.get(state);
  if (!entry) {
    return { ok: false, reason: 'Invalid or expired OAuth state parameter.' };
  }
  map.delete(state);
  if (entry.expiresAt <= Date.now()) {
    return { ok: false, reason: 'OAuth authorization session expired. Please try again.' };
  }
  if (!nonceCookie) {
    return { ok: false, reason: 'Missing browser-binding OAuth cookie. Allow cookies for this site and retry.' };
  }
  const actualHash = Buffer.from(crypto.createHash('sha256').update(nonceCookie).digest('hex'), 'hex');
  const expectedHash = Buffer.from(entry.nonceHash, 'hex');
  if (actualHash.length !== expectedHash.length || !crypto.timingSafeEqual(actualHash, expectedHash)) {
    return { ok: false, reason: 'OAuth browser session mismatch.' };
  }
  return {
    ok: true,
    actor: { uid: entry.initiatedByUid, email: entry.initiatedByEmail },
  };
}

async function saveEncryptedGmailBlob(blob: EncryptedSecretBlob): Promise<'firestore_encrypted' | 'memory_encrypted'> {
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    await adminDb.collection('ai_mail_secrets').doc('gmail_oauth').set(blob);
    return 'firestore_encrypted';
  }
  g.__swasAiMailEncryptedTokenFallback = blob;
  return 'memory_encrypted';
}

async function loadEncryptedGmailBlob(): Promise<{
  blob: EncryptedSecretBlob | null;
  storageMode: 'firestore_encrypted' | 'memory_encrypted' | 'unconfigured';
}> {
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    const snap = await adminDb.collection('ai_mail_secrets').doc('gmail_oauth').get().catch(() => null);
    if (snap?.exists) {
      return { blob: snap.data() as EncryptedSecretBlob, storageMode: 'firestore_encrypted' };
    }
  }
  if (g.__swasAiMailEncryptedTokenFallback) {
    return { blob: g.__swasAiMailEncryptedTokenFallback, storageMode: 'memory_encrypted' };
  }
  // Support existing headless GMAIL_REFRESH_TOKEN env var if configured on Vercel
  if (serverConfig.gmailRefreshToken) {
    const encrypted = encryptRefreshToken(serverConfig.gmailRefreshToken);
    return {
      blob: {
        ...encrypted,
        email: serverConfig.officialPlatformEmail,
        scope: AI_MAIL_GMAIL_SEND_SCOPE,
        authorizedAt: '',
      },
      storageMode: 'memory_encrypted',
    };
  }
  return { blob: null, storageMode: 'unconfigured' };
}

export async function clearEncryptedGmailBlob(): Promise<void> {
  const { blob } = await loadEncryptedGmailBlob();
  if (blob) {
    const refreshToken = decryptRefreshToken(blob);
    if (refreshToken) {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(8_000),
      }).catch(() => undefined);
    }
  }
  g.__swasAiMailEncryptedTokenFallback = null;
  g.__swasAiMailAccessTokenCache = null;
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    await adminDb.collection('ai_mail_secrets').doc('gmail_oauth').delete().catch(() => undefined);
  }
}

function decodeJwtPayloadEmail(idToken?: string): string {
  if (!idToken) return '';
  try {
    const parts = idToken.split('.');
    if (parts.length < 2) return '';
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as { email?: string };
    return String(parsed.email || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

export async function exchangeGmailCodeAndPersist(code: string): Promise<{
  connectedEmail: string;
  scope: string;
  authorizedAt: string;
  storageMode: 'firestore_encrypted' | 'memory_encrypted';
}> {
  if (!isGoogleOAuthConfigured()) {
    throw new Error('Google OAuth client credentials are not configured.');
  }
  const redirectUri = resolveAiMailRedirectUri();
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: serverConfig.gmailClientId,
      client_secret: serverConfig.gmailClientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Google token exchange failed (${res.status}): ${raw.slice(0, 220)}`);
  }
  const tokens = JSON.parse(raw) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    scope?: string;
  };
  if (!tokens.refresh_token) {
    throw new Error('Google did not return a refresh token. Reconnect and confirm offline consent.');
  }
  const scopeStr = String(tokens.scope || '');
  if (!scopeStr.includes(AI_MAIL_GMAIL_SEND_SCOPE)) {
    throw new Error('Required least-privilege gmail.send permission was not granted.');
  }

  let connectedEmail = decodeJwtPayloadEmail(tokens.id_token);
  if (!connectedEmail && tokens.access_token) {
    const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(tokens.access_token)}`, {
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    if (infoRes?.ok) {
      const info = (await infoRes.json()) as { email?: string };
      connectedEmail = String(info.email || '').trim().toLowerCase();
    }
  }
  if (!connectedEmail) {
    connectedEmail = serverConfig.officialPlatformEmail;
  }

  const authorizedAt = new Date().toISOString();
  const encrypted = encryptRefreshToken(tokens.refresh_token);
  const storageMode = await saveEncryptedGmailBlob({
    ...encrypted,
    email: connectedEmail,
    scope: AI_MAIL_GMAIL_SEND_SCOPE,
    authorizedAt,
  });

  return {
    connectedEmail,
    scope: AI_MAIL_GMAIL_SEND_SCOPE,
    authorizedAt,
    storageMode,
  };
}

async function mintAccessTokenFromStoredRefresh(): Promise<{
  accessToken: string;
  email: string;
  authorizedAt: string | null;
  storageMode: 'firestore_encrypted' | 'memory_encrypted' | 'unconfigured';
}> {
  if (!isGoogleOAuthConfigured()) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured.');
  }
  const { blob, storageMode } = await loadEncryptedGmailBlob();
  if (!blob) {
    throw new Error('Organization Gmail account is not connected.');
  }
  const refreshToken = decryptRefreshToken(blob);
  if (!refreshToken) {
    throw new Error('Stored Gmail refresh token could not be decrypted. Check GMAIL_REFRESH_TOKEN_ENCRYPTION_KEY or reconnect.');
  }

  if (
    g.__swasAiMailAccessTokenCache &&
    g.__swasAiMailAccessTokenCache.expiresAtMs - Date.now() > 60_000
  ) {
    return {
      accessToken: g.__swasAiMailAccessTokenCache.accessToken,
      email: g.__swasAiMailAccessTokenCache.email,
      authorizedAt: blob.authorizedAt || null,
      storageMode,
    };
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: serverConfig.gmailClientId,
      client_secret: serverConfig.gmailClientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await res.text();
  if (!res.ok) {
    g.__swasAiMailAccessTokenCache = null;
    throw new Error(`Gmail token refresh failed (${res.status}): ${raw.slice(0, 200)}`);
  }
  const data = JSON.parse(raw) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    g.__swasAiMailAccessTokenCache = null;
    throw new Error('Google OAuth did not return an access token.');
  }
  const resolvedEmail = blob.email || serverConfig.officialPlatformEmail;
  const ttlMs = Math.max(120, Number(data.expires_in || 3500)) * 1000;
  g.__swasAiMailAccessTokenCache = {
    accessToken: data.access_token,
    email: resolvedEmail,
    expiresAtMs: Date.now() + ttlMs,
  };
  return {
    accessToken: data.access_token,
    email: resolvedEmail,
    authorizedAt: blob.authorizedAt || null,
    storageMode,
  };
}

export async function tryGetOrganizationGmailAccessToken(): Promise<{
  accessToken: string;
  email: string;
} | null> {
  try {
    if (!isGoogleOAuthConfigured()) return null;
    const minted = await mintAccessTokenFromStoredRefresh();
    return { accessToken: minted.accessToken, email: minted.email };
  } catch {
    return null;
  }
}

export async function testOrganizationGmailConnection(): Promise<GmailOrgStatusSnapshot> {
  const checkedAt = new Date().toISOString();
  const base = {
    expectedEmail: serverConfig.officialPlatformEmail,
    scope: AI_MAIL_GMAIL_SEND_SCOPE,
    oauthClientConfigured: isGoogleOAuthConfigured(),
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
    redirectUri: resolveAiMailRedirectUri(),
    lastSuccessfulSendAt: null,
    lastCheckedAt: checkedAt,
    sentCountLast24h: 0,
  };
  if (!isGoogleOAuthConfigured()) {
    return {
      ...base,
      status: 'disconnected',
      connectedEmail: null,
      matchesExpectedEmail: false,
      authorizedAt: null,
      lastError: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured in server env vars.',
      storageMode: 'unconfigured',
    };
  }
  try {
    const minted = await mintAccessTokenFromStoredRefresh();
    return {
      ...base,
      status: 'connected',
      connectedEmail: minted.email,
      matchesExpectedEmail: minted.email.toLowerCase() === serverConfig.officialPlatformEmail.toLowerCase(),
      authorizedAt: minted.authorizedAt,
      lastError: null,
      storageMode: minted.storageMode,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to verify Gmail connection.';
    const isAuthErr = /not connected|invalid_grant|decrypt|refresh failed \(40[013]\)/i.test(msg);
    const { blob, storageMode } = await loadEncryptedGmailBlob();
    return {
      ...base,
      status: blob ? (isAuthErr ? 'auth_required' : 'api_error') : 'disconnected',
      connectedEmail: blob?.email || null,
      matchesExpectedEmail: Boolean(blob?.email && blob.email.toLowerCase() === serverConfig.officialPlatformEmail.toLowerCase()),
      authorizedAt: blob?.authorizedAt || null,
      lastError: msg.slice(0, 260),
      storageMode,
    };
  }
}

export async function inspectGmailStatusFast(): Promise<GmailOrgStatusSnapshot> {
  const { blob, storageMode } = await loadEncryptedGmailBlob();
  return {
    status: blob ? 'auth_required' : 'disconnected',
    connectedEmail: blob?.email || null,
    expectedEmail: serverConfig.officialPlatformEmail,
    matchesExpectedEmail: Boolean(blob?.email && blob.email.toLowerCase() === serverConfig.officialPlatformEmail.toLowerCase()),
    scope: AI_MAIL_GMAIL_SEND_SCOPE,
    authorizedAt: blob?.authorizedAt || null,
    lastSuccessfulSendAt: null,
    lastCheckedAt: null,
    lastError: blob
      ? 'Run Test Connection to verify the stored Gmail token.'
      : isGoogleOAuthConfigured()
      ? null
      : 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured yet.',
    storageMode,
    oauthClientConfigured: isGoogleOAuthConfigured(),
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
    redirectUri: resolveAiMailRedirectUri(),
    sentCountLast24h: 0,
  };
}

function encodeHeaderUtf8(value: string): string {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function buildMimeMessage(params: {
  fromName: string;
  fromEmail: string;
  replyTo: string;
  toEmail: string;
  subject: string;
  plainText: string;
  htmlBody: string;
}): string {
  const boundary = `swas_aimail_${crypto.randomBytes(8).toString('hex')}`;
  const cleanTo = params.toEmail.replace(/[\r\n]/g, '').trim();
  const cleanSubject = params.subject.replace(/[\r\n]/g, ' ').trim();
  const lines = [
    `From: ${encodeHeaderUtf8(params.fromName)} <${params.fromEmail}>`,
    `To: ${cleanTo}`,
    `Reply-To: ${params.replyTo}`,
    `Subject: ${encodeHeaderUtf8(cleanSubject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.plainText, 'utf8').toString('base64'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.htmlBody, 'utf8').toString('base64'),
    '',
    `--${boundary}--`,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export async function sendViaOrganizationGmail(params: {
  toEmail: string;
  subject: string;
  greeting: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  categoryLabel?: string;
  securityNote?: string;
  senderName?: string;
}): Promise<{ gmailMessageId: string; threadId?: string; fromEmail: string; acceptedAt: string }> {
  const minted = await mintAccessTokenFromStoredRefresh();
  const htmlBody = buildCorporateEmailHtml({
    subject: params.subject,
    title: params.subject,
    categoryLabel: params.categoryLabel || 'SWAS TASKS Official Notice',
    greeting: params.greeting,
    bodyText: params.bodyText,
    ctaLabel: params.ctaLabel || undefined,
    ctaUrl: params.ctaUrl || undefined,
    securityNote: params.securityNote,
  });
  const plainText = [params.greeting, '', params.bodyText, params.ctaUrl ? `\n${params.ctaLabel || 'Open SWAS TASKS'}: ${params.ctaUrl}` : '']
    .filter(Boolean)
    .join('\n');

  const raw = buildMimeMessage({
    fromName: params.senderName || serverConfig.emailSenderName || 'SWAS TASKS',
    fromEmail: minted.email,
    replyTo: serverConfig.emailReplyTo || serverConfig.officialPlatformEmail,
    toEmail: params.toEmail,
    subject: params.subject,
    plainText,
    htmlBody,
  });

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${minted.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Gmail API send failed (${res.status}): ${text.slice(0, 240)}`);
  }
  const parsed = JSON.parse(text) as { id?: string; threadId?: string };
  if (!parsed.id) {
    throw new Error('Gmail API did not return a message ID.');
  }
  return {
    gmailMessageId: parsed.id,
    threadId: parsed.threadId,
    fromEmail: minted.email,
    acceptedAt: new Date().toISOString(),
  };
}
