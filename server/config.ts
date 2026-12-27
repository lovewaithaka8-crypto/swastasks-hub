import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  const candidates: Array<{ label: string; target: string | URL }> = [
    {
      label: path.resolve(process.cwd(), 'firebase-applet-config.json'),
      target: path.resolve(process.cwd(), 'firebase-applet-config.json'),
    },
    {
      label: 'import.meta.url(../firebase-applet-config.json)',
      target: new URL('../firebase-applet-config.json', import.meta.url),
    },
    {
      label: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'firebase-applet-config.json'),
      target: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'firebase-applet-config.json'),
    },
    {
      label: path.resolve(process.cwd(), 'api', '..', 'firebase-applet-config.json'),
      target: path.resolve(process.cwd(), 'api', '..', 'firebase-applet-config.json'),
    },
    {
      label: path.resolve(process.cwd(), 'dist', 'firebase-applet-config.json'),
      target: path.resolve(process.cwd(), 'dist', 'firebase-applet-config.json'),
    },
  ];

  const tried: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.label)) continue;
    seen.add(candidate.label);
    tried.push(candidate.label);
    try {
      if (fs.existsSync(candidate.target)) {
        const raw = fs.readFileSync(candidate.target, 'utf8');
        const parsed = JSON.parse(raw) as FirebaseAppletConfig;
        if (!parsed || typeof parsed.projectId !== 'string' || !parsed.projectId.trim()) {
          throw new Error(`Invalid firebase-applet-config.json (missing projectId) at ${candidate.label}`);
        }
        return parsed;
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Invalid firebase-applet-config.json')) {
        throw err;
      }
      // Try next candidate
    }
  }
  throw new Error(
    `Unable to load firebase-applet-config.json from server bundle. Tried paths: ${tried.join(', ')}`
  );
}

export const firebaseConfig: FirebaseAppletConfig = loadFirebaseAppletConfig();

const fallbackHmacSecret = crypto.randomBytes(32).toString('hex');
const fallbackInviteSecret = crypto.randomBytes(32).toString('hex');
const fallbackEncryptionSecret = crypto.randomBytes(32).toString('hex');

