import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { and, eq, ne, notInArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { targets } from '#/db/schema.ts'
import { id } from './plan.ts'
import {
  isEffectsPlan,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from './effects/effects-plan.ts'
import { supportedStates } from './effects/effects-state.ts'
import type { ExecutablePlan } from './media-plan.ts'
import { loadRun, snapshot } from './authority.ts'
import {
  effectsCutovers,
  effectsSwitches,
  executorApprovals,
  executorDeployments,
  executorRuns,
  runRetirements,
} from './schema.ts'
import { executorTransaction } from './transaction.ts'

/**
 * The effects cutover moves a target's writes from its earlier deployments to one
 * `owned-fake-effects/3` deployment. It is a trusted operation in two steps: the fence refuses
 * new earlier-build approvals, and the switch is recorded only once no earlier writer can run.
 * Neither step writes the external activation; trusted provisioning replaces it after the switch.
 */
export type CutoverBlockerReason =
  | 'queued'
  | 'dispatch_active'
  | 'write_recovery_offered'
  | 'recovery_required'
  | 'writer_claim_held'
  | 'claim_location_unbound'

export interface CutoverBlocker {
  runId: string | null
  reason: CutoverBlockerReason
}

export class CutoverBlockedError extends Error {
  readonly code = 'cutover_blocked'

  constructor(readonly blockers: CutoverBlocker[]) {
    super('cutover_blocked')
  }
}

/** Run ids of the target whose dispatch is queued or running, read by the dispatch owner. */
export type ActiveDispatches = (client: PoolClient, targetId: string) => Promise<string[]>

export async function lockTarget(client: PoolClient, targetId: string) {
  const locked = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id, currentContextId: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, targetId))
      .for('update'),
  )
  if (!locked[0]) {
    throw new Error('cutover_target_missing')
  }
  return locked[0]
}

export async function targetCutover(client: Pool | PoolClient, targetId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: effectsCutovers.id,
        targetId: effectsCutovers.targetId,
        deploymentId: effectsCutovers.deploymentId,
        build: effectsCutovers.build,
        switchedAt: effectsSwitches.switchedAt,
      })
      .from(effectsCutovers)
      .leftJoin(effectsSwitches, eq(effectsSwitches.cutoverId, effectsCutovers.id))
      .where(eq(effectsCutovers.targetId, targetId)),
  )
  return rows[0] ?? null
}

/** Fences a target for its `/3` deployment under the target lock; repeating it is a no-op. */
export async function fenceEffectsCutover(
  client: PoolClient,
  input: { cutoverId: string; targetId: string; deploymentId: string; actorId: string },
) {
  id(input.cutoverId)
  const target = await lockTarget(client, input.targetId)
  const deployments = await executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(executorDeployments)
      .where(eq(executorDeployments.id, input.deploymentId)),
  )
  const deployment = deployments[0]
  if (
    !deployment ||
    deployment.targetId !== input.targetId ||
    deployment.contextId !== target.currentContextId ||
    deployment.build !== STAGE_EFFECTS_BUILD ||
    deployment.capability !== STAGE_EFFECTS_CAPABILITY
  ) {
    throw new Error('cutover_deployment_invalid')
  }
  const existing = await targetCutover(client, input.targetId)
  if (existing) {
    if (existing.id !== input.cutoverId || existing.deploymentId !== input.deploymentId) {
      throw new Error('cutover_conflict')
    }
    return { cutoverId: existing.id }
  }
  await executeDatabaseQuery(
    queryDatabase(client).insert(effectsCutovers).values({
      id: input.cutoverId,
      targetId: input.targetId,
      deploymentId: input.deploymentId,
      build: STAGE_EFFECTS_BUILD,
      actorId: input.actorId,
    }),
  )
  return { cutoverId: input.cutoverId }
}

/**
 * Approval refuses an earlier-build plan once its target is fenced, and a `/3` plan while its
 * deployment may not write yet, so nothing is reserved that its writer would refuse. Call under
 * the target lock.
 */
export async function requireApprovalBuild(client: PoolClient, plan: ExecutablePlan) {
  const cutover = await targetCutover(client, plan.targetId)
  if (cutover && plan.build !== cutover.build) {
    throw new Error('earlier_build_fenced')
  }
  if (plan.build === STAGE_EFFECTS_BUILD) {
    await requireCutoverWriter(client, plan)
  }
}

/** After the switch, an earlier build may only be verified; no write is selected for it. */
export async function requireEarlierWriteOpen(client: Pool | PoolClient, plan: ExecutablePlan) {
  const cutover = await targetCutover(client, plan.targetId)
  if (cutover?.switchedAt && plan.build !== cutover.build) {
    throw new Error('earlier_build_fenced')
  }
}

