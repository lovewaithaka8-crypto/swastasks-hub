import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  ExternalLink,
  LifeBuoy,
  MessageCircle,
  Phone,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useSupportConfig } from '../../context/SupportConfigContext';
import { buildWhatsAppSupportUrl, extractWhatsAppDigits } from '../../lib/whatsapp';

export interface WhatsAppSupportWidgetProps {
  variant?: 'floating' | 'inline';
  category?: string;
  topicPlaceholder?: string;
  title?: string;
  description?: string;
  showAgentRoster?: boolean;
  fallbackPath?: string;
  onNavigate?: (path: string) => void;
  className?: string;
}

const AVAILABILITY_META = {
  online: {
    label: 'Online Now',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  away: {
    label: 'Away / Limited',
    dotClass: 'bg-amber-500',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  offline: {
    label: 'Offline',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
} as const;

export function WhatsAppSupportWidget({
  variant = 'inline',
  category = 'General Support',
  topicPlaceholder = 'Optional topic (e.g., withdrawal verification, task delivery, access)',
  title = 'Customer Support Desk',
  description,
  showAgentRoster = false,
  fallbackPath = '/support-portal',
  onNavigate,
  className = '',
}: WhatsAppSupportWidgetProps) {
  const { resolvedRole } = useAuth();
  const {
    supportConfig,
    loading,
    phoneLocal,
    phoneInternational,
    telHref,
    copySupportPhone,
  } = useSupportConfig();
  const [panelOpen, setPanelOpen] = useState(false);
  const [topic, setTopic] = useState('');
  const [copied, setCopied] = useState(false);

  const configuredDigits = useMemo(
    () => extractWhatsAppDigits(supportConfig),
    [supportConfig]
  );

  const isWhatsAppAvailable = Boolean(
    supportConfig.whatsappEnabled && configuredDigits
  );

  const waUrl = useMemo(() => {
    if (!isWhatsAppAvailable) return null;
    return buildWhatsAppSupportUrl(supportConfig, {
      pageName: category,
      role: resolvedRole,
      topic: topic.trim() || undefined,
    });
  }, [isWhatsAppAvailable, supportConfig, category, resolvedRole, topic]);

  const statusMeta =
    AVAILABILITY_META[supportConfig.availabilityStatus || 'offline'] ||
    AVAILABILITY_META.offline;

  const activeAgents = Array.isArray(supportConfig.activeAgents)
    ? supportConfig.activeAgents
    : [];

  const handleOpenPortal = () => {
    setPanelOpen(false);
    const dest = fallbackPath || '/support-portal';
    if (onNavigate) {
      onNavigate(dest);
    } else if (typeof window !== 'undefined') {
      window.location.href = dest;
    }
  };

  const handleCopyNumber = async () => {
    const ok = await copySupportPhone();
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (variant === 'floating') {
    return (
      <div className={`fixed bottom-20 lg:bottom-5 right-4 z-40 ${className}`}>
        {panelOpen && (
          <div className="mb-3 w-[320px] sm:w-[360px] rounded-xl border border-[#dce4ef] bg-white shadow-xl overflow-hidden">
            <div className="bg-[#0A192F] px-4 py-3 text-white flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <MessageCircle className="w-4 h-4 text-[#25D366]" />
                  <p className="text-sm font-semibold">
                    {supportConfig.businessName || 'SWAS TASKS'} Support
                  </p>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-200">
                  <span className={`inline-block w-2 h-2 rounded-full ${statusMeta.dotClass}`} />
                  <span>{statusMeta.label}</span>
                  {supportConfig.supportHours && (
                    <span className="truncate opacity-80">• {supportConfig.supportHours}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                aria-label="Close Support drawer"
                className="p-1 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 bg-[#f9fbfd]">
              <div className="rounded-lg border border-[#dce5f0] bg-white p-2.5 flex items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] uppercase tracking-wider font-semibold text-[#5b6d85]">
                    Support Hotline ({supportConfig.country || 'Kenya'})
                  </p>
                  <p className="text-sm font-bold text-[#0A192F] tabular-nums">{phoneLocal}</p>
                  <p className="text-[10px] text-[#6d7f96] tabular-nums">{phoneInternational}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyNumber()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#d6e0ec] bg-[#f8fbff] hover:bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#172b46] cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                  <a
                    href={telHref}
                    className="inline-flex items-center gap-1 rounded-md bg-[#1265C8] hover:bg-[#0e52a5] px-2.5 py-1.5 text-[11px] font-semibold text-white"
                  >
                    <Phone className="w-3 h-3" />
                    <span>Call</span>
                  </a>
                </div>
              </div>

              {loading ? (
                <p className="text-xs text-[#5b6d85]">Checking WhatsApp support availability...</p>
              ) : isWhatsAppAvailable && waUrl ? (
                <>
                  <p className="text-xs leading-relaxed text-[#354963]">
                    {supportConfig.welcomeMessage ||
                      'Start a direct WhatsApp conversation with our support desk.'}
                  </p>

                  <div>
                    <label className="block text-[11px] font-medium text-[#4e6179] mb-1">
                      Topic / Brief Summary (optional)
                    </label>
                    <input
                      type="text"
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      maxLength={140}
                      placeholder={topicPlaceholder}
                      className="w-full rounded-lg border border-[#d6e0ec] bg-white px-3 py-2 text-xs text-[#172b46] focus:outline-none focus:border-[#1265c8]"
                    />
                    <p className="mt-1 text-[10px] text-[#6d7f96] flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-[#1265c8] shrink-0" />
                      Never share passwords, OTPs, or secret tokens in chat.
                    </p>
                  </div>

                  {showAgentRoster && activeAgents.length > 0 && (
                    <div className="rounded-lg border border-[#e3ebf4] bg-white p-2.5 space-y-1.5">
                      <p className="text-[11px] font-semibold text-[#172b46] flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-[#1265c8]" />
                        Active Support Desk
                      </p>
                      <div className="space-y-1 max-h-24 overflow-y-auto">
                        {activeAgents.map((agent) => (
                          <div
                            key={agent.uid}
                            className="flex items-center justify-between text-[11px] text-[#415670]"
                          >
                            <span className="font-medium truncate">{agent.displayName}</span>
                            <span className="text-[10px] text-[#6c7f97] truncate max-w-[140px]">
                              {agent.departmentLabel}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white font-semibold text-xs px-3 py-2.5 transition-colors whitespace-nowrap"
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>WhatsApp</span>
                      <ExternalLink className="w-3 h-3 opacity-85" />
                    </a>
                    <button
                      type="button"
                      onClick={handleOpenPortal}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#cfdbe9] bg-white hover:bg-[#f3f6fa] text-[#172b46] text-xs font-semibold px-3 py-2.5 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <LifeBuoy className="w-3.5 h-3.5 text-[#1265C8]" />
                      <span>Support Portal</span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-amber-900">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <div>
                      <p className="text-xs font-semibold">
                        WhatsApp support is temporarily paused
                      </p>
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        Call {phoneLocal} directly or open the Support Portal for FAQs and tickets.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenPortal}
                    className="w-full rounded-lg border border-[#cfdbe9] bg-white hover:bg-[#f3f6fa] text-[#172b46] text-xs font-medium px-3 py-2 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Open Support Portal
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setPanelOpen((prev) => !prev)}
          aria-label="Open Customer Support"
          className={`inline-flex items-center gap-2 rounded-full px-4 py-3 text-xs font-semibold shadow-lg border transition-all whitespace-nowrap shrink-0 cursor-pointer ${
            isWhatsAppAvailable
              ? 'bg-[#25D366] hover:bg-[#128C7E] text-white border-[#1fb858]'
              : 'bg-[#0A192F] hover:bg-[#102b50] text-white border-[#1e467d]'
          }`}
        >
          <MessageCircle className="w-4 h-4" />
          <span className="hidden sm:inline">
            {isWhatsAppAvailable ? 'Support & WhatsApp' : 'Support Portal'}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`rounded-xl border border-[#dce4ef] bg-white p-4 sm:p-5 space-y-3 ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <MessageCircle className="w-4 h-4 text-[#128C7E] shrink-0" />
            <h3 className="text-sm font-semibold text-[#172b46]">{title}</h3>
          </div>
          <p className="text-xs text-[#546881] leading-relaxed">
            {description ||
              supportConfig.welcomeMessage ||
              'Connect directly with the SWAS TASKS support team via Call, WhatsApp, or tickets.'}
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 ${
            isWhatsAppAvailable ? statusMeta.badgeClass : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              isWhatsAppAvailable ? statusMeta.dotClass : 'bg-amber-500'
            }`}
          />
          {isWhatsAppAvailable ? statusMeta.label : 'WhatsApp Paused'}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e3ebf4] bg-[#f8fbff] px-3 py-2.5">
        <div className="text-xs text-[#172b46]">
          <span className="font-semibold tabular-nums">{phoneLocal}</span>{' '}
          <span className="text-[#5b6d85] tabular-nums">({phoneInternational})</span>
          {supportConfig.supportHours && (
            <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-[#5b6d85]">
              <Clock className="w-3 h-3 text-[#1265c8]" />
              {supportConfig.supportHours}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <a
            href={telHref}
            className="inline-flex items-center gap-1 rounded-md bg-[#102B50] hover:bg-[#183b6b] text-white px-2.5 py-1.5 text-[11px] font-semibold"
          >
            <Phone className="w-3 h-3" />
            <span>Call Support</span>
          </a>
          <button
            type="button"
            onClick={() => void handleCopyNumber()}
            className="inline-flex items-center gap-1 rounded-md border border-[#d6e0ec] bg-white hover:bg-[#f3f6fa] text-[#172b46] px-2.5 py-1.5 text-[11px] font-medium cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy Number'}</span>
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-[#5b6d85]">Loading WhatsApp support configuration...</p>
      ) : isWhatsAppAvailable && waUrl ? (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              maxLength={140}
              placeholder={topicPlaceholder}
              className="flex-1 rounded-lg border border-[#d6e0ec] bg-[#f9fbfd] px-3 py-2 text-xs text-[#172b46] focus:outline-none focus:border-[#1265c8] focus:bg-white"
            />
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white font-semibold text-xs px-4 py-2.5 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageCircle className="w-4 h-4" />
              <span>WhatsApp Support</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-85" />
            </a>
          </div>

          {showAgentRoster && activeAgents.length > 0 && (
            <div className="rounded-lg border border-[#e3ebf4] bg-[#f8fafc] p-3 space-y-2">
              <p className="text-xs font-semibold text-[#172b46] flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#1265c8]" />
                Active Support Agents ({activeAgents.length})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {activeAgents.map((agent) => (
                  <div
                    key={agent.uid}
                    className="rounded-lg border border-[#e4ecf5] bg-white px-3 py-2 text-xs"
                  >
                    <p className="font-semibold text-[#172b46] truncate">{agent.displayName}</p>
                    <p className="text-[11px] text-[#4e6179] truncate">{agent.departmentLabel}</p>
                    {agent.responsibilities && (
                      <p className="text-[11px] text-[#6a7d95] mt-0.5 line-clamp-2">
                        {agent.responsibilities}
                      </p>
                    )}
                    {agent.schedule && (
                      <p className="text-[10px] text-[#1265c8] mt-0.5">{agent.schedule}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-[#6d7f96] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#1265c8] shrink-0" />
            For account verification, password resets, or security alerts, check your registered
            email inbox. Never send passwords or OTP codes on WhatsApp.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2 text-amber-900">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <div>
              <p className="text-xs font-semibold">WhatsApp support is temporarily unavailable</p>
              <p className="text-[11px] text-amber-800 mt-0.5">
                Use Call Support ({phoneLocal}) or open the Support Portal ticket desk.
              </p>
            </div>
          </div>
          {fallbackPath && onNavigate && (
            <button
              type="button"
              onClick={handleOpenPortal}
              className="rounded-lg border border-[#cfdbe9] bg-white hover:bg-[#f3f6fa] text-[#172b46] text-xs font-medium px-3 py-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Support Portal
            </button>
          )}
        </div>
      )}
    </div>
  );
}
