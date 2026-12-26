export type EightDepartmentId =
  | 'user_management'
  | 'client_management'
  | 'task_monitoring'
  | 'bids_assignments'
  | 'finance_control'
  | 'api_management'
  | 'activity_logs'
  | 'platform_settings';

export type DepartmentId =
  | 'overview'
  | 'staff_management'
  | 'email_centre'
  | 'google_drive'
  | EightDepartmentId
  | 'system_health'
  | 'support_announcements';

export type AdminRoleId =
  | 'SUPER_ADMIN'
  | 'USER_MANAGEMENT_ADMIN'
  | 'CLIENT_MANAGEMENT_ADMIN'
  | 'TASK_MODERATOR'
  | 'WORKFORCE_OPERATIONS_ADMIN'
  | 'FINANCE_ADMIN'
  | 'API_ADMINISTRATOR'
  | 'AUDIT_ADMINISTRATOR'
  | 'PLATFORM_CONFIGURATION_ADMIN'
  | (string & {});

export type EmailPermission =
  | 'email.view'
  | 'email.compose'
  | 'email.send'
  | 'email.send_bulk'
  | 'email.schedule'
  | 'email.manage_templates'
  | 'email.view_reports'
  | 'email.retry_failed'
  | 'email.manage_settings';

export type JobPermission =
  | 'job.create'
  | 'job.edit'
  | 'job.fund'
  | 'job.allocate'
  | 'job.supervise'
  | 'job.approve'
  | 'job.pay';

export type FinancePermission =
  | 'finance.view'
  | 'finance.review'
  | 'finance.approve'
  | 'finance.reject'
  | 'finance.escalate'
  | 'finance.process_payout'
  | 'finance.manage_gateways'
  | 'finance.reconcile'
  | 'finance.export'
  | 'finance.emergency_control';

export type PaymentArrangement =
  | 'advance_before_work'
  | 'post_approval'
  | 'advance_and_balance';

export type JobFundingStatus = 'unfunded' | 'partially_funded' | 'funded' | 'settled';

export type AssignmentFundingStatus =
  | 'unfunded'
  | 'advance_funded'
  | 'advance_paid'
  | 'fully_funded'
  | 'settled';

export type SupervisionStatus =
  | 'pending_start'
  | 'in_progress'
  | 'submitted'
  | 'corrections_requested'
  | 'client_approved'
  | 'approved'
  | 'rejected';

export type AdminAction =
  | 'view'
  | 'read'
  | 'create'
  | 'edit'
  | 'update'
  | 'approve'
  | 'reject'
  | 'suspend'
  | 'revoke'
  | 'export'
  | 'manage'
  | EmailPermission
  | JobPermission
  | FinancePermission;

export type InvitationType =
  | 'staff_account'
  | 'department_member'
  | 'department_admin'
  | 'client_account'
  | 'worker_account';

