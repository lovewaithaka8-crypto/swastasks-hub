export interface FetchRetryOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
}

export async function fetchJsonWithRetry<T>(
  url: string,
  options: FetchRetryOptions = {}
): Promise<T> {
  const {
    timeoutMs = 10_000,
    retries = 2,
    retryDelayMs = 450,
    ...fetchInit
  } = options;

  const method = (fetchInit.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? retries + 1 : 1;

  let lastError: Error = new Error('Network request failed.');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...fetchInit,
        signal: controller.signal,
      });

      window.clearTimeout(timer);

      if (!response.ok) {
        const isTransientStatus =
          response.status === 429 || response.status >= 500;
        let serverMessage = `Request failed (${response.status}).`;
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload?.error) serverMessage = payload.error;
        } catch {
          // ignore non-JSON error body
        }
        const httpErr = new Error(serverMessage);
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
      const normalized =
        err instanceof Error && err.name === 'AbortError'
          ? new Error('Request timed out. Check your connection and try again.')
          : err instanceof Error
          ? err
          : new Error('Unable to connect to the server.');
      lastError = normalized;

      if (attempt < maxAttempts) {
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
