import { serverConfig } from '../config.ts';

export type AiEngineId = 'openai' | 'grok';
export type AiEngineMode = 'openai' | 'grok' | 'manual';

export type ConnectionHealthStatus =
  | 'connected'
  | 'disconnected'
  | 'auth_required'
  | 'api_error'
  | 'quota_exceeded'
  | 'unavailable';

export type AiErrorCategory =
  | 'none'
  | 'missing_key'
  | 'auth_failed'
  | 'insufficient_credits'
  | 'rate_limited'
  | 'model_unavailable'
  | 'network_error'
  | 'api_error';

export type AiEmailTone =
  | 'Professional'
  | 'Formal'
  | 'Friendly'
  | 'Customer Support'
  | 'Financial Notification'
  | 'Official Organizational Announcement';

export interface AiGenerateEmailInput {
  model?: string;
  recipientEmail: string;
  recipientName?: string;
  subjectHint?: string;
  intent: string;
  tone: AiEmailTone;
  categoryLabel: string;
  verifiedFacts?: Record<string, string | number | boolean | null | undefined>;
  ctaLabelHint?: string;
  ctaUrl?: string;
}

export interface AiGeneratedEmailOutput {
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
  rawRequestId?: string;
}

export interface AiProviderTestResult {
  provider: AiEngineId;
  model: string;
  status: ConnectionHealthStatus;
  latencyMs: number;
  message: string;
  checkedAt: string;
  endpoint: string;
  errorCategory: AiErrorCategory;
  modelAvailable?: boolean;
  availableModels?: string[];
}

export interface AiProviderModelsResult {
  provider: AiEngineId;
  configured: boolean;
  ok: boolean;
  models: string[];
  defaultModel: string;
  endpoint: string;
  latencyMs: number;
  errorCategory: AiErrorCategory;
  message: string;
  checkedAt: string;
}

export interface AiProviderDiagnostic {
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

export interface AiEmailProvider {
  readonly id: AiEngineId;
  readonly label: string;
  readonly endpoint: string;
  readonly modelsEndpoint: string;
  isConfigured(): boolean;
  getDefaultModel(): string;
  listModels(): Promise<AiProviderModelsResult>;
  testConnection(modelOverride?: string): Promise<AiProviderTestResult>;
  generateEmail(input: AiGenerateEmailInput): Promise<AiGeneratedEmailOutput>;
}

const AI_EMAIL_TIMEOUT_MS = 25_000;
const OPENAI_DEFAULT_MODEL = 'gpt-6.3-astra';
const XAI_DEFAULT_MODEL = 'grok-3-mini';
const OPENAI_RESPONSES_ENDPOINT = 'https://api.openai.com/v1/responses';
const OPENAI_MODELS_ENDPOINT = 'https://api.openai.com/v1/models';
const XAI_CHAT_ENDPOINT = 'https://api.x.ai/v1/chat/completions';
const XAI_MODELS_ENDPOINT = 'https://api.x.ai/v1/models';

const EMAIL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    subject: { type: 'string', description: 'Concise, professional email subject line (max 120 chars).' },
    greeting: { type: 'string', description: 'Polite greeting using verified name if given, else neutral greeting.' },
    bodyText: { type: 'string', description: 'Plain-text email body paragraphs separated by blank lines. No HTML tags.' },
    ctaLabel: { type: 'string', description: 'Short action button label (2-5 words), or empty string if no action needed.' },
    securityNote: { type: 'string', description: 'Brief footer security disclaimer relevant to the message.' },
  },
  required: ['subject', 'greeting', 'bodyText', 'ctaLabel', 'securityNote'],
} as const;

const SYSTEM_SAFETY_RULES = [
  'You are SWAS AI MAIL, the official organizational email drafting assistant for SWAS TASKS (sswastasksorg@gmail.com).',
  'CRITICAL FINANCIAL & OPERATIONAL SAFETY RULES:',
  '1. Use ONLY the verified backend facts provided in the prompt. NEVER invent amounts, payment references, transaction IDs, dates, names, links, or account statuses.',
  '2. NEVER claim a withdrawal is approved, a wallet was credited, or a payout was completed unless explicitly marked confirmed in verifiedFacts.',
  '3. NEVER grant approvals, change balances, or instruct staff to bypass human verification.',
  '4. Write clear, trustworthy, concise business prose with zero HTML tags, zero markdown code fences, and zero emojis.',
  '5. Return strictly valid JSON matching the requested schema.',
].join('\n');

