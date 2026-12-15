import type { Pool } from 'pg'

import { boundClaimRoot, writerClaimHeld } from '#/execution/cutover-policy.service.ts'
import { selectRetainedRunnerTarget } from '#/execution/deployments.service.ts'
import { refreshApplyGrants } from '#/operations/retained-apply.service.ts'
import { bindManualClaimLocation } from '#/review/cutover.service.ts'

import type { DevState } from './state.ts'

/** Reapplies the retained manual runner's grants, as the packaged upgrade step does. */
export async function grantRetainedRunner(pool: Pool, state: DevState): Promise<void> {
  if (state.version !== 1) {
    return
  }
  await refreshApplyGrants(pool, state.runnerConfig)
}

/**
 * Names the retained manual runner's own gate as its target's claim location, the trusted bind a
 * deployment from before migration 0065 needs before it writes again. A refusal leaves its writer
 * refusing too, so setup reports it and carries on.
 */
export async function bindRetainedRunner(pool: Pool, state: DevState): Promise<string | null> {
  if (state.version !== 1) {
    return null
  }
  const deployment = await selectRetainedRunnerTarget(pool, state)
  const target = deployment.rows[0]?.target_id
  if (!target || (await boundClaimRoot(pool, target))) {
    return null
  }
  try {
    // Setup runs with this app's runner stopped, and the gate is the one it created, so no claim
    // there means the earlier writer has exited.
    await bindManualClaimLocation(pool, {
      runnerConfigPath: state.runnerConfigPath,
      earlierWriterExited: !(await writerClaimHeld(state.runnerConfig.gateRoot)),
    })
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    return /^[a-z_]+$/.test(message) ? message : 'claim_location_bind_refused'
  }
}
