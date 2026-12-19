import type { AuthenticatedUser, Env, SwasRole } from './types.ts';
import { supabaseSelect } from './db.ts';

interface JwkWithMeta {
  kid?: string;
  kty: string;
  alg?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
  use?: string;
}

const jwksCache = new Map<string, { keys: JwkWithMeta[]; expiresAt: number }>();

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const VALID_ROLES: ReadonlySet<SwasRole> = new Set([
  'super_admin',
  'admin',
  'staff',
  'client',
  'worker',
]);

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeJwtPart<T>(part: string): T {
  const text = new TextDecoder().decode(base64UrlToBytes(part));
  return JSON.parse(text) as T;
}

async function fetchJwks(url: string): Promise<JwkWithMeta[]> {
  const cached = jwksCache.get(url);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`JWKS fetch failed (${res.status}) from ${url}`);
  }
  const body = (await res.json()) as { keys?: JwkWithMeta[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(url, { keys, expiresAt: Date.now() + 30 * 60 * 1000 });
  return keys;
}

async function verifyJwtSignature(
  token: string,
  jwksUrl: string
): Promise<{ header: { alg?: string; kid?: string }; payload: Record<string, unknown> }> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT.');
  }
  const [rawHeader, rawPayload, rawSig] = parts;
  const header = decodeJwtPart<{ alg?: string; kid?: string }>(rawHeader);
  const payload = decodeJwtPart<Record<string, unknown>>(rawPayload);

  if (header.alg !== 'RS256' && header.alg !== 'ES256') {
    throw new Error(`Unsupported JWT algorithm: ${String(header.alg)}`);
  }

  const keys = await fetchJwks(jwksUrl);
  const jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk) {
    throw new Error('Matching signing key not found.');
  }

  const algorithm =
    header.alg === 'RS256'
      ? ({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as RsaHashedImportParams)
      : ({ name: 'ECDSA', namedCurve: 'P-256' } as EcKeyImportParams);

  const key = await crypto.subtle.importKey('jwk', jwk as JsonWebKey, algorithm, false, ['verify']);
  const verifyAlg =
    header.alg === 'RS256'
      ? { name: 'RSASSA-PKCS1-v1_5' }
      : { name: 'ECDSA', hash: 'SHA-256' };

  const signedBytes = new TextEncoder().encode(`${rawHeader}.${rawPayload}`);
  const sigBytes = base64UrlToBytes(rawSig);
  const valid = await crypto.subtle.verify(verifyAlg, key, sigBytes, signedBytes);
  if (!valid) {
    throw new Error('Invalid JWT signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp || 0);
  const iat = Number(payload.iat || 0);
  if (!exp || exp <= nowSec) {
    throw new Error('Token expired.');
  }
  if (iat > nowSec + 300) {
    throw new Error('Token issued in the future.');
  }

  return { header, payload };
}

/**
 * Cryptographically verifies either a Supabase Auth JWT or Firebase Auth ID token
 * and loads the user's authoritative role and permissions strictly from PostgreSQL.
 * Browser-supplied role headers/claims are NEVER trusted.
 */
export async function authenticateRequest(
  request: Request,
  env: Env
): Promise<{ ok: true; user: AuthenticatedUser } | { ok: false; status: number; error: string }> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authentication token.' };
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return { ok: false, status: 401, error: 'Empty authentication token.' };
  }

  let claims: Record<string, unknown>;
  let authProvider: 'supabase' | 'firebase';
  try {
    const previewPayload = decodeJwtPart<Record<string, unknown>>(token.split('.')[1] || '');
    const iss = String(previewPayload.iss || '');
    const firebaseIss = `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`;
    const supabaseIss = env.SUPABASE_URL ? `${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1` : '';

    if (iss === firebaseIss && env.FIREBASE_PROJECT_ID) {
      const verified = await verifyJwtSignature(token, FIREBASE_JWKS_URL);
      if (verified.payload.iss !== firebaseIss || verified.payload.aud !== env.FIREBASE_PROJECT_ID) {
        return { ok: false, status: 401, error: 'Invalid Firebase token issuer or audience.' };
      }
      claims = verified.payload;
      authProvider = 'firebase';
    } else if (supabaseIss && iss === supabaseIss) {
      const verified = await verifyJwtSignature(token, `${supabaseIss}/.well-known/jwks.json`);
      if (verified.payload.iss !== supabaseIss) {
        return { ok: false, status: 401, error: 'Invalid Supabase token issuer.' };
      }
      claims = verified.payload;
      authProvider = 'supabase';
    } else {
      return { ok: false, status: 401, error: 'Unrecognized token issuer.' };
    }
  } catch (err) {
    return { ok: false, status: 401, error: err instanceof Error ? err.message : 'Invalid token.' };
  }

  const sub = String(claims.sub || claims.user_id || '').trim();
  const email = String(claims.email || '').trim().toLowerCase();
  if (!sub) {
    return { ok: false, status: 401, error: 'Token missing subject identifier.' };
  }

  // Load authoritative role & account status from database (never trust token/browser role claims)
  const filter =
    authProvider === 'firebase'
      ? `id=eq.${encodeURIComponent(sub)}&select=id,email,primary_role,account_status,email_verified,auth_disabled`
      : `or=(supabase_auth_id.eq.${encodeURIComponent(sub)},id.eq.${encodeURIComponent(sub)})&select=id,email,primary_role,account_status,email_verified,auth_disabled`;

  const users = await supabaseSelect<{
    id: string;
    email: string;
    primary_role: string;
    account_status: string;
    email_verified: boolean;
    auth_disabled: boolean;
  }>(env, 'users', filter);

  const dbUser = users[0];
  if (!dbUser) {
    return { ok: false, status: 403, error: 'Account profile not found in platform database.' };
  }
  if (dbUser.auth_disabled || dbUser.account_status === 'BANNED') {
    return { ok: false, status: 403, error: 'This account is disabled.' };
  }

  const role = VALID_ROLES.has(dbUser.primary_role as SwasRole)
    ? (dbUser.primary_role as SwasRole)
    : 'client';

  let departments: string[] = [];
  let actions: string[] = [];
  if (role === 'super_admin' || role === 'admin' || role === 'staff') {
    const roleRows = await supabaseSelect<{ departments: string[]; actions: string[] }>(
      env,
      'user_roles',
      `user_id=eq.${encodeURIComponent(dbUser.id)}&select=departments,actions`
    );
    departments = Array.from(new Set(roleRows.flatMap((r) => r.departments || [])));
    actions = Array.from(new Set(roleRows.flatMap((r) => r.actions || [])));
  }

  return {
    ok: true,
    user: {
      uid: dbUser.id,
      email: dbUser.email || email,
      emailVerified: Boolean(claims.email_verified === true || dbUser.email_verified === true),
      authProvider,
      role,
      accountStatus: dbUser.account_status,
      departments,
      actions,
    },
  };
}

export function hasRole(user: AuthenticatedUser, allowed: SwasRole[]): boolean {
  if (user.role === 'super_admin') return true;
  return allowed.includes(user.role);
}

export function hasDepartmentPermission(
  user: AuthenticatedUser,
  department: string,
  action: string
): boolean {
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') {
    return user.departments.length === 0 || user.departments.includes(department);
  }
  if (user.role === 'staff') {
    return (
      user.departments.includes(department) &&
      (user.actions.includes(action) || user.actions.includes('manage'))
    );
  }
  return false;
}
