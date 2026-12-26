import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { firestoreGetDoc, firestoreListCollection, firestorePatchFields, firestoreSetDoc } from '../firestoreRest.ts';
import { requireAdminAuth, requireSuperAdmin, type AuthenticatedRequest } from '../middleware/auth.ts';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import {
  getAiEmailProvider,
  getAiEnvStatusSummary,
  getAiProviderDiagnostics,
  type AiEmailTone,
  type AiEngineId,
} from '../services/aiMailProviders.ts';
import {
  OAUTH_NONCE_COOKIE_NAME,
  clearEncryptedGmailBlob,
  createGmailAuthUrl,
  exchangeGmailCodeAndPersist,
  inspectGmailStatusFast,
  isEncryptionKeyConfigured,
  isGoogleOAuthConfigured,
  parseCookieHeader,
  resolveAiMailRedirectUri,
  sendViaOrganizationGmail,
  testOrganizationGmailConnection,
  verifyAndConsumeGmailOAuthState,
} from '../services/aiMailGmail.ts';
import {
  LOCKED_SENSITIVE_CATEGORIES,
  appendAiMailAudit,
  buildAiEmailHtmlPreview,
  dispatchAiMailQueueItem,
  enforceApprovalPolicy,
  loadAiMailConfig,
  makeDeterministicQueueId,
  recordAiMailUsage,
  saveAiMailConfig,
  summarizeAiMailReports,
  type AiMailApprovalPolicy,
  type AiMailCategoryId,
  type AiMailQueueRecord,
  type AiMailQueueStatus,
} from '../services/aiMailService.ts';

export const aiMailRouter = express.Router();

const CATEGORY_ENUM = z.enum([
  'accounts_security',
  'clients_workers',
  'tasks_bids',
  'finance_withdrawals',
  'administration',
  'invitations',
  'disputes',
  'customer_support',
  'system_alerts',
  'marketing_news',
  'referrals',
  'compliance',
  'departments',
  'reminders',
  'access_security',
  'executive_reports',
]);

const TONE_ENUM = z.enum([
  'Professional',
  'Formal',
  'Friendly',
  'Customer Support',
  'Financial Notification',
  'Official Organizational Announcement',
]);

const APPROVAL_ENUM = z.enum(['auto_send', 'require_approval', 'draft_only', 'disabled']);

const updateConfigSchema = z.object({
  engineMode: z.enum(['openai', 'grok', 'manual']).optional(),
  openaiModel: z.string().trim().min(2).max(80).optional(),
  xaiModel: z.string().trim().min(2).max(80).optional(),
  senderName: z.string().trim().min(2).max(120).optional(),
  maxEmailsPerMinute: z.number().int().min(1).max(100).optional(),
  maxRetries: z.number().int().min(1).max(10).optional(),
  categoryRules: z
    .record(
      z.string(),
      z.object({
        engine: z.enum(['inherit', 'openai', 'grok']).optional(),
        approvalPolicy: APPROVAL_ENUM.optional(),
        defaultTone: TONE_ENUM.optional(),
        templateId: z.string().trim().min(1).max(80).optional(),
        recipientRules: z.string().trim().min(2).max(220).optional(),
      })
    )
    .optional(),
});

const generateDraftSchema = z.object({
  engine: z.enum(['openai', 'grok']),
  compareBoth: z.boolean().optional().default(false),
  recipientEmail: z.string().trim().email().max(254),
  recipientName: z.string().trim().max(120).optional().default(''),
  subjectHint: z.string().trim().max(140).optional().default(''),
  intent: z.string().trim().min(5).max(3000),
  tone: TONE_ENUM.default('Professional'),
  category: CATEGORY_ENUM.default('accounts_security'),
  ctaLabelHint: z.string().trim().max(60).optional().default(''),
  ctaUrl: z.string().trim().max(400).optional().default(''),
});

const composerSendSchema = z.object({
  mode: z.enum(['draft', 'send_now', 'schedule']),
  recipientEmail: z.string().trim().email().max(254),
  recipientName: z.string().trim().max(120).optional().default(''),
  subject: z.string().trim().min(2).max(160),
  greeting: z.string().trim().max(140).optional().default('Hello,'),
  bodyText: z.string().trim().min(5).max(10000),
  ctaLabel: z.string().trim().max(60).optional().default(''),
  ctaUrl: z.string().trim().max(400).optional().default(''),
  securityNote: z.string().trim().max(320).optional().default(''),
  category: CATEGORY_ENUM.default('departments'),
  tone: TONE_ENUM.default('Professional'),
  aiProvider: z.enum(['openai', 'grok', 'manual']).default('manual'),
  aiModel: z.string().trim().max(80).optional().default(''),
  scheduledFor: z.string().trim().max(64).optional().default(''),
  idempotencyKey: z.string().trim().max(120).optional(),
  consentVerified: z.boolean().optional(),
});

function escapePopupJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function renderOAuthCallbackHtml(payload: { type: string; ok: boolean; email?: string; error?: string }): string {
  const message = payload.ok
    ? `Organization Gmail (${payload.email || 'connected'}) authorized successfully. You can close this window.`
    : payload.error || 'Gmail authorization failed. You can close this window and retry.';
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>SWAS AI MAIL — Gmail Connection</title></head>
<body style="font-family:system-ui,sans-serif;background:#050A12;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
  <div>
    <h2 style="margin:0 0 8px;">${payload.ok ? 'Gmail Connected' : 'Connection Failed'}</h2>
    <p style="color:#94a3b8;max-width:420px;line-height:1.5;">${message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage(${escapePopupJson(payload)}, window.location.origin);
        setTimeout(function() { window.close(); }, 600);
      }
    } catch (e) {}
  </script>
</body>
</html>`;
}

// 1. Overview (config + env checklist booleans + Gmail status + metrics — ZERO secrets)
aiMailRouter.get(
  '/ai-mail/overview',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [config, gmailSnapshot, reports] = await Promise.all([
        loadAiMailConfig(req.admin!.idToken),
        inspectGmailStatusFast(),
        summarizeAiMailReports(req.admin!.idToken),
      ]);
      const env = getAiEnvStatusSummary();
      const diagnostics = getAiProviderDiagnostics();
      // Never report a stale "connected" status if the server env var is currently missing
      const normalizedOpenAiHealth = env.openaiConfigured
        ? config.providerHealth.openai
        : {
            ...config.providerHealth.openai,
            status: 'disconnected' as const,
            errorCategory: 'missing_key',
            modelAvailable: false,
            availableModels: [],
            latencyMs: null,
            lastError: 'OPENAI_API_KEY is not configured in server environment variables.',
          };
      const normalizedGrokHealth = env.xaiConfigured
        ? config.providerHealth.grok
        : {
            ...config.providerHealth.grok,
            status: 'disconnected' as const,
            errorCategory: 'missing_key',
            modelAvailable: false,
            availableModels: [],
            latencyMs: null,
            lastError: 'XAI_API_KEY is not configured in server environment variables.',
          };
      const normalizedConfig = {
        ...config,
        providerHealth: {
          ...config.providerHealth,
          openai: normalizedOpenAiHealth,
          grok: normalizedGrokHealth,
        },
      };
      const mergedGmail = {
        ...gmailSnapshot,
        lastSuccessfulSendAt: config.providerHealth.gmail.lastSuccessfulSendAt || null,
        lastCheckedAt: config.providerHealth.gmail.lastCheckedAt || null,
        status:
          config.providerHealth.gmail.lastCheckedAt && config.providerHealth.gmail.status === 'connected' && gmailSnapshot.connectedEmail
            ? 'connected'
            : gmailSnapshot.status,
      };
      res.json({
        config: normalizedConfig,
        envChecklist: {
          OPENAI_API_KEY: env.openaiConfigured,
          OPENAI_MODEL: Boolean(config.openaiModel),
          XAI_API_KEY: env.xaiConfigured,
          XAI_MODEL: Boolean(config.xaiModel),
          GOOGLE_CLIENT_ID: isGoogleOAuthConfigured(),
          GOOGLE_CLIENT_SECRET: isGoogleOAuthConfigured(),
          GOOGLE_REDIRECT_URI: Boolean(resolveAiMailRedirectUri()),
          GMAIL_REFRESH_TOKEN_ENCRYPTION_KEY: isEncryptionKeyConfigured(),
        },
        providerDiagnostics: diagnostics,
        gmail: mergedGmail,
        reports,
        lockedCategories: Array.from(LOCKED_SENSITIVE_CATEGORIES),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load SWAS AI MAIL overview.' });
    }
  }
);

// 2. Update Engine & Routing Config
aiMailRouter.patch(
  '/ai-mail/config',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = updateConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid AI Mail configuration payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const current = await loadAiMailConfig(req.admin!.idToken);
      const nextRules = { ...current.categoryRules };
      if (parsed.data.categoryRules) {
        for (const [catKey, patch] of Object.entries(parsed.data.categoryRules)) {
          const id = catKey as AiMailCategoryId;
          if (!nextRules[id]) continue;
          nextRules[id] = {
            ...nextRules[id],
            ...(patch.engine ? { engine: patch.engine } : {}),
            ...(patch.defaultTone ? { defaultTone: patch.defaultTone as AiEmailTone } : {}),
            ...(patch.templateId ? { templateId: patch.templateId } : {}),
            ...(patch.recipientRules ? { recipientRules: patch.recipientRules } : {}),
            ...(patch.approvalPolicy
              ? { approvalPolicy: enforceApprovalPolicy(id, patch.approvalPolicy as AiMailApprovalPolicy) }
              : {}),
          };
        }
      }
      const nextProviderHealth = { ...current.providerHealth };
      const autoChecked: Partial<Record<AiEngineId, { status: string; message: string; latencyMs: number }>> = {};
      const openaiModelChanged = Boolean(parsed.data.openaiModel && parsed.data.openaiModel !== current.openaiModel);
      const xaiModelChanged = Boolean(parsed.data.xaiModel && parsed.data.xaiModel !== current.xaiModel);

      const nextOpenAiModel = parsed.data.openaiModel || current.openaiModel;
      const nextXaiModel = parsed.data.xaiModel || current.xaiModel;

      // Automatically refresh connection & model availability when configuration changes
      if (openaiModelChanged) {
        const resOpenAi = await getAiEmailProvider('openai').testConnection(nextOpenAiModel);
        nextProviderHealth.openai = {
          status: resOpenAi.status,
          lastCheckedAt: resOpenAi.checkedAt,
          lastError: resOpenAi.status === 'connected' ? null : resOpenAi.message,
          latencyMs: resOpenAi.latencyMs,
          errorCategory: resOpenAi.errorCategory,
          modelAvailable: resOpenAi.modelAvailable,
          checkedModel: resOpenAi.model,
          availableModels: resOpenAi.availableModels || [],
        };
        autoChecked.openai = {
          status: resOpenAi.status,
          message: resOpenAi.message,
          latencyMs: resOpenAi.latencyMs,
        };
      }
      if (xaiModelChanged) {
        const resGrok = await getAiEmailProvider('grok').testConnection(nextXaiModel);
        nextProviderHealth.grok = {
          status: resGrok.status,
          lastCheckedAt: resGrok.checkedAt,
          lastError: resGrok.status === 'connected' ? null : resGrok.message,
          latencyMs: resGrok.latencyMs,
          errorCategory: resGrok.errorCategory,
          modelAvailable: resGrok.modelAvailable,
          checkedModel: resGrok.model,
          availableModels: resGrok.availableModels || [],
        };
        autoChecked.grok = {
          status: resGrok.status,
          message: resGrok.message,
          latencyMs: resGrok.latencyMs,
        };
      }

      const nextConfig = {
        ...current,
        ...(parsed.data.engineMode ? { engineMode: parsed.data.engineMode } : {}),
        ...(parsed.data.openaiModel ? { openaiModel: parsed.data.openaiModel } : {}),
        ...(parsed.data.xaiModel ? { xaiModel: parsed.data.xaiModel } : {}),
        ...(parsed.data.senderName ? { senderName: parsed.data.senderName } : {}),
        ...(parsed.data.maxEmailsPerMinute ? { maxEmailsPerMinute: parsed.data.maxEmailsPerMinute } : {}),
        ...(parsed.data.maxRetries ? { maxRetries: parsed.data.maxRetries } : {}),
        categoryRules: nextRules,
        providerHealth: nextProviderHealth,
        updatedAt: new Date().toISOString(),
        updatedByUid: req.admin!.uid,
        updatedByEmail: req.admin!.email,
      };
      await saveAiMailConfig(nextConfig, req.admin!.idToken);
      await appendAiMailAudit({
        action: 'AI_MAIL_CONFIG_UPDATED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: 'ai_mail_config/default',
        result: 'success',
        detail: `Engine mode set to "${nextConfig.engineMode}" (OpenAI: ${nextConfig.openaiModel}, Grok: ${nextConfig.xaiModel}).`,
        metadata: { engineMode: nextConfig.engineMode, openaiModel: nextConfig.openaiModel, xaiModel: nextConfig.xaiModel },
        idToken: req.admin!.idToken,
      });
      res.json({ config: nextConfig, autoChecked });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save AI Mail config.' });
    }
  }
);

// 2b. List Live Available Models from OpenAI or xAI Grok (Super Admin only)
aiMailRouter.get(
  '/ai-mail/providers/:engine/models',
  requireAdminAuth,
  requireSuperAdmin,
  async (_req: AuthenticatedRequest, res: Response) => {
    const engineRaw = String(_req.params.engine || '');
    if (engineRaw !== 'openai' && engineRaw !== 'grok') {
      res.status(400).json({ error: 'Engine must be "openai" or "grok".' });
      return;
    }
    const engine = engineRaw as AiEngineId;
    try {
      const result = await getAiEmailProvider(engine).listModels();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to retrieve provider models.' });
    }
  }
);

// 3. Test OpenAI / Grok Connection
aiMailRouter.post(
  '/ai-mail/providers/:engine/test',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const engineRaw = String(req.params.engine || '');
    if (engineRaw !== 'openai' && engineRaw !== 'grok') {
      res.status(400).json({ error: 'Engine must be "openai" or "grok".' });
      return;
    }
    const engine = engineRaw as AiEngineId;
    try {
      const config = await loadAiMailConfig(req.admin!.idToken);
      const overrideModel =
        typeof req.body?.model === 'string' && req.body.model.trim()
          ? req.body.model.trim()
          : engine === 'openai'
          ? config.openaiModel
          : config.xaiModel;
      const result = await getAiEmailProvider(engine).testConnection(overrideModel);
      const nextConfig = {
        ...config,
        providerHealth: {
          ...config.providerHealth,
          [engine]: {
            status: result.status,
            lastCheckedAt: result.checkedAt,
            lastError: result.status === 'connected' ? null : result.message,
            latencyMs: result.latencyMs,
            errorCategory: result.errorCategory,
            modelAvailable: result.modelAvailable,
            checkedModel: result.model,
            availableModels: result.availableModels || [],
          },
        },
        updatedAt: result.checkedAt,
      };
      await saveAiMailConfig(nextConfig, req.admin!.idToken).catch(() => undefined);
      await appendAiMailAudit({
        action: `AI_MAIL_TEST_${engine.toUpperCase()}`,
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_providers/${engine}`,
        result: result.status === 'connected' ? 'success' : 'failed',
        detail: result.message,
        idToken: req.admin!.idToken,
      });
      res.json({ result, providerHealth: nextConfig.providerHealth[engine] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Provider connection test failed.' });
    }
  }
);

