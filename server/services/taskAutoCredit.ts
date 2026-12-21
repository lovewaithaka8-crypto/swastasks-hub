import crypto from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { firebaseConfig } from '../config.ts';
import { getAdminApp, hasAdminIamCredentials } from '../firebaseAuth.ts';
import {
  type AtomicWriteOperation,
  FirestoreRestError,
  firestoreCommitWrites,
  firestoreGetDoc,
  firestoreGetDocWithMeta,
  firestorePatchFields,
  firestoreSetDoc,
} from '../firestoreRest.ts';
import { OFFICIAL_PLATFORM_URL } from '../../src/config/platformIdentity.ts';
import { logTaskActivity } from './marketplace.ts';
import { triggerAutomaticWorkflowEmail } from './messaging.ts';

export type WalletCreditOutcomeStatus = 'credited' | 'already_credited' | 'failed';

export interface WalletCreditResult {
  status: WalletCreditOutcomeStatus;
  transactionId?: string;
  transactionIds?: string[];
  providerRef?: string;
  amountKes?: number;
  recipientUid?: string;
  recipientUids?: string[];
  creditedAt?: string;
  error?: string;
}

export interface AutoCreditActor {
  uid: string;
  email: string;
  displayName?: string;
  role: string;
}

export interface AutoCreditRecipient {
  uid: string;
  name: string;
  shareKes: number;
  txId: string;
}

function getDatabaseId(): string {
  return firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';
}

function tryGetAdminFirestore() {
  if (!hasAdminIamCredentials()) {
    return null;
  }
  try {
    const app = getAdminApp();
    return app ? getFirestore(app, getDatabaseId()) : null;
  } catch {
    return null;
  }
}

