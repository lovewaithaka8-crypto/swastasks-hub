import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox,
  LogOut,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { apiFetch } from '../../services/firestoreService';
import type { MessagingStatus } from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';

type NormalizedStatus = 'CONNECTED' | 'DISCONNECTED' | 'AUTHORIZATION REQUIRED' | 'ERROR';

interface GmailStatusData {
  status: string;
  connectedEmail: string | null;
  expectedEmail: string;
  authorizedAt: string | null;
  lastCheckedAt: string | null;
  lastSuccessfulSendAt: string | null;
  lastError: string | null;
}

interface PrimaryGmailOAuthPanelProps {
  isSuperAdmin: boolean;
  messaging: MessagingStatus | null;
  onStatusChanged?: () => void;
  onSyncInboxClick?: () => void;
}

function toDisplayStatus(raw?: string): NormalizedStatus {
  if (raw === 'connected') return 'CONNECTED';
  if (raw === 'auth_required') return 'AUTHORIZATION REQUIRED';
  if (raw === 'api_error' || raw === 'quota_exceeded' || raw === 'unavailable') return 'ERROR';
  return 'DISCONNECTED';
}

function statusPillClasses(st: NormalizedStatus): string {
  switch (st) {
    case 'CONNECTED':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'AUTHORIZATION REQUIRED':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'ERROR':
      return 'bg-red-50 text-red-700 border-red-200';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export function PrimaryGmailOAuthPanel({
  isSuperAdmin,
  messaging,
  onStatusChanged,
  onSyncInboxClick,
}: PrimaryGmailOAuthPanelProps) {
  const [gmail, setGmail] = useState<GmailStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [testRecipient, setTestRecipient] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const loadStatus = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ gmail: GmailStatusData }>('/api/v1/ai-mail/overview');
      setGmail(res.gmail || null);
    } catch {
      setGmail(null);
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; email?: string; error?: string } | undefined;
      if (!data?.type) return;
      if (data.type === 'SWAS_AI_MAIL_GMAIL_CONNECTED') {
        if (pollRef.current) window.clearInterval(pollRef.current);
        popupRef.current = null;
        setBusy(null);
        setFeedback({
          type: 'ok',
          text: `Authorized ${data.email || OFFICIAL_PLATFORM_EMAIL} via Gmail OAuth 2.0. Click Test Connection to confirm live token refresh.`,
        });
        void loadStatus();
        onStatusChanged?.();
      } else if (data.type === 'SWAS_AI_MAIL_GMAIL_ERROR') {
        if (pollRef.current) window.clearInterval(pollRef.current);
        popupRef.current = null;
        setBusy(null);
        setFeedback({
          type: 'err',
          text: data.error || 'Gmail OAuth authorization failed.',
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [loadStatus, onStatusChanged]);

  const handleConnect = async () => {
    setBusy('connect');
    setFeedback(null);
    try {
      const res = await apiFetch<{ url: string }>('/api/v1/ai-mail/gmail/auth-url');
      const popup = window.open(res.url, 'swas_primary_gmail_oauth', 'width=600,height=720');
      if (!popup) {
        setBusy(null);
        setFeedback({ type: 'warn', text: 'Browser blocked the Google popup. Allow popups and retry.' });
        return;
      }
      popupRef.current = popup;
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(() => {
        if (popup.closed) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          popupRef.current = null;
          setBusy(null);
          void loadStatus();
        }
      }, 600);
    } catch (err) {
      setBusy(null);
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to start Gmail OAuth.' });
    }
  };

  const handleTestConnection = async () => {
    setBusy('test');
    setFeedback(null);
    try {
      const res = await apiFetch<{ gmail: GmailStatusData }>('/api/v1/ai-mail/gmail/test', { method: 'POST' });
      setGmail(res.gmail);
      setFeedback({
        type: res.gmail.status === 'connected' ? 'ok' : 'warn',
        text:
          res.gmail.status === 'connected'
            ? `Gmail OAuth 2.0 verified for ${res.gmail.connectedEmail || OFFICIAL_PLATFORM_EMAIL}.`
            : res.gmail.lastError || 'Gmail OAuth requires authorization.',
      });
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Connection test failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleSendTestEmail = async () => {
    if (!testRecipient.trim()) {
      setFeedback({ type: 'warn', text: 'Enter a recipient email address to send a live test email.' });
      return;
    }
    setBusy('send_test');
    setFeedback(null);
    try {
      const res = await apiFetch<{ gmailMessageId: string; fromEmail: string }>('/api/v1/ai-mail/gmail/send-test', {
        method: 'POST',
        body: JSON.stringify({ toEmail: testRecipient.trim() }),
      });
      setFeedback({
        type: 'ok',
        text: `Test email accepted by Gmail API from ${res.fromEmail} (Message ID: ${res.gmailMessageId}).`,
      });
      void loadStatus();
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Test email send failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setConfirmDisconnect(false);
    setBusy('disconnect');
    setFeedback(null);
    try {
      const res = await apiFetch<{ gmail: GmailStatusData }>('/api/v1/ai-mail/gmail/disconnect', {
        method: 'POST',
      });
      setGmail(res.gmail);
      setFeedback({ type: 'ok', text: 'Gmail OAuth disconnected and encrypted refresh token removed.' });
      onStatusChanged?.();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Disconnect failed.' });
    } finally {
      setBusy(null);
    }
  };

  const displayStatus = toDisplayStatus(gmail?.status);
  const smtpAppPwConfigured = Boolean(
    (messaging as (MessagingStatus & { gmailAppPasswordConfigured?: boolean }) | null)?.gmailAppPasswordConfigured
  );
  const smtpAppPwValid = Boolean(
    (messaging as (MessagingStatus & { gmailAppPasswordFormatValid?: boolean }) | null)?.gmailAppPasswordFormatValid
  );
  const smtpPort =
    (messaging as (MessagingStatus & { gmailSmtpPort?: number }) | null)?.gmailSmtpPort || 587;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B1B32] text-emerald-300">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-[#172B46]">
              Primary Organization Gmail OAuth 2.0 (Gmail API)
            </h2>
            <p className="mt-0.5 text-xs text-[#75869D]">
              Official account: <strong className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_EMAIL}</strong>.
              OAuth 2.0 with encrypted server-side refresh tokens is the primary method; SMTP is fallback only.
            </p>
          </div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold shrink-0 ${statusPillClasses(displayStatus)}`}>
          <span
            className={`h-2 w-2 rounded-full ${
              displayStatus === 'CONNECTED'
                ? 'bg-emerald-500'
                : displayStatus === 'AUTHORIZATION REQUIRED'
                ? 'bg-amber-500'
                : displayStatus === 'ERROR'
                ? 'bg-red-500'
                : 'bg-slate-400'
            }`}
          />
          {loading ? 'CHECKING…' : displayStatus}
        </span>
      </div>

      {smtpAppPwConfigured && !smtpAppPwValid ? (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <div>
            <p className="font-semibold">SMTP Fallback Password Format Invalid (Cause of 535 Error)</p>
            <p className="mt-0.5">
              <code>GMAIL_APP_PASSWORD</code> is set, but it is <strong>not</strong> a 16-character Google App Password.
              Connect <strong>{OFFICIAL_PLATFORM_EMAIL}</strong> via Gmail OAuth 2.0 below (recommended) or replace{' '}
              <code>GMAIL_APP_PASSWORD</code> with a 16-character App Password from Google Account Security.
            </p>
          </div>
        </div>
      ) : null}

      {gmail?.lastError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <strong>Last Connection Notice:</strong> {gmail.lastError}
        </div>
      ) : null}

      {feedback ? (
        <div
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : feedback.type === 'warn'
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss message">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
        <div className="rounded-lg border border-slate-200 bg-[#F3F6FA] p-3">
          <p className="text-[#75869D]">Connected OAuth Account</p>
          <p className="mt-1 truncate font-mono font-semibold text-[#172B46]">
            {gmail?.connectedEmail || 'Not connected'}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-[#F3F6FA] p-3">
          <p className="text-[#75869D]">SMTP Fallback (smtp.gmail.com:{smtpPort})</p>
          <p className="mt-1 font-semibold text-[#172B46]">
            {!smtpAppPwConfigured
              ? 'Not configured'
              : smtpAppPwValid
              ? 'Valid 16-char App Password'
              : 'Invalid format (blocked)'}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-[#F3F6FA] p-3">
          <p className="text-[#75869D]">Last Successful OAuth Send</p>
          <p className="mt-1 font-semibold text-[#172B46]">
            {gmail?.lastSuccessfulSendAt ? new Date(gmail.lastSuccessfulSendAt).toLocaleString() : 'None yet'}
          </p>
        </div>
      </div>

      {isSuperAdmin ? (
        <div className="flex flex-col gap-3 pt-1 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={Boolean(busy)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#15966B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-60 cursor-pointer"
            >
              <Mail className="h-3.5 w-3.5" />
              {busy === 'connect'
                ? 'Waiting for Google…'
                : gmail?.connectedEmail
                ? 'Reconnect Gmail'
                : 'Connect Gmail'}
            </button>
            <button
              type="button"
              onClick={() => void handleTestConnection()}
              disabled={Boolean(busy)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#102B50] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#173d70] disabled:opacity-60 cursor-pointer"
            >
              {busy === 'test' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Test Connection
            </button>
            {onSyncInboxClick ? (
              <button
                type="button"
                onClick={onSyncInboxClick}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#172B46] hover:bg-slate-50 cursor-pointer"
              >
                <Inbox className="h-3.5 w-3.5 text-[#1265C8]" />
                Sync Inbox
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setConfirmDisconnect(true)}
              disabled={Boolean(busy) || !gmail?.connectedEmail}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Disconnect Gmail
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="email"
              value={testRecipient}
              onChange={(e) => setTestRecipient(e.target.value)}
              placeholder="test@example.com"
              aria-label="Test email recipient"
              className="w-48 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-[#172B46]"
            />
            <button
              type="button"
              onClick={() => void handleSendTestEmail()}
              disabled={Boolean(busy) || !testRecipient.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1265C8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0e4f9e] disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              {busy === 'send_test' ? 'Sending…' : 'Send Test'}
            </button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-[#75869D]">
          Only Super Administrators can connect, reconnect, or disconnect the primary organization Gmail OAuth 2.0 session.
        </p>
      )}

      <ConfirmModal
        open={confirmDisconnect}
        title="Disconnect Organization Gmail OAuth?"
        description="This revokes and removes the encrypted server-side refresh token for SWAS TASKS. Outbound OAuth sending will stop until reconnected."
        confirmLabel="Disconnect Gmail"
        danger
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => void handleDisconnect()}
      />
    </div>
  );
}
