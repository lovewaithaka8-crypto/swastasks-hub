import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { EIGHT_DEPARTMENTS } from '../../config/navigation';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import {
  getAuthContinueUrl,
  getVerificationCooldownSeconds,
} from '../../lib/firebase';
import {
  buildRegisterWithNextUrl,
  extractNextPathFromSearch,
  sanitizeNextPath,
} from '../../lib/universalLinks';
import { submitReviewClarificationResponse } from '../../services/firestoreService';
import { StatusText } from '../common/StatusText';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { PublicFooter } from '../public/PublicFooter';
import { PublicHeader } from '../public/PublicHeader';

interface LoginViewProps {
  initialMode?: 'login' | 'forgot-password';
  fallbackNextPath?: string | null;
  onNavigate?: (path: string) => void;
  onAuthResolved?: (redirectTo: string) => void;
}

function resolvePostLoginDestination(
  roleRedirectTo: string,
  role?: string | null,
  fallbackNext?: string | null
): string {
  const safeNext = extractNextPathFromSearch() || sanitizeNextPath(fallbackNext);
  if (!safeNext) return roleRedirectTo;
  if (safeNext.startsWith('/client') && role !== 'client') return roleRedirectTo;
  if (safeNext.startsWith('/worker') && role !== 'worker') return roleRedirectTo;
  if (
    (safeNext.startsWith('/control-centre') || safeNext.startsWith('/staff')) &&
    role !== 'super_admin' &&
    role !== 'staff'
  ) {
    return roleRedirectTo;
  }
  return safeNext;
}

