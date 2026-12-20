import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  verifyBeforeUpdateEmail,
  type User,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot, updateDoc } from 'firebase/firestore';
import {
  auth,
  createBasicGoogleAuthProvider,
  db,
  formatGoogleAuthError,
  getAuthContinueUrl,
  sendVerificationEmailSafely,
} from '../lib/firebase';
import {
  ApiError,
  apiFetch,
  resolveAccountBackend,
} from '../services/firestoreService';
import {
  clearDriveConnection,
  disconnectGoogleDriveAccount,
} from '../services/driveOAuth';
import {
  clearGmailConnection,
  disconnectOfficialGmailAccount,
} from '../services/gmailOAuth';
import type {
  AccountResolutionResponse,
  AdminAction,
  AdminUser,
  CanonicalAccountReviewStatus,
  ClientAccount,
  DepartmentId,
  EightDepartmentId,
  EmailPermission,
  FinancePermission,
  JobPermission,
  UnifiedRole,
  UserAccount,
} from '../types/admin';

export interface AccountStatusInfo {
  role?: UnifiedRole;
  status: string;
  canonicalStatus?: CanonicalAccountReviewStatus | string;
  requestedAccountType?: string;
  registrationDate?: string;
  verificationStatus?: string;
  accessStatus?: string;
  rejectionReason?: string;
  reviewReason?: string;
  infoRequestMessage?: string;
  infoResponseMessage?: string;
  department?: string;
  adminRole?: string;
  emailVerified?: boolean;
  errorCode?: string;
  correlationId?: string;
}

