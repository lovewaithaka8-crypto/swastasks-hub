import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  MessageCircle,
  Save,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import { useSupportConfig } from '../../context/SupportConfigContext';
import {
  COUNTRY_DIAL_OPTIONS,
  normalizeInternationalPhone,
  sanitizeDialCode,
} from '../../lib/phone';
import { buildWhatsAppSupportUrl } from '../../lib/whatsapp';
import {
  apiFetch,
  updateAdminSupportAgent,
  updateAdminSupportConfig,
} from '../../services/firestoreService';
import type {
  AdminUser,
  SupportAvailabilityStatus,
  SystemSupportSettings,
} from '../../types/admin';

interface WhatsAppSupportAdminPanelProps {
  adminUsers?: AdminUser[];
}

export function WhatsAppSupportAdminPanel({
  adminUsers = [],
}: WhatsAppSupportAdminPanelProps) {
  const { isSuperAdmin } = useAuth();
  const { supportConfig, refreshSupportConfig, setSupportConfigDirect } = useSupportConfig();

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingAgentUid, setSavingAgentUid] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [whatsappEnabled, setWhatsappEnabled] = useState(false);
  const [countryIso, setCountryIso] = useState('KE');
  const [countryCode, setCountryCode] = useState('+254');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [welcomeMessage, setWelcomeMessage] = useState(
    'Chat with SWAS TASKS Support on WhatsApp for real-time workspace assistance.'
  );
  const [prefilledMessage, setPrefilledMessage] = useState(
    'Hello SWAS TASKS Support, I need assistance with my workspace.'
  );
  const [supportHours, setSupportHours] = useState('Mon - Sat, 08:00 - 20:00 EAT');
  const [availabilityStatus, setAvailabilityStatus] =
    useState<SupportAvailabilityStatus>('online');

  const [agentDrafts, setAgentDrafts] = useState<
    Record<
      string,
      {
        supportAgentActive: boolean;
        supportResponsibilities: string;
        supportSchedule: string;
      }
    >
  >({});

  const hydrateFromConfig = (cfg: SystemSupportSettings) => {
    setWhatsappEnabled(Boolean(cfg.whatsappEnabled));
    const cleanDial = sanitizeDialCode(cfg.countryCode || '+254') || '+254';
    setCountryCode(cleanDial);
    const matchedCountry = COUNTRY_DIAL_OPTIONS.find((opt) => opt.dialCode === cleanDial);
    setCountryIso(matchedCountry ? matchedCountry.iso : 'OTHER');
    setWhatsappNumber(cfg.whatsappNumber || '');
    if (cfg.welcomeMessage) setWelcomeMessage(cfg.welcomeMessage);
    if (cfg.prefilledMessage) setPrefilledMessage(cfg.prefilledMessage);
    if (cfg.supportHours) setSupportHours(cfg.supportHours);
    setAvailabilityStatus(cfg.availabilityStatus || 'offline');
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<{ support: SystemSupportSettings }>('/api/v1/admin/support-config')
      .then((res) => {
        if (!active || !res?.support) return;
        hydrateFromConfig(res.support);
        setSupportConfigDirect(res.support);
      })
      .catch(() => {
        if (active && supportConfig) {
          hydrateFromConfig(supportConfig);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [setSupportConfigDirect]);

  useEffect(() => {
    const nextDrafts: Record<
      string,
      {
        supportAgentActive: boolean;
        supportResponsibilities: string;
        supportSchedule: string;
      }
    > = {};
    for (const staff of adminUsers) {
      nextDrafts[staff.uid] = {
        supportAgentActive: Boolean(staff.supportAgentActive),
        supportResponsibilities: staff.supportResponsibilities || '',
        supportSchedule: staff.supportSchedule || '',
      };
    }
    setAgentDrafts(nextDrafts);
  }, [adminUsers]);

  const phoneCheck = useMemo(
    () => normalizeInternationalPhone(whatsappNumber, countryCode),
    [whatsappNumber, countryCode]
  );

  const previewConfig: SystemSupportSettings = useMemo(
    () => ({
      settingId: 'support',
      whatsappEnabled,
      whatsappNumber: phoneCheck.ok ? phoneCheck.e164 : whatsappNumber.trim(),
      countryCode: phoneCheck.ok ? phoneCheck.countryCode : sanitizeDialCode(countryCode) || '+254',
      whatsappLink: phoneCheck.ok ? `https://wa.me/${phoneCheck.digits}` : '',
      welcomeMessage: welcomeMessage.trim(),
      prefilledMessage: prefilledMessage.trim(),
      supportHours: supportHours.trim(),
      availabilityStatus,
      activeAgents: supportConfig.activeAgents || [],
      isConfigured: Boolean(whatsappEnabled && phoneCheck.ok),
      updatedAt: supportConfig.updatedAt || '',
    }),
    [
      whatsappEnabled,
      phoneCheck,
      whatsappNumber,
      countryCode,
      welcomeMessage,
      prefilledMessage,
      supportHours,
      availabilityStatus,
      supportConfig.activeAgents,
      supportConfig.updatedAt,
    ]
  );

  const previewUrl = useMemo(
    () =>
      buildWhatsAppSupportUrl(previewConfig, {
        pageName: 'Admin Support Preview',
        role: 'client',
        topic: 'Workspace Verification Test',
      }),
    [previewConfig]
  );

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (whatsappEnabled && !phoneCheck.ok) {
      setFeedback({
        type: 'err',
        text:
          phoneCheck.error ||
          'Enter a valid WhatsApp phone number before enabling WhatsApp Customer Support.',
      });
      return;
    }

    setSavingConfig(true);
    try {
      const updated = await updateAdminSupportConfig({
        whatsappEnabled,
        whatsappNumber: phoneCheck.ok ? phoneCheck.e164 : whatsappNumber.trim(),
        countryCode: phoneCheck.ok ? phoneCheck.countryCode : sanitizeDialCode(countryCode) || '+254',
        welcomeMessage: welcomeMessage.trim(),
        prefilledMessage: prefilledMessage.trim(),
        supportHours: supportHours.trim(),
        availabilityStatus,
      });
      hydrateFromConfig(updated);
      setSupportConfigDirect(updated);
      void refreshSupportConfig();
      setFeedback({
        type: 'ok',
        text: updated.whatsappEnabled
          ? `WhatsApp Customer Support saved and active for ${updated.whatsappNumber}.`
          : 'WhatsApp Customer Support settings saved (currently paused/disabled).',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save WhatsApp support settings.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveAgent = async (staff: AdminUser) => {
    const draft = agentDrafts[staff.uid];
    if (!draft) return;
    setSavingAgentUid(staff.uid);
    setFeedback(null);
    try {
      const res = await updateAdminSupportAgent(staff.uid, {
        supportAgentActive: draft.supportAgentActive,
        supportResponsibilities: draft.supportResponsibilities.trim(),
        supportSchedule: draft.supportSchedule.trim(),
      });
      if (res.support) {
        setSupportConfigDirect(res.support);
      }
      setFeedback({
        type: 'ok',
        text: `Updated WhatsApp Support Desk assignment for ${staff.displayName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update support agent.',
      });
    } finally {
      setSavingAgentUid(null);
    }
  };

  const activeStaffRecords = useMemo(
    () =>
      adminUsers.filter(
        (u) => u.status === 'active' || u.supportAgentActive
      ),
    [adminUsers]
  );

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-[#128C7E]" />
              <h2 className="typo-card-heading text-[#172B46]">
                WhatsApp Customer Support Configuration
              </h2>
            </div>
            <p className="mt-1 typo-meta text-[#75869D]">
              Stored in Firestore (<span className="font-mono">systemSettings/support</span>).
              Controls the live WhatsApp Support buttons across public pages, registration/login,
              and Client/Worker dashboards.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold whitespace-nowrap shrink-0 ${
              whatsappEnabled && phoneCheck.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            {whatsappEnabled && phoneCheck.ok ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                Live on Platform
              </>
            ) : (
              <>
                <AlertCircle className="w-3.5 h-3.5" />
                Disabled / Unconfigured
              </>
            )}
          </span>
        </div>

        {feedback && (
          <div
            className={`p-3 rounded-md typo-meta border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-[#15966B]'
                : 'bg-red-50 border-red-200 text-[#D34552]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {loading ? (
          <p className="typo-meta text-[#75869D]">Loading WhatsApp support settings...</p>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <form onSubmit={handleSaveConfig} className="xl:col-span-2 space-y-4">
              <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg border border-slate-200 bg-[#F8FAFC] cursor-pointer">
                <div>
                  <p className="typo-body font-semibold text-[#172B46]">
                    Enable WhatsApp Customer Support
                  </p>
                  <p className="typo-meta text-[#75869D]">
                    When disabled or unconfigured, broken wa.me links are automatically suppressed.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={whatsappEnabled}
                  onChange={(e) => setWhatsappEnabled(e.target.checked)}
                  className="h-4 w-4 accent-[#128C7E]"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Country &amp; Dial Code
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={countryIso}
                      onChange={(e) => {
                        const iso = e.target.value;
                        setCountryIso(iso);
                        const match = COUNTRY_DIAL_OPTIONS.find((opt) => opt.iso === iso);
                        if (match && match.iso !== 'OTHER') {
                          setCountryCode(match.dialCode);
                        }
                      }}
                      className="flex-1 min-w-0 px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                    >
                      {COUNTRY_DIAL_OPTIONS.map((opt) => (
                        <option key={opt.iso} value={opt.iso}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={countryCode}
                      onChange={(e) => setCountryCode(sanitizeDialCode(e.target.value) || '+')}
                      disabled={countryIso !== 'OTHER'}
                      className="w-20 px-2.5 py-2 typo-input font-mono text-center border border-slate-300 rounded-md disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Official Support WhatsApp Number
                  </label>
                  <input
                    type="tel"
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="e.g. 712345678 or +254712345678"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                  {whatsappNumber.trim() ? (
                    phoneCheck.ok ? (
                      <p className="mt-1 text-[11px] font-mono text-[#15966B]">
                        Normalized: {phoneCheck.e164} · https://wa.me/{phoneCheck.digits}
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-[#D34552]">{phoneCheck.error}</p>
                    )
                  ) : null}
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Support Hours
                  </label>
                  <input
                    type="text"
                    value={supportHours}
                    onChange={(e) => setSupportHours(e.target.value)}
                    placeholder="Mon - Sat, 08:00 - 20:00 EAT"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Availability Status
                  </label>
                  <select
                    value={availabilityStatus}
                    onChange={(e) =>
                      setAvailabilityStatus(e.target.value as SupportAvailabilityStatus)
                    }
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                  >
                    <option value="online">Online</option>
                    <option value="away">Away / Limited</option>
                    <option value="offline">Offline</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Support Welcome Message
                </label>
                <textarea
                  rows={2}
                  maxLength={320}
                  value={welcomeMessage}
                  onChange={(e) => setWelcomeMessage(e.target.value)}
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Default Prefilled WhatsApp Starter Message
                </label>
                <textarea
                  rows={2}
                  maxLength={320}
                  value={prefilledMessage}
                  onChange={(e) => setPrefilledMessage(e.target.value)}
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
                <p className="mt-1 text-[11px] text-[#75869D]">
                  Section and account role context are appended automatically; passwords, OTPs, and
                  secret tokens are automatically stripped.
                </p>
              </div>

              <button
                type="submit"
                disabled={savingConfig}
                className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{savingConfig ? 'Saving Configuration...' : 'Save WhatsApp Support Settings'}</span>
              </button>
            </form>

            {/* Live Button Preview */}
            <div className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 space-y-3 h-fit">
              <div className="flex items-center justify-between">
                <p className="typo-label text-[#172B46]">Live WhatsApp Button Preview</p>
                <ShieldCheck className="w-4 h-4 text-[#1265C8]" />
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                <p className="text-xs font-semibold text-[#172B46]">SWAS TASKS Support</p>
                <p className="text-xs text-[#546881] leading-relaxed">
                  {welcomeMessage || 'Chat with SWAS TASKS Support on WhatsApp.'}
                </p>
                <p className="text-[11px] text-[#75869D]">Hours: {supportHours || 'Not set'}</p>
                {previewUrl ? (
                  <a
                    href={previewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white font-semibold text-xs px-4 py-2.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Chat with Support</span>
                    <ExternalLink className="w-3.5 h-3.5 opacity-85" />
                  </a>
                ) : (
                  <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800">
                    WhatsApp support is temporarily unavailable (disabled or invalid number).
                  </div>
                )}
              </div>
              <p className="text-[11px] text-[#75869D]">
                Email verification &amp; password recovery remain active independently via Firebase
                Auth &amp; <span className="font-mono">sswastasksorg@gmail.com</span>.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Super Admin Real Support Agents Roster */}
      {isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-[#1265C8]" />
                <h2 className="typo-card-heading text-[#172B46]">
                  Support Agents Roster (Real Staff Records)
                </h2>
              </div>
              <p className="mt-1 typo-meta text-[#75869D]">
                Designate verified Control Centre staff from <span className="font-mono">admin_users</span>{' '}
                to serve on the Support Desk. Only display name, department label, responsibilities,
                and schedule are published to the public roster (zero private PII exposed).
              </p>
            </div>
            <span className="text-xs font-semibold text-[#1265C8] bg-[#E9F2FF] px-2.5 py-1 rounded-full whitespace-nowrap shrink-0">
              {activeStaffRecords.filter((u) => agentDrafts[u.uid]?.supportAgentActive).length} Active Agents
            </span>
          </div>

          {activeStaffRecords.length === 0 ? (
            <p className="typo-meta text-[#75869D]">
              No active staff accounts available in <span className="font-mono">admin_users</span>.
            </p>
          ) : (
            <div className="space-y-3">
              {activeStaffRecords.map((staff) => {
                const draft = agentDrafts[staff.uid] || {
                  supportAgentActive: Boolean(staff.supportAgentActive),
                  supportResponsibilities: staff.supportResponsibilities || '',
                  supportSchedule: staff.supportSchedule || '',
                };
                const deptLabel =
                  EIGHT_DEPARTMENTS.find((d) => d.id === staff.primaryDepartment)?.label ||
                  staff.primaryDepartment ||
                  'Operations';
                return (
                  <div
                    key={staff.uid}
                    className="rounded-lg border border-slate-200 p-4 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center"
                  >
                    <div className="lg:col-span-3 min-w-0">
                      <p className="typo-body font-semibold text-[#172B46] truncate">
                        {staff.displayName}
                      </p>
                      <p className="typo-meta text-[#75869D] truncate">
                        {deptLabel} · {staff.role}
                      </p>
                      <label className="mt-2 inline-flex items-center gap-2 text-xs font-medium text-[#172B46] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.supportAgentActive}
                          onChange={(e) =>
                            setAgentDrafts((prev) => ({
                              ...prev,
                              [staff.uid]: {
                                ...draft,
                                supportAgentActive: e.target.checked,
                              },
                            }))
                          }
                          className="accent-[#1265C8]"
                        />
                        <span>Active Support Agent</span>
                      </label>
                    </div>

                    <div className="lg:col-span-4">
                      <label className="block text-[11px] font-medium text-[#5b6d85] mb-1">
                        Support Responsibilities
                      </label>
                      <input
                        type="text"
                        maxLength={220}
                        value={draft.supportResponsibilities}
                        onChange={(e) =>
                          setAgentDrafts((prev) => ({
                            ...prev,
                            [staff.uid]: {
                              ...draft,
                              supportResponsibilities: e.target.value,
                            },
                          }))
                        }
                        placeholder="e.g. Client onboarding, withdrawal reviews & disputes"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>

                    <div className="lg:col-span-3">
                      <label className="block text-[11px] font-medium text-[#5b6d85] mb-1">
                        Shift / Schedule
                      </label>
                      <input
                        type="text"
                        maxLength={120}
                        value={draft.supportSchedule}
                        onChange={(e) =>
                          setAgentDrafts((prev) => ({
                            ...prev,
                            [staff.uid]: {
                              ...draft,
                              supportSchedule: e.target.value,
                            },
                          }))
                        }
                        placeholder="e.g. Mon-Fri 08:00-17:00 EAT"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>

                    <div className="lg:col-span-2 flex justify-end">
                      <button
                        type="button"
                        disabled={savingAgentUid === staff.uid}
                        onClick={() => void handleSaveAgent(staff)}
                        className="px-3.5 py-2 text-xs font-semibold text-white bg-[#102B50] hover:bg-[#1265C8] rounded-md disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {savingAgentUid === staff.uid ? 'Saving...' : 'Save Agent'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
