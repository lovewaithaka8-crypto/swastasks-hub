import { enableNetwork } from 'firebase/firestore';
import { db } from './firebase';

export type ConnectivityStatus =
  | 'online'
  | 'offline'
  | 'server_error'
  | 'firebase_unavailable'
  | 'quota_exceeded';

export type ConnectivityIssueKind =
  | ConnectivityStatus
  | 'auth_error'
  | 'permission_error'
  | 'timeout'
  | 'client_error';

export interface ConnectivityState {
  status: ConnectivityStatus;
  checking: boolean;
  lastCheckedAt: number | null;
  lastOnlineAt: number | null;
  lastHttpStatus: number | null;
  message: string | null;
  browserReportsOnline: boolean;
  reconnectCount: number;
  consecutiveFailures: number;
}

export interface ClassifiedError {
  kind: ConnectivityIssueKind;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

const PROBE_TIMEOUT_MS = 5_000;
const RECENT_SUCCESS_GRACE_MS = 4_000;
const BACKOFF_SCHEDULE_MS = [5_000, 10_000, 15_000, 30_000];
const HEALTH_ENDPOINT = '/api/v1/health';
const STATIC_FALLBACK_PATHS = ['/favicon.ico', '/'];

let state: ConnectivityState = {
  status: 'online',
  checking: false,
  lastCheckedAt: null,
  lastOnlineAt: null,
  lastHttpStatus: null,
  message: null,
  browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  reconnectCount: 0,
  consecutiveFailures: 0,
};

let inFlightProbe: Promise<ConnectivityState> | null = null;
let monitorRefCount = 0;
let teardownMonitor: (() => void) | null = null;
let retryTimer: number | null = null;
let backgroundProbeDebounce: number | null = null;
let lastRealSuccessMs = 0;
let lastFirebaseFailureReportMs = 0;

const stateListeners = new Set<(next: ConnectivityState) => void>();
const restoreListeners = new Set<(reason: string) => void>();

function emitState(): void {
  const snapshot = { ...state };
  stateListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // keep notifying remaining listeners
    }
  });
}

function updateState(patch: Partial<ConnectivityState>): void {
  const prevStatus = state.status;
  state = { ...state, ...patch };
  const recovered =
    prevStatus !== 'online' &&
    state.status === 'online' &&
    (prevStatus === 'offline' ||
      prevStatus === 'server_error' ||
      prevStatus === 'firebase_unavailable' ||
      prevStatus === 'quota_exceeded');

  if (recovered) {
    state = {
      ...state,
      reconnectCount: state.reconnectCount + 1,
      consecutiveFailures: 0,
      message: null,
    };
    if (prevStatus === 'offline' || prevStatus === 'firebase_unavailable') {
      void safeReenableFirestoreNetwork();
    }
    emitState();
    notifyRestored(prevStatus);
    return;
  }

  emitState();
}

function clearRetryTimer(): void {
  if (retryTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleNextProbe(): void {
  clearRetryTimer();
  if (typeof window === 'undefined' || monitorRefCount <= 0) return;
  if (state.status === 'online') return;
  if (typeof document !== 'undefined' && document.hidden) return;

  const idx = Math.min(
    Math.max(0, state.consecutiveFailures - 1),
    BACKOFF_SCHEDULE_MS.length - 1
  );
  const delay = BACKOFF_SCHEDULE_MS[idx];
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void verifyConnectivity('scheduled_retry');
  }, delay);
}

function notifyRestored(previousStatus: ConnectivityStatus): void {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('swas:connectivity-restored', {
          detail: { previousStatus, at: Date.now() },
        })
      );
    } catch {
      // ignore if CustomEvent unavailable
    }
  }
  restoreListeners.forEach((cb) => {
    try {
      cb(previousStatus);
    } catch {
      // isolate listener errors
    }
  });
}

async function safeReenableFirestoreNetwork(): Promise<void> {
  try {
    await enableNetwork(db);
  } catch {
    // Firestore may already be enabled or initializing
  }
}

