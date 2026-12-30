import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  executorRuns,
  supportedEffects,
  supportedIntents,
  supportedRecoveries,
  supportedResults,
} from '#/execution/schema.ts'
import type { SupportedJournalContext, SupportedRecovery, SupportedRequestKind } from './model.ts'
import type { JournalResponse } from '#/execution/journal-response.ts'

/** The source whose runs share a guard, so only one writes at a time. */
interface SourceKey {
  targetId: string
  originalKey: string
}

type JournalScope = Pick<SupportedJournalContext, 'runId'>

export function selectPreviousSupportedIntents(
  client: PoolClient,
  context: JournalScope,
  operationKey: string,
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
          eq(supportedIntents.operationKey, operationKey),
          eq(supportedIntents.kind, kind),
        ),
      ),
  )
}

export function insertSupportedIntent(
  client: PoolClient,
  intentId: string,
  context: JournalScope,
  operationKey: string,
  recovery: SupportedRecovery | undefined,
  kind: SupportedRequestKind,
  attempt: number,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(supportedIntents)
      .values({
        id: intentId,
        runId: context.runId,
        operationKey,
        recoveryId: recovery?.id ?? null,
        kind,
        attempt,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function selectSupportedCreates(client: PoolClient, runId: string, operationKey: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ certainty: supportedEffects.certainty })
      .from(supportedIntents)
      .leftJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          eq(supportedIntents.operationKey, operationKey),
          eq(supportedIntents.kind, 'create'),
        ),
      ),
  )
}

export function insertSupportedResult(
  client: PoolClient,
  intentId: string,
  outcome: 'response' | 'transport_loss' | 'proven_not_sent',
  status: number | null,
  response: JournalResponse,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(supportedResults).values({
      intentId,
      outcome,
      status,
      ...response,
    }),
  )
}

export function insertSupportedEffect(
  client: PoolClient,
  intentId: string,
  context: JournalScope,
  operationKey: string,
  certainty: 'none' | 'confirmed' | 'unknown',
  evidence: { pks: string[] },
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db.insert(supportedEffects).values({
      intentId,
      runId: context.runId,
      operationKey,
      certainty,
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
        requestBytes: supportedIntents.requestBytes,
        requestDigest: supportedIntents.requestDigest,
        createdAt: supportedIntents.createdAt,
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

/**
 * The run's reads and checks InvenTree answered 404, with the request each one kept. A check of an
 * ID the operator named is left out: InvenTree says the same of one it hasn't used yet.
 */
export function selectMissingReplies(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        requestBytes: supportedIntents.requestBytes,
        requestDigest: supportedIntents.requestDigest,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
      })
      .from(supportedIntents)
      .innerJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .leftJoin(supportedRecoveries, eq(supportedRecoveries.id, supportedIntents.recoveryId))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          inArray(supportedIntents.kind, ['read', 'verify']),
          eq(supportedResults.status, 404),
          or(isNull(supportedRecoveries.kind), ne(supportedRecoveries.kind, 'name_record')),
        ),
      ),
  )
}

/** The same replies from every run of a source, oldest first. */
export function selectSourceMissingReplies(client: Pool | PoolClient, source: SourceKey) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        requestBytes: supportedIntents.requestBytes,
        requestDigest: supportedIntents.requestDigest,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
        sequence: supportedIntents.sequence,
      })
      .from(supportedIntents)
      .innerJoin(executorRuns, eq(executorRuns.id, supportedIntents.runId))
      .innerJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .leftJoin(supportedRecoveries, eq(supportedRecoveries.id, supportedIntents.recoveryId))
      .where(
        and(
          eq(executorRuns.targetId, source.targetId),
          eq(executorRuns.originalKey, source.originalKey),
          inArray(supportedIntents.kind, ['read', 'verify']),
          eq(supportedResults.status, 404),
          or(isNull(supportedRecoveries.kind), ne(supportedRecoveries.kind, 'name_record')),
        ),
      )
      .orderBy(asc(supportedIntents.sequence)),
  )
}

/** The reads and checks of these PKs that any run of a source had answered 200, oldest first. */
export async function selectSourceReads(
  client: Pool | PoolClient,
  source: SourceKey,
  pks: readonly string[],
) {
  const { rows } = await client.query<{
    requestBytes: Buffer
    requestDigest: Buffer
    status: number
    responseBytes: Buffer | null
    responseDigest: Buffer | null
    sequence: string
  }>(
    `SELECT i.request_bytes AS "requestBytes", i.request_digest AS "requestDigest", r.status,
            r.response_bytes AS "responseBytes", r.response_digest AS "responseDigest", i.sequence
       FROM executor_supported_intent i
       JOIN executor_run e ON e.id=i.run_id
       JOIN executor_supported_result r ON r.intent_id=i.id
      WHERE e.target_id=$1 AND e.original_key=$2
        AND i.kind IN ('read','verify') AND r.status=200
        AND convert_from(i.request_bytes,'UTF8')::jsonb->>'pk'=ANY($3::text[])
      ORDER BY i.sequence`,
    [source.targetId, source.originalKey, [...pks]],
  )
  return rows.map((row) => ({ ...row, sequence: Number(row.sequence) }))
}

export function selectRunIntents(client: Pool | PoolClient, runId: string) {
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

/** The operation's latest write with a result. */
export function selectLatestSend(pool: Pool, runId: string, operationKey: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .innerJoin(supportedEffects, eq(supportedEffects.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          eq(supportedIntents.operationKey, operationKey),
          eq(supportedIntents.kind, 'create'),
        ),
      )
      .orderBy(desc(supportedIntents.sequence))
      .limit(1),
  )
}

/** The operation's writes with no result, as a crash leaves them: each may have been sent. */
export function selectOpenWrites(pool: Pool, runId: string, operationKey: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ id: supportedIntents.id })
      .from(supportedIntents)
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          eq(supportedIntents.operationKey, operationKey),
          eq(supportedIntents.kind, 'create'),
          isNull(supportedResults.intentId),
        ),
      ),
  )
}

export function selectSentCreateIntent(
  pool: Pool,
  current: { createIntentId: string | null },
  runId: string,
) {
  return pool.query<{ request_bytes: Buffer; request_digest: Buffer; created_at: Date }>(
    `SELECT request_bytes,request_digest,created_at FROM executor_supported_intent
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

/** When each of these requests was about to be sent. */
export function selectIntentTimes(client: Pool | PoolClient, ids: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: supportedIntents.id, sentAt: supportedIntents.createdAt })
      .from(supportedIntents)
      .where(inArray(supportedIntents.id, ids)),
  )
}
