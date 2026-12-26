import crypto from 'node:crypto';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestoreQueryByField,
  firestoreSetDoc,
  getFirestoreUsageSnapshot,
  type FirestoreUsageSnapshot,
} from '../firestoreRest.ts';
import { firebaseConfig } from '../config.ts';
import { getFirestore } from 'firebase-admin/firestore';
import { getAdminApp, hasAdminIamCredentials } from '../firebaseAuth.ts';
import { getCachedAdminIdToken } from './messaging.ts';
import type { AdminPrincipal } from '../middleware/auth.ts';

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
    return app ? getFirestore(app, getDatabaseId()) : null;
  } catch {
    return null;
  }
}

export type WithdrawalFeeType = 'fixed' | 'percentage';
export type WithdrawalFeeCollectionMethod = 'add_to_deduction' | 'deduct_from_amount';
export type ActivationAccountType = 'worker' | 'client' | 'hybrid';

export interface FeeRuleOverride {
  enabled?: boolean;
  feeType?: WithdrawalFeeType;
  collectionMethod?: WithdrawalFeeCollectionMethod;
  fixedFee?: number;
  percentageFee?: number;
  minFee?: number;
  maxFee?: number;
  currency?: string;
  label?: string;
}

export interface WithdrawalFeeSettingsConfig {
  settingId: 'withdrawal_fee_settings';
  enabled: boolean;
  feeType: WithdrawalFeeType;
  collectionMethod: WithdrawalFeeCollectionMethod;
  fixedFee: number;
  percentageFee: number;
  minFee: number;
  maxFee: number;
  defaultCurrency: string;
  countryOverrides: Record<string, FeeRuleOverride>;
  institutionOverrides: Record<string, FeeRuleOverride>;
  effectiveDate: string;
  description: string;
  updatedAt: string;
  updatedByUid?: string;
  updatedByEmail?: string;
  lastReason?: string;
}

export interface ActivationCountryOverride {
  enabled?: boolean;
  amount?: number;
  currency?: string;
  workerAmount?: number;
  clientAmount?: number;
  hybridAmount?: number;
}

export interface ActivationFeeSettingsConfig {
  settingId: 'activation_fee_settings';
  enabled: boolean;
  defaultAmount: number;
  defaultCurrency: string;
  paymentGatewayId: string;
  effectiveDate: string;
  description: string;
  exemptExistingActiveUsers: boolean;
  accountTypeFees: {
    worker: { enabled: boolean; amount: number };
    client: { enabled: boolean; amount: number };
    hybrid: { enabled: boolean; amount: number };
  };
  countryOverrides: Record<string, ActivationCountryOverride>;
  updatedAt: string;
  updatedByUid?: string;
  updatedByEmail?: string;
  lastReason?: string;
}

export interface FirebaseQuotaThresholdConfig {
  settingId: 'firebase_quota_thresholds';
  dailyReadCapReference: number;
  dailyWriteCapReference: number;
  dailyDeleteCapReference: number;
  dailyRealtimeUpdatesReference: number;
  warningThresholds: number[];
  alertEmailEnabled: boolean;
  updatedAt: string;
  updatedByUid?: string;
  updatedByEmail?: string;
  lastReason?: string;
}

export interface WithdrawalFeeCalculationResult {
  feeEnabled: boolean;
  feeType: WithdrawalFeeType;
  collectionMethod: WithdrawalFeeCollectionMethod;
  requestedAmount: number;
  feeAmount: number;
  totalWalletDeduction: number;
  netPayout: number;
  currency: string;
  ruleSource: 'disabled' | 'not_yet_effective' | 'institution_override' | 'country_override' | 'global_default';
  effectiveRatePercent?: number;
  fixedComponent?: number;
  description: string;
}

export interface ActivationFeeResolutionResult {
  required: boolean;
  amount: number;
  currency: string;
  paymentGatewayId: string;
  description: string;
  ruleSource: 'disabled' | 'not_yet_effective' | 'exempt_existing_active' | 'account_type_disabled' | 'country_override' | 'account_type_default' | 'global_default';
  effectiveDate: string;
}

export interface FeeCollectionHistoryItem {
  id: string;
  category: 'withdrawal_fee' | 'activation_fee' | 'platform_fee';
  reference: string;
  userUid: string;
  userEmail: string;
  countryCode: string;
  institutionId: string;
  currency: string;
  requestedAmount: number;
  feeAmount: number;
  netAmount: number;
  collectionMethod?: string;
  status: string;
  sourceCollection: 'financial_ledger' | 'client_withdrawal_requests' | 'transactions';
  createdAt: string;
}

