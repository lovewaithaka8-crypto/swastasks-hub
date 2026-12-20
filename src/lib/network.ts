import {
  classifyConnectivityError,
  reportNetworkFailure,
  reportNetworkSuccess,
} from './connectivity';

export interface FetchRetryOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  /**
   * Explicitly allow retrying a non-GET request ONLY when an X-Idempotency-Key
   * header is present, preventing duplicate submissions, jobs, or payments.
   */
  allowIdempotentRetry?: boolean;
}

function hasIdempotencyHeader(headers?: HeadersInit): boolean {
  if (!headers) return false;
  try {
    const h = new Headers(headers);
    const key = h.get('X-Idempotency-Key') || h.get('Idempotency-Key') || '';
    return key.trim().length > 0;
  } catch {
    return false;
  }
}

export async function fetchJsonWithRetry<T>(
  url: string,
  options: FetchRetryOptions = {}
): Promise<T> {
  const {
    timeoutMs = 10_000,
    retries = 2,
    retryDelayMs = 450,
    allowIdempotentRetry = false,
    signal: callerSignal,
    ...fetchInit
  } = options;

  const method = (fetchInit.method || 'GET').toUpperCase();
  const canRetryMutation = allowIdempotentRetry && hasIdempotencyHeader(fetchInit.headers);
  const maxAttempts = method === 'GET' || method === 'HEAD' || canRetryMutation ? retries + 1 : 1;

  let lastError: Error = new Error('Unable to reach the server right now.');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        window.clearTimeout(timer);
        throw new Error('Request canceled.');
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        ...fetchInit,
        signal: controller.signal,
      });

      window.clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);

      if (response.status < 500 && response.status !== 429) {
        // Receiving any non-5xx/429 HTTP response proves the internet and API are reachable.
        reportNetworkSuccess('api', response.status);
      }

      if (!response.ok) {
        const isTransientStatus =
          response.status === 429 || response.status >= 500;
        let serverMessage = '';
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload?.error) serverMessage = payload.error;
        } catch {
          // ignore non-JSON error body (e.g. HTML 500 page)
        }
        const classified = reportNetworkFailure(
          new Error(serverMessage || `Request failed (${response.status}).`),
          'api',
          response.status
        );
        const httpErr = new Error(serverMessage || classified.message);
        if (isTransientStatus && attempt < maxAttempts) {
          lastError = httpErr;
          await new Promise((resolve) =>
            window.setTimeout(resolve, retryDelayMs * attempt)
          );
          continue;
        }
        throw httpErr;
      }

      return (await response.json()) as T;
    } catch (err) {
      window.clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);

      if (callerSignal?.aborted) {
        throw err instanceof Error ? err : new Error('Request canceled.');
      }

      const rawErr = timedOut
        ? new Error('Request timed out.')
        : err instanceof Error
        ? err
        : new Error('Unable to connect to the server.');

      const classified =
        err instanceof Error &&
        !timedOut &&
        !err.message.toLowerCase().includes('failed to fetch') &&
        !err.message.toLowerCase().includes('network')
          ? classifyConnectivityError(rawErr, { source: 'api' })
          : reportNetworkFailure(rawErr, 'api');

      const normalized = new Error(
        rawErr.message && classified.kind === 'client_error'
          ? rawErr.message
          : classified.message
      );
      lastError = normalized;

      if (classified.retryable && attempt < maxAttempts) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, retryDelayMs * attempt)
        );
        continue;
      }
      throw lastError;
    }
  }

  throw lastError;
}

export function createIdempotencyKey(prefix = 'swas'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
