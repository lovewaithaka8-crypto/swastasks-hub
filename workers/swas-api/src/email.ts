import type { Env } from './types.ts';
import { supabaseInsert, supabaseSelect, supabaseUpdate } from './db.ts';

export interface TransactionalEmailInput {
  idempotencyKey: string;
  toEmail: string;
  recipientUid?: string;
  eventType: string;
  department?: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  triggeredByUid?: string;
}

export interface EmailSendOutcome {
  ok: boolean;
  status: 'accepted' | 'failed' | 'not_configured' | 'duplicate_blocked';
  provider: string;
  providerMessageId?: string;
  detail: string;
}

/**
 * Dispatches transactional email strictly via Resend HTTPS API.
 * Never claims an email was sent/delivered unless the provider confirms acceptance.
 */
export async function sendViaResend(
  env: Env,
  input: TransactionalEmailInput
): Promise<EmailSendOutcome> {
  const apiKey = (env.RESEND_API_KEY || '').trim();
  const fromAddress = (env.EMAIL_FROM || '').trim();

  if (!apiKey || !fromAddress) {
    return {
      ok: false,
      status: 'not_configured',
      provider: 'resend',
      detail: 'RESEND_API_KEY or EMAIL_FROM is not configured on swas-api.',
    };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      from: fromAddress,
      to: [input.toEmail],
      subject: input.subject,
      html: input.bodyHtml,
      text: input.bodyText,
      reply_to: env.OFFICIAL_PLATFORM_EMAIL || fromAddress,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      status: 'failed',
      provider: 'resend',
      detail: `Resend API rejected request (${res.status}): ${errText.slice(0, 200)}`,
    };
  }

  const body = (await res.json()) as { id?: string };
  return {
    ok: true,
    status: 'accepted', // Accepted by provider; confirmed delivery arrives via webhook
    provider: 'resend',
    providerMessageId: body.id,
    detail: `Accepted by Resend (id: ${body.id || 'n/a'}).`,
  };
}

export async function enqueueEmailRecord(
  env: Env,
  input: TransactionalEmailInput
): Promise<{ queued: boolean; queueId: string; duplicate: boolean }> {
  const existing = await supabaseSelect<{ id: string }>(
    env,
    'email_queue',
    `idempotency_key=eq.${encodeURIComponent(input.idempotencyKey)}&select=id`
  );
  if (existing.length > 0) {
    return { queued: false, queueId: existing[0].id, duplicate: true };
  }

  const queueId = `emq_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await supabaseInsert(env, 'email_queue', {
    id: queueId,
    idempotency_key: input.idempotencyKey,
    to_email: input.toEmail,
    recipient_uid: input.recipientUid || null,
    event_type: input.eventType,
    subject: input.subject,
    body_html: input.bodyHtml,
    body_text: input.bodyText,
    status: 'queued',
    attempts: 0,
    max_attempts: 5,
    next_retry_at: new Date().toISOString(),
  });
  return { queued: true, queueId, duplicate: false };
}

export async function processEmailQueueBatch(
  env: Env,
  limit = 10
): Promise<{ processed: number; accepted: number; failed: number; notConfigured: number }> {
  const nowIso = new Date().toISOString();
  const rows = await supabaseSelect<{
    id: string;
    idempotency_key: string;
    to_email: string;
    recipient_uid: string | null;
    event_type: string;
    subject: string;
    body_html: string;
    body_text: string;
    attempts: number;
    max_attempts: number;
  }>(
    env,
    'email_queue',
    `status=in.(queued,failed)&next_retry_at=lte.${encodeURIComponent(nowIso)}&order=created_at.asc&limit=${limit}`
  );

  let accepted = 0;
  let failed = 0;
  let notConfigured = 0;

  for (const row of rows) {
    const attempt = row.attempts + 1;
    await supabaseUpdate(env, 'email_queue', `id=eq.${encodeURIComponent(row.id)}`, {
      status: 'processing',
      attempts: attempt,
      updated_at: new Date().toISOString(),
    });

    const outcome = await sendViaResend(env, {
      idempotencyKey: row.idempotency_key,
      toEmail: row.to_email,
      recipientUid: row.recipient_uid || undefined,
      eventType: row.event_type,
      subject: row.subject,
      bodyHtml: row.body_html,
      bodyText: row.body_text,
    });

    if (outcome.status === 'accepted') {
      accepted += 1;
      await supabaseUpdate(env, 'email_queue', `id=eq.${encodeURIComponent(row.id)}`, {
        status: 'accepted',
        provider: outcome.provider,
        provider_message_id: outcome.providerMessageId || null,
        last_error: null,
        updated_at: new Date().toISOString(),
      });
    } else if (outcome.status === 'not_configured') {
      notConfigured += 1;
      await supabaseUpdate(env, 'email_queue', `id=eq.${encodeURIComponent(row.id)}`, {
        status: 'queued',
        attempts: row.attempts, // Do not exhaust retries when provider isn't configured yet
        next_retry_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        last_error: outcome.detail,
        updated_at: new Date().toISOString(),
      });
    } else {
      failed += 1;
      const exhausted = attempt >= row.max_attempts;
      const backoffSec = Math.min(3600, 60 * 2 ** (attempt - 1));
      await supabaseUpdate(env, 'email_queue', `id=eq.${encodeURIComponent(row.id)}`, {
        status: exhausted ? 'dead_letter' : 'failed',
        next_retry_at: new Date(Date.now() + backoffSec * 1000).toISOString(),
        last_error: outcome.detail,
        updated_at: new Date().toISOString(),
      });
    }

    await supabaseInsert(env, 'email_logs', {
      id: `eml_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      queue_id: row.id,
      to_email: row.to_email,
      recipient_uid: row.recipient_uid,
      event_type: row.event_type,
      provider: outcome.provider,
      provider_message_id: outcome.providerMessageId || null,
      status: outcome.status,
      detail: outcome.detail,
      error_message: outcome.ok ? null : outcome.detail,
    }).catch(() => undefined);
  }

  return { processed: rows.length, accepted, failed, notConfigured };
}
