import type { PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { targets } from '#/db/schema.ts'
import { executorSources } from './schema.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { RunAuthority } from './authority.service.ts'
import type { OriginalSource } from './source.service.ts'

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
  plan: Pick<ExecutablePlan, 'targetId' | 'sourceId' | 'originalSourceKey'>,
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

export function lockPlanTarget(client: PoolClient, plan: Pick<ExecutablePlan, 'targetId'>) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id })
      .from(targets)
      .where(eq(targets.id, plan.targetId))
      .for('update'),
  )
}

export function lockRunTarget(
  client: PoolClient,
  authority: { plan: Pick<RunAuthority['plan'], 'targetId'> },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id })
      .from(targets)
      .where(eq(targets.id, authority.plan.targetId))
      .for('update'),
  )
}

export function lockSourceTarget(client: PoolClient, source: Pick<OriginalSource, 'targetId'>) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: targets.revision })
      .from(targets)
      .where(eq(targets.id, source.targetId))
      .for('update'),
  )
}

export function lockTargetContext(client: PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id, currentContextId: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, targetId))
      .for('update'),
  )
}
