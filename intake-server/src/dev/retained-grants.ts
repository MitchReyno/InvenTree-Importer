import type { Pool } from 'pg'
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
