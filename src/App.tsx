import React, { useCallback, useEffect, useState } from 'react';
import { InviteRegisterView } from './components/auth/InviteRegisterView';
import { LoginView } from './components/auth/LoginView';
import { PublicRegisterView } from './components/auth/PublicRegisterView';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ActivityLogsView } from './components/departments/ActivityLogsView';
import { ApiManagementView } from './components/departments/ApiManagementView';
import { BidsAssignmentsView } from './components/departments/BidsAssignmentsView';
import { ClientManagementView } from './components/departments/ClientManagementView';
import {
  DepartmentWorkplacePanels,
  type WorkplaceTab,
} from './components/departments/DepartmentWorkplacePanels';
import { EmailCentreView } from './components/departments/EmailCentreView';
import { FinanceControlView } from './components/departments/FinanceControlView';
import { GoogleDriveView } from './components/departments/GoogleDriveView';
import { MainDashboard } from './components/departments/MainDashboard';
import { PlatformSettingsView } from './components/departments/PlatformSettingsView';
import { StaffManagementView } from './components/departments/StaffManagementView';
import { SupportAnnouncementsView } from './components/departments/SupportAnnouncementsView';
import { SystemHealthView } from './components/departments/SystemHealthView';
import { TaskMonitoringView } from './components/departments/TaskMonitoringView';
import { UserManagementView } from './components/departments/UserManagementView';
import { AdminShell } from './components/layout/AdminShell';
import { GlobalSearchModal } from './components/layout/GlobalSearchModal';
import { ClientDashboard, type ClientTab } from './components/marketplace/ClientDashboard';
import { WorkerDashboard, type WorkerTab } from './components/marketplace/WorkerDashboard';
import { PublicHomepage } from './components/public/PublicHomepage';
import type { PublicRouteKey } from './components/public/PublicHeader';
import {
  EIGHT_DEPARTMENTS,
  EMAIL_CENTRE_SUBDEPARTMENTS,
  STAFF_MANAGEMENT_SUBDEPARTMENTS,
} from './config/navigation';
import { AuthProvider, useAuth } from './context/AuthContext';
import {
  processDueScheduledEmailsNow,
  subscribeCollection,
  subscribeDepartmentEmailCollection,
  subscribeDepartmentInvitations,
  subscribeDepartmentMessages,
  subscribeOwnLoginHistory,
} from './services/firestoreService';
import type {
  ActivityLog,
  AdminNotification,
  AdminUser,
  Announcement,
  ApiKeyRecord,
  ApiLogRecord,
  AssignmentRecord,
  BidRecord,
  ClientAccount,
  ConnectedApp,
  DepartmentId,
  DepartmentMessage,
  DisputeRecord,
  EightDepartmentId,
  EmailCampaignRecord,
  EmailDraftRecord,
  EmailLogRecord,
  EmailTemplateRecord,
  JobFundingRecord,
  PlatformSetting,
  SecurityEvent,
  StaffInvitation,
  StaffLoginHistory,
  StaffVerificationAudit,
  SupportTicket,
  TaskCategory,
  TaskRecord,
  TransactionRecord,
  UserAccount,
  WalletRecord,
  WebhookConfig,
  WithdrawalRequest,
  WorkSubmission,
} from './types/admin';

const LAST_ROUTE_STORAGE_KEY = 'swas_admin_last_route';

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

function parseHashRoute(pathname?: string): { dept: DepartmentId; subId: string } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [deptPart, subPart] = raw.split('/');
  if (deptPart && VALID_ADMIN_DEPTS.includes(deptPart as DepartmentId)) {
    const dept = deptPart as DepartmentId;
    if (dept === 'staff_management') {
      const subId =
        subPart && STAFF_MANAGEMENT_SUBDEPARTMENTS.some((s) => s.id === subPart)
          ? subPart
          : STAFF_MANAGEMENT_SUBDEPARTMENTS[0].id;
      return { dept, subId };
    }
    if (dept === 'email_centre') {
      const subId =
        subPart && EMAIL_CENTRE_SUBDEPARTMENTS.some((s) => s.id === subPart)
          ? subPart
          : EMAIL_CENTRE_SUBDEPARTMENTS[0].id;
      return { dept, subId };
    }
    const deptCfg = EIGHT_DEPARTMENTS.find((d) => d.id === dept);
    const subId =
      subPart && deptCfg?.subdepartments.some((s) => s.id === subPart)
        ? subPart
        : deptCfg?.subdepartments[0]?.id || '';
    return { dept, subId };
  }

  if (pathname && pathname.startsWith('/staff/')) {
    const seg = pathname.slice('/staff/'.length).split('/')[0];
    if (seg && VALID_ADMIN_DEPTS.includes(seg as DepartmentId)) {
      const dept = seg as DepartmentId;
      const deptCfg = EIGHT_DEPARTMENTS.find((d) => d.id === dept);
      return { dept, subId: deptCfg?.subdepartments[0]?.id || '' };
    }
  }
  return { dept: 'overview', subId: '' };
}

