import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  Copy,
  Download,
  Link2,
  Mail,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  Trash2,
  UserCheck,
  UserCog,
  UserX,
  X,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS, ROLE_DEFINITIONS } from '../../config/navigation';
import { buildInvitationAcceptUrl } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import {
  apiFetch,
  exportRecordsToCsv,
  fetchAccountReviewHistory,
  saveAdminAccount,
  submitAccountReviewDecision,
  updateUserStatus,
} from '../../services/firestoreService';
import type {
  AccountReviewDecisionRecord,
  ActivityLog,
  AdminAction,
  AdminRoleId,
  AdminUser,
  DepartmentId,
  EmailTemplateRecord,
  SecurityEvent,
  StaffInvitation,
  UserAccount,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { DepartmentEmailModal, type DepartmentEmailTarget } from './DepartmentEmailModal';

interface UserManagementViewProps {
  subId: string;
  onSelectSub: (subId: string) => void;
  users: UserAccount[];
  adminUsers: AdminUser[];
  activityLogs: ActivityLog[];
  securityEvents: SecurityEvent[];
  invitations?: StaffInvitation[];
  emailTemplates?: EmailTemplateRecord[];
}

const ALL_ACTIONS: AdminAction[] = [
  'view',
  'create',
  'edit',
  'approve',
  'reject',
  'suspend',
  'revoke',
  'export',
  'manage',
];

type UserSortKey = 'fullName' | 'createdAt' | 'status';

function resolveUserCanonicalStatus(u: UserAccount): string {
  const raw = String(u.accountStatus || '').toUpperCase();
  if (raw === 'ACTIVE' || raw === 'APPROVED') return 'APPROVED';
  if (
    raw === 'PENDING_APPROVAL' ||
    raw === 'PENDING_VERIFICATION' ||
    raw === 'PENDING_REVIEW' ||
    raw === 'INFO_REQUESTED' ||
    raw === 'REJECTED' ||
    raw === 'SUSPENDED' ||
    raw === 'RESTRICTED'
  ) {
    return raw;
  }
  if (u.status === 'active') return 'APPROVED';
  if ((u.status as string) === 'restricted') return 'RESTRICTED';
  if (u.status === 'suspended') return 'SUSPENDED';
  if (u.status === 'banned' || (u.status as string) === 'rejected') return 'REJECTED';
  return 'PENDING_REVIEW';
}

export function UserManagementView({
  subId,
  onSelectSub,
  users,
  adminUsers,
  activityLogs,
  securityEvents,
  invitations = [],
  emailTemplates = [],
}: UserManagementViewProps) {
  const { adminProfile, hasAction, hasEmailPermission } = useAuth();
  const canEmail = hasEmailPermission('email.compose');
  const subdepartments =
    EIGHT_DEPARTMENTS.find((d) => d.id === 'user_management')?.subdepartments || [];

  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<UserSortKey>('createdAt');
  const [sortAsc, setSortAsc] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserAccount | null>(null);
  const [reviewHistory, setReviewHistory] = useState<AccountReviewDecisionRecord[]>([]);
  const [loadingReviewHistory, setLoadingReviewHistory] = useState(false);
  const [emailTarget, setEmailTarget] = useState<DepartmentEmailTarget | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel?: string;
    danger: boolean;
    requireReason?: boolean;
    reasonLabel?: string;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);

  // Worker Invitations State
  const [wInvFullName, setWInvFullName] = useState('');
  const [wInvEmail, setWInvEmail] = useState('');
  const [wInvPhone, setWInvPhone] = useState('');
  const [wInvSingleUse, setWInvSingleUse] = useState(true);
  const [wInvExpiryHours, setWInvExpiryHours] = useState(72);
  const [wInvSendEmail, setWInvSendEmail] = useState(true);
  const [wInvShareMessage, setWInvShareMessage] = useState('');
  const [wInvBusy, setWInvBusy] = useState(false);
  const [issuedWorkerInvite, setIssuedWorkerInvite] = useState<{
    invitationId: string;
    shortCode: string;
    inviteUrl: string;
    shareMessage: string;
    deliveryDetail: string;
  } | null>(null);
  const [copiedInviteKey, setCopiedInviteKey] = useState<string | null>(null);

  const workerInvitations = useMemo(
    () =>
      [...invitations]
        .filter((inv) => inv.invitationType === 'worker_account')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [invitations]
  );

  // Admin Authorization Modal (Super Admin Only)
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminRoleId>('USER_MANAGEMENT_ADMIN');
  const [newAdminDepts, setNewAdminDepts] = useState<DepartmentId[]>(['user_management']);
  const [newAdminActions, setNewAdminActions] = useState<AdminAction[]>(['view', 'edit']);
  const [newAdminStatus, setNewAdminStatus] = useState<
    'active' | 'suspended' | 'deactivated' | 'revoked'
  >('active');
  const [editingExistingAdmin, setEditingExistingAdmin] = useState(false);

  const isSuperAdmin = adminProfile?.role === 'SUPER_ADMIN';
  const canManageWorkerInvites = isSuperAdmin || hasAction('manage');

  const copyWorkerInviteText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInviteKey(key);
      window.setTimeout(() => setCopiedInviteKey((p) => (p === key ? null : p)), 2200);
    } catch {
      setActionError('Clipboard unavailable. Copy the invite URL manually.');
    }
  };

  const handleCreateWorkerInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);
    setWInvBusy(true);
    try {
      const res = await apiFetch<{
        invitation: StaffInvitation;
        shortCode: string;
        inviteUrl: string;
        shareMessage: string;
        delivery: { sent: boolean; status: string; detail: string };
      }>('/api/v1/admin/invitations', {
        method: 'POST',
        body: JSON.stringify({
          invitationType: 'worker_account',
          fullName: wInvFullName.trim(),
          email: wInvEmail.trim(),
          phone: wInvPhone.trim(),
          department: 'user_management',
          departmentRole: 'Worker Account',
          permissions: ['view'],
          expiryHours: wInvExpiryHours,
          singleUse: wInvSingleUse,
          requiresPhone: false,
          shareMessage: wInvShareMessage.trim(),
          sendEmail: Boolean(wInvEmail.trim() && wInvSendEmail),
        }),
      });
      setIssuedWorkerInvite({
        invitationId: res.invitation.invitationId,
        shortCode: res.shortCode,
        inviteUrl: res.inviteUrl,
        shareMessage: res.shareMessage,
        deliveryDetail: res.delivery.detail,
      });
      setActionSuccess(`Worker invitation ${res.shortCode} created. ${res.delivery.detail}`);
      setWInvFullName('');
      setWInvEmail('');
      setWInvPhone('');
      setWInvShareMessage('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create worker invitation.');
    } finally {
      setWInvBusy(false);
    }
  };

  const handleResendWorkerInviteEmail = async (inv: StaffInvitation) => {
    setActionError(null);
    setActionSuccess(null);
    setWInvBusy(true);
    try {
      const res = await apiFetch<{ delivery: { detail: string } }>(
        `/api/v1/admin/invitations/${inv.invitationId}/send-email`,
        {
          method: 'POST',
          body: JSON.stringify({ toEmail: inv.email }),
        }
      );
      setActionSuccess(res.delivery.detail);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send invitation email.');
    } finally {
      setWInvBusy(false);
    }
  };

  const handleRegenerateWorkerInvite = async (inv: StaffInvitation) => {
    setActionError(null);
    setActionSuccess(null);
    setWInvBusy(true);
    try {
      const res = await apiFetch<{
        shortCode: string;
        inviteUrl: string;
        invitation: StaffInvitation;
        delivery: { detail: string };
      }>(`/api/v1/admin/invitations/${inv.invitationId}/regenerate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setIssuedWorkerInvite({
        invitationId: res.invitation.invitationId,
        shortCode: res.shortCode,
        inviteUrl: res.inviteUrl,
        shareMessage: res.invitation.shareMessage || res.inviteUrl,
        deliveryDetail: res.delivery.detail,
      });
      setActionSuccess(`Regenerated worker invitation link ${res.shortCode}. ${res.delivery.detail}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to regenerate worker invitation.');
    } finally {
      setWInvBusy(false);
    }
  };

  const handleRevokeWorkerInvite = (inv: StaffInvitation) => {
    setConfirmState({
      open: true,
      title: 'Revoke Worker Invitation',
      description: `Revoke worker invitation ${inv.shortCode || inv.invitationId}? The onboarding link will stop working immediately.`,
      danger: true,
      onConfirm: async () => {
        setActionError(null);
        setActionSuccess(null);
        try {
          await apiFetch(`/api/v1/admin/invitations/${inv.invitationId}/revoke`, {
            method: 'POST',
            body: JSON.stringify({ reason: 'Revoked in User Management' }),
          });
          setActionSuccess(`Revoked worker invitation ${inv.invitationId}.`);
        } catch (err) {
          setActionError(err instanceof Error ? err.message : 'Failed to revoke invitation.');
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const metrics = useMemo(() => {
    const workers = users.filter((u) => u.accountType === 'worker' || u.accountType === 'hybrid').length;
    const pendingVerification = users.filter(
      (u) => u.verificationStatus === 'pending' || u.verificationStatus === 'unverified'
    ).length;
    const pendingApproval = users.filter((u) => {
      const c = resolveUserCanonicalStatus(u);
      return c === 'PENDING_REVIEW' || c === 'INFO_REQUESTED';
    }).length;
    const recoveryRequests = users.filter((u) => u.status === 'recovery_requested').length;
    const suspendedOrBanned = users.filter(
      (u) => u.status === 'suspended' || u.status === 'banned'
    ).length;
    const reportedUsers = users.filter((u) => Number(u.reportCount || 0) > 0).length;
    return {
      total: users.length,
      workers,
      pendingVerification,
      pendingApproval,
      recoveryRequests,
      suspendedOrBanned,
      reportedUsers,
    };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = users.filter((u) => {
      const canonical = resolveUserCanonicalStatus(u);
      if (subId === 'worker_accounts' && u.accountType !== 'worker' && u.accountType !== 'hybrid') {
        return false;
      }
      if (
        subId === 'user_verification' &&
        u.verificationStatus !== 'pending' &&
        u.verificationStatus !== 'unverified'
      ) {
        return false;
      }
      if (
        subId === 'account_approvals' &&
        canonical !== 'PENDING_REVIEW' &&
        canonical !== 'INFO_REQUESTED' &&
        canonical !== 'REJECTED'
      ) {
        return false;
      }
      if (subId === 'suspended_accounts' && u.status !== 'suspended') return false;
      if (subId === 'banned_accounts' && u.status !== 'banned') return false;
      if (subId === 'user_reports' && Number(u.reportCount || 0) <= 0) return false;
      if (subId === 'account_recovery' && u.status !== 'recovery_requested') return false;

      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'fullName') cmp = a.fullName.localeCompare(b.fullName);
      else if (sortKey === 'status') cmp = a.status.localeCompare(b.status);
      else cmp = (a.createdAt || '').localeCompare(b.createdAt || '');
      return sortAsc ? cmp : -cmp;
    });
  }, [users, subId, search, sortKey, sortAsc]);

  const userLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...activityLogs]
      .filter((l) => l.category === 'user' || l.category === 'worker' || l.category === 'account_change')
      .filter((l) => {
        if (!q) return true;
        return (
          l.action.toLowerCase().includes(q) ||
          l.affectedRecord.toLowerCase().includes(q) ||
          (l.actorEmail || l.actorId).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [activityLogs, search]);

  const usersPagination = usePaginatedList(filteredUsers, 15);
  const logsPagination = usePaginatedList(userLogs, 15);
  const securityPagination = usePaginatedList(securityEvents, 15);

  const userActivityHistory = useMemo(() => {
    if (!selectedUser) return [];
    return activityLogs
      .filter(
        (l) =>
          l.actorId === selectedUser.uid ||
          l.affectedRecord.includes(selectedUser.uid)
      )
      .slice(0, 12);
  }, [activityLogs, selectedUser]);

  useEffect(() => {
    if (!selectedUser) {
      setReviewHistory([]);
      return;
    }
    let active = true;
    setLoadingReviewHistory(true);
    fetchAccountReviewHistory(selectedUser.uid)
      .then((res) => {
        if (active) setReviewHistory(res.decisions || []);
      })
      .catch(() => {
        if (active) setReviewHistory([]);
      })
      .finally(() => {
        if (active) setLoadingReviewHistory(false);
      });
    return () => {
      active = false;
    };
  }, [selectedUser?.uid]);

  const toggleSort = (key: UserSortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === 'fullName');
    }
  };

  const triggerUserMutation = (
    user: UserAccount,
    updates: Parameters<typeof updateUserStatus>[2],
    actionLabel: string,
    title: string,
    description: string,
    danger = false,
    requireReason = false,
    reasonLabel = 'Administrative reason'
  ) => {
    if (!adminProfile) return;
    setConfirmState({
      open: true,
      title,
      description,
      danger,
      requireReason,
      reasonLabel,
      onConfirm: async (reason: string) => {
        setActionError(null);
        setActionSuccess(null);
        try {
          await updateUserStatus(
            adminProfile,
            user.uid,
            { ...updates, ...(reason ? { reason } : {}) },
            actionLabel
          );
          setActionSuccess(`Action ${actionLabel} applied to ${user.fullName}.`);
          setConfirmState(null);
          if (selectedUser?.uid === user.uid) {
            setSelectedUser({ ...user, ...updates });
          }
        } catch (err) {
          setActionError(err instanceof Error ? err.message : 'Update failed');
          setConfirmState(null);
        }
      },
    });
  };

  const triggerAccountReviewAction = (
    user: UserAccount,
    action: 'approve' | 'reject' | 'request_info' | 'suspend' | 'reactivate'
  ) => {
    if (!adminProfile) return;
    const configMap: Record<
      typeof action,
      {
        title: string;
        description: string;
        confirmLabel: string;
        danger: boolean;
        requireReason: boolean;
        reasonLabel: string;
      }
    > = {
      approve: {
        title: 'Approve Account Application',
        description: `Approve ${user.fullName} (${user.email}) for ${user.requestedAccountType || user.accountType} workspace access and send approval email notification?`,
        confirmLabel: 'Approve Account',
        danger: false,
        requireReason: false,
        reasonLabel: 'Optional approval note',
      },
      reject: {
        title: 'Reject Account Application',
        description: `Reject ${user.fullName} (${user.email}). Enter a clear rejection reason so the applicant and audit log record why access was denied.`,
        confirmLabel: 'Reject Application',
        danger: true,
        requireReason: true,
        reasonLabel: 'Mandatory Rejection Reason',
      },
      request_info: {
        title: 'Request Additional Information',
        description: `Move ${user.fullName} (${user.email}) to INFO_REQUESTED and notify them what details or credentials are needed before approval.`,
        confirmLabel: 'Send Information Request',
        danger: false,
        requireReason: true,
        reasonLabel: 'Information Requested from Applicant',
      },
      suspend: {
        title: 'Suspend Account Access',
        description: `Suspend ${user.fullName} (${user.email}). They will immediately lose workspace access until reactivated.`,
        confirmLabel: 'Suspend Account',
        danger: true,
        requireReason: true,
        reasonLabel: 'Mandatory Suspension Reason',
      },
      reactivate: {
        title: 'Reactivate Account',
        description: `Restore active approved standing for ${user.fullName} (${user.email})?`,
        confirmLabel: 'Reactivate Account',
        danger: false,
        requireReason: false,
        reasonLabel: 'Reactivation note',
      },
    };
    const cfg = configMap[action];
    setConfirmState({
      open: true,
      title: cfg.title,
      description: cfg.description,
      confirmLabel: cfg.confirmLabel,
      danger: cfg.danger,
      requireReason: cfg.requireReason,
      reasonLabel: cfg.reasonLabel,
      onConfirm: async (reason: string) => {
        setActionError(null);
        setActionSuccess(null);
        try {
          const outcome = await submitAccountReviewDecision(user.uid, action, reason);
          setActionSuccess(
            `Account ${user.fullName} updated (${outcome.previousStatus} → ${outcome.canonicalStatus}).`
          );
          setConfirmState(null);
          if (selectedUser?.uid === user.uid && outcome.user) {
            setSelectedUser(outcome.user);
            const hist = await fetchAccountReviewHistory(user.uid).catch(() => ({ decisions: [] }));
            setReviewHistory(hist.decisions || []);
          }
        } catch (err) {
          setActionError(err instanceof Error ? err.message : 'Account review action failed.');
          setConfirmState(null);
        }
      },
    });
  };

  const handleOpenNewAdminModal = () => {
    const def = ROLE_DEFINITIONS.USER_MANAGEMENT_ADMIN;
    setEditingExistingAdmin(false);
    setNewAdminUid('');
    setNewAdminEmail('');
    setNewAdminName('');
    setNewAdminRole('USER_MANAGEMENT_ADMIN');
    setNewAdminDepts(def.departments);
    setNewAdminActions(def.actions);
    setNewAdminStatus('active');
    setAdminModalOpen(true);
  };

  const handleEditAdmin = (adm: AdminUser) => {
    setEditingExistingAdmin(true);
    setNewAdminUid(adm.uid);
    setNewAdminEmail(adm.email);
    setNewAdminName(adm.displayName);
    setNewAdminRole(adm.role);
    setNewAdminDepts(adm.departments);
    setNewAdminActions(adm.actions);
    setNewAdminStatus(
      adm.status === 'pending_verification' || adm.status === 'rejected'
        ? 'suspended'
        : adm.status
    );
    setAdminModalOpen(true);
  };

  const handleSaveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminProfile || !isSuperAdmin) return;
    setActionError(null);
    setActionSuccess(null);
    try {
      await saveAdminAccount(adminProfile, {
        uid: newAdminUid.trim(),
        email: newAdminEmail.trim(),
        displayName: newAdminName.trim(),
        role: newAdminRole,
        status: newAdminStatus,
        departments: newAdminDepts,
        actions: newAdminActions,
        isNew: !editingExistingAdmin,
      });
      setActionSuccess(
        editingExistingAdmin
          ? `Updated administrator permissions for ${newAdminEmail}.`
          : `Authorized new administrator ${newAdminEmail}.`
      );
      setAdminModalOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save administrator account.');
    }
  };

  const handleRolePresetChange = (roleId: AdminRoleId) => {
    setNewAdminRole(roleId);
    const preset = ROLE_DEFINITIONS[roleId];
    if (preset) {
      setNewAdminDepts(preset.departments);
      setNewAdminActions(preset.actions);
    }
  };

  const handleExportUsersCsv = () => {
    exportRecordsToCsv(
      `swas-users-${subId}-${new Date().toISOString().slice(0, 10)}.csv`,
      ['UID', 'Full Name', 'Email', 'Phone', 'Account Type', 'Verification', 'Status', 'Reports', 'Created At'],
      filteredUsers.map((u) => [
        u.uid,
        u.fullName,
        u.email,
        u.phone || '',
        u.accountType,
        u.verificationStatus,
        u.status,
        u.reportCount || 0,
        u.createdAt,
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">
            User Management
          </h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Manage platform workers, user verification, account standing, security, and admin RBAC.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManageWorkerInvites ? (
            <button
              type="button"
              onClick={() => onSelectSub('worker_invitations')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-button text-[#1265C8] bg-[#E9F2FF] hover:bg-blue-100 rounded-md whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              Invite Worker
            </button>
          ) : null}
          {hasAction('export') ? (
            <button
              type="button"
              onClick={handleExportUsersCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          ) : null}
          {isSuperAdmin ? (
            <button
              type="button"
              onClick={handleOpenNewAdminModal}
              className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Authorize Administrator
            </button>
          ) : null}
        </div>
      </div>

      {/* Subdepartment Selector Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {subdepartments.map((sub) => (
          <button
            key={sub.id}
            type="button"
            onClick={() => onSelectSub(sub.id)}
            className={`px-3 py-1.5 typo-nav rounded-md whitespace-nowrap transition-colors shrink-0 ${
              subId === sub.id
                ? 'bg-[#1265C8] text-white'
                : 'bg-white border border-slate-200 text-[#172B46] hover:bg-[#E9F2FF]'
            }`}
          >
            {sub.label}
          </button>
        ))}
      </div>

      {actionError ? (
        <div className="p-3 rounded-md bg-red-50 border border-red-200 typo-meta text-[#D34552]">
          {actionError}
        </div>
      ) : null}
      {actionSuccess ? (
        <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 typo-meta text-[#15966B]">
          {actionSuccess}
        </div>
      ) : null}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Total Users</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">
            {metrics.total}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Workers</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">
            {metrics.workers}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Pending Verification</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#E6A23C]">
            {metrics.pendingVerification}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Suspended / Banned</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#D34552]">
            {metrics.suspendedOrBanned}
          </p>
        </div>
      </div>

      {subId === 'dashboard' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="typo-card-heading text-[#172B46]">
                User Operations Queues & Quick Actions
              </h2>
              <p className="typo-meta text-[#75869D]">
                Live queue counts from Cloud Firestore <span className="font-mono">users</span>.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'user_verification',
                  label: 'Verification Queue',
                  count: metrics.pendingVerification,
                  icon: UserCheck,
                },
                {
                  id: 'account_approvals',
                  label: 'Pending Approvals',
                  count: metrics.pendingApproval,
                  icon: UserCog,
                },
                {
                  id: 'account_recovery',
                  label: 'Recovery Requests',
                  count: metrics.recoveryRequests,
                  icon: Shield,
                },
                {
                  id: 'user_reports',
                  label: 'Reported Accounts',
                  count: metrics.reportedUsers,
                  icon: UserX,
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onSelectSub(card.id)}
                    className="p-4 rounded-md border border-slate-200 hover:border-[#1265C8] hover:bg-[#E9F2FF]/40 text-left flex items-center justify-between transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <Icon className="w-4 h-4 text-[#1265C8]" />
                      <div>
                        <p className="typo-body font-medium text-[#172B46]">{card.label}</p>
                        <p className="typo-meta text-[#75869D]">Review records</p>
                      </div>
                    </div>
                    <span className="tabular-nums text-lg font-semibold text-[#172B46]">
                      {card.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="typo-card-heading text-[#172B46]">
                Recent User Audits
              </h2>
              <button
                type="button"
                onClick={() => onSelectSub('activity_history')}
                className="typo-meta font-medium text-[#1265C8] hover:underline"
              >
                View All
              </button>
            </div>
            {userLogs.length === 0 ? (
              <p className="typo-meta text-[#75869D]">
                No user management audit logs recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {userLogs.slice(0, 6).map((l) => (
                  <div key={l.eventId} className="py-2.5 typo-meta">
                    <p className="font-medium text-[#172B46]">{l.action}</p>
                    <p className="text-[#75869D] font-mono truncate">{l.affectedRecord}</p>
                    <p className="typo-small tabular-nums text-[#75869D] mt-0.5">
                      {new Date(l.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subId === 'user_roles_permissions' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="typo-card-heading text-[#172B46]">
                Authorized Administrators & Department Permissions
              </h2>
              <p className="typo-meta text-[#75869D]">
                Backend-enforced RBAC accounts stored in Firestore <span className="font-mono">admin_users</span>.
              </p>
            </div>
          </div>
          {adminUsers.length === 0 ? (
            <EmptyState
              title="No Secondary Administrators Visible"
              description="Super Administrators and Staff Managers can inspect and assign department permissions here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Administrator</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Departments</th>
                    <th className="px-4 py-3 font-medium">Actions</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Manage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {adminUsers.map((adm) => (
                    <tr key={adm.uid} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#172B46]">{adm.displayName}</p>
                        <p className="typo-meta text-[#75869D]">{adm.email}</p>
                      </td>
                      <td className="px-4 py-3 typo-meta font-medium text-[#102B50]">
                        {ROLE_DEFINITIONS[adm.role]?.label || adm.role}
                      </td>
                      <td className="px-4 py-3 typo-meta text-[#75869D]">
                        {adm.departments.join(', ')}
                      </td>
                      <td className="px-4 py-3 typo-meta text-[#75869D]">
                        {adm.actions.join(', ')}
                      </td>
                      <td className="px-4 py-3">
                        <StatusText status={adm.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isSuperAdmin ? (
                          <button
                            type="button"
                            onClick={() => handleEditAdmin(adm)}
                            className="typo-meta font-medium text-[#1265C8] hover:underline"
                          >
                            Edit Permissions
                          </button>
                        ) : (
                          <span className="typo-meta text-[#75869D]">Super Admin Only</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : subId === 'login_security' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="typo-card-heading text-[#172B46]">
              Login & Security Events
            </h2>
            <p className="typo-meta text-[#75869D]">
              Suspicious authentication attempts and security alerts from <span className="font-mono">security_events</span>.
            </p>
          </div>
          {securityEvents.length === 0 ? (
            <EmptyState
              title="No Security Anomalies Recorded"
              description="Failed login attempts, account lockouts, and suspicious access alerts will appear here automatically."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Event Type</th>
                      <th className="px-4 py-3 font-medium">Account</th>
                      <th className="px-4 py-3 font-medium">Detail</th>
                      <th className="px-4 py-3 font-medium">Severity</th>
                      <th className="px-4 py-3 font-medium text-right">Recorded</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {securityPagination.pagedItems.map((ev) => (
                      <tr key={ev.eventId} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-medium text-[#172B46]">{ev.eventType}</td>
                        <td className="px-4 py-3 typo-meta text-[#75869D]">{ev.actorEmail || 'N/A'}</td>
                        <td className="px-4 py-3 typo-meta text-[#75869D]">{ev.detail}</td>
                        <td className="px-4 py-3">
                          <StatusText status={ev.severity} />
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums typo-meta text-[#75869D]">
                          {new Date(ev.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <TablePagination
                page={securityPagination.page}
                pageSize={securityPagination.pageSize}
                totalItems={securityPagination.totalItems}
                totalPages={securityPagination.totalPages}
                onPageChange={securityPagination.setPage}
                onPageSizeChange={securityPagination.setPageSize}
              />
            </>
          )}
        </div>
      ) : subId === 'activity_history' ? (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter user management activity history by actor, action, or UID..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>
          {userLogs.length === 0 ? (
            <EmptyState
              title="No User Activity History Recorded"
              description="All user account verifications, status changes, and role updates are recorded immutably."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Action</th>
                      <th className="px-4 py-3 font-medium">Actor</th>
                      <th className="px-4 py-3 font-medium">Target Record</th>
                      <th className="px-4 py-3 font-medium">Result</th>
                      <th className="px-4 py-3 font-medium text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {logsPagination.pagedItems.map((l) => (
                      <tr key={l.eventId} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-medium text-[#172B46]">{l.action}</td>
                        <td className="px-4 py-3 typo-meta text-[#75869D]">{l.actorEmail || l.actorId}</td>
                        <td className="px-4 py-3 font-mono typo-meta text-[#75869D]">{l.affectedRecord}</td>
                        <td className="px-4 py-3">
                          <StatusText status={l.result} />
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums typo-meta text-[#75869D]">
                          {new Date(l.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <TablePagination
                page={logsPagination.page}
                pageSize={logsPagination.pageSize}
                totalItems={logsPagination.totalItems}
                totalPages={logsPagination.totalPages}
                onPageChange={logsPagination.setPage}
                onPageSizeChange={logsPagination.setPageSize}
              />
            </div>
          )}
        </div>
      ) : subId === 'worker_invitations' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[#1265C8]" />
                <span>Invite New Worker Account</span>
              </h2>
              <p className="mt-1 typo-meta text-[#75869D]">
                Generate an invitation link (<span className="font-mono">/invitation/accept?token=...</span>) that provisions a verified Worker Account &amp; KES wallet upon email verification (no staff or admin permissions granted).
              </p>
            </div>

            {canManageWorkerInvites ? (
              <form onSubmit={handleCreateWorkerInvitation} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Worker Full Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={wInvFullName}
                    onChange={(e) => setWInvFullName(e.target.value)}
                    placeholder="e.g. Brian Ochieng"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Worker Email (Leave blank for open shareable link)
                  </label>
                  <input
                    type="email"
                    value={wInvEmail}
                    onChange={(e) => setWInvEmail(e.target.value)}
                    placeholder="worker@example.com"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Phone Number (Optional)
                  </label>
                  <input
                    type="tel"
                    value={wInvPhone}
                    onChange={(e) => setWInvPhone(e.target.value)}
                    placeholder="+254712345678"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Link Expiry (Hours)
                  </label>
                  <select
                    value={wInvExpiryHours}
                    onChange={(e) => setWInvExpiryHours(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:border-[#1265C8]"
                  >
                    <option value={24}>24 Hours</option>
                    <option value={72}>72 Hours (3 Days)</option>
                    <option value={168}>168 Hours (7 Days)</option>
                    <option value={720}>720 Hours (30 Days)</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Custom Invitation Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={wInvShareMessage}
                    onChange={(e) => setWInvShareMessage(e.target.value)}
                    placeholder="Optional note shown in the invitation email or message..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-4 pt-1">
                  <div className="flex flex-wrap items-center gap-5 text-xs text-[#42556F]">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={wInvSingleUse}
                        onChange={(e) => setWInvSingleUse(e.target.checked)}
                        className="rounded border-slate-300 text-[#1265C8]"
                      />
                      <span>Single-use secure link</span>
                    </label>
                    {wInvEmail.trim() ? (
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wInvSendEmail}
                          onChange={(e) => setWInvSendEmail(e.target.checked)}
                          className="rounded border-slate-300 text-[#1265C8]"
                        />
                        <span>Send email immediately via official Gmail</span>
                      </label>
                    ) : null}
                  </div>
                  <button
                    type="submit"
                    disabled={wInvBusy}
                    className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{wInvBusy ? 'Generating...' : 'Generate Worker Invitation'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <p className="typo-meta text-[#75869D]">
                You have read-only access to worker invitations. Creating or revoking invitations requires User Management <span className="font-mono">manage</span> permission.
              </p>
            )}

            {issuedWorkerInvite ? (
              <div className="mt-4 p-4 rounded-md bg-[#F3F6FA] border border-blue-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#102B50]">
                    Issued Worker Link ({issuedWorkerInvite.shortCode})
                  </p>
                  <button
                    type="button"
                    onClick={() => setIssuedWorkerInvite(null)}
                    className="text-xs text-[#75869D] hover:text-[#172B46]"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="text-xs font-mono text-[#1265C8] break-all bg-white p-2 rounded border border-slate-200">
                  {issuedWorkerInvite.inviteUrl}
                </p>
                <p className="text-xs text-[#5b6d85]">{issuedWorkerInvite.deliveryDetail}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copyWorkerInviteText(issuedWorkerInvite.inviteUrl, 'issued_worker_url')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded hover:bg-slate-50"
                  >
                    {copiedInviteKey === 'issued_worker_url' ? (
                      <Check className="w-3.5 h-3.5 text-[#15966B]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedInviteKey === 'issued_worker_url' ? 'Copied Link' : 'Copy Invite Link'}</span>
                  </button>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(issuedWorkerInvite.shareMessage)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#15966B] text-white rounded hover:opacity-90"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Share on WhatsApp</span>
                  </a>
                </div>
              </div>
            ) : null}
          </div>

          {workerInvitations.length === 0 ? (
            <EmptyState
              title="No Worker Invitations Yet"
              description="Generate a worker onboarding invitation link above to invite skilled contributors."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Worker / Target</th>
                      <th className="px-4 py-3 font-medium">Code &amp; Type</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Email Delivery</th>
                      <th className="px-4 py-3 font-medium">Expires</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {workerInvitations.map((inv) => {
                      const invUrl = inv.shortCode
                        ? buildInvitationAcceptUrl(inv.shortCode, window.location.origin)
                        : '';
                      const expired =
                        (inv.status === 'pending' || inv.status === 'opened') &&
                        new Date(inv.expiresAt).getTime() < Date.now();
                      const displayStatus = expired ? 'expired' : inv.status;
                      return (
                        <tr key={inv.invitationId} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <p className="font-medium text-[#172B46]">
                              {inv.fullName || 'Open Worker Link'}
                            </p>
                            <p className="typo-meta text-[#75869D]">
                              {inv.email || 'Any verified email'}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <span className="font-mono text-xs text-[#172B46]">
                              {inv.shortCode || inv.invitationId}
                            </span>
                            <p className="typo-meta text-[#75869D]">
                              {inv.singleUse !== false ? 'Single-use' : 'Reusable'}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={displayStatus} />
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={inv.emailDeliveryStatus || 'not_sent'} />
                          </td>
                          <td className="px-4 py-3 typo-meta tabular-nums text-[#75869D]">
                            {new Date(inv.expiresAt).toLocaleDateString()}
                          </td>
                          <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                            {invUrl && displayStatus !== 'revoked' && displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                onClick={() => void copyWorkerInviteText(invUrl, inv.invitationId)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                <Copy className="w-3 h-3" />
                                <span>{copiedInviteKey === inv.invitationId ? 'Copied' : 'Copy'}</span>
                              </button>
                            ) : null}
                            {canManageWorkerInvites &&
                            inv.email &&
                            displayStatus !== 'revoked' &&
                            displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={wInvBusy}
                                onClick={() => void handleResendWorkerInviteEmail(inv)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline disabled:opacity-50"
                              >
                                <Mail className="w-3 h-3" />
                                <span>Email</span>
                              </button>
                            ) : null}
                            {canManageWorkerInvites && displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={wInvBusy}
                                onClick={() => void handleRegenerateWorkerInvite(inv)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#42556F] hover:underline disabled:opacity-50"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Regenerate</span>
                              </button>
                            ) : null}
                            {canManageWorkerInvites &&
                            displayStatus !== 'revoked' &&
                            displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={wInvBusy}
                                onClick={() => handleRevokeWorkerInvite(inv)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#D34552] hover:underline disabled:opacity-50"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Revoke</span>
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* User Directory Table */
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search users by name, email, or UID..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>

          {filteredUsers.length === 0 ? (
            <EmptyState
              title="No Matching User Records"
              description="No accounts in Cloud Firestore match this subdepartment filter yet. Records created on the connected SWAS TASKS public website appear here in real time."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">
                        <button
                          type="button"
                          onClick={() => toggleSort('fullName')}
                          className="inline-flex items-center gap-1 hover:text-[#172B46]"
                        >
                          <span>User</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Verification</th>
                      <th className="px-4 py-3 font-medium">
                        <button
                          type="button"
                          onClick={() => toggleSort('status')}
                          className="inline-flex items-center gap-1 hover:text-[#172B46]"
                        >
                          <span>Status</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 font-medium">
                        <button
                          type="button"
                          onClick={() => toggleSort('createdAt')}
                          className="inline-flex items-center gap-1 hover:text-[#172B46]"
                        >
                          <span>Registered</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {usersPagination.pagedItems.map((u) => {
                      const canonical = resolveUserCanonicalStatus(u);
                      const isPendingReview =
                        canonical === 'PENDING_REVIEW' || canonical === 'INFO_REQUESTED';
                      return (
                        <tr key={u.uid} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedUser(u)}
                              className="text-left group"
                            >
                              <p className="font-medium text-[#172B46] group-hover:text-[#1265C8]">
                                {u.fullName}
                              </p>
                              <p className="typo-meta text-[#75869D]">{u.email}</p>
                            </button>
                          </td>
                          <td className="px-4 py-3 capitalize text-[#172B46]">
                            {u.requestedAccountType || u.accountType}
                          </td>
                          <td className="px-4 py-3">
                            <div className="space-y-0.5">
                              <StatusText status={u.verificationStatus} />
                              <div className="typo-small text-[#75869D]">
                                {u.emailVerified === true
                                  ? 'Email Verified'
                                  : u.emailVerified === false
                                  ? 'Email Pending'
                                  : ''}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={canonical.toLowerCase()} />
                          </td>
                          <td className="px-4 py-3 tabular-nums typo-meta text-[#75869D]">
                            {new Date(u.registrationDate || u.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                            {hasAction('approve') && (isPendingReview || canonical === 'REJECTED') ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'approve')}
                                className="text-xs font-semibold text-[#15966B] hover:underline"
                              >
                                Approve
                              </button>
                            ) : null}

                            {(hasAction('approve') || hasAction('update')) && isPendingReview ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'request_info')}
                                className="text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                Request Info
                              </button>
                            ) : null}

                            {hasAction('reject') && isPendingReview ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'reject')}
                                className="text-xs font-medium text-[#D34552] hover:underline"
                              >
                                Reject
                              </button>
                            ) : null}

                            {hasAction('approve') && !isPendingReview && u.verificationStatus !== 'verified' ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'approve')}
                                className="text-xs font-medium text-[#15966B] hover:underline"
                              >
                                Verify
                              </button>
                            ) : null}

                            {hasAction('suspend') && canonical === 'APPROVED' ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'suspend')}
                                className="text-xs font-medium text-[#E6A23C] hover:underline"
                              >
                                Suspend
                              </button>
                            ) : null}

                            {hasAction('update') &&
                            (canonical === 'SUSPENDED' || u.status === 'recovery_requested') ? (
                              <button
                                type="button"
                                onClick={() => triggerAccountReviewAction(u, 'reactivate')}
                                className="text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                Reactivate
                              </button>
                            ) : null}

                            {hasAction('suspend') && u.status !== 'banned' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  triggerUserMutation(
                                    u,
                                    { status: 'banned' },
                                    'BAN_USER_ACCOUNT',
                                    'Ban User Account',
                                    `Permanently ban ${u.fullName} (${u.email}) under platform policy?`,
                                    true,
                                    true,
                                    'Mandatory Policy Violation Reason'
                                  )
                                }
                                className="text-xs font-medium text-[#D34552] hover:underline"
                              >
                                Ban
                              </button>
                            ) : null}

                            {canEmail && u.email ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setEmailTarget({
                                    name: u.fullName,
                                    email: u.email,
                                    uid: u.uid,
                                    recipientType: u.accountType === 'worker' ? 'worker' : 'user',
                                    sourceRecord: `users/${u.uid}`,
                                    vars: {
                                      client_name: u.fullName,
                                      first_name: u.fullName.split(' ')[0] || u.fullName,
                                      email: u.email,
                                      account_id: u.uid,
                                      account_status: canonical,
                                    },
                                  })
                                }
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                <Mail className="w-3 h-3" />
                                Email
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <TablePagination
                page={usersPagination.page}
                pageSize={usersPagination.pageSize}
                totalItems={usersPagination.totalItems}
                totalPages={usersPagination.totalPages}
                onPageChange={usersPagination.setPage}
                onPageSizeChange={usersPagination.setPageSize}
              />
            </div>
          )}
        </div>
      )}

      {/* User Profile Detail Drawer */}
      {selectedUser ? (
        <div className="fixed inset-0 z-40 bg-slate-900/40 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 border-l border-slate-200">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h3 className="typo-section-heading text-[#172B46]">
                  {selectedUser.fullName}
                </h3>
                <p className="typo-meta font-mono text-[#75869D]">{selectedUser.uid}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                className="p-1 text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <dl className="mt-4 space-y-3 typo-body">
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Email</dt>
                <dd className="font-medium text-[#172B46]">{selectedUser.email}</dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Phone</dt>
                <dd className="tabular-nums typo-meta text-[#172B46]">{selectedUser.phone || 'Not provided'}</dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Account Type</dt>
                <dd className="capitalize text-[#172B46]">{selectedUser.accountType}</dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Review Status</dt>
                <dd>
                  <StatusText status={resolveUserCanonicalStatus(selectedUser).toLowerCase()} />
                </dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Email Verification</dt>
                <dd className="typo-meta text-[#172B46]">
                  {selectedUser.emailVerified ? 'Verified' : 'Pending / Unconfirmed'}
                </dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Verification</dt>
                <dd>
                  <StatusText status={selectedUser.verificationStatus} />
                </dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <dt className="text-[#75869D]">Registered</dt>
                <dd className="tabular-nums typo-meta text-[#172B46]">
                  {new Date(selectedUser.registrationDate || selectedUser.createdAt).toLocaleString()}
                </dd>
              </div>
            </dl>

            {selectedUser.infoRequestMessage ? (
              <div className="mt-4 p-3 rounded-md bg-[#E9F2FF] border border-[#1265C8]/25 text-xs text-[#102B50]">
                <p className="font-semibold mb-0.5">Requested Additional Information</p>
                <p>{selectedUser.infoRequestMessage}</p>
              </div>
            ) : null}
            {selectedUser.infoResponseMessage ? (
              <div className="mt-3 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-[#0c6949]">
                <p className="font-semibold mb-0.5">Applicant Clarification Submitted</p>
                <p>{selectedUser.infoResponseMessage}</p>
              </div>
            ) : null}
            {selectedUser.reviewReason || selectedUser.rejectionReason ? (
              <div className="mt-3 p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-[#172B46]">
                <p className="font-semibold mb-0.5">Latest Decision Reason</p>
                <p>{selectedUser.reviewReason || selectedUser.rejectionReason}</p>
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              {hasAction('approve') &&
              ['PENDING_REVIEW', 'INFO_REQUESTED', 'REJECTED'].includes(
                resolveUserCanonicalStatus(selectedUser)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerAccountReviewAction(selectedUser, 'approve')}
                  className="px-3 py-1.5 typo-button text-white bg-[#15966B] hover:bg-[#117a57] rounded-md"
                >
                  Approve Account
                </button>
              ) : null}
              {(hasAction('approve') || hasAction('update')) &&
              ['PENDING_REVIEW', 'INFO_REQUESTED'].includes(
                resolveUserCanonicalStatus(selectedUser)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerAccountReviewAction(selectedUser, 'request_info')}
                  className="px-3 py-1.5 typo-button text-[#1265C8] bg-[#E9F2FF] hover:bg-blue-100 rounded-md"
                >
                  Request Info
                </button>
              ) : null}
              {hasAction('reject') &&
              ['PENDING_REVIEW', 'INFO_REQUESTED'].includes(
                resolveUserCanonicalStatus(selectedUser)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerAccountReviewAction(selectedUser, 'reject')}
                  className="px-3 py-1.5 typo-button text-white bg-[#D34552] hover:bg-[#b53743] rounded-md"
                >
                  Reject
                </button>
              ) : null}
              {hasAction('suspend') && resolveUserCanonicalStatus(selectedUser) === 'APPROVED' ? (
                <button
                  type="button"
                  onClick={() => triggerAccountReviewAction(selectedUser, 'suspend')}
                  className="px-3 py-1.5 typo-button text-white bg-[#E6A23C] hover:bg-[#c88a2e] rounded-md"
                >
                  Suspend
                </button>
              ) : null}
              {hasAction('update') && resolveUserCanonicalStatus(selectedUser) === 'SUSPENDED' ? (
                <button
                  type="button"
                  onClick={() => triggerAccountReviewAction(selectedUser, 'reactivate')}
                  className="px-3 py-1.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                >
                  Reactivate
                </button>
              ) : null}
            </div>

            {canEmail && selectedUser.email ? (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() =>
                    setEmailTarget({
                      name: selectedUser.fullName,
                      email: selectedUser.email,
                      uid: selectedUser.uid,
                      recipientType: selectedUser.accountType === 'worker' ? 'worker' : 'user',
                      sourceRecord: `users/${selectedUser.uid}`,
                      vars: {
                        client_name: selectedUser.fullName,
                        first_name: selectedUser.fullName.split(' ')[0] || selectedUser.fullName,
                        email: selectedUser.email,
                        account_id: selectedUser.uid,
                        account_status: selectedUser.status,
                      },
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                >
                  <Mail className="w-4 h-4" />
                  Email {selectedUser.fullName}
                </button>
              </div>
            ) : null}

            <div className="mt-6">
              <h4 className="typo-card-heading text-[#75869D] mb-2">
                Account Review Decision Timeline
              </h4>
              {loadingReviewHistory ? (
                <p className="typo-meta text-[#75869D]">Loading decision timeline...</p>
              ) : reviewHistory.length === 0 ? (
                <p className="typo-meta text-[#75869D]">No formal review decisions recorded yet.</p>
              ) : (
                <div className="space-y-2">
                  {reviewHistory.map((dec) => (
                    <div key={dec.decisionId} className="p-2.5 rounded border border-slate-200 typo-meta">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#172B46] uppercase">
                          {dec.decision.replace(/_/g, ' ')}
                        </span>
                        <span className="text-[#75869D] font-mono text-[11px]">
                          {dec.previousStatus} → {dec.newStatus}
                        </span>
                      </div>
                      {dec.reason || dec.messageToUser ? (
                        <p className="text-[#42556f] mt-1">{dec.reason || dec.messageToUser}</p>
                      ) : null}
                      <p className="text-[#75869D] tabular-nums mt-1 text-[11px]">
                        {dec.actorEmail || dec.actorUid} ({dec.actorType}) ·{' '}
                        {new Date(dec.createdAt).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-6">
              <h4 className="typo-card-heading text-[#75869D] mb-2">
                Recent Audit History
              </h4>
              {userActivityHistory.length === 0 ? (
                <p className="typo-meta text-[#75869D]">No audit events linked to this user.</p>
              ) : (
                <div className="space-y-2">
                  {userActivityHistory.map((log) => (
                    <div key={log.eventId} className="p-2.5 rounded border border-slate-200 typo-meta">
                      <p className="font-medium text-[#172B46]">{log.action}</p>
                      <p className="text-[#75869D] tabular-nums mt-0.5">
                        {new Date(log.createdAt).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Authorize / Edit Admin Modal (Super Admin Only) */}
      {adminModalOpen ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveAdmin}
            className="bg-white border border-slate-200 rounded-lg max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#1265C8]" />
                <h3 className="typo-section-heading text-[#172B46]">
                  {editingExistingAdmin ? 'Update Administrator Permissions' : 'Authorize Administrator'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Firebase User UID
                </label>
                <input
                  type="text"
                  required
                  disabled={editingExistingAdmin}
                  value={newAdminUid}
                  onChange={(e) => setNewAdminUid(e.target.value)}
                  placeholder="Firebase Auth UID"
                  className="w-full px-3 py-2 typo-input font-mono border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={newAdminEmail}
                  onChange={(e) => setNewAdminEmail(e.target.value)}
                  placeholder="staff@swastasks.com"
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={newAdminName}
                  onChange={(e) => setNewAdminName(e.target.value)}
                  placeholder="Administrator Name"
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Account Status
                </label>
                <select
                  value={newAdminStatus}
                  onChange={(e) =>
                    setNewAdminStatus(
                      e.target.value as 'active' | 'suspended' | 'deactivated' | 'revoked'
                    )
                  }
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  <option value="deactivated">Deactivated</option>
                  <option value="revoked">Revoked</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Role Preset</label>
              <select
                value={newAdminRole}
                onChange={(e) => handleRolePresetChange(e.target.value as AdminRoleId)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                {Object.values(ROLE_DEFINITIONS).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-2">
                Authorized Departments
              </label>
              <div className="grid grid-cols-2 gap-2">
                {EIGHT_DEPARTMENTS.map((d) => {
                  const checked = newAdminDepts.includes(d.id);
                  return (
                    <label key={d.id} className="flex items-center gap-2 typo-meta text-[#172B46]">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setNewAdminDepts((prev) =>
                            e.target.checked
                              ? [...prev, d.id]
                              : prev.filter((item) => item !== d.id)
                          );
                        }}
                      />
                      <span>{d.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-2">
                Permitted Operations
              </label>
              <div className="flex flex-wrap gap-3">
                {ALL_ACTIONS.map((act) => {
                  const checked = newAdminActions.includes(act);
                  return (
                    <label key={act} className="flex items-center gap-1.5 typo-meta text-[#172B46]">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setNewAdminActions((prev) =>
                            e.target.checked
                              ? [...prev, act]
                              : prev.filter((item) => item !== act)
                          );
                        }}
                      />
                      <span className="capitalize">{act}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
              >
                <UserCheck className="w-4 h-4" />
                Save Authorization
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {confirmState ? (
        <ConfirmModal
          open={confirmState.open}
          title={confirmState.title}
          description={confirmState.description}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger}
          requireReason={confirmState.requireReason}
          reasonLabel={confirmState.reasonLabel}
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
        />
      ) : null}

      <DepartmentEmailModal
        open={Boolean(emailTarget)}
        onClose={() => setEmailTarget(null)}
        department="user_management"
        initialRecipient={emailTarget}
        templates={emailTemplates}
      />
    </div>
  );
}
