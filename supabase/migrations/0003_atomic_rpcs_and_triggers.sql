-- ============================================================================
-- SWAS TASKS — Migration 0003: Atomic Financial RPCs, 90-Min Review & Triggers
-- Ensures zero race conditions, zero duplicate payouts/referrals, and immutable
-- ledger/audit trails. Intended to be called strictly by service_role backend.
-- ============================================================================

-- 1. Immutability triggers on financial ledger, wallet transactions, and audit logs
CREATE OR REPLACE FUNCTION public.prevent_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are immutable and cannot be updated or deleted.', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_ledger ON public.financial_ledger_entries;
CREATE TRIGGER trg_immutable_ledger
  BEFORE UPDATE OR DELETE ON public.financial_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_immutable_wallet_tx ON public.wallet_transactions;
CREATE TRIGGER trg_immutable_wallet_tx
  BEFORE UPDATE OR DELETE ON public.wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_immutable_audit_logs
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_mutation();

-- 2. Atomic withdrawal reservation (row-locks wallet, enforces sufficient balance & idempotency)
CREATE OR REPLACE FUNCTION public.reserve_withdrawal_atomic(
  p_withdrawal_id TEXT,
  p_owner_uid TEXT,
  p_owner_role TEXT,
  p_country_code TEXT,
  p_institution_id TEXT,
  p_gateway_id TEXT,
  p_destination_masked TEXT,
  p_destination_encrypted TEXT,
  p_currency TEXT,
  p_requested_amount NUMERIC,
  p_fee_amount NUMERIC,
  p_total_deduction NUMERIC,
  p_net_payout NUMERIC,
  p_fee_collection_method TEXT,
  p_fee_rule_source TEXT,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallets%ROWTYPE;
  v_existing public.withdrawals%ROWTYPE;
  v_tx_id TEXT := 'tx_wres_' || p_withdrawal_id;
  v_entry_id TEXT := 'led_wres_' || p_withdrawal_id;
BEGIN
  IF p_requested_amount <= 0 OR p_total_deduction <= 0 OR p_fee_amount < 0 THEN
    RAISE EXCEPTION 'Invalid withdrawal amounts.';
  END IF;

  -- Idempotency check
  SELECT * INTO v_existing FROM public.withdrawals WHERE idempotency_key = p_idempotency_key LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'idempotentReplay', TRUE, 'withdrawalId', v_existing.id, 'status', v_existing.status);
  END IF;

  -- Lock wallet row FOR UPDATE to prevent concurrent double-spend
  SELECT * INTO v_wallet FROM public.wallets WHERE owner_uid = p_owner_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found for user %', p_owner_uid;
  END IF;

  IF v_wallet.available_balance < p_total_deduction THEN
    RAISE EXCEPTION 'Insufficient available balance. Required: %, Available: %', p_total_deduction, v_wallet.available_balance;
  END IF;

  UPDATE public.wallets
  SET available_balance = available_balance - p_total_deduction,
      reserved_balance = reserved_balance + p_total_deduction,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  INSERT INTO public.withdrawals (
    id, wallet_id, owner_uid, owner_role, country_code, institution_id, gateway_id,
    destination_masked, destination_encrypted, currency, requested_amount, fee_amount,
    total_wallet_deduction, net_payout_amount, fee_collection_method, fee_rule_source,
    idempotency_key, status
  ) VALUES (
    p_withdrawal_id, v_wallet.id, p_owner_uid, p_owner_role, p_country_code, p_institution_id, p_gateway_id,
    p_destination_masked, p_destination_encrypted, p_currency, p_requested_amount, p_fee_amount,
    p_total_deduction, p_net_payout, p_fee_collection_method, p_fee_rule_source,
    p_idempotency_key, 'pending'
  );

  INSERT INTO public.wallet_transactions (
    id, wallet_id, owner_uid, tx_type, direction, currency, amount, fee_amount, net_amount,
    balance_before, balance_after, reference_type, reference_id, idempotency_key, status, description
  ) VALUES (
    v_tx_id, v_wallet.id, p_owner_uid, 'withdrawal_reserve', 'reserve', p_currency,
    p_requested_amount, p_fee_amount, p_net_payout,
    v_wallet.available_balance, v_wallet.available_balance - p_total_deduction,
    'withdrawal', p_withdrawal_id, p_idempotency_key || ':reserve', 'posted',
    'Funds reserved for withdrawal request ' || p_withdrawal_id
  );

  INSERT INTO public.financial_ledger_entries (
    id, owner_uid, owner_role, withdrawal_id, transaction_id, entry_type, direction,
    currency, gross_amount, fee_amount, net_amount,
    balance_before, balance_after, reserved_before, reserved_after,
    institution_id, gateway_id, idempotency_key, status, description
  ) VALUES (
    v_entry_id, p_owner_uid, p_owner_role, p_withdrawal_id, v_tx_id, 'withdrawal_reserve', 'reserve',
    p_currency, p_total_deduction, p_fee_amount, p_net_payout,
    v_wallet.available_balance, v_wallet.available_balance - p_total_deduction,
    v_wallet.reserved_balance, v_wallet.reserved_balance + p_total_deduction,
    p_institution_id, p_gateway_id, p_idempotency_key || ':ledger', 'posted',
    'Reserved withdrawal funds pending administrator approval'
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'idempotentReplay', FALSE,
    'withdrawalId', p_withdrawal_id,
    'status', 'pending',
    'balanceAfter', v_wallet.available_balance - p_total_deduction,
    'reservedAfter', v_wallet.reserved_balance + p_total_deduction
  );
