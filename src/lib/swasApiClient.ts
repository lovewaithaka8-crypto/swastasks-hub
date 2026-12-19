/**
 * Opt-in frontend client for the Cloudflare Workers backend (`swas-api`).
 *
 * When VITE_SWAS_API_URL is unset, SWAS TASKS continues running on its existing
 * Vercel API + Firebase infrastructure with zero downtime or behavior change.
 * When set (after migration verification and Super Admin cutover approval),
 * authenticated calls include the user's current ID token (short-lived, never
 * stored in localStorage).
 */

const SWAS_API_BASE = (import.meta.env.VITE_SWAS_API_URL || '').replace(/\/$/, '');

export function isSwasWorkerApiEnabled(): boolean {
  return SWAS_API_BASE.length > 0;
}

export function getSwasWorkerApiUrl(): string {
  return SWAS_API_BASE;
}

export interface SwasApiHealthResponse {
  service: string;
  status: string;
  environment: string;
  capabilities: {
    supabaseConfigured: boolean;
    r2SignedUrlsConfigured: boolean;
    r2BindingPresent: boolean;
    queuesBindingPresent: boolean;
    emailConfigured: boolean;
  };
  timestamp: string;
}

export async function swasWorkerFetch<T>(
  path: string,
  options: RequestInit & { idToken?: string; idempotencyKey?: string } = {}
): Promise<T> {
  if (!SWAS_API_BASE) {
    throw new Error('VITE_SWAS_API_URL is not configured yet.');
  }
  const { idToken, idempotencyKey, headers, ...rest } = options;
  const mergedHeaders = new Headers(headers);
  if (!mergedHeaders.has('Content-Type') && rest.body) {
    mergedHeaders.set('Content-Type', 'application/json');
  }
  if (idToken) {
    mergedHeaders.set('Authorization', `Bearer ${idToken}`);
  }
  if (idempotencyKey) {
    mergedHeaders.set('X-Idempotency-Key', idempotencyKey);
  }

  const res = await fetch(`${SWAS_API_BASE}${path.startsWith('/') ? path : `/${path}`}`, {
    ...rest,
    headers: mergedHeaders,
    credentials: 'include',
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data?.error || `swas-api request failed (${res.status}).`);
  }
  return data;
}

export async function checkSwasWorkerHealth(): Promise<SwasApiHealthResponse | null> {
  if (!SWAS_API_BASE) return null;
  try {
    return await swasWorkerFetch<SwasApiHealthResponse>('/v1/health');
  } catch {
    return null;
  }
}