async function probeUrl(
  url: string,
  method: 'GET' | 'HEAD' = 'GET',
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<{ responded: boolean; status: number | null; timedOut: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: method === 'GET' ? { Accept: 'application/json, text/plain, */*' } : undefined,
      signal: controller.signal,
    });
    return { responded: true, status: res.status, timedOut: false };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'AbortError';
    return { responded: false, status: null, timedOut };
  } finally {
    window.clearTimeout(timer);
  }
}

export function getConnectivitySnapshot(): ConnectivityState {
  return { ...state };
}

export function subscribeConnectivity(listener: (next: ConnectivityState) => void): () => void {
  stateListeners.add(listener);
  listener({ ...state });
  return () => {
    stateListeners.delete(listener);
  };
}

export function onConnectivityRestored(listener: (previousStatus: string) => void): () => void {
  restoreListeners.add(listener);
  return () => {
    restoreListeners.delete(listener);
  };
}

export function classifyConnectivityError(
  err: unknown,
  context?: { source?: 'api' | 'firebase'; httpStatus?: number }
): ClassifiedError {
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const lower = rawMessage.toLowerCase();
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  const statusFromErr =
    context?.httpStatus ??
    (err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined);

  // 1. Permission / Authorization errors (NEVER offline)
  if (
    statusFromErr === 403 ||
    code === 'permission-denied' ||
    code === 'storage/unauthorized' ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('permission-denied') ||
    lower.includes('permission denied')
  ) {
    return {
      kind: 'permission_error',
      message: 'You do not have permission to perform this action. Verify your account role and approval status.',
      retryable: false,
      httpStatus: statusFromErr ?? 403,
    };
  }

  // 2. Authentication / session failures (NEVER offline)
  if (
    statusFromErr === 401 ||
    code === 'unauthenticated' ||
    code === 'storage/unauthenticated' ||
    code === 'auth/id-token-expired' ||
    code === 'auth/user-token-expired' ||
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    code === 'auth/user-disabled' ||
    lower.includes('session expired') ||
    lower.includes('unauthorized') ||
    lower.includes('auth/id-token-expired')
  ) {
    return {
      kind: 'auth_error',
      message: 'Your session expired or authentication failed. Please sign in again to continue.',
      retryable: false,
      httpStatus: statusFromErr ?? 401,
    };
  }

  // 3. Quota / rate-limit errors (NEVER offline)
  if (
    statusFromErr === 429 ||
    code === 'resource-exhausted' ||
    code === 'storage/quota-exceeded' ||
    code === 'auth/too-many-requests' ||
    lower.includes('quota exceeded') ||
    lower.includes('resource-exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit')
  ) {
    return {
      kind: 'quota_exceeded',
      message: 'The service is temporarily rate-limited due to high demand or daily quota. Your internet is connected — please try again shortly.',
      retryable: true,
      httpStatus: statusFromErr ?? 429,
    };
  }

  // 4. Server errors (HTTP 5xx — internet IS connected!)
  if (
    (typeof statusFromErr === 'number' && statusFromErr >= 500) ||
    lower.includes('function_invocation_failed') ||
    lower.includes('internal server error') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('gateway timeout')
  ) {
    return {
      kind: 'server_error',
      message: `SWAS TASKS server is temporarily unavailable${statusFromErr ? ` (HTTP ${statusFromErr})` : ''}. Your internet is connected — please retry shortly.`,
      retryable: true,
      httpStatus: statusFromErr,
    };
  }

  // 5. Firebase / Firestore temporarily unavailable (distinguish from confirmed offline)
  if (
    context?.source === 'firebase' &&
    (code === 'unavailable' ||
      code === 'deadline-exceeded' ||
      code === 'aborted' ||
      lower.includes('the client is offline') ||
      lower.includes('could not reach cloud firestore backend') ||
      lower.includes('unavailable'))
  ) {
    if (state.status === 'offline') {
      return {
        kind: 'offline',
        message: 'No internet connection detected. Your changes are safe here — please retry once connected.',
        retryable: true,
      };
    }
    return {
      kind: 'firebase_unavailable',
      message: 'Real-time database sync is temporarily unavailable. Your internet is connected and updates will resume automatically.',
      retryable: true,
    };
  }

  // 6. Request timeout (not necessarily offline)
  if (
    (err instanceof Error && err.name === 'AbortError') ||
    code === 'deadline-exceeded' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    if (state.status === 'offline') {
      return {
        kind: 'offline',
        message: 'Request timed out while offline. Please retry once your internet connection returns.',
        retryable: true,
      };
    }
    return {
      kind: 'timeout',
      message: 'The request took too long to respond. Your internet appears connected — please try again.',
      retryable: true,
    };
  }

  // 7. Genuine transport-level failure
  const isTransportFailure =
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    code === 'auth/network-request-failed';

  if (isTransportFailure) {
    if (state.status === 'offline') {
      return {
        kind: 'offline',
        message: 'No internet connection detected. Live updates and submissions will resume once connected.',
        retryable: true,
      };
    }
    return {
      kind: 'server_error',
      message: 'Unable to reach the SWAS TASKS server right now. Check whether the service is temporarily busy and try again.',
      retryable: true,
    };
  }

  // 8. Standard HTTP 4xx client/validation error
  return {
    kind: 'client_error',
    message: rawMessage || 'The request could not be completed. Please review your input and try again.',
    retryable: false,
    httpStatus: statusFromErr,
  };
}

