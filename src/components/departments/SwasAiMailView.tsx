import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  Bot,
  Briefcase,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  Cpu,
  Eye,
  FileText,
  Gift,
  KeyRound,
  LifeBuoy,
  Lock,
  Mail,
  Megaphone,
  RefreshCw,
  Save,
  Scale,
  Send,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { NamedIconNav, type NamedIconNavItem } from '../common/NamedIconNav';
import { NAV_COLOR_MAP, type NavColor } from '../../config/navigationTheme';
import { OFFICIAL_PLATFORM_EMAIL, OFFICIAL_PLATFORM_URL } from '../../config/platformIdentity';
import { buildCorporateEmailHtml } from '../../lib/swasEmailBuilder';
import { apiFetch } from '../../services/firestoreService';

type AiMailSection =
  | 'engines'
  | 'gmail'
  | 'categories'
  | 'templates'
  | 'composer'
  | 'queue'
  | 'reports'
  | 'security';

type AiEngineId = 'openai' | 'grok';
type AiEngineMode = 'openai' | 'grok' | 'manual';
type AiCategoryEngine = 'inherit' | AiEngineId;
type AiApprovalPolicy = 'auto_send' | 'require_approval' | 'draft_only' | 'disabled';
type ConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'auth_required'
  | 'api_error'
  | 'quota_exceeded'
  | 'unavailable';

interface CategoryRule {
  id: string;
  label: string;
  description: string;
  iconKey: string;
  color: NavColor;
  engine: AiCategoryEngine;
  approvalPolicy: AiApprovalPolicy;
  lockedToApproval: boolean;
  systemGeneratedPreferred: boolean;
  consentRequired: boolean;
  financialConfirmationRequired: boolean;
  scheduleSupported: boolean;
  defaultTone: string;
  templateId: string;
  recipientRules: string;
  sendingRuleSummary: string;
  events: string[];
}

interface ProviderHealth {
  status: ConnectionStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
  latencyMs: number | null;
  errorCategory?: string;
  modelAvailable?: boolean;
  checkedModel?: string;
  availableModels?: string[];
}

interface ProviderDiagnostic {
  provider: AiEngineId;
  label: string;
  envVar: string;
  modelEnvVar: string;
  configured: boolean;
  endpoint: string;
  modelsEndpoint: string;
  defaultModel: string;
  missingVars: string[];
  vercelSetupHint: string;
}

interface AiMailConfig {
  configId: 'default';
  engineMode: AiEngineMode;
  openaiModel: string;
  xaiModel: string;
  senderName: string;
  officialEmail: string;
  maxEmailsPerMinute: number;
  maxRetries: number;
  categoryRules: Record<string, CategoryRule>;
  providerHealth: {
    openai: ProviderHealth;
    grok: ProviderHealth;
    gmail: ProviderHealth & {
      connectedEmail: string | null;
      authorizedAt: string | null;
      lastSuccessfulSendAt: string | null;
    };
  };
  updatedAt: string;
  updatedByEmail?: string;
}

interface OverviewResponse {
  config: AiMailConfig;
  envChecklist: Record<string, boolean>;
  providerDiagnostics?: Record<AiEngineId, ProviderDiagnostic>;
  gmail: {
    status: ConnectionStatus;
    connectedEmail: string | null;
    authorizedAt: string | null;
    lastCheckedAt: string | null;
    lastSuccessfulSendAt: string | null;
    lastError: string | null;
    scopes?: string[];
  };
  reports: {
    queueCounts: Record<string, number>;
    usageByProvider: Record<AiEngineId, { calls: number; tokens: number; estimatedCostUsd: number }>;
    totalCalls: number;
    totalTokens: number;
    totalEstimatedCostUsd: number;
  };
  lockedCategories: string[];
}

interface DraftResult {
  engine: AiEngineId;
  ok: boolean;
  draft?: {
    provider: AiEngineId;
    model: string;
    subject: string;
    greeting: string;
    bodyText: string;
    ctaLabel: string;
    securityNote: string;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
  };
  htmlPreview?: string;
  error?: string;
}

interface QueueItem {
  queueId: string;
  recipientEmail: string;
  recipientName?: string;
  subject: string;
  category: string;
  triggerEvent: string;
  aiProvider: string;
  aiModel?: string;
  status: string;
  deliveryState?: string;
  gmailMessageId?: string;
  scheduledFor?: string;
  retryCount?: number;
  lastError?: string;
  createdAt: string;
  sentAt?: string;
}

interface UsageItem {
  usageId: string;
  provider: string;
  model: string;
  purpose: string;
  category: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  actorEmail?: string;
  createdAt: string;
}

interface AuditItem {
  auditId: string;
  action: string;
  actorEmail: string;
  target: string;
  result: string;
  detail: string;
  createdAt: string;
}

interface TemplateItem {
  templateId: string;
  name: string;
  category: string;
  tone: string;
  subject: string;
  greeting: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
  securityNote: string;
  archived?: boolean;
  updatedAt?: string;
}

const TONE_OPTIONS = [
  'Professional',
  'Formal',
  'Friendly',
  'Customer Support',
  'Financial Notification',
  'Official Organizational Announcement',
] as const;

const CATEGORY_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  UserCheck,
  Users,
  Briefcase,
  Wallet,
  ShieldCheck,
  UserPlus,
  Scale,
  LifeBuoy,
  Server,
  Megaphone,
  Gift,
  FileText,
  Building2,
  BellRing,
  Lock,
  BarChart3,
};

function formatErrorCategoryLabel(category?: string): string | null {
  if (!category || category === 'none') return null;
  const map: Record<string, string> = {
    missing_key: 'Missing API Key',
    auth_failed: 'Auth Failed',
    insufficient_credits: 'Insufficient Credits',
    rate_limited: 'Rate Limited',
    model_unavailable: 'Model Unavailable',
    network_error: 'Network Error',
    api_error: 'API Error',
  };
  return map[category] || category;
}

