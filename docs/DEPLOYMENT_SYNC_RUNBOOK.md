# SWAS TASKS — Centralized Synchronization & Deployment Runbook

## 1. Unified Architecture Overview
SWAS TASKS runs from one centralized application codebase deployed to `https://swastasks-hub.vercel.app/` and connected to Firebase project `distributed-boulder-n4dh4` (Firestore database `ai-studio-f3428e3f-12e8-44d2-bb0a-6cbcf32afe26`).

- **Public Website & Marketplace**: `/`, `/tasks`, `/about`, `/how-it-works`, `/policies`, `/contact`
- **Client & Worker Workspaces**: `/client/*`, `/worker/*`
- **Staff & Super Admin Control Centre**: `/control-centre`, `/staff/*`
- **Serverless REST API**: `/api/v1/*` routed via `vercel.json` -> `/api/index.ts`

## 2. GitHub → Vercel Automatic Deployment Pipeline
The workflow `.github/workflows/ci-vercel-sync.yml` enforces strict pre-deployment gates:

1. **Mandatory Verification Before Any Deployment**:
   - `npm run lint` (`tsc --noEmit`)
   - `npx eslint firestore.rules`
   - `npm run build` (`vite build`)
   - `npx esbuild api/index.ts --bundle --platform=node --format=esm --packages=external --outfile=/tmp/swas-api-check.mjs`
   - Failing checks abort the pipeline so broken code never reaches production.
2. **Branch Routing**:
   - Non-`main` branches & pull requests trigger a **Vercel Preview Deployment** (`vercel build` + `vercel deploy --prebuilt`).
   - Merging or pushing to `main` triggers a **Vercel Production Deployment** (`vercel build --prod` + `vercel deploy --prebuilt --prod`).
3. **Environment & Data Preservation**:
   - `vercel pull` preserves existing Vercel project environment variables and Firebase credentials.
   - Code deployments never overwrite, truncate, or delete Firestore production records.

## 3. Required GitHub & Vercel Configuration
### GitHub Repository Secrets (for `.github/workflows/ci-vercel-sync.yml`)
- `VERCEL_TOKEN` — Vercel Personal/Scoped Access Token
- `VERCEL_ORG_ID` — Vercel Team/Org ID (`team_...` or personal user ID)
- `VERCEL_PROJECT_ID` — Vercel Project ID (`prj_...`)

### Vercel Runtime Environment Variables (for Control Centre `SYSTEM STATUS`)
Add these server-side environment variables in Vercel Project Settings (never prefix with `VITE_`):
- `GITHUB_REPO` — Repository slug (e.g. `your-org/swastasks-hub`)
- `GITHUB_TOKEN` — Fine-grained read-only GitHub PAT (`Contents: Read`, `Actions: Read`)
- `GITHUB_PRODUCTION_BRANCH` — Production branch name (default: `main`)
- `VERCEL_TOKEN` — Vercel API token for reading deployment history and executing authorized Super Admin rollbacks
- `VERCEL_PROJECT_ID` — Vercel project ID (`prj_...`)
- `VERCEL_TEAM_ID` — Optional Vercel team ID (`team_...`) if the project belongs to a team

## 4. Security & Configuration Separation
- **Public Configuration (`platform_settings/public`, `systemSettings/support`)**: Contains strictly public branding, maintenance flags, registration portal status, commission rates, minimum withdrawal rules, WhatsApp support metadata, and legal text. Server-side validation strips secret/token/credential fields.
- **Private Secrets (`process.env`)**: Gmail OAuth tokens, SMTP passwords, M-Pesa/Paystack/Airtel/MTN keys, HMAC secrets, `GITHUB_TOKEN`, and `VERCEL_TOKEN` live exclusively in server-side environment variables.

## 5. Safe Production Rollback Procedure
If a production deployment introduces an issue:
1. Open **Control Centre → System Status** as Super Administrator (`SUPER_ADMIN`) and locate the prior `READY` production deployment in the Vercel Deployment History table, then click **Rollback to This Build** (which calls `POST /api/v1/admin/system-status/rollback` and records an audit trail entry in `activity_logs`), **OR**
2. In Vercel Dashboard (`https://vercel.com/troy-af07/swastasks-hub`), open **Deployments**, click the `...` menu on the last known-good production deployment, and choose **Instant Rollback**, **OR**
3. Via Vercel CLI:
   ```bash
   vercel rollback <deployment-url-or-id> --token=$VERCEL_TOKEN
   ```
Rollback restores the previous immutable production build immediately without modifying Firestore data.
