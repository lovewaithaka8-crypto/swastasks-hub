import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { NetworkStatusBanner } from './components/common/NetworkStatusBanner';
import { VersionUpdateBanner } from './components/common/VersionUpdateBanner';
import type { ClientTab } from './components/marketplace/ClientDashboard';
import type { WorkerTab } from './components/marketplace/WorkerDashboard';
import { PublicHomepage } from './components/public/PublicHomepage';
import type { PublicRouteKey } from './components/public/PublicHeader';
import { AuthProvider, useAuth } from './context/AuthContext';
import { PlatformConfigProvider } from './context/PlatformConfigContext';
import { SupportConfigProvider } from './context/SupportConfigContext';
import { restorePreservedDraftsAfterReload } from './lib/draftPreservation';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { applyRouteSeo } from './lib/seo';
import { extractNextPathFromSearch } from './lib/universalLinks';
import type { DepartmentId } from './types/admin';

const ControlCentreWorkspace = lazyWithRetry(() =>
  import('./components/layout/ControlCentreWorkspace').then((m) => ({
    default: m.ControlCentreWorkspace,
  }))
);
const ClientDashboard = lazyWithRetry(() =>
  import('./components/marketplace/ClientDashboard').then((m) => ({
    default: m.ClientDashboard,
  }))
);
const WorkerDashboard = lazyWithRetry(() =>
  import('./components/marketplace/WorkerDashboard').then((m) => ({
    default: m.WorkerDashboard,
  }))
);
const LoginView = lazyWithRetry(() =>
  import('./components/auth/LoginView').then((m) => ({ default: m.LoginView }))
);
const PublicRegisterView = lazyWithRetry(() =>
  import('./components/auth/PublicRegisterView').then((m) => ({
    default: m.PublicRegisterView,
  }))
);
const InviteRegisterView = lazyWithRetry(() =>
  import('./components/auth/InviteRegisterView').then((m) => ({
    default: m.InviteRegisterView,
  }))
);
const FirebaseActionHandlerView = lazyWithRetry(() =>
  import('./components/auth/FirebaseActionHandlerView').then((m) => ({
    default: m.FirebaseActionHandlerView,
  }))
);
const UniversalDeepLinkPage = lazyWithRetry(() =>
  import('./components/common/UniversalDeepLinkPage').then((m) => ({
    default: m.UniversalDeepLinkPage,
  }))
);
const ActivationPages = lazyWithRetry(() =>
  import('./components/payments/ActivationPages').then((m) => ({
    default: m.ActivationPages,
  }))
);

const VALID_ADMIN_DEPTS: DepartmentId[] = [
  'overview',
  'staff_management',
  'email_centre',
  'google_drive',
  'user_management',
  'client_management',
  'task_monitoring',
  'bids_assignments',
  'finance_control',
  'api_management',
  'activity_logs',
  'platform_settings',
  'system_health',
  'support_announcements',
];

const PENDING_REF_STORAGE_KEY = 'swas_pending_referral_code';

function captureReferralQueryParam(): void {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const refRaw = params.get('ref');
    if (refRaw && refRaw.trim()) {
      const normalized = refRaw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (normalized.length >= 4 && normalized.length <= 32) {
        window.sessionStorage.setItem(PENDING_REF_STORAGE_KEY, normalized);
      }
    }
  } catch {
    // ignore storage access issues
  }
}