// 4. Organization Gmail OAuth 2.0 (least-privilege gmail.send)
aiMailRouter.get(
  '/ai-mail/gmail/auth-url',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { url, nonce, redirectUri } = createGmailAuthUrl({
        uid: req.admin!.uid,
        email: req.admin!.email,
      });
      res.setHeader(
        'Set-Cookie',
        `${OAUTH_NONCE_COOKIE_NAME}=${encodeURIComponent(nonce)}; HttpOnly; Secure; SameSite=None; Path=/api/v1/ai-mail/gmail/callback; Max-Age=600`
      );
      res.json({ url, redirectUri });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start Gmail OAuth.' });
    }
  }
);

const handleGmailCallback = async (req: Request, res: Response) => {
  res.setHeader(
    'Set-Cookie',
    `${OAUTH_NONCE_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Path=/api/v1/ai-mail/gmail/callback; Max-Age=0`
  );
  const errParam = typeof req.query.error === 'string' ? req.query.error : '';
  if (errParam) {
    res.status(400).type('html').send(
      renderOAuthCallbackHtml({ type: 'SWAS_AI_MAIL_GMAIL_ERROR', ok: false, error: `Google denied access: ${errParam}` })
    );
    return;
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code || !state) {
    res.status(400).type('html').send(
      renderOAuthCallbackHtml({ type: 'SWAS_AI_MAIL_GMAIL_ERROR', ok: false, error: 'Missing OAuth code or state parameter.' })
    );
    return;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const verified = verifyAndConsumeGmailOAuthState(state, cookies[OAUTH_NONCE_COOKIE_NAME]);
  if (!verified.ok) {
    res.status(400).type('html').send(
      renderOAuthCallbackHtml({ type: 'SWAS_AI_MAIL_GMAIL_ERROR', ok: false, error: verified.reason || 'Invalid OAuth state.' })
    );
    return;
  }
  try {
    const connected = await exchangeGmailCodeAndPersist(code);
    res.status(200).type('html').send(
      renderOAuthCallbackHtml({
        type: 'SWAS_AI_MAIL_GMAIL_CONNECTED',
        ok: true,
        email: connected.connectedEmail,
      })
    );
  } catch (err) {
    res.status(500).type('html').send(
      renderOAuthCallbackHtml({
        type: 'SWAS_AI_MAIL_GMAIL_ERROR',
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to finalize Gmail authorization.',
      })
    );
  }
};

aiMailRouter.get('/ai-mail/gmail/callback', handleGmailCallback);
aiMailRouter.get('/ai-mail/gmail/callback/', handleGmailCallback);

aiMailRouter.post(
  '/ai-mail/gmail/test',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const gmail = await testOrganizationGmailConnection();
      const config = await loadAiMailConfig(req.admin!.idToken);
      const nextConfig = {
        ...config,
        providerHealth: {
          ...config.providerHealth,
          gmail: {
            ...config.providerHealth.gmail,
            status: gmail.status,
            connectedEmail: gmail.connectedEmail,
            authorizedAt: gmail.authorizedAt,
            lastCheckedAt: gmail.lastCheckedAt,
            lastError: gmail.lastError,
            latencyMs: null,
          },
        },
        updatedAt: new Date().toISOString(),
      };
      await saveAiMailConfig(nextConfig, req.admin!.idToken).catch(() => undefined);
      await appendAiMailAudit({
        action: 'AI_MAIL_GMAIL_TEST',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: 'ai_mail_secrets/gmail_oauth',
        result: gmail.status === 'connected' ? 'success' : 'failed',
        detail: gmail.lastError || `Verified Gmail OAuth send access for ${gmail.connectedEmail}.`,
        idToken: req.admin!.idToken,
      });
      res.json({ gmail });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gmail connection check failed.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/gmail/disconnect',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await clearEncryptedGmailBlob();
      const config = await loadAiMailConfig(req.admin!.idToken);
      const now = new Date().toISOString();
      const nextConfig = {
        ...config,
        providerHealth: {
          ...config.providerHealth,
          gmail: {
            ...config.providerHealth.gmail,
            status: 'disconnected' as const,
            connectedEmail: null,
            authorizedAt: null,
            lastCheckedAt: now,
            lastError: 'Disconnected by Super Admin.',
          },
        },
        updatedAt: now,
      };
      await saveAiMailConfig(nextConfig, req.admin!.idToken).catch(() => undefined);
      await appendAiMailAudit({
        action: 'AI_MAIL_GMAIL_DISCONNECTED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: 'ai_mail_secrets/gmail_oauth',
        result: 'success',
        detail: 'Organization Gmail OAuth connection revoked and encrypted refresh token removed.',
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true, gmail: await inspectGmailStatusFast() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to disconnect Gmail.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/gmail/send-test',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = z.object({ toEmail: z.string().trim().email().max(254) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid recipient email address for the test send.' });
      return;
    }
    try {
      const sent = await sendViaOrganizationGmail({
        toEmail: parsed.data.toEmail,
        subject: 'SWAS TASKS — Gmail OAuth 2.0 Test Email',
        greeting: 'Hello,',
        bodyText: `This is a live verification email sent via the official Gmail API (OAuth 2.0) for SWAS TASKS.\n\nAccepted at: ${new Date().toISOString()}`,
        categoryLabel: 'System Verification',
        securityNote: 'No action is required. This confirms outbound Gmail OAuth 2.0 delivery is active.',
      });
      const config = await loadAiMailConfig(req.admin!.idToken);
      await saveAiMailConfig(
        {
          ...config,
          providerHealth: {
            ...config.providerHealth,
            gmail: {
              ...config.providerHealth.gmail,
              status: 'connected',
              connectedEmail: sent.fromEmail,
              lastCheckedAt: sent.acceptedAt,
              lastSuccessfulSendAt: sent.acceptedAt,
              lastError: null,
            },
          },
          updatedAt: sent.acceptedAt,
        },
        req.admin!.idToken
      ).catch(() => undefined);
      await appendAiMailAudit({
        action: 'AI_MAIL_GMAIL_TEST_SEND',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: parsed.data.toEmail,
        result: 'success',
        detail: `Live Gmail OAuth test accepted (Message ID: ${sent.gmailMessageId}).`,
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true, ...sent });
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 260) : 'Gmail OAuth test send failed.';
      await appendAiMailAudit({
        action: 'AI_MAIL_GMAIL_TEST_SEND',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: parsed.data.toEmail,
        result: 'failed',
        detail: msg,
        idToken: req.admin!.idToken,
      });
      res.status(502).json({ error: msg });
    }
  }
);