export interface FeeRevenueReport {
  generatedAt: string;
  currency: string;
  totals: {
    totalFeeRevenue: number;
    withdrawalFees: number;
    activationFees: number;
    otherPlatformFees: number;
    transactionCount: number;
    pendingActivationFees: number;
  };
  byPeriod: {
    today: number;
    last7Days: number;
    last30Days: number;
  };
  daily: Array<{ date: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  weekly: Array<{ week: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  monthly: Array<{ month: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  byCountry: Array<{ countryCode: string; total: number; withdrawalFees: number; activationFees: number; count: number }>;
  byCategory: Array<{ category: string; total: number; count: number }>;
}

export const DEFAULT_WITHDRAWAL_FEE_SETTINGS: WithdrawalFeeSettingsConfig = {
  settingId: 'withdrawal_fee_settings',
  enabled: true,
  feeType: 'percentage',
  collectionMethod: 'deduct_from_amount',
  fixedFee: 0,
  percentageFee: 25,
  minFee: 0,
  maxFee: 0,
  defaultCurrency: 'KES',
  countryOverrides: {},
  institutionOverrides: {},
  effectiveDate: '',
  description: 'Default TaskPay withdrawal charge (25% deducted from requested amount). Configurable by Super Admin.',
  updatedAt: new Date(0).toISOString(),
};

export const DEFAULT_ACTIVATION_FEE_SETTINGS: ActivationFeeSettingsConfig = {
  settingId: 'activation_fee_settings',
  enabled: true,
  defaultAmount: 50,
  defaultCurrency: 'KES',
  paymentGatewayId: 'paystack',
  effectiveDate: '',
  description: 'One-time TaskPay.com workplace activation fee (KSh 50 KES via Paystack). Existing active accounts are exempt.',
  exemptExistingActiveUsers: true,
  accountTypeFees: {
    worker: { enabled: true, amount: 50 },
    client: { enabled: true, amount: 50 },
    hybrid: { enabled: true, amount: 50 },
  },
  countryOverrides: {},
  updatedAt: new Date(0).toISOString(),
};

export const DEFAULT_QUOTA_THRESHOLDS: FirebaseQuotaThresholdConfig = {
  settingId: 'firebase_quota_thresholds',
  // Firebase Spark plan daily reference limits
  dailyReadCapReference: 50_000,
  dailyWriteCapReference: 20_000,
  dailyDeleteCapReference: 20_000,
  dailyRealtimeUpdatesReference: 50_000,
  warningThresholds: [50, 70, 85, 95, 100],
  alertEmailEnabled: false,
  updatedAt: new Date(0).toISOString(),
};

function roundMoney(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

function isEffectiveDateActive(effectiveDate?: string, nowMs = Date.now()): boolean {
  if (!effectiveDate || !effectiveDate.trim()) return true;
  const parsed = Date.parse(effectiveDate);
  if (!Number.isFinite(parsed)) return true;
  return nowMs >= parsed;
}

async function readSettingDoc(sectionId: string, idToken?: string): Promise<Record<string, unknown> | null> {
  try {
    const doc = await firestoreGetDoc('platform_settings', sectionId, idToken || getCachedAdminIdToken() || undefined);
    if (doc) return doc;
  } catch {
    // Fallback to Admin SDK if configured
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    try {
      const snap = await adminDb.collection('platform_settings').doc(sectionId).get();
      return snap.exists ? ({ id: snap.id, ...(snap.data() as Record<string, unknown>) }) : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function writeSettingDoc(
  sectionId: string,
  payload: Record<string, unknown>,
  idToken?: string
): Promise<void> {
  const token = idToken || getCachedAdminIdToken() || undefined;
  if (token) {
    await firestoreSetDoc('platform_settings', sectionId, payload, token);
    return;
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    await adminDb.collection('platform_settings').doc(sectionId).set(payload, { merge: false });
    return;
  }
  throw new Error(`Unable to save platform_settings/${sectionId}: missing admin authorization.`);
}

async function writeFeeAuditLog(params: {
  admin: AdminPrincipal;
  action: string;
  targetId: string;
  previousConfig: unknown;
  newConfig: unknown;
  reason: string;
}): Promise<void> {
  const auditId = `faud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const payload = {
    auditId,
    actorUid: params.admin.uid,
    actorEmail: params.admin.email,
    actorRole: params.admin.role,
    action: params.action,
    targetType: 'platform_settings',
    targetId: params.targetId,
    reason: params.reason,
    previousState: params.previousConfig,
    newState: params.newConfig,
    createdAt: now,
  };
  try {
    await firestoreSetDoc('financial_audit_logs', auditId, payload, params.admin.idToken);
  } catch {
    const adminDb = tryGetAdminFirestore();
    if (adminDb) {
      await adminDb.collection('financial_audit_logs').doc(auditId).set(payload);
    }
  }
}

async function listCollectionSafe(
  collectionName: string,
  idToken?: string,
  pageSize = 200
): Promise<Record<string, unknown>[]> {
  const token = idToken || getCachedAdminIdToken() || undefined;
  if (token) {
    try {
      return await firestoreListCollection(collectionName, token, pageSize);
    } catch {
      // fall through
    }
  }
  const adminDb = tryGetAdminFirestore();
  if (adminDb) {
    try {
      const snap = await adminDb.collection(collectionName).limit(pageSize).get();
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Pure, deterministic, server-authoritative withdrawal fee calculation.
 * Supports Method A (`add_to_deduction`: requested + fee deducted, full requested paid out)
 * and Method B (`deduct_from_amount`: requested deducted, requested - fee paid out).
 */
export function calculateConfiguredWithdrawalFee(params: {
  amount: number;
  countryCode?: string;
  institutionId?: string;
  currency?: string;
  config: WithdrawalFeeSettingsConfig;
  nowMs?: number;
}): WithdrawalFeeCalculationResult {
  const requestedAmount = roundMoney(Math.max(0, Number(params.amount || 0)));
  const country = String(params.countryCode || 'KE').toUpperCase().trim();
  const institution = String(params.institutionId || '').trim();
  const config = params.config;

  const baseCurrency = String(params.currency || config.defaultCurrency || 'KES').toUpperCase();

  if (!config.enabled) {
    return {
      feeEnabled: false,
      feeType: config.feeType,
      collectionMethod: config.collectionMethod,
      requestedAmount,
      feeAmount: 0,
      totalWalletDeduction: requestedAmount,
      netPayout: requestedAmount,
      currency: baseCurrency,
      ruleSource: 'disabled',
      description: 'Withdrawal fees are currently disabled.',
    };
  }

  if (!isEffectiveDateActive(config.effectiveDate, params.nowMs)) {
    return {
      feeEnabled: false,
      feeType: config.feeType,
      collectionMethod: config.collectionMethod,
      requestedAmount,
      feeAmount: 0,
      totalWalletDeduction: requestedAmount,
      netPayout: requestedAmount,
      currency: baseCurrency,
      ruleSource: 'not_yet_effective',
      description: `Configured fee rule takes effect on ${config.effectiveDate}.`,
    };
  }

  const instOverride = institution ? config.institutionOverrides?.[institution] : undefined;
  const countryOverride = config.countryOverrides?.[country];
  const activeOverride = instOverride || countryOverride;

  const ruleSource: WithdrawalFeeCalculationResult['ruleSource'] = instOverride
    ? 'institution_override'
    : countryOverride
    ? 'country_override'
    : 'global_default';

  const overrideEnabled = activeOverride?.enabled;
  if (overrideEnabled === false) {
    return {
      feeEnabled: false,
      feeType: activeOverride?.feeType || config.feeType,
      collectionMethod: activeOverride?.collectionMethod || config.collectionMethod,
      requestedAmount,
      feeAmount: 0,
      totalWalletDeduction: requestedAmount,
      netPayout: requestedAmount,
      currency: String(activeOverride?.currency || baseCurrency).toUpperCase(),
      ruleSource,
      description: `Withdrawal fee disabled by ${ruleSource.replace('_', ' ')}.`,
    };
  }

  const feeType: WithdrawalFeeType = activeOverride?.feeType || config.feeType || 'fixed';
  const collectionMethod: WithdrawalFeeCollectionMethod =
    activeOverride?.collectionMethod || config.collectionMethod || 'deduct_from_amount';
  const fixedFee = Math.max(0, Number(activeOverride?.fixedFee ?? config.fixedFee ?? 0));
  const percentageFee = Math.max(0, Number(activeOverride?.percentageFee ?? config.percentageFee ?? 0));
  const minFee = Math.max(0, Number(activeOverride?.minFee ?? config.minFee ?? 0));
  const maxFee = Math.max(0, Number(activeOverride?.maxFee ?? config.maxFee ?? 0));
  const currency = String(activeOverride?.currency || baseCurrency).toUpperCase();

  let rawFee = feeType === 'percentage' ? (requestedAmount * percentageFee) / 100 : fixedFee;
  if (minFee > 0 && rawFee < minFee) {
    rawFee = minFee;
  }
  if (maxFee > 0 && rawFee > maxFee) {
    rawFee = maxFee;
  }
  const feeAmount = roundMoney(Math.max(0, rawFee));

  // Method A: add_to_deduction -> client wallet pays requestedAmount + feeAmount, receives requestedAmount
  // Method B: deduct_from_amount -> client wallet pays requestedAmount, receives requestedAmount - feeAmount
  const totalWalletDeduction =
    collectionMethod === 'add_to_deduction'
      ? roundMoney(requestedAmount + feeAmount)
      : requestedAmount;
  const netPayout =
    collectionMethod === 'add_to_deduction'
      ? requestedAmount
      : roundMoney(requestedAmount - feeAmount);

  return {
    feeEnabled: true,
    feeType,
    collectionMethod,
    requestedAmount,
    feeAmount,
    totalWalletDeduction,
    netPayout,
    currency,
    ruleSource,
    effectiveRatePercent: feeType === 'percentage' ? percentageFee : undefined,
    fixedComponent: feeType === 'fixed' ? fixedFee : undefined,
    description: config.description || 'Configured withdrawal processing fee.',
  };
}

/**
 * Pure, deterministic account activation fee resolution.
 * Completely independent from withdrawal fees. Existing active users are never retroactively charged.
 */
export function resolveConfiguredActivationFee(params: {
  accountType: ActivationAccountType;
  countryCode?: string;
  isExistingActiveUser?: boolean;
  config: ActivationFeeSettingsConfig;
  nowMs?: number;
}): ActivationFeeResolutionResult {
  const { config, accountType } = params;
  const country = String(params.countryCode || 'KE').toUpperCase().trim();
  const baseCurrency = String(config.defaultCurrency || 'KES').toUpperCase();

  if (!config.enabled) {
    return {
      required: false,
      amount: 0,
      currency: baseCurrency,
      paymentGatewayId: config.paymentGatewayId || '',
      description: 'Account activation fee is currently disabled.',
      ruleSource: 'disabled',
      effectiveDate: config.effectiveDate || '',
    };
  }

  if (!isEffectiveDateActive(config.effectiveDate, params.nowMs)) {
    return {
      required: false,
      amount: 0,
      currency: baseCurrency,
      paymentGatewayId: config.paymentGatewayId || '',
      description: `Account activation fee takes effect on ${config.effectiveDate}.`,
      ruleSource: 'not_yet_effective',
      effectiveDate: config.effectiveDate || '',
    };
  }

  if (config.exemptExistingActiveUsers !== false && params.isExistingActiveUser) {
    return {
      required: false,
      amount: 0,
      currency: baseCurrency,
      paymentGatewayId: config.paymentGatewayId || '',
      description: 'Existing active accounts are exempt from activation fees.',
      ruleSource: 'exempt_existing_active',
      effectiveDate: config.effectiveDate || '',
    };
  }

  const acctConfig = config.accountTypeFees?.[accountType];
  if (acctConfig && acctConfig.enabled === false) {
    return {
      required: false,
      amount: 0,
      currency: baseCurrency,
      paymentGatewayId: config.paymentGatewayId || '',
      description: `Activation fee is not required for ${accountType} accounts.`,
      ruleSource: 'account_type_disabled',
      effectiveDate: config.effectiveDate || '',
    };
  }

  const countryOverride = config.countryOverrides?.[country];
  if (countryOverride && countryOverride.enabled === false) {
    return {
      required: false,
      amount: 0,
      currency: String(countryOverride.currency || baseCurrency).toUpperCase(),
      paymentGatewayId: config.paymentGatewayId || '',
      description: `Activation fee disabled for country ${country}.`,
      ruleSource: 'country_override',
      effectiveDate: config.effectiveDate || '',
    };
  }

  if (countryOverride) {
    const specificKey =
      accountType === 'worker'
        ? countryOverride.workerAmount
        : accountType === 'client'
        ? countryOverride.clientAmount
        : countryOverride.hybridAmount;
    const resolvedAmt = roundMoney(
      Math.max(
        0,
        Number(specificKey ?? countryOverride.amount ?? acctConfig?.amount ?? config.defaultAmount ?? 0)
      )
    );
    return {
      required: resolvedAmt > 0,
      amount: resolvedAmt,
      currency: String(countryOverride.currency || baseCurrency).toUpperCase(),
      paymentGatewayId: config.paymentGatewayId || '',
      description: config.description || 'One-time account activation fee.',
      ruleSource: 'country_override',
      effectiveDate: config.effectiveDate || '',
    };
  }

  if (acctConfig && Number(acctConfig.amount) > 0) {
    const resolvedAmt = roundMoney(Math.max(0, Number(acctConfig.amount)));
    return {
      required: resolvedAmt > 0,
      amount: resolvedAmt,
      currency: baseCurrency,
      paymentGatewayId: config.paymentGatewayId || '',
      description: config.description || 'One-time account activation fee.',
      ruleSource: 'account_type_default',
      effectiveDate: config.effectiveDate || '',
    };
  }

  const defaultAmt = roundMoney(Math.max(0, Number(config.defaultAmount || 0)));
  return {
    required: defaultAmt > 0,
    amount: defaultAmt,
    currency: baseCurrency,
    paymentGatewayId: config.paymentGatewayId || '',
    description: config.description || 'One-time account activation fee.',
    ruleSource: 'global_default',
    effectiveDate: config.effectiveDate || '',
  };
}

export async function getWithdrawalFeeSettings(idToken?: string): Promise<WithdrawalFeeSettingsConfig> {
  const doc = await readSettingDoc('withdrawal_fee_settings', idToken);
  const cfg = ((doc?.config || doc || {}) as Record<string, unknown>) || {};
  return {
    settingId: 'withdrawal_fee_settings',
    enabled: cfg.enabled === true,
    feeType: cfg.feeType === 'percentage' ? 'percentage' : 'fixed',
    collectionMethod:
      cfg.collectionMethod === 'add_to_deduction' ? 'add_to_deduction' : 'deduct_from_amount',
    fixedFee: roundMoney(Math.max(0, Number(cfg.fixedFee ?? 0))),
    percentageFee: Math.max(0, Number(cfg.percentageFee ?? 0)),
    minFee: roundMoney(Math.max(0, Number(cfg.minFee ?? 0))),
    maxFee: roundMoney(Math.max(0, Number(cfg.maxFee ?? 0))),
    defaultCurrency: String(cfg.defaultCurrency || 'KES').toUpperCase(),
    countryOverrides:
      cfg.countryOverrides && typeof cfg.countryOverrides === 'object'
        ? (cfg.countryOverrides as Record<string, FeeRuleOverride>)
        : {},
    institutionOverrides:
      cfg.institutionOverrides && typeof cfg.institutionOverrides === 'object'
        ? (cfg.institutionOverrides as Record<string, FeeRuleOverride>)
        : {},
    effectiveDate: String(cfg.effectiveDate || ''),
    description: String(cfg.description || DEFAULT_WITHDRAWAL_FEE_SETTINGS.description),
    updatedAt: String(doc?.updatedAt || cfg.updatedAt || DEFAULT_WITHDRAWAL_FEE_SETTINGS.updatedAt),
    updatedByUid: doc?.updatedBy ? String(doc.updatedBy) : undefined,
    updatedByEmail: doc?.updatedByEmail ? String(doc.updatedByEmail) : undefined,
    lastReason: cfg.lastReason ? String(cfg.lastReason) : undefined,
  };
}

export async function saveWithdrawalFeeSettings(
  admin: AdminPrincipal,
  updates: Partial<WithdrawalFeeSettingsConfig>,
  reason: string
): Promise<WithdrawalFeeSettingsConfig> {
  const previous = await getWithdrawalFeeSettings(admin.idToken);
  const now = new Date().toISOString();
  const next: WithdrawalFeeSettingsConfig = {
    ...previous,
    ...updates,
    settingId: 'withdrawal_fee_settings',
    countryOverrides: updates.countryOverrides ?? previous.countryOverrides,
    institutionOverrides: updates.institutionOverrides ?? previous.institutionOverrides,
    defaultCurrency: String(updates.defaultCurrency || previous.defaultCurrency || 'KES').toUpperCase(),
    fixedFee: roundMoney(Math.max(0, Number(updates.fixedFee ?? previous.fixedFee))),
    percentageFee: Math.max(0, Math.min(50, Number(updates.percentageFee ?? previous.percentageFee))),
    minFee: roundMoney(Math.max(0, Number(updates.minFee ?? previous.minFee))),
    maxFee: roundMoney(Math.max(0, Number(updates.maxFee ?? previous.maxFee))),
    updatedAt: now,
    updatedByUid: admin.uid,
    updatedByEmail: admin.email,
    lastReason: reason.trim(),
  };

  await writeSettingDoc(
    'withdrawal_fee_settings',
    {
      settingId: 'withdrawal_fee_settings',
      config: next,
      updatedAt: now,
      updatedBy: admin.uid,
      updatedByEmail: admin.email,
    },
    admin.idToken
  );

  await writeFeeAuditLog({
    admin,
    action: 'WITHDRAWAL_FEE_SETTINGS_UPDATED',
    targetId: 'withdrawal_fee_settings',
    previousConfig: previous,
    newConfig: next,
    reason: reason.trim(),
  });

  return next;
}

export async function getActivationFeeSettings(idToken?: string): Promise<ActivationFeeSettingsConfig> {
  const doc = await readSettingDoc('activation_fee_settings', idToken);
  const cfg = ((doc?.config || doc || {}) as Record<string, unknown>) || {};
  const rawAcct = ((cfg.accountTypeFees || {}) as Record<string, { enabled?: boolean; amount?: number }>) || {};
  return {
    settingId: 'activation_fee_settings',
    enabled: cfg.enabled === true,
    defaultAmount: roundMoney(Math.max(0, Number(cfg.defaultAmount ?? 0))),
    defaultCurrency: String(cfg.defaultCurrency || 'KES').toUpperCase(),
    paymentGatewayId: String(cfg.paymentGatewayId || ''),
    effectiveDate: String(cfg.effectiveDate || ''),
    description: String(cfg.description || DEFAULT_ACTIVATION_FEE_SETTINGS.description),
    exemptExistingActiveUsers: cfg.exemptExistingActiveUsers !== false,
    accountTypeFees: {
      worker: {
        enabled: rawAcct.worker?.enabled !== false,
        amount: roundMoney(Math.max(0, Number(rawAcct.worker?.amount ?? 0))),
      },
      client: {
        enabled: rawAcct.client?.enabled === true,
        amount: roundMoney(Math.max(0, Number(rawAcct.client?.amount ?? 0))),
      },
      hybrid: {
        enabled: rawAcct.hybrid?.enabled !== false,
        amount: roundMoney(Math.max(0, Number(rawAcct.hybrid?.amount ?? 0))),
      },
    },
    countryOverrides:
      cfg.countryOverrides && typeof cfg.countryOverrides === 'object'
        ? (cfg.countryOverrides as Record<string, ActivationCountryOverride>)
        : {},
    updatedAt: String(doc?.updatedAt || cfg.updatedAt || DEFAULT_ACTIVATION_FEE_SETTINGS.updatedAt),
    updatedByUid: doc?.updatedBy ? String(doc.updatedBy) : undefined,
    updatedByEmail: doc?.updatedByEmail ? String(doc.updatedByEmail) : undefined,
    lastReason: cfg.lastReason ? String(cfg.lastReason) : undefined,
  };
}

export async function saveActivationFeeSettings(
  admin: AdminPrincipal,
  updates: Partial<ActivationFeeSettingsConfig>,
  reason: string
): Promise<ActivationFeeSettingsConfig> {
  const previous = await getActivationFeeSettings(admin.idToken);
  const now = new Date().toISOString();
  const next: ActivationFeeSettingsConfig = {
    ...previous,
    ...updates,
    settingId: 'activation_fee_settings',
    defaultAmount: roundMoney(Math.max(0, Number(updates.defaultAmount ?? previous.defaultAmount))),
    defaultCurrency: String(updates.defaultCurrency || previous.defaultCurrency || 'KES').toUpperCase(),
    accountTypeFees: updates.accountTypeFees ?? previous.accountTypeFees,
    countryOverrides: updates.countryOverrides ?? previous.countryOverrides,
    exemptExistingActiveUsers:
      updates.exemptExistingActiveUsers !== undefined
        ? updates.exemptExistingActiveUsers
        : previous.exemptExistingActiveUsers,
    updatedAt: now,
    updatedByUid: admin.uid,
    updatedByEmail: admin.email,
    lastReason: reason.trim(),
  };

  await writeSettingDoc(
    'activation_fee_settings',
    {
      settingId: 'activation_fee_settings',
      config: next,
      updatedAt: now,
      updatedBy: admin.uid,
      updatedByEmail: admin.email,
    },
    admin.idToken
  );

  await writeFeeAuditLog({
    admin,
    action: 'ACTIVATION_FEE_SETTINGS_UPDATED',
    targetId: 'activation_fee_settings',
    previousConfig: previous,
    newConfig: next,
    reason: reason.trim(),
  });

  return next;
}

export async function getQuotaThresholdSettings(idToken?: string): Promise<FirebaseQuotaThresholdConfig> {
  const doc = await readSettingDoc('firebase_quota_thresholds', idToken);
  const cfg = ((doc?.config || doc || {}) as Record<string, unknown>) || {};
  const thresholdsRaw = Array.isArray(cfg.warningThresholds)
    ? cfg.warningThresholds.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0 && n <= 100)
    : DEFAULT_QUOTA_THRESHOLDS.warningThresholds;
  return {
    settingId: 'firebase_quota_thresholds',
    dailyReadCapReference: Math.max(1000, Number(cfg.dailyReadCapReference ?? DEFAULT_QUOTA_THRESHOLDS.dailyReadCapReference)),
    dailyWriteCapReference: Math.max(1000, Number(cfg.dailyWriteCapReference ?? DEFAULT_QUOTA_THRESHOLDS.dailyWriteCapReference)),
    dailyDeleteCapReference: Math.max(1000, Number(cfg.dailyDeleteCapReference ?? DEFAULT_QUOTA_THRESHOLDS.dailyDeleteCapReference)),
    dailyRealtimeUpdatesReference: Math.max(
      1000,
      Number(cfg.dailyRealtimeUpdatesReference ?? DEFAULT_QUOTA_THRESHOLDS.dailyRealtimeUpdatesReference)
    ),
    warningThresholds: thresholdsRaw.length > 0 ? Array.from(new Set(thresholdsRaw)).sort((a, b) => a - b) : [50, 70, 85, 95, 100],
    alertEmailEnabled: cfg.alertEmailEnabled === true,
    updatedAt: String(doc?.updatedAt || cfg.updatedAt || DEFAULT_QUOTA_THRESHOLDS.updatedAt),
    updatedByUid: doc?.updatedBy ? String(doc.updatedBy) : undefined,
    updatedByEmail: doc?.updatedByEmail ? String(doc.updatedByEmail) : undefined,
    lastReason: cfg.lastReason ? String(cfg.lastReason) : undefined,
  };
}

export async function saveQuotaThresholdSettings(
  admin: AdminPrincipal,
  updates: Partial<FirebaseQuotaThresholdConfig>,
  reason: string
): Promise<FirebaseQuotaThresholdConfig> {
  const previous = await getQuotaThresholdSettings(admin.idToken);
  const now = new Date().toISOString();
  const nextThresholds = Array.isArray(updates.warningThresholds)
    ? Array.from(
        new Set(updates.warningThresholds.map((n) => Math.round(Number(n))).filter((n) => n > 0 && n <= 100))
      ).sort((a, b) => a - b)
    : previous.warningThresholds;

  const next: FirebaseQuotaThresholdConfig = {
    ...previous,
    ...updates,
    settingId: 'firebase_quota_thresholds',
    warningThresholds: nextThresholds.length > 0 ? nextThresholds : [50, 70, 85, 95, 100],
    updatedAt: now,
    updatedByUid: admin.uid,
    updatedByEmail: admin.email,
    lastReason: reason.trim(),
  };

  await writeSettingDoc(
    'firebase_quota_thresholds',
    {
      settingId: 'firebase_quota_thresholds',
      config: next,
      updatedAt: now,
      updatedBy: admin.uid,
      updatedByEmail: admin.email,
    },
    admin.idToken
  );

  await writeFeeAuditLog({
    admin,
    action: 'FIREBASE_QUOTA_THRESHOLDS_UPDATED',
    targetId: 'firebase_quota_thresholds',
    previousConfig: previous,
    newConfig: next,
    reason: reason.trim(),
  });

  return next;
}

export function evaluateQuotaAlerts(
  usage: FirestoreUsageSnapshot,
  thresholds: FirebaseQuotaThresholdConfig
): Array<{
  metric: 'reads' | 'writes' | 'deletes';
  observed: number;
  referenceCap: number;
  percent: number;
  highestThresholdCrossed: number;
  severity: 'info' | 'warning' | 'critical';
  message: string;
}> {
  const checks: Array<{ metric: 'reads' | 'writes' | 'deletes'; observed: number; cap: number }> = [
    { metric: 'reads', observed: usage.totals.estimatedBilledReads, cap: thresholds.dailyReadCapReference },
    { metric: 'writes', observed: usage.totals.writes, cap: thresholds.dailyWriteCapReference },
    { metric: 'deletes', observed: usage.totals.deletes, cap: thresholds.dailyDeleteCapReference },
  ];

  const alerts: Array<{
    metric: 'reads' | 'writes' | 'deletes';
    observed: number;
    referenceCap: number;
    percent: number;
    highestThresholdCrossed: number;
    severity: 'info' | 'warning' | 'critical';
    message: string;
  }> = [];

  for (const c of checks) {
    const pct = c.cap > 0 ? Math.round((c.observed / c.cap) * 1000) / 10 : 0;
    const crossed = thresholds.warningThresholds.filter((t) => pct >= t);
    if (crossed.length > 0) {
      const highest = Math.max(...crossed);
      const severity = highest >= 95 ? 'critical' : highest >= 70 ? 'warning' : 'info';
      alerts.push({
        metric: c.metric,
        observed: c.observed,
        referenceCap: c.cap,
        percent: pct,
        highestThresholdCrossed: highest,
        severity,
        message: `Server-observed Firestore ${c.metric} (${c.observed.toLocaleString()}) reached ${pct}% of configured reference cap (${c.cap.toLocaleString()}).`,
      });
    }
  }
  return alerts;
}

function getIsoWeekKey(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const temp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((temp.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export async function buildFeeHistoryAndReport(idToken?: string): Promise<{
  history: FeeCollectionHistoryItem[];
  report: FeeRevenueReport;
  auditLogs: Record<string, unknown>[];
}> {
  const [ledgerRows, withdrawalRows, txRows, auditRows] = await Promise.all([
    listCollectionSafe('financial_ledger', idToken, 300),
    listCollectionSafe('client_withdrawal_requests', idToken, 300),
    listCollectionSafe('transactions', idToken, 300),
    listCollectionSafe('financial_audit_logs', idToken, 100),
  ]);

  const seenIds = new Set<string>();
  const history: FeeCollectionHistoryItem[] = [];
  let pendingActivationFees = 0;

  // 1. Real fee entries from settled financial_ledger
  for (const l of ledgerRows) {
    const entryType = String(l.entryType || '');
    const feeAmt = roundMoney(Number(l.feeAmountKes || (entryType === 'platform_fee' ? l.netAmountKes || l.grossAmountKes : 0)));
    if (feeAmt <= 0) continue;
    const isWithdrawal = entryType.includes('withdrawal') || Boolean(l.withdrawalId);
    const isActivation = entryType.includes('activation');
    // Skip reservation entries to avoid double counting when settled
    if (entryType === 'withdrawal_reservation') continue;
    const id = String(l.ledgerId || l.id || '');
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    history.push({
      id,
      category: isActivation ? 'activation_fee' : isWithdrawal ? 'withdrawal_fee' : 'platform_fee',
      reference: String(l.providerReference || l.withdrawalId || l.transactionId || id),
      userUid: String(l.ownerUid || ''),
      userEmail: String(l.ownerEmail || ''),
      countryCode: String(l.countryCode || 'KE').toUpperCase(),
      institutionId: String(l.institutionId || ''),
      currency: String(l.currency || 'KES').toUpperCase(),
      requestedAmount: roundMoney(Number(l.grossAmountKes || 0)),
      feeAmount: feeAmt,
      netAmount: roundMoney(Number(l.netAmountKes || 0)),
      collectionMethod: l.feeCollectionMethod ? String(l.feeCollectionMethod) : undefined,
      status: 'collected',
      sourceCollection: 'financial_ledger',
      createdAt: String(l.createdAt || ''),
    });
  }

  // 2. Paid/settled client withdrawals that carried a fee (if not already represented in ledger)
  for (const w of withdrawalRows) {
    const status = String(w.status || '');
    if (status !== 'paid' && status !== 'completed') continue;
    const feeAmt = roundMoney(Number(w.feeAmountKes || 0));
    if (feeAmt <= 0) continue;
    const wdId = String(w.withdrawalId || w.id || '');
    if (history.some((h) => h.reference === wdId || h.reference === String(w.withdrawalReference || ''))) {
      continue;
    }
    history.push({
      id: `wfee_${wdId}`,
      category: 'withdrawal_fee',
      reference: String(w.withdrawalReference || wdId),
      userUid: String(w.clientUid || ''),
      userEmail: String(w.clientEmail || ''),
      countryCode: String(w.countryCode || 'KE').toUpperCase(),
      institutionId: String(w.institutionId || ''),
      currency: String(w.currency || 'KES').toUpperCase(),
      requestedAmount: roundMoney(Number(w.grossAmountKes || 0)),
      feeAmount: feeAmt,
      netAmount: roundMoney(Number(w.netAmountKes || 0)),
      collectionMethod: w.feeCollectionMethod ? String(w.feeCollectionMethod) : undefined,
      status,
      sourceCollection: 'client_withdrawal_requests',
      createdAt: String(w.paidAt || w.updatedAt || w.createdAt || ''),
    });
  }

  // 3. Real activation / platform fee transactions
  for (const t of txRows) {
    const txType = String(t.type || '');
    const isActivation = txType === 'activation_fee' || txType === 'account_activation';
    const feeAmt = roundMoney(Number(t.platformFeeKes || (isActivation ? t.amountKes : 0)));
    if (feeAmt <= 0) continue;
    const status = String(t.status || 'pending');
    if (isActivation && status === 'pending') {
      pendingActivationFees = roundMoney(pendingActivationFees + feeAmt);
    }
    const id = String(t.transactionId || t.id || '');
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    history.push({
      id,
      category: isActivation ? 'activation_fee' : 'platform_fee',
      reference: String(t.providerRef || id),
      userUid: String(t.userId || ''),
      userEmail: String(t.userEmail || ''),
      countryCode: String(t.countryCode || 'KE').toUpperCase(),
      institutionId: String(t.provider || ''),
      currency: String(t.currency || 'KES').toUpperCase(),
      requestedAmount: roundMoney(Number(t.amountKes || 0)),
      feeAmount: feeAmt,
      netAmount: roundMoney(Number(t.amountKes || 0) - feeAmt),
      status,
      sourceCollection: 'transactions',
      createdAt: String(t.createdAt || ''),
    });
  }

  history.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const collected = history.filter((h) => ['collected', 'paid', 'completed', 'verified'].includes(h.status));
  const nowMs = Date.now();
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);
  const ms7d = 7 * 86400_000;
  const ms30d = 30 * 86400_000;

  let totalFeeRevenue = 0;
  let withdrawalFees = 0;
  let activationFees = 0;
  let otherPlatformFees = 0;
  let today = 0;
  let last7Days = 0;
  let last30Days = 0;

  const dailyMap = new Map<string, { date: string; total: number; withdrawalFees: number; activationFees: number; count: number }>();
  const weeklyMap = new Map<string, { week: string; total: number; withdrawalFees: number; activationFees: number; count: number }>();
  const monthlyMap = new Map<string, { month: string; total: number; withdrawalFees: number; activationFees: number; count: number }>();
  const countryMap = new Map<string, { countryCode: string; total: number; withdrawalFees: number; activationFees: number; count: number }>();
  const categoryMap = new Map<string, { category: string; total: number; count: number }>();

  for (const item of collected) {
    totalFeeRevenue = roundMoney(totalFeeRevenue + item.feeAmount);
    if (item.category === 'withdrawal_fee') withdrawalFees = roundMoney(withdrawalFees + item.feeAmount);
    else if (item.category === 'activation_fee') activationFees = roundMoney(activationFees + item.feeAmount);
    else otherPlatformFees = roundMoney(otherPlatformFees + item.feeAmount);

    const dateStr = item.createdAt ? item.createdAt.slice(0, 10) : 'unknown';
    const monthStr = item.createdAt ? item.createdAt.slice(0, 7) : 'unknown';
    const weekStr = item.createdAt ? getIsoWeekKey(item.createdAt) : 'unknown';
    const ts = item.createdAt ? Date.parse(item.createdAt) : NaN;

    if (dateStr === todayKey) today = roundMoney(today + item.feeAmount);
    if (Number.isFinite(ts) && nowMs - ts <= ms7d) last7Days = roundMoney(last7Days + item.feeAmount);
    if (Number.isFinite(ts) && nowMs - ts <= ms30d) last30Days = roundMoney(last30Days + item.feeAmount);

    const d = dailyMap.get(dateStr) || { date: dateStr, total: 0, withdrawalFees: 0, activationFees: 0, count: 0 };
    d.total = roundMoney(d.total + item.feeAmount);
    if (item.category === 'withdrawal_fee') d.withdrawalFees = roundMoney(d.withdrawalFees + item.feeAmount);
    if (item.category === 'activation_fee') d.activationFees = roundMoney(d.activationFees + item.feeAmount);
    d.count += 1;
    dailyMap.set(dateStr, d);

    const w = weeklyMap.get(weekStr) || { week: weekStr, total: 0, withdrawalFees: 0, activationFees: 0, count: 0 };
    w.total = roundMoney(w.total + item.feeAmount);
    if (item.category === 'withdrawal_fee') w.withdrawalFees = roundMoney(w.withdrawalFees + item.feeAmount);
    if (item.category === 'activation_fee') w.activationFees = roundMoney(w.activationFees + item.feeAmount);
    w.count += 1;
    weeklyMap.set(weekStr, w);

    const m = monthlyMap.get(monthStr) || { month: monthStr, total: 0, withdrawalFees: 0, activationFees: 0, count: 0 };
    m.total = roundMoney(m.total + item.feeAmount);
    if (item.category === 'withdrawal_fee') m.withdrawalFees = roundMoney(m.withdrawalFees + item.feeAmount);
    if (item.category === 'activation_fee') m.activationFees = roundMoney(m.activationFees + item.feeAmount);
    m.count += 1;
    monthlyMap.set(monthStr, m);

    const c = countryMap.get(item.countryCode) || { countryCode: item.countryCode, total: 0, withdrawalFees: 0, activationFees: 0, count: 0 };
    c.total = roundMoney(c.total + item.feeAmount);
    if (item.category === 'withdrawal_fee') c.withdrawalFees = roundMoney(c.withdrawalFees + item.feeAmount);
    if (item.category === 'activation_fee') c.activationFees = roundMoney(c.activationFees + item.feeAmount);
    c.count += 1;
    countryMap.set(item.countryCode, c);

    const cat = categoryMap.get(item.category) || { category: item.category, total: 0, count: 0 };
    cat.total = roundMoney(cat.total + item.feeAmount);
    cat.count += 1;
    categoryMap.set(item.category, cat);
  }

  const feeAuditLogs = auditRows
    .filter((a) => String(a.action || '').includes('FEE') || String(a.action || '').includes('QUOTA'))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 40);

  return {
    history: history.slice(0, 250),
    report: {
      generatedAt: new Date().toISOString(),
      currency: 'KES',
      totals: {
        totalFeeRevenue,
        withdrawalFees,
        activationFees,
        otherPlatformFees,
        transactionCount: collected.length,
        pendingActivationFees,
      },
      byPeriod: {
        today,
        last7Days,
        last30Days,
      },
      daily: Array.from(dailyMap.values()).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30),
      weekly: Array.from(weeklyMap.values()).sort((a, b) => b.week.localeCompare(a.week)).slice(0, 12),
      monthly: Array.from(monthlyMap.values()).sort((a, b) => b.month.localeCompare(a.month)).slice(0, 12),
      byCountry: Array.from(countryMap.values()).sort((a, b) => b.total - a.total),
      byCategory: Array.from(categoryMap.values()).sort((a, b) => b.total - a.total),
    },
    auditLogs: feeAuditLogs,
  };
}

export async function initiateUserActivationPayment(params: {
  uid: string;
  email: string;
  accountType: ActivationAccountType;
  countryCode: string;
  isExistingActiveUser: boolean;
  idToken: string;
}): Promise<{
  required: boolean;
  transaction?: Record<string, unknown>;
  resolution: ActivationFeeResolutionResult;
}> {
  const config = await getActivationFeeSettings(params.idToken);
  const resolution = resolveConfiguredActivationFee({
    accountType: params.accountType,
    countryCode: params.countryCode,
    isExistingActiveUser: params.isExistingActiveUser,
    config,
  });

  if (!resolution.required) {
    return { required: false, resolution };
  }

  // Prevent duplicate pending activation payment references for the same user
  const existingTxs = await firestoreQueryByField('transactions', 'userId', 'EQUAL', params.uid, params.idToken, 50).catch(() => []);
  const pendingActivation = existingTxs.find(
    (t) =>
      String(t.type || '') === 'activation_fee' &&
      (String(t.status || '') === 'pending' || String(t.status || '') === 'verified' || String(t.status || '') === 'paid')
  );
  if (pendingActivation) {
    return { required: true, transaction: pendingActivation, resolution };
  }

  const now = new Date().toISOString();
  const ref = `ACT-${new Date().getUTCFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const txId = `tx_act_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const txDoc: Record<string, unknown> = {
    transactionId: txId,
    userId: params.uid,
    userEmail: params.email,
    type: 'activation_fee',
    accountType: params.accountType,
    countryCode: String(params.countryCode || 'KE').toUpperCase(),
    currency: resolution.currency,
    amountKes: resolution.amount,
    platformFeeKes: resolution.amount,
    provider: resolution.paymentGatewayId || 'unconfigured',
    providerRef: ref,
    status: 'pending',
    description: resolution.description || 'One-time account activation fee (awaiting verified payment confirmation).',
    reconciled: false,
    createdAt: now,
    updatedAt: now,
  };

  await firestoreSetDoc('transactions', txId, txDoc, params.idToken);
  return { required: true, transaction: txDoc, resolution };
}

export async function getFirebaseUsageReportWithAlerts(idToken?: string) {
  const [usage, thresholds] = await Promise.all([
    Promise.resolve(getFirestoreUsageSnapshot()),
    getQuotaThresholdSettings(idToken),
  ]);
  const alerts = evaluateQuotaAlerts(usage, thresholds);
  return {
    usage,
    thresholds,
    alerts,
    notes: [
      'Metrics reflect observed server-side Firestore REST calls since this server process started.',
      'For exact project-wide billing totals, client SDK reads, and real-time listener charges, check Firebase Console -> Usage and billing.',
      'Short-TTL (45s) read-through caching and request deduplication apply ONLY to non-sensitive config/public collections; wallets, balances, withdrawals, and payment statuses are never cached.',
    ],
  };
}
