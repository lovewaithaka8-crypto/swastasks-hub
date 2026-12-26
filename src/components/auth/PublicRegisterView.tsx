import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  LogOut,
  Mail,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { signInWithPopup } from 'firebase/auth';
import { OFFICIAL_PLATFORM_EMAIL } from '../../config/platformIdentity';
import { useAuth } from '../../context/AuthContext';
import type { PolicyDocument } from '../../data/policies';
import {
  auth,
  createBasicGoogleAuthProvider,
  formatGoogleAuthError,
  getAuthContinueUrl,
  getVerificationCooldownSeconds,
} from '../../lib/firebase';
import {
  COUNTRY_DIAL_OPTIONS,
  normalizeInternationalPhone,
  sanitizeDialCode,
} from '../../lib/phone';
import {
  fetchRegistrationStatus,
  registerPublicAccount,
  validateReferralCodePublic,
  type RegistrationPortalStatusResponse,
} from '../../services/firestoreService';
import { extractNextPathFromSearch } from '../../lib/universalLinks';
import type { PlatformSetting } from '../../types/admin';
import { WhatsAppSupportWidget } from '../common/WhatsAppSupportWidget';
import { QuickPolicyModal } from '../public/PolicyModalsAndLibrary';
import { PublicFooter } from '../public/PublicFooter';
import { PublicHeader } from '../public/PublicHeader';

interface PublicRegisterViewProps {
  initialRole?: 'client' | 'worker';
  onNavigate: (path: string) => void;
  onRegistered: (redirectTo: string) => void;
}

function splitFullName(raw: string): { firstName: string; lastName: string } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { firstName: '', lastName: '' };
  const parts = cleaned.split(' ');
  const firstName = parts[0] || '';
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : firstName;
  return { firstName, lastName };
}

