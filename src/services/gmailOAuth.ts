import { useEffect, useState } from 'react';
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  GoogleAuthProvider,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';
import { OFFICIAL_PLATFORM_EMAIL } from '../config/platformIdentity';
import { auth, firebaseRuntimeConfig, formatGoogleAuthError } from '../lib/firebase';
import type {
  GmailAuthCheckResult,
  MailAccountRecord,
  MailSettingsRecord,
} from '../types/admin';

const GMAIL_CONNECTOR_APP_NAME = 'swas-gmail-connector';
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const USERINFO_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
const USERINFO_PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile';

export interface GmailAccountSession {
  email: string;
  displayName?: string;
  photoUrl?: string;
  accessToken: string | null;
  scopes: string[];
  hasGmailSendScope: boolean;
  hasGmailModifyScope: boolean;
  status: 'connected' | 'expired' | 'revoked';
  grantedAtMs: number;
  expiresAtMs: number;
  lastError: string | null;
  lastCheck: GmailAuthCheckResult | null;
}

export interface GmailAccountsState {
  sessions: Record<string, GmailAccountSession>;
  selectedSenderEmail: string | null;
  checking: boolean;
  lastError: string | null;
}

export interface GmailConnectionSnapshot {
  connected: boolean;
  accessToken: string | null;
  connectedEmail: string | null;
  matchesOfficialEmail: boolean;
  hasGmailSendScope: boolean;
  hasGmailModifyScope: boolean;
  grantedAtMs: number | null;
  expiresAtMs: number | null;
  expiresSoon: boolean;
  remainingMinutes: number | null;
  lastCheck: GmailAuthCheckResult | null;
  lastError: string | null;
  checking: boolean;
}

