import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  HelpCircle,
  History,
  Lock,
  Megaphone,
  MessageCircle,
  Palette,
  Phone,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { useAuth } from '../../context/AuthContext';
import { useSupportConfig } from '../../context/SupportConfigContext';
import {
  COUNTRY_DIAL_OPTIONS,
  DEFAULT_OFFICIAL_SUPPORT_CONTACT,
  normalizeInternationalPhone,
  sanitizeDialCode,
} from '../../lib/phone';
import { buildTelSupportUrl, buildWhatsAppSupportUrl } from '../../lib/whatsapp';
import {
  deleteAdminSupportAnnouncement,
  deleteAdminSupportFaq,
  fetchAdminSupportPortalData,
  saveAdminSupportAnnouncement,
  saveAdminSupportFaq,
  updateAdminSupportAgent,
  updateAdminSupportConfig,
  uploadSupportPortalAsset,
} from '../../services/firestoreService';
import type {
  ActivityLog,
  AdminUser,
  SupportAnnouncementItem,
  SupportAvailabilityStatus,
  SupportFaqItem,
  SupportStaffMember,
  SystemSupportSettings,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';

interface WhatsAppSupportAdminPanelProps {
  adminUsers?: AdminUser[];
}

export function WhatsAppSupportAdminPanel({
  adminUsers = [],
}: WhatsAppSupportAdminPanelProps) {
  const { adminProfile, isSuperAdmin } = useAuth();
  const { supportConfig, refreshSupportConfig, setSupportConfigDirect } = useSupportConfig();

  const [loading, setLoading] = useState(true);
  const [canEditGlobalContact, setCanEditGlobalContact] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [uploadingAsset, setUploadingAsset] = useState<'logo' | 'background' | null>(null);
  const [assetUploadProgress, setAssetUploadProgress] = useState(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

  // Core Support & Contact Form State
  const [businessName, setBusinessName] = useState<string>(DEFAULT_OFFICIAL_SUPPORT_CONTACT.businessName);
  const [country, setCountry] = useState<string>(DEFAULT_OFFICIAL_SUPPORT_CONTACT.country);
  const [whatsappEnabled, setWhatsappEnabled] = useState(true);
  const [countryIso, setCountryIso] = useState<string>('KE');
  const [countryCode, setCountryCode] = useState<string>(DEFAULT_OFFICIAL_SUPPORT_CONTACT.countryCode);
  const [supportPhone, setSupportPhone] = useState<string>(DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone);
  const [whatsappNumber, setWhatsappNumber] = useState<string>(
    DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone
  );
  const [supportEmail, setSupportEmail] = useState<string>(DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail);
  const [supportHours, setSupportHours] = useState('Mon - Sat · 08:00 - 18:00 EAT');
  const [availabilityStatus, setAvailabilityStatus] =
    useState<SupportAvailabilityStatus>('online');

  // Portal Branding & Messaging State
  const [portalHeading, setPortalHeading] = useState('SWAS TASKS Customer Support Portal');
  const [portalDescription, setPortalDescription] = useState(
    'Official help centre for Clients, Workers, and Staff.'
  );
  const [welcomeMessage, setWelcomeMessage] = useState(
    'Reach SWAS TASKS Customer Support via live phone call, WhatsApp chat, or structured support tickets.'
  );
  const [prefilledMessage, setPrefilledMessage] = useState(
    'Hello SWAS TASKS Support, I need assistance with my account or task workspace.'
  );
  const [supportInstructions, setSupportInstructions] = useState('');
  const [categoriesInput, setCategoriesInput] = useState(
    'Account & Verification, Task & Marketplace, Payments & Withdrawals, Disputes & Safety'
  );
  const [logoUrl, setLogoUrl] = useState('');
  const [backgroundImageUrl, setBackgroundImageUrl] = useState('');
  const [themePrimaryColor, setThemePrimaryColor] = useState('#0A192F');
  const [themeAccentColor, setThemeAccentColor] = useState('#1265C8');
  const [themeSurfaceTone, setThemeSurfaceTone] = useState<
    'dark_navy_glass' | 'royal_slate' | 'emerald_night'
  >('dark_navy_glass');
  const [autoResponseEnabled, setAutoResponseEnabled] = useState(true);
  const [autoResponseMessage, setAutoResponseMessage] = useState('');
  const [emergencyNoticeEnabled, setEmergencyNoticeEnabled] = useState(false);
  const [emergencyNoticeTitle, setEmergencyNoticeTitle] = useState('');
  const [emergencyNoticeMessage, setEmergencyNoticeMessage] = useState('');

  // FAQs, Support Announcements, Staff Permissions & Audit Logs
  const [faqs, setFaqs] = useState<SupportFaqItem[]>([]);
  const [editingFaqId, setEditingFaqId] = useState<string | null>(null);
  const [faqQuestion, setFaqQuestion] = useState('');
  const [faqAnswer, setFaqAnswer] = useState('');
  const [faqCategory, setFaqCategory] = useState('General');
  const [faqOrder, setFaqOrder] = useState(0);
  const [faqActive, setFaqActive] = useState(true);
  const [savingFaq, setSavingFaq] = useState(false);
  const [deleteFaqTarget, setDeleteFaqTarget] = useState<SupportFaqItem | null>(null);

  const [portalAnnouncements, setPortalAnnouncements] = useState<SupportAnnouncementItem[]>([]);
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annSeverity, setAnnSeverity] = useState<'info' | 'warning' | 'critical'>('info');
  const [annAudience, setAnnAudience] = useState<'all' | 'clients' | 'workers' | 'staff'>('all');
  const [annActive, setAnnActive] = useState(true);
  const [savingAnn, setSavingAnn] = useState(false);
  const [deleteAnnTarget, setDeleteAnnTarget] = useState<SupportAnnouncementItem | null>(null);

  const [supportStaffRecords, setSupportStaffRecords] = useState<SupportStaffMember[]>([]);
  const [auditLogs, setAuditLogs] = useState<ActivityLog[]>([]);
  const [savingAgentUid, setSavingAgentUid] = useState<string | null>(null);
  const [agentDrafts, setAgentDrafts] = useState<
    Record<
      string,
      {
        supportAgentActive: boolean;
        supportResponsibilities: string;
        supportSchedule: string;
        canEditGlobalContact: boolean;
        roleTitle: string;
      }
    >
  >({});

  const hydrateFromConfig = useCallback((cfg: SystemSupportSettings) => {
    setBusinessName(cfg.businessName || DEFAULT_OFFICIAL_SUPPORT_CONTACT.businessName);
    setCountry(cfg.country || DEFAULT_OFFICIAL_SUPPORT_CONTACT.country);
    setWhatsappEnabled(Boolean(cfg.whatsappEnabled));
    const cleanDial = sanitizeDialCode(cfg.countryCode || '+254') || '+254';
    setCountryCode(cleanDial);
    const matchedCountry = COUNTRY_DIAL_OPTIONS.find((opt) => opt.dialCode === cleanDial);
    setCountryIso(matchedCountry ? matchedCountry.iso : 'OTHER');
    setSupportPhone(cfg.supportPhone || DEFAULT_OFFICIAL_SUPPORT_CONTACT.localPhone);
    setWhatsappNumber(cfg.whatsappNumber || DEFAULT_OFFICIAL_SUPPORT_CONTACT.internationalPhone);
    setSupportEmail(cfg.supportEmail || DEFAULT_OFFICIAL_SUPPORT_CONTACT.supportEmail);
    if (cfg.supportHours) setSupportHours(cfg.supportHours);
    setAvailabilityStatus(cfg.availabilityStatus || 'online');
    if (cfg.portalHeading) setPortalHeading(cfg.portalHeading);
    if (cfg.portalDescription) setPortalDescription(cfg.portalDescription);
    if (cfg.welcomeMessage) setWelcomeMessage(cfg.welcomeMessage);
    if (cfg.prefilledMessage) setPrefilledMessage(cfg.prefilledMessage);
    setSupportInstructions(cfg.supportInstructions || '');
    if (cfg.supportCategories?.length) {
      setCategoriesInput(cfg.supportCategories.join(', '));
    }
    setLogoUrl(cfg.logoUrl || '');
    setBackgroundImageUrl(cfg.backgroundImageUrl || '');
    setThemePrimaryColor(cfg.themePrimaryColor || '#0A192F');
    setThemeAccentColor(cfg.themeAccentColor || '#1265C8');
    setThemeSurfaceTone(cfg.themeSurfaceTone || 'dark_navy_glass');
    setAutoResponseEnabled(cfg.autoResponseEnabled !== false);
    setAutoResponseMessage(cfg.autoResponseMessage || '');
    setEmergencyNoticeEnabled(Boolean(cfg.emergencyNoticeEnabled));
    setEmergencyNoticeTitle(cfg.emergencyNoticeTitle || '');
    setEmergencyNoticeMessage(cfg.emergencyNoticeMessage || '');
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminSupportPortalData();
      hydrateFromConfig(data.support);
      setSupportConfigDirect(data.support);
      setCanEditGlobalContact(Boolean(data.canEditGlobalContact));
      setFaqs(data.faqs || []);
      setPortalAnnouncements(data.announcements || []);
      setSupportStaffRecords(data.staff || []);
      setAuditLogs(data.auditLogs || []);
    } catch {
      if (supportConfig) hydrateFromConfig(supportConfig);
    } finally {
      setLoading(false);
    }
  }, [hydrateFromConfig, setSupportConfigDirect]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const staffMap = new Map(supportStaffRecords.map((m) => [m.uid, m]));
    const nextDrafts: Record<
      string,
      {
        supportAgentActive: boolean;
        supportResponsibilities: string;
        supportSchedule: string;
        canEditGlobalContact: boolean;
        roleTitle: string;
      }
    > = {};
    for (const staff of adminUsers) {
      const rec = staffMap.get(staff.uid);
      nextDrafts[staff.uid] = {
        supportAgentActive: Boolean(rec?.active ?? staff.supportAgentActive),
        supportResponsibilities: rec?.responsibilities ?? staff.supportResponsibilities ?? '',
        supportSchedule: rec?.schedule ?? staff.supportSchedule ?? '',
        canEditGlobalContact: Boolean(rec?.canEditGlobalContact),
        roleTitle: rec?.roleTitle || (staff.role === 'SUPER_ADMIN' ? 'Support Lead' : 'Support Officer'),
      };
    }
    setAgentDrafts(nextDrafts);
  }, [adminUsers, supportStaffRecords]);

  const phoneCheck = useMemo(
    () => normalizeInternationalPhone(supportPhone || whatsappNumber, countryCode),
    [supportPhone, whatsappNumber, countryCode]
  );

  const waCheck = useMemo(
    () => normalizeInternationalPhone(whatsappNumber || supportPhone, countryCode),
    [whatsappNumber, supportPhone, countryCode]
  );

  const previewConfig: SystemSupportSettings = useMemo(
    () => ({
      settingId: 'default',
      businessName: businessName.trim() || 'SWAS TASKS',
      country: country.trim() || 'Kenya',
      whatsappEnabled,
      whatsappNumber: waCheck.ok ? waCheck.e164 : whatsappNumber.trim(),
      supportPhone: supportPhone.trim(),
      supportPhoneInternational: phoneCheck.ok ? phoneCheck.e164 : whatsappNumber.trim(),
      supportEmail: supportEmail.trim(),
      countryCode: phoneCheck.ok ? phoneCheck.countryCode : sanitizeDialCode(countryCode) || '+254',
      whatsappLink: waCheck.ok ? `https://wa.me/${waCheck.digits}` : '',
      welcomeMessage: welcomeMessage.trim(),
      prefilledMessage: prefilledMessage.trim(),
      supportHours: supportHours.trim(),
      availabilityStatus,
      portalHeading: portalHeading.trim(),
      portalDescription: portalDescription.trim(),
      logoUrl,
      backgroundImageUrl,
      themePrimaryColor,
      themeAccentColor,
      themeSurfaceTone,
      activeAgents: supportConfig.activeAgents || [],
      isConfigured: Boolean(whatsappEnabled && waCheck.ok),
      updatedAt: supportConfig.updatedAt || '',
    }),
    [
      businessName,
      country,
      whatsappEnabled,
      waCheck,
      whatsappNumber,
      supportPhone,
      phoneCheck,
      supportEmail,
      countryCode,
      welcomeMessage,
      prefilledMessage,
      supportHours,
      availabilityStatus,
      portalHeading,
      portalDescription,
      logoUrl,
      backgroundImageUrl,
      themePrimaryColor,
      themeAccentColor,
      themeSurfaceTone,
      supportConfig.activeAgents,
      supportConfig.updatedAt,
    ]
  );

  const previewWaUrl = useMemo(
    () =>
      buildWhatsAppSupportUrl(previewConfig, {
        pageName: 'Admin Support Preview',
        role: 'client',
        topic: 'Support Portal Verification',
      }),
    [previewConfig]
  );

  const previewTelUrl = useMemo(() => buildTelSupportUrl(previewConfig), [previewConfig]);

  const handleUploadAsset = async (kind: 'logo' | 'background', file?: File | null) => {
    if (!file || !adminProfile) return;
    setUploadingAsset(kind);
    setAssetUploadProgress(0);
    setFeedback(null);
    try {
      const url = await uploadSupportPortalAsset(adminProfile, kind, file, (pct) => {
        setAssetUploadProgress(pct);
      });
      if (kind === 'logo') setLogoUrl(url);
      else setBackgroundImageUrl(url);
      setFeedback({
        type: 'ok',
        text: `${kind === 'logo' ? 'Portal logo' : 'Background image'} uploaded. Save portal settings to publish.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Asset upload failed.',
      });
    } finally {
      setUploadingAsset(null);
      setAssetUploadProgress(0);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (whatsappEnabled && !waCheck.ok) {
      setFeedback({
        type: 'err',
        text: waCheck.error || 'Enter a valid WhatsApp phone number before enabling WhatsApp Support.',
      });
      return;
    }

    const categories = categoriesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15);

    setSavingConfig(true);
    try {
      const updated = await updateAdminSupportConfig({
        businessName: businessName.trim(),
        country: country.trim(),
        whatsappEnabled,
        whatsappNumber: waCheck.ok ? waCheck.e164 : whatsappNumber.trim(),
        supportPhone: phoneCheck.ok ? phoneCheck.e164 : supportPhone.trim(),
        supportEmail: supportEmail.trim() || undefined,
        countryCode: phoneCheck.ok ? phoneCheck.countryCode : sanitizeDialCode(countryCode) || '+254',
        welcomeMessage: welcomeMessage.trim(),
        prefilledMessage: prefilledMessage.trim(),
        supportHours: supportHours.trim(),
        availabilityStatus,
        portalHeading: portalHeading.trim(),
        portalDescription: portalDescription.trim(),
        logoUrl,
        backgroundImageUrl,
        themePrimaryColor,
        themeAccentColor,
        themeSurfaceTone,
        autoResponseEnabled,
        autoResponseMessage: autoResponseMessage.trim(),
        emergencyNoticeEnabled,
        emergencyNoticeTitle: emergencyNoticeTitle.trim(),
        emergencyNoticeMessage: emergencyNoticeMessage.trim(),
        supportInstructions: supportInstructions.trim(),
        supportCategories: categories,
      });
      hydrateFromConfig(updated);
      setSupportConfigDirect(updated);
      void refreshSupportConfig();
      await loadAll();
      setFeedback({
        type: 'ok',
        text: `Support Portal updated for ${updated.businessName} (${updated.supportPhone || updated.whatsappNumber}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save support portal configuration.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveFaq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!faqQuestion.trim() || !faqAnswer.trim()) return;
    setSavingFaq(true);
    setFeedback(null);
    try {
      await saveAdminSupportFaq(
        {
          question: faqQuestion.trim(),
          answer: faqAnswer.trim(),
          category: faqCategory.trim() || 'General',
          order: Number(faqOrder) || 0,
          active: faqActive,
        },
        editingFaqId || undefined
      );
      setEditingFaqId(null);
      setFaqQuestion('');
      setFaqAnswer('');
      setFaqOrder(0);
      setFaqActive(true);
      await loadAll();
      setFeedback({ type: 'ok', text: 'Support FAQ saved and synced to the public portal.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save FAQ.' });
    } finally {
      setSavingFaq(false);
    }
  };

  const handleDeleteFaq = async () => {
    if (!deleteFaqTarget) return;
    try {
      await deleteAdminSupportFaq(deleteFaqTarget.faqId);
      setDeleteFaqTarget(null);
      await loadAll();
      setFeedback({ type: 'ok', text: 'FAQ removed.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to delete FAQ.' });
    }
  };

  const handleSavePortalAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annMessage.trim()) return;
    setSavingAnn(true);
    setFeedback(null);
    try {
      await saveAdminSupportAnnouncement(
        {
          title: annTitle.trim(),
          message: annMessage.trim(),
          severity: annSeverity,
          audience: annAudience,
          active: annActive,
        },
        editingAnnId || undefined
      );
      setEditingAnnId(null);
      setAnnTitle('');
      setAnnMessage('');
      setAnnSeverity('info');
      setAnnAudience('all');
      setAnnActive(true);
      await loadAll();
      setFeedback({ type: 'ok', text: 'Support Portal notice saved.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save support announcement.',
      });
    } finally {
      setSavingAnn(false);
    }
  };

  const handleDeleteAnnouncement = async () => {
    if (!deleteAnnTarget) return;
    try {
      await deleteAdminSupportAnnouncement(deleteAnnTarget.announcementId);
      setDeleteAnnTarget(null);
      await loadAll();
      setFeedback({ type: 'ok', text: 'Support notice deleted.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete support notice.',
      });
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
        canEditGlobalContact: draft.canEditGlobalContact,
        roleTitle: draft.roleTitle.trim() || 'Support Officer',
      });
      if (res.support) setSupportConfigDirect(res.support);
      await loadAll();
      setFeedback({
        type: 'ok',
        text: `Updated Support Desk officer settings for ${staff.displayName}.`,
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
    () => adminUsers.filter((u) => u.status === 'active' || u.supportAgentActive),
    [adminUsers]
  );

  return (
    <div className="space-y-6">
      {/* Main Support Portal & Contact Manager */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-[#128C7E]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Support Portal &amp; Official Contact Customization
              </h2>
            </div>
            <p className="mt-1 typo-meta text-[#75869D]">
              Synced live to <span className="font-mono">support_settings/default</span> and{' '}
              <span className="font-mono">/support-portal</span> across public pages, Client, Worker, and Staff dashboards.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold whitespace-nowrap shrink-0 ${
              whatsappEnabled && waCheck.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            {whatsappEnabled && waCheck.ok ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                Portal Active · {supportPhone || waCheck.e164}
              </>
            ) : (
              <>
                <AlertCircle className="w-3.5 h-3.5" />
                WhatsApp Paused / Check Number
              </>
            )}
          </span>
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

        {loading ? (
          <p className="typo-meta text-[#75869D]">Loading Support Portal configuration...</p>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
            <form onSubmit={handleSaveConfig} className="xl:col-span-2 space-y-5">
              {!canEditGlobalContact ? (
                <div className="flex items-start gap-2.5 p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900">
                  <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Global Phone &amp; WhatsApp Contact Locked</p>
                    <p className="mt-0.5">
                      You can customize FAQs, notices, instructions, and branding, but only Super Administrators or delegated Platform Settings / Contact-Authorized Support Leads can change the official phone and WhatsApp numbers.
                    </p>
                  </div>
                </div>
              ) : null}

              <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg border border-slate-200 bg-[#F8FAFC] cursor-pointer">
                <div>
                  <p className="typo-body font-semibold text-[#172B46]">
                    Enable WhatsApp Customer Support &amp; Floating Widget
                  </p>
                  <p className="typo-meta text-[#75869D]">
                    Controls WhatsApp chat links across the homepage, auth screens, and dashboards.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={whatsappEnabled}
                  onChange={(e) => setWhatsappEnabled(e.target.checked)}
                  className="h-4 w-4 accent-[#128C7E]"
                />
              </label>

              {/* Contact Numbers & Hours */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Business Name</label>
                  <input
                    type="text"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Country Name</label>
                  <input
                    type="text"
                    value={country}
                    disabled={!canEditGlobalContact}
                    onChange={(e) => setCountry(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md disabled:bg-slate-100"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Country &amp; Dial Code
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={countryIso}
                      disabled={!canEditGlobalContact}
                      onChange={(e) => {
                        const iso = e.target.value;
                        setCountryIso(iso);
                        const match = COUNTRY_DIAL_OPTIONS.find((opt) => opt.iso === iso);
                        if (match && match.iso !== 'OTHER') {
                          setCountryCode(match.dialCode);
                          setCountry(match.label.split('(')[0].trim());
                        }
                      }}
                      className="flex-1 min-w-0 px-3 py-2 typo-input border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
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
                      disabled={!canEditGlobalContact || countryIso !== 'OTHER'}
                      onChange={(e) => setCountryCode(sanitizeDialCode(e.target.value) || '+')}
                      className="w-20 px-2.5 py-2 typo-input font-mono text-center border border-slate-300 rounded-md disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Support Call Phone Number
                  </label>
                  <input
                    type="tel"
                    disabled={!canEditGlobalContact}
                    value={supportPhone}
                    onChange={(e) => setSupportPhone(e.target.value)}
                    placeholder="0743631804"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md disabled:bg-slate-100"
                  />
                  {phoneCheck.ok ? (
                    <p className="mt-1 text-[11px] font-mono text-[#15966B]">
                      International: {phoneCheck.e164}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-[#D34552]">{phoneCheck.error}</p>
                  )}
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    WhatsApp Support Number
                  </label>
                  <input
                    type="tel"
                    disabled={!canEditGlobalContact}
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="+254743631804"
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md disabled:bg-slate-100"
                  />
                  {waCheck.ok ? (
                    <p className="mt-1 text-[11px] font-mono text-[#15966B]">
                      https://wa.me/{waCheck.digits}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] text-[#D34552]">{waCheck.error}</p>
                  )}
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Account Security / Support Email
                  </label>
                  <input
                    type="email"
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Support Hours</label>
                  <input
                    type="text"
                    value={supportHours}
                    onChange={(e) => setSupportHours(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Live Availability Status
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

              {/* Portal Headings & Copy */}
              <div className="border-t border-slate-200 pt-4 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block typo-label text-[#172B46] mb-1">
                      Portal Hero Heading
                    </label>
                    <input
                      type="text"
                      value={portalHeading}
                      onChange={(e) => setPortalHeading(e.target.value)}
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block typo-label text-[#172B46] mb-1">
                      Portal Subtitle / Description
                    </label>
                    <textarea
                      rows={2}
                      value={portalDescription}
                      onChange={(e) => setPortalDescription(e.target.value)}
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">
                      Welcome Card Message
                    </label>
                    <textarea
                      rows={2}
                      value={welcomeMessage}
                      onChange={(e) => setWelcomeMessage(e.target.value)}
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block typo-label text-[#172B46] mb-1">
                      Prefilled WhatsApp Starter Message
                    </label>
                    <textarea
                      rows={2}
                      value={prefilledMessage}
                      onChange={(e) => setPrefilledMessage(e.target.value)}
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                    />
                  </div>
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Customer Safety &amp; Support Instructions
                  </label>
                  <textarea
                    rows={2}
                    value={supportInstructions}
                    onChange={(e) => setSupportInstructions(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>

                <div>
                  <label className="block typo-label text-[#172B46] mb-1">
                    Ticket &amp; Help Categories (comma separated)
                  </label>
                  <input
                    type="text"
                    value={categoriesInput}
                    onChange={(e) => setCategoriesInput(e.target.value)}
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {/* Theme, Glassmorphism Surface & Assets */}
              <div className="border-t border-slate-200 pt-4 space-y-4">
                <div className="flex items-center gap-2">
                  <Palette className="w-4 h-4 text-[#1265C8]" />
                  <h3 className="typo-label text-[#172B46]">
                    Visual Branding, Glassmorphism Theme &amp; Assets
                  </h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs text-[#546881] mb-1">Surface Theme</label>
                    <select
                      value={themeSurfaceTone}
                      onChange={(e) =>
                        setThemeSurfaceTone(
                          e.target.value as 'dark_navy_glass' | 'royal_slate' | 'emerald_night'
                        )
                      }
                      className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
                    >
                      <option value="dark_navy_glass">Dark Navy Glass</option>
                      <option value="royal_slate">Royal Slate Glass</option>
                      <option value="emerald_night">Emerald Night Glass</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#546881] mb-1">Primary Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={themePrimaryColor}
                        onChange={(e) => setThemePrimaryColor(e.target.value)}
                        className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                      />
                      <input
                        type="text"
                        value={themePrimaryColor}
                        onChange={(e) => setThemePrimaryColor(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 font-mono text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-[#546881] mb-1">Accent Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={themeAccentColor}
                        onChange={(e) => setThemeAccentColor(e.target.value)}
                        className="h-9 w-12 rounded border border-slate-300 cursor-pointer"
                      />
                      <input
                        type="text"
                        value={themeAccentColor}
                        onChange={(e) => setThemeAccentColor(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 font-mono text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-3 rounded-lg border border-slate-200 bg-[#F8FAFC] space-y-2">
                    <p className="text-xs font-semibold text-[#172B46]">Portal Logo</p>
                    <input
                      type="url"
                      value={logoUrl}
                      onChange={(e) => setLogoUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    />
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1265C8] bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {uploadingAsset === 'logo'
                          ? `Uploading (${assetUploadProgress}%)...`
                          : 'Upload Logo Image'}
                      </span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadAsset('logo', e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <div className="p-3 rounded-lg border border-slate-200 bg-[#F8FAFC] space-y-2">
                    <p className="text-xs font-semibold text-[#172B46]">Portal Hero Background</p>
                    <input
                      type="url"
                      value={backgroundImageUrl}
                      onChange={(e) => setBackgroundImageUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    />
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1265C8] bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {uploadingAsset === 'background'
                          ? `Uploading (${assetUploadProgress}%)...`
                          : 'Upload Background'}
                      </span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadAsset('background', e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Auto-Reply & Emergency Notice */}
              <div className="border-t border-slate-200 pt-4 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#172B46] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoResponseEnabled}
                    onChange={(e) => setAutoResponseEnabled(e.target.checked)}
                    className="accent-[#1265C8]"
                  />
                  <span>Enable Instant Ticket Auto-Reply Confirmation Message</span>
                </label>
                {autoResponseEnabled ? (
                  <textarea
                    rows={2}
                    value={autoResponseMessage}
                    onChange={(e) => setAutoResponseMessage(e.target.value)}
                    placeholder="Auto-reply text posted immediately when a ticket is created..."
                    className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                  />
                ) : null}

                <label className="flex items-center gap-2 text-xs font-semibold text-[#D34552] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={emergencyNoticeEnabled}
                    onChange={(e) => setEmergencyNoticeEnabled(e.target.checked)}
                    className="accent-[#D34552]"
                  />
                  <span>Display Urgent Support Banner at Top of Support Portal</span>
                </label>
                {emergencyNoticeEnabled ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg border border-red-200 bg-red-50/50">
                    <input
                      type="text"
                      value={emergencyNoticeTitle}
                      onChange={(e) => setEmergencyNoticeTitle(e.target.value)}
                      placeholder="Emergency Notice Title"
                      className="px-3 py-2 text-xs border border-red-200 rounded-md bg-white"
                    />
                    <input
                      type="text"
                      value={emergencyNoticeMessage}
                      onChange={(e) => setEmergencyNoticeMessage(e.target.value)}
                      placeholder="Emergency Notice Details"
                      className="px-3 py-2 text-xs border border-red-200 rounded-md bg-white"
                    />
                  </div>
                ) : null}
              </div>

              <button
                type="submit"
                disabled={savingConfig}
                className="inline-flex items-center gap-2 px-5 py-2.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{savingConfig ? 'Saving & Syncing...' : 'Save Support Portal Settings'}</span>
              </button>
            </form>

            {/* Dark Navy Glassmorphism Live Preview Card */}
            <div className="space-y-4 h-fit">
              <div
                className="rounded-xl p-5 text-white border border-white/15 shadow-lg space-y-4"
                style={{
                  background: `linear-gradient(145deg, ${themePrimaryColor}, #0F2747)`,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] uppercase tracking-wider text-white/75 font-semibold">
                    Live Portal Preview
                  </span>
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                </div>

                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt="Portal logo preview"
                    className="h-9 object-contain rounded"
                  />
                ) : null}

                <div>
                  <h3 className="text-base font-bold text-white">{portalHeading}</h3>
                  <p className="mt-1 text-xs text-white/75 leading-relaxed">{welcomeMessage}</p>
                </div>

                <div className="rounded-lg bg-white/10 border border-white/15 p-3 text-xs space-y-1">
                  <p className="font-mono font-semibold text-white">
                    {supportPhone || phoneCheck.e164 || '0743631804'} · {country}
                  </p>
                  <p className="text-white/75">
                    WhatsApp: <span className="font-mono">{waCheck.ok ? waCheck.e164 : whatsappNumber}</span>
                  </p>
                  <p className="text-white/75">Hours: {supportHours}</p>
                </div>

                <div className="space-y-2">
                  {previewTelUrl ? (
                    <a
                      href={previewTelUrl}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors"
                      style={{ backgroundColor: themeAccentColor }}
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>Call Support ({supportPhone})</span>
                    </a>
                  ) : null}

                  {previewWaUrl ? (
                    <a
                      href={previewWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#25D366] hover:bg-[#128C7E] text-white font-semibold text-xs px-4 py-2 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>WhatsApp Support</span>
                      <ExternalLink className="w-3 h-3 opacity-85" />
                    </a>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => {
                      const val = supportPhone || whatsappNumber;
                      if (val) {
                        void navigator.clipboard?.writeText(val);
                        setCopiedPreview(true);
                        setTimeout(() => setCopiedPreview(false), 1800);
                      }
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium px-4 py-2 transition-colors cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedPreview ? 'Copied Number!' : 'Copy Support Number'}</span>
                  </button>
                </div>
              </div>

              <div className="p-3.5 rounded-lg border border-slate-200 bg-[#F8FAFC] text-[11px] text-[#546881]">
                Public Support Portal link:{' '}
                <a
                  href="/support-portal"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-[#1265C8] hover:underline"
                >
                  /support-portal
                </a>
                . Account registration, email verification, and password recovery emails remain powered by Firebase Auth &amp; SWAS MAIL.
              </div>
            </div>
          </div>
        )}
      </div>

      {/* FAQs & Support Notices CRUD */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* FAQ Manager */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-[#1265C8]" />
              <h3 className="typo-card-heading text-[#172B46]">
                Support Portal FAQs ({faqs.length})
              </h3>
            </div>
          </div>

          <form onSubmit={handleSaveFaq} className="space-y-3 bg-[#F8FAFC] p-3.5 rounded-lg border border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={faqCategory}
                onChange={(e) => setFaqCategory(e.target.value)}
                placeholder="Category"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              />
              <input
                type="number"
                min={0}
                max={999}
                value={faqOrder}
                onChange={(e) => setFaqOrder(Number(e.target.value))}
                placeholder="Order"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              />
              <label className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[#172B46] cursor-pointer">
                <input
                  type="checkbox"
                  checked={faqActive}
                  onChange={(e) => setFaqActive(e.target.checked)}
                />
                <span>Active on Portal</span>
              </label>
            </div>
            <input
              type="text"
              required
              value={faqQuestion}
              onChange={(e) => setFaqQuestion(e.target.value)}
              placeholder="Frequently asked question..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            />
            <textarea
              rows={2}
              required
              value={faqAnswer}
              onChange={(e) => setFaqAnswer(e.target.value)}
              placeholder="Clear answer shown to customers..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={savingFaq}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingFaq ? 'Saving...' : editingFaqId ? 'Update FAQ' : 'Add FAQ'}</span>
              </button>
              {editingFaqId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingFaqId(null);
                    setFaqQuestion('');
                    setFaqAnswer('');
                  }}
                  className="px-3 py-1.5 text-xs text-[#546881] hover:text-[#172B46]"
                >
                  Cancel Edit
                </button>
              ) : null}
            </div>
          </form>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-80 overflow-y-auto">
            {faqs.length === 0 ? (
              <p className="p-4 typo-meta text-[#75869D]">No FAQs published yet.</p>
            ) : (
              faqs.map((f) => (
                <div key={f.faqId} className="p-3 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-[#172B46]">{f.question}</p>
                      <p className="text-[11px] text-[#75869D]">
                        {f.category} · Order #{f.order} · {f.active ? 'Active' : 'Hidden'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFaqId(f.faqId);
                          setFaqQuestion(f.question);
                          setFaqAnswer(f.answer);
                          setFaqCategory(f.category);
                          setFaqOrder(f.order);
                          setFaqActive(f.active);
                        }}
                        className="p-1 text-[#1265C8] hover:bg-slate-100 rounded"
                        title="Edit FAQ"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteFaqTarget(f)}
                        className="p-1 text-[#D34552] hover:bg-red-50 rounded"
                        title="Delete FAQ"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-[#546881]">{f.answer}</p>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Support Portal Announcements Manager */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-[#1265C8]" />
              <h3 className="typo-card-heading text-[#172B46]">
                Support Portal Notices ({portalAnnouncements.length})
              </h3>
            </div>
          </div>

          <form
            onSubmit={handleSavePortalAnnouncement}
            className="space-y-3 bg-[#F8FAFC] p-3.5 rounded-lg border border-slate-200"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={annSeverity}
                onChange={(e) => setAnnSeverity(e.target.value as 'info' | 'warning' | 'critical')}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="info">Info</option>
                <option value="warning">Warning</option>
                <option value="critical">Critical</option>
              </select>
              <select
                value={annAudience}
                onChange={(e) =>
                  setAnnAudience(e.target.value as 'all' | 'clients' | 'workers' | 'staff')
                }
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="all">All Users</option>
                <option value="clients">Clients</option>
                <option value="workers">Workers</option>
                <option value="staff">Staff</option>
              </select>
              <label className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-[#172B46] cursor-pointer">
                <input
                  type="checkbox"
                  checked={annActive}
                  onChange={(e) => setAnnActive(e.target.checked)}
                />
                <span>Active Notice</span>
              </label>
            </div>
            <input
              type="text"
              required
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Notice title..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            />
            <textarea
              rows={2}
              required
              value={annMessage}
              onChange={(e) => setAnnMessage(e.target.value)}
              placeholder="Notice details displayed on the Support Portal..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={savingAnn}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#102B50] hover:bg-[#1265C8] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingAnn ? 'Saving...' : editingAnnId ? 'Update Notice' : 'Add Notice'}</span>
              </button>
              {editingAnnId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingAnnId(null);
                    setAnnTitle('');
                    setAnnMessage('');
                  }}
                  className="px-3 py-1.5 text-xs text-[#546881] hover:text-[#172B46]"
                >
                  Cancel Edit
                </button>
              ) : null}
            </div>
          </form>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-80 overflow-y-auto">
            {portalAnnouncements.length === 0 ? (
              <p className="p-4 typo-meta text-[#75869D]">No portal notices created yet.</p>
            ) : (
              portalAnnouncements.map((item) => (
                <div key={item.announcementId} className="p-3 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-[#172B46]">{item.title}</p>
                      <p className="text-[11px] text-[#75869D] uppercase">
                        {item.severity} · {item.audience} · {item.active ? 'Active' : 'Paused'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAnnId(item.announcementId);
                          setAnnTitle(item.title);
                          setAnnMessage(item.message);
                          setAnnSeverity(item.severity);
                          setAnnAudience(item.audience);
                          setAnnActive(item.active);
                        }}
                        className="p-1 text-[#1265C8] hover:bg-slate-100 rounded"
                        title="Edit Notice"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteAnnTarget(item)}
                        className="p-1 text-[#D34552] hover:bg-red-50 rounded"
                        title="Delete Notice"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-[#546881]">{item.message}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Super Admin Support Staff & Contact Permission Roster */}
      {isSuperAdmin ? (
        <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-[#1265C8]" />
                <h2 className="typo-card-heading text-[#172B46]">
                  Support Staff &amp; Contact Governance Roster
                </h2>
              </div>
              <p className="mt-1 typo-meta text-[#75869D]">
                Assign Control Centre officers to <span className="font-mono">support_staff</span> and control who is authorized to change the official SWAS TASKS phone/WhatsApp number.
              </p>
            </div>
            <span className="text-xs font-semibold text-[#1265C8] bg-[#E9F2FF] px-2.5 py-1 rounded-full whitespace-nowrap shrink-0">
              {activeStaffRecords.filter((u) => agentDrafts[u.uid]?.supportAgentActive).length} Active Agents
            </span>
          </div>

          {activeStaffRecords.length === 0 ? (
            <p className="typo-meta text-[#75869D]">No active Control Centre staff records found.</p>
          ) : (
            <div className="space-y-3">
              {activeStaffRecords.map((staff) => {
                const draft = agentDrafts[staff.uid] || {
                  supportAgentActive: Boolean(staff.supportAgentActive),
                  supportResponsibilities: staff.supportResponsibilities || '',
                  supportSchedule: staff.supportSchedule || '',
                  canEditGlobalContact: false,
                  roleTitle: 'Support Officer',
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
                    <div className="lg:col-span-3 min-w-0 space-y-1.5">
                      <p className="typo-body font-semibold text-[#172B46] truncate">
                        {staff.displayName}
                      </p>
                      <p className="typo-meta text-[#75869D] truncate">
                        {deptLabel} · {staff.role}
                      </p>
                      <label className="flex items-center gap-2 text-xs font-medium text-[#172B46] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.supportAgentActive}
                          onChange={(e) =>
                            setAgentDrafts((prev) => ({
                              ...prev,
                              [staff.uid]: { ...draft, supportAgentActive: e.target.checked },
                            }))
                          }
                          className="accent-[#1265C8]"
                        />
                        <span>Active Support Agent</span>
                      </label>
                      <label className="flex items-center gap-2 text-xs font-medium text-[#B45309] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.canEditGlobalContact}
                          onChange={(e) =>
                            setAgentDrafts((prev) => ({
                              ...prev,
                              [staff.uid]: { ...draft, canEditGlobalContact: e.target.checked },
                            }))
                          }
                          className="accent-[#B45309]"
                        />
                        <span>Can Edit Phone / WhatsApp</span>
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
                            [staff.uid]: { ...draft, supportResponsibilities: e.target.value },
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
                            [staff.uid]: { ...draft, supportSchedule: e.target.value },
                          }))
                        }
                        placeholder="e.g. Mon-Sat 08:00-18:00 EAT"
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
                        {savingAgentUid === staff.uid ? 'Saving...' : 'Save Officer'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* Contact & Settings Change Audit History */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <History className="w-4 h-4 text-[#1265C8]" />
          <h3 className="typo-card-heading text-[#172B46]">
            Support Contact &amp; Portal Change History ({auditLogs.length})
          </h3>
        </div>
        {auditLogs.length === 0 ? (
          <p className="typo-meta text-[#75869D]">
            No portal contact changes recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full typo-table">
              <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                <tr>
                  <th className="px-3 py-2 font-medium">Event</th>
                  <th className="px-3 py-2 font-medium">Administrator</th>
                  <th className="px-3 py-2 font-medium">Changed Fields / Phone</th>
                  <th className="px-3 py-2 font-medium text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.slice(0, 20).map((log) => {
                  const meta = (log.metadata || {}) as Record<string, unknown>;
                  const fields = Array.isArray(meta.changedFields)
                    ? (meta.changedFields as string[]).join(', ')
                    : 'Settings updated';
                  return (
                    <tr key={log.eventId}>
                      <td className="px-3 py-2 font-medium text-[#172B46]">{log.action}</td>
                      <td className="px-3 py-2 typo-meta text-[#546881]">
                        {log.actorEmail || log.actorId}
                      </td>
                      <td className="px-3 py-2 typo-meta text-[#546881]">
                        {fields}
                        {typeof meta.newPhone === 'string' ? ` (${meta.newPhone})` : ''}
                      </td>
                      <td className="px-3 py-2 text-right typo-meta text-[#75869D] tabular-nums">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteFaqTarget)}
        danger
        title="Delete Support FAQ"
        description={`Remove FAQ "${deleteFaqTarget?.question || ''}" from the Customer Support Portal?`}
        confirmLabel="Delete FAQ"
        onCancel={() => setDeleteFaqTarget(null)}
        onConfirm={() => void handleDeleteFaq()}
      />

      <ConfirmModal
        open={Boolean(deleteAnnTarget)}
        danger
        title="Delete Support Portal Notice"
        description={`Delete support notice "${deleteAnnTarget?.title || ''}"?`}
        confirmLabel="Delete Notice"
        onCancel={() => setDeleteAnnTarget(null)}
        onConfirm={() => void handleDeleteAnnouncement()}
      />
    </div>
  );
}
