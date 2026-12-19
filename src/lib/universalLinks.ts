import {
  OFFICIAL_PLATFORM_URL,
  buildAdminRouteUrl,
  buildAssignmentWorkspaceUrl,
  buildDisputeUrl,
  buildDocumentUrl,
  buildProposalUrl,
  buildPublicTaskUrl,
  buildShortUniversalUrl,
  normalizeCanonicalUrl,
} from '../config/platformIdentity.ts';

export type UniversalLinkEntityType =
  | 'task'
  | 'proposal'
  | 'assignment'
  | 'document'
  | 'dispute'
  | 'withdrawal'
  | 'invitation'
  | 'admin_route'
  | 'password_reset'
  | 'email_verification';

export type UniversalLinkAccessScope =
  | 'public'
  | 'authenticated'
  | 'client_owner'
  | 'assigned_worker'
  | 'participants'
  | 'admin'
  | 'invite_token';

export interface UniversalLinkRecord {
  linkId: string;
  shortCode: string;
  entityType: UniversalLinkEntityType;
  entityId: string;
  targetPath: string;
  canonicalUrl: string;
  shortUrl: string;
  title?: string;
  accessScope: UniversalLinkAccessScope;
  singleUse: boolean;
  status: 'active' | 'expired' | 'revoked' | 'consumed';
  expiresAt?: string;
  openedCount?: number;
  lastOpenedAt?: string;
  lastResolvedBrowser?: string;
  createdByUid?: string;
  revokedByUid?: string;
  revokedAt?: string;
  revokeReason?: string;
  createdAt: string;
  updatedAt: string;
}

const AUTH_LOOP_PATHS = new Set([
  '/login',
  '/register',
  '/signup',
  '/forgot-password',
  '/verify-email',
  '/auth/action',
  '/__/auth/action',
]);

export function sanitizeNextPath(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (!candidate) return null;

  // Handle accidental full canonical URLs passed in ?next=
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'swastasks-hub.vercel.app' ||
        host === 'www.swastasks-hub.vercel.app' ||
        host === 'swas-tasks-org.vercel.app' ||
        host === 'www.swas-tasks-org.vercel.app' ||
        (typeof window !== 'undefined' && parsed.origin === window.location.origin)
      ) {
        candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\')) {
    return null;
  }
  if (/[\r\n\0]/.test(candidate)) return null;

  const basePath = candidate.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (AUTH_LOOP_PATHS.has(basePath)) {
    return null;
  }

  return candidate;
}

export function extractNextPathFromSearch(search?: string): string | null {
  try {
    const query =
      typeof search === 'string'
        ? search
        : typeof window !== 'undefined'
        ? window.location.search
        : '';
    const params = new URLSearchParams(query);
    return sanitizeNextPath(params.get('next') || params.get('redirect'));
  } catch {
    return null;
  }
}

export function buildLoginWithNextUrl(nextPath?: string | null, extraQuery?: string): string {
  const safeNext = sanitizeNextPath(nextPath);
  const params = new URLSearchParams();
  if (safeNext) params.set('next', safeNext);
  if (extraQuery) {
    const extra = new URLSearchParams(extraQuery);
    extra.forEach((v, k) => {
      if (!params.has(k)) params.set(k, v);
    });
  }
  const qs = params.toString();
  return qs ? `/login?${qs}` : '/login';
}

export function buildRegisterWithNextUrl(
  role?: 'client' | 'worker',
  nextPath?: string | null
): string {
  const safeNext = sanitizeNextPath(nextPath);
  const params = new URLSearchParams();
  if (role) params.set('role', role);
  if (safeNext) params.set('next', safeNext);
  const qs = params.toString();
  return qs ? `/register?${qs}` : '/register';
}

export function getTaskPath(taskId: string): string {
  return `/tasks/${encodeURIComponent(taskId.trim())}`;
}

export function getProposalPath(proposalId: string): string {
  return `/proposals/${encodeURIComponent(proposalId.trim())}`;
}

export function getAssignmentWorkspacePath(assignmentId: string): string {
  return `/assignments/${encodeURIComponent(assignmentId.trim())}`;
}

export function getDocumentPath(docId: string): string {
  return `/documents/${encodeURIComponent(docId.trim())}`;
}

export function getDisputePath(disputeId: string): string {
  return `/disputes/${encodeURIComponent(disputeId.trim())}`;
}

export function getShortUniversalPath(shortCode: string): string {
  return `/u/${encodeURIComponent(shortCode.trim())}`;
}

export function canonicalizePlatformUrl(input?: string | null, fallbackPath = '/'): string {
  return normalizeCanonicalUrl(input, fallbackPath);
}

export function buildEntityCanonicalUrl(
  entityType: UniversalLinkEntityType,
  entityId: string,
  sub?: string
): string {
  switch (entityType) {
    case 'task':
      return buildPublicTaskUrl(entityId);
    case 'proposal':
      return buildProposalUrl(entityId);
    case 'assignment':
      return buildAssignmentWorkspaceUrl(entityId);
    case 'document':
      return buildDocumentUrl(entityId);
    case 'dispute':
      return buildDisputeUrl(entityId);
    case 'withdrawal':
      return `${OFFICIAL_PLATFORM_URL}/control-centre#/finance_control/withdrawals?ref=${encodeURIComponent(entityId.trim())}`;
    case 'admin_route':
      return buildAdminRouteUrl(entityId, sub);
    case 'invitation':
      return `${OFFICIAL_PLATFORM_URL}/invitation/accept?token=${encodeURIComponent(entityId.trim())}`;
    case 'password_reset':
      return `${OFFICIAL_PLATFORM_URL}/forgot-password`;
    case 'email_verification':
      return `${OFFICIAL_PLATFORM_URL}/verify-email`;
    default:
      return `${OFFICIAL_PLATFORM_URL}/`;
  }
}

export {
  buildAdminRouteUrl,
  buildAssignmentWorkspaceUrl,
  buildDisputeUrl,
  buildDocumentUrl,
  buildProposalUrl,
  buildPublicTaskUrl,
  buildShortUniversalUrl,
};

export async function copyUniversalLinkToClipboard(url: string): Promise<boolean> {
  const canonical = canonicalizePlatformUrl(url);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(canonical);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = canonical;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}