export function reportNetworkSuccess(source: 'api' | 'firebase' | 'static', httpStatus?: number): void {
  const now = Date.now();
  lastRealSuccessMs = now;
  const browserOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

  if (state.status === 'offline') {
    updateState({
      status: 'online',
      lastOnlineAt: now,
      lastCheckedAt: now,
      lastHttpStatus: httpStatus ?? state.lastHttpStatus,
      browserReportsOnline: browserOnline,
    });
    clearRetryTimer();
    return;
  }

  if (source === 'api' && state.status === 'server_error' && typeof httpStatus === 'number' && httpStatus < 500) {
    const nextStatus: ConnectivityStatus = httpStatus === 429 ? 'quota_exceeded' : 'online';
    updateState({
      status: nextStatus,
      lastOnlineAt: now,
      lastCheckedAt: now,
      lastHttpStatus: httpStatus,
      browserReportsOnline: browserOnline,
    });
    if (nextStatus === 'online') clearRetryTimer();
    return;
  }

  if (source === 'firebase' && (state.status === 'firebase_unavailable' || state.status === 'quota_exceeded')) {
    updateState({
      status: 'online',
      lastOnlineAt: now,
      lastCheckedAt: now,
      browserReportsOnline: browserOnline,
    });
    clearRetryTimer();
    return;
  }

  state.lastOnlineAt = now;
  state.browserReportsOnline = browserOnline;
}

