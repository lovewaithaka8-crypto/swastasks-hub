# SWAS TASKS — Infrastructure Setup, Free-Tier Limits & Cutover Guide

## 1. Free-Tier Architecture & Real Limits
| Service | Role | Free-Tier Limit | Important Note |
|---|---|---|---|
| **Cloudflare Workers** (`swas-api`) | Central backend API | 100,000 requests/day, 10 ms CPU/req | Free tier supports Fetch API + Cron Triggers + R2 |
| **Cloudflare R2** (`swas-private-documents`) | Private document storage | 10 GB storage, 1M Class A, 10M Class B ops/mo, $0 egress | Keep bucket **private**; use SigV4 signed URLs only |
| **Cloudflare Cron Triggers** | 90-min SLA alerts, expiry, reconciliation | Up to 5 cron schedules per account | All timestamps persisted in PostgreSQL |
| **Cloudflare Queues** | Async idempotent jobs + DLQ | **Requires Workers Paid ($5/mo)** | On strict Free tier, `swas-api` automatically uses Supabase `email_queue` + Cron sweep fallback |
| **Supabase PostgreSQL** | Primary relational DB + RLS + Auth + Realtime | 500 MB DB, 50,000 MAU, 2 GB bandwidth, pauses after 7 days inactivity | Enable daily backups / PITR on upgrade if required |
| **Resend** | Transactional email (`SWAS MAIL`) | 3,000 emails/mo (100/day) | Domain DNS verification required for production sender |
| **Vercel** | Existing React/Vite frontend hosting | Hobby / existing plan | **Unchanged** — frontend stays on Vercel |
| **Firebase** (`distributed-boulder-n4dh4`) | Legacy live DB + Auth during migration | Spark / current plan | **Do NOT delete or disable** until 14 days post-cutover + Super Admin sign-off |

## 2. External Account Authorizations Required
1. **Supabase**: Create a free-tier project, copy Project URL (`SUPABASE_URL`), Anon Key (`VITE_SUPABASE_ANON_KEY`), and Service Role Key (`SUPABASE_SERVICE_ROLE_KEY`, **server-only**). Run `supabase/migrations/0001–0003` and `supabase/seed_roles.sql`.
2. **Cloudflare**: Create a free-tier account, create private R2 bucket `swas-private-documents` (disable public access!), generate an R2 S3 API token (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`), and authorize Wrangler CLI (`npx wrangler login`).
3. **Wrangler Secrets** (run inside `workers/swas-api/`):
   ```bash
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put INVITATION_SIGNING_SECRET
   npx wrangler secret put PAYOUT_ENCRYPTION_KEY
   ```
   *Note:* If staying strictly on Cloudflare Workers **Free** tier, comment out the `[[queues.producers]]` and `[[queues.consumers]]` blocks in `workers/swas-api/wrangler.toml`; `swas-api` will automatically fall back to the persistent Supabase `email_queue` table swept every 5 minutes by Cron Trigger.
4. **GitHub Actions**: Add secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` and set repo variable `ENABLE_SWAS_API_DEPLOY=true` to enable automatic Worker deploys on `main`.
5. **Migration & Verification**: Follow `/scripts/migration/MIGRATION_PLAN.md` step by step (`export-firestore.ts` → `transform-and-load.ts --dry-run` → `--apply --confirm-backup` → `verify-migration.ts`).
6. **Vercel Cutover**: Only after `verify-migration.ts` passes with exit code `0` and Super Admin approval, set `VITE_SWAS_API_URL` on Vercel to your deployed `swas-api` URL and redeploy.

## 3. Rollback Procedure
- Remove or clear `VITE_SWAS_API_URL` on Vercel and redeploy to revert the frontend immediately back to the existing Vercel API + Firebase backend.
- Restore Supabase from point-in-time snapshot or daily `pg_dump` backup if needed.
