import express, { type Response } from 'express';
import { z } from 'zod';
import { verifyFirebaseIdToken } from '../firebaseAuth.ts';
import { firestoreGetDoc } from '../firestoreRest.ts';
import {
  requireAdminAuth,
  requireFinancePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  PaystackServiceError,
  getAdminActivationPaymentsOverview,
  getPaystackAvailableBalance,
  getPaystackPublicConfig,
  getPaystackServerDiagnostics,
  getUserActivationStatus,
  initializeActivationTransaction,
  initializeTaskFundingTransaction,
  listPaystackBanks,
  processPaystackUnifiedWebhook,
  verifyActivationTransaction,
  verifyTaskFundingTransaction,
} from '../services/paystackService.ts';

export const paystackRouter = express.Router();

const SAFE_REF_REGEX = /^[A-Za-z0-9._-]{4,128}$/;

interface AuthenticatedAppUser {
  uid: string;
  email: string;
  fullName: string;
  phone: string;
  accountType: 'student' | 'client' | 'worker' | 'hybrid';
  idToken: string;
}

async function authenticateSignedInUser(
  req: express.Request
): Promise<{ ok: true; user: AuthenticatedAppUser } | { ok: false; status: number; error: string }> {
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
      firestoreGetDoc('users', decoded.uid, idToken).catch(() => null),
      firestoreGetDoc('clients', decoded.uid, idToken).catch(() => null),
    ]);
    const email = String(userDoc?.email || clientDoc?.email || decoded.email || '').trim().toLowerCase();
    const fullName = String(userDoc?.fullName || clientDoc?.name || decoded.name || 'TaskPay User').trim();
    const phone = String(userDoc?.phone || userDoc?.phoneNumber || clientDoc?.phone || '').trim();
    const rawType = String(userDoc?.accountType || (clientDoc ? 'client' : 'worker')).toLowerCase();
    const accountType: AuthenticatedAppUser['accountType'] =
      rawType === 'client' || rawType === 'hybrid' || rawType === 'student' || rawType === 'worker'
        ? rawType
        : 'worker';
    return {
      ok: true,
      user: { uid: decoded.uid, email, fullName, phone, accountType, idToken },
    };
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired authentication token.' };
  }
}

function resolveOrigin(req: express.Request): string | undefined {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin && /^https?:\/\//i.test(origin)) {
    return origin.replace(/\/+$/, '');
  }
  const fwdHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
  const host = fwdHost || (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');
  if (!host) return undefined;
  const proto =
    typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim()
      : host.startsWith('localhost') || host.startsWith('127.0.0.1')
        ? 'http'
        : 'https';
  return `${proto}://${host}`;
}

// Public non-secret Paystack activation configuration summary
paystackRouter.get('/payments/activation/config', (_req, res: Response) => {
  res.json(getPaystackPublicConfig());
});

