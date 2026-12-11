import crypto from 'node:crypto';
import { buildReferralLink, OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import type {
  ReferralRecord,
  ReferralTransactionRecord,
} from '../../src/types/admin.ts';
import {
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreGetDocWithMeta,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
  type AtomicWriteOperation,
} from '../firestoreRest.ts';
import { getClientPayoutSettings } from './clientFinance.ts';
import { getCachedAdminIdToken, triggerAutomaticWorkflowEmail } from './messaging.ts';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function normalizeReferralCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return '';
  return digits.length >= 9 ? digits.slice(-9) : digits;
}

function generateCandidateCode(): string {
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return `SWAS-C${suffix}`;
}

export async function generateUniqueReferralCode(idToken: string): Promise<string> {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const candidate = generateCandidateCode();
    const existing = await firestoreGetDoc('referral_codes', candidate).catch(() => null);
    if (!existing) {
      return candidate;
    }
  }
  const fallback = `SWAS-C${crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)}`;
  const check = await firestoreGetDoc('referral_codes', fallback).catch(() => null);
  if (check) {
    throw new Error('Unable to allocate a unique client referral code.');
  }
  // ensure unused idToken reference lint-clean
  void idToken;
  return fallback;
}

export async function ensureClientReferralProfile(params: {
  uid: string;
  fullName: string;
  idToken: string;
}): Promise<{ referralCode: string; referralLink: string }> {
  const { uid, fullName, idToken } = params;
  const [userDoc, clientDoc] = await Promise.all([
    firestoreGetDoc('users', uid, idToken).catch(() => null),
    firestoreGetDoc('clients', uid, idToken).catch(() => null),
  ]);

  const existingCodeRaw =
    (typeof clientDoc?.referralCode === 'string' && clientDoc.referralCode) ||
    (typeof userDoc?.referralCode === 'string' && userDoc.referralCode) ||
    '';

  const now = new Date().toISOString();
  const firstName =
    (typeof userDoc?.firstName === 'string' && userDoc.firstName.trim()) ||
    fullName.trim().split(/\s+/)[0] ||
    'SWAS Client';

  if (existingCodeRaw) {
    const code = normalizeReferralCode(existingCodeRaw);
    const codeLookup = await firestoreGetDoc('referral_codes', code).catch(() => null);
    if (!codeLookup) {
      await firestoreSetDoc(
        'referral_codes',
        code,
        {
          code,
          ownerUid: uid,
          referrerFirstName: firstName,
          active: true,
          createdAt: now,
        },
        idToken
      ).catch(() => undefined);
    }
    return {
      referralCode: code,
      referralLink: buildReferralLink(code),
    };
  }

  const newCode = await generateUniqueReferralCode(idToken);

  await firestoreSetDoc(
    'referral_codes',
    newCode,
    {
      code: newCode,
      ownerUid: uid,
      referrerFirstName: firstName,
      active: true,
      createdAt: now,
    },
    idToken
  );

  if (userDoc) {
    await firestorePatchFields(
      'users',
      uid,
      { referralCode: newCode, updatedAt: now },
      idToken
    ).catch(() => undefined);
  }
  if (clientDoc) {
    await firestorePatchFields(
      'clients',
      uid,
      { referralCode: newCode, updatedAt: now },
      idToken
    ).catch(() => undefined);
  }

  return {
    referralCode: newCode,
    referralLink: buildReferralLink(newCode),
  };
}

export async function validatePublicReferralCode(rawCode: string): Promise<{
  valid: boolean;
  code?: string;
  referrerFirstName?: string;
  referrerUid?: string;
  error?: string;
}> {
  const code = normalizeReferralCode(rawCode);
  if (!code || code.length < 5 || code.length > 32) {
    return { valid: false, error: 'Invalid referral code format.' };
  }
  const codeDoc = await firestoreGetDoc('referral_codes', code).catch(() => null);
  if (!codeDoc || codeDoc.active === false) {
    return { valid: false, error: 'Referral code was not found or is no longer active.' };
  }
  return {
    valid: true,
    code,
    referrerFirstName: String(codeDoc.referrerFirstName || 'Verified SWAS Client'),
    referrerUid: String(codeDoc.ownerUid || ''),
  };
}

