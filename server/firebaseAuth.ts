import fs from 'node:fs';
import {
  applicationDefault,
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { firebaseConfig } from './config.ts';

export type AdminCredentialMode =
  | 'service_account_env'
  | 'service_account_json'
  | 'adc_file'
  | 'project_id_only'
  | 'invalid_credential';

export interface AdminAuthStatus {
  configured: boolean;
  mode: AdminCredentialMode;
  projectId: string;
  databaseId: string;
  missingEnvVars: string[];
  error?: string;
}

export class FirebaseAdminConfigError extends Error {
  status: number;
  code: string;
  missingEnvVars: string[];

  constructor(code: string, message: string, missingEnvVars: string[] = [], status = 503) {
    super(message);
    this.status = status;
    this.code = code;
    this.missingEnvVars = missingEnvVars;
  }
}

let cachedStatus: AdminAuthStatus | null = null;
let warningLogged = false;

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function normalizePrivateKey(raw: string): string {
  let key = stripOuterQuotes(raw);
  // Handle single-escaped and double-escaped newlines from Vercel/shell env vars
  key = key.replace(/\\\\r\\\\n/g, '\n');
  key = key.replace(/\\\\n/g, '\n');
  key = key.replace(/\\r\\n/g, '\n');
  key = key.replace(/\\n/g, '\n');
  key = key.replace(/\r\n/g, '\n');
  return key.trim();
}

function isValidPemPrivateKey(key: string): boolean {
  return (
    key.includes('-----BEGIN') &&
    key.includes('PRIVATE KEY-----') &&
    key.includes('-----END')
  );
}

function isValidServiceAccountEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function resolveDatabaseId(): string {
  return firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';
}

function parseServiceAccountJson(raw: string): ServiceAccount | null {
  const cleaned = stripOuterQuotes(raw);
  if (!cleaned) return null;

  let jsonText = cleaned;
  if (!cleaned.startsWith('{')) {
    try {
      const decoded = Buffer.from(cleaned, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        jsonText = decoded;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const projectId =
    typeof parsed.project_id === 'string' && parsed.project_id.trim()
      ? parsed.project_id.trim()
      : typeof parsed.projectId === 'string' && parsed.projectId.trim()
        ? parsed.projectId.trim()
        : undefined;
  const clientEmail =
    typeof parsed.client_email === 'string' && parsed.client_email.trim()
      ? parsed.client_email.trim()
      : typeof parsed.clientEmail === 'string' && parsed.clientEmail.trim()
        ? parsed.clientEmail.trim()
        : undefined;
  const rawKey =
    typeof parsed.private_key === 'string'
      ? parsed.private_key
      : typeof parsed.privateKey === 'string'
        ? parsed.privateKey
        : undefined;

  if (!clientEmail || !rawKey) {
    throw new Error('Service account JSON is missing client_email or private_key.');
  }

  const privateKey = normalizePrivateKey(rawKey);
  if (!isValidPemPrivateKey(privateKey)) {
    throw new Error('Service account JSON private_key is not a valid PEM private key.');
  }

  return {
    projectId,
    clientEmail,
    privateKey,
  };
}

function logOnce(message: string) {
  if (warningLogged) return;
  warningLogged = true;
  console.warn(`[firebase-admin] ${message}`);
}

function resolveProjectId(override?: string): string {
  const candidates = [
    override,
    process.env.FIREBASE_PROJECT_ID,
    process.env.GCLOUD_PROJECT,
    process.env.GOOGLE_CLOUD_PROJECT,
    firebaseConfig.projectId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const cleaned = stripOuterQuotes(candidate);
      if (cleaned) return cleaned;
    }
  }
  return firebaseConfig.projectId;
}

function safeInitDefaultApp(options: Parameters<typeof initializeApp>[0]): App {
  if (getApps().length > 0) {
    return getApp();
  }
  try {
    return initializeApp(options);
  } catch (err) {
    if (getApps().length > 0) {
      return getApp();
    }
    throw err;
  }
}

function getMissingDiscreteEnvVars(): string[] {
  const missing: string[] = [];
  if (!process.env.FIREBASE_PROJECT_ID?.trim()) missing.push('FIREBASE_PROJECT_ID');
  if (!process.env.FIREBASE_CLIENT_EMAIL?.trim()) missing.push('FIREBASE_CLIENT_EMAIL');
  if (!process.env.FIREBASE_PRIVATE_KEY?.trim()) missing.push('FIREBASE_PRIVATE_KEY');
  return missing;
}

export function getAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }

  const fallbackProjectId = resolveProjectId();
  const databaseId = resolveDatabaseId();

  // 1. Primary Vercel/server configuration: FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
  const rawProjectId = process.env.FIREBASE_PROJECT_ID;
  const rawEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const rawKey = process.env.FIREBASE_PRIVATE_KEY;
  if (rawEmail?.trim() || rawKey?.trim()) {
    const projectId = rawProjectId ? stripOuterQuotes(rawProjectId) : fallbackProjectId;
    const clientEmail = rawEmail ? stripOuterQuotes(rawEmail) : '';
    const privateKey = rawKey ? normalizePrivateKey(rawKey) : '';
    const missing = getMissingDiscreteEnvVars();

    if (!clientEmail || !privateKey) {
      const reason = `Incomplete Firebase Admin credentials. Missing: ${missing.join(', ')}.`;
      logOnce(`${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId,
        databaseId,
        missingEnvVars: missing,
        error: reason,
      };
      return safeInitDefaultApp({ projectId });
    }

    if (!isValidServiceAccountEmail(clientEmail)) {
      const reason = 'FIREBASE_CLIENT_EMAIL is not a valid service account email address.';
      logOnce(`${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId,
        databaseId,
        missingEnvVars: missing,
        error: reason,
      };
      return safeInitDefaultApp({ projectId });
    }

    if (!isValidPemPrivateKey(privateKey)) {
      const reason =
        'FIREBASE_PRIVATE_KEY is malformed (missing PEM BEGIN/END private key headers after newline normalization).';
      logOnce(`${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId,
        databaseId,
        missingEnvVars: missing,
        error: reason,
      };
      return safeInitDefaultApp({ projectId });
    }

    if (projectId !== firebaseConfig.projectId) {
      logOnce(
        `FIREBASE_PROJECT_ID (${projectId}) differs from configured project (${firebaseConfig.projectId}). Using FIREBASE_PROJECT_ID.`
      );
    }

    try {
      const app = safeInitDefaultApp({
        credential: cert({
          projectId,
          clientEmail,
          privateKey,
        }),
        projectId,
      });
      cachedStatus = {
        configured: true,
        mode: 'service_account_env',
        projectId,
        databaseId,
        missingEnvVars: missing,
      };
      return app;
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.message
          : 'Invalid FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY credentials.';
      logOnce(`Failed to initialize Firebase Admin cert(): ${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId,
        databaseId,
        missingEnvVars: missing,
        error: reason,
      };
      return safeInitDefaultApp({ projectId });
    }
  }

  // 2. Fallback: inline or base64-encoded service account JSON env vars (no local file required)
  const saJsonCandidates = [
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY,
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
    process.env.FIREBASE_SERVICE_ACCOUNT,
  ];
  for (const raw of saJsonCandidates) {
    if (!raw || !raw.trim()) continue;
    try {
      const sa = parseServiceAccountJson(raw);
      if (!sa) {
        throw new Error('Configured service account JSON env var is not valid JSON or base64 JSON.');
      }
      const projectId = resolveProjectId(sa.projectId);
      const app = safeInitDefaultApp({
        credential: cert({ ...sa, projectId }),
        projectId,
      });
      cachedStatus = {
        configured: true,
        mode: 'service_account_json',
        projectId,
        databaseId,
        missingEnvVars: [],
      };
      return app;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Invalid service account JSON.';
      logOnce(`Failed to parse service account JSON env var: ${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId: fallbackProjectId,
        databaseId,
        missingEnvVars: getMissingDiscreteEnvVars(),
        error: reason,
      };
      return safeInitDefaultApp({ projectId: fallbackProjectId });
    }
  }

  // 3. Fallback: GOOGLE_APPLICATION_CREDENTIALS (inline JSON or readable file path)
  const rawGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (rawGac?.trim()) {
    const cleanedGac = stripOuterQuotes(rawGac);
    if (cleanedGac.startsWith('{')) {
      try {
        const sa = parseServiceAccountJson(cleanedGac);
        if (!sa) throw new Error('GOOGLE_APPLICATION_CREDENTIALS JSON could not be parsed.');
        const projectId = resolveProjectId(sa.projectId);
        const app = safeInitDefaultApp({
          credential: cert({ ...sa, projectId }),
          projectId,
        });
        cachedStatus = {
          configured: true,
          mode: 'service_account_json',
          projectId,
          databaseId,
          missingEnvVars: [],
        };
        return app;
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Invalid GOOGLE_APPLICATION_CREDENTIALS JSON.';
        logOnce(`${reason} Falling back to projectId-only token verification.`);
        cachedStatus = {
          configured: false,
          mode: 'invalid_credential',
          projectId: fallbackProjectId,
          databaseId,
          missingEnvVars: getMissingDiscreteEnvVars(),
          error: reason,
        };
        return safeInitDefaultApp({ projectId: fallbackProjectId });
      }
    }

    if (fs.existsSync(cleanedGac)) {
      try {
        const app = safeInitDefaultApp({
          credential: applicationDefault(),
          projectId: fallbackProjectId,
        });
        cachedStatus = {
          configured: true,
          mode: 'adc_file',
          projectId: fallbackProjectId,
          databaseId,
          missingEnvVars: [],
        };
        return app;
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Failed to load Application Default Credentials.';
        logOnce(`${reason} Falling back to projectId-only token verification.`);
        cachedStatus = {
          configured: false,
          mode: 'invalid_credential',
          projectId: fallbackProjectId,
          databaseId,
          missingEnvVars: getMissingDiscreteEnvVars(),
          error: reason,
        };
        return safeInitDefaultApp({ projectId: fallbackProjectId });
      }
    } else {
      const reason = 'GOOGLE_APPLICATION_CREDENTIALS points to a file path that does not exist in this runtime.';
      logOnce(`${reason} Falling back to projectId-only token verification.`);
      cachedStatus = {
        configured: false,
        mode: 'invalid_credential',
        projectId: fallbackProjectId,
        databaseId,
        missingEnvVars: getMissingDiscreteEnvVars(),
        error: reason,
      };
      return safeInitDefaultApp({ projectId: fallbackProjectId });
    }
  }

  // 4. Safe token-verification-only mode (no IAM/service account required for verifyIdToken)
  const missing = getMissingDiscreteEnvVars();
  cachedStatus = {
    configured: false,
    mode: 'project_id_only',
    projectId: fallbackProjectId,
    databaseId,
    missingEnvVars: missing,
    error: `Firebase Admin credentials are not configured on this server runtime. Set ${missing.join(', ')} in server environment variables.`,
  };
  return safeInitDefaultApp({
    projectId: fallbackProjectId,
  });
}

export function getAdminAuthStatus(): AdminAuthStatus {
  if (!cachedStatus) {
    getAdminApp();
  }
  const missing = getMissingDiscreteEnvVars();
  return (
    cachedStatus || {
      configured: false,
      mode: 'project_id_only',
      projectId: resolveProjectId(),
      databaseId: resolveDatabaseId(),
      missingEnvVars: missing,
      error: `Firebase Admin credentials are not configured. Set ${missing.join(', ')}.`,
    }
  );
}

export function hasAdminIamCredentials(): boolean {
  return getAdminAuthStatus().configured;
}

export function getAdminFirestore(): Firestore {
  const status = getAdminAuthStatus();
  if (!status.configured) {
    throw new FirebaseAdminConfigError(
      status.mode === 'invalid_credential'
        ? 'FIREBASE_ADMIN_INVALID_CREDENTIALS'
        : 'FIREBASE_ADMIN_NOT_CONFIGURED',
      status.error ||
        'Firebase Admin Firestore credentials are not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.',
      status.missingEnvVars
    );
  }
  const app = getAdminApp();
  const databaseId = resolveDatabaseId();
  return databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
}

export function getAdminAuth(): Auth {
  const status = getAdminAuthStatus();
  if (!status.configured) {
    throw new FirebaseAdminConfigError(
      status.mode === 'invalid_credential'
        ? 'FIREBASE_ADMIN_INVALID_CREDENTIALS'
        : 'FIREBASE_ADMIN_NOT_CONFIGURED',
      status.error ||
        'Firebase Admin Auth credentials are not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.',
      status.missingEnvVars
    );
  }
  return getAuth(getAdminApp());
}

export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken> {
  const app = getAdminApp();
  return getAuth(app).verifyIdToken(idToken);
}