// Read env dynamically so runtime credential updates are detected immediately without source edits
function getOpenAiApiKey(): string {
  return (process.env.OPENAI_API_KEY || serverConfig.openaiApiKey || '').trim();
}

function getOpenAiConfiguredModel(): string {
  return (process.env.OPENAI_MODEL || serverConfig.openaiModel || OPENAI_DEFAULT_MODEL).trim() || OPENAI_DEFAULT_MODEL;
}

function getXaiApiKey(): string {
  return (process.env.XAI_API_KEY || serverConfig.xaiApiKey || '').trim();
}

function getXaiConfiguredModel(): string {
  return (process.env.XAI_MODEL || serverConfig.xaiModel || XAI_DEFAULT_MODEL).trim() || XAI_DEFAULT_MODEL;
}

// Conservative reference pricing per 1M tokens (USD) for transparent admin cost tracking
function estimateCostUsd(provider: AiEngineId, model: string, inputTokens: number, outputTokens: number): number {
  const m = model.toLowerCase();
  let inRate = 0.4;
  let outRate = 1.6;
  if (provider === 'openai') {
    if (m.includes('gpt-4.1-mini') || m.includes('4o-mini')) {
      inRate = 0.4;
      outRate = 1.6;
    } else if (m.includes('gpt-4.1-nano')) {
      inRate = 0.1;
      outRate = 0.4;
    } else if (m.includes('gpt-4.1') || m.includes('gpt-4o')) {
      inRate = 2.0;
      outRate = 8.0;
    } else {
      inRate = 1.25;
      outRate = 5.0;
    }
  } else {
    if (m.includes('mini')) {
      inRate = 0.3;
      outRate = 0.5;
    } else {
      inRate = 3.0;
      outRate = 15.0;
    }
  }
  const usd = (Math.max(0, inputTokens) / 1_000_000) * inRate + (Math.max(0, outputTokens) / 1_000_000) * outRate;
  return Number(usd.toFixed(6));
}

function classifyHttpFailure(
  status: number,
  bodyText: string
): { status: ConnectionHealthStatus; errorCategory: AiErrorCategory } {
  const lower = String(bodyText || '').toLowerCase();
  if (status === 401 || status === 403) {
    return { status: 'auth_required', errorCategory: 'auth_failed' };
  }
  if (
    status === 402 ||
    /insufficient_quota|billing|credit|balance|payment.?required|exceeded your current quota/i.test(lower)
  ) {
    return { status: 'quota_exceeded', errorCategory: 'insufficient_credits' };
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(lower)) {
    return { status: 'quota_exceeded', errorCategory: 'rate_limited' };
  }
  if (
    status === 404 ||
    /model_not_found|model.*not found|does not exist|invalid model|unknown model/i.test(lower)
  ) {
    return { status: 'api_error', errorCategory: 'model_unavailable' };
  }
  if (status === 502 || status === 503 || status === 504) {
    return { status: 'unavailable', errorCategory: 'api_error' };
  }
  return { status: 'api_error', errorCategory: 'api_error' };
}

function sanitizeProviderError(bodyText: string, fallback: string): string {
  const cleaned = String(bodyText || '')
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/xai-[a-zA-Z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  try {
    const parsed = JSON.parse(cleaned) as { error?: { message?: string } | string };
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error.slice(0, 260);
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      return parsed.error.message.slice(0, 260);
    }
  } catch {
    // Plain-text error body
  }
  return cleaned.trim().slice(0, 260) || fallback;
}

function filterOpenAiTextModels(ids: string[]): string[] {
  const excluded = /(audio|whisper|tts|embedding|dall-e|sora|moderation|realtime|transcribe|image|babbage|davinci)/i;
  const preferred = /^(gpt-|o1|o3|o4|o5|chatgpt-)/i;
  return Array.from(new Set(ids.filter((id) => preferred.test(id) && !excluded.test(id))))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 60);
}

function filterGrokTextModels(ids: string[]): string[] {
  const excluded = /(image|video|vision-only|imagine)/i;
  return Array.from(new Set(ids.filter((id) => /^grok/i.test(id) && !excluded.test(id))))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 40);
}

