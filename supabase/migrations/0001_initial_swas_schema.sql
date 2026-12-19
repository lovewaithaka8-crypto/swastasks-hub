-- ============================================================================
-- SWAS TASKS — Migration 0001: Core Relational Schema (PostgreSQL / Supabase)
-- Preserves original Firebase string UIDs/IDs for non-destructive migration.
-- Zero demo users, zero fake balances, strict decimal precision NUMERIC(16,2).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. IDENTITY, ROLES & PERMISSIONS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.roles (
  id TEXT PRIMARY KEY CHECK (id IN ('super_admin', 'admin', 'staff', 'client', 'worker')),
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_privileged BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id TEXT NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY, -- Preserves Firebase Auth UID verbatim
  supabase_auth_id UUID UNIQUE, -- Linked when user signs into Supabase Auth
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  phone TEXT,
  country_code TEXT,
  country TEXT DEFAULT 'KE',
  region TEXT,
  town TEXT,
  primary_role TEXT NOT NULL DEFAULT 'client' REFERENCES public.roles(id),
  account_type TEXT NOT NULL DEFAULT 'client' CHECK (account_type IN ('client', 'worker', 'hybrid', 'staff', 'admin', 'super_admin')),
  account_status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION' CHECK (
    account_status IN (
      'PENDING_VERIFICATION',
      'PENDING_REVIEW',
      'INFO_REQUESTED',
      'APPROVED',
      'ACTIVE',
      'RESTRICTED',
      'SUSPENDED',
      'REJECTED',
      'BANNED',
      'RECOVERY_REQUESTED'
    )
  ),
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  email_verified_synced_at TIMESTAMPTZ,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  auth_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  requires_password_reset BOOLEAN NOT NULL DEFAULT FALSE, -- Set true for migrated users if hash unsupported
  referral_code TEXT UNIQUE,
  referred_by_code TEXT,
  referred_by_uid TEXT REFERENCES public.users(id),
  profile_image_doc_id TEXT,
  last_login_at TIMESTAMPTZ,
  session_revoked_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  approved_by_uid TEXT,
  review_reason TEXT,
  rejection_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  departments TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  actions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  granted_by_uid TEXT REFERENCES public.users(id),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS public.clients (
  id TEXT PRIMARY KEY, -- Preserves Firestore clients/{clientId}
  owner_uid TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  company_name TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  country_code TEXT,
  country TEXT DEFAULT 'KE',
  region TEXT,
  town TEXT,
  business_description TEXT,
  account_tier TEXT NOT NULL DEFAULT 'individual' CHECK (account_tier IN ('individual', 'business', 'enterprise')),
  account_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  total_projects INTEGER NOT NULL DEFAULT 0 CHECK (total_projects >= 0),
  open_complaints INTEGER NOT NULL DEFAULT 0 CHECK (open_complaints >= 0),
  last_verification_sent_at TIMESTAMPTZ,
  last_verification_status TEXT,
  last_verification_provider TEXT,
  last_verification_message_id TEXT,
  internal_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  reviewed_at TIMESTAMPTZ,
  reviewed_by_uid TEXT,
  review_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.workers (
  id TEXT PRIMARY KEY, -- Preserves Firebase UID
  user_id TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  professional_title TEXT,
  specialization TEXT,
  experience TEXT,
  portfolio_url TEXT,
  skills TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  rating NUMERIC(3,2) NOT NULL DEFAULT 0 CHECK (rating >= 0 AND rating <= 5),
  completed_tasks INTEGER NOT NULL DEFAULT 0 CHECK (completed_tasks >= 0),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  availability_status TEXT NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available', 'busy', 'paused')),
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.staff (
  id TEXT PRIMARY KEY, -- Preserves admin_users/{uid}
  user_id TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  primary_department TEXT NOT NULL,
  departments TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  actions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  staff_role TEXT NOT NULL DEFAULT 'staff',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notification_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.staff_invitations (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE, -- Never store raw single-use invite token
  email TEXT NOT NULL,
  target_role TEXT NOT NULL CHECK (target_role IN ('admin', 'staff', 'client', 'worker')),
  department TEXT,
  actions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  single_use BOOLEAN NOT NULL DEFAULT TRUE,
  requires_phone BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'opened', 'accepted', 'expired', 'revoked')),
  expires_at TIMESTAMPTZ NOT NULL,
  invited_by_uid TEXT REFERENCES public.users(id),
  accepted_by_uid TEXT REFERENCES public.users(id),
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. PRIVATE DOCUMENTS (Cloudflare R2 Metadata — Never Public Confidential URLs)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.documents (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  bucket TEXT NOT NULL DEFAULT 'swas-private-documents',
  object_key TEXT NOT NULL UNIQUE, -- Canonical private R2 object key
  category TEXT NOT NULL CHECK (
    category IN (
      'task_attachment',
      'work_submission',
      'verification_document',
      'profile_image',
      'admin_document',
      'dispute_evidence',
      'reconciliation_evidence',
      'other'
    )
  ),
  original_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 52428800), -- 50 MB max
  sha256_checksum TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'task_participants', 'admin_only')),
  related_task_id TEXT,
  related_submission_id TEXT,
  scan_status TEXT NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'quarantined', 'failed')),
  uploaded_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. TASK MARKETPLACE, PROPOSALS, ASSIGNMENTS, SUBMISSIONS & 90-MIN REVIEWS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.task_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  min_budget NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (min_budget >= 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tasks (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  client_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category_id TEXT REFERENCES public.task_categories(id),
  category_name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KES',
  budget_amount NUMERIC(16,2) NOT NULL CHECK (budget_amount >= 0),
  platform_commission_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (platform_commission_rate >= 0 AND platform_commission_rate <= 100),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('draft', 'pending', 'published', 'active', 'assigned', 'in_progress', 'submitted', 'under_review', 'corrections_requested', 'completed', 'cancelled', 'rejected', 'reported', 'removed')
  ),
  deadline_at TIMESTAMPTZ,
  attachment_doc_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  moderation_notes TEXT,
  qualifies_for_referral_reward BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.proposals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES public.tasks(id) ON DELETE RESTRICT,
  worker_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  amount NUMERIC(16,2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  proposal_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('pending', 'submitted', 'under_review', 'shortlisted', 'clarification_requested', 'accepted', 'rejected', 'withdrawn')
  ),
  clarification_note TEXT,
  clarification_response TEXT,
  rejection_reason TEXT,
  reviewed_by_uid TEXT REFERENCES public.users(id),
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.assignments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES public.tasks(id) ON DELETE RESTRICT,
  proposal_id TEXT REFERENCES public.proposals(id),
  worker_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  client_id TEXT NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  agreed_amount NUMERIC(16,2) NOT NULL CHECK (agreed_amount >= 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'in_progress', 'submitted', 'under_review', 'corrections_requested', 'approved', 'completed', 'cancelled', 'reassigned', 'disputed')
  ),
  due_at TIMESTAMPTZ,
  assigned_by_uid TEXT REFERENCES public.users(id),
  reassigned_from_uid TEXT REFERENCES public.users(id),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.submissions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES public.assignments(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES public.tasks(id) ON DELETE RESTRICT,
  worker_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  summary TEXT NOT NULL DEFAULT '',
  attachment_doc_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('submitted', 'under_review', 'corrections_requested', 'approved', 'rejected', 'resubmitted')
  ),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  review_deadline_at TIMESTAMPTZ NOT NULL, -- Persisted 90-minute SLA deadline (never in-memory!)
  overdue_alert_sent_at TIMESTAMPTZ,
  reminder_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.reviews (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES public.submissions(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES public.tasks(id) ON DELETE RESTRICT,
  assignment_id TEXT NOT NULL REFERENCES public.assignments(id) ON DELETE RESTRICT,
  reviewer_uid TEXT REFERENCES public.users(id),
  reviewer_role TEXT,
  assigned_admin_uid TEXT REFERENCES public.users(id),
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (
    decision IN ('pending', 'approved', 'corrections_requested', 'rejected')
  ),
  notes TEXT NOT NULL DEFAULT '',
  sla_minutes INTEGER NOT NULL DEFAULT 90,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deadline_at TIMESTAMPTZ NOT NULL, -- submission.submitted_at + 90 minutes
  decided_at TIMESTAMPTZ,
  auto_pay_authorized BOOLEAN NOT NULL DEFAULT FALSE, -- Always FALSE unless explicit approved rule
  payout_released BOOLEAN NOT NULL DEFAULT FALSE,
  payout_ledger_entry_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.disputes (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES public.tasks(id),
  assignment_id TEXT REFERENCES public.assignments(id),
  opened_by_uid TEXT NOT NULL REFERENCES public.users(id),
  against_uid TEXT REFERENCES public.users(id),
  reason TEXT NOT NULL,
  evidence_doc_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'resolved', 'dismissed')),
  resolution_notes TEXT,
  resolved_by_uid TEXT REFERENCES public.users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 4. FINANCE, WALLETS, IMMUTABLE LEDGER, WITHDRAWALS, DEPOSITS & REFERRALS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.wallets (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  owner_name TEXT,
  currency TEXT NOT NULL DEFAULT 'KES',
  available_balance NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
  reserved_balance NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (reserved_balance >= 0),
  pending_escrow NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (pending_escrow >= 0),
  total_earned NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (total_earned >= 0),
  total_withdrawn NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (total_withdrawn >= 0),
  preferred_country TEXT DEFAULT 'KE',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payment_gateways (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  supported_countries TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  supported_currencies TEXT[] NOT NULL DEFAULT ARRAY['KES']::TEXT[],
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  supports_deposits BOOLEAN NOT NULL DEFAULT FALSE,
  supports_withdrawals BOOLEAN NOT NULL DEFAULT FALSE,
  config JSONB NOT NULL DEFAULT '{}'::jsonb, -- Non-secret public metadata only; API secrets live in env/Secrets!
  updated_by_uid TEXT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payout_institutions (
  id TEXT PRIMARY KEY,
  gateway_id TEXT REFERENCES public.payment_gateways(id),
  country_code TEXT NOT NULL,
  name TEXT NOT NULL,
  institution_type TEXT NOT NULL CHECK (institution_type IN ('mobile_money', 'bank', 'wallet', 'other')),
  currency TEXT NOT NULL DEFAULT 'KES',
  min_withdrawal NUMERIC(16,2) NOT NULL DEFAULT 0,
  max_withdrawal NUMERIC(16,2) NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  logo_doc_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.fee_settings (
  id TEXT PRIMARY KEY CHECK (id IN ('withdrawal_fee_settings', 'activation_fee_settings', 'referral_settings')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by_uid TEXT REFERENCES public.users(id),
  updated_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  actor_uid TEXT,
  resource_id TEXT,
  status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'completed', 'failed')),
  response_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  owner_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  tx_type TEXT NOT NULL CHECK (
    tx_type IN (
      'deposit',
      'task_payment',
      'worker_earning',
      'platform_commission',
      'referral_reward',
      'activation_fee',
      'withdrawal_reserve',
      'withdrawal_release',
      'withdrawal_settlement',
      'withdrawal_fee',
      'refund',
      'adjustment'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit', 'reserve', 'release')),
  currency TEXT NOT NULL DEFAULT 'KES',
  amount NUMERIC(16,2) NOT NULL CHECK (amount >= 0),
  fee_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  net_amount NUMERIC(16,2) NOT NULL CHECK (net_amount >= 0),
  balance_before NUMERIC(16,2) NOT NULL,
  balance_after NUMERIC(16,2) NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('pending', 'posted', 'reversed', 'failed')),
  description TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.financial_ledger_entries (
  id TEXT PRIMARY KEY,
  owner_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  owner_role TEXT NOT NULL DEFAULT 'client',
  withdrawal_id TEXT,
  deposit_id TEXT,
  transaction_id TEXT REFERENCES public.wallet_transactions(id),
  entry_type TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit', 'reserve', 'release', 'fee')),
  currency TEXT NOT NULL DEFAULT 'KES',
  gross_amount NUMERIC(16,2) NOT NULL,
  fee_amount NUMERIC(16,2) NOT NULL DEFAULT 0,
  net_amount NUMERIC(16,2) NOT NULL,
  balance_before NUMERIC(16,2) NOT NULL,
  balance_after NUMERIC(16,2) NOT NULL,
  reserved_before NUMERIC(16,2) NOT NULL DEFAULT 0,
  reserved_after NUMERIC(16,2) NOT NULL DEFAULT 0,
  institution_id TEXT,
  gateway_id TEXT,
  provider_reference TEXT,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'posted',
  description TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.deposits (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  owner_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  gateway_id TEXT REFERENCES public.payment_gateways(id),
  amount NUMERIC(16,2) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  net_credited NUMERIC(16,2) NOT NULL CHECK (net_credited >= 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  provider_reference TEXT UNIQUE,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'confirmed', 'failed', 'cancelled')),
  purpose TEXT NOT NULL DEFAULT 'wallet_deposit' CHECK (purpose IN ('wallet_deposit', 'task_funding', 'activation_fee')),
  related_task_id TEXT REFERENCES public.tasks(id),
  confirmed_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.withdrawals (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  owner_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  owner_role TEXT NOT NULL DEFAULT 'worker',
  country_code TEXT NOT NULL DEFAULT 'KE',
  institution_id TEXT REFERENCES public.payout_institutions(id),
  gateway_id TEXT REFERENCES public.payment_gateways(id),
  destination_masked TEXT NOT NULL, -- Masked account/phone; encrypted payload stored separately
  destination_encrypted TEXT,
  currency TEXT NOT NULL DEFAULT 'KES',
  requested_amount NUMERIC(16,2) NOT NULL CHECK (requested_amount > 0),
  fee_amount NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  total_wallet_deduction NUMERIC(16,2) NOT NULL CHECK (total_wallet_deduction >= 0),
  net_payout_amount NUMERIC(16,2) NOT NULL CHECK (net_payout_amount >= 0),
  fee_collection_method TEXT NOT NULL DEFAULT 'deduct_from_amount' CHECK (fee_collection_method IN ('add_to_deduction', 'deduct_from_amount')),
  fee_rule_source TEXT,
  idempotency_key TEXT UNIQUE,
  provider_reference TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'under_review', 'approved', 'processing', 'paid', 'rejected', 'failed', 'cancelled')
  ),
  reviewed_by_uid TEXT REFERENCES public.users(id),
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  settled_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.financial_reports (
  id TEXT PRIMARY KEY,
  report_type TEXT NOT NULL CHECK (report_type IN ('daily_reconciliation', 'monthly_revenue', 'fee_summary', 'payout_audit', 'referral_summary')),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  currency TEXT NOT NULL DEFAULT 'KES',
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  discrepancy_count INTEGER NOT NULL DEFAULT 0,
  generated_by TEXT NOT NULL, -- Admin UID or 'cron:reconciliation'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.referrals (
  referred_client_uid TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT, -- Prevents duplicate referral per client
  referrer_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  referral_code TEXT NOT NULL,
  reward_usd NUMERIC(10,2) NOT NULL DEFAULT 5.00 CHECK (reward_usd >= 0),
  fx_rate_kes_per_usd NUMERIC(12,4),
  reward_kes NUMERIC(16,2),
  qualifying_task_id TEXT REFERENCES public.tasks(id),
  qualifying_submission_id TEXT REFERENCES public.submissions(id),
  status TEXT NOT NULL DEFAULT 'pending_task' CHECK (
    status IN ('pending_task', 'qualified_pending_fx', 'credited', 'rejected')
  ),
  credited_tx_id TEXT REFERENCES public.wallet_transactions(id),
  qualified_at TIMESTAMPTZ,
  credited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.referral_transactions (
  id TEXT PRIMARY KEY,
  referred_client_uid TEXT NOT NULL UNIQUE REFERENCES public.referrals(referred_client_uid) ON DELETE RESTRICT,
  referrer_uid TEXT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reward_usd NUMERIC(10,2) NOT NULL,
  reward_kes NUMERIC(16,2),
  fx_rate NUMERIC(12,4),
  currency TEXT NOT NULL DEFAULT 'USD',
  wallet_tx_id TEXT REFERENCES public.wallet_transactions(id),
  status TEXT NOT NULL CHECK (status IN ('qualified_pending_fx', 'credited', 'reversed')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. MESSAGING, NOTIFICATIONS, SWAS MAIL & AUDIT LOGS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.conversations (
  id TEXT PRIMARY KEY,
  participant_uids TEXT[] NOT NULL,
  task_id TEXT REFERENCES public.tasks(id),
  subject TEXT,
  last_message_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_uid TEXT NOT NULL REFERENCES public.users(id),
  body TEXT NOT NULL,
  attachment_doc_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  read_by_uids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  recipient_uid TEXT REFERENCES public.users(id),
  department TEXT,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('resend', 'gmail_oauth')),
  is_default_sender BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  oauth_scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  -- OAuth refresh tokens stored encrypted/server-only; never returned to client
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disconnected', 'reauth_required')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_templates (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL UNIQUE,
  subject_template TEXT NOT NULL,
  html_template TEXT NOT NULL,
  text_template TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_uid TEXT REFERENCES public.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_queue (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  to_email TEXT NOT NULL,
  recipient_uid TEXT REFERENCES public.users(id),
  event_type TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'accepted', 'delivered', 'bounced', 'failed', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  provider TEXT,
  provider_message_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_logs (
  id TEXT PRIMARY KEY,
  queue_id TEXT REFERENCES public.email_queue(id),
  to_email TEXT NOT NULL,
  recipient_uid TEXT REFERENCES public.users(id),
  event_type TEXT NOT NULL,
  department TEXT,
  provider TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'accepted', 'delivered', 'bounced', 'failed', 'not_configured', 'duplicate_blocked')),
  detail TEXT,
  error_message TEXT,
  triggered_by_uid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  actor_email TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  affected_table TEXT NOT NULL,
  affected_record_id TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT,
  reason TEXT,
  result TEXT NOT NULL CHECK (result IN ('success', 'denied', 'failed')),
  correlation_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.security_events (
  id TEXT PRIMARY KEY,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  event_type TEXT NOT NULL,
  actor_uid TEXT,
  ip_address TEXT,
  detail TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cron_jobs_state (
  job_name TEXT PRIMARY KEY,
  last_started_at TIMESTAMPTZ,
  last_completed_at TIMESTAMPTZ,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'running', 'ok', 'error')),
  last_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  environment TEXT NOT NULL,
  commit_sha TEXT,
  notes TEXT,
  deployed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.legacy_source_map (
  source_collection TEXT NOT NULL,
  source_doc_id TEXT NOT NULL,
  target_table TEXT NOT NULL,
  target_id TEXT NOT NULL,
  source_checksum TEXT NOT NULL,
  migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_collection, source_doc_id)
);

-- ----------------------------------------------------------------------------
-- 6. INDEXES
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_users_status ON public.users(account_status);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(primary_role);
CREATE INDEX IF NOT EXISTS idx_clients_status ON public.clients(account_status);
CREATE INDEX IF NOT EXISTS idx_clients_verification ON public.clients(verification_status);
CREATE INDEX IF NOT EXISTS idx_tasks_client ON public.tasks(client_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON public.tasks(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_proposals_task ON public.proposals(task_id, status);
CREATE INDEX IF NOT EXISTS idx_proposals_worker ON public.proposals(worker_uid, status);
CREATE INDEX IF NOT EXISTS idx_assignments_worker ON public.assignments(worker_uid, status);
CREATE INDEX IF NOT EXISTS idx_submissions_deadline ON public.submissions(status, review_deadline_at) WHERE status IN ('submitted', 'under_review', 'resubmitted');
CREATE INDEX IF NOT EXISTS idx_reviews_deadline ON public.reviews(decision, deadline_at) WHERE decision = 'pending';
CREATE INDEX IF NOT EXISTS idx_wallet_tx_owner ON public.wallet_transactions(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_owner ON public.financial_ledger_entries(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON public.withdrawals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deposits_owner ON public.deposits(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals(referrer_uid, status);
CREATE INDEX IF NOT EXISTS idx_documents_owner ON public.documents(owner_uid, category);
CREATE INDEX IF NOT EXISTS idx_documents_task ON public.documents(related_task_id) WHERE related_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conv ON public.messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications(recipient_uid, read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_queue_ready ON public.email_queue(status, next_retry_at) WHERE status IN ('queued', 'failed');
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON public.audit_logs(affected_table, affected_record_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_pending ON public.staff_invitations(status, expires_at) WHERE status IN ('pending', 'opened');
