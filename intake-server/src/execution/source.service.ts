import type { PoolClient } from 'pg'
import { id, CAPABILITY, EXECUTOR_BUILD } from './plan.ts'
import { snapshot, type StockSnapshot } from './authority.service.ts'
import { selectDeploymentWithTarget } from './deployments.repository.ts'
import { insertSourceGuard, lockSourceGuard, selectSourceGuard } from './guards.repository.ts'
import { claimsReader, type ClaimsReader } from './claims.service.ts'
import { selectSourceRunHistory } from './runs.repository.ts'
import { selectSourceOriginalKey } from './sources.repository.ts'
import { lockTargetRevision } from '#/db/targets.repository.ts'
import type { OriginalSource } from './model.ts'
import { StoredDataDamaged } from '#/errors/stored-data-fault.ts'
export type { OriginalSource } from './model.ts'

/** Target/source locks precede capture locks. Enrollment is deliberately not performed here. */
export async function lockStockSource(client: PoolClient, source: OriginalSource) {
  id(source.targetId)
  id(source.sourceId)
  id(source.originalSourceKey)
  const targetResult = await lockTargetRevision(client, source.targetId)
  const target = targetResult[0]
  if (!target) {
    throw new Error('target_authority_missing')
  }
  const sourceResult = await selectSourceOriginalKey(client, source)
  if (sourceResult[0]?.originalKey !== source.originalSourceKey) {
    throw new StoredDataDamaged('original_source_authority_missing')
  }
  await insertSourceGuard(client, source)
  const guardResult = await lockSourceGuard(client, source)
  return { targetRevision: target.revision.toString(), activeRunId: guardResult[0].activeRun }
}

/** Cumulative history is observed under the retained source guard, never inferred from an idle pointer. */
export async function stockSourceHistory(
  client: PoolClient,
  source: OriginalSource,
  contributionKeys: string[],
  claims: ClaimsReader = claimsReader(client),
) {
  const previousResult = await selectSourceRunHistory(client, source)
  const runs: StockSnapshot[] = []
  for (const previous of previousResult) {
    runs.push(await snapshot(client, previous.id))
  }
  const lots = await claims.lots(source.targetId, contributionKeys)
  const guardResult = await selectSourceGuard(client, source)
  return {
    runs,
    /** Every claim on each of the lots, by contribution key; a lot never approved has none. */
    lots,
    activeRunId: guardResult[0]?.activeRun ?? null,
  }
}

export interface StockDeployment {
  deploymentId: string
  epoch: string
  targetId: string
  contextId: string
  continuity: string
  build: typeof EXECUTOR_BUILD
  capability: typeof CAPABILITY
  targetRevision: string
}

/** Executor-owned capability lookup; a successful lookup grants no apply authority. */
export async function stockDeployment(
  client: PoolClient,
  input: { deploymentId: string; targetId: string; contextId: string; origin: string },
): Promise<StockDeployment | null> {
  const result = await selectDeploymentWithTarget(client, input)
  const row = result[0]
  if (
    !row ||
    row.origin !== input.origin ||
    row.current_context_id !== input.contextId ||
    row.profile !== 'owned-disposable' ||
    row.build !== EXECUTOR_BUILD ||
    row.capability !== CAPABILITY
  ) {
    return null
  }
  return {
    deploymentId: row.id,
    epoch: row.epoch,
    targetId: row.target_id,
    contextId: row.context_id,
    continuity: row.continuity,
    build: EXECUTOR_BUILD,
    capability: CAPABILITY,
    targetRevision: row.revision.toString(),
  }
}
