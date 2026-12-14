import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  supportedEffects,
  supportedIntents,
  supportedRecoveries,
  supportedResults,
} from '#/execution/schema.ts'
import type {
  SupportedJournalContext,
  SupportedRecovery,
  SupportedRequestKind,
} from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import { type EffectStep, effectStepKey } from './effects-step.ts'

type JournalScope = Pick<SupportedJournalContext, 'runId'>
type PoolScope = Pick<SupportedJournalContext, 'pool' | 'runId'>

export function selectPreviousSupportedIntents(
  client: PoolClient,
  context: JournalScope,
  step: EffectStep,
  kind: SupportedRequestKind,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        recoveryId: supportedIntents.recoveryId,
        requestBytes: supportedIntents.requestBytes,
      })
      .from(supportedIntents)
      .where(
        and(
          eq(supportedIntents.runId, context.runId),
          eq(supportedIntents.operationKey, effectStepKey(step)),
          eq(supportedIntents.kind, kind),
        ),
      ),
  )
}

export function insertSupportedIntent(
  client: PoolClient,
  intentId: string,
  context: JournalScope,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
  kind: SupportedRequestKind,
  previous: readonly unknown[],
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(supportedIntents)
      .values({
        id: intentId,
        runId: context.runId,
        operationKey: effectStepKey(step),
        recoveryId: recovery?.id ?? null,
        kind,
        attempt: previous.length + 1,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function selectSupportedCreates(client: PoolClient, runId: string, step: EffectStep) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ certainty: supportedEffects.certainty })
      .from(supportedIntents)
      .leftJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          eq(supportedIntents.operationKey, effectStepKey(step)),
          eq(supportedIntents.kind, 'create'),
        ),
      ),
  )
}

export function insertSupportedResult(
  client: PoolClient,
  intentId: string,
  outcome: 'response' | 'transport_loss' | 'proven_not_sent',
  received: { status: number; bytes: Buffer } | null,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(supportedResults).values({
      intentId,
      outcome,
      status: received?.status ?? null,
      responseBytes: received && received.bytes.length <= 65536 ? received.bytes : null,
      responseDigest: received ? sha256(received.bytes) : null,
      responseSize: received ? BigInt(received.bytes.length) : null,
    }),
  )
}

export function insertSupportedEffect(
  client: PoolClient,
  intentId: string,
  context: JournalScope,
  step: EffectStep,
  outcome: 'response' | 'transport_loss' | 'proven_not_sent',
  evidence: { pks: string[]; confirmed: boolean },
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(supportedEffects).values({
      intentId,
      runId: context.runId,
      operationKey: effectStepKey(step),
      certainty:
        outcome === 'proven_not_sent' ? 'none' : evidence.confirmed ? 'confirmed' : 'unknown',
      remotePks: evidence.pks,
    }),
  )
}

export function selectSupportedCreateAttempts(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        id: supportedIntents.id,
        operationKey: supportedIntents.operationKey,
        certainty: supportedEffects.certainty,
        remotePks: supportedEffects.remotePks,
        outcome: supportedResults.outcome,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
      })
      .from(supportedIntents)
      .leftJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(and(eq(supportedIntents.runId, runId), eq(supportedIntents.kind, 'create')))
      .orderBy(asc(supportedIntents.createdAt), asc(supportedIntents.id)),
  )
}

export function selectScanReplies(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        operationKey: supportedIntents.operationKey,
        requestBytes: supportedIntents.requestBytes,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        outcome: supportedResults.outcome,
      })
      .from(supportedIntents)
      .innerJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(and(eq(supportedIntents.runId, runId), eq(supportedIntents.kind, 'read')))
      .orderBy(asc(supportedIntents.sequence)),
  )
}

export function selectLinkIntents(client: Pool | PoolClient, runId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        id: supportedIntents.id,
        operationKey: supportedIntents.operationKey,
        kind: supportedIntents.kind,
        sequence: supportedIntents.sequence,
        requestBytes: supportedIntents.requestBytes,
        recoveryKind: supportedRecoveries.kind,
        certainty: supportedEffects.certainty,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
      })
      .from(supportedIntents)
      .leftJoin(supportedRecoveries, eq(supportedRecoveries.id, supportedIntents.recoveryId))
      .leftJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(eq(supportedIntents.runId, runId))
      .orderBy(asc(supportedIntents.sequence)),
  )
}

export function selectLatestLinkSend(
  context: PoolScope,
  step: Pick<EffectOperation, 'operationKey'>,
) {
  return executeDatabaseQuery(
    queryDatabase(context.pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .innerJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, context.runId),
          eq(supportedIntents.operationKey, step.operationKey),
          eq(supportedIntents.kind, 'create'),
        ),
      )
      .orderBy(desc(supportedIntents.sequence))
      .limit(1),
  )
}

export function selectOpenLinkSends(
  context: PoolScope,
  step: Pick<EffectOperation, 'operationKey'>,
) {
  return executeDatabaseQuery(
    queryDatabase(context.pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, context.runId),
          eq(supportedIntents.operationKey, step.operationKey),
          eq(supportedIntents.kind, 'create'),
          isNull(supportedResults.intentId),
        ),
      ),
  )
}

export function selectSentCreateIntent(
  pool: Pool,
  current: Pick<SupportedState, 'createIntentId'>,
  runId: string,
) {
  return pool.query<{ request_bytes: Buffer; request_digest: Buffer }>(
    `SELECT request_bytes,request_digest FROM executor_supported_intent
       WHERE id=$1 AND run_id=$2 AND kind='create'`,
    [current.createIntentId, runId],
  )
}

export function selectFirstSupportedIntent(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .where(eq(supportedIntents.runId, runId))
      .limit(1),
  )
}
