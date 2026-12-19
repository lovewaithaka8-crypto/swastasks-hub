/**
 * Idempotent Firebase Snapshot → Supabase PostgreSQL Loader
 * DRY-RUN BY DEFAULT. Never modifies Firestore. Preserves original UIDs/IDs.
 *
 * Usage:
 *   Dry-run: npx tsx scripts/migration/transform-and-load.ts --backup backups/firestore-XXX --dry-run
 *   Apply:   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *            npx tsx scripts/migration/transform-and-load.ts --backup backups/firestore-XXX --apply --confirm-backup
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const isApply = process.argv.includes('--apply');
const confirmBackup = process.argv.includes('--confirm-backup');

function getArg(flag: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : '';
}

function readCollection(backupDir: string, name: string): Array<Record<string, unknown>> {
  const filePath = path.join(backupDir, `${name}.json`);
  if (!fs.existsSync(filePath)) return [];
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<Record<string, unknown>>;
}

function checksumOf(obj: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function mapRole(raw: unknown): 'super_admin' | 'admin' | 'staff' | 'client' | 'worker' {
  const s = String(raw || '').toLowerCase();
  if (s === 'super_admin') return 'super_admin';
  if (s === 'admin') return 'admin';
  if (s === 'staff') return 'staff';
  if (s === 'worker') return 'worker';
  return 'client';
}

function mapAccountStatus(doc: Record<string, unknown>): string {
  const a = String(doc.accountStatus || '').toUpperCase();
  if (
    [
      'PENDING_VERIFICATION',
      'PENDING_REVIEW',
      'INFO_REQUESTED',
      'APPROVED',
      'ACTIVE',
      'RESTRICTED',
      'SUSPENDED',
      'REJECTED',
      'BANNED',
      'RECOVERY_REQUESTED',
    ].includes(a)
  ) {
    return a;
  }
  const s = String(doc.status || '').toLowerCase();
  if (s === 'active') return 'APPROVED';
  if (s === 'restricted') return 'RESTRICTED';
  if (s === 'suspended') return 'SUSPENDED';
  if (s === 'rejected') return 'REJECTED';
  if (s === 'banned') return 'BANNED';
  if (s === 'pending_verification') return 'PENDING_VERIFICATION';
  return 'PENDING_REVIEW';
}

async function upsertBatch(table: string, rows: Array<Record<string, unknown>>, onConflict: string) {
  if (rows.length === 0) return;
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!baseUrl || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when running with --apply.');
  }
  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const res = await fetch(
      `${baseUrl}/rest/v1/${encodeURIComponent(table)}?on_conflict=${encodeURIComponent(onConflict)}`,
      {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(chunk),
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Upsert ${table} failed (${res.status}): ${txt.slice(0, 300)}`);
    }
  }
}

async function main() {
  const backupDir = path.resolve(getArg('--backup'));
  if (!backupDir || !fs.existsSync(path.join(backupDir, 'manifest.json'))) {
    console.error('Provide --backup <path-to-export-dir> containing manifest.json.');
    process.exit(1);
  }
  if (isApply && !confirmBackup) {
    console.error('Safety gate: --apply requires --confirm-backup to acknowledge verified Firestore backup.');
    process.exit(1);
  }

  const usersDocs = readCollection(backupDir, 'users');
  const clientsDocs = readCollection(backupDir, 'clients');
  const walletsDocs = readCollection(backupDir, 'wallets');
  const tasksDocs = readCollection(backupDir, 'tasks');
  const referralsDocs = readCollection(backupDir, 'referrals');

  const userRows = usersDocs.map((d) => ({
    id: String(d._id || d.uid),
    email: String(d.email || '').toLowerCase(),
    full_name: String(d.fullName || d.displayName || 'Unnamed User'),
    phone: d.phone ? String(d.phone) : null,
    country: d.country ? String(d.country) : 'KE',
    region: d.region ? String(d.region) : null,
    town: d.town ? String(d.town) : null,
    primary_role: mapRole(d.role || d.accountType),
    account_type: ['client', 'worker', 'hybrid', 'staff', 'admin', 'super_admin'].includes(String(d.accountType))
      ? String(d.accountType)
      : 'client',
    account_status: mapAccountStatus(d),
    verification_status: ['unverified', 'pending', 'verified', 'rejected'].includes(String(d.verificationStatus))
      ? String(d.verificationStatus)
      : 'unverified',
    email_verified: d.emailVerified === true,
    requires_password_reset: true, // Never import/store plaintext passwords
    referral_code: d.referralCode ? String(d.referralCode) : null,
    created_at: String(d.createdAt || new Date().toISOString()),
    updated_at: String(d.updatedAt || new Date().toISOString()),
  }));

  const clientRows = clientsDocs.map((d) => ({
    id: String(d._id || d.clientId),
    owner_uid: String(d.ownerUid || d._id),
    name: String(d.name || d.companyName || 'Client'),
    company_name: d.companyName ? String(d.companyName) : null,
    email: String(d.email || '').toLowerCase(),
    phone: d.phone ? String(d.phone) : null,
    country: d.country ? String(d.country) : 'KE',
    region: d.region ? String(d.region) : null,
    town: d.town ? String(d.town) : null,
    account_tier: ['individual', 'business', 'enterprise'].includes(String(d.accountTier))
      ? String(d.accountTier)
      : 'individual',
    account_status: mapAccountStatus(d),
    verification_status: ['unverified', 'pending', 'verified', 'rejected'].includes(String(d.verificationStatus))
      ? String(d.verificationStatus)
      : 'unverified',
    total_projects: Number(d.totalProjects || 0),
    open_complaints: Number(d.openComplaints || 0),
    created_at: String(d.createdAt || new Date().toISOString()),
    updated_at: String(d.updatedAt || new Date().toISOString()),
  }));

  const walletRows = walletsDocs.map((d) => ({
    id: String(d._id || d.walletId),
    owner_uid: String(d.ownerUid),
    owner_name: d.ownerName ? String(d.ownerName) : null,
    currency: String(d.currency || 'KES').toUpperCase(),
    available_balance: Number(d.availableBalanceKes || 0),
    reserved_balance: Number(d.reservedBalanceKes || 0),
    pending_escrow: Number(d.pendingEscrowKes || 0),
    total_earned: Number(d.totalEarnedKes || 0),
    total_withdrawn: Number(d.totalWithdrawnKes || 0),
    updated_at: String(d.updatedAt || new Date().toISOString()),
  }));

  const taskRows = tasksDocs.map((d) => ({
    id: String(d._id || d.taskId),
    client_id: String(d.clientId),
    client_uid: String(d.clientUid || d.clientId),
    title: String(d.title || 'Untitled Task'),
    description: String(d.description || ''),
    category_name: String(d.category || 'General'),
    currency: 'KES',
    budget_amount: Number(d.budgetKes || 0),
    status: String(d.status || 'pending'),
    created_at: String(d.createdAt || new Date().toISOString()),
    updated_at: String(d.updatedAt || new Date().toISOString()),
  }));

  const summary = {
    mode: isApply ? 'APPLY' : 'DRY_RUN',
    users: userRows.length,
    clients: clientRows.length,
    wallets: walletRows.length,
    tasks: taskRows.length,
    referrals: referralsDocs.length,
    totalWalletAvailableKes: walletRows.reduce((a, w) => a + w.available_balance, 0),
    totalWalletReservedKes: walletRows.reduce((a, w) => a + w.reserved_balance, 0),
  };

  console.log('Migration Transform Summary:', JSON.stringify(summary, null, 2));

  if (!isApply) {
    console.log('DRY-RUN complete. No records were written to Supabase or modified in Firebase.');
    return;
  }

  await upsertBatch('users', userRows, 'id');
  await upsertBatch('clients', clientRows, 'id');
  await upsertBatch('wallets', walletRows, 'id');
  await upsertBatch('tasks', taskRows, 'id');

  const sourceMapRows = usersDocs.map((d) => ({
    source_collection: 'users',
    source_doc_id: String(d._id || d.uid),
    target_table: 'users',
    target_id: String(d._id || d.uid),
    source_checksum: checksumOf(d),
  }));
  await upsertBatch('legacy_source_map', sourceMapRows, 'source_collection,source_doc_id');

  console.log('Migration batch applied cleanly. Next: run verify-migration.ts before any cutover.');
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
