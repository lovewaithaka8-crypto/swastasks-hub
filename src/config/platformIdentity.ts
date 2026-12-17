export const OFFICIAL_PLATFORM_NAME = 'SWAS TASKS';
export const OFFICIAL_PLATFORM_SLOGAN = 'Work Smart. Earn with Confidence.';
export const OFFICIAL_PLATFORM_URL = 'https://swastasks-hub.vercel.app';
export const OFFICIAL_PUBLIC_URL = 'https://swas-tasks-org.vercel.app';
export const OFFICIAL_PLATFORM_EMAIL = 'sswastasksorg@gmail.com';
export const OFFICIAL_SENDER_DISPLAY_NAME = 'SWAS TASKS | Automated Notifications';
export const OFFICIAL_REPLY_TO_EMAIL = 'sswastasksorg@gmail.com';

export const EMAIL_THEME_COLORS = {
  headerDarkBg: '#050A12',
  headerSlateBg: '#080F1B',
  headerCardBg: '#0D1726',
  ctaEmerald: '#00D98B',
  accentPurple: '#8B5CF6',
  accentBlue: '#38BDF8',
  outerBodyBg: '#F3F6F9',
  innerCardBg: '#FFFFFF',
  primaryText: '#101828',
  secondaryText: '#667085',
  borderLight: '#E2E8F0',
  softSurface: '#F8FAFC',
} as const;

export function resolveCanonicalAppBase(): string {
  return OFFICIAL_PLATFORM_URL.replace(/\/+$/, '');
}

const TRUSTED_EXTERNAL_AUTH_ORIGINS = new Set([
  'https://swastasks-hub.vercel.app',
  'https://www.swastasks-hub.vercel.app',
  'https://swas-tasks-org.vercel.app',
  'https://www.swas-tasks-org.vercel.app',
]);

export function resolveSafeCanonicalOrigin(origin?: string): string {
  if (!origin || !/^https?:\/\//i.test(origin.trim())) {
    return resolveCanonicalAppBase();
  }
  try {
    const parsed = new URL(origin.trim());
    if (TRUSTED_EXTERNAL_AUTH_ORIGINS.has(parsed.origin.toLowerCase())) {
      return parsed.origin;
    }
  } catch {
    // Fallback to official production domain
  }
  return resolveCanonicalAppBase();
}