function normalizeEmail(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

// Strictly in-memory OAuth sessions (NEVER persisted to localStorage, sessionStorage, or Firestore).
let multiState: GmailAccountsState = {
  sessions: {},
  selectedSenderEmail: null,
  checking: false,
  lastError: null,
};

const legacyListeners = new Set<(snapshot: GmailConnectionSnapshot) => void>();
const multiListeners = new Set<(snapshot: GmailAccountsState) => void>();

let connectorApp: FirebaseApp | null = null;
let connectorAuth: Auth | null = null;

function getConnectorAuth(): Auth {
  if (connectorAuth) return connectorAuth;
  const existing = getApps().find((a) => a.name === GMAIL_CONNECTOR_APP_NAME);
  if (existing) {
    connectorApp = existing;
  } else {
    connectorApp = initializeApp(firebaseRuntimeConfig, GMAIL_CONNECTOR_APP_NAME);
  }
  connectorAuth = initializeAuth(connectorApp, {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  return connectorAuth;
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  let changed = false;
  const nextSessions: Record<string, GmailAccountSession> = { ...multiState.sessions };
  for (const [email, sess] of Object.entries(nextSessions)) {
    if (sess.status === 'connected' && sess.expiresAtMs > 0 && now >= sess.expiresAtMs && sess.accessToken) {
      nextSessions[email] = {
        ...sess,
        accessToken: null,
        status: 'expired',
        lastError: `Google OAuth session expired for ${email}. Reconnect to continue sending and syncing.`,
      };
      changed = true;
    }
  }
  if (changed) {
    multiState = { ...multiState, sessions: nextSessions };
  }
}

function computeExpiryFields(expiresAtMs: number | null, connected: boolean): {
  expiresSoon: boolean;
  remainingMinutes: number | null;
} {
  if (!connected || !expiresAtMs) {
    return { expiresSoon: false, remainingMinutes: null };
  }
  const remainingMs = Math.max(0, expiresAtMs - Date.now());
  return {
    expiresSoon: remainingMs > 0 && remainingMs <= 10 * 60 * 1000,
    remainingMinutes: Math.max(0, Math.ceil(remainingMs / 60000)),
  };
}

function resolvePrimarySession(): GmailAccountSession | null {
  pruneExpiredSessions();
  const preferred = normalizeEmail(multiState.selectedSenderEmail);
  if (preferred && multiState.sessions[preferred]) {
    return multiState.sessions[preferred];
  }
  const official = normalizeEmail(OFFICIAL_PLATFORM_EMAIL);
  if (multiState.sessions[official]) {
    return multiState.sessions[official];
  }
  const all = Object.values(multiState.sessions);
  const activeFirst = all.find((s) => s.status === 'connected' && s.accessToken);
  return activeFirst || all[0] || null;
}

export function getGmailAccountsSnapshot(): GmailAccountsState {
  pruneExpiredSessions();
  return {
    sessions: { ...multiState.sessions },
    selectedSenderEmail: multiState.selectedSenderEmail,
    checking: multiState.checking,
    lastError: multiState.lastError,
  };
}

export function getGmailConnectionSnapshot(): GmailConnectionSnapshot {
  const sess = resolvePrimarySession();
  if (!sess) {
    return {
      connected: false,
      accessToken: null,
      connectedEmail: null,
      matchesOfficialEmail: false,
      hasGmailSendScope: false,
      hasGmailModifyScope: false,
      grantedAtMs: null,
      expiresAtMs: null,
      expiresSoon: false,
      remainingMinutes: null,
      lastCheck: null,
      lastError: multiState.lastError,
      checking: multiState.checking,
    };
  }
  const connected = sess.status === 'connected' && Boolean(sess.accessToken) && sess.hasGmailSendScope;
  const { expiresSoon, remainingMinutes } = computeExpiryFields(sess.expiresAtMs, connected);
  return {
    connected,
    accessToken: sess.accessToken,
    connectedEmail: sess.email,
    matchesOfficialEmail: normalizeEmail(sess.email) === normalizeEmail(OFFICIAL_PLATFORM_EMAIL),
    hasGmailSendScope: sess.hasGmailSendScope,
    hasGmailModifyScope: sess.hasGmailModifyScope,
    grantedAtMs: sess.grantedAtMs,
    expiresAtMs: sess.expiresAtMs,
    expiresSoon,
    remainingMinutes,
    lastCheck: sess.lastCheck,
    lastError: sess.lastError || multiState.lastError,
    checking: multiState.checking,
  };
}

function emit(): void {
  const multiSnap = getGmailAccountsSnapshot();
  for (const listener of multiListeners) {
    listener(multiSnap);
  }
  const legacySnap = getGmailConnectionSnapshot();
  for (const listener of legacyListeners) {
    listener(legacySnap);
  }
}

export function getSelectedSenderEmail(): string | null {
  return multiState.selectedSenderEmail;
}

export function setSelectedSenderEmail(email: string | null): void {
  multiState = {
    ...multiState,
    selectedSenderEmail: email ? normalizeEmail(email) : null,
  };
  emit();
}

export function getGmailAccessTokenForEmail(targetEmail?: string | null): string | null {
  pruneExpiredSessions();
  const normalizedTarget = normalizeEmail(targetEmail);
  if (normalizedTarget) {
    const exact = multiState.sessions[normalizedTarget];
    if (!exact || exact.status !== 'connected' || !exact.accessToken || !exact.hasGmailSendScope) {
      return null;
    }
    return exact.accessToken;
  }
  const primary = resolvePrimarySession();
  if (!primary || primary.status !== 'connected' || !primary.accessToken || !primary.hasGmailSendScope) {
    return null;
  }
  return primary.accessToken;
}

export function getActiveGmailAccessToken(targetEmail?: string | null): string | null {
  return getGmailAccessTokenForEmail(targetEmail);
}

export function markGmailAccountAuthError(
  email: string,
  status: 'expired' | 'revoked',
  message: string
): void {
  const key = normalizeEmail(email);
  if (!key) return;
  const existing = multiState.sessions[key];
  multiState = {
    ...multiState,
    lastError: message,
    sessions: {
      ...multiState.sessions,
      [key]: {
        email: key,
        displayName: existing?.displayName,
        photoUrl: existing?.photoUrl,
        accessToken: null,
        scopes: existing?.scopes || [],
        hasGmailSendScope: false,
        hasGmailModifyScope: false,
        status,
        grantedAtMs: existing?.grantedAtMs || Date.now(),
        expiresAtMs: Date.now(),
        lastError: message,
        lastCheck: existing?.lastCheck || null,
      },
    },
  };
  emit();
}

export function subscribeGmailConnection(
  listener: (snapshot: GmailConnectionSnapshot) => void
): () => void {
  legacyListeners.add(listener);
  listener(getGmailConnectionSnapshot());
  return () => {
    legacyListeners.delete(listener);
  };
}

export function subscribeGmailAccounts(
  listener: (snapshot: GmailAccountsState) => void
): () => void {
  multiListeners.add(listener);
  listener(getGmailAccountsSnapshot());
  return () => {
    multiListeners.delete(listener);
  };
}

export function clearGmailConnection(targetEmail?: string): void {
  if (targetEmail) {
    const key = normalizeEmail(targetEmail);
    const next = { ...multiState.sessions };
    delete next[key];
    multiState = {
      ...multiState,
      sessions: next,
      selectedSenderEmail:
        multiState.selectedSenderEmail === key
          ? Object.keys(next)[0] || null
          : multiState.selectedSenderEmail,
      lastError: null,
    };
  } else {
    multiState = {
      sessions: {},
      selectedSenderEmail: null,
      checking: false,
      lastError: null,
    };
  }
  emit();
}

export async function verifyGmailConnectionWithBackend(
  tokenOverride?: string | null,
  expectedEmail?: string | null
): Promise<GmailAuthCheckResult> {
  const token =
    tokenOverride !== undefined
      ? tokenOverride
      : getGmailAccessTokenForEmail(expectedEmail) || resolvePrimarySession()?.accessToken || null;
  multiState = { ...multiState, checking: true };
  emit();
  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    if (token) headers['X-Gmail-Access-Token'] = token;

    const res = await fetch('/api/v1/admin/email/gmail-auth-check', {
      method: 'POST',
      headers,
      body: JSON.stringify({ expectedEmail: expectedEmail || undefined }),
    });
    const data = (await res.json().catch(() => ({}))) as GmailAuthCheckResult & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Authorization check failed (${res.status}).`);
    }

    const emailKey = normalizeEmail(data.connectedEmail || expectedEmail);
    const ttlMs =
      typeof data.expiresInSeconds === 'number' && data.expiresInSeconds > 0
        ? data.expiresInSeconds * 1000
        : 55 * 60 * 1000;

    if (token && emailKey) {
      const hasSend = Boolean(data.authorized && data.hasGmailSendScope);
      const sessionError =
        !data.authorized
          ? data.error || 'Google token is no longer authorized. Reconnect account.'
          : !data.hasGmailSendScope
          ? 'Gmail send permission was not granted during OAuth.'
          : null;

      multiState = {
        ...multiState,
        checking: false,
        lastError: sessionError,
        selectedSenderEmail: multiState.selectedSenderEmail || emailKey,
        sessions: {
          ...multiState.sessions,
          [emailKey]: {
            email: emailKey,
            displayName: data.displayName || multiState.sessions[emailKey]?.displayName,
            photoUrl: data.photoUrl || multiState.sessions[emailKey]?.photoUrl,
            accessToken: hasSend ? token : null,
            scopes: Array.isArray(data.scopes) ? data.scopes : [],
            hasGmailSendScope: Boolean(data.hasGmailSendScope),
            hasGmailModifyScope: Boolean(data.hasGmailModifyScope),
            status: hasSend ? 'connected' : 'expired',
            grantedAtMs: multiState.sessions[emailKey]?.grantedAtMs || Date.now(),
            expiresAtMs: Date.now() + ttlMs,
            lastError: sessionError,
            lastCheck: data,
          },
        },
      };
    } else {
      multiState = {
        ...multiState,
        checking: false,
        lastError: data.error || null,
      };
    }
    emit();
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to verify Gmail authorization.';
    multiState = { ...multiState, checking: false, lastError: message };
    emit();
    throw err;
  }
}

export async function connectGoogleMailAccount(options?: {
  loginHint?: string;
  label?: string;
  setAsDefault?: boolean;
  departments?: string[];
}): Promise<{
  session: GmailAccountSession;
  account: MailAccountRecord;
  settings: MailSettingsRecord;
}> {
  multiState = { ...multiState, checking: true, lastError: null };
  emit();

  try {
    const cAuth = getConnectorAuth();
    const provider = new GoogleAuthProvider();
    provider.addScope(GMAIL_SEND_SCOPE);
    provider.addScope(GMAIL_MODIFY_SCOPE);
    provider.addScope(USERINFO_EMAIL_SCOPE);
    provider.addScope(USERINFO_PROFILE_SCOPE);

    const customParams: Record<string, string> = {
      prompt: 'select_account consent',
    };
    if (options?.loginHint) {
      customParams.login_hint = options.loginHint;
    }
    provider.setCustomParameters(customParams);

    const result = await signInWithPopup(cAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || null;

    if (!accessToken) {
      throw new Error(
        'Google sign-in completed without returning a Gmail access token. Please grant Gmail access permissions.'
      );
    }

    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
    const res = await fetch('/api/v1/admin/email/accounts/connect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        'X-Gmail-Access-Token': accessToken,
      },
      body: JSON.stringify({
        label: options?.label,
        setAsDefault: options?.setAsDefault,
        departments: options?.departments,
        displayNameHint: result.user.displayName || undefined,
        photoUrlHint: result.user.photoURL || undefined,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      account?: MailAccountRecord;
      settings?: MailSettingsRecord;
      verification?: GmailAuthCheckResult;
    };

    if (!res.ok || !data.account) {
      throw new Error(data.error || `Failed to register connected Gmail account (${res.status}).`);
    }

    const emailKey = normalizeEmail(data.account.email);
    const ttlMs =
      typeof data.verification?.expiresInSeconds === 'number' &&
      data.verification.expiresInSeconds > 0
        ? data.verification.expiresInSeconds * 1000
        : 55 * 60 * 1000;

    const session: GmailAccountSession = {
      email: emailKey,
      displayName: data.account.displayName,
      photoUrl: data.account.photoUrl,
      accessToken,
      scopes: data.account.scopes || [],
      hasGmailSendScope: Boolean(data.verification?.hasGmailSendScope ?? true),
      hasGmailModifyScope: Boolean(data.verification?.hasGmailModifyScope ?? true),
      status: 'connected',
      grantedAtMs: Date.now(),
      expiresAtMs: Date.now() + ttlMs,
      lastError: null,
      lastCheck: data.verification || null,
    };

    multiState = {
      ...multiState,
      checking: false,
      lastError: null,
      selectedSenderEmail: options?.setAsDefault || !multiState.selectedSenderEmail ? emailKey : multiState.selectedSenderEmail,
      sessions: {
        ...multiState.sessions,
        [emailKey]: session,
      },
    };
    emit();

    return {
      session,
      account: data.account,
      settings: data.settings || {
        settingId: 'default',
        autoSyncInbox: true,
        syncIntervalMinutes: 5,
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    const friendly = formatGoogleAuthError(err);
    multiState = {
      ...multiState,
      checking: false,
      lastError: friendly,
    };
    emit();
    throw new Error(friendly);
  }
}

export async function connectOfficialGmailAccount(): Promise<GmailConnectionSnapshot> {
  await connectGoogleMailAccount({
    loginHint: OFFICIAL_PLATFORM_EMAIL,
    label: 'SWAS TASKS Official',
    setAsDefault: true,
  });
  return getGmailConnectionSnapshot();
}

export async function disconnectGoogleMailAccount(
  accountId: string,
  email: string
): Promise<void> {
  const emailKey = normalizeEmail(email);
  const token = multiState.sessions[emailKey]?.accessToken || null;
  const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';

  const res = await fetch(
    `/api/v1/admin/email/accounts/${encodeURIComponent(accountId)}/disconnect`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        ...(token ? { 'X-Gmail-Access-Token': token } : {}),
      },
      body: JSON.stringify({}),
    }
  );
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Failed to disconnect account (${res.status}).`);
  }

  clearGmailConnection(emailKey);
}

export async function disconnectOfficialGmailAccount(): Promise<void> {
  clearGmailConnection();
  try {
    if (connectorAuth) {
      await signOut(connectorAuth);
    }
  } catch {
    // Ignore secondary connector signOut errors
  }
}

export function useGmailConnection(): GmailConnectionSnapshot {
  const [snapshot, setSnapshot] = useState<GmailConnectionSnapshot>(() =>
    getGmailConnectionSnapshot()
  );

  useEffect(() => {
    return subscribeGmailConnection(setSnapshot);
  }, []);

  return snapshot;
}

export function useGmailAccounts(): GmailAccountsState {
  const [snapshot, setSnapshot] = useState<GmailAccountsState>(() =>
    getGmailAccountsSnapshot()
  );

  useEffect(() => {
    return subscribeGmailAccounts(setSnapshot);
  }, []);

  return snapshot;
}
