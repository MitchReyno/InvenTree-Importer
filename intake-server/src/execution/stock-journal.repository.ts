import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, sql } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  executorEffects,
  executorIntents,
  executorResults,
  executorVerifications,
} from './schema.ts'

export function selectStockAttempts(
  client: PoolClient,
  runId: string,
  operation: { operationKey: string },
  kind: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        recovery_id: executorIntents.recoveryId,
        certainty: executorEffects.certainty,
        outcome: executorResults.outcome,
      })
      .from(executorIntents)
      .leftJoin(executorEffects, eq(executorEffects.intentId, executorIntents.id))
      .leftJoin(executorResults, eq(executorResults.intentId, executorIntents.id))
      .where(
        and(
          eq(executorIntents.runId, runId),
          eq(executorIntents.operationKey, operation.operationKey),
          eq(executorIntents.kind, kind),
        ),
      )
      .orderBy(asc(executorIntents.attempt)),
  )
}

export function insertStockIntent(
  client: PoolClient,
  intentId: string,
  runId: string,
  operation: { operationKey: string },
  attempt: number,
  recoveryId: string | null,
  kind: string,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorIntents)
      .values({
        id: intentId,
        runId,
        operationKey: operation.operationKey,
        attempt,
        recoveryId,
        kind,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function insertStockResult(
  client: PoolClient,
  intentId: string,
  outcome: string,
  status: number | null,
  bytes: Buffer | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorResults)
      .values({ intentId, outcome, status, responseBytes: bytes }),
  )
}

export function insertStockEffect(
  client: PoolClient,
  intentId: string,
  runId: string,
  operation: { operationKey: string },
  certainty: string,
  remotePk: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorEffects)
      .values({ intentId, runId, operationKey: operation.operationKey, certainty, remotePk }),
  )
}

export function selectStockCreates(client: PoolClient, runId: string, operationKey: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ outcome: executorResults.outcome, certainty: executorEffects.certainty })
      .from(executorIntents)
      .leftJoin(executorResults, eq(executorResults.intentId, executorIntents.id))
      .leftJoin(executorEffects, eq(executorEffects.intentId, executorIntents.id))
      .where(
        and(
          eq(executorIntents.runId, runId),
          eq(executorIntents.operationKey, operationKey),
          eq(executorIntents.kind, 'create_stock'),
        ),
      ),
  )
}

export function selectStockCreateEffects(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        operation_key: executorIntents.operationKey,
        certainty: executorEffects.certainty,
        remote_pk: executorEffects.remotePk,
      })
      .from(executorIntents)
      .leftJoin(executorEffects, eq(executorEffects.intentId, executorIntents.id))
      .where(and(eq(executorIntents.runId, runId), eq(executorIntents.kind, 'create_stock'))),
  )
}

export function selectFirstStockIntent(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorIntents.id })
      .from(executorIntents)
      .where(eq(executorIntents.runId, runId))
      .limit(1),
  )
}

export function selectKnownStockAttempts(
  client: PoolClient,
  input: { runId: string; operationKey: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        intent_id: executorIntents.id,
        attempt: executorIntents.attempt,
        certainty: executorEffects.certainty,
        remote_pk: executorEffects.remotePk,
        outcome: executorResults.outcome,
        status: executorResults.status,
        response_bytes: executorResults.responseBytes,
      })
      .from(executorIntents)
      .leftJoin(executorEffects, eq(executorEffects.intentId, executorIntents.id))
      .leftJoin(executorResults, eq(executorResults.intentId, executorIntents.id))
      .where(
        and(
          eq(executorIntents.runId, input.runId),
          eq(executorIntents.operationKey, input.operationKey),
          eq(executorIntents.kind, 'create_stock'),
        ),
      ),
  )
}

export function selectStockReadAttempts(
  client: PoolClient,
  input: { runId: string; operationKey: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<number>`count(*)::int` })
      .from(executorIntents)
      .where(
        and(
          eq(executorIntents.runId, input.runId),
          eq(executorIntents.operationKey, input.operationKey),
          eq(executorIntents.kind, 'get_stock'),
        ),
      ),
  )
}

