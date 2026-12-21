import { isApprovedAccountDoc, resolveCanonicalAccountStatus } from './workflowEngine.ts';

export type AllocationRole = 'client' | 'worker';
export type AccountSourceCollection = 'users' | 'clients';

export interface EligibleAccountSummary {
  uid: string;
  email: string;
  fullName: string;
  username: string;
  accountType: 'client' | 'worker' | 'hybrid';
  status: string;
  accountStatus: string;
  verificationStatus: string;
  emailVerified: boolean;
  source: AccountSourceCollection;
  activeAllocationCount?: number;
  availabilityStatus?: 'available' | 'allocated' | 'unavailable' | 'suspended';
  eligible?: boolean;
  ineligibilityReason?: string;
}

const DISALLOWED_STATUS_LABELS: Record<string, string> = {
  pending: 'pending review',
  pending_verification: 'pending verification',
  pending_approval: 'pending approval',
  pending_review: 'pending review',
  suspended: 'suspended',
  restricted: 'restricted',
  rejected: 'rejected',
  banned: 'banned',
  deactivated: 'deactivated',
  inactive: 'inactive',
  recovery_requested: 'in account recovery',
};

function deriveUsername(doc: Record<string, unknown>, email: string, uid: string): string {
  const explicit = typeof doc.username === 'string' ? doc.username.trim() : '';
  if (explicit) return explicit.replace(/^@+/, '').toLowerCase();
  if (email && email.includes('@')) {
    return email.split('@')[0].trim().toLowerCase();
  }
  return uid;
}

function normalizeAccountType(
  doc: Record<string, unknown>,
  source: AccountSourceCollection
): 'client' | 'worker' | 'hybrid' | '' {
  const raw = String(doc.accountType || doc.role || '').trim().toLowerCase();
  if (raw === 'hybrid') return 'hybrid';
  if (raw === 'client') return 'client';
  if (raw === 'worker') return 'worker';
  if (source === 'clients') return 'client';
  return '';
}

/**
 * Returns a human-readable reason why an account cannot be allocated for the given role,
 * or null when the account satisfies every verification, approval, active, and role check.
 */
export function getAllocationIneligibilityReason(
  doc: Record<string, unknown> | null | undefined,
  role: AllocationRole,
  source: AccountSourceCollection = 'users'
): string | null {
  if (!doc) {
    return `Selected ${role} account does not exist.`;
  }

  if (doc.authDisabled === true) {
    return `Selected ${role} account login is disabled.`;
  }

  const rawStatus = String(doc.status || '').trim().toLowerCase();
  if (rawStatus !== 'active') {
    const label = DISALLOWED_STATUS_LABELS[rawStatus] || (rawStatus || 'inactive');
    return `Selected ${role} account is not active (status: ${label}).`;
  }

  if (!isApprovedAccountDoc(doc)) {
    const canonical = resolveCanonicalAccountStatus(doc);
    return `Selected ${role} account has not completed approval (accountStatus: ${canonical}).`;
  }

  const rawVerificationStatus = String(doc.verificationStatus || '').trim().toLowerCase();
  if (rawVerificationStatus === 'rejected') {
    return `Selected ${role} account verification was rejected.`;
  }

  const hasVerifiedEmail = doc.emailVerified === true || rawVerificationStatus === 'verified';
  if (!hasVerifiedEmail) {
    const verifLabel = rawVerificationStatus || 'unverified';
    return `Selected ${role} account email is not verified (verificationStatus: ${verifLabel}).`;
  }

  const accountType = normalizeAccountType(doc, source);
  if (role === 'client') {
    if (accountType !== 'client' && accountType !== 'hybrid') {
      return 'Selected account is not a client or hybrid account.';
    }
  } else {
    if (accountType !== 'worker' && accountType !== 'hybrid') {
      return 'Selected account is not a worker or hybrid account.';
    }
  }

  return null;
}

export function isEligibleForAllocation(
  doc: Record<string, unknown> | null | undefined,
  role: AllocationRole,
  source: AccountSourceCollection = 'users'
): boolean {
  return getAllocationIneligibilityReason(doc, role, source) === null;
}

export function toEligibleAccountSummary(
  doc: Record<string, unknown>,
  role: AllocationRole,
  source: AccountSourceCollection = 'users'
): EligibleAccountSummary {
  const uid = String(doc.uid || doc.ownerUid || doc.clientId || doc.id || '').trim();
  const email = String(doc.email || '').trim().toLowerCase();
  const fullName = String(
    doc.fullName || doc.name || doc.companyName || doc.businessName || email || uid
  ).trim();
  const username = deriveUsername(doc, email, uid);
  const rawType = normalizeAccountType(doc, source);
  const accountType: 'client' | 'worker' | 'hybrid' =
    rawType === 'hybrid'
      ? 'hybrid'
      : rawType === 'client' || rawType === 'worker'
      ? rawType
      : role;
  const rawVerif = String(doc.verificationStatus || '').trim().toLowerCase();
  const emailVerified = doc.emailVerified === true || rawVerif === 'verified';
  const verificationStatus = rawVerif || (emailVerified ? 'verified' : 'unverified');

  return {
    uid,
    email,
    fullName,
    username,
    accountType,
    status: String(doc.status || '').trim().toLowerCase(),
    accountStatus: resolveCanonicalAccountStatus(doc),
    verificationStatus,
    emailVerified,
    source,
  };
}

export function matchesAccountSearch(summary: EligibleAccountSummary, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const qNoAt = q.startsWith('@') ? q.slice(1) : q;
  return (
    summary.fullName.toLowerCase().includes(q) ||
    summary.email.toLowerCase().includes(q) ||
    summary.username.toLowerCase().includes(qNoAt) ||
    summary.uid.toLowerCase().includes(q)
  );
}
