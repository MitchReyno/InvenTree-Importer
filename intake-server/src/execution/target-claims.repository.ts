import type { EffectsPlan } from './effects/effects-plan.ts'
import type { Pool, PoolClient } from 'pg'

export function selectClaimRoot(client: Pick<Pool, 'query'>, targetId: string) {
  return client.query<{ claim_root: string }>(
    'SELECT claim_root FROM executor_target_claim WHERE target_id=$1',
    [targetId],
  )
}

export function insertPlanTargetClaim(
  pool: Pick<Pool, 'query'>,
  plan: Pick<EffectsPlan, 'targetId'>,
  claimRoot: string,
) {
  return pool.query(
    `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
    [plan.targetId, claimRoot],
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
