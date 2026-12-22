import crypto from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { getAdminApp, hasAdminIamCredentials } from '../firebaseAuth.ts';
import {
  firebaseConfig,
  getGatewayEnvCapabilities,
  serverConfig,
} from '../config.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  calculateConfiguredWithdrawalFee,
  getWithdrawalFeeSettings,
  type WithdrawalFeeCollectionMethod,
  type WithdrawalFeeSettingsConfig,
} from './financeFees.ts';
import {
  acquireSqlIdempotencyLock,
  listRecentSqlAuditLogs,
  listRecentSqlGatewayLogs,
  recordSqlFinancialAudit,
  recordSqlGatewayLog,
  recordSqlLedgerEntry,
  recordSqlReconciliationRun,
  updateSqlIdempotencyLockStatus,
} from '../../src/db/financeRepo.ts';
import {
  INSTITUTION_MAP,
  PAYOUT_INSTITUTIONS_CATALOG,
  resolveInstitutionAvailability,
  type PayoutInstitutionCatalogEntry,
} from '../../src/config/payoutInstitutions.ts';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import {
  DEFAULT_GATEWAY_SPECS,
  computeDestinationFingerprint,
  decryptDestinationPayload,
  encryptDestinationPayload,
  initiateGatewayPayout,
  maskDestinationIdentifier,
  queryGatewayPayoutStatus,
  testGatewayConnection,
  verifyPayoutDestination,
  verifyWebhookSignature,
  type EncryptedDestinationBlob,
  type GatewayCallTrace,
  type SupportedGatewayId,
} from './paymentGateways.ts';
import { getCachedAdminIdToken, triggerAutomaticWorkflowEmail } from './messaging.ts';
import type { AdminPrincipal } from '../middleware/auth.ts';
import type {
  AuthorizedWithdrawalDestination,
  ClientPayoutMethodRecord,
  ClientWithdrawalRequest,
  ClientWithdrawalStatus,
  FinancialSettingsConfig,
  PaymentGatewayRecord,
  PayoutInstitutionRecord,
  WithdrawalVerificationChecklist,
} from '../../src/types/admin.ts';

const inMemoryLocks = new Set<string>();
let lastSlaScanAtMs = 0;

export function createEmptyVerificationChecklist(): WithdrawalVerificationChecklist {
  return {
    confirmClientIdentity: false,
    verifyAccountHolderDetails: false,
    checkInstitutionAndDestination: false,
    verifyAvailableFunds: false,
    checkDuplicateRequests: false,
    confirmWithdrawalEligibility: false,
    completedCount: 0,
  };
}

export function generateUniqueWithdrawalReference(existingRefs: Set<string>): string {
  for (let i = 0; i < 16; i += 1) {
    const code = crypto.randomInt(100000, 999999);
    const candidate = `SWAS-WD-${code}`;
    if (!existingRefs.has(candidate)) {
      return candidate;
    }
  }
  return `SWAS-WD-${Date.now().toString().slice(-6)}`;
}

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
    const app = getAdminApp();
    return getFirestore(app, getDatabaseId());
  } catch {
    return null;
  }
}

async function readDocServer(
  collection: string,
  docId: string,
  idToken?: string
): Promise<Record<string, unknown> | null> {
  if (idToken) {
    return firestoreGetDoc(collection, docId, idToken);
  }
  const cached = getCachedAdminIdToken();
  if (cached) {
    try {
      return await firestoreGetDoc(collection, docId, cached);
    } catch {
      // fall through
    }
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    const snap = await adminDb.collection(collection).doc(docId).get();
    return snap.exists ? ({ id: snap.id, ...(snap.data() || {}) } as Record<string, unknown>) : null;
  }
  return firestoreGetDoc(collection, docId).catch(() => null);
}

async function writeDocServer(
  collection: string,
  docId: string,
  payload: Record<string, unknown>,
  idToken?: string
): Promise<Record<string, unknown>> {
  if (idToken) {
    return firestoreSetDoc(collection, docId, payload, idToken);
  }
  const cached = getCachedAdminIdToken();
  if (cached) {
    return firestoreSetDoc(collection, docId, payload, cached);
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    await adminDb.collection(collection).doc(docId).set(payload, { merge: true });
    return { id: docId, ...payload };
  }
  throw new Error(`Unable to persist ${collection}/${docId}: missing admin token.`);
}

async function patchDocServer(
  collection: string,
  docId: string,
  patch: Record<string, unknown>,
  idToken?: string
): Promise<Record<string, unknown>> {
  if (idToken) {
    return firestorePatchFields(collection, docId, patch, idToken);
  }
  const cached = getCachedAdminIdToken();
  if (cached) {
    return firestorePatchFields(collection, docId, patch, cached);
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    await adminDb.collection(collection).doc(docId).set(patch, { merge: true });
    return { id: docId, ...patch };
  }
  throw new Error(`Unable to patch ${collection}/${docId}: missing admin token.`);
}

async function listCollectionServer(
  collection: string,
  idToken?: string
): Promise<Record<string, unknown>[]> {
  if (idToken) {
    return firestoreListCollection(collection, idToken).catch(() => []);
  }
  const cached = getCachedAdminIdToken();
  if (cached) {
    try {
      return await firestoreListCollection(collection, cached);
    } catch {
      // fall through
    }
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    const snap = await adminDb.collection(collection).limit(300).get();
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
  }
  return [];
}

async function queryByFieldServer(
  collection: string,
  field: string,
  value: unknown,
  idToken?: string
): Promise<Record<string, unknown>[]> {
  if (idToken) {
    return firestoreQueryByField(collection, field, 'EQUAL', value, idToken);
  }
  const cached = getCachedAdminIdToken();
  if (cached) {
    return firestoreQueryByField(collection, field, 'EQUAL', value, cached);
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    const snap = await adminDb.collection(collection).where(field, '==', value).limit(200).get();
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
  }
  return [];
}

