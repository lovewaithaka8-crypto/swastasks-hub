import crypto from 'node:crypto';
import { getGatewayEnvCapabilities, serverConfig } from '../config.ts';

export type SupportedGatewayId =
  | 'daraja_b2c'
  | 'airtel_money'
  | 'mtn_momo'
  | 'paystack'
  | 'mixx_by_yas'
  | 'bank_aggregator'
  | 'binance_payout';

export interface EncryptedDestinationBlob {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface PlainDestinationPayload {
  identifier: string;
  accountHolderName: string;
  countryCode: string;
  institutionId: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  currency: string;
}

export interface GatewayCallTrace {
  gatewayId: string;
  environment: 'sandbox' | 'production';
  operation: 'connection_test' | 'verify_destination' | 'initiate_payout' | 'status_check' | 'webhook';
  httpMethod: string;
  endpoint: string;
  httpStatus?: number;
  success: boolean;
  providerReference?: string;
  errorCode?: string;
  errorMessage?: string;
  requestSummary: Record<string, unknown>;
  responseSummary: Record<string, unknown>;
}

export interface GatewayTestResult {
  success: boolean;
  message: string;
  trace: GatewayCallTrace;
}

export interface GatewayVerifyResult {
  supported: boolean;
  verified: boolean;
  accountName?: string;
  message: string;
  trace?: GatewayCallTrace;
}

export interface GatewayPayoutResult {
  accepted: boolean;
  settledImmediately?: boolean;
  providerReference: string;
  responseCode: string;
  message: string;
  trace: GatewayCallTrace;
}

export interface GatewayStatusCheckResult {
  status: 'processing' | 'paid' | 'failed' | 'unknown';
  providerReference: string;
  message: string;
  trace: GatewayCallTrace;
}

function deriveEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(serverConfig.payoutEncryptionSecret).digest();
}

export function encryptDestinationPayload(payload: PlainDestinationPayload): EncryptedDestinationBlob {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveEncryptionKey(), iv);
  const encoded = cipher.update(JSON.stringify(payload), 'utf8', 'base64') + cipher.final('base64');
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encoded,
  };
}

export function decryptDestinationPayload(blob: EncryptedDestinationBlob): PlainDestinationPayload | null {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveEncryptionKey(),
      Buffer.from(blob.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    const decrypted =
      decipher.update(blob.ciphertext, 'base64', 'utf8') + decipher.final('utf8');
    return JSON.parse(decrypted) as PlainDestinationPayload;
  } catch {
    return null;
  }
}

export function maskDestinationIdentifier(raw: string, category: string): { masked: string; lastFour: string } {
  const clean = raw.replace(/\s+/g, '').trim();
  const lastFour = clean.slice(-4) || clean;
  if (clean.length <= 4) {
    return { masked: `****${clean}`, lastFour };
  }
  if (category === 'mobile_money') {
    const prefix = clean.slice(0, Math.min(5, clean.length - 4));
    return { masked: `${prefix}***${lastFour}`, lastFour };
  }
  const prefix = clean.slice(0, 2);
  return { masked: `${prefix}${'*'.repeat(Math.max(4, clean.length - 6))}${lastFour}`, lastFour };
}

export function normalizeEastAfricaMsisdn(raw: string, countryCode: string): string {
  const digits = raw.replace(/[^\d]/g, '');
  const dialMap: Record<string, string> = {
    KE: '254',
    UG: '256',
    TZ: '255',
    RW: '250',
    NG: '234',
  };
  const dial = dialMap[countryCode] || '254';
  if (digits.startsWith(dial)) return digits;
  if (digits.startsWith('0') && digits.length >= 9) return `${dial}${digits.slice(1)}`;
  return digits;
}

export function computeDestinationFingerprint(countryCode: string, institutionId: string, identifier: string): string {
  const normalized = identifier.replace(/[\s+-]/g, '').toLowerCase();
  return crypto
    .createHmac('sha256', serverConfig.apiKeyHmacSecret)
    .update(`${countryCode}:${institutionId}:${normalized}`)
    .digest('hex');
}

export function verifyWebhookSignature(params: {
  provider: string;
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
}): { valid: boolean; reason: string } {
  const { provider, rawBody, headers } = params;
  if (provider === 'paystack') {
    const signingSecret = (
      serverConfig.paystackWebhookSecret ||
      serverConfig.paystackSecretKey ||
      ''
    ).trim();
    const sigHeader = String(headers['x-paystack-signature'] || '').trim().toLowerCase();
    if (!signingSecret) {
      return {
        valid: false,
        reason: 'Paystack signing secret (PAYSTACK_WEBHOOK_SECRET or PAYSTACK_SECRET_KEY) is not configured on server.',
      };
    }
    if (!sigHeader) {
      return { valid: false, reason: 'Missing x-paystack-signature header.' };
    }
    const expected = crypto
      .createHmac('sha512', signingSecret)
      .update(rawBody, 'utf8')
      .digest('hex')
      .toLowerCase();
    const valid =
      expected.length === sigHeader.length &&
      crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(sigHeader, 'utf8'));
    return { valid, reason: valid ? 'Paystack HMAC verified.' : 'Invalid Paystack signature.' };
  }

  const secret = serverConfig.payoutWebhookSecret;
  if (!secret) {
    return {
      valid: false,
      reason: 'PAYOUT_WEBHOOK_SECRET is not configured on server; unverified webhooks are rejected.',
    };
  }
  const providedHmac = String(headers['x-payout-signature'] || headers['x-webhook-signature'] || '');
  if (providedHmac) {
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const valid =
      expected.length === providedHmac.length &&
      crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(providedHmac));
    return { valid, reason: valid ? 'Webhook HMAC signature verified.' : 'Invalid webhook HMAC signature.' };
  }
  const bearerSecret = String(headers['x-webhook-secret'] || '');
  if (bearerSecret && bearerSecret.length === secret.length) {
    const valid = crypto.timingSafeEqual(Buffer.from(secret), Buffer.from(bearerSecret));
    return { valid, reason: valid ? 'Webhook shared secret verified.' : 'Invalid webhook secret.' };
  }
  return { valid: false, reason: 'Missing cryptographic webhook signature header.' };
}

