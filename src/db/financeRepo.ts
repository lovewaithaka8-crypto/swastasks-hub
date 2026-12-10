import { desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  financialAuditLogs,
  financialLedgerEntries,
  paymentGatewayLogs,
  reconciliationRuns,
  users,
  withdrawalIdempotencyLocks,
} from './schema.ts';

function isSqlConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME']
  );
}

export async function getOrCreateSqlUser(uid: string, email: string, role = 'client') {
  if (!isSqlConfigured()) return null;
  try {
    const result = await db
      .insert(users)
      .values({ uid, email, role })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, role, updatedAt: new Date() },
      })
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('SQL user upsert failed:', error);
    return null;
  }
}

export async function recordSqlLedgerEntry(params: {
  entryId: string;
  ownerUid: string;
  ownerEmail?: string;
  ownerRole?: string;
  withdrawalId?: string;
  transactionId?: string;
  entryType: string;
  direction: string;
  currency: string;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  balanceBefore: number;
  balanceAfter: number;
  reservedBefore?: number;
  reservedAfter?: number;
  institutionId?: string;
  gatewayId?: string;
  providerReference?: string;
  status?: string;
  description: string;
  metadata?: Record<string, unknown>;
}) {
  if (!isSqlConfigured()) return null;
  try {
    const sqlUser = await getOrCreateSqlUser(
      params.ownerUid,
      params.ownerEmail || '',
      params.ownerRole || 'client'
    );
    const result = await db
      .insert(financialLedgerEntries)
      .values({
        entryId: params.entryId,
        userId: sqlUser?.id ?? null,
        ownerUid: params.ownerUid,
        ownerRole: params.ownerRole || 'client',
        withdrawalId: params.withdrawalId ?? null,
        transactionId: params.transactionId ?? null,
        entryType: params.entryType,
        direction: params.direction,
        currency: params.currency,
        grossAmount: String(params.grossAmount),
        feeAmount: String(params.feeAmount),
        netAmount: String(params.netAmount),
        balanceBefore: String(params.balanceBefore),
        balanceAfter: String(params.balanceAfter),
        reservedBefore: String(params.reservedBefore ?? 0),
        reservedAfter: String(params.reservedAfter ?? 0),
        institutionId: params.institutionId ?? null,
        gatewayId: params.gatewayId ?? null,
        providerReference: params.providerReference ?? null,
        status: params.status || 'posted',
        description: params.description,
        metadata: params.metadata || {},
      })
      .onConflictDoNothing()
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('SQL ledger entry persistence failed:', error);
    return null;
  }
}

export async function recordSqlGatewayLog(params: {
  logId: string;
  gatewayId: string;
  institutionId?: string;
  withdrawalId?: string;
  transactionId?: string;
  environment: string;
  operation: string;
  httpMethod: string;
  endpoint: string;
  httpStatus?: number;
  success: boolean;
  providerReference?: string;
  errorCode?: string;
  errorMessage?: string;
  requestSummary?: Record<string, unknown>;
  responseSummary?: Record<string, unknown>;
}) {
  if (!isSqlConfigured()) return null;
  try {
    const result = await db
      .insert(paymentGatewayLogs)
      .values({
        logId: params.logId,
        gatewayId: params.gatewayId,
        institutionId: params.institutionId ?? null,
        withdrawalId: params.withdrawalId ?? null,
        transactionId: params.transactionId ?? null,
        environment: params.environment,
        operation: params.operation,
        httpMethod: params.httpMethod,
        endpoint: params.endpoint,
        httpStatus: params.httpStatus ?? null,
        success: params.success,
        providerReference: params.providerReference ?? null,
        errorCode: params.errorCode ?? null,
        errorMessage: params.errorMessage ?? null,
        requestSummary: params.requestSummary || {},
        responseSummary: params.responseSummary || {},
      })
      .onConflictDoNothing()
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('SQL gateway log persistence failed:', error);
    return null;
  }
}

