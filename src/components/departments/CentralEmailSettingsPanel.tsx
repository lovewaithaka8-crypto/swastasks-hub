import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  KeyRound,
  LogOut,
  Mail,
  Monitor,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Wrench,
  X,
} from 'lucide-react';
import {
  ALL_EMAIL_NOTIFICATION_TYPES,
  CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES,
  FIREBASE_AUTH_EMAIL_TEMPLATES,
  OFFICIAL_PLATFORM_EMAIL,
  OFFICIAL_PLATFORM_URL,
  OFFICIAL_REPLY_TO_EMAIL,
  OFFICIAL_SENDER_DISPLAY_NAME,
  OFFICIAL_THIRTY_PLATFORM_TEMPLATES,
  PUBLIC_EMAIL_NOTIFICATION_TYPES,
  SUPPORTED_TEMPLATE_PLACEHOLDERS,
  type EmailScope,
  type EmailTemplateCategory,
} from '../../config/platformIdentity';
import {
  buildCorporateEmailHtml,
  buildCorporateEmailPlainText,
  buildFirebaseConsoleTemplateHtml,
  replaceTemplatePlaceholders,
} from '../../lib/swasEmailBuilder';
import {
  apiFetch,
  buildEmailPreviewSrcDoc,
  fetchSwasMailQueueData,
  savePlatformSettingsSection,
  saveSwasMailRuntimeSettings,
  sendMaintenanceNoticeEmail,
  sendTemplateTestEmail,
} from '../../services/firestoreService';
import {
  connectOfficialGmailAccount,
  disconnectOfficialGmailAccount,
  useGmailConnection,
  verifyGmailConnectionWithBackend,
} from '../../services/gmailOAuth';
import type {
  AdminUser,
  EmailLogRecord,
  EmailVerificationStatus,
  MessagingStatus,
  PlatformSetting,
} from '../../types/admin';
import { ConfirmModal } from '../common/ConfirmModal';
import { EmptyState } from '../common/EmptyState';
import { StatusText } from '../common/StatusText';
import { TablePagination, usePaginatedList } from '../common/TablePagination';

interface CentralEmailSettingsPanelProps {
  adminProfile: AdminUser | null;
  canEdit: boolean;
  settingsDocs: PlatformSetting[];
  emailLogs: EmailLogRecord[];
}

interface EmailStatusApiResponse {
  messaging: MessagingStatus;
  senderIdentity: {
    platformName: string;
    officialEmail: string;
    senderDisplayName: string;
    replyToEmail: string;
  };
  verification: EmailVerificationStatus;
}

interface EditableTemplateState {
  heading: string;
  subject: string;
  body: string;
  ctaLabel: string;
  footerText: string;
}

const STUDIO_CATEGORIES: Array<'all' | EmailTemplateCategory> = [
  'all',
  'Auth & Security',
  'Onboarding & Invitations',
  'Tasks & Bidding',
  'Deliverables & Review',
  'Finance & Withdrawals',
  'Account & Announcements',
];

