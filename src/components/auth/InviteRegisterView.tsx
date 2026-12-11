import React, { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Lock,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import {
  auth,
  createBasicGoogleAuthProvider,
  formatGoogleAuthError,
  sendVerificationEmailSafely,
} from '../../lib/firebase';
import type { EightDepartmentId, InvitationType, MessagingStatus } from '../../types/admin';

interface ValidatedInvitation {
  valid: boolean;
  invitationId: string;
  invitationType?: InvitationType;
  department: EightDepartmentId;
  departmentLabel: string;
  departmentRole: string;
  inviterName?: string;
  emailRestricted?: boolean;
  requiresPhone?: boolean;
  singleUse?: boolean;
  status?: string;
  expiresAt: string;
  messaging: MessagingStatus;
}

interface InviteRegisterViewProps {
  token: string;
  currentAdminEmail?: string | null;
  onExitToLogin: () => void;
  onClientActivated?: (redirectTo: string) => void;
}

const INVITATION_TYPE_LABELS: Record<InvitationType, string> = {
  staff_account: 'Staff Account',
  department_member: 'Department Member',
  department_admin: 'Department Admin',
  client_account: 'Client Account Invitation',
  worker_account: 'Worker Account Invitation',
};

import { canonicalizePlatformUrl } from '../../lib/universalLinks';

async function sendInviteVerificationEmail(
  user: NonNullable<typeof auth.currentUser>,
  bypassCooldown = false
) {
  await sendVerificationEmailSafely(user, {
    continueUrl: canonicalizePlatformUrl(window.location.href, '/invitation/accept'),
    bypassCooldown,
  });
}

export function InviteRegisterView({
  token,
  currentAdminEmail,
  onExitToLogin,
  onClientActivated,
}: InviteRegisterViewProps) {
  const { refreshProfile, logout } = useAuth();

  const [validating, setValidating] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [invite, setInvite] = useState<ValidatedInvitation | null>(null);

  // Registration Form State
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [accountTier, setAccountTier] = useState<'individual' | 'business' | 'enterprise'>(
    'individual'
  );
  const [referralCode, setReferralCode] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('ref');
      if (fromUrl && fromUrl.trim()) {
        return fromUrl.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      }
      return window.sessionStorage.getItem('swas_pending_referral_code') || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Step 2 & 3 Verification State
  const [step, setStep] = useState<'form' | 'verify' | 'submitted'>('form');
  const [emailVerified, setEmailVerified] = useState(false);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const [smsCode, setSmsCode] = useState('');
  const [smsSent, setSmsSent] = useState(false);
  const [smsVerified, setSmsVerified] = useState(false);
  const [smsNotice, setSmsNotice] = useState<string | null>(null);
  const [existingAccountMode, setExistingAccountMode] = useState(false);
  const [registeredDeptLabel, setRegisteredDeptLabel] = useState('');
  const [registeredRole, setRegisteredRole] = useState('');
  const [statusCheckMsg, setStatusCheckMsg] = useState<string | null>(null);

  const isLegacyToken = token.includes('.');
  const isClientInvite = invite?.invitationType === 'client_account';
  const isWorkerInvite = invite?.invitationType === 'worker_account';
  const isMarketplaceInvite = isClientInvite || isWorkerInvite;

  useEffect(() => {
    let active = true;
    async function checkInvite() {
      setValidating(true);
      setValidationError(null);
      try {
        const paramName = isLegacyToken ? 'token' : 'code';
        const res = await fetch(
          `/api/v1/invitations/validate?${paramName}=${encodeURIComponent(token)}`
        );
        const data = (await res.json()) as ValidatedInvitation & { error?: string };
        if (!active) return;
        if (!res.ok || !data.valid) {
          setValidationError(data.error || 'Invitation link is invalid, expired, or revoked.');
          setInvite(null);
        } else {
          setInvite(data);
        }
      } catch (err) {
        if (!active) return;
        setValidationError(
          err instanceof Error ? err.message : 'Unable to validate invitation link.'
        );
      } finally {
        if (active) setValidating(false);
      }
    }
    void checkInvite();
    return () => {
      active = false;
    };
  }, [token, isLegacyToken]);

  // Resume verification step cleanly if the user already created Firebase Auth in Step 1 and reloaded after clicking email link
  useEffect(() => {
    const user = auth.currentUser;
    if (!invite || currentAdminEmail || !user || step !== 'form') return;
    let active = true;
    async function resumeSession() {
      if (!user) return;
      await user.reload().catch(() => undefined);
      if (!active) return;
      if (user.email) setEmail((prev) => prev || user.email || '');
      if (user.displayName) setFullName((prev) => prev || user.displayName || '');
      setEmailVerified(Boolean(user.emailVerified));
      setEmailNotice(
        user.emailVerified
          ? 'Email address verified successfully. Complete registration below.'
          : `Verification link sent to ${user.email || 'your email'}. Open the link in your inbox, then click "Check Verification Status".`
      );
      setStep('verify');
    }
    void resumeSession();
    return () => {
      active = false;
    };
  }, [invite, currentAdminEmail, step]);

  const passwordChecks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    match: password.length > 0 && password === confirmPassword,
  };

  const normalizedEmail = email.trim().toLowerCase();

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite) return;
    setFormError(null);

    if (!fullName.trim()) {
      setFormError('Full name is required.');
      return;
    }
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    if (invite.requiresPhone && phone.trim().length < 6) {
      setFormError('A valid phone number is required for this invitation.');
      return;
    }
    if (!existingAccountMode) {
      if (
        !passwordChecks.length ||
        !passwordChecks.upper ||
        !passwordChecks.lower ||
        !passwordChecks.number
      ) {
        setFormError(
          'Password must be at least 8 characters and include uppercase, lowercase, and a number.'
        );
        return;
      }
      if (!passwordChecks.match) {
        setFormError('Password and confirmation password do not match.');
        return;
      }
    } else if (!password) {
      setFormError('Enter your existing account password to continue verification.');
      return;
    }

    setSubmitting(true);
    try {
      if (
        auth.currentUser &&
        auth.currentUser.email?.toLowerCase() !== normalizedEmail
      ) {
        await signOut(auth);
      }

      let user = auth.currentUser;
      if (existingAccountMode) {
        const cred = await signInWithEmailAndPassword(auth, normalizedEmail, password);
        user = cred.user;
      } else {
        const cred = await createUserWithEmailAndPassword(auth, normalizedEmail, password);
        user = cred.user;
        await updateProfile(user, { displayName: fullName.trim() });
      }

      await user.reload();
      if (user.emailVerified) {
        setEmailVerified(true);
        setEmailNotice('Email address is already verified.');
      } else {
        await sendInviteVerificationEmail(user);
        setEmailVerified(false);
        setEmailNotice(
          `Verification link sent to ${normalizedEmail}. Open your inbox and click the link, then click "Check Verification Status".`
        );
      }
      setStep('verify');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('auth/email-already-in-use')) {
        setExistingAccountMode(true);
        setFormError(
          `An account already exists for ${normalizedEmail}. Enter that account's password below to verify ownership and link this invitation.`
        );
      } else if (msg.includes('auth/operation-not-allowed')) {
        setFormError(
          'Email/Password sign-in is disabled in Firebase Console (Authentication → Sign-in method). Ask the Super Administrator to enable Email/Password authentication.'
        );
      } else {
      setFormError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleInviteAuth = async () => {
    if (!invite) return;
    setFormError(null);
    if (invite.requiresPhone && phone.trim().length < 6) {
      setFormError('Enter your phone number above first (required for this invitation).');
      return;
    }

    setSubmitting(true);
    try {
      const provider = createBasicGoogleAuthProvider(normalizedEmail || undefined);
      const cred = await signInWithPopup(auth, provider);
      const gUser = cred.user;
      await gUser.reload().catch(() => undefined);

      const gEmail = (gUser.email || '').trim().toLowerCase();
      if (!gEmail) {
        await signOut(auth).catch(() => undefined);
        throw new Error('Your Google account did not return an email address.');
      }

      if (invite.emailRestricted && normalizedEmail && gEmail !== normalizedEmail) {
        await signOut(auth).catch(() => undefined);
        throw new Error(
          `Private invitation email mismatch: signed in as ${gEmail}, expected ${normalizedEmail}.`
        );
      }

      setEmail(gEmail);
      if (!fullName.trim() && gUser.displayName) {
        setFullName(gUser.displayName);
      }
      setEmailVerified(Boolean(gUser.emailVerified));
      setEmailNotice(
        gUser.emailVerified
          ? `Email verified automatically via Google Sign-In (${gEmail}).`
          : `Google sign-in completed for ${gEmail}. Verify email to finish.`
      );
      setStep('verify');
    } catch (err) {
      setFormError(formatGoogleAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckEmailVerification = async () => {
    setFormError(null);
    setSubmitting(true);
    try {
      const user = auth.currentUser;
      if (!user) {
        throw new Error('No active registration session found. Please sign in again.');
      }
      await user.reload();
      await user.getIdToken(true).catch(() => undefined);
      if (user.emailVerified) {
        setEmailVerified(true);
        setEmailNotice('Email address verified successfully.');
      } else {
        setEmailVerified(false);
        setEmailNotice(
          'Email verification is still pending. Please click the verification link in your inbox and try again.'
        );
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to check verification status.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerificationEmail = async () => {
    if (submitting) return;
    setFormError(null);
    setSubmitting(true);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error('Session missing.');
      await sendInviteVerificationEmail(user, false);
      setEmailNotice(`Verification email re-sent to ${normalizedEmail}.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to send verification email.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendSmsOtp = async () => {
    setFormError(null);
    setSmsNotice(null);
    setSubmitting(true);
    try {
      const payload = isLegacyToken ? { token, phone } : { code: token, phone };
      const res = await fetch('/api/v1/invitations/send-sms-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { status?: string; detail?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Failed to send SMS OTP.');
      }
      setSmsSent(true);
      setSmsNotice(`Verification code sent to ${phone}.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'SMS verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySmsOtp = async () => {
    setFormError(null);
    setSubmitting(true);
    try {
      const payload = isLegacyToken
        ? { token, otp: smsCode.trim() }
        : { code: token, otp: smsCode.trim() };
      const res = await fetch('/api/v1/invitations/verify-sms-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { verified?: boolean; error?: string };
      if (!res.ok || !data.verified) {
        throw new Error(data.error || 'Invalid SMS verification code.');
      }
      setSmsVerified(true);
      setSmsNotice('Phone number verified.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Code verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const smsRequired = Boolean(
    invite?.messaging.smsConfigured && (invite.requiresPhone || phone.trim().length > 0)
  );

  const handleCompleteRegistration = async () => {
    if (!invite) return;
    setFormError(null);
    setSubmitting(true);
    try {
      const user = auth.currentUser;
      if (!user) throw new Error('Authenticated registration session missing.');
      await user.reload();
      if (!user.emailVerified) {
        setEmailVerified(false);
        throw new Error('Please verify your email address before submitting registration.');
      }
      if (smsRequired && !smsVerified) {
        throw new Error('Please complete SMS phone verification before submitting registration.');
      }

      const idToken = await user.getIdToken(true);
      const cleanReferral = referralCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      const bodyPayload = {
        ...(isLegacyToken ? { token } : { code: token }),
        fullName: fullName.trim() || user.displayName || 'SWAS User',
        phone: phone.trim(),
        ...(isClientInvite
          ? {
              companyName: companyName.trim(),
              accountTier,
              ...(cleanReferral ? { referralCode: cleanReferral } : {}),
            }
          : {}),
      };

      const res = await fetch('/api/v1/invitations/accept', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(bodyPayload),
      });
      const data = (await res.json()) as {
        registered?: boolean;
        pendingVerification?: boolean;
        redirectTo?: string;
        departmentLabel?: string;
        departmentRole?: string;
        error?: string;
      };
      if (!res.ok || !data.registered) {
        throw new Error(data.error || 'Failed to submit invitation registration.');
      }

      try {
        window.sessionStorage.removeItem('swas_pending_referral_code');
      } catch {
        // ignore
      }

      if (!data.pendingVerification && data.redirectTo) {
        await refreshProfile();
        if (onClientActivated) {
          onClientActivated(data.redirectTo);
        } else {
          window.history.replaceState({}, '', data.redirectTo);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
        return;
      }

      setRegisteredDeptLabel(data.departmentLabel || invite.departmentLabel);
      setRegisteredRole(data.departmentRole || invite.departmentRole);
      setStep('submitted');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Account registration failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckApprovalStatus = async () => {
    setStatusCheckMsg(null);
    setSubmitting(true);
    try {
      await refreshProfile();
      setStatusCheckMsg(
        'Your account is still awaiting Super Administrator verification. You will receive an email once approved.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const inviteTypeLabel =
    INVITATION_TYPE_LABELS[invite?.invitationType || 'staff_account'] || 'Staff Account';

  return (
    <div className="min-h-screen bg-[#F3F6FA] flex flex-col lg:flex-row items-stretch">
      {/* Left Architectural Panel */}
      <div className="relative lg:w-5/12 bg-[#102B50] text-white flex flex-col justify-between p-8 lg:p-12 overflow-hidden">
        <img
          src="/src/assets/images/swas_login_backdrop_1795473645357.jpg"
          alt="SWAS TASKS infrastructure backdrop"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-30 pointer-events-none"
        />
        <div className="relative z-10 flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-white p-1.5 shrink-0 flex items-center justify-center">
            <img
              src="/src/assets/images/swas_control_emblem_1795473644381.jpg"
              alt="SWAS TASKS Control Emblem"
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
          </div>
          <div>
            <p className="typo-card-heading tracking-tight text-white">SWAS TASKS</p>
            <p className="typo-meta text-blue-200">
              {isClientInvite
                ? 'Client Account Onboarding'
                : isWorkerInvite
                ? 'Worker Account Onboarding'
                : 'Department Staff Onboarding'}
            </p>
          </div>
        </div>

        <div className="relative z-10 my-10 lg:my-0 max-w-md">
          <p className="typo-meta font-medium tracking-wide text-blue-200 mb-3">
            Invitation-Only Registration
          </p>
          <h1 className="typo-dashboard-heading text-white">
            {isClientInvite
              ? 'Activate Your SWAS TASKS Client Workspace'
              : isWorkerInvite
              ? 'Activate Your SWAS TASKS Worker Workspace'
              : 'Join Your Assigned SWAS TASKS Department'}
          </h1>
          <p className="mt-4 typo-body text-slate-200">
            {isClientInvite
              ? 'Complete client onboarding using this secure invitation link. Once your email is verified, your Client Dashboard and KES wallet are activated immediately.'
              : isWorkerInvite
              ? 'Complete worker onboarding using this secure invitation link. Once your email is verified, your Worker Dashboard and KES wallet are activated immediately.'
              : 'Complete registration using this secure invitation link. Once submitted, the Super Administrator verifies your account before workplace access is activated.'}
          </p>

          {invite ? (
            <div className="mt-6 bg-white/10 border border-white/15 rounded-lg p-4 space-y-2 typo-meta">
              <div className="flex justify-between gap-3">
                <span className="text-blue-200">Invitation Type</span>
                <span className="font-semibold text-white">{inviteTypeLabel}</span>
              </div>
              {!isMarketplaceInvite ? (
                <div className="flex justify-between gap-3">
                  <span className="text-blue-200">Assigned Department</span>
                  <span className="font-semibold text-white">{invite.departmentLabel}</span>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <span className="text-blue-200">Assigned Role</span>
                <span className="font-semibold text-white">{invite.departmentRole}</span>
              </div>
              {invite.inviterName ? (
                <div className="flex justify-between gap-3">
                  <span className="text-blue-200">Invited By</span>
                  <span className="font-medium text-white">{invite.inviterName}</span>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <span className="text-blue-200">Link Policy</span>
                <span className="text-white">
                  {invite.singleUse !== false ? 'Single-use secure link' : 'Reusable until expiry'}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-blue-200">Link Expires</span>
                <span className="tabular-nums text-white">
                  {new Date(invite.expiresAt).toLocaleString()}
                </span>
              </div>
            </div>
          ) : null}
        </div>

        <div className="relative z-10 border-t border-white/15 pt-5 typo-meta text-blue-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0 text-blue-300" />
          <span>
            {isClientInvite
              ? 'Email verification enforced for client activation.'
              : isWorkerInvite
              ? 'Email verification enforced for worker activation.'
              : 'Two-step Super Admin verification enforced.'}{' '}
            Official notices: <span className="font-mono text-white">{OFFICIAL_PLATFORM_EMAIL}</span>
          </span>
        </div>
      </div>

      {/* Right Onboarding Form Panel */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-14">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg p-7 sm:p-8">
          {currentAdminEmail ? (
            <div className="mb-5 p-4 rounded-md bg-amber-50 border border-amber-200 space-y-2.5">
              <p className="text-xs font-semibold text-amber-900">
                Currently signed in as {currentAdminEmail}
              </p>
              <p className="text-xs text-amber-800">
                To register an invited account using this link, sign out of your current session
                first or return to your workspace.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#102B50] hover:bg-[#172B46] rounded-md"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out to Register
                </button>
                <button
                  type="button"
                  onClick={onExitToLogin}
                  className="px-3 py-1.5 text-xs font-medium text-[#172B46] bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Return to Workspace
                </button>
              </div>
            </div>
          ) : null}

          {validating ? (
            <div className="py-12 text-center space-y-3">
              <div className="w-7 h-7 border-2 border-[#1265C8] border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-sm text-[#75869D]">Validating secure invitation link...</p>
            </div>
          ) : validationError || !invite ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-[#D34552]">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <h2 className="typo-section-heading text-[#172B46]">
                  Invitation Link Invalid or Expired
                </h2>
              </div>
              <p className="typo-body text-[#75869D]">
                {validationError || 'This invitation link cannot be used.'}
              </p>
              <button
                type="button"
                onClick={onExitToLogin}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 typo-button text-white bg-[#102B50] hover:bg-[#172B46] rounded-md transition-colors"
              >
                Return to Administrator Sign In
              </button>
            </div>
          ) : step === 'submitted' ? (
            <div className="space-y-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-amber-100 text-[#B7791F] flex items-center justify-center shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="typo-section-heading text-[#172B46]">
                    Registration Submitted — Pending Verification
                  </h2>
                  <p className="typo-meta text-[#75869D]">
                    Your staff account has been created and locked pending approval.
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-md bg-[#F3F6FA] border border-slate-200 space-y-2 typo-meta">
                <div className="flex justify-between gap-3">
                  <span className="text-[#75869D]">Registered Account</span>
                  <span className="font-semibold text-[#172B46]">{normalizedEmail}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#75869D]">Assigned Department</span>
                  <span className="font-semibold text-[#172B46]">{registeredDeptLabel}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#75869D]">Department Role</span>
                  <span className="font-semibold text-[#172B46]">{registeredRole}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#75869D]">Verification Status</span>
                  <span className="font-semibold text-[#B7791F]">
                    Pending Super Admin Verification
                  </span>
                </div>
              </div>

              <div className="p-3.5 rounded-md bg-blue-50 border border-blue-200 text-xs text-[#172B46] space-y-1">
                <p className="font-semibold text-[#102B50]">Next Step: Super Admin Review</p>
                <p>
                  For security, newly registered staff accounts cannot access any department
                  workplace until a Super Administrator verifies and activates them. Once approved,
                  you will receive an activation email from{' '}
                  <span className="font-mono">{OFFICIAL_PLATFORM_EMAIL}</span>.
                </p>
              </div>

              {statusCheckMsg ? (
                <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-800">
                  {statusCheckMsg}
                </div>
              ) : null}

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleCheckApprovalStatus()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${submitting ? 'animate-spin' : ''}`} />
                  {submitting ? 'Checking Approval Status...' : 'Check Approval Status'}
                </button>
                <button
                  type="button"
                  onClick={onExitToLogin}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 typo-button text-[#172B46] bg-[#F3F6FA] hover:bg-slate-200 border border-slate-200 rounded-md transition-colors"
                >
                  Go to Administrator Sign In
                </button>
              </div>
            </div>
          ) : step === 'form' ? (
            <div>
              <div className="mb-5">
                <h2 className="typo-page-heading text-[#172B46]">
                  {isClientInvite
                    ? 'Complete Client Account Registration'
                    : isWorkerInvite
                    ? 'Complete Worker Account Registration'
                    : 'Complete Staff Account Registration'}
                </h2>
                <p className="mt-1 typo-meta text-[#75869D]">
                  {isClientInvite ? (
                    <>
                      Invited to activate a verified{' '}
                      <span className="font-semibold text-[#1265C8]">SWAS TASKS Client Account</span>.
                    </>
                  ) : isWorkerInvite ? (
                    <>
                      Invited to activate a verified{' '}
                      <span className="font-semibold text-[#1265C8]">SWAS TASKS Worker Account</span>.
                    </>
                  ) : (
                    <>
                      Invited to{' '}
                      <span className="font-semibold text-[#1265C8]">{invite.departmentLabel}</span>{' '}
                      as <span className="font-medium text-[#172B46]">{invite.departmentRole}</span>.
                    </>
                  )}
                </p>
              </div>

              {formError ? (
                <div className="mb-4 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-[#D34552] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              ) : null}

              <form onSubmit={handleRegisterSubmit} className="space-y-4">
                <div>
                  <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Enter your full legal name"
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={
                        invite.emailRestricted
                          ? 'Enter the exact email address that received this invite'
                          : 'name@company.com'
                      }
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-[#75869D]">
                    {invite.emailRestricted
                      ? 'This private invitation is restricted to the invited email address.'
                      : 'Open shareable invitation link — enter your official email address to register.'}
                  </p>
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                    Phone Number {invite.requiresPhone ? '(Required)' : '(Optional)'}
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      required={Boolean(invite.requiresPhone)}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+254712345678"
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                    />
                  </div>
                </div>

                {isClientInvite ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                        Company / Organization (Optional)
                      </label>
                      <input
                        type="text"
                        value={companyName}
                        onChange={(e) => setCompanyName(e.target.value)}
                        placeholder="Optional business name"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                        Account Tier
                      </label>
                      <select
                        value={accountTier}
                        onChange={(e) =>
                          setAccountTier(
                            e.target.value as 'individual' | 'business' | 'enterprise'
                          )
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                      >
                        <option value="individual">Individual</option>
                        <option value="business">Business</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                        Referring Client Code (Optional)
                      </label>
                      <input
                        type="text"
                        value={referralCode}
                        onChange={(e) =>
                          setReferralCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))
                        }
                        placeholder="e.g. SWAS-CXXXXXX"
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                      />
                    </div>
                  </div>
                ) : null}

                <div>
                  <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                    {existingAccountMode ? 'Existing Account Password' : 'Password'}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        existingAccountMode
                          ? 'Enter existing Firebase password'
                          : 'Minimum 8 characters with upper, lower & digit'
                      }
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                    />
                  </div>
                </div>

                {!existingAccountMode ? (
                  <>
                    <div>
                      <label className="block text-[13px] font-medium text-[#172B46] mb-1">
                        Confirm Password
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-[#75869D] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="password"
                          required
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Re-enter password"
                          className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-md text-[#172B46] focus:outline-none focus:border-[#1265C8]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px] bg-[#F3F6FA] p-3 rounded-md border border-slate-200">
                      <span
                        className={
                          passwordChecks.length ? 'text-[#15966B] font-medium' : 'text-[#75869D]'
                        }
                      >
                        8+ characters
                      </span>
                      <span
                        className={
                          passwordChecks.upper ? 'text-[#15966B] font-medium' : 'text-[#75869D]'
                        }
                      >
                        Uppercase letter
                      </span>
                      <span
                        className={
                          passwordChecks.lower ? 'text-[#15966B] font-medium' : 'text-[#75869D]'
                        }
                      >
                        Lowercase letter
                      </span>
                      <span
                        className={
                          passwordChecks.number ? 'text-[#15966B] font-medium' : 'text-[#75869D]'
                        }
                      >
                        Numeric digit
                      </span>
                      <span
                        className={
                          passwordChecks.match ? 'text-[#15966B] font-medium' : 'text-[#75869D]'
                        }
                      >
                        Passwords match
                      </span>
                    </div>
                  </>
                ) : null}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 typo-button text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md transition-colors disabled:opacity-60"
                >
                  <span>
                    {submitting
                      ? 'Creating Account & Sending Verification...'
                      : isClientInvite
                      ? 'Create Client Account & Verify Email'
                      : isWorkerInvite
                      ? 'Create Worker Account & Verify Email'
                      : 'Create Staff Account & Verify Email'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <div className="my-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] font-medium text-[#75869D]">or</span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleGoogleInviteAuth()}
                className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 typo-button text-[#172B46] bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors disabled:opacity-60 cursor-pointer"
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

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between typo-meta text-[#75869D]">
                <button
                  type="button"
                  onClick={onExitToLogin}
                  className="text-[#1265C8] font-medium hover:underline"
                >
                  Already registered? Sign in
                </button>
                <span className="font-mono text-[11px]">{invite.invitationId}</span>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h2 className="typo-page-heading text-[#172B46]">
                  {isClientInvite
                    ? 'Verify Email & Activate Client Account'
                    : isWorkerInvite
                    ? 'Verify Email & Activate Worker Account'
                    : 'Verify Email & Submit for Approval'}
                </h2>
                <p className="mt-1 typo-meta text-[#75869D]">
                  {isClientInvite
                    ? 'Verify your email address to activate your Client Dashboard and KES wallet immediately.'
                    : isWorkerInvite
                    ? 'Verify your email address to activate your Worker Dashboard and KES wallet immediately.'
                    : `Verify your email before submitting your ${invite.departmentLabel} registration to the Super Administrator.`}
                </p>
              </div>

              {formError ? (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-[#D34552] flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              ) : null}

              {/* Email Verification Card */}
              <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#172B46]">
                    1. Email Verification ({normalizedEmail})
                  </span>
                  {emailVerified ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15966B]">
                      <CheckCircle2 className="w-4 h-4" />
                      Verified
                    </span>
                  ) : (
                    <span className="text-xs font-semibold text-[#B7791F]">Pending</span>
                  )}
                </div>
                {emailNotice ? <p className="text-xs text-[#75869D]">{emailNotice}</p> : null}
                {!emailVerified ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleCheckEmailVerification()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Check Verification Status
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleResendVerificationEmail()}
                      className="px-3 py-1.5 text-xs font-medium text-[#172B46] bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                    >
                      Resend Verification Email
                    </button>
                  </div>
                ) : null}
              </div>

              {/* SMS Verification Card */}
              <div className="p-4 rounded-md border border-slate-200 bg-[#F3F6FA] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#172B46]">
                    2. Phone SMS Verification ({phone || 'Not Provided'})
                  </span>
                  {!invite.messaging.smsConfigured ? (
                    <span className="text-xs font-semibold text-[#75869D]">Not Required</span>
                  ) : !smsRequired ? (
                    <span className="text-xs font-semibold text-[#75869D]">Optional</span>
                  ) : smsVerified ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15966B]">
                      <CheckCircle2 className="w-4 h-4" />
                      Verified
                    </span>
                  ) : (
                    <span className="text-xs font-semibold text-[#B7791F]">Required</span>
                  )}
                </div>

                {!invite.messaging.smsConfigured ? (
                  <p className="text-xs text-[#75869D]">
                    SMS Verification Service is <span className="font-semibold">Not Configured</span>{' '}
                    on this server. Email verification suffices.
                  </p>
                ) : !smsRequired ? (
                  <p className="text-xs text-[#75869D]">
                    No phone number provided; SMS OTP is optional for this invitation.
                  </p>
                ) : smsVerified ? (
                  <p className="text-xs text-[#15966B]">{smsNotice || 'Phone verified.'}</p>
                ) : (
                  <div className="space-y-2">
                    {smsNotice ? <p className="text-xs text-[#75869D]">{smsNotice}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleSendSmsOtp()}
                        className="px-3 py-1.5 text-xs font-medium text-[#172B46] bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                      >
                        {smsSent ? 'Resend SMS Code' : 'Send SMS Verification Code'}
                      </button>
                      {smsSent ? (
                        <>
                          <input
                            type="text"
                            value={smsCode}
                            onChange={(e) => setSmsCode(e.target.value)}
                            placeholder="6-digit OTP"
                            className="w-28 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
                          />
                          <button
                            type="button"
                            disabled={submitting || !smsCode.trim()}
                            onClick={() => void handleVerifySmsOtp()}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-[#1265C8] hover:bg-[#102B50] rounded-md"
                          >
                            Verify Code
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={submitting || !emailVerified || (smsRequired && !smsVerified)}
                onClick={() => void handleCompleteRegistration()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 typo-button text-white bg-[#15966B] hover:bg-[#102B50] rounded-md transition-colors disabled:opacity-50"
              >
                <span>
                  {submitting
                    ? isClientInvite
                      ? 'Activating Client Account...'
                      : isWorkerInvite
                      ? 'Activating Worker Account...'
                      : 'Submitting Staff Registration...'
                    : isClientInvite
                    ? 'Complete Registration & Open Client Dashboard'
                    : isWorkerInvite
                    ? 'Complete Registration & Open Worker Dashboard'
                    : 'Complete Registration & Request Verification'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