export async function recordSqlFinancialAudit(params: {
  auditId: string;
  actorUid: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
  ipAddress?: string;
  metadata?: Record<string, unknown>;
}) {
  if (!isSqlConfigured()) return null;
  try {
    const result = await db
      .insert(financialAuditLogs)
      .values({
        auditId: params.auditId,
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
        actorRole: params.actorRole,
        action: params.action,
        targetType: params.targetType,
        targetId: params.targetId,
        previousStatus: params.previousStatus ?? null,
        newStatus: params.newStatus ?? null,
        reason: params.reason ?? null,
        ipAddress: params.ipAddress ?? null,
        metadata: params.metadata || {},
      })
      .onConflictDoNothing()
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('SQL financial audit persistence failed:', error);
    return null;
  }
}

export async function acquireSqlIdempotencyLock(params: {
  idempotencyKey: string;
  withdrawalId: string;
  operation: string;
  actorUid: string;
}): Promise<{ acquired: boolean; backendAvailable: boolean }> {
  if (!isSqlConfigured()) {
    return { acquired: true, backendAvailable: false };
  }
  try {
    const inserted = await db
      .insert(withdrawalIdempotencyLocks)
      .values({
        idempotencyKey: params.idempotencyKey,
        withdrawalId: params.withdrawalId,
        operation: params.operation,
        actorUid: params.actorUid,
        status: 'locked',
      })
      .onConflictDoNothing()
      .returning();
    return { acquired: inserted.length > 0, backendAvailable: true };
  } catch (error) {
    console.error('SQL idempotency lock error:', error);
    return { acquired: true, backendAvailable: false };
  }
}

export async function updateSqlIdempotencyLockStatus(idempotencyKey: string, status: string) {
  if (!isSqlConfigured()) return;
  try {
    await db
      .update(withdrawalIdempotencyLocks)
      .set({ status, updatedAt: new Date() })
      .where(eq(withdrawalIdempotencyLocks.idempotencyKey, idempotencyKey));
  } catch (error) {
    console.error('SQL idempotency lock update failed:', error);
  }
}

export async function recordSqlReconciliationRun(params: {
  runId: string;
  initiatedByUid: string;
  initiatedByEmail: string;
  withdrawalId?: string;
  gatewayId?: string;
  discrepancyType: string;
  resolutionStatus: string;
  externalReference?: string;
  evidenceUrl?: string;
  notes: string;
  amountAffected: number;
  currency: string;
}) {
  if (!isSqlConfigured()) return null;
  try {
    const result = await db
      .insert(reconciliationRuns)
      .values({
        runId: params.runId,
        initiatedByUid: params.initiatedByUid,
        initiatedByEmail: params.initiatedByEmail,
        withdrawalId: params.withdrawalId ?? null,
        gatewayId: params.gatewayId ?? null,
        discrepancyType: params.discrepancyType,
        resolutionStatus: params.resolutionStatus,
        externalReference: params.externalReference ?? null,
        evidenceUrl: params.evidenceUrl ?? null,
        notes: params.notes,
        amountAffected: String(params.amountAffected),
        currency: params.currency,
      })
      .onConflictDoNothing()
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('SQL reconciliation run persistence failed:', error);
    return null;
  }
}

export async function listRecentSqlGatewayLogs(limit = 100) {
  if (!isSqlConfigured()) return [];
  try {
    return await db
      .select()
      .from(paymentGatewayLogs)
      .orderBy(desc(paymentGatewayLogs.createdAt))
      .limit(limit);
  } catch (error) {
    console.error('Failed to list SQL gateway logs:', error);
    return [];
  }
}

export async function listRecentSqlAuditLogs(limit = 100) {
  if (!isSqlConfigured()) return [];
  try {
    return await db
      .select()
      .from(financialAuditLogs)
      .orderBy(desc(financialAuditLogs.createdAt))
      .limit(limit);
  } catch (error) {
    console.error('Failed to list SQL audit logs:', error);
    return [];
  }
}