function stripOuterEnvQuotes(raw: string | undefined): string {
  const trimmed = String(raw || '').trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getPaystackSecretKey(): string {
  return stripOuterEnvQuotes(process.env.PAYSTACK_SECRET_KEY);
}

export function getPaystackPublicKey(): string {
  return stripOuterEnvQuotes(
    process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ||
      process.env.VITE_PAYSTACK_PUBLIC_KEY ||
      process.env.PAYSTACK_PUBLIC_KEY
  );
}

export function getPaystackWebhookSecret(): string {
  return stripOuterEnvQuotes(process.env.PAYSTACK_WEBHOOK_SECRET) || getPaystackSecretKey();
}

export function getPaystackCallbackUrl(): string {
  return stripOuterEnvQuotes(process.env.PAYSTACK_CALLBACK_URL);
}

export function getAppBaseUrlEnv(): string {
  return stripOuterEnvQuotes(process.env.APP_BASE_URL);
}

export const serverConfig = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  appBaseUrl: getAppBaseUrlEnv(),
  publicWebsiteUrl: process.env.PUBLIC_WEBSITE_URL || '',
  allowedOriginsRaw: process.env.ALLOWED_ORIGINS || '',
  apiKeyHmacSecret: process.env.API_KEY_HMAC_SECRET || fallbackHmacSecret,
  invitationSigningSecret: process.env.INVITATION_SIGNING_SECRET || fallbackInviteSecret,
  payoutEncryptionSecret:
    process.env.PAYOUT_ENCRYPTION_KEY ||
    process.env.API_KEY_HMAC_SECRET ||
    fallbackEncryptionSecret,
  payoutWebhookSecret: process.env.PAYOUT_WEBHOOK_SECRET || '',
  bootstrapSuperAdminEmail: (
    process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL || 'lovewaithaka8@gmail.com'
  ).toLowerCase(),
  bootstrapSuperAdminEmails: Array.from(
    new Set(
      [
        'lovewaithaka8@gmail.com',
        'brianwaithakamuiru@gmail.com',
        ...(process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL || '')
          .split(',')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean),
      ]
    )
  ),
  officialPlatformEmail: (() => {
    const raw = (process.env.OFFICIAL_PLATFORM_EMAIL || 'sswastasksorg@gmail.com')
      .trim()
      .toLowerCase();
    return raw === 'swastaskorg@gmail.com' ? 'sswastasksorg@gmail.com' : raw;
  })(),
  emailSenderName: (process.env.EMAIL_SENDER_NAME || 'SWAS TASKS | Automated Notifications').trim(),
  emailReplyTo: (() => {
    const raw = (
      process.env.EMAIL_REPLY_TO ||
      process.env.OFFICIAL_PLATFORM_EMAIL ||
      'sswastasksorg@gmail.com'
    )
      .trim()
      .toLowerCase();
    return raw === 'swastaskorg@gmail.com' ? 'sswastasksorg@gmail.com' : raw;
  })(),
  gmailSmtpUser: (() => {
    const raw = (process.env.GMAIL_SMTP_USER || '').trim().toLowerCase();
    if (!raw) return 'sswastasksorg@gmail.com';
    return raw === 'swastaskorg@gmail.com' ? 'sswastasksorg@gmail.com' : raw;
  })(),
  gmailAppPassword: process.env.GMAIL_APP_PASSWORD || '',
  gmailSmtpPort: Number(process.env.GMAIL_SMTP_PORT) === 465 ? 465 : 587,
  gmailClientId: (process.env.GOOGLE_CLIENT_ID || process.env.GMAIL_CLIENT_ID || '').trim(),
  gmailClientSecret: (process.env.GOOGLE_CLIENT_SECRET || process.env.GMAIL_CLIENT_SECRET || '').trim(),
  googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI || '').trim(),
  gmailRefreshToken: (process.env.GMAIL_REFRESH_TOKEN || '').trim(),
  gmailRefreshTokenEncryptionKey: (process.env.GMAIL_REFRESH_TOKEN_ENCRYPTION_KEY || '').trim(),
  openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
  openaiModel: (process.env.OPENAI_MODEL || 'gpt-6.3-astra').trim() || 'gpt-6.3-astra',
  xaiApiKey: (process.env.XAI_API_KEY || '').trim(),
  xaiModel: (process.env.XAI_MODEL || 'grok-3-mini').trim() || 'grok-3-mini',
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpUser: (process.env.SMTP_USER || '').trim(),
  smtpPass: process.env.SMTP_PASS || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  emailFrom: (process.env.EMAIL_FROM || '').trim(),
  emailWebhookSecret: (process.env.EMAIL_WEBHOOK_SECRET || '').trim(),
  emailMaxRetries: Math.min(10, Math.max(1, Number(process.env.EMAIL_MAX_RETRIES || 4))),
  emailBackoffBaseSeconds: Math.min(600, Math.max(15, Number(process.env.EMAIL_BACKOFF_BASE_SECONDS || 60))),
  emailQueueBatchSize: Math.min(100, Math.max(1, Number(process.env.EMAIL_QUEUE_BATCH_SIZE || 20))),
  maxEmailAttachmentBytes: 5 * 1024 * 1024,
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER || '',
  mpesaEnv: process.env.MPESA_ENV || 'sandbox',
  mpesaConsumerKey: process.env.MPESA_CONSUMER_KEY || '',
  mpesaConsumerSecret: process.env.MPESA_CONSUMER_SECRET || '',
  mpesaShortcode: process.env.MPESA_SHORTCODE || '',
  mpesaPasskey: process.env.MPESA_PASSKEY || '',
  mpesaCallbackUrl: process.env.MPESA_CALLBACK_URL || '',
  mpesaInitiatorName: process.env.MPESA_INITIATOR_NAME || '',
  mpesaSecurityCredential: process.env.MPESA_SECURITY_CREDENTIAL || '',
  mpesaB2CResultUrl: process.env.MPESA_B2C_RESULT_URL || '',
  mpesaB2CTimeoutUrl: process.env.MPESA_B2C_TIMEOUT_URL || '',
  airtelEnv: process.env.AIRTEL_ENV || 'sandbox',
  airtelClientId: process.env.AIRTEL_CLIENT_ID || '',
  airtelClientSecret: process.env.AIRTEL_CLIENT_SECRET || '',
  mtnMomoEnv: process.env.MTN_MOMO_ENV || 'sandbox',
  mtnMomoSubscriptionKey: process.env.MTN_MOMO_SUBSCRIPTION_KEY || '',
  mtnMomoApiUser: process.env.MTN_MOMO_API_USER || '',
  mtnMomoApiKey: process.env.MTN_MOMO_API_KEY || '',
  paystackSecretKey: getPaystackSecretKey(),
  paystackPublicKey: getPaystackPublicKey(),
  paystackWebhookSecret: stripOuterEnvQuotes(process.env.PAYSTACK_WEBHOOK_SECRET),
  paystackCallbackUrl: getPaystackCallbackUrl(),
  paystackActivationPageUrl: stripOuterEnvQuotes(process.env.PAYSTACK_ACTIVATION_PAGE_URL),
  mixxYasApiKey: process.env.MIXX_YAS_API_KEY || '',
  mixxYasMerchantId: process.env.MIXX_YAS_MERCHANT_ID || '',
  mixxYasBaseUrl: process.env.MIXX_YAS_BASE_URL || '',
  bankPayoutApiKey: process.env.BANK_PAYOUT_API_KEY || '',
  bankPayoutBaseUrl: process.env.BANK_PAYOUT_BASE_URL || '',
  githubRepo: (
    process.env.GITHUB_REPO ||
    (process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG
      ? `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}`
      : '')
  ).trim(),
  githubToken: (process.env.GITHUB_TOKEN || '').trim(),
  githubProductionBranch: (process.env.GITHUB_PRODUCTION_BRANCH || 'main').trim() || 'main',
  vercelToken: (process.env.VERCEL_TOKEN || '').trim(),
  vercelProjectId: (process.env.VERCEL_PROJECT_ID || process.env.VERCEL_PROJECT_NAME || '').trim(),
  vercelTeamId: (process.env.VERCEL_TEAM_ID || process.env.VERCEL_ORG_ID || '').trim(),
};

