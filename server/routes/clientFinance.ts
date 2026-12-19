import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { z } from 'zod';
import { verifyFirebaseIdToken } from '../firebaseAuth.ts';
import {
  isApprovedAccountDoc,
  resolveCanonicalAccountStatus,
} from '../services/workflowEngine.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreQueryByField,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  hasFinancePermission,
  requireAdminAuth,
  requireFinancePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getOrCreateSqlUser } from '../../src/db/financeRepo.ts';
import { PAYOUT_COUNTRIES } from '../../src/config/payoutInstitutions.ts';
import {
  appendClientFinancialAudit,
  calculateWithdrawalFees,
  cancelClientWithdrawal,
  checkWithdrawalGatewayStatus,
  completeClientWithdrawalManually,
  createClientPayoutMethod,
  evaluateVerificationSlaAlerts,
  executeClientWithdrawalPayout,
  getClientPayoutSettings,
  getFinanceSqlTelemetrySnapshot,
  getInstitutionLogo,
  listClientPayoutMethods,
  listPaymentGateways,
  listPayoutInstitutions,
  processPayoutWebhook,
  reconcileClientWithdrawal,
  revealAuthorizedWithdrawalDestination,
  reviewClientWithdrawal,
  saveClientPayoutSettings,
  saveInstitutionLogo,
  submitClientWithdrawal,
  updateClientPayoutMethod,
  updateWithdrawalVerificationChecklist,
  upsertAdminPayoutInstitution,
  verifyExistingPayoutMethod,
} from '../services/clientFinance.ts';
import {
  DEFAULT_GATEWAY_SPECS,
  testGatewayConnection,
  type SupportedGatewayId,
} from '../services/paymentGateways.ts';
import { getGatewayEnvCapabilities } from '../config.ts';
import {
  buildFeeHistoryAndReport,
  calculateConfiguredWithdrawalFee,
  getActivationFeeSettings,
  getFirebaseUsageReportWithAlerts,
  getQuotaThresholdSettings,
  getWithdrawalFeeSettings,
  initiateUserActivationPayment,
  resolveConfiguredActivationFee,
  saveActivationFeeSettings,
  saveQuotaThresholdSettings,
  saveWithdrawalFeeSettings,
  type ActivationAccountType,
} from '../services/financeFees.ts';

export const clientFinanceRouter = express.Router();

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

interface VerifiedClientSession {
  uid: string;
  email: string;
  fullName: string;
  idToken: string;
  authTimeSeconds?: number;
  countryCode: string;
}

async function authenticateClientUser(
  req: express.Request
): Promise<
  { ok: true; client: VerifiedClientSession } | { ok: false; status: number; error: string }
> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Missing Bearer authorization token.' };
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { ok: false, status: 401, error: 'Empty authorization token.' };
  }

  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const [userDoc, clientDoc] = await Promise.all([
      firestoreGetDoc('users', decoded.uid, idToken),
      firestoreGetDoc('clients', decoded.uid, idToken).catch(() => null),
    ]);

    if (!userDoc && !clientDoc) {
      return { ok: false, status: 403, error: 'Client account profile not found.' };
    }

    const accountType = String(userDoc?.accountType || (clientDoc ? 'client' : ''));
    const effectiveDoc = userDoc || clientDoc;
    if (!isApprovedAccountDoc(effectiveDoc)) {
      const canonical = resolveCanonicalAccountStatus(effectiveDoc);
      return {
        ok: false,
        status: 403,
        error: `Account status is '${canonical}'. Approved active client status is required.`,
      };
    }
    if (accountType !== 'client' && accountType !== 'hybrid' && !clientDoc) {
      return {
        ok: false,
        status: 403,
        error: 'Client payout workspace is restricted to Client accounts.',
      };
    }

    const email = (decoded.email || String(userDoc?.email || clientDoc?.email || '')).toLowerCase();
    const fullName = String(
      clientDoc?.name || userDoc?.fullName || decoded.name || 'Client'
    );
    const rawCountry = String(clientDoc?.country || userDoc?.country || 'KE').trim().toUpperCase();
    const matchedCountry =
      PAYOUT_COUNTRIES.find(
        (c) => c.code === rawCountry || c.name.toUpperCase() === rawCountry
      )?.code || (/^[A-Z]{2,3}$/.test(rawCountry) ? rawCountry : 'KE');

    return {
      ok: true,
      client: {
        uid: decoded.uid,
        email,
        fullName,
        idToken,
        authTimeSeconds: typeof decoded.auth_time === 'number' ? decoded.auth_time : undefined,
        countryCode: matchedCountry,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : 'Invalid token.',
    };
  }
}

// --- CLIENT SELF-SERVICE PAYOUT ENDPOINTS ---

clientFinanceRouter.get('/client/finance/overview', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const { client } = authRes;
  const requestedCountry = String(req.query.country || client.countryCode || 'KE').toUpperCase();

  try {
    void getOrCreateSqlUser(client.uid, client.email, 'client');
    const [wallet, settings, institutions, payoutMethods, withdrawals, ledger] = await Promise.all([
      firestoreGetDoc('wallets', client.uid, client.idToken).catch(() => null),
      getClientPayoutSettings(client.idToken),
      listPayoutInstitutions(requestedCountry, client.idToken),
      listClientPayoutMethods(client.uid, client.idToken),
      firestoreQueryByField('client_withdrawal_requests', 'clientUid', 'EQUAL', client.uid, client.idToken).catch(() => []),
      firestoreQueryByField('financial_ledger', 'ownerUid', 'EQUAL', client.uid, client.idToken).catch(() => []),
    ]);

    const sortedWithdrawals = withdrawals.sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    const sortedLedger = ledger.sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

    const receipts = sortedWithdrawals
      .filter((w) => w.status === 'paid')
      .map((w) => ({
        receiptNumber: String(w.receiptNumber || `RCP-${String(w.withdrawalId || w.id)}`),
        withdrawalId: String(w.withdrawalId || w.id),
        withdrawalReference: String(w.withdrawalReference || w.withdrawalId || w.id),
        institutionName: String(w.institutionName || ''),
        destinationMasked: String(w.destinationMasked || ''),
        grossAmountKes: Number(w.grossAmountKes || 0),
        feeAmountKes: Number(w.feeAmountKes || 0),
        netAmountKes: Number(w.netAmountKes || 0),
        currency: String(w.currency || 'KES'),
        providerReference: String(w.providerReference || ''),
        paidAt: String(w.paidAt || w.updatedAt || ''),
      }));

    res.json({
      wallet: wallet || {
        walletId: client.uid,
        ownerUid: client.uid,
        ownerName: client.fullName,
        currency: 'KES',
        availableBalanceKes: 0,
        pendingEscrowKes: 0,
        totalEarnedKes: 0,
        reservedBalanceKes: 0,
        totalWithdrawnKes: 0,
        updatedAt: new Date().toISOString(),
      },
      countryCode: requestedCountry,
      countries: PAYOUT_COUNTRIES,
      settings,
      institutions,
      payoutMethods,
      withdrawals: sortedWithdrawals,
      ledger: sortedLedger,
      receipts,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load client finance overview.' });
  }
});

clientFinanceRouter.get('/client/payout-methods', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const methods = await listClientPayoutMethods(authRes.client.uid, authRes.client.idToken);
    res.json({ payoutMethods: methods });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list payout methods.' });
  }
});