export interface AdminUser {
  uid: string;
  email: string;
  displayName: string;
  phone?: string;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  primaryDepartment?: 'all' | EightDepartmentId;
  role: AdminRoleId;
  status: 'pending_verification' | 'active' | 'suspended' | 'deactivated' | 'revoked' | 'rejected';
  verificationStatus?: 'pending_verification' | 'approved' | 'rejected';
  accessStatus?: 'inactive' | 'active' | 'blocked';
  departments: DepartmentId[];
  actions: AdminAction[];
  invitationId?: string;
  invitationType?: InvitationType;
  registeredAt?: string;
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedByName?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  sessionRevokedAt?: string;
  lastLoginAt?: string;
  mfaEnabled?: boolean;
  failedAttempts?: number;
  lockedUntil?: string;
  photoUrl?: string;
  supportAgentActive?: boolean;
  supportResponsibilities?: string;
  supportSchedule?: string;
  notificationPrefs?: {
    emailAlerts?: boolean;
    securityAlerts?: boolean;
    departmentMentions?: boolean;
    dailyDigest?: boolean;
  };
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

export interface StaffInvitation {
  invitationId: string;
  shortCode?: string;
  codeHash?: string;
  tokenHash: string;
  invitationType?: InvitationType;
  fullName?: string;
  email?: string;
  emailRestricted?: boolean;
  phone?: string;
  requiresPhone?: boolean;
  singleUse?: boolean;
  department: EightDepartmentId;
  departmentRole: string;
  permissions: AdminAction[];
  shareMessage?: string;
  inviterName?: string;
  status: 'pending' | 'opened' | 'accepted' | 'expired' | 'revoked';
  expiresAt: string;
  emailDeliveryStatus?: 'sent' | 'not_configured' | 'failed' | 'not_sent';
  openedAt?: string;
  openedCount?: number;
  acceptedCount?: number;
  acceptedByUid?: string;
  acceptedByEmail?: string;
  acceptedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
  revokeReason?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface StaffVerificationAudit {
  auditId: string;
  staffUid: string;
  staffName: string;
  staffEmail: string;
  invitationId?: string;
  department: EightDepartmentId | string;
  assignedRole: string;
  decision: 'registered' | 'approved' | 'rejected' | 'suspended' | 'reactivated';
  previousStatus?: string;
  newStatus: string;
  decidedByUid: string;
  decidedByName?: string;
  decisionReason?: string;
  createdAt: string;
}

export interface DepartmentMessage {
  messageId: string;
  department: EightDepartmentId;
  senderUid: string;
  senderName: string;
  senderRole?: string;
  body: string;
  createdAt: string;
}

export interface StaffLoginHistory {
  loginId: string;
  uid?: string;
  email: string;
  department?: string;
  outcome: 'success' | 'denied' | 'locked' | 'session_revoked';
  detail?: string;
  createdAt: string;
}

export interface MessagingStatus {
  emailConfigured: boolean;
  emailProvider: string;
  emailProviderType?: 'gmail_smtp' | 'gmail_oauth' | 'smtp' | 'resend' | 'none';
  emailStatusLabel?: string;
  officialEmail?: string;
  senderDisplayName?: string;
  replyToEmail?: string;
  smsConfigured: boolean;
  smsProvider: string;
}

export interface GmailAuthCheckResult {
  authorized: boolean;
  connectedEmail: string;
  displayName?: string;
  photoUrl?: string;
  officialEmail: string;
  matchesOfficialEmail: boolean;
  hasGmailSendScope: boolean;
  hasGmailModifyScope?: boolean;
  inboxReadSupported?: boolean;
  historyId?: string;
  scopes: string[];
  expiresInSeconds?: number;
  messagesTotal?: number;
  threadsTotal?: number;
  smtpConfigured: boolean;
  smtpProvider: string;
  error?: string;
  checkedAt: string;
}

export interface EmailVerificationStatus {
  officialEmail: string;
  domain: string;
  providerConnected: boolean;
  providerType: string;
  providerName: string;
  spfStatus: 'verified' | 'missing' | 'unknown';
  spfRecord: string;
  dmarcStatus: 'verified' | 'missing' | 'unknown';
  dmarcRecord: string;
  dkimStatus: 'managed_by_gmail' | 'selector_required' | 'unknown';
  dkimNote: string;
  checkedAt: string;
}

export interface EmailAttachmentMeta {
  name: string;
  contentType: string;
  sizeBytes: number;
  storagePath?: string;
  downloadUrl: string;
}

export type EmailTemplateCategory =
  | 'General Announcements'
  | 'Account Updates'
  | 'Welcome Emails'
  | 'Payment Notifications'
  | 'Important Notices'
  | 'Task Notifications'
  | 'Warnings'
  | 'Support Responses'
  | 'Policy Updates'
  | 'Custom Templates';

export interface EmailTemplateRecord {
  templateId: string;
  name: string;
  category: EmailTemplateCategory | string;
  department: 'all' | EightDepartmentId;
  heading?: string;
  subject: string;
  htmlBody: string;
  textBody?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerText?: string;
  variables?: string[];
  isActive?: boolean;
  usageCount?: number;
  createdByUid?: string;
  createdByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailDraftRecord {
  draftId: string;
  department: 'all' | EightDepartmentId | string;
  recipientEmails?: string[];
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  htmlBody: string;
  textBody?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  templateId?: string;
  attachments?: EmailAttachmentMeta[];
  scheduledFor?: string;
  createdByUid: string;
  createdByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailCampaignRecord {
  campaignId: string;
  name: string;
  department: 'all' | EightDepartmentId | string;
  subject: string;
  htmlBody?: string;
  textBody?: string;
  audienceFilter?: string;
  templateId?: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  bouncedCount?: number;
  status: 'queued' | 'sending' | 'completed' | 'partially_failed' | 'failed' | 'scheduled' | 'cancelled';
  scheduledFor?: string;
  completedAt?: string;
  createdByUid: string;
  createdByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailLogRecord {
  emailLogId: string;
  scope: 'public_website' | 'control_centre';
  department?: 'all' | EightDepartmentId | string;
  kind?: 'automatic' | 'manual' | 'scheduled' | 'bulk';
  eventType: string;
  campaignId?: string;
  recipientEmail: string;
  recipientName?: string;
  recipientUid?: string;
  recipientType?: 'user' | 'worker' | 'client' | 'admin' | 'custom';
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  bodyPreview?: string;
  textBody?: string;
  htmlBody?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  attachments?: EmailAttachmentMeta[];
  fromAddress: string;
  replyToAddress: string;
  provider: string;
  providerMessageId?: string;
  status:
    | 'queued'
    | 'sending'
    | 'sent'
    | 'accepted'
    | 'delivered'
    | 'failed'
    | 'bounced'
    | 'rejected'
    | 'deferred'
    | 'not_configured'
    | 'scheduled'
    | 'cancelled'
    | 'duplicate_blocked';
  errorDetail?: string;
  deliveryStatusDetail?: string;
  bounceReason?: string;
  retryCount?: number;
  batchId?: string;
  scheduledFor?: string;
  sentAt?: string;
  deliveredAt?: string;
  openedAt?: string;
  clickedAt?: string;
  idempotencyKey?: string;
  sourceRecord?: string;
  triggeredByUid?: string;
  triggeredByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailQueueRecord {
  queueId: string;
  idempotencyKey?: string;
  eventType: string;
  department?: string;
  scope?: 'public_website' | 'control_centre';
  recipientEmail: string;
  recipientName?: string;
  recipientUid?: string;
  recipientType?: string;
  subject: string;
  title?: string;
  bodyText?: string;
  bodyHtml?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  status: 'pending' | 'processing' | 'retry_scheduled' | 'sent' | 'dead_letter' | 'cancelled' | 'skipped';
  attempts: number;
  maxRetries: number;
  nextRetryAt?: string;
  lastAttemptAt?: string;
  sentAt?: string;
  lastError?: string;
  provider?: string;
  providerMessageId?: string;
  lockedBy?: string;
  lockedUntil?: string;
  sourceRecord?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailFailureRecord {
  failureId: string;
  queueId: string;
  eventType: string;
  recipientEmail: string;
  recipientUid?: string;
  subject: string;
  attempts: number;
  maxRetries: number;
  errorMessage: string;
  provider?: string;
  status: 'dead_letter' | 'resolved' | 'retried';
  sourceRecord?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmailEventRecord {
  eventId: string;
  queueId?: string;
  eventType: string;
  recipientEmail: string;
  recipientUid?: string;
  status: string;
  provider?: string;
  providerMessageId?: string;
  detail?: string;
  sourceRecord?: string;
  createdAt: string;
}

export interface EmailDeliveryReportRecord {
  dateKey: string;
  sentCount: number;
  failedCount: number;
  deadLetterCount: number;
  skippedCount: number;
  updatedAt: string;
}

export interface EmailRuntimeSettingsRecord {
  settingId: string;
  senderDisplayName: string;
  officialEmail: string;
  replyToEmail: string;
  maxRetries: number;
  backoffBaseSeconds: number;
  lockTtlSeconds: number;
  queueBatchSize: number;
  hourlyLimit: number;
  dailyLimit: number;
  updatedAt?: string;
  updatedBy?: string;
}

export interface EmailPreferenceRecord {
  uid: string;
  email?: string;
  mandatoryEnabled: true;
  taskRecommendations: boolean;
  platformAnnouncements: boolean;
  promotionalEmails: boolean;
  updatedAt: string;
}

export interface EmailRecipientOption {
  id: string;
  uid: string;
  name: string;
  email: string;
  phone?: string;
  companyName?: string;
  recipientType: 'user' | 'worker' | 'client' | 'admin';
  role?: string;
  department: 'all' | EightDepartmentId;
  isFinanceLinked?: boolean;
  status: string;
  accountStatus?: string;
  registrationDate?: string;
  contextLabel?: string;
  sourceRecord?: string;
}

export type CanonicalAccountReviewStatus =
  | 'ACTIVE'
  | 'PENDING_APPROVAL'
  | 'PENDING_VERIFICATION'
  | 'PENDING_REVIEW'
  | 'INFO_REQUESTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'RESTRICTED';

export interface AccountReviewDecisionRecord {
  decisionId: string;
  targetUid: string;
  targetEmail: string;
  targetName: string;
  targetRole: 'worker' | 'client' | 'hybrid';
  decision: 'registered' | 'approved' | 'rejected' | 'info_requested' | 'info_submitted' | 'suspended' | 'reactivated';
  previousStatus: string;
  newStatus: string;
  reason?: string;
  messageToUser?: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  actorType: 'human' | 'automation';
  createdAt: string;
}

export interface UserAccount {
  uid: string;
  email: string;
  firstName?: string;
  lastName?: string;
  fullName: string;
  phone?: string;
  phoneNumber?: string;
  countryCode?: string;
  country?: string;
  region?: string;
  town?: string;
  businessName?: string;
  professionalTitle?: string;
  experience?: string;
  specialization?: string;
  portfolioUrl?: string;
  accountType: 'worker' | 'client' | 'hybrid';
  requestedAccountType?: 'worker' | 'client' | 'hybrid';
  status: 'pending' | 'active' | 'suspended' | 'banned' | 'recovery_requested';
  accountStatus?: CanonicalAccountReviewStatus | string;
  verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected';
  emailVerified?: boolean;
  role?: string;
  skills?: string[];
  reportCount?: number;
  rating?: number;
  completedTasks?: number;
  registrationDate?: string;
  reviewedAt?: string;
  reviewedByUid?: string;
  reviewedByEmail?: string;
  reviewReason?: string;
  infoRequestMessage?: string;
  infoResponseMessage?: string;
  infoRespondedAt?: string;
  rejectionReason?: string;
  approvedAt?: string;
  approvedByUid?: string;
  lastLoginAt?: string;
  referralCode?: string;
  referredByCode?: string;
  referredByUid?: string;
  referredAt?: string;
  activationStatus?: 'pending' | 'active';
  activationFee?: number;
  activationCurrency?: string;
  workplaceAccess?: boolean;
  activationPaymentReference?: string | null;
  activatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClientAccount {
  clientId: string;
  ownerUid: string;
  name: string;
  companyName?: string;
  email: string;
  phone?: string;
  phoneNumber?: string;
  countryCode?: string;
  country?: string;
  region?: string;
  town?: string;
  businessDescription?: string;
  accountTier: 'individual' | 'business' | 'enterprise';
  status: 'pending' | 'active' | 'restricted' | 'suspended';
  accountStatus?: CanonicalAccountReviewStatus | string;
  verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected';
  emailVerified?: boolean;
  emailVerifiedSyncedAt?: string;
  authDisabled?: boolean;
  lastLoginAt?: string;
  lastVerificationSentAt?: string;
  lastVerificationStatus?: string;
  lastVerificationProvider?: string;
  lastVerificationMessageId?: string;
  internalNotes?: Array<{
    noteId: string;
    body: string;
    authorUid: string;
    authorEmail: string;
    authorRole: string;
    createdAt: string;
  }>;
  totalProjects?: number;
  openComplaints?: number;
  registrationDate?: string;
  reviewedAt?: string;
  reviewedByUid?: string;
  reviewedByEmail?: string;
  reviewReason?: string;
  infoRequestMessage?: string;
  infoResponseMessage?: string;
  infoRespondedAt?: string;
  rejectionReason?: string;
  approvedAt?: string;
  approvedByUid?: string;
  referralCode?: string;
  referredByCode?: string;
  referredByUid?: string;
  referredAt?: string;
  activationStatus?: 'pending' | 'active';
  activationFee?: number;
  activationCurrency?: string;
  workplaceAccess?: boolean;
  activationPaymentReference?: string | null;
  activatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReferralRecord {
  referredClientUid: string;
  referredClientName: string;
  referredClientEmail: string;
  referrerUid: string;
  referrerName: string;
  referrerEmail: string;
  referralCode: string;
  status: 'registered' | 'qualified' | 'credited' | 'pending_fx' | 'flagged' | 'suspended';
  qualificationStatus: 'pending' | 'qualified';
  rewardStatus: 'pending' | 'credited' | 'pending_fx' | 'blocked';
  rewardUsd: number;
  rewardKes: number;
  usdToKesRate?: number;
  qualifyingTaskId?: string;
  qualifyingTaskTitle?: string;
  qualifiedAt?: string;
  creditedAt?: string;
  transactionId?: string;
  flagReason?: string;
  reviewedByUid?: string;
  reviewedByEmail?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReferralTransactionRecord {
  transactionId: string;
  referralId: string;
  referrerUid: string;
  referrerEmail?: string;
  referrerName?: string;
  referredClientUid: string;
  referredClientName?: string;
  referralCode: string;
  taskId: string;
  taskTitle?: string;
  amountUsd: number;
  amountKes: number;
  usdToKesRate?: number;
  currency: 'USD' | 'KES';
  status: 'credited' | 'pending_fx' | 'reversed' | 'blocked';
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export type CanonicalTaskStatus =
  | 'draft'
  | 'pending'
  | 'published'
  | 'open_for_proposals'
  | 'paused'
  | 'closed_for_applications'
  | 'under_proposal_review'
  | 'shortlisted'
  | 'assigned'
  | 'active'
  | 'in_progress'
  | 'submitted_for_review'
  | 'under_review'
  | 'under_admin_review'
  | 'corrections_requested'
  | 'resubmitted'
  | 'approved'
  | 'completed'
  | 'cancelled'
  | 'disputed'
  | 'rejected'
  | 'reported'
  | 'removed';

export interface TaskAttachmentMeta {
  docId: string;
  fileName: string;
  extension: string;
  sizeBytes: number;
  mimeType: string;
  category?: string;
}

export interface TaskRecord {
  taskId: string;
  clientId: string;
  clientName?: string;
  title: string;
  description?: string;
  category: string;
  skills?: string[];
  budgetKes: number;
  status: CanonicalTaskStatus;
  deadline?: string;
  expectedCompletionPeriod?: string;
  requiredQualifications?: string | string[];
  applicationsPaused?: boolean;
  applicationsClosed?: boolean;
  expectedDeliveryFormat?: string;
  additionalInstructions?: string;
  referenceAttachments?: TaskAttachmentMeta[];
  proposalCount?: number;
  universalLinkCode?: string;
  assignedWorkerUid?: string;
  assignedWorkerName?: string;
  assignedAt?: string;
  reportReason?: string;
  moderationNotes?: string;
  jobSource?: 'client' | 'admin_staff';
  fundingStatus?: JobFundingStatus;
  fundedAmountKes?: number;
  paymentArrangement?: PaymentArrangement;
  advanceAmountKes?: number;
  remainingBalanceKes?: number;
  paymentConditions?: string;
  approvalRequired?: boolean;
  allocationMode?: 'open_bidding' | 'individual' | 'team';
  assignedTeamName?: string;
  createdByUid?: string;
  createdByEmail?: string;
  fundedByUid?: string;
  fundedAt?: string;
  fundingReference?: string;
  publishedByUid?: string;
  publishedAt?: string;
  clientBidStage?: string;
  approvedBudgetKes?: number;
  approvedByUid?: string;
  approvedByEmail?: string;
  approvedAt?: string;
  rejectionReason?: string;
  infoRequestMessage?: string;
  infoResponseMessage?: string;
  allocationNote?: string;
  referenceCode?: string;
  originalClientId?: string;
  originalClientName?: string;
  clientAllocationStage?: string;
  clientVerificationStatus?: string;
  clientAllocatedAt?: string;
  clientAllocatedByUid?: string;
  clientAllocatedByEmail?: string;
  clientVerifiedAt?: string;
  clientVerifiedByUid?: string;
  clientDeclinedAt?: string;
  clientDeclineReason?: string;
  clarificationRequestedAt?: string;
  clarificationMessage?: string;
  adminInChargeUid?: string;
  adminInChargeEmail?: string;
  adminInChargeName?: string;
  mainAdminUid?: string;
  mainAdminEmail?: string;
  mainAdminName?: string;
  clientAllocationId?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskCategory {
  categoryId: string;
  name: string;
  slug: string;
  description?: string;
  active: boolean;
  minBudgetKes?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BidRecord {
  bidId: string;
  taskId: string;
  taskTitle?: string;
  workerUid: string;
  workerName?: string;
  clientId: string;
  amountKes: number;
  proposal?: string;
  assignmentId?: string;
  acceptedAt?: string;
  rejectionReason?: string;
  clarificationNote?: string;
  clarificationResponse?: string;
  estimatedDeliveryDuration?: string;
  proposedDeadline?: string;
  approvedDeadline?: string;
  approvedAmountKes?: number;
  bidderRole?: 'client' | 'worker';
  status:
    | 'pending'
    | 'submitted'
    | 'under_review'
    | 'shortlisted'
    | 'clarification_requested'
    | 'accepted'
    | 'rejected'
    | 'withdrawn';
  createdAt: string;
  updatedAt: string;
}

export interface TeamMemberAllocation {
  uid: string;
  name: string;
  role?: string;
  sharePercent?: number;
}

export interface AssignmentRecord {
  assignmentId: string;
  taskId: string;
  taskTitle?: string;
  bidId?: string;
  workerUid: string;
  workerName?: string;
  clientId: string;
  clientName?: string;
  agreedAmountKes: number;
  status:
    | 'active'
    | 'in_progress'
    | 'submitted'
    | 'under_admin_review'
    | 'revision_requested'
    | 'approved'
    | 'completed'
    | 'disputed'
    | 'cancelled';
  deadline?: string;
  approvedDeadline?: string;
  adminApprovedAt?: string;
  adminApprovedByUid?: string;
  adminApprovedByEmail?: string;
  deadlineExtendedAt?: string;
  deadlineExtendedByUid?: string;
  deadlineExtensionReason?: string;
  deadlineExtensionCount?: number;
  startedBy?: string;
  startedAt?: string;
  confirmedAt?: string;
  completedAt?: string;
  progressPercent?: number;
  progressNote?: string;
  latestSubmissionId?: string;
  latestSubmissionVersion?: number;
  submissionUrl?: string;
  disputeReason?: string;
  adminResolutionNote?: string;
  allocationType?: 'individual' | 'team' | 'client_bid';
  teamName?: string;
  teamMemberUids?: string[];
  teamMembers?: TeamMemberAllocation[];
  paymentArrangement?: PaymentArrangement;
  advanceAmountKes?: number;
  remainingBalanceKes?: number;
  advancePaidKes?: number;
  advancePaidAt?: string;
  advancePaidByUid?: string;
  advanceTxId?: string;
  finalPaidKes?: number;
  finalPaidAt?: string;
  finalPaidByUid?: string;
  finalTxId?: string;
  paymentConditions?: string;
  approvalRequired?: boolean;
  fundingStatus?: AssignmentFundingStatus;
  fundedAmountKes?: number;
  supervisionStatus?: SupervisionStatus;
  correctionNotes?: string;
  allocatedByUid?: string;
  allocatedByEmail?: string;
  allocatedAt?: string;
  reassignmentCount?: number;
  lastReassignedByUid?: string;
  lastReassignedByEmail?: string;
  lastReassignedAt?: string;
  lastReassignmentReason?: string;
  cancelledByUid?: string;
  cancelledByEmail?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  reviewedByUid?: string;
  reviewedAt?: string;
  reviewDeadlineAt?: string;
  clientApprovedByUid?: string;
  clientApprovedAt?: string;
  approvedByUid?: string;
  approvedAt?: string;
  walletCreditStatus?: 'pending_credit' | 'credited' | 'credit_failed';
  walletCreditTxId?: string;
  walletCreditRef?: string;
  walletCreditAmountKes?: number;
  walletCreditedAt?: string;
  walletCreditedByUid?: string;
  walletCreditError?: string;
  walletCreditAttemptedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkSubmission {
  submissionId: string;
  assignmentId: string;
  taskId: string;
  taskTitle?: string;
  title?: string;
  version?: number;
  workerUid: string;
  workerName?: string;
  clientId: string;
  summary?: string;
  deliverableUrl?: string;
  documentIds?: string[];
  revisionCount?: number;
  status: 'submitted' | 'under_admin_review' | 'revision_requested' | 'approved' | 'rejected';
  reviewerNote?: string;
  reviewDeadlineAt?: string;
  clientReviewStatus?: string;
  clientApprovedByUid?: string;
  clientApprovedAt?: string;
  adminApprovedByUid?: string;
  adminApprovedAt?: string;
  walletCreditStatus?: 'pending_credit' | 'credited' | 'credit_failed';
  walletCreditTxId?: string;
  walletCreditRef?: string;
  walletCreditAmountKes?: number;
  walletCreditedAt?: string;
  walletCreditError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DisputeRecord {
  disputeId: string;
  assignmentId: string;
  taskId: string;
  taskTitle?: string;
  openedByUid: string;
  openedByRole: 'client' | 'worker';
  againstUid?: string;
  reason: string;
  evidenceUrl?: string;
  status: 'open' | 'under_review' | 'resolved_client' | 'resolved_worker' | 'dismissed';
  resolutionNote?: string;
  resolvedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentGatewayStatus {
  mpesaConfigured: boolean;
  mpesaEnvironment: string;
  mpesaProvider: string;
  currency: string;
}

export interface WalletRecord {
  walletId: string;
  ownerUid: string;
  ownerName?: string;
  currency: 'KES';
  availableBalanceKes: number;
  pendingEscrowKes: number;
  totalEarnedKes: number;
  reservedBalanceKes?: number;
  totalWithdrawnKes?: number;
  preferredCountry?: string;
  updatedAt: string;
}

export type ClientWithdrawalStatus =
  | 'pending'
  | 'pending_verification'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'paid'
  | 'failed'
  | 'cancelled';

export interface WithdrawalVerificationChecklist {
  confirmClientIdentity: boolean;
  verifyAccountHolderDetails: boolean;
  checkInstitutionAndDestination: boolean;
  verifyAvailableFunds: boolean;
  checkDuplicateRequests: boolean;
  confirmWithdrawalEligibility: boolean;
  completedCount?: number;
  updatedByUid?: string;
  updatedByEmail?: string;
  updatedAt?: string;
}

export type InstitutionAvailabilityStatus =
  | 'available'
  | 'not_connected'
  | 'temporarily_unavailable'
  | 'verification_required'
  | 'unsupported_in_country';

export interface PayoutInstitutionRecord {
  institutionId: string;
  name: string;
  shortName: string;
  countryCode: string;
  supportedCountries: string[];
  category: 'mobile_money' | 'bank' | 'aggregator' | 'crypto';
  gatewayId: string;
  defaultCurrency: string;
  logoUrl?: string;
  supportedPaymentMethods?: string[];
  availabilityStatus: InstitutionAvailabilityStatus;
  settlementMode?: 'automated_gateway' | 'finance_settlement';
  canSelectForWithdrawal: boolean;
  canSaveMethod: boolean;
  availabilityReason: string;
  institutionActive: boolean;
  minAmountKes: number;
  maxAmountKes: number;
  feePercent: number;
  fixedFeeKes: number;
  processingEta: string;
  supportsAccountVerification: boolean;
  requiresBankName: boolean;
  requiresBankCode: boolean;
  requiresBranchCode: boolean;
  requiresPhone: boolean;
  requiresAccountNumber: boolean;
  accountHint: string;
  identifierPattern?: string;
  identifierExample: string;
  description: string;
  isCustom?: boolean;
  updatedAt?: string;
}

export interface AuthorizedWithdrawalDestination {
  identifier: string;
  accountHolderName: string;
  countryCode: string;
  institutionId: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  currency: string;
}

export interface PaymentGatewayRecord {
  gatewayId: string;
  name: string;
  providerType: string;
  environment: 'sandbox' | 'production';
  enabled: boolean;
  configured: boolean;
  connectionStatus: 'connected' | 'not_connected' | 'error' | 'paused';
  missingEnvKeys: string[];
  supportedCountries: string[];
  supportedCurrencies: string[];
  feePercent: number;
  fixedFeeKes: number;
  minAmountKes: number;
  maxAmountKes: number;
  webhookUrl: string;
  lastTestedAt?: string;
  lastTestSuccess?: boolean;
  lastTestMessage?: string;
  updatedAt: string;
  updatedByUid?: string;
}

export interface ClientPayoutMethodRecord {
  methodId: string;
  clientUid: string;
  clientEmail?: string;
  countryCode: string;
  institutionId: string;
  institutionName: string;
  gatewayId: string;
  currency: string;
  category: 'mobile_money' | 'bank' | 'aggregator' | 'crypto';
  accountHolderName: string;
  maskedIdentifier: string;
  lastFour: string;
  bankName?: string;
  bankCode?: string;
  branchCode?: string;
  isDefault: boolean;
  verificationStatus: 'unverified' | 'pending' | 'verified' | 'failed';
  verifiedAccountName?: string;
  verificationNote?: string;
  reverificationRequired?: boolean;
  lastVerifiedAt?: string;
  status: 'active' | 'inactive' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface ClientWithdrawalTimelineEvent {
  status: ClientWithdrawalStatus | string;
  label: string;
  actorUid?: string;
  actorEmail?: string;
  actorRole?: string;
  note?: string;
  timestamp: string;
}

export interface ClientWithdrawalRequest {
  withdrawalId: string;
  withdrawalReference?: string;
  clientUid: string;
  clientName: string;
  clientEmail: string;
  countryCode: string;
  institutionId: string;
  institutionName: string;
  gatewayId: string;
  payoutMethodId: string;
  destinationMasked: string;
  accountHolderName: string;
  currency: string;
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  totalWalletDeductionKes?: number;
  feeCollectionMethod?: 'add_to_deduction' | 'deduct_from_amount';
  feeRuleSource?: string;
  balanceBeforeKes: number;
  reservedBeforeKes: number;
  status: ClientWithdrawalStatus;
  submittedAt?: string;
  verificationDeadlineAt?: string;
  verificationWindowMinutes?: number;
  verificationChecklist?: WithdrawalVerificationChecklist;
  overdue?: boolean;
  overdueFlaggedAt?: string;
  slaWarningSentAt?: string;
  overdueAlertSentAt?: string;
  fundsReleasedAt?: string;
  escalated?: boolean;
  escalationReason?: string;
  escalatedByUid?: string;
  escalatedByEmail?: string;
  escalatedAt?: string;
  reviewedByUid?: string;
  reviewedByEmail?: string;
  reviewedAt?: string;
  reviewNote?: string;
  rejectionReason?: string;
  approvedByUid?: string;
  approvedByEmail?: string;
  approvedAt?: string;
  processedByUid?: string;
  processedByEmail?: string;
  processedAt?: string;
  paidAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  failureReason?: string;
  providerReference?: string;
  transactionId?: string;
  idempotencyKey?: string;
  riskFlags?: string[];
  internalNotes?: Array<{
    noteId: string;
    authorUid: string;
    authorEmail: string;
    authorRole: string;
    body: string;
    createdAt: string;
  }>;
  timeline?: ClientWithdrawalTimelineEvent[];
  receiptNumber?: string;
  reconciled?: boolean;
  reconciledAt?: string;
  reconciledByUid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentTransactionRecord {
  transactionId: string;
  withdrawalId: string;
  clientUid: string;
  clientName?: string;
  gatewayId: string;
  institutionId: string;
  institutionName: string;
  destinationMasked: string;
  currency: string;
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  environment: 'sandbox' | 'production';
  status: 'initiated' | 'processing' | 'paid' | 'failed' | 'reversed' | 'reconciled';
  providerReference?: string;
  providerResponseCode?: string;
  providerMessage?: string;
  webhookReceivedAt?: string;
  initiatedByUid: string;
  initiatedByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FinancialLedgerEntry {
  entryId: string;
  ownerUid: string;
  ownerRole: 'client' | 'worker' | 'platform';
  withdrawalId?: string;
  transactionId?: string;
  entryType:
    | 'withdrawal_reservation'
    | 'withdrawal_release'
    | 'withdrawal_payout_settled'
    | 'platform_fee'
    | 'manual_reconciliation_adjustment'
    | 'referral_bonus';
  direction: 'debit' | 'credit' | 'reserve' | 'release' | 'fee';
  currency: string;
  grossAmountKes: number;
  feeAmountKes: number;
  netAmountKes: number;
  balanceBeforeKes: number;
  balanceAfterKes: number;
  reservedBeforeKes: number;
  reservedAfterKes: number;
  institutionId?: string;
  gatewayId?: string;
  providerReference?: string;
  description: string;
  createdAt: string;
}

export interface FinancialAuditLog {
  auditId: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface GatewayLogRecord {
  logId: string;
  gatewayId: string;
  institutionId?: string;
  withdrawalId?: string;
  transactionId?: string;
  environment: string;
  operation: string;
  httpMethod: string;
  endpoint: string;
  httpStatus?: number;
  success: boolean;
  providerReference?: string;
  errorCode?: string;
  errorMessage?: string;
  requestSummary?: Record<string, unknown>;
  responseSummary?: Record<string, unknown>;
  createdAt: string;
}

export interface FinancialSettingsConfig {
  settingId: 'client_payout_settings';
  minWithdrawalKes: number;
  maxWithdrawalKes: number;
  dailyClientLimitKes: number;
  defaultFeePercent: number;
  defaultFixedFeeKes: number;
  withdrawalsPaused: boolean;
  emergencyPauseReason?: string;
  pausedByUid?: string;
  pausedByEmail?: string;
  pausedAt?: string;
  referralProgramEnabled?: boolean;
  referralRewardUsd?: number;
  usdToKesRate?: number;
  usdToKesUpdatedAt?: string;
  updatedAt: string;
  updatedByUid?: string;
}

export interface TransactionRecord {
  transactionId: string;
  userId: string;
  type:
    | 'client_payment'
    | 'deposit'
    | 'escrow_release'
    | 'platform_fee'
    | 'withdrawal_payout'
    | 'refund'
    | 'job_funding'
    | 'advance_payment'
    | 'balance_payment'
    | 'referral_bonus';
  amountKes: number;
  platformFeeKes?: number;
  currency: 'KES';
  provider?: string;
  providerRef?: string;
  taskId?: string;
  assignmentId?: string;
  fundingRecordId?: string;
  processedByUid?: string;
  processedByEmail?: string;
  note?: string;
  status: 'pending' | 'verified' | 'failed' | 'reversed';
  reconciled?: boolean;
  createdAt: string;
}

export interface JobFundingRecord {
  fundingId: string;
  taskId: string;
  taskTitle: string;
  assignmentId?: string;
  clientId?: string;
  payerName: string;
  fundingSource: 'platform_reserve' | 'client_wallet' | 'mpesa' | 'bank_transfer';
  amountKes: number;
  paymentArrangement: PaymentArrangement;
  advanceAllocatedKes: number;
  balanceReservedKes: number;
  providerRef: string;
  status: 'verified' | 'allocated' | 'settled' | 'refunded';
  fundedByUid: string;
  fundedByEmail?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WithdrawalRequest {
  withdrawalId: string;
  workerUid: string;
  workerName?: string;
  amountKes: number;
  currency: 'KES';
  destinationType: 'mpesa' | 'bank';
  destinationMasked?: string;
  status: 'pending' | 'approved' | 'rejected' | 'paid';
  reviewedBy?: string;
  reviewNote?: string;
  idempotencyKey?: string;
  providerRef?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyRecord {
  keyId: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string[];
  status: 'active' | 'inactive' | 'revoked' | 'expired';
  rateLimitPerMin: number;
  expiresAt?: string;
  lastUsedAt?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectedApp {
  appId: string;
  name: string;
  websiteUrl: string;
  apiBaseUrl?: string;
  allowedOrigins: string[];
  status: 'connected' | 'paused' | 'error';
  lastSuccessAt?: string;
  lastFailureAt?: string;
  updatedAt: string;
}

export interface WebhookConfig {
  webhookId: string;
  url: string;
  events: string[];
  active: boolean;
  secretHint?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiLogRecord {
  logId: string;
  method: string;
  path: string;
  statusCode: number;
  keyId?: string;
  origin?: string;
  durationMs?: number;
  correlationId?: string;
  createdAt: string;
}

export interface ActivityLog {
  eventId: string;
  category:
    | 'system'
    | 'admin'
    | 'user'
    | 'worker'
    | 'client'
    | 'login'
    | 'security'
    | 'api'
    | 'financial'
    | 'account_change';
  actorId: string;
  actorEmail?: string;
  actorRole: string;
  actorType?: 'human' | 'automation';
  department?: string;
  action: string;
  affectedRecord: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  result: 'success' | 'denied' | 'failed';
  correlationId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface SecurityEvent {
  eventId: string;
  severity: 'info' | 'warning' | 'critical';
  eventType: string;
  actorEmail?: string;
  detail: string;
  resolved?: boolean;
  createdAt: string;
}

export interface PlatformSetting {
  sectionId: string;
  platformName?: string;
  tagline?: string;
  primaryColor?: string;
  accentColor?: string;
  logoUrl?: string;
  maintenanceMode?: boolean;
  platformFeePercent?: number;
  minWithdrawalKes?: number;
  allowWorkerRegistration?: boolean;
  allowClientRegistration?: boolean;
  registrationOpen?: boolean;
  registrationStatusChangedAt?: string;
  registrationStatusChangedByUid?: string;
  registrationClosedMessage?: string;
  requireTaskModeration?: boolean;
  termsText?: string;
  privacyText?: string;
  officialEmail?: string;
  senderDisplayName?: string;
  replyToEmail?: string;
  config?: Record<string, unknown>;
  updatedBy?: string;
  updatedAt: string;
}

export interface Announcement {
  announcementId: string;
  title: string;
  body: string;
  audience: 'all' | 'workers' | 'clients' | 'admins';
  active: boolean;
  createdBy: string;
  createdAt: string;
}

export type SupportTicketStatus =
  | 'open'
  | 'under_review'
  | 'assigned'
  | 'awaiting_customer'
  | 'in_progress'
  | 'resolved'
  | 'closed';

export interface SupportTicket {
  ticketId: string;
  requesterUid?: string;
  requesterType: 'client' | 'worker' | 'staff';
  requesterName?: string;
  requesterEmail?: string;
  category?: string;
  subject: string;
  description?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: SupportTicketStatus;
  assignedAdmin?: string;
  assignedOfficerUid?: string;
  assignedOfficerName?: string;
  escalated?: boolean;
  escalatedNote?: string;
  attachmentUrl?: string;
  attachmentName?: string;
  lastMessageAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminNotification {
  notificationId: string;
  recipientUid?: string;
  type:
    | 'user_registration'
    | 'client_registration'
    | 'new_task'
    | 'reported_account'
    | 'dispute'
    | 'withdrawal'
    | 'failed_payment'
    | 'api_failure'
    | 'security_alert'
    | 'system_error'
    | 'staff_invitation'
    | 'staff_verification'
    | 'bid_update'
    | 'assignment_update'
    | 'message'
    | 'job_funding'
    | 'payment_release'
    | 'gateway_alert'
    | 'reconciliation_alert'
    | 'referral';
  department?: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export interface MarketplaceMessage {
  messageId: string;
  assignmentId: string;
  taskId?: string;
  senderUid: string;
  recipientUid: string;
  senderName: string;
  senderRole?: string;
  body: string;
  read?: boolean;
  createdAt: string;
}

export type UnifiedRole = 'super_admin' | 'staff' | 'client' | 'worker' | 'unregistered';

export interface AccountResolutionResponse {
  success: boolean;
  role: UnifiedRole;
  department: string | null;
  departments?: string[];
  permissions: string[];
  accountStatus: string;
  canonicalStatus?: CanonicalAccountReviewStatus | string;
  requestedAccountType?: 'worker' | 'client' | 'hybrid';
  registrationDate?: string;
  verificationStatus?: string;
  accessStatus?: string;
  rejectionReason?: string;
  reviewReason?: string;
  infoRequestMessage?: string;
  infoResponseMessage?: string;
  emailVerified?: boolean;
  email?: string;
  displayName?: string;
  redirectTo: string;
  error?: string;
  profile?: AdminUser | UserAccount | Record<string, unknown>;
  clientProfile?: ClientAccount | null;
}

export interface OverviewMetricsSummary {
  totalUsers: number;
  totalClients: number;
  totalWorkers: number;
  staffAccounts: number;
  pendingRegistrations: number;
  approvedAccounts: number;
  rejectedAccounts: number;
  suspendedAccounts: number;
  publishedJobs: number;
  pendingTasks: number;
  activeAssignments: number;
  completedTasks: number;
  pendingBids: number;
  pendingWorkSubmissions: number;
  pendingPayments: number;
  verifiedPaymentsTotalKes: number;
  pendingWithdrawalsCount: number;
  emailDeliveryIssues: number;
  failedAutomatedOps: number;
  recentErrors: number;
}

export type UniversalLinkEntityType =
  | 'task'
  | 'proposal'
  | 'assignment'
  | 'document'
  | 'dispute'
  | 'withdrawal'
  | 'invitation'
  | 'admin_route'
  | 'password_reset'
  | 'email_verification';

export type UniversalLinkAccessScope =
  | 'public'
  | 'authenticated'
  | 'client_owner'
  | 'assigned_worker'
  | 'participants'
  | 'admin'
  | 'invite_token';

export interface UniversalLinkRecord {
  linkId: string;
  shortCode: string;
  entityType: UniversalLinkEntityType;
  entityId: string;
  targetPath: string;
  canonicalUrl: string;
  shortUrl: string;
  title?: string;
  accessScope: UniversalLinkAccessScope;
  status: 'active' | 'revoked' | 'expired' | 'consumed';
  singleUse?: boolean;
  expiresAt?: string;
  createdByUid?: string;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt?: string;
  lastBrowser?: string;
  openCount: number;
  revokedAt?: string;
  revokedByUid?: string;
  revokedReason?: string;
}

export interface TaskProposal {
  proposalId: string;
  bidId?: string;
  taskId: string;
  taskTitle?: string;
  clientId: string;
  clientName?: string;
  workerUid: string;
  workerName: string;
  workerEmail?: string;
  workerTitle?: string;
  workerSkills?: string[];
  workerRating?: number;
  workerCompletedTasks?: number;
  amountKes: number;
  proposedApproach: string;
  relevantExperience?: string;
  matchingSkills?: string[];
  estimatedDeliveryTime: string;
  estimatedDeliveryDays?: number;
  comments?: string;
  attachmentIds?: string[];
  status:
    | 'submitted'
    | 'pending'
    | 'under_review'
    | 'shortlisted'
    | 'clarification_requested'
    | 'accepted'
    | 'rejected'
    | 'withdrawn';
  assignmentId?: string;
  adminNote?: string;
  clarificationNote?: string;
  clarificationResponse?: string;
  rejectionReason?: string;
  reviewedByUid?: string;
  reviewedByEmail?: string;
  reviewedAt?: string;
  bidderRole?: string;
  proposedDeadline?: string;
  approvedDeadline?: string;
  approvedAmountKes?: number;
  canonicalUrl?: string;
  shortUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskDocumentCategory =
  | 'task_reference'
  | 'proposal_attachment'
  | 'deliverable_submission'
  | 'dispute_evidence';

export interface TaskDocumentRecord {
  docId: string;
  category: TaskDocumentCategory;
  taskId: string;
  proposalId?: string;
  assignmentId?: string;
  submissionId?: string;
  replacesDocId?: string;
  replacedByDocId?: string;
  isSuperseded?: boolean;
  version: number;
  fileName: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  storageUrl: string;
  sha256?: string;
  uploadedByUid: string;
  uploadedByName?: string;
  uploadedByRole?: string;
  accessScope: 'authenticated' | 'participants';
  canonicalUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskReviewRecord {
  reviewId: string;
  assignmentId: string;
  taskId: string;
  submissionId?: string;
  reviewerUid: string;
  reviewerName: string;
  reviewerRole: string;
  decision: 'approve' | 'corrections_requested' | 'reject' | 'mark_completed';
  notes?: string;
  adminOverride?: boolean;
  createdAt: string;
}

export interface TaskCommentRecord {
  commentId: string;
  taskId: string;
  assignmentId?: string;
  proposalId?: string;
  authorUid: string;
  authorName: string;
  authorRole: string;
  body: string;
  createdAt: string;
}

export interface TaskActivityLogRecord {
  logId: string;
  taskId: string;
  assignmentId?: string;
  proposalId?: string;
  documentId?: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface MarketplaceMonitoringSnapshot {
  statusCounts: Record<string, number>;
  totals: {
    totalTasks: number;
    draftTasks: number;
    openForProposals: number;
    underProposalReview: number;
    shortlistedTasks: number;
    assignedAndActive: number;
    submittedForReview: number;
    correctionsRequested: number;
    completedTasks: number;
    disputedTasks: number;
    totalProposals: number;
    proposalsAwaitingReview: number;
    shortlistedProposals: number;
    totalDocuments: number;
    activeUniversalLinks: number;
    overdueDeadlines: number;
  };
  recentTasks: TaskRecord[];
  recentProposals: TaskProposal[];
  recentActivity: TaskActivityLogRecord[];
}

export type SupportAvailabilityStatus = 'online' | 'away' | 'offline';

export interface SupportAgentRosterEntry {
  uid: string;
  displayName: string;
  departmentLabel: string;
  responsibilities?: string;
  schedule?: string;
}

export interface SystemSupportSettings {
  settingId: 'support' | 'default';
  businessName?: string;
  country?: string;
  whatsappEnabled: boolean;
  whatsappNumber: string;
  supportPhone?: string;
  supportPhoneInternational?: string;
  supportEmail?: string;
  countryCode: string;
  whatsappLink: string;
  welcomeMessage: string;
  prefilledMessage: string;
  supportHours: string;
  availabilityStatus: SupportAvailabilityStatus;
  portalHeading?: string;
  portalDescription?: string;
  logoUrl?: string;
  backgroundImageUrl?: string;
  themePrimaryColor?: string;
  themeAccentColor?: string;
  themeSurfaceTone?: 'dark_navy_glass' | 'royal_slate' | 'emerald_night';
  autoResponseEnabled?: boolean;
  autoResponseMessage?: string;
  emergencyNoticeEnabled?: boolean;
  emergencyNoticeTitle?: string;
  emergencyNoticeMessage?: string;
  supportInstructions?: string;
  supportCategories?: string[];
  activeAgents: SupportAgentRosterEntry[];
  isConfigured?: boolean;
  updatedAt: string;
  updatedBy?: string;
}

export interface SupportMessageRecord {
  messageId: string;
  ticketId: string;
  senderUid: string;
  senderName: string;
  senderRole: 'client' | 'worker' | 'staff' | 'super_admin' | 'system';
  body: string;
  attachmentUrl?: string;
  attachmentName?: string;
  isAutoReply?: boolean;
  createdAt: string;
}

export interface SupportFaqItem {
  faqId: string;
  question: string;
  answer: string;
  category: string;
  order: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  updatedByUid?: string;
}

export interface SupportAnnouncementItem {
  announcementId: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  audience: 'all' | 'clients' | 'workers' | 'staff';
  active: boolean;
  createdAt: string;
  updatedAt: string;
  createdByUid?: string;
}

export interface SupportStaffMember {
  uid: string;
  displayName: string;
  email?: string;
  departmentLabel: string;
  roleTitle: string;
  responsibilities?: string;
  schedule?: string;
  active: boolean;
  canEditGlobalContact: boolean;
  updatedAt: string;
  updatedByUid?: string;
}

export interface SystemSyncReport {
  checkedAt: string;
  overallStatus: 'operational' | 'degraded';
  productionUrl: string;
  lastSuccessfulSyncAt: string | null;
  runtime: {
    service: string;
    environment: string;
    isVercelServerless: boolean;
    nodeVersion: string;
    uptimeSeconds: number;
    apiLatencyMs: number;
    status: 'operational' | 'degraded';
  };
  firebase: {
    projectId: string;
    databaseId: string;
    storageBucket: string;
    authDomain: string;
    firestoreReachable: boolean;
    firestoreLatencyMs: number;
    firestoreError: string | null;
    publicConfigPresent: boolean;
    publicConfigUpdatedAt: string | null;
    supportConfigPresent: boolean;
    supportConfigUpdatedAt: string | null;
    maintenanceMode: boolean;
    registrationOpen: boolean;
  };
  github: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    repo: string | null;
    productionBranch: string;
    missingEnvKeys: string[];
    latestCommit: {
      sha: string;
      shortSha: string;
      message: string;
      authorName: string;
      committedAt: string;
      htmlUrl: string;
    } | null;
    recentWorkflowRuns: Array<{
      id: number;
      name: string;
      branch: string;
      status: string;
      conclusion: string | null;
      createdAt: string;
      htmlUrl: string;
      headSha: string;
    }>;
    error: string | null;
    checkedAt: string;
  };
  vercel: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    projectId: string | null;
    projectName: string | null;
    productionUrl: string;
    missingEnvKeys: string[];
    runtime: {
      runningOnVercel: boolean;
      vercelEnv: string | null;
      vercelUrl: string | null;
      gitCommitSha: string | null;
      gitCommitRef: string | null;
      gitCommitMessage: string | null;
    };
    latestProductionDeployment: {
      uid: string;
      name: string;
      url: string;
      state: string;
      target: string | null;
      createdAt: string;
      commitSha: string | null;
      commitMessage: string | null;
      branch: string | null;
      inspectorUrl: string | null;
      canRollback: boolean;
    } | null;
    deployments: Array<{
      uid: string;
      name: string;
      url: string;
      state: string;
      target: string | null;
      createdAt: string;
      commitSha: string | null;
      commitMessage: string | null;
      branch: string | null;
      inspectorUrl: string | null;
      canRollback: boolean;
    }>;
    error: string | null;
    checkedAt: string;
  };
  email: {
    emailConfigured: boolean;
    emailProvider: string;
    emailProviderType: string;
    emailStatusLabel: string;
    officialEmail: string;
    queue: {
      pending: number;
      processing: number;
      retryScheduled: number;
      deadLetter: number;
      sent: number;
      failed: number;
    };
    unresolvedNotificationFailures: number;
  };
  recentErrors: Array<{
    id: string;
    source: 'security_event' | 'email_failure' | 'email_log' | 'api_log';
    severity: string;
    title: string;
    detail: string;
    createdAt: string;
  }>;
  recentConfigAudits: Array<{
    eventId: string;
    action: string;
    affectedRecord: string;
    actorEmail: string;
    changedFields: string[];
    createdAt: string;
  }>;
}

export interface MailAccountRecord {
  accountId: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  label: string;
  provider: 'google_oauth';
  status: 'connected' | 'expired' | 'revoked' | 'disconnected';
  isDefault: boolean;
  isOfficialDefault?: boolean;
  departments: string[];
  scopes: string[];
  inboxSyncEnabled: boolean;
  historyId?: string;
  lastSyncedAt?: string;
  messagesTotal?: number;
  threadsTotal?: number;
  connectedByUid: string;
  connectedByEmail?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MailSettingsRecord {
  settingId: 'default';
  defaultSenderAccountId?: string;
  defaultSenderEmail?: string;
  departmentDefaultAccountMap?: Record<string, string>;
  autoSyncInbox: boolean;
  syncIntervalMinutes: number;
  updatedAt: string;
  updatedByUid?: string;
}

export interface MailInboxAttachment {
  attachmentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentId?: string;
  isInline?: boolean;
}

export interface MailInboxMessage {
  inboxId: string;
  accountId: string;
  accountEmail: string;
  gmailMessageId: string;
  threadId: string;
  rfcMessageId?: string;
  referencesHeader?: string;
  from: string;
  fromEmail: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  snippet: string;
  dateHeader?: string;
  internalDateMs: number;
  labelIds: string[];
  isUnread: boolean;
  isStarred: boolean;
  isSent: boolean;
  isTrash: boolean;
  hasAttachments: boolean;
  attachments?: MailInboxAttachment[];
  syncedAt: string;
  updatedAt: string;
}

export interface MailInboxDetail extends MailInboxMessage {
  textBody: string;
  sanitizedHtmlBody: string;
  attachments: MailInboxAttachment[];
}

export interface MailAuditLogRecord {
  auditId: string;
  action:
    | 'ACCOUNT_CONNECTED'
    | 'ACCOUNT_RECONNECTED'
    | 'ACCOUNT_DISCONNECTED'
    | 'ACCOUNT_UPDATED'
    | 'DEFAULT_SENDER_CHANGED'
    | 'INBOX_SYNCED'
    | 'EMAIL_SENT'
    | 'EMAIL_REPLIED'
    | 'EMAIL_FORWARDED'
    | 'MESSAGE_LABELED'
    | 'AUTH_ERROR';
  actorUid: string;
  actorEmail: string;
  accountId?: string;
  accountEmail?: string;
  targetMessageId?: string;
  detail: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ReleaseManifestConfig {
  currentVersion: string;
  previousVersion: string | null;
  deploymentDate: string;
  commitSha: string | null;
  branch: string;
  deploymentStatus: 'READY' | 'BUILDING' | 'ERROR' | 'CANCELED' | 'ROLLED_BACK';
  releaseNotes: string;
  publishedByEmail: string;
  vercelDeploymentId: string | null;
  failedDeployments: Array<{
    deploymentId: string;
    commitSha: string | null;
    branch: string;
    state: string;
    createdAt: string;
    reason: string;
  }>;
  rollbackHistory: Array<{
    rollbackId: string;
    targetDeploymentId: string;
    targetVersion: string;
    previousVersion: string;
    actorEmail: string;
    status: string;
    timestamp: string;
    note: string;
  }>;
}

export interface SystemReleaseRecord {
  releaseId: string;
  version: string;
  previousVersion: string | null;
  commitSha: string | null;
  branch: string;
  deploymentStatus: 'READY' | 'BUILDING' | 'ERROR' | 'CANCELED' | 'ROLLED_BACK';
  deploymentDate: string;
  releaseNotes: string;
  source: 'build' | 'vercel_sync' | 'manual_publish' | 'rollback';
  vercelDeploymentId: string | null;
  publishedByUid: string;
  publishedByEmail: string;
  createdAt: string;
}