function roundMoney(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

export const DEFAULT_CLIENT_PAYOUT_SETTINGS: FinancialSettingsConfig = {
  settingId: 'client_payout_settings',
  minWithdrawalKes: 500,
  maxWithdrawalKes: 500000,
  dailyClientLimitKes: 1000000,
  defaultFeePercent: 1.0,
  defaultFixedFeeKes: 20,
  withdrawalsPaused: false,
  emergencyPauseReason: '',
  referralProgramEnabled: true,
  referralRewardUsd: 5,
  usdToKesRate: 0,
  usdToKesUpdatedAt: '',
  updatedAt: new Date(0).toISOString(),
};

export async function getClientPayoutSettings(idToken?: string): Promise<FinancialSettingsConfig> {
  const doc = await readDocServer('platform_settings', 'client_payout_settings', idToken).catch(
    () => null
  );
  const cfg = ((doc?.config || {}) as Record<string, unknown>) || {};
  return {
    settingId: 'client_payout_settings',
    minWithdrawalKes: Number(cfg.minWithdrawalKes ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.minWithdrawalKes),
    maxWithdrawalKes: Number(cfg.maxWithdrawalKes ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.maxWithdrawalKes),
    dailyClientLimitKes: Number(
      cfg.dailyClientLimitKes ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.dailyClientLimitKes
    ),
    defaultFeePercent: Number(
      cfg.defaultFeePercent ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.defaultFeePercent
    ),
    defaultFixedFeeKes: Number(
      cfg.defaultFixedFeeKes ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.defaultFixedFeeKes
    ),
    withdrawalsPaused: Boolean(cfg.withdrawalsPaused),
    emergencyPauseReason: String(cfg.emergencyPauseReason || ''),
    pausedByUid: cfg.pausedByUid ? String(cfg.pausedByUid) : undefined,
    pausedByEmail: cfg.pausedByEmail ? String(cfg.pausedByEmail) : undefined,
    pausedAt: cfg.pausedAt ? String(cfg.pausedAt) : undefined,
    referralProgramEnabled: cfg.referralProgramEnabled !== false,
    referralRewardUsd: Number(cfg.referralRewardUsd ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.referralRewardUsd ?? 5),
    usdToKesRate: Number(cfg.usdToKesRate ?? DEFAULT_CLIENT_PAYOUT_SETTINGS.usdToKesRate ?? 0),
    usdToKesUpdatedAt: cfg.usdToKesUpdatedAt ? String(cfg.usdToKesUpdatedAt) : undefined,
    updatedAt: String(doc?.updatedAt || DEFAULT_CLIENT_PAYOUT_SETTINGS.updatedAt),
    updatedByUid: doc?.updatedBy ? String(doc.updatedBy) : undefined,
  };
}

export async function saveClientPayoutSettings(
  admin: AdminPrincipal,
  updates: Partial<FinancialSettingsConfig>
): Promise<FinancialSettingsConfig> {
  const current = await getClientPayoutSettings(admin.idToken);
  const now = new Date().toISOString();
  const next: FinancialSettingsConfig = {
    ...current,
    ...updates,
    settingId: 'client_payout_settings',
    updatedAt: now,
    updatedByUid: admin.uid,
  };
  if (updates.usdToKesRate !== undefined) {
    next.usdToKesUpdatedAt = now;
  }
  if (updates.withdrawalsPaused === true && !current.withdrawalsPaused) {
    next.pausedByUid = admin.uid;
    next.pausedByEmail = admin.email;
    next.pausedAt = now;
  } else if (updates.withdrawalsPaused === false) {
    next.emergencyPauseReason = '';
  }

  await writeDocServer(
    'platform_settings',
    'client_payout_settings',
    {
      sectionId: 'client_payout_settings',
      config: {
        minWithdrawalKes: next.minWithdrawalKes,
        maxWithdrawalKes: next.maxWithdrawalKes,
        dailyClientLimitKes: next.dailyClientLimitKes,
        defaultFeePercent: next.defaultFeePercent,
        defaultFixedFeeKes: next.defaultFixedFeeKes,
        withdrawalsPaused: next.withdrawalsPaused,
        emergencyPauseReason: next.emergencyPauseReason || '',
        pausedByUid: next.pausedByUid || '',
        pausedByEmail: next.pausedByEmail || '',
        pausedAt: next.pausedAt || '',
        referralProgramEnabled: next.referralProgramEnabled !== false,
        referralRewardUsd: Number(next.referralRewardUsd ?? 5),
        usdToKesRate: Number(next.usdToKesRate ?? 0),
        usdToKesUpdatedAt: next.usdToKesUpdatedAt || '',
      },
      updatedBy: admin.uid,
      updatedAt: now,
    },
    admin.idToken
  );

  await appendClientFinancialAudit({
    actorUid: admin.uid,
    actorEmail: admin.email,
    actorRole: admin.role,
    action: updates.withdrawalsPaused !== undefined
      ? updates.withdrawalsPaused
        ? 'EMERGENCY_WITHDRAWALS_PAUSED'
        : 'EMERGENCY_WITHDRAWALS_RESUMED'
      : 'FINANCIAL_SETTINGS_UPDATED',
    targetType: 'platform_settings',
    targetId: 'client_payout_settings',
    reason: next.emergencyPauseReason || 'Updated financial withdrawal limits & fee rules',
    metadata: {
      minWithdrawalKes: next.minWithdrawalKes,
      maxWithdrawalKes: next.maxWithdrawalKes,
      withdrawalsPaused: next.withdrawalsPaused,
    },
    idToken: admin.idToken,
  });

  return next;
}

export async function listPaymentGateways(idToken?: string): Promise<PaymentGatewayRecord[]> {
  const capabilities = getGatewayEnvCapabilities();
  let storedDocs: Record<string, unknown>[] = [];
  if (idToken) {
    storedDocs = await firestoreListCollection('payment_gateways', idToken).catch(() => []);
  } else {
    for (const spec of DEFAULT_GATEWAY_SPECS) {
      const d = await readDocServer('payment_gateways', spec.gatewayId).catch(() => null);
      if (d) storedDocs.push(d);
    }
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const d of storedDocs) {
    byId.set(String(d.gatewayId || d.id), d);
  }

  const baseAppUrl = serverConfig.appUrl.replace(/\/+$/, '');

  return DEFAULT_GATEWAY_SPECS.map((spec) => {
    const cap = capabilities[spec.gatewayId];
    const doc = byId.get(spec.gatewayId);
    const configured = Boolean(cap?.configured);
    const enabled =
      spec.gatewayId === 'binance_payout'
        ? false
        : configured && (doc ? Boolean(doc.enabled) : false);
    const lastTestSuccess = doc ? Boolean(doc.lastTestSuccess) : false;
    const requestedEnv: 'sandbox' | 'production' =
      doc?.environment === 'production' && configured ? 'production' : cap?.environment || 'sandbox';

    let connectionStatus: PaymentGatewayRecord['connectionStatus'] = 'not_connected';
    if (!configured || spec.gatewayId === 'binance_payout') {
      connectionStatus = 'not_connected';
    } else if (!enabled) {
      connectionStatus = 'paused';
    } else if (doc?.lastTestSuccess === false && doc?.lastTestedAt) {
      connectionStatus = 'error';
    } else {
      connectionStatus = 'connected';
    }

    return {
      gatewayId: spec.gatewayId,
      name: spec.name,
      providerType: spec.providerType,
      environment: requestedEnv,
      enabled,
      configured,
      connectionStatus,
      missingEnvKeys: cap?.missingEnvKeys || [],
      supportedCountries: Array.isArray(doc?.supportedCountries)
        ? (doc.supportedCountries as string[])
        : spec.supportedCountries,
      supportedCurrencies: Array.isArray(doc?.supportedCurrencies)
        ? (doc.supportedCurrencies as string[])
        : spec.supportedCurrencies,
      feePercent: Number(doc?.feePercent ?? spec.feePercent),
      fixedFeeKes: Number(doc?.fixedFeeKes ?? spec.fixedFeeKes),
      minAmountKes: Number(doc?.minAmountKes ?? spec.minAmountKes),
      maxAmountKes: Number(doc?.maxAmountKes ?? spec.maxAmountKes),
      webhookUrl: `${baseAppUrl}/api/v1/webhooks/payouts/${spec.gatewayId}`,
      lastTestedAt: doc?.lastTestedAt ? String(doc.lastTestedAt) : undefined,
      lastTestSuccess,
      lastTestMessage: doc?.lastTestMessage ? String(doc.lastTestMessage) : undefined,
      updatedAt: String(doc?.updatedAt || new Date(0).toISOString()),
      updatedByUid: doc?.updatedByUid ? String(doc.updatedByUid) : undefined,
    };
  });
}

interface ResolvedInstitutionEntry extends PayoutInstitutionCatalogEntry {
  institutionActive: boolean;
  updatedAt?: string;
}

function compileRegexSafe(pattern: unknown, fallback: RegExp): RegExp {
  if (typeof pattern === 'string' && pattern.trim().length > 0 && pattern.trim().length <= 200) {
    try {
      return new RegExp(pattern.trim());
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function defaultPaymentMethodsForCategory(category: string): string[] {
  if (category === 'mobile_money') return ['Mobile Money Wallet'];
  if (category === 'bank') return ['Bank Account Transfer', 'EFT / RTGS'];
  if (category === 'aggregator') return ['Verified Bank / Wallet Transfer'];
  return ['Payout Transfer'];
}

export async function getResolvedInstitutionsCatalog(
  idToken?: string
): Promise<ResolvedInstitutionEntry[]> {
  const overrides = await listCollectionServer('payout_institutions', idToken).catch(() => []);
  const overrideMap = new Map(overrides.map((o) => [String(o.institutionId || o.id), o]));
  const builtInIds = new Set(PAYOUT_INSTITUTIONS_CATALOG.map((e) => e.institutionId));

  const mergedBuiltIns: ResolvedInstitutionEntry[] = PAYOUT_INSTITUTIONS_CATALOG.map((entry) => {
    const ov = overrideMap.get(entry.institutionId);
    const category =
      ov?.category === 'mobile_money' ||
      ov?.category === 'bank' ||
      ov?.category === 'aggregator' ||
      ov?.category === 'crypto'
        ? ov.category
        : entry.category;
    const supportedCountries =
      Array.isArray(ov?.supportedCountries) && ov.supportedCountries.length > 0
        ? ov.supportedCountries.map((c) => String(c).toUpperCase())
        : entry.supportedCountries;
    const supportedPaymentMethods =
      Array.isArray(ov?.supportedPaymentMethods) && ov.supportedPaymentMethods.length > 0
        ? ov.supportedPaymentMethods.map((m) => String(m))
        : entry.supportedPaymentMethods || defaultPaymentMethodsForCategory(category);
    const identifierPattern =
      typeof ov?.identifierPattern === 'string' && ov.identifierPattern.trim()
        ? ov.identifierPattern.trim()
        : entry.identifierRegex.source;

    return {
      ...entry,
      name: typeof ov?.name === 'string' && ov.name.trim() ? ov.name.trim() : entry.name,
      shortName:
        typeof ov?.shortName === 'string' && ov.shortName.trim()
          ? ov.shortName.trim()
          : entry.shortName,
      countryCode:
        typeof ov?.countryCode === 'string' && ov.countryCode.trim()
          ? ov.countryCode.trim().toUpperCase()
          : entry.countryCode,
      supportedCountries,
      category,
      gatewayId:
        typeof ov?.gatewayId === 'string' && ov.gatewayId.trim()
          ? (ov.gatewayId.trim() as PayoutInstitutionCatalogEntry['gatewayId'])
          : entry.gatewayId,
      defaultCurrency:
        typeof ov?.defaultCurrency === 'string' && ov.defaultCurrency.trim()
          ? ov.defaultCurrency.trim().toUpperCase()
          : entry.defaultCurrency,
      logoUrl:
        typeof ov?.logoUrl === 'string' && ov.logoUrl.trim() ? ov.logoUrl.trim() : entry.logoUrl,
      supportedPaymentMethods,
      requiresBankName:
        ov?.requiresBankName !== undefined ? Boolean(ov.requiresBankName) : entry.requiresBankName,
      requiresBankCode:
        ov?.requiresBankCode !== undefined ? Boolean(ov.requiresBankCode) : entry.requiresBankCode,
      requiresBranchCode:
        ov?.requiresBranchCode !== undefined
          ? Boolean(ov.requiresBranchCode)
          : entry.requiresBranchCode,
      requiresPhone:
        ov?.requiresPhone !== undefined ? Boolean(ov.requiresPhone) : entry.requiresPhone,
      requiresAccountNumber:
        ov?.requiresAccountNumber !== undefined
          ? Boolean(ov.requiresAccountNumber)
          : entry.requiresAccountNumber,
      accountHint:
        typeof ov?.accountHint === 'string' && ov.accountHint.trim()
          ? ov.accountHint.trim()
          : entry.accountHint,
      identifierPattern,
      identifierRegex: compileRegexSafe(ov?.identifierPattern, entry.identifierRegex),
      identifierExample:
        typeof ov?.identifierExample === 'string' && ov.identifierExample.trim()
          ? ov.identifierExample.trim()
          : entry.identifierExample,
      processingEta:
        typeof ov?.processingEta === 'string' && ov.processingEta.trim()
          ? ov.processingEta.trim()
          : entry.processingEta,
      description:
        typeof ov?.description === 'string' && ov.description.trim()
          ? ov.description.trim()
          : entry.description,
      minAmountKes: Number(ov?.minAmountKes ?? entry.minAmountKes),
      maxAmountKes: Number(ov?.maxAmountKes ?? entry.maxAmountKes),
      feePercent: Number(ov?.feePercent ?? entry.feePercent),
      fixedFeeKes: Number(ov?.fixedFeeKes ?? entry.fixedFeeKes),
      institutionActive: ov ? ov.active !== false : true,
      updatedAt: ov?.updatedAt ? String(ov.updatedAt) : undefined,
      isCustom: false,
    };
  });

  const customEntries: ResolvedInstitutionEntry[] = [];
  for (const ov of overrides) {
    const instId = String(ov.institutionId || ov.id || '').trim();
    if (!instId || builtInIds.has(instId)) continue;
    const category =
      ov.category === 'mobile_money' ||
      ov.category === 'bank' ||
      ov.category === 'aggregator' ||
      ov.category === 'crypto'
        ? ov.category
        : 'bank';
    const supportedCountries =
      Array.isArray(ov.supportedCountries) && ov.supportedCountries.length > 0
        ? ov.supportedCountries.map((c) => String(c).toUpperCase())
        : [String(ov.countryCode || 'KE').toUpperCase()];
    const fallbackRegex =
      category === 'mobile_money' ? /^\+?[0-9]{8,15}$/ : /^[A-Za-z0-9-]{4,32}$/;
    const identifierPattern =
      typeof ov.identifierPattern === 'string' && ov.identifierPattern.trim()
        ? ov.identifierPattern.trim()
        : fallbackRegex.source;

    customEntries.push({
      institutionId: instId,
      name: String(ov.name || instId),
      shortName: String(ov.shortName || ov.name || instId),
      countryCode: String(ov.countryCode || supportedCountries[0] || 'KE').toUpperCase(),
      supportedCountries,
      category,
      gatewayId: String(
        ov.gatewayId || (category === 'mobile_money' ? 'daraja_b2c' : 'bank_aggregator')
      ) as PayoutInstitutionCatalogEntry['gatewayId'],
      defaultCurrency: String(ov.defaultCurrency || 'KES').toUpperCase(),
      logoUrl: typeof ov.logoUrl === 'string' && ov.logoUrl.trim() ? ov.logoUrl.trim() : undefined,
      supportedPaymentMethods:
        Array.isArray(ov.supportedPaymentMethods) && ov.supportedPaymentMethods.length > 0
          ? ov.supportedPaymentMethods.map((m) => String(m))
          : defaultPaymentMethodsForCategory(category),
      requiresBankName: Boolean(ov.requiresBankName ?? category === 'bank'),
      requiresBankCode: Boolean(ov.requiresBankCode ?? category === 'bank'),
      requiresBranchCode: Boolean(ov.requiresBranchCode ?? false),
      requiresPhone: Boolean(ov.requiresPhone ?? category === 'mobile_money'),
      requiresAccountNumber: Boolean(ov.requiresAccountNumber ?? category !== 'mobile_money'),
      requiresPaybillOrTill: false,
      accountHint: String(
        ov.accountHint ||
          (category === 'mobile_money'
            ? 'Registered mobile money phone number with country code'
            : 'Registered commercial bank account number')
      ),
      identifierPattern,
      identifierRegex: compileRegexSafe(ov.identifierPattern, fallbackRegex),
      identifierExample: String(
        ov.identifierExample || (category === 'mobile_money' ? '254712345678' : '0123456789')
      ),
      supportsAccountVerification: false,
      brandPrimary: category === 'mobile_money' ? '#047857' : '#0F172A',
      brandAccent: '#10B981',
      minAmountKes: Number(ov.minAmountKes ?? 100),
      maxAmountKes: Number(ov.maxAmountKes ?? 500000),
      feePercent: Number(ov.feePercent ?? 1.0),
      fixedFeeKes: Number(ov.fixedFeeKes ?? 25),
      processingEta: String(ov.processingEta || 'Same business day after Finance approval'),
      description: String(
        ov.description || 'Organization-configured payout institution.'
      ),
      institutionActive: ov.active !== false,
      updatedAt: ov.updatedAt ? String(ov.updatedAt) : undefined,
      isCustom: true,
    });
  }

  return [...mergedBuiltIns, ...customEntries];
}

export async function listPayoutInstitutions(
  countryCode = 'KE',
  idToken?: string
): Promise<PayoutInstitutionRecord[]> {
  const [gateways, settings, entries] = await Promise.all([
    listPaymentGateways(idToken),
    getClientPayoutSettings(idToken),
    getResolvedInstitutionsCatalog(idToken),
  ]);
  const gatewayMap = new Map(gateways.map((g) => [g.gatewayId, g]));

  return entries.map((entry) => {
    const gw = gatewayMap.get(entry.gatewayId);
    const feePercent = Number(entry.feePercent ?? gw?.feePercent ?? 1.0);
    const fixedFeeKes = Number(entry.fixedFeeKes ?? gw?.fixedFeeKes ?? 25);

    const avail = resolveInstitutionAvailability({
      entry,
      countryCode,
      gatewayEnabled: Boolean(gw?.enabled),
      gatewayConfigured: Boolean(gw?.configured),
      gatewayTestPassed: Boolean(gw?.lastTestSuccess),
      gatewayStatusLabel: gw?.connectionStatus === 'paused' ? 'temporarily_unavailable' : gw?.connectionStatus,
      institutionActive: entry.institutionActive,
      withdrawalsPaused: settings.withdrawalsPaused,
    });

    return {
      institutionId: entry.institutionId,
      name: entry.name,
      shortName: entry.shortName,
      countryCode: entry.countryCode,
      supportedCountries: entry.supportedCountries,
      category: entry.category,
      gatewayId: entry.gatewayId,
      defaultCurrency: entry.defaultCurrency,
      logoUrl: entry.logoUrl,
      supportedPaymentMethods: entry.supportedPaymentMethods,
      availabilityStatus: avail.status,
      settlementMode: avail.settlementMode,
      canSelectForWithdrawal: avail.canSelectForWithdrawal,
      canSaveMethod: avail.canSaveMethod,
      availabilityReason: avail.reason,
      institutionActive: entry.institutionActive,
      minAmountKes: entry.minAmountKes,
      maxAmountKes: entry.maxAmountKes,
      feePercent,
      fixedFeeKes,
      processingEta: entry.processingEta,
      supportsAccountVerification: entry.supportsAccountVerification,
      requiresBankName: entry.requiresBankName,
      requiresBankCode: entry.requiresBankCode,
      requiresBranchCode: entry.requiresBranchCode,
      requiresPhone: entry.requiresPhone,
      requiresAccountNumber: entry.requiresAccountNumber,
      accountHint: entry.accountHint,
      identifierPattern: entry.identifierPattern || entry.identifierRegex.source,
      identifierExample: entry.identifierExample,
      description: entry.description,
      isCustom: entry.isCustom,
      updatedAt: entry.updatedAt,
    };
  });
}

export async function upsertAdminPayoutInstitution(
  admin: AdminPrincipal,
  payload: {
    institutionId: string;
    name?: string;
    shortName?: string;
    countryCode?: string;
    supportedCountries?: string[];
    category?: 'mobile_money' | 'bank' | 'aggregator';
    gatewayId?: string;
    defaultCurrency?: string;
    active?: boolean;
    feePercent?: number;
    fixedFeeKes?: number;
    minAmountKes?: number;
    maxAmountKes?: number;
    requiresBankName?: boolean;
    requiresBankCode?: boolean;
    requiresBranchCode?: boolean;
    requiresPhone?: boolean;
    requiresAccountNumber?: boolean;
    supportedPaymentMethods?: string[];
    accountHint?: string;
    identifierPattern?: string;
    identifierExample?: string;
    processingEta?: string;
    description?: string;
    logoUrl?: string;
  },
  isNew: boolean
): Promise<Record<string, unknown>> {
  const instId = payload.institutionId.trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(instId)) {
    throw new Error('Institution ID must be 2-64 letters, numbers, underscores, or hyphens.');
  }
  if (instId === 'binance_payout' && payload.active === true) {
    throw new Error('Binance payouts remain blocked unless licensed compliance integration is enabled.');
  }
  if (payload.identifierPattern !== undefined && payload.identifierPattern.trim()) {
    try {
      new RegExp(payload.identifierPattern.trim());
    } catch {
      throw new Error('Invalid identifier regular expression pattern.');
    }
  }

  const builtIn = INSTITUTION_MAP[instId];
  const existing = await readDocServer('payout_institutions', instId, admin.idToken).catch(() => null);
  if (isNew && (builtIn || existing)) {
    throw new Error(`An institution with ID '${instId}' already exists.`);
  }
  if (!isNew && !builtIn && !existing) {
    throw new Error(`Payout institution '${instId}' was not found.`);
  }

  const now = new Date().toISOString();
  const category =
    payload.category ||
    (existing?.category as 'mobile_money' | 'bank' | 'aggregator' | undefined) ||
    (builtIn?.category === 'crypto' ? 'aggregator' : builtIn?.category) ||
    'bank';

  const supportedCountries =
    Array.isArray(payload.supportedCountries) && payload.supportedCountries.length > 0
      ? payload.supportedCountries.map((c) => c.trim().toUpperCase()).filter(Boolean)
      : Array.isArray(existing?.supportedCountries) && existing.supportedCountries.length > 0
        ? (existing.supportedCountries as string[])
        : builtIn?.supportedCountries || [
            (payload.countryCode || String(existing?.countryCode || 'KE')).toUpperCase(),
          ];

  const primaryCountry =
    payload.countryCode?.trim().toUpperCase() ||
    String(existing?.countryCode || supportedCountries[0] || 'KE').toUpperCase();

  const docPayload: Record<string, unknown> = {
    institutionId: instId,
    name: payload.name?.trim() || String(existing?.name || builtIn?.name || instId),
    shortName:
      payload.shortName?.trim() ||
      String(existing?.shortName || builtIn?.shortName || payload.name?.trim() || instId),
    countryCode: primaryCountry,
    supportedCountries,
    category,
    gatewayId:
      payload.gatewayId?.trim() ||
      String(
        existing?.gatewayId ||
          builtIn?.gatewayId ||
          (category === 'mobile_money' ? 'daraja_b2c' : 'bank_aggregator')
      ),
    defaultCurrency:
      payload.defaultCurrency?.trim().toUpperCase() ||
      String(existing?.defaultCurrency || builtIn?.defaultCurrency || 'KES'),
    active:
      payload.active !== undefined
        ? payload.active
        : existing
          ? existing.active !== false
          : true,
    feePercent:
      payload.feePercent ?? Number(existing?.feePercent ?? builtIn?.feePercent ?? 1.0),
    fixedFeeKes:
      payload.fixedFeeKes ?? Number(existing?.fixedFeeKes ?? builtIn?.fixedFeeKes ?? 25),
    minAmountKes:
      payload.minAmountKes ?? Number(existing?.minAmountKes ?? builtIn?.minAmountKes ?? 100),
    maxAmountKes:
      payload.maxAmountKes ?? Number(existing?.maxAmountKes ?? builtIn?.maxAmountKes ?? 500000),
    requiresBankName:
      payload.requiresBankName ??
      (existing?.requiresBankName !== undefined
        ? Boolean(existing.requiresBankName)
        : builtIn?.requiresBankName ?? category === 'bank'),
    requiresBankCode:
      payload.requiresBankCode ??
      (existing?.requiresBankCode !== undefined
        ? Boolean(existing.requiresBankCode)
        : builtIn?.requiresBankCode ?? category === 'bank'),
    requiresBranchCode:
      payload.requiresBranchCode ??
      (existing?.requiresBranchCode !== undefined
        ? Boolean(existing.requiresBranchCode)
        : builtIn?.requiresBranchCode ?? false),
    requiresPhone:
      payload.requiresPhone ??
      (existing?.requiresPhone !== undefined
        ? Boolean(existing.requiresPhone)
        : builtIn?.requiresPhone ?? category === 'mobile_money'),
    requiresAccountNumber:
      payload.requiresAccountNumber ??
      (existing?.requiresAccountNumber !== undefined
        ? Boolean(existing.requiresAccountNumber)
        : builtIn?.requiresAccountNumber ?? category !== 'mobile_money'),
    supportedPaymentMethods:
      Array.isArray(payload.supportedPaymentMethods) && payload.supportedPaymentMethods.length > 0
        ? payload.supportedPaymentMethods.map((m) => m.trim()).filter(Boolean)
        : Array.isArray(existing?.supportedPaymentMethods) &&
            existing.supportedPaymentMethods.length > 0
          ? (existing.supportedPaymentMethods as string[])
          : defaultPaymentMethodsForCategory(category),
    accountHint:
      payload.accountHint?.trim() ||
      String(
        existing?.accountHint ||
          builtIn?.accountHint ||
          'Enter registered payout account or mobile money number'
      ),
    identifierPattern:
      payload.identifierPattern?.trim() ||
      String(
        existing?.identifierPattern ||
          builtIn?.identifierRegex.source ||
          (category === 'mobile_money' ? '^\\+?[0-9]{8,15}$' : '^[A-Za-z0-9-]{4,32}$')
      ),
    identifierExample:
      payload.identifierExample?.trim() ||
      String(
        existing?.identifierExample ||
          builtIn?.identifierExample ||
          (category === 'mobile_money' ? '254712345678' : '0123456789')
      ),
    processingEta:
      payload.processingEta?.trim() ||
      String(
        existing?.processingEta || builtIn?.processingEta || 'Same business day after approval'
      ),
    description:
      payload.description?.trim() ||
      String(
        existing?.description || builtIn?.description || 'Organization-configured payout channel.'
      ),
    logoUrl:
      payload.logoUrl !== undefined
        ? payload.logoUrl.trim()
        : String(existing?.logoUrl || builtIn?.logoUrl || ''),
    isCustom: !builtIn,
    updatedAt: now,
    updatedByUid: admin.uid,
  };

  const saved = await writeDocServer('payout_institutions', instId, docPayload, admin.idToken);

  await appendClientFinancialAudit({
    actorUid: admin.uid,
    actorEmail: admin.email,
    actorRole: admin.role,
    action: isNew ? 'PAYOUT_INSTITUTION_REGISTERED' : 'PAYOUT_INSTITUTION_UPDATED',
    targetType: 'payout_institutions',
    targetId: instId,
    newStatus: docPayload.active ? 'active' : 'disabled',
    metadata: {
      supportedCountries,
      minAmountKes: docPayload.minAmountKes,
      maxAmountKes: docPayload.maxAmountKes,
    },
    idToken: admin.idToken,
  });

  return saved;
}

const ALLOWED_LOGO_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
]);

export async function saveInstitutionLogo(
  admin: AdminPrincipal,
  params: {
    institutionId: string;
    fileName: string;
    mimeType: string;
    dataBase64: string;
  }
): Promise<{ institutionId: string; logoUrl: string; mimeType: string; sizeBytes: number }> {
  const instId = params.institutionId.trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(instId)) {
    throw new Error('Invalid institution ID for logo upload.');
  }
  const mime = params.mimeType.trim().toLowerCase();
  if (!ALLOWED_LOGO_MIMES.has(mime)) {
    throw new Error('Logo must be a PNG, JPEG, WebP, or SVG image file.');
  }

  const rawB64 = params.dataBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const buf = Buffer.from(rawB64, 'base64');
  if (buf.length < 32) {
    throw new Error('Uploaded logo image appears empty or invalid.');
  }
  if (buf.length > 256 * 1024) {
    throw new Error('Logo file exceeds 256 KB limit. Please resize or compress the image.');
  }

  if (mime === 'image/svg+xml') {
    const svgText = buf.toString('utf8');
    if (
      /<script|javascript:|onload\s*=|onerror\s*=|onclick\s*=|onmouseover\s*=|<foreignObject|<iframe|<embed/i.test(
        svgText
      )
    ) {
      throw new Error('SVG logo contains disallowed executable attributes or tags.');
    }
  }

  const now = new Date().toISOString();
  await writeDocServer(
    'institution_logos',
    instId,
    {
      institutionId: instId,
      mimeType: mime,
      fileName: params.fileName.trim().slice(0, 120) || `${instId}.png`,
      dataBase64: rawB64,
      sizeBytes: buf.length,
      updatedByUid: admin.uid,
      updatedAt: now,
    },
    admin.idToken
  );

  const logoUrl = `/api/v1/public/institution-logos/${encodeURIComponent(instId)}?v=${Date.now()}`;
  const builtIn = INSTITUTION_MAP[instId];
  const existing = await readDocServer('payout_institutions', instId, admin.idToken).catch(() => null);
  if (existing) {
    await patchDocServer(
      'payout_institutions',
      instId,
      { logoUrl, updatedAt: now, updatedByUid: admin.uid },
      admin.idToken
    );
  } else if (builtIn) {
    await upsertAdminPayoutInstitution(admin, { institutionId: instId, logoUrl }, false);
  }

  await appendClientFinancialAudit({
    actorUid: admin.uid,
    actorEmail: admin.email,
    actorRole: admin.role,
    action: 'INSTITUTION_LOGO_UPLOADED',
    targetType: 'institution_logos',
    targetId: instId,
    metadata: { mimeType: mime, sizeBytes: buf.length },
    idToken: admin.idToken,
  });

  return { institutionId: instId, logoUrl, mimeType: mime, sizeBytes: buf.length };
}