const createMethodSchema = z.object({
  countryCode: z.string().trim().min(2).max(8).transform((s) => s.toUpperCase()),
  institutionId: z.string().trim().min(2).max(64),
  identifier: z.string().trim().min(4).max(64),
  accountHolderName: z.string().trim().min(2).max(140),
  bankName: z.string().trim().max(120).optional(),
  bankCode: z.string().trim().max(40).optional(),
  branchCode: z.string().trim().max(40).optional(),
  setAsDefault: z.boolean().optional(),
});

clientFinanceRouter.post('/client/payout-methods', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = createMethodSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payout method details.', details: parsed.error.flatten() });
    return;
  }
  try {
    const method = await createClientPayoutMethod({
      clientUid: authRes.client.uid,
      clientEmail: authRes.client.email,
      idToken: authRes.client.idToken,
      ...parsed.data,
    });
    res.status(201).json({ payoutMethod: method });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add payout method.' });
  }
});

const updateMethodSchema = z.object({
  accountHolderName: z.string().trim().min(2).max(140).optional(),
  identifier: z.string().trim().min(4).max(64).optional(),
  bankName: z.string().trim().max(120).optional(),
  bankCode: z.string().trim().max(40).optional(),
  branchCode: z.string().trim().max(40).optional(),
  setAsDefault: z.boolean().optional(),
  reverificationConfirmed: z.boolean().optional(),
});

clientFinanceRouter.patch('/client/payout-methods/:id', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const methodId = String(req.params.id || '');
  if (!SAFE_ID_REGEX.test(methodId)) {
    res.status(400).json({ error: 'Invalid payout method ID.' });
    return;
  }
  const parsed = updateMethodSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid update payload.' });
    return;
  }
  try {
    const updated = await updateClientPayoutMethod({
      methodId,
      clientUid: authRes.client.uid,
      clientEmail: authRes.client.email,
      idToken: authRes.client.idToken,
      authTimeSeconds: authRes.client.authTimeSeconds,
      ...parsed.data,
    });
    res.json({ payoutMethod: updated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update payout method.';
    res.status(msg.includes('Re-verification required') ? 403 : 400).json({ error: msg });
  }
});

clientFinanceRouter.post('/client/payout-methods/:id/verify', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const methodId = String(req.params.id || '');
  if (!SAFE_ID_REGEX.test(methodId)) {
    res.status(400).json({ error: 'Invalid payout method ID.' });
    return;
  }
  try {
    const payoutMethod = await verifyExistingPayoutMethod({
      methodId,
      clientUid: authRes.client.uid,
      clientEmail: authRes.client.email,
      idToken: authRes.client.idToken,
    });
    res.json({ payoutMethod });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
  }
});

clientFinanceRouter.delete('/client/payout-methods/:id', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const methodId = String(req.params.id || '');
  if (!SAFE_ID_REGEX.test(methodId)) {
    res.status(400).json({ error: 'Invalid payout method ID.' });
    return;
  }
  try {
    const existing = await firestoreGetDoc('client_payout_methods', methodId, authRes.client.idToken);
    if (!existing || existing.clientUid !== authRes.client.uid) {
      res.status(404).json({ error: 'Payout method not found.' });
      return;
    }
    const withdrawals = await firestoreQueryByField(
      'client_withdrawal_requests',
      'clientUid',
      'EQUAL',
      authRes.client.uid,
      authRes.client.idToken
    ).catch(() => []);
    const activeRef = withdrawals.find(
      (w) =>
        w.payoutMethodId === methodId &&
        ['pending', 'pending_verification', 'under_review', 'approved', 'processing'].includes(String(w.status))
    );
    if (activeRef) {
      res.status(409).json({
        error: `Cannot remove this payout method while withdrawal ${String(activeRef.withdrawalId)} is active.`,
      });
      return;
    }
    await firestorePatchFields(
      'client_payout_methods',
      methodId,
      { status: 'archived', isDefault: false, updatedAt: new Date().toISOString() },
      authRes.client.idToken
    );
    res.json({ deleted: true, methodId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to archive payout method.' });
  }
});

const feePreviewSchema = z.object({
  institutionId: z.string().trim().min(2).max(64),
  countryCode: z.string().trim().min(2).max(8).default('KE'),
  grossAmountKes: z.number().positive(),
});

clientFinanceRouter.post('/client/withdrawals/preview-fee', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = feePreviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid fee preview parameters.' });
    return;
  }
  try {
    const [settings, institutions, feeSettings] = await Promise.all([
      getClientPayoutSettings(authRes.client.idToken),
      listPayoutInstitutions(parsed.data.countryCode.toUpperCase(), authRes.client.idToken),
      getWithdrawalFeeSettings(authRes.client.idToken).catch(() => null),
    ]);
    const inst = institutions.find((i) => i.institutionId === parsed.data.institutionId);
    if (!inst) {
      res.status(404).json({ error: 'Institution not found.' });
      return;
    }
    const useConfiguredFee = Boolean(
      feeSettings && feeSettings.updatedAt && feeSettings.updatedAt !== new Date(0).toISOString()
    );
    const breakdown = calculateWithdrawalFees({
      grossAmountKes: parsed.data.grossAmountKes,
      institution: inst,
      settings,
      feeSettings: useConfiguredFee ? feeSettings : null,
    });
    res.json({
      ...breakdown,
      currency: inst.defaultCurrency,
      minAmountKes: Math.max(settings.minWithdrawalKes, inst.minAmountKes),
      maxAmountKes: Math.min(settings.maxWithdrawalKes, inst.maxAmountKes),
      availabilityStatus: inst.availabilityStatus,
      canSelectForWithdrawal: inst.canSelectForWithdrawal,
      availabilityReason: inst.availabilityReason,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fee preview failed.' });
  }
});

clientFinanceRouter.get('/client/withdrawals', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const rows = await firestoreQueryByField(
      'client_withdrawal_requests',
      'clientUid',
      'EQUAL',
      authRes.client.uid,
      authRes.client.idToken
    );
    const sorted = rows.sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    res.json({ withdrawals: sorted });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch withdrawals.' });
  }
});

const createClientWithdrawalSchema = z.object({
  payoutMethodId: z.string().trim().min(4).max(128),
  grossAmountKes: z.number().positive(),
});

