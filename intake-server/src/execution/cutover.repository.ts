import type { Pool, PoolClient } from 'pg'
import { eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { effectsCutovers, effectsSwitches, runRetirements } from './schema.ts'
import { STAGE_EFFECTS_BUILD } from './effects/effects-plan.ts'
import type { ExecutablePlan } from './media-plan.ts'

export function selectTargetCutover(client: Pool | PoolClient, targetId: string) {
  return executeDatabaseQuery(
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
}

export function insertEffectsCutover(
  client: PoolClient,
  input: { cutoverId: string; targetId: string; deploymentId: string; actorId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(effectsCutovers).values({
      id: input.cutoverId,
      targetId: input.targetId,
      deploymentId: input.deploymentId,
      build: STAGE_EFFECTS_BUILD,
      actorId: input.actorId,
    }),
  )
}

export function selectCutoverWriterState(
  pool: Pick<Pool, 'query'>,
  plan: Pick<ExecutablePlan, 'targetId' | 'build'>,
) {
  return pool.query<{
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
}

export function selectClaimRoot(client: Pick<Pool, 'query'>, targetId: string) {
  return client.query<{ claim_root: string }>(
    'SELECT claim_root FROM executor_target_claim WHERE target_id=$1',
    [targetId],
  )
}

export function insertPlanTargetClaim(
  pool: Pick<Pool, 'query'>,
  plan: Pick<ExecutablePlan, 'targetId'>,
  claimRoot: string,
) {
  return pool.query(
    `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
    [plan.targetId, claimRoot],
  )
}

export function insertDeploymentTargetClaim(
  client: PoolClient,
  deployment: { targetId: string },
  claimRoot: string,
) {
  return client.query(
    `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
    [deployment.targetId, claimRoot],
  )
}

export function selectCutover(client: PoolClient, input: { cutoverId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(effectsCutovers)
      .where(eq(effectsCutovers.id, input.cutoverId)),
  )
}

export function insertRunRetirement(
  client: PoolClient,
  runId: string,
  cutover: { id: string },
  reason: (typeof runRetirements.$inferInsert)['reason'],
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(runRetirements).values({ runId, cutoverId: cutover.id, reason }),
  )
}

export function insertEffectsSwitch(client: PoolClient, cutover: { id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(effectsSwitches).values({ cutoverId: cutover.id }),
  )
}

export function selectRetirements(client: PoolClient, cutoverId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ runId: runRetirements.runId })
      .from(runRetirements)
      .where(eq(runRetirements.cutoverId, cutoverId))
      .orderBy(runRetirements.runId),
  )
}

export function selectOriginAndGateClaims(
  pool: Pool,
  input: { origin: string; targetId: string },
  gateRoot: string,
) {
  return pool.query<{ origin_in_use: boolean; gate_in_use: boolean }>(
    `SELECT EXISTS (
              SELECT 1 FROM executor_origin_target
              WHERE listener = executor_origin_listener($1) AND target_id <> $2
            ) OR EXISTS (
              SELECT 1 FROM executor_deployment
              WHERE executor_origin_listener(origin) = executor_origin_listener($1)
                AND target_id <> $2
            ) AS origin_in_use,
            EXISTS (
              SELECT 1 FROM executor_target_claim WHERE claim_root = $3 AND target_id <> $2
            ) AS gate_in_use`,
    [input.origin, input.targetId, gateRoot],
  )
}

export function insertDesignatedTargetClaim(
  client: PoolClient,
  designation: { targetId: string },
  gateRoot: string,
) {
  return client.query('INSERT INTO executor_target_claim(target_id, claim_root) VALUES ($1, $2)', [
    designation.targetId,
    gateRoot,
  ])
}

export function selectClaimRoots(pool: Pool) {
  return pool.query<{ claim_root: string }>('SELECT claim_root FROM executor_target_claim')
}