export async function getInstitutionLogo(
  institutionId: string
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  const instId = institutionId.trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(instId)) return null;
  const doc = await readDocServer('institution_logos', instId).catch(() => null);
  if (!doc || !doc.dataBase64) return null;
  const mimeType = String(doc.mimeType || 'image/png');
  const buffer = Buffer.from(String(doc.dataBase64), 'base64');
  return { mimeType, buffer };
}

async function persistGatewayTrace(trace: GatewayCallTrace, meta: {
  institutionId?: string;
  withdrawalId?: string;
  transactionId?: string;
  idToken?: string;
}) {
  const logId = `gwlog_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  await recordSqlGatewayLog({
    logId,
    gatewayId: trace.gatewayId,
    institutionId: meta.institutionId,
    withdrawalId: meta.withdrawalId,
    transactionId: meta.transactionId,
    environment: trace.environment,
    operation: trace.operation,
    httpMethod: trace.httpMethod,
    endpoint: trace.endpoint,
    httpStatus: trace.httpStatus,
    success: trace.success,
    providerReference: trace.providerReference,
    errorCode: trace.errorCode,
    errorMessage: trace.errorMessage,
    requestSummary: trace.requestSummary,
    responseSummary: trace.responseSummary,
  });

  await writeDocServer(
    'gateway_logs',
    logId,
    {
      logId,
      gatewayId: trace.gatewayId,
      institutionId: meta.institutionId || '',
      withdrawalId: meta.withdrawalId || '',
      transactionId: meta.transactionId || '',
      environment: trace.environment,
      operation: trace.operation,
      httpMethod: trace.httpMethod,
      endpoint: trace.endpoint,
      httpStatus: trace.httpStatus || 0,
      success: trace.success,
      providerReference: trace.providerReference || '',
      errorCode: trace.errorCode || '',
      errorMessage: trace.errorMessage || '',
      requestSummary: trace.requestSummary,
      responseSummary: trace.responseSummary,
      createdAt: now,
    },
    meta.idToken
  ).catch(() => undefined);
}

export async function appendClientFinancialAudit(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  ipAddress?: string;
  metadata?: Record<string, unknown>;
  idToken?: string;
}) {
  const auditId = `faud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  await recordSqlFinancialAudit({
    auditId,
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId,
    previousStatus: params.previousStatus,
    newStatus: params.newStatus,
    reason: params.reason,
    ipAddress: params.ipAddress,
    metadata: params.metadata,
  });

  await writeDocServer(
    'financial_audit_logs',
    auditId,
    {
      auditId,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      previousStatus: params.previousStatus || '',
      newStatus: params.newStatus || '',
      reason: params.reason || '',
      metadata: params.metadata || {},
      createdAt: now,
    },
    params.idToken
  ).catch(() => undefined);
}

async function appendLedgerEntry(params: {
  ownerUid: string;
  ownerEmail?: string;
  ownerRole: 'client' | 'worker' | 'platform';
  withdrawalId?: string;
  transactionId?: string;
  entryType:
    | 'withdrawal_reservation'
    | 'withdrawal_release'
    | 'withdrawal_payout_settled'
    | 'platform_fee'
    | 'manual_reconciliation_adjustment';
  direction: 'debit' | 'credit' | 'reserve' | 'release' | 'fee';
  currency: string;
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  balanceBeforeKes: number;
  balanceAfterKes: number;
  reservedBeforeKes: number;
  reservedAfterKes: number;
  institutionId?: string;
  gatewayId?: string;
  providerReference?: string;
  description: string;
  idToken?: string;
}) {
  const entryId = `led_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  await recordSqlLedgerEntry({
    entryId,
    ownerUid: params.ownerUid,
    ownerEmail: params.ownerEmail,
    ownerRole: params.ownerRole,
    withdrawalId: params.withdrawalId,
    transactionId: params.transactionId,
    entryType: params.entryType,
    direction: params.direction,
    currency: params.currency,
    grossAmount: params.grossAmountKes,
    feeAmount: params.feeAmountKes,
    netAmount: params.netAmountKes,
    balanceBefore: params.balanceBeforeKes,
    balanceAfter: params.balanceAfterKes,
    reservedBefore: params.reservedBeforeKes,
    reservedAfter: params.reservedAfterKes,
    institutionId: params.institutionId,
    gatewayId: params.gatewayId,
    providerReference: params.providerReference,
    description: params.description,
  });

  await writeDocServer(
    'financial_ledger',
    entryId,
    {
      entryId,
      ownerUid: params.ownerUid,
      ownerRole: params.ownerRole,
      withdrawalId: params.withdrawalId || '',
      transactionId: params.transactionId || '',
      entryType: params.entryType,
      direction: params.direction,
      currency: params.currency,
      grossAmountKes: roundMoney(params.grossAmountKes),
      feeAmountKes: roundMoney(params.feeAmountKes),
      netAmountKes: roundMoney(params.netAmountKes),
      balanceBeforeKes: roundMoney(params.balanceBeforeKes),
      balanceAfterKes: roundMoney(params.balanceAfterKes),
      reservedBeforeKes: roundMoney(params.reservedBeforeKes),
      reservedAfterKes: roundMoney(params.reservedAfterKes),
      institutionId: params.institutionId || '',
      gatewayId: params.gatewayId || '',
      providerReference: params.providerReference || '',
      description: params.description,
      createdAt: now,
    },
    params.idToken
  ).catch(() => undefined);
}

function sanitizeMethodForView(doc: Record<string, unknown>): ClientPayoutMethodRecord {
  return {
    methodId: String(doc.methodId || doc.id),
    clientUid: String(doc.clientUid || ''),
    clientEmail: doc.clientEmail ? String(doc.clientEmail) : undefined,
    countryCode: String(doc.countryCode || 'KE'),
    institutionId: String(doc.institutionId || ''),
    institutionName: String(doc.institutionName || ''),
    gatewayId: String(doc.gatewayId || ''),
    currency: String(doc.currency || 'KES'),
    category: (doc.category as ClientPayoutMethodRecord['category']) || 'mobile_money',
    accountHolderName: String(doc.accountHolderName || ''),
    maskedIdentifier: String(doc.maskedIdentifier || ''),
    lastFour: String(doc.lastFour || ''),
    bankName: doc.bankName ? String(doc.bankName) : undefined,
    bankCode: doc.bankCode ? String(doc.bankCode) : undefined,
    branchCode: doc.branchCode ? String(doc.branchCode) : undefined,
    isDefault: Boolean(doc.isDefault),
    verificationStatus:
      (doc.verificationStatus as ClientPayoutMethodRecord['verificationStatus']) || 'unverified',
    verifiedAccountName: doc.verifiedAccountName ? String(doc.verifiedAccountName) : undefined,
    verificationNote: doc.verificationNote ? String(doc.verificationNote) : undefined,
    reverificationRequired: Boolean(doc.reverificationRequired),
    lastVerifiedAt: doc.lastVerifiedAt ? String(doc.lastVerifiedAt) : undefined,
    status: (doc.status as ClientPayoutMethodRecord['status']) || 'active',
    createdAt: String(doc.createdAt || ''),
    updatedAt: String(doc.updatedAt || ''),
  };
}

export async function listClientPayoutMethods(
  clientUid: string,
  idToken?: string
): Promise<ClientPayoutMethodRecord[]> {
  const docs = await queryByFieldServer('client_payout_methods', 'clientUid', clientUid, idToken);
  return docs
    .filter((d) => String(d.status || 'active') !== 'archived')
    .map(sanitizeMethodForView)
    .sort((a, b) => (a.isDefault === b.isDefault ? b.updatedAt.localeCompare(a.updatedAt) : a.isDefault ? -1 : 1));
}

export async function createClientPayoutMethod(params: {
  clientUid: string;
  clientEmail: string;
  idToken: string;
  countryCode: string;
  institutionId: string;
  identifier: string;
  accountHolderName: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  setAsDefault?: boolean;
}): Promise<ClientPayoutMethodRecord> {
  const catalog = await getResolvedInstitutionsCatalog(params.idToken);
  const catalogEntry = catalog.find((e) => e.institutionId === params.institutionId);
  if (!catalogEntry) {
    throw new Error('Selected payout institution is not recognized.');
  }
  if (catalogEntry.institutionId === 'binance_payout') {
    throw new Error(catalogEntry.blockedReason || 'Binance payouts are currently disabled.');
  }
  if (!catalogEntry.institutionActive) {
    throw new Error(`${catalogEntry.name} is currently disabled by Finance Administration.`);
  }
  if (!catalogEntry.supportedCountries.includes(params.countryCode)) {
    throw new Error(`${catalogEntry.name} does not support payouts in ${params.countryCode}.`);
  }

  const cleanId = params.identifier.replace(/\s+/g, '').trim();
  if (!catalogEntry.identifierRegex.test(cleanId)) {
    throw new Error(
      `Invalid destination format for ${catalogEntry.name}. Expected example: ${catalogEntry.identifierExample}.`
    );
  }
  if (catalogEntry.requiresBankCode && !params.bankCode?.trim()) {
    throw new Error(`Bank code is required for ${catalogEntry.name}.`);
  }

  const fingerprint = computeDestinationFingerprint(
    params.countryCode,
    params.institutionId,
    cleanId
  );
  const existingMethods = await queryByFieldServer(
    'client_payout_methods',
    'clientUid',
    params.clientUid,
    params.idToken
  );
  const duplicate = existingMethods.find(
    (m) => String(m.status || 'active') !== 'archived' && m.destinationFingerprint === fingerprint
  );
  if (duplicate) {
    throw new Error('This payout destination is already saved to your account.');
  }

  const { masked, lastFour } = maskDestinationIdentifier(cleanId, catalogEntry.category);
  const encryptedBlob = encryptDestinationPayload({
    identifier: cleanId,
    accountHolderName: params.accountHolderName.trim(),
    countryCode: params.countryCode,
    institutionId: params.institutionId,
    bankName: params.bankName?.trim() || catalogEntry.name,
    bankCode: params.bankCode?.trim(),
    branchCode: params.branchCode?.trim(),
    currency: catalogEntry.defaultCurrency,
  });

  const gateways = await listPaymentGateways(params.idToken);
  const gw = gateways.find((g) => g.gatewayId === catalogEntry.gatewayId);
  let verificationStatus: ClientPayoutMethodRecord['verificationStatus'] = 'unverified';
  let verifiedAccountName: string | undefined;
  let verificationNote = 'Saved and validated against institutional format rules.';
  let lastVerifiedAt: string | undefined;

  if (catalogEntry.supportsAccountVerification && gw?.configured) {
    const verifyRes = await verifyPayoutDestination({
      gatewayId: catalogEntry.gatewayId,
      environment: gw.environment,
      countryCode: params.countryCode,
      identifier: cleanId,
      bankCode: params.bankCode?.trim(),
    });
    if (verifyRes.trace) {
      await persistGatewayTrace(verifyRes.trace, {
        institutionId: catalogEntry.institutionId,
        idToken: params.idToken,
      });
    }
    if (verifyRes.verified) {
      verificationStatus = 'verified';
      verifiedAccountName = verifyRes.accountName;
      verificationNote = verifyRes.message;
      lastVerifiedAt = new Date().toISOString();
    } else if (verifyRes.supported) {
      verificationStatus = 'pending';
      verificationNote = verifyRes.message;
    }
  }

  const now = new Date().toISOString();
  const methodId = `pm_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const isDefault =
    Boolean(params.setAsDefault) ||
    existingMethods.filter((m) => String(m.status || 'active') !== 'archived').length === 0;

  if (isDefault) {
    for (const prev of existingMethods) {
      if (prev.isDefault && prev.methodId) {
        await patchDocServer(
          'client_payout_methods',
          String(prev.methodId),
          { isDefault: false, updatedAt: now },
          params.idToken
        ).catch(() => undefined);
      }
    }
  }

  const docPayload: Record<string, unknown> = {
    methodId,
    clientUid: params.clientUid,
    clientEmail: params.clientEmail,
    countryCode: params.countryCode,
    institutionId: params.institutionId,
    institutionName: catalogEntry.name,
    gatewayId: catalogEntry.gatewayId,
    currency: catalogEntry.defaultCurrency,
    category: catalogEntry.category,
    accountHolderName: params.accountHolderName.trim(),
    maskedIdentifier: masked,
    lastFour,
    destinationFingerprint: fingerprint,
    encryptedDestination: encryptedBlob,
    bankName: params.bankName?.trim() || catalogEntry.name,
    bankCode: params.bankCode?.trim() || '',
    branchCode: params.branchCode?.trim() || '',
    isDefault,
    verificationStatus,
    verifiedAccountName: verifiedAccountName || '',
    verificationNote,
    reverificationRequired: false,
    lastVerifiedAt: lastVerifiedAt || '',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  await writeDocServer('client_payout_methods', methodId, docPayload, params.idToken);

  await appendClientFinancialAudit({
    actorUid: params.clientUid,
    actorEmail: params.clientEmail,
    actorRole: 'client',
    action: 'PAYOUT_METHOD_CREATED',
    targetType: 'client_payout_methods',
    targetId: methodId,
    newStatus: verificationStatus,
    metadata: {
      institutionId: params.institutionId,
      countryCode: params.countryCode,
      maskedIdentifier: masked,
    },
    idToken: params.idToken,
  });

  return sanitizeMethodForView(docPayload);
}

export async function updateClientPayoutMethod(params: {
  methodId: string;
  clientUid: string;
  clientEmail: string;
  idToken: string;
  authTimeSeconds?: number;
  reverificationConfirmed?: boolean;
  accountHolderName?: string;
  identifier?: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  setAsDefault?: boolean;
}): Promise<ClientPayoutMethodRecord> {
  const existing = await readDocServer('client_payout_methods', params.methodId, params.idToken);
  if (!existing || existing.clientUid !== params.clientUid || existing.status === 'archived') {
    throw new Error('Payout method not found.');
  }

  const isEditingDestination = Boolean(
    params.identifier || params.accountHolderName || params.bankCode || params.branchCode
  );
  if (isEditingDestination) {
    const clientWithdrawals = await queryByFieldServer(
      'client_withdrawal_requests',
      'clientUid',
      params.clientUid,
      params.idToken
    ).catch(() => []);
    const activeWithdrawal = clientWithdrawals.find(
      (w) =>
        w.payoutMethodId === params.methodId &&
        ['pending', 'pending_verification', 'under_review', 'approved', 'processing'].includes(
          String(w.status || '')
        )
    );
    if (activeWithdrawal) {
      const refLabel = String(activeWithdrawal.withdrawalReference || activeWithdrawal.withdrawalId || '');
      throw new Error(
        `Cannot modify payout destination while withdrawal ${refLabel} is '${String(activeWithdrawal.status)}'. Approved or pending withdrawal destinations are locked for financial integrity.`
      );
    }
  }
  if (isEditingDestination && existing.verificationStatus === 'verified') {
    const authAgeSec = params.authTimeSeconds
      ? Math.floor(Date.now() / 1000) - params.authTimeSeconds
      : 9999;
    if (!params.reverificationConfirmed && authAgeSec > 900) {
      throw new Error(
        'Re-verification required before modifying a previously verified payout destination. Please confirm your session re-verification.'
      );
    }
  }

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: now };

  if (params.setAsDefault === true) {
    const allMethods = await queryByFieldServer(
      'client_payout_methods',
      'clientUid',
      params.clientUid,
      params.idToken
    );
    for (const m of allMethods) {
      if (m.methodId !== params.methodId && m.isDefault) {
        await patchDocServer(
          'client_payout_methods',
          String(m.methodId),
          { isDefault: false, updatedAt: now },
          params.idToken
        ).catch(() => undefined);
      }
    }
    patch.isDefault = true;
  }

  if (isEditingDestination) {
    const catalog = await getResolvedInstitutionsCatalog(params.idToken);
    const catalogEntry = catalog.find((e) => e.institutionId === String(existing.institutionId));
    const decrypted = existing.encryptedDestination
      ? decryptDestinationPayload(existing.encryptedDestination as EncryptedDestinationBlob)
      : null;
    const nextIdentifier = (params.identifier || decrypted?.identifier || '').replace(/\s+/g, '').trim();
    if (!catalogEntry || !catalogEntry.identifierRegex.test(nextIdentifier)) {
      throw new Error('Updated payout account identifier does not match institutional requirements.');
    }
    const nextHolder = (params.accountHolderName || String(existing.accountHolderName)).trim();
    const { masked, lastFour } = maskDestinationIdentifier(nextIdentifier, catalogEntry.category);
    const fingerprint = computeDestinationFingerprint(
      String(existing.countryCode),
      String(existing.institutionId),
      nextIdentifier
    );

    const existingList = await queryByFieldServer(
      'client_payout_methods',
      'clientUid',
      params.clientUid,
      params.idToken
    );
    const dup = existingList.find(
      (m) =>
        m.methodId !== params.methodId &&
        String(m.status || 'active') !== 'archived' &&
        m.destinationFingerprint === fingerprint
    );
    if (dup) {
      throw new Error('Another saved payout method already uses this destination identifier.');
    }

    patch.accountHolderName = nextHolder;
    patch.maskedIdentifier = masked;
    patch.lastFour = lastFour;
    patch.destinationFingerprint = fingerprint;
    patch.bankName = params.bankName?.trim() || String(existing.bankName || catalogEntry.name);
    patch.bankCode = params.bankCode?.trim() ?? String(existing.bankCode || '');
    patch.branchCode = params.branchCode?.trim() ?? String(existing.branchCode || '');
    patch.encryptedDestination = encryptDestinationPayload({
      identifier: nextIdentifier,
      accountHolderName: nextHolder,
      countryCode: String(existing.countryCode),
      institutionId: String(existing.institutionId),
      bankName: String(patch.bankName),
      bankCode: String(patch.bankCode),
      branchCode: String(patch.branchCode),
      currency: String(existing.currency),
    });
    patch.verificationStatus = 'unverified';
    patch.reverificationRequired = false;
    patch.verificationNote = 'Destination modified; verification reset until re-checked.';
  }

  const updated = await patchDocServer('client_payout_methods', params.methodId, patch, params.idToken);

  await appendClientFinancialAudit({
    actorUid: params.clientUid,
    actorEmail: params.clientEmail,
    actorRole: 'client',
    action: isEditingDestination ? 'PAYOUT_METHOD_EDITED' : 'PAYOUT_METHOD_DEFAULT_UPDATED',
    targetType: 'client_payout_methods',
    targetId: params.methodId,
    metadata: { editedDestination: isEditingDestination },
    idToken: params.idToken,
  });

  return sanitizeMethodForView({ ...existing, ...updated });
}

