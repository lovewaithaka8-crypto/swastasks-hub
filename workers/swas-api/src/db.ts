import type { Env } from './types.ts';

function assertSupabaseConfig(env: Env): { baseUrl: string; key: string } {
  const baseUrl = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!baseUrl || !key) {
    throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured.');
  }
  return { baseUrl, key };
}

function serviceHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

export async function supabaseSelect<T = Record<string, unknown>>(
  env: Env,
  table: string,
  queryString = ''
): Promise<T[]> {
  const { baseUrl, key } = assertSupabaseConfig(env);
  const qs = queryString ? `?${queryString}` : '';
  const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}${qs}`, {
    method: 'GET',
    headers: serviceHeaders(key),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase SELECT ${table} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T[];
}

export async function supabaseInsert<T = Record<string, unknown>>(
  env: Env,
  table: string,
  payload: Record<string, unknown> | Record<string, unknown>[],
  options?: { upsert?: boolean; onConflict?: string }
): Promise<T[]> {
  const { baseUrl, key } = assertSupabaseConfig(env);
  const preferParts = ['return=representation'];
  if (options?.upsert) {
    preferParts.push('resolution=merge-duplicates');
  }
  const qs = options?.onConflict ? `?on_conflict=${encodeURIComponent(options.onConflict)}` : '';
  const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}${qs}`, {
    method: 'POST',
    headers: serviceHeaders(key, { Prefer: preferParts.join(',') }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase INSERT ${table} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T[];
}

export async function supabaseUpdate<T = Record<string, unknown>>(
  env: Env,
  table: string,
  matchQuery: string,
  patch: Record<string, unknown>
): Promise<T[]> {
  const { baseUrl, key } = assertSupabaseConfig(env);
  const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}?${matchQuery}`, {
    method: 'PATCH',
    headers: serviceHeaders(key, { Prefer: 'return=representation' }),
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase UPDATE ${table} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T[];
}

export async function supabaseRpc<T = Record<string, unknown>>(
  env: Env,
  fnName: string,
  params: Record<string, unknown>
): Promise<T> {
  const { baseUrl, key } = assertSupabaseConfig(env);
  const res = await fetch(`${baseUrl}/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
    method: 'POST',
    headers: serviceHeaders(key),
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase RPC ${fnName} failed (${res.status}): ${text.slice(0, 240)}`);
  }
  return (await res.json()) as T;
}

export async function appendAuditLog(
  env: Env,
  entry: {
    category: string;
    actorUid: string;
    actorEmail?: string;
    actorRole: string;
    action: string;
    affectedTable: string;
    affectedRecordId: string;
    previousStatus?: string;
    newStatus?: string;
    reason?: string;
    result: 'success' | 'denied' | 'failed';
    correlationId?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  const id = `aud_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await supabaseInsert(env, 'audit_logs', {
    id,
    category: entry.category,
    actor_uid: entry.actorUid,
    actor_email: entry.actorEmail || null,
    actor_role: entry.actorRole,
    action: entry.action,
    affected_table: entry.affectedTable,
    affected_record_id: entry.affectedRecordId,
    previous_status: entry.previousStatus || null,
    new_status: entry.newStatus || null,
    reason: entry.reason || null,
    result: entry.result,
    correlation_id: entry.correlationId || null,
    metadata: entry.metadata || {},
  }).catch(() => undefined);
}
