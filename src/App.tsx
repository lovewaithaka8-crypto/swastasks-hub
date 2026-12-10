import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { NetworkStatusBanner } from './components/common/NetworkStatusBanner';
import type { ClientTab } from './components/marketplace/ClientDashboard';
import type { WorkerTab } from './components/marketplace/WorkerDashboard';
import { PublicHomepage } from './components/public/PublicHomepage';
import type { PublicRouteKey } from './components/public/PublicHeader';
import { AuthProvider, useAuth } from './context/AuthContext';
import { applyRouteSeo } from './lib/seo';
import type { DepartmentId } from './types/admin';

const ControlCentreWorkspace = lazy(() =>
  import('./components/layout/ControlCentreWorkspace').then((m) => ({
    default: m.ControlCentreWorkspace,
  }))
);
const ClientDashboard = lazy(() =>
  import('./components/marketplace/ClientDashboard').then((m) => ({
    default: m.ClientDashboard,
  }))
);
const WorkerDashboard = lazy(() =>
  import('./components/marketplace/WorkerDashboard').then((m) => ({
    default: m.WorkerDashboard,
  }))
);
const LoginView = lazy(() =>
  import('./components/auth/LoginView').then((m) => ({ default: m.LoginView }))
);
const PublicRegisterView = lazy(() =>
  import('./components/auth/PublicRegisterView').then((m) => ({
    default: m.PublicRegisterView,
  }))
);
const InviteRegisterView = lazy(() =>
  import('./components/auth/InviteRegisterView').then((m) => ({
    default: m.InviteRegisterView,
  }))
);
const FirebaseActionHandlerView = lazy(() =>
  import('./components/auth/FirebaseActionHandlerView').then((m) => ({
    default: m.FirebaseActionHandlerView,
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

function extractInviteTokenFromLocation(): string | null {
  const pathMatch = window.location.pathname.match(/^\/join\/([A-Za-z0-9_-]{4,64})\/?$/);
  if (pathMatch && pathMatch[1]) {
    return decodeURIComponent(pathMatch[1]);
  }
  const params = new URLSearchParams(window.location.search);
  const qToken = params.get('invite');
  if (qToken && qToken.trim()) return qToken.trim();
  const hash = window.location.hash;
  if (hash.startsWith('#/invite/')) {
    const raw = hash.slice('#/invite/'.length).trim();
    return raw ? decodeURIComponent(raw) : null;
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
  if (pathname === '/client/jobs') return 'jobs';
  if (pathname === '/client/post-task') return 'post_task';
  if (pathname === '/client/tasks') return 'my_tasks';
  if (pathname === '/client/task-center') return 'task_center';
  if (pathname === '/client/bids') return 'bids';
  if (pathname === '/client/assignments') return 'assignments';
  if (pathname === '/client/deliverables') return 'deliverables';
  if (pathname === '/client/completed') return 'completed';
  if (pathname === '/client/finance') return 'finance_overview';
  if (pathname === '/client/payout-methods') return 'payout_methods';
  if (pathname === '/client/withdraw') return 'withdraw';
  if (pathname === '/client/withdrawals') return 'withdrawal_history';
  if (pathname === '/client/receipts') return 'receipts';
  if (pathname === '/client/payments') return 'payments';
  if (pathname === '/client/audit') return 'audit';
  if (pathname === '/client/messages') return 'messages';
  if (pathname === '/client/notifications') return 'notifications';
  if (pathname === '/client/wallet') return 'wallet';
  if (pathname === '/client/support') return 'support';
  if (pathname === '/client/profile') return 'profile';
  return 'overview';
}

function getWorkerTabFromPath(pathname: string): WorkerTab {
  if (pathname === '/worker/tasks') return 'find_tasks';
  if (pathname === '/worker/saved') return 'saved_tasks';
  if (pathname === '/worker/bids') return 'my_bids';
  if (pathname === '/worker/assignments') return 'assignments';
  if (pathname === '/worker/submissions') return 'submissions';
  if (pathname === '/worker/completed') return 'completed';
  if (pathname === '/worker/wallet') return 'wallet';
  if (pathname === '/worker/messages') return 'messages';
  if (pathname === '/worker/notifications') return 'notifications';
  if (pathname === '/worker/portfolio') return 'portfolio';
  if (pathname === '/worker/support') return 'support';
  return 'overview';
}

function parsePublicRoute(pathname: string): { route: PublicRouteKey; policySlug: string | null } {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/about') return { route: 'about', policySlug: null };
  if (clean === '/how' || clean === '/how-it-works') return { route: 'how', policySlug: null };
  if (clean === '/tasks' || clean === '/categories') return { route: 'tasks', policySlug: null };
  if (clean === '/contact' || clean === '/support') return { route: 'contact', policySlug: null };
  if (clean === '/policies') return { route: 'policies', policySlug: null };
  if (clean.startsWith('/policies/')) {
    return {
      route: 'policies',
      policySlug: decodeURIComponent(clean.slice('/policies/'.length)) || null,
    };
  }
  if (clean === '/terms') return { route: 'policies', policySlug: 'terms-and-conditions' };
  if (clean === '/privacy') return { route: 'policies', policySlug: 'privacy' };
  if (clean === '/refund') return { route: 'policies', policySlug: 'refund' };
  if (clean === '/guidelines') return { route: 'policies', policySlug: 'user-conduct' };
  return { route: 'home', policySlug: null };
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
    setLocationPath(cleanPath);
    setLocationSearch(cleanSearch);
    setInviteToken(extractInviteTokenFromLocation());
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const syncLocation = () => {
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
      pathname: inviteToken ? `/join/${inviteToken}` : locationPath,
    });
  }, [locationPath, inviteToken]);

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

  const isRoleActive = Boolean(
    firebaseUser &&
      ((adminProfile && (resolvedRole === 'super_admin' || resolvedRole === 'staff')) ||
        (userProfile && (resolvedRole === 'client' || resolvedRole === 'worker')))
  );

  useEffect(() => {
    if (loading || !isRoleActive || !activeDashboardForRole) return;
    if (locationPath === '/login' || locationPath === '/register' || locationPath === '/signup') {
      navigatePath(activeDashboardForRole);
    }
  }, [loading, isRoleActive, activeDashboardForRole, locationPath, navigatePath]);

  useEffect(() => {
    if (loading || !isRoleActive || !activeDashboardForRole) return;
    if (locationPath.startsWith('/client') && resolvedRole !== 'client') {
      navigatePath(activeDashboardForRole);
    } else if (locationPath.startsWith('/worker') && resolvedRole !== 'worker') {
      navigatePath(activeDashboardForRole);
    } else if (
      (locationPath.startsWith('/control-centre') || locationPath.startsWith('/staff')) &&
      resolvedRole !== 'super_admin' &&
      resolvedRole !== 'staff'
    ) {
      navigatePath(activeDashboardForRole);
    }
  }, [loading, isRoleActive, activeDashboardForRole, locationPath, resolvedRole, navigatePath]);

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

  // 1b. Firebase Auth Action Handler (/auth/action, /__/auth/action)
  if (locationPath === '/auth/action' || locationPath === '/__/auth/action') {
    return (
      <Suspense fallback={<PageSuspenseFallback label="Verifying security request..." />}>
        <FirebaseActionHandlerView onNavigate={navigatePath} />
      </Suspense>
    );
  }

  // 2. Unified Login Portal (/login, /forgot-password)
  if (locationPath === '/login' || locationPath === '/forgot-password') {
    if (loading) {
      return <PageSuspenseFallback label="Verifying account access..." />;
    }
    return (
      <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
        <LoginView
          initialMode={locationPath === '/forgot-password' ? 'forgot-password' : 'login'}
          onNavigate={navigatePath}
          onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
        />
      </Suspense>
    );
  }

  // 3. Public Registration (/register, /signup) — strictly Client & Worker
  if (locationPath === '/register' || locationPath === '/signup') {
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
    if (!firebaseUser || !userProfile || resolvedRole !== 'client') {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
          <LoginView
            onNavigate={navigatePath}
            onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
          />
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
    if (!firebaseUser || !userProfile || resolvedRole !== 'worker') {
      return (
        <Suspense fallback={<PageSuspenseFallback label="Loading sign in..." />}>
          <LoginView
            onNavigate={navigatePath}
            onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
          />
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

  // 7. Public Homepage, About, How It Works, Browse Tasks, Policies & Legal Centre, Contact
  const { route: publicRoute, policySlug } = parsePublicRoute(locationPath);
  return (
    <PublicHomepage
      route={publicRoute}
      policySlug={policySlug}
      onNavigate={navigatePath}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <NetworkStatusBanner />
        <UnifiedRouter />
      </AuthProvider>
    </ErrorBoundary>
  );
}
