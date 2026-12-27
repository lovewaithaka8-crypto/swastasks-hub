import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../services/firestoreService';

export type PaymentRouteView =
  | 'activate'
  | 'processing'
  | 'success'
  | 'failed'
  | 'pending';

interface ActivationConfig {
  feeKes: number;
  amountMinor: number;
  currency: string;
  provider: string;
  configured: boolean;
  keyFormatValid?: boolean;
  environment: 'live' | 'test' | 'unconfigured';
  publicKeyConfigured?: boolean;
  webhookSecretConfigured?: boolean;
  callbackUrl?: string;
  webhookUrl?: string;
  callbackConfigured: boolean;
  hostedPageConfigured: boolean;
  adminPersistenceConfigured: boolean;
  adminCredentialMode?: string;
  adminError?: string | null;
  missingEnvVars?: string[];
}

interface ActivationPaymentSummary {
  reference: string;
  firebaseUid: string;
  fullName: string;
  email: string;
  phone: string;
  amountKes: number;
  currency: string;
  status: 'initialized' | 'pending' | 'success' | 'failed' | 'abandoned';
  verificationStatus: 'pending' | 'verified' | 'rejected' | 'mismatch';
  activationApplied: boolean;
  paystackTransactionId?: string | number | null;
  channel?: string | null;
  gatewayResponse?: string | null;
  paidAt?: string | null;
  verifiedAt?: string | null;
  lastError?: string | null;
  createdAt: string;
}

interface ActivationStatusResponse {
  activationStatus: 'active' | 'pending';
  workplaceAccess: boolean;
  activationFee: number;
  activationCurrency: string;
  activationPaymentReference: string | null;
  activatedAt: string | null;
  latestPayment: ActivationPaymentSummary | null;
  paystack: ActivationConfig;
}

interface VerifyResponse {
  verified: boolean;
  alreadyProcessed: boolean;
  status: 'success' | 'pending' | 'failed' | 'mismatch';
  message: string;
  payment?: ActivationPaymentSummary;
}

function TaskPayBrandHeader() {
  return (
    <div className="flex items-center justify-center gap-3 mb-6">
      <div className="w-11 h-11 rounded-xl bg-[#102B50] text-white flex items-center justify-center shadow-sm">
        <ShieldCheck className="w-6 h-6 text-[#5FA8FF]" />
      </div>
      <div className="text-left">
        <p className="text-xl font-bold tracking-tight text-[#102B50]">
          TaskPay<span className="text-[#1265C8]">.com</span>
        </p>
        <p className="text-[11px] font-medium uppercase tracking-wider text-[#5B6D85]">
          Secure Workplace Activation
        </p>
      </div>
    </div>
  );
}

function extractRefFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get('reference') || params.get('trxref') || '').trim();
}

function extractPurposeFromSearch(search: string, ref: string): 'task_funding' | 'workplace_activation' {
  const params = new URLSearchParams(search);
  const p = (params.get('purpose') || '').trim().toLowerCase();
  if (p === 'task_funding' || ref.startsWith('SWAS-FND-')) return 'task_funding';
  return 'workplace_activation';
}

