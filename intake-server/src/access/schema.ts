import { customType, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { CheckResult } from './access-rule.ts'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

export const operatorIdentities = pgTable('operator_identity', {
  id: uuid().primaryKey(),
  operatorId: uuid('operator_id').notNull(),
  issuer: text().notNull(),
  clientId: text('client_id').notNull(),
  subject: text().notNull(),
  targetId: uuid('target_id').notNull(),
  targetContextId: uuid('target_context_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
})

export const accessLogins = pgTable(
  'access_login',
  {
    stateHash: bytea('state_hash').primaryKey(),
    browserHash: bytea('browser_hash').notNull(),
    nonce: text().notNull(),
    verifier: text().notNull(),
    publicOrigin: text('public_origin').notNull(),
    returnPath: text('return_path').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('access_login_created').on(table.createdAt)],
)

export const accessSessions = pgTable('access_session', {
  idHash: bytea('id_hash').primaryKey(),
  identityId: uuid('identity_id').notNull(),
  keyId: bytea('key_id').notNull(),
  sealedTokens: bytea('sealed_tokens').notNull(),
  tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }).notNull(),
  refreshStartedAt: timestamp('refresh_started_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
  checkResult: text('check_result').$type<CheckResult>(),
  checkMissing: text('check_missing').array(),
  checkNeeded: text('check_needed'),
  checkStartedAt: timestamp('check_started_at', { withTimezone: true }),
  checkCompletedAt: timestamp('check_completed_at', { withTimezone: true }),
})

export type IdentityRow = typeof operatorIdentities.$inferSelect
export type LoginRow = typeof accessLogins.$inferSelect
export type SessionRow = typeof accessSessions.$inferSelect
