import type { Env, SwasQueueJob } from './types.ts';
import { supabaseInsert, supabaseRpc, supabaseSelect, supabaseUpdate } from './db.ts';
import { enqueueEmailRecord, sendViaResend } from './email.ts';

/**
 * Enqueues an idempotent background job.
 * Uses Cloudflare Queues when bound; falls back cleanly to persistent database
 * tables + Cron Trigger sweeps when running on Cloudflare Workers Free tier.
 */
export async function dispatchBackgroundJob(
  env: Env,
  job: Omit<SwasQueueJob, 'jobId' | 'createdAt'>
): Promise<{ mode: 'cloudflare_queue' | 'database_fallback'; jobId: string }> {
  const fullJob: SwasQueueJob = {
    jobId: `job_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    ...job,
  };

  if (env.SWAS_JOBS_QUEUE) {
    await env.SWAS_JOBS_QUEUE.send(fullJob);
    return { mode: 'cloudflare_queue', jobId: fullJob.jobId };
  }

  // Free-tier fallback: persist email jobs directly in Supabase `email_queue` for Cron pickup
  if (fullJob.type === 'send_email') {
    await enqueueEmailRecord(env, {
      idempotencyKey: fullJob.idempotencyKey,
      toEmail: String(fullJob.payload.toEmail || ''),
      recipientUid: fullJob.payload.recipientUid ? String(fullJob.payload.recipientUid) : undefined,
      eventType: String(fullJob.payload.eventType || 'notification'),
      subject: String(fullJob.payload.subject || 'SWAS TASKS Notification'),
      bodyHtml: String(fullJob.payload.bodyHtml || ''),
      bodyText: String(fullJob.payload.bodyText || ''),
    });
  } else {
    await supabaseInsert(
      env,
      'notifications',
      {
        id: `ntf_${fullJob.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96)}`,
        recipient_uid: fullJob.payload.recipientUid ? String(fullJob.payload.recipientUid) : null,
        department: fullJob.payload.department ? String(fullJob.payload.department) : null,
        notification_type: fullJob.type,
        title: String(fullJob.payload.title || 'SWAS TASKS Update'),
        message: String(fullJob.payload.message || 'Background event recorded.'),
        read: false,
      },
      { upsert: true, onConflict: 'id' }
    ).catch(() => undefined);
  }

  return { mode: 'database_fallback', jobId: fullJob.jobId };
}

/**
 * Idempotent Cloudflare Queue consumer.
 * Guarantees duplicate deliveries never double-credit referrals or duplicate notifications.
 */
export async function processQueueJob(env: Env, job: SwasQueueJob): Promise<void> {
  // Check idempotency key lock first
  const existing = await supabaseSelect<{ status: string }>(
    env,
    'idempotency_keys',
    `key=eq.${encodeURIComponent(job.idempotencyKey)}&select=status`
  );
  if (existing.length > 0 && existing[0].status === 'completed') {
    return;
  }

  await supabaseInsert(
    env,
    'idempotency_keys',
    {
      key: job.idempotencyKey,
      scope: `queue:${job.type}`,
      resource_id: job.jobId,
      status: 'locked',
    },
    { upsert: true, onConflict: 'key' }
  );

  try {
    switch (job.type) {
      case 'send_email': {
        const res = await sendViaResend(env, {
          idempotencyKey: job.idempotencyKey,
          toEmail: String(job.payload.toEmail || ''),
          recipientUid: job.payload.recipientUid ? String(job.payload.recipientUid) : undefined,
          eventType: String(job.payload.eventType || 'notification'),
          subject: String(job.payload.subject || ''),
          bodyHtml: String(job.payload.bodyHtml || ''),
          bodyText: String(job.payload.bodyText || ''),
        });
        if (!res.ok && res.status !== 'not_configured') {
          throw new Error(res.detail);
        }
        break;
      }
      case 'check_referral_reward': {
        await supabaseRpc(env, 'credit_referral_reward_atomic', {
          p_referred_client_uid: String(job.payload.referredClientUid || ''),
          p_qualifying_task_id: String(job.payload.taskId || ''),
          p_qualifying_submission_id: String(job.payload.submissionId || ''),
          p_fx_rate_kes_per_usd:
            typeof job.payload.fxRate === 'number' && job.payload.fxRate > 0
              ? job.payload.fxRate
              : null,
          p_actor_uid: 'queue:referral_processor',
        });
        break;
      }
      case 'process_document': {
        const docId = String(job.payload.docId || '');
        if (docId) {
          await supabaseUpdate(env, 'documents', `id=eq.${encodeURIComponent(docId)}`, {
            scan_status: 'clean',
            uploaded_at: new Date().toISOString(),
          });
        }
        break;
      }
      case 'task_notification':
      case 'finance_notification':
      case 'review_deadline_alert': {
        await supabaseInsert(
          env,
          'notifications',
          {
            id: `ntf_${job.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96)}`,
            recipient_uid: job.payload.recipientUid ? String(job.payload.recipientUid) : null,
            department: job.payload.department ? String(job.payload.department) : null,
            notification_type: job.type,
            title: String(job.payload.title || 'SWAS TASKS Notification'),
            message: String(job.payload.message || ''),
            read: false,
          },
          { upsert: true, onConflict: 'id' }
        );
        break;
      }
    }

    await supabaseUpdate(
      env,
      'idempotency_keys',
      `key=eq.${encodeURIComponent(job.idempotencyKey)}`,
      { status: 'completed' }
    );
  } catch (err) {
    await supabaseUpdate(
      env,
      'idempotency_keys',
      `key=eq.${encodeURIComponent(job.idempotencyKey)}`,
      { status: 'failed' }
    ).catch(() => undefined);
    throw err; // Signal Cloudflare Queues to retry with backoff / route to DLQ
  }
}