function StatusBadge({ status, errorCategory }: { status: ConnectionStatus | string; errorCategory?: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    connected: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    disconnected: { label: 'Disconnected', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
    auth_required: { label: 'Auth Required', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    api_error: { label: 'API Error', cls: 'bg-red-50 text-red-700 border-red-200' },
    quota_exceeded: { label: 'Quota Exceeded', cls: 'bg-orange-50 text-orange-700 border-orange-200' },
    unavailable: { label: 'Temporarily Unavailable', cls: 'bg-purple-50 text-purple-700 border-purple-200' },
  };
  const info = map[status] || map.disconnected;
  const catLabel = status !== 'connected' ? formatErrorCategoryLabel(errorCategory) : null;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${info.cls}`}>
      <span
        className={`h-1.5 w-1.5 rounded-full ${
          status === 'connected'
            ? 'bg-emerald-500'
            : status === 'auth_required'
            ? 'bg-amber-500'
            : status === 'api_error' || status === 'quota_exceeded'
            ? 'bg-red-500'
            : 'bg-slate-400'
        }`}
      />
      {catLabel ? `${info.label} · ${catLabel}` : info.label}
    </span>
  );
}

function buildSafePreviewHtml(params: {
  subject: string;
  greeting: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  categoryLabel: string;
  securityNote?: string;
}): string {
  const safeBodyHtml = params.bodyText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;line-height:1.6;">${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');

  return buildCorporateEmailHtml({
    subject: params.subject || 'SWAS TASKS Official Communication',
    categoryLabel: params.categoryLabel,
    greeting: params.greeting || 'Hello,',
    bodyHtml: safeBodyHtml || '<p>Email body preview appears here.</p>',
    ctaLabel: params.ctaLabel || undefined,
    ctaUrl: params.ctaUrl && /^https?:\/\//i.test(params.ctaUrl) ? params.ctaUrl : OFFICIAL_PLATFORM_URL,
    securityNote: params.securityNote || undefined,
  });
}

export function SwasAiMailView() {
  const [section, setSection] = useState<AiMailSection>('engines');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [usageItems, setUsageItems] = useState<UsageItem[]>([]);
  const [auditItems, setAuditItems] = useState<AuditItem[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'warn'; text: string } | null>(null);

  // Editable config draft
  const [engineMode, setEngineMode] = useState<AiEngineMode>('openai');
  const [openaiModel, setOpenaiModel] = useState('gpt-6.3-astra');
  const [xaiModel, setXaiModel] = useState('grok-3-mini');
  const [availableModels, setAvailableModels] = useState<Record<AiEngineId, string[]>>({
    openai: [],
    grok: [],
  });
  const [senderName, setSenderName] = useState('SWAS TASKS | Automated Notifications');
  const [maxEmailsPerMinute, setMaxEmailsPerMinute] = useState(20);
  const [maxRetries, setMaxRetries] = useState(4);
  const [categoryEdits, setCategoryEdits] = useState<Record<string, Partial<CategoryRule>>>({});

  // Composer state
  const [compRecipientEmail, setCompRecipientEmail] = useState('');
  const [compRecipientName, setCompRecipientName] = useState('');
  const [compCategory, setCompCategory] = useState('accounts_security');
  const [compTone, setCompTone] = useState<string>('Professional');
  const [compEngine, setCompEngine] = useState<AiEngineId>('openai');
  const [compCompareBoth, setCompCompareBoth] = useState(false);
  const [compSubjectHint, setCompSubjectHint] = useState('');
  const [compIntent, setCompIntent] = useState('');
  const [compCtaLabel, setCompCtaLabel] = useState('');
  const [compCtaUrl, setCompCtaUrl] = useState(OFFICIAL_PLATFORM_URL);
  const [generatedDrafts, setGeneratedDrafts] = useState<DraftResult[]>([]);
  const [finalSubject, setFinalSubject] = useState('');
  const [finalGreeting, setFinalGreeting] = useState('Hello,');
  const [finalBodyText, setFinalBodyText] = useState('');
  const [finalCtaLabel, setFinalCtaLabel] = useState('');
  const [finalSecurityNote, setFinalSecurityNote] = useState('');
  const [finalProvider, setFinalProvider] = useState<'openai' | 'grok' | 'manual'>('manual');
  const [finalModel, setFinalModel] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [consentVerified, setConsentVerified] = useState(false);

  // Queue filter
  const [queueFilter, setQueueFilter] = useState<string>('all');

  // Template editor state
  const [tplName, setTplName] = useState('');
  const [tplCategory, setTplCategory] = useState('accounts_security');
  const [tplTone, setTplTone] = useState<string>('Professional');
  const [tplSubject, setTplSubject] = useState('');
  const [tplGreeting, setTplGreeting] = useState('Hello,');
  const [tplBodyText, setTplBodyText] = useState('');
  const [tplCtaLabel, setTplCtaLabel] = useState('');
  const [tplCtaUrl, setTplCtaUrl] = useState(OFFICIAL_PLATFORM_URL);
  const [tplSecurityNote, setTplSecurityNote] = useState('');
  const [tplEditingId, setTplEditingId] = useState<string | undefined>(undefined);

  // Explicit confirmation modal (never window.confirm)
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollRef = useRef<number | null>(null);

  const showMsg = useCallback((type: 'ok' | 'err' | 'warn', text: string) => {
    setFeedback({ type, text });
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, q, u, a, t] = await Promise.all([
        apiFetch<OverviewResponse>('/api/v1/ai-mail/overview'),
        apiFetch<{ items: QueueItem[] }>('/api/v1/ai-mail/queue').catch(() => ({ items: [] })),
        apiFetch<{ items: UsageItem[] }>('/api/v1/ai-mail/usage').catch(() => ({ items: [] })),
        apiFetch<{ items: AuditItem[] }>('/api/v1/ai-mail/audit-logs').catch(() => ({ items: [] })),
        apiFetch<{ items: TemplateItem[] }>('/api/v1/ai-mail/templates').catch(() => ({ items: [] })),
      ]);
      setOverview(ov);
      setEngineMode(ov.config.engineMode);
      setOpenaiModel(ov.config.openaiModel);
      setXaiModel(ov.config.xaiModel);
      if (ov.config.engineMode === 'openai' || ov.config.engineMode === 'grok') {
        setCompEngine(ov.config.engineMode);
      }
      setAvailableModels({
        openai: ov.config.providerHealth.openai.availableModels || [],
        grok: ov.config.providerHealth.grok.availableModels || [],
      });
      setSenderName(ov.config.senderName);
      setMaxEmailsPerMinute(ov.config.maxEmailsPerMinute);
      setMaxRetries(ov.config.maxRetries);
      setQueueItems(q.items || []);
      setUsageItems(u.items || []);
      setAuditItems(a.items || []);
      setTemplates((t.items || []).filter((tpl) => !tpl.archived));
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Unable to load SWAS AI MAIL.');
    } finally {
      setLoading(false);
    }
  }, [showMsg]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Listen for Gmail OAuth popup postMessage (strict origin + opener window check)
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
        showMsg('ok', `Gmail authorized for ${data.email || OFFICIAL_PLATFORM_EMAIL}. Run Test Connection to confirm.`);
        void loadAll();
      } else if (data.type === 'SWAS_AI_MAIL_GMAIL_ERROR') {
        if (pollRef.current) window.clearInterval(pollRef.current);
        popupRef.current = null;
        setBusy(null);
        showMsg('err', data.error || 'Gmail authorization failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [loadAll, showMsg]);

  const categories = useMemo(
    () => (overview ? Object.values(overview.config.categoryRules) : []),
    [overview]
  );

  const navItems: NamedIconNavItem<AiMailSection>[] = useMemo(() => {
    const awaitingCount = overview?.reports.queueCounts.awaiting_approval || 0;
    const failedCount = overview?.reports.queueCounts.failed || 0;
    return [
      { id: 'engines', label: 'AI Engines', icon: Cpu, color: 'purple' },
      { id: 'gmail', label: 'Gmail Connect', icon: Mail, color: 'cyan' },
      { id: 'categories', label: '16 Categories', icon: ShieldCheck, color: 'emerald', count: categories.length },
      { id: 'templates', label: 'Templates', icon: FileText, color: 'sky', count: templates.length },
      { id: 'composer', label: 'AI Composer', icon: Sparkles, color: 'violet' },
      { id: 'queue', label: 'Queue & Sched.', icon: CalendarClock, color: 'amber', count: awaitingCount + failedCount },
      { id: 'reports', label: 'Reports & Costs', icon: BarChart3, color: 'green' },
      { id: 'security', label: 'Security & Audit', icon: KeyRound, color: 'slate' },
    ];
  }, [overview, categories.length, templates.length]);

  const handleSaveGlobalConfig = async () => {
    setBusy('save_config');
    try {
      const res = await apiFetch<{
        autoChecked?: Partial<Record<AiEngineId, { status: string; message: string; latencyMs: number }>>;
      }>('/api/v1/ai-mail/config', {
        method: 'PATCH',
        body: JSON.stringify({
          engineMode,
          openaiModel,
          xaiModel,
          senderName,
          maxEmailsPerMinute: Number(maxEmailsPerMinute),
          maxRetries: Number(maxRetries),
          categoryRules: Object.keys(categoryEdits).length > 0 ? categoryEdits : undefined,
        }),
      });
      setCategoryEdits({});
      const checks = Object.entries(res.autoChecked || {});
      if (checks.length > 0) {
        const allOk = checks.every(([, c]) => c?.status === 'connected');
        const summary = checks.map(([eng, c]) => `${eng.toUpperCase()}: ${c?.message}`).join(' | ');
        showMsg(allOk ? 'ok' : 'warn', `Configuration saved. ${summary}`);
      } else {
        showMsg('ok', 'SWAS AI MAIL configuration saved.');
      }
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setBusy(null);
    }
  };

  const handleRefreshModels = async (engine: AiEngineId) => {
    setBusy(`models_${engine}`);
    try {
      const res = await apiFetch<{
        ok: boolean;
        configured: boolean;
        models: string[];
        message: string;
      }>(`/api/v1/ai-mail/providers/${engine}/models`);
      setAvailableModels((prev) => ({ ...prev, [engine]: res.models || [] }));
      showMsg(res.ok ? 'ok' : 'warn', res.message);
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : `Failed to load ${engine} models.`);
    } finally {
      setBusy(null);
    }
  };

  const handleTestProvider = async (engine: AiEngineId) => {
    setBusy(`test_${engine}`);
    try {
      const model = engine === 'openai' ? openaiModel : xaiModel;
      const res = await apiFetch<{
        result: { status: ConnectionStatus; message: string; availableModels?: string[] };
      }>(`/api/v1/ai-mail/providers/${engine}/test`, { method: 'POST', body: JSON.stringify({ model }) });
      if (Array.isArray(res.result.availableModels) && res.result.availableModels.length > 0) {
        setAvailableModels((prev) => ({ ...prev, [engine]: res.result.availableModels! }));
      }
      showMsg(res.result.status === 'connected' ? 'ok' : 'warn', res.result.message);
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : `Failed to test ${engine}.`);
    } finally {
      setBusy(null);
    }
  };

  const handleConnectGmail = async () => {
    setBusy('gmail_connect');
    try {
      const res = await apiFetch<{ url: string; redirectUri: string }>('/api/v1/ai-mail/gmail/auth-url');
      const popup = window.open(res.url, 'swas_ai_mail_gmail_oauth', 'width=600,height=720');
      if (!popup) {
        setBusy(null);
        showMsg('warn', 'Popup blocked by browser. Allow popups for this site and retry.');
        return;
      }
      popupRef.current = popup;
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(() => {
        if (popup.closed) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          popupRef.current = null;
          setBusy(null);
          void loadAll();
        }
      }, 600);
    } catch (err) {
      setBusy(null);
      showMsg('err', err instanceof Error ? err.message : 'Could not initiate Gmail OAuth.');
    }
  };

  const handleTestGmail = async () => {
    setBusy('gmail_test');
    try {
      const res = await apiFetch<{ gmail: { status: ConnectionStatus; lastError: string | null; connectedEmail: string | null } }>(
        '/api/v1/ai-mail/gmail/test',
        { method: 'POST' }
      );
      showMsg(
        res.gmail.status === 'connected' ? 'ok' : 'warn',
        res.gmail.lastError || `Verified Gmail send access for ${res.gmail.connectedEmail}.`
      );
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Gmail connection test failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnectGmail = async () => {
    setBusy('gmail_disconnect');
    try {
      await apiFetch('/api/v1/ai-mail/gmail/disconnect', { method: 'POST' });
      showMsg('ok', 'Organization Gmail disconnected and encrypted token removed.');
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Failed to disconnect Gmail.');
    } finally {
      setBusy(null);
    }
  };

  const handleGenerateDraft = async () => {
    if (!compRecipientEmail.trim() || compIntent.trim().length < 5) {
      showMsg('warn', 'Enter a valid recipient email and message intent (at least 5 characters).');
      return;
    }
    setBusy('generate');
    setGeneratedDrafts([]);
    try {
      const res = await apiFetch<{ drafts: DraftResult[] }>('/api/v1/ai-mail/compose/generate', {
        method: 'POST',
        body: JSON.stringify({
          engine: compEngine,
          compareBoth: compCompareBoth,
          recipientEmail: compRecipientEmail.trim(),
          recipientName: compRecipientName.trim(),
          subjectHint: compSubjectHint.trim(),
          intent: compIntent.trim(),
          tone: compTone,
          category: compCategory,
          ctaLabelHint: compCtaLabel.trim(),
          ctaUrl: compCtaUrl.trim(),
        }),
      });
      setGeneratedDrafts(res.drafts || []);
      const firstOk = (res.drafts || []).find((d) => d.ok && d.draft);
      if (firstOk?.draft) {
        setFinalSubject(firstOk.draft.subject);
        setFinalGreeting(firstOk.draft.greeting);
        setFinalBodyText(firstOk.draft.bodyText);
        setFinalCtaLabel(firstOk.draft.ctaLabel || '');
        setFinalSecurityNote(firstOk.draft.securityNote || '');
        setFinalProvider(firstOk.draft.provider);
        setFinalModel(firstOk.draft.model);
        showMsg('ok', 'AI draft generated. Review carefully before sending.');
      } else {
        showMsg('warn', 'No AI draft succeeded. Verify provider API keys in Security & Audit.');
      }
      void loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Draft generation failed.');
    } finally {
      setBusy(null);
    }
  };

  const executeComposerSubmit = async (mode: 'draft' | 'send_now' | 'schedule') => {
    setBusy(`composer_${mode}`);
    try {
      await apiFetch('/api/v1/ai-mail/compose/send', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          recipientEmail: compRecipientEmail.trim(),
          recipientName: compRecipientName.trim(),
          subject: finalSubject.trim(),
          greeting: finalGreeting.trim(),
          bodyText: finalBodyText.trim(),
          ctaLabel: finalCtaLabel.trim(),
          ctaUrl: compCtaUrl.trim(),
          securityNote: finalSecurityNote.trim(),
          category: compCategory,
          tone: compTone,
          aiProvider: finalProvider,
          aiModel: finalModel,
          scheduledFor: mode === 'schedule' ? scheduleAt : undefined,
          consentVerified: compCategory === 'marketing_news' ? consentVerified : undefined,
        }),
      });
      showMsg(
        'ok',
        mode === 'draft'
          ? 'Draft saved to queue.'
          : mode === 'schedule'
          ? 'Email scheduled.'
          : 'Email accepted by Gmail API.'
      );
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Email submission failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleQueueAction = async (queueId: string, action: 'approve' | 'retry' | 'cancel') => {
    setBusy(`queue_${queueId}_${action}`);
    try {
      await apiFetch(`/api/v1/ai-mail/queue/${queueId}/${action}`, { method: 'POST' });
      showMsg(
        'ok',
        action === 'approve'
          ? 'Email approved and accepted by Gmail API.'
          : action === 'retry'
          ? 'Retry dispatched.'
          : 'Queued email cancelled.'
      );
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : `Failed to ${action} email.`);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveTemplate = async () => {
    if (!tplName.trim() || !tplSubject.trim() || tplBodyText.trim().length < 5) {
      showMsg('warn', 'Provide template name, subject, and body text.');
      return;
    }
    setBusy('save_tpl');
    try {
      await apiFetch('/api/v1/ai-mail/templates', {
        method: 'POST',
        body: JSON.stringify({
          templateId: tplEditingId,
          name: tplName.trim(),
          category: tplCategory,
          tone: tplTone,
          subject: tplSubject.trim(),
          greeting: tplGreeting.trim(),
          bodyText: tplBodyText.trim(),
          ctaLabel: tplCtaLabel.trim(),
          ctaUrl: tplCtaUrl.trim(),
          securityNote: tplSecurityNote.trim(),
        }),
      });
      setTplEditingId(undefined);
      setTplName('');
      setTplSubject('');
      setTplBodyText('');
      setTplCtaLabel('');
      setTplSecurityNote('');
      showMsg('ok', 'Template saved.');
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Failed to save template.');
    } finally {
      setBusy(null);
    }
  };

  const handleArchiveTemplate = async (templateId: string) => {
    setBusy(`arch_${templateId}`);
    try {
      await apiFetch(`/api/v1/ai-mail/templates/${templateId}/delete`, { method: 'POST' });
      showMsg('ok', 'Template archived.');
      await loadAll();
    } catch (err) {
      showMsg('err', err instanceof Error ? err.message : 'Failed to archive template.');
    } finally {
      setBusy(null);
    }
  };

  const filteredQueue = useMemo(() => {
    if (queueFilter === 'all') return queueItems;
    return queueItems.filter((q) => q.status === queueFilter);
  }, [queueItems, queueFilter]);

  const composerCategoryLabel = overview?.config.categoryRules[compCategory]?.label || 'SWAS TASKS Official Notice';
  const composerPreviewSrcDoc = useMemo(
    () =>
      buildSafePreviewHtml({
        subject: finalSubject,
        greeting: finalGreeting,
        bodyText: finalBodyText,
        ctaLabel: finalCtaLabel,
        ctaUrl: compCtaUrl,
        categoryLabel: composerCategoryLabel,
        securityNote: finalSecurityNote,
      }),
    [finalSubject, finalGreeting, finalBodyText, finalCtaLabel, compCtaUrl, composerCategoryLabel, finalSecurityNote]
  );

  const templatePreviewSrcDoc = useMemo(
    () =>
      buildSafePreviewHtml({
        subject: tplSubject || 'Template Subject Preview',
        greeting: tplGreeting,
        bodyText: tplBodyText || 'Your template body preview will appear here.',
        ctaLabel: tplCtaLabel,
        ctaUrl: tplCtaUrl,
        categoryLabel: overview?.config.categoryRules[tplCategory]?.label || tplCategory,
        securityNote: tplSecurityNote,
      }),
    [tplSubject, tplGreeting, tplBodyText, tplCtaLabel, tplCtaUrl, tplCategory, tplSecurityNote, overview]
  );

  const runtimeCallbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/v1/ai-mail/gmail/callback`
      : 'https://swastasks-hub.vercel.app/api/v1/ai-mail/gmail/callback';

  return (
    <div className="space-y-5">
      {/* Header Control Deck with Global Coloured Named Icon Navigation */}
      <NamedIconNav
        items={navItems}
        activeId={section}
        onNavigate={setSection}
        title="SWAS AI MAIL — Dual-Engine Control Centre"
        subtitle={`ChatGPT (OpenAI) + Grok (xAI) · Official Sender: ${OFFICIAL_PLATFORM_EMAIL}`}
        headerRight={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      />

      {feedback ? (
        <div
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : feedback.type === 'warn'
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Dismiss message" className="cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {loading && !overview ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading SWAS AI MAIL configuration…
        </div>
      ) : null}

      {/* 1. AI ENGINES & SETTINGS */}
      {section === 'engines' && overview ? (
        <div className="space-y-5">
          {/* Global Operating Mode */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#172B46]">Global AI Engine Operating Mode</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Select which engine drafts organizational emails by default. Only the selected engine generates the final message.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleSaveGlobalConfig()}
                disabled={busy === 'save_config'}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#15966B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                {busy === 'save_config' ? 'Saving…' : 'Save Configuration'}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                {
                  id: 'openai' as const,
                  title: 'ChatGPT Mode (OpenAI)',
                  desc: 'Strictly uses your OpenAI Responses API model for all 16 email categories.',
                  icon: Bot,
                  accent: 'border-emerald-300 bg-emerald-50/70',
                },
                {
                  id: 'grok' as const,
                  title: 'Grok Mode (xAI)',
                  desc: 'Strictly uses your xAI Grok API model for all 16 email categories.',
                  icon: Sparkles,
                  accent: 'border-purple-300 bg-purple-50/70',
                },
                {
                  id: 'manual' as const,
                  title: 'Manual Per-Category',
                  desc: 'Honors the saved ChatGPT or Grok assignment individually for each of the 16 categories.',
                  icon: ShieldCheck,
                  accent: 'border-sky-300 bg-sky-50/70',
                },
              ].map((opt) => {
                const Icon = opt.icon;
                const active = engineMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setEngineMode(opt.id)}
                    className={`flex flex-col items-start rounded-xl border p-4 text-left transition cursor-pointer ${
                      active ? `${opt.accent} ring-2 ring-[#102B50]/15` : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <Icon className="h-5 w-5 text-[#172B46]" />
                      {active ? (
                        <span className="rounded-full bg-[#102B50] px-2 py-0.5 text-[10px] font-semibold text-white">
                          Active
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-2.5 text-sm font-semibold text-[#172B46]">{opt.title}</p>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Independent Provider Cards */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* OpenAI Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-[#172B46]">ChatGPT Configuration (OpenAI Responses API)</h4>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Endpoint: <code className="font-mono">api.openai.com/v1/responses</code> · Server env:{' '}
                    <code className="font-mono">OPENAI_API_KEY</code>
                  </p>
                </div>
                <StatusBadge
                  status={overview.config.providerHealth.openai.status}
                  errorCategory={overview.config.providerHealth.openai.errorCategory}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700">
                    OpenAI Model
                    <input
                      type="text"
                      list="openai-models-list"
                      value={openaiModel}
                      onChange={(e) => setOpenaiModel(e.target.value)}
                      placeholder="gpt-6.3-astra"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46] focus:border-[#1265C8] focus:outline-none"
                    />
                    <datalist id="openai-models-list">
                      {availableModels.openai.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  {availableModels.openai.length > 0 ? (
                    <select
                      aria-label="Select available OpenAI model"
                      value={availableModels.openai.includes(openaiModel) ? openaiModel : ''}
                      onChange={(e) => {
                        if (e.target.value) setOpenaiModel(e.target.value);
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-[#172B46]"
                    >
                      <option value="">Choose from {availableModels.openai.length} verified account models…</option>
                      {availableModels.openai.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600 space-y-0.5">
                  <p>
                    Key present:{' '}
                    <strong>{overview.envChecklist.OPENAI_API_KEY ? 'Yes (server-only)' : 'Missing'}</strong>
                  </p>
                  <p>
                    Latency:{' '}
                    <strong>
                      {overview.config.providerHealth.openai.latencyMs != null
                        ? `${overview.config.providerHealth.openai.latencyMs} ms`
                        : '—'}
                    </strong>
                  </p>
                  <p>
                    Model check:{' '}
                    <strong>
                      {overview.config.providerHealth.openai.modelAvailable === true
                        ? 'Available'
                        : overview.config.providerHealth.openai.modelAvailable === false &&
                          overview.config.providerHealth.openai.errorCategory === 'model_unavailable'
                        ? 'Unavailable on account'
                        : 'Not verified'}
                    </strong>
                  </p>
                </div>
              </div>
              {!overview.envChecklist.OPENAI_API_KEY ? (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {overview.providerDiagnostics?.openai?.vercelSetupHint ||
                    'Add OPENAI_API_KEY (and optionally OPENAI_MODEL=gpt-6.3-astra) in Vercel Project Settings → Environment Variables, then redeploy.'}
                </p>
              ) : null}
              {overview.config.providerHealth.openai.lastError ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {overview.config.providerHealth.openai.lastError}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleTestProvider('openai')}
                  disabled={busy === 'test_openai'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#102B50] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#173d70] disabled:opacity-60 cursor-pointer"
                >
                  <Bot className="h-3.5 w-3.5" />
                  {busy === 'test_openai' ? 'Testing OpenAI…' : 'Test OpenAI Connection'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefreshModels('openai')}
                  disabled={busy === 'models_openai'}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#172B46] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy === 'models_openai' ? 'animate-spin' : ''}`} />
                  Refresh Models
                </button>
              </div>
            </div>

            {/* Grok Card */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-[#172B46]">Grok Configuration (xAI API)</h4>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Endpoint: <code className="font-mono">api.x.ai/v1/chat/completions</code> · Server env:{' '}
                    <code className="font-mono">XAI_API_KEY</code>
                  </p>
                </div>
                <StatusBadge
                  status={overview.config.providerHealth.grok.status}
                  errorCategory={overview.config.providerHealth.grok.errorCategory}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700">
                    xAI Grok Model
                    <input
                      type="text"
                      list="grok-models-list"
                      value={xaiModel}
                      onChange={(e) => setXaiModel(e.target.value)}
                      placeholder="grok-3-mini"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46] focus:border-[#1265C8] focus:outline-none"
                    />
                    <datalist id="grok-models-list">
                      {availableModels.grok.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  {availableModels.grok.length > 0 ? (
                    <select
                      aria-label="Select available Grok model"
                      value={availableModels.grok.includes(xaiModel) ? xaiModel : ''}
                      onChange={(e) => {
                        if (e.target.value) setXaiModel(e.target.value);
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-[#172B46]"
                    >
                      <option value="">Choose from {availableModels.grok.length} verified account models…</option>
                      {availableModels.grok.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600 space-y-0.5">
                  <p>
                    Key present:{' '}
                    <strong>{overview.envChecklist.XAI_API_KEY ? 'Yes (server-only)' : 'Missing'}</strong>
                  </p>
                  <p>
                    Latency:{' '}
                    <strong>
                      {overview.config.providerHealth.grok.latencyMs != null
                        ? `${overview.config.providerHealth.grok.latencyMs} ms`
                        : '—'}
                    </strong>
                  </p>
                  <p>
                    Model check:{' '}
                    <strong>
                      {overview.config.providerHealth.grok.modelAvailable === true
                        ? 'Available'
                        : overview.config.providerHealth.grok.modelAvailable === false &&
                          overview.config.providerHealth.grok.errorCategory === 'model_unavailable'
                        ? 'Unavailable on account'
                        : 'Not verified'}
                    </strong>
                  </p>
                </div>
              </div>
              {!overview.envChecklist.XAI_API_KEY ? (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  {overview.providerDiagnostics?.grok?.vercelSetupHint ||
                    'Add XAI_API_KEY (and optionally XAI_MODEL) in Vercel Project Settings → Environment Variables, then redeploy.'}
                </p>
              ) : null}
              {overview.config.providerHealth.grok.lastError ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {overview.config.providerHealth.grok.lastError}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleTestProvider('grok')}
                  disabled={busy === 'test_grok'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#102B50] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#173d70] disabled:opacity-60 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busy === 'test_grok' ? 'Testing Grok…' : 'Test Grok Connection'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRefreshModels('grok')}
                  disabled={busy === 'models_grok'}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#172B46] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy === 'models_grok' ? 'animate-spin' : ''}`} />
                  Refresh Models
                </button>
              </div>
            </div>
          </div>

          {/* Sender & Rate Limit Settings */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h4 className="text-sm font-semibold text-[#172B46]">Email Settings & Throttling</h4>
            <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="text-xs font-medium text-slate-700">
                Sender Display Name
                <input
                  type="text"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Max Emails / Minute
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxEmailsPerMinute}
                  onChange={(e) => setMaxEmailsPerMinute(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Max Retries
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
            </div>
          </div>
        </div>
      ) : null}

      {/* 2. ORGANIZATION GMAIL CONNECTION */}
      {section === 'gmail' && overview ? (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#172B46]">Organization Gmail Connection</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Target mailbox: <strong className="font-mono text-[#172B46]">{OFFICIAL_PLATFORM_EMAIL}</strong> · Least-privilege scope:{' '}
                  <code className="font-mono">https://www.googleapis.com/auth/gmail.send</code>
                </p>
              </div>
              <StatusBadge status={overview.gmail.status} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Connected Account</p>
                <p className="mt-1 truncate font-mono text-xs font-semibold text-[#172B46]">
                  {overview.gmail.connectedEmail || 'Not connected'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Refresh Token Encryption</p>
                <p className="mt-1 text-xs font-semibold text-[#172B46]">
                  {overview.envChecklist.GMAIL_REFRESH_TOKEN_ENCRYPTION_KEY ? 'AES-256-GCM Ready' : 'Key Missing'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Last Verified Check</p>
                <p className="mt-1 text-xs font-semibold text-[#172B46]">
                  {overview.gmail.lastCheckedAt ? new Date(overview.gmail.lastCheckedAt).toLocaleString() : 'Never'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-medium text-slate-500">Last Accepted Send</p>
                <p className="mt-1 text-xs font-semibold text-[#172B46]">
                  {overview.gmail.lastSuccessfulSendAt ? new Date(overview.gmail.lastSuccessfulSendAt).toLocaleString() : 'None yet'}
                </p>
              </div>
            </div>

            {overview.gmail.lastError ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                {overview.gmail.lastError}
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void handleConnectGmail()}
                disabled={busy === 'gmail_connect'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#15966B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-60 cursor-pointer"
              >
                <Mail className="h-3.5 w-3.5" />
                {busy === 'gmail_connect' ? 'Waiting for Google…' : 'Connect Organization Gmail'}
              </button>
              <button
                type="button"
                onClick={() => void handleTestGmail()}
                disabled={busy === 'gmail_test'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#102B50] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173d70] disabled:opacity-60 cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {busy === 'gmail_test' ? 'Testing…' : 'Test Connection'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfirmState({
                    title: 'Disconnect Organization Gmail',
                    message:
                      'This removes the encrypted server-side refresh token and stops SWAS AI MAIL outbound sending until re-authorized.',
                    confirmLabel: 'Disconnect Gmail',
                    danger: true,
                    onConfirm: handleDisconnectGmail,
                  })
                }
                disabled={busy === 'gmail_disconnect' || !overview.gmail.connectedEmail}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
              >
                <XCircle className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600 space-y-1.5">
              <p className="font-semibold text-[#172B46]">Authorized Redirect URI (Google Cloud Console)</p>
              <p className="break-all rounded bg-white border border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-[#172B46]">
                {runtimeCallbackUrl}
              </p>
              <p>
                Refresh tokens are encrypted at rest with <code className="font-mono">GMAIL_REFRESH_TOKEN_ENCRYPTION_KEY</code> in server-only{' '}
                <code className="font-mono">ai_mail_secrets/gmail_oauth</code> (all browser reads/writes denied).
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* 3. ALL 16 EMAIL CATEGORIES */}
      {section === 'categories' && overview ? (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-semibold text-[#172B46]">16 Named-Icon Email Categories & Sending Rules</h3>
              <p className="text-xs text-slate-500">
                Per-category engine selections apply when Global Mode is <strong>Manual Per-Category</strong> (saved choices are preserved while in ChatGPT Mode or Grok Mode).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveGlobalConfig()}
              disabled={busy === 'save_config' || Object.keys(categoryEdits).length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#15966B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-50 cursor-pointer shrink-0"
            >
              <Save className="h-3.5 w-3.5" />
              Save Category Changes ({Object.keys(categoryEdits).length})
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {categories.map((cat) => {
              const Icon = CATEGORY_ICON_MAP[cat.iconKey] || Mail;
              const palette = NAV_COLOR_MAP[cat.color] || NAV_COLOR_MAP.sky;
              const draft = categoryEdits[cat.id] || {};
              const engineVal = (draft.engine || cat.engine) as AiCategoryEngine;
              const policyVal = (draft.approvalPolicy || cat.approvalPolicy) as AiApprovalPolicy;
              const toneVal = draft.defaultTone || cat.defaultTone;
              const tplVal = draft.templateId ?? cat.templateId;
              const recVal = draft.recipientRules ?? cat.recipientRules;

              const patchCat = (patch: Partial<CategoryRule>) => {
                setCategoryEdits((prev) => ({
                  ...prev,
                  [cat.id]: { ...(prev[cat.id] || {}), ...patch },
                }));
              };

              return (
                <div key={cat.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border bg-[#0B1B32] ${palette.tile}`}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4 className="text-sm font-semibold text-[#172B46]">{cat.label}</h4>
                        {cat.lockedToApproval ? (
                          <span className="rounded bg-red-50 border border-red-200 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                            Approval Locked
                          </span>
                        ) : null}
                        {cat.systemGeneratedPreferred ? (
                          <span className="rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                            System-Generated Preferred
                          </span>
                        ) : null}
                        {cat.consentRequired ? (
                          <span className="rounded bg-pink-50 border border-pink-200 px-1.5 py-0.5 text-[10px] font-semibold text-pink-700">
                            Consent Required
                          </span>
                        ) : null}
                        {cat.financialConfirmationRequired ? (
                          <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                            Verified Tx Only
                          </span>
                        ) : null}
                        {cat.scheduleSupported ? (
                          <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                            Schedulable
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">{cat.description}</p>
                      <p className="mt-1 text-[11px] font-medium text-[#102B50]">{cat.sendingRuleSummary}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <label className="text-[11px] font-medium text-slate-600">
                      AI Engine
                      <select
                        value={engineVal}
                        onChange={(e) => patchCat({ engine: e.target.value as AiCategoryEngine })}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#172B46]"
                      >
                        <option value="inherit">Inherit Global ({engineMode})</option>
                        <option value="openai">ChatGPT (OpenAI)</option>
                        <option value="grok">Grok (xAI)</option>
                      </select>
                    </label>
                    <label className="text-[11px] font-medium text-slate-600">
                      Automation Status
                      <select
                        value={policyVal}
                        onChange={(e) => patchCat({ approvalPolicy: e.target.value as AiApprovalPolicy })}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#172B46]"
                      >
                        {!cat.lockedToApproval ? <option value="auto_send">Automatic</option> : null}
                        <option value="require_approval">Require Approval</option>
                        {!cat.lockedToApproval ? <option value="draft_only">Draft Only</option> : null}
                        <option value="disabled">Disabled</option>
                      </select>
                    </label>
                    <label className="text-[11px] font-medium text-slate-600">
                      Default Tone
                      <select
                        value={toneVal}
                        onChange={(e) => patchCat({ defaultTone: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-[#172B46]"
                      >
                        {TONE_OPTIONS.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="text-[11px] font-medium text-slate-600">
                      Template ID
                      <input
                        type="text"
                        value={tplVal}
                        onChange={(e) => patchCat({ templateId: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-[11px] text-[#172B46]"
                      />
                    </label>
                    <label className="text-[11px] font-medium text-slate-600">
                      Recipient Rules
                      <input
                        type="text"
                        value={recVal}
                        onChange={(e) => patchCat({ recipientRules: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] text-[#172B46]"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-1 pt-1">
                    {cat.events.slice(0, 8).map((ev) => (
                      <span key={ev} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                        {ev}
                      </span>
                    ))}
                    {cat.events.length > 8 ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                        +{cat.events.length - 8} more
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 4. TEMPLATES */}
      {section === 'templates' && overview ? (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-base font-semibold text-[#172B46]">
              {tplEditingId ? `Edit Template (${tplEditingId})` : 'Create Branded AI Mail Template'}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-slate-700">
                Template Name
                <input
                  type="text"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                  placeholder="e.g., Task Approval Notice"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Category
                <select
                  value={tplCategory}
                  onChange={(e) => setTplCategory(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#172B46]"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-slate-700">
                Subject Line
                <input
                  type="text"
                  value={tplSubject}
                  onChange={(e) => setTplSubject(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Default Tone
                <select
                  value={tplTone}
                  onChange={(e) => setTplTone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#172B46]"
                >
                  {TONE_OPTIONS.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Greeting
              <input
                type="text"
                value={tplGreeting}
                onChange={(e) => setTplGreeting(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Body Text (populated only from verified backend fields)
              <textarea
                rows={5}
                value={tplBodyText}
                onChange={(e) => setTplBodyText(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                placeholder="Write reusable plain-text body paragraphs..."
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-slate-700">
                Button Label
                <input
                  type="text"
                  value={tplCtaLabel}
                  onChange={(e) => setTplCtaLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Button URL
                <input
                  type="url"
                  value={tplCtaUrl}
                  onChange={(e) => setTplCtaUrl(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Security Note
              <input
                type="text"
                value={tplSecurityNote}
                onChange={(e) => setTplSecurityNote(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleSaveTemplate()}
                disabled={busy === 'save_tpl'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#15966B] px-4 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                {busy === 'save_tpl' ? 'Saving…' : 'Save Template'}
              </button>
              {tplEditingId ? (
                <button
                  type="button"
                  onClick={() => {
                    setTplEditingId(undefined);
                    setTplName('');
                    setTplSubject('');
                    setTplBodyText('');
                  }}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel Edit
                </button>
              ) : null}
            </div>

            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Saved Templates ({templates.length})
              </h4>
              {templates.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">No custom AI Mail templates saved yet.</p>
              ) : (
                <div className="mt-2 space-y-2">
                  {templates.map((t) => (
                    <div key={t.templateId} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[#172B46]">{t.name}</p>
                        <p className="truncate text-[11px] text-slate-500">{t.category} · {t.subject}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setTplEditingId(t.templateId);
                            setTplName(t.name);
                            setTplCategory(t.category);
                            setTplTone(t.tone);
                            setTplSubject(t.subject);
                            setTplGreeting(t.greeting || 'Hello,');
                            setTplBodyText(t.bodyText);
                            setTplCtaLabel(t.ctaLabel || '');
                            setTplCtaUrl(t.ctaUrl || OFFICIAL_PLATFORM_URL);
                            setTplSecurityNote(t.securityNote || '');
                          }}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-[#172B46] cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleArchiveTemplate(t.templateId)}
                          className="rounded border border-red-200 bg-red-50 p-1 text-red-700 cursor-pointer"
                          aria-label="Archive template"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="flex items-center gap-2 text-base font-semibold text-[#172B46]">
              <Eye className="h-4 w-4 text-[#1265C8]" />
              Sandboxed Branded Email Preview
            </h3>
            <iframe
              title="Template Preview"
              sandbox=""
              srcDoc={templatePreviewSrcDoc}
              className="h-[520px] w-full rounded-lg border border-slate-200 bg-slate-100"
            />
          </div>
        </div>
      ) : null}

      {/* 5. DUAL-ENGINE AI COMPOSER */}
      {section === 'composer' && overview ? (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-base font-semibold text-[#172B46]">Dual-Engine AI Email Composer</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
              <label className="text-xs font-medium text-slate-700">
                Recipient Email
                <input
                  type="email"
                  value={compRecipientEmail}
                  onChange={(e) => setCompRecipientEmail(e.target.value)}
                  placeholder="recipient@example.com"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Recipient Name (Optional)
                <input
                  type="text"
                  value={compRecipientName}
                  onChange={(e) => setCompRecipientName(e.target.value)}
                  placeholder="Verified full name"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Category
                <select
                  value={compCategory}
                  onChange={(e) => setCompCategory(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#172B46]"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700">
                Tone
                <select
                  value={compTone}
                  onChange={(e) => setCompTone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#172B46]"
                >
                  {TONE_OPTIONS.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="text-xs font-medium text-slate-700">
                Primary AI Engine
                <select
                  value={compEngine}
                  onChange={(e) => setCompEngine(e.target.value as AiEngineId)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#172B46]"
                >
                  <option value="openai">ChatGPT ({openaiModel})</option>
                  <option value="grok">Grok ({xaiModel})</option>
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700">
                Subject Hint (Optional)
                <input
                  type="text"
                  value={compSubjectHint}
                  onChange={(e) => setCompSubjectHint(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
              <label className="text-xs font-medium text-slate-700">
                CTA URL
                <input
                  type="url"
                  value={compCtaUrl}
                  onChange={(e) => setCompCtaUrl(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </label>
            </div>

            <label className="block text-xs font-medium text-slate-700">
              Email Purpose / Verified Facts (AI will NEVER invent amounts, dates, or payment references)
              <textarea
                rows={3}
                value={compIntent}
                onChange={(e) => setCompIntent(e.target.value)}
                placeholder="Describe the organizational notice and include only verified backend facts..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={compCompareBoth}
                  onChange={(e) => setCompCompareBoth(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                Preview drafts from BOTH ChatGPT and Grok side-by-side (without sending)
              </label>
              <button
                type="button"
                onClick={() => void handleGenerateDraft()}
                disabled={busy === 'generate'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#102B50] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173d70] disabled:opacity-60 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {busy === 'generate' ? 'Generating Drafts…' : 'Generate AI Draft Preview'}
              </button>
            </div>
          </div>

          {generatedDrafts.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {generatedDrafts.map((d) => (
                <div key={d.engine} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-[#172B46]">
                      {d.engine === 'openai' ? 'ChatGPT Draft (OpenAI)' : 'Grok Draft (xAI)'}
                    </h4>
                    {d.ok && d.draft ? (
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600">
                        {d.draft.totalTokens} tok · ${d.draft.estimatedCostUsd.toFixed(5)}
                      </span>
                    ) : null}
                  </div>
                  {d.ok && d.draft ? (
                    <>
                      <p className="text-xs font-semibold text-[#172B46]">Subject: {d.draft.subject}</p>
                      <p className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                        {d.draft.greeting}
                        {'\n\n'}
                        {d.draft.bodyText}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setFinalSubject(d.draft!.subject);
                          setFinalGreeting(d.draft!.greeting);
                          setFinalBodyText(d.draft!.bodyText);
                          setFinalCtaLabel(d.draft!.ctaLabel || '');
                          setFinalSecurityNote(d.draft!.securityNote || '');
                          setFinalProvider(d.draft!.provider);
                          setFinalModel(d.draft!.model);
                          showMsg('ok', `Loaded ${d.engine === 'openai' ? 'ChatGPT' : 'Grok'} draft into final editor.`);
                        }}
                        className="rounded-lg bg-[#15966B] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#107855] cursor-pointer"
                      >
                        Use This Draft
                      </button>
                    </>
                  ) : (
                    <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                      {d.error || 'Provider unavailable.'}
                    </p>
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {/* Final Editable Draft + Sandboxed Preview */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-[#172B46]">Final Message Review</h4>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600">
                  Engine: {finalProvider}{finalModel ? ` (${finalModel})` : ''}
                </span>
              </div>
              <input
                type="text"
                value={finalSubject}
                onChange={(e) => setFinalSubject(e.target.value)}
                placeholder="Final subject line"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
              <input
                type="text"
                value={finalGreeting}
                onChange={(e) => setFinalGreeting(e.target.value)}
                placeholder="Greeting"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
              <textarea
                rows={7}
                value={finalBodyText}
                onChange={(e) => setFinalBodyText(e.target.value)}
                placeholder="Final plain-text body"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={finalCtaLabel}
                  onChange={(e) => setFinalCtaLabel(e.target.value)}
                  placeholder="Button label (optional)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
                <input
                  type="datetime-local"
                  value={scheduleAt}
                  onChange={(e) => setScheduleAt(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#172B46]"
                />
              </div>

              {compCategory === 'marketing_news' ? (
                <label className="flex items-start gap-2 rounded-lg border border-pink-200 bg-pink-50 p-3 text-xs text-pink-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={consentVerified}
                    onChange={(e) => setConsentVerified(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-pink-300"
                  />
                  <span>
                    I confirm this recipient explicitly opted in to SWAS TASKS marketing & news communications.
                  </span>
                </label>
              ) : null}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void executeComposerSubmit('draft')}
                  disabled={Boolean(busy) || !compRecipientEmail || !finalSubject || !finalBodyText}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#172B46] hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Draft
                </button>
                <button
                  type="button"
                  onClick={() => void executeComposerSubmit('schedule')}
                  disabled={Boolean(busy) || !compRecipientEmail || !finalSubject || !finalBodyText || !scheduleAt}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1265C8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0e4f9e] disabled:opacity-50 cursor-pointer"
                >
                  <Clock className="h-3.5 w-3.5" />
                  Schedule Email
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      title: 'Send Real Email Immediately',
                      message: `Send "${finalSubject}" to ${compRecipientEmail} via ${OFFICIAL_PLATFORM_EMAIL}?`,
                      confirmLabel: 'Confirm & Send Now',
                      onConfirm: () => executeComposerSubmit('send_now'),
                    })
                  }
                  disabled={Boolean(busy) || !compRecipientEmail || !finalSubject || !finalBodyText}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#15966B] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#107855] disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send Immediately
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <h4 className="flex items-center gap-2 text-sm font-semibold text-[#172B46]">
                <Eye className="h-4 w-4 text-[#1265C8]" />
                Sandboxed Responsive Preview
              </h4>
              <iframe
                title="Final Email Preview"
                sandbox=""
                srcDoc={composerPreviewSrcDoc}
                className="h-[440px] w-full rounded-lg border border-slate-200 bg-slate-100"
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* 6. QUEUE & SCHEDULED */}
      {section === 'queue' && overview ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {['all', 'awaiting_approval', 'scheduled', 'draft', 'ready_to_send', 'sent', 'failed', 'cancelled'].map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setQueueFilter(st)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    queueFilter === st
                      ? 'border-[#102B50] bg-[#102B50] text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {st.replace(/_/g, ' ')}
                </button>
              )
            )}
          </div>

          {filteredQueue.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">No emails in this queue view yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Recipient / Subject</th>
                    <th className="py-2 pr-3">Category / Engine</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Delivery</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredQueue.map((item) => (
                    <tr key={item.queueId}>
                      <td className="py-2.5 pr-3">
                        <p className="font-semibold text-[#172B46]">{item.subject}</p>
                        <p className="font-mono text-[11px] text-slate-500">{item.recipientEmail}</p>
                        {item.lastError ? <p className="mt-0.5 text-[11px] text-red-600">{item.lastError}</p> : null}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600">
                        <p>{item.category}</p>
                        <p className="font-mono text-[10px]">{item.aiProvider}{item.aiModel ? ` · ${item.aiModel}` : ''}</p>
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#172B46]">
                          {item.status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600">
                        {item.deliveryState === 'gmail_accepted' ? (
                          <span className="text-emerald-700 font-medium">Gmail Accepted</span>
                        ) : (
                          <span>{item.deliveryState || 'not_sent'}</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                        {item.status === 'awaiting_approval' ? (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                title: 'Approve & Send Queued Email',
                                message: `Approve and send "${item.subject}" to ${item.recipientEmail}?`,
                                confirmLabel: 'Approve & Send',
                                onConfirm: () => handleQueueAction(item.queueId, 'approve'),
                              })
                            }
                            className="rounded bg-[#15966B] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                          >
                            Approve & Send
                          </button>
                        ) : null}
                        {item.status === 'failed' ? (
                          <button
                            type="button"
                            onClick={() => void handleQueueAction(item.queueId, 'retry')}
                            className="rounded bg-[#1265C8] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                          >
                            Retry
                          </button>
                        ) : null}
                        {item.status !== 'sent' && item.status !== 'cancelled' ? (
                          <button
                            type="button"
                            onClick={() => void handleQueueAction(item.queueId, 'cancel')}
                            className="rounded border border-slate-300 px-2.5 py-1 text-[11px] font-medium text-slate-700 cursor-pointer"
                          >
                            Cancel
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* 7. DELIVERY REPORTS & API USAGE COSTS */}
      {section === 'reports' && overview ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: 'Gmail Accepted', val: overview.reports.queueCounts.sent || 0, cls: 'text-emerald-700' },
              { label: 'Failed Sends', val: overview.reports.queueCounts.failed || 0, cls: 'text-red-700' },
              { label: 'Awaiting Approval', val: overview.reports.queueCounts.awaiting_approval || 0, cls: 'text-amber-700' },
              { label: 'Est. AI Cost (USD)', val: `$${overview.reports.totalEstimatedCostUsd.toFixed(4)}`, cls: 'text-[#172B46]' },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-4">
                <p className="text-xs text-slate-500">{m.label}</p>
                <p className={`mt-1 text-2xl font-bold tabular-nums ${m.cls}`}>{m.val}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(['openai', 'grok'] as const).map((eng) => {
              const stat = overview.reports.usageByProvider[eng];
              return (
                <div key={eng} className="rounded-xl border border-slate-200 bg-white p-5">
                  <h4 className="text-sm font-semibold text-[#172B46]">
                    {eng === 'openai' ? 'ChatGPT (OpenAI) Usage' : 'Grok (xAI) Usage'}
                  </h4>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-slate-500">API Calls</p>
                      <p className="mt-1 text-lg font-bold text-[#172B46]">{stat.calls}</p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-slate-500">Tokens</p>
                      <p className="mt-1 text-lg font-bold text-[#172B46]">{stat.tokens.toLocaleString()}</p>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-slate-500">Est. Cost</p>
                      <p className="mt-1 text-lg font-bold text-[#172B46]">${stat.estimatedCostUsd.toFixed(4)}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <p className="mb-3 text-xs text-slate-500">
              Delivery note: SWAS AI MAIL records <strong>Gmail Accepted</strong> when the Gmail API returns a message ID. It does not falsely claim inbox delivery verification without bounce/DSN telemetry.
            </p>
            <h4 className="text-sm font-semibold text-[#172B46]">Real AI Usage Log ({usageItems.length})</h4>
            {usageItems.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">No AI generation usage logged yet.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Provider / Model</th>
                      <th className="py-2 pr-3">Category / Purpose</th>
                      <th className="py-2 pr-3">Tokens</th>
                      <th className="py-2 pr-3">Est. Cost</th>
                      <th className="py-2">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {usageItems.map((u) => (
                      <tr key={u.usageId}>
                        <td className="py-2 pr-3 font-mono">{u.provider} · {u.model}</td>
                        <td className="py-2 pr-3">{u.category} ({u.purpose})</td>
                        <td className="py-2 pr-3 tabular-nums">{u.totalTokens}</td>
                        <td className="py-2 pr-3 tabular-nums">${u.estimatedCostUsd.toFixed(5)}</td>
                        <td className="py-2 text-slate-500">{new Date(u.createdAt).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* 8. SECURITY, ENV CHECKLIST & AUDIT LOGS */}
      {section === 'security' && overview ? (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="flex items-center gap-2 text-base font-semibold text-[#172B46]">
              <ShieldAlert className="h-4 w-4 text-emerald-600" />
              Server Environment Variables Checklist (Booleans Only)
            </h3>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries(overview.envChecklist).map(([key, ok]) => (
                <div
                  key={key}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                    ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  <span className="truncate font-mono text-[11px]">{key}</span>
                  <span className="font-semibold shrink-0 ml-2">{ok ? 'Set' : 'Missing'}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h4 className="text-sm font-semibold text-[#172B46]">Financial & Operational Safety Rules</h4>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-600">
              <li>AI engines NEVER approve withdrawals, credit wallets, modify balances, or invent payment references.</li>
              <li>Financial confirmations (<code className="font-mono">wallet_credited</code>, <code className="font-mono">withdrawal_completed</code>, <code className="font-mono">payment_confirmation</code>) require verified backend confirmation (<code className="font-mono">confirmedFinancialEvent === true</code>).</li>
              <li>Disputes, Access & Security restrictions, and Marketing & News are locked to human Admin approval.</li>
              <li>All API keys, OAuth client secrets, and encrypted refresh tokens stay strictly server-side (<code className="font-mono">ai_mail_secrets</code> denies all browser reads/writes).</li>
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h4 className="text-sm font-semibold text-[#172B46]">Audit Logs ({auditItems.length})</h4>
            {auditItems.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">No SWAS AI MAIL audit events recorded yet.</p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2 pr-3">Actor</th>
                      <th className="py-2 pr-3">Result</th>
                      <th className="py-2 pr-3">Detail</th>
                      <th className="py-2">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditItems.map((a) => (
                      <tr key={a.auditId}>
                        <td className="py-2 pr-3 font-mono text-[11px] font-semibold text-[#172B46]">{a.action}</td>
                        <td className="py-2 pr-3 text-slate-600">{a.actorEmail}</td>
                        <td className="py-2 pr-3">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              a.result === 'success'
                                ? 'bg-emerald-50 text-emerald-700'
                                : a.result === 'blocked'
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {a.result}
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-slate-600">{a.detail}</td>
                        <td className="py-2 text-slate-500 whitespace-nowrap">{new Date(a.createdAt).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Accessible Confirmation Modal */}
      {confirmState ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className={`h-5 w-5 shrink-0 ${confirmState.danger ? 'text-red-600' : 'text-amber-600'}`} />
              <div>
                <h3 className="text-base font-semibold text-[#172B46]">{confirmState.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{confirmState.message}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const fn = confirmState.onConfirm;
                  setConfirmState(null);
                  void fn();
                }}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold text-white cursor-pointer ${
                  confirmState.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#15966B] hover:bg-[#107855]'
                }`}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