clientFinanceRouter.post('/client/withdrawals', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = createClientWithdrawalSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid withdrawal payload.', details: parsed.error.flatten() });
    return;
  }
  const headerKey = req.headers['idempotency-key'];
  const idempotencyKey = typeof headerKey === 'string' ? headerKey.trim().slice(0, 128) : undefined;
  try {
    const withdrawal = await submitClientWithdrawal({
      clientUid: authRes.client.uid,
      clientName: authRes.client.fullName,
      clientEmail: authRes.client.email,
      idToken: authRes.client.idToken,
      payoutMethodId: parsed.data.payoutMethodId,
      grossAmountKes: parsed.data.grossAmountKes,
      idempotencyKey,
    });
    res.status(201).json({ withdrawal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to submit withdrawal.';
    res.status(msg.includes('Duplicate') ? 409 : 400).json({ error: msg });
  }
});

clientFinanceRouter.post('/client/withdrawals/:id/cancel', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const withdrawalId = String(req.params.id || '');
  if (!SAFE_ID_REGEX.test(withdrawalId)) {
    res.status(400).json({ error: 'Invalid withdrawal ID.' });
    return;
  }
  try {
    const withdrawal = await cancelClientWithdrawal({
      withdrawalId,
      clientUid: authRes.client.uid,
      clientEmail: authRes.client.email,
      idToken: authRes.client.idToken,
    });
    res.json({ withdrawal });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to cancel withdrawal.' });
  }
});

// --- STAFF & ADMIN FINANCE CONTROL ENDPOINTS ---