export async function attributeClientReferral(params: {
  referredUid: string;
  referredEmail: string;
  referredPhone?: string;
  referredName: string;
  referralCode: string;
  idToken: string;
}): Promise<
  | { attributed: true; referral: ReferralRecord }
  | { attributed: false; reason: string }
> {
  const code = normalizeReferralCode(params.referralCode);
  if (!code) {
    return { attributed: false, reason: 'No referral code provided.' };
  }

  const existingReferral = await firestoreGetDoc('referrals', params.referredUid, params.idToken).catch(
    () => null
  );
  if (existingReferral) {
    return { attributed: false, reason: 'Referral attribution is already locked for this account.' };
  }

  const codeDoc = await firestoreGetDoc('referral_codes', code).catch(() => null);
  if (!codeDoc || codeDoc.active === false || typeof codeDoc.ownerUid !== 'string') {
    return { attributed: false, reason: 'Referral code is invalid or inactive.' };
  }

  const referrerUid = codeDoc.ownerUid;
  if (referrerUid === params.referredUid) {
    return { attributed: false, reason: 'Self-referrals are not permitted.' };
  }

  const adminToken = getCachedAdminIdToken();
  const referrerUser = adminToken
    ? await firestoreGetDoc('users', referrerUid, adminToken).catch(() => null)
    : null;
  const referrerClient = adminToken
    ? await firestoreGetDoc('clients', referrerUid, adminToken).catch(() => null)
    : null;

  const referrerEmail = normalizeEmail(referrerUser?.email || referrerClient?.email);
  const referrerPhone = normalizePhone(referrerUser?.phone || referrerClient?.phone);
  const referredEmailNorm = normalizeEmail(params.referredEmail);
  const referredPhoneNorm = normalizePhone(params.referredPhone);

  if (referrerEmail && referredEmailNorm && referrerEmail === referredEmailNorm) {
    return { attributed: false, reason: 'Self-referrals sharing an email address are blocked.' };
  }
  if (referrerPhone && referredPhoneNorm && referrerPhone === referredPhoneNorm) {
    return { attributed: false, reason: 'Self-referrals sharing a phone number are blocked.' };
  }
  if (referrerUser && referrerUser.status && referrerUser.status !== 'active') {
    return { attributed: false, reason: 'Referring client account is not in active standing.' };
  }

  const financeSettings = await getClientPayoutSettings(params.idToken).catch(() => null);
  if (financeSettings?.referralProgramEnabled === false) {
    return { attributed: false, reason: 'Client referral programme is currently paused.' };
  }

  const rewardUsd = Number(financeSettings?.referralRewardUsd || 5);
  const now = new Date().toISOString();
  const referrerName =
    String(
      referrerClient?.name ||
        referrerUser?.fullName ||
        codeDoc.referrerFirstName ||
        'SWAS Client'
    ).trim() || 'SWAS Client';

  const record: ReferralRecord = {
    referredClientUid: params.referredUid,
    referredClientName: params.referredName,
    referredClientEmail: referredEmailNorm,
    referrerUid,
    referrerName,
    referrerEmail,
    referralCode: code,
    status: 'registered',
    qualificationStatus: 'pending',
    rewardStatus: 'pending',
    rewardUsd,
    rewardKes: 0,
    createdAt: now,
    updatedAt: now,
  };

  await firestoreSetDoc('referrals', params.referredUid, record as unknown as Record<string, unknown>, params.idToken);

  await Promise.all([
    firestorePatchFields(
      'users',
      params.referredUid,
      { referredByCode: code, referredByUid: referrerUid, referredAt: now, updatedAt: now },
      params.idToken
    ).catch(() => undefined),
    firestorePatchFields(
      'clients',
      params.referredUid,
      { referredByCode: code, referredByUid: referrerUid, referredAt: now, updatedAt: now },
      params.idToken
    ).catch(() => undefined),
  ]);

  if (referrerEmail) {
    void triggerAutomaticWorkflowEmail({
      toEmail: referrerEmail,
      recipientName: referrerName,
      recipientUid: referrerUid,
      recipientType: 'client',
      department: 'client_management',
      eventType: 'referral_registered',
      subject: `SWAS TASKS – ${params.referredName} Registered Using Your Referral Link`,
      title: 'New Client Referral Registered',
      greeting: `Hello ${referrerName},`,
      bodyText: `${params.referredName} just created a SWAS TASKS Client account with your referral code ${code}. Once they complete and approve their first qualifying task, your $${rewardUsd.toFixed(2)} USD reward will be verified and credited automatically.`,
      ctaLabel: 'Open Referral Dashboard →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      vars: {
        DISPLAY_NAME: referrerName,
        CLIENT_NAME: params.referredName,
        TRANSACTION_REFERENCE: code,
        LINK: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      },
      sourceRecord: `referrals/${params.referredUid}`,
      idempotencyKey: `ref_reg_${params.referredUid}`,
      triggeredByUid: params.referredUid,
      triggeredByEmail: referredEmailNorm,
      idToken: params.idToken,
    }).catch(() => undefined);
  }

  return { attributed: true, referral: record };
}

