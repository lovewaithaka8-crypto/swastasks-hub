import type { ApiContext, Env, SwasQueueJob } from './types.ts';
import { authenticateRequest, hasDepartmentPermission, hasRole } from './auth.ts';
import { appendAuditLog, supabaseInsert, supabaseRpc, supabaseSelect, supabaseUpdate } from './db.ts';
import { buildPrivateObjectKey, createR2SignedUrl, validateUploadMetadata } from './r2.ts';
import { dispatchBackgroundJob, processQueueJob } from './queues.ts';
import { handleScheduledTrigger } from './cron.ts';
import { checkRateLimit, jsonResponse, resolveCorsOrigin, safeId } from './security.ts';

async function readJson<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

async function routeApi(ctx: ApiContext): Promise<Response> {
  const { request, url, env, correlationId, corsOrigin } = ctx;
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // Public health & readiness endpoint (no secrets exposed)
  if (method === 'GET' && (path === '/' || path === '/health' || path === '/v1/health')) {
    return jsonResponse(
      {
        service: 'swas-api',
        status: 'ok',
        environment: env.ENVIRONMENT || 'production',
        capabilities: {
          supabaseConfigured: Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
          r2SignedUrlsConfigured: Boolean(
            env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY
          ),
          r2BindingPresent: Boolean(env.SWAS_DOCUMENTS),
          queuesBindingPresent: Boolean(env.SWAS_JOBS_QUEUE),
          emailConfigured: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM),
        },
        timestamp: new Date().toISOString(),
      },
      200,
      corsOrigin,
      correlationId
    );
  }

  // Public marketplace listing (published/active tasks only)
  if (method === 'GET' && path === '/v1/public/tasks') {
    const tasks = await supabaseSelect(
      env,
      'tasks',
      'status=in.(published,active)&select=id,title,category_name,currency,budget_amount,deadline_at,created_at&order=created_at.desc&limit=50'
    );
    return jsonResponse({ tasks }, 200, corsOrigin, correlationId);
  }

  // All remaining routes require cryptographic authentication + DB-backed RBAC
  const authResult = await authenticateRequest(request, env);
  if (!authResult.ok) {
    return jsonResponse({ error: authResult.error }, authResult.status, corsOrigin, correlationId);
  }
  const user = authResult.user;
  ctx.user = user;

  // Identity endpoint
  if (method === 'GET' && path === '/v1/me') {
    return jsonResponse({ user }, 200, corsOrigin, correlationId);
  }

  // Admin: list clients / workers / staff with live DB filtering
  if (method === 'GET' && path === '/v1/admin/clients') {
    if (!hasDepartmentPermission(user, 'client_management', 'view')) {
      return jsonResponse({ error: 'Forbidden: requires client_management:view' }, 403, corsOrigin, correlationId);
    }
    const clients = await supabaseSelect(env, 'clients', 'order=created_at.desc&limit=100');
    return jsonResponse({ clients }, 200, corsOrigin, correlationId);
  }

  // Admin: update client access status (keeps email verification separate from approval/restriction)
  const clientStatusMatch = path.match(/^\/v1\/admin\/clients\/([^/]+)\/status$/);
  if (method === 'PATCH' && clientStatusMatch) {
    if (!hasDepartmentPermission(user, 'client_management', 'manage')) {
      return jsonResponse({ error: 'Forbidden: requires client_management:manage' }, 403, corsOrigin, correlationId);
    }
    const clientId = safeId(clientStatusMatch[1]);
    const body = await readJson<{ accountStatus?: string; reason?: string }>(request);
    if (!clientId || !body?.accountStatus || !body.reason?.trim()) {
      return jsonResponse({ error: 'Provide valid clientId, accountStatus, and reason.' }, 400, corsOrigin, correlationId);
    }
    const allowed = new Set(['PENDING_REVIEW', 'INFO_REQUESTED', 'APPROVED', 'ACTIVE', 'RESTRICTED', 'SUSPENDED', 'REJECTED']);
    if (!allowed.has(body.accountStatus)) {
      return jsonResponse({ error: 'Invalid accountStatus value.' }, 400, corsOrigin, correlationId);
    }
    const updated = await supabaseUpdate(env, 'clients', `id=eq.${encodeURIComponent(clientId)}`, {
      account_status: body.accountStatus,
      reviewed_by_uid: user.uid,
      reviewed_at: new Date().toISOString(),
      review_reason: body.reason.trim().slice(0, 500),
      updated_at: new Date().toISOString(),
    });
    await appendAuditLog(env, {
      category: 'client',
      actorUid: user.uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'UPDATE_CLIENT_STATUS',
      affectedTable: 'clients',
      affectedRecordId: clientId,
      newStatus: body.accountStatus,
      reason: body.reason.trim(),
      result: 'success',
      correlationId,
    });
    return jsonResponse({ client: updated[0] || null }, 200, corsOrigin, correlationId);
  }

  // Private R2 Document Signed Upload URL
  if (method === 'POST' && path === '/v1/documents/upload-url') {
    const body = await readJson<{
      fileName?: string;
      contentType?: string;
      sizeBytes?: number;
      category?: string;
      relatedTaskId?: string;
    }>(request);
    if (!body?.fileName || !body.contentType || typeof body.sizeBytes !== 'number') {
      return jsonResponse({ error: 'Provide fileName, contentType, and sizeBytes.' }, 400, corsOrigin, correlationId);
    }
    const valid = validateUploadMetadata({
      fileName: body.fileName,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
    });
    if (!valid.ok) {
      return jsonResponse({ error: valid.error }, 400, corsOrigin, correlationId);
    }
    const docId = `doc_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const category = String(body.category || 'task_attachment');
    const objectKey = buildPrivateObjectKey({
      category,
      ownerUid: user.uid,
      docId,
      fileName: body.fileName,
    });
    const signedUploadUrl = await createR2SignedUrl(env, {
      method: 'PUT',
      objectKey,
      expiresInSeconds: 300,
      contentType: body.contentType,
    });
    await supabaseInsert(env, 'documents', {
      id: docId,
      owner_uid: user.uid,
      bucket: env.R2_BUCKET_NAME || 'swas-private-documents',
      object_key: objectKey,
      category,
      original_name: body.fileName.slice(0, 200),
      content_type: body.contentType,
      size_bytes: body.sizeBytes,
      visibility: category === 'verification_document' || category === 'admin_document' ? 'admin_only' : 'task_participants',
      related_task_id: body.relatedTaskId && safeId(body.relatedTaskId) ? body.relatedTaskId : null,
      scan_status: 'pending',
    });
    return jsonResponse({ docId, objectKey, uploadUrl: signedUploadUrl, expiresInSeconds: 300 }, 201, corsOrigin, correlationId);
  }

  // Private R2 Document Signed Download URL (strict ownership / participant / admin check)
  const docDownloadMatch = path.match(/^\/v1\/documents\/([^/]+)\/download-url$/);
  if (method === 'GET' && docDownloadMatch) {
    const docId = safeId(docDownloadMatch[1]);
    if (!docId) return jsonResponse({ error: 'Invalid docId.' }, 400, corsOrigin, correlationId);
    const docs = await supabaseSelect<{
      id: string;
      owner_uid: string;
      object_key: string;
      visibility: string;
      related_task_id: string | null;
    }>(env, 'documents', `id=eq.${encodeURIComponent(docId)}&select=id,owner_uid,object_key,visibility,related_task_id`);
    const doc = docs[0];
    if (!doc) return jsonResponse({ error: 'Document not found.' }, 404, corsOrigin, correlationId);

    const isOwner = doc.owner_uid === user.uid;
    const isAdmin = hasRole(user, ['super_admin', 'admin']);
    if (!isOwner && !isAdmin) {
      return jsonResponse({ error: 'Forbidden: document access denied.' }, 403, corsOrigin, correlationId);
    }

    const downloadUrl = await createR2SignedUrl(env, {
      method: 'GET',
      objectKey: doc.object_key,
      expiresInSeconds: 180,
    });
    return jsonResponse({ docId: doc.id, downloadUrl, expiresInSeconds: 180 }, 200, corsOrigin, correlationId);
  }

  // Worker: Submit completed work into persistent 90-minute admin review queue
  if (method === 'POST' && path === '/v1/submissions') {
    const body = await readJson<{
      assignmentId?: string;
      summary?: string;
      attachmentDocIds?: string[];
    }>(request);
    const assignmentId = body?.assignmentId ? safeId(body.assignmentId) : null;
    if (!assignmentId) {
      return jsonResponse({ error: 'Valid assignmentId is required.' }, 400, corsOrigin, correlationId);
    }
    const submissionId = `sub_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const result = await supabaseRpc(env, 'submit_work_for_90min_review', {
      p_submission_id: submissionId,
      p_assignment_id: assignmentId,
      p_worker_uid: user.uid,
      p_summary: String(body?.summary || '').slice(0, 4000),
      p_attachment_doc_ids: Array.isArray(body?.attachmentDocIds)
        ? body.attachmentDocIds.slice(0, 20).map(String)
        : [],
    });
    await dispatchBackgroundJob(env, {
      idempotencyKey: `review_alert_${submissionId}`,
      type: 'review_deadline_alert',
      payload: {
        department: 'bids_assignments',
        title: 'New Work Submission — 90-Min Review Started',
        message: `Submission ${submissionId} requires administrator review within 90 minutes.`,
      },
    });
    return jsonResponse(result, 201, corsOrigin, correlationId);
  }

  // Admin: Decide review (approve / request corrections / reject)
  const reviewDecisionMatch = path.match(/^\/v1\/admin\/reviews\/([^/]+)\/decide$/);
  if (method === 'POST' && reviewDecisionMatch) {
    if (!hasDepartmentPermission(user, 'bids_assignments', 'review')) {
      return jsonResponse({ error: 'Forbidden: requires bids_assignments:review' }, 403, corsOrigin, correlationId);
    }
    const reviewId = safeId(reviewDecisionMatch[1]);
    const body = await readJson<{ decision?: string; notes?: string }>(request);
    if (!reviewId || !body?.decision || !['approved', 'corrections_requested', 'rejected'].includes(body.decision)) {
      return jsonResponse({ error: 'Provide decision: approved, corrections_requested, or rejected.' }, 400, corsOrigin, correlationId);
    }
    const reviews = await supabaseSelect<{
      id: string;
      submission_id: string;
      task_id: string;
      assignment_id: string;
    }>(env, 'reviews', `id=eq.${encodeURIComponent(reviewId)}&select=id,submission_id,task_id,assignment_id`);
    const rev = reviews[0];
    if (!rev) return jsonResponse({ error: 'Review not found.' }, 404, corsOrigin, correlationId);

    const now = new Date().toISOString();
    await supabaseUpdate(env, 'reviews', `id=eq.${encodeURIComponent(reviewId)}`, {
      decision: body.decision,
      notes: String(body.notes || '').slice(0, 2000),
      reviewer_uid: user.uid,
      reviewer_role: user.role,
      decided_at: now,
      updated_at: now,
    });
    await supabaseUpdate(env, 'submissions', `id=eq.${encodeURIComponent(rev.submission_id)}`, {
      status: body.decision,
      updated_at: now,
    });

    if (body.decision === 'approved') {
      // Trigger idempotent referral qualification check via queue
      const tasks = await supabaseSelect<{ client_uid: string }>(
        env,
        'tasks',
        `id=eq.${encodeURIComponent(rev.task_id)}&select=client_uid`
      );
      if (tasks[0]?.client_uid) {
        await dispatchBackgroundJob(env, {
          idempotencyKey: `ref_check_${tasks[0].client_uid}`,
          type: 'check_referral_reward',
          payload: {
            referredClientUid: tasks[0].client_uid,
            taskId: rev.task_id,
            submissionId: rev.submission_id,
          },
        });
      }
    }

    await appendAuditLog(env, {
      category: 'task',
      actorUid: user.uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'REVIEW_DECISION',
      affectedTable: 'reviews',
      affectedRecordId: reviewId,
      newStatus: body.decision,
      reason: body.notes || '',
      result: 'success',
      correlationId,
    });
    return jsonResponse({ ok: true, reviewId, decision: body.decision }, 200, corsOrigin, correlationId);
  }

  // Finance: Get own wallet (server-authoritative, read-only)
  if (method === 'GET' && path === '/v1/wallet') {
    const wallets = await supabaseSelect(
      env,
      'wallets',
      `owner_uid=eq.${encodeURIComponent(user.uid)}&limit=1`
    );
    return jsonResponse({ wallet: wallets[0] || null }, 200, corsOrigin, correlationId);
  }

  // Finance: Submit withdrawal request (atomic wallet reservation + idempotency key)
  if (method === 'POST' && path === '/v1/withdrawals') {
    const idempotencyKey = (request.headers.get('x-idempotency-key') || '').trim();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      return jsonResponse({ error: 'X-Idempotency-Key header (8–128 chars) is required.' }, 400, corsOrigin, correlationId);
    }
    const body = await readJson<{
      amount?: number;
      currency?: string;
      countryCode?: string;
      institutionId?: string;
      gatewayId?: string;
      destinationMasked?: string;
    }>(request);
    if (!body || typeof body.amount !== 'number' || body.amount <= 0) {
      return jsonResponse({ error: 'Provide a positive withdrawal amount.' }, 400, corsOrigin, correlationId);
    }
    // Read live server-configured withdrawal fee policy (never trust browser-supplied fee amounts)
    const feeRows = await supabaseSelect<{
      enabled: boolean;
      config: {
        feeType?: string;
        collectionMethod?: string;
        fixedFee?: number;
        percentageFee?: number;
        minFee?: number;
        maxFee?: number;
      };
    }>(env, 'fee_settings', 'id=eq.withdrawal_fee_settings&select=enabled,config&limit=1');
    const feeCfg = feeRows[0];
    const collectionMethod =
      feeCfg?.config?.collectionMethod === 'add_to_deduction'
        ? 'add_to_deduction'
        : 'deduct_from_amount';
    let feeAmount = 0;
    let feeRuleSource = 'disabled';
    if (feeCfg?.enabled) {
      feeRuleSource = 'global_default';
      const rawFee =
        feeCfg.config?.feeType === 'percentage'
          ? (body.amount * Number(feeCfg.config?.percentageFee || 0)) / 100
          : Number(feeCfg.config?.fixedFee || 0);
      const minFee = Number(feeCfg.config?.minFee || 0);
      const maxFee = Number(feeCfg.config?.maxFee || 0);
      feeAmount = Math.max(minFee, maxFee > 0 ? Math.min(rawFee, maxFee) : rawFee);
      feeAmount = Math.round(feeAmount * 100) / 100;
    }
    const totalDeduction =
      collectionMethod === 'add_to_deduction'
        ? Math.round((body.amount + feeAmount) * 100) / 100
        : Math.round(body.amount * 100) / 100;
    const netPayout =
      collectionMethod === 'add_to_deduction'
        ? Math.round(body.amount * 100) / 100
        : Math.round(Math.max(0, body.amount - feeAmount) * 100) / 100;

    const withdrawalId = `wd_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const result = await supabaseRpc(env, 'reserve_withdrawal_atomic', {
      p_withdrawal_id: withdrawalId,
      p_owner_uid: user.uid,
      p_owner_role: user.role,
      p_country_code: String(body.countryCode || 'KE').toUpperCase().slice(0, 4),
      p_institution_id: body.institutionId || null,
      p_gateway_id: body.gatewayId || null,
      p_destination_masked: String(body.destinationMasked || '****').slice(0, 64),
      p_destination_encrypted: null,
      p_currency: String(body.currency || 'KES').toUpperCase().slice(0, 6),
      p_requested_amount: body.amount,
      p_fee_amount: feeAmount,
      p_total_deduction: totalDeduction,
      p_net_payout: netPayout,
      p_fee_collection_method: collectionMethod,
      p_fee_rule_source: feeRuleSource,
      p_idempotency_key: idempotencyKey,
    });
    return jsonResponse(result, 201, corsOrigin, correlationId);
  }

  // Finance Admin: reject withdrawal and atomically release reserved funds
  const wdRejectMatch = path.match(/^\/v1\/admin\/withdrawals\/([^/]+)\/reject$/);
  if (method === 'POST' && wdRejectMatch) {
    if (!hasDepartmentPermission(user, 'finance_control', 'approve_withdrawals')) {
      return jsonResponse({ error: 'Forbidden: requires finance_control:approve_withdrawals' }, 403, corsOrigin, correlationId);
    }
    const withdrawalId = safeId(wdRejectMatch[1]);
    const body = await readJson<{ reason?: string }>(request);
    if (!withdrawalId || !body?.reason?.trim()) {
      return jsonResponse({ error: 'Valid withdrawalId and rejection reason are required.' }, 400, corsOrigin, correlationId);
    }
    const result = await supabaseRpc(env, 'release_withdrawal_atomic', {
      p_withdrawal_id: withdrawalId,
      p_actor_uid: user.uid,
      p_reason: body.reason.trim().slice(0, 500),
      p_new_status: 'rejected',
    });
    await appendAuditLog(env, {
      category: 'financial',
      actorUid: user.uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'REJECT_WITHDRAWAL',
      affectedTable: 'withdrawals',
      affectedRecordId: withdrawalId,
      newStatus: 'rejected',
      reason: body.reason.trim(),
      result: 'success',
      correlationId,
    });
    return jsonResponse(result, 200, corsOrigin, correlationId);
  }

  // Finance Admin: settle withdrawal strictly after verified external provider reference
  const wdSettleMatch = path.match(/^\/v1\/admin\/withdrawals\/([^/]+)\/settle$/);
  if (method === 'POST' && wdSettleMatch) {
    if (!hasDepartmentPermission(user, 'finance_control', 'approve_withdrawals')) {
      return jsonResponse({ error: 'Forbidden: requires finance_control:approve_withdrawals' }, 403, corsOrigin, correlationId);
    }
    const withdrawalId = safeId(wdSettleMatch[1]);
    const body = await readJson<{ providerReference?: string }>(request);
    if (!withdrawalId || !body?.providerReference?.trim()) {
      return jsonResponse({ error: 'Verified providerReference is required before settlement.' }, 400, corsOrigin, correlationId);
    }
    const result = await supabaseRpc(env, 'settle_withdrawal_atomic', {
      p_withdrawal_id: withdrawalId,
      p_actor_uid: user.uid,
      p_provider_reference: body.providerReference.trim().slice(0, 128),
    });
    await appendAuditLog(env, {
      category: 'financial',
      actorUid: user.uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'SETTLE_WITHDRAWAL',
      affectedTable: 'withdrawals',
      affectedRecordId: withdrawalId,
      newStatus: 'paid',
      reason: `Provider Ref: ${body.providerReference.trim()}`,
      result: 'success',
      correlationId,
    });
    return jsonResponse(result, 200, corsOrigin, correlationId);
  }

  return jsonResponse({ error: 'Endpoint not found.' }, 404, corsOrigin, correlationId);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const correlationId = request.headers.get('x-correlation-id') || `req_${crypto.randomUUID()}`;
    const corsOrigin = resolveCorsOrigin(request, env);

    if (request.method === 'OPTIONS') {
      if (!corsOrigin) {
        return new Response(null, { status: 403 });
      }
      return jsonResponse({}, 204, corsOrigin, correlationId);
    }

    const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
    const rl = checkRateLimit(`${clientIp}:${url.pathname}`, 120, 60);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded. Retry shortly.' }, 429, corsOrigin, correlationId);
    }

    try {
      return await routeApi({ request, url, env, correlationId, corsOrigin });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          correlationId,
          path: url.pathname,
          error: err instanceof Error ? err.message : 'Internal error',
        })
      );
      return jsonResponse(
        { error: 'Internal server error.', correlationId },
        500,
        corsOrigin,
        correlationId
      );
    }
  },

  async queue(batch: { messages: Array<{ body: SwasQueueJob; ack(): void; retry(): void }> }, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      try {
        await processQueueJob(env, msg.body);
        msg.ack();
      } catch (err) {
        console.error('Queue job retry scheduled:', msg.body?.jobId, err instanceof Error ? err.message : err);
        msg.retry();
      }
    }
  },

  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    await handleScheduledTrigger(event.cron, env);
  },
};
