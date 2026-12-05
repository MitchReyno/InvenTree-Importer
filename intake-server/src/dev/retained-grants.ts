import type { Pool } from 'pg'
import { boundClaimRoot, writerClaimHeld } from '#/execution/cutover-policy.ts'
import { bindManualClaimLocation } from '#/review/cutover.ts'
import { grantManual } from '#/review/grants.ts'
import type { DevState } from './state.ts'

/**
 * Reapplies the retained manual runner's grants, as creation gave them, so tables a later migration
 * adds (such as the cutover's) are readable by an already provisioned runner and apply role.
 */
export async function grantRetainedRunner(pool: Pool, state: DevState): Promise<void> {
  if (state.version !== 1) {
    return
  }
  await grantManual(pool, new URL(state.runnerConfig.runnerDatabaseUrl).username, 'runner')
  await grantManual(pool, new URL(state.runnerConfig.applyDatabaseUrl).username, 'apply')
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
  const deployment = await pool.query<{ target_id: string }>(
    `SELECT d.target_id FROM executor_deployment d
     JOIN executor_retained_deployment r ON r.deployment_id=d.id WHERE d.id=$1`,
    [state.runnerConfig.deploymentId],
  )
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