function buildUserPrompt(input: AiGenerateEmailInput): string {
  const factsLines: string[] = [];
  if (input.verifiedFacts && typeof input.verifiedFacts === 'object') {
    for (const [key, val] of Object.entries(input.verifiedFacts)) {
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        factsLines.push(`- ${key}: ${String(val).trim().slice(0, 300)}`);
      }
    }
  }
  return [
    `Category: ${input.categoryLabel}`,
    `Writing Tone: ${input.tone}`,
    `Recipient Email: ${input.recipientEmail}`,
    input.recipientName
      ? `Recipient Name (verified): ${input.recipientName}`
      : 'Recipient Name: (not supplied — use neutral polite greeting)',
    input.subjectHint ? `Suggested Subject: ${input.subjectHint}` : '',
    input.ctaLabelHint ? `Preferred Button Label: ${input.ctaLabelHint}` : '',
    input.ctaUrl ? `Verified Action URL: ${input.ctaUrl}` : '',
    `Admin / Event Intent: ${input.intent.trim()}`,
    factsLines.length > 0
      ? `Verified Backend Facts (ONLY use these exact values):\n${factsLines.join('\n')}`
      : 'Verified Backend Facts: None provided (do not invent numbers, references, or dates).',
  ]
    .filter(Boolean)
    .join('\n');
}

function parseStructuredOutput(
  rawText: string,
  fallbackSubject: string
): {
  subject: string;
  greeting: string;
  bodyText: string;
  ctaLabel: string;
  securityNote: string;
} {
  const trimmed = String(rawText || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(trimmed) as Partial<{
    subject: string;
    greeting: string;
    bodyText: string;
    ctaLabel: string;
    securityNote: string;
  }>;
  if (!parsed || typeof parsed.bodyText !== 'string' || !parsed.bodyText.trim()) {
    throw new Error('AI provider returned an empty or malformed email draft.');
  }
  return {
    subject: String(parsed.subject || fallbackSubject || 'SWAS TASKS Notification').trim().slice(0, 140),
    greeting: String(parsed.greeting || 'Hello,').trim().slice(0, 120),
    bodyText: String(parsed.bodyText).trim().slice(0, 8000),
    ctaLabel: String(parsed.ctaLabel || '').trim().slice(0, 60),
    securityNote: String(
      parsed.securityNote ||
        'This email was sent from the official SWAS TASKS organization address. Never share your password or verification codes.'
    )
      .trim()
      .slice(0, 320),
  };
}

function extractOpenAiResponseText(data: Record<string, unknown>): string {
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }
  const output = Array.isArray(data.output) ? data.output : [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    const content = Array.isArray((item as { content?: unknown[] }).content)
      ? (item as { content: unknown[] }).content
      : [];
    for (const part of content) {
      if (part && typeof part === 'object' && typeof (part as { text?: string }).text === 'string') {
        const text = (part as { text: string }).text.trim();
        if (text) return text;
      }
    }
  }
  return '';
}

export class OpenAiEmailProvider implements AiEmailProvider {
  readonly id: AiEngineId = 'openai';
  readonly label = 'ChatGPT (OpenAI Responses API)';
  readonly endpoint = OPENAI_RESPONSES_ENDPOINT;
  readonly modelsEndpoint = OPENAI_MODELS_ENDPOINT;

  isConfigured(): boolean {
    return Boolean(getOpenAiApiKey());
  }

  getDefaultModel(): string {
    return getOpenAiConfiguredModel();
  }