// 5. Dual-Engine AI Composer Draft Generation (supports side-by-side compare without sending)
aiMailRouter.post(
  '/ai-mail/compose/generate',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = generateDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid AI composer prompt.', details: parsed.error.flatten() });
      return;
    }
    try {
      const config = await loadAiMailConfig(req.admin!.idToken);
      const categoryRule = config.categoryRules[parsed.data.category as AiMailCategoryId];
      const safeCtaUrl =
        parsed.data.ctaUrl && /^https?:\/\//i.test(parsed.data.ctaUrl)
          ? parsed.data.ctaUrl
          : OFFICIAL_PLATFORM_URL;

      const enginesToRun: AiEngineId[] = parsed.data.compareBoth ? ['openai', 'grok'] : [parsed.data.engine];
      const drafts: Array<{
        engine: AiEngineId;
        ok: boolean;
        draft?: Record<string, unknown>;
        htmlPreview?: string;
        error?: string;
      }> = [];

      for (const eng of enginesToRun) {
        try {
          const out = await getAiEmailProvider(eng).generateEmail({
            model: eng === 'openai' ? config.openaiModel : config.xaiModel,
            recipientEmail: parsed.data.recipientEmail,
            recipientName: parsed.data.recipientName || undefined,
            subjectHint: parsed.data.subjectHint || undefined,
            intent: parsed.data.intent,
            tone: parsed.data.tone as AiEmailTone,
            categoryLabel: categoryRule?.label || parsed.data.category,
            ctaLabelHint: parsed.data.ctaLabelHint || undefined,
            ctaUrl: safeCtaUrl,
          });
          await recordAiMailUsage({
            output: out,
            purpose: parsed.data.compareBoth ? 'compare' : 'composer',
            category: parsed.data.category as AiMailCategoryId,
            actorUid: req.admin!.uid,
            actorEmail: req.admin!.email,
            idToken: req.admin!.idToken,
          });
          drafts.push({
            engine: eng,
            ok: true,
            draft: out as unknown as Record<string, unknown>,
            htmlPreview: buildAiEmailHtmlPreview({
              subject: out.subject,
              greeting: out.greeting,
              bodyText: out.bodyText,
              ctaLabel: out.ctaLabel,
              ctaUrl: safeCtaUrl,
              categoryLabel: categoryRule?.label || 'SWAS TASKS Official Notice',
              securityNote: out.securityNote,
            }),
          });
        } catch (err) {
          drafts.push({
            engine: eng,
            ok: false,
            error: err instanceof Error ? err.message.slice(0, 260) : `${eng} generation failed.`,
          });
        }
      }

      res.json({ drafts });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate AI draft.' });
    }
  }
);