export function insertStockReadIntent(
  client: PoolClient,
  intentId: string,
  input: { runId: string; operationKey: string },
  attempt: number,
  kind: 'get_stock',
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorIntents)
      .values({
        id: intentId,
        runId: input.runId,
        operationKey: input.operationKey,
        attempt,
        kind,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
      }),
  )
}

export function insertStockReadResult(
  client: PoolClient,
  intentId: string,
  outcome: 'transport_loss' | 'response',
  status: number | null,
  bytes: Buffer | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorResults).values({
      intentId,
      outcome,
      status,
      responseBytes: bytes,
    }),
  )
}

export function insertStockVerification(
  client: PoolClient,
  intentId: string,
  retained: { effect: { intent_id: string } },
  input: { runId: string; operationKey: string },
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorVerifications).values({
      intentId,
      effectIntentId: retained.effect.intent_id,
      runId: input.runId,
      operationKey: input.operationKey,
      outcome,
    }),
  )
}

/** Every create of the deployment's runs that was sent, or with `inFlight` may still be in flight. */
export function selectSentCreates(
  client: Pick<PoolClient, 'query'>,
  deploymentId: string,
  options: { inFlight: boolean },
) {
  // proven_not_sent never reached the send; a null outcome is a create with no result yet.
  const sentFilter = options.inFlight
    ? "x.outcome IS DISTINCT FROM 'proven_not_sent'"
    : "x.outcome IN ('response','transport_loss')"
  return client.query<{ id: string; request_digest: Buffer; plan_digest: Buffer }>(
    `SELECT i.id,i.request_digest,a.plan_digest FROM executor_intent i
       LEFT JOIN executor_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create_stock' AND ${sentFilter}
     UNION ALL
     SELECT i.id,i.request_digest,a.plan_digest FROM executor_attachment_intent i
       LEFT JOIN executor_attachment_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create_attachment' AND ${sentFilter}
     UNION ALL
     SELECT i.id,i.request_digest,a.plan_digest FROM executor_supported_intent i
       LEFT JOIN executor_supported_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='create' AND ${sentFilter}
     UNION ALL
     SELECT i.id,i.request_digest,a.plan_digest FROM executor_record_file_intent i
       LEFT JOIN executor_record_file_result x ON x.intent_id=i.id
       JOIN executor_run r ON r.id=i.run_id JOIN executor_approval a ON a.id=r.approval_id
     WHERE a.deployment_id=$1 AND i.kind='upload' AND ${sentFilter}`,
    [deploymentId],
  )
}

/** Which create journals this database has: the media and supported tables may be absent. */
export function selectWitnessFamilies(pool: Pick<Pool, 'query'>) {
  return pool.query(
    "SELECT to_regclass('public.executor_attachment_intent') AS media,to_regclass('public.executor_supported_intent') AS supported",
  )
}

/** The create intents these witnesses name, read across every create journal `families` reports. */
export function selectWitnessedCreates(
  pool: Pick<Pool, 'query'>,
  families: { rows: { supported: unknown; media: unknown }[] },
  intentIds: readonly string[],
) {
  const stockWitness = `
      SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=ANY($1::uuid[]) AND i.kind='create_stock'`
  const mediaWitness = `${stockWitness}
      UNION ALL
      SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_attachment_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=ANY($1::uuid[]) AND i.kind='create_attachment'`
  const effectsWitness = `${mediaWitness}
      UNION ALL
      SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_supported_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=ANY($1::uuid[]) AND i.kind='create'
      UNION ALL
      SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_record_file_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=ANY($1::uuid[]) AND i.kind='upload'`
  const query = families.rows[0].supported
    ? effectsWitness
    : families.rows[0].media
      ? mediaWitness
      : stockWitness
  return pool.query<{
    id: string
    request_digest: Buffer
    deployment_id: string
    plan_digest: Buffer
  }>(query, [intentIds])
}