  async listModels(): Promise<AiProviderModelsResult> {
    const checkedAt = new Date().toISOString();
    const defaultModel = this.getDefaultModel();
    const apiKey = getOpenAiApiKey();
    if (!apiKey) {
      return {
        provider: 'openai',
        configured: false,
        ok: false,
        models: [],
        defaultModel,
        endpoint: OPENAI_MODELS_ENDPOINT,
        latencyMs: 0,
        errorCategory: 'missing_key',
        message: 'OPENAI_API_KEY is not configured in server environment variables.',
        checkedAt,
      };
    }

    const started = Date.now();
    try {
      const res = await fetch(OPENAI_MODELS_ENDPOINT, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const errBody = await res.text();
        const classified = classifyHttpFailure(res.status, errBody);
        return {
          provider: 'openai',
          configured: true,
          ok: false,
          models: [],
          defaultModel,
          endpoint: OPENAI_MODELS_ENDPOINT,
          latencyMs,
          errorCategory: classified.errorCategory,
          message: sanitizeProviderError(errBody, `OpenAI returned HTTP ${res.status}.`),
          checkedAt,
        };
      }
      const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const allIds = Array.isArray(body.data)
        ? body.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
        : [];
      const models = filterOpenAiTextModels(allIds);
      return {
        provider: 'openai',
        configured: true,
        ok: true,
        models,
        defaultModel,
        endpoint: OPENAI_MODELS_ENDPOINT,
        latencyMs,
        errorCategory: 'none',
        message: `Retrieved ${models.length} text-capable OpenAI models (${latencyMs}ms).`,
        checkedAt,
      };
    } catch (err) {
      return {
        provider: 'openai',
        configured: true,
        ok: false,
        models: [],
        defaultModel,
        endpoint: OPENAI_MODELS_ENDPOINT,
        latencyMs: Date.now() - started,
        errorCategory: 'network_error',
        message: sanitizeProviderError(
          err instanceof Error ? err.message : '',
          'Unable to reach OpenAI API.'
        ),
        checkedAt,
      };
    }
  }

  async testConnection(modelOverride?: string): Promise<AiProviderTestResult> {
    const model = (modelOverride || this.getDefaultModel()).trim();
    const checkedAt = new Date().toISOString();
    const apiKey = getOpenAiApiKey();
    if (!apiKey) {
      return {
        provider: 'openai',
        model,
        status: 'disconnected',
        latencyMs: 0,
        endpoint: OPENAI_RESPONSES_ENDPOINT,
        errorCategory: 'missing_key',
        modelAvailable: false,
        availableModels: [],
        message: 'OPENAI_API_KEY is not configured in server environment variables.',
        checkedAt,
      };
    }

    const started = Date.now();
    try {
      const res = await fetch(OPENAI_MODELS_ENDPOINT, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const errBody = await res.text();
        const classified = classifyHttpFailure(res.status, errBody);
        const detail = sanitizeProviderError(errBody, `OpenAI returned HTTP ${res.status}.`);
        return {
          provider: 'openai',
          model,
          status: classified.status,
          latencyMs,
          endpoint: OPENAI_RESPONSES_ENDPOINT,
          errorCategory: classified.errorCategory,
          modelAvailable: false,
          availableModels: [],
          message: `${labelForErrorCategory(classified.errorCategory)}: ${detail}`,
          checkedAt,
        };
      }

      const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const allIds = Array.isArray(body.data)
        ? body.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
        : [];
      const availableModels = filterOpenAiTextModels(allIds);
      const hasModel = allIds.includes(model);

      if (!hasModel) {
        const suggestions = availableModels.slice(0, 5).join(', ');
        return {
          provider: 'openai',
          model,
          status: 'api_error',
          latencyMs,
          endpoint: OPENAI_RESPONSES_ENDPOINT,
          errorCategory: 'model_unavailable',
          modelAvailable: false,
          availableModels,
          message: `OpenAI key authenticated (${latencyMs}ms), but model "${model}" is not available on this account.${
            suggestions ? ` Available examples: ${suggestions}.` : ''
          }`,
          checkedAt,
        };
      }

      return {
        provider: 'openai',
        model,
        status: 'connected',
        latencyMs,
        endpoint: OPENAI_RESPONSES_ENDPOINT,
        errorCategory: 'none',
        modelAvailable: true,
        availableModels,
        message: `OpenAI Responses API connected and verified model "${model}" (${latencyMs}ms).`,
        checkedAt,
      };
    } catch (err) {
      return {
        provider: 'openai',
        model,
        status: 'unavailable',
        latencyMs: Date.now() - started,
        endpoint: OPENAI_RESPONSES_ENDPOINT,
        errorCategory: 'network_error',
        modelAvailable: false,
        availableModels: [],
        message: sanitizeProviderError(
          err instanceof Error ? err.message : '',
          'Unable to reach OpenAI API.'
        ),
        checkedAt,
      };
    }
  }

