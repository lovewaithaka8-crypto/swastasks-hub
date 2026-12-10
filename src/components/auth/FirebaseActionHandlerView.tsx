import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  MailCheck,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
  reload,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
} from 'firebase/auth';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import { auth } from '../../lib/firebase';
import { apiFetch } from '../../services/firestoreService';
import { PublicFooter } from '../public/PublicFooter';
import { PublicHeader } from '../public/PublicHeader';

interface FirebaseActionHandlerViewProps {
  onNavigate?: (path: string) => void;
}

type SupportedActionMode =
  | 'verifyEmail'
  | 'resetPassword'
  | 'verifyAndChangeEmail'
  | 'recoverEmail';

const ALLOWED_CONTINUE_ORIGINS = new Set([
  'https://swastasks-hub.vercel.app',
  'https://swas-tasks-org.vercel.app',
]);

function resolveSafeContinueTarget(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.origin === window.location.origin ||
      ALLOWED_CONTINUE_ORIGINS.has(parsed.origin)
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
    }
  } catch {
    return null;
  }
  return null;
}

function formatFirebaseActionError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('auth/expired-action-code')) {
    return 'This security link has expired. Please request a fresh link from Sign In or your account security settings.';
  }
  if (raw.includes('auth/invalid-action-code')) {
    return 'This security link is invalid or has already been used.';
  }
  if (raw.includes('auth/user-disabled')) {
    return `This account has been suspended. Contact ${OFFICIAL_PLATFORM_EMAIL} for assistance.`;
  }
  if (raw.includes('auth/user-not-found')) {
    return 'No matching SWAS TASKS account was found for this security link.';
  }
  if (raw.includes('auth/weak-password')) {
    return 'Choose a stronger password with at least 8 characters, uppercase, lowercase, and a number.';
  }
  if (raw.includes('auth/too-many-requests')) {
    return 'Too many attempts detected. Please wait a few minutes and try again.';
  }
  return raw || 'Unable to verify this security link.';
}

