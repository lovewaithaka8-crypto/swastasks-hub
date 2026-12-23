import React, { useCallback, useEffect, useState } from 'react';
import {
  Edit3,
  KeyRound,
  MailCheck,
  MessageSquarePlus,
  RefreshCw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import { apiFetch } from '../../services/firestoreService';
import type { ClientAccount } from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';

interface HistoryEvent {
  eventId?: string;
  action?: string;
  actorEmail?: string;
  actorId?: string;
  actorRole?: string;
  reason?: string;
  result?: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

interface ClientVerificationControlsProps {
  client: ClientAccount;
  canEdit: boolean;
  canApproveOrVerify: boolean;
  onClientPatched: (patch: Partial<ClientAccount>) => void;
  onFeedback: (fb: { type: 'ok' | 'err'; text: string }) => void;
}

export function ClientVerificationControls({
  client,
  canEdit,
  canApproveOrVerify,
  onClientPatched,
  onFeedback,
}: ClientVerificationControlsProps) {
  const [busyAction, setBusyAction] = useState<'verify' | 'reset' | 'sync' | 'note' | 'profile' | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [editingProfile, setEditingProfile] = useState(false);
  const [editName, setEditName] = useState(client.name);
  const [editCompany, setEditCompany] = useState(client.companyName || '');
  const [editPhone, setEditPhone] = useState(client.phone || client.phoneNumber || '');
  const [editCountry, setEditCountry] = useState(client.country || '');
  const [editRegion, setEditRegion] = useState(client.region || '');
  const [editTown, setEditTown] = useState(client.town || '');
  const [editTier, setEditTier] = useState<'individual' | 'business' | 'enterprise'>(client.accountTier);
  const [editDesc, setEditDesc] = useState(client.businessDescription || '');
  const [editReason, setEditReason] = useState('');

  const [noteInput, setNoteInput] = useState('');
  const [notes, setNotes] = useState(client.internalNotes || []);
  const [confirmAction, setConfirmAction] = useState<'verify' | 'reset' | null>(null);

  useEffect(() => {
    setEditName(client.name);
    setEditCompany(client.companyName || '');
    setEditPhone(client.phone || client.phoneNumber || '');
    setEditCountry(client.country || '');
    setEditRegion(client.region || '');
    setEditTown(client.town || '');
    setEditTier(client.accountTier);
    setEditDesc(client.businessDescription || '');
    setNotes(client.internalNotes || []);
    setActionMessage(null);
    setEditingProfile(false);
  }, [client.clientId]);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ events: HistoryEvent[] }>(
        `/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/history`
      );
      setHistory(res.events || []);
    } catch {
      setHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [client.clientId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleSyncAuth = async () => {
    setBusyAction('sync');
    setActionMessage(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        authUser: {
          emailVerified: boolean;
          lastSignInTime?: string;
          disabled: boolean;
          checkedAt: string;
        };
      }>(`/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/sync-auth-status`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      onClientPatched({
        emailVerified: res.authUser.emailVerified,
        emailVerifiedSyncedAt: res.authUser.checkedAt,
        authDisabled: res.authUser.disabled,
        ...(res.authUser.lastSignInTime ? { lastLoginAt: res.authUser.lastSignInTime } : {}),
      });
      setActionMessage({
        type: 'ok',
        text: `Live Firebase Auth synced: Email is ${res.authUser.emailVerified ? 'VERIFIED' : 'NOT VERIFIED'}${res.authUser.lastSignInTime ? ` · Last sign-in ${new Date(res.authUser.lastSignInTime).toLocaleString()}` : ''}.`,
      });
      void loadHistory();
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to sync Firebase Auth status.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResendVerification = async (reason?: string) => {
    setBusyAction('verify');
    setActionMessage(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        sent: boolean;
        alreadyVerified: boolean;
        emailVerified: boolean;
        status: string;
        provider: string;
        providerMessageId?: string;
        message: string;
      }>(`/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/resend-verification`, {
        method: 'POST',
        body: JSON.stringify({
          reason: reason?.trim() || 'Manual administrator verification resend',
        }),
      });
      if (res.alreadyVerified) {
        onClientPatched({ emailVerified: true });
        setActionMessage({ type: 'warn', text: res.message });
      } else {
        onClientPatched({
          emailVerified: false,
          lastVerificationSentAt: new Date().toISOString(),
          lastVerificationStatus: res.status,
          lastVerificationProvider: res.provider,
          lastVerificationMessageId: res.providerMessageId,
        });
        setActionMessage({ type: 'ok', text: res.message });
      }
      onFeedback({ type: 'ok', text: res.message });
      void loadHistory();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resend Firebase verification email.';
      setActionMessage({ type: 'err', text: msg });
      onFeedback({ type: 'err', text: msg });
      void loadHistory();
    } finally {
      setBusyAction(null);
    }
  };

  const handlePasswordReset = async (reason?: string) => {
    setBusyAction('reset');
    setActionMessage(null);
    try {
      const res = await apiFetch<{ message: string }>(
        `/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/send-password-reset`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: reason?.trim() || 'Manual administrator password reset link',
          }),
        }
      );
      setActionMessage({ type: 'ok', text: res.message });
      onFeedback({ type: 'ok', text: res.message });
      void loadHistory();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send password reset email.';
      setActionMessage({ type: 'err', text: msg });
      onFeedback({ type: 'err', text: msg });
      void loadHistory();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editReason.trim().length < 3) {
      setActionMessage({ type: 'err', text: 'Provide a brief reason for editing this profile.' });
      return;
    }
    setBusyAction('profile');
    setActionMessage(null);
    try {
      await apiFetch(`/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/profile`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          companyName: editCompany.trim(),
          phone: editPhone.trim(),
          country: editCountry.trim(),
          region: editRegion.trim(),
          town: editTown.trim(),
          accountTier: editTier,
          businessDescription: editDesc.trim(),
          reason: editReason.trim(),
        }),
      });
      onClientPatched({
        name: editName.trim(),
        companyName: editCompany.trim(),
        phone: editPhone.trim(),
        phoneNumber: editPhone.trim(),
        country: editCountry.trim(),
        region: editRegion.trim(),
        town: editTown.trim(),
        accountTier: editTier,
        businessDescription: editDesc.trim(),
      });
      setEditingProfile(false);
      setEditReason('');
      setActionMessage({ type: 'ok', text: 'Client profile updated and recorded in audit logs.' });
      void loadHistory();
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save client profile.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (noteInput.trim().length < 3) return;
    setBusyAction('note');
    setActionMessage(null);
    try {
      const res = await apiFetch<{
        internalNotes: NonNullable<ClientAccount['internalNotes']>;
      }>(`/api/v1/admin/clients/${encodeURIComponent(client.clientId)}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note: noteInput.trim() }),
      });
      setNotes(res.internalNotes || []);
      onClientPatched({ internalNotes: res.internalNotes || [] });
      setNoteInput('');
      setActionMessage({ type: 'ok', text: 'Internal note added and logged.' });
      void loadHistory();
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save internal note.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="mt-5 space-y-5 border-t border-slate-200 pt-5">
      {/* Firebase Authentication & Email Verification Controls */}
      <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#102B50]">
              Firebase Authentication &amp; Verification
            </h4>
            <p className="mt-0.5 text-[11px] text-[#75869D]">
              Firebase Auth is the single authority for email verification. Firestore never overrides it.
            </p>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
              client.emailVerified === true
                ? 'bg-emerald-100 text-[#15966B]'
                : 'bg-amber-100 text-[#B7791F]'
            }`}
          >
            {client.emailVerified === true ? 'VERIFIED' : 'UNVERIFIED'}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {canApproveOrVerify ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setConfirmAction('verify')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-[#102B50] hover:bg-[#172B46] rounded-md disabled:opacity-60"
            >
              <MailCheck className="w-3.5 h-3.5" />
              {busyAction === 'verify' ? 'Checking & Sending...' : 'RESEND VERIFICATION EMAIL'}
            </button>
          ) : null}

          {canEdit ? (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => setConfirmAction('reset')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#172B46] bg-white border border-slate-300 hover:bg-slate-50 rounded-md disabled:opacity-60"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {busyAction === 'reset' ? 'Sending...' : 'Send Password Reset'}
            </button>
          ) : null}

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleSyncAuth()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#1265C8] bg-[#E9F2FF] hover:bg-blue-100 rounded-md disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'sync' ? 'animate-spin' : ''}`} />
            Refresh Auth Status
          </button>

          {canEdit ? (
            <button
              type="button"
              onClick={() => setEditingProfile((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#172B46] bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Edit3 className="w-3.5 h-3.5" />
              {editingProfile ? 'Cancel Edit' : 'Edit Profile'}
            </button>
          ) : null}
        </div>

        {client.lastVerificationSentAt ? (
          <p className="text-[11px] text-[#546881]">
            Last verification email attempt: <strong>{client.lastVerificationStatus || 'unknown'}</strong> via{' '}
            {client.lastVerificationProvider || 'provider'} on{' '}
            {new Date(client.lastVerificationSentAt).toLocaleString()}
            {client.lastVerificationMessageId ? ` (Ref: ${client.lastVerificationMessageId})` : ''}
          </p>
        ) : null}

        {actionMessage ? (
          <div
            className={`p-2.5 rounded border text-xs flex items-start gap-2 ${
              actionMessage.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
                : actionMessage.type === 'warn'
                ? 'bg-amber-50 border-amber-200 text-[#B7791F]'
                : 'bg-red-50 border-red-200 text-[#D34552]'
            }`}
          >
            {actionMessage.type === 'err' ? <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" /> : null}
            <div className="space-y-1.5">
              <p>{actionMessage.text}</p>
              {actionMessage.type === 'err' &&
              /FIREBASE_PROJECT_ID|FIREBASE_SERVICE_ACCOUNT_JSON|roles\/firebaseauth\.admin/i.test(actionMessage.text) ? (
                <p className="text-[11px] text-[#7A271A]">
                  Required Vercel Environment Variables (server-side only, never prefix with <code>VITE_</code>):{' '}
                  <code>FIREBASE_PROJECT_ID</code>, <code>FIREBASE_CLIENT_EMAIL</code>,{' '}
                  <code>FIREBASE_PRIVATE_KEY</code> — or <code>FIREBASE_SERVICE_ACCOUNT_JSON</code>. Grant{' '}
                  <code>roles/firebaseauth.admin</code> to that service account, then redeploy.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Edit Permitted Profile Form */}
      {editingProfile && canEdit ? (
        <form onSubmit={handleSaveProfile} className="rounded-lg border border-slate-200 p-4 space-y-3 text-xs">
          <h4 className="font-semibold text-[#172B46]">Edit Permitted Client Profile Fields</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[#75869D]">Full Name</span>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Company Name</span>
              <input
                type="text"
                value={editCompany}
                onChange={(e) => setEditCompany(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Phone Number</span>
              <input
                type="text"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Account Tier</span>
              <select
                value={editTier}
                onChange={(e) => setEditTier(e.target.value as typeof editTier)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded bg-white"
              >
                <option value="individual">Individual</option>
                <option value="business">Business</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[#75869D]">Country</span>
              <input
                type="text"
                value={editCountry}
                onChange={(e) => setEditCountry(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block">
              <span className="text-[#75869D]">Town / Region</span>
              <input
                type="text"
                value={editTown}
                onChange={(e) => setEditTown(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="text-[#75869D]">Business Description</span>
              <textarea
                rows={2}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
            <label className="block sm:col-span-2">
              <span className="text-[#75869D]">Required Audit Reason</span>
              <input
                type="text"
                required
                minLength={3}
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="Reason for updating client profile..."
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-200 rounded"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={busyAction === 'profile'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-white bg-[#1265C8] rounded disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              {busyAction === 'profile' ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      ) : null}

      {/* Internal Administrative Notes */}
      <div className="space-y-2.5">
        <h4 className="typo-card-heading text-[#75869D]">
          Internal Administrative Notes ({notes.length})
        </h4>
        {canEdit || canApproveOrVerify ? (
          <form onSubmit={handleAddNote} className="flex gap-2">
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Add an internal note (never visible to client)..."
              className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded"
            />
            <button
              type="submit"
              disabled={busyAction === 'note' || noteInput.trim().length < 3}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-[#172B46] rounded disabled:opacity-50"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              Add
            </button>
          </form>
        ) : null}
        {notes.length === 0 ? (
          <p className="text-xs text-[#75869D]">No internal notes recorded yet.</p>
        ) : (
          <div className="space-y-2 max-h-40 overflow-y-auto">
            {notes.map((n) => (
              <div key={n.noteId} className="p-2.5 rounded border border-slate-200 bg-slate-50 text-xs">
                <p className="text-[#172B46]">{n.body}</p>
                <p className="mt-1 text-[11px] text-[#75869D]">
                  {n.authorEmail} ({n.authorRole}) · {new Date(n.createdAt).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Verification & Activity Audit History */}
      <div className="space-y-2">
        <h4 className="typo-card-heading text-[#75869D]">
          Verification &amp; Account Action Audit Log ({history.length})
        </h4>
        {loadingHistory ? (
          <p className="text-xs text-[#75869D]">Loading audit log...</p>
        ) : history.length === 0 ? (
          <p className="text-xs text-[#75869D]">No administrative or verification actions logged yet.</p>
        ) : (
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {history.map((ev, idx) => (
              <div key={ev.eventId || idx} className="p-2.5 rounded border border-slate-200 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172B46]">{ev.action || 'ACTION'}</span>
                  <span
                    className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${
                      ev.result === 'failed' || ev.result === 'failure'
                        ? 'bg-red-100 text-[#D34552]'
                        : 'bg-emerald-100 text-[#15966B]'
                    }`}
                  >
                    {ev.result || 'recorded'}
                  </span>
                </div>
                {ev.reason ? <p className="mt-0.5 text-[#546881]">{ev.reason}</p> : null}
                {typeof ev.metadata?.providerMessageId === 'string' && ev.metadata.providerMessageId ? (
                  <p className="text-[11px] font-mono text-[#75869D]">
                    Provider Msg ID: {ev.metadata.providerMessageId}
                  </p>
                ) : null}
                <p className="mt-1 text-[11px] text-[#75869D]">
                  {ev.actorEmail || ev.actorId || 'system'} ·{' '}
                  {ev.createdAt ? new Date(ev.createdAt).toLocaleString() : '—'}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmModal
        open={confirmAction !== null}
        title={
          confirmAction === 'verify'
            ? 'Resend Firebase Verification Email?'
            : 'Send Client Password Reset Email?'
        }
        description={
          confirmAction === 'verify'
            ? `Check live Firebase Authentication status for ${client.email} and send a fresh verification link via the configured email provider if still unverified. This action is audited and never marks the email verified automatically.`
            : `Generate and dispatch a password reset link to ${client.email} through Firebase Authentication and the configured email provider. This action is audited.`
        }
        confirmLabel={
          confirmAction === 'verify' ? 'Send Verification Email' : 'Send Reset Email'
        }
        requireReason={false}
        onCancel={() => setConfirmAction(null)}
        onConfirm={async (reason) => {
          const mode = confirmAction;
          setConfirmAction(null);
          if (mode === 'verify') {
            await handleResendVerification(reason);
          } else if (mode === 'reset') {
            await handlePasswordReset(reason);
          }
        }}
      />
    </div>
  );
}