// 6. Save Draft / Schedule / Send Immediately via Queue
aiMailRouter.post(
  '/ai-mail/compose/send',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = composerSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email composer submission.', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    if (d.mode === 'schedule' && (!d.scheduledFor || Number.isNaN(new Date(d.scheduledFor).getTime()))) {
      res.status(400).json({ error: 'Provide a valid future date/time when scheduling an email.' });
      return;
    }
    if (d.category === 'marketing_news' && d.mode !== 'draft' && d.consentVerified !== true) {
      res.status(400).json({ error: 'Marketing emails require explicit confirmation that the recipient consented.' });
      return;
    }
    try {
      const queueId = makeDeterministicQueueId(d.idempotencyKey);
      if (d.idempotencyKey) {
        const existing = await firestoreGetDoc('ai_mail_queue', queueId, req.admin!.idToken).catch(() => null);
        if (existing) {
          res.status(409).json({ error: 'Duplicate email prevented (already queued).', item: existing });
          return;
        }
      }

      const now = new Date().toISOString();
      const safeCtaUrl = d.ctaUrl && /^https?:\/\//i.test(d.ctaUrl) ? d.ctaUrl : OFFICIAL_PLATFORM_URL;
      const initialStatus: AiMailQueueStatus =
        d.mode === 'draft' ? 'draft' : d.mode === 'schedule' ? 'scheduled' : 'ready_to_send';

      const record: AiMailQueueRecord = {
        queueId,
        ...(d.idempotencyKey ? { idempotencyKey: d.idempotencyKey } : {}),
        recipientEmail: d.recipientEmail.toLowerCase(),
        recipientName: d.recipientName || undefined,
        subject: d.subject,
        greeting: d.greeting || 'Hello,',
        bodyText: d.bodyText,
        ctaLabel: d.ctaLabel || undefined,
        ctaUrl: safeCtaUrl,
        securityNote: d.securityNote || undefined,
        category: d.category as AiMailCategoryId,
        triggerEvent: 'super_admin_composer',
        tone: d.tone as AiEmailTone,
        aiProvider: d.aiProvider,
        aiModel: d.aiModel || undefined,
        status: initialStatus,
        deliveryState: 'not_sent',
        scheduledFor: d.mode === 'schedule' ? new Date(d.scheduledFor).toISOString() : undefined,
        retryCount: 0,
        maxRetries: 4,
        requiresApproval: false,
        approvedByUid: req.admin!.uid,
        approvedByEmail: req.admin!.email,
        approvedAt: now,
        createdByUid: req.admin!.uid,
        createdByEmail: req.admin!.email,
        createdAt: now,
        updatedAt: now,
      };

      await firestoreSetDoc(
        'ai_mail_queue',
        queueId,
        record as unknown as Record<string, unknown>,
        req.admin!.idToken
      );

      if (d.mode === 'send_now') {
        const dispatch = await dispatchAiMailQueueItem({
          queueId,
          actor: { uid: req.admin!.uid, email: req.admin!.email },
          idToken: req.admin!.idToken,
        });
        if (!dispatch.ok) {
          res.status(502).json({
            error: dispatch.error || 'Email could not be accepted by Gmail API.',
            queueId,
            status: dispatch.status,
          });
          return;
        }
        res.json({ ok: true, queueId, status: dispatch.status, gmailMessageId: dispatch.gmailMessageId });
        return;
      }

      await appendAiMailAudit({
        action: d.mode === 'schedule' ? 'AI_MAIL_SCHEDULED' : 'AI_MAIL_DRAFT_SAVED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_mail_queue/${queueId}`,
        result: 'success',
        detail: `${d.mode === 'schedule' ? 'Scheduled' : 'Saved draft'} for ${d.recipientEmail}: "${d.subject}".`,
        idToken: req.admin!.idToken,
      });

      res.json({ ok: true, queueId, status: initialStatus });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to process email.' });
    }
  }
);