export function normalizeCanonicalUrl(rawUrl?: string | null, fallbackPath = '/'): string {
  const base = resolveCanonicalAppBase();
  const safeFallback = fallbackPath.startsWith('/') ? fallbackPath : `/${fallbackPath}`;
  if (!rawUrl || !rawUrl.trim()) {
    return `${base}${safeFallback}`;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${base}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    // Preserve external verified Firebase/Google Auth verification links untouched
    if (
      host.endsWith('.firebaseapp.com') ||
      host.endsWith('.google.com') ||
      host.endsWith('.googleapis.com')
    ) {
      return trimmed;
    }
    // Always rewrite localhost, 127.0.0.1, or temporary Vercel preview domains to canonical production URL
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.vercel.app') ||
      TRUSTED_EXTERNAL_AUTH_ORIGINS.has(parsed.origin.toLowerCase())
    ) {
      const origin = TRUSTED_EXTERNAL_AUTH_ORIGINS.has(parsed.origin.toLowerCase())
        ? parsed.origin
        : base;
      return `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return trimmed;
  } catch {
    return `${base}${safeFallback}`;
  }
}

export function buildInvitationAcceptUrl(token: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/invitation/accept?token=${encodeURIComponent(token.trim())}`;
}

export function buildReferralLink(referralCode: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/register?ref=${encodeURIComponent(referralCode.trim().toUpperCase())}`;
}

export function buildPublicTaskUrl(taskId: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/tasks/${encodeURIComponent(taskId.trim())}`;
}

export function buildShortUniversalUrl(shortCode: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/u/${encodeURIComponent(shortCode.trim())}`;
}

export function buildProposalUrl(proposalId: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/proposals/${encodeURIComponent(proposalId.trim())}`;
}

export function buildAssignmentWorkspaceUrl(assignmentId: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/assignments/${encodeURIComponent(assignmentId.trim())}`;
}

export function buildDocumentUrl(docId: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/documents/${encodeURIComponent(docId.trim())}`;
}

export function buildDisputeUrl(disputeId: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  return `${base}/disputes/${encodeURIComponent(disputeId.trim())}`;
}

export function buildAdminRouteUrl(dept: string, sub?: string, origin?: string): string {
  const base = resolveSafeCanonicalOrigin(origin);
  const cleanDept = dept.replace(/^\/+|\/+$/g, '');
  const cleanSub = sub ? `/${sub.replace(/^\/+|\/+$/g, '')}` : '';
  return `${base}/control-centre#/${cleanDept}${cleanSub}`;
}

export type EmailScope = 'public_website' | 'control_centre';

export type EmailPreferenceCategory =
  | 'mandatory'
  | 'taskRecommendations'
  | 'platformAnnouncements'
  | 'promotionalEmails';

export type EmailTemplateCategory =
  | 'Auth & Security'
  | 'Onboarding & Invitations'
  | 'Tasks & Bidding'
  | 'Deliverables & Review'
  | 'Finance & Withdrawals'
  | 'Account & Announcements';

export interface EmailEventDefinition {
  id: string;
  templateNumber?: number;
  scope: EmailScope;
  category: EmailTemplateCategory;
  label: string;
  description: string;
  defaultHeading: string;
  defaultSubject: string;
  defaultBody: string;
  defaultCtaLabel: string;
  defaultCtaPath: string;
  defaultFooter: string;
  securityNote?: string;
  variables: string[];
  defaultEnabled: boolean;
  mandatory?: boolean;
  preferenceCategory?: EmailPreferenceCategory;
}

export interface FirebaseAuthTemplateSpec {
  id: 'verifyEmail' | 'resetPassword' | 'verifyAndChangeEmail' | 'recoverEmail';
  firebaseTemplateName: string;
  label: string;
  description: string;
  actionMode: 'verifyEmail' | 'resetPassword' | 'verifyAndChangeEmail' | 'recoverEmail';
  actionUrl: string;
  subject: string;
  heading: string;
  greeting: string;
  bodyParagraphs: string[];
  ctaLabel: string;
  securityNotice: string;
  footerNote: string;
  supportedPlaceholders: ('%DISPLAY_NAME%' | '%EMAIL%' | '%LINK%')[];
}

export const SUPPORTED_TEMPLATE_PLACEHOLDERS: Array<{
  token: string;
  label: string;
  sampleValue: string;
}> = [
  { token: '%DISPLAY_NAME%', label: 'Recipient Name', sampleValue: 'Wanjiku Kamau' },
  { token: '%EMAIL%', label: 'Recipient Email', sampleValue: 'wanjiku.kamau@example.com' },
  { token: '%LINK%', label: 'Action URL', sampleValue: `${OFFICIAL_PLATFORM_URL}/login` },
  { token: '%TASK_TITLE%', label: 'Task Title', sampleValue: 'Enterprise Financial Audit & Report' },
  { token: '%TASK_ID%', label: 'Task ID', sampleValue: 'tsk_2026_demo01' },
  { token: '%CLIENT_NAME%', label: 'Client Name', sampleValue: 'Savannah Digital Ltd' },
  { token: '%WORKER_NAME%', label: 'Worker Name', sampleValue: 'Brian Ochieng' },
  { token: '%INVITATION_ROLE%', label: 'Invitation Role', sampleValue: 'Department Analyst' },
  { token: '%INVITATION_EXPIRY%', label: 'Invitation Expiry', sampleValue: '48 hours' },
  { token: '%AMOUNT%', label: 'Amount', sampleValue: '15,000' },
  { token: '%CURRENCY%', label: 'Currency', sampleValue: 'KES' },
  { token: '%TRANSACTION_REFERENCE%', label: 'Transaction Reference', sampleValue: 'SWAS-TX-89421' },
  { token: '%WITHDRAWAL_REFERENCE%', label: 'Withdrawal Reference', sampleValue: 'SWAS-WD-849201' },
  { token: '%INSTITUTION%', label: 'Financial Institution', sampleValue: 'M-Pesa' },
  { token: '%MASKED_ACCOUNT%', label: 'Masked Destination Account', sampleValue: '•••• 6789' },
  { token: '%REJECTION_REASON%', label: 'Rejection Reason', sampleValue: 'Account holder name mismatch' },
  { token: '%PAYMENT_DATE%', label: 'Payment Date', sampleValue: '2026-12-10 14:35 EAT' },
  { token: '%RECEIPT_NUMBER%', label: 'Receipt Number', sampleValue: 'RCP-SWAS-849201' },
  { token: '%WITHDRAWAL_STATUS%', label: 'Withdrawal Status', sampleValue: 'Pending verification' },
  { token: '%SUBMISSION_DEADLINE%', label: 'Submission Deadline', sampleValue: '2026-12-15 17:00 EAT' },
  { token: '%REVIEW_DEADLINE%', label: 'Review Deadline (2h)', sampleValue: 'Within 2 hours' },
  { token: '%PLATFORM_NAME%', label: 'Platform Name', sampleValue: OFFICIAL_PLATFORM_NAME },
];

export const FIREBASE_AUTH_EMAIL_TEMPLATES: FirebaseAuthTemplateSpec[] = [
  {
    id: 'verifyEmail',
    firebaseTemplateName: 'Email address verification',
    label: '1. Welcome & Email Verification',
    description:
      'Sent by Firebase Authentication when a user registers with email & password or requests verification.',
    actionMode: 'verifyEmail',
    actionUrl: `${OFFICIAL_PLATFORM_URL}/verify-email`,
    subject: 'Verify Your SWAS TASKS Account (%EMAIL%)',
    heading: 'Verify your SWAS TASKS account.',
    greeting: 'Hello %DISPLAY_NAME%,',
    bodyParagraphs: [
      'Thank you for registering on SWAS TASKS. To protect your account identity and unlock your workspace access, we require email address verification before enabling account sign-in and financial features.',
      'Please verify %EMAIL% by clicking the button below. If you have questions or did not create this account, contact sswastasksorg@gmail.com.',
    ],
    ctaLabel: 'VERIFY MY ACCOUNT →',
    securityNotice:
      'Expiration Notice: This verification link expires automatically for your security (within 24 hours). Never forward this link. Contact sswastasksorg@gmail.com if you did not register on SWAS TASKS.',
    footerNote: `If you did not register for SWAS TASKS, you can safely ignore this message or email ${OFFICIAL_PLATFORM_EMAIL}.\n${OFFICIAL_PLATFORM_NAME}\n${OFFICIAL_PLATFORM_SLOGAN}\n© 2026 ${OFFICIAL_PLATFORM_NAME}. All rights reserved.`,
    supportedPlaceholders: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
  },
  {
    id: 'resetPassword',
    firebaseTemplateName: 'Password reset',
    label: '2. Password Reset',
    description:
      'Sent by Firebase Authentication when a user requests a password reset on /login or /forgot-password.',
    actionMode: 'resetPassword',
    actionUrl: `${OFFICIAL_PLATFORM_URL}/verify-email`,
    subject: 'SWAS TASKS – Password Reset Request',
    heading: "Let's get you back into your account.",
    greeting: 'Hello %DISPLAY_NAME%,',
    bodyParagraphs: [
      'We received a request to reset your SWAS TASKS password for %EMAIL%. You can securely create a new password using the button below.',
    ],
    ctaLabel: 'RESET MY PASSWORD →',
    securityNotice:
      "Expiration Notice: Password reset links expire automatically for security. Didn't request a password reset? Ignore this email or contact sswastasksorg@gmail.com.",
    footerNote: `${OFFICIAL_PLATFORM_NAME} | Secure. Reliable. Professional. | Support: ${OFFICIAL_PLATFORM_EMAIL}`,
    supportedPlaceholders: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
  },
  {
    id: 'verifyAndChangeEmail',
    firebaseTemplateName: 'Email address change',
    label: '3. Email Address Change',
    description:
      'Sent by Firebase Authentication via verifyBeforeUpdateEmail to confirm a new sign-in email address.',
    actionMode: 'verifyAndChangeEmail',
    actionUrl: `${OFFICIAL_PLATFORM_URL}/verify-email`,
    subject: 'SWAS TASKS – Confirm Your Email Address Change',
    heading: 'Confirm your new email address.',
    greeting: 'Hello %DISPLAY_NAME%,',
    bodyParagraphs: [
      'A request was made to update the email address associated with your SWAS TASKS account to %EMAIL%.',
      'Please confirm this change using the secure action button below.',
    ],
    ctaLabel: 'CONFIRM EMAIL CHANGE →',
    securityNotice: `If you did not request this change, contact ${OFFICIAL_PLATFORM_EMAIL} immediately.`,
    footerNote: `${OFFICIAL_PLATFORM_NAME} | Your account, your control. | Support: ${OFFICIAL_PLATFORM_EMAIL}`,
    supportedPlaceholders: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
  },
  {
    id: 'recoverEmail',
    firebaseTemplateName: 'Account recovery (Revert email change)',
    label: '4. Account Recovery',
    description:
      'Sent by Firebase Authentication to the previous email address when a sign-in email change occurs, allowing safe rollback.',
    actionMode: 'recoverEmail',
    actionUrl: `${OFFICIAL_PLATFORM_URL}/verify-email`,
    subject: 'Important: Protect Your SWAS TASKS Account',
    heading: 'Secure your account.',
    greeting: 'Hello %DISPLAY_NAME%,',
    bodyParagraphs: [
      'Your SWAS TASKS account email address (%EMAIL%) was recently changed. If you did not authorize this activity, use the secure recovery link below to restore your previous email address where Firebase supports this action.',
    ],
    ctaLabel: 'RECOVER MY ACCOUNT →',
    securityNotice: `Please contact ${OFFICIAL_PLATFORM_EMAIL} immediately if you notice suspicious activity.`,
    footerNote: `Emergency recovery protection · ${OFFICIAL_PLATFORM_NAME} (${OFFICIAL_PLATFORM_EMAIL})`,
    supportedPlaceholders: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
  },
];

export const PUBLIC_EMAIL_NOTIFICATION_TYPES: EmailEventDefinition[] = [
  {
    id: 'welcome_user',
    templateNumber: 1,
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: '1. Registration Welcome Email',
    description: 'Branded welcome email sent after Client or Worker registration completes.',
    defaultHeading: 'Welcome to %PLATFORM_NAME%',
    defaultSubject: 'Welcome to %PLATFORM_NAME%, %DISPLAY_NAME%!',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% account (%EMAIL%) is now active. You can now access your dashboard, collaborate safely under verified marketplace policies, and manage KES transactions with full transparency.',
    defaultCtaLabel: 'OPEN MY DASHBOARD →',
    defaultCtaPath: '/login',
    defaultFooter: `Need help getting started? Email ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Keep your login credentials private. SWAS TASKS staff will never ask for your password.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'email_verification',
    templateNumber: 2,
    scope: 'public_website',
    category: 'Auth & Security',
    label: '2. Email Verification Notice',
    description: 'Branded verification guidance or confirmation sent during onboarding.',
    defaultHeading: 'Verify Your Email Address',
    defaultSubject: '%PLATFORM_NAME% – Verify Your Email Address (%EMAIL%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, please verify your email address (%EMAIL%) to activate your account, unlock client and worker features, and protect your account.',
    defaultCtaLabel: 'VERIFY MY ACCOUNT →',
    defaultCtaPath: '/verify-email',
    defaultFooter: `Verification support: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'If you did not create a SWAS TASKS account, ignore this email or report it to sswastasksorg@gmail.com.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'password_reset',
    templateNumber: 3,
    scope: 'public_website',
    category: 'Auth & Security',
    label: '3. Password Reset Notice',
    description: 'Security notification when a password reset workflow is triggered.',
    defaultHeading: 'Password Reset Instructions',
    defaultSubject: '%PLATFORM_NAME% – Password Reset Instructions',
    defaultBody:
      'Hello %DISPLAY_NAME%, we received a password reset request for your %PLATFORM_NAME% account (%EMAIL%). Use the button below to complete your password reset securely.',
    defaultCtaLabel: 'RESET MY PASSWORD →',
    defaultCtaPath: '/forgot-password',
    defaultFooter: `Security team: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Reset links expire in 1 hour. Contact sswastasksorg@gmail.com immediately if you did not request this reset.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'email_change',
    templateNumber: 4,
    scope: 'public_website',
    category: 'Auth & Security',
    label: '4. Email Address Change Notice',
    description: 'Security confirmation notice sent when a user initiates an email address change.',
    defaultHeading: 'Confirm Your New Email Address',
    defaultSubject: '%PLATFORM_NAME% – Email Address Change Requested',
    defaultBody:
      'Hello %DISPLAY_NAME%, a request was initiated to update your %PLATFORM_NAME% sign-in email to %EMAIL%. Complete confirmation via your Firebase verification email.',
    defaultCtaLabel: 'REVIEW SECURITY SETTINGS →',
    defaultCtaPath: '/login',
    defaultFooter: `Security verification desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'If you did NOT authorize this email update, open the recovery link immediately or contact sswastasksorg@gmail.com.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'account_recovery',
    templateNumber: 5,
    scope: 'public_website',
    category: 'Auth & Security',
    label: '5. Account Recovery Alert',
    description: 'Notification dispatched during account email recovery or security review.',
    defaultHeading: 'Account Email Recovery Alert',
    defaultSubject: '%PLATFORM_NAME% Security Alert – Account Recovery Action',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% sign-in email (%EMAIL%) recently triggered an account recovery flow. Confirm your security status and reset your password immediately if unauthorized.',
    defaultCtaLabel: 'RECOVER MY ACCOUNT →',
    defaultCtaPath: '/verify-email',
    defaultFooter: `Emergency security helpdesk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Always reset your password immediately after reverting an unauthorized email change.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'new_task_assignment',
    templateNumber: 10,
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: '10. New Task Assignment',
    description: 'Dispatched to assigned lead worker/team when a job is allocated or reassigned.',
    defaultHeading: 'New Task Assignment Allocated',
    defaultSubject: '%PLATFORM_NAME% – New Task Assignment: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, you have been assigned to "%TASK_TITLE%" (ID: %TASK_ID%) for %CLIENT_NAME% with an agreed payout of %CURRENCY% %AMOUNT%. Submission deadline: %SUBMISSION_DEADLINE%.',
    defaultCtaLabel: 'VIEW ASSIGNMENT DETAILS →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Assignment governance by ${OFFICIAL_PLATFORM_NAME}.`,
    variables: [
      '%DISPLAY_NAME%',
      '%WORKER_NAME%',
      '%CLIENT_NAME%',
      '%TASK_TITLE%',
      '%TASK_ID%',
      '%AMOUNT%',
      '%CURRENCY%',
      '%SUBMISSION_DEADLINE%',
      '%LINK%',
    ],
    defaultEnabled: true,
  },
  {
    id: 'new_bid_received',
    templateNumber: 11,
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: '11. New Bid Received',
    description: 'Sent to the task owner client when a qualified worker submits a bid proposal.',
    defaultHeading: 'New Worker Proposal Received',
    defaultSubject: '%PLATFORM_NAME% – New Bid on "%TASK_TITLE%" (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, %WORKER_NAME% submitted a proposal of %CURRENCY% %AMOUNT% for your task "%TASK_TITLE%" (ID: %TASK_ID%). Review the cover proposal and worker profile in your Client Dashboard.',
    defaultCtaLabel: 'REVIEW BID PROPOSAL →',
    defaultCtaPath: '/client/dashboard',
    defaultFooter: `Marketplace bidding notification · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: [
      '%DISPLAY_NAME%',
      '%CLIENT_NAME%',
      '%WORKER_NAME%',
      '%TASK_TITLE%',
      '%TASK_ID%',
      '%AMOUNT%',
      '%CURRENCY%',
      '%LINK%',
    ],
    defaultEnabled: true,
  },
  {
    id: 'bid_accepted',
    templateNumber: 12,
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: '12. Bid Accepted',
    description: 'Sent to a worker when their bid is accepted and an active assignment starts.',
    defaultHeading: 'Congratulations — Your Bid Was Accepted',
    defaultSubject: '%PLATFORM_NAME% – Bid Accepted: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, your proposal of %CURRENCY% %AMOUNT% for "%TASK_TITLE%" (ID: %TASK_ID%) has been accepted by %CLIENT_NAME%. Your active assignment workspace is now open. Submission deadline: %SUBMISSION_DEADLINE%.',
    defaultCtaLabel: 'START ASSIGNMENT →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Deliver quality work on schedule · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: [
      '%DISPLAY_NAME%',
      '%WORKER_NAME%',
      '%CLIENT_NAME%',
      '%TASK_TITLE%',
      '%TASK_ID%',
      '%AMOUNT%',
      '%CURRENCY%',
      '%SUBMISSION_DEADLINE%',
      '%LINK%',
    ],
    defaultEnabled: true,
  },
  {
    id: 'bid_rejected',
    templateNumber: 13,
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: '13. Bid Rejected / Not Selected',
    description: 'Sent to workers whose bid was declined or when another candidate was awarded.',
    defaultHeading: 'Bid Status Update',
    defaultSubject: '%PLATFORM_NAME% – Bid Update for "%TASK_TITLE%"',
    defaultBody:
      'Hello %DISPLAY_NAME%, thank you for submitting your bid of %CURRENCY% %AMOUNT% for "%TASK_TITLE%" (ID: %TASK_ID%). Another proposal was selected on this brief. Browse open marketplace briefs to bid on new opportunities.',
    defaultCtaLabel: 'BROWSE OPEN TASKS →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `SWAS TASKS Marketplace · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'work_submitted',
    templateNumber: 14,
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: '14. Work Submitted for Review',
    description: 'Notifies the client (or supervisor) when a worker uploads assignment deliverables.',
    defaultHeading: 'Deliverables Submitted for Your Review',
    defaultSubject: '%PLATFORM_NAME% – Work Submitted: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, %WORKER_NAME% has submitted deliverables for "%TASK_TITLE%" (ID: %TASK_ID%). Please inspect the work and approve completion or request revisions before %REVIEW_DEADLINE%.',
    defaultCtaLabel: 'INSPECT DELIVERABLES →',
    defaultCtaPath: '/client/dashboard',
    defaultFooter: `Quality review notice · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%WORKER_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%REVIEW_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'correction_requested',
    templateNumber: 15,
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: '15. Correction Requested',
    description: 'Notifies the assigned worker when a client or supervisor requests corrections.',
    defaultHeading: 'Revision / Corrections Requested',
    defaultSubject: '%PLATFORM_NAME% – Corrections Requested: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, a reviewer requested corrections on your submission for "%TASK_TITLE%" (ID: %TASK_ID%). Inspect the detailed feedback notes in your workspace and resubmit updated deliverables promptly.',
    defaultCtaLabel: 'VIEW REVISION NOTES →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Work quality assurance · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%SUBMISSION_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'work_resubmitted',
    templateNumber: 16,
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: '16. Work Resubmitted for Review',
    description: 'Notifies the client/supervisor when revised deliverables are resubmitted.',
    defaultHeading: 'Updated Deliverables Resubmitted',
    defaultSubject: '%PLATFORM_NAME% – Work Resubmitted: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, %WORKER_NAME% has uploaded revised deliverables addressing your correction notes for "%TASK_TITLE%" (ID: %TASK_ID%). Complete your review before %REVIEW_DEADLINE%.',
    defaultCtaLabel: 'REVIEW RESUBMISSION →',
    defaultCtaPath: '/client/dashboard',
    defaultFooter: `Resubmission tracking · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%WORKER_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%REVIEW_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'work_approved',
    templateNumber: 17,
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: '17. Work Approved',
    description: 'Confirmation sent when submitted deliverables pass client or supervisor approval.',
    defaultHeading: 'Deliverables Approved',
    defaultSubject: '%PLATFORM_NAME% – Work Approved: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, the submitted work for "%TASK_TITLE%" (ID: %TASK_ID%) has been officially approved. Settlement and payout processing (%CURRENCY% %AMOUNT%) follows your agreed assignment payment terms.',
    defaultCtaLabel: 'VIEW ASSIGNMENT STATUS →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Completed milestone confirmation · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%WORKER_NAME%', '%CLIENT_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'review_period_90m',
    templateNumber: 18,
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: '18. 90-Minute Review Period Notification',
    description:
      'Notifies client & worker of the active 90-minute deliverable inspection window and exact deadline.',
    defaultHeading: '90-Minute Review Window Active',
    defaultSubject: '%PLATFORM_NAME% – 90-Minute Review Window Active: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, deliverables for "%TASK_TITLE%" (ID: %TASK_ID%) have entered the official 90-minute quality inspection window (Review Deadline: %REVIEW_DEADLINE%). Clients should inspect and either approve the submission or request clear revisions within this window.',
    defaultCtaLabel: 'OPEN REVIEW WORKSPACE →',
    defaultCtaPath: '/client/dashboard',
    defaultFooter: `Automated SLA timer · ${OFFICIAL_PLATFORM_NAME}.`,
    securityNote: 'Review Window SLA: Complete inspection by %REVIEW_DEADLINE% to avoid settlement delays.',
    variables: ['%DISPLAY_NAME%', '%CLIENT_NAME%', '%WORKER_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%REVIEW_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'task_published',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Task Published Live',
    description: 'Confirmation sent to the client and marketplace subscribers when a task is published live.',
    defaultHeading: 'Task Published Live on SWAS TASKS',
    defaultSubject: '%PLATFORM_NAME% – Task Published: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, your task "%TASK_TITLE%" (ID: %TASK_ID%) is now live on the SWAS TASKS marketplace and open for qualified specialist proposals. Budget: %CURRENCY% %AMOUNT%. Submission deadline: %SUBMISSION_DEADLINE%.',
    defaultCtaLabel: 'VIEW LIVE TASK →',
    defaultCtaPath: '/tasks/%TASK_ID%',
    defaultFooter: `Marketplace publishing confirmation · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%SUBMISSION_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'proposal_shortlisted',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Proposal Shortlisted',
    description: 'Sent to a worker when Control Centre shortlists their proposal for final allocation.',
    defaultHeading: 'Your Proposal Was Shortlisted',
    defaultSubject: '%PLATFORM_NAME% – Proposal Shortlisted: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, your proposal of %CURRENCY% %AMOUNT% for "%TASK_TITLE%" (ID: %TASK_ID%) has been shortlisted during proposal review. Keep an eye on your workspace for clarification requests or allocation updates.',
    defaultCtaLabel: 'OPEN PROPOSAL STATUS →',
    defaultCtaPath: '/worker/bids',
    defaultFooter: `Proposal evaluation desk · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'deadline_reminder',
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: 'Assignment Deadline Reminder',
    description: 'Sent to the assigned worker and client when an active assignment deadline is approaching or overdue.',
    defaultHeading: 'Assignment Submission Deadline Reminder',
    defaultSubject: '%PLATFORM_NAME% – Deadline Reminder: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, this is a scheduled reminder for "%TASK_TITLE%" (ID: %TASK_ID%). Submission deadline: %SUBMISSION_DEADLINE%. Upload your deliverables or update your progress in the Assignment Workspace.',
    defaultCtaLabel: 'OPEN DELIVERY WORKSPACE →',
    defaultCtaPath: '/worker/assignments',
    defaultFooter: `Automated deadline reminder · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%WORKER_NAME%', '%CLIENT_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%SUBMISSION_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'task_completed',
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: 'Task Completed & Closed',
    description: 'Sent to client and assigned worker when final deliverables are approved and the task is marked completed.',
    defaultHeading: 'Task Completed Successfully',
    defaultSubject: '%PLATFORM_NAME% – Task Completed: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, "%TASK_TITLE%" (ID: %TASK_ID%) has been completed and closed after deliverable approval. Financial settlement records (%CURRENCY% %AMOUNT%) are managed through SWAS TASKS Finance Control.',
    defaultCtaLabel: 'VIEW COMPLETED RECORD →',
    defaultCtaPath: '/client/completed',
    defaultFooter: `Completed task audit trail · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%WORKER_NAME%', '%CLIENT_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'task_created_recommendation',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'New Job Alert (Worker Recommendations)',
    description: 'Sent to opted-in registered workers when a new matching task is published.',
    defaultHeading: 'New Matching Job Published on SWAS TASKS',
    defaultSubject: '%PLATFORM_NAME% – New Job Alert: %TASK_TITLE% (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, a new verified task "%TASK_TITLE%" (ID: %TASK_ID%) matching your skills has been published with a budget of %CURRENCY% %AMOUNT%. Submission deadline: %SUBMISSION_DEADLINE%. Submit a structured proposal before applications close.',
    defaultCtaLabel: 'VIEW JOB & APPLY →',
    defaultCtaPath: '/tasks/%TASK_ID%',
    defaultFooter: `Optional job alert · Manage your notification preferences in your Worker Dashboard.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%AMOUNT%', '%CURRENCY%', '%SUBMISSION_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
    mandatory: false,
    preferenceCategory: 'taskRecommendations',
  },
  {
    id: 'application_portal_opened',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Application Portal Reopened',
    description: 'Mandatory status notification when a task application portal opens or resumes accepting proposals.',
    defaultHeading: 'Task Application Portal Open',
    defaultSubject: '%PLATFORM_NAME% – Applications Open: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, the application portal for "%TASK_TITLE%" (ID: %TASK_ID%) is now OPEN and accepting proposals.',
    defaultCtaLabel: 'OPEN TASK PORTAL →',
    defaultCtaPath: '/tasks/%TASK_ID%',
    defaultFooter: `Automated portal state notice · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'application_portal_paused',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Application Portal Paused',
    description: 'Mandatory status notification when a client or administrator pauses new applications on a task.',
    defaultHeading: 'Task Application Portal Paused',
    defaultSubject: '%PLATFORM_NAME% – Applications Paused: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, the application portal for "%TASK_TITLE%" (ID: %TASK_ID%) has been temporarily PAUSED while existing proposals are evaluated.',
    defaultCtaLabel: 'VIEW TASK STATUS →',
    defaultCtaPath: '/tasks/%TASK_ID%',
    defaultFooter: `Automated portal state notice · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'application_portal_closed',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Application Portal Closed',
    description: 'Mandatory status notification when a task application portal is closed for new proposals.',
    defaultHeading: 'Task Application Portal Closed',
    defaultSubject: '%PLATFORM_NAME% – Applications Closed: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, the application portal for "%TASK_TITLE%" (ID: %TASK_ID%) is now CLOSED for new proposals.',
    defaultCtaLabel: 'VIEW TASK DETAILS →',
    defaultCtaPath: '/tasks/%TASK_ID%',
    defaultFooter: `Automated portal state notice · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'dispute_opened',
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: 'Dispute Opened Notification',
    description: 'Mandatory notification dispatched to participants and operations when a formal dispute is opened.',
    defaultHeading: 'Formal Task Dispute Opened',
    defaultSubject: '%PLATFORM_NAME% – Dispute Opened: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, a formal dispute has been opened on "%TASK_TITLE%" (Task ID: %TASK_ID%). Funds remain protected while Control Centre Arbitration reviews the case.',
    defaultCtaLabel: 'REVIEW DISPUTE →',
    defaultCtaPath: '/login',
    defaultFooter: `Dispute governance · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'dispute_resolved',
    scope: 'public_website',
    category: 'Deliverables & Review',
    label: 'Dispute Resolved Notification',
    description: 'Mandatory notification dispatched when a dispute arbitration ruling is finalized.',
    defaultHeading: 'Dispute Resolution Finalized',
    defaultSubject: '%PLATFORM_NAME% – Dispute Resolved: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, the dispute on "%TASK_TITLE%" (Task ID: %TASK_ID%) has been reviewed and resolved by SWAS TASKS Operations.',
    defaultCtaLabel: 'VIEW RESOLUTION →',
    defaultCtaPath: '/login',
    defaultFooter: `Dispute arbitration record · ${OFFICIAL_PLATFORM_NAME}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'promotional_offer',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Optional Marketplace Updates & Promotions',
    description: 'Optional feature highlights or promotional announcements sent only to opted-in users.',
    defaultHeading: 'Featured Opportunities on SWAS TASKS',
    defaultSubject: '%PLATFORM_NAME% – Marketplace Highlights',
    defaultBody:
      'Hello %DISPLAY_NAME%, discover new verified opportunities and productivity features now available on %PLATFORM_NAME%.',
    defaultCtaLabel: 'EXPLORE MARKETPLACE →',
    defaultCtaPath: '/tasks',
    defaultFooter: `Optional update · Manage your notification preferences in your account settings.`,
    variables: ['%DISPLAY_NAME%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: false,
    mandatory: false,
    preferenceCategory: 'promotionalEmails',
  },
  {
    id: 'wallet_credited',
    templateNumber: 19,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '19. Wallet Credited',
    description: 'Sent to worker when verified funds are credited into their KES wallet.',
    defaultHeading: 'KES Wallet Credited',
    defaultSubject: '%PLATFORM_NAME% – Wallet Credited: %CURRENCY% %AMOUNT%',
    defaultBody:
      'Hello %DISPLAY_NAME%, %CURRENCY% %AMOUNT% has been credited to your %PLATFORM_NAME% wallet for "%TASK_TITLE%" (Ref: %TRANSACTION_REFERENCE%). Your updated balance is ready for review.',
    defaultCtaLabel: 'VIEW KES WALLET →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `SWAS TASKS Finance Control · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%TASK_TITLE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'deposit_confirmation',
    templateNumber: 20,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '20. Deposit Confirmation',
    description: 'Receipt sent to client when job funding or escrow deposit is verified.',
    defaultHeading: 'Verified Job Funding & Deposit Confirmation',
    defaultSubject: '%PLATFORM_NAME% – Deposit Confirmed (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your funding deposit of %CURRENCY% %AMOUNT% for "%TASK_TITLE%" (Task ID: %TASK_ID%) has been verified and recorded under reference %TRANSACTION_REFERENCE%.',
    defaultCtaLabel: 'VIEW PAYMENT RECEIPT →',
    defaultCtaPath: '/client/payments',
    defaultFooter: `Keep reference %TRANSACTION_REFERENCE% for accounting · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'payment_received',
    templateNumber: 21,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '21. Payment Received Confirmation',
    description: 'Notification confirming advance, balance, or full assignment payment settlement.',
    defaultHeading: 'Payment Settled & Received',
    defaultSubject: '%PLATFORM_NAME% – Payment Received: %CURRENCY% %AMOUNT%',
    defaultBody:
      'Hello %DISPLAY_NAME%, a verified settlement of %CURRENCY% %AMOUNT% for "%TASK_TITLE%" (Reference: %TRANSACTION_REFERENCE%) has been processed successfully.',
    defaultCtaLabel: 'INSPECT WALLET & RECEIPTS →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `Financial audit confirmation · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%TASK_TITLE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'withdrawal_requested',
    templateNumber: 22,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '22. Withdrawal Request Received',
    description: 'Confirmation sent to a worker when they submit a KES payout withdrawal request.',
    defaultHeading: 'Withdrawal Request Received',
    defaultSubject: '%PLATFORM_NAME% – Withdrawal Request Received (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, we received your withdrawal request of %CURRENCY% %AMOUNT% (Ref: %TRANSACTION_REFERENCE%). Current status: %WITHDRAWAL_STATUS%. Finance Control will review and notify you once processed.',
    defaultCtaLabel: 'TRACK WITHDRAWAL STATUS →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `Payout desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'withdrawal_approved',
    templateNumber: 23,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '23. Withdrawal Approved',
    description: 'Sent to worker when Finance Control approves and releases a withdrawal payout.',
    defaultHeading: 'Withdrawal Approved & Processed',
    defaultSubject: '%PLATFORM_NAME% – Withdrawal Approved (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, good news — your withdrawal request of %CURRENCY% %AMOUNT% (Ref: %TRANSACTION_REFERENCE%) has been %WITHDRAWAL_STATUS% by Finance Control.',
    defaultCtaLabel: 'VIEW PAYOUT DETAILS →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `Payout support: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'withdrawal_rejected',
    templateNumber: 24,
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: '24. Withdrawal Rejected',
    description: 'Sent to worker with reviewer explanation if a withdrawal request is declined.',
    defaultHeading: 'Withdrawal Request Requires Attention',
    defaultSubject: '%PLATFORM_NAME% – Withdrawal Rejected (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your withdrawal request of %CURRENCY% %AMOUNT% (Ref: %TRANSACTION_REFERENCE%) was marked %WITHDRAWAL_STATUS%. Review the Finance Control reviewer note in your wallet or contact sswastasksorg@gmail.com.',
    defaultCtaLabel: 'CHECK WITHDRAWAL NOTE →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `Finance compliance team: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'account_activated',
    templateNumber: 25,
    scope: 'public_website',
    category: 'Account & Announcements',
    label: '25. Account Activated',
    description: 'Sent when a client, worker, or staff account is verified and activated.',
    defaultHeading: 'Your Account Is Now Active',
    defaultSubject: '%PLATFORM_NAME% – Account Activated (%INVITATION_ROLE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% account (%EMAIL%) has been verified and activated with role: %INVITATION_ROLE%. You can now sign in and access your authorized workspace.',
    defaultCtaLabel: 'SIGN IN TO WORKSPACE →',
    defaultCtaPath: '/login',
    defaultFooter: `Welcome aboard · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'account_reactivated',
    templateNumber: 27,
    scope: 'public_website',
    category: 'Account & Announcements',
    label: '27. Account Reactivated',
    description: 'Sent when a previously suspended or restricted account is restored to active standing.',
    defaultHeading: 'Account Access Restored',
    defaultSubject: '%PLATFORM_NAME% – Your Account Has Been Reactivated',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% account (%EMAIL%) has been reactivated following administrative review. All eligible marketplace and dashboard features are now restored.',
    defaultCtaLabel: 'SIGN IN TO ACCOUNT →',
    defaultCtaPath: '/login',
    defaultFooter: `Compliance support: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'password_changed',
    templateNumber: 29,
    scope: 'public_website',
    category: 'Auth & Security',
    label: '29. Password Changed Successfully',
    description: 'Security confirmation sent after a user completes a password update or reset.',
    defaultHeading: 'Password Changed Successfully',
    defaultSubject: '%PLATFORM_NAME% Security Notice – Your Password Was Changed',
    defaultBody:
      'Hello %DISPLAY_NAME%, the password for your %PLATFORM_NAME% account (%EMAIL%) was recently changed. If you authorized this change, no further action is needed.',
    defaultCtaLabel: 'SIGN IN TO WORKSPACE →',
    defaultCtaPath: '/login',
    defaultFooter: `Account security team: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote:
      'Did not make this change? Reset your password immediately and contact sswastasksorg@gmail.com.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  // Backward-compatible legacy public keys preserved for existing settings/APIs
  {
    id: 'client_registration',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Legacy · Client Registration',
    description: 'Legacy alias for client onboarding and verification updates.',
    defaultHeading: 'Your Client Account Is Ready',
    defaultSubject: 'Welcome to %PLATFORM_NAME% – Your Client Account Is Ready',
    defaultBody:
      'Hello %DISPLAY_NAME%, your SWAS TASKS client profile (%EMAIL%) is active. Post tasks, inspect worker proposals, and manage milestone settlements.',
    defaultCtaLabel: 'OPEN CLIENT DASHBOARD →',
    defaultCtaPath: '/client/dashboard',
    defaultFooter: `Client desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'worker_registration',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Legacy · Worker Registration',
    description: 'Legacy alias for worker onboarding updates.',
    defaultHeading: 'Your Worker Account Is Ready',
    defaultSubject: 'Welcome to %PLATFORM_NAME% – Complete Your Worker Profile',
    defaultBody:
      'Hello %DISPLAY_NAME%, your SWAS TASKS worker registration (%EMAIL%) has been completed. Start bidding on verified briefs.',
    defaultCtaLabel: 'OPEN WORKER DASHBOARD →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Worker desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'account_verification',
    scope: 'public_website',
    category: 'Auth & Security',
    label: 'Legacy · Account Verification Update',
    description: 'Identity and account verification status updates for workers and clients.',
    defaultHeading: 'Identity Verification Approved',
    defaultSubject: '%PLATFORM_NAME% – Account Verification Update',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% account verification status has been updated.',
    defaultCtaLabel: 'VIEW ACCOUNT STATUS →',
    defaultCtaPath: '/login',
    defaultFooter: `Verification compliance: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'login_security',
    scope: 'public_website',
    category: 'Auth & Security',
    label: 'Legacy · Login Security Notifications',
    description: 'Public sign-in security notifications.',
    defaultHeading: 'New Sign-In Activity Detected',
    defaultSubject: '%PLATFORM_NAME% Security Alert – New Sign-In Activity',
    defaultBody:
      'Hello %DISPLAY_NAME%, a new sign-in was recorded for your %PLATFORM_NAME% account (%EMAIL%).',
    defaultCtaLabel: 'REVIEW ACCOUNT →',
    defaultCtaPath: '/login',
    defaultFooter: `Security team: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'task_notification',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Legacy · Task Notifications',
    description: 'Task moderation approvals, publication updates, and deadline reminders.',
    defaultHeading: 'Task Status Update',
    defaultSubject: '%PLATFORM_NAME% – Task Update: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, there is a status update for "%TASK_TITLE%" (ID: %TASK_ID%).',
    defaultCtaLabel: 'OPEN TASK →',
    defaultCtaPath: '/login',
    defaultFooter: `Marketplace operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TASK_ID%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'bid_assignment',
    scope: 'public_website',
    category: 'Tasks & Bidding',
    label: 'Legacy · Bid & Assignment Updates',
    description: 'Legacy aggregate event for bid acceptance and assignment changes.',
    defaultHeading: 'Bid & Assignment Update',
    defaultSubject: '%PLATFORM_NAME% – Assignment Update: %TASK_TITLE%',
    defaultBody:
      'Hello %DISPLAY_NAME%, your assignment for "%TASK_TITLE%" (%CURRENCY% %AMOUNT%) has been updated.',
    defaultCtaLabel: 'VIEW ASSIGNMENT →',
    defaultCtaPath: '/worker/dashboard',
    defaultFooter: `Assignments desk · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%AMOUNT%', '%CURRENCY%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'payment_notification',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Legacy · Payment Notifications',
    description: 'Legacy event for client escrow and payment receipts.',
    defaultHeading: 'KES Payment Confirmation',
    defaultSubject: '%PLATFORM_NAME% – KES Payment Confirmation (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %CURRENCY% %AMOUNT% payment (Ref: %TRANSACTION_REFERENCE%) has been recorded by Finance Control.',
    defaultCtaLabel: 'VIEW PAYMENTS →',
    defaultCtaPath: '/client/payments',
    defaultFooter: `Finance Control · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'withdrawal_notification',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Legacy · Withdrawal Updates',
    description: 'Legacy event for worker withdrawal approval or rejection.',
    defaultHeading: 'Withdrawal Request Update',
    defaultSubject: '%PLATFORM_NAME% – Withdrawal %WITHDRAWAL_STATUS% (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your withdrawal request of %CURRENCY% %AMOUNT% is currently %WITHDRAWAL_STATUS%.',
    defaultCtaLabel: 'VIEW WALLET →',
    defaultCtaPath: '/worker/wallet',
    defaultFooter: `Finance Control · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'customer_support',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Customer Support Communications',
    description: 'Support ticket acknowledgements and official responses from SWAS TASKS Support.',
    defaultHeading: 'Support Request Update',
    defaultSubject: '%PLATFORM_NAME% Support – Update on Your Request',
    defaultBody:
      'Hello %DISPLAY_NAME%, our support team has updated your inquiry. Reply directly to sswastasksorg@gmail.com if you need additional assistance.',
    defaultCtaLabel: 'OPEN HELP DESK →',
    defaultCtaPath: '/login',
    defaultFooter: `Support desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'client_withdrawal_requested',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Email 1 – Withdrawal Request Received',
    description: 'Sent to client immediately upon withdrawal submission; explains the 2-hour verification period.',
    defaultHeading: 'Withdrawal request received',
    defaultSubject: 'SWAS TASKS – Withdrawal Request Received (%WITHDRAWAL_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, we have received your withdrawal request for %CURRENCY% %AMOUNT% to %INSTITUTION% (%MASKED_ACCOUNT%) under Reference %WITHDRAWAL_REFERENCE%. Your request is currently undergoing administrative verification, which normally takes up to 2 hours. You will receive another email once it has been reviewed and approved.',
    defaultCtaLabel: 'VIEW WITHDRAWAL STATUS →',
    defaultCtaPath: '/client/withdrawals',
    defaultFooter: 'SWAS TASKS Finance Department · YOUR WORK. YOUR OPPORTUNITIES.',
    variables: ['%DISPLAY_NAME%', '%WITHDRAWAL_REFERENCE%', '%AMOUNT%', '%CURRENCY%', '%INSTITUTION%', '%MASKED_ACCOUNT%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'client_withdrawal_approved',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Email 2 – Withdrawal Approved (Payment Processing)',
    description: 'Sent to client when Admin/Finance approves the verified withdrawal for payment processing.',
    defaultHeading: 'Approved – Payment Processing',
    defaultSubject: 'SWAS TASKS – Withdrawal Approved for Payment (%WITHDRAWAL_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your withdrawal request %WITHDRAWAL_REFERENCE% for %CURRENCY% %AMOUNT% to %INSTITUTION% (%MASKED_ACCOUNT%) has passed administrative verification and has been approved (Status: APPROVED – PAYMENT PROCESSING). Your payment is now being processed and you have not received the funds yet. You will receive a confirmation email with your transaction details as soon as payment settles.',
    defaultCtaLabel: 'TRACK PAYMENT STATUS →',
    defaultCtaPath: '/client/withdrawals',
    defaultFooter: 'SWAS TASKS Finance Department · YOUR WORK. YOUR OPPORTUNITIES.',
    variables: ['%DISPLAY_NAME%', '%WITHDRAWAL_REFERENCE%', '%AMOUNT%', '%CURRENCY%', '%INSTITUTION%', '%MASKED_ACCOUNT%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'client_withdrawal_rejected',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Email 3 – Withdrawal Rejected & Funds Returned',
    description: 'Sent to client when Admin/Finance declines a withdrawal with a mandatory explanation and restores funds.',
    defaultHeading: 'Withdrawal Request Declined',
    defaultSubject: 'SWAS TASKS – Withdrawal Request Update (%WITHDRAWAL_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your withdrawal request %WITHDRAWAL_REFERENCE% for %CURRENCY% %AMOUNT% to %INSTITUTION% (%MASKED_ACCOUNT%) could not be approved. Reason: %REJECTION_REASON%. Your reserved funds of %CURRENCY% %AMOUNT% have been returned to your available wallet balance. Please review or update your payout details and resubmit, or contact support if you need assistance.',
    defaultCtaLabel: 'CHECK WALLET BALANCE →',
    defaultCtaPath: '/client/wallet',
    defaultFooter: 'SWAS TASKS Finance Department · YOUR WORK. YOUR OPPORTUNITIES.',
    variables: ['%DISPLAY_NAME%', '%WITHDRAWAL_REFERENCE%', '%AMOUNT%', '%CURRENCY%', '%INSTITUTION%', '%MASKED_ACCOUNT%', '%REJECTION_REASON%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'client_withdrawal_paid',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Email 4 – Withdrawal Payment Completed (Paid)',
    description: 'Sent to client with transaction reference and receipt details once payment completes.',
    defaultHeading: 'Withdrawal Payment Completed',
    defaultSubject: 'SWAS TASKS – Payout Completed (%WITHDRAWAL_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your withdrawal request %WITHDRAWAL_REFERENCE% of %CURRENCY% %AMOUNT% to %INSTITUTION% (%MASKED_ACCOUNT%) has been paid (Transaction Ref: %TRANSACTION_REFERENCE%, Receipt: %RECEIPT_NUMBER%, Paid: %PAYMENT_DATE%). Your official payment receipt is now available in your Client Workplace.',
    defaultCtaLabel: 'VIEW PAYMENT RECEIPT →',
    defaultCtaPath: '/client/receipts',
    defaultFooter: 'SWAS TASKS Finance Department · YOUR WORK. YOUR OPPORTUNITIES.',
    variables: ['%DISPLAY_NAME%', '%WITHDRAWAL_REFERENCE%', '%TRANSACTION_REFERENCE%', '%RECEIPT_NUMBER%', '%PAYMENT_DATE%', '%AMOUNT%', '%CURRENCY%', '%INSTITUTION%', '%MASKED_ACCOUNT%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'client_withdrawal_failed',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Client Withdrawal Transfer Failed',
    description: 'Sent to client when an outbound gateway payout fails.',
    defaultHeading: 'Client Payout Transfer Issue',
    defaultSubject: '%PLATFORM_NAME% – Payout Requires Attention (%CURRENCY% %AMOUNT%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, an outbound payout transfer for request %TRANSACTION_REFERENCE% encountered a gateway failure. Our Finance team is reviewing it and your funds remain safely accounted for.',
    defaultCtaLabel: 'INSPECT WITHDRAWAL →',
    defaultCtaPath: '/client/withdrawals',
    defaultFooter: `Payout support: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%WITHDRAWAL_STATUS%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'referral_registered',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Client Referral Joined Notice',
    description: 'Notifies a referring client when a new client registers using their referral link.',
    defaultHeading: 'Your Referred Client Has Joined SWAS TASKS',
    defaultSubject: '%PLATFORM_NAME% – Your Referral Registered!',
    defaultBody:
      'Hello %DISPLAY_NAME%, %CLIENT_NAME% just created a Client account using your referral link (%TRANSACTION_REFERENCE%). Once they complete and approve their first qualifying task on SWAS TASKS, your $5 USD referral reward will be automatically verified and credited.',
    defaultCtaLabel: 'TRACK MY REFERRALS →',
    defaultCtaPath: '/client/referrals',
    defaultFooter: `Client Referral Programme · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%CLIENT_NAME%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'referral_reward_credited',
    scope: 'public_website',
    category: 'Finance & Withdrawals',
    label: 'Client $5 USD Referral Reward Credited',
    description: 'Confirms when a $5 USD referral reward is qualified and credited after a referred client completes their first task.',
    defaultHeading: 'You Earned a $5.00 USD Referral Reward',
    defaultSubject: '%PLATFORM_NAME% – $5.00 USD Referral Reward Credited',
    defaultBody:
      'Hello %DISPLAY_NAME%, congratulations! Your referred client (%CLIENT_NAME%) completed and approved their first qualifying task (%TASK_TITLE%). Your $5.00 USD referral reward (%CURRENCY% %AMOUNT%, Ref: %TRANSACTION_REFERENCE%) has been recorded in your referral ledger.',
    defaultCtaLabel: 'VIEW REFERRAL REWARDS →',
    defaultCtaPath: '/client/referrals',
    defaultFooter: `SWAS TASKS Client Referral Programme · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%CLIENT_NAME%', '%TASK_TITLE%', '%AMOUNT%', '%CURRENCY%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'support_ticket_submitted',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Support Ticket Submission Confirmation',
    description: 'Sent to user when a new Support Portal ticket is created and logged.',
    defaultHeading: 'Support Ticket Received',
    defaultSubject: '%PLATFORM_NAME% Support – Ticket Received (%TRANSACTION_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, we have received your support ticket (%TRANSACTION_REFERENCE%: "%TASK_TITLE%"). A SWAS TASKS support specialist will review your inquiry shortly.',
    defaultCtaLabel: 'VIEW SUPPORT PORTAL →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `SWAS TASKS Customer Support · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'support_ticket_reply',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'New Support Ticket Reply',
    description: 'Notifies requester or support team when a new reply is posted on a support ticket.',
    defaultHeading: 'New Reply on Your Support Ticket',
    defaultSubject: '%PLATFORM_NAME% Support – New Reply (%TRANSACTION_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, there is a new reply on your support ticket (%TRANSACTION_REFERENCE%: "%TASK_TITLE%"). Open the Support Portal to read and reply.',
    defaultCtaLabel: 'OPEN SUPPORT TICKET →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `SWAS TASKS Customer Support · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'support_ticket_assigned',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Support Ticket Assigned',
    description: 'Sent when a support officer is assigned to handle a ticket.',
    defaultHeading: 'Support Specialist Assigned',
    defaultSubject: '%PLATFORM_NAME% Support – Specialist Assigned (%TRANSACTION_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your support ticket (%TRANSACTION_REFERENCE%: "%TASK_TITLE%") has been assigned to a SWAS TASKS support specialist for review.',
    defaultCtaLabel: 'TRACK SUPPORT TICKET →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `SWAS TASKS Customer Support · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'support_ticket_status_changed',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Support Ticket Status Updated',
    description: 'Notifies requester when a support ticket moves between review stages.',
    defaultHeading: 'Support Ticket Status Updated',
    defaultSubject: '%PLATFORM_NAME% Support – Status Update (%TRANSACTION_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your support ticket (%TRANSACTION_REFERENCE%: "%TASK_TITLE%") status has been updated.',
    defaultCtaLabel: 'VIEW TICKET STATUS →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `SWAS TASKS Customer Support · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'support_ticket_resolved',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Support Ticket Resolved',
    description: 'Sent when a support ticket is resolved or closed by support management.',
    defaultHeading: 'Support Ticket Resolved',
    defaultSubject: '%PLATFORM_NAME% Support – Ticket Resolved (%TRANSACTION_REFERENCE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your support ticket (%TRANSACTION_REFERENCE%: "%TASK_TITLE%") has been marked resolved. Contact us anytime via the Support Portal or WhatsApp Support if you need further assistance.',
    defaultCtaLabel: 'OPEN SUPPORT PORTAL →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `SWAS TASKS Customer Support · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%TRANSACTION_REFERENCE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'account_pending_review',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Account Registration Received (Pending Review)',
    description: 'Mandatory confirmation sent when a newly registered user enters PENDING_REVIEW for administrator screening.',
    defaultHeading: 'Registration Received — Pending Administrator Review',
    defaultSubject: '%PLATFORM_NAME% – Registration Under Review (%EMAIL%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, we have received your %PLATFORM_NAME% registration for %EMAIL% (%INVITATION_ROLE%). Your account is currently PENDING_REVIEW by our Administration team. You will receive an email update as soon as your account is approved or if additional clarification is requested.',
    defaultCtaLabel: 'CHECK REGISTRATION STATUS →',
    defaultCtaPath: '/login',
    defaultFooter: `Account compliance & onboarding · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'account_approved',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Account Approved & Activated',
    description: 'Mandatory notification sent when an administrator approves a pending account registration.',
    defaultHeading: 'Account Approved — Full Access Enabled',
    defaultSubject: '%PLATFORM_NAME% – Your Account Has Been Approved',
    defaultBody:
      'Hello %DISPLAY_NAME%, congratulations! Your %PLATFORM_NAME% account (%EMAIL%) has been approved by Administration for %INVITATION_ROLE% access. Sign in now to access your authorized workspace.',
    defaultCtaLabel: 'OPEN MY WORKSPACE →',
    defaultCtaPath: '/login',
    defaultFooter: `Welcome to ${OFFICIAL_PLATFORM_NAME} · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'account_info_requested',
    scope: 'public_website',
    category: 'Onboarding & Invitations',
    label: 'Account Review — Additional Information Requested',
    description: 'Mandatory notification sent when an administrator requests additional details before approving an account.',
    defaultHeading: 'Additional Information Needed for Account Approval',
    defaultSubject: '%PLATFORM_NAME% – Additional Information Requested (%EMAIL%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, our review team requested additional clarification regarding your %PLATFORM_NAME% registration (%EMAIL%). Reviewer message: %REJECTION_REASON%. Sign in to submit your response and continue review.',
    defaultCtaLabel: 'SUBMIT CLARIFICATION →',
    defaultCtaPath: '/login',
    defaultFooter: `Account screening desk · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%REJECTION_REASON%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'account_rejected',
    scope: 'public_website',
    category: 'Account & Announcements',
    label: 'Account Application Rejected',
    description: 'Mandatory notification sent with mandatory reviewer reason when an account registration is declined.',
    defaultHeading: 'Registration Status Update',
    defaultSubject: '%PLATFORM_NAME% – Account Registration Not Approved',
    defaultBody:
      'Hello %DISPLAY_NAME%, after reviewing your %PLATFORM_NAME% registration (%EMAIL%), our Administration team could not approve your account at this time. Reason: %REJECTION_REASON%. Contact support if you need assistance.',
    defaultCtaLabel: 'CONTACT SUPPORT →',
    defaultCtaPath: '/support-portal',
    defaultFooter: `Compliance review · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%REJECTION_REASON%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
];

export const CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES: EmailEventDefinition[] = [
  {
    id: 'client_invitation',
    templateNumber: 6,
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: '6. Client Invitation Email',
    description: 'Official onboarding invitation link issued to prospective SWAS TASKS clients.',
    defaultHeading: 'You Are Invited to Join SWAS TASKS as a Client',
    defaultSubject: '%PLATFORM_NAME% – Official Client Account Invitation',
    defaultBody:
      'Hello %DISPLAY_NAME%, you have been invited to create a verified Client account on %PLATFORM_NAME% (Role: %INVITATION_ROLE%). This private invitation expires in %INVITATION_EXPIRY%.',
    defaultCtaLabel: 'ACCEPT CLIENT INVITATION →',
    defaultCtaPath: '/join',
    defaultFooter: `Client Management Office · ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'This single-use invitation link expires in %INVITATION_EXPIRY%.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%INVITATION_EXPIRY%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'worker_invitation',
    templateNumber: 7,
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: '7. Worker Invitation Email',
    description: 'Official onboarding invitation dispatched to skilled freelancers/workers.',
    defaultHeading: 'You Are Invited to Join SWAS TASKS as a Worker',
    defaultSubject: '%PLATFORM_NAME% – Official Worker Onboarding Invitation',
    defaultBody:
      'Hello %DISPLAY_NAME%, you have been invited to join %PLATFORM_NAME% as a verified %INVITATION_ROLE%. Register via your secure link within %INVITATION_EXPIRY% to start bidding on paid tasks.',
    defaultCtaLabel: 'ACCEPT WORKER INVITATION →',
    defaultCtaPath: '/register',
    defaultFooter: `Talent Operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Private onboarding link expires in %INVITATION_EXPIRY%.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%INVITATION_EXPIRY%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'staff_invitation',
    templateNumber: 8,
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: '8. Department Staff Invitation Email',
    description: 'Single-use, department-locked staff invitation links issued by administrators.',
    defaultHeading: 'Central Control Centre Staff Invitation',
    defaultSubject: '%PLATFORM_NAME% Central Control Centre – Staff Invitation (%INVITATION_ROLE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, you have been invited to activate your department workplace in the %PLATFORM_NAME% Central Control Centre for role: %INVITATION_ROLE%. Complete verification within %INVITATION_EXPIRY%.',
    defaultCtaLabel: 'COMPLETE STAFF ONBOARDING →',
    defaultCtaPath: '/join',
    defaultFooter: `Central Administration · ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Restricted invitation for %EMAIL%. Expires in %INVITATION_EXPIRY%.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%INVITATION_EXPIRY%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'invitation_accepted',
    templateNumber: 9,
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: '9. Invitation Accepted Confirmation',
    description: 'Confirmation dispatched when an invited user redeems an invitation link.',
    defaultHeading: 'Invitation Successfully Accepted',
    defaultSubject: '%PLATFORM_NAME% – Invitation Accepted (%INVITATION_ROLE%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your invitation for %INVITATION_ROLE% (%EMAIL%) has been successfully redeemed and logged with %PLATFORM_NAME%.',
    defaultCtaLabel: 'OPEN WORKSPACE →',
    defaultCtaPath: '/login',
    defaultFooter: `Invitation compliance log · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'account_suspended',
    templateNumber: 26,
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: '26. Account Suspended Notice',
    description: 'Formal suspension or access-restriction notification dispatched to users or staff.',
    defaultHeading: 'Account Access Suspended',
    defaultSubject: '%PLATFORM_NAME% Compliance – Account Suspended (%EMAIL%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% account (%EMAIL%) has been placed under administrative suspension. Workspace actions are paused pending compliance review.',
    defaultCtaLabel: 'CONTACT COMPLIANCE SUPPORT →',
    defaultCtaPath: '/login',
    defaultFooter: `To appeal this status, email ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Do not create duplicate accounts while an administrative compliance hold is active.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'login_alert',
    templateNumber: 28,
    scope: 'control_centre',
    category: 'Auth & Security',
    label: '28. New Login / Security Alert',
    description: 'Security sign-in alert for clients, workers, staff, and administrators.',
    defaultHeading: 'New Sign-In / Security Alert',
    defaultSubject: '%PLATFORM_NAME% Security Alert – New Sign-In on %EMAIL%',
    defaultBody:
      'Hello %DISPLAY_NAME%, a verified sign-in or session security event was recorded on your %PLATFORM_NAME% account (%EMAIL%). If this was you, no action is needed.',
    defaultCtaLabel: 'REVIEW SECURITY ACTIVITY →',
    defaultCtaPath: '/login',
    defaultFooter: `Account security desk: ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'If you do not recognize this sign-in, reset your password immediately and contact sswastasksorg@gmail.com.',
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%', '%PLATFORM_NAME%'],
    defaultEnabled: true,
  },
  {
    id: 'platform_announcement',
    templateNumber: 30,
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: '30. Platform Announcement',
    description: 'Broadcast announcement dispatched to authorized marketplace or staff audiences.',
    defaultHeading: 'Official Platform Announcement',
    defaultSubject: '%PLATFORM_NAME% – Official Platform Announcement',
    defaultBody:
      'Hello %DISPLAY_NAME%, please review this important operational update from %PLATFORM_NAME% Administration regarding marketplace guidelines and platform enhancements.',
    defaultCtaLabel: 'OPEN SWAS TASKS PORTAL →',
    defaultCtaPath: '/',
    defaultFooter: `Issued by ${OFFICIAL_PLATFORM_NAME} Administration · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: false,
    preferenceCategory: 'platformAnnouncements',
  },
  {
    id: 'scheduled_maintenance',
    templateNumber: 31,
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: '31. Scheduled Maintenance Notification',
    description: 'Advance notice dispatched when scheduled maintenance mode is announced.',
    defaultHeading: 'Scheduled Maintenance Window Notice',
    defaultSubject: '%PLATFORM_NAME% – Scheduled Maintenance Notification',
    defaultBody:
      'Hello %DISPLAY_NAME%, %PLATFORM_NAME% is conducting scheduled infrastructure maintenance to improve reliability and security. Active assignments and KES escrow balances remain safely protected.',
    defaultCtaLabel: 'CHECK PLATFORM STATUS →',
    defaultCtaPath: '/',
    defaultFooter: `Infrastructure Operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    securityNote: 'Ongoing deliverables and escrow ledgers are unaffected during maintenance.',
    variables: ['%DISPLAY_NAME%', '%PLATFORM_NAME%', '%SUBMISSION_DEADLINE%', '%LINK%'],
    defaultEnabled: true,
  },
  // Legacy / auxiliary internal workflow keys
  {
    id: 'staff_registration',
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: 'Staff Registration Notifications',
    description: 'Confirmation dispatched when an invited staff member registers or activates.',
    defaultHeading: 'Staff Workplace Registration Update',
    defaultSubject: '%PLATFORM_NAME% Central Control Centre – Staff Status Update',
    defaultBody:
      'Hello %DISPLAY_NAME%, your %PLATFORM_NAME% Central Control Centre staff registration (%INVITATION_ROLE%) has been updated.',
    defaultCtaLabel: 'OPEN CONTROL CENTRE →',
    defaultCtaPath: '/login',
    defaultFooter: `Super Administrator Governance · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'admin_notification',
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: 'Administrator Notifications',
    description: 'Operational escalations and governance notices sent to authorized administrators.',
    defaultHeading: 'Administrator Action Required',
    defaultSubject: '%PLATFORM_NAME% Control Centre – Administrator Notice',
    defaultBody:
      'Hello %DISPLAY_NAME%, an administrative action or governance item requires your review in the Central Control Centre.',
    defaultCtaLabel: 'REVIEW IN CONTROL CENTRE →',
    defaultCtaPath: '/control-centre',
    defaultFooter: `Central Control Centre · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'security_alert',
    scope: 'control_centre',
    category: 'Auth & Security',
    label: 'Control Centre Security Alerts',
    description: 'High-priority security events, repeated failed login lockouts, and RBAC alerts.',
    defaultHeading: 'Immediate Security Review Required',
    defaultSubject: '%PLATFORM_NAME% Security Alert – Immediate Review Required',
    defaultBody:
      'Hello %DISPLAY_NAME%, the SWAS TASKS Central Control Centre logged a security event that requires administrator verification.',
    defaultCtaLabel: 'INSPECT SECURITY LOGS →',
    defaultCtaPath: '/control-centre',
    defaultFooter: `Security Operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'admin_account_verification',
    scope: 'control_centre',
    category: 'Auth & Security',
    label: 'Staff Account Verification Emails',
    description: 'Staff email verification guidance and account status verification notices.',
    defaultHeading: 'Verify Your Staff Email Address',
    defaultSubject: '%PLATFORM_NAME% Control Centre – Verify Staff Email',
    defaultBody:
      'Hello %DISPLAY_NAME%, verify your staff email address (%EMAIL%) to confirm eligibility for Central Control Centre access.',
    defaultCtaLabel: 'VERIFY STAFF EMAIL →',
    defaultCtaPath: '/verify-email',
    defaultFooter: `Staff compliance · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'admin_password_reset',
    scope: 'control_centre',
    category: 'Auth & Security',
    label: 'Staff Password Reset Notices',
    description: 'Administrator and staff password reset notices and recovery confirmations.',
    defaultHeading: 'Control Centre Password Reset Notice',
    defaultSubject: '%PLATFORM_NAME% Control Centre – Password Reset Notice',
    defaultBody:
      'Hello %DISPLAY_NAME%, a password reset was requested for your Control Centre account (%EMAIL%). Contact sswastasksorg@gmail.com if unauthorized.',
    defaultCtaLabel: 'RESET PASSWORD →',
    defaultCtaPath: '/forgot-password',
    defaultFooter: `Security Operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'department_notification',
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: 'Department Notifications',
    description: 'Department-specific escalations for moderation, disputes, payouts, and API incidents.',
    defaultHeading: 'Department Queue Alert',
    defaultSubject: '%PLATFORM_NAME% Department Alert – Action Required',
    defaultBody:
      'Hello %DISPLAY_NAME%, your assigned %PLATFORM_NAME% department workplace has an item awaiting review.',
    defaultCtaLabel: 'OPEN DEPARTMENT →',
    defaultCtaPath: '/control-centre',
    defaultFooter: `Department Operations · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TASK_TITLE%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'system_announcement',
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: 'Important System Announcements',
    description: 'Internal infrastructure, maintenance, and policy notices sent to Control Centre staff.',
    defaultHeading: 'Important System Announcement',
    defaultSubject: '%PLATFORM_NAME% Control Centre – Important System Announcement',
    defaultBody:
      'Hello %DISPLAY_NAME%, an important system announcement has been issued by the SWAS TASKS Super Administrator.',
    defaultCtaLabel: 'OPEN PORTAL →',
    defaultCtaPath: '/control-centre',
    defaultFooter: `System Governance · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
  },
  {
    id: 'admin_communication',
    scope: 'control_centre',
    category: 'Account & Announcements',
    label: 'Direct Administrative Communications',
    description: 'Direct administrative emails sent from the SWAS TASKS Central Control Centre Composer.',
    defaultHeading: 'Official Communication from SWAS TASKS',
    defaultSubject: '%PLATFORM_NAME% – Official Administrative Communication',
    defaultBody:
      'Hello %DISPLAY_NAME%, please review this official communication from %PLATFORM_NAME% Administration (%EMAIL%).',
    defaultCtaLabel: 'OPEN SWAS TASKS →',
    defaultCtaPath: '/',
    defaultFooter: `Authorized sender: ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'admin_dead_letter_alert',
    scope: 'control_centre',
    category: 'Auth & Security',
    label: 'Dead-Letter Delivery Failure Alert',
    description: 'Critical operational alert sent to Super Administrators when an automated notification exceeds max retries.',
    defaultHeading: 'Automated Email Delivery Failure Alert',
    defaultSubject: '%PLATFORM_NAME% Alert – Automated Notification Dead-Lettered',
    defaultBody:
      'Hello %DISPLAY_NAME%, an automated SWAS MAIL job failed after exhausting maximum retry attempts and was moved to dead-letter inspection.',
    defaultCtaLabel: 'INSPECT SWAS MAIL QUEUE →',
    defaultCtaPath: '/control-centre#/email_centre/failed',
    defaultFooter: `SWAS MAIL Reliability Monitor · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%TRANSACTION_REFERENCE%', '%TASK_TITLE%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
  {
    id: 'admin_pending_registration_alert',
    scope: 'control_centre',
    category: 'Onboarding & Invitations',
    label: 'Admin Alert – New Pending Account Registration',
    description: 'Notifies Super Administrators and User Management admins when a new registration enters PENDING_REVIEW.',
    defaultHeading: 'New Account Awaiting Review',
    defaultSubject: '%PLATFORM_NAME% Control Centre – New Registration Pending Review (%DISPLAY_NAME%)',
    defaultBody:
      'Hello %DISPLAY_NAME%, a new registration (%EMAIL%, role: %INVITATION_ROLE%) is awaiting account screening and approval in the Central Control Centre.',
    defaultCtaLabel: 'OPEN ACCOUNT APPROVALS →',
    defaultCtaPath: '/control-centre#/user_management/account_approvals',
    defaultFooter: `Central Control Centre Governance · ${OFFICIAL_PLATFORM_EMAIL}.`,
    variables: ['%DISPLAY_NAME%', '%EMAIL%', '%INVITATION_ROLE%', '%PLATFORM_NAME%', '%LINK%'],
    defaultEnabled: true,
    mandatory: true,
    preferenceCategory: 'mandatory',
  },
];

export const ALL_EMAIL_NOTIFICATION_TYPES: EmailEventDefinition[] = [
  ...PUBLIC_EMAIL_NOTIFICATION_TYPES,
  ...CONTROL_CENTRE_EMAIL_NOTIFICATION_TYPES,
];

export const OFFICIAL_THIRTY_PLATFORM_TEMPLATES: EmailEventDefinition[] = ALL_EMAIL_NOTIFICATION_TYPES
  .filter((t) => typeof t.templateNumber === 'number')
  .sort((a, b) => (a.templateNumber || 999) - (b.templateNumber || 999));

export const LEGACY_EMAIL_EVENT_ALIASES: Record<string, string> = {
  bid_assignment: 'new_task_assignment',
  payment_released: 'payment_received',
  payment_notification: 'deposit_confirmation',
  withdrawal_notification: 'withdrawal_approved',
  task_posted: 'task_notification',
  task_moderated: 'correction_requested',
  client_registration: 'account_activated',
  client_account_update: 'account_suspended',
  account_verification: 'account_activated',
  login_security: 'login_alert',
  dispute_update: 'dispute_resolved',
};

export function findEmailEventDefinition(eventType: string): EmailEventDefinition | undefined {
  const direct = ALL_EMAIL_NOTIFICATION_TYPES.find((e) => e.id === eventType);
  if (direct) return direct;
  const aliasTarget = LEGACY_EMAIL_EVENT_ALIASES[eventType];
  if (aliasTarget) {
    return ALL_EMAIL_NOTIFICATION_TYPES.find((e) => e.id === aliasTarget);
  }
  return undefined;
}

export const OPTIONAL_EMAIL_PREFERENCE_EVENTS: Record<string, Exclude<EmailPreferenceCategory, 'mandatory'>> = {
  task_created_recommendation: 'taskRecommendations',
  platform_announcement: 'platformAnnouncements',
  promotional_offer: 'promotionalEmails',
  bulk_campaign: 'promotionalEmails',
};

export function getEmailPreferenceCategory(eventType: string): EmailPreferenceCategory {
  const def = findEmailEventDefinition(eventType);
  if (def?.preferenceCategory) return def.preferenceCategory;
  if (eventType in OPTIONAL_EMAIL_PREFERENCE_EVENTS) {
    return OPTIONAL_EMAIL_PREFERENCE_EVENTS[eventType];
  }
  return 'mandatory';
}

export function isMandatoryEmailEvent(eventType: string): boolean {
  return getEmailPreferenceCategory(eventType) === 'mandatory';
}