clientFinanceRouter.get(
  '/finance/overview',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const admin = req.admin!;
      void evaluateVerificationSlaAlerts(admin.idToken, { force: false }).catch(() => undefined);
      const [withdrawals, transactions, wallets, gateways, settings, institutions] =
        await Promise.all([
          firestoreListCollection('client_withdrawal_requests', admin.idToken).catch(() => []),
          firestoreListCollection('payment_transactions', admin.idToken).catch(() => []),
          firestoreListCollection('wallets', admin.idToken).catch(() => []),
          listPaymentGateways(admin.idToken),
          getClientPayoutSettings(admin.idToken),
          listPayoutInstitutions('KE', admin.idToken),
        ]);

      const countByStatus = (s: string) => withdrawals.filter((w) => w.status === s).length;
      const sumByStatus = (s: string) =>
        withdrawals
          .filter((w) => w.status === s)
          .reduce((acc, w) => acc + Number(w.grossAmountKes || 0), 0);
      const nowMs = Date.now();
      const activeReviewable = withdrawals.filter((w) =>
        ['pending', 'pending_verification', 'under_review'].includes(String(w.status || ''))
      );
      const overdueCount = activeReviewable.filter((w) => {
        const deadlineIso = String(w.verificationDeadlineAt || '');
        const deadlineMs = deadlineIso
          ? new Date(deadlineIso).getTime()
          : new Date(String(w.submittedAt || w.createdAt || nowMs)).getTime() + 2 * 60 * 60 * 1000;
        return Number.isFinite(deadlineMs) && deadlineMs <= nowMs;
      }).length;
      const slaWarningCount = activeReviewable.filter((w) => {
        const deadlineIso = String(w.verificationDeadlineAt || '');
        const deadlineMs = deadlineIso
          ? new Date(deadlineIso).getTime()
          : new Date(String(w.submittedAt || w.createdAt || nowMs)).getTime() + 2 * 60 * 60 * 1000;
        const left = deadlineMs - nowMs;
        return Number.isFinite(left) && left > 0 && left <= 30 * 60 * 1000;
      }).length;

      res.json({
        summary: {
          totalRequests: withdrawals.length,
          pendingCount:
            countByStatus('pending') + countByStatus('pending_verification') + countByStatus('under_review'),
          overdueCount,
          slaWarningCount,
          approvedCount: countByStatus('approved'),
          processingCount: countByStatus('processing'),
          paidCount: countByStatus('paid'),
          rejectedCount: countByStatus('rejected'),
          failedCount: countByStatus('failed'),
          escalatedCount: withdrawals.filter((w) => w.escalated).length,
          pendingVolumeKes:
            sumByStatus('pending') + sumByStatus('pending_verification') + sumByStatus('under_review'),
          approvedVolumeKes: sumByStatus('approved'),
          paidVolumeKes: sumByStatus('paid'),
          totalFeeRevenueKes: withdrawals
            .filter((w) => w.status === 'paid')
            .reduce((acc, w) => acc + Number(w.feeAmountKes || 0), 0),
          activeGateways: gateways.filter((g) => g.enabled && g.configured).length,
          totalGateways: gateways.length,
          totalClientWallets: wallets.length,
          totalReservedBalanceKes: wallets.reduce(
            (acc, w) => acc + Number(w.reservedBalanceKes || 0),
            0
          ),
          transactionsCount: transactions.length,
        },
        gateways,
        institutions,
        settings,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load finance overview.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/withdrawals',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      void evaluateVerificationSlaAlerts(req.admin!.idToken, { force: false }).catch(() => undefined);
      const items = await firestoreListCollection(
        'client_withdrawal_requests',
        req.admin!.idToken
      ).catch(() => []);
      const status = String(req.query.status || '').trim();
      const country = String(req.query.country || '').trim().toUpperCase();
      const institution = String(req.query.institution || '').trim();
      const search = String(req.query.search || '').trim().toLowerCase();

      const filtered = items
        .filter((w) => {
          if (status && status !== 'all') {
            if (status === 'pending_queue') {
              if (!['pending', 'pending_verification', 'under_review'].includes(String(w.status))) {
                return false;
              }
            } else if (status === 'pending') {
              if (!['pending', 'pending_verification'].includes(String(w.status))) {
                return false;
              }
            } else if (String(w.status) !== status) {
              return false;
            }
          }
          if (country && country !== 'ALL' && String(w.countryCode || '') !== country) return false;
          if (institution && institution !== 'all' && String(w.institutionId || '') !== institution)
            return false;
          if (search) {
            const hay = `${w.withdrawalReference || ''} ${w.withdrawalId} ${w.clientUid} ${w.clientName} ${w.clientEmail} ${w.institutionName} ${w.destinationMasked}`.toLowerCase();
            if (!hay.includes(search)) return false;
          }
          return true;
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

      res.json({ withdrawals: filtered });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list withdrawals.' });
    }
  }
);

clientFinanceRouter.post(
  '/finance/withdrawals/check-sla',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await evaluateVerificationSlaAlerts(req.admin!.idToken, { force: true });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to scan verification SLAs.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/withdrawals/:id',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    try {
      const token = req.admin!.idToken;
      const withdrawal = await firestoreGetDoc('client_withdrawal_requests', id, token);
      if (!withdrawal) {
        res.status(404).json({ error: 'Withdrawal request not found.' });
        return;
      }
      const clientUid = String(withdrawal.clientUid || '');
      const [wallet, method, priorWithdrawals, ledgerEntries, txDoc, gatewayLogs] =
        await Promise.all([
          clientUid ? firestoreGetDoc('wallets', clientUid, token).catch(() => null) : Promise.resolve(null),
          withdrawal.payoutMethodId
            ? firestoreGetDoc('client_payout_methods', String(withdrawal.payoutMethodId), token).catch(() => null)
            : Promise.resolve(null),
          clientUid
            ? firestoreQueryByField('client_withdrawal_requests', 'clientUid', 'EQUAL', clientUid, token).catch(() => [])
            : Promise.resolve([]),
          firestoreQueryByField('financial_ledger', 'withdrawalId', 'EQUAL', id, token).catch(() => []),
          withdrawal.transactionId
            ? firestoreGetDoc('payment_transactions', String(withdrawal.transactionId), token).catch(() => null)
            : Promise.resolve(null),
          firestoreQueryByField('gateway_logs', 'withdrawalId', 'EQUAL', id, token).catch(() => []),
        ]);

      // Strip encrypted blob from admin UI response
      const safeMethod = method ? { ...method, encryptedDestination: undefined } : null;

      res.json({
        withdrawal,
        wallet,
        payoutMethod: safeMethod,
        priorWithdrawals: priorWithdrawals
          .filter((p) => String(p.withdrawalId || p.id) !== id)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
          .slice(0, 10),
        ledgerEntries,
        paymentTransaction: txDoc,
        gatewayLogs,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load withdrawal details.' });
    }
  }
);

const reviewActionSchema = z.object({
  action: z.enum(['start_review', 'approve', 'reject', 'escalate', 'note']),
  note: z.string().max(1000).optional(),
  reason: z.string().max(1000).optional(),
});

clientFinanceRouter.post(
  '/finance/withdrawals/:id/review',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    const parsed = reviewActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid review payload.', details: parsed.error.flatten() });
      return;
    }

    const permMap: Record<string, Parameters<typeof hasFinancePermission>[1]> = {
      start_review: 'finance.review',
      note: 'finance.review',
      approve: 'finance.approve',
      reject: 'finance.reject',
      escalate: 'finance.escalate',
    };
    const requiredPerm = permMap[parsed.data.action];
    if (!hasFinancePermission(admin, requiredPerm)) {
      res.status(403).json({
        error: `Insufficient permissions: action '${parsed.data.action}' requires '${requiredPerm}'.`,
      });
      return;
    }

    try {
      const withdrawal = await reviewClientWithdrawal({
        withdrawalId: id,
        admin,
        ...parsed.data,
      });
      res.json({ withdrawal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Review action failed.' });
    }
  }
);

const checklistSchema = z.object({
  confirmClientIdentity: z.boolean().optional(),
  verifyAccountHolderDetails: z.boolean().optional(),
  checkInstitutionAndDestination: z.boolean().optional(),
  verifyAvailableFunds: z.boolean().optional(),
  checkDuplicateRequests: z.boolean().optional(),
  confirmWithdrawalEligibility: z.boolean().optional(),
});

clientFinanceRouter.patch(
  '/finance/withdrawals/:id/checklist',
  requireAdminAuth,
  requireFinancePermission('finance.review'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    const parsed = checklistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid checklist payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const withdrawal = await updateWithdrawalVerificationChecklist({
        withdrawalId: id,
        admin: req.admin!,
        checklist: parsed.data,
      });
      res.json({ withdrawal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checklist update failed.' });
    }
  }
);

clientFinanceRouter.post(
  '/finance/withdrawals/:id/process-payout',
  requireAdminAuth,
  requireFinancePermission('finance.process_payout'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    const headerKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof headerKey === 'string' ? headerKey.trim().slice(0, 128) : undefined;
    try {
      const result = await executeClientWithdrawalPayout({
        withdrawalId: id,
        admin: req.admin!,
        idempotencyKey,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payout execution failed.';
      res.status(msg.includes('Duplicate') || msg.includes('already') ? 409 : 400).json({ error: msg });
    }
  }
);

clientFinanceRouter.post(
  '/finance/withdrawals/:id/check-status',
  requireAdminAuth,
  requireFinancePermission('finance.process_payout', 'finance.reconcile'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    try {
      const result = await checkWithdrawalGatewayStatus({
        withdrawalId: id,
        admin: req.admin!,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Status check failed.' });
    }
  }
);

const reconcileSchema = z.object({
  resolutionStatus: z.enum(['mark_paid_with_evidence', 'mark_failed_and_release_funds']),
  externalReference: z.string().trim().min(3).max(160),
  evidenceUrl: z.string().trim().max(500).optional(),
  notes: z.string().trim().min(5).max(2000),
});

clientFinanceRouter.post(
  '/finance/withdrawals/:id/reconcile',
  requireAdminAuth,
  requireFinancePermission('finance.reconcile'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    const parsed = reconcileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid reconciliation payload.', details: parsed.error.flatten() });
      return;
    }
    try {
      const withdrawal = await reconcileClientWithdrawal({
        withdrawalId: id,
        admin: req.admin!,
        ...parsed.data,
      });
      res.json({ withdrawal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reconciliation failed.' });
    }
  }
);

clientFinanceRouter.post(
  '/finance/withdrawals/:id/reveal-destination',
  requireAdminAuth,
  requireFinancePermission('finance.review', 'finance.process_payout'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    try {
      const destination = await revealAuthorizedWithdrawalDestination({
        withdrawalId: id,
        admin: req.admin!,
      });
      res.json({ destination });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect payout destination.' });
    }
  }
);

const completeSettlementSchema = z.object({
  providerReference: z.string().trim().min(3).max(160),
  paymentChannelNote: z.string().trim().max(600).optional(),
});

clientFinanceRouter.post(
  '/finance/withdrawals/:id/complete',
  requireAdminAuth,
  requireFinancePermission('finance.process_payout', 'finance.reconcile'),
  async (req: AuthenticatedRequest, res: Response) => {
    const id = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid withdrawal ID.' });
      return;
    }
    const parsed = completeSettlementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A valid external payment reference is required.', details: parsed.error.flatten() });
      return;
    }
    try {
      const withdrawal = await completeClientWithdrawalManually({
        withdrawalId: id,
        admin: req.admin!,
        providerReference: parsed.data.providerReference,
        paymentChannelNote: parsed.data.paymentChannelNote,
      });
      res.json({ withdrawal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to confirm payout settlement.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/client-payout-methods',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const docs = await firestoreListCollection('client_payout_methods', req.admin!.idToken).catch(
        () => []
      );
      const payoutMethods = docs
        .filter((d) => String(d.status || 'active') !== 'archived')
        .map((d) => ({ ...d, encryptedDestination: undefined }));
      res.json({ payoutMethods });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list client payout methods.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/ledger',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entries = await firestoreListCollection('financial_ledger', req.admin!.idToken).catch(
        () => []
      );
      res.json({
        ledger: entries.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load financial ledger.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/transactions',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await firestoreListCollection(
        'payment_transactions',
        req.admin!.idToken
      ).catch(() => []);
      res.json({
        transactions: items.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load payment transactions.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/gateway-logs',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [firestoreLogs, sqlSnapshot] = await Promise.all([
        firestoreListCollection('gateway_logs', req.admin!.idToken).catch(() => []),
        getFinanceSqlTelemetrySnapshot(),
      ]);
      const combined = firestoreLogs.length > 0 ? firestoreLogs : sqlSnapshot.gatewayLogs;
      res.json({
        gatewayLogs: combined.sort((a, b) =>
          String((b as Record<string, unknown>).createdAt || '').localeCompare(
            String((a as Record<string, unknown>).createdAt || '')
          )
        ),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load gateway logs.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/audit-logs',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [firestoreAudits, sqlSnapshot] = await Promise.all([
        firestoreListCollection('financial_audit_logs', req.admin!.idToken).catch(() => []),
        getFinanceSqlTelemetrySnapshot(),
      ]);
      const combined = firestoreAudits.length > 0 ? firestoreAudits : sqlSnapshot.auditLogs;
      res.json({
        auditLogs: combined.sort((a, b) =>
          String((b as Record<string, unknown>).createdAt || '').localeCompare(
            String((a as Record<string, unknown>).createdAt || '')
          )
        ),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load financial audit logs.' });
    }
  }
);

clientFinanceRouter.get(
  '/finance/reports',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const withdrawals = await firestoreListCollection(
        'client_withdrawal_requests',
        req.admin!.idToken
      ).catch(() => []);

      const byInstitution: Record<
        string,
        { institutionName: string; count: number; grossKes: number; feesKes: number; paidCount: number; failedCount: number }
      > = {};
      const byCountry: Record<
        string,
        { countryCode: string; count: number; grossKes: number; netKes: number }
      > = {};

      for (const w of withdrawals) {
        const instId = String(w.institutionId || 'unknown');
        if (!byInstitution[instId]) {
          byInstitution[instId] = {
            institutionName: String(w.institutionName || instId),
            count: 0,
            grossKes: 0,
            feesKes: 0,
            paidCount: 0,
            failedCount: 0,
          };
        }
        byInstitution[instId].count += 1;
        byInstitution[instId].grossKes += Number(w.grossAmountKes || 0);
        if (w.status === 'paid') {
          byInstitution[instId].paidCount += 1;
          byInstitution[instId].feesKes += Number(w.feeAmountKes || 0);
        }
        if (w.status === 'failed') {
          byInstitution[instId].failedCount += 1;
        }

        const cCode = String(w.countryCode || 'KE');
        if (!byCountry[cCode]) {
          byCountry[cCode] = { countryCode: cCode, count: 0, grossKes: 0, netKes: 0 };
        }
        byCountry[cCode].count += 1;
        byCountry[cCode].grossKes += Number(w.grossAmountKes || 0);
        byCountry[cCode].netKes += Number(w.netAmountKes || 0);
      }

      res.json({
        byInstitution: Object.values(byInstitution),
        byCountry: Object.values(byCountry),
        totalRequests: withdrawals.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build financial report.' });
    }
  }
);

// --- PAYMENT GATEWAY & INSTITUTION MANAGEMENT ---

clientFinanceRouter.get(
  '/admin/payment-gateways',
  requireAdminAuth,
  requireFinancePermission('finance.view', 'finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [gateways, institutions] = await Promise.all([
        listPaymentGateways(req.admin!.idToken),
        listPayoutInstitutions('KE', req.admin!.idToken),
      ]);
      res.json({ gateways, institutions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load payment gateways.' });
    }
  }
);

clientFinanceRouter.post(
  '/admin/payment-gateways/:gatewayId/test',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const gatewayId = String(req.params.gatewayId || '') as SupportedGatewayId;
    const spec = DEFAULT_GATEWAY_SPECS.find((s) => s.gatewayId === gatewayId);
    if (!spec) {
      res.status(404).json({ error: 'Unknown payment gateway.' });
      return;
    }
    const env =
      req.body?.environment === 'production' ? 'production' : req.body?.environment === 'sandbox' ? 'sandbox' : undefined;

    try {
      const result = await testGatewayConnection(gatewayId, env);
      const now = new Date().toISOString();
      const existing = await firestoreGetDoc('payment_gateways', gatewayId, req.admin!.idToken).catch(
        () => null
      );
      await firestoreSetDoc(
        'payment_gateways',
        gatewayId,
        {
          gatewayId,
          name: spec.name,
          providerType: spec.providerType,
          environment: result.trace.environment,
          enabled: result.success ? Boolean(existing?.enabled ?? false) : false,
          feePercent: Number(existing?.feePercent ?? spec.feePercent),
          fixedFeeKes: Number(existing?.fixedFeeKes ?? spec.fixedFeeKes),
          minAmountKes: Number(existing?.minAmountKes ?? spec.minAmountKes),
          maxAmountKes: Number(existing?.maxAmountKes ?? spec.maxAmountKes),
          supportedCountries: existing?.supportedCountries || spec.supportedCountries,
          supportedCurrencies: existing?.supportedCurrencies || spec.supportedCurrencies,
          lastTestedAt: now,
          lastTestSuccess: result.success,
          lastTestMessage: result.message,
          updatedAt: now,
          updatedByUid: req.admin!.uid,
        },
        req.admin!.idToken
      );

      await appendClientFinancialAudit({
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        actorRole: req.admin!.role,
        action: 'PAYMENT_GATEWAY_CONNECTION_TESTED',
        targetType: 'payment_gateways',
        targetId: gatewayId,
        newStatus: result.success ? 'passed' : 'failed',
        reason: result.message,
        idToken: req.admin!.idToken,
      });

      res.json({ success: result.success, message: result.message, trace: result.trace });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Connection test failed.' });
    }
  }
);

const updateGatewaySchema = z.object({
  enabled: z.boolean().optional(),
  environment: z.enum(['sandbox', 'production']).optional(),
  feePercent: z.number().min(0).max(25).optional(),
  fixedFeeKes: z.number().min(0).max(50000).optional(),
  minAmountKes: z.number().min(10).max(1000000).optional(),
  maxAmountKes: z.number().min(100).max(10000000).optional(),
});

clientFinanceRouter.patch(
  '/admin/payment-gateways/:gatewayId',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const gatewayId = String(req.params.gatewayId || '') as SupportedGatewayId;
    const spec = DEFAULT_GATEWAY_SPECS.find((s) => s.gatewayId === gatewayId);
    if (!spec) {
      res.status(404).json({ error: 'Unknown payment gateway.' });
      return;
    }
    const parsed = updateGatewaySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid gateway configuration update.' });
      return;
    }

    if (gatewayId === 'binance_payout' && parsed.data.enabled) {
      res.status(403).json({
        error: 'Binance payouts are compliance-locked until licensed crypto settlement integration is approved.',
      });
      return;
    }

    try {
      const cap = getGatewayEnvCapabilities()[gatewayId];
      const existing = await firestoreGetDoc('payment_gateways', gatewayId, req.admin!.idToken).catch(
        () => null
      );

      if (parsed.data.enabled === true) {
        if (!cap?.configured) {
          res.status(400).json({
            error: `Cannot enable ${spec.name}: missing server environment variables (${(cap?.missingEnvKeys || []).join(', ')}).`,
          });
          return;
        }
        if (!existing?.lastTestSuccess) {
          res.status(400).json({
            error: `Run and pass a live Connection Test on ${spec.name} before activating payouts.`,
          });
          return;
        }
      }

      if (parsed.data.environment === 'production' && (!cap?.configured || cap.environment !== 'production')) {
        res.status(400).json({
          error: `Cannot switch ${spec.name} to production mode without production server credentials configured.`,
        });
        return;
      }

      const now = new Date().toISOString();
      const updated = await firestoreSetDoc(
        'payment_gateways',
        gatewayId,
        {
          gatewayId,
          name: spec.name,
          providerType: spec.providerType,
          environment: parsed.data.environment || String(existing?.environment || cap?.environment || 'sandbox'),
          enabled:
            parsed.data.enabled !== undefined
              ? parsed.data.enabled
              : Boolean(existing?.enabled ?? false),
          feePercent: parsed.data.feePercent ?? Number(existing?.feePercent ?? spec.feePercent),
          fixedFeeKes: parsed.data.fixedFeeKes ?? Number(existing?.fixedFeeKes ?? spec.fixedFeeKes),
          minAmountKes: parsed.data.minAmountKes ?? Number(existing?.minAmountKes ?? spec.minAmountKes),
          maxAmountKes: parsed.data.maxAmountKes ?? Number(existing?.maxAmountKes ?? spec.maxAmountKes),
          supportedCountries: existing?.supportedCountries || spec.supportedCountries,
          supportedCurrencies: existing?.supportedCurrencies || spec.supportedCurrencies,
          lastTestedAt: existing?.lastTestedAt || '',
          lastTestSuccess: Boolean(existing?.lastTestSuccess),
          lastTestMessage: String(existing?.lastTestMessage || ''),
          updatedAt: now,
          updatedByUid: req.admin!.uid,
        },
        req.admin!.idToken
      );

      await appendClientFinancialAudit({
        actorUid: req.admin!.uid,
        actorEmail: req.admin!.email,
        actorRole: req.admin!.role,
        action: 'PAYMENT_GATEWAY_UPDATED',
        targetType: 'payment_gateways',
        targetId: gatewayId,
        metadata: parsed.data,
        idToken: req.admin!.idToken,
      });

      res.json({ gateway: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update gateway.' });
    }
  }
);

const institutionUpsertSchema = z.object({
  institutionId: z.string().trim().min(2).max(64).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  shortName: z.string().trim().min(1).max(60).optional(),
  countryCode: z.string().trim().min(2).max(8).optional(),
  supportedCountries: z.array(z.string().trim().min(2).max(8)).min(1).max(20).optional(),
  category: z.enum(['mobile_money', 'bank', 'aggregator']).optional(),
  gatewayId: z.string().trim().min(2).max(64).optional(),
  defaultCurrency: z.string().trim().min(2).max(8).optional(),
  active: z.boolean().optional(),
  feePercent: z.number().min(0).max(25).optional(),
  fixedFeeKes: z.number().min(0).max(50000).optional(),
  minAmountKes: z.number().min(10).max(1000000).optional(),
  maxAmountKes: z.number().min(100).max(10000000).optional(),
  requiresBankName: z.boolean().optional(),
  requiresBankCode: z.boolean().optional(),
  requiresBranchCode: z.boolean().optional(),
  requiresPhone: z.boolean().optional(),
  requiresAccountNumber: z.boolean().optional(),
  supportedPaymentMethods: z.array(z.string().trim().min(1).max(64)).max(12).optional(),
  accountHint: z.string().trim().max(300).optional(),
  identifierPattern: z.string().trim().max(200).optional(),
  identifierExample: z.string().trim().max(80).optional(),
  processingEta: z.string().trim().max(160).optional(),
  description: z.string().trim().max(500).optional(),
  logoUrl: z.string().trim().max(500).optional(),
});

clientFinanceRouter.post(
  '/admin/payout-institutions',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = institutionUpsertSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.institutionId || !parsed.data.name) {
      res.status(400).json({ error: 'Institution ID and name are required.', details: parsed.success ? undefined : parsed.error.flatten() });
      return;
    }
    try {
      const institution = await upsertAdminPayoutInstitution(
        req.admin!,
        { ...parsed.data, institutionId: parsed.data.institutionId },
        true
      );
      res.status(201).json({ institution });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register institution.' });
    }
  }
);

clientFinanceRouter.patch(
  '/admin/payout-institutions/:institutionId',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const institutionId = String(req.params.institutionId || '');
    if (!SAFE_ID_REGEX.test(institutionId)) {
      res.status(400).json({ error: 'Invalid payout institution ID.' });
      return;
    }
    const parsed = institutionUpsertSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid institution settings.', details: parsed.error.flatten() });
      return;
    }
    try {
      const institution = await upsertAdminPayoutInstitution(
        req.admin!,
        { ...parsed.data, institutionId },
        false
      );
      res.json({ institution });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update institution.';
      res.status(msg.includes('blocked') ? 403 : msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  }
);

const uploadLogoSchema = z.object({
  institutionId: z.string().trim().min(2).max(64),
  fileName: z.string().trim().min(1).max(120),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']),
  dataBase64: z.string().min(20).max(400000),
});

clientFinanceRouter.post(
  '/admin/payout-institutions/logo',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = uploadLogoSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid logo image upload payload (max 256 KB PNG, JPEG, WebP, or SVG).' });
      return;
    }
    try {
      const result = await saveInstitutionLogo(req.admin!, parsed.data);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload institution logo.' });
    }
  }
);

clientFinanceRouter.get('/public/institution-logos/:institutionId', async (req, res: Response) => {
  const institutionId = String(req.params.institutionId || '');
  if (!SAFE_ID_REGEX.test(institutionId)) {
    res.status(400).end();
    return;
  }
  try {
    const logo = await getInstitutionLogo(institutionId);
    if (!logo) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', logo.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (logo.mimeType === 'image/svg+xml') {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    res.send(logo.buffer);
  } catch {
    res.status(500).end();
  }
});

clientFinanceRouter.get(
  '/admin/finance-settings',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await getClientPayoutSettings(req.admin!.idToken);
      res.json({ settings });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load finance settings.' });
    }
  }
);

const financeSettingsSchema = z.object({
  minWithdrawalKes: z.number().min(10).max(1000000).optional(),
  maxWithdrawalKes: z.number().min(100).max(10000000).optional(),
  dailyClientLimitKes: z.number().min(100).max(20000000).optional(),
  defaultFeePercent: z.number().min(0).max(25).optional(),
  defaultFixedFeeKes: z.number().min(0).max(50000).optional(),
  withdrawalsPaused: z.boolean().optional(),
  emergencyPauseReason: z.string().max(400).optional(),
  referralProgramEnabled: z.boolean().optional(),
  referralRewardUsd: z.number().min(1).max(500).optional(),
  usdToKesRate: z.number().min(0).max(1000).optional(),
});

clientFinanceRouter.patch(
  '/admin/finance-settings',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const admin = req.admin!;
    const parsed = financeSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid finance settings update.' });
      return;
    }

    if (parsed.data.withdrawalsPaused !== undefined) {
      if (!hasFinancePermission(admin, 'finance.emergency_control')) {
        res.status(403).json({
          error: "Emergency global withdrawal pause requires 'finance.emergency_control' or Super Admin.",
        });
        return;
      }
    } else if (!hasFinancePermission(admin, 'finance.manage_gateways')) {
      res.status(403).json({
        error: "Updating financial limits & fee defaults requires 'finance.manage_gateways'.",
      });
      return;
    }

    try {
      const settings = await saveClientPayoutSettings(admin, parsed.data);
      res.json({ settings });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save finance settings.' });
    }
  }
);