  async generateEmail(input: AiGenerateEmailInput): Promise<AiGeneratedEmailOutput> {
    const apiKey = getOpenAiApiKey();
    if (!apiKey) {
      throw new Error('OpenAI API key (OPENAI_API_KEY) is not configured on the server.');
    }
    const model = (input.model || this.getDefaultModel()).trim();
    const started = Date.now();

    const res = await fetch(OPENAI_RESPONSES_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        instructions: SYSTEM_SAFETY_RULES,
        input: buildUserPrompt(input),
        text: {
          format: {
            type: 'json_schema',
            name: 'swas_email_draft',
            strict: true,
            schema: EMAIL_JSON_SCHEMA,
          },
        },
        max_output_tokens: 900,
      }),
      signal: AbortSignal.timeout(AI_EMAIL_TIMEOUT_MS),
    });

    const rawText = await res.text();
    if (!res.ok) {
      const classified = classifyHttpFailure(res.status, rawText);
      const err = new Error(
        `${labelForErrorCategory(classified.errorCategory)}: ${sanitizeProviderError(
          rawText,
          `OpenAI Responses API failed (${res.status}).`
        )}`
      );
      (err as Error & { connectionStatus?: ConnectionHealthStatus; errorCategory?: AiErrorCategory }).connectionStatus =
        classified.status;
      (err as Error & { connectionStatus?: ConnectionHealthStatus; errorCategory?: AiErrorCategory }).errorCategory =
        classified.errorCategory;
      throw err;
    }

    const data = JSON.parse(rawText) as Record<string, unknown>;
    const contentText = extractOpenAiResponseText(data);
    const structured = parseStructuredOutput(contentText, input.subjectHint || 'SWAS TASKS Notification');
    const usage = (data.usage && typeof data.usage === 'object' ? data.usage : {}) as Record<string, unknown>;
    const inputTokens = Math.max(0, Number(usage.input_tokens || 0));
    const outputTokens = Math.max(0, Number(usage.output_tokens || 0));
    const totalTokens = Math.max(0, Number(usage.total_tokens || inputTokens + outputTokens));

    return {
      provider: 'openai',
      model,
      ...structured,
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: estimateCostUsd('openai', model, inputTokens, outputTokens),
      latencyMs: Date.now() - started,
      rawRequestId: typeof data.id === 'string' ? data.id : undefined,
    };
  }
}

export class GrokEmailProvider implements AiEmailProvider {
  readonly id: AiEngineId = 'grok';
  readonly label = 'Grok (xAI API)';
  readonly endpoint = XAI_CHAT_ENDPOINT;
  readonly modelsEndpoint = XAI_MODELS_ENDPOINT;

  isConfigured(): boolean {
    return Boolean(getXaiApiKey());
  }

  getDefaultModel(): string {
    return getXaiConfiguredModel();
  }

  async listModels(): Promise<AiProviderModelsResult> {
    const checkedAt = new Date().toISOString();
    const defaultModel = this.getDefaultModel();
    const apiKey = getXaiApiKey();
    if (!apiKey) {
      return {
        provider: 'grok',
        configured: false,
        ok: false,
        models: [],
        defaultModel,
        endpoint: XAI_MODELS_ENDPOINT,
        latencyMs: 0,
        errorCategory: 'missing_key',
        message: 'XAI_API_KEY is not configured in server environment variables.',
        checkedAt,
      };
    }

    const started = Date.now();
    try {
      const res = await fetch(XAI_MODELS_ENDPOINT, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const errBody = await res.text();
        const classified = classifyHttpFailure(res.status, errBody);
        return {
          provider: 'grok',
          configured: true,
          ok: false,
          models: [],
          defaultModel,
          endpoint: XAI_MODELS_ENDPOINT,
          latencyMs,
          errorCategory: classified.errorCategory,
          message: sanitizeProviderError(errBody, `xAI API returned HTTP ${res.status}.`),
          checkedAt,
        };
      }
      const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const allIds = Array.isArray(body.data)
        ? body.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
        : [];
      const models = filterGrokTextModels(allIds);
      return {
        provider: 'grok',
        configured: true,
        ok: true,
        models,
        defaultModel,
        endpoint: XAI_MODELS_ENDPOINT,
        latencyMs,
        errorCategory: 'none',
        message: `Retrieved ${models.length} text-capable xAI Grok models (${latencyMs}ms).`,
        checkedAt,
      };
    } catch (err) {
      return {
        provider: 'grok',
        configured: true,
        ok: false,
        models: [],
        defaultModel,
        endpoint: XAI_MODELS_ENDPOINT,
        latencyMs: Date.now() - started,
        errorCategory: 'network_error',
        message: sanitizeProviderError(
          err instanceof Error ? err.message : '',
          'Unable to reach xAI Grok API.'
        ),
        checkedAt,
      };
    }
  }

