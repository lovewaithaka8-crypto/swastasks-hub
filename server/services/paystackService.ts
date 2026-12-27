import crypto from 'node:crypto';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import {
  firebaseConfig,
  getAppBaseUrlEnv,
  getPaystackCallbackUrl,
  getPaystackPublicKey,
  getPaystackSecretKey,
  getPaystackWebhookSecret,
  serverConfig,
} from '../config.ts';
import { getAdminApp, getAdminAuthStatus, hasAdminIamCredentials } from '../firebaseAuth.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestoreQueryByField,
} from '../firestoreRest.ts';
import { getCachedAdminIdToken } from './messaging.ts';
import { verifyWebhookSignature } from './paymentGateways.ts';
import { processPayoutWebhook } from './clientFinance.ts';
import {
  getActivationFeeSettings,
  resolveConfiguredActivationFee,
  type ActivationAccountType,
} from './financeFees.ts';

export const ACTIVATION_FEE_KES = 50;
export const ACTIVATION_FEE_MINOR = ACTIVATION_FEE_KES * 100; // 5000 kobo/cents in Paystack KES
export const ACTIVATION_CURRENCY = 'KES';
export const ACTIVATION_PURPOSE = 'workplace_activation';
export const TASK_FUNDING_PURPOSE = 'task_funding';

const PAYSTACK_API_BASE = 'https://api.paystack.co';
const SAFE_REFERENCE_REGEX = /^[A-Za-z0-9._-]{4,128}$/;

export class PaystackServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface PaystackBankInstitution {
  id?: number;
  name: string;
  slug: string;
  code: string;
  type: string;
  currency: string;
  country: string;
  active: boolean;
  isDeleted?: boolean;
  supportsTransfer?: boolean;
}

export interface ActivationPaymentRecord {
  reference: string;
  firebaseUid: string;
  fullName: string;
  email: string;
  phone: string;
  accountType: 'student' | 'client' | 'worker' | 'hybrid';
  purpose: string;
  amountKes: number;
  amountMinor: number;
  currency: string;
  provider: 'paystack';
  status: 'initialized' | 'pending' | 'success' | 'failed' | 'abandoned';
  verificationStatus: 'pending' | 'verified' | 'rejected' | 'mismatch';
  activationApplied: boolean;
  paystackTransactionId?: string | number | null;
  authorizationUrl?: string | null;
  accessCode?: string | null;
  channel?: string | null;
  gatewayResponse?: string | null;
  paidAt?: string | null;
  verifiedAt?: string | null;
  lastWebhookEvent?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BankCacheEntry {
  expiresAt: number;
  items: PaystackBankInstitution[];
}

const bankListCache = new Map<string, BankCacheEntry>();
const BANK_CACHE_TTL_MS = 15 * 60 * 1000;
const inFlightActivationLocks = new Set<string>();

function getDatabaseId(): string {
  return firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';
}

function tryGetAdminFirestore() {
  if (!hasAdminIamCredentials()) {
    return null;
  }
  try {
    return getFirestore(getAdminApp(), getDatabaseId());
  } catch {
    return null;
  }
}

function requirePaystackSecretKey(): string {
  const key = getPaystackSecretKey();
  if (!key) {
    throw new PaystackServiceError(
      503,
      'PAYSTACK_NOT_CONFIGURED',
      'Paystack is not configured on this server runtime. Set PAYSTACK_SECRET_KEY in server environment variables.'
    );
  }
  return key;
}

export function resolveAppBaseUrl(requestOrigin?: string): string {
  const configured = (
    getAppBaseUrlEnv() ||
    serverConfig.publicWebsiteUrl ||
    (serverConfig.appUrl && serverConfig.appUrl !== 'MY_APP_URL' ? serverConfig.appUrl : '')
  ).trim();
  const base = (configured || requestOrigin || 'https://swastasks-hub.vercel.app').replace(/\/+$/, '');
  return base;
}

export function getPaystackPublicConfig() {
  const secret = getPaystackSecretKey();
  const secretConfigured = Boolean(secret);
  const keyFormatValid = !secret || /^sk_(test|live)_/.test(secret);
  const environment: 'live' | 'test' | 'unconfigured' = !secretConfigured
    ? 'unconfigured'
    : secret.startsWith('sk_live_')
      ? 'live'
      : 'test';
  const publicKeyConfigured = Boolean(getPaystackPublicKey());
  const adminStatus = getAdminAuthStatus();
  const hasJsonSa = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim() ||
      process.env.FIREBASE_SERVICE_ACCOUNT?.trim()
  );

  const missingEnvVars: string[] = [];
  if (!secretConfigured) missingEnvVars.push('PAYSTACK_SECRET_KEY');
  if (!publicKeyConfigured) missingEnvVars.push('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY');
  if (!adminStatus.configured && !hasJsonSa) {
    if (!process.env.FIREBASE_PROJECT_ID?.trim()) missingEnvVars.push('FIREBASE_PROJECT_ID');
    if (!process.env.FIREBASE_CLIENT_EMAIL?.trim()) missingEnvVars.push('FIREBASE_CLIENT_EMAIL');
    if (!process.env.FIREBASE_PRIVATE_KEY?.trim()) missingEnvVars.push('FIREBASE_PRIVATE_KEY');
  }

  const baseUrl = resolveAppBaseUrl();
  const callbackOverride = getPaystackCallbackUrl();
  return {
    feeKes: ACTIVATION_FEE_KES,
    amountMinor: ACTIVATION_FEE_MINOR,
    currency: ACTIVATION_CURRENCY,
    provider: 'paystack' as const,
    configured: secretConfigured,
    keyFormatValid,
    environment,
    publicKeyConfigured,
    webhookSecretConfigured: Boolean(getPaystackWebhookSecret()),
    appBaseUrlConfigured: Boolean(getAppBaseUrlEnv()),
    callbackUrl: callbackOverride || `${baseUrl}/payment/callback`,
    webhookUrl: `${baseUrl}/api/webhooks/paystack`,
    callbackConfigured: Boolean(callbackOverride || getAppBaseUrlEnv()),
    hostedPageConfigured: Boolean(serverConfig.paystackActivationPageUrl.trim()),
    adminPersistenceConfigured: adminStatus.configured,
    adminCredentialMode: adminStatus.mode,
    adminError: adminStatus.error || null,
    firebaseProjectId: adminStatus.projectId,
    firestoreDatabaseId: getDatabaseId(),
    missingEnvVars,
  };
}

