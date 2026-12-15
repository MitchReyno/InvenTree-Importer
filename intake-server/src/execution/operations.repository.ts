import { and, eq, inArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'

import type { ExecutablePlan } from './media-plan.ts'
import type { OriginalSource, Reservation } from './model.ts'
import type { StockOperation } from './plan.ts'
import { executorOperations } from './schema.ts'

export const operationColumns = {
  operation_key: executorOperations.operationKey,
  contribution_key: executorOperations.contributionKey,
  original_key: executorOperations.originalKey,
  target_id: executorOperations.targetId,
  request_bytes: executorOperations.requestBytes,
  request_digest: executorOperations.requestDigest,
}

export function selectApprovedContributions(
  client: PoolClient,
  plan: Pick<ExecutablePlan, 'targetId' | 'operations'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ contribution_key: executorOperations.contributionKey })
      .from(executorOperations)
      .where(
        and(
          eq(executorOperations.targetId, plan.targetId),
          inArray(
            executorOperations.contributionKey,
            plan.operations.map((value) => value.contributionKey),
          ),
        ),
      ),
  )
}

export function insertOperation(
  client: PoolClient,
  input: Pick<Reservation, 'runId'>,
  operation: Pick<StockOperation, 'operationKey' | 'contributionKey'>,
  plan: Pick<ExecutablePlan, 'targetId' | 'originalSourceKey'>,
  bytes: Buffer,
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

export function selectSourceContributions(
  client: PoolClient,
  source: OriginalSource,
  contributionKeys: string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        contribution_key: executorOperations.contributionKey,
        run_id: executorOperations.runId,
      })
      .from(executorOperations)
      .where(
        and(
          eq(executorOperations.targetId, source.targetId),
          inArray(executorOperations.contributionKey, contributionKeys),
        ),
      ),
  )
}