export interface DefaultGatewaySpec {
  gatewayId: SupportedGatewayId;
  name: string;
  providerType: string;
  supportedCountries: string[];
  supportedCurrencies: string[];
  feePercent: number;
  fixedFeeKes: number;
  minAmountKes: number;
  maxAmountKes: number;
}

export const DEFAULT_GATEWAY_SPECS: DefaultGatewaySpec[] = [
  {
    gatewayId: 'daraja_b2c',
    name: 'Safaricom M-Pesa Daraja B2C',
    providerType: 'mobile_money_b2c',
    supportedCountries: ['KE', 'TZ'],
    supportedCurrencies: ['KES', 'TZS'],
    feePercent: 1.0,
    fixedFeeKes: 15,
    minAmountKes: 100,
    maxAmountKes: 250000,
  },
  {
    gatewayId: 'airtel_money',
    name: 'Airtel Africa Disbursements API',
    providerType: 'mobile_money_b2c',
    supportedCountries: ['KE', 'UG', 'TZ', 'RW'],
    supportedCurrencies: ['KES', 'UGX', 'TZS', 'RWF'],
    feePercent: 1.25,
    fixedFeeKes: 20,
    minAmountKes: 100,
    maxAmountKes: 250000,
  },
  {
    gatewayId: 'mtn_momo',
    name: 'MTN Mobile Money Disbursements API',
    providerType: 'mobile_money_b2c',
    supportedCountries: ['UG', 'RW'],
    supportedCurrencies: ['UGX', 'RWF'],
    feePercent: 1.5,
    fixedFeeKes: 25,
    minAmountKes: 200,
    maxAmountKes: 250000,
  },
  {
    gatewayId: 'paystack',
    name: 'Paystack Transfers API',
    providerType: 'bank_transfer_aggregator',
    supportedCountries: ['KE', 'NG'],
    supportedCurrencies: ['KES', 'NGN'],
    feePercent: 1.2,
    fixedFeeKes: 35,
    minAmountKes: 250,
    maxAmountKes: 1000000,
  },
  {
    gatewayId: 'mixx_by_yas',
    name: 'Mixx by Yas Disbursement API',
    providerType: 'mobile_money_b2c',
    supportedCountries: ['TZ'],
    supportedCurrencies: ['TZS'],
    feePercent: 1.5,
    fixedFeeKes: 25,
    minAmountKes: 200,
    maxAmountKes: 250000,
  },
  {
    gatewayId: 'bank_aggregator',
    name: 'Regional Bank Transfer Aggregator (PesaLink / EFT)',
    providerType: 'bank_transfer_aggregator',
    supportedCountries: ['KE', 'UG', 'TZ', 'RW'],
    supportedCurrencies: ['KES', 'UGX', 'TZS', 'RWF'],
    feePercent: 0.75,
    fixedFeeKes: 50,
    minAmountKes: 500,
    maxAmountKes: 1000000,
  },
  {
    gatewayId: 'binance_payout',
    name: 'Binance Institutional Payout (Compliance Locked)',
    providerType: 'crypto_guarded',
    supportedCountries: [],
    supportedCurrencies: [],
    feePercent: 1.5,
    fixedFeeKes: 100,
    minAmountKes: 5000,
    maxAmountKes: 500000,
  },
];

async function safeFetchJson(
  url: string,
  init: RequestInit,
  timeoutMs = 15000
): Promise<{ status: number; ok: boolean; data: Record<string, unknown>; rawText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const rawText = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      data = { raw: rawText.slice(0, 400) };
    }
    return { status: res.status, ok: res.ok, data, rawText };
  } finally {
    clearTimeout(timer);
  }
}