// Current signed-in user's workplace activation status + latest payment attempt
paystackRouter.get('/payments/activation/status', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  try {
    const status = await getUserActivationStatus({
      uid: authRes.user.uid,
      idToken: authRes.user.idToken,
    });
    res.json(status);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Failed to load activation status.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

const initializeSchema = z.object({
  phone: z.string().trim().min(6).max(32).optional(),
  fullName: z.string().trim().min(2).max(140).optional(),
});

// Initialize one-time KSh 50 KES Paystack workplace activation checkout
paystackRouter.post('/payments/activation/initialize', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = initializeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid activation checkout request.' });
    return;
  }
  const fullName = parsed.data.fullName || authRes.user.fullName;
  const phone = parsed.data.phone || authRes.user.phone;
  if (!authRes.user.email) {
    res.status(400).json({ error: 'A valid email address is required on your account.' });
    return;
  }
  if (!phone) {
    res.status(400).json({ error: 'A valid phone number is required before initiating activation payment.' });
    return;
  }

  try {
    const result = await initializeActivationTransaction({
      uid: authRes.user.uid,
      email: authRes.user.email,
      fullName,
      phone,
      accountType: authRes.user.accountType,
      requestOrigin: resolveOrigin(req),
      idToken: authRes.user.idToken,
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Unable to initialize Paystack activation checkout.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

// Independently verify a Paystack activation reference against Paystack API (never trusts client status)
paystackRouter.get('/payments/activation/verify/:reference', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const reference = String(req.params.reference || '').trim();
  if (!SAFE_REF_REGEX.test(reference)) {
    res.status(400).json({ error: 'Invalid payment reference.' });
    return;
  }

  let isAdmin = false;
  const adminDoc = await firestoreGetDoc('admin_users', authRes.user.uid, authRes.user.idToken).catch(
    () => null
  );
  if (adminDoc && adminDoc.status === 'active' && adminDoc.role === 'SUPER_ADMIN') {
    isAdmin = true;
  }

  try {
    const result = await verifyActivationTransaction({
      reference,
      callerUid: authRes.user.uid,
      isAdmin,
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Failed to verify Paystack transaction.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

// Live supported Kenyan banks & mobile money providers directly from Paystack API
paystackRouter.get('/payments/paystack/banks', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const country = typeof req.query.country === 'string' ? req.query.country : 'kenya';
  const currency = typeof req.query.currency === 'string' ? req.query.currency : 'KES';
  const rawType = typeof req.query.type === 'string' ? req.query.type.toLowerCase() : '';
  const type: 'mobile_money' | 'bank' | 'kepss' | undefined =
    rawType === 'mobile_money' || rawType === 'bank' || rawType === 'kepss' ? rawType : undefined;
  const forceRefresh = req.query.refresh === '1';

  try {
    const data = await listPaystackBanks({ country, currency, type, forceRefresh });
    res.json(data);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Failed to retrieve supported Paystack institutions.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

// Client task funding via Paystack Checkout
const taskFundingInitSchema = z.object({
  taskId: z.string().trim().min(2).max(128),
  amountKes: z.number().positive().max(10_000_000),
});

paystackRouter.post('/payments/task-funding/initialize', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const parsed = taskFundingInitSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid taskId and positive amountKes are required.' });
    return;
  }
  try {
    const result = await initializeTaskFundingTransaction({
      taskId: parsed.data.taskId,
      clientUid: authRes.user.uid,
      clientEmail: authRes.user.email,
      clientName: authRes.user.fullName,
      amountKes: parsed.data.amountKes,
      requestOrigin: resolveOrigin(req),
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Failed to initialize task funding payment.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

paystackRouter.get('/payments/task-funding/verify/:reference', async (req, res: Response) => {
  const authRes = await authenticateSignedInUser(req);
  if (!authRes.ok) {
    res.status(authRes.status).json({ error: authRes.error });
    return;
  }
  const reference = String(req.params.reference || '').trim();
  if (!SAFE_REF_REGEX.test(reference)) {
    res.status(400).json({ error: 'Invalid payment reference.' });
    return;
  }
  let isAdmin = false;
  const adminDoc = await firestoreGetDoc('admin_users', authRes.user.uid, authRes.user.idToken).catch(
    () => null
  );
  if (adminDoc && adminDoc.status === 'active' && adminDoc.role === 'SUPER_ADMIN') {
    isAdmin = true;
  }
  try {
    const result = await verifyTaskFundingTransaction({
      reference,
      callerUid: authRes.user.uid,
      isAdmin,
    });
    res.json(result);
  } catch (err) {
    const code = err instanceof PaystackServiceError ? err.status : 500;
    res.status(code).json({
      error: err instanceof Error ? err.message : 'Failed to verify task funding payment.',
      code: err instanceof PaystackServiceError ? err.code : undefined,
    });
  }
});

// Unified Paystack webhook endpoint (verified strictly via HMAC SHA512 x-paystack-signature on rawBody)
paystackRouter.post('/webhooks/paystack', async (req, res: Response) => {
  const rawBody =
    typeof (req as express.Request & { rawBody?: string }).rawBody === 'string'
      ? (req as express.Request & { rawBody?: string }).rawBody!
      : JSON.stringify(req.body || {});
  try {
    const result = await processPaystackUnifiedWebhook({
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

// Super Admin / Finance Control read-only Paystack + Firebase Admin diagnostics (zero secret values exposed)
paystackRouter.get(
  '/admin/paystack/diagnostics',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const diagnostics = await getPaystackServerDiagnostics();
      res.json(diagnostics);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run Paystack diagnostics.',
      });
    }
  }
);

// Super Admin / Finance Control live Paystack available balance (never mocked)
paystackRouter.get(
  '/admin/paystack/balance',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const balance = await getPaystackAvailableBalance();
      res.json(balance);
    } catch (err) {
      const code = err instanceof PaystackServiceError ? err.status : 500;
      res.status(code).json({
        error: err instanceof Error ? err.message : 'Failed to retrieve Paystack balance.',
        code: err instanceof PaystackServiceError ? err.code : undefined,
      });
    }
  }
);

// Super Admin / Finance Control read-only activation payment analytics & audit trail
// Intentionally NO endpoint exists to manually mark an unverified Paystack transaction as successful.
paystackRouter.get(
  '/admin/activation-payments',
  requireAdminAuth,
  requireFinancePermission('finance.view'),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const overview = await getAdminActivationPaymentsOverview({
        idToken: req.admin!.idToken,
        statusFilter: typeof req.query.status === 'string' ? req.query.status : 'all',
        roleFilter: typeof req.query.role === 'string' ? req.query.role : 'all',
        search: typeof req.query.search === 'string' ? req.query.search : '',
      });
      res.json(overview);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load Paystack activation payments.',
      });
    }
  }
);