function ControlCentreWorkspace({ pathname }: { pathname: string }) {
  const {
    firebaseUser,
    adminProfile,
    isSuperAdmin,
    canManageStaff,
    primaryDepartment,
    hasAction,
    hasDepartment,
    hasEmailPermission,
    hasJobPermission,
  } = useAuth();

  const [route, setRoute] = useState<{ dept: DepartmentId; subId: string }>(() => {
    if (window.location.hash) {
      return parseHashRoute(pathname);
    }
    if (pathname.startsWith('/staff/')) {
      return parseHashRoute(pathname);
    }
    try {
      const saved = localStorage.getItem(LAST_ROUTE_STORAGE_KEY);
      if (saved) {
        return JSON.parse(saved) as { dept: DepartmentId; subId: string };
      }
    } catch {
      // ignore storage errors
    }
    return { dept: 'overview', subId: '' };
  });

  const [workplaceTab, setWorkplaceTab] = useState<WorkplaceTab>('operations');
  const [searchOpen, setSearchOpen] = useState(false);

  // Real-time Firestore State
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitation[]>([]);
  const [verificationAudits, setVerificationAudits] = useState<StaffVerificationAudit[]>([]);
  const [loginHistory, setLoginHistory] = useState<StaffLoginHistory[]>([]);
  const [departmentMessages, setDepartmentMessages] = useState<DepartmentMessage[]>([]);
  const [clients, setClients] = useState<ClientAccount[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [categories, setCategories] = useState<TaskCategory[]>([]);
  const [bids, setBids] = useState<BidRecord[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRecord[]>([]);
  const [workSubmissions, setWorkSubmissions] = useState<WorkSubmission[]>([]);
  const [disputes, setDisputes] = useState<DisputeRecord[]>([]);
  const [wallets, setWallets] = useState<WalletRecord[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [jobFundingRecords, setJobFundingRecords] = useState<JobFundingRecord[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [connectedApps, setConnectedApps] = useState<ConnectedApp[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookConfig[]>([]);
  const [apiLogs, setApiLogs] = useState<ApiLogRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [settingsDocs, setSettingsDocs] = useState<PlatformSetting[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailLogRecord[]>([]);
  const [emailTemplates, setEmailTemplates] = useState<EmailTemplateRecord[]>([]);
  const [emailDrafts, setEmailDrafts] = useState<EmailDraftRecord[]>([]);
  const [emailCampaigns, setEmailCampaigns] = useState<EmailCampaignRecord[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [apiStatus, setApiStatus] = useState<{
    status: string;
    latencyMs: number;
    firestoreReachable: boolean;
  } | null>(null);

  const resolveAllowedDept = useCallback(
    (requested: DepartmentId): DepartmentId => {
      if (requested === 'staff_management') {
        return canManageStaff ? 'staff_management' : primaryDepartment || 'overview';
      }
      if (hasDepartment(requested)) return requested;
      if (!isSuperAdmin && primaryDepartment) return primaryDepartment;
      return 'overview';
    },
    [canManageStaff, hasDepartment, isSuperAdmin, primaryDepartment]
  );

  const navigate = useCallback(
    (dept: DepartmentId, subId?: string) => {
      if (dept === 'staff_management') {
        if (!canManageStaff) return;
        const resolvedSub = subId || STAFF_MANAGEMENT_SUBDEPARTMENTS[0].id;
        const next = { dept: 'staff_management' as DepartmentId, subId: resolvedSub };
        setRoute(next);
        setWorkplaceTab('operations');
        const hash = `#/staff_management/${resolvedSub}`;
        if (window.location.hash !== hash) {
          window.history.pushState(next, '', hash);
        }
        return;
      }

      if (dept === 'email_centre') {
        if (!hasDepartment('email_centre')) return;
        const resolvedSub = subId || EMAIL_CENTRE_SUBDEPARTMENTS[0].id;
        const next = { dept: 'email_centre' as DepartmentId, subId: resolvedSub };
        setRoute(next);
        setWorkplaceTab('operations');
        const hash = `#/email_centre/${resolvedSub}`;
        if (window.location.hash !== hash) {
          window.history.pushState(next, '', hash);
        }
        return;
      }

      if (!hasDepartment(dept)) {
        return;
      }
      const deptCfg = EIGHT_DEPARTMENTS.find((d) => d.id === dept);
      const resolvedSub = subId || deptCfg?.subdepartments[0]?.id || '';
      const next = { dept, subId: resolvedSub };
      setRoute(next);
      setWorkplaceTab('operations');
      const hash = resolvedSub ? `#/${dept}/${resolvedSub}` : `#/${dept}`;
      if (window.location.hash !== hash) {
        window.history.pushState(next, '', hash);
      }
      try {
        localStorage.setItem(LAST_ROUTE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
    },
    [canManageStaff, hasDepartment]
  );

  // Immediately lock department staff to their assigned workplace (or authorized Email Centre)
  useEffect(() => {
    if (!adminProfile) return;
    if (!isSuperAdmin && primaryDepartment) {
      const canAccessEmail = route.dept === 'email_centre' && hasDepartment('email_centre');
      if (route.dept !== primaryDepartment && !canAccessEmail) {
        const defaultSub =
          EIGHT_DEPARTMENTS.find((d) => d.id === primaryDepartment)?.subdepartments[0]?.id || '';
        const locked = { dept: primaryDepartment as DepartmentId, subId: defaultSub };
        setRoute(locked);
        setWorkplaceTab('operations');
        window.history.replaceState(locked, '', `#/${primaryDepartment}/${defaultSub}`);
      }
    }
  }, [adminProfile, isSuperAdmin, primaryDepartment, route.dept, hasDepartment]);

  // Sync browser back/forward navigation with strict department guard
  useEffect(() => {
    const onPopOrHash = () => {
      const parsed = parseHashRoute(window.location.pathname);
      const targetDept = resolveAllowedDept(parsed.dept);
      if (targetDept === parsed.dept) {
        setRoute(parsed);
      } else {
        const fallbackCfg = EIGHT_DEPARTMENTS.find((d) => d.id === targetDept);
        const fallbackSub = fallbackCfg?.subdepartments[0]?.id || '';
        setRoute({ dept: targetDept, subId: fallbackSub });
        window.history.replaceState(
          null,
          '',
          fallbackSub ? `#/${targetDept}/${fallbackSub}` : `#/${targetDept}`
        );
      }
    };
    window.addEventListener('hashchange', onPopOrHash);
    window.addEventListener('popstate', onPopOrHash);
    return () => {
      window.removeEventListener('hashchange', onPopOrHash);
      window.removeEventListener('popstate', onPopOrHash);
    };
  }, [resolveAllowedDept]);

  // Global Search keyboard shortcut (Cmd/Ctrl + K)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/platform/status');
      const data = (await res.json()) as {
        status: string;
        latencyMs: number;
        firebase: { firestoreReachable: boolean };
      };
      setApiStatus({
        status: data.status,
        latencyMs: data.latencyMs,
        firestoreReachable: data.firebase.firestoreReachable,
      });
    } catch {
      setApiStatus({ status: 'degraded', latencyMs: 0, firestoreReachable: false });
    }
  }, []);

  // Attach Firestore real-time listeners strictly after authentication + RBAC verification
  useEffect(() => {
    if (!firebaseUser || !adminProfile) return;

    void refreshStatus();
    const unsubs: (() => void)[] = [];
    const safeSub = <T,>(
      cond: boolean,
      col: string,
      setter: React.Dispatch<React.SetStateAction<T[]>>
    ) => {
      if (!cond) return;
      unsubs.push(
        subscribeCollection<T>(col, setter, (err) => {
          console.warn(`Listener warning on ${col}:`, err.message);
        })
      );
    };

    const isSuper = isSuperAdmin;
    safeSub(
      isSuper ||
        hasDepartment('user_management') ||
        hasDepartment('bids_assignments') ||
        hasDepartment('finance_control'),
      'users',
      setUsers
    );
    safeSub(isSuper || canManageStaff, 'admin_users', setAdminUsers);
    safeSub(isSuper || canManageStaff, 'staff_verification_audits', setVerificationAudits);
    if (isSuper || canManageStaff || (primaryDepartment && hasAction('manage'))) {
      unsubs.push(
        subscribeDepartmentInvitations<StaffInvitation>(
          primaryDepartment,
          isSuper || canManageStaff,
          setInvitations,
          (err) => console.warn('Listener warning on staff_invitations:', err.message)
        )
      );
    }
    if (isSuper || canManageStaff) {
      safeSub(true, 'staff_login_history', setLoginHistory);
    } else {
      unsubs.push(
        subscribeOwnLoginHistory<StaffLoginHistory>(
          firebaseUser.uid,
          setLoginHistory,
          (err) => console.warn('Listener warning on staff_login_history:', err.message)
        )
      );
    }
    safeSub(
      isSuper ||
        hasDepartment('client_management') ||
        hasDepartment('task_monitoring') ||
        hasDepartment('bids_assignments') ||
        hasDepartment('finance_control'),
      'clients',
      setClients
    );
    safeSub(
      isSuper ||
        hasDepartment('task_monitoring') ||
        hasDepartment('bids_assignments') ||
        hasDepartment('client_management') ||
        hasDepartment('finance_control') ||
        hasJobPermission('job.create') ||
        hasJobPermission('job.edit') ||
        hasJobPermission('job.fund') ||
        hasJobPermission('job.allocate') ||
        hasJobPermission('job.pay'),
      'tasks',
      setTasks
    );
    safeSub(true, 'task_categories', setCategories);
    safeSub(isSuper || hasDepartment('bids_assignments') || hasDepartment('task_monitoring'), 'bids', setBids);
    safeSub(
      isSuper ||
        hasDepartment('bids_assignments') ||
        hasDepartment('finance_control') ||
        hasDepartment('task_monitoring') ||
        hasJobPermission('job.allocate') ||
        hasJobPermission('job.supervise') ||
        hasJobPermission('job.approve') ||
        hasJobPermission('job.pay') ||
        hasJobPermission('job.fund'),
      'assignments',
      setAssignments
    );
    safeSub(
      isSuper ||
        hasDepartment('bids_assignments') ||
        hasDepartment('finance_control') ||
        hasJobPermission('job.supervise') ||
        hasJobPermission('job.approve'),
      'work_submissions',
      setWorkSubmissions
    );
    safeSub(isSuper || hasDepartment('bids_assignments') || hasDepartment('finance_control'), 'disputes', setDisputes);
    safeSub(
      isSuper || hasDepartment('finance_control') || hasJobPermission('job.fund') || hasJobPermission('job.pay'),
      'wallets',
      setWallets
    );
    safeSub(
      isSuper || hasDepartment('finance_control') || hasJobPermission('job.fund') || hasJobPermission('job.pay'),
      'transactions',
      setTransactions
    );
    safeSub(
      isSuper ||
        hasDepartment('finance_control') ||
        hasDepartment('task_monitoring') ||
        hasDepartment('bids_assignments') ||
        hasJobPermission('job.fund') ||
        hasJobPermission('job.pay'),
      'job_funding_records',
      setJobFundingRecords
    );
    safeSub(isSuper || hasDepartment('finance_control'), 'withdrawals', setWithdrawals);
    safeSub(isSuper || hasDepartment('api_management'), 'api_keys', setApiKeys);
    safeSub(isSuper || hasDepartment('api_management'), 'connected_apps', setConnectedApps);
    safeSub(isSuper || hasDepartment('api_management'), 'webhooks', setWebhooks);
    safeSub(isSuper || hasDepartment('api_management') || hasDepartment('activity_logs'), 'api_logs', setApiLogs);
    safeSub(true, 'activity_logs', setActivityLogs);
    safeSub(true, 'security_events', setSecurityEvents);
    safeSub(isSuper || hasDepartment('platform_settings'), 'platform_settings', setSettingsDocs);
    const canViewEmail = isSuper || hasEmailPermission('email.view');
    const canGlobalEmailRead =
      isSuper || hasDepartment('platform_settings') || hasDepartment('activity_logs');
    if (canGlobalEmailRead) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailLogRecord>('email_logs', 'all', null, setEmailLogs, (err) =>
          console.warn('Listener warning on email_logs:', err.message)
        )
      );
    } else if (canViewEmail && primaryDepartment) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailLogRecord>(
          'email_logs',
          'dept',
          primaryDepartment,
          setEmailLogs,
          (err) => console.warn('Listener warning on email_logs:', err.message)
        )
      );
    }

    if (isSuper || hasDepartment('platform_settings')) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailTemplateRecord>(
          'email_templates',
          'all',
          null,
          setEmailTemplates,
          (err) => console.warn('Listener warning on email_templates:', err.message)
        ),
        subscribeDepartmentEmailCollection<EmailCampaignRecord>(
          'email_campaigns',
          'all',
          null,
          setEmailCampaigns,
          (err) => console.warn('Listener warning on email_campaigns:', err.message)
        )
      );
    } else if (canViewEmail && primaryDepartment) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailTemplateRecord>(
          'email_templates',
          'templates_dept',
          primaryDepartment,
          setEmailTemplates,
          (err) => console.warn('Listener warning on email_templates:', err.message)
        ),
        subscribeDepartmentEmailCollection<EmailCampaignRecord>(
          'email_campaigns',
          'dept',
          primaryDepartment,
          setEmailCampaigns,
          (err) => console.warn('Listener warning on email_campaigns:', err.message)
        )
      );
    }

    if (isSuper) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailDraftRecord>(
          'email_drafts',
          'all',
          null,
          setEmailDrafts,
          (err) => console.warn('Listener warning on email_drafts:', err.message)
        )
      );
    } else if (canViewEmail || hasEmailPermission('email.compose')) {
      unsubs.push(
        subscribeDepartmentEmailCollection<EmailDraftRecord>(
          'email_drafts',
          'owner',
          firebaseUser.uid,
          setEmailDrafts,
          (err) => console.warn('Listener warning on email_drafts:', err.message)
        )
      );
    }
    safeSub(true, 'announcements', setAnnouncements);
    safeSub(isSuper || hasDepartment('client_management') || hasDepartment('user_management'), 'support_tickets', setTickets);
    safeSub(true, 'notifications', setNotifications);

    if (isSuper || primaryDepartment) {
      unsubs.push(
        subscribeDepartmentMessages<DepartmentMessage>(
          primaryDepartment,
          isSuper,
          setDepartmentMessages,
          (err) => {
            console.warn('Listener warning on department_messages:', err.message);
          }
        )
      );
    }

    let schedulerTimer: number | undefined;
    if (
      hasEmailPermission('email.schedule') ||
      hasEmailPermission('email.send') ||
      hasEmailPermission('email.retry_failed')
    ) {
      schedulerTimer = window.setInterval(() => {
        void processDueScheduledEmailsNow().catch(() => undefined);
      }, 30_000);
    }

    return () => {
      if (schedulerTimer) window.clearInterval(schedulerTimer);
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [firebaseUser, adminProfile, isSuperAdmin, canManageStaff, primaryDepartment, hasAction, hasDepartment, hasEmailPermission, hasJobPermission, refreshStatus]);

  if (!firebaseUser || !adminProfile) {
    return null;
  }

  const activeDept = resolveAllowedDept(route.dept);
  const pendingVerificationCount = adminUsers.filter(
    (u) => u.status === 'pending_verification'
  ).length;

  const renderEightDepartmentWorkplace = (dept: EightDepartmentId, inner: React.ReactNode) => (
    <DepartmentWorkplacePanels
      department={dept}
      subId={route.subId || 'dashboard'}
      activeTab={workplaceTab}
      onSelectTab={setWorkplaceTab}
      onNavigateSub={(subId) => navigate(dept, subId)}
      users={users}
      clients={clients}
      tasks={tasks}
      assignments={assignments}
      transactions={transactions}
      withdrawals={withdrawals}
      connectedApps={connectedApps}
      securityEvents={securityEvents}
      tickets={tickets}
      activityLogs={activityLogs}
      loginHistory={loginHistory}
      notifications={notifications}
      departmentMessages={departmentMessages}
      settingsDocs={settingsDocs}
      emailLogs={emailLogs}
      emailTemplates={emailTemplates}
      emailDrafts={emailDrafts}
      emailCampaigns={emailCampaigns}
      invitations={invitations}
    >
      {inner}
    </DepartmentWorkplacePanels>
  );

  return (
    <AdminShell
      activeDept={activeDept}
      activeSubId={route.subId}
      workplaceTab={workplaceTab}
      onSelectWorkplaceTab={setWorkplaceTab}
      onNavigate={navigate}
      onOpenSearch={() => setSearchOpen(true)}
      notifications={notifications}
      pendingVerificationCount={pendingVerificationCount}
    >
      {activeDept === 'overview' && isSuperAdmin ? (
        <MainDashboard
          users={users}
          clients={clients}
          tasks={tasks}
          bids={bids}
          assignments={assignments}
          transactions={transactions}
          withdrawals={withdrawals}
          activityLogs={activityLogs}
          securityEvents={securityEvents}
          apiStatus={apiStatus}
          onRefresh={refreshStatus}
          onNavigate={navigate}
        />
      ) : null}

      {activeDept === 'staff_management' && canManageStaff ? (
        <StaffManagementView
          subId={route.subId || 'all_staff'}
          onSelectSub={(s) => navigate('staff_management', s)}
          adminUsers={adminUsers}
          invitations={invitations}
          loginHistory={loginHistory}
          activityLogs={activityLogs}
          verificationAudits={verificationAudits}
        />
      ) : null}

      {activeDept === 'email_centre' && hasDepartment('email_centre') ? (
        <EmailCentreView
          subId={route.subId || 'dashboard'}
          onSelectSub={(s) => navigate('email_centre', s)}
          adminProfile={adminProfile}
          settingsDocs={settingsDocs}
          emailLogs={emailLogs}
          emailTemplates={emailTemplates}
          emailDrafts={emailDrafts}
          emailCampaigns={emailCampaigns}
        />
      ) : null}

      {activeDept === 'google_drive' && hasDepartment('google_drive') ? (
        <GoogleDriveView settingsDocs={settingsDocs} />
      ) : null}

      {activeDept === 'user_management'
        ? renderEightDepartmentWorkplace(
            'user_management',
            <UserManagementView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('user_management', s)}
              users={users}
              adminUsers={adminUsers}
              activityLogs={activityLogs}
              securityEvents={securityEvents}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'client_management'
        ? renderEightDepartmentWorkplace(
            'client_management',
            <ClientManagementView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('client_management', s)}
              clients={clients}
              tasks={tasks}
              tickets={tickets}
              activityLogs={activityLogs}
              invitations={invitations}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'task_monitoring'
        ? renderEightDepartmentWorkplace(
            'task_monitoring',
            <TaskMonitoringView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('task_monitoring', s)}
              tasks={tasks}
              categories={categories}
              activityLogs={activityLogs}
              clients={clients}
              users={users}
              assignments={assignments}
              jobFundingRecords={jobFundingRecords}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'bids_assignments'
        ? renderEightDepartmentWorkplace(
            'bids_assignments',
            <BidsAssignmentsView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('bids_assignments', s)}
              bids={bids}
              assignments={assignments}
              workSubmissions={workSubmissions}
              disputes={disputes}
              tasks={tasks}
              jobFundingRecords={jobFundingRecords}
              wallets={wallets}
              transactions={transactions}
              users={users}
              clients={clients}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'finance_control'
        ? renderEightDepartmentWorkplace(
            'finance_control',
            <FinanceControlView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('finance_control', s)}
              wallets={wallets}
              transactions={transactions}
              withdrawals={withdrawals}
              tasks={tasks}
              assignments={assignments}
              jobFundingRecords={jobFundingRecords}
              clients={clients}
              activityLogs={activityLogs}
              users={users}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'api_management'
        ? renderEightDepartmentWorkplace(
            'api_management',
            <ApiManagementView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('api_management', s)}
              apiKeys={apiKeys}
              connectedApps={connectedApps}
              webhooks={webhooks}
              apiLogs={apiLogs}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'activity_logs'
        ? renderEightDepartmentWorkplace(
            'activity_logs',
            <ActivityLogsView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('activity_logs', s)}
              activityLogs={activityLogs}
              securityEvents={securityEvents}
              emailTemplates={emailTemplates}
            />
          )
        : null}

      {activeDept === 'platform_settings'
        ? renderEightDepartmentWorkplace(
            'platform_settings',
            <PlatformSettingsView
              subId={route.subId || 'dashboard'}
              onSelectSub={(s) => navigate('platform_settings', s)}
              settingsDocs={settingsDocs}
              activityLogs={activityLogs}
              emailLogs={emailLogs}
              onOpenEmailCentre={() => navigate('email_centre', 'dashboard')}
            />
          )
        : null}

      {activeDept === 'system_health' && isSuperAdmin ? <SystemHealthView /> : null}

      {activeDept === 'support_announcements' && isSuperAdmin ? (
        <SupportAnnouncementsView announcements={announcements} tickets={tickets} />
      ) : null}

      <GlobalSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onNavigate={navigate}
        users={users}
        clients={clients}
        tasks={tasks}
        assignments={assignments}
      />
    </AdminShell>
  );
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

  // Automatic redirects when visiting /login, /register, or /signup while already active
  useEffect(() => {
    if (loading || !isRoleActive || !activeDashboardForRole) return;
    if (locationPath === '/login' || locationPath === '/register' || locationPath === '/signup') {
      navigatePath(activeDashboardForRole);
    }
  }, [loading, isRoleActive, activeDashboardForRole, locationPath, navigatePath]);

  // Guard /client/* and /worker/* and /control-centre* against cross-role URL entry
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
    );
  }

  // 2. Unified Login Portal (/login, /forgot-password)
  if (locationPath === '/login' || locationPath === '/forgot-password') {
    if (loading) {
      return (
        <div className="min-h-screen bg-[#f3f6fa] flex items-center justify-center">
          <div className="text-center space-y-2">
            <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[#5b6d85]">Verifying account access...</p>
          </div>
        </div>
      );
    }
    return (
      <LoginView
        initialMode={locationPath === '/forgot-password' ? 'forgot-password' : 'login'}
        onNavigate={navigatePath}
        onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
      />
    );
  }

  // 3. Public Registration (/register, /signup) — strictly Client & Worker
  if (locationPath === '/register' || locationPath === '/signup') {
    const roleParam = new URLSearchParams(locationSearch).get('role');
    const initialRole = roleParam === 'client' ? 'client' : 'worker';
    return (
      <PublicRegisterView
        initialRole={initialRole}
        onNavigate={navigatePath}
        onRegistered={(redirectTo) => navigatePath(redirectTo)}
      />
    );
  }

  // 4. Protected Client Dashboard (/client/*)
  if (locationPath === '/client' || locationPath.startsWith('/client/')) {
    if (loading) {
      return (
        <div className="min-h-screen bg-[#f3f6fa] flex items-center justify-center">
          <div className="text-center space-y-2">
            <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[#5b6d85]">Loading Client Workspace...</p>
          </div>
        </div>
      );
    }
    if (!firebaseUser || !userProfile || resolvedRole !== 'client') {
      return (
        <LoginView
          onNavigate={navigatePath}
          onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
        />
      );
    }
    return (
      <ClientDashboard
        initialTab={getClientTabFromPath(locationPath)}
        onNavigate={navigatePath}
      />
    );
  }

  // 5. Protected Worker Dashboard (/worker/*)
  if (locationPath === '/worker' || locationPath.startsWith('/worker/')) {
    if (loading) {
      return (
        <div className="min-h-screen bg-[#f3f6fa] flex items-center justify-center">
          <div className="text-center space-y-2">
            <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[#5b6d85]">Loading Worker Workspace...</p>
          </div>
        </div>
      );
    }
    if (!firebaseUser || !userProfile || resolvedRole !== 'worker') {
      return (
        <LoginView
          onNavigate={navigatePath}
          onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
        />
      );
    }
    return (
      <WorkerDashboard
        initialTab={getWorkerTabFromPath(locationPath)}
        onNavigate={navigatePath}
      />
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
      return (
        <div className="min-h-screen bg-[#f3f6fa] flex items-center justify-center">
          <div className="text-center space-y-2">
            <div className="w-8 h-8 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-sm text-[#5b6d85]">Verifying administrator authorization...</p>
          </div>
        </div>
      );
    }
    if (!firebaseUser || !adminProfile || (resolvedRole !== 'super_admin' && resolvedRole !== 'staff')) {
      return (
        <LoginView
          onNavigate={navigatePath}
          onAuthResolved={(redirectTo) => navigatePath(redirectTo)}
        />
      );
    }
    return <ControlCentreWorkspace pathname={locationPath} />;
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
        <UnifiedRouter />
      </AuthProvider>
    </ErrorBoundary>
  );
}
