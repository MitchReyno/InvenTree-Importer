import { desc, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { switchEffectsDeployment } from '#/execution/cutover.ts'
import { executorRuns } from '#/execution/schema.ts'
import { manualDispatches } from './schema.ts'

/** Runs of the target whose latest manual dispatch is still queued or running. */
async function activeManualDispatches(client: PoolClient, targetId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([manualDispatches.runId], {
        runId: manualDispatches.runId,
        state: manualDispatches.state,
      })
      .from(manualDispatches)
      .innerJoin(executorRuns, eq(executorRuns.id, manualDispatches.runId))
      .where(eq(executorRuns.targetId, targetId))
      .orderBy(manualDispatches.runId, desc(manualDispatches.sequence)),
  )
  return rows
    .filter((row) => row.state === 'queued' || row.state === 'running')
    .map((row) => row.runId)
}

/** The trusted switch for a manual deployment, checking its own dispatches as the runner sees them. */
export function switchManualEffectsDeployment(
  pool: Pool,
  input: { cutoverId: string; gateRoot: string },
) {
  return switchEffectsDeployment(pool, { ...input, activeDispatches: activeManualDispatches })
}
