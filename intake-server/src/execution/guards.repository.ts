import type { Pool, PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorGuards } from './schema.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { OriginalSource, Reservation, RunAuthority } from './model.ts'
import type { EffectsPlan } from './effects/effects-plan.ts'
import type { SupportedJournalContext } from './effects/model.ts'

type GuardKey = Pick<ExecutablePlan, 'targetId' | 'originalSourceKey'>

export function insertPlanGuard(client: PoolClient, plan: GuardKey) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorGuards)
      .values({ targetId: plan.targetId, originalKey: plan.originalSourceKey })
      .onConflictDoNothing(),
  )
}

export function lockPlanGuard(client: PoolClient, plan: GuardKey) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ active_run: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, plan.targetId),
          eq(executorGuards.originalKey, plan.originalSourceKey),
        ),
      )
      .for('update'),
  )
}

export function reserveGuard(
  client: PoolClient,
  input: Pick<Reservation, 'runId'>,
  plan: GuardKey,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(executorGuards)
      .set({ activeRun: input.runId })
      .where(
        and(
          eq(executorGuards.targetId, plan.targetId),
          eq(executorGuards.originalKey, plan.originalSourceKey),
        ),
      ),
  )
}

export function lockRunGuard(client: PoolClient, authority: { plan: GuardKey }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ active_run: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, authority.plan.targetId),
          eq(executorGuards.originalKey, authority.plan.originalSourceKey),
        ),
      )
      .for('update'),
  )
}

export function claimGuardForRun(client: PoolClient, runId: string, authority: { plan: GuardKey }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(executorGuards)
      .set({ activeRun: runId })
      .where(
        and(
          eq(executorGuards.targetId, authority.plan.targetId),
          eq(executorGuards.originalKey, authority.plan.originalSourceKey),
        ),
      ),
  )
}

export function insertSourceGuard(client: PoolClient, source: OriginalSource) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorGuards)
      .values({ targetId: source.targetId, originalKey: source.originalSourceKey })
      .onConflictDoNothing(),
  )
}

export function lockSourceGuard(client: PoolClient, source: OriginalSource) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ activeRun: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, source.targetId),
          eq(executorGuards.originalKey, source.originalSourceKey),
        ),
      )
      .for('update'),
  )
}

export function selectSourceGuard(client: PoolClient, source: OriginalSource) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ activeRun: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, source.targetId),
          eq(executorGuards.originalKey, source.originalSourceKey),
        ),
      ),
  )
}

/** The run that holds a source, by the source key a claim keeps. */
export function selectSourceGuardOwner(
  client: Pool | PoolClient,
  source: { targetId: string; originalKey: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ activeRun: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, source.targetId),
          eq(executorGuards.originalKey, source.originalKey),
        ),
      ),
  )
}

export function selectRunGuard(client: PoolClient, authority: { plan: GuardKey }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ activeRun: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, authority.plan.targetId),
          eq(executorGuards.originalKey, authority.plan.originalSourceKey),
        ),
      ),
  )
}

export function releaseRunGuard(
  client: PoolClient,
  authority: Pick<RunAuthority, 'runId'> & { plan: GuardKey },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(executorGuards)
      .set({ activeRun: null })
      .where(
        and(
          eq(executorGuards.targetId, authority.plan.targetId),
          eq(executorGuards.originalKey, authority.plan.originalSourceKey),
          eq(executorGuards.activeRun, authority.runId),
        ),
      ),
  )
}

export function selectRunGuardOwner(client: PoolClient, authority: { plan: GuardKey }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ active_run: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, authority.plan.targetId),
          eq(executorGuards.originalKey, authority.plan.originalSourceKey),
        ),
      ),
  )
}

export function selectContextGuardOwner(
  client: PoolClient,
  context: { plan: Pick<SupportedJournalContext['plan'], 'targetId' | 'originalSourceKey'> },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ active_run: executorGuards.activeRun })
      .from(executorGuards)
      .where(
        and(
          eq(executorGuards.targetId, context.plan.targetId),
          eq(executorGuards.originalKey, context.plan.originalSourceKey),
        ),
      ),
  )
}

export function releaseEffectsGuard(
  client: PoolClient,
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  runId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(executorGuards)
      .set({ activeRun: null })
      .where(
        and(
          eq(executorGuards.targetId, plan.targetId),
          eq(executorGuards.originalKey, plan.originalSourceKey),
          eq(executorGuards.activeRun, runId),
        ),
      ),
  )
}