export interface GatewayCredentialCapabilities {
  gatewayId: string;
  configured: boolean;
  environment: 'sandbox' | 'production';
  missingEnvKeys: string[];
}

export function getGatewayEnvCapabilities(): Record<string, GatewayCredentialCapabilities> {
  const mpesaB2cMissing = [
    !serverConfig.mpesaConsumerKey ? 'MPESA_CONSUMER_KEY' : '',
    !serverConfig.mpesaConsumerSecret ? 'MPESA_CONSUMER_SECRET' : '',
    !serverConfig.mpesaShortcode ? 'MPESA_SHORTCODE' : '',
    !serverConfig.mpesaInitiatorName ? 'MPESA_INITIATOR_NAME' : '',
    !serverConfig.mpesaSecurityCredential ? 'MPESA_SECURITY_CREDENTIAL' : '',
  ].filter(Boolean);

  const airtelMissing = [
    !serverConfig.airtelClientId ? 'AIRTEL_CLIENT_ID' : '',
    !serverConfig.airtelClientSecret ? 'AIRTEL_CLIENT_SECRET' : '',
  ].filter(Boolean);

  const mtnMissing = [
    !serverConfig.mtnMomoSubscriptionKey ? 'MTN_MOMO_SUBSCRIPTION_KEY' : '',
    !serverConfig.mtnMomoApiUser ? 'MTN_MOMO_API_USER' : '',
    !serverConfig.mtnMomoApiKey ? 'MTN_MOMO_API_KEY' : '',
  ].filter(Boolean);

  const livePaystackSecret = getPaystackSecretKey();
  const paystackMissing = [!livePaystackSecret ? 'PAYSTACK_SECRET_KEY' : ''].filter(Boolean);

  const mixxMissing = [
    !serverConfig.mixxYasApiKey ? 'MIXX_YAS_API_KEY' : '',
    !serverConfig.mixxYasMerchantId ? 'MIXX_YAS_MERCHANT_ID' : '',
  ].filter(Boolean);

  const bankMissing = [
    !serverConfig.bankPayoutApiKey ? 'BANK_PAYOUT_API_KEY' : '',
    !serverConfig.bankPayoutBaseUrl ? 'BANK_PAYOUT_BASE_URL' : '',
  ].filter(Boolean);

  return {
    daraja_b2c: {
      gatewayId: 'daraja_b2c',
      configured: mpesaB2cMissing.length === 0,
      environment: serverConfig.mpesaEnv === 'production' ? 'production' : 'sandbox',
      missingEnvKeys: mpesaB2cMissing,
    },
    airtel_money: {
      gatewayId: 'airtel_money',
      configured: airtelMissing.length === 0,
      environment: serverConfig.airtelEnv === 'production' ? 'production' : 'sandbox',
      missingEnvKeys: airtelMissing,
    },
    mtn_momo: {
      gatewayId: 'mtn_momo',
      configured: mtnMissing.length === 0,
      environment: serverConfig.mtnMomoEnv === 'production' ? 'production' : 'sandbox',
      missingEnvKeys: mtnMissing,
    },
    paystack: {
      gatewayId: 'paystack',
      configured: paystackMissing.length === 0,
      environment: livePaystackSecret.startsWith('sk_live_') ? 'production' : 'sandbox',
      missingEnvKeys: paystackMissing,
    },
    mixx_by_yas: {
      gatewayId: 'mixx_by_yas',
      configured: mixxMissing.length === 0,
      environment: serverConfig.nodeEnv === 'production' && mixxMissing.length === 0 ? 'production' : 'sandbox',
      missingEnvKeys: mixxMissing,
    },
    bank_aggregator: {
      gatewayId: 'bank_aggregator',
      configured: bankMissing.length === 0,
      environment: serverConfig.nodeEnv === 'production' && bankMissing.length === 0 ? 'production' : 'sandbox',
      missingEnvKeys: bankMissing,
    },
    binance_payout: {
      gatewayId: 'binance_payout',
      configured: false,
      environment: 'sandbox',
      missingEnvKeys: ['LICENSED_CRYPTO_PAYOUT_COMPLIANCE_DISABLED'],
    },
  };
}

