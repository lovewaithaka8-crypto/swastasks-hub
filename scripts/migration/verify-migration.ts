/**
 * Post-Migration Verification Script
 * Compares Firestore export manifest counts and wallet financial totals against
 * live Supabase PostgreSQL tables. Exits non-zero on ANY discrepancy.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   npx tsx scripts/migration/verify-migration.ts --backup backups/firestore-XXX
 */
import fs from 'node:fs';
import path from 'node:path';

function getArg(flag: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : '';
}

async function fetchSupabaseCount(baseUrl: string, key: string, table: string): Promise<number> {
  const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}?select=id&limit=1`, {
    method: 'HEAD',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Prefer: 'count=exact',
    },
  });
  const range = res.headers.get('content-range') || '*/0';
  const total = Number(range.split('/')[1] || 0);
  return Number.isFinite(total) ? total : 0;
}

async function main() {
  const backupDir = path.resolve(getArg('--backup'));
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error('Missing manifest.json in backup directory.');
    process.exit(1);
  }
  const baseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!baseUrl || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    collections: Record<string, { count: number }>;
    financialTotals: {
      totalAvailableBalance: number;
      totalReservedBalance: number;
    };
  };

  const pairs: Array<[string, string]> = [
    ['users', 'users'],
    ['clients', 'clients'],
    ['wallets', 'wallets'],
    ['tasks', 'tasks'],
  ];

  let discrepancies = 0;
  for (const [srcCol, dstTable] of pairs) {
    const srcCount = manifest.collections[srcCol]?.count || 0;
    const dstCount = await fetchSupabaseCount(baseUrl, key, dstTable);
    const match = srcCount === dstCount;
    if (!match) discrepancies += 1;
    console.log(`${match ? 'PASS' : 'MISMATCH'} ${srcCol} -> ${dstTable}: source=${srcCount}, target=${dstCount}`);
  }

  // Reconcile wallet balances to the cent
  const walletsRes = await fetch(
    `${baseUrl}/rest/v1/wallets?select=available_balance,reserved_balance&limit=10000`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } }
  );
  const wallets = (await walletsRes.json()) as Array<{
    available_balance: string;
    reserved_balance: string;
  }>;
  const dstAvailable = wallets.reduce((a, w) => a + Number(w.available_balance || 0), 0);
  const dstReserved = wallets.reduce((a, w) => a + Number(w.reserved_balance || 0), 0);

  const availDiff = Math.abs(dstAvailable - manifest.financialTotals.totalAvailableBalance);
  const resDiff = Math.abs(dstReserved - manifest.financialTotals.totalReservedBalance);

  if (availDiff > 0.01) {
    console.error(
      `MISMATCH available_balance: source=${manifest.financialTotals.totalAvailableBalance}, target=${dstAvailable}`
    );
    discrepancies += 1;
  } else {
    console.log(`PASS available_balance total: ${dstAvailable}`);
  }

  if (resDiff > 0.01) {
    console.error(
      `MISMATCH reserved_balance: source=${manifest.financialTotals.totalReservedBalance}, target=${dstReserved}`
    );
    discrepancies += 1;
  } else {
    console.log(`PASS reserved_balance total: ${dstReserved}`);
  }

  if (discrepancies > 0) {
    console.error(`VERIFICATION FAILED (${discrepancies} discrepancies). Do NOT cut over production.`);
    process.exit(1);
  }
  console.log('VERIFICATION PASSED. Safe to request Super Administrator cutover approval.');
}

main().catch((err) => {
  console.error('Verification error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
