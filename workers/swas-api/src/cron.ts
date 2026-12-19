import type { Env } from './types.ts';
import { supabaseInsert, supabaseSelect, supabaseUpdate } from './db.ts';
import { processEmailQueueBatch } from './email.ts';

async function recordCronRun(
  env: Env,
  jobName: string,
  status: 'ok' | 'error',
  summary: Record<string, unknown>
): Promise<void> {
  const now = new Date().toISOString();
  await supabaseInsert(
    env,
    'cron_jobs_state',
    {
      job_name: jobName,
      last_completed_at: now,
      last_status: status,
      last_summary: summary,
      updated_at: now,
    },
    { upsert: true, onConflict: 'job_name' }
  ).catch(() => undefined);
}

/**
 * Checks the persistent 90-minute administrative review queue.
 * Sends alert notifications when a review approaches or exceeds its deadline.
 * IMPORTANT: NEVER auto-pays workers when the timer expires.
 */
export async function check90MinReviewDeadlines(env: Env): Promise<{ overdueAlerted: number; reminderSent: number }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const soonIso = new Date(nowMs + 15 * 60 * 1000).toISOString();

  // Overdue reviews (deadline passed, still pending admin decision — escalate, DO NOT auto-pay!)
  const overdue = await supabaseSelect<{
    id: string;
    task_id: string;
    assigned_admin_uid: string | null;
    deadline_at: string;
  }>(
    env,
    'reviews',
    `decision=eq.pending&deadline_at=lte.${encodeURIComponent(nowIso)}&select=id,task_id,assigned_admin_uid,deadline_at&limit=50`
  );

  let overdueAlerted = 0;
  for (const rev of overdue) {
    const notifId = `ntf_rev_overdue_${rev.id}`;
    await supabaseInsert(
      env,
      'notifications',
      {
        id: notifId,
        recipient_uid: rev.assigned_admin_uid,
        department: 'bids_assignments',
        notification_type: 'review_deadline_alert',
        title: '90-Minute Review SLA Overdue',
        message: `Review ${rev.id} for task ${rev.task_id} passed its 90-minute deadline (${rev.deadline_at}). Manual admin decision is required before any payout.`,
        read: false,
      },
      { upsert: true, onConflict: 'id' }
    ).catch(() => undefined);
    overdueAlerted += 1;
  }

  // Upcoming deadline reminders (< 15 minutes remaining)
  const upcoming = await supabaseSelect<{
    id: string;
    task_id: string;
    assigned_admin_uid: string | null;
    deadline_at: string;
  }>(
    env,
    'reviews',
    `decision=eq.pending&deadline_at=gt.${encodeURIComponent(nowIso)}&deadline_at=lte.${encodeURIComponent(soonIso)}&select=id,task_id,assigned_admin_uid,deadline_at&limit=50`
  );

  let reminderSent = 0;
  for (const rev of upcoming) {
    await supabaseInsert(
      env,
      'notifications',
      {
        id: `ntf_rev_soon_${rev.id}`,
        recipient_uid: rev.assigned_admin_uid,
        department: 'bids_assignments',
        notification_type: 'review_deadline_alert',
        title: 'Review Deadline Approaching (< 15 min)',
        message: `Review ${rev.id} for task ${rev.task_id} is due by ${rev.deadline_at}.`,
        read: false,
      },
      { upsert: true, onConflict: 'id' }
    ).catch(() => undefined);
    reminderSent += 1;
  }

  return { overdueAlerted, reminderSent };
}

export async function expireOldInvitations(env: Env): Promise<{ expiredCount: number }> {
  const nowIso = new Date().toISOString();
  const expired = await supabaseUpdate<{ id: string }>(
    env,
    'staff_invitations',
    `status=in.(pending,opened)&expires_at=lte.${encodeURIComponent(nowIso)}`,
    { status: 'expired', updated_at: nowIso }
  );
  return { expiredCount: expired.length };
}

export async function runDailyFinancialReconciliation(env: Env): Promise<{ reportId: string; discrepancies: number }> {
  const end = new Date();
  const start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
  const reportId = `rep_recon_${end.toISOString().slice(0, 10)}`;

  const [wallets, pendingWithdrawals, qualifiedReferrals] = await Promise.all([
    supabaseSelect<{ available_balance: string; reserved_balance: string }>(
      env,
      'wallets',
      'select=available_balance,reserved_balance&limit=1000'
    ),
    supabaseSelect<{ id: string; total_wallet_deduction: string }>(
      env,
      'withdrawals',
      'status=in.(pending,under_review,approved,processing)&select=id,total_wallet_deduction&limit=1000'
    ),
    supabaseSelect<{ referred_client_uid: string }>(
      env,
      'referrals',
      'status=eq.qualified_pending_fx&select=referred_client_uid&limit=500'
    ),
  ]);

  const totalAvailable = wallets.reduce((acc, w) => acc + Number(w.available_balance || 0), 0);
  const totalReserved = wallets.reduce((acc, w) => acc + Number(w.reserved_balance || 0), 0);
  const pendingWithdrawalTotal = pendingWithdrawals.reduce(
    (acc, w) => acc + Number(w.total_wallet_deduction || 0),
    0
  );

  // Flag discrepancy if reserved funds do not cover pending/processing withdrawal totals
  const diff = Math.abs(totalReserved - pendingWithdrawalTotal);
  const discrepancies = diff > 0.01 ? 1 : 0;

  await supabaseInsert(
    env,
    'financial_reports',
    {
      id: reportId,
      report_type: 'daily_reconciliation',
      period_start: start.toISOString(),
      period_end: end.toISOString(),
      currency: 'KES',
      discrepancy_count: discrepancies,
      generated_by: 'cron:reconciliation',
      summary: {
        walletCount: wallets.length,
        totalAvailableKes: Math.round(totalAvailable * 100) / 100,
        totalReservedKes: Math.round(totalReserved * 100) / 100,
        pendingWithdrawalCount: pendingWithdrawals.length,
        pendingWithdrawalTotalKes: Math.round(pendingWithdrawalTotal * 100) / 100,
        reservedVsPendingDiffKes: Math.round(diff * 100) / 100,
        referralsAwaitingFxCount: qualifiedReferrals.length,
      },
    },
    { upsert: true, onConflict: 'id' }
  );

  return { reportId, discrepancies };
}

export async function handleScheduledTrigger(cronExpression: string, env: Env): Promise<void> {
  try {
    if (cronExpression === '*/5 * * * *') {
      const [reviewSummary, emailSummary] = await Promise.all([
        check90MinReviewDeadlines(env),
        processEmailQueueBatch(env, 10),
      ]);
      await recordCronRun(env, 'five_minute_sweep', 'ok', { reviewSummary, emailSummary });
    } else if (cronExpression === '0 * * * *') {
      const inv = await expireOldInvitations(env);
      await recordCronRun(env, 'hourly_cleanup', 'ok', inv);
    } else if (cronExpression === '0 2 * * *') {
      const recon = await runDailyFinancialReconciliation(env);
      await recordCronRun(env, 'daily_reconciliation', 'ok', recon);
    }
  } catch (err) {
    await recordCronRun(env, `cron:${cronExpression}`, 'error', {
      error: err instanceof Error ? err.message : 'Unknown cron error',
    });
  }
}