export function FirebaseActionHandlerView({ onNavigate }: FirebaseActionHandlerViewProps) {
  const { firebaseUser, resolvedRedirect, refreshProfile } = useAuth();

  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const mode = (params.get('mode') || '').trim() as SupportedActionMode | '';
  const oobCode = (params.get('oobCode') || '').trim();
  const safeContinuePath = useMemo(
    () => resolveSafeContinueTarget(params.get('continueUrl')),
    [params]
  );

  const [phase, setPhase] = useState<'loading' | 'ready' | 'success' | 'error'>('loading');
  const [statusTitle, setStatusTitle] = useState('Verifying Security Link');
  const [statusMessage, setStatusMessage] = useState(
    'Validating your SWAS TASKS security request...'
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [targetEmail, setTargetEmail] = useState<string | null>(null);
  const [previousEmail, setPreviousEmail] = useState<string | null>(null);

  // Password reset state
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submittingReset, setSubmittingReset] = useState(false);

  // Email recovery protective reset state
  const [sendingRecoveryReset, setSendingRecoveryReset] = useState(false);
  const [recoveryResetNote, setRecoveryResetNote] = useState<string | null>(null);

  const navigate = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
    } else {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  useEffect(() => {
    let active = true;

    const processAction = async () => {
      if (
        !oobCode ||
        !mode ||
        (mode !== 'verifyEmail' &&
          mode !== 'resetPassword' &&
          mode !== 'verifyAndChangeEmail' &&
          mode !== 'recoverEmail')
      ) {
        if (!active) return;
        setPhase('error');
        setStatusTitle('Invalid Security Request');
        setErrorMessage(
          'This URL is missing required security verification parameters. Return to Sign In or request a new link.'
        );
        return;
      }

      setPhase('loading');
      setErrorMessage(null);

      try {
        if (mode === 'verifyEmail') {
          await applyActionCode(auth, oobCode);
          if (auth.currentUser) {
            try {
              await reload(auth.currentUser);
              await auth.currentUser.getIdToken(true);
              await refreshProfile();
            } catch {
              // Ignore secondary refresh failures after email code already applied
            }
          }
          if (!active) return;
          setPhase('success');
          setStatusTitle('Email Address Verified');
          setStatusMessage(
            'Your SWAS TASKS email address has been verified. You can now access your workspace.'
          );
          return;
        }

        if (mode === 'resetPassword') {
          const emailForReset = await verifyPasswordResetCode(auth, oobCode);
          if (!active) return;
          setTargetEmail(emailForReset || null);
          setPhase('ready');
          setStatusTitle('Create a New Password');
          setStatusMessage(
            `Set a strong new password for ${emailForReset || 'your SWAS TASKS account'}.`
          );
          return;
        }

        if (mode === 'verifyAndChangeEmail') {
          const info = await checkActionCode(auth, oobCode);
          await applyActionCode(auth, oobCode);
          if (auth.currentUser) {
            try {
              await reload(auth.currentUser);
              await auth.currentUser.getIdToken(true);
              await refreshProfile();
            } catch {
              // Account token may need fresh sign-in after email change
            }
          }
          if (!active) return;
          setTargetEmail(info.data.email || null);
          setPreviousEmail(info.data.previousEmail || null);
          setPhase('success');
          setStatusTitle('Email Address Updated');
          setStatusMessage(
            info.data.email
              ? `Your sign-in email address has been updated to ${info.data.email}.`
              : 'Your sign-in email address has been verified and updated.'
          );
          return;
        }

        if (mode === 'recoverEmail') {
          const info = await checkActionCode(auth, oobCode);
          const restored = info.data.email || null;
          await applyActionCode(auth, oobCode);
          if (auth.currentUser) {
            try {
              await reload(auth.currentUser);
              await auth.currentUser.getIdToken(true);
              await refreshProfile();
            } catch {
              // User may sign back in using restored email
            }
          }
          if (!active) return;
          setTargetEmail(restored);
          setPreviousEmail(info.data.previousEmail || null);
          setPhase('success');
          setStatusTitle('Account Email Restored');
          setStatusMessage(
            restored
              ? `Your previous email address (${restored}) has been restored on your SWAS TASKS account.`
              : 'Your previous account email address has been restored.'
          );
        }
      } catch (err) {
        if (!active) return;
        setPhase('error');
        setStatusTitle('Verification Link Unsuccessful');
        setErrorMessage(formatFirebaseActionError(err));
      }
    };

    void processAction();
    return () => {
      active = false;
    };
  }, [mode, oobCode, refreshProfile]);

  const passwordChecks = useMemo(
    () => ({
      length: newPassword.length >= 8,
      upper: /[A-Z]/.test(newPassword),
      lower: /[a-z]/.test(newPassword),
      digit: /[0-9]/.test(newPassword),
      match: newPassword.length > 0 && newPassword === confirmPassword,
    }),
    [newPassword, confirmPassword]
  );

  const canSubmitPasswordReset =
    passwordChecks.length &&
    passwordChecks.upper &&
    passwordChecks.lower &&
    passwordChecks.digit &&
    passwordChecks.match;

  const handleConfirmPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitPasswordReset || !oobCode) return;
    setSubmittingReset(true);
    setErrorMessage(null);
    try {
      await confirmPasswordReset(auth, oobCode, newPassword);
      if (auth.currentUser) {
        try {
          await apiFetch('/api/v1/public/security-event', {
            method: 'POST',
            body: JSON.stringify({ eventType: 'password_changed' }),
          });
        } catch {
          // Best-effort notification when already signed in
        }
      }
      setPhase('success');
      setStatusTitle('Password Updated Successfully');
      setStatusMessage(
        'Your SWAS TASKS password has been reset. Use your new password to sign in.'
      );
    } catch (err) {
      setErrorMessage(formatFirebaseActionError(err));
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleSendProtectiveReset = async () => {
    if (!targetEmail) return;
    setSendingRecoveryReset(true);
    setRecoveryResetNote(null);
    try {
      await sendPasswordResetEmail(auth, targetEmail, {
        url: `${window.location.origin}/auth/action`,
        handleCodeInApp: false,
      });
      setRecoveryResetNote(
        `A password reset email has been dispatched to ${targetEmail} so you can lock down your account.`
      );
    } catch (err) {
      setRecoveryResetNote(formatFirebaseActionError(err));
    } finally {
      setSendingRecoveryReset(false);
    }
  };

  const primaryNextPath =
    safeContinuePath ||
    (firebaseUser && resolvedRedirect ? resolvedRedirect : '/login');

  const primaryNextLabel =
    primaryNextPath === '/login'
      ? 'Continue to Sign In'
      : 'Continue to Workspace';

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-[#172b46] flex flex-col">
      <PublicHeader
        currentRoute="auth"
        isAuthenticated={Boolean(firebaseUser)}
        onNavigate={navigate}
      />

      <main id="main-content" className="flex-1 py-8 sm:py-14 px-4 sm:px-5">
        <div className="max-w-lg mx-auto">
          <div className="swas-card rounded-[14px] overflow-hidden">
            {/* Branded Dark Header Strip matching SWAS TASKS Corporate Email Identity */}
            <div className="bg-[#050A12] px-7 py-5 text-white border-b border-[#162338]">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#00D98B]">
                    SWAS TASKS · Security &amp; Verification
                  </p>
                  <h1 className="text-[20px] font-bold tracking-tight text-white mt-1">
                    {statusTitle}
                  </h1>
                </div>
                <div className="w-10 h-10 rounded-[10px] bg-[#0D1726] border border-[#1E2F49] flex items-center justify-center shrink-0">
                  {mode === 'resetPassword' ? (
                    <KeyRound className="w-5 h-5 text-[#00D98B]" />
                  ) : mode === 'recoverEmail' ? (
                    <ShieldAlert className="w-5 h-5 text-[#38BDF8]" />
                  ) : (
                    <ShieldCheck className="w-5 h-5 text-[#00D98B]" />
                  )}
                </div>
              </div>
              <p className="text-[12px] text-[#98A6BD] mt-1">
                Work Smart. Earn with Confidence.
              </p>
            </div>

            <div className="p-7 space-y-5">
              {phase === 'loading' && (
                <div className="py-8 text-center space-y-3">
                  <div className="w-9 h-9 border-2 border-[#1265c8] border-t-transparent rounded-full animate-spin mx-auto" />
                  <p className="text-[14px] font-medium text-[#172b46]">
                    {statusMessage}
                  </p>
                  <p className="text-[12px] text-[#5b6d85]">
                    Checking cryptographic action code with Firebase Authentication...
                  </p>
                </div>
              )}

              {phase === 'ready' && mode === 'resetPassword' && (
                <form onSubmit={handleConfirmPasswordReset} className="space-y-4">
                  <p className="text-[14px] text-[#43556d] leading-relaxed">
                    {statusMessage}
                  </p>

                  {errorMessage && (
                    <div
                      role="alert"
                      className="rounded-[10px] border border-[#d64545]/25 bg-[#d64545]/5 p-3.5 text-[13px] text-[#a72c2c] flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  <div>
                    <label className="block text-[12px] font-medium text-[#43556d] mb-1">
                      New Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#6d7e95] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Create a strong new password"
                        className="swas-input w-full pl-9 pr-11 py-2.5 rounded-[10px] text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        className="absolute inset-y-0 right-0 min-w-[44px] flex items-center justify-center text-[#6d7e95] hover:text-[#172b46] cursor-pointer"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[12px] font-medium text-[#43556d] mb-1">
                      Confirm New Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#6d7e95] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter your new password"
                        className="swas-input w-full pl-9 pr-3 py-2.5 rounded-[10px] text-sm"
                      />
                    </div>
                  </div>

                  <div className="rounded-[10px] bg-[#f8fafd] border border-[#e3eaf2] p-3.5 space-y-1.5 text-[12px]">
                    <p className="font-semibold text-[#172b46]">Password Requirements</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[#5b6d85]">
                      <span className={passwordChecks.length ? 'text-[#0c7f57] font-medium' : ''}>
                        {passwordChecks.length ? '✓' : '○'} Minimum 8 characters
                      </span>
                      <span className={passwordChecks.upper ? 'text-[#0c7f57] font-medium' : ''}>
                        {passwordChecks.upper ? '✓' : '○'} One uppercase letter
                      </span>
                      <span className={passwordChecks.lower ? 'text-[#0c7f57] font-medium' : ''}>
                        {passwordChecks.lower ? '✓' : '○'} One lowercase letter
                      </span>
                      <span className={passwordChecks.digit ? 'text-[#0c7f57] font-medium' : ''}>
                        {passwordChecks.digit ? '✓' : '○'} One number
                      </span>
                      <span className={passwordChecks.match ? 'text-[#0c7f57] font-medium sm:col-span-2' : 'sm:col-span-2'}>
                        {passwordChecks.match ? '✓' : '○'} Passwords match
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submittingReset || !canSubmitPasswordReset}
                    className="w-full min-h-[44px] py-2.5 px-4 rounded-[10px] bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[14px] font-medium transition-colors flex items-center justify-center gap-2 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {submittingReset ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>Updating Password...</span>
                      </>
                    ) : (
                      <>
                        <span>Save New Password</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              )}

              {phase === 'success' && (
                <div className="space-y-4">
                  <div className="rounded-[10px] border border-[#15966b]/25 bg-[#15966b]/8 p-4 text-[13px] text-[#0c6949] flex items-start gap-3">
                    {mode === 'verifyEmail' ? (
                      <MailCheck className="w-5 h-5 shrink-0 mt-0.5 text-[#15966b]" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#15966b]" />
                    )}
                    <div className="space-y-1">
                      <p className="font-semibold text-[#0b563c]">{statusTitle}</p>
                      <p>{statusMessage}</p>
                      {(previousEmail || targetEmail) && (
                        <p className="text-[12px] text-[#175e46] pt-1 font-mono">
                          {previousEmail ? `${previousEmail} → ` : ''}
                          {targetEmail || ''}
                        </p>
                      )}
                    </div>
                  </div>

                  {mode === 'recoverEmail' && targetEmail && (
                    <div className="rounded-[10px] border border-[#1265c8]/20 bg-[#1265c8]/5 p-4 space-y-2.5 text-[13px] text-[#172b46]">
                      <p className="font-semibold">Recommended Security Step</p>
                      <p className="text-[#43556d] leading-relaxed">
                        If you did not authorize the previous email change, immediately send a password reset link to <strong className="font-mono">{targetEmail}</strong> to revoke unauthorized access.
                      </p>
                      <button
                        type="button"
                        onClick={handleSendProtectiveReset}
                        disabled={sendingRecoveryReset}
                        className="px-3.5 py-2 rounded-[9px] bg-[#102B50] hover:bg-[#183c6e] text-white text-[12px] font-medium transition-colors whitespace-nowrap disabled:opacity-60"
                      >
                        {sendingRecoveryReset
                          ? 'Sending Password Reset...'
                          : 'Send Protective Password Reset Email'}
                      </button>
                      {recoveryResetNote && (
                        <p className="text-[12px] text-[#0c6949] font-medium pt-1">
                          {recoveryResetNote}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => navigate(primaryNextPath)}
                      className="flex-1 py-2.5 px-4 rounded-[10px] bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[14px] font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <span>{primaryNextLabel}</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('/')}
                      className="px-4 py-2.5 rounded-[10px] border border-[#d6e0ec] bg-white hover:bg-[#f6f9fd] text-[13px] font-medium text-[#43556d] whitespace-nowrap"
                    >
                      SWAS Home
                    </button>
                  </div>
                </div>
              )}

              {phase === 'error' && (
                <div className="space-y-4">
                  <div
                    role="alert"
                    className="rounded-[10px] border border-[#d64545]/25 bg-[#d64545]/5 p-4 text-[13px] text-[#a72c2c] flex items-start gap-3"
                  >
                    <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-[#d64545]" />
                    <div className="space-y-1">
                      <p className="font-semibold">Action Could Not Be Completed</p>
                      <p>{errorMessage}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => navigate('/login')}
                      className="flex-1 min-h-[44px] py-2.5 px-4 rounded-[10px] bg-[#1265c8] hover:bg-[#0d52a7] text-white text-[14px] font-medium transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                    >
                      <span>Go to Sign In</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('/forgot-password')}
                      className="min-h-[44px] px-4 py-2.5 rounded-[10px] border border-[#d6e0ec] bg-white hover:bg-[#f6f9fd] text-[13px] font-medium text-[#43556d] whitespace-nowrap cursor-pointer"
                    >
                      Request New Reset
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-[#e8eef5] flex items-center justify-between gap-2 text-[11px] text-[#6d7e95]">
                <span>Official Sender: {OFFICIAL_PLATFORM_EMAIL}</span>
                <span>SWAS TASKS Security</span>
              </div>
            </div>
          </div>
        </div>
      </main>

      <PublicFooter onNavigate={navigate} />
    </div>
  );
}
