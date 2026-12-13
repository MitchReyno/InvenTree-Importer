import { desc, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { switchEffectsDeployment } from '#/execution/cutover.ts'
import { bindEarlierClaimLocation } from '#/execution/cutover-bind.ts'
import { cutoverWriterRefusal } from '#/execution/cutover-policy.ts'
import { readRunnerConfig } from './runner-config.ts'
import type { ManualRunnerConfig } from './runner.ts'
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
  // A runner moving a dispatch to running holds its row: the switch waits and then sees it, and a
  // runner arriving later waits for the switch and then sees it recorded.
  await client.query(
    `SELECT d.id FROM manual_dispatch d JOIN executor_run r ON r.id=d.run_id
     WHERE r.target_id=$1 FOR SHARE OF d`,
    [targetId],
  )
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
export function switchManualEffectsDeployment(
  pool: Pool,
  input: { cutoverId: string; claimRoot?: string },
) {
  return switchEffectsDeployment(pool, { ...input, activeDispatches: activeManualDispatches })
}

/**
 * The trusted bind for a retained manual deployment: the claim location is the gate in its runner's
 * own retained configuration, never a directory named separately.
 */
export async function bindManualClaimLocation(
  pool: Pool,
  input: { runnerConfigPath: string; earlierWriterExited?: boolean },
) {
  const config = await readRunnerConfig(input.runnerConfigPath)
  return bindEarlierClaimLocation(pool, {
    runner: { deploymentId: config.deploymentId, gateRoot: config.gateRoot },
    ...(input.earlierWriterExited ? { earlierWriterExited: true } : {}),
  })
}

/** A verify-only runner serves its deployment only once the target has switched away from it. */
export async function requireVerifyOnlySwitched(
  pool: Pool,
  config: Pick<ManualRunnerConfig, 'deploymentId'>,
): Promise<void> {
  const deployment = (
    await pool.query<{ target_id: string; build: string }>(
      'SELECT target_id,build FROM executor_deployment WHERE id=$1',
      [config.deploymentId],
    )
  ).rows[0]
  if (
    !deployment ||
    (await cutoverWriterRefusal(pool, {
      targetId: deployment.target_id,
      build: deployment.build,
      deploymentId: config.deploymentId,
    })) !== 'earlier_build_fenced'
  ) {
    throw new Error('verification_only_runner_not_switched')
  }
}
