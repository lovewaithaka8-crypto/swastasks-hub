import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  HelpCircle,
  LifeBuoy,
  Mail,
  MessageCircle,
  Paperclip,
  Phone,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Ticket,
  Users,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useSupportConfig } from '../../context/SupportConfigContext';
import {
  createSupportTicketApi,
  fetchSupportTicketsApi,
  postSupportTicketReplyApi,
  subscribeSupportMessages,
  uploadSupportTicketAttachment,
} from '../../services/firestoreService';
import type { SupportMessageRecord, SupportTicket } from '../../types/admin';

export interface SupportPortalViewProps {
  mode: 'public' | 'client' | 'worker' | 'staff';
  onNavigate?: (path: string) => void;
}

const AVAILABILITY_STYLES = {
  online: {
    label: 'Online Now',
    dot: 'bg-emerald-400',
    pill: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30',
  },
  away: {
    label: 'Away / Limited',
    dot: 'bg-amber-400',
    pill: 'bg-amber-500/20 text-amber-200 border-amber-400/30',
  },
  offline: {
    label: 'Offline',
    dot: 'bg-slate-400',
    pill: 'bg-slate-500/20 text-slate-200 border-slate-400/30',
  },
} as const;

const TICKET_STATUS_CLASSES: Record<string, string> = {
  open: 'bg-sky-50 text-sky-800 border-sky-200',
  under_review: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  assigned: 'bg-blue-50 text-blue-800 border-blue-200',
  awaiting_customer: 'bg-amber-50 text-amber-800 border-amber-200',
  in_progress: 'bg-purple-50 text-purple-800 border-purple-200',
  resolved: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  closed: 'bg-slate-100 text-slate-700 border-slate-200',
};

const TONE_GRADIENTS = {
  dark_navy_glass: 'from-[#071324] via-[#0d2240] to-[#102b50]',
  royal_slate: 'from-[#0b192c] via-[#13294b] to-[#1e3a6d]',
  emerald_night: 'from-[#061b1e] via-[#0a2a30] to-[#0f3b45]',
} as const;