export function ActivationPages({
  view,
  search,
  onNavigate,
}: {
  view: PaymentRouteView;
  search: string;
  onNavigate: (path: string) => void;
}) {
  const { firebaseUser, userProfile, resolvedRole, logout, refreshProfile } = useAuth();
  const [statusData, setStatusData] = useState<ActivationStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [initializingPay, setInitializingPay] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dashboardPath =
    resolvedRole === 'client' ? '/client/dashboard' : '/worker/dashboard';

  const loadStatus = useCallback(async () => {
    if (!firebaseUser) {
      setLoadingStatus(false);
      return;
    }
    setLoadingStatus(true);
    setError(null);
    try {
      const data = await apiFetch<ActivationStatusResponse>('/api/v1/payments/activation/status');
      setStatusData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load activation status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [firebaseUser]);

  const runVerification = useCallback(
    async (reference: string, redirectOnOutcome = false) => {
      if (!firebaseUser || !reference) return;
      const purpose = extractPurposeFromSearch(search, reference);
      const endpoint =
        purpose === 'task_funding'
          ? `/api/v1/payments/task-funding/verify/${encodeURIComponent(reference)}`
          : `/api/v1/payments/activation/verify/${encodeURIComponent(reference)}`;
      setVerifying(true);
      setError(null);
      try {
        const res = await apiFetch<VerifyResponse>(endpoint);
        setVerifyResult(res);
        const qs = new URLSearchParams({ reference, purpose }).toString();
        if (res.verified && res.status === 'success') {
          if (purpose === 'workplace_activation') {
            await refreshProfile().catch(() => undefined);
            await loadStatus();
          }
          if (redirectOnOutcome) {
            onNavigate(`/payment-success?${qs}`);
          }
        } else if (res.status === 'pending') {
          if (redirectOnOutcome) {
            onNavigate(`/payment-pending?${qs}`);
          }
        } else {
          if (redirectOnOutcome) {
            onNavigate(`/payment-failed?${qs}`);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to verify payment with Paystack.');
        setVerifyResult(null);
      } finally {
        setVerifying(false);
      }
    },
    [firebaseUser, loadStatus, onNavigate, refreshProfile, search]
  );

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!firebaseUser) return;
    const ref = extractRefFromSearch(search);
    if (view === 'processing' && ref) {
      void runVerification(ref, true);
    } else if (view === 'success' && ref) {
      // Never trust URL status alone — independently verify via backend Paystack check
      void runVerification(ref, false);
    } else if (view === 'pending' && ref) {
      void runVerification(ref, false);
    }
  }, [firebaseUser, search, view, runVerification]);

  const handlePayNow = async () => {
    if (initializingPay) return;
    setError(null);
    setInitializingPay(true);
    try {
      const fullName = userProfile?.fullName || firebaseUser?.displayName || '';
      const phone = userProfile?.phone || userProfile?.phoneNumber || '';
      const res = await apiFetch<{
        alreadyActive?: boolean;
        authorizationUrl?: string;
        reference?: string;
      }>('/api/v1/payments/activation/initialize', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName || undefined,
          phone: phone || undefined,
        }),
      });
      if (res.alreadyActive) {
        await refreshProfile().catch(() => undefined);
        onNavigate(dashboardPath);
        return;
      }
      if (!res.authorizationUrl) {
        throw new Error('Paystack did not return a valid checkout URL.');
      }
      window.location.assign(res.authorizationUrl);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to initiate Paystack checkout.'
      );
    } finally {
      setInitializingPay(false);
    }
  };

  if (!firebaseUser) {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <TaskPayBrandHeader />
          <Lock className="w-10 h-10 text-[#1265C8] mx-auto mb-3" />
          <h1 className="text-xl font-bold text-[#172B46]">Sign in Required</h1>
          <p className="mt-2 text-sm text-[#5B6D85]">
            Please sign in to your TaskPay.com account to complete or verify your workplace activation payment.
          </p>
          <button
            type="button"
            onClick={() => onNavigate(`/login?next=${encodeURIComponent(window.location.pathname + search)}`)}
            className="mt-6 w-full py-2.5 px-4 rounded-lg bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm"
          >
            Sign In to Continue
          </button>
        </div>
      </div>
    );
  }

  const refFromUrl = extractRefFromSearch(search) || statusData?.activationPaymentReference || '';
  const paystackReady = Boolean(
    statusData?.paystack?.configured && statusData?.paystack?.adminPersistenceConfigured
  );
  const feeKes = statusData?.activationFee ?? 50;
  const currency = statusData?.activationCurrency || 'KES';
  const registeredName = userProfile?.fullName || firebaseUser.displayName || '—';
  const registeredEmail = userProfile?.email || firebaseUser.email || '—';
  const registeredPhone = userProfile?.phone || userProfile?.phoneNumber || '—';
  const isActivatedNow = Boolean(
    statusData?.workplaceAccess === true && statusData?.activationStatus === 'active'
  );

  // /payment-processing
  if (view === 'processing') {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <TaskPayBrandHeader />
          <Loader2 className="w-11 h-11 text-[#1265C8] animate-spin mx-auto mb-4" />
          <h1 className="text-xl font-bold text-[#172B46]">Verifying Payment</h1>
          <p className="mt-2 text-sm text-[#5B6D85]">
            We are independently confirming your Paystack transaction before unlocking your workplace. Please wait a moment.
          </p>
          {refFromUrl ? (
            <p className="mt-4 text-xs font-mono bg-[#F3F6FA] text-[#172B46] rounded-md px-3 py-2 break-all">
              Ref: {refFromUrl}
            </p>
          ) : null}
          {error ? (
            <div className="mt-4 rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-[#C63D3D] text-left">
              {error}
            </div>
          ) : null}
          <div className="mt-6 flex flex-col gap-2">
            {refFromUrl ? (
              <button
                type="button"
                disabled={verifying}
                onClick={() => void runVerification(refFromUrl, true)}
                className="w-full py-2.5 px-4 rounded-lg bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
                {verifying ? 'Checking with Paystack...' : 'Check Status Again'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onNavigate('/activate-workplace')}
              className="w-full py-2 px-4 rounded-lg border border-slate-200 text-sm font-medium text-[#172B46] hover:bg-slate-50"
            >
              Back to Activation
            </button>
          </div>
        </div>
      </div>
    );
  }

  // /payment-success (MUST show activated only after independent backend verification!)
  if (view === 'success') {
    const isTaskFunding = extractPurposeFromSearch(search, refFromUrl) === 'task_funding';
    const confirmed = Boolean(verifyResult?.verified && verifyResult.status === 'success') || (!refFromUrl && !isTaskFunding && isActivatedNow);
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <TaskPayBrandHeader />
          {verifying ? (
            <>
              <Loader2 className="w-11 h-11 text-[#1265C8] animate-spin mx-auto mb-4" />
              <h1 className="text-xl font-bold text-[#172B46]">Confirming Payment with Paystack</h1>
              <p className="mt-2 text-sm text-[#5B6D85]">
                Validating your transaction reference, expected amount, currency, and account ownership...
              </p>
            </>
          ) : confirmed ? (
            <>
              <CheckCircle2 className="w-12 h-12 text-[#15966B] mx-auto mb-3" />
              <h1 className="text-2xl font-bold text-[#172B46]">
                {isTaskFunding ? 'Task Funding Verified' : 'Workplace Activated'}
              </h1>
              <p className="mt-2 text-sm text-[#5B6D85]">
                {isTaskFunding
                  ? 'Your Paystack task funding payment has been independently verified and recorded.'
                  : `Your one-time KSh ${verifyResult?.payment?.amountKes ?? feeKes} activation payment has been independently verified with Paystack. Your workplace is now unlocked.`}
              </p>
              {verifyResult?.payment || refFromUrl ? (
                <div className="mt-5 text-left rounded-xl bg-[#F3F6FA] border border-slate-200 p-4 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5B6D85]">Reference</span>
                    <span className="font-mono font-medium text-[#172B46] break-all">
                      {verifyResult?.payment?.reference || refFromUrl}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5B6D85]">Amount</span>
                    <span className="font-semibold text-[#15966B]">
                      {currency} {verifyResult?.payment?.amountKes ?? feeKes}.00
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#5B6D85]">Verification</span>
                    <span className="font-semibold text-[#15966B]">Verified (Server-Confirmed)</span>
                  </div>
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => onNavigate(dashboardPath)}
                className="mt-6 w-full py-2.5 px-4 rounded-lg bg-[#15966B] hover:bg-[#107856] text-white font-semibold text-sm"
              >
                Enter Your Workplace
              </button>
            </>
          ) : (
            <>
              <AlertCircle className="w-12 h-12 text-[#B7791F] mx-auto mb-3" />
              <h1 className="text-xl font-bold text-[#172B46]">Payment Not Yet Verified</h1>
              <p className="mt-2 text-sm text-[#5B6D85]">
                {error || verifyResult?.message || 'We could not confirm a successful KSh 50 Paystack payment for this reference. Your workplace remains locked until payment is verified.'}
              </p>
              <div className="mt-6 flex flex-col gap-2">
                {refFromUrl ? (
                  <button
                    type="button"
                    onClick={() => void runVerification(refFromUrl, false)}
                    className="w-full py-2.5 px-4 rounded-lg bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm"
                  >
                    Re-verify with Paystack
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onNavigate('/activate-workplace')}
                  className="w-full py-2 px-4 rounded-lg border border-slate-200 text-sm font-medium text-[#172B46] hover:bg-slate-50"
                >
                  Return to Activation Screen
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // /payment-pending
  if (view === 'pending') {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <TaskPayBrandHeader />
          <Clock className="w-12 h-12 text-[#B7791F] mx-auto mb-3" />
          <h1 className="text-2xl font-bold text-[#172B46]">Payment Pending</h1>
          <p className="mt-2 text-sm text-[#5B6D85]">
            {verifyResult?.message || 'Your Paystack activation payment is still awaiting confirmation from M-Pesa or your bank. Your workplace remains locked until verified.'}
          </p>
          {refFromUrl ? (
            <p className="mt-4 text-xs font-mono bg-[#F3F6FA] text-[#172B46] rounded-md px-3 py-2 break-all">
              Ref: {refFromUrl}
            </p>
          ) : null}
          {error ? (
            <div className="mt-4 rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-[#C63D3D] text-left">
              {error}
            </div>
          ) : null}
          <div className="mt-6 flex flex-col gap-2">
            {refFromUrl ? (
              <button
                type="button"
                disabled={verifying}
                onClick={() => void runVerification(refFromUrl, true)}
                className="w-full py-2.5 px-4 rounded-lg bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
                {verifying ? 'Refreshing Status...' : 'Refresh Payment Status'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onNavigate('/activate-workplace')}
              className="w-full py-2 px-4 rounded-lg border border-slate-200 text-sm font-medium text-[#172B46] hover:bg-slate-50"
            >
              Back to Activation
            </button>
          </div>
        </div>
      </div>
    );
  }

  // /payment-failed
  if (view === 'failed') {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
          <TaskPayBrandHeader />
          <AlertCircle className="w-12 h-12 text-[#C63D3D] mx-auto mb-3" />
          <h1 className="text-2xl font-bold text-[#172B46]">Payment Failed or Cancelled</h1>
          <p className="mt-2 text-sm text-[#5B6D85]">
            {verifyResult?.message || 'Your activation payment was not completed. Your workplace was not activated and no activation fee was applied.'}
          </p>
          {refFromUrl ? (
            <p className="mt-4 text-xs font-mono bg-[#F3F6FA] text-[#172B46] rounded-md px-3 py-2 break-all">
              Ref: {refFromUrl}
            </p>
          ) : null}
          <div className="mt-6 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/activate-workplace')}
              className="w-full py-2.5 px-4 rounded-lg bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm"
            >
              Retry Activation Payment
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="w-full py-2 px-4 rounded-lg border border-slate-200 text-sm font-medium text-[#5B6D85] hover:bg-slate-50"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // /activate-workplace
  return (
    <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center px-4 py-10">
      <div className="max-w-xl w-full bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
        <TaskPayBrandHeader />

        {loadingStatus ? (
          <div className="py-10 text-center">
            <Loader2 className="w-8 h-8 text-[#1265C8] animate-spin mx-auto" />
            <p className="mt-2 text-sm text-[#5B6D85]">Checking workplace activation status...</p>
          </div>
        ) : isActivatedNow ? (
          <div className="text-center space-y-4 py-4">
            <CheckCircle2 className="w-12 h-12 text-[#15966B] mx-auto" />
            <h1 className="text-2xl font-bold text-[#172B46]">Your Workplace Is Active</h1>
            <p className="text-sm text-[#5B6D85]">
              Your account is verified and has full access to TaskPay.com tasks, submissions, wallet, and withdrawals.
            </p>
            <button
              type="button"
              onClick={() => onNavigate(dashboardPath)}
              className="w-full py-2.5 px-4 rounded-lg bg-[#15966B] hover:bg-[#107856] text-white font-semibold text-sm"
            >
              Open Your Dashboard
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="text-center">
              <h1 className="text-2xl font-bold text-[#172B46]">Activate Your Workplace</h1>
              <p className="mt-1.5 text-sm text-[#5B6D85]">
                Complete the one-time activation fee to unlock tasks, submissions, earnings, wallet, and withdrawals.
              </p>
            </div>

            <div className="rounded-xl bg-[#102B50] text-white p-5 flex items-center justify-between">
              <div>
                <p className="text-xs uppercase tracking-wider text-blue-200">
                  One-Time Activation Fee
                </p>
                <p className="text-3xl font-bold tabular-nums mt-0.5">
                  KSh {feeKes}
                </p>
                <p className="text-xs text-blue-100 mt-1">
                  Currency: {currency} · Secured by Paystack
                </p>
              </div>
              <div className="text-right">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <Lock className="w-3.5 h-3.5" />
                  Pending Activation
                </span>
                <p className="text-[11px] text-blue-200 mt-1">Workplace locked</p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#5B6D85]">Full Name</span>
                <span className="font-medium text-[#172B46] text-right">{registeredName}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#5B6D85]">Email Address</span>
                <span className="font-medium text-[#172B46] text-right break-all">{registeredEmail}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#5B6D85]">Registered Phone</span>
                <span className="font-medium text-[#172B46] text-right">{registeredPhone}</span>
              </div>
              {statusData?.latestPayment ? (
                <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-3 text-xs">
                  <span className="text-[#5B6D85]">Latest Reference</span>
                  <span className="font-mono text-[#172B46] break-all">
                    {statusData.latestPayment.reference} ({statusData.latestPayment.status})
                  </span>
                </div>
              ) : null}
            </div>

            <div className="rounded-xl border border-slate-200 p-4 space-y-2 text-xs text-[#42556F]">
              <p className="font-semibold text-[#172B46] text-sm">Payment Instructions</p>
              <div className="flex items-start gap-2">
                <Smartphone className="w-4 h-4 text-[#1265C8] shrink-0 mt-0.5" />
                <p>Click <strong>Pay Now (KSh {feeKes})</strong> to open your secure Paystack checkout session tied to your account.</p>
              </div>
              <div className="flex items-start gap-2">
                <CreditCard className="w-4 h-4 text-[#1265C8] shrink-0 mt-0.5" />
                <p>Pay via M-Pesa or card. Your workplace unlocks automatically only after our server verifies the completed payment with Paystack.</p>
              </div>
            </div>

            {!paystackReady ? (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-[#8A5A10] space-y-1">
                <p className="font-semibold">Live Paystack Checkout Pending Server Configuration</p>
                {!statusData?.paystack?.configured ? (
                  <p>• Server environment variable <code>PAYSTACK_SECRET_KEY</code> is not configured yet.</p>
                ) : statusData?.paystack?.keyFormatValid === false ? (
                  <p>• <code>PAYSTACK_SECRET_KEY</code> is set, but does not start with <code>sk_test_</code> or <code>sk_live_</code>.</p>
                ) : null}
                {!statusData?.paystack?.adminPersistenceConfigured ? (
                  <p>
                    • Firebase Admin Firestore credentials (<code>FIREBASE_PROJECT_ID</code>, <code>FIREBASE_CLIENT_EMAIL</code>, <code>FIREBASE_PRIVATE_KEY</code>) are required to securely record verified activation payments.
                    {statusData?.paystack?.adminError ? ` (${statusData.paystack.adminError})` : ''}
                  </p>
                ) : null}
                {statusData?.paystack?.missingEnvVars && statusData.paystack.missingEnvVars.length > 0 ? (
                  <p className="pt-1 text-[11px]">
                    Missing in runtime: <code>{statusData.paystack.missingEnvVars.join(', ')}</code>
                  </p>
                ) : null}
              </div>
            ) : statusData?.paystack?.environment === 'test' ? (
              <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2 text-xs text-[#1265C8] font-medium">
                Paystack Test Mode active — test payments verify server-side before unlocking access.
              </div>
            ) : null}

            {error ? (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-[#C63D3D]">
                {error}
              </div>
            ) : null}

            <button
              type="button"
              disabled={initializingPay || !paystackReady}
              onClick={() => void handlePayNow()}
              className="w-full py-3 px-4 rounded-xl bg-[#1265C8] hover:bg-[#0F54A8] text-white font-semibold text-sm disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 shadow-sm"
            >
              {initializingPay ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Connecting to Paystack...
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  Pay Now (KSh {feeKes})
                </>
              )}
            </button>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={verifying}
                onClick={() => {
                  if (statusData?.latestPayment?.reference) {
                    void runVerification(statusData.latestPayment.reference, true);
                  } else {
                    void loadStatus();
                  }
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1265C8] hover:underline disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
                Refresh Payment Status
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5B6D85] hover:text-[#172B46]"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
