import type { Pool } from 'pg'
import { refreshApplyGrants } from '#/review/grants.ts'
import type { DevState } from './state.ts'

/** Reapplies the mock namespace's own runner's grants. */
export async function grantRetainedRunner(pool: Pool, state: DevState): Promise<void> {
  if (state.version !== 1) {
    return
  }
  await refreshApplyGrants(pool, state.runnerConfig)
}