export async function getPaystackServerDiagnostics() {
  const pub = getPaystackPublicConfig();
  let firestoreConnected = false;
  let firestoreError: string | null = null;
  if (pub.adminPersistenceConfigured) {
    const db = tryGetAdminFirestore();
    if (!db) {
      firestoreError = 'Unable to acquire Firebase Admin Firestore client.';
    } else {
      try {
        await db.collection('activation_payments').limit(1).get();
        firestoreConnected = true;
      } catch (err) {
        firestoreError =
          err instanceof Error ? err.message.slice(0, 300) : 'Firestore connectivity check failed.';
      }
    }
  } else {
    firestoreError =
      pub.adminError ||
      'Firebase Admin credentials are not configured on this server runtime.';
  }

  const initReady = pub.configured && pub.keyFormatValid && pub.adminPersistenceConfigured && firestoreConnected;
  return {
    paystackSecretConfigured: pub.configured,
    paystackSecretFormatValid: pub.keyFormatValid,
    paystackEnvironment: pub.environment,
    paystackPublicKeyConfigured: pub.publicKeyConfigured,
    webhookSecretConfigured: pub.webhookSecretConfigured,
    appBaseUrlConfigured: pub.appBaseUrlConfigured,
    firebaseAdminInitialized: pub.adminPersistenceConfigured,
    firebaseAdminMode: pub.adminCredentialMode,
    firebaseAdminError: pub.adminError,
    firebaseProjectId: pub.firebaseProjectId,
    firestoreDatabaseId: pub.firestoreDatabaseId,
    firestoreConnected,
    firestoreError,
    paymentInitializationReady: initReady,
    transactionVerificationReady: initReady,
    webhookVerificationReady: pub.webhookSecretConfigured,
    callbackRoute: pub.callbackUrl,
    webhookRoute: pub.webhookUrl,
    workplaceActivationReady: initReady,
    missingEnvVars: pub.missingEnvVars,
    checkedAt: new Date().toISOString(),
  };
}

export function buildActivationReference(uid: string): string {
  const shortUid = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'user';
  const rand = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `TP-ACT-${shortUid}-${Date.now()}-${rand}`;
}

export function resolveActivationCallbackUrl(requestOrigin?: string): string {
  const override = getPaystackCallbackUrl();
  if (override) return override;
  return `${resolveAppBaseUrl(requestOrigin)}/payment/callback`;
}

async function paystackFetchJson(
  path: string,
  options: { method: 'GET' | 'POST'; body?: Record<string, unknown> }
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const secret = requirePaystackSecretKey();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${PAYSTACK_API_BASE}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { status: false, message: text.slice(0, 300) || `HTTP ${res.status}` };
    }
    return { ok: res.ok, status: res.status, data: parsed };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Paystack API request timed out.'
        : err instanceof Error
          ? err.message
          : 'Unable to reach Paystack API.';
    throw new PaystackServiceError(502, 'PAYSTACK_NETWORK_ERROR', msg);
  } finally {
    clearTimeout(timer);
  }
}

export function validateActivationVerificationData(params: {
  paystackData: Record<string, unknown>;
  expectedReference: string;
  expectedAmountMinor?: number;
  expectedCurrency?: string;
  expectedUid?: string;
}): { ok: boolean; status: 'success' | 'pending' | 'failed' | 'mismatch'; reason: string } {
  const expectedAmount = params.expectedAmountMinor ?? ACTIVATION_FEE_MINOR;
  const expectedCurrency = (params.expectedCurrency ?? ACTIVATION_CURRENCY).toUpperCase();
  const txStatus = String(params.paystackData.status || '').toLowerCase();
  const txRef = String(params.paystackData.reference || '').trim();
  const txAmount = Number(params.paystackData.amount);
  const txCurrency = String(params.paystackData.currency || '').toUpperCase();
  const metadata =
    params.paystackData.metadata && typeof params.paystackData.metadata === 'object'
      ? (params.paystackData.metadata as Record<string, unknown>)
      : {};
  const metaUid = String(metadata.firebaseUid || metadata.uid || '').trim();
  const metaPurpose = String(metadata.purpose || '').trim();

  if (txRef !== params.expectedReference) {
    return {
      ok: false,
      status: 'mismatch',
      reason: 'Paystack transaction reference does not match the requested activation reference.',
    };
  }

  if (txStatus === 'pending' || txStatus === 'ongoing' || txStatus === 'processing' || txStatus === 'queued') {
    return {
      ok: false,
      status: 'pending',
      reason: `Paystack reports transaction status '${txStatus}'. Awaiting final settlement confirmation.`,
    };
  }

  if (txStatus === 'failed' || txStatus === 'abandoned' || txStatus === 'reversed') {
    return {
      ok: false,
      status: 'failed',
      reason: String(
        params.paystackData.gateway_response || `Paystack reports transaction status '${txStatus}'.`
      ),
    };
  }

  if (txStatus !== 'success') {
    return {
      ok: false,
      status: 'pending',
      reason: `Unconfirmed Paystack status '${txStatus || 'unknown'}'.`,
    };
  }

  if (!Number.isFinite(txAmount) || Math.round(txAmount) !== expectedAmount) {
    return {
      ok: false,
      status: 'mismatch',
      reason: `Paid amount (${txAmount}) does not match the required activation fee (${expectedAmount} minor units).`,
    };
  }

  if (txCurrency !== expectedCurrency) {
    return {
      ok: false,
      status: 'mismatch',
      reason: `Paid currency (${txCurrency || 'unknown'}) does not match required currency (${expectedCurrency}).`,
    };
  }

  if (params.expectedUid && metaUid && metaUid !== params.expectedUid) {
    return {
      ok: false,
      status: 'mismatch',
      reason: 'Paystack transaction metadata UID does not match the account being activated.',
    };
  }

  if (params.expectedUid && !metaUid) {
    return {
      ok: false,
      status: 'mismatch',
      reason: 'Paystack transaction metadata is missing firebaseUid attribution.',
    };
  }

  if (metaPurpose && metaPurpose !== ACTIVATION_PURPOSE) {
    return {
      ok: false,
      status: 'mismatch',
      reason: `Paystack transaction purpose '${metaPurpose}' is not '${ACTIVATION_PURPOSE}'.`,
    };
  }

  return { ok: true, status: 'success', reason: 'Paystack activation payment independently verified.' };
}