  async testConnection(modelOverride?: string): Promise<AiProviderTestResult> {
    const model = (modelOverride || this.getDefaultModel()).trim();
    const checkedAt = new Date().toISOString();
    const apiKey = getXaiApiKey();
    if (!apiKey) {
      return {
        provider: 'grok',
        model,
        status: 'disconnected',
        latencyMs: 0,
        endpoint: XAI_CHAT_ENDPOINT,
        errorCategory: 'missing_key',
        modelAvailable: false,
        availableModels: [],
        message: 'XAI_API_KEY is not configured in server environment variables.',
        checkedAt,
      };
    }

    const started = Date.now();
    try {
      const res = await fetch(XAI_MODELS_ENDPOINT, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(12_000),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        const errBody = await res.text();
        const classified = classifyHttpFailure(res.status, errBody);
        const detail = sanitizeProviderError(errBody, `xAI API returned HTTP ${res.status}.`);
        return {
          provider: 'grok',
          model,
          status: classified.status,
          latencyMs,
          endpoint: XAI_CHAT_ENDPOINT,
          errorCategory: classified.errorCategory,
          modelAvailable: false,
          availableModels: [],
          message: `${labelForErrorCategory(classified.errorCategory)}: ${detail}`,
          checkedAt,
        };
      }

      const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const allIds = Array.isArray(body.data)
        ? body.data.map((m) => String(m?.id || '').trim()).filter(Boolean)
        : [];
      const availableModels = filterGrokTextModels(allIds);
      const hasModel = allIds.includes(model);

      if (!hasModel) {
        const suggestions = availableModels.slice(0, 5).join(', ');
        return {
          provider: 'grok',
          model,
          status: 'api_error',
          latencyMs,
          endpoint: XAI_CHAT_ENDPOINT,
          errorCategory: 'model_unavailable',
          modelAvailable: false,
          availableModels,
          message: `xAI key authenticated (${latencyMs}ms), but model "${model}" is not available on this account.${
            suggestions ? ` Available examples: ${suggestions}.` : ''
          }`,
          checkedAt,
        };
      }

      return {
        provider: 'grok',
        model,
        status: 'connected',
        latencyMs,
        endpoint: XAI_CHAT_ENDPOINT,
        errorCategory: 'none',
        modelAvailable: true,
        availableModels,
        message: `xAI Grok API connected and verified model "${model}" (${latencyMs}ms).`,
        checkedAt,
      };
    } catch (err) {
      return {
        provider: 'grok',
        model,
        status: 'unavailable',
        latencyMs: Date.now() - started,
        endpoint: XAI_CHAT_ENDPOINT,
        errorCategory: 'network_error',
        modelAvailable: false,
        availableModels: [],
        message: sanitizeProviderError(
          err instanceof Error ? err.message : '',
          'Unable to reach xAI Grok API.'
        ),
        checkedAt,
      };
    }
  }