export function reportNetworkFailure(
  err: unknown,
  source: 'api' | 'firebase',
  httpStatus?: number
): ClassifiedError {
  const classified = classifyConnectivityError(err, { source, httpStatus });

  // Permission, auth, validation, and ordinary timeouts NEVER flip the app to offline
  if (
    classified.kind === 'permission_error' ||
    classified.kind === 'auth_error' ||
    classified.kind === 'client_error' ||
    classified.kind === 'timeout'
  ) {
    return classified;
  }

  if (classified.kind === 'quota_exceeded') {
    if (state.status === 'online') {
      updateState({
        status: 'quota_exceeded',
        lastHttpStatus: classified.httpStatus ?? null,
        message: classified.message,
        consecutiveFailures: state.consecutiveFailures + 1,
      });
      scheduleNextProbe();
    }
    return classified;
  }

  if (classified.kind === 'server_error' && typeof httpStatus === 'number' && httpStatus >= 500) {
    // Receiving HTTP 5xx PROVES the user's internet connection is active.
    lastRealSuccessMs = Date.now();
    updateState({
      status: 'server_error',
      lastOnlineAt: Date.now(),
      lastHttpStatus: httpStatus,
      message: classified.message,
      consecutiveFailures: state.consecutiveFailures + 1,
    });
    scheduleNextProbe();
    return classified;
  }

  if (classified.kind === 'firebase_unavailable') {
    const now = Date.now();
    if (now - lastFirebaseFailureReportMs > 4_000) {
      lastFirebaseFailureReportMs = now;
      scheduleBackgroundProbe('firebase_unavailable');
    }
    if (state.status === 'online') {
      updateState({
        status: 'firebase_unavailable',
        message: classified.message,
        consecutiveFailures: state.consecutiveFailures + 1,
      });
      scheduleNextProbe();
    }
    return classified;
  }

  // Genuine transport error — verify via real probe before declaring offline
  scheduleBackgroundProbe(`${source}_transport_error`);
  return classified;
}

function scheduleBackgroundProbe(reason: string): void {
  if (typeof window === 'undefined') return;
  if (backgroundProbeDebounce !== null) return;
  backgroundProbeDebounce = window.setTimeout(() => {
    backgroundProbeDebounce = null;
    void verifyConnectivity(reason);
  }, 600);
}

/**
 * Performs a real same-origin reachability check so spurious navigator.onLine
 * values, API 500s, auth/permission errors, or transient timeouts never trigger
 * a false "You are currently offline" banner.
 */
export async function verifyConnectivity(reason = 'manual'): Promise<ConnectivityState> {
  if (typeof window === 'undefined') {
    return getConnectivitySnapshot();
  }
  if (inFlightProbe) {
    return inFlightProbe;
  }

  updateState({
    checking: true,
    browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  });

  inFlightProbe = (async () => {
    const now = Date.now();

    try {
      // 1. Lightweight API health check (zero Firestore reads)
      const apiProbe = await probeUrl(`${HEALTH_ENDPOINT}?_t=${now}`, 'GET', PROBE_TIMEOUT_MS);

      if (apiProbe.responded && apiProbe.status !== null) {
        lastRealSuccessMs = Date.now();
        if (apiProbe.status >= 200 && apiProbe.status < 400) {
          updateState({
            status: 'online',
            checking: false,
            lastCheckedAt: Date.now(),
            lastOnlineAt: Date.now(),
            lastHttpStatus: apiProbe.status,
            message: null,
            consecutiveFailures: 0,
            browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          });
          clearRetryTimer();
          return getConnectivitySnapshot();
        }
        if (apiProbe.status === 429) {
          updateState({
            status: 'quota_exceeded',
            checking: false,
            lastCheckedAt: Date.now(),
            lastOnlineAt: Date.now(),
            lastHttpStatus: 429,
            message: 'The service is temporarily rate-limited. Your internet is connected — please retry shortly.',
            consecutiveFailures: state.consecutiveFailures + 1,
            browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          });
          scheduleNextProbe();
          return getConnectivitySnapshot();
        }
        if (apiProbe.status >= 500) {
          updateState({
            status: 'server_error',
            checking: false,
            lastCheckedAt: Date.now(),
            lastOnlineAt: Date.now(),
            lastHttpStatus: apiProbe.status,
            message: `SWAS TASKS server is temporarily unavailable (HTTP ${apiProbe.status}). Your internet is connected — live updates will resume once the server recovers.`,
            consecutiveFailures: state.consecutiveFailures + 1,
            browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          });
          scheduleNextProbe();
          return getConnectivitySnapshot();
        }
        // Any other HTTP response (e.g. 401/403/404) still proves internet is online
        updateState({
          status: 'online',
          checking: false,
          lastCheckedAt: Date.now(),
          lastOnlineAt: Date.now(),
          lastHttpStatus: apiProbe.status,
          message: null,
          consecutiveFailures: 0,
          browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
        });
        clearRetryTimer();
        return getConnectivitySnapshot();
      }

      // 2. API did not respond — check static CDN same-origin assets to distinguish
      //    backend outage from actual loss of internet connectivity.
      for (const path of STATIC_FALLBACK_PATHS) {
        const sep = path.includes('?') ? '&' : '?';
        const staticProbe = await probeUrl(`${path}${sep}_swas_ping=${Date.now()}`, 'HEAD', PROBE_TIMEOUT_MS);
        if (staticProbe.responded) {
          lastRealSuccessMs = Date.now();
          updateState({
            status: 'server_error',
            checking: false,
            lastCheckedAt: Date.now(),
            lastOnlineAt: Date.now(),
            lastHttpStatus: staticProbe.status,
            message: 'SWAS TASKS backend API is temporarily unreachable. Your internet is connected — unsaved form entries remain intact.',
            consecutiveFailures: state.consecutiveFailures + 1,
            browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          });
          scheduleNextProbe();
          return getConnectivitySnapshot();
        }
      }

      // 3. Guard against transient hiccup right after a real API/Firebase response succeeded
      if (Date.now() - lastRealSuccessMs < RECENT_SUCCESS_GRACE_MS && reason !== 'manual') {
        updateState({
          checking: false,
          lastCheckedAt: Date.now(),
          browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
        });
        scheduleNextProbe();
        return getConnectivitySnapshot();
      }

      // 4. Both API and static origin failed to respond — genuine connectivity loss
      updateState({
        status: 'offline',
        checking: false,
        lastCheckedAt: Date.now(),
        lastHttpStatus: null,
        message: 'No internet connection detected. Live updates and form submissions will resume automatically once connectivity returns.',
        consecutiveFailures: state.consecutiveFailures + 1,
        browserReportsOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      });
      scheduleNextProbe();
      return getConnectivitySnapshot();
    } finally {
      inFlightProbe = null;
    }
  })();

  return inFlightProbe;
}