function formatTimestamp(iso?: string): string {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export const SupportPortalView: React.FC<SupportPortalViewProps> = ({ mode, onNavigate }) => {
  const { firebaseUser } = useAuth();
  const {
    supportConfig,
    faqs,
    announcements,
    phoneLocal,
    phoneInternational,
    telHref,
    whatsappHref,
    supportEmail,
    copySupportPhone,
  } = useSupportConfig();

  const [copiedNumber, setCopiedNumber] = useState(false);
  const [faqQuery, setFaqQuery] = useState('');
  const [selectedFaqCat, setSelectedFaqCat] = useState<string>('All');
  const [openFaqId, setOpenFaqId] = useState<string | null>(null);

  // Ticket State
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupportMessageRecord[]>([]);

  // New Ticket Form
  const categories = useMemo(
    () =>
      supportConfig.supportCategories && supportConfig.supportCategories.length > 0
        ? supportConfig.supportCategories
        : [
            'Account & Verification',
            'Task & Marketplace',
            'Payments & Withdrawals',
            'Disputes & Safety',
            'Technical Support',
          ],
    [supportConfig.supportCategories]
  );

  const [ticketCategory, setTicketCategory] = useState<string>(categories[0] || 'Account & Verification');
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketPriority, setTicketPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [ticketDescription, setTicketDescription] = useState('');
  const [ticketAttachment, setTicketAttachment] = useState<{ url: string; fileName: string } | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [submittingTicket, setSubmittingTicket] = useState(false);
  const [ticketBanner, setTicketBanner] = useState<string | null>(null);

  // Reply box
  const [replyBody, setReplyBody] = useState('');
  const [replyAttachment, setReplyAttachment] = useState<{ url: string; fileName: string } | null>(null);
  const [sendingReply, setSendingReply] = useState(false);

  useEffect(() => {
    if (!categories.includes(ticketCategory) && categories.length > 0) {
      setTicketCategory(categories[0]);
    }
  }, [categories, ticketCategory]);

  const loadMyTickets = useCallback(async () => {
    if (!firebaseUser) {
      setTickets([]);
      setSelectedTicketId(null);
      return;
    }
    setTicketsLoading(true);
    setTicketsError(null);
    try {
      const data = await fetchSupportTicketsApi('mine');
      const list = Array.isArray(data.tickets) ? data.tickets : [];
      setTickets(list);
      if (list.length > 0) {
        setSelectedTicketId((prev) =>
          prev && list.some((t) => t.ticketId === prev) ? prev : list[0].ticketId
        );
      }
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : 'Unable to load support tickets.');
    } finally {
      setTicketsLoading(false);
    }
  }, [firebaseUser]);

  useEffect(() => {
    void loadMyTickets();
  }, [loadMyTickets]);

  useEffect(() => {
    if (!firebaseUser || !selectedTicketId) {
      setMessages([]);
      return;
    }
    let active = true;
    void fetchSupportTicketsApi('mine', selectedTicketId)
      .then((res) => {
        if (active && Array.isArray(res.messages)) {
          setMessages(res.messages);
        }
      })
      .catch(() => undefined);

    const unsub = subscribeSupportMessages(
      selectedTicketId,
      (liveMsgs) => {
        if (active) setMessages(liveMsgs);
      },
      () => undefined
    );
    return () => {
      active = false;
      unsub();
    };
  }, [firebaseUser, selectedTicketId]);

  const visibleAnnouncements = useMemo(() => {
    const roleAudience =
      mode === 'client' ? 'clients' : mode === 'worker' ? 'workers' : mode === 'staff' ? 'staff' : 'all';
    return announcements.filter(
      (a) => a.active && (a.audience === 'all' || a.audience === roleAudience)
    );
  }, [announcements, mode]);

  const filteredFaqs = useMemo(() => {
    const q = faqQuery.trim().toLowerCase();
    return faqs.filter((item) => {
      if (!item.active) return false;
      if (selectedFaqCat !== 'All' && item.category !== selectedFaqCat) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [faqs, faqQuery, selectedFaqCat]);

  const faqCategoryTabs = useMemo(() => {
    const set = new Set<string>();
    faqs.forEach((f) => {
      if (f.active && f.category) set.add(f.category);
    });
    return ['All', ...Array.from(set)];
  }, [faqs]);

  const handleCopyPhone = async () => {
    const ok = await copySupportPhone();
    if (ok) {
      setCopiedNumber(true);
      setTimeout(() => setCopiedNumber(false), 2200);
    }
  };

  const handleUploadAttachment = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'new_ticket' | 'reply'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !firebaseUser) return;
    setUploadingAttachment(true);
    setUploadProgress(0);
    setTicketsError(null);
    try {
      const uploaded = await uploadSupportTicketAttachment(firebaseUser.uid, file, (pct) => {
        setUploadProgress(pct);
      });
      if (target === 'new_ticket') {
        setTicketAttachment(uploaded);
      } else {
        setReplyAttachment(uploaded);
      }
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : 'Attachment upload failed.');
    } finally {
      setUploadingAttachment(false);
      setUploadProgress(0);
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSubmittingTicket(true);
    setTicketsError(null);
    setTicketBanner(null);
    try {
      const res = await createSupportTicketApi({
        subject: ticketSubject.trim(),
        description: ticketDescription.trim(),
        category: ticketCategory,
        priority: ticketPriority,
        ...(ticketAttachment
          ? { attachmentUrl: ticketAttachment.url, attachmentName: ticketAttachment.fileName }
          : {}),
      });
      setTicketSubject('');
      setTicketDescription('');
      setTicketAttachment(null);
      setTicketBanner(
        `Ticket ${res.ticket.ticketId} submitted. Updates are tracked live below and sent via official platform notifications.`
      );
      setTickets((prev) => [res.ticket, ...prev]);
      setSelectedTicketId(res.ticket.ticketId);
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : 'Failed to submit support ticket.');
    } finally {
      setSubmittingTicket(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicketId || !replyBody.trim()) return;
    setSendingReply(true);
    setTicketsError(null);
    try {
      const res = await postSupportTicketReplyApi(selectedTicketId, {
        body: replyBody.trim(),
        ...(replyAttachment
          ? { attachmentUrl: replyAttachment.url, attachmentName: replyAttachment.fileName }
          : {}),
      });
      setReplyBody('');
      setReplyAttachment(null);
      setTickets((prev) =>
        prev.map((t) =>
          t.ticketId === selectedTicketId
            ? { ...t, status: res.status, lastMessageAt: new Date().toISOString() }
            : t
        )
      );
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : 'Failed to send reply.');
    } finally {
      setSendingReply(false);
    }
  };

  const handleNav = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.location.href = path;
    }
  };

  const statusMeta =
    AVAILABILITY_STYLES[supportConfig.availabilityStatus || 'online'] || AVAILABILITY_STYLES.online;
  const toneClass =
    TONE_GRADIENTS[supportConfig.themeSurfaceTone || 'dark_navy_glass'] ||
    TONE_GRADIENTS.dark_navy_glass;
  const selectedTicket = tickets.find((t) => t.ticketId === selectedTicketId) || null;
  const activeAgents = Array.isArray(supportConfig.activeAgents) ? supportConfig.activeAgents : [];

  return (
    <div className={mode === 'public' ? 'max-w-[1160px] mx-auto px-4 sm:px-5 pt-6 sm:pt-8 space-y-6' : 'space-y-6'}>
      {/* 1. Hero & Live Official Contact Card (Dark Navy Glassmorphism) */}
      <section
        className={`relative overflow-hidden rounded-[16px] border border-[#1e3c66] bg-gradient-to-br ${toneClass} text-white shadow-[0_18px_48px_rgba(7,19,36,0.22)]`}
        style={
          supportConfig.themePrimaryColor
            ? { borderColor: `${supportConfig.themeAccentColor || '#1265C8'}55` }
            : undefined
        }
      >
        {supportConfig.backgroundImageUrl && (
          <img
            src={supportConfig.backgroundImageUrl}
            alt="Support portal backdrop"
            className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
          />
        )}
        <div className="relative z-10 p-6 sm:p-8 grid lg:grid-cols-12 gap-6 items-center">
          <div className="lg:col-span-7 space-y-3.5">
            <div className="flex flex-wrap items-center gap-3">
              {supportConfig.logoUrl ? (
                <img
                  src={supportConfig.logoUrl}
                  alt={supportConfig.businessName || 'SWAS TASKS'}
                  className="h-10 w-auto rounded-lg bg-white/10 p-1 object-contain border border-white/15"
                />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center">
                  <LifeBuoy className="w-5 h-5 text-sky-300" />
                </div>
              )}
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${statusMeta.pill}`}
              >
                <span className={`w-2 h-2 rounded-full ${statusMeta.dot}`} />
                {statusMeta.label}
              </span>
              {supportConfig.supportHours && (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                  <Clock className="w-3.5 h-3.5 text-sky-300" />
                  {supportConfig.supportHours}
                </span>
              )}
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
              {supportConfig.portalHeading || `${supportConfig.businessName || 'SWAS TASKS'} Customer Support Portal`}
            </h1>
            <p className="text-sm text-slate-200 leading-relaxed max-w-2xl">
              {supportConfig.portalDescription || supportConfig.welcomeMessage}
            </p>

            {supportConfig.supportInstructions && (
              <div className="rounded-xl bg-white/10 backdrop-blur-sm border border-white/15 px-4 py-3 text-xs text-slate-100 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                <span>{supportConfig.supportInstructions}</span>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 rounded-xl bg-white/10 backdrop-blur-md border border-white/15 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] uppercase tracking-[0.08em] text-sky-200 font-semibold">
                  Official Support Contact ({supportConfig.country || 'Kenya'})
                </p>
                <p className="mt-1 font-display text-2xl font-bold tracking-tight tabular-nums text-white">
                  {phoneLocal}
                </p>
                <p className="text-xs text-slate-300 tabular-nums">
                  International: {phoneInternational}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyPhone()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/20 px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer shrink-0"
              >
                {copiedNumber ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedNumber ? 'Copied' : 'Copy Number'}</span>
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-2.5">
              <a
                href={telHref}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-white text-[#0A192F] hover:bg-sky-50 font-semibold text-xs px-4 py-2.5 transition-colors"
              >
                <Phone className="w-4 h-4 text-[#1265C8]" />
                <span>Call Support</span>
              </a>

              {whatsappHref ? (
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white font-semibold text-xs px-4 py-2.5 transition-colors"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>WhatsApp Support</span>
                  <ExternalLink className="w-3.5 h-3.5 opacity-85" />
                </a>
              ) : (
                <span className="inline-flex items-center justify-center gap-2 rounded-lg bg-white/10 text-slate-300 text-xs px-4 py-2.5 border border-white/10">
                  WhatsApp Paused
                </span>
              )}
            </div>

            <div className="pt-2 border-t border-white/15 flex items-center justify-between gap-2 text-xs text-slate-200">
              <span className="inline-flex items-center gap-1.5 truncate">
                <Mail className="w-3.5 h-3.5 text-sky-300 shrink-0" />
                <span className="truncate">{supportEmail}</span>
              </span>
              <span className="text-[11px] text-slate-300 shrink-0">Verified Desk</span>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Emergency Notice & Active Support Announcements */}
      {supportConfig.emergencyNoticeEnabled &&
        (supportConfig.emergencyNoticeTitle || supportConfig.emergencyNoticeMessage) && (
          <div className="rounded-xl border border-rose-300 bg-rose-50 px-5 py-4 flex items-start gap-3 text-rose-950">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold">
                {supportConfig.emergencyNoticeTitle || 'Important Service Notice'}
              </p>
              {supportConfig.emergencyNoticeMessage && (
                <p className="text-xs text-rose-900 mt-1 leading-relaxed">
                  {supportConfig.emergencyNoticeMessage}
                </p>
              )}
            </div>
          </div>
        )}

      {visibleAnnouncements.length > 0 && (
        <div className="grid sm:grid-cols-2 gap-3">
          {visibleAnnouncements.map((ann) => {
            const sevStyles =
              ann.severity === 'critical'
                ? 'border-rose-200 bg-rose-50 text-rose-950'
                : ann.severity === 'warning'
                ? 'border-amber-200 bg-amber-50 text-amber-950'
                : 'border-sky-200 bg-sky-50 text-[#102B50]';
            return (
              <div key={ann.announcementId} className={`rounded-xl border px-4 py-3.5 ${sevStyles}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold">{ann.title}</p>
                  <span className="text-[10px] uppercase tracking-wider font-semibold opacity-75">
                    {ann.audience === 'all' ? 'All Users' : ann.audience}
                  </span>
                </div>
                <p className="text-xs mt-1 leading-relaxed opacity-90">{ann.message}</p>
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Active Support Team Roster (if configured) */}
      {activeAgents.length > 0 && (
        <section className="swas-card rounded-[13px] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="swas-heading-section flex items-center gap-2">
              <Users className="w-4 h-4 text-[#1265C8]" />
              <span>Assigned Support Officers ({activeAgents.length})</span>
            </h2>
            <span className="text-xs text-[#5b6d85]">{supportConfig.supportHours}</span>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {activeAgents.map((agent) => (
              <div
                key={agent.uid}
                className="rounded-xl border border-[#dce5f0] bg-[#f8fbff] px-4 py-3 space-y-1"
              >
                <p className="text-sm font-semibold text-[#172b46]">{agent.displayName}</p>
                <p className="text-xs font-medium text-[#1265C8]">{agent.departmentLabel}</p>
                {agent.responsibilities && (
                  <p className="text-xs text-[#52657d] leading-relaxed">{agent.responsibilities}</p>
                )}
                {agent.schedule && (
                  <p className="text-[11px] text-[#6d7f96] pt-0.5">{agent.schedule}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Support Tickets & Live Threaded Resolution */}
      <section className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 swas-card rounded-[13px] p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Ticket className="w-4 h-4 text-[#1265C8]" />
            <h2 className="swas-heading-section">Submit a Support Ticket</h2>
          </div>

          {!firebaseUser ? (
            <div className="rounded-xl border border-[#dce5f0] bg-[#f7faff] p-5 space-y-3">
              <p className="text-sm font-semibold text-[#172b46]">
                Sign in to open and track an official support ticket
              </p>
              <p className="text-xs text-[#52657d] leading-relaxed">
                For instant help without signing in, call <strong>{phoneLocal}</strong> or message
                our team on WhatsApp using the buttons above. Sign in to attach documents and track
                ticket responses in real time.
              </p>
              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleNav('/login?next=/support-portal')}
                  className="px-4 py-2 rounded-lg swas-btn-primary swas-btn-text text-xs cursor-pointer"
                >
                  Sign In to Submit Ticket
                </button>
                <button
                  type="button"
                  onClick={() => handleNav('/register')}
                  className="px-4 py-2 rounded-lg border border-[#cfdbe9] bg-white hover:bg-[#f3f6fa] text-xs font-medium text-[#172b46] cursor-pointer"
                >
                  Create Account
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreateTicket} className="space-y-3.5">
              {ticketBanner && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                  {ticketBanner}
                </div>
              )}
              {ticketsError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                  {ticketsError}
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block swas-label mb-1">Category</label>
                  <select
                    value={ticketCategory}
                    onChange={(e) => setTicketCategory(e.target.value)}
                    className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  >
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block swas-label mb-1">Priority</label>
                  <select
                    value={ticketPriority}
                    onChange={(e) =>
                      setTicketPriority(e.target.value as 'low' | 'medium' | 'high' | 'urgent')
                    }
                    className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block swas-label mb-1">Subject *</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={200}
                  value={ticketSubject}
                  onChange={(e) => setTicketSubject(e.target.value)}
                  placeholder="Briefly summarize the issue or request"
                  className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>

              <div>
                <label className="block swas-label mb-1">Detailed Description *</label>
                <textarea
                  rows={4}
                  required
                  minLength={5}
                  maxLength={4000}
                  value={ticketDescription}
                  onChange={(e) => setTicketDescription(e.target.value)}
                  placeholder="Include any Task ID, Proposal ID, or Payout Reference so our team can act quickly."
                  className="w-full px-3 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1265C8] hover:underline cursor-pointer">
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>
                    {uploadingAttachment
                      ? `Uploading (${uploadProgress}%)...`
                      : 'Attach screenshot or document'}
                  </span>
                  <input
                    type="file"
                    className="hidden"
                    accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.png,.jpg,.jpeg,.webp"
                    disabled={uploadingAttachment}
                    onChange={(e) => void handleUploadAttachment(e, 'new_ticket')}
                  />
                </label>
                {ticketAttachment && (
                  <span className="text-[11px] text-[#354963] truncate max-w-[200px]">
                    Attached: {ticketAttachment.fileName}
                  </span>
                )}
              </div>

              <button
                type="submit"
                disabled={submittingTicket || uploadingAttachment}
                className="w-full py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer disabled:opacity-60"
              >
                {submittingTicket ? 'Submitting Ticket...' : 'Submit Support Ticket'}
              </button>
            </form>
          )}
        </div>

        <div className="lg:col-span-7 swas-card rounded-[13px] p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="swas-heading-section">
              Your Support Tickets {firebaseUser ? `(${tickets.length})` : ''}
            </h2>
            {firebaseUser && (
              <button
                type="button"
                onClick={() => void loadMyTickets()}
                disabled={ticketsLoading}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1265C8] hover:underline cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${ticketsLoading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            )}
          </div>

          {!firebaseUser ? (
            <div className="py-10 text-center space-y-2 border border-dashed border-[#d7e2ef] rounded-xl bg-[#f9fbfe]">
              <Ticket className="w-7 h-7 text-[#8ba0ba] mx-auto" />
              <p className="text-sm font-medium text-[#354963]">Ticket Tracking Requires Sign-In</p>
              <p className="text-xs text-[#6d7f96] max-w-md mx-auto">
                Once signed in, all your submitted support cases, assigned officers, and live reply
                threads appear here automatically.
              </p>
            </div>
          ) : tickets.length === 0 ? (
            <div className="py-10 text-center space-y-2 border border-dashed border-[#d7e2ef] rounded-xl bg-[#f9fbfe]">
              <Ticket className="w-7 h-7 text-[#8ba0ba] mx-auto" />
              <p className="text-sm font-medium text-[#354963]">No support tickets yet</p>
              <p className="text-xs text-[#6d7f96]">
                Submit a ticket on the left, or reach us right away by phone ({phoneLocal}) or WhatsApp.
              </p>
            </div>
          ) : (
            <div className="grid md:grid-cols-12 gap-4">
              <div className="md:col-span-5 space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {tickets.map((t) => {
                  const selected = t.ticketId === selectedTicketId;
                  return (
                    <button
                      key={t.ticketId}
                      type="button"
                      onClick={() => setSelectedTicketId(t.ticketId)}
                      className={`w-full text-left rounded-xl border p-3 transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#1265C8] bg-[#eef5ff]'
                          : 'border-[#dce5f0] bg-[#f9fbfe] hover:bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-[#172b46] line-clamp-1">{t.subject}</p>
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-semibold capitalize shrink-0 ${
                            TICKET_STATUS_CLASSES[t.status] || TICKET_STATUS_CLASSES.open
                          }`}
                        >
                          {t.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#52657d] mt-1 line-clamp-1">
                        {t.category || 'General'} &middot; Priority: {t.priority}
                      </p>
                      <p className="text-[10px] text-[#7a8da5] mt-1 tabular-nums">
                        {formatTimestamp(t.updatedAt || t.createdAt)}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="md:col-span-7 rounded-xl border border-[#dce5f0] bg-[#f9fbfe] p-4 flex flex-col justify-between min-h-[360px] max-h-[440px]">
                {selectedTicket ? (
                  <>
                    <div className="border-b border-[#e2eaf3] pb-3 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold text-[#172b46]">{selectedTicket.subject}</h3>
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-semibold capitalize shrink-0 ${
                            TICKET_STATUS_CLASSES[selectedTicket.status] || TICKET_STATUS_CLASSES.open
                          }`}
                        >
                          {selectedTicket.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#52657d]">
                        Case ID: <span className="font-mono">{selectedTicket.ticketId}</span>
                        {selectedTicket.assignedOfficerName
                          ? ` · Officer: ${selectedTicket.assignedOfficerName}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex-1 overflow-y-auto py-3 space-y-2.5">
                      {messages.length === 0 ? (
                        <div className="rounded-lg bg-white border border-[#e3ebf4] p-3 text-xs text-[#354963]">
                          {selectedTicket.description}
                        </div>
                      ) : (
                        messages.map((m) => {
                          const isStaff =
                            m.senderRole === 'staff' ||
                            m.senderRole === 'super_admin' ||
                            m.senderRole === 'system';
                          return (
                            <div
                              key={m.messageId}
                              className={`rounded-lg border p-3 text-xs space-y-1 ${
                                isStaff
                                  ? 'bg-[#edf4ff] border-[#c8dcf8] text-[#102b50]'
                                  : 'bg-white border-[#e1e9f2] text-[#172b46]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold">
                                  {m.senderName}
                                  {m.isAutoReply ? ' (Auto-Response)' : isStaff ? ' (Support Desk)' : ''}
                                </span>
                                <span className="text-[#6d7f96] tabular-nums">
                                  {formatTimestamp(m.createdAt)}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed">{m.body}</p>
                              {m.attachmentUrl && (
                                <a
                                  href={m.attachmentUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1265C8] hover:underline pt-1"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  <span>{m.attachmentName || 'View Attachment'}</span>
                                </a>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>

                    <form onSubmit={handleSendReply} className="pt-2 border-t border-[#e2eaf3] space-y-2">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                          placeholder="Write a reply to Support..."
                          maxLength={3000}
                          className="flex-1 rounded-lg border border-[#d7e2ef] bg-white px-3 py-2 text-xs text-[#172b46]"
                        />
                        <button
                          type="submit"
                          disabled={sendingReply || !replyBody.trim()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1265C8] hover:bg-[#0e52a5] text-white px-3.5 py-2 text-xs font-semibold cursor-pointer disabled:opacity-55"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{sendingReply ? 'Sending...' : 'Send'}</span>
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <label className="inline-flex items-center gap-1 text-[#1265C8] hover:underline cursor-pointer">
                          <Paperclip className="w-3 h-3" />
                          <span>
                            {uploadingAttachment
                              ? `Uploading (${uploadProgress}%)...`
                              : replyAttachment
                                ? replyAttachment.fileName
                                : 'Attach file'}
                          </span>
                          <input
                            type="file"
                            className="hidden"
                            accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.png,.jpg,.jpeg,.webp"
                            disabled={uploadingAttachment}
                            onChange={(e) => void handleUploadAttachment(e, 'reply')}
                          />
                        </label>
                      </div>
                    </form>
                  </>
                ) : (
                  <p className="text-xs text-[#6d7f96] text-center my-auto">
                    Select a ticket to view updates and reply.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 5. Help Centre & Searchable Categorized FAQs */}
      <section className="swas-card rounded-[13px] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="swas-heading-section flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-[#1265C8]" />
              <span>Help Centre &amp; Frequently Asked Questions</span>
            </h2>
            <p className="swas-desc mt-0.5">
              Search guidance managed live by the SWAS TASKS administration team.
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={faqQuery}
              onChange={(e) => setFaqQuery(e.target.value)}
              placeholder="Search help articles & FAQs..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-[#d7e2ef] bg-[#f9fbfe] text-[#172b46]"
            />
          </div>
        </div>

        {faqCategoryTabs.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {faqCategoryTabs.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedFaqCat(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  selectedFaqCat === cat
                    ? 'bg-[#102B50] text-white border-[#102B50]'
                    : 'bg-[#f8fbff] text-[#354963] border-[#dce5f0] hover:bg-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}

        {filteredFaqs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#dce5f0] bg-[#f9fbfe] p-6 text-center space-y-1.5">
            <p className="text-xs font-semibold text-[#354963]">
              {faqs.length === 0
                ? 'No FAQs published yet.'
                : 'No help articles match your current search.'}
            </p>
            <p className="text-xs text-[#6d7f96]">
              Call {phoneLocal} or message us on WhatsApp for direct assistance from an officer.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#e4ecf5] border border-[#dce5f0] rounded-xl overflow-hidden bg-white">
            {filteredFaqs.map((faq) => {
              const isOpen = openFaqId === faq.faqId;
              return (
                <div key={faq.faqId}>
                  <button
                    type="button"
                    onClick={() => setOpenFaqId(isOpen ? null : faq.faqId)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#f8fbff] transition-colors cursor-pointer"
                  >
                    <div>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#1265C8]">
                        {faq.category}
                      </span>
                      <p className="text-sm font-semibold text-[#172b46] mt-0.5">{faq.question}</p>
                    </div>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-[#5b6d85] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#5b6d85] shrink-0" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4 pt-1 text-xs text-[#42556f] leading-relaxed bg-[#f9fbfe] whitespace-pre-wrap">
                      {faq.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
