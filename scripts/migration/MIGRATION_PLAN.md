# SWAS TASKS — Non-Destructive Firebase → Supabase PostgreSQL Migration Plan

**Source**: Firebase Project `distributed-boulder-n4dh4` · Firestore DB `ai-studio-f3428e3f-12e8-44d2-bb0a-6cbcf32afe26`  
**Target**: Supabase PostgreSQL (`supabase/migrations/0001–0003`) + Cloudflare R2 (`swas-private-documents`) + Cloudflare Workers (`swas-api`)  
**Policy**: **Zero deletions, zero overwrites, zero downtime.** Firebase remains live and untouched until verification passes and a Super Administrator explicitly approves cutover.

## 1. Collection → Table Mapping (Preserving Original IDs)

| Firestore Collection | PostgreSQL Table | Key Preservation |
|---|---|---|
| `users` | `public.users` | `uid` → `users.id` (TEXT PK) |
| `admin_users` | `public.staff` + `public.user_roles` | `uid` → `staff.id` / `user_roles.user_id` |
| `clients` | `public.clients` | `clientId` → `clients.id` |
| `staff_invitations` | `public.staff_invitations` | `invitationId` → `id` (raw tokens never stored; `code_hash` only) |
| `task_categories` | `public.task_categories` | `categoryId` → `id` |
| `tasks` | `public.tasks` | `taskId` → `id` |
| `bids`, `task_proposals` | `public.proposals` | `bidId`/`proposalId` → `id` |
| `assignments`, `task_assignments` | `public.assignments` | `assignmentId` → `id` |
| `work_submissions`, `task_submissions` | `public.submissions` | `submissionId` → `id` (`review_deadline_at = submitted_at + 90m`) |
| `task_reviews` | `public.reviews` | `reviewId` → `id` (`auto_pay_authorized = FALSE`) |
| `disputes` | `public.disputes` | `disputeId` → `id` |
| `wallets` | `public.wallets` | `walletId` → `id`, `ownerUid` → `owner_uid` |
| `transactions`, `payment_transactions` | `public.wallet_transactions` | `transactionId` → `id` (NUMERIC(16,2)) |
| `financial_ledger` | `public.financial_ledger_entries` | `entryId` → `id` (append-only immutable) |
| `withdrawals`, `client_withdrawal_requests` | `public.withdrawals` | `withdrawalId` → `id` |
| `job_funding_records` | `public.deposits` | `fundingId` → `id` |
| `payment_gateways` | `public.payment_gateways` | `gatewayId` → `id` (secrets excluded!) |
| `payout_institutions` | `public.payout_institutions` | `institutionId` → `id` |
| `referrals` | `public.referrals` | `referredClientUid` → `referred_client_uid` PK |
| `referral_transactions` | `public.referral_transactions` | `transactionId` → `id` |
| `conversations` / `messages` | `public.conversations` / `public.messages` | Original IDs preserved |
| `notifications` / `task_notifications` | `public.notifications` | Original IDs preserved |
| `emailQueue` / `email_logs` | `public.email_queue` / `public.email_logs` | Original IDs preserved |
| `activity_logs` / `financial_audit_logs` | `public.audit_logs` | Original IDs preserved (immutable) |
| `security_events` | `public.security_events` | Original IDs preserved |
| `system_releases` | `public.system_releases` | Original IDs preserved |
| `platform_settings` (`withdrawal_fee_settings`, `activation_fee_settings`) | `public.fee_settings` | Section IDs preserved |

Every migrated row is recorded in `public.legacy_source_map` with its SHA-256 checksum for idempotent re-runs and audit traceability.

## 2. Authentication Migration Strategy (Never Plaintext Passwords)
1. **Phase A (Zero-Friction Dual Auth)**: `swas-api` accepts **both** existing Firebase ID tokens (`distributed-boulder-n4dh4`) and Supabase Auth JWTs during transition. Existing users keep logging in with zero disruption.
2. **Phase B (Supabase Auth Account Sync)**: Do NOT attempt to read plaintext passwords. Either export compatible scrypt hashes via Firebase Auth CLI (`firebase auth:export`) only where supported by Supabase Auth import, OR keep `requires_password_reset = TRUE` so users seamlessly claim their account via verified password-reset email / Google OAuth sign-in, linking `users.supabase_auth_id` while preserving `users.id` (their original Firebase UID).

## 3. Execution Order & Verification Gates
1. Enable PITR / daily snapshot backup on both Firebase (`gcloud firestore export`) and Supabase.
2. Run **read-only export**: `npx tsx scripts/migration/export-firestore.ts --out backups/firestore-$(date +%Y%m%d)`
3. Run **dry-run load**: `npx tsx scripts/migration/transform-and-load.ts --backup backups/firestore-YYYYMMDD --dry-run`
4. Review counts and financial sums printed by dry run.
5. Apply migration: `npx tsx scripts/migration/transform-and-load.ts --backup backups/firestore-YYYYMMDD --apply --confirm-backup`
6. Run strict verification: `npx tsx scripts/migration/verify-migration.ts --backup backups/firestore-YYYYMMDD`
7. **Cutover Gate**: Only after `verify-migration.ts` exits `0` AND Super Admin approves in writing:
   - Point Vercel frontend env `VITE_SWAS_API_URL` to the deployed `swas-api` URL.
   - Monitor for 14 days with Firebase retained as hot read-only rollback backup.
   - Never delete or disable Firebase without explicit final Super Admin sign-off.