export function LoginView({
  initialMode = 'login',
  fallbackNextPath = null,
  onNavigate,
  onAuthResolved,
}: LoginViewProps) {
  const {
    firebaseUser,
    resolvedRole,
    adminProfile,
    userProfile,
    accountStatusInfo,
    authError,
    sessionExpired,
    signInWithGoogle,
    signInWithEmail,
    resendVerificationEmail,
    sendResetEmail,
    refreshProfile,
    logout,
    clearAuthError,
  } = useAuth();

  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [clarificationText, setClarificationText] = useState('');
  const [submittingClarification, setSubmittingClarification] = useState(false);
  const [clarificationNotice, setClarificationNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [verificationSent, setVerificationSent] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [resendCooldownSec, setResendCooldownSec] = useState<number>(() =>
    getVerificationCooldownSeconds(firebaseUser?.uid)
  );
  const [verifiedNotice] = useState<boolean>(() => {
    try {
      return new URLSearchParams(window.location.search).get('verified') === '1';
    } catch {
      return false;
    }
  });
  const [mode, setMode] = useState<'login' | 'forgot-password'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [resetSent, setResetSent] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (!firebaseUser?.uid) return;
    setResendCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
    const timer = window.setInterval(() => {
      setResendCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [firebaseUser?.uid, verificationSent, verificationError]);

  const navigate = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
    } else {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!email.trim() || (mode === 'login' && !password)) return;
    setBusy(true);
    setResetSent(null);
    setVerificationSent(null);
    clearAuthError();
    try {
      if (mode === 'login') {
        const res = await signInWithEmail(email, password, rememberMe);
        if (res?.success && res.redirectTo && onAuthResolved) {
          onAuthResolved(
            resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
          );
        }
      } else {
        await sendResetEmail(email);
        setResetSent(
          `If an account with ${email.trim()} exists, password reset instructions have been sent. Check your inbox and spam folder.`
        );
      }
    } catch {
      // authError populated in AuthContext
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (busy) return;
    setBusy(true);
    setResetSent(null);
    setVerificationSent(null);
    clearAuthError();
    try {
      const res = await signInWithGoogle(rememberMe);
      if (res?.success && res.redirectTo && onAuthResolved) {
        onAuthResolved(
          resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
        );
      }
    } catch {
      // handled by AuthContext
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!firebaseUser || resendingVerification) return;
    setResendingVerification(true);
    setVerificationSent(null);
    setVerificationError(null);
    try {
      const safeNext = extractNextPathFromSearch() || sanitizeNextPath(fallbackNextPath);
      await resendVerificationEmail({ continueUrl: getAuthContinueUrl(safeNext || '/') });
      setResendCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
      setVerificationSent(
        `Verification email sent to ${firebaseUser.email || 'your email'}. Check your inbox and spam folder.`
      );
    } catch (err) {
      setResendCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
      const msg = err instanceof Error ? err.message : 'Unable to send verification email.';
      setVerificationError(msg);
    } finally {
      setResendingVerification(false);
    }
  };

  const hasBlockedSession = Boolean(
    firebaseUser &&
      !adminProfile &&
      !(userProfile && (resolvedRole === 'client' || resolvedRole === 'worker'))
  );

  const isEmailProviderDisabled = Boolean(
    authError && authError.includes('auth/operation-not-allowed')
  );

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-[#172b46] flex flex-col">
      <PublicHeader
        currentRoute="auth"
        isAuthenticated={Boolean(firebaseUser)}
        onNavigate={navigate}
      />

      <main id="main-content" className="flex-1 py-8 sm:py-14 px-4 sm:px-5">
        <div className="max-w-md mx-auto">
          <div className="swas-card rounded-[14px] p-5 sm:p-7 md:p-8">
            <div className="flex items-center gap-2 text-[12px] font-medium text-[#1265c8] mb-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                {mode === 'forgot-password' ? 'Reset Password' : 'Workspace Sign In'}
              </span>
            </div>

            {hasBlockedSession && firebaseUser ? (
              accountStatusInfo?.status === 'unregistered' ? (
                <div>
                  <div className="flex items-center gap-2.5 text-[#1265c8] mb-2">
                    <UserPlus className="w-5 h-5 shrink-0" />
                    <h1 className="swas-heading-page">Complete Your Registration</h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser.email}</strong>. This account does not yet have a Client or Worker profile on SWAS TASKS.
                  </p>
                  <div className="mt-5 space-y-2.5">
                    <button
                      type="button"
                      onClick={() => navigate('/register')}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <span>Create Client or Worker Account</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#42556f] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out and Switch Account</span>
                    </button>
                  </div>
                </div>
              ) : accountStatusInfo?.status === 'email_unverified' ? (
                <div>
                  <div className="flex items-center gap-2.5 text-[#d99527] mb-2">
                    <Mail className="w-5 h-5 shrink-0" />
                    <h1 className="swas-heading-page">Verify Your Email Address</h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Your account (<strong className="text-[#172b46]">{firebaseUser.email}</strong>) requires email verification before workspace access is unlocked.
                  </p>
                  {verificationSent ? (
                    <div className="mt-4 p-3 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[13px] text-[#15966b]">
                      {verificationSent}
                    </div>
                  ) : null}
                  {verificationError ? (
                    <div
                      role="alert"
                      className="mt-4 p-3 rounded-[9px] bg-[#fff0f0] border border-[#f1c7c7] text-[13px] text-[#d34552]"
                    >
                      {verificationError}
                    </div>
                  ) : null}
                  <div className="mt-5 space-y-2.5">
                    <button
                      type="button"
                      disabled={refreshingStatus}
                      onClick={async () => {
                        setRefreshingStatus(true);
                        setVerificationSent(null);
                        setVerificationError(null);
                        try {
                          await firebaseUser.reload().catch(() => undefined);
                          await firebaseUser.getIdToken(true).catch(() => undefined);
                          const res = await refreshProfile();
                          if (res?.success && res.redirectTo && onAuthResolved) {
                            onAuthResolved(
                              resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
                            );
                          } else if (
                            !firebaseUser.emailVerified ||
                            res?.accountStatus === 'email_unverified'
                          ) {
                            setVerificationError(
                              'Email verification is not confirmed yet. Open the verification link sent to your inbox (including Spam), then click "I Have Verified My Email" again.'
                            );
                          }
                        } finally {
                          setRefreshingStatus(false);
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${refreshingStatus ? 'animate-spin' : ''}`} />
                      <span>{refreshingStatus ? 'Checking Status...' : 'I Have Verified My Email'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={resendingVerification || resendCooldownSec > 0}
                      onClick={() => void handleResendVerification()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <Mail className="w-4 h-4" />
                      <span>
                        {resendingVerification
                          ? 'Sending...'
                          : resendCooldownSec > 0
                          ? `Resend Available in ${resendCooldownSec}s`
                          : 'Resend Verification Email'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#5b6d85] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out</span>
                    </button>
                  </div>

                  <div className="mt-4">
                    <WhatsAppSupportWidget
                      variant="inline"
                      category="Email Verification Help"
                      title="Need Help Verifying Your Email?"
                      description={`Verification links are emailed from ${OFFICIAL_PLATFORM_EMAIL}. Contact support on WhatsApp if your link fails or expired.`}
                      fallbackPath="/contact"
                      onNavigate={navigate}
                    />
                  </div>
                </div>
              ) : (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'INFO_REQUESTED' ||
                accountStatusInfo?.status === 'INFO_REQUESTED' ? (
                <div>
                  <div className="flex items-center gap-2.5 text-[#1265c8] mb-2">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <h1 className="swas-heading-page">Additional Information Requested</h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser.email}</strong>. An administrator reviewed your application and requested additional details before approving workspace access.
                  </p>

                  {accountStatusInfo?.infoRequestMessage ? (
                    <div className="mt-4 p-3.5 rounded-[10px] bg-[#e9f2ff] border border-[#b7cff0] text-[13px] text-[#102b50]">
                      <p className="font-semibold mb-1">Administrator Request</p>
                      <p>{accountStatusInfo.infoRequestMessage}</p>
                    </div>
                  ) : null}

                  {clarificationNotice ? (
                    <div
                      className={`mt-4 p-3 rounded-[9px] text-[13px] border ${
                        clarificationNotice.type === 'ok'
                          ? 'bg-[#eaf8f2] border-[#bce8d4] text-[#15966b]'
                          : 'bg-[#fff0f0] border-[#f1c7c7] text-[#d34552]'
                      }`}
                    >
                      {clarificationNotice.text}
                    </div>
                  ) : null}

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const msg = clarificationText.trim();
                      if (msg.length < 5) {
                        setClarificationNotice({
                          type: 'err',
                          text: 'Please provide at least 5 characters explaining the requested details.',
                        });
                        return;
                      }
                      setSubmittingClarification(true);
                      setClarificationNotice(null);
                      try {
                        await submitReviewClarificationResponse(msg);
                        setClarificationText('');
                        setClarificationNotice({
                          type: 'ok',
                          text: 'Your response has been submitted and your account has returned to Pending Review.',
                        });
                        await refreshProfile();
                      } catch (err) {
                        setClarificationNotice({
                          type: 'err',
                          text: err instanceof Error ? err.message : 'Unable to submit response.',
                        });
                      } finally {
                        setSubmittingClarification(false);
                      }
                    }}
                    className="mt-4 space-y-3"
                  >
                    <div>
                      <label htmlFor="clarification-msg" className="block swas-label mb-1.5">
                        Your Clarification Response
                      </label>
                      <textarea
                        id="clarification-msg"
                        rows={4}
                        required
                        minLength={5}
                        maxLength={1500}
                        value={clarificationText}
                        onChange={(e) => setClarificationText(e.target.value)}
                        placeholder="Provide your verification clarification, skills summary, or requested business information..."
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingClarification}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <span>
                        {submittingClarification
                          ? 'Submitting Response...'
                          : 'Submit Clarification for Review'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>

                  <div className="mt-3 space-y-2.5">
                    <button
                      type="button"
                      disabled={refreshingStatus}
                      onClick={async () => {
                        setRefreshingStatus(true);
                        try {
                          const res = await refreshProfile();
                          if (res?.success && res.redirectTo && onAuthResolved) {
                            onAuthResolved(
                              resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
                            );
                          }
                        } finally {
                          setRefreshingStatus(false);
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${refreshingStatus ? 'animate-spin' : ''}`} />
                      <span>{refreshingStatus ? 'Checking Status...' : 'Refresh Status'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#42556f] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out and Switch Account</span>
                    </button>
                  </div>
                </div>
              ) : accountStatusInfo?.status === 'pending_verification' ||
                (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'PENDING_VERIFICATION' ||
                (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'PENDING_APPROVAL' ||
                (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'PENDING_REVIEW' ||
                accountStatusInfo?.status === 'PENDING_VERIFICATION' ||
                accountStatusInfo?.status === 'PENDING_APPROVAL' ||
                accountStatusInfo?.status === 'PENDING_REVIEW' ||
                accountStatusInfo?.status === 'pending' ? (
                <div>
                  <div className="flex items-center gap-2.5 text-[#d99527] mb-2">
                    <Clock className="w-5 h-5 shrink-0" />
                    <h1 className="swas-heading-page">
                      {accountStatusInfo?.status === 'pending_verification' ||
                      (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'PENDING_VERIFICATION' ||
                      accountStatusInfo?.department ||
                      accountStatusInfo?.role === 'staff'
                        ? 'Account Pending Verification'
                        : 'Account Pending Approval'}
                    </h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser.email}</strong>.{' '}
                    {accountStatusInfo?.status === 'pending_verification' ||
                    (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'PENDING_VERIFICATION' ||
                    accountStatusInfo?.department ||
                    accountStatusInfo?.role === 'staff'
                      ? 'Your account is awaiting administrator verification before workspace access is enabled.'
                      : `Your registration is awaiting administrator approval. An automated notification will be sent from ${OFFICIAL_PLATFORM_EMAIL} once approved.`}
                  </p>
                  <div className="mt-4 p-3.5 rounded-[10px] bg-[#f9fbfe] border border-[#dce5f0] space-y-2 text-[13px]">
                    {accountStatusInfo?.department ? (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#5b6d85]">Assigned Department</span>
                        <span className="font-semibold text-[#172b46]">
                          {EIGHT_DEPARTMENTS.find((d) => d.id === accountStatusInfo?.department)?.label ||
                            accountStatusInfo?.department}
                        </span>
                      </div>
                    ) : (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#5b6d85]">Requested Account Type</span>
                        <span className="font-semibold capitalize text-[#172b46]">
                          {accountStatusInfo?.requestedAccountType || accountStatusInfo?.role || 'Member'}
                        </span>
                      </div>
                    )}
                    {accountStatusInfo?.registrationDate ? (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#5b6d85]">Registration Date</span>
                        <span className="font-medium text-[#172b46] tabular-nums">
                          {new Date(accountStatusInfo.registrationDate).toLocaleString()}
                        </span>
                      </div>
                    ) : null}
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-[#5b6d85]">Review Status</span>
                      <StatusText
                        status={accountStatusInfo?.canonicalStatus || accountStatusInfo?.status || 'pending_review'}
                      />
                    </div>
                  </div>
                  {accountStatusInfo?.infoResponseMessage ? (
                    <div className="mt-3 p-3 rounded-[9px] bg-[#f3f6fa] border border-[#dce5f0] text-[12px] text-[#42556f]">
                      <p className="font-semibold text-[#172b46] mb-0.5">Submitted Clarification</p>
                      <p>{accountStatusInfo.infoResponseMessage}</p>
                    </div>
                  ) : null}
                  <div className="mt-5 space-y-2.5">
                    <button
                      type="button"
                      disabled={refreshingStatus}
                      onClick={async () => {
                        setRefreshingStatus(true);
                        try {
                          const res = await refreshProfile();
                          if (res?.success && res.redirectTo && onAuthResolved) {
                            onAuthResolved(
                              resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
                            );
                          }
                        } finally {
                          setRefreshingStatus(false);
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${refreshingStatus ? 'animate-spin' : ''}`} />
                      <span>{refreshingStatus ? 'Checking Status...' : 'Refresh Review Status'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#42556f] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out and Switch Account</span>
                    </button>
                  </div>
                  <div className="mt-4">
                    <WhatsAppSupportWidget
                      variant="inline"
                      category="Account Review Help"
                      title="Questions About Account Review?"
                      description="Contact SWAS TASKS Customer Support if you need assistance while your account is under review."
                      fallbackPath="/contact"
                      onNavigate={navigate}
                    />
                  </div>
                </div>
              ) : accountStatusInfo?.status === 'connection_error' ||
                (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'CONNECTION_ERROR' ? (
                <div>
                  <div className="flex items-center gap-2.5 text-[#d99527] mb-2">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <h1 className="swas-heading-page">Unable to Verify Session Right Now</h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser.email}</strong>.{' '}
                    {authError ||
                      'A temporary network or server issue prevented loading your account status. Your account has not been restricted.'}
                  </p>
                  {accountStatusInfo?.correlationId ? (
                    <p className="mt-1.5 text-xs text-[#6b7e97]">
                      Reference ID: <code className="font-mono">{accountStatusInfo.correlationId}</code>
                    </p>
                  ) : null}
                  <div className="mt-5 space-y-2.5">
                    <button
                      type="button"
                      disabled={refreshingStatus}
                      onClick={async () => {
                        setRefreshingStatus(true);
                        try {
                          const res = await refreshProfile();
                          if (res?.success && res.redirectTo && onAuthResolved) {
                            onAuthResolved(
                              resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
                            );
                          }
                        } finally {
                          setRefreshingStatus(false);
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${refreshingStatus ? 'animate-spin' : ''}`} />
                      <span>{refreshingStatus ? 'Retrying...' : 'Retry Verification'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#42556f] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out and Switch Account</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div
                    className={`flex items-center gap-2.5 mb-2 ${
                      (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'RESTRICTED' ||
                      accountStatusInfo?.status === 'restricted' ||
                      accountStatusInfo?.status === 'RESTRICTED'
                        ? 'text-[#d99527]'
                        : 'text-[#d34552]'
                    }`}
                  >
                    {(accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'REJECTED' ||
                    accountStatusInfo?.status === 'rejected' ||
                    accountStatusInfo?.status === 'REJECTED' ? (
                      <XCircle className="w-5 h-5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-5 h-5 shrink-0" />
                    )}
                    <h1 className="swas-heading-page">
                      {(accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'REJECTED' ||
                      accountStatusInfo?.status === 'rejected' ||
                      accountStatusInfo?.status === 'REJECTED'
                        ? 'Account Registration Rejected'
                        : (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'SUSPENDED' ||
                          accountStatusInfo?.status === 'suspended' ||
                          accountStatusInfo?.status === 'SUSPENDED'
                        ? 'Account Suspended'
                        : (accountStatusInfo?.canonicalStatus || '').toUpperCase() === 'RESTRICTED' ||
                          accountStatusInfo?.status === 'restricted' ||
                          accountStatusInfo?.status === 'RESTRICTED'
                        ? 'Account Temporarily Restricted'
                        : 'Account Setup Incomplete'}
                    </h1>
                  </div>
                  <p className="swas-desc leading-relaxed">
                    Signed in as <strong className="text-[#172b46]">{firebaseUser.email}</strong>.{' '}
                    {authError ||
                      'We could not match an active workspace role to this account yet. Retry verification or contact SWAS TASKS support.'}
                  </p>
                  {accountStatusInfo?.reviewReason || accountStatusInfo?.rejectionReason ? (
                    <div className="mt-4 p-3 rounded-[9px] bg-[#fff0f0] border border-[#f1c7c7] text-[13px] text-[#d34552]">
                      <p className="font-semibold mb-0.5">Administrator Decision Reason</p>
                      <p>{accountStatusInfo.reviewReason || accountStatusInfo.rejectionReason}</p>
                    </div>
                  ) : null}
                  <div className="mt-4">
                    <WhatsAppSupportWidget
                      variant="inline"
                      category="Restricted Account Support"
                      title="Account Access Support"
                      description="Contact SWAS TASKS Customer Support on WhatsApp to appeal or review your account decision."
                      fallbackPath="/contact"
                      onNavigate={navigate}
                    />
                  </div>
                  <div className="mt-4 space-y-2.5">
                    <button
                      type="button"
                      disabled={refreshingStatus}
                      onClick={async () => {
                        setRefreshingStatus(true);
                        try {
                          const res = await refreshProfile();
                          if (res?.success && res.redirectTo && onAuthResolved) {
                            onAuthResolved(
                              resolvePostLoginDestination(res.redirectTo, res.role, fallbackNextPath)
                            );
                          }
                        } finally {
                          setRefreshingStatus(false);
                        }
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-4 h-4 ${refreshingStatus ? 'animate-spin' : ''}`} />
                      <span>{refreshingStatus ? 'Checking...' : 'Check Account Status Again'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out and Switch Account</span>
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div>
                <h1 className="swas-heading-page">
                  {mode === 'forgot-password' ? 'Recover your password' : 'Sign in to SWAS TASKS'}
                </h1>
                <p className="mt-1.5 swas-desc">
                  {mode === 'forgot-password'
                    ? 'Enter your account email and we will send a password reset link.'
                    : 'Access your SWAS TASKS client or worker dashboard securely.'}
                </p>

                {verifiedNotice && mode === 'login' ? (
                  <div className="mt-4 p-3.5 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[13px] text-[#15966b] flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Your email address is verified. Sign in below to open your SWAS TASKS workspace.
                    </span>
                  </div>
                ) : null}

                {sessionExpired ? (
                  <div className="mt-4 p-3.5 rounded-[9px] bg-[#fff8e6] border border-[#f0d590] text-[13px] text-[#8a5d00]">
                    Your session expired due to inactivity. Please sign in again.
                  </div>
                ) : null}

                {authError ? (
                  <div
                    role="alert"
                    className="mt-4 p-3.5 rounded-[9px] bg-[#fff0f0] border border-[#f1c7c7] text-[13px] text-[#d34552] leading-relaxed flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{authError}</span>
                  </div>
                ) : null}

                {resetSent ? (
                  <div className="mt-4 p-3.5 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[13px] text-[#15966b] flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{resetSent}</span>
                  </div>
                ) : null}

                {mode !== 'forgot-password' ? (
                  <div className="mt-4 p-3 rounded-[9px] bg-[#f7faff] border border-[#dce5f0] text-[12px] text-[#42556f] leading-relaxed">
                    {isEmailProviderDisabled
                      ? 'Firebase Console returned Email/Password provider disabled (auth/operation-not-allowed). Enable Email/Password in Firebase Console → Authentication → Sign-in method, or use Continue with Google below.'
                      : 'Sign in with your verified credentials or Continue with Google below. Workspace routing is verified automatically after authentication.'}
                  </div>
                ) : null}

                <form onSubmit={handleEmailSubmit} className="mt-4 space-y-4">
                  <div>
                    <label htmlFor="login-email" className="block swas-label mb-1.5">
                      Email Address
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  {mode === 'login' ? (
                    <div>
                      <label htmlFor="login-password" className="block swas-label mb-1.5">
                        Password
                      </label>
                      <div className="relative">
                        <input
                          id="login-password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter your password"
                          className="w-full px-3.5 py-2.5 pr-11 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute inset-y-0 right-0 min-w-[44px] px-3 flex items-center justify-center text-[#5b6d85] hover:text-[#172b46] cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {mode === 'login' ? (
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <label className="inline-flex items-center gap-2 min-h-[36px] text-[#42556f] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="rounded border-[#d7e2ef] text-[#1265c8] focus:ring-[#1265c8]"
                        />
                        <span>Remember me</span>
                      </label>
                      <a
                        href="/forgot-password"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                            return;
                          }
                          e.preventDefault();
                          clearAuthError();
                          setResetSent(null);
                          setMode('forgot-password');
                        }}
                        className="inline-flex items-center min-h-[36px] text-[#1265c8] hover:underline font-medium"
                      >
                        Forgot Password?
                      </a>
                    </div>
                  ) : (
                    <div className="flex justify-end text-[13px]">
                      <a
                        href="/login"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                            return;
                          }
                          e.preventDefault();
                          clearAuthError();
                          setResetSent(null);
                          setMode('login');
                        }}
                        className="inline-flex items-center min-h-[36px] text-[#1265c8] hover:underline font-medium"
                      >
                        Back to Sign In
                      </a>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] py-2.5 px-4 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span>
                      {busy
                        ? 'Verifying...'
                        : mode === 'login'
                        ? 'Sign In'
                        : 'Send Password Reset Link'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>

                {mode === 'login' ? (
                  <>
                    <div className="my-5 flex items-center gap-3">
                      <div className="h-px flex-1 bg-[#e1e8f2]" />
                      <span className="text-[12px] text-[#75869d] font-medium">or</span>
                      <div className="h-px flex-1 bg-[#e1e8f2]" />
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleGoogleSignIn()}
                      disabled={busy}
                      className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-[#f9fbfe] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer transition-colors"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.28 14.29A7.18 7.18 0 0 1 4.91 12c0-.79.14-1.56.37-2.29V6.61H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4-3.1Z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1C6.23 6.88 8.88 4.77 12 4.77Z"
                        />
                      </svg>
                      <span>Continue with Google</span>
                    </button>
                  </>
                ) : null}

                <div className="mt-6 pt-4 border-t border-[#e1e8f2] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px] text-[#5b6d85]">
                  <span>New to SWAS TASKS?</span>
                  <a
                    href={buildRegisterWithNextUrl(
                      undefined,
                      extractNextPathFromSearch() || sanitizeNextPath(fallbackNextPath)
                    )}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                        return;
                      }
                      e.preventDefault();
                      navigate(
                        buildRegisterWithNextUrl(
                          undefined,
                          extractNextPathFromSearch() || sanitizeNextPath(fallbackNextPath)
                        )
                      );
                    }}
                    className="inline-flex items-center min-h-[36px] text-[#1265c8] hover:underline font-semibold text-left sm:text-right"
                  >
                    Create Client or Worker Account &rarr;
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <PublicFooter onNavigate={navigate} />

      <WhatsAppSupportWidget
        variant="floating"
        category="Sign In & Account Access"
        fallbackPath="/contact"
        onNavigate={navigate}
      />
    </div>
  );
}