// 7. Queue, Usage, Audit Logs, Reports
aiMailRouter.get(
  '/ai-mail/queue',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('ai_mail_queue', req.admin!.idToken, 200).catch(() => []);
      items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load AI Mail queue.' });
    }
  }
);

aiMailRouter.get(
  '/ai-mail/usage',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [items, reports] = await Promise.all([
        firestoreListCollection('ai_mail_usage', req.admin!.idToken, 250).catch(() => []),
        summarizeAiMailReports(req.admin!.idToken),
      ]);
      items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ items, summary: reports });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load usage metrics.' });
    }
  }
);

aiMailRouter.get(
  '/ai-mail/audit-logs',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('ai_mail_audit_logs', req.admin!.idToken, 200).catch(() => []);
      items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load AI Mail audit logs.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/queue/:queueId/approve',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const queueId = String(req.params.queueId || '');
    try {
      const now = new Date().toISOString();
      await firestorePatchFields(
        'ai_mail_queue',
        queueId,
        {
          status: 'ready_to_send',
          approvedByUid: req.admin!.uid,
          approvedByEmail: req.admin!.email,
          approvedAt: now,
          updatedAt: now,
        },
        req.admin!.idToken
      );
      const result = await dispatchAiMailQueueItem({
        queueId,
        actor: { uid: req.admin!.uid, email: req.admin!.email },
        idToken: req.admin!.idToken,
      });
      await appendAiMailAudit({
        action: 'AI_MAIL_APPROVED_AND_SENT',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_mail_queue/${queueId}`,
        result: result.ok ? 'success' : 'failed',
        detail: result.ok
          ? `Approved and accepted by Gmail API (${result.gmailMessageId}).`
          : result.error || 'Send failed after approval.',
        idToken: req.admin!.idToken,
      });
      if (!result.ok) {
        res.status(502).json({ error: result.error || 'Gmail send failed.', status: result.status });
        return;
      }
      res.json({ ok: true, status: result.status, gmailMessageId: result.gmailMessageId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Approval send failed.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/queue/:queueId/retry',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const queueId = String(req.params.queueId || '');
    try {
      const item = await firestoreGetDoc('ai_mail_queue', queueId, req.admin!.idToken);
      if (!item) {
        res.status(404).json({ error: 'Queue item not found.' });
        return;
      }
      if (Number(item.retryCount || 0) >= Number(item.maxRetries || 4)) {
        res.status(409).json({ error: 'Maximum retry limit reached for this email.' });
        return;
      }
      const result = await dispatchAiMailQueueItem({
        queueId,
        actor: { uid: req.admin!.uid, email: req.admin!.email },
        idToken: req.admin!.idToken,
      });
      if (!result.ok) {
        res.status(502).json({ error: result.error || 'Retry failed.', status: result.status });
        return;
      }
      res.json({ ok: true, status: result.status, gmailMessageId: result.gmailMessageId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/queue/:queueId/cancel',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const queueId = String(req.params.queueId || '');
    try {
      await firestorePatchFields(
        'ai_mail_queue',
        queueId,
        { status: 'cancelled', updatedAt: new Date().toISOString() },
        req.admin!.idToken
      );
      await appendAiMailAudit({
        action: 'AI_MAIL_CANCELLED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_mail_queue/${queueId}`,
        result: 'success',
        detail: 'Queued email cancelled by Super Admin.',
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true, status: 'cancelled' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to cancel email.' });
    }
  }
);

// 8. AI Mail Templates CRUD (Super Admin only, zero fake data)
const templateSchema = z.object({
  templateId: z.string().trim().regex(/^[a-zA-Z0-9_-]{2,80}$/).optional(),
  name: z.string().trim().min(2).max(120),
  category: CATEGORY_ENUM,
  tone: TONE_ENUM.default('Professional'),
  subject: z.string().trim().min(2).max(160),
  greeting: z.string().trim().max(140).optional().default('Hello,'),
  bodyText: z.string().trim().min(5).max(10000),
  ctaLabel: z.string().trim().max(60).optional().default(''),
  ctaUrl: z.string().trim().max(400).optional().default(''),
  securityNote: z.string().trim().max(320).optional().default(''),
});

aiMailRouter.get(
  '/ai-mail/templates',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection('ai_mail_templates', req.admin!.idToken, 200).catch(() => []);
      items.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load AI Mail templates.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/templates',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = templateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid template payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const d = parsed.data;
      const now = new Date().toISOString();
      const templateId = d.templateId || `tpl_${d.category}_${Date.now()}`;
      const record = {
        templateId,
        name: d.name,
        category: d.category,
        tone: d.tone,
        subject: d.subject,
        greeting: d.greeting || 'Hello,',
        bodyText: d.bodyText,
        ctaLabel: d.ctaLabel || '',
        ctaUrl: d.ctaUrl && /^https?:\/\//i.test(d.ctaUrl) ? d.ctaUrl : OFFICIAL_PLATFORM_URL,
        securityNote: d.securityNote || '',
        updatedByUid: req.admin!.uid,
        updatedByEmail: req.admin!.email,
        createdAt: now,
        updatedAt: now,
      };
      await firestoreSetDoc('ai_mail_templates', templateId, record, req.admin!.idToken);
      await appendAiMailAudit({
        action: 'AI_MAIL_TEMPLATE_SAVED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_mail_templates/${templateId}`,
        result: 'success',
        detail: `Saved template "${d.name}" for category ${d.category}.`,
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true, template: record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save template.' });
    }
  }
);

aiMailRouter.post(
  '/ai-mail/templates/:templateId/delete',
  requireAdminAuth,
  requireSuperAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    const templateId = String(req.params.templateId || '');
    if (!/^[a-zA-Z0-9_-]{2,80}$/.test(templateId)) {
      res.status(400).json({ error: 'Invalid template ID.' });
      return;
    }
    try {
      // Mark deleted safely via soft-flag or clear fields if DELETE helper is absent
      await firestorePatchFields(
        'ai_mail_templates',
        templateId,
        { archived: true, archivedAt: new Date().toISOString(), archivedByEmail: req.admin!.email },
        req.admin!.idToken
      );
      await appendAiMailAudit({
        action: 'AI_MAIL_TEMPLATE_ARCHIVED',
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        target: `ai_mail_templates/${templateId}`,
        result: 'success',
        detail: `Archived template ${templateId}.`,
        idToken: req.admin!.idToken,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to archive template.' });
    }
  }
);
