import crypto from 'node:crypto';
import { serverConfig } from '../config.ts';
import {
  firestoreGetDoc,
  firestoreListCollection,
  firestorePatchFields,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import {
  getAiEmailProvider,
  getAiEnvStatusSummary,
  type AiEmailTone,
  type AiEngineId,
  type AiEngineMode,
  type AiGeneratedEmailOutput,
  type ConnectionHealthStatus,
} from './aiMailProviders.ts';
import { sendViaOrganizationGmail } from './aiMailGmail.ts';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import { buildCorporateEmailHtml } from '../../src/lib/swasEmailBuilder.ts';

export type AiMailCategoryId =
  | 'accounts_security'
  | 'clients_workers'
  | 'tasks_bids'
  | 'finance_withdrawals'
  | 'administration'
  | 'invitations'
  | 'disputes'
  | 'customer_support'
  | 'system_alerts'
  | 'marketing_news'
  | 'referrals'
  | 'compliance'
  | 'departments'
  | 'reminders'
  | 'access_security'
  | 'executive_reports';

export type AiMailCategoryEngine = 'inherit' | AiEngineId;

export type AiMailApprovalPolicy = 'auto_send' | 'require_approval' | 'draft_only' | 'disabled';

export type AiMailQueueStatus =
  | 'draft'
  | 'scheduled'
  | 'pending'
  | 'generating'
  | 'awaiting_approval'
  | 'ready_to_send'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'cancelled';

export interface AiMailCategoryRule {
  id: AiMailCategoryId;
  label: string;
  description: string;
  iconKey: string;
  color: 'sky' | 'purple' | 'emerald' | 'cyan' | 'orange' | 'pink' | 'amber' | 'red' | 'slate' | 'violet' | 'green';
  engine: AiMailCategoryEngine;
  approvalPolicy: AiMailApprovalPolicy;
  lockedToApproval: boolean;
  systemGeneratedPreferred: boolean;
  consentRequired: boolean;
  financialConfirmationRequired: boolean;
  scheduleSupported: boolean;
  defaultTone: AiEmailTone;
  templateId: string;
  recipientRules: string;
  sendingRuleSummary: string;
  events: string[];
}

export interface AiMailProviderHealth {
  status: ConnectionHealthStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
  latencyMs: number | null;
  errorCategory?: string;
  modelAvailable?: boolean;
  checkedModel?: string;
  availableModels?: string[];
}

export interface AiMailConfigRecord {
  configId: 'default';
  engineMode: AiEngineMode;
  openaiModel: string;
  xaiModel: string;
  senderName: string;
  officialEmail: string;
  maxEmailsPerMinute: number;
  maxRetries: number;
  categoryRules: Record<AiMailCategoryId, AiMailCategoryRule>;
  providerHealth: {
    openai: AiMailProviderHealth;
    grok: AiMailProviderHealth;
    gmail: AiMailProviderHealth & {
      connectedEmail: string | null;
      authorizedAt: string | null;
      lastSuccessfulSendAt: string | null;
    };
  };
  updatedAt: string;
  updatedByUid?: string;
  updatedByEmail?: string;
}

export interface AiMailQueueRecord {
  queueId: string;
  idempotencyKey?: string;
  recipientEmail: string;
  recipientName?: string;
  subject: string;
  greeting: string;
  bodyText: string;
  bodyHtmlPreview?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  securityNote?: string;
  category: AiMailCategoryId;
  triggerEvent: string;
  tone: AiEmailTone;
  aiProvider: AiEngineId | 'manual';
  aiModel?: string;
  status: AiMailQueueStatus;
  deliveryState?: 'not_sent' | 'gmail_accepted' | 'delivered_unverified' | 'failed';
  gmailMessageId?: string;
  fromEmail?: string;
  scheduledFor?: string;
  retryCount: number;
  maxRetries: number;
  lastError?: string;
  requiresApproval: boolean;
  approvedByUid?: string;
  approvedByEmail?: string;
  approvedAt?: string;
  confirmedFinancialEvent?: boolean;
  createdByUid?: string;
  createdByEmail?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
}

export interface AiMailUsageRecord {
  usageId: string;
  provider: AiEngineId;
  model: string;
  purpose: 'composer' | 'compare' | 'trigger';
  category: AiMailCategoryId;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  actorUid?: string;
  actorEmail?: string;
  createdAt: string;
}

export interface AiMailAuditRecord {
  auditId: string;
  action: string;
  actorUid: string;
  actorEmail: string;
  target: string;
  result: 'success' | 'failed' | 'blocked';
  detail: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export const LOCKED_SENSITIVE_CATEGORIES: ReadonlySet<AiMailCategoryId> = new Set([
  'disputes',
  'access_security',
  'marketing_news',
]);

const FINANCIAL_CONFIRMATION_EVENTS = new Set([
  'wallet_credited',
  'task_earnings_credited',
  'withdrawal_completed',
  'deposit_confirmed',
  'payment_confirmation',
  'payment_reversal',
  'transaction_receipt',
]);

export function buildDefaultCategoryRules(): Record<AiMailCategoryId, AiMailCategoryRule> {
  return {
    accounts_security: {
      id: 'accounts_security',
      label: 'Accounts & Security',
      description: 'Welcome, verification, registration, approval/activation, suspension, password reset, login alerts, phone verification.',
      iconKey: 'UserCheck',
      color: 'sky',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: true,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Professional',
      templateId: 'tpl_accounts_security',
      recipientRules: 'Verified account owner email only',
      sendingRuleSummary: 'Verification & password resets are system-generated (not AI-dependent).',
      events: [
        'welcome',
        'email_verification',
        'registration_confirmation',
        'account_approved',
        'account_rejected',
        'account_activated',
        'account_suspended',
        'account_restricted',
        'account_reactivated',
        'password_reset',
        'password_changed',
        'new_login',
        'suspicious_login_alert',
        'profile_updated',
        'phone_verification',
      ],
    },
    clients_workers: {
      id: 'clients_workers',
      label: 'Clients & Workers',
      description: 'Client/worker onboarding, posting confirmation, bids, allocation, commencement, reminders, submissions, completions, support.',
      iconKey: 'Users',
      color: 'cyan',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Friendly',
      templateId: 'tpl_clients_workers',
      recipientRules: 'Assigned client or worker record',
      sendingRuleSummary: 'Routine onboarding and workflow notices (AI-generated).',
      events: [
        'client_registration',
        'client_approved',
        'client_activated',
        'client_onboarding',
        'worker_registration',
        'worker_approved',
        'worker_invitation',
        'task_posting_confirmation',
        'new_bid_notification',
        'bid_approved',
        'bid_rejected',
        'task_allocated',
        'task_commenced',
        'deadline_reminder',
        'submission_received',
        'correction_requested',
        'completion_approved',
        'payment_notification',
        'support_response',
      ],
    },
    tasks_bids: {
      id: 'tasks_bids',
      label: 'Tasks & Bids',
      description: 'Task published, bid lifecycle, allocation, start, approaching/overdue deadlines, submissions, corrections, approval, cancellation.',
      iconKey: 'Briefcase',
      color: 'amber',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Professional',
      templateId: 'tpl_tasks_bids',
      recipientRules: 'Task participants (owner, bidder, or assignee)',
      sendingRuleSummary: 'AI-generated operational task lifecycle updates.',
      events: [
        'new_task_published',
        'new_bid_received',
        'bid_awaiting_review',
        'bid_approved',
        'bid_rejected',
        'bid_withdrawn',
        'task_allocated',
        'task_started',
        'deadline_approaching',
        'deadline_overdue',
        'task_submitted',
        'submission_received',
        'corrections_requested',
        'task_resubmitted',
        'task_approved',
        'task_cancelled',
      ],
    },
    finance_withdrawals: {
      id: 'finance_withdrawals',
      label: 'Finance & Withdrawals',
      description: 'Wallet credits, earnings, withdrawal lifecycle, deposits, receipts, reversals, activation/withdrawal fees, statements.',
      iconKey: 'Wallet',
      color: 'emerald',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: true,
      scheduleSupported: false,
      defaultTone: 'Financial Notification',
      templateId: 'tpl_finance_withdrawals',
      recipientRules: 'Verified wallet holder & authorized Finance Admins',
      sendingRuleSummary: 'Confirmations sent ONLY after verified backend transaction.',
      events: [
        'wallet_credited',
        'task_earnings_credited',
        'withdrawal_request_received',
        'withdrawal_under_review',
        'withdrawal_approved',
        'withdrawal_rejected',
        'withdrawal_processing',
        'withdrawal_completed',
        'withdrawal_failed',
        'deposit_received',
        'deposit_confirmed',
        'transaction_receipt',
        'payment_reversal',
        'activation_fee',
        'withdrawal_fee',
        'financial_statement_available',
      ],
    },
    administration: {
      id: 'administration',
      label: 'Administration',
      description: 'Registration alerts, approval queues, pending bids/submissions/withdrawals, disputes, staff invitations, role & department changes.',
      iconKey: 'ShieldCheck',
      color: 'purple',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Official Organizational Announcement',
      templateId: 'tpl_administration',
      recipientRules: 'Active Super Admin & authorized department admins',
      sendingRuleSummary: 'Internal operational alerts for authorized administrators.',
      events: [
        'new_client_alert',
        'new_staff_alert',
        'accounts_awaiting_approval',
        'tasks_awaiting_allocation',
        'bids_awaiting_review',
        'submissions_awaiting_review',
        'deadline_alert',
        'new_withdrawal_request',
        'failed_payment_alert',
        'new_dispute_alert',
        'new_support_request',
        'staff_invitation',
        'role_assigned',
        'department_allocated',
        'admin_action_notification',
        'system_security_alert',
      ],
    },
    invitations: {
      id: 'invitations',
      label: 'Invitations',
      description: 'Staff, department, client, worker, and onboarding invitations plus reminders, acceptance, expiry, and revocation.',
      iconKey: 'UserPlus',
      color: 'green',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Friendly',
      templateId: 'tpl_invitations',
      recipientRules: 'Explicitly invited recipient email address',
      sendingRuleSummary: 'Authorized invitations send automatically once enabled.',
      events: [
        'staff_invitation',
        'department_invitation',
        'client_invitation',
        'worker_invitation',
        'onboarding_invitation',
        'invitation_reminder',
        'invitation_accepted',
        'invitation_expired',
        'invitation_revoked',
      ],
    },
    disputes: {
      id: 'disputes',
      label: 'Disputes (Approval Locked)',
      description: 'Dispute intake, reference confirmation, assignment, evidence requests, investigation, resolution, closure, and appeals.',
      iconKey: 'Scale',
      color: 'red',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: true,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Formal',
      templateId: 'tpl_disputes',
      recipientRules: 'Involved dispute parties & assigned arbitrator',
      sendingRuleSummary: 'Locked: ALWAYS requires human Admin approval before sending.',
      events: [
        'dispute_received',
        'dispute_reference_confirmed',
        'dispute_assigned',
        'additional_evidence_requested',
        'dispute_under_investigation',
        'dispute_resolved',
        'dispute_closed',
        'appeal_received',
        'appeal_decision',
      ],
    },
    customer_support: {
      id: 'customer_support',
      label: 'Customer Support',
      description: 'Support ticket intake, ticket numbers, assignment, replies, extra info requests, resolution, closure, and feedback.',
      iconKey: 'LifeBuoy',
      color: 'sky',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Customer Support',
      templateId: 'tpl_customer_support',
      recipientRules: 'Ticket requester email',
      sendingRuleSummary: 'Routine support updates with verified ticket reference.',
      events: [
        'support_request_received',
        'ticket_number_issued',
        'ticket_assigned',
        'ticket_response',
        'additional_info_requested',
        'ticket_resolved',
        'ticket_closed',
        'feedback_request',
      ],
    },
    system_alerts: {
      id: 'system_alerts',
      label: 'System Alerts',
      description: 'Scheduled maintenance, outages/restoration, releases, security updates, failed jobs, quota warnings, backup outcomes.',
      iconKey: 'Server',
      color: 'orange',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: true,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: true,
      defaultTone: 'Official Organizational Announcement',
      templateId: 'tpl_system_alerts',
      recipientRules: 'System ops admins or affected platform users',
      sendingRuleSummary: 'System-triggered operational status & maintenance notices.',
      events: [
        'scheduled_maintenance',
        'maintenance_reminder',
        'service_interruption',
        'service_restored',
        'new_version_released',
        'security_update',
        'password_security_warning',
        'failed_automated_process',
        'quota_warning',
        'backup_completed',
        'backup_failed',
      ],
    },
    marketing_news: {
      id: 'marketing_news',
      label: 'Marketing & News (Consent + Approval)',
      description: 'New features, announcements, offers, referrals, community news, newsletters, improvements, and policy highlights.',
      iconKey: 'Megaphone',
      color: 'pink',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: true,
      systemGeneratedPreferred: false,
      consentRequired: true,
      financialConfirmationRequired: false,
      scheduleSupported: true,
      defaultTone: 'Friendly',
      templateId: 'tpl_marketing_news',
      recipientRules: 'Opted-in / consented recipients ONLY',
      sendingRuleSummary: 'Locked: Requires explicit recipient consent AND Admin approval.',
      events: [
        'new_features',
        'platform_announcement',
        'special_offer',
        'referral_programme_promo',
        'community_update',
        'newsletter',
        'platform_improvements',
        'policy_change_highlight',
      ],
    },
    referrals: {
      id: 'referrals',
      label: 'Referrals',
      description: 'Referral invitations, new referred signups, approvals, reward pending/credited/rejected notices, programme updates.',
      iconKey: 'Gift',
      color: 'violet',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Friendly',
      templateId: 'tpl_referrals',
      recipientRules: 'Referrer or invited referee email',
      sendingRuleSummary: 'Reward-credited notices require verified backend ledger confirmation.',
      events: [
        'referral_invitation',
        'new_referral_registered',
        'referral_account_approved',
        'referral_reward_pending',
        'referral_reward_credited',
        'referral_reward_rejected',
        'referral_programme_update',
      ],
    },
    compliance: {
      id: 'compliance',
      label: 'Compliance',
      description: 'Terms & conditions, privacy policy, community guidelines, data protection, verification requirements, regulatory updates.',
      iconKey: 'FileText',
      color: 'slate',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Formal',
      templateId: 'tpl_compliance',
      recipientRules: 'All active affected platform accounts',
      sendingRuleSummary: 'Formal legal/policy notices reviewed prior to broadcast.',
      events: [
        'terms_conditions_updated',
        'privacy_policy_updated',
        'community_guidelines_updated',
        'data_protection_notice',
        'verification_requirement',
        'regulatory_announcement',
        'policy_changed',
      ],
    },
    departments: {
      id: 'departments',
      label: 'Departments',
      description: 'Department assignments, internal task notices, meetings, memos, deadline/report reminders, performance & access updates.',
      iconKey: 'Building2',
      color: 'violet',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: true,
      defaultTone: 'Official Organizational Announcement',
      templateId: 'tpl_departments',
      recipientRules: 'Assigned department members & supervisors',
      sendingRuleSummary: 'Internal departmental operations & reporting notifications.',
      events: [
        'new_departmental_assignment',
        'department_task_notification',
        'meeting_invitation',
        'department_notice',
        'department_deadline_reminder',
        'report_submission_reminder',
        'performance_update',
        'department_access_changed',
      ],
    },
    reminders: {
      id: 'reminders',
      label: 'Reminders',
      description: 'Approaching/tomorrow/today deadlines, overdue tasks, pending bids/submissions/withdrawals/verifications, expiring invites.',
      iconKey: 'BellRing',
      color: 'amber',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: true,
      defaultTone: 'Professional',
      templateId: 'tpl_reminders',
      recipientRules: 'Action owner for pending deadline or approval item',
      sendingRuleSummary: 'Automated time-based reminders triggered by real due dates.',
      events: [
        'task_deadline_approaching',
        'task_deadline_tomorrow',
        'task_deadline_today',
        'overdue_task',
        'pending_bid_reminder',
        'pending_submission_review',
        'pending_withdrawal_approval',
        'pending_account_verification',
        'expiring_invitation',
      ],
    },
    access_security: {
      id: 'access_security',
      label: 'Access & Security (Approval Locked)',
      description: 'New device login, password/email changes, unauthorized access, account restriction, permission changes, revocation, 2FA, incidents.',
      iconKey: 'Lock',
      color: 'red',
      engine: 'inherit',
      approvalPolicy: 'require_approval',
      lockedToApproval: true,
      systemGeneratedPreferred: true,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: false,
      defaultTone: 'Formal',
      templateId: 'tpl_access_security',
      recipientRules: 'Affected user & Super Admin security team',
      sendingRuleSummary: 'Locked: Account restrictions/security incidents require Admin approval.',
      events: [
        'new_device_login',
        'password_changed_alert',
        'email_address_changed',
        'unauthorized_access_attempt',
        'account_access_restricted',
        'admin_permission_changed',
        'staff_access_revoked',
        'two_factor_notification',
        'security_incident',
      ],
    },
    executive_reports: {
      id: 'executive_reports',
      label: 'Executive Reports',
      description: 'Daily org summary, weekly ops, monthly performance, financial summary, task completion, pending actions, staff activity, system health.',
      iconKey: 'BarChart3',
      color: 'emerald',
      engine: 'inherit',
      approvalPolicy: 'draft_only',
      lockedToApproval: false,
      systemGeneratedPreferred: false,
      consentRequired: false,
      financialConfirmationRequired: false,
      scheduleSupported: true,
      defaultTone: 'Formal',
      templateId: 'tpl_executive_reports',
      recipientRules: 'Super Admin & designated executive stakeholders',
      sendingRuleSummary: 'Admin-configured schedule generated strictly from live metrics.',
      events: [
        'daily_organizational_summary',
        'weekly_operations_summary',
        'monthly_performance_report',
        'financial_summary_report',
        'task_completion_report',
        'pending_administrative_actions',
        'staff_activity_report',
        'system_health_report',
      ],
    },
  };
}

export function buildDefaultAiMailConfig(): AiMailConfigRecord {
  const env = getAiEnvStatusSummary();
  return {
    configId: 'default',
    engineMode: 'openai',
    openaiModel: env.openaiDefaultModel,
    xaiModel: env.xaiDefaultModel,
    senderName: serverConfig.emailSenderName || 'SWAS TASKS | Automated Notifications',
    officialEmail: serverConfig.officialPlatformEmail,
    maxEmailsPerMinute: 20,
    maxRetries: serverConfig.emailMaxRetries || 4,
    categoryRules: buildDefaultCategoryRules(),
    providerHealth: {
      openai: { status: 'disconnected', lastCheckedAt: null, lastError: null, latencyMs: null },
      grok: { status: 'disconnected', lastCheckedAt: null, lastError: null, latencyMs: null },
      gmail: {
        status: 'disconnected',
        lastCheckedAt: null,
        lastError: null,
        latencyMs: null,
        connectedEmail: null,
        authorizedAt: null,
        lastSuccessfulSendAt: null,
      },
    },
    updatedAt: new Date().toISOString(),
  };
}

export function resolveEngineForCategory(config: AiMailConfigRecord, category: AiMailCategoryId): {
  engine: AiEngineId;
  model: string;
} {
  const catEngine = config.categoryRules[category]?.engine;
  let chosen: AiEngineId;
  // Strictly enforce global engine selection so only the selected engine generates the final email
  if (config.engineMode === 'openai') {
    chosen = 'openai';
  } else if (config.engineMode === 'grok') {
    chosen = 'grok';
  } else {
    // Manual Per-Category mode honors each category's saved assignment across all 16 categories
    chosen = catEngine === 'grok' ? 'grok' : 'openai';
  }
  return {
    engine: chosen,
    model: chosen === 'openai' ? config.openaiModel : config.xaiModel,
  };
}

export function enforceApprovalPolicy(
  category: AiMailCategoryId,
  requestedPolicy: AiMailApprovalPolicy
): AiMailApprovalPolicy {
  if (LOCKED_SENSITIVE_CATEGORIES.has(category)) {
    return requestedPolicy === 'disabled' ? 'disabled' : 'require_approval';
  }
  return requestedPolicy;
}

const g = globalThis as unknown as {
  __swasAiMailSendTimestamps?: number[];
};

function checkAndRecordRateLimit(maxPerMinute: number): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const list = (g.__swasAiMailSendTimestamps || []).filter((ts) => ts > windowStart);
  if (list.length >= Math.max(1, maxPerMinute)) {
    g.__swasAiMailSendTimestamps = list;
    return false;
  }
  list.push(now);
  g.__swasAiMailSendTimestamps = list;
  return true;
}

export async function loadAiMailConfig(idToken?: string): Promise<AiMailConfigRecord> {
  const fallback = buildDefaultAiMailConfig();
  const stored = await firestoreGetDoc('ai_mail_config', 'default', idToken).catch(() => null);
  if (!stored) return fallback;

  const defaultRules = buildDefaultCategoryRules();
  const rawRules = (stored.categoryRules && typeof stored.categoryRules === 'object'
    ? stored.categoryRules
    : {}) as Record<string, Partial<AiMailCategoryRule>>;

  const mergedRules = {} as Record<AiMailCategoryId, AiMailCategoryRule>;
  for (const key of Object.keys(defaultRules) as AiMailCategoryId[]) {
    const baseRule = defaultRules[key];
    const override = rawRules[key] || {};
    const requestedPolicy = (override.approvalPolicy || baseRule.approvalPolicy) as AiMailApprovalPolicy;
    mergedRules[key] = {
      ...baseRule,
      engine:
        override.engine === 'grok' || override.engine === 'openai' || override.engine === 'inherit'
          ? override.engine
          : baseRule.engine,
      approvalPolicy: enforceApprovalPolicy(key, requestedPolicy),
      defaultTone: (override.defaultTone as AiEmailTone) || baseRule.defaultTone,
      templateId:
        typeof override.templateId === 'string' && override.templateId.trim()
          ? override.templateId.trim().slice(0, 80)
          : baseRule.templateId,
      recipientRules:
        typeof override.recipientRules === 'string' && override.recipientRules.trim()
          ? override.recipientRules.trim().slice(0, 220)
          : baseRule.recipientRules,
    };
  }

  const storedHealth = (stored.providerHealth && typeof stored.providerHealth === 'object'
    ? stored.providerHealth
    : {}) as Partial<AiMailConfigRecord['providerHealth']>;

  return {
    ...fallback,
    engineMode:
      stored.engineMode === 'grok' || stored.engineMode === 'manual' ? stored.engineMode : 'openai',
    openaiModel: typeof stored.openaiModel === 'string' && stored.openaiModel.trim() ? stored.openaiModel.trim() : fallback.openaiModel,
    xaiModel: typeof stored.xaiModel === 'string' && stored.xaiModel.trim() ? stored.xaiModel.trim() : fallback.xaiModel,
    senderName: typeof stored.senderName === 'string' && stored.senderName.trim() ? stored.senderName.trim() : fallback.senderName,
    officialEmail: serverConfig.officialPlatformEmail,
    maxEmailsPerMinute: Math.min(100, Math.max(1, Number(stored.maxEmailsPerMinute || fallback.maxEmailsPerMinute))),
    maxRetries: Math.min(10, Math.max(1, Number(stored.maxRetries || fallback.maxRetries))),
    categoryRules: mergedRules,
    providerHealth: {
      openai: { ...fallback.providerHealth.openai, ...(storedHealth.openai || {}) },
      grok: { ...fallback.providerHealth.grok, ...(storedHealth.grok || {}) },
      gmail: { ...fallback.providerHealth.gmail, ...(storedHealth.gmail || {}) },
    },
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : fallback.updatedAt,
    updatedByUid: typeof stored.updatedByUid === 'string' ? stored.updatedByUid : undefined,
    updatedByEmail: typeof stored.updatedByEmail === 'string' ? stored.updatedByEmail : undefined,
  };
}

export async function saveAiMailConfig(
  config: AiMailConfigRecord,
  idToken: string
): Promise<AiMailConfigRecord> {
  await firestoreSetDoc('ai_mail_config', 'default', config as unknown as Record<string, unknown>, idToken);
  return config;
}

export async function appendAiMailAudit(params: {
  action: string;
  actorUid: string;
  actorEmail: string;
  target: string;
  result: 'success' | 'failed' | 'blocked';
  detail: string;
  metadata?: Record<string, unknown>;
  idToken: string;
}): Promise<void> {
  const auditId = `aim_aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const record: AiMailAuditRecord = {
    auditId,
    action: params.action,
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    target: params.target,
    result: params.result,
    detail: params.detail.slice(0, 500),
    ...(params.metadata ? { metadata: params.metadata } : {}),
    createdAt: new Date().toISOString(),
  };
  await firestoreSetDoc(
    'ai_mail_audit_logs',
    auditId,
    record as unknown as Record<string, unknown>,
    params.idToken
  ).catch(() => undefined);
}

export async function recordAiMailUsage(params: {
  output: AiGeneratedEmailOutput;
  purpose: 'composer' | 'compare' | 'trigger';
  category: AiMailCategoryId;
  actorUid?: string;
  actorEmail?: string;
  idToken: string;
}): Promise<AiMailUsageRecord> {
  const usageId = `aim_use_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const record: AiMailUsageRecord = {
    usageId,
    provider: params.output.provider,
    model: params.output.model,
    purpose: params.purpose,
    category: params.category,
    inputTokens: params.output.inputTokens,
    outputTokens: params.output.outputTokens,
    totalTokens: params.output.totalTokens,
    estimatedCostUsd: params.output.estimatedCostUsd,
    latencyMs: params.output.latencyMs,
    ...(params.actorUid ? { actorUid: params.actorUid } : {}),
    ...(params.actorEmail ? { actorEmail: params.actorEmail } : {}),
    createdAt: new Date().toISOString(),
  };
  await firestoreSetDoc(
    'ai_mail_usage',
    usageId,
    record as unknown as Record<string, unknown>,
    params.idToken
  ).catch(() => undefined);
  return record;
}

export function buildAiEmailHtmlPreview(params: {
  subject: string;
  greeting: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  categoryLabel?: string;
  securityNote?: string;
}): string {
  return buildCorporateEmailHtml({
    subject: params.subject,
    title: params.subject,
    categoryLabel: params.categoryLabel || 'SWAS TASKS Official Notice',
    greeting: params.greeting,
    bodyText: params.bodyText,
    ctaLabel: params.ctaLabel || undefined,
    ctaUrl: params.ctaUrl || OFFICIAL_PLATFORM_URL,
    securityNote: params.securityNote,
  });
}

export function makeDeterministicQueueId(idempotencyKey?: string): string {
  if (idempotencyKey && idempotencyKey.trim()) {
    const hash = crypto.createHash('sha256').update(idempotencyKey.trim()).digest('hex').slice(0, 20);
    return `aim_q_${hash}`;
  }
  return `aim_q_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

export async function dispatchAiMailQueueItem(params: {
  queueId: string;
  actor: { uid: string; email: string };
  idToken: string;
}): Promise<{ ok: boolean; status: AiMailQueueStatus; gmailMessageId?: string; error?: string }> {
  const docRaw = await firestoreGetDoc('ai_mail_queue', params.queueId, params.idToken);
  if (!docRaw) {
    return { ok: false, status: 'failed', error: 'Queue item not found.' };
  }
  const item = docRaw as unknown as AiMailQueueRecord;
  if (item.status === 'sent' && item.gmailMessageId) {
    return { ok: true, status: 'sent', gmailMessageId: item.gmailMessageId };
  }
  if (item.status === 'cancelled') {
    return { ok: false, status: 'cancelled', error: 'Cancelled items cannot be sent.' };
  }
  if (
    FINANCIAL_CONFIRMATION_EVENTS.has(item.triggerEvent) &&
    item.confirmedFinancialEvent !== true
  ) {
    await appendAiMailAudit({
      action: 'AI_MAIL_FINANCIAL_SEND_BLOCKED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      target: `ai_mail_queue/${params.queueId}`,
      result: 'blocked',
      detail: `Blocked unconfirmed financial event "${item.triggerEvent}" from sending.`,
      idToken: params.idToken,
    });
    return {
      ok: false,
      status: 'failed',
      error: 'Financial notification blocked: backend confirmation of the payment or wallet credit is required.',
    };
  }

  const config = await loadAiMailConfig(params.idToken);
  if (!checkAndRecordRateLimit(config.maxEmailsPerMinute)) {
    return {
      ok: false,
      status: item.status,
      error: `Rate limit reached (${config.maxEmailsPerMinute} emails/min). Retry shortly.`,
    };
  }

  const now = new Date().toISOString();
  await firestorePatchFields(
    'ai_mail_queue',
    params.queueId,
    { status: 'sending', updatedAt: now },
    params.idToken
  ).catch(() => undefined);

  try {
    const categoryLabel = config.categoryRules[item.category]?.label || 'SWAS TASKS Official Notice';
    const sent = await sendViaOrganizationGmail({
      toEmail: item.recipientEmail,
      subject: item.subject,
      greeting: item.greeting,
      bodyText: item.bodyText,
      ctaLabel: item.ctaLabel,
      ctaUrl: item.ctaUrl,
      categoryLabel,
      securityNote: item.securityNote,
      senderName: config.senderName,
    });

    await firestorePatchFields(
      'ai_mail_queue',
      params.queueId,
      {
        status: 'sent',
        deliveryState: 'gmail_accepted',
        gmailMessageId: sent.gmailMessageId,
        fromEmail: sent.fromEmail,
        sentAt: sent.acceptedAt,
        lastError: '',
        updatedAt: sent.acceptedAt,
      },
      params.idToken
    );

    const nextConfig: AiMailConfigRecord = {
      ...config,
      providerHealth: {
        ...config.providerHealth,
        gmail: {
          ...config.providerHealth.gmail,
          status: 'connected',
          connectedEmail: sent.fromEmail,
          lastSuccessfulSendAt: sent.acceptedAt,
          lastCheckedAt: sent.acceptedAt,
          lastError: null,
        },
      },
      updatedAt: sent.acceptedAt,
    };
    await saveAiMailConfig(nextConfig, params.idToken).catch(() => undefined);

    await appendAiMailAudit({
      action: 'AI_MAIL_SENT_GMAIL_ACCEPTED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      target: `ai_mail_queue/${params.queueId}`,
      result: 'success',
      detail: `Accepted by Gmail API for ${item.recipientEmail} (Message ID: ${sent.gmailMessageId}).`,
      metadata: {
        provider: item.aiProvider,
        model: item.aiModel || null,
        category: item.category,
        triggerEvent: item.triggerEvent,
        gmailMessageId: sent.gmailMessageId,
      },
      idToken: params.idToken,
    });

    return { ok: true, status: 'sent', gmailMessageId: sent.gmailMessageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 300) : 'Gmail API send failed.';
    const nextRetryCount = Math.max(0, Number(item.retryCount || 0)) + 1;
    await firestorePatchFields(
      'ai_mail_queue',
      params.queueId,
      {
        status: 'failed',
        deliveryState: 'failed',
        retryCount: nextRetryCount,
        lastError: msg,
        updatedAt: new Date().toISOString(),
      },
      params.idToken
    ).catch(() => undefined);

    await appendAiMailAudit({
      action: 'AI_MAIL_SEND_FAILED',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      target: `ai_mail_queue/${params.queueId}`,
      result: 'failed',
      detail: msg,
      metadata: { recipientEmail: item.recipientEmail, retryCount: nextRetryCount },
      idToken: params.idToken,
    });

    return { ok: false, status: 'failed', error: msg };
  }
}

export async function enqueueSwasAiMailEvent(params: {
  category: AiMailCategoryId;
  triggerEvent: string;
  recipientEmail: string;
  recipientName?: string;
  intent: string;
  subjectHint: string;
  verifiedFacts?: Record<string, string | number | boolean | null | undefined>;
  ctaLabelHint?: string;
  ctaUrl?: string;
  confirmedFinancialEvent?: boolean;
  idempotencyKey?: string;
  actor: { uid: string; email: string };
  idToken: string;
}): Promise<{ queued: boolean; queueId?: string; status?: AiMailQueueStatus; skippedReason?: string }> {
  if (
    FINANCIAL_CONFIRMATION_EVENTS.has(params.triggerEvent) &&
    params.confirmedFinancialEvent !== true
  ) {
    return { queued: false, skippedReason: 'Financial event not confirmed by backend.' };
  }

  const config = await loadAiMailConfig(params.idToken);
  const rule = config.categoryRules[params.category];
  if (!rule || rule.approvalPolicy === 'disabled') {
    return { queued: false, skippedReason: `Category "${params.category}" is disabled.` };
  }

  const queueId = makeDeterministicQueueId(params.idempotencyKey);
  if (params.idempotencyKey) {
    const existing = await firestoreGetDoc('ai_mail_queue', queueId, params.idToken).catch(() => null);
    if (existing) {
      return {
        queued: false,
        queueId,
        status: existing.status as AiMailQueueStatus,
        skippedReason: 'Duplicate event prevented by idempotency key.',
      };
    }
  }

  const { engine, model } = resolveEngineForCategory(config, params.category);
  const now = new Date().toISOString();
  const effectivePolicy = enforceApprovalPolicy(params.category, rule.approvalPolicy);
  const requiresApproval = effectivePolicy !== 'auto_send';

  const baseRecord: AiMailQueueRecord = {
    queueId,
    ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    recipientEmail: params.recipientEmail.trim().toLowerCase(),
    recipientName: params.recipientName,
    subject: params.subjectHint,
    greeting: params.recipientName ? `Hello ${params.recipientName},` : 'Hello,',
    bodyText: params.intent,
    ctaLabel: params.ctaLabelHint || 'Open SWAS TASKS',
    ctaUrl: params.ctaUrl || OFFICIAL_PLATFORM_URL,
    category: params.category,
    triggerEvent: params.triggerEvent,
    tone: rule.defaultTone,
    aiProvider: engine,
    aiModel: model,
    status: 'generating',
    deliveryState: 'not_sent',
    retryCount: 0,
    maxRetries: config.maxRetries,
    requiresApproval,
    confirmedFinancialEvent: params.confirmedFinancialEvent === true,
    createdByUid: params.actor.uid,
    createdByEmail: params.actor.email,
    createdAt: now,
    updatedAt: now,
  };

  await firestoreSetDoc('ai_mail_queue', queueId, baseRecord as unknown as Record<string, unknown>, params.idToken);

  try {
    const provider = getAiEmailProvider(engine);
    const generated = await provider.generateEmail({
      model,
      recipientEmail: baseRecord.recipientEmail,
      recipientName: params.recipientName,
      subjectHint: params.subjectHint,
      intent: params.intent,
      tone: rule.defaultTone,
      categoryLabel: rule.label,
      verifiedFacts: params.verifiedFacts,
      ctaLabelHint: params.ctaLabelHint,
      ctaUrl: params.ctaUrl,
    });

    await recordAiMailUsage({
      output: generated,
      purpose: 'trigger',
      category: params.category,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      idToken: params.idToken,
    });

    const nextStatus: AiMailQueueStatus =
      effectivePolicy === 'draft_only'
        ? 'draft'
        : effectivePolicy === 'require_approval'
        ? 'awaiting_approval'
        : 'ready_to_send';

    await firestorePatchFields(
      'ai_mail_queue',
      queueId,
      {
        subject: generated.subject,
        greeting: generated.greeting,
        bodyText: generated.bodyText,
        ctaLabel: generated.ctaLabel,
        securityNote: generated.securityNote,
        aiModel: generated.model,
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      },
      params.idToken
    );

    if (effectivePolicy === 'auto_send') {
      const dispatched = await dispatchAiMailQueueItem({
        queueId,
        actor: params.actor,
        idToken: params.idToken,
      });
      return { queued: true, queueId, status: dispatched.status };
    }

    return { queued: true, queueId, status: nextStatus };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 260) : 'AI draft generation failed.';
    await firestorePatchFields(
      'ai_mail_queue',
      queueId,
      { status: 'failed', lastError: msg, updatedAt: new Date().toISOString() },
      params.idToken
    ).catch(() => undefined);
    return { queued: true, queueId, status: 'failed' };
  }
}

export async function summarizeAiMailReports(idToken: string): Promise<{
  queueCounts: Record<string, number>;
  usageByProvider: Record<AiEngineId, { calls: number; tokens: number; estimatedCostUsd: number }>;
  totalCalls: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
}> {
  const [queueDocs, usageDocs] = await Promise.all([
    firestoreListCollection('ai_mail_queue', idToken, 200).catch(() => []),
    firestoreListCollection('ai_mail_usage', idToken, 300).catch(() => []),
  ]);

  const queueCounts: Record<string, number> = {
    draft: 0,
    scheduled: 0,
    pending: 0,
    generating: 0,
    awaiting_approval: 0,
    ready_to_send: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const q of queueDocs) {
    const st = String(q.status || 'pending');
    queueCounts[st] = (queueCounts[st] || 0) + 1;
  }

  const usageByProvider: Record<AiEngineId, { calls: number; tokens: number; estimatedCostUsd: number }> = {
    openai: { calls: 0, tokens: 0, estimatedCostUsd: 0 },
    grok: { calls: 0, tokens: 0, estimatedCostUsd: 0 },
  };
  for (const u of usageDocs) {
    const prov = u.provider === 'grok' ? 'grok' : 'openai';
    usageByProvider[prov].calls += 1;
    usageByProvider[prov].tokens += Math.max(0, Number(u.totalTokens || 0));
    usageByProvider[prov].estimatedCostUsd = Number(
      (usageByProvider[prov].estimatedCostUsd + Math.max(0, Number(u.estimatedCostUsd || 0))).toFixed(6)
    );
  }

  return {
    queueCounts,
    usageByProvider,
    totalCalls: usageByProvider.openai.calls + usageByProvider.grok.calls,
    totalTokens: usageByProvider.openai.tokens + usageByProvider.grok.tokens,
    totalEstimatedCostUsd: Number(
      (usageByProvider.openai.estimatedCostUsd + usageByProvider.grok.estimatedCostUsd).toFixed(6)
    ),
  };
}
