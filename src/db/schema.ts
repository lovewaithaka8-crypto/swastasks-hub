import { relations } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  role: text('role').notNull().default('client'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const financialLedgerEntries = pgTable('financial_ledger_entries', {
  id: serial('id').primaryKey(),
  entryId: text('entry_id').notNull().unique(),
  userId: integer('user_id').references(() => users.id),
  ownerUid: text('owner_uid').notNull(),
  ownerRole: text('owner_role').notNull().default('client'),
  withdrawalId: text('withdrawal_id'),
  transactionId: text('transaction_id'),
  entryType: text('entry_type').notNull(),
  direction: text('direction').notNull(), // 'debit' | 'credit' | 'reserve' | 'release' | 'fee'
  currency: text('currency').notNull().default('KES'),
  grossAmount: numeric('gross_amount', { precision: 16, scale: 2 }).notNull(),
  feeAmount: numeric('fee_amount', { precision: 16, scale: 2 }).notNull().default('0'),
  netAmount: numeric('net_amount', { precision: 16, scale: 2 }).notNull(),
  balanceBefore: numeric('balance_before', { precision: 16, scale: 2 }).notNull(),
  balanceAfter: numeric('balance_after', { precision: 16, scale: 2 }).notNull(),
  reservedBefore: numeric('reserved_before', { precision: 16, scale: 2 }).notNull().default('0'),
  reservedAfter: numeric('reserved_after', { precision: 16, scale: 2 }).notNull().default('0'),
  institutionId: text('institution_id'),
  gatewayId: text('gateway_id'),
  providerReference: text('provider_reference'),
  status: text('status').notNull().default('posted'),
  description: text('description').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const paymentGatewayLogs = pgTable('payment_gateway_logs', {
  id: serial('id').primaryKey(),
  logId: text('log_id').notNull().unique(),
  gatewayId: text('gateway_id').notNull(),
  institutionId: text('institution_id'),
  withdrawalId: text('withdrawal_id'),
  transactionId: text('transaction_id'),
  environment: text('environment').notNull().default('sandbox'),
  operation: text('operation').notNull(), // 'connection_test' | 'verify_destination' | 'initiate_payout' | 'status_check' | 'webhook'
  httpMethod: text('http_method').notNull().default('POST'),
  endpoint: text('endpoint').notNull(),
  httpStatus: integer('http_status'),
  success: boolean('success').notNull().default(false),
  providerReference: text('provider_reference'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  requestSummary: jsonb('request_summary').$type<Record<string, unknown>>().notNull().default({}),
  responseSummary: jsonb('response_summary').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const financialAuditLogs = pgTable('financial_audit_logs', {
  id: serial('id').primaryKey(),
  auditId: text('audit_id').notNull().unique(),
  actorUid: text('actor_uid').notNull(),
  actorEmail: text('actor_email').notNull(),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  previousStatus: text('previous_status'),
  newStatus: text('new_status'),
  reason: text('reason'),
  ipAddress: text('ip_address'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const withdrawalIdempotencyLocks = pgTable('withdrawal_idempotency_locks', {
  id: serial('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  withdrawalId: text('withdrawal_id').notNull(),
  operation: text('operation').notNull(),
  actorUid: text('actor_uid').notNull(),
  status: text('status').notNull().default('locked'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const reconciliationRuns = pgTable('reconciliation_runs', {
  id: serial('id').primaryKey(),
  runId: text('run_id').notNull().unique(),
  initiatedByUid: text('initiated_by_uid').notNull(),
  initiatedByEmail: text('initiated_by_email').notNull(),
  withdrawalId: text('withdrawal_id'),
  gatewayId: text('gateway_id'),
  discrepancyType: text('discrepancy_type').notNull(),
  resolutionStatus: text('resolution_status').notNull(),
  externalReference: text('external_reference'),
  evidenceUrl: text('evidence_url'),
  notes: text('notes').notNull(),
  amountAffected: numeric('amount_affected', { precision: 16, scale: 2 }).notNull().default('0'),
  currency: text('currency').notNull().default('KES'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  ledgerEntries: many(financialLedgerEntries),
}));

export const financialLedgerRelations = relations(financialLedgerEntries, ({ one }) => ({
  user: one(users, {
    fields: [financialLedgerEntries.userId],
    references: [users.id],
  }),
}));