// --- CRYPTOGRAPHICALLY VERIFIED PAYOUT WEBHOOKS ---

clientFinanceRouter.post('/webhooks/payouts/:provider', async (req, res: Response) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!SAFE_ID_REGEX.test(provider)) {
    res.status(400).json({ error: 'Invalid provider identifier.' });
    return;
  }
  const rawBody =
    typeof (req as express.Request & { rawBody?: string }).rawBody === 'string'
      ? (req as express.Request & { rawBody?: string }).rawBody!
      : JSON.stringify(req.body || {});
  try {
    const result = await processPayoutWebhook({
      provider,
      rawBody,
      body: (req.body || {}) as Record<string, unknown>,
      headers: req.headers,
    });
    res.status(result.status).json({ ok: result.ok, message: result.message });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook processing failed.',
    });
  }
});

// --- CENTRALIZED FEES, CHARGES, ACTIVATION FEE & QUOTA TELEMETRY ROUTES ---

const feeOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  feeType: z.enum(['fixed', 'percentage']).optional(),
  collectionMethod: z.enum(['add_to_deduction', 'deduct_from_amount']).optional(),
  fixedFee: z.number().min(0).max(1_000_000).optional(),
  percentageFee: z.number().min(0).max(50).optional(),
  minFee: z.number().min(0).max(1_000_000).optional(),
  maxFee: z.number().min(0).max(10_000_000).optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  label: z.string().trim().max(120).optional(),
});

const withdrawalFeeUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  feeType: z.enum(['fixed', 'percentage']).optional(),
  collectionMethod: z.enum(['add_to_deduction', 'deduct_from_amount']).optional(),
  fixedFee: z.number().min(0).max(1_000_000).optional(),
  percentageFee: z.number().min(0).max(50).optional(),
  minFee: z.number().min(0).max(1_000_000).optional(),
  maxFee: z.number().min(0).max(10_000_000).optional(),
  defaultCurrency: z.string().trim().min(3).max(8).optional(),
  countryOverrides: z.record(z.string().trim().min(2).max(8), feeOverrideSchema).optional(),
  institutionOverrides: z.record(z.string().trim().min(1).max(80), feeOverrideSchema).optional(),
  effectiveDate: z.string().trim().max(64).optional(),
  description: z.string().trim().max(500).optional(),
  reason: z.string().trim().min(3).max(400),
});

const activationCountryOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  amount: z.number().min(0).max(1_000_000).optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  workerAmount: z.number().min(0).max(1_000_000).optional(),
  clientAmount: z.number().min(0).max(1_000_000).optional(),
  hybridAmount: z.number().min(0).max(1_000_000).optional(),
});

const activationFeeUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  defaultAmount: z.number().min(0).max(1_000_000).optional(),
  defaultCurrency: z.string().trim().min(3).max(8).optional(),
  paymentGatewayId: z.string().trim().max(64).optional(),
  effectiveDate: z.string().trim().max(64).optional(),
  description: z.string().trim().max(500).optional(),
  exemptExistingActiveUsers: z.boolean().optional(),
  accountTypeFees: z
    .object({
      worker: z.object({ enabled: z.boolean(), amount: z.number().min(0).max(1_000_000) }),
      client: z.object({ enabled: z.boolean(), amount: z.number().min(0).max(1_000_000) }),
      hybrid: z.object({ enabled: z.boolean(), amount: z.number().min(0).max(1_000_000) }),
    })
    .optional(),
  countryOverrides: z.record(z.string().trim().min(2).max(8), activationCountryOverrideSchema).optional(),
  reason: z.string().trim().min(3).max(400),
});