/**
 * The writer's second key beside the external activation. While a target has deployments of two
 * builds, exactly one may write: the earlier build until the switch is recorded, and the cutover's
 * `/3` deployment only after it. A target with one deployment needs no cutover.
 */
export async function requireCutoverWriter(pool: Pick<Pool, 'query'>, plan: ExecutablePlan) {
  const refusal = await cutoverWriterRefusal(pool, plan)
  if (refusal) {
    throw new Error(refusal)
  }
}

/**
 * Why this deployment's build may not write to its target now, or null when it may. Preparation
 * reports `cutover_not_switched` for its own deployment as an issue rather than preparing.
 */
export async function cutoverWriterRefusal(
  pool: Pick<Pool, 'query'>,
  plan: Pick<ExecutablePlan, 'targetId' | 'build' | 'deploymentId'>,
): Promise<'earlier_build_fenced' | 'cutover_not_switched' | null> {
  const result = await pool.query<{
    deployment_id: string | null
    switched: boolean
    other_build: boolean
  }>(
    `SELECT c.deployment_id,
            s.cutover_id IS NOT NULL AS switched,
            EXISTS(
              SELECT 1 FROM executor_deployment d
              WHERE d.target_id=$1 AND d.build<>$2
            ) AS other_build
     FROM (SELECT 1) one
     LEFT JOIN executor_effects_cutover c ON c.target_id=$1
     LEFT JOIN executor_effects_switch s ON s.cutover_id=c.id`,
    [plan.targetId, plan.build],
  )
  const { deployment_id: cutoverDeployment, switched, other_build: otherBuild } = result.rows[0]
  if (plan.build !== STAGE_EFFECTS_BUILD) {
    return switched ? 'earlier_build_fenced' : null
  }
  const switchedToThisDeployment = switched && cutoverDeployment === plan.deploymentId
  return otherBuild && !switchedToThisDeployment ? 'cutover_not_switched' : null
}

/** The host claim directory exists from claim to the supervisor's confirmed reap of its child. */
async function writerClaimHeld(claimRoot: string) {
  try {
    await lstat(join(claimRoot, 'writer'))
    return true
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function boundClaimRoot(client: Pick<Pool, 'query'>, targetId: string) {
  const bound = await client.query<{ claim_root: string }>(
    'SELECT claim_root FROM executor_target_claim WHERE target_id=$1',
    [targetId],
  )
  return bound.rows[0]?.claim_root ?? null
}

/**
 * Binds the target's claim directory to the first writer's gate, before its first request, and
 * refuses any writer, of either build, whose gate is elsewhere: two directories would let two
 * writers hold a claim at once, and the switch could not see the earlier one.
 */
export async function requireWriterClaimLocation(
  pool: Pick<Pool, 'query'>,
  plan: ExecutablePlan,
  gateRoot: string,
) {
  const claimRoot = await realpath(gateRoot)
  await pool.query(
    `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
     ON CONFLICT (target_id) DO NOTHING`,
    [plan.targetId, claimRoot],
  )
  if ((await boundClaimRoot(pool, plan.targetId)) !== claimRoot) {
    throw new Error('writer_claim_location_mismatch')
  }
}

type RunFinding = CutoverBlockerReason | 'retire' | null

/**
 * Classifies one earlier run from its journal: verification-only and settled runs don't block,
 * a write still offered or an unknown with several attributed records does, and an unknown with
 * no attributed record, which nothing can settle, is retired.
 */
async function earlierRunFinding(client: PoolClient, runId: string): Promise<RunFinding> {
  const authority = await loadRun(client, runId)
  const journal = await snapshot(client, runId)
  if (journal.state === 'queued') {
    return 'queued'
  }
  if (journal.state === 'settled_complete') {
    return null
  }
  const recoveryRequired = journal.state === 'recovery_required'
  const states = isEffectsPlan(authority.plan)
    ? await supportedStates(client, runId, authority.plan)
    : []
  const resumable = isEffectsPlan(authority.plan)
    ? states.some((state) => state.certainty === 'none' && !state.conflict)
    : journal.operations.some((operation) => operation.certainty === 'none')
  const repairable = journal.attachments.some((attachment) => {
    const stock = journal.operations.find(
      (operation) => operation.operationKey === attachment.stockOperationKey,
    )
    return stock?.certainty === 'confirmed' && attachment.certainty === 'none'
  })
  if (!recoveryRequired && (resumable || repairable)) {
    return 'write_recovery_offered'
  }
  if (!recoveryRequired) {
    return null
  }
  const unknownPkCounts = isEffectsPlan(authority.plan)
    ? states.filter((state) => state.certainty === 'unknown').map((state) => state.remotePks.length)
    : journal.operations
        .filter((operation) => operation.certainty === 'unknown')
        .map((operation) => (operation.remotePk ? 1 : 0))
  if (unknownPkCounts.some((count) => count > 1)) {
    return 'recovery_required'
  }
  return unknownPkCounts.some((count) => count === 0) ? 'retire' : null
}

/** The target's deployment of another build than the cutover's, if it has one. */
export async function earlierDeployment(client: PoolClient, targetId: string, build: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(executorDeployments)
      .where(and(eq(executorDeployments.targetId, targetId), ne(executorDeployments.build, build))),
  )
  return rows[0] ?? null
}

async function earlierDeploymentExists(client: PoolClient, targetId: string, build: string) {
  return (await earlierDeployment(client, targetId, build)) !== null
}

async function earlierRunIds(client: PoolClient, targetId: string, build: string) {
  const retired = queryDatabase(client).select({ runId: runRetirements.runId }).from(runRetirements)
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .innerJoin(executorDeployments, eq(executorDeployments.id, executorApprovals.deploymentId))
      .where(
        and(
          eq(executorRuns.targetId, targetId),
          ne(executorDeployments.build, build),
          notInArray(executorRuns.id, retired),
        ),
      )
      .orderBy(executorRuns.id),
  )
  return rows.map((row) => row.id)
}

