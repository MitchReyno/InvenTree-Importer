import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { targets } from '#/db/schema.ts'
import { id } from './plan.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from './effects/effects-plan.ts'
import type { ExecutablePlan } from './media-plan.ts'
import { effectsCutovers, effectsSwitches, executorDeployments } from './schema.ts'

/**
 * The cutover's fence and writer policy: which build may approve, recover and write to a target.
 * It reads only cutover and deployment rows, so run authority can call it without a cycle.
 */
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
  // A cutover keeps the target's inventory: every earlier deployment names the same listener.
  const elsewhere = await client.query(
    `SELECT 1 FROM executor_deployment
     WHERE target_id=$1 AND build<>$2
       AND public.executor_origin_listener(origin)<>public.executor_origin_listener($3)
     LIMIT 1`,
    [input.targetId, STAGE_EFFECTS_BUILD, deployment.origin],
  )
  if (elsewhere.rowCount) {
    throw new Error('cutover_inventory_mismatch')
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
/** The bound gate as this process sees it: the same real directory, holding an activation. */
export async function claimLocationVisible(claimRoot: string) {
  try {
    if ((await realpath(claimRoot)) !== claimRoot) {
      return false
    }
    return (await lstat(join(claimRoot, 'activation.json'))).isFile()
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function writerClaimHeld(claimRoot: string) {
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
  // No writer binds by writing while its target has a retained deployment: an older child of that
  // deployment may hold a claim in a gate nobody recorded.
  if (!(await retainedDeploymentExists(pool, plan.targetId))) {
    await pool.query(
      `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
      [plan.targetId, claimRoot],
    )
  }
  const bound = await boundClaimRoot(pool, plan.targetId)
  if (!bound) {
    throw new Error('claim_location_unbound')
  }
  if (bound !== claimRoot) {
    throw new Error('writer_claim_location_mismatch')
  }
}

/** Whether the deployment predates migration 0065. */
export async function retainedDeployment(pool: Pick<Pool, 'query'>, deploymentId: string) {
  const result = await pool.query(
    'SELECT 1 FROM executor_retained_deployment WHERE deployment_id=$1',
    [deploymentId],
  )
  return Boolean(result.rowCount)
}

/** Whether the target has a deployment from before migration 0065. */
export async function retainedDeploymentExists(client: Pick<Pool, 'query'>, targetId: string) {
  const result = await client.query(
    `SELECT 1 FROM executor_retained_deployment r
     JOIN executor_deployment d ON d.id=r.deployment_id WHERE d.target_id=$1`,
    [targetId],
  )
  return Boolean(result.rowCount)
}