function sanitizeIdPart(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function buildAutoCreditTransactionId(assignmentId: string, recipientUid?: string): string {
  const base = recipientUid
    ? `tx_autocredit_${sanitizeIdPart(assignmentId)}_${sanitizeIdPart(recipientUid)}`
    : `tx_autocredit_${sanitizeIdPart(assignmentId)}`;
  if (base.length <= 120) {
    return base;
  }
  const digest = crypto.createHash('sha256').update(base).digest('hex').slice(0, 20);
  return `tx_autocredit_${sanitizeIdPart(assignmentId).slice(0, 48)}_${digest}`;
}

export function buildAutoCreditReference(assignmentId: string): string {
  const clean = sanitizeIdPart(assignmentId).toUpperCase().replace(/_/g, '');
  const tail = clean.slice(-8) || 'TASK';
  const digest = crypto.createHash('sha256').update(`autocredit:${assignmentId}`).digest('hex').slice(0, 6).toUpperCase();
  return `AUTO-${tail}-${digest}`;
}

export function computeAutoCreditAmount(params: {
  agreedAmountKes?: unknown;
  taskBudgetKes?: unknown;
  advancePaidKes?: unknown;
  finalPaidKes?: unknown;
}): number {
  const agreedRaw = Number(params.agreedAmountKes);
  const budgetRaw = Number(params.taskBudgetKes);
  const baseAmount =
    Number.isFinite(agreedRaw) && agreedRaw > 0
      ? agreedRaw
      : Number.isFinite(budgetRaw) && budgetRaw > 0
      ? budgetRaw
      : 0;
  const advancePaid = Math.max(0, Number(params.advancePaidKes || 0) || 0);
  const finalPaid = Math.max(0, Number(params.finalPaidKes || 0) || 0);
  return Math.max(0, Math.round(baseAmount - advancePaid - finalPaid));
}

export function buildAutoCreditRecipients(
  asg: Record<string, unknown>,
  assignmentId: string,
  totalCreditKes: number
): AutoCreditRecipient[] {
  const teamMembers = Array.isArray(asg.teamMembers)
    ? (asg.teamMembers as Array<{ uid?: string; name?: string; sharePercent?: number }>)
    : [];

  if (asg.allocationType === 'team' && teamMembers.length > 1) {
    const validMembers = teamMembers.filter((m) => typeof m.uid === 'string' && m.uid.trim().length > 0);
    if (validMembers.length > 1) {
      const totalSharePct = validMembers.reduce((sum, m) => sum + Math.max(0, Number(m.sharePercent || 0)), 0);
      let allocated = 0;
      return validMembers
        .map((member, idx) => {
          const isLast = idx === validMembers.length - 1;
          const pct =
            totalSharePct > 0
              ? Math.max(0, Number(member.sharePercent || 0)) / totalSharePct
              : 1 / validMembers.length;
          const share = isLast ? totalCreditKes - allocated : Math.round(totalCreditKes * pct);
          allocated += share;
          const uid = String(member.uid).trim();
          return {
            uid,
            name: String(member.name || 'Team Member').slice(0, 140),
            shareKes: Math.max(0, share),
            txId: buildAutoCreditTransactionId(assignmentId, uid),
          };
        })
        .filter((r) => r.shareKes > 0);
    }
  }

  const workerUid = String(asg.workerUid || '').trim();
  if (!workerUid) return [];
  return [
    {
      uid: workerUid,
      name: String(asg.workerName || 'Assigned Recipient').slice(0, 140),
      shareKes: totalCreditKes,
      txId: buildAutoCreditTransactionId(assignmentId),
    },
  ];
}

function isOptimisticConflictError(err: unknown): boolean {
  if (err instanceof FirestoreRestError) {
    return err.status === 409 || err.status === 412;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /ABORTED|FAILED_PRECONDITION|ALREADY_EXISTS|\b409\b|\b412\b/i.test(msg);
}

function isApprovalStateValid(asg: Record<string, unknown>): boolean {
  return (
    asg.supervisionStatus === 'approved' ||
    asg.status === 'approved' ||
    asg.status === 'completed'
  );
}

function formatShortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Wallet credit failed');
  if (/\b403\b|PERMISSION_DENIED|insufficient permissions/i.test(raw)) {
    return 'Wallet credit requires Finance Control (job.pay) or Super Admin approval. Task approval was saved — retry from Finance Control.';
  }
  return raw.slice(0, 280);
}

async function writeAutoCreditAuditLog(params: {
  action: 'TASK_WALLET_AUTO_CREDITED' | 'TASK_AUTO_CREDIT_FAILED';
  assignmentId: string;
  taskId: string;
  actor: AutoCreditActor;
  result: 'success' | 'failed';
  summary: string;
  metadata: Record<string, unknown>;
  idToken: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const eventId = `ev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await Promise.all([
    firestoreSetDoc(
      'activity_logs',
      eventId,
      {
        eventId,
        category: 'financial',
        actorId: params.actor.uid,
        actorEmail: params.actor.email,
        actorRole: params.actor.role,
        actorType: 'automation',
        department: 'finance_control',
        action: params.action,
        affectedRecord: `assignments/${params.assignmentId}`,
        result: params.result,
        correlationId: params.assignmentId,
        metadata: params.metadata,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined),
    logTaskActivity({
      taskId: params.taskId,
      assignmentId: params.assignmentId,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      actorRole: params.actor.role === 'SUPER_ADMIN' || params.actor.role === 'super_admin' ? 'super_admin' : 'staff',
      action: params.action,
      summary: params.summary,
      metadata: params.metadata,
      idToken: params.idToken,
    }).catch(() => undefined),
  ]);
}

async function patchCreditStatusBestEffort(params: {
  assignmentId: string;
  submissionId?: string;
  taskId?: string;
  assignmentPatch?: Record<string, unknown>;
  submissionPatch?: Record<string, unknown>;
  taskPatch?: Record<string, unknown>;
  idToken: string;
}): Promise<void> {
  const jobs: Array<Promise<unknown>> = [];
  if (params.assignmentPatch) {
    jobs.push(
      firestorePatchFields('assignments', params.assignmentId, params.assignmentPatch, params.idToken).catch(
        () => undefined
      ),
      firestorePatchFields('task_assignments', params.assignmentId, params.assignmentPatch, params.idToken).catch(
        () => undefined
      )
    );
  }
  if (params.submissionId && params.submissionPatch) {
    jobs.push(
      firestorePatchFields('work_submissions', params.submissionId, params.submissionPatch, params.idToken).catch(
        () => undefined
      ),
      firestorePatchFields('task_submissions', params.submissionId, params.submissionPatch, params.idToken).catch(
        () => undefined
      )
    );
  }
  if (params.taskId && params.taskPatch) {
    jobs.push(
      firestorePatchFields('tasks', params.taskId, params.taskPatch, params.idToken).catch(() => undefined)
    );
  }
  await Promise.all(jobs);
}

async function notifyAutoCreditRecipients(params: {
  recipients: AutoCreditRecipient[];
  assignmentId: string;
  taskId: string;
  taskTitle: string;
  isClientBid: boolean;
  providerRef: string;
  actor: AutoCreditActor;
  idToken: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const walletPath = params.isClientBid ? '/client/withdraw' : '/worker/wallet';
  const ctaLabel = params.isClientBid ? 'Open Wallet & Withdraw' : 'Open Worker Wallet';
  const recipientType = params.isClientBid ? 'client' : 'worker';

  for (const r of params.recipients) {
    const ntfId = `ntf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    await firestoreSetDoc(
      'notifications',
      ntfId,
      {
        notificationId: ntfId,
        recipientUid: r.uid,
        type: 'wallet_credited',
        title: `Wallet Credited: KES ${r.shareKes.toLocaleString()}`,
        message: `Your approved task "${params.taskTitle}" was credited automatically to your SWAS wallet (Ref: ${params.providerRef}). You can now request a withdrawal.`,
        actionUrl: `${OFFICIAL_PLATFORM_URL}${walletPath}`,
        read: false,
        createdAt: now,
      },
      params.idToken
    ).catch(() => undefined);

    const userDoc = await firestoreGetDoc('users', r.uid, params.idToken).catch(() => null);
    if (userDoc && typeof userDoc.email === 'string' && userDoc.email.includes('@')) {
      const displayName = String(userDoc.fullName || r.name || 'Member');
      void triggerAutomaticWorkflowEmail({
        toEmail: userDoc.email,
        recipientName: displayName,
        recipientUid: r.uid,
        recipientType,
        department: 'finance_control',
        eventType: 'wallet_credited',
        subject: `SWAS TASKS – Wallet Credited Automatically: KES ${r.shareKes.toLocaleString()}`,
        title: 'Task Approved & Wallet Credited',
        greeting: `Hello ${displayName},`,
        bodyText: `Your approved task "${params.taskTitle}" has been credited automatically to your SWAS wallet for KES ${r.shareKes.toLocaleString()} (Reference: ${params.providerRef}). Withdrawal remains a separate manual request inside your wallet whenever you are ready.`,
        ctaLabel,
        ctaUrl: `${OFFICIAL_PLATFORM_URL}${walletPath}`,
        vars: {
          DISPLAY_NAME: displayName,
          WORKER_NAME: displayName,
          CLIENT_NAME: displayName,
          TASK_TITLE: params.taskTitle,
          TASK_ID: params.taskId,
          AMOUNT: r.shareKes.toLocaleString(),
          CURRENCY: 'KES',
          TRANSACTION_REFERENCE: params.providerRef,
          LINK: `${OFFICIAL_PLATFORM_URL}${walletPath}`,
        },
        sourceRecord: `transactions/${r.txId}`,
        idempotencyKey: `autocredit_${params.assignmentId}_${r.uid}`,
        triggeredByUid: params.actor.uid,
        triggeredByEmail: params.actor.email,
        idToken: params.idToken,
      }).catch(() => undefined);
    }
  }
}

export async function creditApprovedTaskToWallet(params: {
  assignmentId: string;
  submissionId?: string;
  taskId?: string;
  actor: AutoCreditActor;
  idToken: string;
}): Promise<WalletCreditResult> {
  const { assignmentId, actor, idToken } = params;
  const now = new Date().toISOString();
  const providerRef = buildAutoCreditReference(assignmentId);

  let taskIdForLog = params.taskId || '';
  let resolvedSubmissionId = params.submissionId;

  const attemptViaAdminSdk = async (): Promise<WalletCreditResult | null> => {
    const adminDb = tryGetAdminFirestore();
    if (!adminDb) return null;

    const result = await adminDb.runTransaction(async (tx) => {
      const asgRef = adminDb.collection('assignments').doc(assignmentId);
      const asgSnap = await tx.get(asgRef);
      if (!asgSnap.exists) {
        throw new Error(`Assignment ${assignmentId} not found.`);
      }
      const asg = asgSnap.data() || {};
      const taskId = String(asg.taskId || params.taskId || '');
      taskIdForLog = taskId;
      resolvedSubmissionId =
        params.submissionId ||
        (typeof asg.latestSubmissionId === 'string' && asg.latestSubmissionId ? asg.latestSubmissionId : undefined);

      if (!isApprovalStateValid(asg)) {
        throw new Error('Task approval is required before crediting the wallet.');
      }

      if (asg.walletCreditStatus === 'credited' || (typeof asg.finalTxId === 'string' && asg.finalTxId)) {
        return {
          status: 'already_credited' as const,
          transactionId: String(asg.walletCreditTxId || asg.finalTxId || buildAutoCreditTransactionId(assignmentId)),
          providerRef: String(asg.walletCreditRef || providerRef),
          amountKes: Number(asg.walletCreditAmountKes || asg.finalPaidKes || 0),
          recipientUid: String(asg.workerUid || ''),
          creditedAt: String(asg.walletCreditedAt || asg.finalPaidAt || ''),
          _recipients: [] as AutoCreditRecipient[],
          _taskTitle: String(asg.taskTitle || taskId || assignmentId),
          _isClientBid: asg.allocationType === 'client_bid',
        };
      }

      const taskSnap = taskId ? await tx.get(adminDb.collection('tasks').doc(taskId)) : null;
      const taskDoc = taskSnap?.exists ? taskSnap.data() || {} : null;
      const taskTitle = String(asg.taskTitle || taskDoc?.title || taskId || assignmentId);

      const creditKes = computeAutoCreditAmount({
        agreedAmountKes: asg.agreedAmountKes,
        taskBudgetKes: taskDoc?.budgetKes,
        advancePaidKes: asg.advancePaidKes,
        finalPaidKes: asg.finalPaidKes,
      });
      if (creditKes <= 0) {
        throw new Error('No unpaid approved amount remains to credit for this assignment.');
      }

      const recipients = buildAutoCreditRecipients(asg, assignmentId, creditKes);
      if (recipients.length === 0) {
        throw new Error('No recipient wallet UID is attached to this assignment.');
      }

      // Check existing deterministic transaction docs & wallets before writing
      const txSnaps = await Promise.all(recipients.map((r) => tx.get(adminDb.collection('transactions').doc(r.txId))));
      const existingTxSnap = txSnaps.find((s) => s.exists);
      if (existingTxSnap) {
        const existingTx = existingTxSnap.data() || {};
        return {
          status: 'already_credited' as const,
          transactionId: String(existingTx.transactionId || existingTxSnap.id),
          providerRef: String(existingTx.providerRef || providerRef),
          amountKes: Number(existingTx.amountKes || creditKes),
          recipientUid: String(existingTx.userId || recipients[0].uid),
          creditedAt: String(existingTx.createdAt || ''),
          _recipients: [] as AutoCreditRecipient[],
          _taskTitle: taskTitle,
          _isClientBid: asg.allocationType === 'client_bid',
        };
      }

      const walletSnaps = await Promise.all(recipients.map((r) => tx.get(adminDb.collection('wallets').doc(r.uid))));
      const primaryTxId = recipients[0].txId;
      const nextFinalPaidKes = Math.max(0, Number(asg.finalPaidKes || 0)) + creditKes;

      for (let i = 0; i < recipients.length; i += 1) {
        const r = recipients[i];
        const wSnap = walletSnaps[i];
        const wRef = adminDb.collection('wallets').doc(r.uid);
        if (wSnap.exists) {
          const wData = wSnap.data() || {};
          tx.update(wRef, {
            availableBalanceKes: Number(wData.availableBalanceKes || 0) + r.shareKes,
            totalEarnedKes: Number(wData.totalEarnedKes || 0) + r.shareKes,
            updatedAt: now,
          });
        } else {
          tx.set(wRef, {
            walletId: r.uid,
            ownerUid: r.uid,
            ownerName: r.name,
            currency: 'KES',
            availableBalanceKes: r.shareKes,
            pendingEscrowKes: 0,
            totalEarnedKes: r.shareKes,
            updatedAt: now,
          });
        }

        tx.set(adminDb.collection('transactions').doc(r.txId), {
          transactionId: r.txId,
          userId: r.uid,
          type: 'balance_payment',
          amountKes: r.shareKes,
          platformFeeKes: 0,
          currency: 'KES',
          provider: 'wallet_escrow',
          providerRef,
          ...(taskId ? { taskId } : {}),
          assignmentId,
          processedByUid: actor.uid,
          processedByEmail: actor.email,
          note: `Automatic credit on admin approval for "${taskTitle}"`,
          status: 'verified',
          reconciled: true,
          createdAt: now,
        });
      }

      tx.update(asgRef, {
        status: 'completed',
        completedAt: typeof asg.completedAt === 'string' && asg.completedAt ? asg.completedAt : now,
        finalPaidKes: nextFinalPaidKes,
        finalPaidAt: now,
        finalPaidByUid: actor.uid,
        finalTxId: primaryTxId,
        walletCreditStatus: 'credited',
        walletCreditTxId: primaryTxId,
        walletCreditRef: providerRef,
        walletCreditAmountKes: creditKes,
        walletCreditedAt: now,
        walletCreditedByUid: actor.uid,
        walletCreditError: '',
        walletCreditAttemptedAt: now,
        updatedAt: now,
      });

      return {
        status: 'credited' as const,
        transactionId: primaryTxId,
        transactionIds: recipients.map((r) => r.txId),
        providerRef,
        amountKes: creditKes,
        recipientUid: recipients[0].uid,
        recipientUids: recipients.map((r) => r.uid),
        creditedAt: now,
        _recipients: recipients,
        _taskTitle: taskTitle,
        _isClientBid: asg.allocationType === 'client_bid',
      };
    });

    if (result.status === 'credited') {
      await patchCreditStatusBestEffort({
        assignmentId,
        submissionId: resolvedSubmissionId,
        taskId: taskIdForLog || undefined,
        assignmentPatch: {
          status: 'completed',
          finalPaidKes: result.amountKes,
          finalPaidAt: now,
          finalPaidByUid: actor.uid,
          finalTxId: result.transactionId,
          walletCreditStatus: 'credited',
          walletCreditTxId: result.transactionId,
          walletCreditRef: providerRef,
          walletCreditAmountKes: result.amountKes,
          walletCreditedAt: now,
          walletCreditedByUid: actor.uid,
          walletCreditError: '',
          walletCreditAttemptedAt: now,
          updatedAt: now,
        },
        submissionPatch: {
          walletCreditStatus: 'credited',
          walletCreditTxId: result.transactionId,
          walletCreditRef: providerRef,
          walletCreditAmountKes: result.amountKes,
          walletCreditedAt: now,
          walletCreditError: '',
          updatedAt: now,
        },
        taskPatch: {
          status: 'completed',
          completedAt: now,
          updatedAt: now,
        },
        idToken,
      });

      await writeAutoCreditAuditLog({
        action: 'TASK_WALLET_AUTO_CREDITED',
        assignmentId,
        taskId: taskIdForLog,
        actor,
        result: 'success',
        summary: `Automatically credited KES ${Number(result.amountKes || 0).toLocaleString()} to ${result._recipients.length} wallet(s) on approval (Ref: ${providerRef}).`,
        metadata: {
          transactionIds: result.transactionIds,
          providerRef,
          amountKes: result.amountKes,
          recipientUids: result.recipientUids,
          submissionId: resolvedSubmissionId || null,
          mode: 'admin_sdk_tx',
        },
        idToken,
      });

      await notifyAutoCreditRecipients({
        recipients: result._recipients,
        assignmentId,
        taskId: taskIdForLog,
        taskTitle: result._taskTitle,
        isClientBid: result._isClientBid,
        providerRef,
        actor,
        idToken,
      });
    }

    return {
      status: result.status,
      transactionId: result.transactionId,
      transactionIds: result.transactionIds,
      providerRef: result.providerRef,
      amountKes: result.amountKes,
      recipientUid: result.recipientUid,
      recipientUids: result.recipientUids,
      creditedAt: result.creditedAt,
    };
  };

  const attemptViaAtomicRest = async (retryRemaining: number): Promise<WalletCreditResult> => {
    const asgMeta = await firestoreGetDocWithMeta('assignments', assignmentId, idToken);
    if (!asgMeta) {
      throw new Error(`Assignment ${assignmentId} not found.`);
    }
    const asg = asgMeta.data;
    const taskId = String(asg.taskId || params.taskId || '');
    taskIdForLog = taskId;
    resolvedSubmissionId =
      params.submissionId ||
      (typeof asg.latestSubmissionId === 'string' && asg.latestSubmissionId ? asg.latestSubmissionId : undefined);

    if (!isApprovalStateValid(asg)) {
      throw new Error('Task approval is required before crediting the wallet.');
    }

    if (asg.walletCreditStatus === 'credited' || (typeof asg.finalTxId === 'string' && asg.finalTxId)) {
      return {
        status: 'already_credited',
        transactionId: String(asg.walletCreditTxId || asg.finalTxId || buildAutoCreditTransactionId(assignmentId)),
        providerRef: String(asg.walletCreditRef || providerRef),
        amountKes: Number(asg.walletCreditAmountKes || asg.finalPaidKes || 0),
        recipientUid: String(asg.workerUid || ''),
        creditedAt: String(asg.walletCreditedAt || asg.finalPaidAt || ''),
      };
    }

    const taskDoc = taskId ? await firestoreGetDoc('tasks', taskId, idToken).catch(() => null) : null;
    const taskTitle = String(asg.taskTitle || taskDoc?.title || taskId || assignmentId);

    const creditKes = computeAutoCreditAmount({
      agreedAmountKes: asg.agreedAmountKes,
      taskBudgetKes: taskDoc?.budgetKes,
      advancePaidKes: asg.advancePaidKes,
      finalPaidKes: asg.finalPaidKes,
    });
    if (creditKes <= 0) {
      throw new Error('No unpaid approved amount remains to credit for this assignment.');
    }

    const recipients = buildAutoCreditRecipients(asg, assignmentId, creditKes);
    if (recipients.length === 0) {
      throw new Error('No recipient wallet UID is attached to this assignment.');
    }

    const existingTxChecks = await Promise.all(
      recipients.map((r) => firestoreGetDocWithMeta('transactions', r.txId, idToken).catch(() => null))
    );
    const existingTx = existingTxChecks.find((meta) => Boolean(meta));
    if (existingTx) {
      return {
        status: 'already_credited',
        transactionId: String(existingTx.data.transactionId || recipients[0].txId),
        providerRef: String(existingTx.data.providerRef || providerRef),
        amountKes: Number(existingTx.data.amountKes || creditKes),
        recipientUid: String(existingTx.data.userId || recipients[0].uid),
        creditedAt: String(existingTx.data.createdAt || ''),
      };
    }

    const walletMetas = await Promise.all(
      recipients.map((r) => firestoreGetDocWithMeta('wallets', r.uid, idToken).catch(() => null))
    );

    const primaryTxId = recipients[0].txId;
    const nextFinalPaidKes = Math.max(0, Number(asg.finalPaidKes || 0)) + creditKes;
    const writes: AtomicWriteOperation[] = [];

    for (let i = 0; i < recipients.length; i += 1) {
      const r = recipients[i];
      const wMeta = walletMetas[i];
      if (wMeta) {
        const nextAvail = Number(wMeta.data.availableBalanceKes || 0) + r.shareKes;
        const nextEarned = Number(wMeta.data.totalEarnedKes || 0) + r.shareKes;
        writes.push({
          collection: 'wallets',
          docId: r.uid,
          payload: {
            availableBalanceKes: nextAvail,
            totalEarnedKes: nextEarned,
            updatedAt: now,
          },
          updateMaskFields: ['availableBalanceKes', 'totalEarnedKes', 'updatedAt'],
          currentDocument: wMeta.updateTime ? { updateTime: wMeta.updateTime } : { exists: true },
        });
      } else {
        writes.push({
          collection: 'wallets',
          docId: r.uid,
          payload: {
            walletId: r.uid,
            ownerUid: r.uid,
            ownerName: r.name,
            currency: 'KES',
            availableBalanceKes: r.shareKes,
            pendingEscrowKes: 0,
            totalEarnedKes: r.shareKes,
            updatedAt: now,
          },
          currentDocument: { exists: false },
        });
      }

      writes.push({
        collection: 'transactions',
        docId: r.txId,
        payload: {
          transactionId: r.txId,
          userId: r.uid,
          type: 'balance_payment',
          amountKes: r.shareKes,
          platformFeeKes: 0,
          currency: 'KES',
          provider: 'wallet_escrow',
          providerRef,
          ...(taskId ? { taskId } : {}),
          assignmentId,
          processedByUid: actor.uid,
          processedByEmail: actor.email,
          note: `Automatic credit on admin approval for "${taskTitle}"`,
          status: 'verified',
          reconciled: true,
          createdAt: now,
        },
        currentDocument: { exists: false },
      });
    }

    const assignmentUpdatePayload: Record<string, unknown> = {
      status: 'completed',
      completedAt: typeof asg.completedAt === 'string' && asg.completedAt ? asg.completedAt : now,
      finalPaidKes: nextFinalPaidKes,
      finalPaidAt: now,
      finalPaidByUid: actor.uid,
      finalTxId: primaryTxId,
      walletCreditStatus: 'credited',
      walletCreditTxId: primaryTxId,
      walletCreditRef: providerRef,
      walletCreditAmountKes: creditKes,
      walletCreditedAt: now,
      walletCreditedByUid: actor.uid,
      walletCreditError: '',
      walletCreditAttemptedAt: now,
      updatedAt: now,
    };
    writes.push({
      collection: 'assignments',
      docId: assignmentId,
      payload: assignmentUpdatePayload,
      updateMaskFields: Object.keys(assignmentUpdatePayload),
      currentDocument: asgMeta.updateTime ? { updateTime: asgMeta.updateTime } : { exists: true },
    });

    try {
      await firestoreCommitWrites(writes, idToken);
    } catch (commitErr) {
      if (isOptimisticConflictError(commitErr)) {
        const recheckTx = await firestoreGetDocWithMeta('transactions', primaryTxId, idToken).catch(() => null);
        if (recheckTx) {
          return {
            status: 'already_credited',
            transactionId: String(recheckTx.data.transactionId || primaryTxId),
            providerRef: String(recheckTx.data.providerRef || providerRef),
            amountKes: Number(recheckTx.data.amountKes || creditKes),
            recipientUid: String(recheckTx.data.userId || recipients[0].uid),
            creditedAt: String(recheckTx.data.createdAt || ''),
          };
        }
        if (retryRemaining > 0) {
          return attemptViaAtomicRest(retryRemaining - 1);
        }
      }
      throw commitErr;
    }

    await patchCreditStatusBestEffort({
      assignmentId,
      submissionId: resolvedSubmissionId,
      taskId: taskId || undefined,
      assignmentPatch: assignmentUpdatePayload,
      submissionPatch: {
        walletCreditStatus: 'credited',
        walletCreditTxId: primaryTxId,
        walletCreditRef: providerRef,
        walletCreditAmountKes: creditKes,
        walletCreditedAt: now,
        walletCreditError: '',
        updatedAt: now,
      },
      taskPatch: {
        status: 'completed',
        completedAt: now,
        updatedAt: now,
      },
      idToken,
    });

    await writeAutoCreditAuditLog({
      action: 'TASK_WALLET_AUTO_CREDITED',
      assignmentId,
      taskId,
      actor,
      result: 'success',
      summary: `Automatically credited KES ${creditKes.toLocaleString()} to ${recipients.length} wallet(s) on approval (Ref: ${providerRef}).`,
      metadata: {
        transactionIds: recipients.map((r) => r.txId),
        providerRef,
        amountKes: creditKes,
        recipientUids: recipients.map((r) => r.uid),
        submissionId: resolvedSubmissionId || null,
        mode: 'atomic_rest_commit',
      },
      idToken,
    });

    await notifyAutoCreditRecipients({
      recipients,
      assignmentId,
      taskId,
      taskTitle,
      isClientBid: asg.allocationType === 'client_bid',
      providerRef,
      actor,
      idToken,
    });

    return {
      status: 'credited',
      transactionId: primaryTxId,
      transactionIds: recipients.map((r) => r.txId),
      providerRef,
      amountKes: creditKes,
      recipientUid: recipients[0].uid,
      recipientUids: recipients.map((r) => r.uid),
      creditedAt: now,
    };
  };

  try {
    const adminResult = await attemptViaAdminSdk();
    if (adminResult) return adminResult;
    return await attemptViaAtomicRest(1);
  } catch (err) {
    const friendlyError = formatShortError(err);
    await patchCreditStatusBestEffort({
      assignmentId,
      submissionId: resolvedSubmissionId,
      assignmentPatch: {
        walletCreditStatus: 'credit_failed',
        walletCreditError: friendlyError,
        walletCreditAttemptedAt: now,
        updatedAt: now,
      },
      submissionPatch: {
        walletCreditStatus: 'credit_failed',
        walletCreditError: friendlyError,
        updatedAt: now,
      },
      idToken,
    });

    await writeAutoCreditAuditLog({
      action: 'TASK_AUTO_CREDIT_FAILED',
      assignmentId,
      taskId: taskIdForLog,
      actor,
      result: 'failed',
      summary: `Automatic wallet credit failed after task approval: ${friendlyError}`,
      metadata: {
        error: friendlyError,
        submissionId: resolvedSubmissionId || null,
      },
      idToken,
    });

    return {
      status: 'failed',
      error: friendlyError,
    };
  }
}