export function startConnectivityMonitor(): () => void {
  if (typeof window === 'undefined') return () => {};
  monitorRefCount += 1;

  if (!teardownMonitor) {
    const handleBrowserOffline = () => {
      // Do NOT trust navigator.onLine === false blindly — verify with real probes
      state.browserReportsOnline = false;
      scheduleBackgroundProbe('browser_offline_event');
    };

    const handleBrowserOnline = () => {
      state.browserReportsOnline = true;
      void verifyConnectivity('browser_online_event');
    };

    const handleVisibility = () => {
      if (document.hidden) {
        clearRetryTimer();
        return;
      }
      if (state.status !== 'online' || !navigator.onLine) {
        void verifyConnectivity('visibility_resume');
      }
    };

    const handleFocus = () => {
      if (state.status !== 'online' || !navigator.onLine) {
        void verifyConnectivity('window_focus');
      }
    };

    window.addEventListener('offline', handleBrowserOffline);
    window.addEventListener('online', handleBrowserOnline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    // If the browser initially reports offline (common false positive on mobile/VPN/sandboxes),
    // verify immediately instead of showing a stuck offline banner.
    if (!navigator.onLine) {
      void verifyConnectivity('initial_navigator_false');
    }

    teardownMonitor = () => {
      clearRetryTimer();
      if (backgroundProbeDebounce !== null) {
        window.clearTimeout(backgroundProbeDebounce);
        backgroundProbeDebounce = null;
      }
      window.removeEventListener('offline', handleBrowserOffline);
      window.removeEventListener('online', handleBrowserOnline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      teardownMonitor = null;
    };
  }

  return () => {
    monitorRefCount = Math.max(0, monitorRefCount - 1);
    if (monitorRefCount === 0 && teardownMonitor) {
      teardownMonitor();
    }
  };
}