export function PublicRegisterView({
  initialRole = 'worker',
  onNavigate,
  onRegistered,
}: PublicRegisterViewProps) {
  const {
    firebaseUser,
    resolvedRole,
    registerFirebaseEmail,
    resendVerificationEmail,
    refreshProfile,
    logout,
  } = useAuth();

  const submitLockRef = useRef(false);
  const [accountType, setAccountType] = useState<'client' | 'worker'>(initialRole);
  const [settings, setSettings] = useState<Partial<PlatformSetting>>({});
  const [portalStatus, setPortalStatus] = useState<RegistrationPortalStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  // Identity & Contact
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [countryIso, setCountryIso] = useState('KE');
  const [dialCode, setDialCode] = useState('+254');
  const [region, setRegion] = useState('');
  const [town, setTown] = useState('');

  // Security
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Client fields
  const [businessName, setBusinessName] = useState('');
  const [accountTier, setAccountTier] = useState<'individual' | 'business' | 'enterprise'>(
    'individual'
  );
  const [businessDescription, setBusinessDescription] = useState('');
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
  const [referralCheck, setReferralCheck] = useState<{
    checking: boolean;
    valid: boolean | null;
    referrerFirstName?: string;
    message?: string;
  }>({ checking: false, valid: null });

  // Worker fields
  const [professionalTitle, setProfessionalTitle] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [skillsInput, setSkillsInput] = useState('');
  const [experience, setExperience] = useState('');
  const [portfolioUrl, setPortfolioUrl] = useState('');

  // Mandatory Legal Checkboxes (exact policy preservation)
  const [acceptLegalConduct, setAcceptLegalConduct] = useState(false);
  const [acceptEarningsWithdrawal, setAcceptEarningsWithdrawal] = useState(false);
  const [policyModalDoc, setPolicyModalDoc] = useState<PolicyDocument | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [verificationPending, setVerificationPending] = useState<{
    email: string;
    role: 'client' | 'worker';
    initialWarning?: string;
  } | null>(null);
  const [reviewPending, setReviewPending] = useState<{
    email: string;
    role: string;
    registrationDate?: string;
    canonicalStatus?: string;
  } | null>(null);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [checkingVerified, setCheckingVerified] = useState(false);
  const [resendNotice, setResendNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);

  const isPreAuthenticatedUnregistered = Boolean(firebaseUser && resolvedRole === 'unregistered');

  useEffect(() => {
    if (!verificationPending || !firebaseUser?.uid) return;
    setCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
    const timer = window.setInterval(() => {
      setCooldownSec(getVerificationCooldownSeconds(firebaseUser.uid));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [verificationPending, firebaseUser?.uid, resendNotice]);

  useEffect(() => {
    setAccountType(initialRole);
  }, [initialRole]);

  useEffect(() => {
    let active = true;
    setStatusLoading(true);
    Promise.all([
      fetch('/api/v1/config/public')
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
      fetchRegistrationStatus().catch(() => null),
    ])
      .then(([cfgData, statusData]) => {
        if (!active) return;
        const typedCfg = cfgData as { settings?: Partial<PlatformSetting> };
        if (typedCfg.settings) setSettings(typedCfg.settings);
        if (statusData) setPortalStatus(statusData);
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (isPreAuthenticatedUnregistered && firebaseUser) {
      if (firebaseUser.email && !email) setEmail(firebaseUser.email);
      if (firebaseUser.displayName && !fullName) {
        setFullName(firebaseUser.displayName);
      }
    }
  }, [isPreAuthenticatedUnregistered, firebaseUser, email, fullName]);

  const portalClosed =
    portalStatus?.registrationOpen === false || settings.registrationOpen === false;
  const closedBannerMessage =
    (portalStatus?.closedMessage || settings.registrationClosedMessage || '').trim() ||
    'Public account registration is currently closed by SWAS TASKS administration.';

  const registrationDisabled =
    portalClosed ||
    Boolean(portalStatus?.maintenanceMode ?? settings.maintenanceMode) ||
    (accountType === 'client' &&
      (portalStatus?.allowClientRegistration === false ||
        settings.allowClientRegistration === false)) ||
    (accountType === 'worker' &&
      (portalStatus?.allowWorkerRegistration === false ||
        settings.allowWorkerRegistration === false));

  const openPolicySlug = async (slug: string) => {
    try {
      const { POLICIES, findPolicyBySlug } = await import('../../data/policies');
      const found = findPolicyBySlug(POLICIES, slug);
      if (found) setPolicyModalDoc(found);
    } catch {
      onNavigate(`/policies/${slug}`);
    }
  };

  useEffect(() => {
    const clean = referralCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (accountType !== 'client' || !clean) {
      setReferralCheck({ checking: false, valid: null });
      return;
    }
    if (clean.length < 5) {
      setReferralCheck({ checking: false, valid: false, message: 'Enter full referral code (e.g. SWAS-CXXXXXX).' });
      return;
    }
    let active = true;
    setReferralCheck({ checking: true, valid: null });
    const timer = window.setTimeout(() => {
      validateReferralCodePublic(clean)
        .then((res) => {
          if (!active) return;
          if (res.valid) {
            setReferralCheck({
              checking: false,
              valid: true,
              referrerFirstName: res.referrerFirstName,
              message: `Referred by ${res.referrerFirstName || 'Verified SWAS Client'} · $5 USD bonus applies after your first completed task`,
            });
          } else {
            setReferralCheck({
              checking: false,
              valid: false,
              message: res.error || 'Referral code is not recognized or inactive.',
            });
          }
        })
        .catch((err) => {
          if (!active) return;
          setReferralCheck({
            checking: false,
            valid: false,
            message: err instanceof Error ? err.message : 'Referral code is invalid or inactive.',
          });
        });
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [referralCode, accountType]);

  const normalizedPhoneResult = normalizeInternationalPhone(phone, dialCode);

  const buildPayload = () => {
    const { firstName, lastName } = splitFullName(fullName);
    const countryObj = COUNTRY_DIAL_OPTIONS.find((c) => c.iso === countryIso);
    const phoneCheck = normalizeInternationalPhone(phone, dialCode);
    const skills = skillsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const normalizedRef = referralCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');

    return {
      accountType,
      firstName,
      lastName,
      phone: phoneCheck.ok ? phoneCheck.e164 : phone.trim(),
      phoneNumber: phoneCheck.ok ? phoneCheck.e164 : phone.trim(),
      countryCode: phoneCheck.ok ? phoneCheck.countryCode : sanitizeDialCode(dialCode) || '+254',
      country: countryObj?.name || 'Kenya',
      region: region.trim(),
      town: town.trim(),
      acceptedTerms: true as const,
      ...(accountType === 'client'
        ? {
            businessName: businessName.trim() || undefined,
            accountTier,
            businessDescription: businessDescription.trim() || undefined,
            ...(normalizedRef ? { referralCode: normalizedRef } : {}),
          }
        : {
            professionalTitle: professionalTitle.trim() || 'Independent Marketplace Specialist',
            skills,
            experience: experience.trim(),
            specialization: specialization.trim(),
            portfolioUrl: portfolioUrl.trim() || undefined,
          }),
    };
  };

  const validateForm = (): string | null => {
    if (portalClosed) {
      return closedBannerMessage;
    }
    if (portalStatus?.maintenanceMode || settings.maintenanceMode) {
      return 'New public registrations are currently paused during platform maintenance.';
    }
    if (
      accountType === 'client' &&
      (portalStatus?.allowClientRegistration === false ||
        settings.allowClientRegistration === false)
    ) {
      return 'Client registrations are currently paused. Choose Worker if available.';
    }
    if (
      accountType === 'worker' &&
      (portalStatus?.allowWorkerRegistration === false ||
        settings.allowWorkerRegistration === false)
    ) {
      return 'Worker registrations are currently paused. Choose Client if available.';
    }
    const { firstName, lastName } = splitFullName(fullName);
    if (!firstName || !lastName) {
      return 'Please enter your full name.';
    }
    const phoneCheck = normalizeInternationalPhone(phone, dialCode);
    if (!phoneCheck.ok) {
      return phoneCheck.error || 'Please enter a valid international phone number.';
    }
    if (!region.trim() || !town.trim()) {
      return 'Please enter both your county/region and town/city.';
    }
    if (accountType === 'worker') {
      if (!professionalTitle.trim()) {
        return 'Please enter your professional title (e.g. Data Analyst, Content Writer).';
      }
      if (portfolioUrl.trim() && !/^https?:\/\/\S+/i.test(portfolioUrl.trim())) {
        return 'Portfolio URL must start with https:// or http://.';
      }
    }
    if (!acceptLegalConduct || !acceptEarningsWithdrawal) {
      return 'Please read and actively accept both the SWAS TASKS Legal & Conduct Policies and the Earnings & Withdrawals Policies before creating an account.';
    }
    return null;
  };

  const ensurePortalStillOpen = async (): Promise<string | null> => {
    try {
      const latest = await fetchRegistrationStatus();
      setPortalStatus(latest);
      if (latest.registrationOpen === false) {
        return (
          latest.closedMessage ||
          'Public account registration is currently closed by SWAS TASKS administration.'
        );
      }
      if (latest.maintenanceMode) {
        return 'New public registrations are currently paused during platform maintenance.';
      }
      if (accountType === 'client' && latest.allowClientRegistration === false) {
        return 'Client registrations are currently paused by administration.';
      }
      if (accountType === 'worker' && latest.allowWorkerRegistration === false) {
        return 'Worker registrations are currently paused by administration.';
      }
    } catch {
      // Backend /public/register enforces registration status authoritatively as fallback
    }
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || submitLockRef.current) return;
    setError(null);
    setSuccessMsg(null);

    const commonErr = validateForm();
    if (commonErr) {
      setError(commonErr);
      return;
    }

    const normalizedEmail = email.trim();
    if (!isPreAuthenticatedUnregistered) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizedEmail)) {
        setError('Please enter a valid email address.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match. Please confirm your password.');
        return;
      }
    }

    submitLockRef.current = true;
    setBusy(true);
    try {
      const liveClosedErr = await ensurePortalStillOpen();
      if (liveClosedErr) {
        setError(liveClosedErr);
        return;
      }

      const sameExistingEmailUser = Boolean(
        auth.currentUser &&
          auth.currentUser.email &&
          auth.currentUser.email.toLowerCase() === normalizedEmail.toLowerCase()
      );
      let verificationWarning: string | undefined;
      if (!isPreAuthenticatedUnregistered && !sameExistingEmailUser) {
        const regResult = await registerFirebaseEmail(normalizedEmail, password);
        if (!regResult.verificationEmailSent && regResult.verificationEmailError) {
          verificationWarning = regResult.verificationEmailError;
        }
      }
      const res = await registerPublicAccount(buildPayload());
      try {
        window.sessionStorage.removeItem('swas_pending_referral_code');
      } catch {
        // ignore
      }
      await auth.currentUser?.reload().catch(() => undefined);
      const resolved = await refreshProfile();
      if (auth.currentUser && !auth.currentUser.emailVerified) {
        setVerificationPending({
          email: auth.currentUser.email || normalizedEmail,
          role: res.role || accountType,
          initialWarning: verificationWarning,
        });
        setCooldownSec(getVerificationCooldownSeconds(auth.currentUser.uid));
        return;
      }
      if (
        res.pendingReview ||
        res.canonicalStatus === 'PENDING_REVIEW' ||
        resolved?.canonicalStatus === 'PENDING_REVIEW' ||
        resolved?.accountStatus === 'PENDING_REVIEW' ||
        !resolved?.success
      ) {
        setReviewPending({
          email: auth.currentUser?.email || normalizedEmail,
          role: res.role || accountType,
          registrationDate: res.profile?.registrationDate || res.profile?.createdAt || new Date().toISOString(),
          canonicalStatus: resolved?.canonicalStatus || res.canonicalStatus || 'PENDING_REVIEW',
        });
        setSuccessMsg('Registration submitted for administrator review.');
        return;
      }
      const safeNext = extractNextPathFromSearch();
      const needsActivation =
        res.profile?.activationStatus === 'pending' ||
        res.profile?.workplaceAccess === false ||
        (resolved?.profile &&
          ('activationStatus' in resolved.profile || 'workplaceAccess' in resolved.profile) &&
          ((resolved.profile as { activationStatus?: string }).activationStatus === 'pending' ||
            (resolved.profile as { workplaceAccess?: boolean }).workplaceAccess === false));
      setSuccessMsg(
        needsActivation
          ? 'Account created successfully. Redirecting to workplace activation...'
          : 'Account created successfully. Redirecting to your workspace...'
      );
      onRegistered(needsActivation ? '/activate-workplace' : safeNext || resolved?.redirectTo || res.redirectTo);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete registration.';
      setError(msg);
    } finally {
      submitLockRef.current = false;
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (resendingEmail || !auth.currentUser) return;
    setResendingEmail(true);
    setResendNotice(null);
    try {
      const safeNext = extractNextPathFromSearch();
      await resendVerificationEmail({ continueUrl: getAuthContinueUrl(safeNext || '/') });
      setCooldownSec(getVerificationCooldownSeconds(auth.currentUser.uid));
      setResendNotice({
        type: 'success',
        text: `Verification email sent to ${auth.currentUser.email || verificationPending?.email}. Please check your inbox and spam folder.`,
      });
    } catch (err) {
      setCooldownSec(getVerificationCooldownSeconds(auth.currentUser.uid));
      setResendNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to send verification email.',
      });
    } finally {
      setResendingEmail(false);
    }
  };

  const handleCheckEmailVerified = async () => {
    if (checkingVerified || !auth.currentUser) return;
    setCheckingVerified(true);
    setResendNotice(null);
    try {
      await auth.currentUser.reload().catch(() => undefined);
      await auth.currentUser.getIdToken(true).catch(() => undefined);
      const resolved = await refreshProfile();
      if (auth.currentUser?.emailVerified) {
        const safeNext = extractNextPathFromSearch();
        if (resolved?.success && resolved.redirectTo) {
          onRegistered(safeNext || resolved.redirectTo);
        } else {
          setVerificationPending(null);
          setReviewPending({
            email: auth.currentUser.email || verificationPending?.email || '',
            role: resolved?.requestedAccountType || verificationPending?.role || accountType,
            registrationDate: resolved?.registrationDate || new Date().toISOString(),
            canonicalStatus: resolved?.canonicalStatus || resolved?.accountStatus || 'PENDING_REVIEW',
          });
        }
        return;
      }
      setResendNotice({
        type: 'error',
        text: 'Your email verification is still pending. Open the verification email in your inbox and click Verify My Account, then check again.',
      });
    } finally {
      setCheckingVerified(false);
    }
  };

  const handleGoogleRegister = async () => {
    if (busy) return;
    setError(null);
    setSuccessMsg(null);

    const commonErr = validateForm();
    if (commonErr) {
      setError(commonErr);
      return;
    }

    setBusy(true);
    try {
      const liveClosedErr = await ensurePortalStillOpen();
      if (liveClosedErr) {
        setError(liveClosedErr);
        return;
      }

      if (!firebaseUser) {
        const provider = createBasicGoogleAuthProvider(email || undefined);
        await signInWithPopup(auth, provider);
      }
      const res = await registerPublicAccount(buildPayload());
      try {
        window.sessionStorage.removeItem('swas_pending_referral_code');
      } catch {
        // ignore
      }
      const resolved = await refreshProfile();
      if (
        res.pendingReview ||
        res.canonicalStatus === 'PENDING_REVIEW' ||
        resolved?.canonicalStatus === 'PENDING_REVIEW' ||
        resolved?.accountStatus === 'PENDING_REVIEW' ||
        !resolved?.success
      ) {
        setReviewPending({
          email: auth.currentUser?.email || email,
          role: res.role || accountType,
          registrationDate: res.profile?.registrationDate || res.profile?.createdAt || new Date().toISOString(),
          canonicalStatus: resolved?.canonicalStatus || res.canonicalStatus || 'PENDING_REVIEW',
        });
        setSuccessMsg('Registration submitted for administrator review.');
        return;
      }
      setSuccessMsg('Account created successfully. Redirecting to your workspace...');
      onRegistered(resolved?.redirectTo || res.redirectTo);
    } catch (err) {
      setError(formatGoogleAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f3f6fa] text-[#172b46] flex flex-col">
      <PublicHeader
        currentRoute="auth"
        isAuthenticated={Boolean(firebaseUser)}
        onNavigate={onNavigate}
      />

      <main id="main-content" className="flex-1 py-8 sm:py-10 px-4 sm:px-5">
        <div className="max-w-xl mx-auto">
          <div className="swas-card rounded-[14px] p-5 sm:p-7 md:p-8">
            <div className="flex items-center gap-2 text-[12px] font-medium text-[#1265c8] mb-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>SWAS TASKS Registration</span>
            </div>
            <h1 className="swas-heading-page">Create Your SWAS TASKS Account</h1>
            <p className="mt-1.5 swas-desc">
              Set up your SWAS TASKS client or worker workspace account.
            </p>

            {isPreAuthenticatedUnregistered && firebaseUser ? (
              <div className="mt-5 rounded-[10px] bg-[#e9f2ff] border border-[#b7cff0] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-[13px] text-[#172b46]">
                  <p className="font-semibold text-[#1265c8]">
                    Authenticated as {firebaseUser.email}
                  </p>
                  <p className="mt-0.5 text-[#42556f]">
                    Complete your Client or Worker details below to activate your workspace.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-white border border-[#dce5f0] text-[12px] font-semibold text-[#42556f] hover:text-[#172b46] shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Switch Account</span>
                </button>
              </div>
            ) : null}

            {reviewPending ? (
              <div className="mt-6 space-y-5">
                <div className="rounded-[12px] border border-[#f0d590] bg-[#fff8e6] p-5 flex items-start gap-3.5">
                  <Clock className="w-6 h-6 text-[#d99527] shrink-0 mt-0.5" />
                  <div className="space-y-1.5 text-[13px] text-[#7a5200]">
                    <p className="text-[15px] font-bold text-[#5c3d00]">
                      Registration Received — Pending Administrator Review
                    </p>
                    <p>
                      Your SWAS TASKS <strong className="capitalize">{reviewPending.role}</strong> application for{' '}
                      <strong className="font-mono text-[#172b46]">{reviewPending.email}</strong> has been submitted and your email is confirmed.
                    </p>
                    <p>
                      To protect marketplace quality and financial safety, a SWAS TASKS administrator reviews every new registration before workspace access is unlocked. You will receive an automated confirmation email from{' '}
                      <span className="font-mono">{OFFICIAL_PLATFORM_EMAIL}</span> as soon as your account is approved.
                    </p>
                  </div>
                </div>

                <dl className="rounded-[10px] bg-[#f8fbff] border border-[#dce5f0] p-4 text-[13px] space-y-2">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5b6d85]">Current Status</dt>
                    <dd className="font-semibold text-[#b7791f]">
                      {reviewPending.canonicalStatus || 'PENDING_REVIEW'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#5b6d85]">Requested Account Type</dt>
                    <dd className="font-semibold capitalize text-[#172b46]">{reviewPending.role}</dd>
                  </div>
                  {reviewPending.registrationDate ? (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#5b6d85]">Submitted On</dt>
                      <dd className="font-medium text-[#172b46] tabular-nums">
                        {new Date(reviewPending.registrationDate).toLocaleString()}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <WhatsAppSupportWidget
                  variant="inline"
                  category="Account Review Inquiry"
                  title="Need Assistance With Your Application?"
                  description="Our support team can answer questions regarding account verification and review timelines."
                  fallbackPath="/contact"
                  onNavigate={onNavigate}
                />

                <div className="grid sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => onNavigate('/login')}
                    className="min-h-[44px] py-2.5 px-4 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>Check Status / Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewPending(null);
                      void logout();
                    }}
                    className="min-h-[44px] py-2.5 px-4 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#5b6d85] swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            ) : verificationPending ? (
              <div className="mt-6 space-y-5">
                <div className="rounded-[12px] border border-[#15966b]/30 bg-[#eaf8f2] p-5 flex items-start gap-3.5">
                  <MailCheck className="w-6 h-6 text-[#15966b] shrink-0 mt-0.5" />
                  <div className="space-y-1.5 text-[13px] text-[#0c6949]">
                    <p className="text-[15px] font-bold text-[#0b563c]">
                      Check your email to activate your {verificationPending.role} account
                    </p>
                    <p>
                      Your SWAS TASKS account profile has been created for{' '}
                      <strong className="font-mono text-[#093e2c]">
                        {verificationPending.email}
                      </strong>
                      .
                    </p>
                    <p>
                      Open the verification email from Firebase / SWAS TASKS and click{' '}
                      <strong>Verify My Account</strong> before accessing your dashboard.
                    </p>
                  </div>
                </div>

                {verificationPending.initialWarning ? (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-[#f0d590] bg-[#fff8e6] p-3.5 text-[13px] text-[#7a5200] flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#d99527]" />
                    <span>{verificationPending.initialWarning}</span>
                  </div>
                ) : null}

                {resendNotice ? (
                  <div
                    className={`rounded-[10px] border p-3.5 text-[13px] ${
                      resendNotice.type === 'success'
                        ? 'border-[#bce8d4] bg-[#eaf8f2] text-[#15966b]'
                        : 'border-[#f1c7c7] bg-[#fff0f0] text-[#d34552]'
                    }`}
                  >
                    {resendNotice.text}
                  </div>
                ) : null}

                <div className="rounded-[10px] bg-[#f8fbff] border border-[#dce5f0] p-4 text-[12px] text-[#42556f] space-y-1.5 leading-relaxed">
                  <p className="font-semibold text-[#172b46]">Helpful tips if you do not see the email:</p>
                  <p>1. Check your Spam, Junk, or Promotions folder.</p>
                  <p>2. Make sure {verificationPending.email} is spelled correctly.</p>
                  <p>
                    3. Email verification links originate from{' '}
                    <span className="font-mono text-[#172b46]">{OFFICIAL_PLATFORM_EMAIL}</span>. For
                    live customer support, chat with our team on WhatsApp below.
                  </p>
                </div>

                <WhatsAppSupportWidget
                  variant="inline"
                  category="Email Verification Help"
                  title="Need Help Verifying Your Account?"
                  description="Having trouble receiving your verification email? Chat with SWAS TASKS Support on WhatsApp."
                  fallbackPath="/contact"
                  onNavigate={onNavigate}
                />

                <div className="space-y-2.5">
                  <button
                    type="button"
                    disabled={checkingVerified}
                    onClick={() => void handleCheckEmailVerified()}
                    className="w-full min-h-[44px] py-2.5 px-4 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${checkingVerified ? 'animate-spin' : ''}`} />
                    <span>
                      {checkingVerified ? 'Checking Verification...' : 'I Have Verified My Email'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={resendingEmail || cooldownSec > 0}
                    onClick={() => void handleResendVerification()}
                    className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <Mail className="w-4 h-4" />
                    <span>
                      {resendingEmail
                        ? 'Sending...'
                        : cooldownSec > 0
                        ? `Resend Available in ${cooldownSec}s`
                        : 'Resend Verification Email'}
                    </span>
                  </button>

                  <div className="grid sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => onNavigate('/login')}
                      className="min-h-[42px] py-2 px-4 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#172b46] text-[13px] font-semibold rounded-[9px] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>Go to Sign In</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVerificationPending(null);
                        setResendNotice(null);
                        void logout();
                      }}
                      className="min-h-[42px] py-2 px-4 bg-white hover:bg-[#f3f6fa] border border-[#dce5f0] text-[#5b6d85] text-[13px] font-semibold rounded-[9px] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Use Another Email</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
            {/* Role Selection Cards */}
            <div className="mt-6 grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setAccountType('worker')}
                className={`text-left rounded-[12px] p-4 border transition cursor-pointer ${
                  accountType === 'worker'
                    ? 'bg-[#e9f2ff] border-[#1265c8] shadow-[0_2px_10px_rgba(18,101,200,0.1)]'
                    : 'bg-[#f9fbfe] border-[#dce5f0] hover:border-[#b7cff0]'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <UserCheck
                    className={`w-5 h-5 ${
                      accountType === 'worker' ? 'text-[#1265c8]' : 'text-[#5b6d85]'
                    }`}
                  />
                  {accountType === 'worker' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#1265c8]" />
                  ) : null}
                </div>
                <p className="font-display text-[15px] font-bold text-[#102b50]">Worker Account</p>
                <p className="text-[12px] text-[#42556f] mt-1 leading-relaxed">
                  Browse open briefs, place KES proposals, submit deliverables, and request withdrawals.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setAccountType('client')}
                className={`text-left rounded-[12px] p-4 border transition cursor-pointer ${
                  accountType === 'client'
                    ? 'bg-[#e9f2ff] border-[#1265c8] shadow-[0_2px_10px_rgba(18,101,200,0.1)]'
                    : 'bg-[#f9fbfe] border-[#dce5f0] hover:border-[#b7cff0]'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <Briefcase
                    className={`w-5 h-5 ${
                      accountType === 'client' ? 'text-[#1265c8]' : 'text-[#5b6d85]'
                    }`}
                  />
                  {accountType === 'client' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#1265c8]" />
                  ) : null}
                </div>
                <p className="font-display text-[15px] font-bold text-[#102b50]">Client Account</p>
                <p className="text-[12px] text-[#42556f] mt-1 leading-relaxed">
                  Publish structured briefs, evaluate worker bids, and approve final deliverables.
                </p>
              </button>
            </div>

            {statusLoading ? (
              <div className="mt-6 rounded-[12px] bg-[#f8fbff] border border-[#dce5f0] p-6 text-center text-[13px] text-[#5b6d85]">
                Checking registration availability...
              </div>
            ) : registrationDisabled ? (
              <div className="mt-6 rounded-[12px] bg-[#fff8e6] border border-[#f0d590] p-6 text-center space-y-3">
                <AlertCircle className="w-6 h-6 text-[#d99527] mx-auto" />
                <p className="text-[16px] font-bold text-[#102b50]">
                  {portalClosed
                    ? 'Public Registration Closed'
                    : portalStatus?.maintenanceMode || settings.maintenanceMode
                    ? 'Platform Maintenance Mode Active'
                    : `${accountType === 'client' ? 'Client' : 'Worker'} Registration Temporarily Paused`}
                </p>
                <p className="text-[13px] text-[#5c430d] max-w-md mx-auto leading-relaxed">
                  {portalClosed
                    ? closedBannerMessage
                    : 'Existing registered clients, workers, staff, and administrators can continue signing in normally.'}
                </p>
                <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('/login')}
                    className="px-5 py-2.5 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <span>Sign In to Existing Account</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/')}
                    className="px-4 py-2.5 bg-white border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] hover:bg-[#e9f2ff] cursor-pointer"
                  >
                    Return Home
                  </button>
                  {isPreAuthenticatedUnregistered ? (
                    <button
                      type="button"
                      onClick={() => void logout()}
                      className="px-4 py-2.5 bg-white border border-[#dce5f0] text-[#42556f] swas-btn-text rounded-[9px] hover:bg-[#f3f6fa] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                {error ? (
                  <div
                    role="alert"
                    className="p-3.5 rounded-[9px] bg-[#fff0f0] border border-[#f1c7c7] text-[13px] text-[#d34552] leading-relaxed flex flex-col gap-2"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                    {error.toLowerCase().includes('already registered') ||
                    error.toLowerCase().includes('already exists') ? (
                      <a
                        href="/login"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                            return;
                          }
                          e.preventDefault();
                          onNavigate('/login');
                        }}
                        className="self-start ml-6 text-[12px] font-semibold text-[#1265c8] hover:underline"
                      >
                        Go to Sign In &rarr;
                      </a>
                    ) : null}
                  </div>
                ) : null}

                {successMsg ? (
                  <div className="p-3.5 rounded-[9px] bg-[#eaf8f2] border border-[#bce8d4] text-[13px] text-[#15966b] flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{successMsg}</span>
                  </div>
                ) : null}

                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label htmlFor="reg-fullname" className="block swas-label mb-1.5">
                      Full Name *
                    </label>
                    <input
                      id="reg-fullname"
                      type="text"
                      required
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Amina Wanjiku"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-email" className="block swas-label mb-1.5">
                      Email Address *
                    </label>
                    <input
                      id="reg-email"
                      type="email"
                      required
                      autoComplete="email"
                      disabled={isPreAuthenticatedUnregistered}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] disabled:opacity-65 focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-country" className="block swas-label mb-1.5">
                      Country &amp; Dial Code *
                    </label>
                    <div className="flex gap-2">
                      <select
                        id="reg-country"
                        value={countryIso}
                        onChange={(e) => {
                          const nextIso = e.target.value;
                          setCountryIso(nextIso);
                          const opt = COUNTRY_DIAL_OPTIONS.find((c) => c.iso === nextIso);
                          if (opt && opt.iso !== 'OTHER') {
                            setDialCode(opt.dialCode);
                          }
                        }}
                        className="flex-1 min-w-0 px-3 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      >
                        {COUNTRY_DIAL_OPTIONS.map((c) => (
                          <option key={c.iso} value={c.iso}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label="Country dial code"
                        value={dialCode}
                        onChange={(e) => setDialCode(sanitizeDialCode(e.target.value) || '+')}
                        disabled={countryIso !== 'OTHER'}
                        placeholder="+254"
                        className="w-20 px-2.5 py-2.5 swas-input font-mono text-center bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] disabled:opacity-80 focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="reg-phone" className="block swas-label mb-1.5">
                      Phone Number (International E.164) *
                    </label>
                    <div className="flex items-stretch">
                      <span className="inline-flex items-center px-3 rounded-l-[9px] border border-r-0 border-[#d7e2ef] bg-[#eef3fa] text-[13px] font-mono text-[#172b46] shrink-0">
                        {dialCode || '+'}
                      </span>
                      <input
                        id="reg-phone"
                        type="tel"
                        required
                        autoComplete="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder={
                          COUNTRY_DIAL_OPTIONS.find((c) => c.iso === countryIso)?.example ||
                          '712345678'
                        }
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-r-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    {phone.trim() ? (
                      normalizedPhoneResult.ok ? (
                        <p className="mt-1 text-[11px] text-[#15966b] font-mono">
                          Normalized E.164: {normalizedPhoneResult.e164}
                        </p>
                      ) : (
                        <p className="mt-1 text-[11px] text-[#d34552]">
                          {normalizedPhoneResult.error}
                        </p>
                      )
                    ) : (
                      <p className="mt-1 text-[11px] text-[#5b6d85]">
                        Required for account notifications and client/worker onboarding.
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="reg-region" className="block swas-label mb-1.5">
                      County / Region *
                    </label>
                    <input
                      id="reg-region"
                      type="text"
                      required
                      value={region}
                      onChange={(e) => setRegion(e.target.value)}
                      placeholder="e.g. Nairobi"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="reg-town" className="block swas-label mb-1.5">
                      Town / City *
                    </label>
                    <input
                      id="reg-town"
                      type="text"
                      required
                      value={town}
                      onChange={(e) => setTown(e.target.value)}
                      placeholder="e.g. Westlands, Nairobi"
                      className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                    />
                  </div>
                </div>

                {accountType === 'client' ? (
                  <div className="pt-2 border-t border-[#e1e8f2] grid sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-business" className="block swas-label mb-1.5">
                        Business / Organization Name
                      </label>
                      <input
                        id="reg-business"
                        type="text"
                        value={businessName}
                        onChange={(e) => setBusinessName(e.target.value)}
                        placeholder="Optional for individuals"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-tier" className="block swas-label mb-1.5">
                        Account Tier
                      </label>
                      <select
                        id="reg-tier"
                        value={accountTier}
                        onChange={(e) =>
                          setAccountTier(
                            e.target.value as 'individual' | 'business' | 'enterprise'
                          )
                        }
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      >
                        <option value="individual">Individual</option>
                        <option value="business">Business</option>
                        <option value="enterprise">Enterprise</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="reg-bdesc" className="block swas-label mb-1.5">
                        Hiring Overview (Optional)
                      </label>
                      <textarea
                        id="reg-bdesc"
                        rows={2}
                        value={businessDescription}
                        onChange={(e) => setBusinessDescription(e.target.value)}
                        placeholder="Briefly describe the types of tasks you plan to publish..."
                        className="w-full px-3.5 py-2 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="reg-referral" className="block swas-label mb-1.5">
                        Client Referral Code (Optional)
                      </label>
                      <input
                        id="reg-referral"
                        type="text"
                        value={referralCode}
                        onChange={(e) =>
                          setReferralCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))
                        }
                        placeholder="e.g. SWAS-CXXXXXX"
                        className="w-full px-3.5 py-2.5 swas-input font-mono bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                      {referralCheck.checking ? (
                        <p className="mt-1 text-[12px] text-[#5b6d85]">Verifying referral code...</p>
                      ) : referralCheck.valid === true ? (
                        <p className="mt-1 text-[12px] text-[#15966b] font-medium">
                          {referralCheck.message}
                        </p>
                      ) : referralCheck.valid === false && referralCheck.message ? (
                        <p className="mt-1 text-[12px] text-[#d34552]">{referralCheck.message}</p>
                      ) : (
                        <p className="mt-1 text-[12px] text-[#5b6d85]">
                          If an existing SWAS TASKS client invited you, enter their code to attribute their $5 USD reward after your first approved task.
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="pt-2 border-t border-[#e1e8f2] grid sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-title" className="block swas-label mb-1.5">
                        Professional Title *
                      </label>
                      <input
                        id="reg-title"
                        type="text"
                        required
                        value={professionalTitle}
                        onChange={(e) => setProfessionalTitle(e.target.value)}
                        placeholder="e.g. Data Analyst, Content Writer"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-spec" className="block swas-label mb-1.5">
                        Primary Specialization
                      </label>
                      <input
                        id="reg-spec"
                        type="text"
                        value={specialization}
                        onChange={(e) => setSpecialization(e.target.value)}
                        placeholder="e.g. Data & Research"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-skills" className="block swas-label mb-1.5">
                        Skills (comma-separated)
                      </label>
                      <input
                        id="reg-skills"
                        type="text"
                        value={skillsInput}
                        onChange={(e) => setSkillsInput(e.target.value)}
                        placeholder="Excel, Research, Copywriting"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-exp" className="block swas-label mb-1.5">
                        Experience Summary
                      </label>
                      <input
                        id="reg-exp"
                        type="text"
                        value={experience}
                        onChange={(e) => setExperience(e.target.value)}
                        placeholder="e.g. 3 years"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="reg-portfolio" className="block swas-label mb-1.5">
                        Portfolio URL (Optional)
                      </label>
                      <input
                        id="reg-portfolio"
                        type="url"
                        value={portfolioUrl}
                        onChange={(e) => setPortfolioUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>
                )}

                {!isPreAuthenticatedUnregistered ? (
                  <div className="pt-2 border-t border-[#e1e8f2] grid sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="reg-password" className="block swas-label mb-1.5">
                        Password *
                      </label>
                      <div className="relative">
                        <input
                          id="reg-password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete="new-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Minimum 8 characters"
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
                    <div>
                      <label htmlFor="reg-confirm" className="block swas-label mb-1.5">
                        Confirm Password *
                      </label>
                      <input
                        id="reg-confirm"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className="w-full px-3.5 py-2.5 swas-input bg-[#f9fbfe] border border-[#d7e2ef] rounded-[9px] focus:outline-none focus:bg-white focus:border-[#1265c8]"
                      />
                    </div>
                  </div>
                ) : null}

                {/* Mandatory Governance & Financial Policy Checkboxes */}
                <div className="pt-3 border-t border-[#e1e8f2] space-y-3">
                  <label className="flex items-start gap-2.5 text-[13px] text-[#42556f] leading-relaxed cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acceptLegalConduct}
                      onChange={(e) => setAcceptLegalConduct(e.target.checked)}
                      className="mt-1 rounded border-[#d7e2ef] text-[#1265c8] focus:ring-[#1265c8]"
                    />
                    <span>
                      I have read and agree to the SWAS TASKS{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('terms-and-conditions')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        Terms & Conditions
                      </button>
                      ,{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('privacy')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        Privacy Policy
                      </button>
                      , and{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('user-conduct')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        User Conduct Policy
                      </button>
                      .
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 text-[13px] text-[#42556f] leading-relaxed cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acceptEarningsWithdrawal}
                      onChange={(e) => setAcceptEarningsWithdrawal(e.target.checked)}
                      className="mt-1 rounded border-[#d7e2ef] text-[#1265c8] focus:ring-[#1265c8]"
                    />
                    <span>
                      I agree to the{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('earnings')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        Earnings Policy
                      </button>{' '}
                      and{' '}
                      <button
                        type="button"
                        onClick={() => openPolicySlug('withdrawal-governance')}
                        className="text-[#1265c8] hover:underline font-medium cursor-pointer"
                      >
                        Withdrawal Governance Rules
                      </button>{' '}
                      (all amounts are tracked in KES; payouts settle upon verified provider confirmation).
                    </span>
                  </label>
                </div>

                <div className="pt-2 space-y-3">
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[44px] py-2.5 px-4 swas-btn-primary swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span>
                      {busy
                        ? 'Creating Account...'
                        : isPreAuthenticatedUnregistered
                        ? `Complete ${accountType === 'client' ? 'Client' : 'Worker'} Registration`
                        : `Create ${accountType === 'client' ? 'Client' : 'Worker'} Account`}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  {!isPreAuthenticatedUnregistered ? (
                    <>
                      <div className="flex items-center gap-3">
                        <div className="h-px flex-1 bg-[#e1e8f2]" />
                        <span className="text-[12px] text-[#75869d] font-medium">or</span>
                        <div className="h-px flex-1 bg-[#e1e8f2]" />
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleGoogleRegister()}
                        className="w-full min-h-[44px] py-2.5 px-4 bg-white hover:bg-[#f9fbfe] border border-[#dce5f0] text-[#172b46] swas-btn-text rounded-[9px] inline-flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer"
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
                </div>

                <div className="pt-4 border-t border-[#e1e8f2] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px] text-[#5b6d85]">
                  <span>Already have an account?</span>
                  <a
                    href="/login"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                        return;
                      }
                      e.preventDefault();
                      onNavigate('/login');
                    }}
                    className="inline-flex items-center min-h-[36px] text-[#1265c8] hover:underline font-semibold text-left sm:text-right"
                  >
                    Sign in &rarr;
                  </a>
                </div>
              </form>
            )}
              </>
            )}
          </div>
        </div>
      </main>

      <PublicFooter
        onNavigate={onNavigate}
        onOpenPolicy={(slug) => {
          if (!slug) {
            onNavigate('/policies');
          } else {
            openPolicySlug(slug);
          }
        }}
      />

      <QuickPolicyModal
        policy={policyModalDoc}
        onClose={() => setPolicyModalDoc(null)}
        onViewFullCentre={(slug) => {
          setPolicyModalDoc(null);
          onNavigate(`/policies/${slug}`);
        }}
      />

      <WhatsAppSupportWidget
        variant="floating"
        category="Account Registration"
        fallbackPath="/contact"
        onNavigate={onNavigate}
      />
    </div>
  );
}