END;
$$;

-- 3. Atomic withdrawal rejection/release (returns reserved funds once)
CREATE OR REPLACE FUNCTION public.release_withdrawal_atomic(
  p_withdrawal_id TEXT,
  p_actor_uid TEXT,
  p_reason TEXT,
  p_new_status TEXT DEFAULT 'rejected'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_w public.withdrawals%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_tx_id TEXT := 'tx_wrel_' || p_withdrawal_id;
  v_entry_id TEXT := 'led_wrel_' || p_withdrawal_id;
BEGIN
  IF p_new_status NOT IN ('rejected', 'cancelled', 'failed') THEN
    RAISE EXCEPTION 'Invalid release status: %', p_new_status;
  END IF;

  SELECT * INTO v_w FROM public.withdrawals WHERE id = p_withdrawal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal % not found.', p_withdrawal_id;
  END IF;
  IF v_w.status IN ('paid', 'rejected', 'cancelled') THEN
    RETURN jsonb_build_object('ok', TRUE, 'idempotentReplay', TRUE, 'status', v_w.status);
  END IF;

  SELECT * INTO v_wallet FROM public.wallets WHERE id = v_w.wallet_id FOR UPDATE;

  UPDATE public.wallets
  SET available_balance = available_balance + v_w.total_wallet_deduction,
      reserved_balance = GREATEST(0, reserved_balance - v_w.total_wallet_deduction),
      updated_at = NOW()
  WHERE id = v_wallet.id;

  UPDATE public.withdrawals
  SET status = p_new_status,
      rejection_reason = p_reason,
      reviewed_by_uid = p_actor_uid,
      reviewed_at = NOW(),
      updated_at = NOW()
  WHERE id = p_withdrawal_id;

  INSERT INTO public.wallet_transactions (
    id, wallet_id, owner_uid, tx_type, direction, currency, amount, fee_amount, net_amount,
    balance_before, balance_after, reference_type, reference_id, idempotency_key, status, description
  ) VALUES (
    v_tx_id, v_wallet.id, v_w.owner_uid, 'withdrawal_release', 'release', v_w.currency,
    v_w.total_wallet_deduction, 0, v_w.total_wallet_deduction,
    v_wallet.available_balance, v_wallet.available_balance + v_w.total_wallet_deduction,
    'withdrawal', p_withdrawal_id, 'wrel:' || p_withdrawal_id, 'posted',
    'Released reserved funds (' || p_new_status || '): ' || COALESCE(p_reason, '')
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.financial_ledger_entries (
    id, owner_uid, owner_role, withdrawal_id, transaction_id, entry_type, direction,
    currency, gross_amount, fee_amount, net_amount,
    balance_before, balance_after, reserved_before, reserved_after,
    idempotency_key, status, description
  ) VALUES (
    v_entry_id, v_w.owner_uid, v_w.owner_role, p_withdrawal_id, v_tx_id, 'withdrawal_release', 'release',
    v_w.currency, v_w.total_wallet_deduction, 0, v_w.total_wallet_deduction,
    v_wallet.available_balance, v_wallet.available_balance + v_w.total_wallet_deduction,
    v_wallet.reserved_balance, GREATEST(0, v_wallet.reserved_balance - v_w.total_wallet_deduction),
    'led_wrel:' || p_withdrawal_id, 'posted',
    'Reserved withdrawal released back to available balance'
  ) ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object('ok', TRUE, 'status', p_new_status, 'refundedAmount', v_w.total_wallet_deduction);
END;
$$;

-- 4. Atomic withdrawal settlement (only called after real payment provider confirms payout)
CREATE OR REPLACE FUNCTION public.settle_withdrawal_atomic(
  p_withdrawal_id TEXT,
  p_actor_uid TEXT,
  p_provider_reference TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_w public.withdrawals%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_tx_id TEXT := 'tx_wset_' || p_withdrawal_id;
  v_entry_id TEXT := 'led_wset_' || p_withdrawal_id;
BEGIN
  IF COALESCE(TRIM(p_provider_reference), '') = '' THEN
    RAISE EXCEPTION 'Verified provider reference is required before settling a withdrawal.';
  END IF;

  SELECT * INTO v_w FROM public.withdrawals WHERE id = p_withdrawal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal % not found.', p_withdrawal_id;
  END IF;
  IF v_w.status = 'paid' THEN
    RETURN jsonb_build_object('ok', TRUE, 'idempotentReplay', TRUE, 'status', 'paid');
  END IF;
  IF v_w.status NOT IN ('approved', 'processing') THEN
    RAISE EXCEPTION 'Withdrawal must be approved or processing before settlement (current: %).', v_w.status;
  END IF;

  SELECT * INTO v_wallet FROM public.wallets WHERE id = v_w.wallet_id FOR UPDATE;

  UPDATE public.wallets
  SET reserved_balance = GREATEST(0, reserved_balance - v_w.total_wallet_deduction),
      total_withdrawn = total_withdrawn + v_w.net_payout_amount,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  UPDATE public.withdrawals
  SET status = 'paid',
      provider_reference = p_provider_reference,
      reviewed_by_uid = COALESCE(reviewed_by_uid, p_actor_uid),
      settled_at = NOW(),
      updated_at = NOW()
  WHERE id = p_withdrawal_id;

  INSERT INTO public.wallet_transactions (
    id, wallet_id, owner_uid, tx_type, direction, currency, amount, fee_amount, net_amount,
    balance_before, balance_after, reference_type, reference_id, idempotency_key, status, description
  ) VALUES (
    v_tx_id, v_wallet.id, v_w.owner_uid, 'withdrawal_settlement', 'debit', v_w.currency,
    v_w.total_wallet_deduction, v_w.fee_amount, v_w.net_payout_amount,
    v_wallet.available_balance, v_wallet.available_balance,
    'withdrawal', p_withdrawal_id, 'wset:' || p_withdrawal_id, 'posted',
    'Settled withdrawal ' || p_withdrawal_id || ' (Ref: ' || p_provider_reference || ')'
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.financial_ledger_entries (
    id, owner_uid, owner_role, withdrawal_id, transaction_id, entry_type, direction,
    currency, gross_amount, fee_amount, net_amount,
    balance_before, balance_after, reserved_before, reserved_after,
    institution_id, gateway_id, provider_reference, idempotency_key, status, description
  ) VALUES (
    v_entry_id, v_w.owner_uid, v_w.owner_role, p_withdrawal_id, v_tx_id, 'withdrawal_settlement', 'debit',
    v_w.currency, v_w.total_wallet_deduction, v_w.fee_amount, v_w.net_payout_amount,
    v_wallet.available_balance, v_wallet.available_balance,
    v_wallet.reserved_balance, GREATEST(0, v_wallet.reserved_balance - v_w.total_wallet_deduction),
    v_w.institution_id, v_w.gateway_id, p_provider_reference, 'led_wset:' || p_withdrawal_id, 'posted',
    'Confirmed external payout settlement'
  ) ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object('ok', TRUE, 'status', 'paid', 'providerReference', p_provider_reference);
END;
$$;

-- 5. Atomic referral reward ($5 USD default — strictly once per qualifying referred client)
CREATE OR REPLACE FUNCTION public.credit_referral_reward_atomic(
  p_referred_client_uid TEXT,
  p_qualifying_task_id TEXT,
  p_qualifying_submission_id TEXT,
  p_fx_rate_kes_per_usd NUMERIC DEFAULT NULL,
  p_actor_uid TEXT DEFAULT 'system:referral_engine'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref public.referrals%ROWTYPE;
  v_sub public.submissions%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_reward_kes NUMERIC(16,2);
  v_tx_id TEXT := 'tx_ref_' || p_referred_client_uid;
  v_rtx_id TEXT := 'rtx_' || p_referred_client_uid;
BEGIN
  SELECT * INTO v_ref FROM public.referrals WHERE referred_client_uid = p_referred_client_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', TRUE, 'skipped', TRUE, 'reason', 'no_referral_record');
  END IF;
  IF v_ref.status = 'credited' THEN
    RETURN jsonb_build_object('ok', TRUE, 'idempotentReplay', TRUE, 'status', 'credited');
  END IF;

  -- Verify the qualifying submission is truly approved
  SELECT * INTO v_sub FROM public.submissions WHERE id = p_qualifying_submission_id;
  IF NOT FOUND OR v_sub.status <> 'approved' THEN
    RAISE EXCEPTION 'Qualifying work submission must be approved before crediting the referral reward.';
  END IF;

  IF p_fx_rate_kes_per_usd IS NULL OR p_fx_rate_kes_per_usd <= 0 THEN
    UPDATE public.referrals
    SET status = 'qualified_pending_fx',
        qualifying_task_id = p_qualifying_task_id,
        qualifying_submission_id = p_qualifying_submission_id,
        qualified_at = COALESCE(qualified_at, NOW()),
        updated_at = NOW()
    WHERE referred_client_uid = p_referred_client_uid;

    INSERT INTO public.referral_transactions (
      id, referred_client_uid, referrer_uid, reward_usd, currency, status, notes
    ) VALUES (
      v_rtx_id, p_referred_client_uid, v_ref.referrer_uid, v_ref.reward_usd, 'USD',
      'qualified_pending_fx', 'Qualified on approved submission ' || p_qualifying_submission_id || '; awaiting verified USD/KES rate.'
    ) ON CONFLICT (referred_client_uid) DO NOTHING;

    RETURN jsonb_build_object('ok', TRUE, 'status', 'qualified_pending_fx', 'rewardUsd', v_ref.reward_usd);
  END IF;

  v_reward_kes := ROUND(v_ref.reward_usd * p_fx_rate_kes_per_usd, 2);
  SELECT * INTO v_wallet FROM public.wallets WHERE owner_uid = v_ref.referrer_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referrer wallet not found for UID %', v_ref.referrer_uid;
  END IF;

  UPDATE public.wallets
  SET available_balance = available_balance + v_reward_kes,
      total_earned = total_earned + v_reward_kes,
      updated_at = NOW()
  WHERE id = v_wallet.id;

  INSERT INTO public.wallet_transactions (
    id, wallet_id, owner_uid, tx_type, direction, currency, amount, fee_amount, net_amount,
    balance_before, balance_after, reference_type, reference_id, idempotency_key, status, description
  ) VALUES (
    v_tx_id, v_wallet.id, v_ref.referrer_uid, 'referral_reward', 'credit', 'KES',
    v_reward_kes, 0, v_reward_kes,
    v_wallet.available_balance, v_wallet.available_balance + v_reward_kes,
    'referral', p_referred_client_uid, 'ref_reward:' || p_referred_client_uid, 'posted',
    'Referral reward ($' || v_ref.reward_usd || ' USD @ ' || p_fx_rate_kes_per_usd || ' KES/USD)'
  );

  UPDATE public.referrals
  SET status = 'credited',
      fx_rate_kes_per_usd = p_fx_rate_kes_per_usd,
      reward_kes = v_reward_kes,
      qualifying_task_id = p_qualifying_task_id,
      qualifying_submission_id = p_qualifying_submission_id,
      credited_tx_id = v_tx_id,
      qualified_at = COALESCE(qualified_at, NOW()),
      credited_at = NOW(),
      updated_at = NOW()
  WHERE referred_client_uid = p_referred_client_uid;

  INSERT INTO public.referral_transactions (
    id, referred_client_uid, referrer_uid, reward_usd, reward_kes, fx_rate, currency, wallet_tx_id, status, notes
  ) VALUES (
    v_rtx_id, p_referred_client_uid, v_ref.referrer_uid, v_ref.reward_usd, v_reward_kes,
    p_fx_rate_kes_per_usd, 'KES', v_tx_id, 'credited',
    'Credited automatically after verified approved submission by ' || p_actor_uid
  ) ON CONFLICT (referred_client_uid) DO UPDATE
    SET reward_kes = EXCLUDED.reward_kes,
        fx_rate = EXCLUDED.fx_rate,
        currency = 'KES',
        wallet_tx_id = EXCLUDED.wallet_tx_id,
        status = 'credited';

  RETURN jsonb_build_object('ok', TRUE, 'status', 'credited', 'rewardUsd', v_ref.reward_usd, 'rewardKes', v_reward_kes, 'walletTxId', v_tx_id);
END;
$$;

-- 6. Submit work into persistent 90-minute admin review queue (never auto-pays!)
CREATE OR REPLACE FUNCTION public.submit_work_for_90min_review(
  p_submission_id TEXT,
  p_assignment_id TEXT,
  p_worker_uid TEXT,
  p_summary TEXT,
  p_attachment_doc_ids TEXT[],
  p_assigned_admin_uid TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_assign public.assignments%ROWTYPE;
  v_next_ver INTEGER;
  v_now TIMESTAMPTZ := NOW();
  v_deadline TIMESTAMPTZ := v_now + INTERVAL '90 minutes';
  v_review_id TEXT := 'rev_' || p_submission_id;
BEGIN
  SELECT * INTO v_assign FROM public.assignments WHERE id = p_assignment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found.', p_assignment_id;
  END IF;
  IF v_assign.worker_uid <> p_worker_uid THEN
    RAISE EXCEPTION 'Only the assigned worker may submit work for this assignment.';
  END IF;

  SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_ver
  FROM public.submissions WHERE assignment_id = p_assignment_id;

  INSERT INTO public.submissions (
    id, assignment_id, task_id, worker_uid, version, summary, attachment_doc_ids,
    status, submitted_at, review_deadline_at
  ) VALUES (
    p_submission_id, p_assignment_id, v_assign.task_id, p_worker_uid, v_next_ver,
    COALESCE(p_summary, ''), COALESCE(p_attachment_doc_ids, ARRAY[]::TEXT[]),
    CASE WHEN v_next_ver > 1 THEN 'resubmitted' ELSE 'submitted' END,
    v_now, v_deadline
  );

  INSERT INTO public.reviews (
    id, submission_id, task_id, assignment_id, assigned_admin_uid,
    decision, sla_minutes, started_at, deadline_at, auto_pay_authorized, payout_released
  ) VALUES (
    v_review_id, p_submission_id, v_assign.task_id, p_assignment_id, p_assigned_admin_uid,
    'pending', 90, v_now, v_deadline, FALSE, FALSE
  );

  UPDATE public.assignments SET status = 'under_review', updated_at = v_now WHERE id = p_assignment_id;
  UPDATE public.tasks SET status = 'under_review', updated_at = v_now WHERE id = v_assign.task_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'submissionId', p_submission_id,
    'reviewId', v_review_id,
    'version', v_next_ver,
    'submittedAt', v_now,
    'reviewDeadlineAt', v_deadline,
    'autoPayAuthorized', FALSE
  );
END;
$$;

-- Restrict privileged atomic RPCs strictly to server-side service_role
REVOKE ALL ON FUNCTION public.reserve_withdrawal_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_withdrawal_atomic(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_withdrawal_atomic(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.credit_referral_reward_atomic(TEXT, TEXT, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_work_for_90min_review(TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_withdrawal_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_withdrawal_atomic(TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_withdrawal_atomic(TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.credit_referral_reward_atomic(TEXT, TEXT, TEXT, NUMERIC, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_work_for_90min_review(TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) TO service_role;