/**
 * Records the switch under the target lock once no earlier run is queued, dispatched, offering a
 * write or uncertain beyond verification, and the host writer claim in the target's bound claim
 * directory is released. Runs nothing can
 * settle are retired in the same transaction. Repeating a recorded switch returns it unchanged.
 */
export async function switchEffectsDeployment(
  pool: Pool,
  input: { cutoverId: string; activeDispatches: ActiveDispatches },
) {
  return executorTransaction(pool, async (client) => {
    const cutover = (
      await executeDatabaseQuery(
        queryDatabase(client)
          .select()
          .from(effectsCutovers)
          .where(eq(effectsCutovers.id, input.cutoverId)),
      )
    )[0]
    if (!cutover) {
      throw new Error('cutover_missing')
    }
    await lockTarget(client, cutover.targetId)
    const recorded = await targetCutover(client, cutover.targetId)
    if (recorded?.switchedAt) {
      return { cutoverId: cutover.id, retiredRunIds: await retiredBy(client, cutover.id) }
    }
    const blockers: CutoverBlocker[] = []
    const dispatched = new Set(await input.activeDispatches(client, cutover.targetId))
    const retire: string[] = []
    for (const runId of await earlierRunIds(client, cutover.targetId, cutover.build)) {
      if (dispatched.has(runId)) {
        blockers.push({ runId, reason: 'dispatch_active' })
        continue
      }
      const finding = await earlierRunFinding(client, runId)
      if (finding === 'retire') {
        retire.push(runId)
      } else if (finding) {
        blockers.push({ runId, reason: finding })
      }
    }
    // Checked last, under the lock: no new earlier dispatch can be created while it is held. An
    // earlier writer started by a binary that predates the claim location registers none, so an
    // unknown location fails closed until the trusted bind names the earlier deployment's gate.
    const claimRoot = await boundClaimRoot(client, cutover.targetId)
    if (!claimRoot && (await earlierDeploymentExists(client, cutover.targetId, cutover.build))) {
      blockers.push({ runId: null, reason: 'claim_location_unbound' })
    }
    if (claimRoot && (await writerClaimHeld(claimRoot))) {
      blockers.push({ runId: null, reason: 'writer_claim_held' })
    }
    if (blockers.length) {
      throw new CutoverBlockedError(blockers)
    }
    for (const runId of retire) {
      await executeDatabaseQuery(
        queryDatabase(client)
          .insert(runRetirements)
          .values({ runId, cutoverId: cutover.id, reason: 'unattributable_unknown' }),
      )
    }
    await executeDatabaseQuery(
      queryDatabase(client).insert(effectsSwitches).values({ cutoverId: cutover.id }),
    )
    return { cutoverId: cutover.id, retiredRunIds: retire }
  })
}

async function retiredBy(client: PoolClient, cutoverId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ runId: runRetirements.runId })
      .from(runRetirements)
      .where(eq(runRetirements.cutoverId, cutoverId))
      .orderBy(runRetirements.runId),
  )
  return rows.map((row) => row.runId)
}