export function CentralEmailSettingsPanel({
  adminProfile,
  canEdit,
  settingsDocs,
  emailLogs,
}: CentralEmailSettingsPanelProps) {
  const emailSettingsDoc = settingsDocs.find((d) => d.sectionId === 'email_configuration');
  const isSuperAdmin = adminProfile?.role === 'SUPER_ADMIN';

  const [senderDisplayName, setSenderDisplayName] = useState(OFFICIAL_SENDER_DISPLAY_NAME);
  const [replyToEmail, setReplyToEmail] = useState(OFFICIAL_REPLY_TO_EMAIL);
  const [signatureHtml, setSignatureHtml] = useState(
    '<p>Regards,<br/><strong>SWAS TASKS Organization</strong><br/>sswastasksorg@gmail.com</p>'
  );
  const [footerText, setFooterText] = useState(
    'Sent via SWAS TASKS Central Control Centre · Official Support: sswastasksorg@gmail.com'
  );
  const [hourlyLimit, setHourlyLimit] = useState(120);
  const [dailyLimit, setDailyLimit] = useState(1000);
  const [notificationRules, setNotificationRules] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const def of ALL_EMAIL_NOTIFICATION_TYPES) {
      init[def.id] = def.defaultEnabled;
    }
    return init;
  });

  const [templates, setTemplates] = useState<Record<string, EditableTemplateState>>(() => {
    const init: Record<string, EditableTemplateState> = {};
    for (const def of ALL_EMAIL_NOTIFICATION_TYPES) {
      init[def.id] = {
        heading: def.defaultHeading,
        subject: def.defaultSubject,
        body: def.defaultBody,
        ctaLabel: def.defaultCtaLabel,
        footerText: def.defaultFooter,
      };
    }
    return init;
  });

  // Template Studio Navigation & Preview
  const [templateScopeTab, setTemplateScopeTab] = useState<'official_30' | EmailScope>('official_30');
  const [templateCategoryFilter, setTemplateCategoryFilter] = useState<'all' | EmailTemplateCategory>('all');
  const [templateSearch, setTemplateSearch] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    OFFICIAL_THIRTY_PLATFORM_TEMPLATES[0]?.id || PUBLIC_EMAIL_NOTIFICATION_TYPES[0].id
  );
  const [studioViewport, setStudioViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [studioPreviewMode, setStudioPreviewMode] = useState<'html' | 'text'>('html');
  const [activeEditField, setActiveEditField] = useState<
    'heading' | 'subject' | 'body' | 'ctaLabel' | 'footerText'
  >('body');
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [sendingTemplateTest, setSendingTemplateTest] = useState(false);

  // Firebase Auth Console Templates Section
  const [selectedFirebaseAuthId, setSelectedFirebaseAuthId] = useState<
    'verifyEmail' | 'resetPassword' | 'verifyAndChangeEmail' | 'recoverEmail'
  >('verifyEmail');
  const [firebaseViewport, setFirebaseViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [firebasePreviewTokensMode, setFirebasePreviewTokensMode] = useState<'sample' | 'raw'>('sample');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live backend status & verification
  const [statusData, setStatusData] = useState<EmailStatusApiResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // SWAS MAIL Runtime Queue & Retry Controls
  const [maxRetries, setMaxRetries] = useState(4);
  const [backoffBaseSeconds, setBackoffBaseSeconds] = useState(60);
  const [lockTtlSeconds, setLockTtlSeconds] = useState(180);
  const [queueBatchSize, setQueueBatchSize] = useState(25);
  const [savingRuntime, setSavingRuntime] = useState(false);

  // Test email state
  const [testRecipient, setTestRecipient] = useState(adminProfile?.email || '');
  const [testSubject, setTestSubject] = useState(
    'SWAS TASKS – Official Email Configuration Verification Test'
  );
  const [testMessage, setTestMessage] = useState(
    'Verifying official SWAS TASKS email delivery from sswastasksorg@gmail.com.'
  );
  const [sendingTest, setSendingTest] = useState(false);
  const [confirmTestOpen, setConfirmTestOpen] = useState(false);

  // Maintenance Notice Broadcast state
  const [maintAudience, setMaintAudience] = useState<'all' | 'workers' | 'clients' | 'admins'>('all');
  const [maintWindow, setMaintWindow] = useState('Sunday 02:00 – 03:30 EAT');
  const [maintSubject, setMaintSubject] = useState('SWAS TASKS – Scheduled Platform Maintenance Notice');
  const [maintHeading, setMaintHeading] = useState('Scheduled Maintenance Window Notice');
  const [maintBody, setMaintBody] = useState(
    'SWAS TASKS will perform planned infrastructure maintenance to improve stability and payment reliability. Active deliverables and KES escrow balances remain safely preserved.'
  );
  const [sendingMaint, setSendingMaint] = useState(false);
  const [confirmMaintOpen, setConfirmMaintOpen] = useState(false);

  // Gmail OAuth connector state
  const gmailConn = useGmailConnection();
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);

  // Delivery logs & diagnostics filters + inspector
  const [logStatusFilter, setLogStatusFilter] = useState<
    'all' | 'sent' | 'failed' | 'not_configured' | 'scheduled'
  >('all');
  const [logSearch, setLogSearch] = useState('');
  const [logEventFilter, setLogEventFilter] = useState('all');
  const [logStartDate, setLogStartDate] = useState('');
  const [logEndDate, setLogEndDate] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [inspectingLog, setInspectingLog] = useState<EmailLogRecord | null>(null);
  const [inspectorMode, setInspectorMode] = useState<'html' | 'text'>('html');
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(
    null
  );

  useEffect(() => {
    if (adminProfile?.email && !testRecipient) {
      setTestRecipient(adminProfile.email);
    }
  }, [adminProfile?.email, testRecipient]);

  useEffect(() => {
    if (!emailSettingsDoc) return;
    const cfg =
      emailSettingsDoc.config && typeof emailSettingsDoc.config === 'object'
        ? (emailSettingsDoc.config as Record<string, unknown>)
        : {};

    if (typeof emailSettingsDoc.senderDisplayName === 'string' && emailSettingsDoc.senderDisplayName) {
      setSenderDisplayName(emailSettingsDoc.senderDisplayName);
    } else if (typeof cfg.senderName === 'string' && cfg.senderName) {
      setSenderDisplayName(cfg.senderName);
    }

    const normalizeLegacyEmail = (val: string) =>
      val.replace(/swastaskorg@gmail\.com/gi, OFFICIAL_PLATFORM_EMAIL);

    if (typeof emailSettingsDoc.replyToEmail === 'string' && emailSettingsDoc.replyToEmail) {
      setReplyToEmail(normalizeLegacyEmail(emailSettingsDoc.replyToEmail));
    } else if (typeof cfg.replyToEmail === 'string' && cfg.replyToEmail) {
      setReplyToEmail(normalizeLegacyEmail(cfg.replyToEmail));
    } else if (typeof cfg.senderEmail === 'string' && cfg.senderEmail) {
      setReplyToEmail(normalizeLegacyEmail(cfg.senderEmail));
    }

    if (typeof cfg.signatureHtml === 'string' && cfg.signatureHtml) {
      setSignatureHtml(normalizeLegacyEmail(cfg.signatureHtml));
    }
    if (typeof cfg.footerText === 'string' && cfg.footerText) {
      setFooterText(normalizeLegacyEmail(cfg.footerText));
    }
    if (typeof cfg.hourlyLimit === 'number' && cfg.hourlyLimit > 0) {
      setHourlyLimit(cfg.hourlyLimit);
    }
    if (typeof cfg.dailyLimit === 'number' && cfg.dailyLimit > 0) {
      setDailyLimit(cfg.dailyLimit);
    }

    if (cfg.notificationRules && typeof cfg.notificationRules === 'object') {
      const savedRules = cfg.notificationRules as Record<string, boolean>;
      setNotificationRules((prev) => ({ ...prev, ...savedRules }));
    }

    if (cfg.templates && typeof cfg.templates === 'object') {
      const savedTpl = cfg.templates as Record<
        string,
        {
          heading?: string;
          subject?: string;
          body?: string;
          ctaLabel?: string;
          footerText?: string;
        }
      >;
      setTemplates((prev) => {
        const next = { ...prev };
        for (const def of ALL_EMAIL_NOTIFICATION_TYPES) {
          const override = savedTpl[def.id];
          if (override) {
            next[def.id] = {
              heading: normalizeLegacyEmail(override.heading || def.defaultHeading),
              subject: normalizeLegacyEmail(override.subject || def.defaultSubject),
              body: normalizeLegacyEmail(override.body || def.defaultBody),
              ctaLabel: override.ctaLabel || def.defaultCtaLabel,
              footerText: normalizeLegacyEmail(override.footerText || def.defaultFooter),
            };
          }
        }
        return next;
      });
    }
  }, [emailSettingsDoc]);

  const fetchEmailStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const [res, qData] = await Promise.all([
        apiFetch<EmailStatusApiResponse>('/api/v1/admin/email/status'),
        fetchSwasMailQueueData().catch(() => null),
      ]);
      setStatusData(res);
      if (qData?.runtimeSettings) {
        setMaxRetries(qData.runtimeSettings.maxRetries);
        setBackoffBaseSeconds(qData.runtimeSettings.backoffBaseSeconds);
        setLockTtlSeconds(qData.runtimeSettings.lockTtlSeconds);
        setQueueBatchSize(qData.runtimeSettings.queueBatchSize);
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to check email service status.',
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void fetchEmailStatus();
  }, [fetchEmailStatus, gmailConn.connected]);

  const handleSaveRuntimeSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRuntime(true);
    setFeedback(null);
    try {
      await saveSwasMailRuntimeSettings({
        senderDisplayName: senderDisplayName.trim() || OFFICIAL_SENDER_DISPLAY_NAME,
        replyToEmail: replyToEmail.trim().toLowerCase() || OFFICIAL_REPLY_TO_EMAIL,
        maxRetries: Math.min(10, Math.max(1, Number(maxRetries) || 4)),
        backoffBaseSeconds: Math.min(3600, Math.max(10, Number(backoffBaseSeconds) || 60)),
        lockTtlSeconds: Math.min(1800, Math.max(30, Number(lockTtlSeconds) || 180)),
        queueBatchSize: Math.min(100, Math.max(1, Number(queueBatchSize) || 25)),
        hourlyLimit: Math.max(10, Number(hourlyLimit) || 120),
        dailyLimit: Math.max(50, Number(dailyLimit) || 1000),
      });
      setFeedback({
        type: 'ok',
        text: 'SWAS MAIL runtime retry, backoff, lock TTL, and batch settings saved to Firestore emailSettings/default.',
      });
      void fetchEmailStatus();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save runtime settings.',
      });
    } finally {
      setSavingRuntime(false);
    }
  };

  const activeScopeEvents = useMemo(() => {
    const base =
      templateScopeTab === 'official_30'
        ? OFFICIAL_THIRTY_PLATFORM_TEMPLATES
        : templateScopeTab === 'public_website'
        ? PUBLIC_EMAIL_NOTIFICATION_TYPES
        : CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES;
    const q = templateSearch.trim().toLowerCase();
    return base.filter((evt) => {
      if (templateCategoryFilter !== 'all' && evt.category !== templateCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        evt.label.toLowerCase().includes(q) ||
        evt.id.toLowerCase().includes(q) ||
        evt.description.toLowerCase().includes(q) ||
        evt.defaultSubject.toLowerCase().includes(q)
      );
    });
  }, [templateScopeTab, templateCategoryFilter, templateSearch]);

  useEffect(() => {
    if (
      activeScopeEvents.length > 0 &&
      !activeScopeEvents.some((e) => e.id === selectedTemplateId)
    ) {
      setSelectedTemplateId(activeScopeEvents[0].id);
    }
  }, [activeScopeEvents, selectedTemplateId]);

  const copyToClipboard = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2200);
    } catch {
      setFeedback({
        type: 'warn',
        text: 'Clipboard copy was blocked by the browser. Select the text manually to copy.',
      });
    }
  };

  const handleSaveAllEmailSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminProfile) return;
    setSavingSettings(true);
    setFeedback(null);
    try {
      const serializedTemplates: Record<
        string,
        EditableTemplateState & { customized: boolean }
      > = {};
      for (const def of ALL_EMAIL_NOTIFICATION_TYPES) {
        const cur = templates[def.id] || {
          heading: def.defaultHeading,
          subject: def.defaultSubject,
          body: def.defaultBody,
          ctaLabel: def.defaultCtaLabel,
          footerText: def.defaultFooter,
        };
        const isCustomized =
          cur.heading.trim() !== def.defaultHeading.trim() ||
          cur.subject.trim() !== def.defaultSubject.trim() ||
          cur.body.trim() !== def.defaultBody.trim() ||
          cur.ctaLabel.trim() !== def.defaultCtaLabel.trim() ||
          cur.footerText.trim() !== def.defaultFooter.trim();
        serializedTemplates[def.id] = {
          heading: cur.heading,
          subject: cur.subject,
          body: cur.body,
          ctaLabel: cur.ctaLabel,
          footerText: cur.footerText,
          customized: isCustomized,
        };
      }

      await savePlatformSettingsSection(adminProfile, 'email_configuration', {
        officialEmail: OFFICIAL_PLATFORM_EMAIL,
        senderDisplayName: senderDisplayName.trim() || OFFICIAL_SENDER_DISPLAY_NAME,
        replyToEmail: replyToEmail.trim().toLowerCase() || OFFICIAL_REPLY_TO_EMAIL,
        config: {
          senderName: senderDisplayName.trim() || OFFICIAL_SENDER_DISPLAY_NAME,
          senderEmail: replyToEmail.trim().toLowerCase() || OFFICIAL_REPLY_TO_EMAIL,
          replyToEmail: replyToEmail.trim().toLowerCase() || OFFICIAL_REPLY_TO_EMAIL,
          officialEmail: OFFICIAL_PLATFORM_EMAIL,
          signatureHtml: signatureHtml.trim(),
          footerText: footerText.trim(),
          hourlyLimit: Math.max(10, Number(hourlyLimit) || 120),
          dailyLimit: Math.max(50, Number(dailyLimit) || 1000),
          notificationRules,
          templates: serializedTemplates,
        },
      });
      setFeedback({
        type: 'ok',
        text: 'Official email identity, notification toggles, and customized template overrides saved to Firestore.',
      });
      void fetchEmailStatus();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save email settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleConnectGmail = async () => {
    setConnectingGmail(true);
    setFeedback(null);
    try {
      const snap = await connectOfficialGmailAccount();
      if (snap.connected) {
        setFeedback({
          type: 'ok',
          text: `Official Gmail account (${snap.connectedEmail || OFFICIAL_PLATFORM_EMAIL}) connected and authorized for sending.`,
        });
      } else {
        setFeedback({
          type: 'err',
          text:
            snap.lastError ||
            `Google authorization completed, but account did not match ${OFFICIAL_PLATFORM_EMAIL}.`,
        });
      }
      void fetchEmailStatus();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to connect official Gmail account.',
      });
    } finally {
      setConnectingGmail(false);
    }
  };

  const handleCheckGmailAuth = async () => {
    setFeedback(null);
    try {
      const res = await verifyGmailConnectionWithBackend();
      if (res.authorized && res.matchesOfficialEmail && res.hasGmailSendScope) {
        setFeedback({
          type: 'ok',
          text: `Verified live Gmail OAuth authorization for ${res.connectedEmail} with gmail.send permission.`,
        });
      } else {
        setFeedback({
          type: res.smtpConfigured ? 'warn' : 'err',
          text:
            res.error ||
            (res.smtpConfigured
              ? `No browser Gmail OAuth session active; backend ${res.smtpProvider} is configured.`
              : `Gmail OAuth is not yet authorized for ${OFFICIAL_PLATFORM_EMAIL}.`),
        });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gmail authorization check failed.',
      });
    }
  };

  const handleConfirmSendTestEmail = async () => {
    if (!testRecipient.trim()) return;
    setSendingTest(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        delivery: { sent: boolean; status: string; detail: string; error?: string };
      }>('/api/v1/admin/email/test', {
        method: 'POST',
        body: JSON.stringify({
          recipientEmail: testRecipient.trim(),
          subject: testSubject.trim(),
          message: testMessage.trim(),
        }),
      });
      if (res.delivery.sent) {
        setFeedback({ type: 'ok', text: res.delivery.detail });
      } else if (res.delivery.status === 'not_configured') {
        setFeedback({ type: 'warn', text: res.delivery.error || res.delivery.detail });
      } else {
        setFeedback({ type: 'err', text: res.delivery.error || res.delivery.detail });
      }
      setConfirmTestOpen(false);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Test email request failed.',
      });
      setConfirmTestOpen(false);
    } finally {
      setSendingTest(false);
    }
  };

  const handleSendTestEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!testRecipient.trim()) return;
    setConfirmTestOpen(true);
  };

  const handleSendTemplateTest = async () => {
    const target = (testRecipient || adminProfile?.email || '').trim();
    if (!target) {
      setFeedback({
        type: 'err',
        text: 'Enter a Recipient Email in the Test Email box above before sending a template test.',
      });
      return;
    }
    setSendingTemplateTest(true);
    setFeedback(null);
    try {
      const res = await sendTemplateTestEmail({
        recipientEmail: target,
        templateId: selectedEventDef.id,
        subject: selectedTemplate.subject,
        heading: selectedTemplate.heading,
        bodyText: selectedTemplate.body,
        ctaLabel: selectedTemplate.ctaLabel,
        ctaUrl: `${OFFICIAL_PLATFORM_URL}${selectedEventDef.defaultCtaPath}`,
        footerText: selectedTemplate.footerText,
      });
      if (res.delivery.sent) {
        setFeedback({
          type: 'ok',
          text:
            res.delivery.detail ||
            `Live rendered test for "${selectedEventDef.label}" sent to ${target}.`,
        });
      } else if (res.delivery.status === 'not_configured') {
        setFeedback({ type: 'warn', text: res.delivery.error || res.delivery.detail || 'Email service not configured.' });
      } else {
        setFeedback({ type: 'err', text: res.delivery.error || res.delivery.detail || 'Template test failed.' });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to send template test email.',
      });
    } finally {
      setSendingTemplateTest(false);
    }
  };

  const handleDispatchMaintenanceNotice = async () => {
    setSendingMaint(true);
    setFeedback(null);
    try {
      const res = await sendMaintenanceNoticeEmail({
        audience: maintAudience,
        scheduledWindow: maintWindow.trim() || 'Upcoming maintenance window',
        subject: maintSubject.trim(),
        heading: maintHeading.trim(),
        bodyText: maintBody.trim(),
      });
      setFeedback({
        type: res.sentCount > 0 ? 'ok' : 'warn',
        text: `Maintenance notice processed for ${res.targetedCount} recipient(s): ${res.sentCount} dispatched (${res.scheduledWindow}). Check Email Delivery Logs below for per-recipient delivery status.`,
      });
      setConfirmMaintOpen(false);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Maintenance notice dispatch failed.',
      });
      setConfirmMaintOpen(false);
    } finally {
      setSendingMaint(false);
    }
  };

  const handleRetryEmail = async (emailLogId: string) => {
    setRetryingId(emailLogId);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        delivery: { sent: boolean; status: string; detail: string };
      }>(`/api/v1/admin/email/logs/${emailLogId}/retry`, {
        method: 'POST',
      });
      if (res.delivery.sent) {
        setFeedback({ type: 'ok', text: res.delivery.detail });
      } else if (res.delivery.status === 'not_configured') {
        setFeedback({ type: 'warn', text: res.delivery.detail });
      } else {
        setFeedback({ type: 'err', text: res.delivery.detail });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Email retry failed.',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const insertPlaceholderIntoField = (token: string) => {
    if (activeEditField === 'body' && bodyTextareaRef.current) {
      const el = bodyTextareaRef.current;
      const start = el.selectionStart ?? selectedTemplate.body.length;
      const end = el.selectionEnd ?? selectedTemplate.body.length;
      const nextBody =
        selectedTemplate.body.slice(0, start) + token + selectedTemplate.body.slice(end);
      setTemplates((prev) => ({
        ...prev,
        [selectedEventDef.id]: { ...selectedTemplate, body: nextBody },
      }));
      window.setTimeout(() => {
        el.focus();
        el.setSelectionRange(start + token.length, start + token.length);
      }, 0);
      return;
    }

    setTemplates((prev) => ({
      ...prev,
      [selectedEventDef.id]: {
        ...selectedTemplate,
        [activeEditField]: `${selectedTemplate[activeEditField] || ''}${
          selectedTemplate[activeEditField] ? ' ' : ''
        }${token}`,
      },
    }));
  };

  const sortedLogs = useMemo(
    () =>
      [...emailLogs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    [emailLogs]
  );

  const distinctLogEvents = useMemo(() => {
    const set = new Set<string>();
    for (const l of sortedLogs) {
      if (l.eventType) set.add(l.eventType);
    }
    return Array.from(set).sort();
  }, [sortedLogs]);

  const sentCount = useMemo(
    () => sortedLogs.filter((l) => l.status === 'sent' || l.status === 'delivered' || l.status === 'accepted').length,
    [sortedLogs]
  );
  const failedCount = useMemo(
    () =>
      sortedLogs.filter(
        (l) =>
          l.status === 'failed' ||
          l.status === 'not_configured' ||
          l.status === 'bounced' ||
          l.status === 'rejected'
      ).length,
    [sortedLogs]
  );

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    const startMs = logStartDate ? new Date(`${logStartDate}T00:00:00.000Z`).getTime() : null;
    const endMs = logEndDate ? new Date(`${logEndDate}T23:59:59.999Z`).getTime() : null;

    return sortedLogs.filter((l) => {
      if (
        logStatusFilter === 'sent' &&
        !['sent', 'delivered', 'accepted'].includes(l.status)
      ) {
        return false;
      }
      if (
        logStatusFilter === 'failed' &&
        !['failed', 'not_configured', 'bounced', 'rejected', 'deferred'].includes(l.status)
      ) {
        return false;
      }
      if (logStatusFilter === 'not_configured' && l.status !== 'not_configured') return false;
      if (logStatusFilter === 'scheduled' && l.status !== 'scheduled') return false;
      if (
        errorsOnly &&
        !['failed', 'not_configured', 'bounced', 'rejected', 'deferred'].includes(l.status)
      ) {
        return false;
      }
      if (logEventFilter !== 'all' && l.eventType !== logEventFilter) return false;
      if (startMs !== null || endMs !== null) {
        const ts = new Date(l.createdAt).getTime();
        if (startMs !== null && ts < startMs) return false;
        if (endMs !== null && ts > endMs) return false;
      }
      if (!q) return true;
      return (
        l.recipientEmail.toLowerCase().includes(q) ||
        l.subject.toLowerCase().includes(q) ||
        l.eventType.toLowerCase().includes(q) ||
        (l.errorDetail || '').toLowerCase().includes(q)
      );
    });
  }, [
    sortedLogs,
    logStatusFilter,
    errorsOnly,
    logEventFilter,
    logStartDate,
    logEndDate,
    logSearch,
  ]);

  const {
    page: logPage,
    setPage: setLogPage,
    pageSize: logPageSize,
    setPageSize: setLogPageSize,
    totalItems: totalFilteredLogs,
    totalPages: totalLogPages,
    pagedItems: pagedLogs,
  } = usePaginatedList(filteredLogs, 10);

  const messaging = statusData?.messaging;
  const verification = statusData?.verification;
  const emailConfigured = Boolean(messaging?.emailConfigured || gmailConn.connected);
  const activeProviderLabel = gmailConn.connected
    ? `Gmail OAuth (${OFFICIAL_PLATFORM_EMAIL})`
    : messaging?.emailConfigured
    ? messaging.emailProvider
    : 'EMAIL SERVICE NOT CONFIGURED';

  const recentFailedLogs = useMemo(
    () =>
      sortedLogs
        .filter(
          (l) =>
            (l.status === 'failed' || l.status === 'rejected' || l.status === 'bounced') &&
            Boolean(l.errorDetail)
        )
        .slice(0, 3),
    [sortedLogs]
  );

  const selectedEventDef =
    ALL_EMAIL_NOTIFICATION_TYPES.find((e) => e.id === selectedTemplateId) ||
    activeScopeEvents[0] ||
    OFFICIAL_THIRTY_PLATFORM_TEMPLATES[0];

  const selectedTemplate: EditableTemplateState = templates[selectedEventDef.id] || {
    heading: selectedEventDef.defaultHeading,
    subject: selectedEventDef.defaultSubject,
    body: selectedEventDef.defaultBody,
    ctaLabel: selectedEventDef.defaultCtaLabel,
    footerText: selectedEventDef.defaultFooter,
  };

  const sampleVarsMap = useMemo(() => {
    const vars: Record<string, string> = {};
    for (const ph of SUPPORTED_TEMPLATE_PLACEHOLDERS) {
      vars[ph.token.replace(/%/g, '')] = ph.sampleValue;
    }
    if (adminProfile?.displayName) vars.DISPLAY_NAME = adminProfile.displayName;
    if (testRecipient || adminProfile?.email) {
      vars.EMAIL = (testRecipient || adminProfile?.email || '').trim();
    }
    vars.LINK = `${OFFICIAL_PLATFORM_URL}${selectedEventDef.defaultCtaPath}`;
    return vars;
  }, [adminProfile?.displayName, adminProfile?.email, selectedEventDef.defaultCtaPath, testRecipient]);

  const studioPreviewHtml = useMemo(
    () =>
      buildCorporateEmailHtml({
        subject: selectedTemplate.subject,
        title: selectedTemplate.heading || selectedTemplate.subject,
        categoryLabel: selectedEventDef.category,
        bodyText: selectedTemplate.body,
        ctaLabel: selectedTemplate.ctaLabel,
        ctaUrl: `${OFFICIAL_PLATFORM_URL}${selectedEventDef.defaultCtaPath}`,
        footerText: selectedTemplate.footerText || footerText,
        securityNote: selectedEventDef.securityNote,
        signatureHtml,
        includeSignature: true,
        vars: sampleVarsMap,
      }),
    [selectedTemplate, selectedEventDef, footerText, signatureHtml, sampleVarsMap]
  );

  const studioPreviewPlainText = useMemo(
    () =>
      buildCorporateEmailPlainText({
        subject: selectedTemplate.subject,
        title: selectedTemplate.heading || selectedTemplate.subject,
        categoryLabel: selectedEventDef.category,
        bodyText: selectedTemplate.body,
        ctaLabel: selectedTemplate.ctaLabel,
        ctaUrl: `${OFFICIAL_PLATFORM_URL}${selectedEventDef.defaultCtaPath}`,
        footerText: selectedTemplate.footerText || footerText,
        securityNote: selectedEventDef.securityNote,
        vars: sampleVarsMap,
      }),
    [selectedTemplate, selectedEventDef, footerText, sampleVarsMap]
  );

  const selectedFirebaseSpec =
    FIREBASE_AUTH_EMAIL_TEMPLATES.find((f) => f.id === selectedFirebaseAuthId) ||
    FIREBASE_AUTH_EMAIL_TEMPLATES[0];

  const firebaseConsoleRawHtml = useMemo(
    () => buildFirebaseConsoleTemplateHtml(selectedFirebaseSpec),
    [selectedFirebaseSpec]
  );

  const firebasePreviewSrcDoc = useMemo(() => {
    if (firebasePreviewTokensMode === 'raw') {
      return firebaseConsoleRawHtml;
    }
    return replaceTemplatePlaceholders(
      firebaseConsoleRawHtml,
      {
        DISPLAY_NAME: adminProfile?.displayName || 'Wanjiku Kamau',
        EMAIL: adminProfile?.email || 'wanjiku.kamau@example.com',
        LINK: `${OFFICIAL_PLATFORM_URL}/verify-email?mode=${selectedFirebaseSpec.actionMode}&oobCode=DEMO_CODE&continueUrl=${encodeURIComponent(`${OFFICIAL_PLATFORM_URL}/`)}`,
      },
      { escapeHtml: true }
    );
  }, [
    firebasePreviewTokensMode,
    firebaseConsoleRawHtml,
    adminProfile?.displayName,
    adminProfile?.email,
    selectedFirebaseSpec.actionMode,
  ]);

  return (
    <div className="space-y-6">
      {/* Official Gmail Organization Account Connection Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="typo-card-heading text-[#172B46]">
                Official Organization Gmail Connection
              </h2>
              <StatusText
                status={emailConfigured ? 'connected' : 'not_configured'}
                label={activeProviderLabel}
              />
            </div>
            <p className="typo-meta text-[#75869D]">
              Connect <span className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_EMAIL}</span> to send real
              emails directly from <strong className="text-[#172B46]">SWAS TASKS Organization &lt;{OFFICIAL_PLATFORM_EMAIL}&gt;</strong>.
              OAuth tokens are kept strictly in active browser memory and cleared on sign-out.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!canEdit || connectingGmail || gmailConn.checking}
              onClick={() => void handleConnectGmail()}
              className="inline-flex items-center gap-2.5 px-4 py-2 bg-white hover:bg-[#F8FAFC] text-[#1F1F1F] border border-[#747775]/60 rounded-md text-sm font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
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
              <span>
                {connectingGmail
                  ? 'Authorizing Gmail...'
                  : gmailConn.connected
                  ? 'Reconnect Gmail Account'
                  : `Connect ${OFFICIAL_PLATFORM_EMAIL}`}
              </span>
            </button>

            <button
              type="button"
              disabled={gmailConn.checking}
              onClick={() => void handleCheckGmailAuth()}
              className="inline-flex items-center gap-1.5 px-3 py-2 typo-meta font-medium text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${gmailConn.checking ? 'animate-spin' : ''}`} />
              Check Authorization & Sending
            </button>

            {gmailConn.connected || gmailConn.connectedEmail ? (
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => setConfirmDisconnectOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 typo-meta font-medium text-[#D34552] bg-white hover:bg-red-50 border border-[#D34552]/30 rounded-md disabled:opacity-50 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Disconnect
              </button>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 typo-meta">
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Official Sender Email</span>
            <span className="font-mono font-semibold text-[#172B46]">{OFFICIAL_PLATFORM_EMAIL}</span>
          </div>
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Connected OAuth Account</span>
            <span className="font-mono font-semibold text-[#172B46] block truncate">
              {gmailConn.connectedEmail || 'Not Connected'}
            </span>
          </div>
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Gmail Scope & Session</span>
            <StatusText
              status={gmailConn.hasGmailSendScope ? 'verified' : gmailConn.connectedEmail ? 'failed' : 'pending'}
              label={
                gmailConn.hasGmailSendScope
                  ? gmailConn.remainingMinutes !== null
                    ? `gmail.send (${gmailConn.remainingMinutes}m left)`
                    : 'gmail.send Authorized'
                  : gmailConn.connectedEmail
                  ? 'Missing Permission'
                  : 'Awaiting OAuth'
              }
            />
          </div>
          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
            <span className="text-[#75869D] block">Background SMTP Fallback</span>
            <StatusText
              status={messaging?.emailConfigured ? 'connected' : 'not_configured'}
              label={messaging?.emailConfigured ? messaging.emailProvider : 'Not Configured'}
            />
          </div>
        </div>

        <p className="typo-small text-[#75869D]">
          Least-privilege scope: SWAS TASKS requests <span className="font-mono text-[#172B46]">gmail.send</span> and{' '}
          <span className="font-mono text-[#172B46]">userinfo.email</span> only—direct Gmail Inbox reading is intentionally omitted to protect organizational privacy, while all platform-dispatched mail is audited in <span className="font-mono text-[#172B46]">email_logs</span>.
        </p>

        {gmailConn.connected && gmailConn.expiresSoon ? (
          <div className="p-3.5 rounded-md bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 typo-meta">
            <span className="text-[#8A5D00]">
              Gmail OAuth session expires in ~{gmailConn.remainingMinutes} minute(s). Reconnect{' '}
              <span className="font-mono font-semibold">{OFFICIAL_PLATFORM_EMAIL}</span> to prevent sending interruption.
            </span>
            <button
              type="button"
              disabled={!canEdit || connectingGmail}
              onClick={() => void handleConnectGmail()}
              className="px-3 py-1.5 typo-small font-semibold text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md shrink-0 whitespace-nowrap"
            >
              Refresh Gmail Session
            </button>
          </div>
        ) : null}

        {gmailConn.lastError || recentFailedLogs.length > 0 ? (
          <div className="p-3.5 rounded-md bg-red-50/70 border border-red-200 space-y-1.5 typo-meta">
            <p className="font-semibold text-[#D34552] flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Provider Diagnostics & Recent Errors
            </p>
            {gmailConn.lastError ? <p className="text-[#172B46]">{gmailConn.lastError}</p> : null}
            {recentFailedLogs.map((l) => (
              <p key={l.emailLogId} className="text-xs text-[#75869D]">
                <span className="font-mono text-[#172B46]">{l.recipientEmail}</span>:{' '}
                <span className="text-[#D34552]">{l.errorDetail}</span>
              </p>
            ))}
          </div>
        ) : null}
      </div>

      {/* Unconfigured Banner */}
      {!loadingStatus && !emailConfigured ? (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[#B7791F] shrink-0 mt-0.5" />
            <div>
              <p className="typo-card-heading text-[#172B46]">EMAIL SERVICE NOT CONFIGURED</p>
              <p className="typo-meta text-[#75869D] mt-0.5">
                Click <strong className="text-[#172B46]">Connect {OFFICIAL_PLATFORM_EMAIL}</strong> above to send
                directly via Gmail, or configure server-side credentials (
                <span className="font-mono">GMAIL_SMTP_USER</span> +{' '}
                <span className="font-mono">GMAIL_APP_PASSWORD</span>) for automated background workflows.
              </p>
            </div>
          </div>
          <StatusText status="not_configured" label="EMAIL SERVICE NOT CONFIGURED" />
        </div>
      ) : null}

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

      {/* Top Grid: Official Sender Identity & Service/Domain Verification Status */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveAllEmailSettings}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Official SWAS TASKS Email Identity
              </h2>
            </div>
            <StatusText
              status={emailConfigured ? 'connected' : 'not_configured'}
              label={activeProviderLabel}
            />
          </div>

          <p className="typo-meta text-[#75869D]">
            Unified communication identity applied across both the SWAS TASKS Public Website and the
            Central Control Centre. Secret credentials never enter browser code.
          </p>

          <div className="space-y-3">
            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                Official Platform Email
              </label>
              <input
                type="email"
                readOnly
                value={OFFICIAL_PLATFORM_EMAIL}
                className="w-full px-3 py-2 typo-input font-mono border border-slate-200 rounded-md bg-[#F3F6FA] text-[#172B46]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Sender Display Name
                </label>
                <input
                  type="text"
                  value={senderDisplayName}
                  onChange={(e) => setSenderDisplayName(e.target.value)}
                  className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block typo-label text-[#172B46] mb-1">
                  Reply-To Email Address
                </label>
                <input
                  type="email"
                  value={replyToEmail}
                  onChange={(e) => setReplyToEmail(e.target.value)}
                  className="w-full px-3 py-2 typo-input font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 typo-meta space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#75869D]">Active From Header</span>
                <span className="font-mono text-[#172B46]">
                  {senderDisplayName || OFFICIAL_SENDER_DISPLAY_NAME} &lt;{OFFICIAL_PLATFORM_EMAIL}&gt;
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#75869D]">SMS Companion Service (Twilio)</span>
                <StatusText
                  status={messaging?.smsConfigured ? 'connected' : 'not_configured'}
                  label={messaging?.smsConfigured ? 'Configured' : 'Not Configured'}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block typo-label text-[#172B46] mb-1">Hourly Send Limit</label>
                <input
                  type="number"
                  min={10}
                  max={10000}
                  value={hourlyLimit}
                  onChange={(e) => setHourlyLimit(Number(e.target.value) || 120)}
                  className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block typo-label text-[#172B46] mb-1">Daily Send Limit</label>
                <input
                  type="number"
                  min={50}
                  max={100000}
                  value={dailyLimit}
                  onChange={(e) => setDailyLimit(Number(e.target.value) || 1000)}
                  className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                Default Email Signature (Sanitized HTML)
              </label>
              <textarea
                rows={3}
                value={signatureHtml}
                onChange={(e) => setSignatureHtml(e.target.value)}
                className="w-full px-3 py-2 typo-input font-mono text-xs border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block typo-label text-[#172B46] mb-1">
                Platform Footer Text
              </label>
              <input
                type="text"
                value={footerText}
                onChange={(e) => setFooterText(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={!canEdit || savingSettings}
            className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {savingSettings ? 'Saving Email Settings...' : 'Save Official Email Settings'}
          </button>
        </form>

        {/* Connection & Email Verification Status (SPF / DKIM / DMARC) */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#1265C8]" />
              <h2 className="typo-card-heading text-[#172B46]">
                Connection & Verification Status
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void fetchEmailStatus()}
              disabled={loadingStatus}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 typo-meta font-medium text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
              Refresh Checks
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 typo-meta">
            <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
              <span className="text-[#75869D] block">Email Service Connection</span>
              <StatusText
                status={emailConfigured ? 'connected' : 'not_configured'}
                label={emailConfigured ? messaging?.emailProvider : 'EMAIL SERVICE NOT CONFIGURED'}
              />
            </div>

            <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
              <span className="text-[#75869D] block">Active Sending Domain</span>
              <span className="font-mono font-semibold text-[#172B46]">
                {verification?.domain || 'gmail.com'}
              </span>
            </div>

            <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#172B46]">SPF DNS Record</span>
                <StatusText
                  status={
                    verification?.spfStatus === 'verified'
                      ? 'verified'
                      : verification?.spfStatus === 'missing'
                      ? 'warning'
                      : 'pending'
                  }
                  label={
                    verification?.spfStatus === 'verified'
                      ? 'Verified'
                      : verification?.spfStatus === 'missing'
                      ? 'Missing'
                      : 'Checking'
                  }
                />
              </div>
              <p className="font-mono typo-small text-[#75869D] truncate" title={verification?.spfRecord}>
                {verification?.spfRecord || 'No SPF TXT record parsed'}
              </p>
            </div>

            <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#172B46]">DMARC DNS Policy</span>
                <StatusText
                  status={
                    verification?.dmarcStatus === 'verified'
                      ? 'verified'
                      : verification?.dmarcStatus === 'missing'
                      ? 'warning'
                      : 'pending'
                  }
                  label={
                    verification?.dmarcStatus === 'verified'
                      ? 'Verified'
                      : verification?.dmarcStatus === 'missing'
                      ? 'Missing'
                      : 'Checking'
                  }
                />
              </div>
              <p className="font-mono typo-small text-[#75869D] truncate" title={verification?.dmarcRecord}>
                {verification?.dmarcRecord || 'No DMARC TXT record parsed'}
              </p>
            </div>
          </div>

          <div className="p-3 rounded-md bg-[#F3F6FA] border border-slate-200 typo-meta space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#172B46]">DKIM Signing & Verification</span>
              <StatusText
                status={verification?.dkimStatus === 'managed_by_gmail' ? 'verified' : 'info'}
                label={
                  verification?.dkimStatus === 'managed_by_gmail'
                    ? 'Google DKIM Managed'
                    : 'Custom Domain DKIM'
                }
              />
            </div>
            <p className="text-[#75869D]">
              {verification?.dkimNote ||
                'Authenticate via Gmail SMTP App Password or verified custom domain DKIM selectors.'}
            </p>
            <p className="text-[#75869D] pt-1">
              Action URL route ready at{' '}
              <span className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_URL}/verify-email</span>{' '}
              (and <span className="font-mono text-[#172B46]">/auth/action</span>) for all 4 Firebase
              Authentication templates below.
            </p>
          </div>
        </div>
      </div>

      {/* SWAS MAIL Queue Retry, Backoff & Concurrency Settings */}
      <form
        onSubmit={handleSaveRuntimeSettings}
        className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="typo-card-heading text-[#172B46]">
              SWAS MAIL Queue, Retry &amp; Concurrency Engine
            </h2>
            <p className="typo-meta text-[#75869D]">
              Persisted in <span className="font-mono">emailSettings/default</span>. Governs atomic lease locking,
              exponential retry backoff, and dead-letter escalation.
            </p>
          </div>
          <button
            type="submit"
            disabled={!canEdit || savingRuntime}
            className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {savingRuntime ? 'Saving Engine Config...' : 'Save Queue & Retry Config'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block typo-label text-[#172B46] mb-1">Max Retries Before Dead Letter</label>
            <input
              type="number"
              min={1}
              max={10}
              value={maxRetries}
              onChange={(e) => setMaxRetries(Number(e.target.value) || 4)}
              className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block typo-label text-[#172B46] mb-1">Backoff Base Delay (Seconds)</label>
            <input
              type="number"
              min={10}
              max={3600}
              value={backoffBaseSeconds}
              onChange={(e) => setBackoffBaseSeconds(Number(e.target.value) || 60)}
              className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block typo-label text-[#172B46] mb-1">Worker Lease Lock TTL (Seconds)</label>
            <input
              type="number"
              min={30}
              max={1800}
              value={lockTtlSeconds}
              onChange={(e) => setLockTtlSeconds(Number(e.target.value) || 180)}
              className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block typo-label text-[#172B46] mb-1">Batch Size per Sweep</label>
            <input
              type="number"
              min={1}
              max={100}
              value={queueBatchSize}
              onChange={(e) => setQueueBatchSize(Number(e.target.value) || 25)}
              className="w-full px-3 py-2 typo-input tabular-nums border border-slate-300 rounded-md"
            />
          </div>
        </div>
      </form>

      {/* Quick Operational Dispatchers: Test Email & Maintenance Notice Broadcast */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSendTestEmail}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-4"
        >
          <div>
            <h2 className="typo-card-heading text-[#172B46]">Test Email Function</h2>
            <p className="typo-meta text-[#75869D] mt-0.5">
              Attempts a live corporate email dispatch from{' '}
              <span className="font-mono">{OFFICIAL_PLATFORM_EMAIL}</span> and records the result.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Recipient Email</label>
              <input
                type="email"
                required
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder="recipient@example.com"
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Test Subject</label>
              <input
                type="text"
                required
                value={testSubject}
                onChange={(e) => setTestSubject(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Message Body</label>
              <textarea
                rows={3}
                required
                value={testMessage}
                onChange={(e) => setTestMessage(e.target.value)}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={!canEdit || sendingTest}
            className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#102B50] hover:bg-[#172B46] rounded-md disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="w-4 h-4" />
            {sendingTest ? 'Dispatching Test Email...' : 'Send Test Email'}
          </button>
        </form>

        {/* Scheduled Maintenance Notification Dispatcher (Template 31) */}
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
                <Wrench className="w-4 h-4 text-[#1265C8]" />
                <span>Scheduled Maintenance Broadcast</span>
              </h2>
              <p className="typo-meta text-[#75869D] mt-0.5">
                Dispatches Template #31 maintenance notices across active SWAS TASKS users or staff.
              </p>
            </div>
            <StatusText
              status={isSuperAdmin ? 'verified' : 'pending'}
              label={isSuperAdmin ? 'Super Admin Authorized' : 'Super Admin Only'}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Target Audience</label>
              <select
                value={maintAudience}
                onChange={(e) =>
                  setMaintAudience(e.target.value as 'all' | 'workers' | 'clients' | 'admins')
                }
                disabled={!isSuperAdmin}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md bg-white"
              >
                <option value="all">All Active Platform Accounts</option>
                <option value="workers">Workers Only</option>
                <option value="clients">Clients Only</option>
                <option value="admins">Admins &amp; Staff Only</option>
              </select>
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Maintenance Window</label>
              <input
                type="text"
                value={maintWindow}
                onChange={(e) => setMaintWindow(e.target.value)}
                disabled={!isSuperAdmin}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Subject</label>
              <input
                type="text"
                value={maintSubject}
                onChange={(e) => setMaintSubject(e.target.value)}
                disabled={!isSuperAdmin}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block typo-label text-[#172B46] mb-1">Banner Heading</label>
              <input
                type="text"
                value={maintHeading}
                onChange={(e) => setMaintHeading(e.target.value)}
                disabled={!isSuperAdmin}
                className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div>
            <label className="block typo-label text-[#172B46] mb-1">Notice Body</label>
            <textarea
              rows={2}
              value={maintBody}
              onChange={(e) => setMaintBody(e.target.value)}
              disabled={!isSuperAdmin}
              className="w-full px-3 py-2 typo-input border border-slate-300 rounded-md"
            />
          </div>

          <button
            type="button"
            disabled={!isSuperAdmin || sendingMaint || !maintBody.trim()}
            onClick={() => setConfirmMaintOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="w-4 h-4" />
            {sendingMaint ? 'Broadcasting Notice...' : 'Send Maintenance Notice'}
          </button>
        </div>
      </div>

      {/* 4 Firebase Authentication Console Email Templates (Copy-Ready HTML + Action URL Setup) */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="typo-card-heading text-[#172B46] flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#1265C8]" />
              <span>Firebase Authentication Console Email Templates (4)</span>
            </h2>
            <p className="typo-meta text-[#75869D] mt-0.5">
              Firebase Auth dispatches its 4 core identity emails directly from Google Firebase. Copy each
              branded HTML block into{' '}
              <strong className="text-[#172B46]">Firebase Console → Authentication → Templates</strong>{' '}
              and set Action URL to{' '}
              <span className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_URL}/verify-email</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {FIREBASE_AUTH_EMAIL_TEMPLATES.map((spec) => (
              <button
                key={spec.id}
                type="button"
                onClick={() => setSelectedFirebaseAuthId(spec.id)}
                className={`px-3 py-1.5 typo-small font-medium rounded-md border transition-colors whitespace-nowrap ${
                  selectedFirebaseAuthId === spec.id
                    ? 'bg-[#050A12] text-[#00D98B] border-[#050A12]'
                    : 'bg-white text-[#172B46] border-slate-200 hover:bg-[#F3F6FA]'
                }`}
              >
                {spec.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 space-y-3 bg-[#F3F6FA] border border-slate-200 rounded-md p-4">
            <div className="space-y-1">
              <p className="typo-small font-semibold text-[#1265C8] uppercase tracking-wider">
                Firebase Console Template · {selectedFirebaseSpec.firebaseTemplateName}
              </p>
              <h3 className="typo-card-heading text-[#172B46]">{selectedFirebaseSpec.label}</h3>
              <p className="typo-small text-[#75869D]">{selectedFirebaseSpec.description}</p>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="p-2.5 bg-white border border-slate-200 rounded flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[#75869D] block">Sender Name &amp; Reply-To</span>
                  <span className="font-mono text-[#172B46] block truncate">
                    {OFFICIAL_SENDER_DISPLAY_NAME} · {OFFICIAL_PLATFORM_EMAIL}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyToClipboard('fb_reply', OFFICIAL_PLATFORM_EMAIL)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 rounded text-[#172B46] hover:bg-[#F3F6FA] shrink-0 whitespace-nowrap"
                >
                  {copiedKey === 'fb_reply' ? (
                    <Check className="w-3.5 h-3.5 text-[#15966B]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedKey === 'fb_reply' ? 'Copied' : 'Copy Email'}
                </button>
              </div>

              <div className="p-2.5 bg-white border border-slate-200 rounded flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[#75869D] block">Custom Action URL (Set in Console)</span>
                  <span className="font-mono text-[#172B46] block truncate">
                    {selectedFirebaseSpec.actionUrl}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyToClipboard('fb_url', selectedFirebaseSpec.actionUrl)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 rounded text-[#172B46] hover:bg-[#F3F6FA] shrink-0 whitespace-nowrap"
                >
                  {copiedKey === 'fb_url' ? (
                    <Check className="w-3.5 h-3.5 text-[#15966B]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedKey === 'fb_url' ? 'Copied' : 'Copy URL'}
                </button>
              </div>

              <div className="p-2.5 bg-white border border-slate-200 rounded flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[#75869D] block">Subject Line</span>
                  <span className="font-medium text-[#172B46] block truncate">
                    {selectedFirebaseSpec.subject}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void copyToClipboard(`fb_subj_${selectedFirebaseSpec.id}`, selectedFirebaseSpec.subject)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 rounded text-[#172B46] hover:bg-[#F3F6FA] shrink-0 whitespace-nowrap"
                >
                  {copiedKey === `fb_subj_${selectedFirebaseSpec.id}` ? (
                    <Check className="w-3.5 h-3.5 text-[#15966B]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedKey === `fb_subj_${selectedFirebaseSpec.id}` ? 'Copied' : 'Copy Subject'}
                </button>
              </div>

              <div className="p-2.5 bg-white border border-slate-200 rounded space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172B46]">
                    Firebase Console HTML (Preserves %DISPLAY_NAME%, %EMAIL%, %LINK%)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyToClipboard(`fb_html_${selectedFirebaseSpec.id}`, firebaseConsoleRawHtml)
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1265C8] text-white rounded hover:bg-[#102B50] shrink-0 whitespace-nowrap"
                  >
                    {copiedKey === `fb_html_${selectedFirebaseSpec.id}` ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedKey === `fb_html_${selectedFirebaseSpec.id}`
                      ? 'HTML Copied'
                      : 'Copy Console HTML'}
                  </button>
                </div>
                <p className="text-[#75869D] leading-relaxed">
                  Paste directly into Firebase Console HTML source mode. Tokens{' '}
                  <span className="font-mono text-[#172B46]">
                    {selectedFirebaseSpec.supportedPlaceholders.join(', ')}
                  </span>{' '}
                  remain intact for Firebase substitution.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 border border-slate-200 rounded-md overflow-hidden flex flex-col">
            <div className="px-4 py-2.5 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="typo-small font-semibold text-[#172B46]">
                Firebase Auth Branded Preview
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setFirebasePreviewTokensMode('sample')}
                    className={`px-2 py-0.5 rounded font-medium ${
                      firebasePreviewTokensMode === 'sample'
                        ? 'bg-[#1265C8] text-white'
                        : 'text-[#75869D]'
                    }`}
                  >
                    Sample Values
                  </button>
                  <button
                    type="button"
                    onClick={() => setFirebasePreviewTokensMode('raw')}
                    className={`px-2 py-0.5 rounded font-medium ${
                      firebasePreviewTokensMode === 'raw'
                        ? 'bg-[#1265C8] text-white'
                        : 'text-[#75869D]'
                    }`}
                  >
                    Raw %TOKENS%
                  </button>
                </div>
                <div className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setFirebaseViewport('desktop')}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
                      firebaseViewport === 'desktop'
                        ? 'bg-[#102B50] text-white'
                        : 'text-[#75869D]'
                    }`}
                  >
                    <Monitor className="w-3 h-3" />
                    Desktop
                  </button>
                  <button
                    type="button"
                    onClick={() => setFirebaseViewport('mobile')}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
                      firebaseViewport === 'mobile'
                        ? 'bg-[#102B50] text-white'
                        : 'text-[#75869D]'
                    }`}
                  >
                    <Smartphone className="w-3 h-3" />
                    Mobile
                  </button>
                </div>
              </div>
            </div>
            <div className="bg-[#EEF2F6] p-3 flex justify-center overflow-x-auto">
              <iframe
                title={`Firebase Auth Template ${selectedFirebaseSpec.id}`}
                sandbox=""
                srcDoc={firebasePreviewSrcDoc}
                style={{ width: firebaseViewport === 'mobile' ? '375px' : '100%' }}
                className="h-[400px] bg-white border border-slate-200 rounded transition-all"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 30+ Official Platform Email Templates Studio & Live Preview */}
      <form
        onSubmit={handleSaveAllEmailSettings}
        className="bg-white border border-slate-200 rounded-lg p-6 space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="typo-card-heading text-[#172B46]">
              SWAS TASKS Branded Email Template Studio ({OFFICIAL_THIRTY_PLATFORM_TEMPLATES.length} Core + Legacy Events)
            </h2>
            <p className="typo-meta text-[#75869D] mt-0.5">
              Customize live automatic platform emails dispatched from{' '}
              <span className="font-mono">{OFFICIAL_PLATFORM_EMAIL}</span>, insert placeholders, inspect
              desktop/mobile HTML &amp; plain text, and test any template live.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTemplateScopeTab('official_30')}
              className={`px-3 py-1.5 typo-nav rounded-md border transition-colors whitespace-nowrap ${
                templateScopeTab === 'official_30'
                  ? 'bg-[#1265C8] text-white border-[#1265C8]'
                  : 'bg-white text-[#172B46] border-slate-200 hover:bg-[#E9F2FF]'
              }`}
            >
              Official Catalog ({OFFICIAL_THIRTY_PLATFORM_TEMPLATES.length})
            </button>
            <button
              type="button"
              onClick={() => setTemplateScopeTab('public_website')}
              className={`px-3 py-1.5 typo-nav rounded-md border transition-colors whitespace-nowrap ${
                templateScopeTab === 'public_website'
                  ? 'bg-[#1265C8] text-white border-[#1265C8]'
                  : 'bg-white text-[#172B46] border-slate-200 hover:bg-[#E9F2FF]'
              }`}
            >
              Public Website ({PUBLIC_EMAIL_NOTIFICATION_TYPES.length})
            </button>
            <button
              type="button"
              onClick={() => setTemplateScopeTab('control_centre')}
              className={`px-3 py-1.5 typo-nav rounded-md border transition-colors whitespace-nowrap ${
                templateScopeTab === 'control_centre'
                  ? 'bg-[#1265C8] text-white border-[#1265C8]'
                  : 'bg-white text-[#172B46] border-slate-200 hover:bg-[#E9F2FF]'
              }`}
            >
              Control Centre ({CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES.length})
            </button>
          </div>
        </div>

        {/* Category & Search Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#F8FAFC] border border-slate-200 rounded-md p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {STUDIO_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setTemplateCategoryFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
                  templateCategoryFilter === cat
                    ? 'bg-[#102B50] text-white border-[#102B50]'
                    : 'bg-white text-[#43556d] border-slate-200 hover:bg-[#E9F2FF]'
                }`}
              >
                {cat === 'all' ? 'All Categories' : cat}
              </button>
            ))}
          </div>
          <div className="relative shrink-0 sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-3 top-2.5" />
            <input
              type="text"
              value={templateSearch}
              onChange={(e) => setTemplateSearch(e.target.value)}
              placeholder="Search template or event..."
              className="w-full pl-8 pr-3 py-1.5 typo-input bg-white border border-slate-300 rounded-md"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Event Toggle List */}
          <div className="lg:col-span-5 space-y-2 max-h-[760px] overflow-y-auto pr-1">
            {activeScopeEvents.length === 0 ? (
              <div className="p-6 text-center typo-meta text-[#75869D] border border-slate-200 rounded-md">
                No platform templates matched your category or search query.
              </div>
            ) : (
              activeScopeEvents.map((evt) => {
                const enabled = notificationRules[evt.id] ?? evt.defaultEnabled;
                const isSelected = selectedEventDef.id === evt.id;
                const cur = templates[evt.id];
                const isCustomized = Boolean(
                  cur &&
                    (cur.heading !== evt.defaultHeading ||
                      cur.subject !== evt.defaultSubject ||
                      cur.body !== evt.defaultBody ||
                      cur.ctaLabel !== evt.defaultCtaLabel ||
                      cur.footerText !== evt.defaultFooter)
                );
                return (
                  <div
                    key={evt.id}
                    onClick={() => setSelectedTemplateId(evt.id)}
                    className={`p-3 rounded-md border cursor-pointer transition-colors flex items-start justify-between gap-3 ${
                      isSelected
                        ? 'border-[#1265C8] bg-[#E9F2FF]/45'
                        : 'border-slate-200 hover:bg-[#F3F6FA]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="typo-small font-semibold text-[#1265C8]">
                        {evt.category} · <span className="font-mono text-[#75869D]">{evt.id}</span>
                        {isCustomized ? ' · Customized' : ''}
                      </p>
                      <p className="typo-body font-medium text-[#172B46] mt-0.5">{evt.label}</p>
                      <p className="typo-small text-[#75869D] mt-0.5 line-clamp-2">
                        {evt.description}
                      </p>
                    </div>
                    <label
                      className="inline-flex items-center gap-1.5 shrink-0 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) =>
                          setNotificationRules((prev) => ({ ...prev, [evt.id]: e.target.checked }))
                        }
                      />
                      <span className="typo-small font-medium text-[#172B46]">
                        {enabled ? 'Enabled' : 'Paused'}
                      </span>
                    </label>
                  </div>
                );
              })
            )}
          </div>

          {/* Studio Editor + Live Preview */}
          <div className="lg:col-span-7 space-y-4">
            <div className="p-4 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="typo-small font-semibold text-[#1265C8] uppercase tracking-wider">
                    {selectedEventDef.category} · {selectedEventDef.id}
                  </p>
                  <h3 className="typo-card-heading text-[#172B46]">{selectedEventDef.label}</h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setTemplates((prev) => ({
                        ...prev,
                        [selectedEventDef.id]: {
                          heading: selectedEventDef.defaultHeading,
                          subject: selectedEventDef.defaultSubject,
                          body: selectedEventDef.defaultBody,
                          ctaLabel: selectedEventDef.defaultCtaLabel,
                          footerText: selectedEventDef.defaultFooter,
                        },
                      }))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#172B46] bg-white border border-slate-200 hover:bg-slate-100 rounded whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore Default
                  </button>
                  <button
                    type="button"
                    disabled={!canEdit || sendingTemplateTest}
                    onClick={() => void handleSendTemplateTest()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#102B50] hover:bg-[#172B46] rounded disabled:opacity-50 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingTemplateTest ? 'Sending Test...' : 'Send Test Email'}
                  </button>
                </div>
              </div>

              {/* Clickable Placeholder Variable Insertion Toolbar */}
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-[#75869D] block">
                  Insert Placeholder Variable into active field ({activeEditField}):
                </span>
                <div className="flex flex-wrap gap-1">
                  {SUPPORTED_TEMPLATE_PLACEHOLDERS.map((ph) => {
                    const recommended = selectedEventDef.variables.includes(ph.token);
                    return (
                      <button
                        key={ph.token}
                        type="button"
                        onClick={() => insertPlaceholderIntoField(ph.token)}
                        title={`${ph.label} (Sample: ${ph.sampleValue})`}
                        className={`px-2 py-0.5 text-[11px] font-mono rounded border transition-colors ${
                          recommended
                            ? 'bg-[#E9F2FF] border-[#1265C8]/40 text-[#102B50] font-semibold'
                            : 'bg-white border-slate-200 text-[#75869D] hover:text-[#172B46]'
                        }`}
                      >
                        {ph.token}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Card Heading</label>
                  <input
                    type="text"
                    value={selectedTemplate.heading}
                    onFocus={() => setActiveEditField('heading')}
                    onChange={(e) =>
                      setTemplates((prev) => ({
                        ...prev,
                        [selectedEventDef.id]: { ...selectedTemplate, heading: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 typo-input bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Email Subject Line</label>
                  <input
                    type="text"
                    value={selectedTemplate.subject}
                    onFocus={() => setActiveEditField('subject')}
                    onChange={(e) =>
                      setTemplates((prev) => ({
                        ...prev,
                        [selectedEventDef.id]: { ...selectedTemplate, subject: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 typo-input bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block typo-label text-[#172B46] mb-1">Template Body Copy</label>
                <textarea
                  ref={bodyTextareaRef}
                  rows={4}
                  value={selectedTemplate.body}
                  onFocus={() => setActiveEditField('body')}
                  onChange={(e) =>
                    setTemplates((prev) => ({
                      ...prev,
                      [selectedEventDef.id]: { ...selectedTemplate, body: e.target.value },
                    }))
                  }
                  className="w-full px-3 py-2 typo-input bg-white border border-slate-300 rounded-md"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">CTA Button Label</label>
                  <input
                    type="text"
                    value={selectedTemplate.ctaLabel}
                    onFocus={() => setActiveEditField('ctaLabel')}
                    onChange={(e) =>
                      setTemplates((prev) => ({
                        ...prev,
                        [selectedEventDef.id]: { ...selectedTemplate, ctaLabel: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 typo-input bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block typo-label text-[#172B46] mb-1">Footer Note</label>
                  <input
                    type="text"
                    value={selectedTemplate.footerText}
                    onFocus={() => setActiveEditField('footerText')}
                    onChange={(e) =>
                      setTemplates((prev) => ({
                        ...prev,
                        [selectedEventDef.id]: { ...selectedTemplate, footerText: e.target.value },
                      }))
                    }
                    className="w-full px-3 py-2 typo-input bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="p-2.5 rounded bg-white border border-slate-200 typo-small text-[#75869D] flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#15966B] shrink-0" />
                <span>
                  Dispatched via{' '}
                  <span className="font-mono text-[#172B46]">
                    {senderDisplayName || OFFICIAL_SENDER_DISPLAY_NAME} &lt;{OFFICIAL_PLATFORM_EMAIL}&gt;
                  </span>{' '}
                  with automatic companion plain-text fallback.
                </span>
              </div>
            </div>

            {/* Live Branded Email Rendering Preview */}
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span className="typo-small font-semibold text-[#172B46] inline-flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5 text-[#1265C8]" />
                  Live Rendered Preview (Sample Data)
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setStudioPreviewMode('html')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        studioPreviewMode === 'html' ? 'bg-[#1265C8] text-white' : 'text-[#75869D]'
                      }`}
                    >
                      Branded HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudioPreviewMode('text')}
                      className={`px-2 py-0.5 rounded font-medium ${
                        studioPreviewMode === 'text' ? 'bg-[#1265C8] text-white' : 'text-[#75869D]'
                      }`}
                    >
                      Plain Text
                    </button>
                  </div>
                  {studioPreviewMode === 'html' ? (
                    <div className="inline-flex rounded border border-slate-200 bg-white p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setStudioViewport('desktop')}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
                          studioViewport === 'desktop'
                            ? 'bg-[#102B50] text-white'
                            : 'text-[#75869D]'
                        }`}
                      >
                        <Monitor className="w-3 h-3" />
                        Desktop
                      </button>
                      <button
                        type="button"
                        onClick={() => setStudioViewport('mobile')}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-medium ${
                          studioViewport === 'mobile'
                            ? 'bg-[#102B50] text-white'
                            : 'text-[#75869D]'
                        }`}
                      >
                        <Smartphone className="w-3 h-3" />
                        Mobile
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
              {studioPreviewMode === 'html' ? (
                <div className="bg-[#EEF2F6] p-3 flex justify-center overflow-x-auto">
                  <iframe
                    title={`Studio Preview ${selectedEventDef.id}`}
                    sandbox=""
                    srcDoc={studioPreviewHtml}
                    style={{ width: studioViewport === 'mobile' ? '375px' : '100%' }}
                    className="h-[380px] bg-white border border-slate-200 rounded transition-all"
                  />
                </div>
              ) : (
                <pre className="p-4 bg-[#0D1726] text-[#E2E8F0] font-mono text-xs leading-relaxed whitespace-pre-wrap max-h-[380px] overflow-y-auto">
                  {studioPreviewPlainText}
                </pre>
              )}
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={!canEdit || savingSettings}
          className="inline-flex items-center gap-2 px-4 py-2 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md disabled:opacity-50 whitespace-nowrap"
        >
          <Save className="w-4 h-4" />
          {savingSettings ? 'Saving...' : 'Save Notification Settings & Templates'}
        </button>
      </form>

      {/* Email Delivery Logs & Failed Email Records */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="typo-card-heading text-[#172B46]">
                Email Delivery Logs &amp; Diagnostics
              </h2>
              <p className="typo-meta text-[#75869D]">
                Audit trail stored in Firestore <span className="font-mono">email_logs</span>. Click any row
                to inspect rendered HTML and plain-text output.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all', label: `All (${sortedLogs.length})` },
                { id: 'sent', label: `Delivered (${sentCount})` },
                { id: 'failed', label: `Failed / Issues (${failedCount})` },
                { id: 'scheduled', label: 'Scheduled' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setLogStatusFilter(tab.id as typeof logStatusFilter);
                    setLogPage(1);
                  }}
                  className={`px-3 py-1.5 typo-meta font-medium tabular-nums rounded-md border transition-colors whitespace-nowrap ${
                    logStatusFilter === tab.id
                      ? 'bg-[#102B50] text-white border-[#102B50]'
                      : 'bg-white text-[#172B46] border-slate-200 hover:bg-[#F3F6FA]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Granular Filter Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 pt-1">
            <div className="relative lg:col-span-2">
              <Search className="w-3.5 h-3.5 text-[#75869D] absolute left-3 top-2.5" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => {
                  setLogSearch(e.target.value);
                  setLogPage(1);
                }}
                placeholder="Filter by recipient, subject, or error..."
                className="w-full pl-8 pr-3 py-1.5 typo-input border border-slate-300 rounded-md"
              />
            </div>

            <select
              value={logEventFilter}
              onChange={(e) => {
                setLogEventFilter(e.target.value);
                setLogPage(1);
              }}
              className="px-2.5 py-1.5 typo-meta border border-slate-300 rounded-md bg-white"
            >
              <option value="all">All Event / Template Types</option>
              {distinctLogEvents.map((ev) => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={logStartDate}
              onChange={(e) => {
                setLogStartDate(e.target.value);
                setLogPage(1);
              }}
              aria-label="Start date"
              className="px-2.5 py-1.5 typo-meta border border-slate-300 rounded-md bg-white"
            />

            <input
              type="date"
              value={logEndDate}
              onChange={(e) => {
                setLogEndDate(e.target.value);
                setLogPage(1);
              }}
              aria-label="End date"
              className="px-2.5 py-1.5 typo-meta border border-slate-300 rounded-md bg-white"
            />

            <label className="inline-flex items-center gap-2 px-3 py-1.5 typo-meta text-[#172B46] bg-[#F8FAFC] border border-slate-200 rounded-md cursor-pointer">
              <input
                type="checkbox"
                checked={errorsOnly}
                onChange={(e) => {
                  setErrorsOnly(e.target.checked);
                  setLogPage(1);
                }}
              />
              <span>Errors Only</span>
            </label>
          </div>
        </div>

        {pagedLogs.length === 0 ? (
          <EmptyState
            title="No Matching Email Records"
            description="Adjust your filters or trigger a live test email to inspect delivery telemetry."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full typo-table">
                <thead className="bg-[#F3F6FA] text-[#75869D] text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Recipient</th>
                    <th className="px-4 py-3 font-medium">Subject &amp; Event</th>
                    <th className="px-4 py-3 font-medium">Sender / Provider</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Diagnostics</th>
                    <th className="px-4 py-3 font-medium">Timestamp</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pagedLogs.map((log) => (
                    <tr
                      key={log.emailLogId}
                      onClick={() => {
                        setInspectingLog(log);
                        setInspectorMode('html');
                      }}
                      className="hover:bg-[#F3F6FA]/60 cursor-pointer"
                    >
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#172B46]">{log.recipientEmail}</p>
                        <p className="font-mono typo-small text-[#75869D]">{log.emailLogId}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-[#172B46]">{log.subject}</p>
                        <p className="typo-small text-[#75869D]">
                          {log.scope === 'public_website' ? 'Public Website' : 'Control Centre'} ·{' '}
                          <span className="font-mono">{log.eventType}</span>
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-mono typo-small text-[#172B46]">{log.fromAddress}</p>
                        <p className="typo-small text-[#75869D]">{log.provider}</p>
                      </td>
                      <td className="px-4 py-3">
                        <StatusText
                          status={log.status}
                          label={
                            log.status === 'not_configured'
                              ? 'EMAIL SERVICE NOT CONFIGURED'
                              : undefined
                          }
                        />
                      </td>
                      <td className="px-4 py-3 max-w-xs">
                        {log.status === 'sent' || log.status === 'delivered' || log.status === 'accepted' ? (
                          <span className="font-mono typo-small text-[#15966B] break-all">
                            {log.providerMessageId || 'Confirmed'}
                          </span>
                        ) : (
                          <span className="typo-small text-[#D34552] line-clamp-2" title={log.errorDetail}>
                            {log.errorDetail || 'Delivery not confirmed'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 typo-meta tabular-nums text-[#75869D]">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td
                        className="px-4 py-3 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {log.status !== 'sent' && log.status !== 'delivered' && canEdit ? (
                          <button
                            type="button"
                            disabled={retryingId === log.emailLogId}
                            onClick={() => void handleRetryEmail(log.emailLogId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 typo-small font-medium text-[#1265C8] border border-[#1265C8]/30 hover:bg-[#E9F2FF] rounded disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {retryingId === log.emailLogId ? 'Retrying...' : 'Retry'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setInspectingLog(log);
                              setInspectorMode('html');
                            }}
                            className="typo-small font-medium text-[#1265C8] hover:underline"
                          >
                            Inspect
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <TablePagination
              page={logPage}
              pageSize={logPageSize}
              totalItems={totalFilteredLogs}
              totalPages={totalLogPages}
              onPageChange={setLogPage}
              onPageSizeChange={setLogPageSize}
            />
          </>
        )}
      </div>

      {/* Email Log Inspector Drawer */}
      {inspectingLog ? (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex justify-end">
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4 border-l border-slate-200">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div className="min-w-0">
                <p className="font-mono typo-small text-[#75869D]">
                  {inspectingLog.emailLogId} · {inspectingLog.eventType}
                </p>
                <h3 className="typo-card-heading text-[#172B46]">{inspectingLog.subject}</h3>
              </div>
              <button type="button" onClick={() => setInspectingLog(null)} aria-label="Close drawer">
                <X className="w-4 h-4 text-[#75869D]" />
              </button>
            </div>
            <div className="space-y-2 typo-meta bg-[#F3F6FA] p-3 rounded border border-slate-200">
              <div className="flex justify-between gap-2">
                <span className="text-[#75869D]">Status</span>
                <StatusText status={inspectingLog.status} />
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#75869D]">Recipient</span>
                <span className="font-mono text-[#172B46]">{inspectingLog.recipientEmail}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#75869D]">Sender</span>
                <span className="font-mono text-[#172B46]">{inspectingLog.fromAddress}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#75869D]">Provider</span>
                <span className="text-[#172B46]">{inspectingLog.provider}</span>
              </div>
              {inspectingLog.errorDetail ? (
                <div className="pt-1 border-t border-slate-200 text-[#D34552]">
                  {inspectingLog.errorDetail}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between">
              <span className="typo-small font-semibold text-[#172B46]">Rendered Payload</span>
              <div className="inline-flex rounded border border-slate-200 bg-[#F3F6FA] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setInspectorMode('html')}
                  className={`px-2.5 py-1 rounded font-medium ${
                    inspectorMode === 'html' ? 'bg-white text-[#1265C8]' : 'text-[#75869D]'
                  }`}
                >
                  HTML Document
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorMode('text')}
                  className={`px-2.5 py-1 rounded font-medium ${
                    inspectorMode === 'text' ? 'bg-white text-[#1265C8]' : 'text-[#75869D]'
                  }`}
                >
                  Plain Text
                </button>
              </div>
            </div>

            {inspectorMode === 'html' ? (
              <iframe
                title="Logged Email Content"
                sandbox=""
                srcDoc={buildEmailPreviewSrcDoc({
                  subject: inspectingLog.subject,
                  bodyHtml: inspectingLog.htmlBody || `<p>${inspectingLog.bodyPreview || ''}</p>`,
                  ctaLabel: inspectingLog.ctaLabel,
                  ctaUrl: inspectingLog.ctaUrl,
                })}
                className="w-full h-[460px] border border-slate-200 rounded"
              />
            ) : (
              <pre className="p-4 bg-[#0D1726] text-[#E2E8F0] font-mono text-xs leading-relaxed whitespace-pre-wrap rounded max-h-[460px] overflow-y-auto">
                {inspectingLog.textBody || inspectingLog.bodyPreview || 'No plain-text copy stored.'}
              </pre>
            )}
          </div>
        </div>
      ) : null}

      <ConfirmModal
        open={confirmTestOpen}
        title="Confirm Test Email Dispatch"
        description={`Send a live verification email from ${senderDisplayName || OFFICIAL_SENDER_DISPLAY_NAME} <${OFFICIAL_PLATFORM_EMAIL}> to ${testRecipient}?`}
        confirmLabel={sendingTest ? 'Dispatching...' : 'Send Test Email'}
        onCancel={() => setConfirmTestOpen(false)}
        onConfirm={() => void handleConfirmSendTestEmail()}
      />

      <ConfirmModal
        open={confirmMaintOpen}
        title="Confirm Scheduled Maintenance Broadcast"
        description={`Dispatch branded Scheduled Maintenance notification (${maintWindow}) to audience "${maintAudience}" via ${OFFICIAL_PLATFORM_EMAIL}?`}
        confirmLabel={sendingMaint ? 'Broadcasting...' : 'Broadcast Maintenance Notice'}
        onCancel={() => setConfirmMaintOpen(false)}
        onConfirm={() => void handleDispatchMaintenanceNotice()}
      />

      <ConfirmModal
        open={confirmDisconnectOpen}
        title="Disconnect Official Gmail Account"
        description={`Disconnect ${gmailConn.connectedEmail || OFFICIAL_PLATFORM_EMAIL} from this browser session? Outgoing emails will stop using Gmail OAuth until reconnected.`}
        confirmLabel="Disconnect Gmail"
        danger
        onCancel={() => setConfirmDisconnectOpen(false)}
        onConfirm={async () => {
          await disconnectOfficialGmailAccount();
          setConfirmDisconnectOpen(false);
          setFeedback({
            type: 'warn',
            text: `Disconnected Gmail OAuth session (${OFFICIAL_PLATFORM_EMAIL}).`,
          });
        }}
      />
    </div>
  );
}