function cleanInviteToken(raw?: string | null): string | null {
  if (!raw) return null;
  let value = raw.trim();
  try {
    value = decodeURIComponent(value);
  } catch {
    // keep raw string if percent-encoding is already decoded or malformed
  }
  value = value.trim().replace(/[.,;:)>\]]+$/g, '').replace(/^[<(\[]+/g, '');
  return value.length >= 4 && value.length <= 128 ? value : null;
}

function extractInviteTokenFromLocation(): string | null {
  const pathname = window.location.pathname || '/';
  const params = new URLSearchParams(window.location.search);
  const joinMatch = pathname.match(/^\/join\/([^/?#]+)\/?$/);
  if (joinMatch && joinMatch[1]) {
    return cleanInviteToken(joinMatch[1]);
  }
  const acceptMatch = pathname.match(/^\/invitation\/accept\/?$/i);
  if (acceptMatch) {
    const q = params.get('token') || params.get('code') || params.get('invite');
    const cleaned = cleanInviteToken(q);
    if (cleaned) return cleaned;
  }
  const directInvMatch = pathname.match(/^\/invitation\/([^/?#]+)\/?$/i);
  if (directInvMatch && directInvMatch[1] && directInvMatch[1].toLowerCase() !== 'accept') {
    return cleanInviteToken(directInvMatch[1]);
  }
  const qToken =
    params.get('invite') ||
    (pathname.toLowerCase().includes('invitation') ? params.get('token') || params.get('code') : null);
  const cleanedQuery = cleanInviteToken(qToken);
  if (cleanedQuery) return cleanedQuery;
  const hash = window.location.hash;
  if (hash.startsWith('#/invite/')) {
    return cleanInviteToken(hash.slice('#/invite/'.length));
  }
  return null;
}

function hasAdminHashRoute(): boolean {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [deptPart] = raw.split('/');
  return Boolean(deptPart && VALID_ADMIN_DEPTS.includes(deptPart as DepartmentId));
}

function getClientTabFromPath(pathname: string): ClientTab {
  if (pathname === '/client/activate') return 'activate';
  if (pathname === '/client/jobs' || pathname === '/client/marketplace') return 'jobs';
  if (pathname === '/client/my-bids') return 'my_bids';
  if (pathname === '/client/approved-tasks') return 'approved_tasks';
  if (pathname === '/client/active-tasks') return 'active_tasks';
  if (pathname === '/client/submissions') return 'my_submissions';
  if (pathname === '/client/post-task' || pathname === '/client/post-job') return 'post_task';
  if (pathname === '/client/tasks' || pathname === '/client/posted-jobs') return 'my_tasks';
  if (pathname === '/client/task-center') return 'task_center';
  if (pathname === '/client/bids' || pathname === '/client/received-proposals') return 'bids';
  if (pathname === '/client/assignments' || pathname === '/client/assigned-workers') return 'assignments';
  if (pathname === '/client/deliverables' || pathname === '/client/work-under-review') return 'deliverables';
  if (pathname === '/client/revision-requests') return 'revision_requests';
  if (pathname === '/client/completed' || pathname === '/client/completed-jobs') return 'completed';
  if (pathname === '/client/finance') return 'finance_overview';
  if (pathname === '/client/wallet') return 'wallet';
  if (pathname === '/client/payout-methods') return 'payout_methods';
  if (pathname === '/client/withdraw') return 'withdraw';
  if (pathname === '/client/withdrawals') return 'withdrawal_history';
  if (pathname === '/client/receipts') return 'receipts';
  if (pathname === '/client/payments' || pathname === '/client/transactions') return 'payments';
  if (pathname === '/client/referrals') return 'referrals';
  if (pathname === '/client/audit') return 'audit';
  if (pathname === '/client/messages' || pathname === '/client/swas-connect') return 'messages';
  if (pathname === '/client/notifications') return 'notifications';
  if (pathname === '/client/support') return 'support';
  if (pathname === '/client/profile' || pathname === '/client/settings') return 'profile';
  return 'overview';
}

function getWorkerTabFromPath(pathname: string): WorkerTab {
  if (pathname === '/worker/tasks' || pathname === '/worker/browse-jobs') return 'find_tasks';
  if (pathname === '/worker/saved') return 'saved_tasks';
  if (pathname === '/worker/bids' || pathname === '/worker/proposals') return 'my_bids';
  if (pathname === '/worker/accepted-proposals') return 'accepted_proposals';
  if (pathname === '/worker/assignments') return 'assignments';
  if (pathname === '/worker/active-jobs') return 'active_jobs';
  if (pathname === '/worker/submissions' || pathname === '/worker/submit-work') return 'submissions';
  if (pathname === '/worker/revision-requests') return 'revision_requests';
  if (pathname === '/worker/completed' || pathname === '/worker/completed-jobs') return 'completed';
  if (pathname === '/worker/wallet' || pathname === '/worker/transactions') return 'wallet';
  if (pathname === '/worker/messages' || pathname === '/worker/swas-connect') return 'messages';
  if (pathname === '/worker/notifications') return 'notifications';
  if (pathname === '/worker/portfolio' || pathname === '/worker/settings') return 'portfolio';
  if (pathname === '/worker/support') return 'support';
  return 'overview';
}

function parsePublicRoute(pathname: string): {
  route: PublicRouteKey;
  policySlug: string | null;
  taskId: string | null;
} {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/about') return { route: 'about', policySlug: null, taskId: null };
  if (clean === '/how' || clean === '/how-it-works') return { route: 'how', policySlug: null, taskId: null };
  if (clean === '/tasks' || clean === '/categories') return { route: 'tasks', policySlug: null, taskId: null };
  if (clean.startsWith('/tasks/')) {
    const rawId = clean.slice('/tasks/'.length).split('/')[0] || '';
    return {
      route: 'tasks',
      policySlug: null,
      taskId: rawId ? decodeURIComponent(rawId) : null,
    };
  }
  if (clean === '/contact' || clean === '/support' || clean === '/support-portal') {
    return { route: 'contact', policySlug: null, taskId: null };
  }
  if (clean === '/policies') return { route: 'policies', policySlug: null, taskId: null };
  if (clean.startsWith('/policies/')) {
    return {
      route: 'policies',
      policySlug: decodeURIComponent(clean.slice('/policies/'.length)) || null,
      taskId: null,
    };
  }
  if (clean === '/terms') return { route: 'policies', policySlug: 'terms-and-conditions', taskId: null };
  if (clean === '/privacy') return { route: 'policies', policySlug: 'privacy', taskId: null };
  if (clean === '/refund') return { route: 'policies', policySlug: 'refund', taskId: null };
  if (clean === '/guidelines') return { route: 'policies', policySlug: 'user-conduct', taskId: null };
  return { route: 'home', policySlug: null, taskId: null };
}

function parseUniversalDeepLinkRoute(pathname: string): {
  mode: 'short_code' | 'proposal' | 'assignment' | 'document' | 'dispute';
  identifier: string;
} | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const uMatch = clean.match(/^\/u\/([A-Za-z0-9_-]{4,64})$/);
  if (uMatch?.[1]) return { mode: 'short_code', identifier: decodeURIComponent(uMatch[1]) };
  const propMatch = clean.match(/^\/proposals\/([A-Za-z0-9_.-]{2,128})$/);
  if (propMatch?.[1]) return { mode: 'proposal', identifier: decodeURIComponent(propMatch[1]) };
  const asgMatch = clean.match(/^\/assignments\/([A-Za-z0-9_.-]{2,128})$/);
  if (asgMatch?.[1]) return { mode: 'assignment', identifier: decodeURIComponent(asgMatch[1]) };
  const docMatch = clean.match(/^\/documents\/([A-Za-z0-9_.-]{2,128})$/);
  if (docMatch?.[1]) return { mode: 'document', identifier: decodeURIComponent(docMatch[1]) };
  const dspMatch = clean.match(/^\/disputes\/([A-Za-z0-9_.-]{2,128})$/);
  if (dspMatch?.[1]) return { mode: 'dispute', identifier: decodeURIComponent(dspMatch[1]) };
  return null;
}

function PageSuspenseFallback({ label = 'Loading view...' }: { label?: string }) {
  return (
    <div className="min-h-screen bg-[#f3f6fa] flex items-center justify-center px-4">
      <div className="text-center space-y-2.5">
        <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-sm text-[#5b6d85]">{label}</p>
      </div>
    </div>
  );
}

function UnifiedRouter() {
  const {
    firebaseUser,
    resolvedRole,
    resolvedRedirect,
    adminProfile,
    userProfile,
    primaryDepartment,
    loading,
  } = useAuth();

  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    extractInviteTokenFromLocation()
  );
  const [locationPath, setLocationPath] = useState<string>(
    () => window.location.pathname || '/'
  );
  const [locationSearch, setLocationSearch] = useState<string>(
    () => window.location.search || ''
  );

  const navigatePath = useCallback((target: string) => {
    const [rawPath, rawSearch] = target.split('?');
    const cleanPath = rawPath || '/';
    const cleanSearch = rawSearch ? `?${rawSearch}` : '';
    const nextUrl = `${cleanPath}${cleanSearch}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
    captureReferralQueryParam();
    setLocationPath(cleanPath);
    setLocationSearch(cleanSearch);
    setInviteToken(extractInviteTokenFromLocation());
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    captureReferralQueryParam();
    restorePreservedDraftsAfterReload();
    const syncLocation = () => {
      captureReferralQueryParam();
      setLocationPath(window.location.pathname || '/');
      setLocationSearch(window.location.search || '');
      setInviteToken(extractInviteTokenFromLocation());
    };
    window.addEventListener('popstate', syncLocation);
    window.addEventListener('hashchange', syncLocation);
    return () => {
      window.removeEventListener('popstate', syncLocation);
      window.removeEventListener('hashchange', syncLocation);
    };
  }, []);

  // Dynamically update page title, canonical, OpenGraph, Twitter & robots metadata on route navigation
  useEffect(() => {
    applyRouteSeo({
      pathname: inviteToken ? '/invitation/accept' : locationPath,
    });
  }, [locationPath, inviteToken]);

  const normalizedPath = locationPath.replace(/\/+$/, '') || '/';

  const activeDashboardForRole =
    resolvedRedirect && resolvedRedirect !== '/register'
      ? resolvedRedirect
      : resolvedRole === 'super_admin'
      ? '/control-centre'
      : resolvedRole === 'staff'
      ? `/staff/${primaryDepartment || 'user_management'}`
      : resolvedRole === 'client'
      ? '/client/dashboard'
      : resolvedRole === 'worker'
      ? '/worker/dashboard'
      : null;

  const isHybridAccount = userProfile?.accountType === 'hybrid';
  const canAccessClientWorkspace = resolvedRole === 'client' || isHybridAccount;
  const canAccessWorkerWorkspace = resolvedRole === 'worker' || isHybridAccount;

  // Only lock accounts explicitly marked pending activation; existing active users & staff remain unrestricted.
  const needsWorkplaceActivation = Boolean(
    firebaseUser &&
      userProfile &&
      resolvedRole !== 'super_admin' &&
      resolvedRole !== 'staff' &&
      (userProfile.activationStatus === 'pending' || userProfile.workplaceAccess === false)
  );

  const isRoleActive = Boolean(
    firebaseUser &&
      ((adminProfile && (resolvedRole === 'super_admin' || resolvedRole === 'staff')) ||
        (userProfile && (resolvedRole === 'client' || resolvedRole === 'worker')))
  );

  useEffect(() => {
    if (loading || !isRoleActive || !activeDashboardForRole) return;
    if (
      normalizedPath === '/login' ||
      normalizedPath === '/register' ||
      normalizedPath === '/signup'
    ) {
      const safeNext = extractNextPathFromSearch(locationSearch);
      const roleAllowed =
        safeNext &&
        !(safeNext.startsWith('/client') && !canAccessClientWorkspace) &&
        !(safeNext.startsWith('/worker') && !canAccessWorkerWorkspace) &&
        !(
          (safeNext.startsWith('/control-centre') || safeNext.startsWith('/staff')) &&
          resolvedRole !== 'super_admin' &&
          resolvedRole !== 'staff'
        );
      navigatePath(roleAllowed && safeNext ? safeNext : activeDashboardForRole);
    }
  }, [
    loading,
    isRoleActive,
    activeDashboardForRole,
    normalizedPath,
    locationSearch,
    resolvedRole,
    canAccessClientWorkspace,
    canAccessWorkerWorkspace,
    navigatePath,
  ]);

  useEffect(() => {
    if (loading || !isRoleActive || !activeDashboardForRole) return;
    if (needsWorkplaceActivation && (normalizedPath.startsWith('/client') || normalizedPath.startsWith('/worker'))) {
      navigatePath('/activate-workplace');
      return;
    }
    if (normalizedPath.startsWith('/client') && !canAccessClientWorkspace) {
      navigatePath(activeDashboardForRole);
    } else if (normalizedPath.startsWith('/worker') && !canAccessWorkerWorkspace) {
      navigatePath(activeDashboardForRole);
    } else if (
      (normalizedPath.startsWith('/control-centre') || normalizedPath.startsWith('/staff')) &&
      resolvedRole !== 'super_admin' &&
      resolvedRole !== 'staff'
    ) {
      navigatePath(activeDashboardForRole);
    }
  }, [
    loading,
    isRoleActive,
    activeDashboardForRole,
    needsWorkplaceActivation,
    normalizedPath,
    resolvedRole,
    canAccessClientWorkspace,
    canAccessWorkerWorkspace,
    navigatePath,
  ]);

  // 1. Staff & Client Invitation Flow (/join/:code, ?invite=..., #/invite/...)
  if (inviteToken) {
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading invitation portal..." />}>
        <InviteRegisterView
          token={inviteToken}
          currentAdminEmail={adminProfile?.email || userProfile?.email || null}
          onExitToLogin={() => {
            window.history.replaceState({}, '', '/login');
            setLocationPath('/login');
            setLocationSearch('');
            setInviteToken(null);
          }}
          onClientActivated={(redirectTo) => {
            setInviteToken(null);
            navigatePath(redirectTo);
          }}
        />
      </Suspense>
    );
  }

  // 1b. Firebase Auth Action Handler (/verify-email, /auth/action, /__/auth/action)
  if (
    normalizedPath === '/verify-email' ||
    normalizedPath === '/auth/action' ||
    normalizedPath === '/__/auth/action'
  ) {
    return (
      <Suspense fallback={<PageSuspenseFallback label="Verifying security request..." />}>
        <FirebaseActionHandlerView onNavigate={navigatePath} />
      </Suspense>
    );
  }

  // 1c. SWAS TASKS Paystack Workplace Activation, Task Funding Callback & Payment Status Pages
  if (
    normalizedPath === '/activate-workplace' ||
    normalizedPath === '/payment/callback' ||
    normalizedPath === '/payment-processing' ||
    normalizedPath === '/payment-success' ||
    normalizedPath === '/payment-failed' ||
    normalizedPath === '/payment-pending'
  ) {
    if (loading) {
      return <PageSuspenseFallback label="Checking workplace activation..." />;
    }
    const view =
      normalizedPath === '/payment-processing' || normalizedPath === '/payment/callback'
        ? 'processing'
        : normalizedPath === '/payment-success'
          ? 'success'
          : normalizedPath === '/payment-failed'
            ? 'failed'
            : normalizedPath === '/payment-pending'
              ? 'pending'
              : 'activate';
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading payment portal..." />}>
        <ActivationPages view={view} search={locationSearch} onNavigate={navigatePath} />
      </Suspense>
    );
  }

  // 2. Unified Login Portal (/login, /forgot-password)
  if (normalizedPath === '/login' || normalizedPath === '/forgot-password') {
    if (loading) {
      return <PageSuspenseFallback label="Verifying account access..." />;
    }
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
        <LoginView
          initialMode={normalizedPath === '/forgot-password' ? 'forgot-password' : 'login'}
          onNavigate={navigatePath}
          onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
        />
      </Suspense>
    );
  }

  // 3. Public Registration (/register, /signup) — strictly Client & Worker
  if (normalizedPath === '/register' || normalizedPath === '/signup') {
    const roleParam = new URLSearchParams(locationSearch).get('role');
    const initialRole = roleParam === 'client' ? 'client' : 'worker';
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading registration..." />}>
        <PublicRegisterView
          initialRole={initialRole}
          onNavigate={navigatePath}
          onRegistered={(redirectTo) => navigatePath(redirectTo)}
        />
      </Suspense>
    );
  }

  // 4. Protected Client Dashboard (/client/*)
  if (locationPath === '/client' || locationPath.startsWith('/client/')) {
    if (loading) {
      return <PageSuspenseFallback label="Loading Client Workspace..." />;
    }
    if (!firebaseUser || !userProfile || !canAccessClientWorkspace) {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
          <LoginView
            fallbackNextPath={`${locationPath}${locationSearch}`}
            onNavigate={navigatePath}
            onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
          />
        </Suspense>
      );
    }
    if (needsWorkplaceActivation) {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading workplace activation..." />}>
          <ActivationPages view="activate" search={locationSearch} onNavigate={navigatePath} />
        </Suspense>
      );
    }
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading Client Workspace..." />}>
        <ClientDashboard
          initialTab={getClientTabFromPath(locationPath)}
          onNavigate={navigatePath}
        />
      </Suspense>
    );
  }

  // 5. Protected Worker Dashboard (/worker/*)
  if (locationPath === '/worker' || locationPath.startsWith('/worker/')) {
    if (loading) {
      return <PageSuspenseFallback label="Loading Worker Workspace..." />;
    }
    if (!firebaseUser || !userProfile || !canAccessWorkerWorkspace) {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
          <LoginView
            fallbackNextPath={`${locationPath}${locationSearch}`}
            onNavigate={navigatePath}
            onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
          />
        </Suspense>
      );
    }
    if (needsWorkplaceActivation) {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading workplace activation..." />}>
          <ActivationPages view="activate" search={locationSearch} onNavigate={navigatePath} />
        </Suspense>
      );
    }
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading Worker Workspace..." />}>
        <WorkerDashboard
          initialTab={getWorkerTabFromPath(locationPath)}
          onNavigate={navigatePath}
        />
      </Suspense>
    );
  }

  // 6. Central Control Centre (/control-centre, /staff/:dept, or admin hash route)
  if (
    locationPath === '/control-centre' ||
    locationPath.startsWith('/control-centre/') ||
    locationPath.startsWith('/staff/') ||
    hasAdminHashRoute()
  ) {
    if (loading) {
      return <PageSuspenseFallback label="Verifying administrator authorization..." />;
    }
    if (!firebaseUser || !adminProfile || (resolvedRole !== 'super_admin' && resolvedRole !== 'staff')) {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
          <LoginView
            fallbackNextPath={`${locationPath}${locationSearch}${window.location.hash || ''}`}
            onNavigate={navigatePath}
            onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
          />
        </Suspense>
      );
    }
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading Control Centre..." />}>
        <ControlCentreWorkspace pathname={locationPath} />
      </Suspense>
    );
  }

  // 6b. Universal Cross-Browser Deep Links (/u/:shortCode, /proposals/:id, /assignments/:id, /documents/:id, /disputes/:id)
  const deepLinkMatch = parseUniversalDeepLinkRoute(locationPath);
  if (deepLinkMatch) {
    return (
      <Suspense fallback={<PageSuspenseFallback label="Resolving Universal Link..." />}>
        <UniversalDeepLinkPage
          mode={deepLinkMatch.mode}
          identifier={deepLinkMatch.identifier}
          onNavigate={navigatePath}
        />
      </Suspense>
    );
  }

  // 7. Public Homepage, About, How It Works, Browse Tasks, Policies & Legal Centre, Contact
  const { route: publicRoute, policySlug, taskId } = parsePublicRoute(locationPath);
  return (
    <PublicHomepage
      route={publicRoute}
      policySlug={policySlug}
      initialTaskId={taskId}
      onNavigate={navigatePath}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <PlatformConfigProvider>
          <SupportConfigProvider>
            <VersionUpdateBanner />
            <NetworkStatusBanner />
            <UnifiedRouter />
          </SupportConfigProvider>
        </PlatformConfigProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
