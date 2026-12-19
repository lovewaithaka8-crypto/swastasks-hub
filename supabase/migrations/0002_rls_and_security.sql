-- ============================================================================
-- SWAS TASKS — Migration 0002: Row Level Security (RLS) & Access Isolation
-- Browser clients can NEVER directly modify wallet balances, ledger entries,
-- roles, audit logs, or another user's private records.
-- All privileged mutations go strictly through Cloudflare Workers (service_role)
-- or audited SECURITY DEFINER RPC functions.
-- ============================================================================

-- Helper functions reading verified Supabase auth UID mapped to public.users.id
CREATE OR REPLACE FUNCTION public.current_swas_uid()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id
  FROM public.users u
  WHERE u.supabase_auth_id = auth.uid()
     OR u.id = auth.uid()::text
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_swas_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.primary_role
  FROM public.users u
  WHERE u.id = public.current_swas_uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_swas_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_swas_role() IN ('super_admin', 'admin'), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_swas_super_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.current_swas_role() = 'super_admin', FALSE);
$$;

-- Enable RLS on ALL tables (deny-by-default)
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_gateways ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fee_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cron_jobs_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_source_map ENABLE ROW LEVEL SECURITY;

-- Public read-only reference tables
CREATE POLICY roles_read_all ON public.roles FOR SELECT USING (TRUE);
CREATE POLICY task_categories_read_active ON public.task_categories FOR SELECT USING (active = TRUE OR public.is_swas_admin());
CREATE POLICY system_releases_read_all ON public.system_releases FOR SELECT USING (TRUE);
CREATE POLICY payout_institutions_read_enabled ON public.payout_institutions FOR SELECT USING (enabled = TRUE OR public.is_swas_admin());

-- Users: own profile read + limited non-privileged read by admins
CREATE POLICY users_select_own_or_admin ON public.users
  FOR SELECT USING (id = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY users_update_own_safe ON public.users
  FOR UPDATE USING (id = public.current_swas_uid())
  WITH CHECK (
    id = public.current_swas_uid()
    AND primary_role = (SELECT primary_role FROM public.users WHERE id = public.current_swas_uid())
    AND account_status = (SELECT account_status FROM public.users WHERE id = public.current_swas_uid())
    AND email_verified = (SELECT email_verified FROM public.users WHERE id = public.current_swas_uid())
  );

-- Clients, Workers, Staff
CREATE POLICY clients_select_own_or_admin ON public.clients
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY workers_select_own_or_admin ON public.workers
  FOR SELECT USING (user_id = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY staff_select_self_or_admin ON public.staff
  FOR SELECT USING (user_id = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY invitations_admin_only ON public.staff_invitations
  FOR SELECT USING (public.is_swas_admin());

-- Documents: strict private isolation (no public anonymous access!)
CREATE POLICY documents_select_authorized ON public.documents
  FOR SELECT USING (
    owner_uid = public.current_swas_uid()
    OR public.is_swas_admin()
    OR (
      visibility = 'task_participants'
      AND related_task_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.assignments a
        WHERE a.task_id = documents.related_task_id
          AND (a.worker_uid = public.current_swas_uid())
      )
    )
  );

-- Tasks & Marketplace
CREATE POLICY tasks_select_policy ON public.tasks
  FOR SELECT USING (
    status IN ('published', 'active')
    OR client_uid = public.current_swas_uid()
    OR public.is_swas_admin()
    OR EXISTS (
      SELECT 1 FROM public.assignments a
      WHERE a.task_id = tasks.id AND a.worker_uid = public.current_swas_uid()
    )
  );

CREATE POLICY proposals_select_participant_or_admin ON public.proposals
  FOR SELECT USING (
    worker_uid = public.current_swas_uid()
    OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = proposals.client_id AND c.owner_uid = public.current_swas_uid())
    OR public.is_swas_admin()
  );

CREATE POLICY assignments_select_participant_or_admin ON public.assignments
  FOR SELECT USING (
    worker_uid = public.current_swas_uid()
    OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = assignments.client_id AND c.owner_uid = public.current_swas_uid())
    OR public.is_swas_admin()
  );

CREATE POLICY submissions_select_participant_or_admin ON public.submissions
  FOR SELECT USING (
    worker_uid = public.current_swas_uid()
    OR EXISTS (
      SELECT 1 FROM public.assignments a
      JOIN public.clients c ON c.id = a.client_id
      WHERE a.id = submissions.assignment_id AND c.owner_uid = public.current_swas_uid()
    )
    OR public.is_swas_admin()
  );

CREATE POLICY reviews_select_admin_or_worker ON public.reviews
  FOR SELECT USING (
    public.is_swas_admin()
    OR EXISTS (SELECT 1 FROM public.submissions s WHERE s.id = reviews.submission_id AND s.worker_uid = public.current_swas_uid())
  );

-- Financial tables: READ-ONLY for owners/admins. ZERO client INSERT/UPDATE/DELETE policies!
CREATE POLICY wallets_select_own_or_admin ON public.wallets
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY wallet_tx_select_own_or_admin ON public.wallet_transactions
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY ledger_select_own_or_admin ON public.financial_ledger_entries
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY deposits_select_own_or_admin ON public.deposits
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY withdrawals_select_own_or_admin ON public.withdrawals
  FOR SELECT USING (owner_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY referrals_select_party_or_admin ON public.referrals
  FOR SELECT USING (
    referrer_uid = public.current_swas_uid()
    OR referred_client_uid = public.current_swas_uid()
    OR public.is_swas_admin()
  );
CREATE POLICY financial_reports_admin_only ON public.financial_reports
  FOR SELECT USING (public.is_swas_admin());
CREATE POLICY fee_settings_read_public ON public.fee_settings
  FOR SELECT USING (TRUE);

-- Realtime Messages & Notifications
CREATE POLICY conversations_select_participant ON public.conversations
  FOR SELECT USING (public.current_swas_uid() = ANY(participant_uids) OR public.is_swas_admin());
CREATE POLICY messages_select_participant ON public.messages
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (public.current_swas_uid() = ANY(c.participant_uids) OR public.is_swas_admin())
    )
  );
CREATE POLICY notifications_select_recipient_or_admin ON public.notifications
  FOR SELECT USING (recipient_uid = public.current_swas_uid() OR public.is_swas_admin());
CREATE POLICY notifications_mark_read_own ON public.notifications
  FOR UPDATE USING (recipient_uid = public.current_swas_uid())
  WITH CHECK (recipient_uid = public.current_swas_uid());

-- Audit, Mail, Security & Legacy Map: Strictly Admin/Service Role
CREATE POLICY audit_logs_admin_read ON public.audit_logs FOR SELECT USING (public.is_swas_admin());
CREATE POLICY security_events_super_admin_read ON public.security_events FOR SELECT USING (public.is_swas_super_admin());
CREATE POLICY email_logs_admin_read ON public.email_logs FOR SELECT USING (public.is_swas_admin());
CREATE POLICY email_queue_admin_read ON public.email_queue FOR SELECT USING (public.is_swas_admin());
CREATE POLICY email_accounts_admin_read ON public.email_accounts FOR SELECT USING (public.is_swas_admin());
CREATE POLICY email_templates_admin_read ON public.email_templates FOR SELECT USING (public.is_swas_admin());
CREATE POLICY cron_jobs_state_admin_read ON public.cron_jobs_state FOR SELECT USING (public.is_swas_admin());
CREATE POLICY legacy_source_map_super_admin_read ON public.legacy_source_map FOR SELECT USING (public.is_swas_super_admin());