export async function verifyExistingPayoutMethod(params: {
  methodId: string;
  clientUid: string;
  clientEmail: string;
  idToken: string;
}): Promise<ClientPayoutMethodRecord> {
  const existing = await readDocServer('client_payout_methods', params.methodId, params.idToken);
  if (!existing || existing.clientUid !== params.clientUid || existing.status === 'archived') {
    throw new Error('Payout method not found.');
  }
  const decrypted = existing.encryptedDestination
    ? decryptDestinationPayload(existing.encryptedDestination as EncryptedDestinationBlob)
    : null;
  if (!decrypted) {
    throw new Error('Encrypted destination details could not be read.');
  }

  const gateways = await listPaymentGateways(params.idToken);
  const gw = gateways.find((g) => g.gatewayId === String(existing.gatewayId));
  const now = new Date().toISOString();

  const res = await verifyPayoutDestination({
    gatewayId: String(existing.gatewayId) as SupportedGatewayId,
    environment: gw?.environment || 'sandbox',
    countryCode: decrypted.countryCode,
    identifier: decrypted.identifier,
    bankCode: decrypted.bankCode,
  });
  if (res.trace) {
    await persistGatewayTrace(res.trace, {
      institutionId: String(existing.institutionId),
      idToken: params.idToken,
    });
  }

  const patch: Record<string, unknown> = {
    verificationStatus: res.verified ? 'verified' : res.supported ? 'failed' : 'pending',
    verifiedAccountName: res.accountName || '',
    verificationNote: res.message,
    reverificationRequired: false,
    lastVerifiedAt: res.verified ? now : String(existing.lastVerifiedAt || ''),
    updatedAt: now,
  };
  const updated = await patchDocServer('client_payout_methods', params.methodId, patch, params.idToken);
  return sanitizeMethodForView({ ...existing, ...updated });
}

export function calculateWithdrawalFees(params: {
  grossAmountKes: number;
  institution: PayoutInstitutionRecord;
  settings: FinancialSettingsConfig;
  feeSettings?: WithdrawalFeeSettingsConfig | null;
}): {
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  totalWalletDeductionKes: number;
  feeCollectionMethod: WithdrawalFeeCollectionMethod;
  feeRuleSource: string;
  feeEnabled: boolean;
} {
  const gross = roundMoney(params.grossAmountKes);
  if (params.feeSettings) {
    const calc = calculateConfiguredWithdrawalFee({
      amount: gross,
      countryCode: params.institution.countryCode,
      institutionId: params.institution.institutionId,
      currency: params.institution.defaultCurrency,
      config: params.feeSettings,
    });
    return {
      grossAmountKes: gross,
      feeAmountKes: calc.feeAmount,
      netAmountKes: calc.netPayout,
      totalWalletDeductionKes: calc.totalWalletDeduction,
      feeCollectionMethod: calc.collectionMethod,
      feeRuleSource: calc.ruleSource,
      feeEnabled: calc.feeEnabled,
    };
  }
  const feePercent = params.institution.feePercent ?? params.settings.defaultFeePercent;
  const fixedFee = params.institution.fixedFeeKes ?? params.settings.defaultFixedFeeKes;
  const feeAmountKes = roundMoney((gross * feePercent) / 100 + fixedFee);
  const netAmountKes = roundMoney(gross - feeAmountKes);
  return {
    grossAmountKes: gross,
    feeAmountKes,
    netAmountKes,
    totalWalletDeductionKes: gross,
    feeCollectionMethod: 'deduct_from_amount',
    feeRuleSource: 'institution_legacy',
    feeEnabled: feeAmountKes > 0,
  };
}

