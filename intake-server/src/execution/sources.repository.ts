import type { EffectsPlan } from './effects/effects-plan.ts'
import type { PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorSources } from './schema.ts'
import type { OriginalSource } from './model.ts'

export function insertOriginalSource(
  client: PoolClient,
  input: { targetId: string; sourceId: string; originalSourceKey: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorSources)
      .values({
        targetId: input.targetId,
        sourceId: input.sourceId,
        originalKey: input.originalSourceKey,
      })
      .onConflictDoNothing(),
  )
}

export function selectOriginalSourceKey(
  client: PoolClient,
  input: { targetId: string; sourceId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ original_key: executorSources.originalKey })
      .from(executorSources)
      .where(
        and(
          eq(executorSources.targetId, input.targetId),
          eq(executorSources.sourceId, input.sourceId),
        ),
      ),
  )
}

export function selectApprovedSource(
  client: PoolClient,
  plan: Pick<EffectsPlan, 'targetId' | 'sourceId' | 'originalSourceKey'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorSources.sourceId })
      .from(executorSources)
      .where(
        and(
          eq(executorSources.targetId, plan.targetId),
          eq(executorSources.sourceId, plan.sourceId),
          eq(executorSources.originalKey, plan.originalSourceKey),
        ),
      ),
  )
}

export function selectSourceOriginalKey(client: PoolClient, source: OriginalSource) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ originalKey: executorSources.originalKey })
      .from(executorSources)
      .where(
        and(
          eq(executorSources.targetId, source.targetId),
          eq(executorSources.sourceId, source.sourceId),
        ),
      ),
  )
}