interface AuthContextValue {
  firebaseUser: User | null;
  resolvedRole: UnifiedRole | null;
  resolvedRedirect: string | null;
  adminProfile: AdminUser | null;
  userProfile: UserAccount | null;
  clientProfile: ClientAccount | null;
  accountStatusInfo: AccountStatusInfo | null;
  isSuperAdmin: boolean;
  isHybridAccount: boolean;
  canManageStaff: boolean;
  primaryDepartment: EightDepartmentId | null;
  loading: boolean;
  authError: string | null;
  sessionExpired: boolean;
  signInWithGoogle: (rememberMe?: boolean) => Promise<AccountResolutionResponse | null>;
  signInWithEmail: (
    email: string,
    password: string,
    rememberMe?: boolean
  ) => Promise<AccountResolutionResponse | null>;
  registerFirebaseEmail: (
    email: string,
    password: string
  ) => Promise<{ user: User; verificationEmailSent: boolean; verificationEmailError?: string }>;
  resendVerificationEmail: (options?: { continueUrl?: string; user?: User | null }) => Promise<void>;
  sendResetEmail: (email: string) => Promise<void>;
  requestEmailChange: (newEmail: string, currentPassword?: string) => Promise<void>;
  refreshProfile: () => Promise<AccountResolutionResponse | null>;
  logout: () => Promise<void>;
  clearAuthError: () => void;
  hasDepartment: (dept: DepartmentId) => boolean;
  hasAction: (action: AdminAction) => boolean;
  hasEmailPermission: (perm: EmailPermission) => boolean;
  hasJobPermission: (perm: JobPermission) => boolean;
  hasFinancePermission: (perm: FinancePermission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const SESSION_IDLE_MS = 60 * 60 * 1000;

function isProfileAccessActive(profile: AdminUser | null): boolean {
  if (!profile) return false;
  if (profile.status !== 'active') return false;
  if (profile.accessStatus === 'inactive' || profile.accessStatus === 'blocked') return false;
  return true;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [resolvedRole, setResolvedRole] = useState<UnifiedRole | null>(null);
  const [resolvedRedirect, setResolvedRedirect] = useState<string | null>(null);
  const [adminProfile, setAdminProfile] = useState<AdminUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserAccount | null>(null);
  const [clientProfile, setClientProfile] = useState<ClientAccount | null>(null);
  const [accountStatusInfo, setAccountStatusInfo] = useState<AccountStatusInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  const inFlightVerifyRef = React.useRef<Map<string, Promise<AccountResolutionResponse | null>>>(
    new Map()
  );

  const verifyUnifiedAccount = useCallback(
    async (user: User, forceTokenRefresh = false): Promise<AccountResolutionResponse | null> => {
      const dedupeKey = `${user.uid}:${forceTokenRefresh ? 'refresh' : 'std'}`;
      const existing = inFlightVerifyRef.current.get(dedupeKey);
      if (existing) {
        return existing;
      }

      const run = (async (): Promise<AccountResolutionResponse | null> => {
      try {
        let resolved: AccountResolutionResponse;
        try {
          resolved = await resolveAccountBackend(forceTokenRefresh);
        } catch (firstErr) {
          const isTransient =
            firstErr instanceof ApiError &&
            (firstErr.status === 429 || firstErr.status === 503 || firstErr.status === 504);
          if (!isTransient) {
            throw firstErr;
          }
          await new Promise((r) => setTimeout(r, 500));
          resolved = await resolveAccountBackend(forceTokenRefresh);
        }
        setResolvedRole(resolved.role);
        setResolvedRedirect(resolved.redirectTo || null);

        if (resolved.success && (resolved.role === 'super_admin' || resolved.role === 'staff')) {
          const profile = resolved.profile as AdminUser;
          if (!isProfileAccessActive(profile)) {
            setAdminProfile(null);
            setUserProfile(null);
            setClientProfile(null);
            setAccountStatusInfo({
              role: resolved.role,
              status: profile.status,
              verificationStatus: profile.verificationStatus,
              accessStatus: profile.accessStatus,
              rejectionReason: profile.rejectionReason,
              department: profile.primaryDepartment,
              adminRole: profile.role,
            });
            setAuthError('Your account is awaiting administrator verification or activation.');
            return resolved;
          }
          setAdminProfile(profile);
          setUserProfile(null);
          setClientProfile(null);
          setAccountStatusInfo(null);
          setAuthError(null);
          return resolved;
        }

        if (resolved.success && (resolved.role === 'client' || resolved.role === 'worker')) {
          setAdminProfile(null);
          setUserProfile((resolved.profile as UserAccount) || null);
          setClientProfile(resolved.clientProfile || null);
          setAccountStatusInfo(null);
          setAuthError(null);
          return resolved;
        }

        // Non-active or unregistered account states
        setAdminProfile(null);
        setUserProfile(null);
        setClientProfile(null);
        const profObj = (resolved.profile || {}) as Record<string, unknown>;
        setAccountStatusInfo({
          role: resolved.role,
          status: resolved.accountStatus || String(profObj.status || 'unregistered'),
          canonicalStatus:
            resolved.canonicalStatus ||
            (typeof profObj.accountStatus === 'string' ? profObj.accountStatus : undefined),
          requestedAccountType:
            resolved.requestedAccountType ||
            (typeof profObj.requestedAccountType === 'string'
              ? profObj.requestedAccountType
              : typeof profObj.accountType === 'string'
              ? profObj.accountType
              : undefined),
          registrationDate:
            resolved.registrationDate ||
            (typeof profObj.registrationDate === 'string'
              ? profObj.registrationDate
              : typeof profObj.createdAt === 'string'
              ? profObj.createdAt
              : undefined),
          verificationStatus: resolved.verificationStatus,
          accessStatus: resolved.accessStatus,
          rejectionReason:
            resolved.rejectionReason ||
            (typeof profObj.rejectionReason === 'string' ? profObj.rejectionReason : undefined),
          reviewReason:
            resolved.reviewReason ||
            (typeof profObj.reviewReason === 'string' ? profObj.reviewReason : undefined),
          infoRequestMessage:
            resolved.infoRequestMessage ||
            (typeof profObj.infoRequestMessage === 'string' ? profObj.infoRequestMessage : undefined),
          infoResponseMessage:
            resolved.infoResponseMessage ||
            (typeof profObj.infoResponseMessage === 'string' ? profObj.infoResponseMessage : undefined),
          department:
            resolved.department ||
            (typeof profObj.primaryDepartment === 'string'
              ? profObj.primaryDepartment
              : undefined),
          adminRole: typeof profObj.role === 'string' ? profObj.role : undefined,
          emailVerified: resolved.emailVerified,
        });
        setAuthError(resolved.error || null);
        return resolved;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        const errCode =
          err instanceof ApiError && typeof err.data.code === 'string' ? err.data.code : undefined;
        const correlationId =
          err instanceof ApiError && typeof err.data.correlationId === 'string'
            ? err.data.correlationId
            : undefined;

        // Direct Firestore fallback if API is momentarily unavailable/restarting.
        // Each doc lookup MUST be isolated: for non-admin clients/workers, reading
        // a non-existent admin_users/{uid} throws permission-denied in Firestore Rules.
        try {
          const adminSnap = await getDoc(doc(db, 'admin_users', user.uid)).catch(() => null);
          if (adminSnap && adminSnap.exists()) {
            const docData = adminSnap.data() as AdminUser;
            const role: UnifiedRole = docData.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff';
            setResolvedRole(role);
            if (!user.emailVerified) {
              setAdminProfile(null);
              setUserProfile(null);
              setClientProfile(null);
              setAccountStatusInfo({
                role,
                status: 'email_unverified',
                department: docData.primaryDepartment,
                adminRole: docData.role,
                emailVerified: false,
              });
              setAuthError('Verify your email address before accessing administrator or staff workspaces.');
              return null;
            }
            if (isProfileAccessActive(docData)) {
              setAdminProfile(docData);
              setUserProfile(null);
              setClientProfile(null);
              setAccountStatusInfo(null);
              setAuthError(null);
              setResolvedRedirect(
                role === 'super_admin'
                  ? '/control-centre'
                  : `/staff/${docData.primaryDepartment || 'user_management'}`
              );
              return null;
            }
            setAdminProfile(null);
            setAccountStatusInfo({
              role,
              status: docData.status,
              verificationStatus: docData.verificationStatus,
              accessStatus: docData.accessStatus,
              rejectionReason: docData.rejectionReason,
              department: docData.primaryDepartment,
              adminRole: docData.role,
            });
            setAuthError(msg || 'Your staff account is not active.');
            return null;
          }

          const userSnap = await getDoc(doc(db, 'users', user.uid)).catch(() => null);
          if (userSnap && userSnap.exists()) {
            const userData = userSnap.data() as UserAccount;
            const role: UnifiedRole = userData.accountType === 'client' ? 'client' : 'worker';
            setResolvedRole(role);
            if (!user.emailVerified) {
              setAdminProfile(null);
              setUserProfile(null);
              setClientProfile(null);
              setAccountStatusInfo({
                role,
                status: 'email_unverified',
                emailVerified: false,
              });
              setAuthError('Please verify your email address before accessing your workspace.');
              return null;
            }
            const rawAcctStatus = String(userData.accountStatus || '').toUpperCase();
            const isApproved =
              userData.status === 'active' &&
              (!rawAcctStatus || rawAcctStatus === 'ACTIVE' || rawAcctStatus === 'APPROVED');
            if (isApproved) {
              const nowIso = new Date().toISOString();
              const syncedUser: UserAccount =
                userData.verificationStatus === 'pending'
                  ? { ...userData, verificationStatus: 'verified' as const, updatedAt: nowIso }
                  : userData;
              if (userData.verificationStatus === 'pending') {
                void updateDoc(doc(db, 'users', user.uid), {
                  verificationStatus: 'verified',
                  updatedAt: nowIso,
                }).catch(() => undefined);
              }
              setAdminProfile(null);
              setUserProfile(syncedUser);
              if (role === 'client' || userData.accountType === 'hybrid') {
                const clientSnap = await getDoc(doc(db, 'clients', user.uid)).catch(() => null);
                setClientProfile(clientSnap?.exists() ? (clientSnap.data() as ClientAccount) : null);
              }
              setAccountStatusInfo(null);
              setAuthError(null);
              setResolvedRedirect(role === 'client' ? '/client/dashboard' : '/worker/dashboard');
              return null;
            }
            const rawStatusLower = String(userData.status || '').toLowerCase();
            const derivedCanonical =
              rawAcctStatus === 'INFO_REQUESTED'
                ? 'INFO_REQUESTED'
                : rawAcctStatus === 'RESTRICTED' || rawStatusLower === 'restricted'
                ? 'RESTRICTED'
                : rawAcctStatus === 'REJECTED' || rawStatusLower === 'banned' || rawStatusLower === 'rejected'
                ? 'REJECTED'
                : rawAcctStatus === 'SUSPENDED' || rawStatusLower === 'suspended'
                ? 'SUSPENDED'
                : rawAcctStatus === 'PENDING_VERIFICATION' || rawStatusLower === 'pending_verification'
                ? 'PENDING_VERIFICATION'
                : rawAcctStatus === 'PENDING_APPROVAL'
                ? 'PENDING_APPROVAL'
                : 'PENDING_REVIEW';
            setAdminProfile(null);
            setUserProfile(null);
            setClientProfile(null);
            setAccountStatusInfo({
              role,
              status: derivedCanonical,
              canonicalStatus: derivedCanonical,
              requestedAccountType: userData.requestedAccountType || userData.accountType,
              registrationDate: userData.registrationDate || userData.createdAt,
              verificationStatus: userData.verificationStatus,
              rejectionReason: userData.rejectionReason,
              reviewReason: userData.reviewReason,
              infoRequestMessage: userData.infoRequestMessage,
              infoResponseMessage: userData.infoResponseMessage,
              emailVerified: user.emailVerified,
            });
            setAuthError(
              derivedCanonical === 'PENDING_VERIFICATION'
                ? 'Your account is awaiting email or identity verification before workspace access is enabled.'
                : derivedCanonical === 'PENDING_APPROVAL' || derivedCanonical === 'PENDING_REVIEW'
                ? 'Your registration has been received and is pending administrator approval before workspace access is enabled.'
                : derivedCanonical === 'INFO_REQUESTED'
                ? 'An administrator requested additional information before approving your account.'
                : derivedCanonical === 'RESTRICTED'
                ? 'Your account currently has limited access while under review. Contact SWAS TASKS support for details.'
                : derivedCanonical === 'REJECTED'
                ? 'Your account registration was not approved by administration.'
                : 'Your account is currently suspended. Contact SWAS TASKS support for assistance.'
            );
            return null;
          }
        } catch {
          // ignore fallback error
        }

        setResolvedRole(null);
        setResolvedRedirect(null);
        setAdminProfile(null);
        setUserProfile(null);
        setClientProfile(null);
        setAccountStatusInfo({
          status: 'connection_error',
          canonicalStatus: 'CONNECTION_ERROR',
          emailVerified: user.emailVerified,
          errorCode: errCode,
          correlationId,
        });
        const baseError = msg || 'Unable to reach the authorization server. Please retry.';
        setAuthError(
          errCode ? `${baseError} [${errCode}]` : baseError
        );
        return null;
      }
      })();

      inFlightVerifyRef.current.set(dedupeKey, run);
      try {
        return await run;
      } finally {
        if (inFlightVerifyRef.current.get(dedupeKey) === run) {
          inFlightVerifyRef.current.delete(dedupeKey);
        }
      }
    },
    []
  );

  const refreshProfile = useCallback(async (): Promise<AccountResolutionResponse | null> => {
    if (auth.currentUser) {
      await auth.currentUser.reload().catch(() => undefined);
      return verifyUnifiedAccount(auth.currentUser, true);
    }
    return null;
  }, [verifyUnifiedAccount]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setLoading(true);
      setFirebaseUser(user);
      if (user) {
        setSessionExpired(false);
        await verifyUnifiedAccount(user);
      } else {
        setResolvedRole(null);
        setResolvedRedirect(null);
        setAdminProfile(null);
        setUserProfile(null);
        setClientProfile(null);
        setAccountStatusInfo(null);
        clearGmailConnection();
        clearDriveConnection();
      }
      setLoading(false);
    });
    return () => unsub();
  }, [verifyUnifiedAccount]);

  // Real-time account & subaccount status/permission synchronization
  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;
    const unsubs: Array<() => void> = [];

    if (resolvedRole === 'super_admin' || resolvedRole === 'staff') {
      unsubs.push(
        onSnapshot(
          doc(db, 'admin_users', uid),
          (snap) => {
            if (!snap.exists()) return;
            const docData = snap.data() as AdminUser;
            const role: UnifiedRole = docData.role === 'SUPER_ADMIN' ? 'super_admin' : 'staff';
            setResolvedRole(role);
            if (!firebaseUser.emailVerified) return;
            if (isProfileAccessActive(docData)) {
              setAdminProfile(docData);
              setAccountStatusInfo(null);
              setAuthError(null);
              setResolvedRedirect(
                role === 'super_admin'
                  ? '/control-centre'
                  : `/staff/${docData.primaryDepartment || 'user_management'}`
              );
            } else {
              setAdminProfile(null);
              setAccountStatusInfo({
                role,
                status: docData.status,
                verificationStatus: docData.verificationStatus,
                accessStatus: docData.accessStatus,
                rejectionReason: docData.rejectionReason,
                department: docData.primaryDepartment,
                adminRole: docData.role,
                emailVerified: firebaseUser.emailVerified,
              });
              setAuthError('Your administrator or staff account status or access permissions changed.');
            }
          },
          () => {
            // keep existing session state if listener temporarily disconnects
          }
        )
      );
    }

    if (resolvedRole === 'client' || resolvedRole === 'worker' || resolvedRole === null) {
      unsubs.push(
        onSnapshot(
          doc(db, 'users', uid),
          (snap) => {
            if (!snap.exists()) return;
            const userData = snap.data() as UserAccount;
            const role: UnifiedRole = userData.accountType === 'client' ? 'client' : 'worker';
            setResolvedRole(role);
            if (!firebaseUser.emailVerified) return;

            const rawAcctStatus = String(userData.accountStatus || '').toUpperCase();
            const isApproved =
              userData.status === 'active' &&
              (!rawAcctStatus || rawAcctStatus === 'ACTIVE' || rawAcctStatus === 'APPROVED');

            if (isApproved) {
              setUserProfile(userData);
              setAccountStatusInfo(null);
              setAuthError(null);
              setResolvedRedirect(role === 'client' ? '/client/dashboard' : '/worker/dashboard');
            } else {
              const rawStatusLower = String(userData.status || '').toLowerCase();
              const derivedCanonical: CanonicalAccountReviewStatus =
                rawAcctStatus === 'INFO_REQUESTED'
                  ? 'INFO_REQUESTED'
                  : rawAcctStatus === 'RESTRICTED' || rawStatusLower === 'restricted'
                  ? 'RESTRICTED'
                  : rawAcctStatus === 'REJECTED' || rawStatusLower === 'banned' || rawStatusLower === 'rejected'
                  ? 'REJECTED'
                  : rawAcctStatus === 'SUSPENDED' || rawStatusLower === 'suspended'
                  ? 'SUSPENDED'
                  : rawAcctStatus === 'PENDING_VERIFICATION' || rawStatusLower === 'pending_verification'
                  ? 'PENDING_VERIFICATION'
                  : rawAcctStatus === 'PENDING_APPROVAL'
                  ? 'PENDING_APPROVAL'
                  : 'PENDING_REVIEW';
              setUserProfile(null);
              setAccountStatusInfo({
                role,
                status: derivedCanonical,
                canonicalStatus: derivedCanonical,
                requestedAccountType: userData.requestedAccountType || userData.accountType,
                registrationDate: userData.registrationDate || userData.createdAt,
                verificationStatus: userData.verificationStatus,
                rejectionReason: userData.rejectionReason,
                reviewReason: userData.reviewReason,
                infoRequestMessage: userData.infoRequestMessage,
                infoResponseMessage: userData.infoResponseMessage,
                emailVerified: firebaseUser.emailVerified,
              });
            }
          },
          () => {
            // keep existing session state if listener temporarily disconnects
          }
        )
      );
    }

    if (resolvedRole === 'client' || userProfile?.accountType === 'hybrid') {
      unsubs.push(
        onSnapshot(
          doc(db, 'clients', uid),
          (snap) => {
            if (!snap.exists()) return;
            setClientProfile(snap.data() as ClientAccount);
          },
          () => {
            // keep existing clientProfile if listener temporarily disconnects
          }
        )
      );
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [firebaseUser, resolvedRole, userProfile?.accountType]);

  // Idle session expiration monitor
  useEffect(() => {
    if (!firebaseUser) return;
    let timer = window.setTimeout(() => {
      setSessionExpired(true);
      void signOut(auth);
    }, SESSION_IDLE_MS);

    const resetTimer = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setSessionExpired(true);
        void signOut(auth);
      }, SESSION_IDLE_MS);
    };

    const events: (keyof WindowEventMap)[] = ['mousemove', 'keydown', 'click', 'scroll'];
    for (const evt of events) {
      window.addEventListener(evt, resetTimer, { passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const evt of events) {
        window.removeEventListener(evt, resetTimer);
      }
    };
  }, [firebaseUser]);

  const signInWithGoogle = useCallback(
    async (rememberMe = true): Promise<AccountResolutionResponse | null> => {
      setAuthError(null);
      setSessionExpired(false);
      await setPersistence(
        auth,
        rememberMe ? browserLocalPersistence : browserSessionPersistence
      ).catch(() => undefined);

      const provider = createBasicGoogleAuthProvider();
      try {
        const cred = await signInWithPopup(auth, provider);
        return await verifyUnifiedAccount(cred.user);
      } catch (err) {
        const friendly = formatGoogleAuthError(err);
        setAuthError(friendly);
        throw new Error(friendly);
      }
    },
    [verifyUnifiedAccount]
  );

  const signInWithEmail = useCallback(
    async (
      email: string,
      password: string,
      rememberMe = true
    ): Promise<AccountResolutionResponse | null> => {
      setAuthError(null);
      setSessionExpired(false);

      const lockCheck = await apiFetch<{ locked: boolean; lockedUntil?: string }>(
        '/api/v1/auth/log-attempt',
        {
          method: 'POST',
          body: JSON.stringify({ email, outcome: 'check' }),
        }
      ).catch(() => ({ locked: false, lockedUntil: undefined }));

      if (lockCheck.locked) {
        const msg = `Account verification temporarily locked due to repeated failed attempts until ${
          lockCheck.lockedUntil || 'later'
        }.`;
        setAuthError(msg);
        throw new Error(msg);
      }

      try {
        await setPersistence(
          auth,
          rememberMe ? browserLocalPersistence : browserSessionPersistence
        ).catch(() => undefined);
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        return await verifyUnifiedAccount(cred.user);
      } catch (err) {
        await apiFetch('/api/v1/auth/log-attempt', {
          method: 'POST',
          body: JSON.stringify({ email, outcome: 'failed' }),
        }).catch(() => undefined);

        const raw = err instanceof Error ? err.message : String(err);
        if (raw.includes('auth/operation-not-allowed')) {
          const guidance =
            'Email/Password sign-in is not yet enabled in the Firebase Console (Authentication → Sign-in method). Enable Email/Password in Firebase Console or use Google Sign-In.';
          setAuthError(guidance);
          throw new Error(guidance);
        }
        if (raw.includes('auth/user-disabled')) {
          const friendly =
            'This account has been disabled in Firebase Authentication. Contact SWAS TASKS support for assistance.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        if (raw.includes('auth/too-many-requests')) {
          const friendly =
            'Too many sign-in attempts. Please wait a few minutes or reset your password.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        if (
          raw.includes('auth/invalid-credential') ||
          raw.includes('auth/wrong-password') ||
          raw.includes('auth/user-not-found')
        ) {
          const friendly = 'Invalid email address or password. Please verify your credentials.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        setAuthError(raw);
        throw err;
      }
    },
    [verifyUnifiedAccount]
  );

  const registerFirebaseEmail = useCallback(
    async (
      email: string,
      password: string
    ): Promise<{ user: User; verificationEmailSent: boolean; verificationEmailError?: string }> => {
      setAuthError(null);
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        let verificationEmailSent = false;
        let verificationEmailError: string | undefined;
        try {
          await sendVerificationEmailSafely(cred.user, {
            continueUrl: getAuthContinueUrl('/'),
            bypassCooldown: true,
          });
          verificationEmailSent = true;
        } catch (sendErr) {
          verificationEmailError =
            sendErr instanceof Error
              ? sendErr.message
              : 'Account created, but we could not dispatch the verification email immediately. Click Resend Verification Email below.';
        }
        return {
          user: cred.user,
          verificationEmailSent,
          verificationEmailError,
        };
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.includes('auth/operation-not-allowed')) {
          const guidance =
            'Email/Password sign-up is not yet enabled in the Firebase Console (Authentication → Sign-in method). Enable Email/Password in Firebase Console or register with Google.';
          setAuthError(guidance);
          throw new Error(guidance);
        }
        if (raw.includes('auth/email-already-in-use')) {
          const friendly =
            'This email address is already registered. Please sign in on the Login portal.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        if (raw.includes('auth/weak-password')) {
          const friendly = 'Password is too weak. Please enter at least 8 characters.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        if (raw.includes('auth/invalid-email')) {
          const friendly = 'Please enter a valid email address.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        if (raw.includes('auth/too-many-requests')) {
          const friendly = 'Too many registration requests. Please wait a few minutes and try again.';
          setAuthError(friendly);
          throw new Error(friendly);
        }
        setAuthError(raw);
        throw err;
      }
    },
    []
  );

  const resendVerificationEmail = useCallback(
    async (options?: { continueUrl?: string; user?: User | null }) => {
      const targetUser = options?.user ?? auth.currentUser;
      if (!targetUser) {
        throw new Error('Sign in to your account first to request a fresh verification email.');
      }
      await targetUser.reload().catch(() => undefined);
      if (targetUser.emailVerified) {
        await verifyUnifiedAccount(targetUser, true);
        throw new Error('Your email address is already verified. Refreshing your session now.');
      }
      await sendVerificationEmailSafely(targetUser, {
        continueUrl: options?.continueUrl || getAuthContinueUrl('/'),
      });
    },
    [verifyUnifiedAccount]
  );

  const sendResetEmail = useCallback(async (email: string) => {
    setAuthError(null);
    const normalized = email.trim();
    try {
      await sendPasswordResetEmail(auth, normalized, {
        url: getAuthContinueUrl('/login'),
        handleCodeInApp: false,
      });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (
        raw.includes('auth/unauthorized-continue-uri') ||
        raw.includes('auth/invalid-continue-uri')
      ) {
        await sendPasswordResetEmail(auth, normalized);
        return;
      }
      if (raw.includes('auth/invalid-email')) {
        const friendly = 'Please enter a valid email address for password reset.';
        setAuthError(friendly);
        throw new Error(friendly);
      }
      if (raw.includes('auth/too-many-requests')) {
        const friendly = 'Too many password reset requests. Please wait a few minutes and try again.';
        setAuthError(friendly);
        throw new Error(friendly);
      }
      setAuthError(raw);
      throw err;
    }
  }, []);

  const requestEmailChange = useCallback(async (newEmail: string, currentPassword?: string) => {
    const user = auth.currentUser;
    if (!user) {
      throw new Error('You must be signed in to update your email address.');
    }
    const cleanEmail = newEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid replacement email address.');
    }
    if ((user.email || '').toLowerCase() === cleanEmail) {
      throw new Error('The new email address must differ from your current email address.');
    }

    const sendChangeVerification = async () => {
      try {
        await verifyBeforeUpdateEmail(user, cleanEmail, {
          url: getAuthContinueUrl('/'),
          handleCodeInApp: false,
        });
      } catch (innerErr) {
        const raw = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if (
          raw.includes('auth/unauthorized-continue-uri') ||
          raw.includes('auth/invalid-continue-uri')
        ) {
          await verifyBeforeUpdateEmail(user, cleanEmail);
          return;
        }
        throw innerErr;
      }
    };

    try {
      await sendChangeVerification();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('auth/requires-recent-login')) {
        if (currentPassword && user.email) {
          const credential = EmailAuthProvider.credential(user.email, currentPassword);
          await reauthenticateWithCredential(user, credential);
          await sendChangeVerification();
        } else if (user.providerData.some((p) => p.providerId === 'google.com')) {
          await reauthenticateWithPopup(
            user,
            createBasicGoogleAuthProvider(user.email || undefined)
          );
          await sendChangeVerification();
        } else {
          throw new Error(
            'For security reasons, enter your current password below to confirm your identity before changing your email.'
          );
        }
      } else if (raw.includes('auth/email-already-in-use')) {
        throw new Error('That email address is already registered to another SWAS TASKS account.');
      } else if (raw.includes('auth/invalid-email')) {
        throw new Error('Please enter a valid email address.');
      } else {
        throw err;
      }
    }

    try {
      await apiFetch('/api/v1/public/security-event', {
        method: 'POST',
        body: JSON.stringify({
          eventType: 'email_change',
          newEmail: cleanEmail,
        }),
      });
    } catch {
      // Non-blocking audit/notification email trigger
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    setResolvedRole(null);
    setResolvedRedirect(null);
    setAdminProfile(null);
    setUserProfile(null);
    setClientProfile(null);
    setAccountStatusInfo(null);
    try {
      window.localStorage.removeItem('swas_admin_last_route');
    } catch {
      // ignore storage failure
    }
    await disconnectOfficialGmailAccount();
    await disconnectGoogleDriveAccount();
    await signOut(auth);
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const profileActive = isProfileAccessActive(adminProfile);

  const isSuperAdmin = Boolean(
    profileActive && adminProfile && adminProfile.role === 'SUPER_ADMIN'
  );

  const primaryDepartment: EightDepartmentId | null =
    profileActive &&
    adminProfile &&
    adminProfile.primaryDepartment &&
    adminProfile.primaryDepartment !== 'all'
      ? adminProfile.primaryDepartment
      : profileActive &&
        adminProfile &&
        adminProfile.role !== 'SUPER_ADMIN' &&
        adminProfile.departments[0] &&
        adminProfile.departments[0] !== 'overview' &&
        adminProfile.departments[0] !== 'staff_management' &&
        adminProfile.departments[0] !== 'system_health' &&
        adminProfile.departments[0] !== 'support_announcements'
      ? (adminProfile.departments[0] as EightDepartmentId)
      : null;

  const hasEmailPermission = useCallback(
    (perm: EmailPermission) => {
      if (!adminProfile || !isProfileAccessActive(adminProfile)) return false;
      if (adminProfile.role === 'SUPER_ADMIN') return true;
      const acts = adminProfile.actions || [];
      const hasExplicitEmailKeys = acts.some((a) => String(a).startsWith('email.'));
      if (hasExplicitEmailKeys) {
        return acts.includes(perm);
      }
      if (perm === 'email.view' || perm === 'email.view_reports') {
        return acts.includes('view') || acts.includes('read') || acts.includes('manage');
      }
      if (perm === 'email.compose' || perm === 'email.send') {
        return (
          acts.includes('create') ||
          acts.includes('edit') ||
          acts.includes('update') ||
          acts.includes('manage')
        );
      }
      if (perm === 'email.retry_failed') {
        return acts.includes('edit') || acts.includes('update') || acts.includes('manage');
      }
      if (perm === 'email.schedule') {
        return acts.includes('manage');
      }
      if (perm === 'email.manage_templates' || perm === 'email.manage_settings') {
        return (
          primaryDepartment === 'platform_settings' &&
          (acts.includes('edit') || acts.includes('update') || acts.includes('manage'))
        );
      }
      return false;
    },
    [adminProfile, primaryDepartment]
  );

  const hasDepartment = useCallback(
    (dept: DepartmentId) => {
      if (!adminProfile || !isProfileAccessActive(adminProfile)) return false;
      if (adminProfile.role === 'SUPER_ADMIN') return true;
      if (dept === 'email_centre') {
        return hasEmailPermission('email.view');
      }
      if (
        dept === 'overview' ||
        dept === 'staff_management' ||
        dept === 'system_health' ||
        dept === 'support_announcements'
      ) {
        return false;
      }
      if (primaryDepartment) {
        return dept === primaryDepartment;
      }
      return adminProfile.departments.includes(dept);
    },
    [adminProfile, primaryDepartment, hasEmailPermission]
  );

  const hasJobPermission = useCallback(
    (perm: JobPermission) => {
      if (!adminProfile || !isProfileAccessActive(adminProfile)) return false;
      if (adminProfile.role === 'SUPER_ADMIN') return true;
      const acts = adminProfile.actions || [];
      if (acts.includes(perm)) return true;

      if (perm === 'job.create') {
        return (
          primaryDepartment === 'task_monitoring' &&
          (acts.includes('create') || acts.includes('manage'))
        );
      }
      if (perm === 'job.edit') {
        return (
          primaryDepartment === 'task_monitoring' &&
          (acts.includes('edit') || acts.includes('update') || acts.includes('approve') || acts.includes('manage'))
        );
      }
      if (perm === 'job.fund' || perm === 'job.pay') {
        return (
          primaryDepartment === 'finance_control' &&
          (acts.includes('approve') || acts.includes('manage'))
        );
      }
      if (perm === 'job.allocate') {
        return (
          primaryDepartment === 'bids_assignments' &&
          (acts.includes('create') || acts.includes('edit') || acts.includes('update') || acts.includes('manage'))
        );
      }
      if (perm === 'job.supervise') {
        return (
          primaryDepartment === 'bids_assignments' &&
          (acts.includes('edit') || acts.includes('update') || acts.includes('approve') || acts.includes('manage'))
        );
      }
      if (perm === 'job.approve') {
        return (
          primaryDepartment === 'bids_assignments' &&
          (acts.includes('approve') || acts.includes('manage'))
        );
      }
      return false;
    },
    [adminProfile, primaryDepartment]
  );

  const hasFinancePermission = useCallback(
    (perm: FinancePermission) => {
      if (!adminProfile || !isProfileAccessActive(adminProfile)) return false;
      if (adminProfile.role === 'SUPER_ADMIN') return true;
      const acts = adminProfile.actions || [];
      if (acts.includes(perm)) return true;

      if (primaryDepartment !== 'finance_control' && !adminProfile.departments.includes('finance_control')) {
        return false;
      }

      if (perm === 'finance.view') {
        return acts.includes('view') || acts.includes('read') || acts.includes('manage');
      }
      if (perm === 'finance.review') {
        return acts.includes('edit') || acts.includes('update') || acts.includes('approve') || acts.includes('reject') || acts.includes('manage');
      }
      if (perm === 'finance.approve') {
        return acts.includes('approve') || acts.includes('manage');
      }
      if (perm === 'finance.reject') {
        return acts.includes('reject') || acts.includes('manage');
      }
      if (perm === 'finance.escalate') {
        return acts.includes('edit') || acts.includes('approve') || acts.includes('manage');
      }
      if (perm === 'finance.export') {
        return acts.includes('export') || acts.includes('manage');
      }
      return false;
    },
    [adminProfile, primaryDepartment]
  );

  const hasAction = useCallback(
    (action: AdminAction) => {
      if (!adminProfile || !isProfileAccessActive(adminProfile)) return false;
      if (adminProfile.role === 'SUPER_ADMIN') return true;
      if (String(action).startsWith('email.')) {
        return hasEmailPermission(action as EmailPermission);
      }
      if (String(action).startsWith('job.')) {
        return hasJobPermission(action as JobPermission);
      }
      if (String(action).startsWith('finance.')) {
        return hasFinancePermission(action as FinancePermission);
      }
      const acts = adminProfile.actions || [];
      if (acts.includes('manage')) return true;
      if (action === 'view' || action === 'read') {
        return acts.includes('view') || acts.includes('read');
      }
      if (action === 'edit' || action === 'update') {
        return acts.includes('edit') || acts.includes('update');
      }
      return acts.includes(action);
    },
    [adminProfile, hasEmailPermission, hasJobPermission, hasFinancePermission]
  );

  const canManageStaff = Boolean(
    isSuperAdmin ||
      (profileActive &&
        adminProfile &&
        primaryDepartment === 'user_management' &&
        adminProfile.actions?.includes('manage'))
  );

  const isHybridAccount = Boolean(userProfile?.accountType === 'hybrid');

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        resolvedRole,
        resolvedRedirect,
        adminProfile,
        userProfile,
        clientProfile,
        accountStatusInfo,
        isSuperAdmin,
        isHybridAccount,
        canManageStaff,
        primaryDepartment,
        loading,
        authError,
        sessionExpired,
        signInWithGoogle,
        signInWithEmail,
        registerFirebaseEmail,
        resendVerificationEmail,
        sendResetEmail,
        requestEmailChange,
        refreshProfile,
        logout,
        clearAuthError,
        hasDepartment,
        hasAction,
        hasEmailPermission,
        hasJobPermission,
        hasFinancePermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
