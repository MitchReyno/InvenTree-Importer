import { desc, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { switchEffectsDeployment } from '#/execution/cutover.ts'
import { executorRuns } from '#/execution/schema.ts'
import { loadRun } from '#/execution/authority.ts'
import { verificationOnlySelection } from '#/execution/verification-entry.ts'
import { verifyBytes } from '#/db/authority.ts'
import { strictJson } from '@invimport/contracts/json'
import { manualDispatches } from './schema.ts'

/**
 * Runs of the target whose latest manual dispatch could still write: running, or queued with
 * anything but a verification-only selection, which a verify-only runner serves after the switch.
 * A writer child already running is also caught by the switch's own host-claim check.
 */
async function activeManualDispatches(client: PoolClient, targetId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([manualDispatches.runId], {
        runId: manualDispatches.runId,
        state: manualDispatches.state,
        recoveryBytes: manualDispatches.recoveryBytes,
        recoveryDigest: manualDispatches.recoveryDigest,
      })
      .from(manualDispatches)
      .innerJoin(executorRuns, eq(executorRuns.id, manualDispatches.runId))
      .where(eq(executorRuns.targetId, targetId))
      .orderBy(manualDispatches.runId, desc(manualDispatches.sequence)),
  )
  const active: string[] = []
  for (const row of rows) {
    if (row.state === 'running') {
      active.push(row.runId)
    } else if (row.state === 'queued' && !(await queuedVerification(client, row))) {
      active.push(row.runId)
    }
  }
  return active
}

async function queuedVerification(
  client: PoolClient,
  dispatch: { runId: string; recoveryBytes: Buffer; recoveryDigest: Buffer },
) {
  verifyBytes(dispatch.recoveryBytes, dispatch.recoveryDigest)
  const recovery: unknown = strictJson(dispatch.recoveryBytes.toString('utf8'))
  if (!Array.isArray(recovery) || recovery.some((value) => typeof value !== 'string')) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const authority = await loadRun(client, dispatch.runId)
  return verificationOnlySelection(client, dispatch.runId, authority.plan, recovery as string[])
}

/** The trusted switch for a manual deployment, checking its own dispatches as the runner sees them. */
export function switchManualEffectsDeployment(pool: Pool, input: { cutoverId: string }) {
  return switchEffectsDeployment(pool, { ...input, activeDispatches: activeManualDispatches })
}
