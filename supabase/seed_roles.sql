-- Static system roles and RBAC permissions seed ONLY.
-- Contains ZERO demo users, ZERO fake tasks, ZERO fake balances.

INSERT INTO public.roles (id, display_name, description, is_privileged) VALUES
  ('super_admin', 'Super Administrator', 'Unrestricted platform governance, security, financial oversight, and migration approval.', TRUE),
  ('admin', 'Administrator', 'Authorized administrative oversight across users, clients, tasks, reviews, and finance.', TRUE),
  ('staff', 'Staff', 'Department-scoped staff operator restricted to explicitly granted permissions.', TRUE),
  ('client', 'Client', 'Posts tasks, manages budgets, reviews deliverables, and funds assignments.', FALSE),
  ('worker', 'Worker', 'Submits proposals, executes assigned tasks, uploads deliverables, and withdraws earnings.', FALSE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.permissions (id, department, action, description) VALUES
  ('user_management:view', 'user_management', 'view', 'View registered users and verification statuses'),
  ('user_management:manage', 'user_management', 'manage', 'Approve, reject, suspend, or reactivate user accounts'),
  ('client_management:view', 'client_management', 'view', 'View registered clients'),
  ('client_management:manage', 'client_management', 'manage', 'Approve, restrict, suspend clients and resend verification'),
  ('task_monitoring:view', 'task_monitoring', 'view', 'Monitor marketplace tasks and proposals'),
  ('task_monitoring:manage', 'task_monitoring', 'manage', 'Moderate tasks, assign workers, and resolve disputes'),
  ('bids_assignments:review', 'bids_assignments', 'review', 'Review work submissions inside the 90-minute SLA window'),
  ('finance_control:view', 'finance_control', 'view', 'View wallets, ledger entries, and financial reports'),
  ('finance_control:approve_withdrawals', 'finance_control', 'approve_withdrawals', 'Approve or reject withdrawal requests'),
  ('finance_control:manage_fees', 'finance_control', 'manage_fees', 'Configure withdrawal and activation fees'),
  ('platform_settings:manage', 'platform_settings', 'manage', 'Configure gateways, email templates, and system settings'),
  ('activity_logs:view', 'activity_logs', 'view', 'Read immutable system and security audit logs')
ON CONFLICT (id) DO NOTHING;

-- Default fee configs (disabled until explicitly enabled by Finance Administration)
INSERT INTO public.fee_settings (id, enabled, config, updated_reason) VALUES
  ('withdrawal_fee_settings', FALSE, '{"feeType":"fixed","collectionMethod":"deduct_from_amount","fixedFee":0,"percentageFee":0,"minFee":0,"maxFee":0,"defaultCurrency":"KES"}'::jsonb, 'Initial safe default — disabled'),
  ('activation_fee_settings', FALSE, '{"defaultAmount":0,"defaultCurrency":"KES","exemptExistingActiveUsers":true}'::jsonb, 'Initial safe default — disabled'),
  ('referral_settings', TRUE, '{"rewardUsd":5,"requireApprovedWorkSubmission":true,"autoCreditWhenFxAvailable":true}'::jsonb, 'Initial SWAS TASKS $5 USD referral policy')
ON CONFLICT (id) DO NOTHING;
