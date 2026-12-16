import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Mail,
  Megaphone,
  MessageSquare,
  Search,
  Send,
  UserCheck,
} from 'lucide-react';
import {
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_SENDER_DISPLAY_NAME,
} from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import {
  apiFetch,
  fetchSupportTicketsApi,
  postSupportTicketReplyApi,
  subscribeSupportMessages,
  updateAdminSupportTicketApi,
} from '../../services/firestoreService';
import type {
  AdminUser,
  Announcement,
  SupportMessageRecord,
  SupportTicket,
  SupportTicketStatus,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { WhatsAppSupportAdminPanel } from './WhatsAppSupportAdminPanel';

interface SupportAnnouncementsViewProps {
  announcements: Announcement[];
  tickets: SupportTicket[];
  adminUsers?: AdminUser[];
}

const TICKET_STATUS_OPTIONS: Array<{ value: SupportTicketStatus; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'under_review', label: 'Under Review' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'awaiting_customer', label: 'Awaiting Customer' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Closed' },
];

export function SupportAnnouncementsView({
  announcements,
  tickets: initialTickets,
  adminUsers = [],
}: SupportAnnouncementsViewProps) {
  useAuth();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<'all' | 'workers' | 'clients' | 'admins'>('all');
  const [sendEmailBroadcast, setSendEmailBroadcast] = useState(false);

  const [emailTo, setEmailTo] = useState('');
  const [emailScope, setEmailScope] = useState<'public_website' | 'control_centre'>('public_website');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);
  const [confirmEmailOpen, setConfirmEmailOpen] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Support Ticket Desk State
  const [deskTickets, setDeskTickets] = useState<SupportTicket[]>(initialTickets);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [ticketSearch, setTicketSearch] = useState('');
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(
    initialTickets[0]?.ticketId || null
  );
  const [messages, setMessages] = useState<SupportMessageRecord[]>([]);
  const [replyBody, setReplyBody] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [updatingTicket, setUpdatingTicket] = useState(false);
  const [escalateNoteDraft, setEscalateNoteDraft] = useState('');

  useEffect(() => {
    setDeskTickets(initialTickets);
  }, [initialTickets]);

  const refreshTickets = useCallback(async () => {
    try {
      const data = await fetchSupportTicketsApi('admin');
      setDeskTickets(data.tickets);
    } catch {
      // Fallback to live Firestore prop stream if REST ticket listing isn't available yet
    }
  }, []);

  useEffect(() => {
    void refreshTickets();
  }, [refreshTickets]);

  const filteredTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    return deskTickets.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (!q) return true;
      return (
        t.subject.toLowerCase().includes(q) ||
        t.ticketId.toLowerCase().includes(q) ||
        (t.requesterName || '').toLowerCase().includes(q) ||
        (t.requesterEmail || '').toLowerCase().includes(q)
      );
    });
  }, [deskTickets, statusFilter, priorityFilter, ticketSearch]);

  const selectedTicket = useMemo(
    () =>
      deskTickets.find((t) => t.ticketId === selectedTicketId) ||
      filteredTickets[0] ||
      null,
    [deskTickets, filteredTickets, selectedTicketId]
  );

  useEffect(() => {
    if (!selectedTicket) {
      setMessages([]);
      return;
    }
    setEscalateNoteDraft(selectedTicket.escalatedNote || '');
    const unsub = subscribeSupportMessages(
      selectedTicket.ticketId,
      (rows) => setMessages(rows),
      () => undefined
    );
    return () => unsub();
  }, [selectedTicket?.ticketId]);

  const activeOfficers = useMemo(
    () => adminUsers.filter((u) => u.status === 'active'),
    [adminUsers]
  );

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiFetch<{
        emailBroadcast?: { targeted: number; sentCount: number; failedCount: number } | null;
      }>('/api/v1/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          body: body.trim(),
          audience,
          active: true,
          sendEmailBroadcast,
        }),
      });
      setTitle('');
      setBody('');
      setSendEmailBroadcast(false);
      setFeedback({
        type: 'ok',
        text: res.emailBroadcast
          ? `Announcement published and emailed (${res.emailBroadcast.sentCount}/${res.emailBroadcast.targeted} dispatched).`
          : 'Announcement published to Firestore.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Publish failed',
      });
    }
  };

  const executeSendOfficialEmail = async () => {
    setSendingEmail(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        delivery: { sent: boolean; status: string; detail: string; error?: string };
      }>('/api/v1/admin/email/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          recipientEmail: emailTo.trim(),
          scope: emailScope,
          eventType:
            emailScope === 'public_website' ? 'customer_support' : 'admin_communication',
          subject: emailSubject.trim(),
          bodyText: emailBody.trim(),
        }),
      });
      if (res.delivery.sent) {
        setEmailTo('');
        setEmailSubject('');
        setEmailBody('');
        setFeedback({ type: 'ok', text: res.delivery.detail });
      } else {
        setFeedback({ type: 'err', text: res.delivery.error || res.delivery.detail });
      }
      setConfirmEmailOpen(false);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Email dispatch failed',
      });
      setConfirmEmailOpen(false);
    } finally {
      setSendingEmail(false);
    }
  };

  const handleSendOfficialEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailTo.trim() || !emailSubject.trim() || !emailBody.trim()) return;
    setConfirmEmailOpen(true);
  };

  const handleTicketMetaUpdate = async (
    patch: Parameters<typeof updateAdminSupportTicketApi>[1]
  ) => {
    if (!selectedTicket) return;
    setUpdatingTicket(true);
    setFeedback(null);
    try {
      const res = await updateAdminSupportTicketApi(selectedTicket.ticketId, patch);
      setDeskTickets((prev) =>
        prev.map((item) => (item.ticketId === selectedTicket.ticketId ? res.ticket : item))
      );
      setFeedback({
        type: 'ok',
        text: `Updated ticket ${selectedTicket.ticketId}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update support ticket.',
      });
    } finally {
      setUpdatingTicket(false);
    }
  };

  const handleSendTicketReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !replyBody.trim()) return;
    setSendingReply(true);
    setFeedback(null);
    try {
      const res = await postSupportTicketReplyApi(selectedTicket.ticketId, {
        body: replyBody.trim(),
      });
      setReplyBody('');
      setDeskTickets((prev) =>
        prev.map((item) =>
          item.ticketId === selectedTicket.ticketId ? { ...item, status: res.status } : item
        )
      );
      setFeedback({
        type: 'ok',
        text: `Reply posted to ticket ${selectedTicket.ticketId}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to post support reply.',
      });
    } finally {
      setSendingReply(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="typo-page-heading text-[#172B46]">
          Central Support Portal, Ticket Desk &amp; Announcements
        </h1>
        <p className="mt-1 typo-body text-[#75869D]">
          Customize the Customer Support Portal, manage live support tickets, publish platform notices, and dispatch official communications from{' '}
          <span className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_EMAIL}</span>.
        </p>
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

      <WhatsAppSupportAdminPanel adminUsers={adminUsers} />

      {/* Support Ticket Desk */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-[#1265C8]" />
            <div>
              <h2 className="typo-card-heading text-[#172B46]">
                Support Ticket Desk ({filteredTickets.length})
              </h2>
              <p className="typo-meta text-[#75869D]">
                Assign officers, escalate priority cases, reply in live threads, and resolve client, worker, or staff requests.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={ticketSearch}
                onChange={(e) => setTicketSearch(e.target.value)}
                placeholder="Search tickets..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">All Statuses</option>
              {TICKET_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="all">All Priorities</option>
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
        </div>

        {deskTickets.length === 0 ? (
          <EmptyState
            title="No Support Tickets"
            description="Support requests submitted via the Support Portal or dashboards will appear here."
          />
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Ticket List */}
            <div className="xl:col-span-5 border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[560px] overflow-y-auto">
              {filteredTickets.length === 0 ? (
                <p className="p-4 typo-meta text-[#75869D]">No tickets match current filters.</p>
              ) : (
                filteredTickets.map((t) => {
                  const isActive = selectedTicket?.ticketId === t.ticketId;
                  return (
                    <button
                      key={t.ticketId}
                      type="button"
                      onClick={() => setSelectedTicketId(t.ticketId)}
                      className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                        isActive ? 'bg-[#E9F2FF]' : 'bg-white hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-[#172B46] line-clamp-1">
                          {t.subject}
                        </p>
                        <StatusText status={t.status} />
                      </div>
                      <p className="mt-1 text-[11px] text-[#546881] truncate">
                        {t.requesterType.toUpperCase()} · {t.requesterName || t.requesterUid} (
                        {t.requesterEmail || 'no email'})
                      </p>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#75869D]">
                        <span className="uppercase font-medium">
                          Priority: {t.priority}
                          {t.escalated ? ' · ESCALATED' : ''}
                        </span>
                        <span className="font-mono">{t.ticketId}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Active Ticket Conversation & Controls */}
            <div className="xl:col-span-7 border border-slate-200 rounded-lg p-4 space-y-4 bg-[#F8FAFC]">
              {!selectedTicket ? (
                <p className="typo-meta text-[#75869D]">Select a ticket to view thread and actions.</p>
              ) : (
                <>
                  <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-[#172B46]">
                          {selectedTicket.subject}
                        </h3>
                        <p className="text-xs text-[#75869D] mt-0.5">
                          Ticket <span className="font-mono">{selectedTicket.ticketId}</span> ·{' '}
                          {selectedTicket.category || 'Support'} · From{' '}
                          <strong>{selectedTicket.requesterName || selectedTicket.requesterUid}</strong>{' '}
                          ({selectedTicket.requesterEmail || selectedTicket.requesterType})
                        </p>
                      </div>
                      <StatusText status={selectedTicket.status} />
                    </div>

                    {selectedTicket.attachmentUrl ? (
                      <a
                        href={selectedTicket.attachmentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1265C8] hover:underline"
                      >
                        <span>Attachment: {selectedTicket.attachmentName || 'View File'}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : null}

                    {/* Officer Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
                      <div>
                        <label className="block text-[11px] font-medium text-[#546881] mb-1">
                          Status
                        </label>
                        <select
                          disabled={updatingTicket}
                          value={selectedTicket.status}
                          onChange={(e) =>
                            void handleTicketMetaUpdate({
                              status: e.target.value as SupportTicketStatus,
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          {TICKET_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-[#546881] mb-1">
                          Priority
                        </label>
                        <select
                          disabled={updatingTicket}
                          value={selectedTicket.priority}
                          onChange={(e) =>
                            void handleTicketMetaUpdate({
                              priority: e.target.value as 'low' | 'medium' | 'high' | 'urgent',
                            })
                          }
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                          <option value="urgent">Urgent</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-[#546881] mb-1">
                          Assigned Officer
                        </label>
                        <div className="flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5 text-[#75869D] shrink-0" />
                          <select
                            disabled={updatingTicket}
                            value={selectedTicket.assignedOfficerUid || ''}
                            onChange={(e) => {
                              const uid = e.target.value;
                              const officer = activeOfficers.find((o) => o.uid === uid);
                              void handleTicketMetaUpdate({
                                assignedOfficerUid: uid,
                                assignedOfficerName: officer?.displayName || '',
                              });
                            }}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">Unassigned</option>
                            {activeOfficers.map((officer) => (
                              <option key={officer.uid} value={officer.uid}>
                                {officer.displayName} ({officer.role})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Escalation Bar */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={updatingTicket}
                        onClick={() =>
                          void handleTicketMetaUpdate({
                            escalated: !selectedTicket.escalated,
                            escalatedNote: escalateNoteDraft.trim() || undefined,
                          })
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer ${
                          selectedTicket.escalated
                            ? 'bg-red-50 border-red-200 text-[#D34552]'
                            : 'bg-slate-50 border-slate-300 text-[#172B46]'
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>{selectedTicket.escalated ? 'Escalated' : 'Escalate Ticket'}</span>
                      </button>
                      <input
                        type="text"
                        value={escalateNoteDraft}
                        onChange={(e) => setEscalateNoteDraft(e.target.value)}
                        placeholder="Optional escalation note..."
                        className="flex-1 min-w-[180px] px-2.5 py-1 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>

                  {/* Conversation Thread */}
                  <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2.5 max-h-64 overflow-y-auto">
                    {messages.length === 0 ? (
                      <p className="typo-meta text-[#546881]">
                        {selectedTicket.description || 'No messages recorded yet.'}
                      </p>
                    ) : (
                      messages.map((m) => (
                        <div
                          key={m.messageId}
                          className={`p-2.5 rounded-lg text-xs border ${
                            m.senderRole === 'staff' || m.senderRole === 'super_admin'
                              ? 'bg-[#E9F2FF] border-blue-200 ml-4'
                              : m.senderRole === 'system'
                              ? 'bg-slate-50 border-slate-200 text-[#546881]'
                              : 'bg-white border-slate-200 mr-4'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#172B46]">
                            <span>
                              {m.senderName} ({m.senderRole})
                            </span>
                            <span className="font-normal text-[#75869D]">
                              {new Date(m.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <p className="mt-1 text-[#172B46] whitespace-pre-wrap">{m.body}</p>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Reply Form */}
                  <form onSubmit={handleSendTicketReply} className="space-y-2">
                    <textarea
                      rows={2}
                      required
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      placeholder="Write an official support officer response..."
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={sendingReply || !replyBody.trim()}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{sendingReply ? 'Sending...' : 'Send Support Reply'}</span>
                      </button>
                    </div>
                  </form>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Announcements & Direct Official Email Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-6">
          <form
            onSubmit={handlePublish}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Publish Platform Announcement
              </h2>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Scheduled Maintenance or Policy Update"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Audience</label>
              <select
                value={audience}
                onChange={(e) =>
                  setAudience(e.target.value as 'all' | 'workers' | 'clients' | 'admins')
                }
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="all">All Platform Users</option>
                <option value="workers">Workers Only</option>
                <option value="clients">Clients Only</option>
                <option value="admins">Administrators Only</option>
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Message</label>
              <textarea
                rows={4}
                required
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <label className="flex items-start gap-2 typo-meta text-[#172B46] cursor-pointer">
              <input
                type="checkbox"
                checked={sendEmailBroadcast}
                onChange={(e) => setSendEmailBroadcast(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Also dispatch branded <strong>Platform Announcement</strong> email to matching audience via{' '}
                <span className="font-mono text-xs">{OFFICIAL_PLATFORM_EMAIL}</span>
              </span>
            </label>
            <button
              type="submit"
              className="w-full px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md cursor-pointer"
            >
              Publish Notice
            </button>
          </form>

          <form
            onSubmit={handleSendOfficialEmail}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Official Email Communication
              </h2>
            </div>
            <p className="typo-small text-[#75869D]">
              Sent as{' '}
              <span className="font-mono text-[#172B46]">
                {OFFICIAL_SENDER_DISPLAY_NAME} &lt;{OFFICIAL_PLATFORM_EMAIL}&gt;
              </span>
            </p>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Communication Scope</label>
              <select
                value={emailScope}
                onChange={(e) =>
                  setEmailScope(e.target.value as 'public_website' | 'control_centre')
                }
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="public_website">Customer Support Communication</option>
                <option value="control_centre">Administrative / Staff Communication</option>
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Recipient Email</label>
              <input
                type="email"
                required
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
                placeholder="user@example.com"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Subject</label>
              <input
                type="text"
                required
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                placeholder="SWAS TASKS Support Response"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Message</label>
              <textarea
                rows={3}
                required
                value={emailBody}
                onChange={(e) => setEmailBody(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <button
              type="submit"
              disabled={sendingEmail}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 typo-button text-white bg-[#102B50] hover:bg-[#172B46] rounded-md disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              {sendingEmail ? 'Sending Email...' : 'Send Official Email'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-2 space-y-6">
          <div>
            <h2 className="typo-card-heading text-[#172B46] mb-3">
              Published Announcements ({announcements.length})
            </h2>
            {announcements.length === 0 ? (
              <EmptyState
                title="No Announcements Published"
                description="Use the form on the left to broadcast notices to the SWAS TASKS public platform."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
                {announcements.map((a) => (
                  <div key={a.announcementId} className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold typo-body text-[#172B46]">{a.title}</p>
                      <span className="typo-small font-semibold text-[#75869D] uppercase">
                        {a.audience}
                      </span>
                    </div>
                    <p className="mt-1 typo-body text-[#75869D]">{a.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={confirmEmailOpen}
        title="Confirm Official Email Dispatch"
        description={`Send "${emailSubject.trim()}" from ${OFFICIAL_SENDER_DISPLAY_NAME} <${OFFICIAL_PLATFORM_EMAIL}> to ${emailTo.trim()}?`}
        confirmLabel={sendingEmail ? 'Sending...' : 'Confirm & Send'}
        onCancel={() => setConfirmEmailOpen(false)}
        onConfirm={() => void executeSendOfficialEmail()}
      />
    </div>
  );
}
