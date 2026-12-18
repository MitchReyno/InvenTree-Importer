import type { Pool } from 'pg'
import { selectRetainedConfigDeployment } from '#/execution/deployments.service.ts'
import { bindManualClaimLocation } from '#/review/cutover.service.ts'
import { grantManual } from '#/review/grants.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { readRunnerConfig } from '#/review/runner/runner-config.ts'

/**
 * Reapplies a manual runner's grants, as provisioning gave them, so tables a later migration adds
 * (such as the cutover's) are readable by an already provisioned runner and apply role.
 */
export async function refreshApplyGrants(
  pool: Pool,
  config: Pick<ManualRunnerConfig, 'runnerDatabaseUrl' | 'applyDatabaseUrl'>,
): Promise<void> {
  await grantManual(pool, new URL(config.runnerDatabaseUrl).username, 'runner')
  await grantManual(pool, new URL(config.applyDatabaseUrl).username, 'apply')
}

/**
 * The trusted upgrade step for an installed Apply runner after migration 0065: it refreshes the
 * runner's grants and, for a deployment retained from before it, names the runner's own gate as
 * the claim location. The first bind needs the operator's confirmation that the earlier writer
 * has exited.
 */
export async function upgradeRetainedApply(
  pool: Pool,
  input: { runnerConfigPath: string; earlierWriterExited: boolean },
): Promise<'bound' | 'not_retained'> {
  const config = await readRunnerConfig(input.runnerConfigPath)
  await refreshApplyGrants(pool, config)
  const retained = await selectRetainedConfigDeployment(pool, config)
  if (!retained.rows.length) {
    return 'not_retained'
  }
  await bindManualClaimLocation(pool, {
    runnerConfigPath: input.runnerConfigPath,
    earlierWriterExited: input.earlierWriterExited,
  })
  return 'bound'
}