export async function listPaystackBanks(params?: {
  country?: string;
  type?: 'mobile_money' | 'bank' | 'kepss';
  currency?: string;
  forceRefresh?: boolean;
}): Promise<{ institutions: PaystackBankInstitution[]; fetchedAt: string; cached: boolean }> {
  const country = (params?.country || 'kenya').trim().toLowerCase();
  const type = params?.type;
  const currency = (params?.currency || 'KES').trim().toUpperCase();
  const cacheKey = `${country}:${currency}:${type || 'all'}`;

  if (!params?.forceRefresh) {
    const cached = bankListCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        institutions: cached.items,
        fetchedAt: new Date(cached.expiresAt - BANK_CACHE_TTL_MS).toISOString(),
        cached: true,
      };
    }
  }

  const query = new URLSearchParams({ country, currency });
  if (type === 'mobile_money' || type === 'kepss') {
    query.set('type', type);
  }
  const res = await paystackFetchJson(`/bank?${query.toString()}`, { method: 'GET' });
  if (!res.ok || res.data.status !== true) {
    throw new PaystackServiceError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      'PAYSTACK_BANKS_FETCH_FAILED',
      String(res.data.message || `Failed to load Paystack supported institutions (HTTP ${res.status}).`)
    );
  }

  const rawList = Array.isArray(res.data.data)
    ? (res.data.data as Array<Record<string, unknown>>)
    : [];

  const institutions: PaystackBankInstitution[] = rawList
    .filter((item) => item && item.active !== false && item.is_deleted !== true)
    .map((item) => ({
      id: typeof item.id === 'number' ? item.id : undefined,
      name: String(item.name || '').trim(),
      slug: String(item.slug || '').trim(),
      code: String(item.code || '').trim(),
      type: String(item.type || (type === 'mobile_money' ? 'mobile_money' : 'kepss')).trim(),
      currency: String(item.currency || currency).toUpperCase(),
      country: String(item.country || country),
      active: item.active !== false,
      isDeleted: Boolean(item.is_deleted),
      supportsTransfer: item.active !== false,
    }))
    .filter((inst) => inst.name && inst.code);

  const filtered =
    type === 'bank'
      ? institutions.filter((inst) => inst.type !== 'mobile_money' && inst.type !== 'mobile_money_business')
      : institutions;

  bankListCache.set(cacheKey, { expiresAt: Date.now() + BANK_CACHE_TTL_MS, items: filtered });
  return { institutions: filtered, fetchedAt: new Date().toISOString(), cached: false };
}

function requireAdminDbForActivationWrites() {
  const adminDb = tryGetAdminFirestore();
  if (!adminDb) {
    throw new PaystackServiceError(
      503,
      'FIREBASE_ADMIN_DB_NOT_CONFIGURED',
      'Server-side Firebase Admin Firestore credentials are required to securely record and verify Paystack activation payments. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) in server environment variables and grant roles/datastore.user.'
    );
  }
  return adminDb;
}