export async function resolveVerifiedUsdToKesRate(idToken?: string): Promise<{
  rate: number;
  source: 'admin_settings' | 'exchange_rate_api' | 'unconfigured';
}> {
  const settings = await getClientPayoutSettings(idToken).catch(() => null);
  const configured = Number(settings?.usdToKesRate || 0);
  if (Number.isFinite(configured) && configured > 0) {
    return { rate: Math.round(configured * 100) / 100, source: 'admin_settings' };
  }

  const apiKey = (process.env.EXCHANGE_RATE_API_KEY || '').trim();
  if (apiKey) {
    try {
      const res = await fetch(
        `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/pair/USD/KES`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (res.ok) {
        const json = (await res.json()) as { conversion_rate?: unknown };
        const rate = Number(json.conversion_rate || 0);
        if (Number.isFinite(rate) && rate > 0) {
          return { rate: Math.round(rate * 100) / 100, source: 'exchange_rate_api' };
        }
      }
    } catch {
      // fall through cleanly without inventing a fake FX rate
    }
  }

  return { rate: 0, source: 'unconfigured' };
}

export async function processReferralQualificationReward(params: {
  clientUid: string;
  taskId: string;
  taskTitle: string;
  idToken: string;
}): Promise<{
  processed: boolean;
  status?: 'credited' | 'pending_fx' | 'skipped';
  reason?: string;
  rewardUsd?: number;
  rewardKes?: number;
}> {
  const refMeta = await firestoreGetDocWithMeta('referrals', params.clientUid, params.idToken).catch(
    () => null
  );
  if (!refMeta) {
    return { processed: false, status: 'skipped', reason: 'Client has no referral record.' };
  }

  const refDoc = refMeta.data;
  const referralStatus = String(refDoc.status || 'registered');
  if (referralStatus === 'flagged' || referralStatus === 'suspended' || refDoc.rewardStatus === 'blocked') {
    return { processed: false, status: 'skipped', reason: `Referral is ${referralStatus}.` };
  }
  if (refDoc.rewardStatus === 'credited' || refDoc.qualificationStatus === 'qualified') {
    return { processed: false, status: 'skipped', reason: 'Referral reward has already been processed.' };
  }

  const txId = `refwd_${params.clientUid}`;
  const existingTx = await firestoreGetDoc('referral_transactions', txId, params.idToken).catch(
    () => null
  );
  if (existingTx) {
    return { processed: false, status: 'skipped', reason: 'Deterministic referral reward transaction already exists.' };
  }

  const referrerUid = String(refDoc.referrerUid || '');
  if (!referrerUid || referrerUid === params.clientUid) {
    return { processed: false, status: 'skipped', reason: 'Invalid or self-referring referrer UID.' };
  }

  const settings = await getClientPayoutSettings(params.idToken).catch(() => null);
  if (settings?.referralProgramEnabled === false) {
    return { processed: false, status: 'skipped', reason: 'Referral programme is paused.' };
  }

  const rewardUsd = Number(refDoc.rewardUsd || settings?.referralRewardUsd || 5);
  const fx = await resolveVerifiedUsdToKesRate(params.idToken);
  const canCreditKesWallet = fx.rate > 0;
  const rewardKes = canCreditKesWallet ? Math.round(rewardUsd * fx.rate * 100) / 100 : 0;

  const now = new Date().toISOString();
  const walletMeta = canCreditKesWallet
    ? await firestoreGetDocWithMeta('wallets', referrerUid, params.idToken).catch(() => null)
    : null;
  const creditKesNow = Boolean(canCreditKesWallet && walletMeta);

  const nextStatus = creditKesNow ? 'credited' : 'pending_fx';
  const nextRewardStatus = creditKesNow ? 'credited' : 'pending_fx';
  const ledgerTxId = `tx_ref_${params.clientUid}`;

  const writes: AtomicWriteOperation[] = [
    {
      collection: 'referrals',
      docId: params.clientUid,
      payload: {
        status: nextStatus,
        qualificationStatus: 'qualified',
        rewardStatus: nextRewardStatus,
        rewardUsd,
        rewardKes: creditKesNow ? rewardKes : 0,
        ...(creditKesNow ? { usdToKesRate: fx.rate } : {}),
        qualifyingTaskId: params.taskId,
        qualifyingTaskTitle: params.taskTitle.slice(0, 200),
        qualifiedAt: now,
        ...(creditKesNow ? { creditedAt: now } : {}),
        transactionId: txId,
        updatedAt: now,
      },
      updateMaskFields: [
        'status',
        'qualificationStatus',
        'rewardStatus',
        'rewardUsd',
        'rewardKes',
        ...(creditKesNow ? ['usdToKesRate', 'creditedAt'] : []),
        'qualifyingTaskId',
        'qualifyingTaskTitle',
        'qualifiedAt',
        'transactionId',
        'updatedAt',
      ],
      ...(refMeta.updateTime ? { currentDocument: { updateTime: refMeta.updateTime } } : {}),
    },
    {
      collection: 'referral_transactions',
      docId: txId,
      payload: {
        transactionId: txId,
        referralId: params.clientUid,
        referrerUid,
        referrerEmail: String(refDoc.referrerEmail || ''),
        referrerName: String(refDoc.referrerName || 'SWAS Client'),
        referredClientUid: params.clientUid,
        referredClientName: String(refDoc.referredClientName || 'Referred Client'),
        referralCode: String(refDoc.referralCode || ''),
        taskId: params.taskId,
        taskTitle: params.taskTitle.slice(0, 200),
        amountUsd: rewardUsd,
        amountKes: creditKesNow ? rewardKes : 0,
        ...(creditKesNow ? { usdToKesRate: fx.rate } : {}),
        currency: creditKesNow ? 'KES' : 'USD',
        status: nextRewardStatus,
        note: creditKesNow
          ? `Automatic $${rewardUsd.toFixed(2)} USD referral reward credited (${fx.rate} KES/USD) on qualifying task ${params.taskId}.`
          : `Qualified $${rewardUsd.toFixed(2)} USD referral reward awaiting verified USD/KES rate in Finance Control.`,
        createdAt: now,
        updatedAt: now,
      },
      currentDocument: { exists: false },
    },
  ];

  if (creditKesNow && walletMeta) {
    const prevAvailable = Number(walletMeta.data.availableBalanceKes || 0);
    const prevEarned = Number(walletMeta.data.totalEarnedKes || 0);
    writes.push({
      collection: 'wallets',
      docId: referrerUid,
      payload: {
        availableBalanceKes: Math.round((prevAvailable + rewardKes) * 100) / 100,
        totalEarnedKes: Math.round((prevEarned + rewardKes) * 100) / 100,
        updatedAt: now,
      },
      updateMaskFields: ['availableBalanceKes', 'totalEarnedKes', 'updatedAt'],
      ...(walletMeta.updateTime ? { currentDocument: { updateTime: walletMeta.updateTime } } : {}),
    });

    writes.push({
      collection: 'transactions',
      docId: ledgerTxId,
      payload: {
        transactionId: ledgerTxId,
        userId: referrerUid,
        type: 'referral_bonus',
        amountKes: rewardKes,
        platformFeeKes: 0,
        currency: 'KES',
        provider: 'referral_program',
        providerRef: txId,
        taskId: params.taskId,
        note: `$${rewardUsd.toFixed(2)} USD Referral Reward (${String(refDoc.referralCode || '')}) @ ${fx.rate} KES/USD`,
        status: 'verified',
        reconciled: true,
        createdAt: now,
      },
      currentDocument: { exists: false },
    });
  }

  await firestoreCommitWrites(writes, params.idToken);

  const referrerEmail = String(refDoc.referrerEmail || '');
  const referrerName = String(refDoc.referrerName || 'SWAS Client');
  if (referrerEmail) {
    void triggerAutomaticWorkflowEmail({
      toEmail: referrerEmail,
      recipientName: referrerName,
      recipientUid: referrerUid,
      recipientType: 'client',
      department: 'client_management',
      eventType: 'referral_reward_credited',
      subject: creditKesNow
        ? `SWAS TASKS – $${rewardUsd.toFixed(2)} USD (KES ${rewardKes.toLocaleString('en-KE')}) Referral Reward Credited`
        : `SWAS TASKS – $${rewardUsd.toFixed(2)} USD Referral Reward Qualified`,
      title: creditKesNow ? 'Referral Reward Credited to Your Wallet' : 'Referral Reward Qualified',
      greeting: `Hello ${referrerName},`,
      bodyText: creditKesNow
        ? `Your referred client (${String(refDoc.referredClientName || 'Referred Client')}) completed and approved their first qualifying task ("${params.taskTitle}"). Your $${rewardUsd.toFixed(2)} USD referral reward (KES ${rewardKes.toLocaleString('en-KE')} at ${fx.rate} KES/USD, Ref: ${txId}) is now in your wallet.`
        : `Your referred client (${String(refDoc.referredClientName || 'Referred Client')}) completed and approved their first qualifying task ("${params.taskTitle}"). Your $${rewardUsd.toFixed(2)} USD referral reward (Ref: ${txId}) is qualified and queued for KES conversion settlement.`,
      ctaLabel: 'Open My Referral Rewards →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      vars: {
        DISPLAY_NAME: referrerName,
        CLIENT_NAME: String(refDoc.referredClientName || 'Referred Client'),
        TASK_TITLE: params.taskTitle,
        AMOUNT: creditKesNow ? rewardKes.toLocaleString('en-KE') : rewardUsd.toFixed(2),
        CURRENCY: creditKesNow ? 'KES' : 'USD',
        TRANSACTION_REFERENCE: txId,
        LINK: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      },
      sourceRecord: `referrals/${params.clientUid}`,
      idempotencyKey: `ref_reward_${params.clientUid}`,
      triggeredByUid: params.clientUid,
      idToken: params.idToken,
    }).catch(() => undefined);
  }

  return {
    processed: true,
    status: nextStatus,
    rewardUsd,
    rewardKes: creditKesNow ? rewardKes : 0,
  };
}

