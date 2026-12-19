import type { Env, RateLimitDecision } from './types.ts';

const rateBuckets = new Map<string, { count: number; resetAtMs: number }>();

export function parseAllowedOrigins(env: Env): Set<string> {
  const origins = new Set<string>();
  const raw = env.ALLOWED_ORIGINS || '';
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed) {
      origins.add(trimmed);
    }
  }
  if (env.ENVIRONMENT !== 'production') {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

export function resolveCorsOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  return parseAllowedOrigins(env).has(origin) ? origin : null;
}

export function buildResponseHeaders(
  corsOrigin: string | null,
  correlationId: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Correlation-Id': correlationId,
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store, private',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PATCH,PUT,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] =
      'Authorization,Content-Type,X-Idempotency-Key,X-Requested-With,X-Correlation-Id';
    headers['Vary'] = 'Origin';
  }
  return headers;
}

export function jsonResponse(
  data: unknown,
  status: number,
  corsOrigin: string | null,
  correlationId: string
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildResponseHeaders(corsOrigin, correlationId),
  });
}

export function checkRateLimit(
  key: string,
  maxRequests = 120,
  windowSeconds = 60
): RateLimitDecision {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAtMs <= now) {
    const resetAtMs = now + windowMs;
    rateBuckets.set(key, { count: 1, resetAtMs });
    // Opportunistic cleanup to keep isolate memory bounded
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (v.resetAtMs <= now) rateBuckets.delete(k);
      }
    }
    return { allowed: true, remaining: maxRequests - 1, resetEpochSec: Math.ceil(resetAtMs / 1000) };
  }
  existing.count += 1;
  return {
    allowed: existing.count <= maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetEpochSec: Math.ceil(existing.resetAtMs / 1000),
  };
}

export function safeId(raw: string): string | null {
  const trimmed = raw.trim();
  return /^[a-zA-Z0-9_-]{1,128}$/.test(trimmed) ? trimmed : null;
}