export async function initializeActivationTransaction(params: {
  uid: string;
  email: string;
  fullName: string;
  phone: string;
  accountType: 'student' | 'client' | 'worker' | 'hybrid';
  callbackUrl?: string;
  requestOrigin?: string;
  idToken?: string;
}): Promise<{
  alreadyActive?: boolean;
  reference?: string;
  authorizationUrl?: string;
  accessCode?: string;
  amountKes: number;
  currency: string;
  payment?: ActivationPaymentRecord;
}> {
  const adminDb = tryGetAdminFirestore();
  // Read user profile via Admin SDK when configured, else user ID token
  let userDoc: Record<string, unknown> | null = null;
  if (adminDb) {
    const snap = await adminDb.collection('users').doc(params.uid).get();
    userDoc = snap.exists ? (snap.data() as Record<string, unknown>) : null;
  } else if (params.idToken) {
    userDoc = await firestoreGetDoc('users', params.uid, params.idToken).catch(() => null);
  }

  if (
    userDoc &&
    String(userDoc.activationStatus || '').toLowerCase() === 'active' &&
    userDoc.workplaceAccess === true
  ) {
    return {
      alreadyActive: true,
      amountKes: ACTIVATION_FEE_KES,
      currency: ACTIVATION_CURRENCY,
    };
  }

  // Ensure both Paystack secret and server-side Admin DB exist before creating checkout
  requirePaystackSecretKey();
  const db = requireAdminDbForActivationWrites();

  // Resolve independent Super Admin-configured fee for client / worker / hybrid
  const feeConfig = await getActivationFeeSettings(params.idToken);
  const feeType: ActivationAccountType =
    params.accountType === 'client'
      ? 'client'
      : params.accountType === 'hybrid'
        ? 'hybrid'
        : 'worker';
  const resolvedFee = resolveConfiguredActivationFee({
    accountType: feeType,
    countryCode: 'KE',
    isExistingActiveUser: false,
    config: feeConfig,
  });
  const effectiveFeeKes =
    resolvedFee.required && resolvedFee.amount > 0 ? resolvedFee.amount : ACTIVATION_FEE_KES;
  const effectiveFeeMinor = Math.round(effectiveFeeKes * 100);
  const effectiveCurrency = (resolvedFee.currency || ACTIVATION_CURRENCY).toUpperCase();

  const reference = buildActivationReference(params.uid);
  const callbackUrl = params.callbackUrl?.trim() || resolveActivationCallbackUrl(params.requestOrigin);
  const now = new Date().toISOString();

  const initRes = await paystackFetchJson('/transaction/initialize', {
    method: 'POST',
    body: {
      email: params.email.trim().toLowerCase(),
      amount: effectiveFeeMinor,
      currency: effectiveCurrency,
      reference,
      callback_url: callbackUrl,
      metadata: {
        firebaseUid: params.uid,
        accountType: params.accountType,
        purpose: ACTIVATION_PURPOSE,
        phone: params.phone.trim(),
        fullName: params.fullName.trim(),
      },
    },
  });

  const data =
    initRes.data.data && typeof initRes.data.data === 'object'
      ? (initRes.data.data as Record<string, unknown>)
      : {};
  const authorizationUrl = String(data.authorization_url || '').trim();
  const accessCode = String(data.access_code || '').trim();

  if (!initRes.ok || initRes.data.status !== true || !authorizationUrl) {
    throw new PaystackServiceError(
      initRes.status >= 400 && initRes.status < 600 ? initRes.status : 502,
      'PAYSTACK_INIT_FAILED',
      String(initRes.data.message || `Paystack checkout initialization failed (HTTP ${initRes.status}).`)
    );
  }

  const record: ActivationPaymentRecord = {
    reference,
    firebaseUid: params.uid,
    fullName: params.fullName.trim(),
    email: params.email.trim().toLowerCase(),
    phone: params.phone.trim(),
    accountType: params.accountType,
    purpose: ACTIVATION_PURPOSE,
    amountKes: effectiveFeeKes,
    amountMinor: effectiveFeeMinor,
    currency: effectiveCurrency,
    provider: 'paystack',
    status: 'pending',
    verificationStatus: 'pending',
    activationApplied: false,
    paystackTransactionId: null,
    authorizationUrl,
    accessCode: accessCode || null,
    channel: null,
    gatewayResponse: null,
    paidAt: null,
    verifiedAt: null,
    lastWebhookEvent: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.runTransaction(async (tx) => {
    const payRef = db.collection('activation_payments').doc(reference);
    tx.set(payRef, record);

    const userRef = db.collection('users').doc(params.uid);
    const uSnap = await tx.get(userRef);
    if (uSnap.exists) {
      const uData = uSnap.data() || {};
      if (uData.workplaceAccess !== true && String(uData.activationStatus || '') !== 'active') {
        tx.set(
          userRef,
          {
            activationStatus: 'pending',
            activationFee: effectiveFeeKes,
            activationCurrency: effectiveCurrency,
            workplaceAccess: false,
            activationPaymentReference: reference,
            updatedAt: now,
          },
          { merge: true }
        );
      }
    }

    const auditId = `faud_act_init_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    tx.set(db.collection('financial_audit_logs').doc(auditId), {
      auditId,
      actorUid: params.uid,
      actorEmail: params.email.trim().toLowerCase(),
      actorRole: params.accountType,
      action: 'ACTIVATION_PAYMENT_INITIALIZED',
      targetType: 'activation_payments',
      targetId: reference,
      reason: `One-time ${effectiveCurrency} ${effectiveFeeKes} ${params.accountType} workplace activation checkout initiated via Paystack API.`,
      metadata: {
        reference,
        amountKes: effectiveFeeKes,
        currency: effectiveCurrency,
        purpose: ACTIVATION_PURPOSE,
      },
      createdAt: now,
    });
  });

  return {
    alreadyActive: false,
    reference,
    authorizationUrl,
    accessCode,
    amountKes: effectiveFeeKes,
    currency: effectiveCurrency,
    payment: record,
  };
}

export async function verifyActivationTransaction(params: {
  reference: string;
  callerUid?: string;
  isAdmin?: boolean;
  webhookEvent?: string;
}): Promise<{
  verified: boolean;
  alreadyProcessed: boolean;
  status: 'success' | 'pending' | 'failed' | 'mismatch';
  message: string;
  payment?: ActivationPaymentRecord;
}> {
  const reference = params.reference.trim();
  if (!SAFE_REFERENCE_REGEX.test(reference)) {
    throw new PaystackServiceError(400, 'INVALID_REFERENCE', 'Invalid payment reference format.');
  }

  requirePaystackSecretKey();
  const db = requireAdminDbForActivationWrites();

  const payDocRef = db.collection('activation_payments').doc(reference);
  const existingSnap = await payDocRef.get();
  if (!existingSnap.exists) {
    throw new PaystackServiceError(404, 'PAYMENT_NOT_FOUND', 'Activation payment reference was not found.');
  }

  const existing = existingSnap.data() as ActivationPaymentRecord;
  if (params.callerUid && !params.isAdmin && existing.firebaseUid !== params.callerUid) {
    throw new PaystackServiceError(403, 'FORBIDDEN', 'You are not authorized to verify this payment reference.');
  }

  if (existing.status === 'success' && existing.activationApplied === true) {
    return {
      verified: true,
      alreadyProcessed: true,
      status: 'success',
      message: 'Workplace activation payment has already been verified and applied.',
      payment: existing,
    };
  }

  if (inFlightActivationLocks.has(reference)) {
    return {
      verified: false,
      alreadyProcessed: false,
      status: 'pending',
      message: 'Verification is currently in progress. Please refresh momentarily.',
      payment: existing,
    };
  }

  inFlightActivationLocks.add(reference);
  try {
    const verifyRes = await paystackFetchJson(
      `/transaction/verify/${encodeURIComponent(reference)}`,
      { method: 'GET' }
    );
    if (!verifyRes.ok || verifyRes.data.status !== true) {
      throw new PaystackServiceError(
        verifyRes.status >= 400 && verifyRes.status < 600 ? verifyRes.status : 502,
        'PAYSTACK_VERIFY_FAILED',
        String(verifyRes.data.message || `Paystack verification failed (HTTP ${verifyRes.status}).`)
      );
    }

    const txData =
      verifyRes.data.data && typeof verifyRes.data.data === 'object'
        ? (verifyRes.data.data as Record<string, unknown>)
        : {};

    const check = validateActivationVerificationData({
      paystackData: txData,
      expectedReference: reference,
      expectedAmountMinor: existing.amountMinor || ACTIVATION_FEE_MINOR,
      expectedCurrency: existing.currency || ACTIVATION_CURRENCY,
      expectedUid: existing.firebaseUid,
    });

    const now = new Date().toISOString();
    const channel = typeof txData.channel === 'string' ? txData.channel : null;
    const gatewayResponse = typeof txData.gateway_response === 'string' ? txData.gateway_response : null;
    const paystackTxId =
      typeof txData.id === 'number' || typeof txData.id === 'string' ? txData.id : null;
    const paidAt = typeof txData.paid_at === 'string' ? txData.paid_at : null;

    if (!check.ok) {
      const nextStatus: ActivationPaymentRecord['status'] =
        check.status === 'pending' ? 'pending' : 'failed';
      const nextVerificationStatus: ActivationPaymentRecord['verificationStatus'] =
        check.status === 'mismatch'
          ? 'mismatch'
          : check.status === 'failed'
            ? 'rejected'
            : 'pending';

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(payDocRef);
        const curr = snap.data() as ActivationPaymentRecord | undefined;
        if (curr && curr.activationApplied) {
          return;
        }
        tx.set(
          payDocRef,
          {
            status: nextStatus,
            verificationStatus: nextVerificationStatus,
            paystackTransactionId: paystackTxId,
            channel,
            gatewayResponse,
            lastError: check.reason,
            lastWebhookEvent: params.webhookEvent || curr?.lastWebhookEvent || null,
            updatedAt: now,
          },
          { merge: true }
        );
        if (check.status === 'mismatch' || check.status === 'failed') {
          const auditId = `faud_act_${check.status}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
          tx.set(db.collection('financial_audit_logs').doc(auditId), {
            auditId,
            actorUid: params.webhookEvent ? 'paystack_webhook' : params.callerUid || existing.firebaseUid,
            actorEmail: params.webhookEvent ? 'webhook@paystack.co' : existing.email,
            actorRole: params.webhookEvent ? 'gateway_webhook' : existing.accountType,
            action:
              check.status === 'mismatch'
                ? 'ACTIVATION_PAYMENT_VERIFICATION_MISMATCH'
                : 'ACTIVATION_PAYMENT_FAILED',
            targetType: 'activation_payments',
            targetId: reference,
            reason: check.reason,
            metadata: {
              reference,
              firebaseUid: existing.firebaseUid,
              paystackStatus: String(txData.status || ''),
              amount: txData.amount,
              currency: txData.currency,
            },
            createdAt: now,
          });
        }
      });

      const latestSnap = await payDocRef.get();
      return {
        verified: false,
        alreadyProcessed: false,
        status: check.status,
        message: check.reason,
        payment: latestSnap.data() as ActivationPaymentRecord,
      };
    }

    // Verified success — apply activation atomically and idempotently
    let wasAlreadyApplied = false;
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(payDocRef);
      const curr = snap.data() as ActivationPaymentRecord | undefined;
      if (curr && curr.activationApplied === true && curr.status === 'success') {
        wasAlreadyApplied = true;
        return;
      }

      tx.set(
        payDocRef,
        {
          status: 'success',
          verificationStatus: 'verified',
          activationApplied: true,
          paystackTransactionId: paystackTxId,
          channel,
          gatewayResponse,
          paidAt: paidAt || now,
          verifiedAt: now,
          lastError: null,
          lastWebhookEvent: params.webhookEvent || curr?.lastWebhookEvent || null,
          updatedAt: now,
        },
        { merge: true }
      );

      const userRef = db.collection('users').doc(existing.firebaseUid);
      const clientRef = db.collection('clients').doc(existing.firebaseUid);
      const [userSnap, clientSnap] = await Promise.all([tx.get(userRef), tx.get(clientRef)]);

      const verifiedFeeKes = Number(existing.amountKes || ACTIVATION_FEE_KES);
      const verifiedCurrency = String(existing.currency || ACTIVATION_CURRENCY).toUpperCase();
      const activationFields = {
        activationStatus: 'active',
        activationFee: verifiedFeeKes,
        activationCurrency: verifiedCurrency,
        workplaceAccess: true,
        activationPaymentReference: reference,
        activatedAt: FieldValue.serverTimestamp(),
        updatedAt: now,
      };

      if (userSnap.exists) {
        tx.set(userRef, activationFields, { merge: true });
      }
      if (clientSnap.exists) {
        tx.set(clientRef, activationFields, { merge: true });
      }

      const txDocRef = db.collection('transactions').doc(`act_${reference}`);
      tx.set(
        txDocRef,
        {
          transactionId: `act_${reference}`,
          userId: existing.firebaseUid,
          type: 'activation_fee',
          amountKes: verifiedFeeKes,
          platformFeeKes: verifiedFeeKes,
          currency: verifiedCurrency,
          status: 'verified',
          provider: 'paystack',
          providerRef: reference,
          externalTransactionId: paystackTxId !== null ? String(paystackTxId) : reference,
          purpose: ACTIVATION_PURPOSE,
          reconciled: true,
          createdAt: now,
          updatedAt: now,
        },
        { merge: true }
      );

      const auditId = `faud_act_ok_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      tx.set(db.collection('financial_audit_logs').doc(auditId), {
        auditId,
        actorUid: params.webhookEvent ? 'paystack_webhook' : params.callerUid || existing.firebaseUid,
        actorEmail: params.webhookEvent ? 'webhook@paystack.co' : existing.email,
        actorRole: params.webhookEvent ? 'gateway_webhook' : existing.accountType,
        action: 'WORKPLACE_ACTIVATION_VERIFIED',
        targetType: 'users',
        targetId: existing.firebaseUid,
        reason: `Verified Paystack activation payment (${reference}) of ${verifiedCurrency} ${verifiedFeeKes}.`,
        metadata: {
          reference,
          paystackTransactionId: paystackTxId,
          amountKes: verifiedFeeKes,
          currency: verifiedCurrency,
          channel,
          webhookEvent: params.webhookEvent || null,
        },
        createdAt: now,
      });
    });

    const updatedSnap = await payDocRef.get();
    return {
      verified: true,
      alreadyProcessed: wasAlreadyApplied,
      status: 'success',
      message: wasAlreadyApplied
        ? 'Workplace activation payment was already verified and applied.'
        : 'Payment verified. Your TaskPay workplace is now active.',
      payment: updatedSnap.data() as ActivationPaymentRecord,
    };
  } finally {
    inFlightActivationLocks.delete(reference);
  }
}

export async function getUserActivationStatus(params: {
  uid: string;
  idToken?: string;
}): Promise<{
  activationStatus: 'active' | 'pending';
  workplaceAccess: boolean;
  activationFee: number;
  activationCurrency: string;
  activationPaymentReference: string | null;
  activatedAt: string | null;
  latestPayment: ActivationPaymentRecord | null;
  paystack: ReturnType<typeof getPaystackPublicConfig>;
}> {
  const adminDb = tryGetAdminFirestore();
  let userDoc: Record<string, unknown> | null = null;
  let latestPayment: ActivationPaymentRecord | null = null;

  if (adminDb) {
    const [uSnap, pSnap] = await Promise.all([
      adminDb.collection('users').doc(params.uid).get(),
      adminDb
        .collection('activation_payments')
        .where('firebaseUid', '==', params.uid)
        .limit(20)
        .get()
        .catch(() => null),
    ]);
    userDoc = uSnap.exists ? (uSnap.data() as Record<string, unknown>) : null;
    if (pSnap && !pSnap.empty) {
      const items = pSnap.docs.map((d) => d.data() as ActivationPaymentRecord);
      items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      latestPayment = items[0] || null;
    }
  } else if (params.idToken) {
    userDoc = await firestoreGetDoc('users', params.uid, params.idToken).catch(() => null);
    const payments = await firestoreQueryByField(
      'activation_payments',
      'firebaseUid',
      'EQUAL',
      params.uid,
      params.idToken,
      20
    ).catch(() => []);
    if (payments.length > 0) {
      const sorted = payments.sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      latestPayment = sorted[0] as unknown as ActivationPaymentRecord;
    }
  }

  // Existing legitimate accounts without activationStatus/workplaceAccess remain accessible.
  const isExplicitlyLocked =
    String(userDoc?.activationStatus || '').toLowerCase() === 'pending' ||
    userDoc?.workplaceAccess === false;
  const activatedAtRaw = userDoc?.activatedAt;
  const activatedAt =
    typeof activatedAtRaw === 'string'
      ? activatedAtRaw
      : activatedAtRaw && typeof (activatedAtRaw as { toDate?: () => Date }).toDate === 'function'
        ? (activatedAtRaw as { toDate: () => Date }).toDate().toISOString()
        : null;

  return {
    activationStatus: isExplicitlyLocked ? 'pending' : 'active',
    workplaceAccess: !isExplicitlyLocked,
    activationFee: Number(userDoc?.activationFee ?? ACTIVATION_FEE_KES),
    activationCurrency: String(userDoc?.activationCurrency || ACTIVATION_CURRENCY),
    activationPaymentReference:
      typeof userDoc?.activationPaymentReference === 'string'
        ? userDoc.activationPaymentReference
        : latestPayment?.reference || null,
    activatedAt,
    latestPayment,
    paystack: getPaystackPublicConfig(),
  };
}

export async function processPaystackUnifiedWebhook(params: {
  rawBody: string;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ ok: boolean; status: number; message: string }> {
  const sig = verifyWebhookSignature({
    provider: 'paystack',
    rawBody: params.rawBody,
    headers: params.headers,
  });

  if (!sig.valid) {
    return { ok: false, status: 401, message: sig.reason };
  }

  const event = String(params.body.event || '').trim();
  const data =
    params.body.data && typeof params.body.data === 'object'
      ? (params.body.data as Record<string, unknown>)
      : {};
  const reference = String(data.reference || '').trim();
  const metadata =
    data.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, unknown>)
      : {};
  const purpose = String(metadata.purpose || '').trim();

  if (
    event === 'charge.success' &&
    (purpose === TASK_FUNDING_PURPOSE || reference.startsWith('SWAS-FND-'))
  ) {
    if (!reference) {
      return { ok: true, status: 200, message: 'Task funding webhook missing reference; ignored.' };
    }
    try {
      const result = await verifyTaskFundingTransaction({
        reference,
        webhookEvent: event,
      });
      await recordWebhookEventSafely({
        eventId: `${event}:${reference}:${String(data.id || '')}`,
        eventType: event,
        reference,
        processingStatus: result.alreadyProcessed ? 'duplicate' : result.verified ? 'processed' : result.status,
      });
      return {
        ok: true,
        status: 200,
        message: result.alreadyProcessed
          ? 'Duplicate task funding webhook ignored idempotently.'
          : result.message,
      };
    } catch (err) {
      const status = err instanceof PaystackServiceError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Task funding webhook handling failed.';
      if (status === 404) {
        return { ok: true, status: 202, message: 'Task funding reference not tracked in Firestore.' };
      }
      return { ok: false, status, message: msg };
    }
  }

  if (
    event === 'charge.success' &&
    (purpose === ACTIVATION_PURPOSE || reference.startsWith('TP-ACT-'))
  ) {
    if (!reference) {
      return { ok: true, status: 200, message: 'Charge webhook missing reference; ignored.' };
    }
    try {
      const result = await verifyActivationTransaction({
        reference,
        webhookEvent: event,
      });
      await recordWebhookEventSafely({
        eventId: `${event}:${reference}:${String(data.id || '')}`,
        eventType: event,
        reference,
        processingStatus: result.alreadyProcessed ? 'duplicate' : result.verified ? 'processed' : result.status,
      });
      return {
        ok: true,
        status: 200,
        message: result.alreadyProcessed
          ? 'Duplicate activation webhook ignored idempotently.'
          : result.message,
      };
    } catch (err) {
      const status = err instanceof PaystackServiceError ? err.status : 500;
      const msg = err instanceof Error ? err.message : 'Activation webhook handling failed.';
      if (status === 404) {
        return { ok: true, status: 202, message: 'Activation reference not tracked in Firestore.' };
      }
      return { ok: false, status, message: msg };
    }
  }

  if (event === 'transfer.success' || event === 'transfer.failed' || event === 'transfer.reversed') {
    const out = await processPayoutWebhook({
      provider: 'paystack',
      rawBody: params.rawBody,
      body: params.body,
      headers: params.headers,
    });
    await recordWebhookEventSafely({
      eventId: `${event}:${reference || String(data.transfer_code || '')}:${String(data.id || '')}`,
      eventType: event,
      reference: reference || String(data.transfer_code || ''),
      processingStatus: out.ok ? 'processed' : 'failed',
    });
    return out;
  }

  return { ok: true, status: 200, message: `Paystack event '${event || 'unknown'}' acknowledged.` };
}

async function recordWebhookEventSafely(params: {
  eventId: string;
  eventType: string;
  reference: string;
  processingStatus: string;
}): Promise<void> {
  const adminDb = tryGetAdminFirestore();
  if (!adminDb) return;
  try {
    const safeId = params.eventId.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 128);
    await adminDb
      .collection('payment_webhook_events')
      .doc(safeId)
      .set(
        {
          eventId: safeId,
          eventType: params.eventType,
          reference: params.reference,
          processingStatus: params.processingStatus,
          processedAt: new Date().toISOString(),
        },
        { merge: true }
      );
  } catch {
    // non-fatal audit write
  }
}

export async function getPaystackAvailableBalance(): Promise<{
  configured: boolean;
  environment: 'live' | 'test' | 'unconfigured';
  balances: Array<{ currency: string; balance: number; balanceMinor: number }>;
  fetchedAt: string;
}> {
  const pub = getPaystackPublicConfig();
  if (!pub.configured) {
    throw new PaystackServiceError(
      503,
      'PAYSTACK_NOT_CONFIGURED',
      'PAYSTACK_SECRET_KEY is not configured. Live Paystack balance cannot be retrieved.'
    );
  }
  const res = await paystackFetchJson('/balance', { method: 'GET' });
  if (!res.ok || res.data.status !== true) {
    throw new PaystackServiceError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      'PAYSTACK_BALANCE_FAILED',
      String(res.data.message || `Failed to retrieve Paystack balance (HTTP ${res.status}).`)
    );
  }
  const raw = Array.isArray(res.data.data)
    ? (res.data.data as Array<Record<string, unknown>>)
    : [];
  const balances = raw.map((item) => {
    const balanceMinor = Number(item.balance || 0);
    return {
      currency: String(item.currency || 'KES').toUpperCase(),
      balanceMinor,
      balance: Math.round(balanceMinor) / 100,
    };
  });
  return {
    configured: true,
    environment: pub.environment,
    balances,
    fetchedAt: new Date().toISOString(),
  };
}

export async function initializeTaskFundingTransaction(params: {
  taskId: string;
  clientUid: string;
  clientEmail: string;
  clientName: string;
  amountKes: number;
  requestOrigin?: string;
}): Promise<{
  reference: string;
  authorizationUrl: string;
  accessCode: string;
  amountKes: number;
  currency: string;
  taskId: string;
}> {
  requirePaystackSecretKey();
  const db = requireAdminDbForActivationWrites();
  const amountKes = Math.round(Number(params.amountKes || 0) * 100) / 100;
  if (!Number.isFinite(amountKes) || amountKes < 10) {
    throw new PaystackServiceError(400, 'INVALID_AMOUNT', 'Task funding amount must be at least KES 10.');
  }
  const taskSnap = await db.collection('tasks').doc(params.taskId).get();
  if (!taskSnap.exists) {
    throw new PaystackServiceError(404, 'TASK_NOT_FOUND', 'Task not found.');
  }
  const task = taskSnap.data() as Record<string, unknown>;
  if (String(task.clientId || '') !== params.clientUid) {
    throw new PaystackServiceError(403, 'FORBIDDEN', 'You can only fund tasks that belong to your account.');
  }
  const amountMinor = Math.round(amountKes * 100);
  const reference = `SWAS-FND-${params.taskId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const callbackUrl = resolveActivationCallbackUrl(params.requestOrigin);
  const now = new Date().toISOString();

  const initRes = await paystackFetchJson('/transaction/initialize', {
    method: 'POST',
    body: {
      email: params.clientEmail.trim().toLowerCase(),
      amount: amountMinor,
      currency: ACTIVATION_CURRENCY,
      reference,
      callback_url: callbackUrl,
      metadata: {
        firebaseUid: params.clientUid,
        taskId: params.taskId,
        purpose: TASK_FUNDING_PURPOSE,
        clientName: params.clientName,
      },
    },
  });
  const data =
    initRes.data.data && typeof initRes.data.data === 'object'
      ? (initRes.data.data as Record<string, unknown>)
      : {};
  const authorizationUrl = String(data.authorization_url || '').trim();
  const accessCode = String(data.access_code || '').trim();
  if (!initRes.ok || initRes.data.status !== true || !authorizationUrl) {
    throw new PaystackServiceError(
      initRes.status >= 400 && initRes.status < 600 ? initRes.status : 502,
      'PAYSTACK_INIT_FAILED',
      String(initRes.data.message || 'Paystack task funding initialization failed.')
    );
  }

  await db.collection('task_funding_payments').doc(reference).set({
    reference,
    taskId: params.taskId,
    taskTitle: String(task.title || params.taskId),
    clientUid: params.clientUid,
    clientEmail: params.clientEmail.trim().toLowerCase(),
    clientName: params.clientName,
    purpose: TASK_FUNDING_PURPOSE,
    amountKes,
    amountMinor,
    currency: ACTIVATION_CURRENCY,
    provider: 'paystack',
    status: 'pending',
    verificationStatus: 'pending',
    fundingApplied: false,
    authorizationUrl,
    accessCode: accessCode || null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    reference,
    authorizationUrl,
    accessCode,
    amountKes,
    currency: ACTIVATION_CURRENCY,
    taskId: params.taskId,
  };
}

export async function verifyTaskFundingTransaction(params: {
  reference: string;
  callerUid?: string;
  isAdmin?: boolean;
  webhookEvent?: string;
}): Promise<{
  verified: boolean;
  alreadyProcessed: boolean;
  status: 'success' | 'pending' | 'failed' | 'mismatch';
  message: string;
  taskId?: string;
  amountKes?: number;
}> {
  const reference = params.reference.trim();
  if (!SAFE_REFERENCE_REGEX.test(reference)) {
    throw new PaystackServiceError(400, 'INVALID_REFERENCE', 'Invalid payment reference format.');
  }
  requirePaystackSecretKey();
  const db = requireAdminDbForActivationWrites();
  const payRef = db.collection('task_funding_payments').doc(reference);
  const existingSnap = await payRef.get();
  if (!existingSnap.exists) {
    throw new PaystackServiceError(404, 'PAYMENT_NOT_FOUND', 'Task funding reference not found.');
  }
  const existing = existingSnap.data() as Record<string, unknown>;
  if (params.callerUid && !params.isAdmin && String(existing.clientUid || '') !== params.callerUid) {
    throw new PaystackServiceError(403, 'FORBIDDEN', 'Not authorized to verify this funding reference.');
  }
  if (existing.status === 'success' && existing.fundingApplied === true) {
    return {
      verified: true,
      alreadyProcessed: true,
      status: 'success',
      message: 'Task funding payment already verified and credited.',
      taskId: String(existing.taskId || ''),
      amountKes: Number(existing.amountKes || 0),
    };
  }

  const verifyRes = await paystackFetchJson(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: 'GET' }
  );
  if (!verifyRes.ok || verifyRes.data.status !== true) {
    throw new PaystackServiceError(
      verifyRes.status >= 400 && verifyRes.status < 600 ? verifyRes.status : 502,
      'PAYSTACK_VERIFY_FAILED',
      String(verifyRes.data.message || 'Paystack task funding verification failed.')
    );
  }
  const txData =
    verifyRes.data.data && typeof verifyRes.data.data === 'object'
      ? (verifyRes.data.data as Record<string, unknown>)
      : {};
  const meta =
    txData.metadata && typeof txData.metadata === 'object'
      ? (txData.metadata as Record<string, unknown>)
      : {};
  const txStatus = String(txData.status || '').toLowerCase();
  const txAmount = Number(txData.amount);
  const txCurrency = String(txData.currency || '').toUpperCase();
  const expectedMinor = Number(existing.amountMinor || 0);
  const now = new Date().toISOString();

  if (txStatus === 'pending' || txStatus === 'ongoing' || txStatus === 'processing') {
    await payRef.set({ status: 'pending', updatedAt: now }, { merge: true });
    return { verified: false, alreadyProcessed: false, status: 'pending', message: 'Task funding payment is still pending.' };
  }
  if (txStatus === 'failed' || txStatus === 'abandoned' || txStatus === 'reversed') {
    await payRef.set({ status: 'failed', verificationStatus: 'rejected', updatedAt: now }, { merge: true });
    return { verified: false, alreadyProcessed: false, status: 'failed', message: `Paystack reports '${txStatus}'. Task was not funded.` };
  }
  if (
    txStatus !== 'success' ||
    String(txData.reference || '') !== reference ||
    Math.round(txAmount) !== expectedMinor ||
    txCurrency !== String(existing.currency || 'KES').toUpperCase() ||
    String(meta.firebaseUid || '') !== String(existing.clientUid || '') ||
    String(meta.taskId || '') !== String(existing.taskId || '') ||
    String(meta.purpose || '') !== TASK_FUNDING_PURPOSE
  ) {
    await payRef.set({ status: 'failed', verificationStatus: 'mismatch', updatedAt: now }, { merge: true });
    return { verified: false, alreadyProcessed: false, status: 'mismatch', message: 'Task funding verification mismatch. Task was not funded.' };
  }

  let alreadyApplied = false;
  const taskId = String(existing.taskId || '');
  const amountKes = Number(existing.amountKes || 0);
  const clientUid = String(existing.clientUid || '');
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(payRef);
    const curr = snap.data() as Record<string, unknown> | undefined;
    if (curr?.fundingApplied === true) {
      alreadyApplied = true;
      return;
    }
    const taskDocRef = db.collection('tasks').doc(taskId);
    const taskSnap = await tx.get(taskDocRef);
    const taskData = (taskSnap.data() || {}) as Record<string, unknown>;
    const prevFunded = Number(taskData.fundedAmountKes || 0);
    const budget = Number(taskData.budgetKes || 0);
    const nextFunded = Math.round((prevFunded + amountKes) * 100) / 100;
    const fundingStatus = budget > 0 && nextFunded >= budget ? 'funded' : 'partially_funded';

    tx.set(payRef, {
      status: 'success',
      verificationStatus: 'verified',
      fundingApplied: true,
      paystackTransactionId: txData.id ?? null,
      verifiedAt: now,
      updatedAt: now,
      lastWebhookEvent: params.webhookEvent || null,
    }, { merge: true });

    if (taskSnap.exists) {
      tx.set(taskDocRef, { fundedAmountKes: nextFunded, fundingStatus, updatedAt: now }, { merge: true });
    }

    tx.set(db.collection('job_funding').doc(reference), {
      fundingId: reference,
      taskId,
      taskTitle: String(taskData.title || taskId),
      fundingSource: 'paystack',
      payerName: String(existing.clientName || clientUid),
      amountKes,
      currency: ACTIVATION_CURRENCY,
      providerRef: reference,
      status: 'verified',
      createdAt: now,
    });

    tx.set(db.collection('transactions').doc(`fnd_${reference}`), {
      transactionId: `fnd_${reference}`,
      userId: clientUid,
      taskId,
      type: 'client_payment',
      amountKes,
      platformFeeKes: 0,
      currency: ACTIVATION_CURRENCY,
      status: 'verified',
      provider: 'paystack',
      providerRef: reference,
      purpose: TASK_FUNDING_PURPOSE,
      reconciled: true,
      createdAt: now,
      updatedAt: now,
    });

    const auditId = `faud_fnd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    tx.set(db.collection('financial_audit_logs').doc(auditId), {
      auditId,
      actorUid: params.webhookEvent ? 'paystack_webhook' : params.callerUid || clientUid,
      actorEmail: String(existing.clientEmail || ''),
      actorRole: params.webhookEvent ? 'gateway_webhook' : 'client',
      action: 'TASK_FUNDING_VERIFIED',
      targetType: 'tasks',
      targetId: taskId,
      reason: `Verified Paystack task funding (${reference}) of KES ${amountKes}.`,
      metadata: { reference, taskId, amountKes, currency: ACTIVATION_CURRENCY },
      createdAt: now,
    });
  });

  return {
    verified: true,
    alreadyProcessed: alreadyApplied,
    status: 'success',
    message: alreadyApplied
      ? 'Task funding payment already processed.'
      : `Task funding of KES ${amountKes.toFixed(2)} verified and recorded.`,
    taskId,
    amountKes,
  };
}

export async function getAdminActivationPaymentsOverview(params: {
  idToken?: string;
  statusFilter?: string;
  roleFilter?: string;
  search?: string;
}): Promise<{
  totals: {
    totalAttempts: number;
    successful: number;
    pending: number;
    failed: number;
    totalRevenueKes: number;
  };
  payments: ActivationPaymentRecord[];
  auditLogs: Array<Record<string, unknown>>;
  config: ReturnType<typeof getPaystackPublicConfig>;
}> {
  const adminDb = tryGetAdminFirestore();
  let rawPayments: ActivationPaymentRecord[] = [];
  let rawAuditLogs: Array<Record<string, unknown>> = [];

  if (adminDb) {
    const [paySnap, auditSnap] = await Promise.all([
      adminDb.collection('activation_payments').limit(500).get().catch(() => null),
      adminDb.collection('financial_audit_logs').limit(300).get().catch(() => null),
    ]);
    if (paySnap) {
      rawPayments = paySnap.docs.map((d) => d.data() as ActivationPaymentRecord);
    }
    if (auditSnap) {
      rawAuditLogs = auditSnap.docs
        .map((d): Record<string, unknown> => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
        .filter((l) => String(l.action || '').includes('ACTIVATION'));
    }
  } else {
    const token = params.idToken || getCachedAdminIdToken() || undefined;
    if (token) {
      const [payDocs, auditDocs] = await Promise.all([
        firestoreListCollection('activation_payments', token, 500).catch(() => []),
        firestoreListCollection('financial_audit_logs', token, 300).catch(() => []),
      ]);
      rawPayments = payDocs as unknown as ActivationPaymentRecord[];
      rawAuditLogs = auditDocs.filter((l) => String(l.action || '').includes('ACTIVATION'));
    }
  }

  rawPayments.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  rawAuditLogs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const totals = {
    totalAttempts: rawPayments.length,
    successful: 0,
    pending: 0,
    failed: 0,
    totalRevenueKes: 0,
  };
  for (const p of rawPayments) {
    if (p.status === 'success' && p.verificationStatus === 'verified') {
      totals.successful += 1;
      totals.totalRevenueKes += Number(p.amountKes || 0);
    } else if (p.status === 'pending' || p.status === 'initialized') {
      totals.pending += 1;
    } else {
      totals.failed += 1;
    }
  }

  const filter = (params.statusFilter || 'all').toLowerCase();
  const roleFilter = (params.roleFilter || 'all').toLowerCase();
  const q = (params.search || '').trim().toLowerCase();

  const filtered = rawPayments.filter((p) => {
    if (roleFilter !== 'all' && String(p.accountType || '').toLowerCase() !== roleFilter) {
      return false;
    }
    if (filter !== 'all') {
      if (filter === 'pending' && p.status !== 'pending' && p.status !== 'initialized') return false;
      if (filter === 'failed' && p.status !== 'failed' && p.status !== 'abandoned') return false;
      if (filter === 'success' && p.status !== 'success') return false;
    }
    if (!q) return true;
    return [
      p.reference,
      p.fullName,
      p.email,
      p.phone,
      String(p.paystackTransactionId || ''),
      p.firebaseUid,
    ]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  return {
    totals,
    payments: filtered,
    auditLogs: rawAuditLogs.slice(0, 100),
    config: getPaystackPublicConfig(),
  };
}
