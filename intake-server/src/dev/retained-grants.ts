import type { Pool } from 'pg'
import { refreshApplyGrants } from '#/operations/retained-apply.service.ts'
import type { DevState } from './state.ts'

/** Reapplies the retained manual runner's grants, as the packaged upgrade step does. */
export async function grantRetainedRunner(pool: Pool, state: DevState): Promise<void> {
  if (state.version !== 1) {
    return
  }
  await refreshApplyGrants(pool, state.runnerConfig)
}
