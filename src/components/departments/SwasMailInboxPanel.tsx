import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Download,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Reply,
  Search,
  Send,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  downloadMailAttachmentApi,
  fetchMailInboxApi,
  fetchMailMessageDetailApi,
  forwardMailMessageApi,
  replyMailMessageApi,
  syncMailInboxApi,
  updateMailLabelsApi,
} from '../../services/firestoreService';
import {
  connectGoogleMailAccount,
  getGmailAccessTokenForEmail,
  useGmailAccounts,
} from '../../services/gmailOAuth';
import type {
  MailAccountRecord,
  MailInboxAttachment,
  MailInboxDetail,
  MailInboxMessage,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';

interface SwasMailInboxPanelProps {
  accounts: MailAccountRecord[];
  initialAccountEmail?: string;
  canSend: boolean;
  onRefreshAccounts?: () => void;
  onOpenAccountsTab?: () => void;
}

const FOLDERS: Array<{ id: string; label: string }> = [
  { id: 'INBOX', label: 'Inbox' },
  { id: 'UNREAD', label: 'Unread' },
  { id: 'STARRED', label: 'Starred' },
  { id: 'SENT', label: 'Sent' },
  { id: 'TRASH', label: 'Trash' },
  { id: 'ALL', label: 'All Mail' },
];

export function SwasMailInboxPanel({
  accounts,
  initialAccountEmail,
  canSend,
  onRefreshAccounts,
  onOpenAccountsTab,
}: SwasMailInboxPanelProps) {
  const gmailAccounts = useGmailAccounts();
  const [selectedAccountEmail, setSelectedAccountEmail] = useState<string>(
    initialAccountEmail || 'all'
  );
  const [folder, setFolder] = useState<string>('INBOX');
  const [searchQuery, setSearchQuery] = useState('');
  const [messages, setMessages] = useState<MailInboxMessage[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [selectedMessage, setSelectedMessage] = useState<MailInboxMessage | null>(null);
  const [messageDetail, setMessageDetail] = useState<MailInboxDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [bodyViewMode, setBodyViewMode] = useState<'html' | 'text'>('html');
  const [downloadingAttId, setDownloadingAttId] = useState<string | null>(null);

  // Reply / Forward drawer state
  const [composeAction, setComposeAction] = useState<'reply' | 'forward' | null>(null);
  const [actionFromEmail, setActionFromEmail] = useState('');
  const [actionToEmail, setActionToEmail] = useState('');
  const [actionCcEmails, setActionCcEmails] = useState('');
  const [actionSubject, setActionSubject] = useState('');
  const [actionBodyText, setActionBodyText] = useState('');
  const [sendingAction, setSendingAction] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(
    null
  );

  useEffect(() => {
    if (initialAccountEmail) {
      setSelectedAccountEmail(initialAccountEmail);
    }
  }, [initialAccountEmail]);

  const loadInbox = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await fetchMailInboxApi({
        accountEmail: selectedAccountEmail === 'all' ? undefined : selectedAccountEmail,
        folder,
        q: searchQuery.trim() || undefined,
      });
      setMessages(data.messages || []);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load inbox messages.',
      });
    } finally {
      setLoadingList(false);
    }
  }, [selectedAccountEmail, folder, searchQuery]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const handleOpenMessage = async (msg: MailInboxMessage) => {
    setSelectedMessage(msg);
    setMessageDetail(null);
    setComposeAction(null);
    setBodyViewMode('html');
    setLoadingDetail(true);
    setFeedback(null);
    try {
      const res = await fetchMailMessageDetailApi(msg.gmailMessageId, msg.accountEmail);
      setMessageDetail(res.message);
    } catch (err) {
      setFeedback({
        type: 'warn',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to fetch full message body from Gmail API. Reconnect the Google account if needed.',
      });
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSyncSelectedInbox = async () => {
    const targetEmail =
      selectedAccountEmail !== 'all'
        ? selectedAccountEmail
        : accounts.find((a) => getGmailAccessTokenForEmail(a.email))?.email ||
          accounts[0]?.email;

    if (!targetEmail) {
      setFeedback({
        type: 'warn',
        text: 'Connect a Google account first before syncing inbox.',
      });
      return;
    }

    if (!getGmailAccessTokenForEmail(targetEmail)) {
      setFeedback({
        type: 'warn',
        text: `Browser OAuth session for ${targetEmail} has expired or is not active. Click Reconnect to authorize live Gmail API sync.`,
      });
      return;
    }

    setSyncing(true);
    setFeedback(null);
    try {
      const res = await syncMailInboxApi({
        accountEmail: targetEmail,
        maxResults: 25,
        labelId: folder === 'INBOX' || folder === 'SENT' || folder === 'TRASH' ? folder : undefined,
      });
      setFeedback({
        type: 'ok',
        text: `Synced ${res.syncedCount} message(s) for ${targetEmail}.`,
      });
      await loadInbox();
      onRefreshAccounts?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Inbox sync failed.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleReconnectAccount = async (email: string) => {
    setFeedback(null);
    try {
      const existing = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
      await connectGoogleMailAccount({
        loginHint: email,
        label: existing?.label,
        departments: existing?.departments,
      });
      setFeedback({
        type: 'ok',
        text: `Reconnected Google account ${email}.`,
      });
      onRefreshAccounts?.();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Reconnection failed.',
      });
    }
  };

  const handleToggleRead = async (msg: MailInboxMessage) => {
    try {
      const res = await updateMailLabelsApi(msg.gmailMessageId, {
        accountEmail: msg.accountEmail,
        ...(msg.isUnread ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }),
      });
      setMessages((prev) => prev.map((m) => (m.inboxId === msg.inboxId ? res.message : m)));
      if (selectedMessage?.inboxId === msg.inboxId) {
        setSelectedMessage(res.message);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update read status.',
      });
    }
  };

  const handleToggleStar = async (msg: MailInboxMessage) => {
    try {
      const res = await updateMailLabelsApi(msg.gmailMessageId, {
        accountEmail: msg.accountEmail,
        ...(msg.isStarred ? { removeLabelIds: ['STARRED'] } : { addLabelIds: ['STARRED'] }),
      });
      setMessages((prev) => prev.map((m) => (m.inboxId === msg.inboxId ? res.message : m)));
      if (selectedMessage?.inboxId === msg.inboxId) {
        setSelectedMessage(res.message);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update star status.',
      });
    }
  };

  const handleArchiveWithConfirm = (msg: MailInboxMessage) => {
    setConfirmState({
      title: 'Archive Email',
      description: `Remove "${msg.subject}" from ${msg.accountEmail} Inbox? You can still view it under All Mail.`,
      confirmLabel: 'Archive Email',
      onConfirm: async () => {
        const res = await updateMailLabelsApi(msg.gmailMessageId, {
          accountEmail: msg.accountEmail,
          removeLabelIds: ['INBOX'],
        });
        setMessages((prev) =>
          folder === 'INBOX'
            ? prev.filter((m) => m.inboxId !== msg.inboxId)
            : prev.map((m) => (m.inboxId === msg.inboxId ? res.message : m))
        );
        if (selectedMessage?.inboxId === msg.inboxId && folder === 'INBOX') {
          setSelectedMessage(null);
          setMessageDetail(null);
        }
        setConfirmState(null);
        setFeedback({ type: 'ok', text: 'Email archived.' });
      },
    });
  };

  const handleTrashWithConfirm = (msg: MailInboxMessage) => {
    setConfirmState({
      title: 'Move Email to Trash',
      description: `Move "${msg.subject}" (${msg.fromEmail}) in ${msg.accountEmail} to Gmail Trash?`,
      confirmLabel: 'Move to Trash',
      danger: true,
      onConfirm: async () => {
        await updateMailLabelsApi(msg.gmailMessageId, {
          accountEmail: msg.accountEmail,
          moveToTrash: true,
        });
        setMessages((prev) => prev.filter((m) => m.inboxId !== msg.inboxId));
        if (selectedMessage?.inboxId === msg.inboxId) {
          setSelectedMessage(null);
          setMessageDetail(null);
        }
        setConfirmState(null);
        setFeedback({ type: 'warn', text: 'Email moved to Trash.' });
      },
    });
  };

  const openReplyOrForward = (mode: 'reply' | 'forward') => {
    if (!selectedMessage) return;
    const base = messageDetail || selectedMessage;
    setComposeAction(mode);
    setActionFromEmail(selectedMessage.accountEmail);
    setActionCcEmails('');
    if (mode === 'reply') {
      setActionToEmail(base.replyTo || base.fromEmail || '');
      setActionSubject(
        /^re:/i.test(base.subject || '') ? base.subject : `Re: ${base.subject || '(No Subject)'}`
      );
      setActionBodyText('');
    } else {
      setActionToEmail('');
      setActionSubject(
        /^fwd:/i.test(base.subject || '') ? base.subject : `Fwd: ${base.subject || '(No Subject)'}`
      );
      const quoteHeader = `\n\n---------- Forwarded message ---------\nFrom: ${base.from}\nDate: ${base.dateHeader || base.syncedAt}\nSubject: ${base.subject}\nTo: ${(base.to || []).join(', ')}\n\n`;
      const plainQuote =
        messageDetail?.textBody || selectedMessage.snippet || '';
      setActionBodyText(`${quoteHeader}${plainQuote}`);
    }
  };

  const handleSubmitReplyOrForward = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMessage || !composeAction) return;
    if (!actionToEmail.trim() || !actionSubject.trim() || !actionBodyText.trim()) {
      setFeedback({ type: 'err', text: 'Recipient email, subject, and message body are required.' });
      return;
    }

    const fromEmail = actionFromEmail.trim().toLowerCase();
    if (!getGmailAccessTokenForEmail(fromEmail)) {
      setFeedback({
        type: 'err',
        text: `Google OAuth session for ${fromEmail} is not active. Reconnect ${fromEmail} before sending.`,
      });
      return;
    }

    const ccList = actionCcEmails
      .split(/[,;\n]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    setConfirmState({
      title: composeAction === 'reply' ? 'Confirm Gmail Reply' : 'Confirm Email Forward',
      description: `${composeAction === 'reply' ? 'Send reply' : 'Forward message'} from ${fromEmail} to ${actionToEmail.trim()} with subject "${actionSubject.trim()}"?`,
      confirmLabel: composeAction === 'reply' ? 'Send Reply' : 'Forward Email',
      onConfirm: async () => {
        setSendingAction(true);
        try {
          const payload = {
            accountEmail: fromEmail,
            toEmail: actionToEmail.trim(),
            ccEmails: ccList.length > 0 ? ccList : undefined,
            subject: actionSubject.trim(),
            bodyText: actionBodyText.trim(),
          };
          const res =
            composeAction === 'reply'
              ? await replyMailMessageApi(selectedMessage.gmailMessageId, payload)
              : await forwardMailMessageApi(selectedMessage.gmailMessageId, payload);
          setFeedback({ type: 'ok', text: res.detail || 'Email sent via Gmail API.' });
          setComposeAction(null);
          setConfirmState(null);
        } catch (err) {
          setConfirmState(null);
          setFeedback({
            type: 'err',
            text: err instanceof Error ? err.message : 'Failed to send Gmail message.',
          });
        } finally {
          setSendingAction(false);
        }
      },
    });
  };

  const handleDownloadAttachment = async (att: MailInboxAttachment) => {
    if (!selectedMessage) return;
    setDownloadingAttId(att.attachmentId);
    try {
      await downloadMailAttachmentApi({
        messageId: selectedMessage.gmailMessageId,
        attachmentId: att.attachmentId,
        accountEmail: selectedMessage.accountEmail,
        filename: att.filename,
        mimeType: att.mimeType,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : `Unable to download ${att.filename}.`,
      });
    } finally {
      setDownloadingAttId(null);
    }
  };

  const selectedAccountRecord = useMemo(
    () =>
      selectedAccountEmail === 'all'
        ? null
        : accounts.find((a) => a.email.toLowerCase() === selectedAccountEmail.toLowerCase()) || null,
    [accounts, selectedAccountEmail]
  );

  const selectedAccountHasToken = useMemo(() => {
    if (selectedAccountEmail !== 'all') {
      return Boolean(gmailAccounts.sessions[selectedAccountEmail.toLowerCase()]?.accessToken);
    }
    return accounts.some((a) => Boolean(gmailAccounts.sessions[a.email.toLowerCase()]?.accessToken));
  }, [accounts, gmailAccounts.sessions, selectedAccountEmail]);

  const activeComposeSenderHasToken = Boolean(
    actionFromEmail && gmailAccounts.sessions[actionFromEmail.toLowerCase()]?.accessToken
  );

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Account Switcher, Folder Filter, Search, Sync */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedAccountEmail}
              onChange={(e) => {
                setSelectedAccountEmail(e.target.value);
                setSelectedMessage(null);
                setMessageDetail(null);
              }}
              aria-label="Filter inbox by connected Google account"
              className="px-3 py-2 typo-meta font-medium border border-slate-300 rounded-md bg-white text-[#172B46]"
            >
              <option value="all">All Connected Accounts ({accounts.length})</option>
              {accounts.map((acc) => {
                const active = Boolean(gmailAccounts.sessions[acc.email.toLowerCase()]?.accessToken);
                return (
                  <option key={acc.accountId} value={acc.email}>
                    {acc.label} &lt;{acc.email}&gt; {active ? '• Active' : '• Reconnect Needed'}
                  </option>
                );
              })}
            </select>

            {selectedAccountRecord && !selectedAccountHasToken ? (
              <button
                type="button"
                onClick={() => void handleReconnectAccount(selectedAccountRecord.email)}
                className="inline-flex items-center gap-1.5 px-3 py-2 typo-small font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reconnect {selectedAccountRecord.email}
              </button>
            ) : null}

            {accounts.length === 0 && onOpenAccountsTab ? (
              <button
                type="button"
                onClick={onOpenAccountsTab}
                className="inline-flex items-center gap-1.5 px-3 py-2 typo-small font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
              >
                Connect Google Account
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search sender, subject, snippet..."
                className="pl-8 pr-3 py-1.5 typo-input border border-slate-300 rounded-md w-64"
              />
            </div>

            <button
              type="button"
              disabled={syncing || accounts.length === 0}
              onClick={() => void handleSyncSelectedInbox()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 typo-meta font-semibold text-white bg-[#102B50] hover:bg-[#172B46] rounded-md disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing Gmail...' : 'Sync Inbox'}
            </button>
          </div>
        </div>

        {/* Folder Pills */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {FOLDERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFolder(f.id)}
              className={`px-3 py-1 typo-small font-medium rounded-md border transition-colors ${
                folder === f.id
                  ? 'bg-[#1265C8] text-white border-[#1265C8]'
                  : 'bg-[#F3F6FA] text-[#172B46] border-slate-200 hover:bg-slate-200/70'
              }`}
            >
              {f.label}
            </button>
          ))}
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
          <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss notice">
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : null}

      {/* Split Pane: Message List & Reader */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Message List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col max-h-[700px]">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFC]">
            <span className="typo-small font-semibold text-[#172B46] inline-flex items-center gap-1.5">
              <Inbox className="w-3.5 h-3.5 text-[#1265C8]" />
              {FOLDERS.find((f) => f.id === folder)?.label} ({messages.length})
            </span>
            {loadingList ? (
              <span className="typo-small text-[#75869D]">Refreshing...</span>
            ) : null}
          </div>

          {messages.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No Synced Emails in Folder"
                description={
                  accounts.length === 0
                    ? 'Connect a Google Account to sync incoming messages.'
                    : 'Click Sync Inbox above to pull the latest messages from Gmail.'
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-slate-100 overflow-y-auto flex-1">
              {messages.map((msg) => {
                const isSelected = selectedMessage?.inboxId === msg.inboxId;
                return (
                  <div
                    key={msg.inboxId}
                    onClick={() => void handleOpenMessage(msg)}
                    className={`p-3.5 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#E9F2FF]/70 border-l-4 border-l-[#1265C8]'
                        : msg.isUnread
                        ? 'bg-white hover:bg-[#F3F6FA]'
                        : 'bg-[#FAFCFF] hover:bg-[#F3F6FA]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {msg.isUnread ? (
                          <span
                            className="w-2 h-2 rounded-full bg-[#1265C8] shrink-0"
                            title="Unread"
                          />
                        ) : null}
                        <p
                          className={`typo-meta truncate ${
                            msg.isUnread ? 'font-bold text-[#172B46]' : 'font-medium text-[#172B46]'
                          }`}
                        >
                          {msg.fromName || msg.fromEmail || msg.from}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {msg.hasAttachments ? (
                          <Paperclip className="w-3.5 h-3.5 text-[#75869D]" />
                        ) : null}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleStar(msg);
                          }}
                          title={msg.isStarred ? 'Remove star' : 'Star message'}
                          className="p-0.5 text-[#75869D] hover:text-amber-500"
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              msg.isStarred ? 'fill-amber-400 text-amber-500' : ''
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    <p
                      className={`typo-small truncate mt-0.5 ${
                        msg.isUnread ? 'font-semibold text-[#172B46]' : 'text-[#172B46]'
                      }`}
                    >
                      {msg.subject || '(No Subject)'}
                    </p>
                    <p className="text-xs text-[#75869D] line-clamp-2 mt-0.5">{msg.snippet}</p>
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px] text-[#75869D]">
                      <span className="font-mono truncate">{msg.accountEmail}</span>
                      <span className="tabular-nums shrink-0">
                        {new Date(msg.internalDateMs || msg.syncedAt).toLocaleString()}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Message Reader & Thread Reply/Forward Pane */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col min-h-[520px] max-h-[700px]">
          {!selectedMessage ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
              <Mail className="w-9 h-9 text-[#75869D]/60" />
              <h3 className="typo-card-heading text-[#172B46]">Select an Email to Read</h3>
              <p className="typo-meta text-[#75869D] max-w-sm">
                Choose any synced message from the inbox list to read its content, download
                attachments, or reply and forward via your connected Google accounts.
              </p>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Message Header & Toolbar */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-200 pb-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-[#E9F2FF] text-[11px] font-mono font-semibold text-[#1265C8]">
                      Mailbox: {selectedMessage.accountEmail}
                    </span>
                    <StatusText
                      status={
                        gmailAccounts.sessions[selectedMessage.accountEmail.toLowerCase()]?.accessToken
                          ? 'connected'
                          : 'warning'
                      }
                      label={
                        gmailAccounts.sessions[selectedMessage.accountEmail.toLowerCase()]?.accessToken
                          ? 'Session Active'
                          : 'Reconnect Needed for Live Actions'
                      }
                    />
                  </div>
                  <h2 className="typo-card-heading text-[#172B46] text-lg">
                    {selectedMessage.subject || '(No Subject)'}
                  </h2>
                  <p className="typo-meta text-[#172B46]">
                    From: <span className="font-semibold">{selectedMessage.from}</span>
                  </p>
                  <p className="typo-small text-[#75869D]">
                    To: {(selectedMessage.to || []).join(', ') || selectedMessage.accountEmail} ·{' '}
                    {new Date(selectedMessage.internalDateMs || selectedMessage.syncedAt).toLocaleString()}
                  </p>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {canSend ? (
                    <>
                      <button
                        type="button"
                        onClick={() => openReplyOrForward('reply')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                      >
                        <Reply className="w-3.5 h-3.5" />
                        Reply
                      </button>
                      <button
                        type="button"
                        onClick={() => openReplyOrForward('forward')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-medium text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md"
                      >
                        <Forward className="w-3.5 h-3.5" />
                        Forward
                      </button>
                    </>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => void handleToggleRead(selectedMessage)}
                    title={selectedMessage.isUnread ? 'Mark as Read' : 'Mark as Unread'}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-medium text-[#172B46] border border-slate-200 hover:bg-[#F3F6FA] rounded-md"
                  >
                    <MailOpen className="w-3.5 h-3.5" />
                    {selectedMessage.isUnread ? 'Mark Read' : 'Mark Unread'}
                  </button>

                  {!selectedMessage.isTrash ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleArchiveWithConfirm(selectedMessage)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-medium text-[#172B46] border border-slate-200 hover:bg-[#F3F6FA] rounded-md"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        Archive
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTrashWithConfirm(selectedMessage)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 typo-small font-medium text-[#D34552] border border-[#D34552]/30 hover:bg-red-50 rounded-md"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Trash
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              {/* Attachments */}
              {(messageDetail?.attachments || selectedMessage.attachments || []).length > 0 ? (
                <div className="space-y-1.5">
                  <p className="typo-small font-semibold text-[#172B46]">Attachments</p>
                  <div className="flex flex-wrap gap-2">
                    {(messageDetail?.attachments || selectedMessage.attachments || []).map((att) => (
                      <button
                        key={att.attachmentId}
                        type="button"
                        disabled={downloadingAttId === att.attachmentId}
                        onClick={() => void handleDownloadAttachment(att)}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-[#F3F6FA] hover:bg-[#E9F2FF] border border-slate-200 typo-small text-[#172B46] disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5 text-[#1265C8]" />
                        <span>{att.filename}</span>
                        <span className="text-[11px] text-[#75869D]">
                          ({Math.max(1, Math.round(att.sizeBytes / 1024))} KB)
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Inline Reply / Forward Drawer */}
              {composeAction ? (
                <form
                  onSubmit={handleSubmitReplyOrForward}
                  className="bg-[#F8FAFC] border border-[#1265C8]/30 rounded-lg p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="typo-card-heading text-[#172B46]">
                      {composeAction === 'reply' ? 'Reply in Thread' : 'Forward Message'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setComposeAction(null)}
                      aria-label="Close reply drawer"
                    >
                      <X className="w-4 h-4 text-[#75869D]" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block typo-label text-[#172B46] mb-1">Send From Account</label>
                      <select
                        value={actionFromEmail}
                        onChange={(e) => setActionFromEmail(e.target.value)}
                        className="w-full px-3 py-1.5 typo-meta border border-slate-300 rounded-md bg-white"
                      >
                        {accounts.map((acc) => {
                          const hasTok = Boolean(gmailAccounts.sessions[acc.email.toLowerCase()]?.accessToken);
                          return (
                            <option key={acc.accountId} value={acc.email}>
                              {acc.label} &lt;{acc.email}&gt; {hasTok ? '(Active)' : '(Expired)'}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div>
                      <label className="block typo-label text-[#172B46] mb-1">To Email</label>
                      <input
                        type="email"
                        required
                        value={actionToEmail}
                        onChange={(e) => setActionToEmail(e.target.value)}
                        placeholder="recipient@example.com"
                        className="w-full px-3 py-1.5 typo-input border border-slate-300 rounded-md bg-white"
                      />
                    </div>
                  </div>

                  {!activeComposeSenderHasToken ? (
                    <div className="p-2.5 rounded bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-[#8A5D00]">
                      <span>
                        OAuth session expired for <strong className="font-mono">{actionFromEmail}</strong>.
                        Reconnect to authorize sending.
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleReconnectAccount(actionFromEmail)}
                        className="px-2.5 py-1 rounded bg-[#1265C8] text-white font-semibold"
                      >
                        Reconnect {actionFromEmail}
                      </button>
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block typo-label text-[#172B46] mb-1">Subject</label>
                      <input
                        type="text"
                        required
                        value={actionSubject}
                        onChange={(e) => setActionSubject(e.target.value)}
                        className="w-full px-3 py-1.5 typo-input border border-slate-300 rounded-md bg-white"
                      />
                    </div>
                    <div>
                      <label className="block typo-label text-[#172B46] mb-1">CC (Optional)</label>
                      <input
                        type="text"
                        value={actionCcEmails}
                        onChange={(e) => setActionCcEmails(e.target.value)}
                        placeholder="cc1@example.com, cc2@example.com"
                        className="w-full px-3 py-1.5 typo-input border border-slate-300 rounded-md bg-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">Message</label>
                    <textarea
                      rows={5}
                      required
                      value={actionBodyText}
                      onChange={(e) => setActionBodyText(e.target.value)}
                      placeholder="Write your reply..."
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setComposeAction(null)}
                      className="px-3 py-1.5 typo-meta text-[#172B46] bg-white border border-slate-300 rounded-md"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={sendingAction || !activeComposeSenderHasToken}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 typo-meta font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {composeAction === 'reply' ? 'Send Reply' : 'Forward Email'}
                    </button>
                  </div>
                </form>
              ) : null}

              {/* Message Body Viewer */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="typo-small font-semibold text-[#172B46]">Message Content</span>
                  <div className="inline-flex rounded border border-slate-200 bg-[#F3F6FA] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setBodyViewMode('html')}
                      className={`px-2.5 py-0.5 rounded font-medium ${
                        bodyViewMode === 'html' ? 'bg-white text-[#1265C8]' : 'text-[#75869D]'
                      }`}
                    >
                      HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => setBodyViewMode('text')}
                      className={`px-2.5 py-0.5 rounded font-medium ${
                        bodyViewMode === 'text' ? 'bg-white text-[#1265C8]' : 'text-[#75869D]'
                      }`}
                    >
                      Plain Text
                    </button>
                  </div>
                </div>

                {loadingDetail ? (
                  <div className="p-6 text-center typo-meta text-[#75869D] bg-[#F8FAFC] border border-slate-200 rounded-md">
                    Loading full email body from Gmail...
                  </div>
                ) : bodyViewMode === 'html' && messageDetail?.sanitizedHtmlBody ? (
                  <iframe
                    title={`Email ${selectedMessage.gmailMessageId}`}
                    sandbox=""
                    srcDoc={messageDetail.sanitizedHtmlBody}
                    className="w-full h-[360px] border border-slate-200 rounded-md bg-white"
                  />
                ) : (
                  <pre className="p-4 bg-[#F8FAFC] border border-slate-200 rounded-md text-xs font-sans text-[#172B46] whitespace-pre-wrap leading-relaxed max-h-[360px] overflow-y-auto">
                    {messageDetail?.textBody || selectedMessage.snippet || 'No message body stored.'}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        description={confirmState?.description || ''}
        confirmLabel={confirmState?.confirmLabel || 'Confirm'}
        danger={confirmState?.danger ?? false}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (confirmState) {
            await confirmState.onConfirm();
          }
        }}
      />
    </div>
  );
}