export async function submitClientWithdrawal(params: {
  clientUid: string;
  clientName: string;
  clientEmail: string;
  idToken: string;
  payoutMethodId: string;
  grossAmountKes: number;
  idempotencyKey?: string;
}): Promise<ClientWithdrawalRequest> {
  const settings = await getClientPayoutSettings(params.idToken);
  if (settings.withdrawalsPaused) {
    throw new Error(
      settings.emergencyPauseReason ||
        'Client withdrawals are temporarily paused by Finance Administration.'
    );
  }

  const methodDoc = await readDocServer('client_payout_methods', params.payoutMethodId, params.idToken);
  if (!methodDoc || methodDoc.clientUid !== params.clientUid || methodDoc.status !== 'active') {
    throw new Error('Selected payout method was not found or is inactive.');
  }

  const institutions = await listPayoutInstitutions(String(methodDoc.countryCode || 'KE'), params.idToken);
  const inst = institutions.find((i) => i.institutionId === String(methodDoc.institutionId));
  if (!inst || !inst.canSelectForWithdrawal) {
    throw new Error(
      inst?.availabilityReason || 'This payout institution is currently unavailable for withdrawals.'
    );
  }

  const grossAmountKes = roundMoney(params.grossAmountKes);
  const minLimit = Math.max(settings.minWithdrawalKes, inst.minAmountKes);
  const maxLimit = Math.min(settings.maxWithdrawalKes, inst.maxAmountKes);

  if (!Number.isFinite(grossAmountKes) || grossAmountKes < minLimit) {
    throw new Error(`Minimum withdrawal for ${inst.name} is KES ${minLimit.toLocaleString()}.`);
  }
  if (grossAmountKes > maxLimit) {
    throw new Error(`Maximum single withdrawal for ${inst.name} is KES ${maxLimit.toLocaleString()}.`);
  }

  const feeSettings = await getWithdrawalFeeSettings(params.idToken).catch(() => null);
  const feeCalc = calculateWithdrawalFees({
    grossAmountKes,
    institution: inst,
    settings,
    // Apply centralized admin fee rule only when explicitly configured (updatedAt after epoch)
    feeSettings:
      feeSettings && feeSettings.updatedAt && feeSettings.updatedAt !== new Date(0).toISOString()
        ? feeSettings
        : null,
  });
  const { feeAmountKes, netAmountKes, totalWalletDeductionKes, feeCollectionMethod, feeRuleSource } = feeCalc;
  if (netAmountKes <= 0) {
    throw new Error('Net payout amount after fees must be greater than zero.');
  }

  const walletDoc = await readDocServer('wallets', params.clientUid, params.idToken);
  const availableBefore = roundMoney(Number(walletDoc?.availableBalanceKes || 0));
  const reservedBefore = roundMoney(Number(walletDoc?.reservedBalanceKes || 0));
  if (totalWalletDeductionKes > availableBefore) {
    throw new Error(
      `Insufficient available wallet balance (Required: KES ${totalWalletDeductionKes.toLocaleString()}, Available: KES ${availableBefore.toLocaleString()}).`
    );
  }

  const existingClientWithdrawals = await queryByFieldServer(
    'client_withdrawal_requests',
    'clientUid',
    params.clientUid,
    params.idToken
  );
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayTotal = existingClientWithdrawals
    .filter(
      (w) =>
        String(w.createdAt || '').startsWith(todayStr) &&
        w.status !== 'rejected' &&
        w.status !== 'cancelled' &&
        w.status !== 'failed'
    )
    .reduce((sum, w) => sum + Number(w.grossAmountKes || 0), 0);
  if (todayTotal + grossAmountKes > settings.dailyClientLimitKes) {
    throw new Error(
      `Daily withdrawal limit of KES ${settings.dailyClientLimitKes.toLocaleString()} exceeded.`
    );
  }

  const recentDuplicate = existingClientWithdrawals.find(
    (w) =>
      ['pending', 'pending_verification', 'under_review'].includes(String(w.status || '')) &&
      String(w.payoutMethodId || '') === params.payoutMethodId &&
      roundMoney(Number(w.grossAmountKes || 0)) === grossAmountKes &&
      Date.now() - new Date(String(w.createdAt || 0)).getTime() < 60_000
  );
  if (recentDuplicate) {
    const dupRef = String(recentDuplicate.withdrawalReference || recentDuplicate.withdrawalId || '');
    throw new Error(
      `Duplicate withdrawal blocked: matching request ${dupRef} is already submitted and awaiting verification.`
    );
  }

  const existingRefs = new Set<string>(
    existingClientWithdrawals
      .map((w) => String(w.withdrawalReference || '').trim())
      .filter(Boolean)
  );
  const withdrawalReference = generateUniqueWithdrawalReference(existingRefs);
  const withdrawalId = `cwd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const lockKey = params.idempotencyKey?.trim() || `cwd_req_${params.clientUid}_${Date.now()}`;
  if (inMemoryLocks.has(lockKey)) {
    throw new Error('Duplicate withdrawal submission blocked.');
  }
  const sqlLock = await acquireSqlIdempotencyLock({
    idempotencyKey: lockKey,
    withdrawalId,
    operation: 'client_withdrawal_create',
    actorUid: params.clientUid,
  });
  if (!sqlLock.acquired) {
    throw new Error('Duplicate withdrawal submission blocked by idempotency guard.');
  }
  inMemoryLocks.add(lockKey);

  let walletReserved = false;
  let withdrawalWritten = false;
  try {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const verificationDeadlineAt = new Date(nowMs + 2 * 60 * 60 * 1000).toISOString();
    const availableAfter = roundMoney(availableBefore - totalWalletDeductionKes);
    const reservedAfter = roundMoney(reservedBefore + totalWalletDeductionKes);

    // Reserve balance atomically on client wallet
    if (walletDoc) {
      await patchDocServer(
        'wallets',
        params.clientUid,
        {
          availableBalanceKes: availableAfter,
          reservedBalanceKes: reservedAfter,
          updatedAt: now,
        },
        params.idToken
      );
      walletReserved = true;
    }

    const riskFlags: string[] = [];
    const methodCreatedMs = new Date(String(methodDoc.createdAt || now)).getTime();
    if (nowMs - methodCreatedMs < 24 * 60 * 60 * 1000) {
      riskFlags.push('NEW_OR_RECENTLY_ADDED_METHOD');
    }
    if (availableBefore > 0 && grossAmountKes / availableBefore >= 0.9) {
      riskFlags.push('HIGH_BALANCE_RATIO_WITHDRAWAL');
    }
    if (String(methodDoc.verificationStatus || 'unverified') !== 'verified') {
      riskFlags.push('UNVERIFIED_DESTINATION');
    }
    const recentCount = existingClientWithdrawals.filter(
      (w) => nowMs - new Date(String(w.createdAt || 0)).getTime() < 3600 * 1000
    ).length;
    if (recentCount >= 2) {
      riskFlags.push('BURST_WITHDRAWAL_ACTIVITY');
    }

    const record: ClientWithdrawalRequest = {
      withdrawalId,
      withdrawalReference,
      clientUid: params.clientUid,
      clientName: params.clientName,
      clientEmail: params.clientEmail,
      countryCode: String(methodDoc.countryCode || 'KE'),
      institutionId: inst.institutionId,
      institutionName: inst.name,
      gatewayId: inst.gatewayId,
      payoutMethodId: params.payoutMethodId,
      destinationMasked: String(methodDoc.maskedIdentifier || ''),
      accountHolderName: String(methodDoc.accountHolderName || params.clientName),
      currency: inst.defaultCurrency,
      grossAmountKes,
      feeAmountKes,
      netAmountKes,
      totalWalletDeductionKes,
      feeCollectionMethod,
      feeRuleSource,
      balanceBeforeKes: availableBefore,
      reservedBeforeKes: reservedBefore,
      status: 'pending_verification',
      submittedAt: now,
      verificationDeadlineAt,
      verificationWindowMinutes: 120,
      verificationChecklist: createEmptyVerificationChecklist(),
      overdue: false,
      escalated: false,
      idempotencyKey: lockKey,
      riskFlags,
      internalNotes: [],
      timeline: [
        {
          status: 'pending_verification',
          label: 'Withdrawal request submitted — 2-hour administrative verification period started',
          actorUid: params.clientUid,
          actorEmail: params.clientEmail,
          actorRole: 'client',
          note: `Ref ${withdrawalReference} · Reserved KES ${totalWalletDeductionKes.toLocaleString()} (Requested KES ${grossAmountKes.toLocaleString()}, Fee KES ${feeAmountKes.toLocaleString()} [${feeCollectionMethod}], Net KES ${netAmountKes.toLocaleString()})`,
          timestamp: now,
        },
      ],
      reconciled: false,
      createdAt: now,
      updatedAt: now,
    };

    await writeDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      record as unknown as Record<string, unknown>,
      params.idToken
    );
    withdrawalWritten = true;

    await appendLedgerEntry({
      ownerUid: params.clientUid,
      ownerEmail: params.clientEmail,
      ownerRole: 'client',
      withdrawalId,
      entryType: 'withdrawal_reservation',
      direction: 'reserve',
      currency: 'KES',
      grossAmountKes,
      feeAmountKes,
      netAmountKes,
      balanceBeforeKes: availableBefore,
      balanceAfterKes: availableAfter,
      reservedBeforeKes: reservedBefore,
      reservedAfterKes: reservedAfter,
      institutionId: inst.institutionId,
      gatewayId: inst.gatewayId,
      description: `Reserved KES ${grossAmountKes.toLocaleString()} for withdrawal ${withdrawalReference} (${inst.name} ${record.destinationMasked})`,
      idToken: params.idToken,
    });

    await appendClientFinancialAudit({
      actorUid: params.clientUid,
      actorEmail: params.clientEmail,
      actorRole: 'client',
      action: 'CLIENT_WITHDRAWAL_SUBMITTED',
      targetType: 'client_withdrawal_requests',
      targetId: withdrawalId,
      newStatus: 'pending_verification',
      metadata: {
        withdrawalReference,
        verificationDeadlineAt,
        grossAmountKes,
        feeAmountKes,
        netAmountKes,
        institutionId: inst.institutionId,
        riskFlags,
      },
      idToken: params.idToken,
    });

    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await writeDocServer(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: 'finance_control',
        type: 'withdrawal',
        title: `New Withdrawal Pending 2h Verification (${withdrawalReference})`,
        message: `${params.clientName} submitted withdrawal ${withdrawalReference} for KES ${grossAmountKes.toLocaleString()} via ${inst.name} (${record.destinationMasked}). Verify before ${verificationDeadlineAt}.`,
        read: false,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined);

    const clientNotifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await writeDocServer(
      'notifications',
      clientNotifId,
      {
        notificationId: clientNotifId,
        recipientUid: params.clientUid,
        type: 'withdrawal',
        title: 'Withdrawal Request Submitted',
        message: `Request ${withdrawalReference} for KES ${grossAmountKes.toLocaleString()} via ${inst.name} is pending verification (within 2 hours). Net payout: KES ${netAmountKes.toLocaleString()}.`,
        read: false,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined);

    if (params.clientEmail) {
      void triggerAutomaticWorkflowEmail({
        toEmail: params.clientEmail,
        recipientName: params.clientName,
        recipientUid: params.clientUid,
        recipientType: 'client',
        department: 'finance_control',
        eventType: 'client_withdrawal_requested',
        subject: `SWAS TASKS – Withdrawal Request Received (${withdrawalReference})`,
        title: 'Withdrawal request received',
        greeting: `Hello ${params.clientName},`,
        bodyText: `We have received your withdrawal request for KES ${grossAmountKes.toLocaleString()} (Net payout: KES ${netAmountKes.toLocaleString()} after KES ${feeAmountKes.toLocaleString()} fee) to ${inst.name} (${record.destinationMasked}) under Reference ${withdrawalReference}. Your request is currently undergoing administrative verification, which normally takes up to 2 hours. You will receive another email once it has been reviewed and approved.`,
        ctaLabel: 'View Withdrawal Status',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
        detailRows: [
          { label: 'Reference', value: withdrawalReference },
          { label: 'Requested Amount', value: `KES ${grossAmountKes.toLocaleString()}` },
          { label: 'Processing Fee', value: `KES ${feeAmountKes.toLocaleString()}` },
          { label: 'Net Payout', value: `KES ${netAmountKes.toLocaleString()}` },
          { label: 'Institution', value: inst.name },
          { label: 'Account Holder', value: record.accountHolderName },
          { label: 'Destination', value: record.destinationMasked },
          { label: 'Status', value: 'Pending verification' },
          { label: 'Review Period', value: 'Within 2 hours' },
        ],
        vars: {
          DISPLAY_NAME: params.clientName,
          AMOUNT: grossAmountKes.toLocaleString(),
          CURRENCY: inst.defaultCurrency || 'KES',
          WITHDRAWAL_REFERENCE: withdrawalReference,
          TRANSACTION_REFERENCE: withdrawalReference,
          INSTITUTION: inst.name,
          MASKED_ACCOUNT: record.destinationMasked,
          WITHDRAWAL_STATUS: 'Pending verification',
          REVIEW_DEADLINE: 'Within 2 hours',
          LINK: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
        },
        sourceRecord: `client_withdrawal_requests/${withdrawalId}`,
        idempotencyKey: `cwd_req_mail_${withdrawalId}`,
        triggeredByUid: params.clientUid,
        triggeredByEmail: params.clientEmail,
        idToken: params.idToken,
      }).catch(() => undefined);
    }

    await updateSqlIdempotencyLockStatus(lockKey, 'completed');
    return record;
  } catch (err) {
    if (walletReserved && !withdrawalWritten && walletDoc) {
      await patchDocServer(
        'wallets',
        params.clientUid,
        {
          availableBalanceKes: availableBefore,
          reservedBalanceKes: reservedBefore,
          updatedAt: new Date().toISOString(),
        },
        params.idToken
      ).catch(() => undefined);
    }
    inMemoryLocks.delete(lockKey);
    await updateSqlIdempotencyLockStatus(lockKey, 'failed');
    throw err;
  }
}

export async function cancelClientWithdrawal(params: {
  withdrawalId: string;
  clientUid: string;
  clientEmail: string;
  idToken: string;
}): Promise<ClientWithdrawalRequest> {
  const existing = await readDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    params.idToken
  );
  if (!existing || existing.clientUid !== params.clientUid) {
    throw new Error('Withdrawal request not found.');
  }
  const currentStatus = String(existing.status || '');
  if (!['pending', 'pending_verification'].includes(currentStatus)) {
    throw new Error(
      `Only pending withdrawals can be cancelled by client (current status: '${currentStatus}').`
    );
  }
  if (existing.fundsReleasedAt) {
    throw new Error('Reserved funds for this withdrawal have already been released.');
  }

  const releaseLockKey = `release_${params.withdrawalId}`;
  if (inMemoryLocks.has(releaseLockKey)) {
    throw new Error('Cancellation already in progress.');
  }
  const sqlLock = await acquireSqlIdempotencyLock({
    idempotencyKey: releaseLockKey,
    withdrawalId: params.withdrawalId,
    operation: 'client_withdrawal_cancel',
    actorUid: params.clientUid,
  });
  if (!sqlLock.acquired) {
    throw new Error('Duplicate cancellation blocked by idempotency guard.');
  }
  inMemoryLocks.add(releaseLockKey);

  try {
    const now = new Date().toISOString();
    const refLabel = String(existing.withdrawalReference || params.withdrawalId);
    const gross = roundMoney(Number(existing.totalWalletDeductionKes ?? existing.grossAmountKes ?? 0));
    const wallet = await readDocServer('wallets', params.clientUid, params.idToken);
    const availBefore = roundMoney(Number(wallet?.availableBalanceKes || 0));
    const resBefore = roundMoney(Number(wallet?.reservedBalanceKes || 0));
    const releaseAmt = Math.min(gross, resBefore || gross);
    const availAfter = roundMoney(availBefore + gross);
    const resAfter = roundMoney(Math.max(0, resBefore - releaseAmt));

    if (wallet) {
      await patchDocServer(
        'wallets',
        params.clientUid,
        {
          availableBalanceKes: availAfter,
          reservedBalanceKes: resAfter,
          updatedAt: now,
        },
        params.idToken
      );
    }

    const prevTimeline = Array.isArray(existing.timeline) ? existing.timeline : [];
    const nextTimeline = [
      ...prevTimeline,
      {
        status: 'cancelled',
        label: 'Cancelled by client & reserved funds restored',
        actorUid: params.clientUid,
        actorEmail: params.clientEmail,
        actorRole: 'client',
        timestamp: now,
      },
    ];

    const updated = await patchDocServer(
      'client_withdrawal_requests',
      params.withdrawalId,
      {
        status: 'cancelled',
        cancelledAt: now,
        fundsReleasedAt: now,
        timeline: nextTimeline,
        updatedAt: now,
      },
      params.idToken
    );

    await appendLedgerEntry({
      ownerUid: params.clientUid,
      ownerEmail: params.clientEmail,
      ownerRole: 'client',
      withdrawalId: params.withdrawalId,
      entryType: 'withdrawal_release',
      direction: 'release',
      currency: 'KES',
      grossAmountKes: gross,
      feeAmountKes: 0,
      netAmountKes: gross,
      balanceBeforeKes: availBefore,
      balanceAfterKes: availAfter,
      reservedBeforeKes: resBefore,
      reservedAfterKes: resAfter,
      institutionId: String(existing.institutionId || ''),
      gatewayId: String(existing.gatewayId || ''),
      description: `Client cancelled pending withdrawal ${refLabel}; restored KES ${gross.toLocaleString()} to available wallet.`,
      idToken: params.idToken,
    });

    await appendClientFinancialAudit({
      actorUid: params.clientUid,
      actorEmail: params.clientEmail,
      actorRole: 'client',
      action: 'CLIENT_WITHDRAWAL_CANCELLED',
      targetType: 'client_withdrawal_requests',
      targetId: params.withdrawalId,
      previousStatus: currentStatus,
      newStatus: 'cancelled',
      metadata: { withdrawalReference: refLabel },
      idToken: params.idToken,
    });

    const cancelNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await writeDocServer(
      'notifications',
      cancelNtfId,
      {
        notificationId: cancelNtfId,
        recipientUid: params.clientUid,
        type: 'withdrawal',
        title: 'Withdrawal Cancelled — Funds Restored',
        message: `Your pending withdrawal (${refLabel}) was cancelled and KES ${gross.toLocaleString()} returned to your available wallet.`,
        read: false,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined);

    await updateSqlIdempotencyLockStatus(releaseLockKey, 'completed');
    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  } catch (err) {
    inMemoryLocks.delete(releaseLockKey);
    await updateSqlIdempotencyLockStatus(releaseLockKey, 'failed');
    throw err;
  }
}

export async function updateWithdrawalVerificationChecklist(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
  checklist: Partial<WithdrawalVerificationChecklist>;
}): Promise<ClientWithdrawalRequest> {
  const existing = await readDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    params.admin.idToken
  );
  if (!existing) {
    throw new Error('Client withdrawal request not found.');
  }
  const currentStatus = String(existing.status || 'pending_verification');
  if (['paid', 'rejected', 'cancelled'].includes(currentStatus)) {
    throw new Error(`Checklist cannot be modified once withdrawal is '${currentStatus}'.`);
  }

  const prev =
    (existing.verificationChecklist as Partial<WithdrawalVerificationChecklist> | undefined) ||
    createEmptyVerificationChecklist();
  const nextChecklist: WithdrawalVerificationChecklist = {
    confirmClientIdentity: Boolean(
      params.checklist.confirmClientIdentity ?? prev.confirmClientIdentity ?? false
    ),
    verifyAccountHolderDetails: Boolean(
      params.checklist.verifyAccountHolderDetails ?? prev.verifyAccountHolderDetails ?? false
    ),
    checkInstitutionAndDestination: Boolean(
      params.checklist.checkInstitutionAndDestination ?? prev.checkInstitutionAndDestination ?? false
    ),
    verifyAvailableFunds: Boolean(
      params.checklist.verifyAvailableFunds ?? prev.verifyAvailableFunds ?? false
    ),
    checkDuplicateRequests: Boolean(
      params.checklist.checkDuplicateRequests ?? prev.checkDuplicateRequests ?? false
    ),
    confirmWithdrawalEligibility: Boolean(
      params.checklist.confirmWithdrawalEligibility ?? prev.confirmWithdrawalEligibility ?? false
    ),
  };
  const completedCount = [
    nextChecklist.confirmClientIdentity,
    nextChecklist.verifyAccountHolderDetails,
    nextChecklist.checkInstitutionAndDestination,
    nextChecklist.verifyAvailableFunds,
    nextChecklist.checkDuplicateRequests,
    nextChecklist.confirmWithdrawalEligibility,
  ].filter(Boolean).length;

  const now = new Date().toISOString();
  nextChecklist.completedCount = completedCount;
  nextChecklist.updatedByUid = params.admin.uid;
  nextChecklist.updatedByEmail = params.admin.email;
  nextChecklist.updatedAt = now;

  const updated = await patchDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    {
      verificationChecklist: nextChecklist,
      updatedAt: now,
    },
    params.admin.idToken
  );

  await appendClientFinancialAudit({
    actorUid: params.admin.uid,
    actorEmail: params.admin.email,
    actorRole: params.admin.role,
    action: 'CLIENT_WITHDRAWAL_CHECKLIST_UPDATED',
    targetType: 'client_withdrawal_requests',
    targetId: params.withdrawalId,
    metadata: {
      withdrawalReference: String(existing.withdrawalReference || params.withdrawalId),
      completedCount,
    },
    idToken: params.admin.idToken,
  });

  return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
}

export async function evaluateVerificationSlaAlerts(
  idToken?: string,
  options?: { force?: boolean }
): Promise<{ checked: number; warningCount: number; overdueCount: number }> {
  const nowMs = Date.now();
  if (!options?.force && nowMs - lastSlaScanAtMs < 60_000) {
    return { checked: 0, warningCount: 0, overdueCount: 0 };
  }
  lastSlaScanAtMs = nowMs;

  const resolvedToken = idToken || getCachedAdminIdToken() || undefined;
  if (!resolvedToken && !tryGetAdminFirestore()) {
    return { checked: 0, warningCount: 0, overdueCount: 0 };
  }
  const rows = await listCollectionServer('client_withdrawal_requests', resolvedToken).catch(() => []);
  const active = rows.filter((w) =>
    ['pending', 'pending_verification', 'under_review'].includes(String(w.status || ''))
  );

  let warningCount = 0;
  let overdueCount = 0;
  const nowIso = new Date(nowMs).toISOString();

  for (const w of active) {
    const id = String(w.withdrawalId || w.id || '');
    if (!id) continue;
    const submittedMs = new Date(String(w.submittedAt || w.createdAt || nowIso)).getTime();
    const deadlineIso =
      String(w.verificationDeadlineAt || '') ||
      new Date((Number.isFinite(submittedMs) ? submittedMs : nowMs) + 2 * 60 * 60 * 1000).toISOString();
    const deadlineMs = new Date(deadlineIso).getTime();
    if (!Number.isFinite(deadlineMs)) continue;

    const msRemaining = deadlineMs - nowMs;
    const refLabel = String(w.withdrawalReference || id);
    const gross = Number(w.grossAmountKes || 0);

    if (msRemaining <= 0) {
      if (!w.overdue || !w.overdueAlertSentAt) {
        await patchDocServer(
          'client_withdrawal_requests',
          id,
          {
            overdue: true,
            overdueFlaggedAt: String(w.overdueFlaggedAt || nowIso),
            overdueAlertSentAt: nowIso,
            verificationDeadlineAt: deadlineIso,
            updatedAt: nowIso,
          },
          resolvedToken
        ).catch(() => undefined);

        const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await writeDocServer(
          'notifications',
          ntfId,
          {
            notificationId: ntfId,
            department: 'finance_control',
            type: 'security_alert',
            title: `OVERDUE: 2h Verification Expired (${refLabel})`,
            message: `Withdrawal ${refLabel} by ${String(w.clientName || 'Client')} for KES ${gross.toLocaleString()} exceeded the 2-hour verification window. Manual Admin/Finance review required (no auto-approval or auto-rejection).`,
            read: false,
            createdAt: nowIso,
          },
          resolvedToken
        ).catch(() => undefined);

        await appendClientFinancialAudit({
          actorUid: 'system_sla_monitor',
          actorEmail: 'sla-monitor@swastasks.internal',
          actorRole: 'system',
          action: 'CLIENT_WITHDRAWAL_VERIFICATION_OVERDUE',
          targetType: 'client_withdrawal_requests',
          targetId: id,
          previousStatus: String(w.status || 'pending_verification'),
          newStatus: String(w.status || 'pending_verification'),
          metadata: { withdrawalReference: refLabel, verificationDeadlineAt: deadlineIso },
          idToken: resolvedToken,
        }).catch(() => undefined);

        overdueCount += 1;
      }
    } else if (msRemaining <= 30 * 60 * 1000 && !w.slaWarningSentAt) {
      await patchDocServer(
        'client_withdrawal_requests',
        id,
        {
          slaWarningSentAt: nowIso,
          verificationDeadlineAt: deadlineIso,
        },
        resolvedToken
      ).catch(() => undefined);

      const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await writeDocServer(
        'notifications',
        ntfId,
        {
          notificationId: ntfId,
          department: 'finance_control',
          type: 'withdrawal',
          title: `SLA Alert: <30m Left for Verification (${refLabel})`,
          message: `Withdrawal ${refLabel} (${String(w.clientName || 'Client')} · KES ${gross.toLocaleString()}) expires its 2-hour verification SLA at ${deadlineIso}.`,
          read: false,
          createdAt: nowIso,
        },
        resolvedToken
      ).catch(() => undefined);

      warningCount += 1;
    }
  }

  return { checked: active.length, warningCount, overdueCount };
}

let slaIntervalHandle: ReturnType<typeof setInterval> | null = null;

export function startVerificationSlaLoop(intervalMs = 600_000) {
  if (slaIntervalHandle) return;
  slaIntervalHandle = setInterval(() => {
    void evaluateVerificationSlaAlerts(undefined, { force: false }).catch(() => undefined);
  }, intervalMs);
}

export async function reviewClientWithdrawal(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
  action: 'start_review' | 'approve' | 'reject' | 'escalate' | 'note';
  note?: string;
  reason?: string;
}): Promise<ClientWithdrawalRequest> {
  const { withdrawalId, admin, action, note, reason } = params;
  const existing = await readDocServer('client_withdrawal_requests', withdrawalId, admin.idToken);
  if (!existing) {
    throw new Error('Client withdrawal request not found.');
  }
  const currentStatus = String(existing.status || 'pending') as ClientWithdrawalStatus;
  const now = new Date().toISOString();
  const prevTimeline = Array.isArray(existing.timeline) ? existing.timeline : [];
  const prevNotes = Array.isArray(existing.internalNotes) ? existing.internalNotes : [];

  if (action === 'note') {
    if (!note?.trim()) throw new Error('Note text cannot be empty.');
    const nextNotes = [
      ...prevNotes,
      {
        noteId: `note_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        authorUid: admin.uid,
        authorEmail: admin.email,
        authorRole: admin.role,
        body: note.trim(),
        createdAt: now,
      },
    ];
    const updated = await patchDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      { internalNotes: nextNotes, updatedAt: now },
      admin.idToken
    );
    await appendClientFinancialAudit({
      actorUid: admin.uid,
      actorEmail: admin.email,
      actorRole: admin.role,
      action: 'WITHDRAWAL_NOTE_ADDED',
      targetType: 'client_withdrawal_requests',
      targetId: withdrawalId,
      reason: note.trim(),
      idToken: admin.idToken,
    });
    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  }

  if (action === 'start_review') {
    if (!['pending', 'pending_verification'].includes(currentStatus)) {
      throw new Error(`Cannot start review from status '${currentStatus}'.`);
    }
    const deadlineIso =
      String(existing.verificationDeadlineAt || '') ||
      new Date(
        new Date(String(existing.submittedAt || existing.createdAt || now)).getTime() +
          2 * 60 * 60 * 1000
      ).toISOString();
    const nextTimeline = [
      ...prevTimeline,
      {
        status: 'under_review',
        label: 'Administrative verification review started',
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        note: note?.trim() || 'Finance verification started',
        timestamp: now,
      },
    ];
    const updated = await patchDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      {
        status: 'under_review',
        verificationDeadlineAt: deadlineIso,
        reviewedByUid: admin.uid,
        reviewedByEmail: admin.email,
        reviewedAt: now,
        reviewNote: note?.trim() || '',
        timeline: nextTimeline,
        updatedAt: now,
      },
      admin.idToken
    );
    await appendClientFinancialAudit({
      actorUid: admin.uid,
      actorEmail: admin.email,
      actorRole: admin.role,
      action: 'CLIENT_WITHDRAWAL_REVIEW_STARTED',
      targetType: 'client_withdrawal_requests',
      targetId: withdrawalId,
      previousStatus: currentStatus,
      newStatus: 'under_review',
      metadata: { withdrawalReference: String(existing.withdrawalReference || withdrawalId) },
      idToken: admin.idToken,
    });

    const refLabel = String(existing.withdrawalReference || withdrawalId);
    const clientUid = String(existing.clientUid || '');
    if (clientUid) {
      const nId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await writeDocServer(
        'notifications',
        nId,
        {
          notificationId: nId,
          recipientUid: clientUid,
          type: 'withdrawal',
          title: 'Withdrawal Under Finance Verification',
          message: `Your withdrawal (${refLabel}) of KES ${Number(existing.grossAmountKes || 0).toLocaleString()} via ${String(existing.institutionName || 'selected institution')} is now being verified.`,
          read: false,
          createdAt: now,
        },
        admin.idToken
      ).catch(() => undefined);

      if (existing.clientEmail) {
        void triggerAutomaticWorkflowEmail({
          toEmail: String(existing.clientEmail),
          recipientName: String(existing.clientName || 'Client'),
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'finance_control',
          eventType: 'client_withdrawal_under_review',
          subject: `SWAS TASKS – Withdrawal Under Verification (${refLabel})`,
          title: 'Withdrawal Request Under Verification',
          greeting: `Hello ${String(existing.clientName || 'Client')},`,
          bodyText: `Your withdrawal request (${refLabel}) for KES ${Number(existing.grossAmountKes || 0).toLocaleString()} via ${String(existing.institutionName || 'selected institution')} (${String(existing.destinationMasked || '')}) is currently being verified by Finance Control.`,
          ctaLabel: 'Track Withdrawal Status',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
          vars: {
            DISPLAY_NAME: String(existing.clientName || 'Client'),
            AMOUNT: Number(existing.grossAmountKes || 0).toLocaleString(),
            CURRENCY: String(existing.currency || 'KES'),
            WITHDRAWAL_REFERENCE: refLabel,
            TRANSACTION_REFERENCE: refLabel,
            INSTITUTION: String(existing.institutionName || ''),
            MASKED_ACCOUNT: String(existing.destinationMasked || ''),
            WITHDRAWAL_STATUS: 'Under review',
            LINK: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
          },
          sourceRecord: `client_withdrawal_requests/${withdrawalId}`,
          idempotencyKey: `cwd_rev_mail_${withdrawalId}`,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
        }).catch(() => undefined);
      }
    }

    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  }

  if (action === 'escalate') {
    const escReason = (reason || note || '').trim();
    if (escReason.length < 3) {
      throw new Error('Escalation reason is required.');
    }
    if (['paid', 'rejected', 'cancelled'].includes(currentStatus)) {
      throw new Error(`Cannot escalate a '${currentStatus}' withdrawal.`);
    }
    const refLabel = String(existing.withdrawalReference || withdrawalId);
    const nextTimeline = [
      ...prevTimeline,
      {
        status: currentStatus,
        label: 'Escalated to Super Admin for enhanced compliance review',
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        note: escReason,
        timestamp: now,
      },
    ];
    const updated = await patchDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      {
        escalated: true,
        escalationReason: escReason,
        escalatedByUid: admin.uid,
        escalatedByEmail: admin.email,
        escalatedAt: now,
        timeline: nextTimeline,
        updatedAt: now,
      },
      admin.idToken
    );
    const notifId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await writeDocServer(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        department: 'finance_control',
        type: 'security_alert',
        title: `Escalated Client Withdrawal (${refLabel})`,
        message: `${admin.email} escalated withdrawal ${refLabel} (KES ${Number(existing.grossAmountKes || 0).toLocaleString()}): ${escReason}`,
        read: false,
        createdAt: now,
      },
      admin.idToken
    ).catch(() => undefined);

    await appendClientFinancialAudit({
      actorUid: admin.uid,
      actorEmail: admin.email,
      actorRole: admin.role,
      action: 'CLIENT_WITHDRAWAL_ESCALATED',
      targetType: 'client_withdrawal_requests',
      targetId: withdrawalId,
      previousStatus: currentStatus,
      newStatus: currentStatus,
      reason: escReason,
      metadata: { withdrawalReference: refLabel },
      idToken: admin.idToken,
    });
    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  }

  if (action === 'approve') {
    if (!['pending', 'pending_verification', 'under_review'].includes(currentStatus)) {
      throw new Error(
        `Only pending verification or under-review withdrawals can be approved (current: '${currentStatus}').`
      );
    }
    if (existing.escalated && admin.role !== 'SUPER_ADMIN') {
      throw new Error('Escalated withdrawals require Super Admin clearance before approval.');
    }

    if (String(existing.institutionId || '') === 'binance_payout') {
      throw new Error('Binance payouts are compliance-locked and cannot be approved.');
    }
    const settings = await getClientPayoutSettings(admin.idToken);
    if (settings.withdrawalsPaused) {
      throw new Error(
        settings.emergencyPauseReason || 'Global withdrawals are temporarily paused by Finance Administration.'
      );
    }

    const approveLockKey = `approve_${withdrawalId}`;
    if (inMemoryLocks.has(approveLockKey)) {
      throw new Error('Approval already in progress.');
    }
    const sqlLock = await acquireSqlIdempotencyLock({
      idempotencyKey: approveLockKey,
      withdrawalId,
      operation: 'client_withdrawal_approve',
      actorUid: admin.uid,
    });
    if (!sqlLock.acquired) {
      throw new Error('Duplicate approval blocked by idempotency guard.');
    }
    inMemoryLocks.add(approveLockKey);

    try {
      const refLabel = String(existing.withdrawalReference || withdrawalId);
      const nextTimeline = [
        ...prevTimeline,
        {
          status: 'approved',
          label: 'Approved after verification — queued for payment processing (not paid yet)',
          actorUid: admin.uid,
          actorEmail: admin.email,
          actorRole: admin.role,
          note: (note || reason || 'Verification checks completed & approved for payment processing').trim(),
          timestamp: now,
        },
      ];
      // STRICT RULE: Approving moves ONLY to 'approved', NEVER 'paid'.
      const updated = await patchDocServer(
        'client_withdrawal_requests',
        withdrawalId,
        {
          status: 'approved',
          approvedByUid: admin.uid,
          approvedByEmail: admin.email,
          approvedAt: now,
          reviewedByUid: existing.reviewedByUid || admin.uid,
          reviewedByEmail: existing.reviewedByEmail || admin.email,
          reviewedAt: existing.reviewedAt || now,
          reviewNote: (note || reason || String(existing.reviewNote || '')).trim(),
          timeline: nextTimeline,
          updatedAt: now,
        },
        admin.idToken
      );

      await appendClientFinancialAudit({
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'CLIENT_WITHDRAWAL_APPROVED',
        targetType: 'client_withdrawal_requests',
        targetId: withdrawalId,
        previousStatus: currentStatus,
        newStatus: 'approved',
        reason: (note || reason || '').trim(),
        metadata: { withdrawalReference: refLabel },
        idToken: admin.idToken,
      });

      const clientUid = String(existing.clientUid || '');
      const grossAmt = Number(existing.grossAmountKes || 0);
      const netAmt = Number(existing.netAmountKes || grossAmt);
      if (clientUid) {
        const nId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await writeDocServer(
          'notifications',
          nId,
          {
            notificationId: nId,
            recipientUid: clientUid,
            type: 'withdrawal',
            title: 'Approved – Payment Processing',
            message: `Your withdrawal (${refLabel}) of KES ${grossAmt.toLocaleString()} has passed verification and is now approved for payment processing. Another notice will arrive once payment settles.`,
            read: false,
            createdAt: now,
          },
          admin.idToken
        ).catch(() => undefined);

        if (existing.clientEmail) {
          void triggerAutomaticWorkflowEmail({
            toEmail: String(existing.clientEmail),
            recipientName: String(existing.clientName || 'Client'),
            recipientUid: clientUid,
            recipientType: 'client',
            department: 'finance_control',
            eventType: 'client_withdrawal_approved',
            subject: `SWAS TASKS – Withdrawal Approved for Payment (${refLabel})`,
            title: 'Approved – Payment Processing',
            greeting: `Hello ${String(existing.clientName || 'Client')},`,
            bodyText: `Your withdrawal request ${refLabel} for KES ${grossAmt.toLocaleString()} (Net payout: KES ${netAmt.toLocaleString()}) to ${String(existing.institutionName || '')} (${String(existing.destinationMasked || '')}) has passed administrative verification and has been approved (Status: APPROVED – PAYMENT PROCESSING). Your payment is now being processed and you have not received the funds yet. You will receive a confirmation email with your transaction details as soon as payment settles.`,
            ctaLabel: 'Track Payment Status',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
            detailRows: [
              { label: 'Reference', value: refLabel },
              { label: 'Amount', value: `KES ${grossAmt.toLocaleString()}` },
              { label: 'Net Payout', value: `KES ${netAmt.toLocaleString()}` },
              { label: 'Institution', value: String(existing.institutionName || '') },
              { label: 'Destination', value: String(existing.destinationMasked || '') },
              { label: 'Status', value: 'APPROVED – PAYMENT PROCESSING' },
            ],
            vars: {
              DISPLAY_NAME: String(existing.clientName || 'Client'),
              AMOUNT: grossAmt.toLocaleString(),
              CURRENCY: String(existing.currency || 'KES'),
              WITHDRAWAL_REFERENCE: refLabel,
              TRANSACTION_REFERENCE: refLabel,
              INSTITUTION: String(existing.institutionName || ''),
              MASKED_ACCOUNT: String(existing.destinationMasked || ''),
              WITHDRAWAL_STATUS: 'APPROVED – PAYMENT PROCESSING',
              LINK: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
            },
            sourceRecord: `client_withdrawal_requests/${withdrawalId}`,
            idempotencyKey: `cwd_app_mail_${withdrawalId}`,
            triggeredByUid: admin.uid,
            triggeredByEmail: admin.email,
            idToken: admin.idToken,
          }).catch(() => undefined);
        }
      }

      await updateSqlIdempotencyLockStatus(approveLockKey, 'completed');
      return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
    } catch (err) {
      inMemoryLocks.delete(approveLockKey);
      await updateSqlIdempotencyLockStatus(approveLockKey, 'failed');
      throw err;
    }
  }

  // REJECT
  const rejReason = (reason || note || '').trim();
  if (rejReason.length < 3) {
    throw new Error('Mandatory rejection reason is required.');
  }
  if (!['pending', 'pending_verification', 'under_review', 'approved', 'failed'].includes(currentStatus)) {
    throw new Error(`Cannot reject withdrawal from status '${currentStatus}'.`);
  }
  if (existing.fundsReleasedAt) {
    throw new Error('Reserved funds for this withdrawal have already been restored.');
  }

  const releaseLockKey = `release_${withdrawalId}`;
  if (inMemoryLocks.has(releaseLockKey)) {
    throw new Error('Rejection / fund restoration already in progress.');
  }
  const sqlLock = await acquireSqlIdempotencyLock({
    idempotencyKey: releaseLockKey,
    withdrawalId,
    operation: 'client_withdrawal_reject',
    actorUid: admin.uid,
  });
  if (!sqlLock.acquired) {
    throw new Error('Duplicate rejection blocked by idempotency guard.');
  }
  inMemoryLocks.add(releaseLockKey);

  try {
    const refLabel = String(existing.withdrawalReference || withdrawalId);
    const clientUid = String(existing.clientUid || '');
    const gross = roundMoney(Number(existing.totalWalletDeductionKes ?? existing.grossAmountKes ?? 0));
    const wallet = clientUid ? await readDocServer('wallets', clientUid, admin.idToken) : null;
    const availBefore = roundMoney(Number(wallet?.availableBalanceKes || 0));
    const resBefore = roundMoney(Number(wallet?.reservedBalanceKes || 0));
    const availAfter = roundMoney(availBefore + gross);
    const resAfter = roundMoney(Math.max(0, resBefore - Math.min(gross, resBefore || gross)));

    if (wallet) {
      await patchDocServer(
        'wallets',
        clientUid,
        {
          availableBalanceKes: availAfter,
          reservedBalanceKes: resAfter,
          updatedAt: now,
        },
        admin.idToken
      );
    }

    const nextTimeline = [
      ...prevTimeline,
      {
        status: 'rejected',
        label: 'Withdrawal rejected & reserved funds restored to available balance',
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        note: rejReason,
        timestamp: now,
      },
    ];
    const updated = await patchDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      {
        status: 'rejected',
        rejectionReason: rejReason,
        fundsReleasedAt: now,
        reviewedByUid: admin.uid,
        reviewedByEmail: admin.email,
        reviewedAt: now,
        timeline: nextTimeline,
        updatedAt: now,
      },
      admin.idToken
    );

    await appendLedgerEntry({
      ownerUid: clientUid,
      ownerEmail: String(existing.clientEmail || ''),
      ownerRole: 'client',
      withdrawalId,
      entryType: 'withdrawal_release',
      direction: 'release',
      currency: 'KES',
      grossAmountKes: gross,
      feeAmountKes: 0,
      netAmountKes: gross,
      balanceBeforeKes: availBefore,
      balanceAfterKes: availAfter,
      reservedBeforeKes: resBefore,
      reservedAfterKes: resAfter,
      institutionId: String(existing.institutionId || ''),
      gatewayId: String(existing.gatewayId || ''),
      description: `Rejected withdrawal ${refLabel} (${rejReason}); restored KES ${gross.toLocaleString()} to client available wallet.`,
      idToken: admin.idToken,
    });

    await appendClientFinancialAudit({
      actorUid: admin.uid,
      actorEmail: admin.email,
      actorRole: admin.role,
      action: 'CLIENT_WITHDRAWAL_REJECTED',
      targetType: 'client_withdrawal_requests',
      targetId: withdrawalId,
      previousStatus: currentStatus,
      newStatus: 'rejected',
      reason: rejReason,
      metadata: { withdrawalReference: refLabel },
      idToken: admin.idToken,
    });

    if (clientUid) {
      const nId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await writeDocServer(
        'notifications',
        nId,
        {
          notificationId: nId,
          recipientUid: clientUid,
          type: 'withdrawal',
          title: 'Withdrawal Declined — Funds Restored',
          message: `Your withdrawal (${refLabel}) was declined: ${rejReason}. KES ${gross.toLocaleString()} was restored to your available wallet.`,
          read: false,
          createdAt: now,
        },
        admin.idToken
      ).catch(() => undefined);

      if (existing.clientEmail) {
        void triggerAutomaticWorkflowEmail({
          toEmail: String(existing.clientEmail),
          recipientName: String(existing.clientName || 'Client'),
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'finance_control',
          eventType: 'client_withdrawal_rejected',
          subject: `SWAS TASKS – Withdrawal Request Update (${refLabel})`,
          title: 'Withdrawal Request Declined',
          greeting: `Hello ${String(existing.clientName || 'Client')},`,
          bodyText: `Your withdrawal request ${refLabel} for KES ${gross.toLocaleString()} to ${String(existing.institutionName || '')} (${String(existing.destinationMasked || '')}) could not be approved. Reason: ${rejReason}. Your reserved funds of KES ${gross.toLocaleString()} have been returned to your available wallet balance. Please review or update your payout details and resubmit, or contact support if you need assistance.`,
          ctaLabel: 'Check Wallet Balance',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/wallet`,
          detailRows: [
            { label: 'Reference', value: refLabel },
            { label: 'Requested Amount', value: `KES ${gross.toLocaleString()}` },
            { label: 'Institution', value: String(existing.institutionName || '') },
            { label: 'Destination', value: String(existing.destinationMasked || '') },
            { label: 'Reason', value: rejReason },
            { label: 'Wallet Update', value: `KES ${gross.toLocaleString()} returned to Available Balance` },
          ],
          vars: {
            DISPLAY_NAME: String(existing.clientName || 'Client'),
            AMOUNT: gross.toLocaleString(),
            CURRENCY: String(existing.currency || 'KES'),
            WITHDRAWAL_REFERENCE: refLabel,
            TRANSACTION_REFERENCE: refLabel,
            INSTITUTION: String(existing.institutionName || ''),
            MASKED_ACCOUNT: String(existing.destinationMasked || ''),
            REJECTION_REASON: rejReason,
            WITHDRAWAL_STATUS: 'Rejected',
            LINK: `${OFFICIAL_PLATFORM_URL}/client/wallet`,
          },
          sourceRecord: `client_withdrawal_requests/${withdrawalId}`,
          idempotencyKey: `cwd_rej_mail_${withdrawalId}`,
          triggeredByUid: admin.uid,
          triggeredByEmail: admin.email,
          idToken: admin.idToken,
        }).catch(() => undefined);
      }
    }

    await updateSqlIdempotencyLockStatus(releaseLockKey, 'completed');
    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  } catch (err) {
    inMemoryLocks.delete(releaseLockKey);
    await updateSqlIdempotencyLockStatus(releaseLockKey, 'failed');
    throw err;
  }
}

export async function finalizePayoutOutcome(params: {
  withdrawalId: string;
  transactionId?: string;
  outcome: 'paid' | 'failed';
  providerReference?: string;
  message?: string;
  actorUid?: string;
  actorEmail?: string;
  actorRole?: string;
  idToken?: string;
}): Promise<ClientWithdrawalRequest> {
  const existing = await readDocServer('client_withdrawal_requests', params.withdrawalId, params.idToken);
  if (!existing) {
    throw new Error(`Withdrawal '${params.withdrawalId}' not found.`);
  }
  const currentStatus = String(existing.status || '');
  if (currentStatus === 'paid') {
    // Idempotent webhook protection: already paid, never deduct twice!
    return existing as unknown as ClientWithdrawalRequest;
  }

  const now = new Date().toISOString();
  const clientUid = String(existing.clientUid || '');
  const gross = roundMoney(Number(existing.grossAmountKes || 0));
  const fee = roundMoney(Number(existing.feeAmountKes || 0));
  const net = roundMoney(Number(existing.netAmountKes || 0));
  const txId = params.transactionId || String(existing.transactionId || '');
  const ref = params.providerReference || String(existing.providerReference || '');
  const prevTimeline = Array.isArray(existing.timeline) ? existing.timeline : [];

  if (params.outcome === 'paid') {
    const wallet = clientUid ? await readDocServer('wallets', clientUid, params.idToken) : null;
    const availNow = roundMoney(Number(wallet?.availableBalanceKes || 0));
    const resBefore = roundMoney(Number(wallet?.reservedBalanceKes || 0));
    const settledReserve = roundMoney(Number(existing.totalWalletDeductionKes ?? gross));
    const resAfter = roundMoney(Math.max(0, resBefore - Math.min(settledReserve, resBefore || settledReserve)));
    const withdrawnTotal = roundMoney(Number(wallet?.totalWithdrawnKes || 0) + settledReserve);

    if (wallet) {
      await patchDocServer(
        'wallets',
        clientUid,
        {
          reservedBalanceKes: resAfter,
          totalWithdrawnKes: withdrawnTotal,
          updatedAt: now,
        },
        params.idToken
      );
    }

    const receiptNumber =
      String(existing.receiptNumber || '') ||
      `RCP-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const nextTimeline = [
      ...prevTimeline,
      {
        status: 'paid',
        label: 'Payout completed & settled by payment gateway',
        actorUid: params.actorUid || 'gateway_webhook',
        actorEmail: params.actorEmail || 'payment-gateway',
        actorRole: params.actorRole || 'gateway',
        note: params.message || `Provider ref: ${ref}`,
        timestamp: now,
      },
    ];

    const updated = await patchDocServer(
      'client_withdrawal_requests',
      params.withdrawalId,
      {
        status: 'paid',
        paidAt: now,
        providerReference: ref,
        receiptNumber,
        timeline: nextTimeline,
        updatedAt: now,
      },
      params.idToken
    );

    if (txId) {
      await patchDocServer(
        'payment_transactions',
        txId,
        {
          status: 'paid',
          providerReference: ref,
          providerMessage: params.message || 'Transfer settled',
          webhookReceivedAt: now,
          updatedAt: now,
        },
        params.idToken
      ).catch(() => undefined);
    }

    await appendLedgerEntry({
      ownerUid: clientUid,
      ownerEmail: String(existing.clientEmail || ''),
      ownerRole: 'client',
      withdrawalId: params.withdrawalId,
      transactionId: txId,
      entryType: 'withdrawal_payout_settled',
      direction: 'debit',
      currency: 'KES',
      grossAmountKes: gross,
      feeAmountKes: fee,
      netAmountKes: net,
      balanceBeforeKes: availNow,
      balanceAfterKes: availNow,
      reservedBeforeKes: resBefore,
      reservedAfterKes: resAfter,
      institutionId: String(existing.institutionId || ''),
      gatewayId: String(existing.gatewayId || ''),
      providerReference: ref,
      description: `Settled client payout ${params.withdrawalId} (${receiptNumber}) via ${String(existing.institutionName)}`,
      idToken: params.idToken,
    });

    if (fee > 0) {
      await appendLedgerEntry({
        ownerUid: 'platform_treasury',
        ownerRole: 'platform',
        withdrawalId: params.withdrawalId,
        transactionId: txId,
        entryType: 'platform_fee',
        direction: 'fee',
        currency: 'KES',
        grossAmountKes: fee,
        feeAmountKes: 0,
        netAmountKes: fee,
        balanceBeforeKes: 0,
        balanceAfterKes: fee,
        reservedBeforeKes: 0,
        reservedAfterKes: 0,
        institutionId: String(existing.institutionId || ''),
        gatewayId: String(existing.gatewayId || ''),
        providerReference: ref,
        description: `Payout processing fee from withdrawal ${params.withdrawalId}`,
        idToken: params.idToken,
      });
    }

    await appendClientFinancialAudit({
      actorUid: params.actorUid || 'gateway_webhook',
      actorEmail: params.actorEmail || 'payment-gateway',
      actorRole: params.actorRole || 'gateway',
      action: 'CLIENT_WITHDRAWAL_PAID',
      targetType: 'client_withdrawal_requests',
      targetId: params.withdrawalId,
      previousStatus: currentStatus,
      newStatus: 'paid',
      metadata: { providerReference: ref, receiptNumber, netAmountKes: net },
      idToken: params.idToken,
    });

    if (clientUid) {
      const refLabel = String(existing.withdrawalReference || params.withdrawalId);
      const nId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      await writeDocServer(
        'notifications',
        nId,
        {
          notificationId: nId,
          recipientUid: clientUid,
          type: 'payment_release',
          title: 'Withdrawal Payment Completed',
          message: `Your withdrawal (${refLabel}) of KES ${net.toLocaleString()} (${receiptNumber}) has been delivered via ${String(existing.institutionName)}.`,
          read: false,
          createdAt: now,
        },
        params.idToken
      ).catch(() => undefined);

      const resolvedMailToken = params.idToken || getCachedAdminIdToken() || '';
      if (existing.clientEmail && resolvedMailToken) {
        void triggerAutomaticWorkflowEmail({
          toEmail: String(existing.clientEmail),
          recipientName: String(existing.clientName || 'Client'),
          recipientUid: clientUid,
          recipientType: 'client',
          department: 'finance_control',
          eventType: 'client_withdrawal_paid',
          subject: `SWAS TASKS – Payout Completed (${refLabel})`,
          title: 'Withdrawal Payment Completed',
          greeting: `Hello ${String(existing.clientName || 'Client')},`,
          bodyText: `Your withdrawal request ${refLabel} of KES ${net.toLocaleString()} (Gross KES ${gross.toLocaleString()}, Fee KES ${fee.toLocaleString()}) to ${String(existing.institutionName)} (${String(existing.destinationMasked)}) has been paid (Transaction Reference: ${ref || receiptNumber}, Receipt: ${receiptNumber}, Payment Date: ${now}). Your official payment receipt is available in your Client Workplace.`,
          ctaLabel: 'View Payment Receipt',
          ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/receipts`,
          detailRows: [
            { label: 'Withdrawal Reference', value: refLabel },
            { label: 'Transaction Reference', value: ref || receiptNumber },
            { label: 'Receipt Number', value: receiptNumber },
            { label: 'Institution', value: String(existing.institutionName || '') },
            { label: 'Destination', value: String(existing.destinationMasked || '') },
            { label: 'Gross Amount', value: `KES ${gross.toLocaleString()}` },
            { label: 'Processing Fee', value: `KES ${fee.toLocaleString()}` },
            { label: 'Net Paid', value: `KES ${net.toLocaleString()}` },
            { label: 'Payment Date', value: now },
            { label: 'Status', value: 'PAID' },
          ],
          vars: {
            DISPLAY_NAME: String(existing.clientName || 'Client'),
            AMOUNT: net.toLocaleString(),
            CURRENCY: String(existing.currency || 'KES'),
            WITHDRAWAL_REFERENCE: refLabel,
            TRANSACTION_REFERENCE: ref || receiptNumber,
            RECEIPT_NUMBER: receiptNumber,
            PAYMENT_DATE: now,
            INSTITUTION: String(existing.institutionName || ''),
            MASKED_ACCOUNT: String(existing.destinationMasked || ''),
            WITHDRAWAL_STATUS: 'PAID',
            LINK: `${OFFICIAL_PLATFORM_URL}/client/receipts`,
          },
          sourceRecord: `client_withdrawal_requests/${params.withdrawalId}`,
          idempotencyKey: `cwd_paid_mail_${params.withdrawalId}`,
          triggeredByUid: params.actorUid || 'gateway_webhook',
          triggeredByEmail: params.actorEmail || serverConfig.officialPlatformEmail,
          idToken: resolvedMailToken,
        }).catch(() => undefined);
      }
    }

    return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
  }

  // FAILED outcome (do NOT deduct or release without explicit reject/reconciliation, keep safely reserved!)
  const failReason = params.message || 'Gateway transfer failed.';
  const nextTimeline = [
    ...prevTimeline,
    {
      status: 'failed',
      label: 'Gateway transfer failed — reserved funds held safely for Finance resolution',
      actorUid: params.actorUid || 'gateway_webhook',
      actorEmail: params.actorEmail || 'payment-gateway',
      actorRole: params.actorRole || 'gateway',
      note: failReason,
      timestamp: now,
    },
  ];
  const updated = await patchDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    {
      status: 'failed',
      failedAt: now,
      failureReason: failReason,
      providerReference: ref,
      timeline: nextTimeline,
      updatedAt: now,
    },
    params.idToken
  );

  if (txId) {
    await patchDocServer(
      'payment_transactions',
      txId,
      {
        status: 'failed',
        providerReference: ref,
        providerMessage: failReason,
        webhookReceivedAt: now,
        updatedAt: now,
      },
      params.idToken
    ).catch(() => undefined);
  }

  await appendClientFinancialAudit({
    actorUid: params.actorUid || 'gateway_webhook',
    actorEmail: params.actorEmail || 'payment-gateway',
    actorRole: params.actorRole || 'gateway',
    action: 'CLIENT_WITHDRAWAL_FAILED',
    targetType: 'client_withdrawal_requests',
    targetId: params.withdrawalId,
    previousStatus: currentStatus,
    newStatus: 'failed',
    reason: failReason,
    idToken: params.idToken,
  });

  const nAdminId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await writeDocServer(
    'notifications',
    nAdminId,
    {
      notificationId: nAdminId,
      department: 'finance_control',
      type: 'failed_payment',
      title: `Payout Failed (${params.withdrawalId})`,
      message: `Transfer failed for ${String(existing.clientName)} via ${String(existing.institutionName)}: ${failReason}`,
      read: false,
      createdAt: now,
    },
    params.idToken
  ).catch(() => undefined);

  if (clientUid) {
    const nClientId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await writeDocServer(
      'notifications',
      nClientId,
      {
        notificationId: nClientId,
        recipientUid: clientUid,
        type: 'failed_payment',
        title: 'Payout Transfer Encountered an Issue',
        message: `Your payout (${params.withdrawalId}) encountered a provider issue: ${failReason}. Your funds remain safely reserved.`,
        read: false,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined);

    const resolvedMailToken = params.idToken || getCachedAdminIdToken() || '';
    if (existing.clientEmail && resolvedMailToken) {
      void triggerAutomaticWorkflowEmail({
        toEmail: String(existing.clientEmail),
        recipientName: String(existing.clientName || 'Client'),
        recipientUid: clientUid,
        recipientType: 'client',
        department: 'finance_control',
        eventType: 'client_withdrawal_failed',
        subject: `SWAS TASKS – Payout Issue Notice (${params.withdrawalId})`,
        title: 'Payout Transfer Issue — Funds Safely Reserved',
        greeting: `Hello ${String(existing.clientName || 'Client')},`,
        bodyText: `Your payout (${params.withdrawalId}) for KES ${net.toLocaleString()} via ${String(existing.institutionName)} encountered an issue (${failReason}). Your funds remain safely reserved while Finance resolves or restores them to your available balance.`,
        ctaLabel: 'View Withdrawal Details',
        ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
        vars: {
          DISPLAY_NAME: String(existing.clientName || 'Client'),
          AMOUNT: net.toLocaleString(),
          CURRENCY: 'KES',
          TRANSACTION_REFERENCE: params.withdrawalId,
          WITHDRAWAL_STATUS: 'Failed',
          LINK: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
        },
        sourceRecord: `client_withdrawal_requests/${params.withdrawalId}`,
        idempotencyKey: `cwd_fail_mail_${params.withdrawalId}_${now.slice(0, 16)}`,
        triggeredByUid: params.actorUid || 'gateway_webhook',
        triggeredByEmail: params.actorEmail || serverConfig.officialPlatformEmail,
        idToken: resolvedMailToken,
      }).catch(() => undefined);
    }
  }

  return { ...existing, ...updated } as unknown as ClientWithdrawalRequest;
}

export async function executeClientWithdrawalPayout(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
  idempotencyKey?: string;
}): Promise<{ withdrawal: ClientWithdrawalRequest; transaction: Record<string, unknown> }> {
  const { withdrawalId, admin } = params;
  const settings = await getClientPayoutSettings(admin.idToken);
  if (settings.withdrawalsPaused) {
    throw new Error(
      settings.emergencyPauseReason ||
        'Global payouts are paused by Finance emergency control.'
    );
  }

  const existing = await readDocServer('client_withdrawal_requests', withdrawalId, admin.idToken);
  if (!existing) {
    throw new Error('Client withdrawal request not found.');
  }
  const currentStatus = String(existing.status || '');
  if (currentStatus === 'processing' || currentStatus === 'paid') {
    throw new Error(
      `Withdrawal '${withdrawalId}' is already '${currentStatus}'. Duplicate payout execution is blocked.`
    );
  }
  if (!['approved', 'failed'].includes(currentStatus)) {
    throw new Error(
      `Only approved withdrawals (or checked failed withdrawals) can be executed. Current status: '${currentStatus}'.`
    );
  }
  if (existing.escalated && admin.role !== 'SUPER_ADMIN') {
    throw new Error('Escalated withdrawals require Super Admin clearance to execute payout.');
  }

  // If retrying after a previous failed/uncertain call, check provider status first!
  if (currentStatus === 'failed' && existing.transactionId) {
    const gateways = await listPaymentGateways(admin.idToken);
    const gw = gateways.find((g) => g.gatewayId === String(existing.gatewayId));
    const statusRes = await queryGatewayPayoutStatus({
      gatewayId: String(existing.gatewayId) as SupportedGatewayId,
      environment: gw?.environment || 'sandbox',
      transactionId: String(existing.transactionId),
      providerReference: String(existing.providerReference || ''),
      countryCode: String(existing.countryCode || 'UG'),
    });
    await persistGatewayTrace(statusRes.trace, {
      institutionId: String(existing.institutionId),
      withdrawalId,
      transactionId: String(existing.transactionId),
      idToken: admin.idToken,
    });
    if (statusRes.status === 'paid') {
      const finalized = await finalizePayoutOutcome({
        withdrawalId,
        transactionId: String(existing.transactionId),
        outcome: 'paid',
        providerReference: statusRes.providerReference,
        message: 'Recovered paid state from gateway status check prior to retry.',
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        idToken: admin.idToken,
      });
      const existingTx = await readDocServer('payment_transactions', String(existing.transactionId), admin.idToken);
      return { withdrawal: finalized, transaction: existingTx || {} };
    }
    if (statusRes.status === 'processing') {
      throw new Error('Provider reports this transfer is still processing. Duplicate retry blocked.');
    }
  }

  const lockKey =
    params.idempotencyKey?.trim() ||
    `exec_${withdrawalId}_${currentStatus === 'failed' ? 'retry' : 'init'}`;
  if (inMemoryLocks.has(lockKey)) {
    throw new Error('Payout execution already in progress for this withdrawal.');
  }
  const sqlLock = await acquireSqlIdempotencyLock({
    idempotencyKey: lockKey,
    withdrawalId,
    operation: 'client_payout_execute',
    actorUid: admin.uid,
  });
  if (!sqlLock.acquired) {
    throw new Error('Duplicate payout execution blocked by idempotency lock.');
  }
  inMemoryLocks.add(lockKey);

  try {
    const methodDoc = await readDocServer(
      'client_payout_methods',
      String(existing.payoutMethodId),
      admin.idToken
    );
    const decrypted = methodDoc?.encryptedDestination
      ? decryptDestinationPayload(methodDoc.encryptedDestination as EncryptedDestinationBlob)
      : null;
    if (!decrypted) {
      throw new Error('Cannot decrypt verified destination details for this withdrawal.');
    }

    const gateways = await listPaymentGateways(admin.idToken);
    const gw = gateways.find((g) => g.gatewayId === String(existing.gatewayId));
    if (!gw || !gw.configured || !gw.enabled) {
      throw new Error(
        `Payment gateway '${String(existing.gatewayId)}' is not connected or enabled.`
      );
    }

    const now = new Date().toISOString();
    const txId = `ptx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const netAmount = roundMoney(Number(existing.netAmountKes || 0));
    const grossAmount = roundMoney(Number(existing.grossAmountKes || 0));
    const feeAmount = roundMoney(Number(existing.feeAmountKes || 0));

    const prevTimeline = Array.isArray(existing.timeline) ? existing.timeline : [];
    const processingTimeline = [
      ...prevTimeline,
      {
        status: 'processing',
        label: `Submitted outbound transfer to ${gw.name}`,
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        note: `Transaction ${txId} (${gw.environment})`,
        timestamp: now,
      },
    ];

    await patchDocServer(
      'client_withdrawal_requests',
      withdrawalId,
      {
        status: 'processing',
        transactionId: txId,
        processedByUid: admin.uid,
        processedByEmail: admin.email,
        processedAt: now,
        timeline: processingTimeline,
        updatedAt: now,
      },
      admin.idToken
    );

    const txRecord: Record<string, unknown> = {
      transactionId: txId,
      withdrawalId,
      clientUid: String(existing.clientUid),
      clientName: String(existing.clientName),
      gatewayId: gw.gatewayId,
      institutionId: String(existing.institutionId),
      institutionName: String(existing.institutionName),
      destinationMasked: String(existing.destinationMasked),
      currency: String(existing.currency || 'KES'),
      grossAmountKes: grossAmount,
      feeAmountKes: feeAmount,
      netAmountKes: netAmount,
      environment: gw.environment,
      status: 'processing',
      initiatedByUid: admin.uid,
      initiatedByEmail: admin.email,
      createdAt: now,
      updatedAt: now,
    };
    await writeDocServer('payment_transactions', txId, txRecord, admin.idToken);

    const gwRes = await initiateGatewayPayout({
      gatewayId: gw.gatewayId as SupportedGatewayId,
      environment: gw.environment,
      withdrawalId,
      transactionId: txId,
      amount: netAmount,
      currency: String(existing.currency || 'KES'),
      destination: decrypted,
    });
    await persistGatewayTrace(gwRes.trace, {
      institutionId: String(existing.institutionId),
      withdrawalId,
      transactionId: txId,
      idToken: admin.idToken,
    });

    if (gwRes.accepted) {
      const patched = await patchDocServer(
        'client_withdrawal_requests',
        withdrawalId,
        {
          providerReference: gwRes.providerReference,
          updatedAt: new Date().toISOString(),
        },
        admin.idToken
      );
      await patchDocServer(
        'payment_transactions',
        txId,
        {
          providerReference: gwRes.providerReference,
          providerResponseCode: gwRes.responseCode,
          providerMessage: gwRes.message,
          updatedAt: new Date().toISOString(),
        },
        admin.idToken
      );

      await appendClientFinancialAudit({
        actorUid: admin.uid,
        actorEmail: admin.email,
        actorRole: admin.role,
        action: 'CLIENT_PAYOUT_SUBMITTED_TO_GATEWAY',
        targetType: 'client_withdrawal_requests',
        targetId: withdrawalId,
        previousStatus: currentStatus,
        newStatus: 'processing',
        metadata: { txId, providerReference: gwRes.providerReference, gatewayId: gw.gatewayId },
        idToken: admin.idToken,
      });

      const procClientUid = String(existing.clientUid || '');
      if (procClientUid) {
        const procNtfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        await writeDocServer(
          'notifications',
          procNtfId,
          {
            notificationId: procNtfId,
            recipientUid: procClientUid,
            type: 'withdrawal',
            title: 'Payout Processing Started',
            message: `Your payout (${withdrawalId}) of KES ${netAmount.toLocaleString()} is now processing via ${String(existing.institutionName)} (${gw.name}).`,
            read: false,
            createdAt: new Date().toISOString(),
          },
          admin.idToken
        ).catch(() => undefined);

        if (existing.clientEmail) {
          void triggerAutomaticWorkflowEmail({
            toEmail: String(existing.clientEmail),
            recipientName: String(existing.clientName || 'Client'),
            recipientUid: procClientUid,
            recipientType: 'client',
            department: 'finance_control',
            eventType: 'client_withdrawal_processing',
            subject: `SWAS TASKS – Payout Processing (${withdrawalId})`,
            title: 'Your Payout Is Now Processing',
            greeting: `Hello ${String(existing.clientName || 'Client')},`,
            bodyText: `Finance Control has dispatched your payout (${withdrawalId}) of KES ${netAmount.toLocaleString()} via ${String(existing.institutionName)} (${String(existing.destinationMasked)}). Reference: ${gwRes.providerReference || txId}.`,
            ctaLabel: 'Track Payout Status',
            ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
            vars: {
              DISPLAY_NAME: String(existing.clientName || 'Client'),
              AMOUNT: netAmount.toLocaleString(),
              CURRENCY: 'KES',
              TRANSACTION_REFERENCE: gwRes.providerReference || txId,
              WITHDRAWAL_STATUS: 'Processing',
              LINK: `${OFFICIAL_PLATFORM_URL}/client/withdrawals`,
            },
            sourceRecord: `client_withdrawal_requests/${withdrawalId}`,
            idempotencyKey: `cwd_proc_mail_${withdrawalId}_${txId}`,
            triggeredByUid: admin.uid,
            triggeredByEmail: admin.email,
            idToken: admin.idToken,
          }).catch(() => undefined);
        }
      }

      await updateSqlIdempotencyLockStatus(lockKey, 'submitted');
      return {
        withdrawal: { ...existing, ...patched, status: 'processing', transactionId: txId } as unknown as ClientWithdrawalRequest,
        transaction: { ...txRecord, providerReference: gwRes.providerReference, providerResponseCode: gwRes.responseCode, providerMessage: gwRes.message },
      };
    }

    const failedWithdrawal = await finalizePayoutOutcome({
      withdrawalId,
      transactionId: txId,
      outcome: 'failed',
      providerReference: gwRes.providerReference,
      message: gwRes.message,
      actorUid: admin.uid,
      actorEmail: admin.email,
      actorRole: admin.role,
      idToken: admin.idToken,
    });
    await updateSqlIdempotencyLockStatus(lockKey, 'provider_rejected');
    return {
      withdrawal: failedWithdrawal,
      transaction: { ...txRecord, status: 'failed', providerMessage: gwRes.message },
    };
  } catch (err) {
    inMemoryLocks.delete(lockKey);
    await updateSqlIdempotencyLockStatus(lockKey, 'error');
    throw err;
  }
}

export async function checkWithdrawalGatewayStatus(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
}): Promise<{ withdrawal: ClientWithdrawalRequest; providerStatus: string; message: string }> {
  const existing = await readDocServer('client_withdrawal_requests', params.withdrawalId, params.admin.idToken);
  if (!existing) throw new Error('Withdrawal not found.');
  const txId = String(existing.transactionId || '');
  if (!txId) throw new Error('No gateway transaction initiated yet for this withdrawal.');

  const gateways = await listPaymentGateways(params.admin.idToken);
  const gw = gateways.find((g) => g.gatewayId === String(existing.gatewayId));
  const check = await queryGatewayPayoutStatus({
    gatewayId: String(existing.gatewayId) as SupportedGatewayId,
    environment: gw?.environment || 'sandbox',
    transactionId: txId,
    providerReference: String(existing.providerReference || ''),
    countryCode: String(existing.countryCode || 'UG'),
  });
  await persistGatewayTrace(check.trace, {
    institutionId: String(existing.institutionId),
    withdrawalId: params.withdrawalId,
    transactionId: txId,
    idToken: params.admin.idToken,
  });

  if (check.status === 'paid' || check.status === 'failed') {
    const finalized = await finalizePayoutOutcome({
      withdrawalId: params.withdrawalId,
      transactionId: txId,
      outcome: check.status,
      providerReference: check.providerReference,
      message: check.message,
      actorUid: params.admin.uid,
      actorEmail: params.admin.email,
      actorRole: params.admin.role,
      idToken: params.admin.idToken,
    });
    return { withdrawal: finalized, providerStatus: check.status, message: check.message };
  }

  return {
    withdrawal: existing as unknown as ClientWithdrawalRequest,
    providerStatus: check.status,
    message: check.message,
  };
}

export async function reconcileClientWithdrawal(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
  resolutionStatus: 'mark_paid_with_evidence' | 'mark_failed_and_release_funds';
  externalReference: string;
  evidenceUrl?: string;
  notes: string;
}): Promise<ClientWithdrawalRequest> {
  const existing = await readDocServer('client_withdrawal_requests', params.withdrawalId, params.admin.idToken);
  if (!existing) throw new Error('Client withdrawal request not found.');
  if (!params.externalReference.trim() || params.notes.trim().length < 5) {
    throw new Error('Mandatory external bank/provider reference and detailed reconciliation notes are required.');
  }

  const runId = `rec_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const gross = roundMoney(Number(existing.grossAmountKes || 0));

  await recordSqlReconciliationRun({
    runId,
    initiatedByUid: params.admin.uid,
    initiatedByEmail: params.admin.email,
    withdrawalId: params.withdrawalId,
    gatewayId: String(existing.gatewayId || ''),
    discrepancyType: String(existing.status),
    resolutionStatus: params.resolutionStatus,
    externalReference: params.externalReference.trim(),
    evidenceUrl: params.evidenceUrl?.trim(),
    notes: params.notes.trim(),
    amountAffected: gross,
    currency: String(existing.currency || 'KES'),
  });

  let updated: ClientWithdrawalRequest;
  if (params.resolutionStatus === 'mark_paid_with_evidence') {
    updated = await finalizePayoutOutcome({
      withdrawalId: params.withdrawalId,
      outcome: 'paid',
      providerReference: params.externalReference.trim(),
      message: `Manual Super Admin reconciliation (${runId}): ${params.notes.trim()}`,
      actorUid: params.admin.uid,
      actorEmail: params.admin.email,
      actorRole: params.admin.role,
      idToken: params.admin.idToken,
    });
  } else {
    updated = await reviewClientWithdrawal({
      withdrawalId: params.withdrawalId,
      admin: params.admin,
      action: 'reject',
      reason: `Reconciled reversal (${params.externalReference.trim()}): ${params.notes.trim()}`,
    });
  }

  await patchDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    {
      reconciled: true,
      reconciledAt: now,
      reconciledByUid: params.admin.uid,
      updatedAt: now,
    },
    params.admin.idToken
  );

  return { ...updated, reconciled: true, reconciledAt: now, reconciledByUid: params.admin.uid };
}

export async function processPayoutWebhook(params: {
  provider: string;
  rawBody: string;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ ok: boolean; status: number; message: string }> {
  const sig = verifyWebhookSignature({
    provider: params.provider,
    rawBody: params.rawBody,
    headers: params.headers,
  });

  if (!sig.valid) {
    await appendClientFinancialAudit({
      actorUid: 'external_webhook',
      actorEmail: params.provider,
      actorRole: 'webhook',
      action: 'INVALID_WEBHOOK_SIGNATURE_REJECTED',
      targetType: 'payment_gateways',
      targetId: params.provider,
      reason: sig.reason,
      metadata: { provider: params.provider },
    });
    return { ok: false, status: 401, message: sig.reason };
  }

  let transactionId = '';
  let providerReference = '';
  let outcome: 'paid' | 'failed' | 'ignore' = 'ignore';
  let message = '';

  if (params.provider === 'paystack') {
    const event = String(params.body.event || '');
    const data = (params.body.data || {}) as Record<string, unknown>;
    transactionId = String(data.reference || '');
    providerReference = String(data.transfer_code || data.id || transactionId);
    if (event === 'transfer.success') {
      outcome = 'paid';
      message = 'Paystack transfer.success webhook settled.';
    } else if (event === 'transfer.failed' || event === 'transfer.reversed') {
      outcome = 'failed';
      message = String(data.reason || `Paystack ${event} webhook.`);
    }
  } else if (params.provider === 'daraja_b2c') {
    const result = ((params.body.Result || params.body) as Record<string, unknown>) || {};
    const resultCode = Number(result.ResultCode ?? -1);
    transactionId = String(result.OriginatorConversationID || '');
    providerReference = String(result.TransactionID || result.ConversationID || '');
    outcome = resultCode === 0 ? 'paid' : 'failed';
    message = String(result.ResultDesc || `Daraja B2C ResultCode ${resultCode}`);
  } else {
    transactionId = String(params.body.transactionId || params.body.reference || params.body.externalId || '');
    providerReference = String(params.body.providerReference || transactionId);
    const rawStatus = String(params.body.status || '').toLowerCase();
    if (['paid', 'success', 'successful', 'completed'].includes(rawStatus)) {
      outcome = 'paid';
      message = String(params.body.message || 'Webhook confirmed payout settlement.');
    } else if (['failed', 'rejected', 'reversed'].includes(rawStatus)) {
      outcome = 'failed';
      message = String(params.body.message || 'Webhook reported payout failure.');
    }
  }

  await persistGatewayTrace(
    {
      gatewayId: params.provider,
      environment: 'production',
      operation: 'webhook',
      httpMethod: 'POST',
      endpoint: `/api/v1/webhooks/payouts/${params.provider}`,
      httpStatus: 200,
      success: outcome !== 'failed',
      providerReference,
      errorMessage: outcome === 'failed' ? message : undefined,
      requestSummary: { transactionId, providerReference, outcome },
      responseSummary: { verified: true },
    },
    { transactionId }
  );

  if (outcome === 'ignore' || !transactionId) {
    return { ok: true, status: 200, message: 'Webhook acknowledged.' };
  }

  const matched = await queryByFieldServer('client_withdrawal_requests', 'transactionId', transactionId);
  const withdrawal = matched[0];
  if (!withdrawal) {
    return { ok: true, status: 202, message: 'Webhook verified; matching withdrawal not in active Firestore cache.' };
  }

  await finalizePayoutOutcome({
    withdrawalId: String(withdrawal.withdrawalId || withdrawal.id),
    transactionId,
    outcome,
    providerReference,
    message,
    actorUid: `${params.provider}_webhook`,
    actorEmail: `${params.provider}@gateway.webhook`,
    actorRole: 'gateway_webhook',
  });

  return { ok: true, status: 200, message: `Withdrawal ${outcome} processed idempotently.` };
}

export async function revealAuthorizedWithdrawalDestination(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
}): Promise<AuthorizedWithdrawalDestination> {
  const existing = await readDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    params.admin.idToken
  );
  if (!existing) {
    throw new Error('Client withdrawal request not found.');
  }
  const methodId = String(existing.payoutMethodId || '');
  if (!methodId) {
    throw new Error('No payout method attached to this withdrawal.');
  }
  const methodDoc = await readDocServer('client_payout_methods', methodId, params.admin.idToken);
  if (!methodDoc || !methodDoc.encryptedDestination) {
    throw new Error('Encrypted payout destination record not found.');
  }
  const decrypted = decryptDestinationPayload(
    methodDoc.encryptedDestination as EncryptedDestinationBlob
  );
  if (!decrypted) {
    throw new Error('Unable to decrypt payout destination details.');
  }

  await appendClientFinancialAudit({
    actorUid: params.admin.uid,
    actorEmail: params.admin.email,
    actorRole: params.admin.role,
    action: 'CLIENT_WITHDRAWAL_DESTINATION_REVEALED',
    targetType: 'client_withdrawal_requests',
    targetId: params.withdrawalId,
    reason: 'Authorized Finance review / payout destination inspection',
    metadata: { payoutMethodId: methodId },
    idToken: params.admin.idToken,
  });

  return {
    identifier: decrypted.identifier,
    accountHolderName: decrypted.accountHolderName,
    countryCode: decrypted.countryCode,
    institutionId: decrypted.institutionId,
    bankName: decrypted.bankName,
    bankCode: decrypted.bankCode,
    branchCode: decrypted.branchCode,
    currency: decrypted.currency,
  };
}

export async function completeClientWithdrawalManually(params: {
  withdrawalId: string;
  admin: AdminPrincipal;
  providerReference: string;
  paymentChannelNote?: string;
}): Promise<ClientWithdrawalRequest> {
  const existing = await readDocServer(
    'client_withdrawal_requests',
    params.withdrawalId,
    params.admin.idToken
  );
  if (!existing) {
    throw new Error('Client withdrawal request not found.');
  }
  const currentStatus = String(existing.status || '');
  if (currentStatus === 'paid') {
    throw new Error('This withdrawal has already been settled and marked as Paid.');
  }
  if (!['approved', 'processing', 'failed'].includes(currentStatus)) {
    throw new Error(
      `Only approved, processing, or failed withdrawals can be confirmed as Paid (current: '${currentStatus}'). Approve the request before recording settlement.`
    );
  }
  if (existing.escalated && params.admin.role !== 'SUPER_ADMIN') {
    throw new Error('Escalated withdrawals require Super Admin clearance to complete settlement.');
  }
  const ref = params.providerReference.trim();
  if (ref.length < 3) {
    throw new Error('A valid bank or mobile-money transaction reference (min 3 characters) is required.');
  }

  const now = new Date().toISOString();
  let txId = String(existing.transactionId || '');
  if (!txId) {
    txId = `ptx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const txRecord: Record<string, unknown> = {
      transactionId: txId,
      withdrawalId: params.withdrawalId,
      clientUid: String(existing.clientUid || ''),
      clientName: String(existing.clientName || ''),
      gatewayId: String(existing.gatewayId || 'manual_settlement'),
      institutionId: String(existing.institutionId || ''),
      institutionName: String(existing.institutionName || ''),
      destinationMasked: String(existing.destinationMasked || ''),
      currency: String(existing.currency || 'KES'),
      grossAmountKes: roundMoney(Number(existing.grossAmountKes || 0)),
      feeAmountKes: roundMoney(Number(existing.feeAmountKes || 0)),
      netAmountKes: roundMoney(Number(existing.netAmountKes || 0)),
      environment: 'production',
      status: 'paid',
      providerReference: ref,
      providerMessage:
        params.paymentChannelNote?.trim() || 'Finance manual settlement confirmation recorded.',
      initiatedByUid: params.admin.uid,
      initiatedByEmail: params.admin.email,
      createdAt: now,
      updatedAt: now,
    };
    await writeDocServer('payment_transactions', txId, txRecord, params.admin.idToken);
    await patchDocServer(
      'client_withdrawal_requests',
      params.withdrawalId,
      { transactionId: txId, updatedAt: now },
      params.admin.idToken
    );
  }

  return finalizePayoutOutcome({
    withdrawalId: params.withdrawalId,
    transactionId: txId,
    outcome: 'paid',
    providerReference: ref,
    message:
      params.paymentChannelNote?.trim() ||
      `Settlement confirmed by ${params.admin.email} (Ref: ${ref})`,
    actorUid: params.admin.uid,
    actorEmail: params.admin.email,
    actorRole: params.admin.role,
    idToken: params.admin.idToken,
  });
}

export async function getFinanceSqlTelemetrySnapshot() {
  const [gatewayLogs, auditLogs] = await Promise.all([
    listRecentSqlGatewayLogs(100),
    listRecentSqlAuditLogs(100),
  ]);
  return { gatewayLogs, auditLogs };
}
