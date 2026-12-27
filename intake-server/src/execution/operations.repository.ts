import type { Pool, PoolClient } from 'pg'
import { eq } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorOperations } from './schema.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { Reservation } from './model.ts'
import type { StockOperation } from './plan.ts'

export const operationColumns = {
  operation_key: executorOperations.operationKey,
  contribution_key: executorOperations.contributionKey,
  original_key: executorOperations.originalKey,
  target_id: executorOperations.targetId,
  request_bytes: executorOperations.requestBytes,
  request_digest: executorOperations.requestDigest,
}

export function insertOperation(
  client: PoolClient,
  input: Pick<Reservation, 'runId'>,
  operation: Pick<StockOperation, 'operationKey' | 'contributionKey'>,
  plan: Pick<ExecutablePlan, 'targetId' | 'originalSourceKey'>,
  bytes: Buffer,
  replacesRunId: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorOperations)
      .values({
        runId: input.runId,
        operationKey: operation.operationKey,
        targetId: plan.targetId,
        originalKey: plan.originalSourceKey,
        contributionKey: operation.contributionKey,
        requestBytes: bytes,
        requestDigest: sha256(bytes),
        replacesRunId,
      }),
  )
}

export function selectRunOperations(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(operationColumns)
      .from(executorOperations)
      .where(eq(executorOperations.runId, runId)),
  )
}