export function getPaymentGatewayStatus(): {
  mpesaConfigured: boolean;
  mpesaEnvironment: string;
  mpesaProvider: string;
  currency: string;
} {
  const mpesaConfigured = Boolean(
    serverConfig.mpesaConsumerKey &&
      serverConfig.mpesaConsumerSecret &&
      serverConfig.mpesaShortcode &&
      serverConfig.mpesaPasskey
  );
  return {
    mpesaConfigured,
    mpesaEnvironment: serverConfig.mpesaEnv,
    mpesaProvider: mpesaConfigured ? 'Safaricom M-Pesa Daraja API' : 'Not Configured',
    currency: 'KES',
  };
}

export function normalizeGmailAppPassword(raw: string): string {
  return String(raw || '').replace(/\s+/g, '');
}

export function isValidGoogleAppPasswordFormat(raw: string): boolean {
  return /^[a-zA-Z]{16}$/.test(normalizeGmailAppPassword(raw));
}

export function getMessagingStatus(): {
  emailConfigured: boolean;
  emailProvider: string;
  emailProviderType: 'gmail_oauth' | 'gmail_smtp' | 'smtp' | 'resend' | 'none';
  emailStatusLabel: string;
  officialEmail: string;
  senderDisplayName: string;
  replyToEmail: string;
  gmailOAuthClientConfigured: boolean;
  gmailAppPasswordConfigured: boolean;
  gmailAppPasswordFormatValid: boolean;
  gmailSmtpPort: number;
  smsConfigured: boolean;
  smsProvider: string;
} {
  const gmailUser = serverConfig.gmailSmtpUser || serverConfig.officialPlatformEmail;
  const gmailAppPasswordConfigured = Boolean(normalizeGmailAppPassword(serverConfig.gmailAppPassword));
  const gmailAppPasswordFormatValid = isValidGoogleAppPasswordFormat(serverConfig.gmailAppPassword);
  const gmailConfigured = Boolean(gmailUser && gmailAppPasswordConfigured);
  const gmailOAuthClientConfigured = Boolean(
    serverConfig.gmailClientId && serverConfig.gmailClientSecret
  );
  const gmailRefreshConfigured = Boolean(
    gmailOAuthClientConfigured && serverConfig.gmailRefreshToken
  );
  const smtpConfigured = Boolean(
    serverConfig.smtpHost && serverConfig.smtpUser && serverConfig.smtpPass
  );
  const resendConfigured = Boolean(serverConfig.resendApiKey);

  // Primary priority: Gmail OAuth 2.0 (official Gmail API) before any SMTP fallback
  const emailConfigured =
    gmailRefreshConfigured || (gmailConfigured && gmailAppPasswordFormatValid) || smtpConfigured || resendConfigured;
  const emailProviderType: 'gmail_oauth' | 'gmail_smtp' | 'smtp' | 'resend' | 'none' =
    gmailRefreshConfigured
      ? 'gmail_oauth'
      : gmailConfigured
      ? 'gmail_smtp'
      : smtpConfigured
      ? 'smtp'
      : resendConfigured
      ? 'resend'
      : 'none';

  const emailProvider =
    emailProviderType === 'gmail_oauth'
      ? `Gmail OAuth API (${serverConfig.officialPlatformEmail})`
      : emailProviderType === 'gmail_smtp'
      ? gmailAppPasswordFormatValid
        ? `Gmail SMTP Fallback (${gmailUser}:${serverConfig.gmailSmtpPort})`
        : `Gmail SMTP Invalid App Password (${gmailUser})`
      : emailProviderType === 'smtp'
      ? `Custom SMTP (${serverConfig.smtpHost})`
      : emailProviderType === 'resend'
      ? 'Resend HTTPS API'
      : 'EMAIL SERVICE NOT CONFIGURED';

  const smsConfigured = Boolean(
    serverConfig.twilioAccountSid &&
      serverConfig.twilioAuthToken &&
      serverConfig.twilioFromNumber
  );
  return {
    emailConfigured,
    emailProvider,
    emailProviderType,
    emailStatusLabel: emailConfigured
      ? 'Connected'
      : emailProviderType === 'gmail_smtp' && !gmailAppPasswordFormatValid
      ? 'AUTHORIZATION REQUIRED'
      : 'EMAIL SERVICE NOT CONFIGURED',
    officialEmail: serverConfig.officialPlatformEmail,
    senderDisplayName: serverConfig.emailSenderName,
    replyToEmail: serverConfig.emailReplyTo,
    gmailOAuthClientConfigured,
    gmailAppPasswordConfigured,
    gmailAppPasswordFormatValid,
    gmailSmtpPort: serverConfig.gmailSmtpPort,
    smsConfigured,
    smsProvider: smsConfigured ? 'Twilio SMS API' : 'Not Configured',
  };
}

export function getAllowedOrigins(): string[] {
  const origins = new Set<string>([
    'http://localhost:3000',
    'https://localhost:3000',
    'http://127.0.0.1:3000',
    'https://swastasks-hub.vercel.app',
    'https://www.swastasks-hub.vercel.app',
    'https://swas-tasks-org.vercel.app',
    'https://www.swas-tasks-org.vercel.app',
  ]);
  if (serverConfig.appUrl && serverConfig.appUrl !== 'MY_APP_URL') {
    try {
      origins.add(new URL(serverConfig.appUrl).origin);
    } catch {
      // ignore invalid placeholder
    }
  }
  if (serverConfig.appBaseUrl) {
    try {
      origins.add(new URL(serverConfig.appBaseUrl).origin);
    } catch {
      // ignore invalid URL
    }
  }
  if (serverConfig.publicWebsiteUrl) {
    try {
      origins.add(new URL(serverConfig.publicWebsiteUrl).origin);
    } catch {
      // ignore invalid URL
    }
  }
  if (serverConfig.allowedOriginsRaw) {
    for (const part of serverConfig.allowedOriginsRaw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) {
        origins.add(trimmed);
      }
    }
  }
  return Array.from(origins);
}