const quotaThresholdsUpdateSchema = z.object({
  dailyReadCapReference: z.number().min(1000).max(100_000_000).optional(),
  dailyWriteCapReference: z.number().min(1000).max(100_000_000).optional(),
  dailyDeleteCapReference: z.number().min(1000).max(100_000_000).optional(),
  dailyRealtimeUpdatesReference: z.number().min(1000).max(100_000_000).optional(),
  warningThresholds: z.array(z.number().min(1).max(100)).min(1).max(8).optional(),
  alertEmailEnabled: z.boolean().optional(),
  reason: z.string().trim().min(3).max(400),
});

// Public sanitized summary of active fee rules (no admin metadata or audit internals)
clientFinanceRouter.get('/finance/fees/public', async (_req, res: Response) => {
  try {
    const [withdrawalFee, activationFee] = await Promise.all([
      getWithdrawalFeeSettings(),
      getActivationFeeSettings(),
    ]);
    res.json({
      withdrawalFee: {
        enabled: withdrawalFee.enabled,
        feeType: withdrawalFee.feeType,
        collectionMethod: withdrawalFee.collectionMethod,
        fixedFee: withdrawalFee.fixedFee,
        percentageFee: withdrawalFee.percentageFee,
        minFee: withdrawalFee.minFee,
        maxFee: withdrawalFee.maxFee,
        defaultCurrency: withdrawalFee.defaultCurrency,
        effectiveDate: withdrawalFee.effectiveDate,
        description: withdrawalFee.description,
      },
      activationFee: {
        enabled: activationFee.enabled,
        defaultAmount: activationFee.defaultAmount,
        defaultCurrency: activationFee.defaultCurrency,
        effectiveDate: activationFee.effectiveDate,
        exemptExistingActiveUsers: activationFee.exemptExistingActiveUsers,
        description: activationFee.description,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load public fee rules.' });
  }
});

// Server-authoritative withdrawal fee calculator (supports Method A & Method B)
clientFinanceRouter.post('/finance/fees/calculate-withdrawal', async (req, res: Response) => {
  const schema = z.object({
    amount: z.number().positive().max(50_000_000),
    countryCode: z.string().trim().min(2).max(8).optional(),
    institutionId: z.string().trim().max(80).optional(),
    currency: z.string().trim().min(3).max(8).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid withdrawal fee calculation input.' });
    return;
  }
  try {
    const config = await getWithdrawalFeeSettings();
    const result = calculateConfiguredWithdrawalFee({
      amount: parsed.data.amount,
      countryCode: parsed.data.countryCode,
      institutionId: parsed.data.institutionId,
      currency: parsed.data.currency,
      config,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fee calculation failed.' });
  }
});

// Authenticated user activation fee status (never retroactively charges existing active users)
clientFinanceRouter.get('/finance/activation/status', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const [config, userDoc, clientDoc, txs] = await Promise.all([
      getActivationFeeSettings(authRes.client.idToken),
      firestoreGetDoc('users', authRes.client.uid, authRes.client.idToken).catch(() => null),
      firestoreGetDoc('clients', authRes.client.uid, authRes.client.idToken).catch(() => null),
      firestoreQueryByField('transactions', 'userId', 'EQUAL', authRes.client.uid, authRes.client.idToken, 50).catch(() => []),
    ]);

    const profileDoc = clientDoc || userDoc;
    const canonicalStatus = resolveCanonicalAccountStatus(profileDoc || {});
    const isExistingActiveUser = isApprovedAccountDoc(profileDoc || {});
    const accountType: ActivationAccountType =
      clientDoc && userDoc ? 'hybrid' : clientDoc ? 'client' : 'worker';

    const resolution = resolveConfiguredActivationFee({
      accountType,
      countryCode: authRes.client.countryCode,
      isExistingActiveUser,
      config,
    });
    const activationPayments = txs.filter(
      (t) => String(t.type || '') === 'activation_fee' || String(t.type || '') === 'account_activation'
    );
    const hasPaid = activationPayments.some((t) =>
      ['paid', 'verified', 'completed'].includes(String(t.status || ''))
    );

    res.json({
      accountType,
      accountStatus: canonicalStatus,
      isExistingActiveUser,
      hasPaid,
      required: resolution.required && !hasPaid,
      resolution,
      payments: activationPayments,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load activation status.' });
  }
});

// Authenticated user initiates unique ACT-... pending activation payment reference
clientFinanceRouter.post('/finance/activation/initiate', async (req, res: Response) => {
  const authRes = await authenticateClientUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const [userDoc, clientDoc] = await Promise.all([
      firestoreGetDoc('users', authRes.client.uid, authRes.client.idToken).catch(() => null),
      firestoreGetDoc('clients', authRes.client.uid, authRes.client.idToken).catch(() => null),
    ]);
    const profileDoc = clientDoc || userDoc;
    const isExistingActiveUser = isApprovedAccountDoc(profileDoc || {});
    const accountType: ActivationAccountType =
      clientDoc && userDoc ? 'hybrid' : clientDoc ? 'client' : 'worker';

    const result = await initiateUserActivationPayment({
      uid: authRes.client.uid,
      email: authRes.client.email,
      accountType,
      countryCode: authRes.client.countryCode,
      isExistingActiveUser,
      idToken: authRes.client.idToken,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initiate activation fee payment.' });
  }
});

// Admin: read all fee configurations, real fee collection history, revenue reports, and audit logs
clientFinanceRouter.get(
  '/admin/finance/fees',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [withdrawalFeeSettings, activationFeeSettings, analytics] = await Promise.all([
        getWithdrawalFeeSettings(req.admin!.idToken),
        getActivationFeeSettings(req.admin!.idToken),
        buildFeeHistoryAndReport(req.admin!.idToken),
      ]);
      res.json({
        withdrawalFeeSettings,
        activationFeeSettings,
        history: analytics.history,
        report: analytics.report,
        auditLogs: analytics.auditLogs,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load fees & charges data.' });
    }
  }
);

// Admin: update Withdrawal Fee Settings (audited)
clientFinanceRouter.patch(
  '/admin/finance/fees/withdrawal',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = withdrawalFeeUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid withdrawal fee settings. Provide valid numbers and a change reason (min 3 characters).' });
      return;
    }
    try {
      const { reason, ...updates } = parsed.data;
      const saved = await saveWithdrawalFeeSettings(req.admin!, updates, reason);
      res.json({ withdrawalFeeSettings: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save withdrawal fee settings.' });
    }
  }
);

// Admin: update independent Account Activation Fee Settings (audited)
clientFinanceRouter.patch(
  '/admin/finance/fees/activation',
  requireAdminAuth,
  requireFinancePermission('finance.manage_gateways'),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = activationFeeUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid activation fee settings. Provide valid amounts and a change reason (min 3 characters).' });
      return;
    }
    try {
      const { reason, ...updates } = parsed.data;
      const saved = await saveActivationFeeSettings(req.admin!, updates, reason);
      res.json({ activationFeeSettings: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save activation fee settings.' });
    }
  }
);

// Admin: Firebase Usage & Quota Monitor (real server-observed Firestore REST telemetry + Spark reference caps)
clientFinanceRouter.get(
  '/admin/system/firebase-usage',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getFirebaseUsageReportWithAlerts(req.admin!.idToken);
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load Firebase usage telemetry.' });
    }
  }
);

// Admin: update Firebase quota warning thresholds (audited)
clientFinanceRouter.patch(
  '/admin/system/firebase-usage/thresholds',
  requireAdminAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    if (req.admin!.role !== 'SUPER_ADMIN' && !hasFinancePermission(req.admin!, 'finance.manage_gateways')) {
      res.status(403).json({ error: 'Updating quota thresholds requires Super Admin or finance.manage_gateways.' });
      return;
    }
    const parsed = quotaThresholdsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid quota thresholds update. Include valid caps and a change reason.' });
      return;
    }
    try {
      const { reason, ...updates } = parsed.data;
      const saved = await saveQuotaThresholdSettings(req.admin!, updates, reason);
      const report = await getFirebaseUsageReportWithAlerts(req.admin!.idToken);
      res.json({ ...report, thresholds: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update quota thresholds.' });
    }
  }
);

// Silence unused import lint warnings if any helper isn't called directly here
void getQuotaThresholdSettings;
