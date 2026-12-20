import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  sendEmailVerification,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const db =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);

export const auth = getAuth(app);
export const storage = firebaseConfig.storageBucket
  ? getStorage(app, `gs://${firebaseConfig.storageBucket}`)
  : getStorage(app);
export const firebaseRuntimeConfig = firebaseConfig;

export const PRODUCTION_CONTINUE_URL = 'https://swastasks-hub.vercel.app/';
export const VERIFICATION_RESEND_COOLDOWN_MS = 60_000;

const inFlightVerificationRequests = new Map<string, Promise<void>>();
const verificationLastSentAt = new Map<string, number>();

export function getAuthContinueUrl(path = '/'): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') {
    return cleanPath === '/'
      ? PRODUCTION_CONTINUE_URL
      : `https://swastasks-hub.vercel.app${cleanPath}`;
  }
  const host = window.location.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  const baseOrigin = isLocal
    ? window.location.origin
    : host === 'swas-tasks-org.vercel.app' || host === 'www.swas-tasks-org.vercel.app'
    ? 'https://swas-tasks-org.vercel.app'
    : 'https://swastasks-hub.vercel.app';
  return cleanPath === '/' ? `${baseOrigin}/` : `${baseOrigin}${cleanPath}`;
}

export function getVerificationCooldownSeconds(uidOrKey: string | null | undefined): number {
  if (!uidOrKey) return 0;
  let lastSent = verificationLastSentAt.get(uidOrKey) || 0;
  if (!lastSent && typeof window !== 'undefined') {
    try {
      const stored = window.sessionStorage.getItem(`swas_verify_cooldown_${uidOrKey}`);
      if (stored) lastSent = Number(stored) || 0;
    } catch {
      // ignore storage failure
    }
  }
  if (!lastSent) return 0;
  const remainingMs = VERIFICATION_RESEND_COOLDOWN_MS - (Date.now() - lastSent);
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

function recordVerificationSent(uid: string): void {
  const now = Date.now();
  verificationLastSentAt.set(uid, now);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(`swas_verify_cooldown_${uid}`, String(now));
    } catch {
      // ignore storage failure
    }
  }
}

export function formatFirebaseEmailSendError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('auth/too-many-requests')) {
    return 'Too many verification requests were sent recently. Please wait a few minutes and check your inbox or spam folder before trying again.';
  }
  if (raw.includes('auth/invalid-email')) {
    return 'The account email address is invalid. Please update it or contact support.';
  }
  if (raw.includes('auth/user-disabled')) {
    return 'This account is currently disabled. Contact sswastasksorg@gmail.com for assistance.';
  }
  if (raw.includes('auth/network-request-failed')) {
    return 'Network error while contacting Firebase Authentication. Check your connection and retry.';
  }
  return raw || 'Unable to send verification email right now.';
}

export async function sendVerificationEmailSafely(
  user: User,
  options?: { continueUrl?: string; bypassCooldown?: boolean }
): Promise<void> {
  if (user.emailVerified) return;

  const existing = inFlightVerificationRequests.get(user.uid);
  if (existing) {
    return existing;
  }

  if (!options?.bypassCooldown) {
    const remainingSec = getVerificationCooldownSeconds(user.uid);
    if (remainingSec > 0) {
      throw new Error(
        `A verification email was just sent. Please wait ${remainingSec} seconds before requesting another one.`
      );
    }
  }

  const targetContinueUrl = (options?.continueUrl || getAuthContinueUrl('/')).trim();

  const run = (async () => {
    try {
      await sendEmailVerification(user, {
        url: targetContinueUrl,
        handleCodeInApp: false,
      });
      recordVerificationSent(user.uid);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (
        raw.includes('auth/unauthorized-continue-uri') ||
        raw.includes('auth/invalid-continue-uri')
      ) {
        await sendEmailVerification(user);
        recordVerificationSent(user.uid);
        return;
      }
      throw new Error(formatFirebaseEmailSendError(err));
    }
  })();

  inFlightVerificationRequests.set(user.uid, run);
  try {
    await run;
  } finally {
    inFlightVerificationRequests.delete(user.uid);
  }
}

/**
 * Creates a GoogleAuthProvider strictly scoped to basic OpenID Connect identity
 * scopes (openid, email, profile). Never attaches Gmail, Drive, or Calendar scopes
 * to ordinary user authentication.
 */
export function createBasicGoogleAuthProvider(loginHint?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  const params: Record<string, string> = { prompt: 'select_account' };
  if (loginHint && loginHint.trim()) {
    params.login_hint = loginHint.trim();
  }
  provider.setCustomParameters(params);
  return provider;
}

export function formatGoogleAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (
    lower.includes('access_denied') ||
    lower.includes('has not completed the google verification') ||
    lower.includes('currently being tested') ||
    lower.includes('403')
  ) {
    return 'Google blocked sign-in (Error 403: access_denied). In Google Cloud Console → Google Auth Platform → Audience for project distributed-boulder-n4dh4, switch Publishing status from Testing to Production (or add the user under Test users).';
  }
  if (lower.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console → Authentication → Settings → Authorized domains for project distributed-boulder-n4dh4.`;
  }
  if (lower.includes('auth/popup-blocked')) {
    return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
  }
  if (lower.includes('auth/popup-closed-by-user')) {
    return 'Google Sign-In popup was closed before completing authentication.';
  }
  if (lower.includes('auth/operation-not-allowed')) {
    return 'Google Sign-In provider is disabled in Firebase Console (Authentication → Sign-in method). Enable Google sign-in for project distributed-boulder-n4dh4.';
  }
  if (lower.includes('auth/account-exists-with-different-credential')) {
    return 'An account already exists with this email using a different sign-in method. Sign in with your original method first.';
  }
  return raw;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return { ok: false, error: message };
  }
}

// Keep testConnection() available for explicit diagnostics without consuming
// a Firestore server read on every unauthenticated public page load.
