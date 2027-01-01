import type { EffectsPlan } from './effects/effects-plan.ts'
import { realpath } from 'node:fs/promises'
import type { Pool } from 'pg'
import * as repository from './target-claims.repository.ts'

/** The gate directory that holds the target's host writer claim, or null before its first writer. */
export async function boundClaimRoot(client: Pick<Pool, 'query'>, targetId: string) {
  const bound = await repository.selectClaimRoot(client, targetId)
  return bound.rows[0]?.claim_root ?? null
}

/**
 * Binds the target's claim directory to the first writer's gate, before its first request, and
 * refuses any writer whose gate is elsewhere: two directories would let two writers hold a claim
 * at once.
 */
export async function requireWriterClaimLocation(
  pool: Pick<Pool, 'query'>,
  plan: Pick<EffectsPlan, 'targetId'>,
  gateRoot: string,
) {
  const claimRoot = await realpath(gateRoot)
  await repository.insertPlanTargetClaim(pool, plan, claimRoot)
  if ((await boundClaimRoot(pool, plan.targetId)) !== claimRoot) {
    throw new Error('writer_claim_location_mismatch')
  }
}

export function selectOriginAndGateClaims(
  ...args: Parameters<typeof repository.selectOriginAndGateClaims>
) {
  return repository.selectOriginAndGateClaims(...args)
}

export function insertDesignatedTargetClaim(
  ...args: Parameters<typeof repository.insertDesignatedTargetClaim>
) {
  return repository.insertDesignatedTargetClaim(...args)
}