  async generateEmail(input: AiGenerateEmailInput): Promise<AiGeneratedEmailOutput> {
    const apiKey = getXaiApiKey();
    if (!apiKey) {
      throw new Error('xAI API key (XAI_API_KEY) is not configured on the server.');
    }
    const model = (input.model || this.getDefaultModel()).trim();
    const started = Date.now();

    const res = await fetch(XAI_CHAT_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_SAFETY_RULES },
          { role: 'user', content: buildUserPrompt(input) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'swas_email_draft',
            strict: true,
            schema: EMAIL_JSON_SCHEMA,
          },
        },
        temperature: 0.3,
        max_tokens: 900,
      }),
      signal: AbortSignal.timeout(AI_EMAIL_TIMEOUT_MS),
    });

    const rawText = await res.text();
    if (!res.ok) {
      const classified = classifyHttpFailure(res.status, rawText);
      const err = new Error(
        `${labelForErrorCategory(classified.errorCategory)}: ${sanitizeProviderError(
          rawText,
          `xAI Grok API failed (${res.status}).`
        )}`
      );
      (err as Error & { connectionStatus?: ConnectionHealthStatus; errorCategory?: AiErrorCategory }).connectionStatus =
        classified.status;
      (err as Error & { connectionStatus?: ConnectionHealthStatus; errorCategory?: AiErrorCategory }).errorCategory =
        classified.errorCategory;
      throw err;
    }

    const data = JSON.parse(rawText) as Record<string, unknown>;
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const firstChoice =
      choices[0] && typeof choices[0] === 'object' ? (choices[0] as Record<string, unknown>) : {};
    const message =
      firstChoice.message && typeof firstChoice.message === 'object'
        ? (firstChoice.message as Record<string, unknown>)
        : {};
    const contentText = typeof message.content === 'string' ? message.content : '';
    const structured = parseStructuredOutput(contentText, input.subjectHint || 'SWAS TASKS Notification');

    const usage = (data.usage && typeof data.usage === 'object' ? data.usage : {}) as Record<string, unknown>;
    const inputTokens = Math.max(0, Number(usage.prompt_tokens || 0));
    const outputTokens = Math.max(0, Number(usage.completion_tokens || 0));
    const totalTokens = Math.max(0, Number(usage.total_tokens || inputTokens + outputTokens));

    return {
      provider: 'grok',
      model,
      ...structured,
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: estimateCostUsd('grok', model, inputTokens, outputTokens),
      latencyMs: Date.now() - started,
      rawRequestId: typeof data.id === 'string' ? data.id : undefined,
    };
  }
}

function labelForErrorCategory(category: AiErrorCategory): string {
  switch (category) {
    case 'missing_key':
      return 'Missing API Key';
    case 'auth_failed':
      return 'Authentication Failed';
    case 'insufficient_credits':
      return 'Insufficient Credits / Quota';
    case 'rate_limited':
      return 'Rate Limit Reached';
    case 'model_unavailable':
      return 'Model Unavailable';
    case 'network_error':
      return 'Network Error';
    case 'api_error':
      return 'API Error';
    default:
      return 'OK';
  }
}

const providers: Record<AiEngineId, AiEmailProvider> = {
  openai: new OpenAiEmailProvider(),
  grok: new GrokEmailProvider(),
};

export function getAiEmailProvider(engine: AiEngineId): AiEmailProvider {
  return providers[engine];
}

export function getAiEnvStatusSummary(): {
  openaiConfigured: boolean;
  openaiDefaultModel: string;
  xaiConfigured: boolean;
  xaiDefaultModel: string;
} {
  return {
    openaiConfigured: providers.openai.isConfigured(),
    openaiDefaultModel: providers.openai.getDefaultModel(),
    xaiConfigured: providers.grok.isConfigured(),
    xaiDefaultModel: providers.grok.getDefaultModel(),
  };
}

export function getAiProviderDiagnostics(): Record<AiEngineId, AiProviderDiagnostic> {
  const openaiConfigured = providers.openai.isConfigured();
  const xaiConfigured = providers.grok.isConfigured();
  return {
    openai: {
      provider: 'openai',
      label: providers.openai.label,
      envVar: 'OPENAI_API_KEY',
      modelEnvVar: 'OPENAI_MODEL',
      configured: openaiConfigured,
      endpoint: OPENAI_RESPONSES_ENDPOINT,
      modelsEndpoint: OPENAI_MODELS_ENDPOINT,
      defaultModel: providers.openai.getDefaultModel(),
      missingVars: openaiConfigured ? [] : ['OPENAI_API_KEY'],
      vercelSetupHint:
        'Add OPENAI_API_KEY (and optionally OPENAI_MODEL=gpt-6.3-astra) in Vercel Project Settings → Environment Variables, then redeploy.',
    },
    grok: {
      provider: 'grok',
      label: providers.grok.label,
      envVar: 'XAI_API_KEY',
      modelEnvVar: 'XAI_MODEL',
      configured: xaiConfigured,
      endpoint: XAI_CHAT_ENDPOINT,
      modelsEndpoint: XAI_MODELS_ENDPOINT,
      defaultModel: providers.grok.getDefaultModel(),
      missingVars: xaiConfigured ? [] : ['XAI_API_KEY'],
      vercelSetupHint:
        'Add XAI_API_KEY (and optionally XAI_MODEL) in Vercel Project Settings → Environment Variables, then redeploy.',
    },
  };
}
