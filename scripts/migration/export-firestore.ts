/**
 * READ-ONLY Firestore Export Script
 * Exports SWAS TASKS Firestore collections to timestamped JSON snapshots with
 * SHA-256 checksums and financial balance totals. NEVER modifies or deletes Firebase.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json \
 *   npx tsx scripts/migration/export-firestore.ts --out backups/firestore-snapshot
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const COLLECTIONS = [
  'users',
  'admin_users',
  'clients',
  'staff_invitations',
  'task_categories',
  'tasks',
  'bids',
  'task_proposals',
  'assignments',
  'task_assignments',
  'work_submissions',
  'task_submissions',
  'task_reviews',
  'disputes',
  'wallets',
  'transactions',
  'payment_transactions',
  'financial_ledger',
  'withdrawals',
  'client_withdrawal_requests',
  'job_funding_records',
  'payment_gateways',
  'payout_institutions',
  'referrals',
  'referral_transactions',
  'conversations',
  'messages',
  'notifications',
  'email_logs',
  'emailQueue',
  'activity_logs',
  'financial_audit_logs',
  'security_events',
  'platform_settings',
  'system_releases',
];

function getArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const outDir = path.resolve(
    getArg('--out', `backups/firestore-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  );
  fs.mkdirSync(outDir, { recursive: true });

  const app =
    getApps()[0] ||
    initializeApp({
      credential: applicationDefault(),
      projectId: firebaseConfig.projectId,
    });
  const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

  const manifest: {
    exportedAt: string;
    projectId: string;
    databaseId: string;
    collections: Record<string, { count: number; sha256: string; file: string }>;
    financialTotals: {
      walletCount: number;
      totalAvailableBalance: number;
      totalReservedBalance: number;
      totalEarned: number;
      totalWithdrawn: number;
      transactionCount: number;
      withdrawalCount: number;
    };
  } = {
    exportedAt: new Date().toISOString(),
    projectId: firebaseConfig.projectId,
    databaseId: firebaseConfig.firestoreDatabaseId,
    collections: {},
    financialTotals: {
      walletCount: 0,
      totalAvailableBalance: 0,
      totalReservedBalance: 0,
      totalEarned: 0,
      totalWithdrawn: 0,
      transactionCount: 0,
      withdrawalCount: 0,
    },
  };

  for (const col of COLLECTIONS) {
    const snap = await db.collection(col).get();
    const docs = snap.docs.map((d) => ({ _id: d.id, ...d.data() }));
    const fileName = `${col}.json`;
    const serialized = JSON.stringify(docs, null, 2);
    const sha256 = crypto.createHash('sha256').update(serialized).digest('hex');
    fs.writeFileSync(path.join(outDir, fileName), serialized, 'utf8');
    manifest.collections[col] = { count: docs.length, sha256, file: fileName };

    if (col === 'wallets') {
      manifest.financialTotals.walletCount = docs.length;
      for (const w of docs as Array<Record<string, unknown>>) {
        manifest.financialTotals.totalAvailableBalance += Number(w.availableBalanceKes || 0);
        manifest.financialTotals.totalReservedBalance += Number(w.reservedBalanceKes || 0);
        manifest.financialTotals.totalEarned += Number(w.totalEarnedKes || 0);
        manifest.financialTotals.totalWithdrawn += Number(w.totalWithdrawnKes || 0);
      }
    }
    if (col === 'transactions' || col === 'payment_transactions') {
      manifest.financialTotals.transactionCount += docs.length;
    }
    if (col === 'withdrawals' || col === 'client_withdrawal_requests') {
      manifest.financialTotals.withdrawalCount += docs.length;
    }
    console.log(`Exported ${col}: ${docs.length} docs`);
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`READ-ONLY export complete -> ${outDir}/manifest.json`);
}

main().catch((err) => {
  console.error('Export failed (no Firestore data was modified):', err instanceof Error ? err.message : err);
  process.exit(1);
});