export async function settlePendingFxReferral(params: {
  referredClientUid: string;
  adminUid: string;
  adminEmail: string;
  idToken: string;
}): Promise<{ rewardUsd: number; rewardKes: number; usdToKesRate: number }> {
  const refMeta = await firestoreGetDocWithMeta('referrals', params.referredClientUid, params.idToken);
  if (!refMeta) {
    throw new Error('Referral record not found.');
  }
  const refDoc = refMeta.data;
  if (refDoc.rewardStatus !== 'pending_fx') {
    throw new Error(`Referral reward status is '${String(refDoc.rewardStatus)}', not pending_fx.`);
  }
  const fx = await resolveVerifiedUsdToKesRate(params.idToken);
  if (fx.rate <= 0) {
    throw new Error(
      'Configure a positive USD-to-KES exchange rate in Finance / Referral Settings before settling FX rewards.'
    );
  }

  const referrerUid = String(refDoc.referrerUid || '');
  const rewardUsd = Number(refDoc.rewardUsd || 5);
  const rewardKes = Math.round(rewardUsd * fx.rate * 100) / 100;
  const walletMeta = await firestoreGetDocWithMeta('wallets', referrerUid, params.idToken);
  if (!walletMeta) {
    throw new Error(`Referrer wallet wallets/${referrerUid} was not found.`);
  }

  const txId = `refwd_${params.referredClientUid}`;
  const txMeta = await firestoreGetDocWithMeta('referral_transactions', txId, params.idToken);
  const ledgerTxId = `tx_ref_${params.referredClientUid}`;
  const now = new Date().toISOString();

  const writes: AtomicWriteOperation[] = [
    {
      collection: 'referrals',
      docId: params.referredClientUid,
      payload: {
        status: 'credited',
        rewardStatus: 'credited',
        rewardKes,
        usdToKesRate: fx.rate,
        creditedAt: now,
        reviewedByUid: params.adminUid,
        reviewedByEmail: params.adminEmail,
        reviewedAt: now,
        updatedAt: now,
      },
      updateMaskFields: [
        'status',
        'rewardStatus',
        'rewardKes',
        'usdToKesRate',
        'creditedAt',
        'reviewedByUid',
        'reviewedByEmail',
        'reviewedAt',
        'updatedAt',
      ],
      ...(refMeta.updateTime ? { currentDocument: { updateTime: refMeta.updateTime } } : {}),
    },
    {
      collection: 'referral_transactions',
      docId: txId,
      payload: {
        amountKes: rewardKes,
        usdToKesRate: fx.rate,
        currency: 'KES',
        status: 'credited',
        note: `Settled $${rewardUsd.toFixed(2)} USD at ${fx.rate} KES/USD by ${params.adminEmail}`,
        updatedAt: now,
      },
      updateMaskFields: ['amountKes', 'usdToKesRate', 'currency', 'status', 'note', 'updatedAt'],
      ...(txMeta?.updateTime ? { currentDocument: { updateTime: txMeta.updateTime } } : {}),
    },
    {
      collection: 'wallets',
      docId: referrerUid,
      payload: {
        availableBalanceKes: Math.round((Number(walletMeta.data.availableBalanceKes || 0) + rewardKes) * 100) / 100,
        totalEarnedKes: Math.round((Number(walletMeta.data.totalEarnedKes || 0) + rewardKes) * 100) / 100,
        updatedAt: now,
      },
      updateMaskFields: ['availableBalanceKes', 'totalEarnedKes', 'updatedAt'],
      ...(walletMeta.updateTime ? { currentDocument: { updateTime: walletMeta.updateTime } } : {}),
    },
    {
      collection: 'transactions',
      docId: ledgerTxId,
      payload: {
        transactionId: ledgerTxId,
        userId: referrerUid,
        type: 'referral_bonus',
        amountKes: rewardKes,
        platformFeeKes: 0,
        currency: 'KES',
        provider: 'referral_program',
        providerRef: txId,
        taskId: String(refDoc.qualifyingTaskId || ''),
        processedByUid: params.adminUid,
        processedByEmail: params.adminEmail,
        note: `$${rewardUsd.toFixed(2)} USD Referral Reward settled (${String(refDoc.referralCode || '')}) @ ${fx.rate} KES/USD`,
        status: 'verified',
        reconciled: true,
        createdAt: now,
      },
      currentDocument: { exists: false },
    },
  ];

  await firestoreCommitWrites(writes, params.idToken);

  const referrerEmail = String(refDoc.referrerEmail || '');
  const referrerName = String(refDoc.referrerName || 'SWAS Client');
  if (referrerEmail) {
    void triggerAutomaticWorkflowEmail({
      toEmail: referrerEmail,
      recipientName: referrerName,
      recipientUid: referrerUid,
      recipientType: 'client',
      department: 'client_management',
      eventType: 'referral_reward_credited',
      subject: `SWAS TASKS – $${rewardUsd.toFixed(2)} USD (KES ${rewardKes.toLocaleString('en-KE')}) Referral Reward Credited`,
      title: 'Referral Reward Credited to Your Wallet',
      greeting: `Hello ${referrerName},`,
      bodyText: `Your $${rewardUsd.toFixed(2)} USD referral reward for ${String(refDoc.referredClientName || 'your referred client')} has been converted at ${fx.rate} KES/USD (KES ${rewardKes.toLocaleString('en-KE')}) and credited to your wallet (Ref: ${txId}).`,
      ctaLabel: 'Open My Referral Rewards →',
      ctaUrl: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      vars: {
        DISPLAY_NAME: referrerName,
        CLIENT_NAME: String(refDoc.referredClientName || 'Referred Client'),
        TASK_TITLE: String(refDoc.qualifyingTaskTitle || 'Qualifying Task'),
        AMOUNT: rewardKes.toLocaleString('en-KE'),
        CURRENCY: 'KES',
        TRANSACTION_REFERENCE: txId,
        LINK: `${OFFICIAL_PLATFORM_URL}/client/referrals`,
      },
      sourceRecord: `referrals/${params.referredClientUid}`,
      idempotencyKey: `ref_settle_${params.referredClientUid}`,
      triggeredByUid: params.adminUid,
      triggeredByEmail: params.adminEmail,
      idToken: params.idToken,
    }).catch(() => undefined);
  }

  return { rewardUsd, rewardKes, usdToKesRate: fx.rate };
}