export async function testGatewayConnection(
  gatewayId: SupportedGatewayId,
  requestedEnv?: 'sandbox' | 'production'
): Promise<GatewayTestResult> {
  const caps = getGatewayEnvCapabilities()[gatewayId];
  const env = requestedEnv || caps?.environment || 'sandbox';

  if (gatewayId === 'binance_payout') {
    return {
      success: false,
      message: 'Not Connected: Crypto payouts require licensed institutional compliance integration.',
      trace: {
        gatewayId,
        environment: env,
        operation: 'connection_test',
        httpMethod: 'GET',
        endpoint: 'compliance-guard',
        success: false,
        errorCode: 'COMPLIANCE_LOCKED',
        errorMessage: 'Channel disabled pending licensing approval.',
        requestSummary: { gatewayId },
        responseSummary: { status: 'not_connected' },
      },
    };
  }

  if (!caps?.configured) {
    return {
      success: false,
      message: `Missing required server environment variables: ${(caps?.missingEnvKeys || []).join(', ')}`,
      trace: {
        gatewayId,
        environment: env,
        operation: 'connection_test',
        httpMethod: 'PREFLIGHT',
        endpoint: 'env-check',
        success: false,
        errorCode: 'MISSING_CREDENTIALS',
        errorMessage: `Missing ${(caps?.missingEnvKeys || []).join(', ')}`,
        requestSummary: { environment: env },
        responseSummary: { missingEnvKeys: caps?.missingEnvKeys || [] },
      },
    };
  }

  try {
    if (gatewayId === 'daraja_b2c') {
      const base =
        env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
      const endpoint = `${base}/oauth/v1/generate?grant_type=client_credentials`;
      const basic = Buffer.from(
        `${serverConfig.mpesaConsumerKey}:${serverConfig.mpesaConsumerSecret}`
      ).toString('base64');
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: { Authorization: `Basic ${basic}` },
      });
      const ok = res.ok && Boolean(res.data.access_token);
      return {
        success: ok,
        message: ok
          ? `Safaricom Daraja OAuth succeeded (${env}).`
          : `Safaricom Daraja OAuth rejected (${res.status}).`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: ok,
          errorCode: ok ? undefined : `HTTP_${res.status}`,
          errorMessage: ok ? undefined : String(res.data.errorMessage || res.rawText.slice(0, 200)),
          requestSummary: { environment: env, shortcode: serverConfig.mpesaShortcode },
          responseSummary: { tokenIssued: Boolean(res.data.access_token), expiresIn: res.data.expires_in },
        },
      };
    }

    if (gatewayId === 'airtel_money') {
      const base =
        env === 'production' ? 'https://openapi.airtel.africa' : 'https://openapiuat.airtel.africa';
      const endpoint = `${base}/auth/oauth2/token`;
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: serverConfig.airtelClientId,
          client_secret: serverConfig.airtelClientSecret,
          grant_type: 'client_credentials',
        }),
      });
      const ok = res.ok && Boolean(res.data.access_token);
      return {
        success: ok,
        message: ok
          ? `Airtel Africa OAuth2 handshake succeeded (${env}).`
          : `Airtel Africa OAuth2 failed (${res.status}).`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'POST',
          endpoint,
          httpStatus: res.status,
          success: ok,
          errorCode: ok ? undefined : `HTTP_${res.status}`,
          errorMessage: ok ? undefined : String(res.data.error_description || res.rawText.slice(0, 200)),
          requestSummary: { environment: env },
          responseSummary: { tokenIssued: Boolean(res.data.access_token) },
        },
      };
    }

    if (gatewayId === 'mtn_momo') {
      const base =
        env === 'production'
          ? 'https://proxy.momoapi.mtn.com'
          : 'https://sandbox.momodeveloper.mtn.com';
      const endpoint = `${base}/disbursement/token/`;
      const basic = Buffer.from(
        `${serverConfig.mtnMomoApiUser}:${serverConfig.mtnMomoApiKey}`
      ).toString('base64');
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Ocp-Apim-Subscription-Key': serverConfig.mtnMomoSubscriptionKey,
        },
      });
      const ok = res.ok && Boolean(res.data.access_token);
      return {
        success: ok,
        message: ok
          ? `MTN MoMo Disbursements token verified (${env}).`
          : `MTN MoMo token request failed (${res.status}).`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'POST',
          endpoint,
          httpStatus: res.status,
          success: ok,
          errorCode: ok ? undefined : `HTTP_${res.status}`,
          errorMessage: ok ? undefined : res.rawText.slice(0, 200),
          requestSummary: { environment: env },
          responseSummary: { tokenIssued: Boolean(res.data.access_token) },
        },
      };
    }

    if (gatewayId === 'paystack') {
      const endpoint = 'https://api.paystack.co/balance';
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${serverConfig.paystackSecretKey}` },
      });
      const ok = res.ok && res.data.status === true;
      return {
        success: ok,
        message: ok
          ? `Paystack API connection verified (${env}).`
          : `Paystack connection failed (${res.status}): ${String(res.data.message || '')}`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: ok,
          errorCode: ok ? undefined : `HTTP_${res.status}`,
          errorMessage: ok ? undefined : String(res.data.message || res.rawText.slice(0, 200)),
          requestSummary: { environment: env },
          responseSummary: { status: res.data.status },
        },
      };
    }

    if (gatewayId === 'mixx_by_yas') {
      const base = serverConfig.mixxYasBaseUrl.replace(/\/+$/, '');
      if (!base) {
        return {
          success: false,
          message: 'MIXX_YAS_BASE_URL is required before testing Mixx by Yas.',
          trace: {
            gatewayId,
            environment: env,
            operation: 'connection_test',
            httpMethod: 'PREFLIGHT',
            endpoint: 'env-check',
            success: false,
            errorCode: 'MISSING_BASE_URL',
            errorMessage: 'MIXX_YAS_BASE_URL missing.',
            requestSummary: {},
            responseSummary: {},
          },
        };
      }
      const endpoint = `${base}/health`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${serverConfig.mixxYasApiKey}`,
          'X-Merchant-Id': serverConfig.mixxYasMerchantId,
        },
      });
      return {
        success: res.ok,
        message: res.ok
          ? `Mixx by Yas gateway reachable (${env}).`
          : `Mixx by Yas health check failed (${res.status}).`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: res.ok,
          errorCode: res.ok ? undefined : `HTTP_${res.status}`,
          errorMessage: res.ok ? undefined : res.rawText.slice(0, 200),
          requestSummary: { environment: env, merchantId: serverConfig.mixxYasMerchantId },
          responseSummary: { status: res.status },
        },
      };
    }

    if (gatewayId === 'bank_aggregator') {
      const base = serverConfig.bankPayoutBaseUrl.replace(/\/+$/, '');
      const endpoint = `${base}/health`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${serverConfig.bankPayoutApiKey}` },
      });
      return {
        success: res.ok,
        message: res.ok
          ? `Bank Payout Aggregator endpoint verified (${env}).`
          : `Bank Payout Aggregator check failed (${res.status}).`,
        trace: {
          gatewayId,
          environment: env,
          operation: 'connection_test',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: res.ok,
          errorCode: res.ok ? undefined : `HTTP_${res.status}`,
          errorMessage: res.ok ? undefined : res.rawText.slice(0, 200),
          requestSummary: { environment: env },
          responseSummary: { status: res.status },
        },
      };
    }

    return {
      success: false,
      message: 'Unsupported gateway ID.',
      trace: {
        gatewayId,
        environment: env,
        operation: 'connection_test',
        httpMethod: 'NONE',
        endpoint: 'unknown',
        success: false,
        errorCode: 'UNSUPPORTED_GATEWAY',
        requestSummary: {},
        responseSummary: {},
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error calling gateway';
    return {
      success: false,
      message: `Gateway connection error: ${msg}`,
      trace: {
        gatewayId,
        environment: env,
        operation: 'connection_test',
        httpMethod: 'NETWORK',
        endpoint: gatewayId,
        success: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: msg,
        requestSummary: { environment: env },
        responseSummary: {},
      },
    };
  }
}

export async function verifyPayoutDestination(params: {
  gatewayId: SupportedGatewayId;
  environment: 'sandbox' | 'production';
  countryCode: string;
  identifier: string;
  bankCode?: string;
}): Promise<GatewayVerifyResult> {
  const { gatewayId, environment, countryCode, identifier, bankCode } = params;
  const caps = getGatewayEnvCapabilities()[gatewayId];
  if (!caps?.configured) {
    return {
      supported: false,
      verified: false,
      message: 'Provider credentials not configured; saved with format validation only.',
    };
  }

  try {
    if (gatewayId === 'paystack' && bankCode) {
      const endpoint = `https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(
        identifier.trim()
      )}&bank_code=${encodeURIComponent(bankCode.trim())}`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${serverConfig.paystackSecretKey}` },
      });
      const resolvedData = (res.data.data || {}) as Record<string, unknown>;
      const verified = res.ok && res.data.status === true && typeof resolvedData.account_name === 'string';
      return {
        supported: true,
        verified,
        accountName: typeof resolvedData.account_name === 'string' ? resolvedData.account_name : undefined,
        message: verified
          ? `Account holder verified via Paystack: ${String(resolvedData.account_name)}`
          : String(res.data.message || `Paystack account lookup failed (${res.status}).`),
        trace: {
          gatewayId,
          environment,
          operation: 'verify_destination',
          httpMethod: 'GET',
          endpoint: 'https://api.paystack.co/bank/resolve',
          httpStatus: res.status,
          success: verified,
          requestSummary: { bankCode, countryCode },
          responseSummary: { verified, hasAccountName: Boolean(resolvedData.account_name) },
        },
      };
    }

    if (gatewayId === 'airtel_money') {
      const base =
        environment === 'production'
          ? 'https://openapi.airtel.africa'
          : 'https://openapiuat.airtel.africa';
      const tokenRes = await safeFetchJson(`${base}/auth/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: serverConfig.airtelClientId,
          client_secret: serverConfig.airtelClientSecret,
          grant_type: 'client_credentials',
        }),
      });
      const token = String(tokenRes.data.access_token || '');
      if (!tokenRes.ok || !token) {
        return {
          supported: true,
          verified: false,
          message: 'Airtel Money authentication unavailable for account verification.',
        };
      }
      const msisdn = normalizeEastAfricaMsisdn(identifier, countryCode).replace(/^\d{3}/, '');
      const currencyMap: Record<string, string> = { KE: 'KES', UG: 'UGX', TZ: 'TZS', RW: 'RWF' };
      const endpoint = `${base}/standard/v1/users/${encodeURIComponent(msisdn)}`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Country': countryCode,
          'X-Currency': currencyMap[countryCode] || 'KES',
        },
      });
      const userData = (res.data.data || {}) as Record<string, unknown>;
      const first = String(userData.first_name || '').trim();
      const last = String(userData.last_name || '').trim();
      const verified = res.ok && Boolean(first || last || userData.is_barred === false);
      return {
        supported: true,
        verified,
        accountName: `${first} ${last}`.trim() || undefined,
        message: verified
          ? `Airtel Money subscriber verified${first || last ? `: ${`${first} ${last}`.trim()}` : '.'}`
          : `Airtel subscriber lookup returned status ${res.status}.`,
        trace: {
          gatewayId,
          environment,
          operation: 'verify_destination',
          httpMethod: 'GET',
          endpoint: `${base}/standard/v1/users/***`,
          httpStatus: res.status,
          success: verified,
          requestSummary: { countryCode },
          responseSummary: { verified },
        },
      };
    }

    return {
      supported: false,
      verified: false,
      message: 'Institution relies on regex validation and finance review.',
    };
  } catch (err) {
    return {
      supported: true,
      verified: false,
      message: err instanceof Error ? err.message : 'Account verification failed.',
    };
  }
}

export async function initiateGatewayPayout(params: {
  gatewayId: SupportedGatewayId;
  environment: 'sandbox' | 'production';
  withdrawalId: string;
  transactionId: string;
  amount: number;
  currency: string;
  destination: PlainDestinationPayload;
}): Promise<GatewayPayoutResult> {
  const { gatewayId, environment, withdrawalId, transactionId, amount, currency, destination } = params;
  const caps = getGatewayEnvCapabilities()[gatewayId];

  if (gatewayId === 'binance_payout' || !caps?.configured) {
    return {
      accepted: false,
      providerReference: '',
      responseCode: 'GATEWAY_NOT_CONNECTED',
      message: `Gateway '${gatewayId}' is not connected with required server credentials.`,
      trace: {
        gatewayId,
        environment,
        operation: 'initiate_payout',
        httpMethod: 'PREFLIGHT',
        endpoint: 'env-check',
        success: false,
        errorCode: 'GATEWAY_NOT_CONNECTED',
        errorMessage: `Missing ${(caps?.missingEnvKeys || []).join(', ')}`,
        requestSummary: { withdrawalId, amount, currency },
        responseSummary: {},
      },
    };
  }

  try {
    if (gatewayId === 'daraja_b2c') {
      const base =
        environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
      const basic = Buffer.from(
        `${serverConfig.mpesaConsumerKey}:${serverConfig.mpesaConsumerSecret}`
      ).toString('base64');
      const tokenRes = await safeFetchJson(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
        method: 'GET',
        headers: { Authorization: `Basic ${basic}` },
      });
      const token = String(tokenRes.data.access_token || '');
      if (!tokenRes.ok || !token) {
        return {
          accepted: false,
          providerReference: '',
          responseCode: 'DARAJA_AUTH_FAILED',
          message: `Daraja OAuth failed (${tokenRes.status}).`,
          trace: {
            gatewayId,
            environment,
            operation: 'initiate_payout',
            httpMethod: 'GET',
            endpoint: `${base}/oauth/v1/generate`,
            httpStatus: tokenRes.status,
            success: false,
            errorCode: 'DARAJA_AUTH_FAILED',
            errorMessage: tokenRes.rawText.slice(0, 200),
            requestSummary: { withdrawalId, amount, currency },
            responseSummary: tokenRes.data,
          },
        };
      }

      const msisdn = normalizeEastAfricaMsisdn(destination.identifier, destination.countryCode);
      const resultUrl =
        serverConfig.mpesaB2CResultUrl ||
        `${serverConfig.appUrl.replace(/\/+$/, '')}/api/v1/webhooks/payouts/daraja_b2c`;
      const timeoutUrl =
        serverConfig.mpesaB2CTimeoutUrl ||
        `${serverConfig.appUrl.replace(/\/+$/, '')}/api/v1/webhooks/payouts/daraja_b2c`;
      const endpoint = `${base}/mpesa/b2c/v3/paymentrequest`;
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          OriginatorConversationID: transactionId,
          InitiatorName: serverConfig.mpesaInitiatorName,
          SecurityCredential: serverConfig.mpesaSecurityCredential,
          CommandID: 'BusinessPayment',
          Amount: Math.round(amount),
          PartyA: serverConfig.mpesaShortcode,
          PartyB: msisdn,
          Remarks: `SWAS TASKS Client Payout ${withdrawalId}`,
          QueueTimeOutURL: timeoutUrl,
          ResultURL: resultUrl,
          Occasion: withdrawalId,
        }),
      });
      const accepted = res.ok && String(res.data.ResponseCode || '') === '0';
      const ref = String(res.data.ConversationID || res.data.OriginatorConversationID || transactionId);
      return {
        accepted,
        providerReference: ref,
        responseCode: String(res.data.ResponseCode || `HTTP_${res.status}`),
        message: String(res.data.ResponseDescription || res.data.errorMessage || (accepted ? 'Daraja B2C queued.' : 'Daraja B2C rejected.')),
        trace: {
          gatewayId,
          environment,
          operation: 'initiate_payout',
          httpMethod: 'POST',
          endpoint,
          httpStatus: res.status,
          success: accepted,
          providerReference: ref,
          errorCode: accepted ? undefined : String(res.data.errorCode || `HTTP_${res.status}`),
          errorMessage: accepted ? undefined : String(res.data.errorMessage || res.rawText.slice(0, 200)),
          requestSummary: { withdrawalId, amount: Math.round(amount), currency },
          responseSummary: { ResponseCode: res.data.ResponseCode, ConversationID: ref },
        },
      };
    }

    if (gatewayId === 'paystack') {
      const recipientEndpoint = 'https://api.paystack.co/transferrecipient';
      const instIdLower = String(destination.institutionId || '').toLowerCase();
      const bankNameLower = String(destination.bankName || '').toLowerCase();
      const rawBankCode = String(destination.bankCode || '').trim();
      const isKenya = String(destination.countryCode || '').toUpperCase() === 'KE';
      const looksLikeMobileMoney =
        instIdLower.includes('mpesa') ||
        instIdLower.includes('m_pesa') ||
        instIdLower.includes('m-pesa') ||
        instIdLower.includes('mobile_money') ||
        instIdLower.includes('airtel') ||
        instIdLower.includes('telkom') ||
        bankNameLower.includes('m-pesa') ||
        bankNameLower.includes('mpesa') ||
        rawBankCode.toUpperCase() === 'MPESA';

      const recipientType = isKenya
        ? looksLikeMobileMoney
          ? 'mobile_money'
          : 'kepss'
        : looksLikeMobileMoney
          ? 'mobile_money'
          : 'nuban';

      let resolvedBankCode = rawBankCode;
      if (isKenya && !resolvedBankCode) {
        if (recipientType === 'mobile_money') {
          // Verify available Kenyan mobile money codes live from Paystack API
          const bankQueryRes = await safeFetchJson(
            'https://api.paystack.co/bank?country=kenya&type=mobile_money',
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${serverConfig.paystackSecretKey}`,
                Accept: 'application/json',
              },
            }
          );
          const list = Array.isArray(bankQueryRes.data.data)
            ? (bankQueryRes.data.data as Array<Record<string, unknown>>)
            : [];
          const wantAirtel = instIdLower.includes('airtel') || bankNameLower.includes('airtel');
          const matched = list.find((b) => {
            const name = String(b.name || '').toLowerCase();
            const code = String(b.code || '').toLowerCase();
            return wantAirtel
              ? name.includes('airtel') || code.includes('airtel')
              : name.includes('mpesa') || name.includes('m-pesa') || code === 'mpesa';
          });
          if (matched && typeof matched.code === 'string' && matched.code.trim()) {
            resolvedBankCode = matched.code.trim();
          }
        }
      }

      if (!resolvedBankCode) {
        return {
          accepted: false,
          providerReference: '',
          responseCode: 'PAYSTACK_BANK_CODE_REQUIRED',
          message:
            recipientType === 'mobile_money'
              ? 'Paystack did not return a verified mobile money institution code for this payout channel.'
              : 'A verified Paystack Kenyan bank code (kepss) is required. Retrieve supported banks via GET /api/v1/payments/paystack/banks.',
          trace: {
            gatewayId,
            environment,
            operation: 'initiate_payout',
            httpMethod: 'POST',
            endpoint: recipientEndpoint,
            httpStatus: 400,
            success: false,
            errorCode: 'PAYSTACK_BANK_CODE_REQUIRED',
            errorMessage: 'Missing verified Paystack bank_code for transfer recipient.',
            requestSummary: { withdrawalId, currency, country: destination.countryCode, recipientType },
            responseSummary: { verifiedBankCodeFound: false },
          },
        };
      }

      const normalizedAccountNumber =
        recipientType === 'mobile_money'
          ? destination.identifier.replace(/\s+/g, '').replace(/^\+/, '')
          : destination.identifier.replace(/\s+/g, '');

      const recipientRes = await safeFetchJson(recipientEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${serverConfig.paystackSecretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: recipientType,
          name: destination.accountHolderName,
          account_number: normalizedAccountNumber,
          bank_code: resolvedBankCode,
          currency,
        }),
      });
      const recipientCode = String(((recipientRes.data.data || {}) as Record<string, unknown>).recipient_code || '');
      if (!recipientRes.ok || !recipientCode) {
        return {
          accepted: false,
          providerReference: '',
          responseCode: 'PAYSTACK_RECIPIENT_FAILED',
          message: String(recipientRes.data.message || `Paystack recipient failed (${recipientRes.status}).`),
          trace: {
            gatewayId,
            environment,
            operation: 'initiate_payout',
            httpMethod: 'POST',
            endpoint: recipientEndpoint,
            httpStatus: recipientRes.status,
            success: false,
            errorCode: 'PAYSTACK_RECIPIENT_FAILED',
            errorMessage: String(recipientRes.data.message || recipientRes.rawText.slice(0, 200)),
            requestSummary: { withdrawalId, currency, country: destination.countryCode, recipientType, bankCode: resolvedBankCode },
            responseSummary: { status: recipientRes.data.status },
          },
        };
      }

      const transferEndpoint = 'https://api.paystack.co/transfer';
      const transferRes = await safeFetchJson(transferEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${serverConfig.paystackSecretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          source: 'balance',
          amount: Math.round(amount * 100),
          recipient: recipientCode,
          reference: transactionId,
          reason: `TaskPay Payout ${withdrawalId}`,
          currency,
        }),
      });
      const transferData = (transferRes.data.data || {}) as Record<string, unknown>;
      const accepted = transferRes.ok && transferRes.data.status === true;
      const ref = String(transferData.transfer_code || transferData.reference || transactionId);
      return {
        accepted,
        providerReference: ref,
        responseCode: String(transferData.status || `HTTP_${transferRes.status}`),
        message: String(
          transferRes.data.message ||
            (accepted
              ? 'Paystack transfer initiated (awaiting webhook / verification settlement).'
              : 'Paystack transfer rejected.')
        ),
        trace: {
          gatewayId,
          environment,
          operation: 'initiate_payout',
          httpMethod: 'POST',
          endpoint: transferEndpoint,
          httpStatus: transferRes.status,
          success: accepted,
          providerReference: ref,
          errorCode: accepted ? undefined : `HTTP_${transferRes.status}`,
          errorMessage: accepted ? undefined : String(transferRes.data.message || ''),
          requestSummary: { withdrawalId, amount, currency, recipientType, bankCode: resolvedBankCode },
          responseSummary: { transferStatus: transferData.status, transferCode: ref },
        },
      };
    }

    if (gatewayId === 'airtel_money') {
      const base =
        environment === 'production' ? 'https://openapi.airtel.africa' : 'https://openapiuat.airtel.africa';
      const tokenRes = await safeFetchJson(`${base}/auth/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: serverConfig.airtelClientId,
          client_secret: serverConfig.airtelClientSecret,
          grant_type: 'client_credentials',
        }),
      });
      const token = String(tokenRes.data.access_token || '');
      if (!tokenRes.ok || !token) {
        return {
          accepted: false,
          providerReference: '',
          responseCode: 'AIRTEL_AUTH_FAILED',
          message: `Airtel OAuth2 failed (${tokenRes.status}).`,
          trace: {
            gatewayId,
            environment,
            operation: 'initiate_payout',
            httpMethod: 'POST',
            endpoint: `${base}/auth/oauth2/token`,
            httpStatus: tokenRes.status,
            success: false,
            errorCode: 'AIRTEL_AUTH_FAILED',
            requestSummary: { withdrawalId },
            responseSummary: {},
          },
        };
      }
      const msisdn = normalizeEastAfricaMsisdn(destination.identifier, destination.countryCode).replace(/^\d{3}/, '');
      const endpoint = `${base}/standard/v1/disbursements/`;
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Country': destination.countryCode,
          'X-Currency': currency,
        },
        body: JSON.stringify({
          payee: { msisdn },
          reference: `SWAS ${withdrawalId}`,
          transaction: { amount: Math.round(amount), id: transactionId },
        }),
      });
      const txObj = ((res.data.data || {}) as Record<string, unknown>).transaction as Record<string, unknown> | undefined;
      const accepted = res.ok && Boolean(txObj?.id);
      const ref = String(txObj?.id || transactionId);
      return {
        accepted,
        providerReference: ref,
        responseCode: String(txObj?.status || `HTTP_${res.status}`),
        message: accepted ? 'Airtel disbursement initiated.' : res.rawText.slice(0, 200),
        trace: {
          gatewayId,
          environment,
          operation: 'initiate_payout',
          httpMethod: 'POST',
          endpoint,
          httpStatus: res.status,
          success: accepted,
          providerReference: ref,
          requestSummary: { withdrawalId, amount, currency },
          responseSummary: { status: txObj?.status },
        },
      };
    }

    if (gatewayId === 'mtn_momo') {
      const base =
        environment === 'production'
          ? 'https://proxy.momoapi.mtn.com'
          : 'https://sandbox.momodeveloper.mtn.com';
      const basic = Buffer.from(
        `${serverConfig.mtnMomoApiUser}:${serverConfig.mtnMomoApiKey}`
      ).toString('base64');
      const tokenRes = await safeFetchJson(`${base}/disbursement/token/`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Ocp-Apim-Subscription-Key': serverConfig.mtnMomoSubscriptionKey,
        },
      });
      const token = String(tokenRes.data.access_token || '');
      if (!tokenRes.ok || !token) {
        return {
          accepted: false,
          providerReference: '',
          responseCode: 'MTN_AUTH_FAILED',
          message: `MTN MoMo auth failed (${tokenRes.status}).`,
          trace: {
            gatewayId,
            environment,
            operation: 'initiate_payout',
            httpMethod: 'POST',
            endpoint: `${base}/disbursement/token/`,
            httpStatus: tokenRes.status,
            success: false,
            errorCode: 'MTN_AUTH_FAILED',
            requestSummary: { withdrawalId },
            responseSummary: {},
          },
        };
      }
      const xRefId = crypto.randomUUID();
      const endpoint = `${base}/disbursement/v1_0/transfer`;
      const msisdn = normalizeEastAfricaMsisdn(destination.identifier, destination.countryCode);
      const res = await safeFetchJson(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Reference-Id': xRefId,
          'X-Target-Environment': environment === 'production' ? destination.countryCode.toLowerCase() : 'sandbox',
          'Ocp-Apim-Subscription-Key': serverConfig.mtnMomoSubscriptionKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: String(Math.round(amount)),
          currency: environment === 'production' ? currency : 'EUR',
          externalId: transactionId,
          payee: { partyIdType: 'MSISDN', partyId: msisdn },
          payerMessage: `SWAS TASKS payout ${withdrawalId}`,
          payeeNote: 'Client wallet withdrawal',
        }),
      });
      const accepted = res.status === 202 || res.ok;
      return {
        accepted,
        providerReference: xRefId,
        responseCode: `HTTP_${res.status}`,
        message: accepted ? 'MTN MoMo transfer accepted for processing.' : res.rawText.slice(0, 200),
        trace: {
          gatewayId,
          environment,
          operation: 'initiate_payout',
          httpMethod: 'POST',
          endpoint,
          httpStatus: res.status,
          success: accepted,
          providerReference: xRefId,
          requestSummary: { withdrawalId, amount, currency },
          responseSummary: { xRefId },
        },
      };
    }

    const endpoint =
      gatewayId === 'mixx_by_yas'
        ? `${serverConfig.mixxYasBaseUrl.replace(/\/+$/, '')}/disbursements`
        : `${serverConfig.bankPayoutBaseUrl.replace(/\/+$/, '')}/transfers`;
    const apiKey =
      gatewayId === 'mixx_by_yas' ? serverConfig.mixxYasApiKey : serverConfig.bankPayoutApiKey;
    const res = await safeFetchJson(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        reference: transactionId,
        withdrawalId,
        amount: Math.round(amount),
        currency,
        countryCode: destination.countryCode,
        accountName: destination.accountHolderName,
        accountNumber: destination.identifier,
        bankCode: destination.bankCode,
        branchCode: destination.branchCode,
      }),
    });
    const ref = String(res.data.reference || res.data.transactionId || transactionId);
    return {
      accepted: res.ok,
      providerReference: ref,
      responseCode: `HTTP_${res.status}`,
      message: res.ok ? 'Disbursement submitted to provider.' : res.rawText.slice(0, 200),
      trace: {
        gatewayId,
        environment,
        operation: 'initiate_payout',
        httpMethod: 'POST',
        endpoint,
        httpStatus: res.status,
        success: res.ok,
        providerReference: ref,
        requestSummary: { withdrawalId, amount, currency },
        responseSummary: { status: res.status },
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error calling gateway';
    return {
      accepted: false,
      providerReference: '',
      responseCode: 'NETWORK_TIMEOUT',
      message: `Gateway call failed or timed out: ${msg}`,
      trace: {
        gatewayId,
        environment,
        operation: 'initiate_payout',
        httpMethod: 'POST',
        endpoint: gatewayId,
        success: false,
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: msg,
        requestSummary: { withdrawalId, amount, currency },
        responseSummary: {},
      },
    };
  }
}

export async function queryGatewayPayoutStatus(params: {
  gatewayId: SupportedGatewayId;
  environment: 'sandbox' | 'production';
  transactionId: string;
  providerReference: string;
  countryCode?: string;
}): Promise<GatewayStatusCheckResult> {
  const { gatewayId, environment, transactionId, providerReference, countryCode } = params;
  const ref = providerReference || transactionId;
  const caps = getGatewayEnvCapabilities()[gatewayId];
  if (!caps?.configured) {
    return {
      status: 'unknown',
      providerReference: ref,
      message: `Gateway '${gatewayId}' is not configured on the server.`,
      trace: {
        gatewayId,
        environment,
        operation: 'status_check',
        httpMethod: 'PREFLIGHT',
        endpoint: 'env-check',
        success: false,
        providerReference: ref,
        errorCode: 'MISSING_CREDENTIALS',
        requestSummary: { transactionId },
        responseSummary: {},
      },
    };
  }

  try {
    if (gatewayId === 'paystack') {
      const endpoint = `https://api.paystack.co/transfer/verify/${encodeURIComponent(transactionId)}`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${serverConfig.paystackSecretKey}` },
      });
      const transferData = (res.data.data || {}) as Record<string, unknown>;
      const rawStatus = String(transferData.status || '').toLowerCase();
      const mapped =
        rawStatus === 'success'
          ? 'paid'
          : rawStatus === 'failed' || rawStatus === 'reversed'
          ? 'failed'
          : rawStatus === 'pending' || rawStatus === 'otp'
          ? 'processing'
          : 'unknown';
      return {
        status: mapped,
        providerReference: String(transferData.transfer_code || ref),
        message: `Paystack transfer status: ${rawStatus || res.status}`,
        trace: {
          gatewayId,
          environment,
          operation: 'status_check',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: res.ok,
          providerReference: ref,
          requestSummary: { transactionId },
          responseSummary: { rawStatus },
        },
      };
    }

    if (gatewayId === 'mtn_momo') {
      const base =
        environment === 'production'
          ? 'https://proxy.momoapi.mtn.com'
          : 'https://sandbox.momodeveloper.mtn.com';
      const basic = Buffer.from(
        `${serverConfig.mtnMomoApiUser}:${serverConfig.mtnMomoApiKey}`
      ).toString('base64');
      const tokenRes = await safeFetchJson(`${base}/disbursement/token/`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Ocp-Apim-Subscription-Key': serverConfig.mtnMomoSubscriptionKey,
        },
      });
      const token = String(tokenRes.data.access_token || '');
      const endpoint = `${base}/disbursement/v1_0/transfer/${encodeURIComponent(ref)}`;
      const res = await safeFetchJson(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Target-Environment':
            environment === 'production'
              ? String(countryCode || 'ug').toLowerCase()
              : 'sandbox',
          'Ocp-Apim-Subscription-Key': serverConfig.mtnMomoSubscriptionKey,
        },
      });
      const rawStatus = String(res.data.status || '').toUpperCase();
      const mapped =
        rawStatus === 'SUCCESSFUL'
          ? 'paid'
          : rawStatus === 'FAILED' || rawStatus === 'REJECTED'
          ? 'failed'
          : rawStatus === 'PENDING'
          ? 'processing'
          : 'unknown';
      return {
        status: mapped,
        providerReference: ref,
        message: `MTN MoMo status: ${rawStatus || res.status}`,
        trace: {
          gatewayId,
          environment,
          operation: 'status_check',
          httpMethod: 'GET',
          endpoint,
          httpStatus: res.status,
          success: res.ok,
          providerReference: ref,
          requestSummary: { providerReference: ref },
          responseSummary: { rawStatus },
        },
      };
    }

    return {
      status: 'unknown',
      providerReference: ref,
      message: `Awaiting webhook callback or manual provider status check for '${gatewayId}'.`,
      trace: {
        gatewayId,
        environment,
        operation: 'status_check',
        httpMethod: 'GET',
        endpoint: gatewayId,
        success: true,
        providerReference: ref,
        requestSummary: { transactionId },
        responseSummary: { status: 'awaiting_callback' },
      },
    };
  } catch (err) {
    return {
      status: 'unknown',
      providerReference: ref,
      message: err instanceof Error ? err.message : 'Status query failed',
      trace: {
        gatewayId,
        environment,
        operation: 'status_check',
        httpMethod: 'GET',
        endpoint: gatewayId,
        success: false,
        providerReference: ref,
        errorCode: 'STATUS_QUERY_ERROR',
        errorMessage: err instanceof Error ? err.message : 'Status query error',
        requestSummary: { transactionId },
        responseSummary: {},
      },
    };
  }
}
