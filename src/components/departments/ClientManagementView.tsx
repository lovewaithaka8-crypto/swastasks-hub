import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileBarChart2,
  Gift,
  Link2,
  Mail,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { buildInvitationAcceptUrl } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import {
  actOnAdminReferral,
  apiFetch,
  exportRecordsToCsv,
  fetchAccountReviewHistory,
  fetchAdminReferrals,
  submitAccountReviewDecision,
  updateAdminReferralSettings,
  updateClientRecord,
  updateSupportTicketStatus,
  type AdminReferralsResponse,
} from '../../services/firestoreService';
import type {
  AccountReviewDecisionRecord,
  ActivityLog,
  ClientAccount,
  EmailTemplateRecord,
  StaffInvitation,
  SupportTicket,
  TaskRecord,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';
import { ClientVerificationControls } from './ClientVerificationControls';
import { DepartmentEmailModal, type DepartmentEmailTarget } from './DepartmentEmailModal';

function resolveClientCanonicalStatus(c: ClientAccount): string {
  const raw = String(c.accountStatus || '').toUpperCase();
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
  if (c.status === 'active') return 'APPROVED';
  if (c.status === 'restricted') return 'RESTRICTED';
  if (c.status === 'suspended') return 'SUSPENDED';
  return 'PENDING_REVIEW';
}

interface ClientManagementViewProps {
  subId: string;
  onSelectSub: (subId: string) => void;
  clients: ClientAccount[];
  tasks: TaskRecord[];
  tickets: SupportTicket[];
  activityLogs: ActivityLog[];
  invitations?: StaffInvitation[];
  emailTemplates?: EmailTemplateRecord[];
}

export function ClientManagementView({
  subId,
  onSelectSub,
  clients,
  tasks,
  tickets,
  activityLogs,
  invitations = [],
  emailTemplates = [],
}: ClientManagementViewProps) {
  const { adminProfile, hasAction, hasEmailPermission } = useAuth();
  const canEmail = hasEmailPermission('email.compose');
  const subdepartments =
    EIGHT_DEPARTMENTS.find((d) => d.id === 'client_management')?.subdepartments || [];

  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState<
    | 'all'
    | 'new'
    | 'verified'
    | 'unverified'
    | 'pending_approval'
    | 'active'
    | 'restricted'
    | 'suspended'
  >('all');
  const [selectedClient, setSelectedClient] = useState<ClientAccount | null>(null);
  const [reviewHistory, setReviewHistory] = useState<AccountReviewDecisionRecord[]>([]);
  const [loadingReviewHistory, setLoadingReviewHistory] = useState(false);
  const [emailTarget, setEmailTarget] = useState<DepartmentEmailTarget | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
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

  // Client Invitations state
  const [invFullName, setInvFullName] = useState('');
  const [invEmail, setInvEmail] = useState('');
  const [invPhone, setInvPhone] = useState('');
  const [invSingleUse, setInvSingleUse] = useState(true);
  const [invExpiryHours, setInvExpiryHours] = useState(72);
  const [invSendEmail, setInvSendEmail] = useState(true);
  const [invShareMessage, setInvShareMessage] = useState('');
  const [invBusy, setInvBusy] = useState(false);
  const [issuedClientInvite, setIssuedClientInvite] = useState<{
    invitationId: string;
    shortCode: string;
    inviteUrl: string;
    shareMessage: string;
    deliveryDetail: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Client Referrals state
  const [referralsData, setReferralsData] = useState<AdminReferralsResponse | null>(null);
  const [referralsLoading, setReferralsLoading] = useState(false);
  const [refSearch, setRefSearch] = useState('');
  const [refEnabledDraft, setRefEnabledDraft] = useState(true);
  const [refRewardUsdDraft, setRefRewardUsdDraft] = useState('5');
  const [refFxRateDraft, setRefFxRateDraft] = useState('');
  const [refSavingSettings, setRefSavingSettings] = useState(false);
  const [refBusyId, setRefBusyId] = useState<string | null>(null);

  const loadReferralsAdmin = async () => {
    setReferralsLoading(true);
    try {
      const data = await fetchAdminReferrals();
      setReferralsData(data);
      setRefEnabledDraft(data.settings.referralProgramEnabled !== false);
      setRefRewardUsdDraft(String(data.settings.referralRewardUsd ?? 5));
      setRefFxRateDraft(
        data.settings.usdToKesRate && data.settings.usdToKesRate > 0
          ? String(data.settings.usdToKesRate)
          : ''
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load client referrals.',
      });
    } finally {
      setReferralsLoading(false);
    }
  };

  useEffect(() => {
    if (subId === 'client_referrals') {
      void loadReferralsAdmin();
    }
  }, [subId]);

  const clientInvitations = useMemo(
    () =>
      [...invitations]
        .filter((inv) => inv.invitationType === 'client_account')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [invitations]
  );

  const canManageInvites = hasAction('manage');
  const isSuperAdmin = adminProfile?.role === 'SUPER_ADMIN';

  const filteredReferrals = useMemo(() => {
    const items = referralsData?.referrals || [];
    const q = refSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (r) =>
        r.referredClientName.toLowerCase().includes(q) ||
        r.referredClientEmail.toLowerCase().includes(q) ||
        r.referrerName.toLowerCase().includes(q) ||
        r.referrerEmail.toLowerCase().includes(q) ||
        r.referralCode.toLowerCase().includes(q)
    );
  }, [referralsData, refSearch]);

  const handleSaveReferralSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const rewardUsdNum = Number(refRewardUsdDraft);
    const fxRateNum = refFxRateDraft.trim() ? Number(refFxRateDraft) : 0;
    if (!Number.isFinite(rewardUsdNum) || rewardUsdNum <= 0) {
      setFeedback({ type: 'err', text: 'Enter a valid USD reward amount greater than 0.' });
      return;
    }
    if (refFxRateDraft.trim() && (!Number.isFinite(fxRateNum) || fxRateNum <= 0)) {
      setFeedback({ type: 'err', text: 'Enter a valid positive USD to KES rate.' });
      return;
    }
    setRefSavingSettings(true);
    try {
      await updateAdminReferralSettings({
        referralProgramEnabled: refEnabledDraft,
        referralRewardUsd: rewardUsdNum,
        ...(fxRateNum > 0 ? { usdToKesRate: fxRateNum } : {}),
      });
      setFeedback({ type: 'ok', text: 'Client referral programme settings saved.' });
      await loadReferralsAdmin();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save referral settings.',
      });
    } finally {
      setRefSavingSettings(false);
    }
  };

  const handleReferralAction = async (
    referredClientUid: string,
    action: 'flag' | 'unflag' | 'suspend' | 'settle_fx'
  ) => {
    setFeedback(null);
    setRefBusyId(referredClientUid);
    try {
      const res = await actOnAdminReferral(
        referredClientUid,
        action,
        action === 'flag'
          ? 'Flagged for manual compliance review'
          : action === 'suspend'
          ? 'Blocked under anti-abuse review'
          : undefined
      );
      setFeedback({
        type: 'ok',
        text:
          action === 'settle_fx'
            ? `Referral settled in KES (${res.rewardKes ? `KES ${res.rewardKes}` : 'credited'}).`
            : `Referral status updated to ${res.status || action}.`,
      });
      await loadReferralsAdmin();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update referral record.',
      });
    } finally {
      setRefBusyId(null);
    }
  };

  const copyInviteText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 2200);
    } catch {
      setFeedback({ type: 'err', text: 'Clipboard unavailable. Copy the invite URL manually.' });
    }
  };

  const handleCreateClientInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setInvBusy(true);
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
          invitationType: 'client_account',
          fullName: invFullName.trim(),
          email: invEmail.trim(),
          phone: invPhone.trim(),
          department: 'client_management',
          departmentRole: 'Client Account',
          permissions: ['view'],
          expiryHours: invExpiryHours,
          singleUse: invSingleUse,
          requiresPhone: false,
          shareMessage: invShareMessage.trim(),
          sendEmail: Boolean(invEmail.trim() && invSendEmail),
        }),
      });
      setIssuedClientInvite({
        invitationId: res.invitation.invitationId,
        shortCode: res.shortCode,
        inviteUrl: res.inviteUrl,
        shareMessage: res.shareMessage,
        deliveryDetail: res.delivery.detail,
      });
      setFeedback({
        type: 'ok',
        text: `Client invitation ${res.shortCode} created. ${res.delivery.detail}`,
      });
      setInvFullName('');
      setInvEmail('');
      setInvPhone('');
      setInvShareMessage('');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to create client invitation.',
      });
    } finally {
      setInvBusy(false);
    }
  };

  const handleResendClientInviteEmail = async (inv: StaffInvitation) => {
    setFeedback(null);
    setInvBusy(true);
    try {
      const res = await apiFetch<{ delivery: { detail: string } }>(
        `/api/v1/admin/invitations/${inv.invitationId}/send-email`,
        {
          method: 'POST',
          body: JSON.stringify({ toEmail: inv.email }),
        }
      );
      setFeedback({ type: 'ok', text: res.delivery.detail });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to send invitation email.',
      });
    } finally {
      setInvBusy(false);
    }
  };

  const handleRegenerateClientInvite = async (inv: StaffInvitation) => {
    setFeedback(null);
    setInvBusy(true);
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
      setIssuedClientInvite({
        invitationId: res.invitation.invitationId,
        shortCode: res.shortCode,
        inviteUrl: res.inviteUrl,
        shareMessage: res.invitation.shareMessage || res.inviteUrl,
        deliveryDetail: res.delivery.detail,
      });
      setFeedback({
        type: 'ok',
        text: `Regenerated client link ${res.shortCode}. ${res.delivery.detail}`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to regenerate invitation.',
      });
    } finally {
      setInvBusy(false);
    }
  };

  const handleRevokeClientInvite = (inv: StaffInvitation) => {
    setConfirmState({
      open: true,
      title: 'Revoke Client Invitation',
      description: `Revoke client invitation ${inv.shortCode || inv.invitationId}? The registration link will stop working immediately.`,
      danger: true,
      onConfirm: async () => {
        setFeedback(null);
        try {
          await apiFetch(`/api/v1/admin/invitations/${inv.invitationId}/revoke`, {
            method: 'POST',
            body: JSON.stringify({ reason: 'Revoked in Client Management' }),
          });
          setFeedback({ type: 'ok', text: `Revoked client invitation ${inv.invitationId}.` });
        } catch (err) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Failed to revoke invitation.',
          });
        } finally {
          setConfirmState(null);
        }
      },
    });
  };

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fourteenDaysMs = 14 * 86400_000;
    const nowMs = Date.now();
    return clients.filter((c) => {
      const canonical = resolveClientCanonicalStatus(c);
      const isEmailVerified = c.emailVerified === true || c.verificationStatus === 'verified';
      const regMs = Date.parse(c.registrationDate || c.createdAt || '');
      const isRecent = Number.isFinite(regMs) && nowMs - regMs <= fourteenDaysMs;

      if (subId === 'new_client_registrations' && !isRecent && canonical !== 'PENDING_REVIEW' && canonical !== 'PENDING_APPROVAL') {
        return false;
      }
      if (subId === 'business_accounts' && c.accountTier === 'individual') return false;
      if (subId === 'client_verification' && isEmailVerified) return false;
      if (
        subId === 'client_approvals' &&
        canonical !== 'PENDING_REVIEW' &&
        canonical !== 'PENDING_APPROVAL' &&
        canonical !== 'INFO_REQUESTED' &&
        canonical !== 'REJECTED'
      ) {
        return false;
      }
      if (subId === 'client_complaints' && Number(c.openComplaints || 0) <= 0) return false;
      if (subId === 'client_restrictions' && c.status !== 'restricted' && c.status !== 'suspended') {
        return false;
      }

      if (clientFilter === 'new' && !isRecent && canonical !== 'PENDING_REVIEW' && canonical !== 'PENDING_APPROVAL') {
        return false;
      }
      if (clientFilter === 'verified' && !isEmailVerified) return false;
      if (clientFilter === 'unverified' && isEmailVerified) return false;
      if (
        clientFilter === 'pending_approval' &&
        canonical !== 'PENDING_REVIEW' &&
        canonical !== 'PENDING_APPROVAL' &&
        canonical !== 'INFO_REQUESTED'
      ) {
        return false;
      }
      if (clientFilter === 'active' && canonical !== 'APPROVED') return false;
      if (clientFilter === 'restricted' && c.status !== 'restricted' && canonical !== 'RESTRICTED') return false;
      if (clientFilter === 'suspended' && c.status !== 'suspended' && canonical !== 'SUSPENDED') return false;

      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.companyName || '').toLowerCase().includes(q) ||
        (c.phone || c.phoneNumber || '').toLowerCase().includes(q) ||
        (c.ownerUid || c.clientId || '').toLowerCase().includes(q) ||
        (c.country || '').toLowerCase().includes(q)
      );
    });
  }, [clients, subId, search, clientFilter]);

  const clientTickets = useMemo(
    () => tickets.filter((t) => t.requesterType === 'client'),
    [tickets]
  );

  const clientLogs = useMemo(
    () =>
      [...activityLogs]
        .filter((l) => l.category === 'client')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [activityLogs]
  );

  const selectedClientTasks = useMemo(() => {
    if (!selectedClient) return [];
    return tasks.filter((t) => t.clientId === selectedClient.clientId);
  }, [selectedClient, tasks]);

  const clientPagination = usePaginatedList(filteredClients, 15);
  const ticketPagination = usePaginatedList(clientTickets, 15);
  const projectPagination = usePaginatedList(tasks, 15);
  const logPagination = usePaginatedList(clientLogs, 15);

  const reportSummary = useMemo(() => {
    const byTier = {
      individual: clients.filter((c) => c.accountTier === 'individual').length,
      business: clients.filter((c) => c.accountTier === 'business').length,
      enterprise: clients.filter((c) => c.accountTier === 'enterprise').length,
    };
    const verified = clients.filter((c) => c.verificationStatus === 'verified').length;
    const totalComplaints = clients.reduce((acc, c) => acc + Number(c.openComplaints || 0), 0);
    return { byTier, verified, totalComplaints };
  }, [clients]);

  useEffect(() => {
    if (!selectedClient) {
      setReviewHistory([]);
      return;
    }
    let active = true;
    const targetUid = selectedClient.ownerUid || selectedClient.clientId;
    setLoadingReviewHistory(true);
    fetchAccountReviewHistory(targetUid)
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
  }, [selectedClient?.clientId, selectedClient?.ownerUid]);

  const handleClientUpdate = (
    client: ClientAccount,
    updates: Parameters<typeof updateClientRecord>[2],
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
        setFeedback(null);
        try {
          await updateClientRecord(
            adminProfile,
            client.clientId,
            { ...updates, ...(reason ? { reason } : {}) },
            actionLabel
          );
          setFeedback({ type: 'ok', text: `Updated client ${client.name} (${actionLabel}).` });
          setConfirmState(null);
          if (selectedClient?.clientId === client.clientId) {
            setSelectedClient({ ...client, ...updates });
          }
        } catch (err) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Client update failed',
          });
          setConfirmState(null);
        }
      },
    });
  };

  const triggerClientReviewAction = (
    client: ClientAccount,
    action: 'approve' | 'reject' | 'request_info' | 'suspend' | 'reactivate'
  ) => {
    if (!adminProfile) return;
    const targetUid = client.ownerUid || client.clientId;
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
        title: 'Approve Client Account',
        description: `Approve ${client.name} (${client.email}) for client workspace access and notify them by email?`,
        confirmLabel: 'Approve Client',
        danger: false,
        requireReason: false,
        reasonLabel: 'Optional approval note',
      },
      reject: {
        title: 'Reject Client Application',
        description: `Reject ${client.name} (${client.email}). Enter a clear rejection reason for the applicant and audit history.`,
        confirmLabel: 'Reject Client',
        danger: true,
        requireReason: true,
        reasonLabel: 'Mandatory Rejection Reason',
      },
      request_info: {
        title: 'Request Additional Client Information',
        description: `Move ${client.name} (${client.email}) to INFO_REQUESTED and send a clarification request.`,
        confirmLabel: 'Request Information',
        danger: false,
        requireReason: true,
        reasonLabel: 'Information Requested from Client',
      },
      suspend: {
        title: 'Suspend Client Account',
        description: `Suspend ${client.name} (${client.email}). They will lose access until reactivated.`,
        confirmLabel: 'Suspend Client',
        danger: true,
        requireReason: true,
        reasonLabel: 'Mandatory Suspension Reason',
      },
      reactivate: {
        title: 'Reactivate Client Account',
        description: `Restore active approved status for ${client.name} (${client.email})?`,
        confirmLabel: 'Reactivate Client',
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
        setFeedback(null);
        try {
          const outcome = await submitAccountReviewDecision(targetUid, action, reason);
          setFeedback({
            type: 'ok',
            text: `Client ${client.name} updated (${outcome.previousStatus} → ${outcome.canonicalStatus}).`,
          });
          setConfirmState(null);
          if (selectedClient?.clientId === client.clientId && outcome.client) {
            setSelectedClient(outcome.client);
            const hist = await fetchAccountReviewHistory(targetUid).catch(() => ({ decisions: [] }));
            setReviewHistory(hist.decisions || []);
          }
        } catch (err) {
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Client review action failed.',
          });
          setConfirmState(null);
        }
      },
    });
  };

  const handleExportClientsCsv = () => {
    exportRecordsToCsv(
      `swas-clients-${subId}-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Client ID', 'Name', 'Company', 'Email', 'Tier', 'Verification', 'Status', 'Open Complaints', 'Created At'],
      filteredClients.map((c) => [
        c.clientId,
        c.name,
        c.companyName || '',
        c.email,
        c.accountTier,
        c.verificationStatus,
        c.status,
        c.openComplaints || 0,
        c.createdAt,
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="typo-page-heading text-[#172B46]">
            Client Management
          </h1>
          <p className="mt-1 typo-body text-[#75869D]">
            Dedicated client accounts, business verification, client-posted tasks, complaints, and support cases.
          </p>
        </div>
        {hasAction('export') ? (
          <button
            type="button"
            onClick={handleExportClientsCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap self-start sm:self-auto"
          >
            <Download className="w-3.5 h-3.5" />
            Export Client CSV
          </button>
        ) : null}
      </div>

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

      {feedback ? (
        <div
          className={`p-3 rounded-md typo-meta border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Total Clients</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">
            {clients.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Business & Enterprise</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">
            {reportSummary.byTier.business + reportSummary.byTier.enterprise}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Open Client Support</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#E6A23C]">
            {clientTickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="typo-meta text-[#75869D]">Restricted / Suspended</p>
          <p className="mt-1 tabular-nums text-xl font-semibold text-[#D34552]">
            {clients.filter((c) => c.status === 'restricted' || c.status === 'suspended').length}
          </p>
        </div>
      </div>

      {subId === 'dashboard' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h2 className="typo-card-heading text-[#172B46]">
              Client Approval & Support Queues
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'client_approvals',
                  label: 'Pending Client Approvals',
                  count: clients.filter((c) => {
                    const st = resolveClientCanonicalStatus(c);
                    return st === 'PENDING_REVIEW' || st === 'INFO_REQUESTED';
                  }).length,
                  icon: CheckCircle2,
                },
                {
                  id: 'client_verification',
                  label: 'Unverified Clients',
                  count: clients.filter((c) => c.verificationStatus !== 'verified').length,
                  icon: Building2,
                },
                {
                  id: 'client_complaints',
                  label: 'Open Complaints',
                  count: reportSummary.totalComplaints,
                  icon: AlertCircle,
                },
                {
                  id: 'client_support',
                  label: 'Support Tickets',
                  count: clientTickets.length,
                  icon: Ticket,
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
                        <p className="typo-meta text-[#75869D]">Open queue</p>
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
                Recent Client Activity
              </h2>
              <button
                type="button"
                onClick={() => onSelectSub('client_activity')}
                className="typo-meta font-medium text-[#1265C8] hover:underline"
              >
                View All
              </button>
            </div>
            {clientLogs.length === 0 ? (
              <p className="typo-meta text-[#75869D]">No client administrative logs recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {clientLogs.slice(0, 6).map((l) => (
                  <div key={l.eventId} className="py-2.5 typo-meta">
                    <p className="font-medium text-[#172B46]">{l.action}</p>
                    <p className="font-mono text-[#75869D] truncate">{l.affectedRecord}</p>
                    <p className="typo-small tabular-nums text-[#75869D] mt-0.5">
                      {new Date(l.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subId === 'client_reports' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <FileBarChart2 className="w-5 h-5 text-[#1265C8]" />
              <div>
                <h2 className="typo-card-heading text-[#172B46]">
                  Client Portfolio & Compliance Summary
                </h2>
                <p className="typo-meta text-[#75869D]">
                  Live metrics derived from Cloud Firestore <span className="font-mono">clients</span> and{' '}
                  <span className="font-mono">tasks</span>.
                </p>
              </div>
            </div>
            {hasAction('export') ? (
              <button
                type="button"
                onClick={handleExportClientsCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-button text-white bg-[#1265C8] rounded-md"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 typo-body">
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Individual Accounts</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {reportSummary.byTier.individual}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Business Accounts</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {reportSummary.byTier.business}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA]">
              <p className="typo-meta text-[#75869D]">Enterprise Accounts</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {reportSummary.byTier.enterprise}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 typo-body">
            <div className="p-4 rounded-md border border-slate-200">
              <p className="typo-meta text-[#75869D]">Verified Clients</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#15966B]">
                {reportSummary.verified} / {clients.length}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200">
              <p className="typo-meta text-[#75869D]">Client-Posted Tasks</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#172B46]">
                {tasks.length}
              </p>
            </div>
            <div className="p-4 rounded-md border border-slate-200">
              <p className="typo-meta text-[#75869D]">Recorded Open Complaints</p>
              <p className="mt-1 tabular-nums text-lg font-semibold text-[#D34552]">
                {reportSummary.totalComplaints}
              </p>
            </div>
          </div>
        </div>
      ) : subId === 'client_invitations' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
                  <Link2 className="w-4 h-4 text-[#1265C8]" />
                  <span>Invite New Client Account</span>
                </h2>
                <p className="mt-1 typo-meta text-[#75869D]">
                  Generate an invitation link that provisions a Client account & KES wallet upon email verification (no staff or admin access granted).
                </p>
              </div>
            </div>

            {canManageInvites ? (
              <form onSubmit={handleCreateClientInvitation} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Client Contact Name
                  </label>
                  <input
                    type="text"
                    value={invFullName}
                    onChange={(e) => setInvFullName(e.target.value)}
                    placeholder="e.g. Amina Wanjiku"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Client Email (Leave blank for open shareable link)
                  </label>
                  <input
                    type="email"
                    value={invEmail}
                    onChange={(e) => setInvEmail(e.target.value)}
                    placeholder="client@company.com"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Phone Number (Optional)
                  </label>
                  <input
                    type="tel"
                    value={invPhone}
                    onChange={(e) => setInvPhone(e.target.value)}
                    placeholder="+254712345678"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Link Expiry (Hours)
                  </label>
                  <select
                    value={invExpiryHours}
                    onChange={(e) => setInvExpiryHours(Number(e.target.value))}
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
                    value={invShareMessage}
                    onChange={(e) => setInvShareMessage(e.target.value)}
                    placeholder="Optional note shown in the invitation email or message..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:border-[#1265C8]"
                  />
                </div>
                <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-4 pt-1">
                  <div className="flex flex-wrap items-center gap-5 text-xs text-[#42556F]">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={invSingleUse}
                        onChange={(e) => setInvSingleUse(e.target.checked)}
                        className="rounded border-slate-300 text-[#1265C8]"
                      />
                      <span>Single-use secure link</span>
                    </label>
                    {invEmail.trim() ? (
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={invSendEmail}
                          onChange={(e) => setInvSendEmail(e.target.checked)}
                          className="rounded border-slate-300 text-[#1265C8]"
                        />
                        <span>Send email immediately via official Gmail</span>
                      </label>
                    ) : null}
                  </div>
                  <button
                    type="submit"
                    disabled={invBusy}
                    className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{invBusy ? 'Generating...' : 'Generate Client Invitation'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <p className="typo-meta text-[#75869D]">
                You have read-only access to client invitations. Creating or revoking client invitations requires Client Management <span className="font-mono">manage</span> permission.
              </p>
            )}

            {issuedClientInvite ? (
              <div className="mt-4 p-4 rounded-md bg-[#F3F6FA] border border-blue-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#102B50]">
                    Issued Client Link ({issuedClientInvite.shortCode})
                  </p>
                  <button
                    type="button"
                    onClick={() => setIssuedClientInvite(null)}
                    className="text-xs text-[#75869D] hover:text-[#172B46]"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="text-xs font-mono text-[#1265C8] break-all bg-white p-2 rounded border border-slate-200">
                  {issuedClientInvite.inviteUrl}
                </p>
                <p className="text-xs text-[#5b6d85]">{issuedClientInvite.deliveryDetail}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copyInviteText(issuedClientInvite.inviteUrl, 'issued_url')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded hover:bg-slate-50"
                  >
                    {copiedKey === 'issued_url' ? (
                      <Check className="w-3.5 h-3.5 text-[#15966B]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedKey === 'issued_url' ? 'Copied Link' : 'Copy Invite Link'}</span>
                  </button>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(issuedClientInvite.shareMessage)}`}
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

          {clientInvitations.length === 0 ? (
            <EmptyState
              title="No Client Invitations Yet"
              description="Generate a client onboarding invitation link above to invite external or enterprise clients."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Client / Target</th>
                      <th className="px-4 py-3 font-medium">Code & Type</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Email Delivery</th>
                      <th className="px-4 py-3 font-medium">Expires</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {clientInvitations.map((inv) => {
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
                              {inv.fullName || 'Open Client Link'}
                            </p>
                            <p className="typo-meta text-[#75869D]">
                              {inv.email || 'Any verified client email'}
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
                                onClick={() => void copyInviteText(invUrl, inv.invitationId)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                <Copy className="w-3 h-3" />
                                <span>{copiedKey === inv.invitationId ? 'Copied' : 'Copy'}</span>
                              </button>
                            ) : null}
                            {canManageInvites &&
                            inv.email &&
                            displayStatus !== 'revoked' &&
                            displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={invBusy}
                                onClick={() => void handleResendClientInviteEmail(inv)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#1265C8] hover:underline disabled:opacity-50"
                              >
                                <Mail className="w-3 h-3" />
                                <span>Email</span>
                              </button>
                            ) : null}
                            {canManageInvites && displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={invBusy}
                                onClick={() => void handleRegenerateClientInvite(inv)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#42556F] hover:underline disabled:opacity-50"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Regenerate</span>
                              </button>
                            ) : null}
                            {canManageInvites &&
                            displayStatus !== 'revoked' &&
                            displayStatus !== 'accepted' ? (
                              <button
                                type="button"
                                disabled={invBusy}
                                onClick={() => handleRevokeClientInvite(inv)}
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
      ) : subId === 'client_referrals' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Total Referrals</p>
              <p className="mt-1 tabular-nums text-xl font-semibold text-[#172B46]">
                {referralsData?.totals.totalReferrals ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Qualified First Tasks</p>
              <p className="mt-1 tabular-nums text-xl font-semibold text-[#1265C8]">
                {referralsData?.totals.qualifiedReferrals ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Credited Wallets</p>
              <p className="mt-1 tabular-nums text-xl font-semibold text-[#15966B]">
                {referralsData?.totals.creditedReferrals ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Pending FX Settlement</p>
              <p className="mt-1 tabular-nums text-xl font-semibold text-[#E6A23C]">
                {referralsData?.totals.pendingFxReferrals ?? 0}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="typo-meta text-[#75869D]">Total Paid (KES)</p>
              <p className="mt-1 tabular-nums text-xl font-semibold text-[#15966B]">
                KES {Number(referralsData?.totals.totalRewardKes || 0).toLocaleString()}
              </p>
            </div>
          </div>

          {/* Programme & FX Rate Configuration */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
                  <Gift className="w-4 h-4 text-[#1265C8]" />
                  <span>Client Referral Programme &amp; USD/KES Exchange Rate</span>
                </h2>
                <p className="typo-meta text-[#75869D] mt-0.5">
                  Configure referral eligibility, USD reward amount, and the verified USD to KES
                  conversion rate used to credit referrer wallets automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadReferralsAdmin()}
                disabled={referralsLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${referralsLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {referralsData && !(referralsData.settings.usdToKesRate > 0) ? (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                USD/KES exchange rate is currently unconfigured. Qualified referrals are tracked as{' '}
                <span className="font-mono font-semibold">pending_fx</span> until a verified USD/KES rate is saved below or <span className="font-mono">EXCHANGE_RATE_API_KEY</span> is configured.
              </div>
            ) : null}

            {isSuperAdmin ? (
              <form onSubmit={handleSaveReferralSettings} className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                <label className="flex items-center gap-2 text-xs font-medium text-[#172B46] py-2">
                  <input
                    type="checkbox"
                    checked={refEnabledDraft}
                    onChange={(e) => setRefEnabledDraft(e.target.checked)}
                    className="rounded border-slate-300 text-[#1265C8]"
                  />
                  <span>Programme Enabled</span>
                </label>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Reward Amount (USD)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    value={refRewardUsdDraft}
                    onChange={(e) => setRefRewardUsdDraft(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#172B46] mb-1">
                    Verified Rate (1 USD = KES)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    placeholder="e.g. 129.50"
                    value={refFxRateDraft}
                    onChange={(e) => setRefFxRateDraft(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-md"
                  />
                </div>
                <button
                  type="submit"
                  disabled={refSavingSettings}
                  className="px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-60"
                >
                  {refSavingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </form>
            ) : null}
          </div>

          {/* Search & Export */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 min-w-[240px] bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
              <Search className="w-4 h-4 text-[#75869D]" />
              <input
                type="text"
                value={refSearch}
                onChange={(e) => setRefSearch(e.target.value)}
                placeholder="Search by referrer, referred client, email, or referral code..."
                className="flex-1 typo-input text-[#172B46] focus:outline-none"
              />
            </div>
            {hasAction('export') || isSuperAdmin ? (
              <button
                type="button"
                onClick={() =>
                  exportRecordsToCsv(
                    'swas_client_referrals.csv',
                    ['ReferredUid', 'ReferredName', 'ReferredEmail', 'ReferrerName', 'ReferrerEmail', 'Code', 'Status', 'QualificationStatus', 'RewardStatus', 'RewardUSD', 'RewardKES', 'CreatedAt'],
                    filteredReferrals.map((r) => [
                      r.referredClientUid,
                      r.referredClientName,
                      r.referredClientEmail,
                      r.referrerName,
                      r.referrerEmail,
                      r.referralCode,
                      r.status,
                      r.qualificationStatus,
                      r.rewardStatus,
                      r.rewardUsd,
                      r.rewardKes,
                      r.createdAt,
                    ])
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 typo-button text-[#172B46] bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
              >
                <Download className="w-4 h-4" />
                <span>Export Referrals CSV</span>
              </button>
            ) : null}
          </div>

          {referralsLoading && !referralsData ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-[#75869D]">
              Loading client referrals...
            </div>
          ) : filteredReferrals.length === 0 ? (
            <EmptyState
              title="No Client Referrals Recorded"
              description="Client referrals appear here automatically when a new client registers with a SWAS-C referral code."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Referred Client</th>
                      <th className="px-4 py-3 font-medium">Referring Client</th>
                      <th className="px-4 py-3 font-medium">First Task</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Reward</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredReferrals.map((r) => (
                      <tr key={r.referredClientUid} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{r.referredClientName}</p>
                          <p className="typo-meta text-[#75869D]">{r.referredClientEmail}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-[#172B46]">{r.referrerName}</p>
                          <p className="typo-meta font-mono text-[#1265C8]">{r.referralCode}</p>
                        </td>
                        <td className="px-4 py-3 typo-meta text-[#75869D]">
                          {r.qualifyingTaskTitle || 'Pending first approved task'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={r.status} />
                        </td>
                        <td className="px-4 py-3 tabular-nums typo-meta">
                          <p className="font-semibold text-[#172B46]">
                            ${Number(r.rewardUsd || 0).toFixed(2)} USD
                          </p>
                          <p className="text-[#75869D]">
                            {r.rewardKes > 0
                              ? `KES ${Number(r.rewardKes).toLocaleString()}`
                              : r.rewardStatus === 'pending_fx'
                              ? 'Pending FX'
                              : '—'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          {r.rewardStatus === 'pending_fx' ? (
                            <button
                              type="button"
                              disabled={refBusyId === r.referredClientUid}
                              onClick={() => void handleReferralAction(r.referredClientUid, 'settle_fx')}
                              className="text-xs font-medium text-[#15966B] hover:underline disabled:opacity-50"
                            >
                              Settle FX
                            </button>
                          ) : null}
                          {r.status !== 'flagged' && r.status !== 'suspended' && r.status !== 'credited' ? (
                            <button
                              type="button"
                              disabled={refBusyId === r.referredClientUid}
                              onClick={() => void handleReferralAction(r.referredClientUid, 'flag')}
                              className="text-xs font-medium text-[#E6A23C] hover:underline disabled:opacity-50"
                            >
                              Flag
                            </button>
                          ) : null}
                          {r.status === 'flagged' || r.status === 'suspended' ? (
                            <button
                              type="button"
                              disabled={refBusyId === r.referredClientUid}
                              onClick={() => void handleReferralAction(r.referredClientUid, 'unflag')}
                              className="text-xs font-medium text-[#1265C8] hover:underline disabled:opacity-50"
                            >
                              Unflag
                            </button>
                          ) : r.status !== 'credited' ? (
                            <button
                              type="button"
                              disabled={refBusyId === r.referredClientUid}
                              onClick={() => void handleReferralAction(r.referredClientUid, 'suspend')}
                              className="text-xs font-medium text-[#D34552] hover:underline disabled:opacity-50"
                            >
                              Suspend
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : subId === 'client_support' ? (
        clientTickets.length === 0 ? (
          <EmptyState
            title="No Client Support Cases"
            description="Client support tickets created on the public platform will populate here."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Subject</th>
                  <th className="px-4 py-3 font-medium">Client</th>
                  <th className="px-4 py-3 font-medium">Priority</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ticketPagination.pagedItems.map((t) => (
                  <tr key={t.ticketId} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-[#172B46]">{t.subject}</td>
                    <td className="px-4 py-3 text-[#75869D]">{t.requesterName || t.requesterUid}</td>
                    <td className="px-4 py-3 capitalize">{t.priority}</td>
                    <td className="px-4 py-3">
                      <StatusText status={t.status} />
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      {adminProfile && t.status !== 'resolved' ? (
                        <button
                          type="button"
                          onClick={() =>
                            void updateSupportTicketStatus(adminProfile, t.ticketId, 'resolved')
                          }
                          className="text-xs font-medium text-[#15966B] hover:underline"
                        >
                          Resolve
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <TablePagination
              page={ticketPagination.page}
              pageSize={ticketPagination.pageSize}
              totalItems={ticketPagination.totalItems}
              totalPages={ticketPagination.totalPages}
              onPageChange={ticketPagination.setPage}
              onPageSizeChange={ticketPagination.setPageSize}
            />
          </div>
        )
      ) : subId === 'client_activity' ? (
        clientLogs.length === 0 ? (
          <EmptyState
            title="No Client Activity Logged"
            description="Client actions and administrative reviews appear here."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Record</th>
                  <th className="px-4 py-3 font-medium">Result</th>
                  <th className="px-4 py-3 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logPagination.pagedItems.map((l) => (
                  <tr key={l.eventId}>
                    <td className="px-4 py-3 font-medium text-[#172B46]">{l.action}</td>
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
              page={logPagination.page}
              pageSize={logPagination.pageSize}
              totalItems={logPagination.totalItems}
              totalPages={logPagination.totalPages}
              onPageChange={logPagination.setPage}
              onPageSizeChange={logPagination.setPageSize}
            />
          </div>
        )
      ) : subId === 'client_projects' ? (
        tasks.length === 0 ? (
          <EmptyState
            title="No Client Projects Found"
            description="Tasks posted by registered clients will appear here."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-3 font-medium">Project / Task</th>
                  <th className="px-4 py-3 font-medium">Client</th>
                  <th className="px-4 py-3 font-medium">Budget (KES)</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {projectPagination.pagedItems.map((t) => (
                  <tr key={t.taskId}>
                    <td className="px-4 py-3 font-medium text-[#172B46]">{t.title}</td>
                    <td className="px-4 py-3 text-[#75869D]">{t.clientName || t.clientId}</td>
                    <td className="px-4 py-3 tabular-nums">
                      KES {Number(t.budgetKes).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={t.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <TablePagination
              page={projectPagination.page}
              pageSize={projectPagination.pageSize}
              totalItems={projectPagination.totalItems}
              totalPages={projectPagination.totalPages}
              onPageChange={projectPagination.setPage}
              onPageSizeChange={projectPagination.setPageSize}
            />
          </div>
        )
      ) : subId === 'client_profiles' ? (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <Search className="w-4 h-4 text-[#75869D]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search client profiles by name, company, or email..."
              className="flex-1 typo-input text-[#172B46] focus:outline-none"
            />
          </div>
          {filteredClients.length === 0 ? (
            <EmptyState
              title="No Client Profiles Found"
              description="Registered client profiles appear here with company details and posted tasks."
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {clientPagination.pagedItems.map((c) => (
                <button
                  key={c.clientId}
                  type="button"
                  onClick={() => setSelectedClient(c)}
                  className="bg-white border border-slate-200 hover:border-[#1265C8] rounded-lg p-5 text-left transition-colors space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold typo-body text-[#172B46]">{c.name}</p>
                      <p className="typo-meta text-[#75869D]">{c.companyName || 'Individual Client'}</p>
                    </div>
                    <StatusText status={c.status} />
                  </div>
                  <p className="typo-meta text-[#75869D] truncate">{c.email}</p>
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between typo-meta">
                    <span className="capitalize text-[#75869D]">{c.accountTier}</span>
                    <StatusText status={c.verificationStatus} />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-3">
            <div className="flex items-center gap-3">
              <Search className="w-4 h-4 text-[#75869D]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by full name, email, phone, Firebase UID, company, or country..."
                className="flex-1 typo-input text-[#172B46] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100">
              {(
                [
                  { id: 'all', label: 'All clients' },
                  { id: 'new', label: 'Newly registered' },
                  { id: 'verified', label: 'Verified' },
                  { id: 'unverified', label: 'Unverified' },
                  { id: 'pending_approval', label: 'Pending approval' },
                  { id: 'active', label: 'Active' },
                  { id: 'restricted', label: 'Restricted' },
                  { id: 'suspended', label: 'Suspended' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setClientFilter(f.id)}
                  className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${
                    clientFilter === f.id
                      ? 'bg-[#102B50] text-white border-[#102B50] font-semibold'
                      : 'bg-slate-50 text-[#546881] border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredClients.length === 0 ? (
            <EmptyState
              title="No Client Records Found"
              description="No client profiles in Firestore match this view. Client registrations from the SWAS TASKS public website sync here automatically."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full typo-table min-w-[1020px]">
                  <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium">Client / UID</th>
                      <th className="px-4 py-3 font-medium">Phone &amp; Country</th>
                      <th className="px-4 py-3 font-medium">Email Verification</th>
                      <th className="px-4 py-3 font-medium">Approval / Access</th>
                      <th className="px-4 py-3 font-medium">Registered / Last Login</th>
                      <th className="px-4 py-3 font-medium">Activity</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {clientPagination.pagedItems.map((c) => {
                      const canonical = resolveClientCanonicalStatus(c);
                      const isPendingReview =
                        canonical === 'PENDING_REVIEW' ||
                        canonical === 'PENDING_APPROVAL' ||
                        canonical === 'INFO_REQUESTED';
                      const emailVer = c.emailVerified === true;
                      const taskCount = tasks.filter((t) => t.clientId === c.clientId).length;
                      return (
                        <tr key={c.clientId} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedClient(c)}
                              className="text-left group"
                            >
                              <p className="font-medium text-[#172B46] group-hover:text-[#1265C8]">
                                {c.name}
                              </p>
                              <p className="typo-meta text-[#75869D]">
                                {c.companyName ? `${c.companyName} · ` : ''}
                                {c.email}
                              </p>
                              <p className="text-[11px] font-mono text-[#94A3B8] truncate max-w-[200px]">
                                UID: {c.ownerUid || c.clientId}
                              </p>
                            </button>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <p className="text-[#172B46]">{c.phone || c.phoneNumber || '—'}</p>
                            <p className="text-[#75869D]">{c.country || '—'}</p>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`text-xs font-semibold ${
                                emailVer ? 'text-[#15966B]' : 'text-[#B7791F]'
                              }`}
                            >
                              {emailVer ? 'Email Verified' : 'Email Unverified'}
                            </span>
                            {c.lastVerificationStatus ? (
                              <p className="text-[11px] text-[#75869D] capitalize">
                                Last send: {c.lastVerificationStatus.replace(/_/g, ' ')}
                              </p>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 space-y-0.5">
                            <StatusText status={canonical.toLowerCase()} />
                            {c.status === 'restricted' ? (
                              <p className="text-[11px] font-medium text-[#B7791F]">Restricted Access</p>
                            ) : c.status === 'suspended' ? (
                              <p className="text-[11px] font-medium text-[#D34552]">Suspended</p>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 text-xs tabular-nums text-[#546881]">
                            <p>
                              {new Date(c.registrationDate || c.createdAt).toLocaleDateString()}
                            </p>
                            <p className="text-[11px] text-[#75869D]">
                              {c.lastLoginAt
                                ? `Login: ${new Date(c.lastLoginAt).toLocaleDateString()}`
                                : 'Login: —'}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-xs tabular-nums text-[#546881]">
                            {taskCount} task{taskCount === 1 ? '' : 's'}
                          </td>
                          <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                            {hasAction('approve') && (isPendingReview || canonical === 'REJECTED') ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'approve')}
                                className="text-xs font-semibold text-[#15966B] hover:underline"
                              >
                                Approve
                              </button>
                            ) : null}
                            {(hasAction('approve') || hasAction('update')) && isPendingReview ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'request_info')}
                                className="text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                Request Info
                              </button>
                            ) : null}
                            {hasAction('reject') && isPendingReview ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'reject')}
                                className="text-xs font-medium text-[#D34552] hover:underline"
                              >
                                Reject
                              </button>
                            ) : null}
                            {hasAction('approve') && !isPendingReview && c.verificationStatus !== 'verified' ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'approve')}
                                className="text-xs font-medium text-[#15966B] hover:underline"
                              >
                                Verify
                              </button>
                            ) : null}
                            {hasAction('suspend') && canonical === 'APPROVED' ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'suspend')}
                                className="text-xs font-medium text-[#D34552] hover:underline"
                              >
                                Suspend
                              </button>
                            ) : null}
                            {hasAction('update') && canonical === 'SUSPENDED' ? (
                              <button
                                type="button"
                                onClick={() => triggerClientReviewAction(c, 'reactivate')}
                                className="text-xs font-medium text-[#1265C8] hover:underline"
                              >
                                Reactivate
                              </button>
                            ) : null}
                            {canEmail && c.email ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setEmailTarget({
                                    name: c.name,
                                    email: c.email,
                                    uid: c.ownerUid || c.clientId,
                                    recipientType: 'client',
                                    sourceRecord: `clients/${c.clientId}`,
                                    vars: {
                                      client_name: c.name,
                                      first_name: c.name.split(' ')[0] || c.name,
                                      email: c.email,
                                      account_id: c.clientId,
                                      account_status: canonical,
                                      company_name: c.companyName || 'SWAS TASKS',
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
                page={clientPagination.page}
                pageSize={clientPagination.pageSize}
                totalItems={clientPagination.totalItems}
                totalPages={clientPagination.totalPages}
                onPageChange={clientPagination.setPage}
                onPageSizeChange={clientPagination.setPageSize}
              />
            </div>
          )}
        </div>
      )}

      {selectedClient ? (
        <div className="fixed inset-0 z-40 bg-slate-900/40 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 border-l border-slate-200">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <h3 className="typo-section-heading text-[#172B46]">
                  {selectedClient.name}
                </h3>
                <p className="typo-meta font-mono text-[#75869D]">{selectedClient.clientId}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedClient(null)}
                className="p-1 text-[#75869D] hover:text-[#172B46]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <dl className="mt-4 space-y-2.5 typo-body">
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Email</dt>
                <dd>{selectedClient.email}</dd>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Company</dt>
                <dd>{selectedClient.companyName || 'Individual'}</dd>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Tier</dt>
                <dd className="capitalize">{selectedClient.accountTier}</dd>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Verification</dt>
                <dd>
                  <StatusText status={selectedClient.verificationStatus} />
                </dd>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Review Status</dt>
                <dd>
                  <StatusText status={resolveClientCanonicalStatus(selectedClient).toLowerCase()} />
                </dd>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-100">
                <dt className="text-[#75869D]">Registered</dt>
                <dd className="tabular-nums typo-meta text-[#172B46]">
                  {new Date(
                    selectedClient.registrationDate || selectedClient.createdAt
                  ).toLocaleString()}
                </dd>
              </div>
            </dl>

            {selectedClient.infoRequestMessage ? (
              <div className="mt-4 p-3 rounded-md bg-[#E9F2FF] border border-[#1265C8]/25 text-xs text-[#102B50]">
                <p className="font-semibold mb-0.5">Requested Additional Information</p>
                <p>{selectedClient.infoRequestMessage}</p>
              </div>
            ) : null}
            {selectedClient.infoResponseMessage ? (
              <div className="mt-3 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-[#0c6949]">
                <p className="font-semibold mb-0.5">Client Clarification Submitted</p>
                <p>{selectedClient.infoResponseMessage}</p>
              </div>
            ) : null}
            {selectedClient.reviewReason || selectedClient.rejectionReason ? (
              <div className="mt-3 p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-[#172B46]">
                <p className="font-semibold mb-0.5">Latest Decision Reason</p>
                <p>{selectedClient.reviewReason || selectedClient.rejectionReason}</p>
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              {hasAction('approve') &&
              ['PENDING_REVIEW', 'INFO_REQUESTED', 'REJECTED'].includes(
                resolveClientCanonicalStatus(selectedClient)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerClientReviewAction(selectedClient, 'approve')}
                  className="px-3 py-1.5 typo-button text-white bg-[#15966B] hover:bg-[#117a57] rounded-md"
                >
                  Approve Client
                </button>
              ) : null}
              {(hasAction('approve') || hasAction('update')) &&
              ['PENDING_REVIEW', 'INFO_REQUESTED'].includes(
                resolveClientCanonicalStatus(selectedClient)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerClientReviewAction(selectedClient, 'request_info')}
                  className="px-3 py-1.5 typo-button text-[#1265C8] bg-[#E9F2FF] hover:bg-blue-100 rounded-md"
                >
                  Request Info
                </button>
              ) : null}
              {hasAction('reject') &&
              ['PENDING_REVIEW', 'INFO_REQUESTED'].includes(
                resolveClientCanonicalStatus(selectedClient)
              ) ? (
                <button
                  type="button"
                  onClick={() => triggerClientReviewAction(selectedClient, 'reject')}
                  className="px-3 py-1.5 typo-button text-white bg-[#D34552] hover:bg-[#b53743] rounded-md"
                >
                  Reject
                </button>
              ) : null}
              {hasAction('suspend') && resolveClientCanonicalStatus(selectedClient) === 'APPROVED' ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      handleClientUpdate(
                        selectedClient,
                        { status: 'restricted' },
                        'RESTRICT_CLIENT',
                        'Restrict Client Account',
                        `Place ${selectedClient.name} (${selectedClient.email}) under restricted access. This is distinct from suspension and preserves audit history.`,
                        true,
                        true,
                        'Reason for restriction'
                      )
                    }
                    className="px-3 py-1.5 typo-button text-white bg-[#B7791F] hover:bg-[#975A16] rounded-md"
                  >
                    Restrict
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerClientReviewAction(selectedClient, 'suspend')}
                    className="px-3 py-1.5 typo-button text-white bg-[#E6A23C] hover:bg-[#c88a2e] rounded-md"
                  >
                    Suspend
                  </button>
                </>
              ) : null}
              {hasAction('update') &&
              (resolveClientCanonicalStatus(selectedClient) === 'SUSPENDED' ||
                resolveClientCanonicalStatus(selectedClient) === 'RESTRICTED' ||
                selectedClient.status === 'restricted') ? (
                <button
                  type="button"
                  onClick={() => triggerClientReviewAction(selectedClient, 'reactivate')}
                  className="px-3 py-1.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                >
                  Restore Account
                </button>
              ) : null}
            </div>

            <ClientVerificationControls
              client={selectedClient}
              canEdit={hasAction('edit') || hasAction('update')}
              canApproveOrVerify={hasAction('approve') || hasAction('update')}
              onClientPatched={(patch) => setSelectedClient((prev) => (prev ? { ...prev, ...patch } : prev))}
              onFeedback={(fb) => setFeedback(fb)}
            />

            {canEmail && selectedClient.email ? (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() =>
                    setEmailTarget({
                      name: selectedClient.name,
                      email: selectedClient.email,
                      uid: selectedClient.ownerUid || selectedClient.clientId,
                      recipientType: 'client',
                      sourceRecord: `clients/${selectedClient.clientId}`,
                      vars: {
                        client_name: selectedClient.name,
                        first_name: selectedClient.name.split(' ')[0] || selectedClient.name,
                        email: selectedClient.email,
                        account_id: selectedClient.clientId,
                        account_status: selectedClient.status,
                        company_name: selectedClient.companyName || 'SWAS TASKS',
                      },
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                >
                  <Mail className="w-4 h-4" />
                  Email Client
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
                Tasks Posted by Client ({selectedClientTasks.length})
              </h4>
              {selectedClientTasks.length === 0 ? (
                <p className="typo-meta text-[#75869D]">No tasks posted by this client.</p>
              ) : (
                <div className="space-y-2">
                  {selectedClientTasks.map((t) => (
                    <div key={t.taskId} className="p-3 rounded border border-slate-200 typo-meta">
                      <p className="font-medium text-[#172B46]">{t.title}</p>
                      <p className="mt-1 text-[#75869D] tabular-nums">
                        KES {Number(t.budgetKes).toLocaleString()} · {t.status}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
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
        department="client_management"
        initialRecipient={emailTarget}
        templates={emailTemplates}
      />
    </div>
  );
}