export async function listClientReferralSummary(params: {
  uid: string;
  fullName: string;
  idToken: string;
}): Promise<{
  referralCode: string;
  referralLink: string;
  referralProgramEnabled: boolean;
  rewardPerReferralUsd: number;
  usdToKesRate: number;
  referrals: ReferralRecord[];
  transactions: ReferralTransactionRecord[];
}> {
  const [{ referralCode, referralLink }, referralsRaw, txRaw, settings, fx] = await Promise.all([
    ensureClientReferralProfile({ uid: params.uid, fullName: params.fullName, idToken: params.idToken }),
    firestoreQueryByField('referrals', 'referrerUid', 'EQUAL', params.uid, params.idToken).catch(() => []),
    firestoreQueryByField('referral_transactions', 'referrerUid', 'EQUAL', params.uid, params.idToken).catch(() => []),
    getClientPayoutSettings(params.idToken).catch(() => null),
    resolveVerifiedUsdToKesRate(params.idToken).catch(() => ({ rate: 0, source: 'unconfigured' as const })),
  ]);

  const referrals = (referralsRaw as unknown as ReferralRecord[]).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
  const transactions = (txRaw as unknown as ReferralTransactionRecord[]).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );

  return {
    referralCode,
    referralLink,
    referralProgramEnabled: settings?.referralProgramEnabled !== false,
    rewardPerReferralUsd: Number(settings?.referralRewardUsd || 5),
    usdToKesRate: fx.rate,
    referrals,
    transactions,
  };
}

export async function listAdminReferrals(idToken: string): Promise<{
  referrals: ReferralRecord[];
  transactions: ReferralTransactionRecord[];
  settings: { referralProgramEnabled: boolean; referralRewardUsd: number; usdToKesRate: number };
}> {
  const [referralsRaw, txRaw, settings] = await Promise.all([
    firestoreListCollection('referrals', idToken).catch(() => []),
    firestoreListCollection('referral_transactions', idToken).catch(() => []),
    getClientPayoutSettings(idToken).catch(() => null),
  ]);
  return {
    referrals: (referralsRaw as unknown as ReferralRecord[]).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    ),
    transactions: (txRaw as unknown as ReferralTransactionRecord[]).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    ),
    settings: {
      referralProgramEnabled: settings?.referralProgramEnabled !== false,
      referralRewardUsd: Number(settings?.referralRewardUsd || 5),
      usdToKesRate: Number(settings?.usdToKesRate || 0),
    },
  };
}
