import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Inbox,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import {
  fetchMailAccountsApi,
  syncMailInboxApi,
  updateMailAccountApi,
} from '../../services/firestoreService';
import {
  connectGoogleMailAccount,
  disconnectGoogleMailAccount,
  useGmailAccounts,
  verifyGmailConnectionWithBackend,
} from '../../services/gmailOAuth';
import type {
  MailAccountRecord,
  MailAuditLogRecord,
  MailSettingsRecord,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';

interface SwasMailAccountsManagerProps {
  onAccountsChanged?: () => void;
  onOpenInboxForAccount?: (accountEmail: string) => void;
  readOnly?: boolean;
}

export function SwasMailAccountsManager({
  onAccountsChanged,
  onOpenInboxForAccount,
  readOnly = false,
}: SwasMailAccountsManagerProps) {
  const gmailAccounts = useGmailAccounts();
  const [accounts, setAccounts] = useState<MailAccountRecord[]>([]);
  const [settings, setSettings] = useState<MailSettingsRecord | null>(null);
  const [auditLogs, setAuditLogs] = useState<MailAuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [syncingEmail, setSyncingEmail] = useState<string | null>(null);
  const [verifyingEmail, setVerifyingEmail] = useState<string | null>(null);

  const [editingAccount, setEditingAccount] = useState<MailAccountRecord | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editDepartments, setEditDepartments] = useState<string[]>([]);
  const [editInboxSyncEnabled, setEditInboxSyncEnabled] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);

  const [disconnectTarget, setDisconnectTarget] = useState<MailAccountRecord | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(
    null
  );

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchMailAccountsApi();
      setAccounts(data.accounts || []);
      setSettings(data.settings || null);
      setAuditLogs(data.auditLogs || []);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load connected Google accounts.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const handleConnectGoogleAccount = async (opts?: {
    loginHint?: string;
    label?: string;
    departments?: string[];
  }) => {
    setConnecting(true);
    setFeedback(null);
    try {
      const res = await connectGoogleMailAccount({
        loginHint: opts?.loginHint,
        label: opts?.label,
        departments: opts?.departments,
      });
      setFeedback({
        type: 'ok',
        text: `Connected Google account ${res.account.email} (${res.account.label}) with Gmail Send & Inbox permissions.`,
      });
      await loadAccounts();
      onAccountsChanged?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Google account authorization was cancelled or failed.',
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleSetDefaultSender = async (acc: MailAccountRecord) => {
    setFeedback(null);
    try {
      await updateMailAccountApi(acc.accountId, { isDefault: true });
      setFeedback({
        type: 'ok',
        text: `${acc.email} is now the default SWAS MAIL sender.`,
      });
      await loadAccounts();
      onAccountsChanged?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to change default sender.',
      });
    }
  };

  const handleSyncAccountInbox = async (acc: MailAccountRecord) => {
    setSyncingEmail(acc.email);
    setFeedback(null);
    try {
      const res = await syncMailInboxApi({ accountEmail: acc.email, maxResults: 25 });
      setFeedback({
        type: 'ok',
        text: `Synced ${res.syncedCount} message(s) from ${acc.email}.`,
      });
      await loadAccounts();
      onAccountsChanged?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Failed to sync inbox for ${acc.email}.`,
      });
    } finally {
      setSyncingEmail(null);
    }
  };

  const handleVerifySession = async (acc: MailAccountRecord) => {
    const sess = gmailAccounts.sessions[acc.email.toLowerCase()];
    if (!sess?.accessToken) {
      setFeedback({
        type: 'warn',
        text: `No active browser OAuth token in memory for ${acc.email}. Click Reconnect to authorize this session.`,
      });
      return;
    }
    setVerifyingEmail(acc.email);
    setFeedback(null);
    try {
      const check = await verifyGmailConnectionWithBackend(sess.accessToken, acc.email);
      setFeedback({
        type: check.authorized ? 'ok' : 'err',
        text: check.authorized
          ? `Verified active Google OAuth session for ${check.connectedEmail} (${check.expiresInSeconds ? Math.ceil(check.expiresInSeconds / 60) : 55}m remaining).`
          : check.error || `Session expired for ${acc.email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Session verification failed.',
      });
    } finally {
      setVerifyingEmail(null);
    }
  };

  const openEditDrawer = (acc: MailAccountRecord) => {
    setEditingAccount(acc);
    setEditLabel(acc.label || acc.displayName || acc.email);
    setEditDepartments(Array.isArray(acc.departments) ? acc.departments : []);
    setEditInboxSyncEnabled(acc.inboxSyncEnabled !== false);
  };

  const handleSaveAccountEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    setSavingEdit(true);
    setFeedback(null);
    try {
      await updateMailAccountApi(editingAccount.accountId, {
        label: editLabel.trim() || editingAccount.email,
        departments: editDepartments,
        inboxSyncEnabled: editInboxSyncEnabled,
      });
      setFeedback({
        type: 'ok',
        text: `Updated label and department routing for ${editingAccount.email}.`,
      });
      setEditingAccount(null);
      await loadAccounts();
      onAccountsChanged?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update mail account.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleEditDept = (deptId: string) => {
    setEditDepartments((prev) =>
      prev.includes(deptId) ? prev.filter((d) => d !== deptId) : [...prev, deptId]
    );
  };

  const activeSessionCount = accounts.filter((acc) => {
    const sess = gmailAccounts.sessions[acc.email.toLowerCase()];
    return Boolean(sess && sess.status === 'connected' && sess.accessToken);
  }).length;

  return (
    <div className="space-y-5">
      {/* Header & 1-Click Google OAuth Connection Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="typo-card-heading text-[#172B46]">
                Connected Google Mail Accounts (OAuth 2.0)
              </h2>
              <StatusText
                status={activeSessionCount > 0 ? 'connected' : accounts.length > 0 ? 'warning' : 'not_configured'}
                label={
                  activeSessionCount > 0
                    ? `${activeSessionCount} Active Session${activeSessionCount > 1 ? 's' : ''}`
                    : accounts.length > 0
                    ? 'Reconnect Required in Browser'
                    : 'No Google Account Connected'
                }
              />
            </div>
            <p className="typo-meta text-[#75869D]">
              Connect official, support, or departmental Gmail accounts via Google OAuth 2.0. No SMTP hostnames,
              ports, or app passwords are needed—Gmail API sending and inbox sync are configured automatically.
              OAuth access tokens stay strictly in browser memory.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={readOnly || connecting || gmailAccounts.checking}
              onClick={() => void handleConnectGoogleAccount()}
              className="inline-flex items-center gap-2.5 px-4 py-2.5 bg-white hover:bg-[#F8FAFC] text-[#1F1F1F] border border-[#747775]/60 rounded-md text-sm font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>{connecting ? 'Connecting Google Account...' : 'Connect Google Account'}</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAccounts()}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 typo-meta font-medium text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 typo-meta">
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Configured Accounts</span>
            <span className="font-semibold text-[#172B46] tabular-nums">
              {accounts.length} Google Account{accounts.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Default Outbound Sender</span>
            <span className="font-mono font-semibold text-[#172B46] block truncate">
              {settings?.defaultSenderEmail ||
                accounts.find((a) => a.isDefault)?.email ||
                'Not assigned'}
            </span>
          </div>
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">OAuth Scopes</span>
            <span className="font-mono text-xs text-[#172B46]">
              gmail.send · gmail.modify · userinfo
            </span>
          </div>
        </div>
      </div>

      {feedback ? (
        <div
          className={`p-3 rounded-md typo-meta border flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
              : feedback.type === 'warn'
              ? 'bg-amber-50 border-amber-200 text-[#B7791F]'
              : 'bg-red-50 border-red-200 text-[#D34552]'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss message">
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : null}

      {/* Connected Accounts Cards */}
      {loading && accounts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center typo-meta text-[#75869D]">
          Loading connected Google Mail accounts...
        </div>
      ) : accounts.length === 0 ? (
        <EmptyState
          title="No Google Accounts Connected"
          description="Click Connect Google Account above to authorize an official SWAS TASKS or department Gmail account for sending and inbox synchronization."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {accounts.map((acc) => {
            const memSession = gmailAccounts.sessions[acc.email.toLowerCase()];
            const hasActiveToken = Boolean(
              memSession && memSession.status === 'connected' && memSession.accessToken
            );
            const effectiveStatus = hasActiveToken
              ? 'connected'
              : memSession?.status === 'revoked' || acc.status === 'revoked'
              ? 'revoked'
              : acc.status === 'disconnected'
              ? 'disconnected'
              : 'expired';

            const remainingMins =
              hasActiveToken && memSession.expiresAtMs > Date.now()
                ? Math.max(1, Math.ceil((memSession.expiresAtMs - Date.now()) / 60000))
                : null;

            return (
              <div
                key={acc.accountId}
                className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    {acc.photoUrl ? (
                      <img
                        src={acc.photoUrl}
                        alt={acc.displayName || acc.email}
                        className="w-11 h-11 rounded-full border border-slate-200 object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-[#102B50] text-white flex items-center justify-center font-semibold text-sm shrink-0">
                        {(acc.displayName || acc.email).slice(0, 2).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="typo-card-heading text-[#172B46] truncate">
                          {acc.label || acc.displayName || acc.email}
                        </h3>
                        {acc.isDefault ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#E9F2FF] border border-[#1265C8]/30 text-[11px] font-semibold text-[#1265C8]">
                            <Star className="w-3 h-3 fill-current" />
                            Default Sender
                          </span>
                        ) : null}
                        <StatusText
                          status={
                            effectiveStatus === 'connected'
                              ? 'connected'
                              : effectiveStatus === 'revoked'
                              ? 'failed'
                              : effectiveStatus === 'disconnected'
                              ? 'not_configured'
                              : 'warning'
                          }
                          label={
                            effectiveStatus === 'connected'
                              ? remainingMins
                                ? `Token Active (${remainingMins}m)`
                                : 'Token Active'
                              : effectiveStatus === 'revoked'
                              ? 'Access Revoked — Reconnect'
                              : effectiveStatus === 'disconnected'
                              ? 'Disconnected'
                              : 'Session Expired — Reconnect'
                          }
                        />
                      </div>
                      <p className="typo-meta text-[#75869D] truncate">
                        <span className="font-semibold text-[#172B46]">{acc.displayName}</span> ·{' '}
                        <span className="font-mono text-[#172B46]">{acc.email}</span>
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#75869D]">
                        <span>
                          Last synced:{' '}
                          <strong className="text-[#172B46]">
                            {acc.lastSyncedAt ? new Date(acc.lastSyncedAt).toLocaleString() : 'Never'}
                          </strong>
                        </span>
                        {typeof acc.messagesTotal === 'number' ? (
                          <span>
                            · Mailbox messages:{' '}
                            <strong className="tabular-nums text-[#172B46]">
                              {acc.messagesTotal.toLocaleString()}
                            </strong>
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Per-Account Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!hasActiveToken ? (
                      <button
                        type="button"
                        disabled={readOnly || connecting}
                        onClick={() =>
                          void handleConnectGoogleAccount({
                            loginHint: acc.email,
                            label: acc.label,
                            departments: acc.departments,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-small font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Reconnect Google Account
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={verifyingEmail === acc.email}
                        onClick={() => void handleVerifySession(acc)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-small font-medium text-[#15966B] bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md disabled:opacity-50 whitespace-nowrap"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {verifyingEmail === acc.email ? 'Checking...' : 'Verify Session'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={!hasActiveToken || syncingEmail === acc.email}
                      onClick={() => void handleSyncAccountInbox(acc)}
                      title={
                        hasActiveToken
                          ? 'Fetch latest messages from Gmail API'
                          : 'Reconnect Google Account first to enable live inbox sync'
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-small font-medium text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${syncingEmail === acc.email ? 'animate-spin' : ''}`}
                      />
                      {syncingEmail === acc.email ? 'Syncing...' : 'Sync Inbox'}
                    </button>

                    {onOpenInboxForAccount ? (
                      <button
                        type="button"
                        onClick={() => onOpenInboxForAccount(acc.email)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-small font-medium text-[#1265C8] border border-[#1265C8]/30 hover:bg-[#E9F2FF] rounded-md whitespace-nowrap"
                      >
                        <Inbox className="w-3.5 h-3.5" />
                        Open Inbox
                      </button>
                    ) : null}

                    {!acc.isDefault && !readOnly ? (
                      <button
                        type="button"
                        onClick={() => void handleSetDefaultSender(acc)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-small font-medium text-[#172B46] border border-slate-300 hover:bg-[#F3F6FA] rounded-md whitespace-nowrap"
                      >
                        <Star className="w-3.5 h-3.5" />
                        Set Default
                      </button>
                    ) : null}

                    {!readOnly ? (
                      <button
                        type="button"
                        onClick={() => openEditDrawer(acc)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 typo-small font-medium text-[#172B46] border border-slate-200 hover:bg-[#F3F6FA] rounded-md whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Routing
                      </button>
                    ) : null}

                    {!readOnly && acc.status !== 'disconnected' ? (
                      <button
                        type="button"
                        onClick={() => setDisconnectTarget(acc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-medium text-[#D34552] border border-[#D34552]/30 hover:bg-red-50 rounded-md whitespace-nowrap"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        Disconnect
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Department Routing Tags */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 typo-small">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[#75869D] mr-1">Assigned Departments:</span>
                    {acc.departments && acc.departments.length > 0 ? (
                      acc.departments.map((d) => (
                        <span
                          key={d}
                          className="px-2 py-0.5 rounded bg-[#F3F6FA] border border-slate-200 text-[#172B46] font-medium"
                        >
                          {EIGHT_DEPARTMENTS.find((ed) => ed.id === d)?.label || d}
                        </span>
                      ))
                    ) : (
                      <span className="text-[#75869D]">
                        {acc.isDefault ? 'All Departments (Fallback Default)' : 'Manual Selection Only'}
                      </span>
                    )}
                  </div>
                  <span className="text-[#75869D]">
                    Inbox Sync: <strong className="text-[#172B46]">{acc.inboxSyncEnabled ? 'Enabled' : 'Paused'}</strong>
                  </span>
                </div>

                {acc.lastError && !hasActiveToken ? (
                  <div className="p-2.5 rounded bg-amber-50 border border-amber-200 text-xs text-[#8A5D00] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{acc.lastError}</span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Account Routing & Label Editor Modal */}
      {editingAccount ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveAccountEdit}
            className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="typo-card-heading text-[#172B46]">Edit Account Routing & Label</h3>
                <p className="font-mono typo-small text-[#75869D]">{editingAccount.email}</p>
              </div>
              <button type="button" onClick={() => setEditingAccount(null)} aria-label="Close modal">
                <X className="w-4 h-4 text-[#75869D]" />
              </button>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">Account Label</label>
              <input
                type="text"
                required
                value={editLabel}
                onChange={(e) => setEditLabel(e.target.value)}
                placeholder="e.g. SWAS TASKS Customer Support"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1.5">
                Assign to Control Centre Departments
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {EIGHT_DEPARTMENTS.map((dept) => {
                  const checked = editDepartments.includes(dept.id);
                  return (
                    <label
                      key={dept.id}
                      className={`flex items-center gap-2 p-2 rounded border text-xs cursor-pointer ${
                        checked
                          ? 'bg-[#E9F2FF] border-[#1265C8]/40 text-[#102B50] font-semibold'
                          : 'bg-[#F3F6FA] border-slate-200 text-[#172B46]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleEditDept(dept.id)}
                      />
                      <span>{dept.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 typo-meta text-[#172B46] cursor-pointer">
              <input
                type="checkbox"
                checked={editInboxSyncEnabled}
                onChange={(e) => setEditInboxSyncEnabled(e.target.checked)}
              />
              <span>Enable Gmail Inbox sync for this account</span>
            </label>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="px-4 py-2 typo-button text-[#172B46] bg-slate-100 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex items-center gap-1.5 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {savingEdit ? 'Saving...' : 'Save Account Settings'}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Audit Log Trail */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#1265C8]" />
            <h3 className="typo-card-heading text-[#172B46]">SWAS MAIL Connection &amp; Action Audit</h3>
          </div>
          <span className="typo-small text-[#75869D]">{auditLogs.length} recent events</span>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-6 text-center typo-meta text-[#75869D]">
            No Google OAuth connection or inbox sync audit events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Account</th>
                  <th className="px-4 py-2.5 font-medium">Actor</th>
                  <th className="px-4 py-2.5 font-medium">Detail</th>
                  <th className="px-4 py-2.5 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.slice(0, 20).map((log) => (
                  <tr key={log.auditId} className="hover:bg-[#F3F6FA]/60">
                    <td className="px-4 py-2.5 font-mono text-xs text-[#102B50] font-semibold">
                      {log.action}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-[#172B46]">
                      {log.accountEmail || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#75869D]">{log.actorEmail}</td>
                    <td className="px-4 py-2.5 text-xs text-[#172B46] max-w-md truncate">
                      {log.detail}
                    </td>
                    <td className="px-4 py-2.5 text-xs tabular-nums text-[#75869D] whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(disconnectTarget)}
        title="Disconnect Google Mail Account"
        description={
          disconnectTarget
            ? `Disconnect ${disconnectTarget.email} from SWAS MAIL? Its active browser OAuth session will be revoked and it can no longer send or sync email until reconnected.`
            : ''
        }
        confirmLabel="Disconnect Account"
        danger
        onCancel={() => setDisconnectTarget(null)}
        onConfirm={async () => {
          if (!disconnectTarget) return;
          await disconnectGoogleMailAccount(disconnectTarget.accountId, disconnectTarget.email);
          const disconnectedEmail = disconnectTarget.email;
          setDisconnectTarget(null);
          setFeedback({
            type: 'warn',
            text: `Disconnected Google account ${disconnectedEmail}.`,
          });
          await loadAccounts();
          onAccountsChanged?.();
        }}
      />
    </div>
  );
}
